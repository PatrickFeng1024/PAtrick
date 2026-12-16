import { createHash } from 'node:crypto';
import { PAGE_MAX } from '@patrick/contracts';
import { withDeferredTransaction } from '@patrick/storage';
import type { Context, Hono } from 'hono';
import type { ProjectionScope } from '../../../../packages/storage/src/views/cursors.js';
import type { createWorkProjection, WorkFilters } from '../../../../packages/storage/src/views/work.js';
import { readPresentedToken, requireSession, runWithAuth, type AuthContext } from '../auth.js';
import { ApiError } from '../errors.js';
import { listWorkCausality, summarizeSpendLogs } from '../local-engine.js';
import { handle, oneValue, routeId } from './http.js';

export type ProjectionResources = AuthContext & { projection: ReturnType<typeof createWorkProjection> };
export type ProjectionReady = () => ProjectionResources;

export function mountWorkProjectionRoutes(app: Hono, ready: ProjectionReady): void {
  app.get('/api/v1/system/health', (c) => handle(c, async () => {
    const resources = ready();
    const scope = await projectionScope(resources, c.req.raw, [], oneValue(new URL(c.req.url).searchParams, 'domain'));
    return c.json(resources.projection.readHealth(scope));
  }));
  app.get('/api/v1/work', (c) => handle(c, async () => {
    const resources = ready();
    const query = new URL(c.req.url).searchParams;
    const scope = await projectionScope(resources, c.req.raw, ['work.read'], oneValue(query, 'domain'));
    const state = oneValue(query, 'state') ?? 'open';
    if (!isWorkFilter(state)) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'state' });
    const cursor = oneValue(query, 'cursor');
    const pageSize = oneValue(query, 'limit');
    if (pageSize !== undefined && (!/^[1-9][0-9]{0,2}$/.test(pageSize) || Number(pageSize) > PAGE_MAX)) {
      throw new ApiError(422, 'UNPROCESSABLE', { reason: 'limit' });
    }
    const limit = pageSize === undefined ? undefined : Number(pageSize);
    try { return c.json(resources.projection.readList(scope, { state, cursor, limit })); }
    catch (error) {
      if (error instanceof Error && error.message === 'PROJECTION_RESET_REQUIRED') {
        throw new ApiError(409, 'CONFLICT', { reason: 'projection_reset' });
      }
      throw error;
    }
  }));
  app.get('/api/v1/work/:id', (c) => handle(c, () => readProjectedWork(c, ready, 'readDetail')));
  app.get('/api/v1/work/:id/timeline', (c) => handle(c, () => readProjectedWork(c, ready, 'readTimeline')));
  app.get('/api/v1/work/:id/why', (c) => handle(c, async () => {
    const resources = ready();
    const scope = await projectionScope(resources, c.req.raw, ['work.read'], oneValue(new URL(c.req.url).searchParams, 'domain'));
    const id = routeId(c.req.param('id'));
    const payload = withDeferredTransaction(resources.db, () => {
      if (!hasWorkGeneration(resources, scope, id)) throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
      const entries = listWorkCausality(resources.db, id, { limit: 200 });
      const hubEvents = resources.db.prepare(`SELECT event_id, root, cause, generation, hops, kind, request_id, stage_key, hub_event, created_at
        FROM hub_events
        WHERE root = ? OR stage_key LIKE ? ESCAPE '\\'
        ORDER BY created_at ASC, event_id ASC
        LIMIT 100`).all(id, `${id.replace(/[\\%_]/g, '\\$&')}%`) as Array<{
        event_id: string;
        root: string;
        cause: string;
        generation: number;
        hops: number;
        kind: string;
        request_id: string | null;
        stage_key: string | null;
        hub_event: number;
        created_at: string;
      }>;
      const spend = summarizeSpendLogs(resources.db, { workId: id, limit: 50 });
      return {
        work_id: id,
        entries,
        hub_events: hubEvents,
        spend,
      };
    });
    return c.json(payload);
  }));
}

async function readProjectedWork(context: Context, ready: ProjectionReady, view: 'readDetail' | 'readTimeline'): Promise<Response> {
  const resources = ready();
  const scope = await projectionScope(resources, context.req.raw, ['work.read'], oneValue(new URL(context.req.url).searchParams, 'domain'));
  const id = routeId(context.req.param('id'));
  const snapshot = withDeferredTransaction(resources.db, () => {
    const value = resources.projection[view](scope, id);
    if (value) return value;
    if (hasWorkGeneration(resources, scope, id)) {
      throw new ApiError(503, 'UNAVAILABLE', { reason: 'projection_syncing' }, true);
    }
    throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
  });
  return context.json(snapshot);
}

function hasWorkGeneration(resources: ProjectionResources, scope: ProjectionScope, id: string): boolean {
  return Boolean(resources.db.prepare('SELECT 1 FROM work_generations WHERE work_id=? AND account_id=? AND data_domain=? LIMIT 1')
    .get(id, scope.accountId, scope.dataDomain));
}

export async function projectionScope(
  resources: ProjectionResources, request: Request, permissions: readonly string[], domain?: string,
): Promise<ProjectionScope> {
  const principal = await runWithAuth(resources, () => requireSession(request));
  const token = readPresentedToken(request);
  if (!token) throw new ApiError(401, 'UNAUTHENTICATED', { reason: 'session' });
  const active = resources.db.prepare(`SELECT s.data_domain,s.permission FROM caller_scopes s
    JOIN accounts a ON a.account_id=s.account_id WHERE s.account_id=? AND s.caller_id=? AND a.auth_epoch=?
      AND s.revoked_at IS NULL ORDER BY s.data_domain,s.permission`)
    .all(principal.account_id, principal.caller_id, principal.auth_epoch) as { data_domain: string; permission: string }[];
  const domains = new Map<string, Set<string>>();
  for (const row of active) {
    const actions = domains.get(row.data_domain) ?? new Set<string>();
    actions.add(row.permission);
    domains.set(row.data_domain, actions);
  }
  const allowed = [...domains.keys()].filter((key) => {
    const actions = domains.get(key)!;
    return actions.has('owner') || permissions.every((permission) => actions.has(permission));
  });
  const selected = domain ?? allowed[0];
  if (!selected || !allowed.includes(selected)) throw new ApiError(403, 'FORBIDDEN', { reason: 'scope' });
  return { accountId: principal.account_id, callerId: principal.caller_id, dataDomain: selected,
    permissionEpoch: principal.auth_epoch, permissionDigest: sha256(JSON.stringify(active)), sessionDigest: sha256(token) };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isWorkFilter(value: string): value is WorkFilters['state'] {
  return value === 'open' || value === 'awaiting_answer' || value === 'blocked' || value === 'delivered' || value === 'all';
}
