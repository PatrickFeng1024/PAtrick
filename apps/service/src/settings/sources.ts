import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { canonicalPayload, sourcePreviewSchema, type Json } from '@patrick/contracts';
import {
  isConnectorCredentialStore,
  isDurableCredentialReference,
  type ConnectorCredentialStore,
  type CredentialStore,
} from '@patrick/host';
import {
  sourceFrequencies,
  type SourceDraft,
  type SourceRegistry,
  type SourceTriggerChange,
} from '@patrick/integrations/sources/registry';
import { type SqliteDatabase } from '@patrick/storage';
import { assertDomainPermission, type Principal } from '../auth.js';
import { ApiError } from '../errors.js';
import { assertSettingsControl } from './authority.js';
import { SettingsApplyBlocked, type SettingsDraft, type SettingsHandler } from './changes.js';

export type SourceSettingsOptions = {
  db: SqliteDatabase;
  credentials: CredentialStore;
  now: () => Date;
  registry: SourceRegistry;
  sourceCredentials?: CredentialStore;
  connectorCredentials?: ConnectorCredentialStore;
  localControlTrust?: boolean;
};

export function sourceSettingsHandlers({
  db,
  credentials,
  now,
  registry,
  sourceCredentials,
  connectorCredentials,
}: SourceSettingsOptions): Record<string, SettingsHandler> {
  const deviceId = hostname();
  const persistentStore = connectorCredentials
    ?? (isConnectorCredentialStore(sourceCredentials) ? sourceCredentials : undefined);
  const hash = (value: Json) => createHash('sha256').update(canonicalPayload(value)).digest('hex');
  const actor = (principal: Principal, domain: string) => ({ accountId: principal.account_id, dataDomain: domain });
  const authorize: SettingsHandler['authorize'] = (principal, draft, proof, receiptId) =>
    assertSettingsControl(db, credentials, principal, now(), receiptId,
      { operation: draft.operation, target: draft.target, domain: draft.domain, draftHash: proof.draft_hash,
        validationId: proof.validation_id, objectRevision: proof.base_revision });

  function mandateTypeValid(principal: Principal, domain: string, mandateTypeId: string | null | undefined): boolean {
    if (!mandateTypeId) return true;
    return Boolean(
      db.prepare('SELECT 1 AS present FROM mandate_types WHERE type_id = ? AND account_id = ? AND data_domain = ?')
        .get(mandateTypeId, principal.account_id, domain),
    );
  }

  /** Reads the saved preview of a work directory and refuses a stale or foreign one. */
  function workDirectoryPreview(principal: Principal, draft: SettingsDraft) {
    assertDomainPermission(db, principal, draft.domain, 'sources.detect');
    const row = db.prepare(`SELECT p.snapshot FROM source_preview_receipts p JOIN command_records c USING(command_id)
      WHERE p.command_id=? AND c.account_id=? AND c.caller_id=? AND c.data_domain=? AND c.operation='detectSources'`)
      .get(draft.target, principal.account_id, principal.caller_id, draft.domain) as { snapshot: string } | undefined;
    if (!row) forbidden();
    const saved = JSON.parse(row.snapshot) as { scope: { permission_epoch: number }; data: unknown };
    const preview = sourcePreviewSchema.parse(saved.data);
    if (saved.scope.permission_epoch !== principal.auth_epoch || preview.expires_at <= now().toISOString()) stale();
    if (preview.type !== 'directory') invalid();
    return preview;
  }

  /** Adds a GitHub source over the live API.
   *
   * The token itself is staged by the credential endpoint and never travels
   * through the draft; only the reference does. When a persistent connector
   * credential store is configured, apply re-seals the short-lived token into
   * durable 0600 storage outside SQLite before writing the source config.
   */
  const enableGithub: SettingsHandler = {
    binding(principal, draft) {
      const input = githubInput(draft);
      return {
        revision: 0,
        deviceId,
        identityId: draft.target,
        scopeHash: hash([
          principal.account_id,
          draft.target,
          input.credential_ref,
          input.repo,
          input.branch,
          input.path,
          input.frequency,
          input.has_trigger_rule,
          input.trigger_mandate_type_id,
        ]),
      };
    },
    async validate(principal, draft) {
      const input = githubInput(draft);
      if (!mandateTypeValid(principal, draft.domain, input.trigger_mandate_type_id)) {
        return { valid: false };
      }
      try {
        await registry.detectSource(actor(principal, draft.domain), githubDraft(input));
        return { valid: true };
      } catch {
        return { valid: false };
      }
    },
    authorize,
    async apply(principal, draft, _proof, beforeWrite) {
      const input = githubInput(draft);
      const owner = actor(principal, draft.domain);
      let sealedRef = input.credential_ref;
      let createdDurableRef: string | null = null;
      try {
        if (persistentStore) {
          const durableKey = `github:${owner.accountId}:${owner.dataDomain}:${githubTarget(input)}`;
          const expectedRef = persistentStore.referenceForKey(durableKey);
          const existedBefore = persistentStore.has(expectedRef);
          const stagedStore = sourceCredentials ?? persistentStore;
          sealedRef = persistentStore.sealStagedCredential(stagedStore, input.credential_ref, durableKey);
          if (!existedBefore && isDurableCredentialReference(sealedRef)) {
            createdDurableRef = sealedRef;
          }
        }
        const sourceDraft = githubDraft({ ...input, credential_ref: sealedRef });
        const preview = await registry.detectSource(owner, sourceDraft);
        const receipt = await registry.enableSource(owner, sourceDraft, { draftHash: preview.draftHash, beforeWrite });
        return { revision: receipt.configRevision,
          effects: [{ item: 'source_enable', outcome: 'applied', revision: receipt.configRevision }] };
      } catch (error) {
        if (createdDurableRef && persistentStore) {
          const inUse = db.prepare('SELECT 1 AS present FROM source_configs WHERE credential_ref = ? LIMIT 1').get(createdDurableRef);
          if (!inUse) persistentStore.delete(createdDurableRef);
        }
        return blockedChange(error);
      }
    },
    async recheck(principal, draft, applied) {
      const input = githubInput(draft);
      const row = db.prepare(`SELECT config_revision, has_trigger_rule FROM source_configs
        WHERE account_id=? AND data_domain=? AND normalized_target=?`).get(
        principal.account_id, draft.domain, githubTarget(input)) as { config_revision: number; has_trigger_rule: number } | undefined;
      const verified = !!row && row.config_revision === applied.revision
        && row.has_trigger_rule === (input.has_trigger_rule ? 1 : 0);
      return { verified, ...(!verified ? { issue: 'source_recheck' } : {}) };
    },
  };

  const changeGithubSource: SettingsHandler = {
    binding(principal, draft) {
      const owner = actor(principal, draft.domain);
      const source = checkedSource(() => registry.describeSource(owner, draft.target));
      if (source.connectorType !== 'github') forbidden();
      return { revision: source.revision, deviceId, identityId: draft.target, scopeHash: source.binding };
    },
    async validate(principal, draft) {
      const input = sourceActionInput(draft);
      const owner = actor(principal, draft.domain);
      const source = checkedSource(() => registry.describeSource(owner, draft.target));
      if (source.connectorType !== 'github') forbidden();
      if (source.status === 'disconnected') return { valid: false };
      if (input.action === 'modify' && input.trigger?.triggerMandateTypeId
        && !mandateTypeValid(principal, draft.domain, input.trigger.triggerMandateTypeId)) {
        return { valid: false };
      }
      return { valid: true };
    },
    authorize,
    async apply(principal, draft, proof, beforeWrite) {
      try {
        const input = sourceActionInput(draft);
        const owner = actor(principal, draft.domain);
        const source = checkedSource(() => registry.describeSource(owner, draft.target));
        if (source.connectorType !== 'github') forbidden();
        const result = registry.changeSource(
          owner,
          draft.target,
          input.action,
          proof.base_revision,
          input.action === 'modify' ? input.frequency : undefined,
          beforeWrite,
          input.action === 'modify' ? input.trigger : undefined,
        );
        if (input.action === 'disconnect' && result.changed && persistentStore
          && source.credentialRef && isDurableCredentialReference(source.credentialRef)) {
          const stillUsed = db.prepare(`SELECT 1 AS present FROM source_configs
            WHERE credential_ref = ? AND status <> 'disconnected' LIMIT 1`).get(source.credentialRef);
          if (!stillUsed) persistentStore.delete(source.credentialRef);
        }
        return { revision: result.revision, effects: [{ item: 'source_' + input.action,
          outcome: result.changed ? 'applied' : 'unchanged', revision: result.revision }] };
      } catch (error) { return blockedChange(error); }
    },
    async recheck(principal, draft, applied) {
      const input = sourceActionInput(draft);
      const source = checkedSource(() => registry.describeSource(actor(principal, draft.domain), draft.target));
      if (source.connectorType !== 'github') forbidden();
      const expected = input.action === 'pause' ? 'paused' : input.action === 'resume' ? 'enabled'
        : input.action === 'disconnect' ? 'disconnected' : undefined;
      const verified = source.revision === applied.revision && (
        expected === undefined
          ? (input.frequency === undefined || source.frequency === input.frequency)
            && (input.trigger?.hasTriggerRule === undefined || source.hasTriggerRule === input.trigger.hasTriggerRule)
            && (input.trigger?.triggerMandateTypeId === undefined || source.triggerMandateTypeId === input.trigger.triggerMandateTypeId)
          : source.status === expected
      );
      return { verified, ...(!verified ? { issue: 'source_recheck' } : {}) };
    },
  };

  const enableWorkDirectory: SettingsHandler = {
    binding(principal, draft) {
      const preview = workDirectoryPreview(principal, draft);
      const input = enableWorkDirectoryInput(draft.input);
      const owner = actor(principal, draft.domain);
      const existing = preview.duplicate_source_id
        ? checkedSource(() => registry.describeSource(owner, preview.duplicate_source_id!)) : undefined;
      return {
        revision: existing?.revision ?? 0,
        deviceId,
        identityId: preview.duplicate_source_id ?? draft.target,
        scopeHash: hash([
          preview.draft_hash,
          draft.target,
          input.frequency ?? null,
          input.hasTriggerRule,
          input.triggerMandateTypeId,
        ]),
      };
    },
    async validate(principal, draft) {
      const preview = workDirectoryPreview(principal, draft);
      const input = enableWorkDirectoryInput(draft.input);
      if (!mandateTypeValid(principal, draft.domain, input.triggerMandateTypeId)) {
        return { valid: false };
      }
      try {
        const owner = actor(principal, draft.domain);
        const checked = await registry.inspectSourceDraft(owner, { type: 'directory', target: preview.target });
        return { valid: checked.draftHash === preview.draft_hash && checked.sourceId === preview.duplicate_source_id };
      } catch {
        return { valid: false };
      }
    },
    authorize,
    async apply(principal, draft, _proof, beforeWrite) {
      try {
        const preview = workDirectoryPreview(principal, draft);
        const input = enableWorkDirectoryInput(draft.input);
        const owner = actor(principal, draft.domain);
        const original = await registry.inspectSourceDraft(owner, { type: 'directory', target: preview.target });
        if (original.draftHash !== preview.draft_hash || original.sourceId !== preview.duplicate_source_id) stale();
        const configured: SourceDraft = {
          type: 'directory',
          target: preview.target,
          ...(input.frequency ? { frequency: input.frequency } : {}),
          hasTriggerRule: input.hasTriggerRule,
          triggerMandateTypeId: input.triggerMandateTypeId,
        };
        const checked = await registry.inspectSourceDraft(owner, configured);
        const receipt = await registry.enableSource(owner, configured, { draftHash: checked.draftHash, beforeWrite });
        return { revision: receipt.configRevision,
          effects: [{ item: 'source_enable', outcome: 'applied', revision: receipt.configRevision }] };
      } catch (error) { return blockedChange(error); }
    },
    async recheck(principal, draft, applied) {
      const preview = workDirectoryPreview(principal, draft);
      const input = enableWorkDirectoryInput(draft.input);
      const row = db.prepare(`SELECT config_revision, has_trigger_rule FROM source_configs
        WHERE account_id=? AND data_domain=? AND normalized_target=? AND connector_type='directory'`).get(
        principal.account_id, draft.domain, preview.target) as { config_revision: number; has_trigger_rule: number } | undefined;
      const verified = !!row && row.config_revision === applied.revision
        && row.has_trigger_rule === (input.hasTriggerRule ? 1 : 0);
      return { verified, ...(!verified ? { issue: 'source_recheck' } : {}) };
    },
  };

  const changeWorkDirectory: SettingsHandler = {
    binding(principal, draft) {
      const owner = actor(principal, draft.domain);
      const source = checkedSource(() => registry.describeSource(owner, draft.target));
      return { revision: source.revision, deviceId, identityId: draft.target, scopeHash: source.binding };
    },
    async validate(principal, draft) {
      const input = sourceActionInput(draft);
      const owner = actor(principal, draft.domain);
      const source = checkedSource(() => registry.describeSource(owner, draft.target));
      if (source.status === 'disconnected') return { valid: false };
      if (input.action !== 'modify') return { valid: true };
      if (input.trigger?.triggerMandateTypeId && !mandateTypeValid(principal, draft.domain, input.trigger.triggerMandateTypeId)) {
        return { valid: false };
      }
      try {
        // The root has to still resolve to the same directory before a change applies.
        const checked = await registry.inspectSourceDraft(owner, { type: 'directory', target: source.target });
        return { valid: checked.sourceId === draft.target };
      } catch {
        return { valid: false };
      }
    },
    authorize,
    async apply(principal, draft, proof, beforeWrite) {
      try {
        const input = sourceActionInput(draft);
        const owner = actor(principal, draft.domain);
        const result = registry.changeSource(
          owner,
          draft.target,
          input.action,
          proof.base_revision,
          input.action === 'modify' ? input.frequency : undefined,
          beforeWrite,
          input.action === 'modify' ? input.trigger : undefined,
        );
        return { revision: result.revision, effects: [{ item: 'source_' + input.action,
          outcome: result.changed ? 'applied' : 'unchanged', revision: result.revision }] };
      } catch (error) { return blockedChange(error); }
    },
    async recheck(principal, draft, applied) {
      const input = sourceActionInput(draft);
      const source = checkedSource(() => registry.describeSource(actor(principal, draft.domain), draft.target));
      const expected = input.action === 'pause' ? 'paused' : input.action === 'resume' ? 'enabled'
        : input.action === 'disconnect' ? 'disconnected' : undefined;
      const verified = source.revision === applied.revision && (
        expected === undefined
          ? (input.frequency === undefined || source.frequency === input.frequency)
            && (input.trigger?.hasTriggerRule === undefined || source.hasTriggerRule === input.trigger.hasTriggerRule)
            && (input.trigger?.triggerMandateTypeId === undefined || source.triggerMandateTypeId === input.trigger.triggerMandateTypeId)
          : source.status === expected
      );
      return { verified, ...(!verified ? { issue: 'source_recheck' } : {}) };
    },
  };

  return {
    enable_github_source: enableGithub,
    change_github_source: changeGithubSource,
    enable_work_directory: enableWorkDirectory,
    change_work_directory: changeWorkDirectory,
  };
}

type TriggerOptions = {
  hasTriggerRule: boolean;
  triggerMandateTypeId: string | null;
};


type SourceActionInput = {
  action: 'modify' | 'pause' | 'resume' | 'disconnect';
  frequency?: string;
  trigger?: SourceTriggerChange;
};

type GithubInput = {
  credential_ref: string;
  repo: string;
  branch: string;
  path: string;
  frequency: string;
  has_trigger_rule: boolean;
  trigger_mandate_type_id: string | null;
};

function isPlainRecord(value: Json): value is Record<string, Json> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) invalid();
  }
}

function parseFrequencyValue(value: unknown): string {
  if (typeof value !== 'string' || !sourceFrequencies.some((option) => option === value)) invalid();
  return value;
}

function parseOptionalTriggerPatch(record: Record<string, unknown>): SourceTriggerChange | undefined {
  let hasTriggerRule: boolean | undefined;
  let triggerMandateTypeId: string | null | undefined;
  if (record.has_trigger_rule !== undefined) {
    if (typeof record.has_trigger_rule !== 'boolean') invalid();
    hasTriggerRule = record.has_trigger_rule;
  }
  if (record.trigger_mandate_type_id !== undefined) {
    if (record.trigger_mandate_type_id === null) {
      triggerMandateTypeId = null;
    } else if (typeof record.trigger_mandate_type_id === 'string'
      && record.trigger_mandate_type_id.trim().length > 0
      && record.trigger_mandate_type_id.length <= 160) {
      triggerMandateTypeId = record.trigger_mandate_type_id.trim();
    } else {
      invalid();
    }
  }
  if (hasTriggerRule === false && triggerMandateTypeId !== undefined && triggerMandateTypeId !== null) invalid();
  if (hasTriggerRule === undefined && triggerMandateTypeId === undefined) return undefined;
  return {
    ...(hasTriggerRule !== undefined ? { hasTriggerRule } : {}),
    ...(triggerMandateTypeId !== undefined ? { triggerMandateTypeId } : {}),
  };
}

function parseEnableTriggerOptions(record: Record<string, unknown>): TriggerOptions {
  const patch = parseOptionalTriggerPatch(record);
  const hasTriggerRule = patch?.hasTriggerRule ?? false;
  const triggerMandateTypeId = patch?.triggerMandateTypeId ?? null;
  if (!hasTriggerRule && triggerMandateTypeId !== null) invalid();
  return { hasTriggerRule, triggerMandateTypeId };
}

const ENABLE_DIRECTORY_KEYS = new Set(['frequency', 'has_trigger_rule', 'trigger_mandate_type_id']);
function enableWorkDirectoryInput(input: Json): { frequency?: string } & TriggerOptions {
  if (input === null) return { hasTriggerRule: false, triggerMandateTypeId: null };
  if (!isPlainRecord(input)) invalid();
  assertAllowedKeys(input, ENABLE_DIRECTORY_KEYS);
  const frequency = input.frequency !== undefined ? parseFrequencyValue(input.frequency) : undefined;
  return { frequency, ...parseEnableTriggerOptions(input) };
}

const CHANGE_ACTION_KEYS = new Set(['action', 'frequency', 'has_trigger_rule', 'trigger_mandate_type_id']);
function sourceActionInput(draft: SettingsDraft): SourceActionInput {
  const input = draft.input;
  if (!isPlainRecord(input)) invalid();
  assertAllowedKeys(input, CHANGE_ACTION_KEYS);
  const action = input.action;
  if (action !== 'modify' && action !== 'pause' && action !== 'resume' && action !== 'disconnect') invalid();
  if (action === 'modify') {
    const frequency = input.frequency !== undefined ? parseFrequencyValue(input.frequency) : undefined;
    const trigger = parseOptionalTriggerPatch(input);
    if (frequency === undefined && trigger === undefined) invalid();
    return { action, frequency, trigger };
  }
  if (input.frequency !== undefined || input.has_trigger_rule !== undefined || input.trigger_mandate_type_id !== undefined) {
    invalid();
  }
  return { action };
}

const ENABLE_GITHUB_KEYS = new Set([
  'credential_ref',
  'repo',
  'branch',
  'path',
  'frequency',
  'has_trigger_rule',
  'trigger_mandate_type_id',
]);
function githubInput(draft: SettingsDraft): GithubInput {
  const input = draft.input;
  if (!isPlainRecord(input)) invalid();
  assertAllowedKeys(input, ENABLE_GITHUB_KEYS);
  for (const key of ['credential_ref', 'repo', 'branch', 'path'] as const) {
    if (typeof input[key] !== 'string' || !(input[key] as string).trim()) invalid();
  }
  const frequency = input.frequency !== undefined ? parseFrequencyValue(input.frequency) : 'poll';
  const trigger = parseEnableTriggerOptions(input);
  return {
    credential_ref: (input.credential_ref as string).trim(),
    repo: (input.repo as string).trim(),
    branch: (input.branch as string).trim(),
    path: (input.path as string).trim(),
    frequency,
    has_trigger_rule: trigger.hasTriggerRule,
    trigger_mandate_type_id: trigger.triggerMandateTypeId,
  };
}

function githubTarget(input: Pick<GithubInput, 'repo' | 'branch' | 'path'>): string {
  return `github://${input.repo}@${input.branch}/${input.path}`;
}

function githubDraft(input: GithubInput): SourceDraft {
  return {
    type: 'github' as const,
    target: githubTarget(input),
    repo: input.repo,
    branch: input.branch,
    path: input.path,
    credentialRef: input.credential_ref,
    frequency: input.frequency,
    history: 'none' as const,
    hasTriggerRule: input.has_trigger_rule,
    triggerMandateTypeId: input.trigger_mandate_type_id,
  };
}

function checkedSource<T>(read: () => T): T {
  try { return read(); } catch (error) { return throwSourceError(error); }
}

function throwSourceError(error: unknown): never {
  if (!(error instanceof Error)) throw error;
  if (['SOURCE_NOT_FOUND', 'SOURCE_TARGET_OUTSIDE_SCOPE', 'SOURCE_ROOT_TAKEN'].includes(error.message)) forbidden();
  if (['SOURCE_SCOPE_INVALID', 'SOURCE_FREQUENCY_INVALID',
    'SOURCE_TARGET_INVALID', 'SOURCE_TRIGGER_MANDATE_INVALID'].includes(error.message)) invalid();
  throw error;
}

function blockedChange(error: unknown): never {
  if (error instanceof ApiError || (error instanceof Error &&
      ['SOURCE_TARGET_OUTSIDE_SCOPE', 'SOURCE_ROOT_TAKEN', 'SOURCE_REVISION_CONFLICT', 'SOURCE_DISCONNECTED',
        'SOURCE_TARGET_INVALID', 'DIRECTORY_READER_UNAVAILABLE',
        'SOURCE_TRIGGER_MANDATE_INVALID', 'CREDENTIAL_NOT_FOUND', 'GITHUB_CREDENTIAL_REQUIRED',
        'GITHUB_CREDENTIAL_UNAVAILABLE', 'GITHUB_PATH_MISSING'].includes(error.message))) {
    throw new SettingsApplyBlocked('source_binding_changed');
  }
  throw error;
}

function invalid(): never { throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_settings_input' }); }
function forbidden(): never { throw new ApiError(403, 'FORBIDDEN', { reason: 'source_settings_scope' }); }
function stale(): never { throw new ApiError(409, 'VALIDATION_STALE', { reason: 'source_preview_changed' }); }
