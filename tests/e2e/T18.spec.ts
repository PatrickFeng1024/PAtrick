import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalServer } from '../../apps/service/src/server.js';

test('source setup offers exactly two supported connectors and no implicit task switch', async ({ page }) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'patrick-collection-ui-'));
  const server = await startLocalServer({ host: '127.0.0.1', port: 0, dataDir, env: {}, hub: 'disabled', feishu: false,
    webDistDir: join(process.cwd(), 'apps/web/dist') });
  try {
    await page.goto(`${server.url}/settings/collection`);
    const options = page.locator('select:has(option[value=github]) option');
    await expect(options).toHaveCount(2);
    expect(await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('value')).sort())).toEqual(['directory', 'github']);
    await expect(page.locator('form.source-form input[type=checkbox]')).toHaveCount(0);
  } finally {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
