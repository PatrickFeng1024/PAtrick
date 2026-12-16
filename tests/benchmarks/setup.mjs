import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalServer } from '../../apps/service/src/server.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'patrick-readiness-'));
let server;
try {
  server = await startLocalServer({
    profile: 'local', host: '127.0.0.1', port: 0, dataDir, feishu: false,
    webDistDir: null, env: { PATH: process.env.PATH },
  });
  const response = await fetch(`${server.url}/api/v1/session/local`, {
    method: 'POST', headers: { origin: server.origin, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const views = new Map([['', []], ['?view=form', []], ['?view=readiness', []]]);
  for (let round = -3; round < 21; round++) {
    for (const [query, times] of views) {
      const start = performance.now();
      const status = await fetch(`${server.url}/api/v1/setup/status${query}`, { headers: { cookie } });
      const result = await status.json();
      const elapsed = performance.now() - start;
      assert.equal(status.status, 200);
      assert.equal(result.needs_setup, true);
      assert.equal(result.dismissed, false);
      if (query === '?view=readiness') assert.equal(Object.keys(result).length, 2);
      else assert.equal(result.detected.clis.length, query ? 0 : 4);
      if (round >= 0) times.push(elapsed);
    }
  }
  for (const [query, times] of views) {
    times.sort((left, right) => left - right);
    console.log({ view: query || 'full', medianMs: times[10].toFixed(3), p95Ms: times[19].toFixed(3) });
  }
} finally {
  await server?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
