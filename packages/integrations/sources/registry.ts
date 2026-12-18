import { createHash } from 'node:crypto';
import { analyzeSource, recordSuggestions } from './suggestions.js';
import { realpath, stat } from 'node:fs/promises';
import { posix, resolve, sep } from 'node:path';
import { canonicalPayload } from '@patrick/contracts';
import { validGithubBranch, validGithubRepo } from '@patrick/contracts/resources';
import { appendDomainEvent, assertRecoveryWriteAllowed, withImmediateTransaction, type BlobStore, type SqliteDatabase } from '@patrick/storage';
import { listDirectory, listSamples, readDirectoryFile, readDirectoryObject, samplePath, stabilityDecision, type StabilitySample } from './directory.js';
import { assertDirectoryReaderAvailable } from './directory-capability.js';
import { listSamples as listGithubFixtureSamples, scanDirectory as scanGithubFixture } from './github-fixture-directory.js';
export { directoryReaderCapability } from './directory-capability.js';
import {
  approvedGithubPath,
  classifyGithubPayload,
  githubBlobId,
  normalizeGithubPath,
  readApprovedGithubObject,
  verifyGithubSignature,
  type GithubApiPort,
  type GithubScope,
  type GithubTreeEntry,
} from './github.js';

export type Principal = {
  accountId: string;
  dataDomain: string;
};

type ConnectorType = 'github' | 'directory';
export type SourceDraft = {
  type: ConnectorType;
  target: string;
  repo?: string;
  branch?: string;
  path?: string;
  excludes?: readonly string[];
  credentialRef?: string | null;
  frequency?: string;
  history?: 'none' | 'backfill';
  hasTriggerRule?: boolean;
  triggerMandateTypeId?: string | null;
};

export type SourceScope = {
  repo: string | null;
  branch: string | null;
  path: string | null;
  root: string | null;
  excludes: string[];
};

export type SourcePreview = {
  sourceId: string | null;
  scope: SourceScope;
  samples: Array<{ locator: string; byteLength: number }>;
  draftHash: string;
  baseline: string;
  identity: { accountId: string; dataDomain: string; connectorType: ConnectorType; physicalRoot: string };
  expiresAt: string;
  normalizedTarget: string;
  physicalRoot: string;
};

export type CollectionKind = 'enable' | 'first_collection' | 'success' | 'failure' | 'pause' | 'withdraw';

export type CollectionReceipt = {
  eventId: string;
  sourceId: string;
  configRevision: number;
  kind: CollectionKind;
  cursor: string;
  count: number;
  evidenceRef: string | null;
  observedAt: string;
  accepted: boolean;
  reason: string | null;
};

export type GithubWebhookInput = {
  sourceId: string;
  configRevision: number;
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string;
  secret: string;
};

export const sourceFrequencies = ['poll', '30m', '1h', '6h', '24h'] as const;
export type SourceOperation = 'modify' | 'pause' | 'resume' | 'disconnect';
export type SourceTriggerChange = {
  hasTriggerRule?: boolean;
  triggerMandateTypeId?: string | null;
};
type SourceEnableGuard = { draftHash: string; beforeWrite(): string };
type AsyncTracker = <T>(pending: Promise<T>) => Promise<T>;
type CollectionGuard = { signal: AbortSignal; isLive(): boolean; trackAsync?: AsyncTracker };
type PreviewGuard = { signal?: AbortSignal; assertLive(): void | Promise<void>; trackAsync?: AsyncTracker };

export type SourceRegistry = {
  detectSource(principal: Principal, draft: SourceDraft, guard?: PreviewGuard): Promise<SourcePreview>;
  enableSource(principal: Principal, draft: SourceDraft, guard?: SourceEnableGuard): Promise<CollectionReceipt>;
  /** Inspects a draft of any connector type. A directory draft resolves its root on disk. */
  inspectSourceDraft(principal: Principal, draft: SourceDraft): Promise<{ draftHash: string; sourceId: string | null; revision: number }>;
  describeSource(principal: Principal, sourceId: string): {
    revision: number; status: SourceStatus; frequency: string;
    binding: string; target: string; connectorType: ConnectorType; credentialRef: string | null;
    hasTriggerRule: boolean; triggerMandateTypeId: string | null;
  };
  changeSource(principal: Principal, sourceId: string, operation: SourceOperation, expectedRevision: number,
    frequency: string | undefined, beforeWrite: () => string, trigger?: SourceTriggerChange): { changed: boolean; revision: number; status: SourceStatus };
  pauseSource(sourceId: string): Promise<CollectionReceipt>;
  collectSource(sourceId: string, configRevision: number, guard?: CollectionGuard): Promise<CollectionReceipt>;
  ingestGithubWebhook(input: GithubWebhookInput): Promise<CollectionReceipt>;
  wakeDirectory(sourceId: string, relativePath: string): Promise<{ read: boolean; receipt: CollectionReceipt | null }>;
};

export type RegistryOptions = {
  /** Trusted in-process owner retains actual port work beyond logical cancellation. */
  trackAsync?: AsyncTracker;
  blobs: BlobStore;
  now?: () => string;
  githubFixtureRoot?: string;
  /** The live GitHub reader. Without it the connector stays on the fixture tree. */
  githubApi?: GithubApiPort;
  /** The provider that holds the GitHub token a source references. */
  credentials?: { resolve(reference: string): Uint8Array | null };
  beforeCursorCommit?: () => void;
};

type SourceStatus = 'enabled' | 'paused' | 'offline' | 'placeholder' | 'disconnected';

type SourceRecord = {
  source_id: string;
  account_id: string;
  data_domain: string;
  connector_type: ConnectorType;
  normalized_target: string;
  physical_root: string;
  scope_json: string;
  excludes_json: string;
  credential_ref: string | null;
  frequency: string;
  history: 'none' | 'backfill';
  has_trigger_rule: number;
  enabled: number;
  status: SourceStatus;
  config_revision: number;
  schema_version: string;
  created_at: string;
  updated_at: string;
};

type CursorRecord = {
  cursor: string;
  phase: string;
  config_revision: number;
  sweep_count: number;
  updated_at: string;
};

type NormalizedDraft = {
  connectorType: ConnectorType;
  normalizedTarget: string;
  physicalRoot: string;
  scope: SourceScope;
  excludes: string[];
  credentialRef: string | null;
  frequency: string;
  history: 'none' | 'backfill';
  hasTriggerRule: boolean;
  triggerMandateTypeId: string | null;
};

type PendingObject = { locator: string; byteLength: number; hash: string; findings: ReturnType<typeof analyzeSource> };
type DirectorySnapshot = { source: SourceRecord; cursor: CursorRecord; generation: number };

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const SCHEMA_VERSION = '1.0';

export function createSourceRegistry(db: SqliteDatabase, options: RegistryOptions): SourceRegistry {
  const now = options.now ?? (() => new Date().toISOString());
  const stable = new Map<string, StabilitySample>();
  const githubDownloads = new Map<string, string>();

  function clock(): string {
    return now();
  }

  function load(sourceId: string): SourceRecord | undefined {
    return db.prepare(`SELECT source_id, account_id, data_domain, connector_type, normalized_target, physical_root,
      scope_json, excludes_json, credential_ref, frequency, history, has_trigger_rule, enabled, status,
      config_revision, schema_version, created_at, updated_at
      FROM source_configs WHERE source_id = ? AND connector_type IN ('github','directory')`).get(sourceId) as SourceRecord | undefined;
  }

  function loadCursor(sourceId: string): CursorRecord {
    const row = db.prepare(`SELECT cursor, phase, config_revision, sweep_count, updated_at
      FROM source_cursors WHERE source_id = ?`).get(sourceId) as CursorRecord | undefined;
    if (!row) throw new Error('SOURCE_CURSOR_MISSING');
    return row;
  }

  function rejected(source: Pick<SourceRecord, 'source_id' | 'config_revision'> | undefined, sourceId: string, configRevision: number, cursor: string, reason: string,
    observedAt = clock()): CollectionReceipt {
    return {
      eventId: '',
      sourceId: source?.source_id ?? sourceId,
      configRevision: source?.config_revision ?? configRevision,
      kind: 'failure',
      cursor,
      count: 0,
      evidenceRef: null,
      observedAt,
      accepted: false,
      reason,
    };
  }

  function statusReason(status: SourceStatus | undefined): string {
    if (status === 'offline') return 'OFFLINE';
    if (status === 'placeholder') return 'PLACEHOLDER';
    if (status === 'disconnected') return 'DISCONNECTED';
    return 'PAUSED';
  }

  function setStatus(sourceId: string, status: SourceStatus, directory?: DirectorySnapshot): CollectionReceipt {
    return withImmediateTransaction(db, () => {
      const current = load(sourceId);
      if (!current) throw new Error('SOURCE_NOT_FOUND');
      const cursor = loadCursor(sourceId);
      if (directory) {
        const live = finalCollection(directory.source, directory.source.config_revision, clock());
        if (isReceipt(live)) return live;
        if (directoryGeneration(live.source) !== directory.generation) {
          return rejected(live.source, sourceId, live.source.config_revision, cursor.cursor, 'STALE_COLLECTION');
        }
      }
      if (current.status === status) return rejected(current, sourceId, current.config_revision, cursor.cursor, statusReason(status));
      const next = current.config_revision + 1;
      const observedAt = clock();
      const info = db.prepare(`UPDATE source_configs
        SET status = ?, enabled = 0, config_revision = ?, updated_at = ?
        WHERE source_id = ? AND config_revision = ?`).run(status, next, observedAt, sourceId, current.config_revision);
      if (info.changes !== 1) throw new Error('SOURCE_REVISION_CONFLICT');
      insertVersion(db, { ...current, config_revision: next, status, enabled: 0, created_at: observedAt });
      const kind: CollectionKind = status === 'paused' ? 'pause' : 'failure';
      const accepted = status === 'paused';
      const reason = status === 'paused' ? null : statusReason(status);
      const eventId = `${status}:${sourceId}:${next}`;
      insertReceipt(db, {
        eventId,
        sourceId,
        configRevision: next,
        kind,
        cursor: cursor.cursor,
        count: 0,
        evidenceRef: null,
        observedAt,
        accepted,
        reason,
      });
      return {
        eventId,
        sourceId,
        configRevision: next,
        kind,
        cursor: cursor.cursor,
        count: 0,
        evidenceRef: null,
        observedAt,
        accepted,
        reason,
      };
    });
  }

  function gate(sourceId: string, configRevision: number): { source: SourceRecord; cursor: CursorRecord } | CollectionReceipt {
    const source = load(sourceId);
    if (!source) throw new Error('SOURCE_NOT_FOUND');
    assertRecoveryWriteAllowed(db, source.data_domain);
    const cursor = loadCursor(sourceId);
    if (source.status !== 'enabled') return rejected(source, sourceId, configRevision, cursor.cursor, statusReason(source.status));
    if (source.config_revision !== configRevision) return rejected(source, sourceId, configRevision, cursor.cursor, 'STALE_REVISION');
    return { source, cursor };
  }

  function finalCollection(source: SourceRecord, configRevision: number, observedAt: string): { source: SourceRecord; cursor: CursorRecord } | CollectionReceipt {
    const current = load(source.source_id);
    const cursor = loadCursor(source.source_id);
    if (!current || current.status !== 'enabled') {
      return rejected(current, source.source_id, configRevision, cursor.cursor, statusReason(current?.status), observedAt);
    }
    assertRecoveryWriteAllowed(db, current.data_domain);
    if (current.config_revision !== configRevision) {
      return rejected(current, source.source_id, configRevision, cursor.cursor, 'STALE_REVISION', observedAt);
    }
    if (canonicalPayload(current) !== canonicalPayload(source)) {
      return rejected(current, current.source_id, current.config_revision, cursor.cursor, 'SOURCE_IDENTITY_CHANGED', observedAt);
    }
    return { source: current, cursor };
  }

  function isReceipt(value: { source: SourceRecord; cursor: CursorRecord } | CollectionReceipt): value is CollectionReceipt {
    return 'accepted' in value;
  }

  function directoryGeneration(source: SourceRecord): number {
    const row = db.prepare(`SELECT commit_generation FROM directory_commit_generations
      WHERE source_id=? AND account_id=? AND data_domain=? AND connector_type='directory'`)
      .get(source.source_id, source.account_id, source.data_domain) as { commit_generation: number } | undefined;
    if (!row || !Number.isSafeInteger(row.commit_generation) || row.commit_generation < 0) {
      throw new Error('SOURCE_GENERATION_MISSING');
    }
    return row.commit_generation;
  }

  function directorySnapshot(source: SourceRecord, configRevision: number): DirectorySnapshot | CollectionReceipt {
    return withImmediateTransaction(db, () => {
      const live = finalCollection(source, configRevision, clock());
      if (isReceipt(live)) return live;
      return { ...live, generation: directoryGeneration(live.source) };
    });
  }

  async function normalize(principal: Principal, draft: SourceDraft): Promise<NormalizedDraft> {
    if (draft.type === 'directory') assertDirectoryReaderAvailable();
    if (!principal.accountId || !principal.dataDomain) throw new Error('SOURCE_PRINCIPAL_INVALID');
    assertNoCredential(draft.target);
    if (draft.credentialRef) assertNoCredential(draft.credentialRef);
    const excludes = [...new Set(draft.excludes ?? [])].sort();
    const frequency = draft.frequency ?? 'poll';
    const history = draft.history ?? 'none';
    if (history !== 'none' && history !== 'backfill') throw new Error('SOURCE_HISTORY_INVALID');
    const hasTriggerRule = draft.hasTriggerRule ?? false;
    const triggerMandateTypeId = draft.triggerMandateTypeId ?? null;
    if (draft.type === 'directory') {
      const root = await realpath(draft.target);
      const info = await stat(root);
      if (!info.isDirectory()) throw new Error('SOURCE_TARGET_INVALID');
      const scope: SourceScope = { repo: null, branch: null, path: null, root, excludes };
      return {
        connectorType: 'directory',
        normalizedTarget: root,
        physicalRoot: root,
        scope,
        excludes,
        credentialRef: draft.credentialRef ?? null,
        frequency,
        history,
        hasTriggerRule,
        triggerMandateTypeId,
      };
    }
    if (draft.type !== 'github') throw new Error('SOURCE_TYPE_INVALID');
    if (draft.repo) assertNoCredential(draft.repo);
    if (draft.branch) assertNoCredential(draft.branch);
    if (draft.path) assertNoCredential(draft.path);
    if (!draft.repo || !validGithubRepo(draft.repo) || !draft.branch || !validGithubBranch(draft.branch) || !draft.path) {
      throw new Error('SOURCE_TARGET_INVALID');
    }
    const path = draft.path === '.' ? '.' : normalizeGithubPath(draft.path);
    const branch = normalizeGithubPath(draft.branch);
    if (!path || !branch) throw new Error('SOURCE_TARGET_INVALID');
    const physicalRoot = `github://${draft.repo}@${branch}/${path}`;
    const scope: SourceScope = { repo: draft.repo, branch, path, root: null, excludes };
    return {
      connectorType: 'github',
      normalizedTarget: physicalRoot,
      physicalRoot,
      scope,
      excludes,
      credentialRef: draft.credentialRef ?? null,
      frequency,
      history,
      hasTriggerRule,
      triggerMandateTypeId,
    };
  }

  function sameRoot(principal: Principal, normalized: NormalizedDraft) {
    const existing = findRoot(normalized.physicalRoot);
    if (existing && (existing.account_id !== principal.accountId || existing.data_domain !== principal.dataDomain ||
        existing.connector_type !== normalized.connectorType)) {
      throw new Error('SOURCE_ROOT_TAKEN');
    }
    return existing;
  }

  /** Reads a source of any connector type that belongs to the principal. */
  function scopedSource(principal: Principal, sourceId: string) {
    const row = load(sourceId);
    if (!row || !['github', 'directory'].includes(row.connector_type) || row.account_id !== principal.accountId || row.data_domain !== principal.dataDomain) {
      throw new Error('SOURCE_NOT_FOUND');
    }
    return { ...row, connector_type: row.connector_type };
  }

  function findRoot(physicalRoot: string): SourceRecord | undefined {
    const row = db.prepare('SELECT source_id FROM source_configs WHERE physical_root = ?').get(physicalRoot) as { source_id: string } | undefined;
    return row ? load(row.source_id) : undefined;
  }

  function overlaps(physicalRoot: string): boolean {
    if (rootsConflict('SELECT physical_root FROM source_configs', physicalRoot)) return true;
    const vaults = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'vaults'").get();
    if (!vaults) return false;
    return rootsConflict('SELECT physical_root FROM vaults', physicalRoot);
  }

  function rootsConflict(sql: string, physicalRoot: string): boolean {
    const rows = db.prepare(sql).all() as { physical_root: string }[];
    return rows.some((row) => row.physical_root === physicalRoot || pathsOverlap(row.physical_root, physicalRoot));
  }

  async function scopedGithubTree(scope: GithubScope, token: string) {
    const api = options.githubApi;
    if (!api) throw new Error('GITHUB_API_REQUIRED');
    const entries = await api.listTree({ repo: scope.repo, branch: scope.branch, token });
    const matches = entries.filter((entry) => approvedGithubPath(scope, { ...scope, path: entry.path }) !== null);
    if (scope.path !== '.' && matches.length === 0) throw new Error('GITHUB_PATH_MISSING');
    return matches;
  }

  async function samplesFor(draft: NormalizedDraft): Promise<Array<{ locator: string; byteLength: number }>> {
    if (draft.connectorType === 'directory') {
      const root = draft.scope.root;
      if (!root) throw new Error('SOURCE_TARGET_INVALID');
      return (await listSamples(root, draft.excludes)).map((sample) => ({ locator: sample.relativePath, byteLength: sample.byteLength }));
    }
    const scope = githubScope(draft.scope);
    if (options.githubApi) {
      const entries = await scopedGithubTree(scope, githubToken(draft.credentialRef));
      return entries
        .filter((entry) => entry.type === 'blob' && !draft.excludes.includes(entry.path))
        .slice(0, 8)
        .map((entry) => ({ locator: entry.path, byteLength: entry.size }));
    }
    const root = githubRoot(scope);
    return (await listGithubFixtureSamples(root, draft.excludes)).map((sample) => ({
      locator: posix.join(scope.path, sample.relativePath),
      byteLength: sample.byteLength,
    }));
  }

  async function stageGithub(
    source: SourceRecord,
    scope: GithubScope,
    excludes: Set<string>,
    guard?: CollectionGuard,
  ) {
    const api = options.githubApi;
    if (!api) throw new Error('GITHUB_API_REQUIRED');
    const token = githubToken(source.credential_ref);
    const track: AsyncTracker = guard?.trackAsync ?? options.trackAsync ?? ((pending) => pending);
    const lost = () => guard && (guard.signal.aborted || !guard.isLive());
    if (lost()) return null;
    const entries = await track(api.listTree({ repo: scope.repo, branch: scope.branch, token }));
    if (lost()) return null;
    const onDisk = new Set<string>();
    const groups = new Map<string, { entry: GithubTreeEntry; paths: string[] }>();
    for (const entry of entries) {
      if (entry.type !== 'blob') continue;
      const relative = approvedGithubPath(scope, { ...scope, path: entry.path });
      if (!relative || excludes.has(relative)) continue;
      if (onDisk.has(relative)) throw new Error('GITHUB_RESPONSE_INVALID');
      onDisk.add(relative);
      const group = groups.get(entry.sha);
      if (group && entry.size !== group.entry.size) throw new Error('GITHUB_RESPONSE_INVALID');
      if (group) group.paths.push(relative);
      else groups.set(entry.sha, { entry, paths: [relative] });
    }
    type CachedBlob = { locator: string; content_hash: string; byte_length: number; source_id: string };
    const cached = db.prepare(`SELECT o.locator, r.content_hash, b.byte_length, c.source_id
      FROM source_configs c JOIN source_objects o USING(source_id)
      JOIN source_revisions r USING(source_id,object_id,observed_seq) JOIN blobs b ON b.sha256=r.content_hash
      WHERE c.account_id=? AND c.data_domain=? AND r.account_id=c.account_id AND r.data_domain=c.data_domain
        AND (c.source_id=? OR c.connector_type='directory') AND c.enabled=1 AND c.status='enabled' AND o.tombstone=0`)
      .iterate(source.account_id, source.data_domain, source.source_id) as IterableIterator<CachedBlob>;
    const byPath = new Map<string, CachedBlob>();
    for (const row of cached) {
      if (onDisk.has(row.locator) && (row.source_id === source.source_id || !byPath.has(row.locator))) byPath.set(row.locator, row);
    }
    const load = async (entry: GithubTreeEntry, paths: string[]) => {
      const pinned = /^[0-9a-f]{40}$/u.test(entry.sha);
      const key = `${source.source_id}:${source.config_revision}:${entry.sha}`;
      const hash = githubDownloads.get(key) ?? paths.map(path => byPath.get(path)).find(row => row?.byte_length === entry.size)?.content_hash;
      if (pinned && hash) {
        const bytes = await options.blobs.readBlob(hash).catch(() => null);
        if (bytes && bytes.byteLength === entry.size && githubBlobId(bytes) === entry.sha && sha256(bytes) === hash) {
          return { hash, byteLength: entry.size, bytes };
        }
      }
      if (lost()) return null;
      const bytes = await track(api.readBlob({ repo: scope.repo, sha: entry.sha, size: entry.size, token }));
      if (pinned && (bytes.byteLength !== entry.size || githubBlobId(bytes) !== entry.sha)) throw new Error('GITHUB_BLOB_MISMATCH');
      if (lost()) return null;
      assertSourceWrite(source.source_id);
      const stored = await options.blobs.putBlob(bytes);
      if (pinned) {
        if (githubDownloads.size >= 20_000) githubDownloads.delete(githubDownloads.keys().next().value!);
        githubDownloads.set(key, stored);
      }
      return { hash: stored, byteLength: bytes.byteLength, bytes };
    };
    const changed: PendingObject[] = [];
    const pending = [...groups.values()];
    for (let index = 0; index < pending.length;) {
      if (lost()) return null;
      const batch = pending.slice(index, index + 4);
      if (batch.some(group => group.entry.size > 4 * 1024 * 1024)) batch.splice(1);
      const results = await Promise.allSettled(batch.map(group => load(group.entry, group.paths)));
      for (const [offset, result] of results.entries()) {
        if (result.status === 'rejected') throw result.reason;
        if (!result.value) return null;
        for (const locator of batch[offset]!.paths) {
          const prior = byPath.get(locator);
          if (prior?.source_id !== source.source_id || prior.content_hash !== result.value.hash) {
            const { hash, byteLength, bytes } = result.value;
            changed.push({ locator, hash, byteLength, findings: analyzeSource(locator, bytes) });
          }
        }
      }
      index += batch.length;
    }
    return { changed, onDisk, unstable: new Set<string>() };
  }

  /** Resolves the token of a GitHub source from the credential provider. */
  function githubToken(credentialRef: string | null): string {
    const secret = credentialRef
      ? options.credentials?.resolve(credentialRef)
      : options.credentials?.resolve('env:GITHUB_TOKEN');
    if (!secret) {
      if (!credentialRef) throw new Error('GITHUB_CREDENTIAL_REQUIRED');
      throw new Error('GITHUB_CREDENTIAL_UNAVAILABLE');
    }
    const token = Buffer.from(secret).toString('utf8').trim();
    if (!token) throw new Error('GITHUB_CREDENTIAL_UNAVAILABLE');
    return token;
  }

  function loadTriggerMandateTypeId(sourceId: string): string | null {
    const row = db.prepare('SELECT mandate_type_id FROM source_trigger_rules WHERE source_id = ?')
      .get(sourceId) as { mandate_type_id: string } | undefined;
    return row?.mandate_type_id ?? null;
  }

  function assertTriggerMandateType(principal: Principal, mandateTypeId: string | null): void {
    if (mandateTypeId === null) return;
    if (!mandateTypeId.trim() || mandateTypeId.length > 160) throw new Error('SOURCE_TRIGGER_MANDATE_INVALID');
    const row = db.prepare(`SELECT 1 AS present FROM mandate_types
      WHERE type_id = ? AND account_id = ? AND data_domain = ?`).get(
      mandateTypeId,
      principal.accountId,
      principal.dataDomain,
    );
    if (!row) throw new Error('SOURCE_TRIGGER_MANDATE_INVALID');
  }

  function githubRoot(scope: GithubScope): string {
    if (!options.githubFixtureRoot) throw new Error('GITHUB_FIXTURE_REQUIRED');
    return resolve(options.githubFixtureRoot, scope.repo, scope.branch, scope.path);
  }

  function previewFor(principal: Principal, draft: NormalizedDraft, sourceId: string | null): SourcePreview {
    const draftHash = hashDraft(principal, draft);
    return {
      sourceId,
      scope: draft.scope,
      samples: [],
      draftHash,
      baseline: `baseline:${draftHash}`,
      identity: {
        accountId: principal.accountId,
        dataDomain: principal.dataDomain,
        connectorType: draft.connectorType,
        physicalRoot: draft.physicalRoot,
      },
      expiresAt: new Date(Date.parse(clock()) + PREVIEW_TTL_MS).toISOString(),
      normalizedTarget: draft.normalizedTarget,
      physicalRoot: draft.physicalRoot,
    };
  }

  function receiptForExisting(source: SourceRecord): CollectionReceipt {
    const cursor = loadCursor(source.source_id);
    return {
      eventId: `enable:${source.source_id}:${source.config_revision}`,
      sourceId: source.source_id,
      configRevision: source.config_revision,
      kind: 'enable',
      cursor: cursor.cursor,
      count: 0,
      evidenceRef: null,
      observedAt: clock(),
      accepted: true,
      reason: null,
    };
  }

  function latestHash(sourceId: string, locator: string): string | null {
    const row = db.prepare(`SELECT source_revisions.content_hash AS content_hash
      FROM source_revisions
      JOIN source_objects ON source_objects.source_id = source_revisions.source_id
        AND source_objects.object_id = source_revisions.object_id
      WHERE source_objects.source_id = ? AND source_objects.locator = ? AND source_revisions.tombstone = 0
      ORDER BY source_revisions.observed_seq DESC LIMIT 1`).get(sourceId, locator) as { content_hash: string | null } | undefined;
    return row?.content_hash ?? null;
  }

  function assertSourceWrite(sourceId: string): void {
    const source = load(sourceId);
    if (!source) throw new Error('SOURCE_NOT_FOUND');
    assertRecoveryWriteAllowed(db, source.data_domain);
  }

  async function stage(sourceId: string, files: Array<{ locator: string; stable: boolean; bytes?: Uint8Array }>): Promise<{
    changed: PendingObject[];
    onDisk: Set<string>;
    unstable: Set<string>;
  }> {
    const changed: PendingObject[] = [];
    const onDisk = new Set<string>();
    const unstable = new Set<string>();
    for (const file of files) {
      if (!file.stable || !file.bytes) {
        unstable.add(file.locator);
        continue;
      }
      onDisk.add(file.locator);
      const hash = sha256(file.bytes);
      const existing = db.prepare('SELECT tombstone FROM source_objects WHERE source_id = ? AND locator = ?').get(
        sourceId,
        file.locator,
      ) as { tombstone: number } | undefined;
      if ((!existing || existing.tombstone === 0) && latestHash(sourceId, file.locator) === hash) continue;
      assertSourceWrite(sourceId);
      await options.blobs.putBlob(file.bytes);
      changed.push({ locator: file.locator, byteLength: file.bytes.byteLength, hash, findings: analyzeSource(file.locator, file.bytes) });
    }
    return { changed, onDisk, unstable };
  }

  function commitSweep(input: {
    source: SourceRecord;
    configRevision: number;
    changed: PendingObject[];
    onDisk: Set<string>;
    unstable: Set<string>;
    confirmDeletes: boolean;
    deliveryId?: string;
    evidenceRef: string | null;
    guard?: CollectionGuard;
    directoryGeneration?: number;
  }): CollectionReceipt {
    return withImmediateTransaction(db, () => {
      options.beforeCursorCommit?.();
      const observedAt = clock();
      const leaseLive = !input.guard || (input.guard.isLive() && !input.guard.signal.aborted);
      const live = finalCollection(input.source, input.configRevision, observedAt);
      if (isReceipt(live)) return live;
      const { source: current, cursor } = live;
      if (!leaseLive) {
        return rejected(current, current.source_id, current.config_revision, cursor.cursor, 'SOURCE_LEASE_CHANGED', observedAt);
      }
      if (current.connector_type === 'directory') {
        if (input.directoryGeneration === undefined) throw new Error('SOURCE_GENERATION_MISSING');
        const generation = directoryGeneration(current);
        if (generation !== input.directoryGeneration) {
          return rejected(current, current.source_id, current.config_revision, cursor.cursor, 'STALE_COLLECTION', observedAt);
        }
        if (generation === Number.MAX_SAFE_INTEGER) throw new Error('SOURCE_GENERATION_EXHAUSTED');
        const advanced = db.prepare(`UPDATE directory_commit_generations SET commit_generation=commit_generation+1
          WHERE source_id=? AND account_id=? AND data_domain=? AND commit_generation=?`)
          .run(current.source_id, current.account_id, current.data_domain, generation);
        if (advanced.changes !== 1) throw new Error('SOURCE_GENERATION_CONFLICT');
      }
      if (input.deliveryId) {
        const duplicate = db.prepare('SELECT 1 AS ok FROM webhook_deliveries WHERE event_id = ?').get(input.deliveryId);
        if (duplicate) return rejected(current, input.source.source_id, input.configRevision, cursor.cursor, 'DUPLICATE_EVENT', observedAt);
      }
      let count = 0;
      for (const object of input.changed) {
        if (applyContent(current, object, observedAt)) count += 1;
      }
      let withdrew = false;
      if (input.confirmDeletes) withdrew = confirmMissing(current, input.onDisk, input.unstable, observedAt);
      const prior = db.prepare(`SELECT COUNT(*) AS n FROM collection_receipts
        WHERE source_id = ? AND accepted = 1 AND kind IN ('first_collection', 'success')`).get(current.source_id) as { n: number };
      const kind: CollectionKind = withdrew ? 'withdraw' : prior.n === 0 ? 'first_collection' : 'success';
      const phase = prior.n === 0 ? 'first_collected' : 'advanced';
      const advancesSweep = input.confirmDeletes && !input.deliveryId;
      const sweepCount = advancesSweep ? cursor.sweep_count + 1 : cursor.sweep_count;
      const cursorText = input.deliveryId
        ? `delivery:${input.deliveryId}`
        : advancesSweep
          ? `sweep:${sweepCount}`
          : cursor.cursor;
      db.prepare(`UPDATE source_cursors
        SET config_revision = ?, cursor = ?, phase = ?, sweep_count = ?, updated_at = ?
        WHERE source_id = ?`).run(current.config_revision, cursorText, phase, sweepCount, observedAt, current.source_id);
      const partialSeq = db.prepare('SELECT COUNT(*) AS n FROM collection_receipts WHERE source_id = ?').get(current.source_id) as {
        n: number;
      };
      const eventId = input.deliveryId
        ?? (advancesSweep
          ? `collect:${current.source_id}:${current.config_revision}:sweep:${sweepCount}`
          : `collect:${current.source_id}:${current.config_revision}:partial:${partialSeq.n + 1}`);
      const evidenceRef = input.evidenceRef ?? (input.changed[0] ? input.changed[0].hash : null);
      insertReceipt(db, {
        eventId,
        sourceId: current.source_id,
        configRevision: current.config_revision,
        kind,
        cursor: cursorText,
        count,
        evidenceRef,
        observedAt,
        accepted: true,
        reason: null,
      });
      if (input.deliveryId) rememberDelivery(current.source_id, input.deliveryId, observedAt);
      return {
        eventId,
        sourceId: current.source_id,
        configRevision: current.config_revision,
        kind,
        cursor: cursorText,
        count,
        evidenceRef,
        observedAt,
        accepted: true,
        reason: null,
      };
    });
  }

  function recordRevisionProvenance(source: SourceRecord, revisionId: string): void {
    db.prepare(`INSERT INTO source_revision_provenance (revision_id, source_id, config_revision, account_id, data_domain)
      VALUES (?, ?, ?, ?, ?)`).run(revisionId, source.source_id, source.config_revision, source.account_id, source.data_domain);
  }

  function applyContent(source: SourceRecord, object: PendingObject, observedAt: string): boolean {
    db.prepare('INSERT INTO blobs (sha256, byte_length, created_at) VALUES (?, ?, ?) ON CONFLICT(sha256) DO NOTHING').run(
      object.hash,
      object.byteLength,
      observedAt,
    );
    const existing = db.prepare('SELECT object_id, observed_seq, tombstone FROM source_objects WHERE source_id = ? AND locator = ?').get(
      source.source_id,
      object.locator,
    ) as { object_id: string; observed_seq: number; tombstone: number } | undefined;
    if (existing && existing.tombstone === 0 && latestHash(source.source_id, object.locator) === object.hash) return false;
    const objectId = existing?.object_id ?? objectIdFor(source.source_id, object.locator);
    const seq = (existing?.observed_seq ?? 0) + 1;
    if (!existing) {
      db.prepare(`INSERT INTO source_objects (source_id, object_id, locator, trust_class, tombstone, observed_seq)
        VALUES (?, ?, ?, 'connector', 0, ?)`).run(source.source_id, objectId, object.locator, seq);
    } else {
      db.prepare('UPDATE source_objects SET tombstone = 0, observed_seq = ? WHERE source_id = ? AND object_id = ?').run(seq, source.source_id, objectId);
    }
    const revisionId = `rev_${objectId}_${seq}`;
    db.prepare(`INSERT INTO source_revisions (
      source_id, object_id, observed_seq, revision_id, content_hash, trust_class, tombstone,
      account_id, data_domain, schema_version, created_at
    ) VALUES (?, ?, ?, ?, ?, 'connector', 0, ?, ?, ?, ?)`).run(
      source.source_id,
      objectId,
      seq,
      revisionId,
      object.hash,
      source.account_id,
      source.data_domain,
      SCHEMA_VERSION,
      observedAt,
    );
    recordRevisionProvenance(source, revisionId);
    recordSuggestions(db, source.source_id, objectId, revisionId, object.findings, observedAt);
    return true;
  }

  function confirmMissing(source: SourceRecord, onDisk: Set<string>, unstable: Set<string>, observedAt: string): boolean {
    const objects = db.prepare('SELECT object_id, locator, tombstone, observed_seq FROM source_objects WHERE source_id = ?').all(source.source_id) as Array<{
      object_id: string;
      locator: string;
      tombstone: number;
      observed_seq: number;
    }>;
    let withdrew = false;
    for (const object of objects) {
      if (object.tombstone === 1) continue;
      if (onDisk.has(object.locator) || unstable.has(object.locator)) {
        db.prepare('DELETE FROM delete_sweeps WHERE source_id = ? AND object_id = ?').run(source.source_id, object.object_id);
        continue;
      }
      const prior = db.prepare('SELECT missing_streak FROM delete_sweeps WHERE source_id = ? AND object_id = ?').get(source.source_id, object.object_id) as { missing_streak: number } | undefined;
      const streak = (prior?.missing_streak ?? 0) + 1;
      db.prepare(`INSERT INTO delete_sweeps (source_id, object_id, missing_streak) VALUES (?, ?, ?)
        ON CONFLICT(source_id, object_id) DO UPDATE SET missing_streak = excluded.missing_streak`).run(source.source_id, object.object_id, streak);
      if (streak >= 2) {
        withdrawObject(source, object, observedAt);
        withdrew = true;
      }
    }
    return withdrew;
  }

  function withdrawObject(source: SourceRecord, object: { object_id: string; observed_seq: number }, observedAt: string): void {
    const seq = object.observed_seq + 1;
    db.prepare('UPDATE source_objects SET tombstone = 1, observed_seq = ? WHERE source_id = ? AND object_id = ?').run(seq, source.source_id, object.object_id);
    const revisionId = `rev_${object.object_id}_${seq}`;
    db.prepare(`INSERT INTO source_revisions (
      source_id, object_id, observed_seq, revision_id, content_hash, trust_class, tombstone,
      account_id, data_domain, schema_version, created_at
    ) VALUES (?, ?, ?, ?, NULL, 'connector', 1, ?, ?, ?, ?)`).run(
      source.source_id,
      object.object_id,
      seq,
      revisionId,
      source.account_id,
      source.data_domain,
      SCHEMA_VERSION,
      observedAt,
    );
    recordRevisionProvenance(source, revisionId);
    const checkId = `dep_${object.object_id}_${seq}`;
    db.prepare(`INSERT INTO dependency_checks (check_id, source_id, object_id, observed_seq, reason, created_at)
      VALUES (?, ?, ?, ?, 'source_withdrawn', ?)`).run(checkId, source.source_id, object.object_id, seq, observedAt);
    appendDomainEvent(db, {
      eventId: `dep:${checkId}`,
      aggregateId: object.object_id,
      aggregateVersion: seq,
      accountId: source.account_id,
      dataDomain: source.data_domain,
      payload: { kind: 'withdraw', objectId: object.object_id, observedSeq: seq },
      destination: 'source-dependency',
    });
  }

  function rememberDelivery(sourceId: string, deliveryId: string, observedAt: string): void {
    db.prepare('INSERT INTO webhook_deliveries (event_id, source_id, received_at) VALUES (?, ?, ?)').run(deliveryId, sourceId, observedAt);
  }

  function recordIgnored(source: SourceRecord, deliveryId: string, reason: string): CollectionReceipt {
    return withImmediateTransaction(db, () => {
      const duplicate = db.prepare('SELECT 1 AS ok FROM webhook_deliveries WHERE event_id = ?').get(deliveryId);
      if (duplicate) return rejected(source, source.source_id, source.config_revision, loadCursor(source.source_id).cursor, 'DUPLICATE_EVENT');
      const observedAt = clock();
      const live = finalCollection(source, source.config_revision, observedAt);
      if (isReceipt(live)) return live;
      rememberDelivery(live.source.source_id, deliveryId, observedAt);
      return rejected(live.source, source.source_id, live.source.config_revision, live.cursor.cursor, reason, observedAt);
    });
  }

  function recordCollectionFailure(source: SourceRecord, configRevision: number, reason: string, guard?: CollectionGuard) {
    return withImmediateTransaction(db, () => {
      const observedAt = clock();
      const leaseLive = !guard || (guard.isLive() && !guard.signal.aborted);
      const live = finalCollection(source, configRevision, observedAt);
      if (isReceipt(live)) return live;
      if (!leaseLive) {
        return rejected(live.source, source.source_id, configRevision, live.cursor.cursor, 'SOURCE_LEASE_CHANGED', observedAt);
      }
      const prior = db.prepare('SELECT COUNT(*) AS n FROM collection_receipts WHERE source_id=?').get(source.source_id) as { n: number };
      const failed = { ...rejected(live.source, source.source_id, configRevision, live.cursor.cursor, reason, observedAt),
        eventId: `collect:${source.source_id}:${configRevision}:failure:${prior.n + 1}` };
      insertReceipt(db, failed);
      return failed;
    });
  }

  async function collectFiles(source: SourceRecord, configRevision: number, guard?: CollectionGuard): Promise<CollectionReceipt> {
    const scope = parseScope(source.scope_json);
    const excludes = JSON.parse(source.excludes_json) as string[];
    const guardLost = () => Boolean(guard && (guard.signal.aborted || !guard.isLive()));
    const leaseRejected = () => rejected(source, source.source_id, configRevision, loadCursor(source.source_id).cursor, 'SOURCE_LEASE_CHANGED');
    if (source.connector_type === 'github') {
      const github = githubScope(scope);
      if (guardLost()) return leaseRejected();
      if (options.githubApi) {
        const staged = await stageGithub(source, github, new Set(excludes), guard).catch(error => {
          if (!guardLost()) {
            const reason = error instanceof Error && /^GITHUB_(?:API_STATUS_\d{3}|BLOB_TOO_LARGE|BLOB_MISMATCH|TREE_TRUNCATED|TREE_TOO_LARGE|CREDENTIAL_UNAVAILABLE)$/u.test(error.message)
              ? error.message : 'GITHUB_COLLECTION_FAILED';
            recordCollectionFailure(source, configRevision, reason, guard);
          }
          throw error;
        });
        if (!staged || guardLost()) return leaseRejected();
        const hash = staged.changed[0]?.hash ?? null;
        return commitSweep({
          source,
          configRevision,
          ...staged,
          guard,
          confirmDeletes: true,
          evidenceRef: hash ? `github-api:${hash}` : null,
        });
      }
      const scan = await scanGithubFixture(githubRoot(github), excludes);
      if (guardLost()) return leaseRejected();
      if (scan.state === 'offline') return setStatus(source.source_id, 'offline');
      if (scan.state === 'placeholder') return setStatus(source.source_id, 'placeholder');
      const staged = await stage(source.source_id, scan.files.map((file) => ({
        locator: posix.join(github.path, file.relativePath),
        stable: file.stable,
        bytes: file.bytes,
      })));
      const hash = staged.changed[0]?.hash ?? null;
      return commitSweep({
        source,
        configRevision,
        ...staged,
        guard,
        confirmDeletes: true,
        evidenceRef: hash ? `local-fixture:${hash}` : null,
      });
    }
    const root = scope.root;
    if (!root) throw new Error('SOURCE_SCOPE_INVALID');
    if (guardLost()) return leaseRejected();
    const directory = directorySnapshot(source, configRevision);
    if (isReceipt(directory)) return directory;
    // The directory is read through the trusted reader, which never follows a
    // link out of the approved root and bounds every object it reads.
    const listing = await listDirectory(root, excludes);
    if (guardLost()) return leaseRejected();
    if (listing.state === 'offline') return setStatus(source.source_id, 'offline', directory);
    if (listing.state === 'placeholder') return setStatus(source.source_id, 'placeholder', directory);
    const files: Array<{ locator: string; stable: boolean; bytes?: Uint8Array }> = [];
    for (const entry of listing.entries) {
      if (guardLost()) return leaseRejected();
      if (!entry.stable) {
        files.push({ locator: entry.relativePath, stable: false });
        continue;
      }
      const read = await readDirectoryFile(entry);
      if (read.state === 'read') files.push({ locator: entry.relativePath, stable: true, bytes: read.bytes });
    }
    if (guardLost()) return leaseRejected();
    const staged = await stage(source.source_id, files);
    return commitSweep({
      source,
      configRevision,
      ...staged,
      guard,
      confirmDeletes: true,
      evidenceRef: staged.changed[0]?.hash ?? null,
      directoryGeneration: directory.generation,
    });
  }

  function applySourceChange(
    readScopedSource: typeof scopedSource,
    principal: Principal,
    sourceId: string,
    operation: SourceOperation,
    expectedRevision: number,
    frequency: string | undefined,
    beforeWrite: () => string,
    trigger?: SourceTriggerChange,
  ) {
    return withImmediateTransaction(db, () => {
      const prepared = readScopedSource(principal, sourceId);
      const preparedMandate = loadTriggerMandateTypeId(sourceId);
      if (prepared.config_revision !== expectedRevision) throw new Error('SOURCE_REVISION_CONFLICT');
      if (prepared.status === 'disconnected') throw new Error('SOURCE_DISCONNECTED');
      if (operation === 'modify') {
        if (frequency !== undefined && !sourceFrequencies.some((option) => option === frequency)) {
          throw new Error('SOURCE_FREQUENCY_INVALID');
        }
        if (frequency === undefined && trigger === undefined) throw new Error('SOURCE_FREQUENCY_INVALID');
      } else if (frequency !== undefined || trigger !== undefined || !['pause', 'resume', 'disconnect'].includes(operation)) {
        throw new Error('SOURCE_SCOPE_INVALID');
      }
      const plannedHasTriggerRule = operation === 'modify' && trigger?.hasTriggerRule !== undefined
        ? (trigger.hasTriggerRule ? 1 : 0)
        : prepared.has_trigger_rule;
      if (operation === 'modify' && plannedHasTriggerRule === 0 && trigger?.triggerMandateTypeId) {
        throw new Error('SOURCE_TRIGGER_MANDATE_INVALID');
      }
      const plannedMandate = operation !== 'modify'
        ? preparedMandate
        : plannedHasTriggerRule === 0
          ? null
          : (trigger?.triggerMandateTypeId !== undefined ? trigger.triggerMandateTypeId : preparedMandate);
      if (operation === 'modify' && plannedHasTriggerRule === 1 && plannedMandate !== null) {
        assertTriggerMandateType(principal, plannedMandate);
      }
      const observedAt = beforeWrite();
      const row = readScopedSource(principal, sourceId);
      const currentMandate = loadTriggerMandateTypeId(sourceId);
      if (canonicalPayload(row) !== canonicalPayload(prepared) || currentMandate !== preparedMandate) {
        throw new Error('SOURCE_REVISION_CONFLICT');
      }
      if (operation === 'resume' || operation === 'modify') assertRecoveryWriteAllowed(db, row.data_domain);
      const nextStatus = operation === 'modify' ? row.status : operation === 'pause' ? 'paused' :
        operation === 'resume' ? 'enabled' : 'disconnected';
      const nextFrequency = frequency ?? row.frequency;
      const nextHasTriggerRule = operation === 'modify' ? plannedHasTriggerRule : row.has_trigger_rule;
      const nextMandate = operation === 'modify' ? plannedMandate : currentMandate;
      if (operation === 'modify' && nextHasTriggerRule === 1 && nextMandate !== null) {
        assertTriggerMandateType(principal, nextMandate);
      }
      if (row.status === nextStatus && row.frequency === nextFrequency
        && row.has_trigger_rule === nextHasTriggerRule && currentMandate === nextMandate) {
        return { changed: false, revision: row.config_revision, status: row.status };
      }
      const next = row.config_revision + 1;
      const cursor = loadCursor(sourceId).cursor;
      const enabled = nextStatus === 'enabled' ? 1 : 0;
      const updated = db.prepare(`UPDATE source_configs
        SET status=?,enabled=?,frequency=?,has_trigger_rule=?,config_revision=?,updated_at=?
        WHERE source_id=? AND config_revision=?`)
        .run(nextStatus, enabled, nextFrequency, nextHasTriggerRule, next, observedAt, sourceId, row.config_revision);
      if (updated.changes !== 1) throw new Error('SOURCE_REVISION_CONFLICT');
      insertVersion(db, {
        ...row,
        config_revision: next,
        status: nextStatus,
        enabled,
        frequency: nextFrequency,
        has_trigger_rule: nextHasTriggerRule,
        created_at: observedAt,
      });
      if (nextHasTriggerRule === 1 && nextMandate !== null) {
        db.prepare(`INSERT INTO source_trigger_rules (
          source_id, account_id, data_domain, mandate_type_id, config_revision, schema_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
          mandate_type_id = excluded.mandate_type_id,
          config_revision = excluded.config_revision,
          updated_at = excluded.updated_at`).run(
          sourceId,
          row.account_id,
          row.data_domain,
          nextMandate,
          next,
          SCHEMA_VERSION,
          observedAt,
          observedAt,
        );
      } else {
        db.prepare('DELETE FROM source_trigger_rules WHERE source_id = ?').run(sourceId);
      }
      db.prepare('UPDATE source_cursors SET config_revision=? WHERE source_id=?').run(next, sourceId);
      db.prepare('INSERT INTO http_source_config_receipts(event_id,source_id,config_revision,kind,cursor,observed_at) VALUES (?,?,?,?,?,?)')
        .run(`config:${sourceId}:${next}`, sourceId, next, operation, cursor, observedAt);
      return { changed: true, revision: next, status: nextStatus };
    });
  }

  return {
    async detectSource(principal, draft, guard) {
      if (draft.type === 'directory') {
        if (!principal.accountId || !principal.dataDomain) throw new Error('SOURCE_PRINCIPAL_INVALID');
        assertRecoveryWriteAllowed(db, principal.dataDomain);
        assertDirectoryReaderAvailable();
      }
      const normalized = await normalize(principal, draft);
      const existing = sameRoot(principal, normalized);
      const preview = previewFor(principal, normalized, existing?.source_id ?? null);
      await guard?.assertLive();
      preview.samples = await samplesFor(normalized);
      await guard?.assertLive();
      return preview;
    },

    /** Inspects a draft of any connector type. A directory draft resolves its root on disk. */
    async inspectSourceDraft(principal, draft) {
      if (!principal.accountId || !principal.dataDomain) throw new Error('SOURCE_PRINCIPAL_INVALID');
      if (draft.type === 'directory') assertDirectoryReaderAvailable();
      const normalized = await normalize(principal, draft);
      const existing = sameRoot(principal, normalized);
      return { draftHash: hashDraft(principal, normalized), sourceId: existing?.source_id ?? null,
        revision: existing?.config_revision ?? 0 };
    },

    describeSource(principal, sourceId) {
      const row = scopedSource(principal, sourceId);
      const triggerMandateTypeId = loadTriggerMandateTypeId(row.source_id);
      return {
        revision: row.config_revision,
        status: row.status,
        frequency: row.frequency,
        connectorType: row.connector_type,
        credentialRef: row.credential_ref,
        hasTriggerRule: row.has_trigger_rule === 1,
        triggerMandateTypeId,
        binding: sha256(Buffer.from(JSON.stringify([
          row.scope_json, row.normalized_target, row.status, row.frequency, row.has_trigger_rule, triggerMandateTypeId,
        ]))),
        target: row.normalized_target,
      };
    },

    changeSource(principal, sourceId, operation, expectedRevision, frequency, beforeWrite, trigger) {
      return applySourceChange(scopedSource, principal, sourceId, operation, expectedRevision, frequency, beforeWrite, trigger);
    },

    async enableSource(principal, draft, guard) {
      const frozen = structuredClone(draft);
      if (frozen.type === 'directory') {
        if (!principal.accountId || !principal.dataDomain) throw new Error('SOURCE_PRINCIPAL_INVALID');
        assertRecoveryWriteAllowed(db, principal.dataDomain);
        assertDirectoryReaderAvailable();
      }
      const prepared = await normalize(principal, frozen);
      if (!prepared.hasTriggerRule && prepared.triggerMandateTypeId) {
        throw new Error('SOURCE_TRIGGER_MANDATE_INVALID');
      }
      if (prepared.connectorType === 'github' && !sameRoot(principal, prepared)) {
        const github = githubScope(prepared.scope);
        if (options.githubApi) {
          await scopedGithubTree(github, githubToken(prepared.credentialRef));
        } else {
          await stat(githubRoot(github));
        }
      }
      return withImmediateTransaction(db, () => {
        const normalized = prepared;
        if (!normalized.hasTriggerRule && normalized.triggerMandateTypeId) {
          throw new Error('SOURCE_TRIGGER_MANDATE_INVALID');
        }
        const draftHash = hashDraft(principal, normalized);
        if (guard && guard.draftHash !== draftHash) throw new Error('SOURCE_REVISION_CONFLICT');
        const observedAt = guard?.beforeWrite() ?? clock();
        const existing = sameRoot(principal, normalized);
        if (existing) return receiptForExisting(existing);
        assertRecoveryWriteAllowed(db, principal.dataDomain);
        if (normalized.hasTriggerRule && normalized.triggerMandateTypeId) {
          assertTriggerMandateType(principal, normalized.triggerMandateTypeId);
        }
        if (overlaps(normalized.physicalRoot)) throw new Error('SOURCE_ROOT_TAKEN');
        const sourceId = `src_${sha256(Buffer.from(`${principal.accountId}\0${principal.dataDomain}\0${normalized.physicalRoot}`)).slice(0, 24)}`;
        const baseline = `baseline:${draftHash}`;
        const scopeJson = JSON.stringify(normalized.scope);
        const excludesJson = JSON.stringify(normalized.excludes);
        db.prepare(`INSERT INTO source_configs (
          source_id, account_id, data_domain, connector_type, normalized_target, physical_root, scope_json, excludes_json,
          credential_ref, frequency, history, has_trigger_rule, enabled, status, config_revision, schema_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'enabled', 1, ?, ?, ?)`).run(
          sourceId,
          principal.accountId,
          principal.dataDomain,
          normalized.connectorType,
          normalized.normalizedTarget,
          normalized.physicalRoot,
          scopeJson,
          excludesJson,
          normalized.credentialRef,
          normalized.frequency,
          normalized.history,
          normalized.hasTriggerRule ? 1 : 0,
          SCHEMA_VERSION,
          observedAt,
          observedAt,
        );
        insertVersion(db, {
          source_id: sourceId,
          account_id: principal.accountId,
          data_domain: principal.dataDomain,
          connector_type: normalized.connectorType,
          normalized_target: normalized.normalizedTarget,
          physical_root: normalized.physicalRoot,
          scope_json: scopeJson,
          excludes_json: excludesJson,
          credential_ref: normalized.credentialRef,
          frequency: normalized.frequency,
          history: normalized.history,
          has_trigger_rule: normalized.hasTriggerRule ? 1 : 0,
          enabled: 1,
          status: 'enabled',
          config_revision: 1,
          schema_version: SCHEMA_VERSION,
          created_at: observedAt,
          updated_at: observedAt,
        });
        if (normalized.hasTriggerRule && normalized.triggerMandateTypeId) {
          db.prepare(`INSERT INTO source_trigger_rules (
            source_id, account_id, data_domain, mandate_type_id, config_revision, schema_version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`).run(
            sourceId,
            principal.accountId,
            principal.dataDomain,
            normalized.triggerMandateTypeId,
            SCHEMA_VERSION,
            observedAt,
            observedAt,
          );
        }
        db.prepare(`INSERT INTO source_cursors (source_id, config_revision, cursor, phase, sweep_count, updated_at)
          VALUES (?, 1, ?, 'baseline', 0, ?)`).run(sourceId, baseline, observedAt);
        const eventId = `enable:${sourceId}:1`;
        insertReceipt(db, {
          eventId,
          sourceId,
          configRevision: 1,
          kind: 'enable',
          cursor: baseline,
          count: 0,
          evidenceRef: null,
          observedAt,
          accepted: true,
          reason: null,
        });
        return {
          eventId,
          sourceId,
          configRevision: 1,
          kind: 'enable' as const,
          cursor: baseline,
          count: 0,
          evidenceRef: null,
          observedAt,
          accepted: true,
          reason: null,
        };
      });
    },

    pauseSource(sourceId) {
      return Promise.resolve(setStatus(sourceId, 'paused'));
    },

    async collectSource(sourceId, configRevision, guard) {
      const source = load(sourceId);
      if (!source) throw new Error('SOURCE_NOT_FOUND');
      assertRecoveryWriteAllowed(db, source.data_domain);
      if (source.connector_type === 'directory') assertDirectoryReaderAvailable();
      const opened = gate(sourceId, configRevision);
      if (isReceipt(opened)) return opened;
      if (guard && (guard.signal.aborted || !guard.isLive())) {
        return rejected(opened.source, sourceId, configRevision, opened.cursor.cursor, 'SOURCE_LEASE_CHANGED');
      }
      return collectFiles(opened.source, configRevision, guard);
    },

    async ingestGithubWebhook(input) {
      const source = load(input.sourceId);
      if (!source) throw new Error('SOURCE_NOT_FOUND');
      const cursor = loadCursor(input.sourceId);
      if (!verifyGithubSignature(input.rawBody, input.signature, input.secret)) {
        return rejected(source, input.sourceId, input.configRevision, cursor.cursor, 'BAD_SIGNATURE');
      }
      if (!input.deliveryId) return rejected(source, input.sourceId, input.configRevision, cursor.cursor, 'BAD_DELIVERY');
      const duplicate = db.prepare('SELECT 1 AS ok FROM webhook_deliveries WHERE event_id = ?').get(input.deliveryId);
      if (duplicate) return rejected(source, input.sourceId, input.configRevision, cursor.cursor, 'DUPLICATE_EVENT');
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.from(input.rawBody).toString('utf8'));
      } catch {
        return rejected(source, input.sourceId, input.configRevision, cursor.cursor, 'GITHUB_PAYLOAD_INVALID');
      }
      assertRecoveryWriteAllowed(db, source.data_domain);
      const classified = classifyGithubPayload(payload);
      if (classified.origin !== 'source') return recordIgnored(source, input.deliveryId, 'IGNORED_ORIGIN');
      if (source.status !== 'enabled' || source.config_revision !== input.configRevision) {
        return rejected(source, input.sourceId, input.configRevision, cursor.cursor, source.status !== 'enabled' ? statusReason(source.status) : 'STALE_REVISION');
      }
      const scope = githubScope(parseScope(source.scope_json));
      const excludes = new Set(JSON.parse(source.excludes_json) as string[]);
      const files: Array<{ locator: string; stable: boolean; bytes?: Uint8Array }> = [];
      const liveTree = options.githubApi
        ? await options.githubApi.listTree({ repo: scope.repo, branch: scope.branch, token: githubToken(source.credential_ref) })
        : undefined;
      for (const change of classified.changes) {
        if (change.kind === 'delete') continue;
        const approved = approvedGithubPath(scope, { repo: classified.repo, branch: classified.branch, path: change.path });
        if (!approved || excludes.has(approved)) continue;
        if (liveTree) {
          const entry = liveTree.find((item) => item.type === 'blob' && item.path === approved);
          if (!entry) continue;
          files.push({ locator: approved, stable: true,
            bytes: await options.githubApi!.readBlob({ repo: scope.repo, sha: entry.sha, token: githubToken(source.credential_ref) }) });
          continue;
        }
        try {
          files.push({ locator: approved, stable: true, bytes: readApprovedGithubObject(options.githubFixtureRoot ?? '', scope, approved) });
        } catch (error) {
          if (error instanceof Error && (error.message === 'GITHUB_PATH_NOT_APPROVED' || error.message === 'ENOENT')) continue;
          if (isEnoent(error)) continue;
          throw error;
        }
      }
      const staged = await stage(source.source_id, files);
      if (staged.changed.length === 0) return recordIgnored(source, input.deliveryId, 'NO_APPROVED_OBJECT');
      return commitSweep({
        source,
        configRevision: input.configRevision,
        ...staged,
        confirmDeletes: false,
        deliveryId: input.deliveryId,
        evidenceRef: `${liveTree ? 'github-api' : 'local-fixture'}:${staged.changed[0]!.hash}`,
      });
    },

    async wakeDirectory(sourceId, relativePath) {
      const source = load(sourceId);
      if (!source || source.connector_type !== 'directory') throw new Error('SOURCE_NOT_FOUND');
      assertRecoveryWriteAllowed(db, source.data_domain);
      assertDirectoryReaderAvailable();
      if (source.status !== 'enabled') return { read: false, receipt: null };
      const directory = directorySnapshot(source, source.config_revision);
      if (isReceipt(directory)) return { read: false, receipt: directory };
      const root = parseScope(source.scope_json).root;
      if (!root) throw new Error('SOURCE_SCOPE_INVALID');
      const locator = normalizeGithubPath(relativePath);
      if (!locator) throw new Error('SOURCE_PATH_NOT_APPROVED');
      const excludes = new Set(JSON.parse(source.excludes_json) as string[]);
      if (excludes.has(locator)) return { read: false, receipt: null };
      const full = resolve(root, locator);
      if (!isInside(root, full)) throw new Error('SOURCE_PATH_NOT_APPROVED');
      const sample = await samplePath(full);
      if (sample.offline || sample.placeholder) {
        return { read: false, receipt: setStatus(sourceId, sample.offline ? 'offline' : 'placeholder', directory) };
      }
      if (!sample.exists) return { read: false, receipt: null };
      const key = `${sourceId}\0${locator}`;
      const decision = stabilityDecision(stable.get(key), sample);
      if (decision.next) stable.set(key, decision.next);
      else stable.delete(key);
      if (!decision.ready) return { read: false, receipt: null };
      // The trusted reader opens the object itself and reports whether it really
      // opened a file inside the approved root.
      const read = await readDirectoryObject(root, locator);
      if (read.state !== 'read') return { read: false, receipt: null };
      const staged = await stage(sourceId, [{ locator, stable: true, bytes: read.bytes }]);
      const receipt = commitSweep({
        source,
        configRevision: source.config_revision,
        ...staged,
        confirmDeletes: false,
        evidenceRef: staged.changed[0]?.hash ?? null,
        directoryGeneration: directory.generation,
      });
      return { read: receipt.accepted && receipt.count > 0, receipt };
    },
  };
}

function insertVersion(db: SqliteDatabase, source: SourceRecord): void {
  db.prepare(`INSERT INTO source_versions (
    source_id, config_revision, account_id, data_domain, connector_type, normalized_target, physical_root,
    scope_json, excludes_json, credential_ref, frequency, history, has_trigger_rule, enabled, status, schema_version, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    source.source_id,
    source.config_revision,
    source.account_id,
    source.data_domain,
    source.connector_type,
    source.normalized_target,
    source.physical_root,
    source.scope_json,
    source.excludes_json,
    source.credential_ref,
    source.frequency,
    source.history,
    source.has_trigger_rule,
    source.enabled,
    source.status,
    source.schema_version,
    source.created_at,
  );
}

function insertReceipt(db: SqliteDatabase, receipt: CollectionReceipt): void {
  db.prepare(`INSERT INTO collection_receipts (
    event_id, source_id, config_revision, kind, cursor, object_count, evidence_ref, observed_at, accepted, reason
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    receipt.eventId,
    receipt.sourceId,
    receipt.configRevision,
    receipt.kind,
    receipt.cursor,
    receipt.count,
    receipt.evidenceRef,
    receipt.observedAt,
    receipt.accepted ? 1 : 0,
    receipt.reason,
  );
}

function parseScope(scopeJson: string): SourceScope {
  return JSON.parse(scopeJson) as SourceScope;
}

function githubScope(scope: SourceScope): GithubScope {
  if (!scope.repo || !scope.branch || !scope.path || (scope.path !== '.' && !normalizeGithubPath(scope.path))) {
    throw new Error('SOURCE_SCOPE_INVALID');
  }
  return { repo: scope.repo, branch: scope.branch, path: scope.path };
}

function hashDraft(principal: Principal, draft: NormalizedDraft): string {
  return sha256(Buffer.from([
    principal.accountId,
    principal.dataDomain,
    draft.connectorType,
    draft.physicalRoot,
    JSON.stringify(draft.scope),
    draft.excludes.join('\n'),
    draft.credentialRef ?? '',
    draft.frequency,
    draft.history,
    draft.hasTriggerRule ? '1' : '0',
    draft.triggerMandateTypeId ?? '',
  ].join('\0')));
}

function objectIdFor(sourceId: string, locator: string): string {
  return `obj_${sha256(Buffer.from(`${sourceId}\0${locator}`)).slice(0, 24)}`;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertNoCredential(value: string): void {
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i.test(value)) throw new Error('SOURCE_CREDENTIAL_IN_TARGET');
  if (/^(ghp_|github_pat_|gho_|ghu_|ghs_|ghr_)/.test(value)) throw new Error('SOURCE_CREDENTIAL_IN_TARGET');
}

function pathsOverlap(left: string, right: string): boolean {
  return isPathPrefix(left, right) || isPathPrefix(right, left);
}

function isPathPrefix(parent: string, child: string): boolean {
  const divider = parent.startsWith('github://') ? '/' : sep;
  const root = parent.startsWith('github://') && parent.endsWith('/.') ? parent.slice(0, -1) : parent;
  const prefix = root.endsWith(divider) ? root : root + divider;
  return child.startsWith(prefix);
}

function isInside(root: string, candidate: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate === root || candidate.startsWith(prefix);
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
