import { createHash } from 'node:crypto';
import type { Hono } from 'hono';
import {
  commandEnvelope,
  detectSourcePayload,
  sourceCollectRequestSchema,
  sourceReviewRequest,
  type BrowserCreationScope,
  type Json,
} from '@patrick/contracts';
import { commandFingerprint, recordCommand, withDeferredTransaction, withImmediateTransaction, type SqliteDatabase } from '@patrick/storage';
import { directoryReaderCapability, type SourceRegistry } from '@patrick/integrations/sources/registry';
import type { CredentialStore } from '@patrick/host';
import { decideSuggestions, readSuggestions } from '../../../../packages/integrations/sources/suggestions.js';
import { assertDomainPermission, domainsWithPermission, requireSession, snapshot, type Principal } from '../auth.js';
import { assertBusinessWrite } from '../recovery-runtime.js';
import { ApiError } from '../errors.js';
import { assertPayloadHash, assertWriteOrigin, handle, oneValue, readJson, requirePermission, routeId } from './http.js';

type Ready = () => {
  db: SqliteDatabase;
  now: () => Date;
  registry: SourceRegistry;
  sourceCredentials?: CredentialStore;
  localControlTrust?: boolean;
};
type SourceRow = {
  source_id: string;
  connector_type: string;
  normalized_target: string;
  frequency: string;
  config_revision: number;
  status: string;
  updated_at: string;
  has_trigger_rule: number;
};
type StoredCommand = { command_fingerprint: string; snapshot: string | null };
const detectSourceSchema = commandEnvelope(detectSourcePayload);
const select = 'source_id,connector_type,normalized_target,frequency,config_revision,status,updated_at,has_trigger_rule';
const operation = 'detectSources';

function formatSourceRow(row: SourceRow) {
  return {
    source_id: row.source_id,
    connector_type: row.connector_type,
    normalized_target: row.normalized_target,
    frequency: row.frequency,
    config_revision: row.config_revision,
    status: row.status,
    updated_at: row.updated_at,
    has_trigger_rule: row.has_trigger_rule === 1,
  };
}

async function readOptionalJson(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError(422, 'UNPROCESSABLE', { reason: 'json' });
  }
}

const githubPreviewFailures = new Map([
  ['GITHUB_CREDENTIAL_REQUIRED', 'github_expired'], ['GITHUB_CREDENTIAL_UNAVAILABLE', 'github_expired'],
  ['GITHUB_API_STATUS_401', 'github_token'], ['GITHUB_API_STATUS_403', 'github_access'],
  ['GITHUB_API_STATUS_404', 'github_not_found'], ['GITHUB_API_STATUS_409', 'github_empty'],
  ['GITHUB_API_STATUS_422', 'github_ref'], ['GITHUB_PATH_MISSING', 'github_path'],
  ['GITHUB_TREE_TRUNCATED', 'github_size'], ['GITHUB_TREE_TOO_LARGE', 'github_size'],
  ['GITHUB_RESPONSE_TOO_LARGE', 'github_size'], ['SOURCE_CREDENTIAL_IN_TARGET', 'github_target'],
  ['SOURCE_TARGET_INVALID', 'github_target'],
]);

export function mountSourceRoutes(app: Hono, ready: Ready) {
  app.get('/api/v1/source-suggestions', c => handle(c, async () => {
    const principal = await requirePermission(c.req.raw, 'owner');
    const { db, now } = ready();
    const query = new URL(c.req.url).searchParams;
    const domain = sourceDomain(db, principal, oneValue(query, 'domain'));
    assertDomainPermission(db, principal, domain, 'owner');
    const data = readSuggestions(db, principal.account_id, domain, oneValue(query, 'source_id'));
    return c.json(snapshot({ ...principal, domains: [domain] }, data, now(), db));
  }));
  app.post('/api/v1/source-suggestions/review', c => handle(c, async () => {
    assertWriteOrigin(c.req.raw);
    const parsed = sourceReviewRequest.safeParse(await readJson(c.req.raw));
    if (!parsed.success) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'suggestions' });
    const principal = await requirePermission(c.req.raw, 'owner');
    const { db, now } = ready();
    const { request_scope: scope, choices } = parsed.data;
    const domain = scope.data_domain;
    if (scope.account_id !== principal.account_id || scope.caller_id !== principal.caller_id ||
      scope.permission_epoch !== principal.auth_epoch || !principal.domains.includes(domain)) forbidden();
    assertDomainPermission(db, principal, domain, 'owner');
    assertBusinessWrite(db, domain);
    try {
      const data = decideSuggestions(db, principal.account_id, domain, choices, now().toISOString());
      return c.json(snapshot({ ...principal, domains: [domain] }, data, now(), db));
    } catch (error) {
      if (error instanceof Error && error.message === 'SOURCE_SUGGESTION_STALE') {
        throw new ApiError(409, 'VALIDATION_STALE', { reason: 'suggestions' });
      }
      throw error;
    }
  }));
  const inFlight = new Map<string, { fingerprint: string; reply: Promise<string> }>();
  app.post('/api/v1/sources/credentials', (c) => handle(c, async () => {
    assertWriteOrigin(c.req.raw);
    await requirePermission(c.req.raw, 'owner');
    const { sourceCredentials } = ready();
    if (!sourceCredentials) throw new ApiError(503, 'UNAVAILABLE', { reason: 'credential_provider_not_configured' });
    const body = await readJson(c.req.raw) as { token?: unknown } | null;
    if (typeof body?.token !== 'string' || !/^[!-~]+$/u.test(body.token.trim()) || body.token.length > 4096) {
      throw new ApiError(422, 'UNPROCESSABLE', { reason: 'credential' });
    }
    // The token is staged here and only the reference travels with a change.
    const secret = new TextEncoder().encode(body.token.trim());
    c.header('Cache-Control', 'no-store');
    try {
      return c.json({ credential_ref: sourceCredentials.put(secret, 10 * 60 * 1000), version: 1 });
    } finally { secret.fill(0); }
  }));
  app.get('/api/v1/source-reader-capabilities', (c) => handle(c, async () => {
    c.header('Cache-Control', 'no-store');
    const principal = await requireSession(c.req.raw);
    const { db, now } = ready();
    const domain = sourceDomain(db, principal, oneValue(new URL(c.req.url).searchParams, 'domain'));
    return c.json(snapshot({ ...principal, domains: [domain] }, { directory: directoryReaderCapability }, now(), db));
  }));
  app.get('/api/v1/sources', (c) => handle(c, async () => {
    const principal = await requireSession(c.req.raw);
    const { db, now } = ready();
    const query = new URL(c.req.url).searchParams;
    const domain = sourceDomain(db, principal, oneValue(query, 'domain'));
    const cursor = oneValue(query, 'cursor') ?? '';
    const limit = oneValue(query, 'limit') ?? '50';
    if (!/^\d{1,3}$/u.test(limit) || +limit < 1 || +limit > 200) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'limit' });
    return c.json(withDeferredTransaction(db, () => {
      const items = db.prepare(`SELECT ${select} FROM source_configs WHERE connector_type IN ('github','directory') AND account_id=? AND data_domain=? AND source_id>?
        ORDER BY source_id LIMIT ?`).all(principal.account_id, domain, cursor, +limit + 1) as SourceRow[];
      return snapshot({ ...principal, domains: [domain] }, { items: items.slice(0, +limit).map(formatSourceRow),
        next_cursor: items.length > +limit ? items[+limit - 1].source_id : null }, now(), db);
    }));
  }));

  app.get('/api/v1/sources/:id', (c) => handle(c, async () => {
    const principal = await requireSession(c.req.raw);
    const { db, now } = ready();
    const domain = sourceDomain(db, principal, oneValue(new URL(c.req.url).searchParams, 'domain'));
    const id = routeId(c.req.param('id'));
    const found = db.prepare(`SELECT ${select} FROM source_configs WHERE connector_type IN ('github','directory') AND account_id=? AND data_domain=? AND source_id=?`)
      .get(principal.account_id, domain, id) as SourceRow | undefined;
    if (!found) forbidden();
    return c.json(snapshot({ ...principal, domains: [domain] }, formatSourceRow(found), now(), db));
  }));

  app.post('/api/v1/sources/:id/collect', (c) => handle(c, async () => {
    c.header('Cache-Control', 'no-store');
    assertWriteOrigin(c.req.raw);
    const principal = await requirePermission(c.req.raw, 'owner');
    const parsed = sourceCollectRequestSchema.safeParse(await readOptionalJson(c.req.raw));
    if (!parsed.success) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_collect' });
    const { db, now, registry } = ready();
    const ownerDomains = domainsWithPermission(db, principal, 'owner', false);
    const requestedDomain = parsed.data.domain ?? oneValue(new URL(c.req.url).searchParams, 'domain');
    const domain = requestedDomain ?? ownerDomains[0];
    if (!domain || !ownerDomains.includes(domain)) forbidden();
    const id = routeId(c.req.param('id'));
    const found = db.prepare(`SELECT source_id, status, config_revision, connector_type
      FROM source_configs WHERE connector_type IN ('github','directory') AND account_id=? AND data_domain=? AND source_id=?`)
      .get(principal.account_id, domain, id) as Pick<SourceRow, 'source_id' | 'status' | 'config_revision' | 'connector_type'> | undefined;
    if (!found) throw new ApiError(404, 'NOT_FOUND', { reason: 'source' });
    assertBusinessWrite(db, domain);
    let receipt;
    try {
      receipt = await registry.collectSource(found.source_id, found.config_revision);
    } catch (cause) {
      if (cause instanceof ApiError || !(cause instanceof Error)) throw cause;
      if (cause.message === 'RECOVERY_WRITE_BLOCKED') throw cause;
      if (cause.message === 'SOURCE_NOT_FOUND') throw new ApiError(404, 'NOT_FOUND', { reason: 'source' });
      if (cause.message === 'DIRECTORY_READER_UNAVAILABLE') {
        throw new ApiError(503, 'UNAVAILABLE', { reason: 'source_reader' }, true);
      }
      if (['GITHUB_CREDENTIAL_REQUIRED', 'GITHUB_CREDENTIAL_UNAVAILABLE'].includes(cause.message)) {
        throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_credential' });
      }
      if (found.connector_type === 'github') {
        const reason = githubPreviewFailures.get(cause.message);
        if (reason) throw new ApiError(422, 'UNPROCESSABLE', { reason });
        if (cause.message === 'GITHUB_API_STATUS_429') throw new ApiError(429, 'RATE_LIMITED', { reason: 'github_limit' }, true);
        throw new ApiError(503, 'UNAVAILABLE', { reason: 'github_collection' }, true);
      }
      throw new ApiError(503, 'UNAVAILABLE', { reason: 'source_collect' }, true);
    }
    const latest = db.prepare('SELECT status FROM source_configs WHERE source_id=?')
      .get(found.source_id) as { status: string } | undefined;
    return c.json(snapshot({ ...principal, domains: [domain] }, {
      source_id: receipt.sourceId,
      collected: receipt.accepted,
      object_count: receipt.count,
      status: latest?.status ?? found.status,
      event_id: receipt.eventId.length > 0 ? receipt.eventId : null,
      reason: receipt.reason ?? null,
    }, now(), db));
  }));

  app.get('/api/v1/sources/:id/receipts', (c) => handle(c, async () => {
    const principal = await requireSession(c.req.raw);
    const { db, now } = ready();
    const domain = sourceDomain(db, principal, oneValue(new URL(c.req.url).searchParams, 'domain'));
    const id = routeId(c.req.param('id'));
    const found = db.prepare(`SELECT 1 FROM source_configs WHERE connector_type IN ('github','directory') AND account_id=? AND data_domain=? AND source_id=?`)
      .get(principal.account_id, domain, id);
    if (!found) forbidden();
    const items = db.prepare(`SELECT event_id,config_revision,kind,cursor,object_count,observed_at,accepted,reason
      FROM collection_receipts WHERE source_id=?
      UNION ALL SELECT event_id,config_revision,kind,cursor,0 AS object_count,observed_at,1 AS accepted,NULL AS reason
        FROM http_source_config_receipts WHERE source_id=?
      ORDER BY observed_at DESC,event_id DESC LIMIT 50`).all(id, id) as (Record<string, unknown> & { accepted: number })[];
    return c.json(snapshot({ ...principal, domains: [domain] }, { items: items.map((item) => ({ ...item, accepted: item.accepted === 1 })) }, now(), db));
  }));

  app.post('/api/v1/sources/detect', (c) => handle(c, async () => {
    assertWriteOrigin(c.req.raw);
    const checked = detectSourceSchema.safeParse(await readJson(c.req.raw));
    if (!checked.success || checked.data.expected_revision !== null) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_draft' });
    const { payload, payload_hash, client_request_id } = checked.data;
    assertPayloadHash(payload as Json, payload_hash);
    const principal = await requireSession(c.req.raw);
    const { db, now, registry } = ready();
    bindScope(db, principal, payload.request_scope);
    const domain = payload.request_scope.data_domain;
    const fingerprint = commandFingerprint({ operation, resource_id: payload.target, expected_revision: null,
      data_domain: domain, payload_hash });
    const key = JSON.stringify([principal.account_id, principal.caller_id, client_request_id]);
    const get = () => db.prepare(`SELECT i.command_fingerprint,p.snapshot FROM command_inbox i
      LEFT JOIN source_preview_receipts p ON p.command_id=i.command_id
      WHERE i.account_id=? AND i.caller_id=? AND i.client_request_id=?`)
      .get(principal.account_id, principal.caller_id, client_request_id) as StoredCommand | undefined;
    const saved = get();
    if (saved) return c.body(checkStored(saved, fingerprint), 200, { 'content-type': 'application/json' });
    assertBusinessWrite(db, domain);
    const active = inFlight.get(key);
    if (active) {
      if (active.fingerprint !== fingerprint) conflict();
      const reply = await active.reply;
      bindScope(db, await requireSession(c.req.raw), payload.request_scope);
      return c.body(reply, 200, { 'content-type': 'application/json' });
    }
    if (inFlight.size >= 64) throw new ApiError(429, 'RATE_LIMITED', { reason: 'source_preview' }, true);
    const reply = (async () => {
      let preview;
      try {
        preview = await registry.detectSource({ accountId: principal.account_id, dataDomain: domain },
          { type: payload.type, target: payload.target, repo: payload.repo, branch: payload.branch,
            path: payload.path, credentialRef: payload.credential_ref }, { signal: c.req.raw.signal,
            async assertLive() {
              bindScope(db, await requireSession(c.req.raw), payload.request_scope);
              assertBusinessWrite(db, domain);
            } });
      } catch (cause) {
        if (cause instanceof ApiError || !(cause instanceof Error)) throw cause;
        if (cause.message === 'SOURCE_ROOT_TAKEN') throw new ApiError(409, 'CONFLICT', { reason: 'source_exists' });
        if (cause.message === 'SOURCE_TARGET_OUTSIDE_SCOPE') throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_target' });
        if (payload.type === 'github') {
          const reason = githubPreviewFailures.get(cause.message);
          if (reason) throw new ApiError(422, 'UNPROCESSABLE', { reason });
          if (cause.message === 'GITHUB_API_STATUS_429') throw new ApiError(429, 'RATE_LIMITED', { reason: 'github_limit' }, true);
          throw new ApiError(503, 'UNAVAILABLE', { reason: 'github_unavailable' }, true);
        }
        if (cause.message === 'SOURCE_TARGET_INVALID') throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_target' });
        if (cause.message === 'DIRECTORY_READER_UNAVAILABLE') throw new ApiError(503, 'UNAVAILABLE', { reason: 'source_reader' }, true);
        if (cause.message === 'SOURCE_CREDENTIAL_IN_TARGET') {
          throw new ApiError(422, 'UNPROCESSABLE', { reason: 'source_preview' });
        }
        throw new ApiError(503, 'UNAVAILABLE', { reason: 'source_preview' }, true);
      }
      const current = await requireSession(c.req.raw);
      return withImmediateTransaction(db, () => {
        bindScope(db, current, payload.request_scope);
        const same = get();
        if (same) return checkStored(same, fingerprint);
        const observedAt = now();
        assertBusinessWrite(db, domain);
        const commandId = 'preview_' + createHash('sha256').update(key).digest('hex');
        recordCommand(db, { account_id: current.account_id, caller_id: current.caller_id, client_request_id,
          command_fingerprint: fingerprint, command_id: commandId });
        const result = JSON.stringify(snapshot({ ...current, domains: [domain] }, {
          preview_id: commandId, target: preview.normalizedTarget, type: payload.type, duplicate_source_id: preview.sourceId,
          draft_hash: preview.draftHash, allowed_urls: [], samples: preview.samples, expires_at: preview.expiresAt,
        }, observedAt, db));
        db.prepare(`INSERT INTO command_records(command_id,account_id,caller_id,operation,resource_id,data_domain,permission,created_at)
          VALUES (?,?,?,?,?,?,'sources.detect',?)`).run(commandId, current.account_id, current.caller_id, operation, commandId, domain, observedAt.toISOString());
        db.prepare('INSERT INTO source_preview_receipts(command_id,snapshot,baseline) VALUES (?,?,?)')
          .run(commandId, result, '[]');
        return result;
      });
    })();
    inFlight.set(key, { fingerprint, reply });
    try { return c.body(await reply, 200, { 'content-type': 'application/json' }); }
    finally { inFlight.delete(key); }
  }));
}

function sourceDomain(db: SqliteDatabase, principal: Principal, requested?: string): string {
  const domains = domainsWithPermission(db, principal, 'sources.read');
  const selected = requested ?? domains[0];
  if (!selected || !domains.includes(selected)) forbidden();
  return selected;
}

function bindScope(db: SqliteDatabase, principal: Principal, expected: BrowserCreationScope) {
  if (expected.account_id !== principal.account_id || expected.caller_id !== principal.caller_id ||
      expected.permission_epoch !== principal.auth_epoch || !principal.domains.includes(expected.data_domain)) forbidden();
  assertDomainPermission(db, principal, expected.data_domain, 'sources.detect');
}

function checkStored(saved: StoredCommand, fingerprint: string): string {
  if (saved.command_fingerprint !== fingerprint || !saved.snapshot) conflict();
  return saved.snapshot;
}

function conflict(): never { throw new ApiError(409, 'CONFLICT', { reason: 'idempotency' }); }
function forbidden(): never { throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' }); }
