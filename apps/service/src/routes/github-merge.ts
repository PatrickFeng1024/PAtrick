import { validGithubRepo } from '@patrick/contracts/resources';
import type { Hono } from 'hono';
import { z } from 'zod';
import { assertDomainPermission, canConfirm } from '../auth.js';
import { ApiError } from '../errors.js';
import { assertBusinessWrite } from '../recovery-runtime.js';
import { permitsRepository, readDeliveryAccess, readDeliveryTarget } from '../settings/delivery.js';
import { assertWriteOrigin, handle, readJson, requirePermission } from './http.js';
import type { SetupRouteContext } from './setup.js';

const confirmation = z.strictObject({
  intent_id: z.string().min(1).max(200),
  revision: z.number().int().positive(),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/u),
  number: z.number().int().positive(),
  repo: z.string().refine(validGithubRepo),
});
type Pull = z.infer<typeof confirmation> & { id: string; title: string; branch: string };

function authorizedPulls(setup: SetupRouteContext, intentId?: string) {
  const { db, accountId, domain } = setup;
  const target = readDeliveryTarget(db, accountId, domain);
  const access = target && readDeliveryAccess(target);
  if (!target?.credential_ref?.startsWith('conn_') || target.status !== 'enabled' || !access?.merge_main) {
    throw new ApiError(409, 'CONFLICT', { reason: 'github_merge_disabled' });
  }
  const rows = db.prepare(`SELECT i.intent_id, i.repo_id AS id, i.repo_owner || '/' || i.repo_name AS repo,
      i.title, i.branch, r.remote_number AS number, r.verified_head_sha AS head_sha, ? AS revision
    FROM effect_intents i JOIN effect_receipts r ON r.intent_id = i.intent_id
    LEFT JOIN delivery_merges m ON m.intent_id = i.intent_id
    WHERE i.account_id = ? AND i.data_domain = ? AND i.action = 'publish_pr' AND i.base_ref = 'main'
      AND r.status = 'verified' AND m.intent_id IS NULL AND i.repo_owner = ? COLLATE NOCASE
      AND (? IS NULL OR i.intent_id = ?) ORDER BY i.created_at DESC`)
    .all(target.config_revision, accountId, domain, target.repo_owner, intentId ?? null, intentId ?? null) as Pull[];
  const items = rows.filter(item => validGithubRepo(item.repo) && permitsRepository(target, access, item.id, item.repo));
  return { items, reference: target.credential_ref };
}

async function requireOwner(request: Request, setup: SetupRouteContext, write: boolean) {
  const principal = await requirePermission(request, 'owner');
  if (principal.account_id !== setup.accountId || !canConfirm(principal)) throw new ApiError(403, 'FORBIDDEN');
  assertDomainPermission(setup.db, principal, setup.domain, 'owner', false);
  if (write) {
    assertBusinessWrite(setup.db, setup.domain);
    const age = setup.now().getTime() - Date.parse(principal.authenticated_at ?? '');
    if (!Number.isFinite(age) || age < 0 || age > 300_000) {
      throw new ApiError(428, 'RECENT_AUTHENTICATION_REQUIRED');
    }
  }
}

export function mountGithubMergeRoutes(app: Hono, getContext: () => SetupRouteContext) {
  const pending = new Set<string>();
  app.get('/api/v1/setup/github-pulls', context => handle(context, async () => {
    const setup = getContext();
    await requireOwner(context.req.raw, setup, false);
    context.header('Cache-Control', 'no-store');
    return context.json({ items: authorizedPulls(setup).items });
  }));

  app.post('/api/v1/setup/github-pulls/merge', context => handle(context, async () => {
    const request = context.req.raw;
    assertWriteOrigin(request);
    const setup = getContext();
    await requireOwner(request, setup, true);
    const input = confirmation.safeParse(await readJson(request)).data;
    if (!input) throw new ApiError(422, 'UNPROCESSABLE');
    const changed = () => new ApiError(409, 'CONFLICT', { reason: 'github_pull_changed' });
    function current(confirmed: z.infer<typeof confirmation>) {
      const { items: [pull], reference } = authorizedPulls(setup, confirmed.intent_id);
      if (!pull || pull.head_sha !== confirmed.head_sha || pull.revision !== confirmed.revision ||
          pull.number !== confirmed.number || pull.repo !== confirmed.repo) throw changed();
      return { pull, reference };
    }
    const { pull, reference } = current(input);
    if (pending.has(pull.intent_id)) throw changed();
    const secret = setup.credentials.resolve(reference);
    if (!secret?.length) throw new ApiError(422, 'UNPROCESSABLE', { reason: 'github_token' });
    pending.add(pull.intent_id);
    try {
      const url = `https://api.github.com/repos/${pull.repo}/pulls/${pull.number}`;
      const call = setup.githubFetch ?? fetch;
      const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${new TextDecoder().decode(secret)}` };
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20000)]);
      const response = await call(url, { method: 'GET', headers, redirect: 'error', signal });
      if (!response.ok) throw new ApiError(503, 'UNAVAILABLE', { reason: 'github_access' });
      const remote = await response.json();
      if (remote?.number !== pull.number || remote.state !== 'open' || remote.draft !== false ||
          remote.base?.ref !== 'main' || remote.head?.sha !== pull.head_sha || remote.head?.ref !== pull.branch ||
          ![remote.base.repo, remote.head.repo].every(repo => String(repo?.id) === pull.id && repo?.full_name === pull.repo)) {
        throw changed();
      }
      await requireOwner(request, setup, true);
      if (current(input).reference !== reference) throw changed();
      const result = await call(`${url}/merge`, {
        method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, redirect: 'error', signal,
        body: JSON.stringify({ sha: pull.head_sha }),
      });
      if (result.status === 409) throw changed();
      if (!result.ok || (await result.json())?.merged !== true) {
        throw new ApiError(409, 'CONFLICT', { reason: 'github_merge_blocked' });
      }
      setup.db.prepare('INSERT INTO delivery_merges(intent_id,config_revision,head_sha,merged_at) VALUES (?,?,?,?)')
        .run(pull.intent_id, pull.revision, pull.head_sha, setup.now().toISOString());
      return context.json({ merged: true });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, 'UNAVAILABLE', { reason: 'github_merge_unknown' });
    } finally {
      secret.fill(0);
      pending.delete(pull.intent_id);
    }
  }));
}
