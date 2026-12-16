import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createServiceRuntime } from '../../apps/service/src/factory.js';
import { startLocalServer } from '../../apps/service/src/server.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function openLocalSession(url: string, origin: string): Promise<string> {
  const sessionRes = await fetch(`${url}/api/v1/session/local`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{}',
  });
  expect(sessionRes.status).toBe(200);
  const match = sessionRes.headers.get('set-cookie')?.match(/patrick_session=([^;]+)/);
  if (!match?.[1]) throw new Error('SESSION_COOKIE_MISSING');
  return `patrick_session=${match[1]}`;
}

describe('Setup onboarding routes & non-blocking zero-env startup', () => {
  test('lists only staged-token repositories for the selected owner and never follows external pagination URLs', async () => {
    const calls: string[] = [];
    const server = await startLocalServer({
      profile: 'local', host: '127.0.0.1', port: 0, dataDir: makeTempDir('patrick-repo-list-'),
      webDistDir: null, feishu: false, env: {}, setup: { cliProbes: () => [] },
      githubFetch: async (input, init) => {
        const url = new URL(String(input));
        calls.push(url.origin + url.pathname);
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-token');
        const row = { id: 45, owner: { login: 'Team' }, name: 'notes', default_branch: 'trunk', permissions: { push: true } };
        return Response.json(url.searchParams.get('page') === '1'
          ? [row, row, { ...row, id: 46, name: 'old', archived: true }, ...Array(97).fill({ ...row, owner: { login: 'other' } })]
          : [{ ...row, id: 47, name: 'last', permissions: {} }], { headers: { link: '<https://invalid.example/>; rel="next"' } });
      },
    });
    try {
      const cookie = await openLocalSession(server.url, server.origin);
      const post = (path: string, body: unknown, origin = server.origin) => fetch(`${server.url}/api/v1/${path}`, {
        method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const staged = await (await post('sources/credentials', { token: 'fixture-token' })).json() as { credential_ref: string };
      const path = 'setup/github-repositories';
      const input = { ...staged, page: 1, owner: 'team' };
      expect((await post(path, input, 'https://invalid.example')).status).toBe(403);
      for (const credential_ref of ['conn_secret', 'env:GITHUB_TOKEN', 'cred_missing']) {
        expect((await post(path, { ...input, credential_ref })).status).toBe(422);
      }
      expect((await post(path, { ...input, owner: 'other/team' })).status).toBe(422);
      expect(calls).toEqual([]);
      const result = await post(path, input);
      expect(result.headers.get('cache-control')).toContain('no-store');
      expect(await result.json()).toEqual({ next: 2, items: [
        { id: '45', repo: 'Team/notes', branch: 'trunk', writable: true },
        { id: '46', repo: 'Team/old', branch: 'trunk', writable: false },
      ] });
      expect(await (await post(path, { ...input, page: 2 })).json()).toEqual({
        next: null, items: [{ id: '47', repo: 'Team/last', branch: 'trunk', writable: false }],
      });
      expect(calls).toEqual(Array(2).fill('https://api.github.com/user/repos'));
    } finally {
      await server.close();
    }
  });

  test('starts cleanly with zero .env AI config, supports workspace & setup HTTP API, and seals keys cleanly', async () => {
    const dataDir = makeTempDir('patrick-setup-e2e-');
    let lastProbeStatus = 200;
    let toolProbes = 0;
    const server = await startLocalServer({
      profile: 'local',
      host: '127.0.0.1',
      port: 0,
      dataDir,
      webDistDir: null,
      feishu: false,
      env: {},
      setup: {
        cliProbes: () => {
          toolProbes++;
          return [
          { id: 'codex', installed: false, version: null, command: 'codex' },
          { id: 'grok', installed: false, version: null, command: 'grok' },
          { id: 'dsh', installed: false, version: null, command: 'dsh' },
          { id: 'pi', installed: false, version: null, command: 'pi' },
          ];
        },
        fetchImpl: async () => new Response(
          lastProbeStatus === 200 ? '{"choices":[{"message":{"content":"ok"}}]}' : lastProbeStatus === 429 ? 'insufficient_quota' : 'bad api key',
          { status: lastProbeStatus },
        ),
      },
    });

    try {
      const cookie = await openLocalSession(server.url, server.origin);
      const originHeaders = { origin: server.origin, cookie };
      const readiness = async () => (await fetch(`${server.url}/api/v1/setup/status?view=readiness`, { headers: { cookie } })).json();
      const before = toolProbes;
      expect(await readiness()).toEqual({ needs_setup: true, dismissed: false });
      const form = await fetch(`${server.url}/api/v1/setup/status?view=form`, { headers: { cookie } });
      expect(await form.json()).toMatchObject({ detected: { clis: [] }, needs_setup: true });
      expect(toolProbes).toBe(before);

      // 1. Starts without blocking and reports needs_setup: true
      const statusRes = await fetch(`${server.url}/api/v1/setup/status`, { headers: { cookie } });
      expect(statusRes.status).toBe(200);
      const statusJson = await statusRes.json() as {
        needs_setup: boolean;
        dismissed: boolean;
        active_source: string;
        presets: Array<{ id: string }>;
        optional_integrations: { workspace_dir: string | null };
      };
      expect(statusJson.needs_setup).toBe(true);
      expect(toolProbes).toBe(before + 1);
      expect(statusJson.dismissed).toBe(false);
      expect(statusJson.active_source).toBe('none');
      expect(statusJson.presets.map((p) => p.id)).toContain('openai');
      expect(statusJson.optional_integrations.workspace_dir).toBe(join(dataDir, 'workspace'));

      // 2. Markdown workspace functions completely unblocked before AI config
      const putDoc = await fetch(`${server.url}/api/v1/workspace/doc`, {
        method: 'PUT',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'knowledge/before-ai.md', content: '# Note\nWorks with zero AI config.' }),
      });
      expect(putDoc.status).toBe(200);
      const refreshed = await fetch(`${server.url}/api/v1/setup/status?view=form`, { headers: { cookie } });
      expect(await refreshed.json()).toMatchObject({ optional_integrations: { workspace_doc_count: 1 } });
      expect(toolProbes).toBe(before + 1);

      // 3. Skipping onboarding sets dismissed: true while keeping needs_setup: true
      const dismissRes = await fetch(`${server.url}/api/v1/setup/dismiss`, {
        method: 'POST',
        headers: originHeaders,
      });
      expect(dismissRes.status).toBe(200);
      const dismissedJson = await dismissRes.json() as { needs_setup: boolean; dismissed: boolean };
      expect(await readiness()).toEqual({ needs_setup: true, dismissed: true });
      expect(dismissedJson).toMatchObject({ needs_setup: true, dismissed: true });

      // 4. Connectivity probe tests 401 -> 429 quota -> 200 ok
      lastProbeStatus = 401;
      const badTest = await fetch(`${server.url}/api/v1/setup/test-ai`, {
        method: 'POST',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ backend: 'pi', preset_id: 'openai', api_key: 'sk-wrong' }),
      });
      expect(badTest.status).toBe(200);
      expect(await badTest.json()).toMatchObject({ ok: false, status: 'invalid_key' });

      lastProbeStatus = 429;
      const quotaTest = await fetch(`${server.url}/api/v1/setup/test-ai`, {
        method: 'POST',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ backend: 'pi', preset_id: 'openai', api_key: 'sk-empty' }),
      });
      expect(quotaTest.status).toBe(200);
      expect(await quotaTest.json()).toMatchObject({ ok: false, status: 'quota_exceeded' });

      lastProbeStatus = 200;
      const okTest = await fetch(`${server.url}/api/v1/setup/test-ai`, {
        method: 'POST',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ backend: 'pi', preset_id: 'openai', api_key: 'sk-valid-secret-value' }),
      });
      expect(okTest.status).toBe(200);
      expect(await okTest.json()).toMatchObject({ ok: true, status: 'ok' });

      // 5. Save AI config via Web route and confirm secret is never returned in response JSON
      const saveRes = await fetch(`${server.url}/api/v1/setup/ai`, {
        method: 'PUT',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          backend: 'pi',
          preset_id: 'openai',
          provider: 'openai',
          model_id: 'gpt-4o-mini',
          base_url: 'https://api.openai.com/v1',
          protocol: 'openai-chat',
          api_key: 'sk-valid-secret-value',
        }),
      });
      expect(saveRes.status).toBe(200);
      expect(await readiness()).toEqual({ needs_setup: false, dismissed: false });
      const saveBodyText = await saveRes.text();
      expect(saveBodyText).not.toContain('sk-valid-secret-value');
      const saveJson = JSON.parse(saveBodyText) as {
        needs_setup: boolean;
        dismissed: boolean;
        active_source: string;
        ai: { backend: string; provider: string; model_id: string; has_api_key: boolean };
      };
      expect(saveJson).toMatchObject({
        needs_setup: false,
        dismissed: false,
        active_source: 'web',
        ai: {
          backend: 'pi',
          provider: 'openai',
          model_id: 'gpt-4o-mini',
          has_api_key: true,
        },
      });

      const addressChange = await fetch(`${server.url}/api/v1/setup/ai`, {
        method: 'PUT',
        headers: { ...originHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ backend: 'pi', base_url: 'https://gateway.example/v1', model_id: 'gpt-4o-mini' }),
      });
      expect(addressChange.status).toBe(422);
      expect(await addressChange.json()).toMatchObject({ params: { reason: 'ai_key_required' } });
      const retainedConfig = await fetch(`${server.url}/api/v1/setup/status`, { headers: { cookie } });
      expect(await retainedConfig.json()).toMatchObject({ ai: { base_url: 'https://api.openai.com/v1', has_api_key: true } });

      // 6. Cross-origin POST/PUT is blocked by assertWriteOrigin
      const crossOriginRes = await fetch(`${server.url}/api/v1/setup/ai`, {
        method: 'PUT',
        headers: { origin: 'https://evil.example', cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ backend: 'pi', preset_id: 'openai', api_key: 'sk-x' }),
      });
      expect(crossOriginRes.status).toBe(403);

      // 7. Deleting saved config restores needs_setup: true
      const delRes = await fetch(`${server.url}/api/v1/setup/ai`, {
        method: 'DELETE',
        headers: originHeaders,
      });
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toMatchObject({
        needs_setup: true,
        active_source: 'none',
        ai: { backend: null, has_api_key: false },
      });
    } finally {
      await server.close();
    }
  });

  test('adopt-env captures environment AI configuration and hardened createApp does not mount setup routes', async () => {
    const dataDir = makeTempDir('patrick-setup-adopt-');
    const server = await startLocalServer({
      profile: 'local',
      host: '127.0.0.1',
      port: 0,
      dataDir,
      webDistDir: null,
      feishu: false,
      env: {
        DEEPSEEK_API_KEY: 'sk-deepseek-env',
        PATRICK_MODEL_ID: 'deepseek-chat',
        PATRICK_MODEL_BASE_URL: 'https://api.deepseek.com/v1',
        PATRICK_MODEL_PROVIDER: 'deepseek',
      },
      setup: {
        cliProbes: () => [],
      },
    });
    try {
      const cookie = await openLocalSession(server.url, server.origin);
      const initial = await (await fetch(`${server.url}/api/v1/setup/status`, { headers: { cookie } })).json() as {
        needs_setup: boolean;
        active_source: string;
        detected: { has_deepseek_key: boolean; has_any_env_ai: boolean };
      };
      expect(initial.needs_setup).toBe(false);
      expect(initial.active_source).toBe('env');
      expect(initial.detected.has_deepseek_key).toBe(true);

      const adopted = await fetch(`${server.url}/api/v1/setup/adopt-env`, {
        method: 'POST',
        headers: { origin: server.origin, cookie },
      });
      expect(adopted.status).toBe(200);
      const adoptedText = await adopted.text();
      expect(adoptedText).not.toContain('sk-deepseek-env');
      expect(JSON.parse(adoptedText)).toMatchObject({
        needs_setup: false,
        active_source: 'web',
        ai: { model_id: 'deepseek-chat', has_api_key: true },
      });
    } finally {
      await server.close();
    }

    // Hardened runtime without setup omits /api/v1/setup/* routes
    const hardenedDir = makeTempDir('patrick-hardened-');
    const hardenedRuntime = createServiceRuntime({ databasePath: join(hardenedDir, 'patrick.db') });
    try {
      const hardenedRes = await hardenedRuntime.app.request('http://127.0.0.1/api/v1/setup/status');
      expect(hardenedRes.status).toBe(404);
    } finally {
      hardenedRuntime.stop();
      await hardenedRuntime.drain();
    }
  });
});
