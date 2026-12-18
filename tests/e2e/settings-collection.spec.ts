import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { createBlobStore, openDatabase, type SqliteDatabase } from '@patrick/storage';
import { startLocalServer, type LocalServerHandle } from '../../apps/service/src/server.js';
import {
  collectionBranch, collectionRepo, collectionToken, collectionTreePath,
  startCollectionUpstream,
} from '../support/collection-upstream-fixture.js';

type CollectionFixture = {
  start: (options?: { credentialProvider?: boolean; sourcePollMs?: number; now?: () => Date }) => Promise<LocalServerHandle>;
  upstream: Awaited<ReturnType<typeof startCollectionUpstream>>;
  folder: string;
};

const test = base.extend<{ collection: CollectionFixture }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a fixture dependency object.
  collection: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), 'patrick-settings-collection-'));
    const folder = join(root, 'source-files');
    mkdirSync(folder);
    const upstream = await startCollectionUpstream();
    let desk: LocalServerHandle | undefined;
    try {
      await use({ upstream, folder, async start({ credentialProvider = true, sourcePollMs = 60_000, now } = {}) {
        const port = desk?.port ?? 0;
        await desk?.close();
        desk = await startLocalServer({
          host: '127.0.0.1', port, dataDir: join(root, 'data'), env: {}, hub: 'disabled', feishu: false,
          webDistDir: process.env.PATRICK_SETTINGS_WEB_DIST,
          githubFetch: upstream.githubFetch, pollMs: { sources: sourcePollMs }, now, setup: { cliProbes: () => [] },
          appOptions: () => {
            return {
              ...(!credentialProvider ? { sourceCredentialStore: undefined, githubApi: undefined } : {}),
            };
          },
    });
        return desk;
      } });
    } finally {
      await desk?.close();
      await upstream.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
});

const frequency = 'Collection frequency';
const githubTarget = (path: string) => `github://${collectionRepo}@${collectionBranch}/${path}`;
const sourceForm = (page: Page) => page.locator('form.source-form');
const startButton = (page: Page) => page.getByRole('button', { name: 'Start collection' });
const success = (page: Page) => page.getByText('Source saved. Collection started.');
const detailRegion = (page: Page) => page.getByRole('region', { name: 'Source details' });
const sourceButton = (page: Page, target: string) => page.getByRole('button', { name: target, exact: true });

function inspect<T>(desk: LocalServerHandle, read: (db: SqliteDatabase) => T): T {
  const db = openDatabase(desk.databasePath);
  try { return read(db); } finally { db.close(); }
}

function sourceConfig(desk: LocalServerHandle, target: string) {
  return inspect(desk, (db) => db.prepare(`SELECT source_id, connector_type, config_revision, status,
    frequency, has_trigger_rule, credential_ref FROM source_configs WHERE normalized_target=?`).get(target)) as {
      source_id: string; config_revision: number; status: string; credential_ref: string | null;
    } | undefined;
}

function admittedWork(desk: LocalServerHandle) {
  return inspect(desk, (db) => db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE destination='source-work'").get());
}

async function contentsFor(desk: LocalServerHandle, target: string) {
  const objects = inspect(desk, (db) => db.prepare(`SELECT o.locator,r.content_hash FROM source_configs c
    JOIN source_objects o USING(source_id) JOIN source_revisions r USING(source_id,object_id,observed_seq)
    WHERE c.normalized_target=? AND o.tombstone=0 ORDER BY o.locator`).all(target)) as { locator: string; content_hash: string }[];
  const blobs = createBlobStore(join(desk.dataDir, 'blobs'));
  return Promise.all(objects.map(async ({ locator, content_hash }) => ({
    locator, contents: Buffer.from(await blobs.readBlob(content_hash)).toString(),
  })));
}

async function apply(page: Page, region: Locator, target: string) {
  await region.getByLabel('Registered target').selectOption({ label: target });
  const next = region.getByRole('button', { name: 'Continue' });
  await next.click();
  await expect(region.getByText('Validation passed')).toBeVisible();
  await next.click();
  const confirm = region.getByRole('button', { name: 'Confirm and apply' });
  const confirmOwner = page.getByTestId('local-owner-confirm');
  await expect(confirm.or(confirmOwner)).toBeVisible();
  if (await confirmOwner.isVisible()) await confirmOwner.click();
  const previousChange = new URL(page.url()).searchParams.get('change');
  await confirm.click();
  await page.waitForURL((url) => Boolean(url.searchParams.get('change')) && url.searchParams.get('change') !== previousChange);
  await expect(page.getByTestId('settings-change-receipt').getByText('Verified after applying')).toBeVisible();
}

async function collect(page: Page, count: number) {
  const detail = detailRegion(page);
  const completed = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/collect'));
  await detail.getByRole('button', { name: 'Collect Now' }).click();
  const response = await completed;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ data: { collected: true, object_count: count } });
  await expect(detail.getByText(`Collection completed: ${count} item(s) updated`)).toBeVisible();
}

async function startGithub(page: Page, token: string) {
  const input = page.getByLabel('Access token');
  await input.fill(token);
  const saved = page.waitForResponse((response) => response.url().endsWith('/sources/credentials'));
  await startButton(page).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  const result = await response.json() as { credential_ref: string };
  expect(result.credential_ref).toMatch(/^cred_/u);
  expect(JSON.stringify(result)).not.toContain(token);
  await expect(input).toHaveValue('');
  return result.credential_ref;
}

async function openGithub(page: Page, repo: string, path: string) {
  const type = page.getByLabel('Source type');
  await expect(type).toHaveValue('github');
  await expect.poll(() => type.locator('option').evaluateAll((items) => items.map((item) => item.getAttribute('value'))))
    .toEqual(['github', 'directory']);
  await type.selectOption('github');
  await expect(page.getByLabel('Branch')).toHaveValue('main');
  await expect(page.getByRole('button', { name: 'Stage the token' })).toHaveCount(0);
  await expect(page.getByLabel('Show legacy source options')).toHaveCount(0);
  await page.getByLabel('Repository', { exact: true }).fill(repo);
  await page.getByLabel('Branch').fill(collectionBranch);
  await page.getByLabel(/(?:folder|repository-relative) path/i).fill(path);
  await expect(startButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Preview source' })).toHaveCount(0);
}

async function manageSource(page: Page, desk: LocalServerHandle, target: string, nextFrequency: string) {
  const detail = detailRegion(page);
  await detail.getByRole('button', { name: 'Change frequency' }).click();
  await detail.getByLabel(frequency).selectOption(nextFrequency);
  await apply(page, detail, target);
  expect(sourceConfig(desk, target)).toMatchObject({ config_revision: 2, frequency: nextFrequency, has_trigger_rule: 0 });
  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(detail.getByText(`Collection frequency: ${nextFrequency}`, { exact: false })).toBeVisible();

  await detail.getByRole('button', { name: 'Pause collection' }).click();
  await apply(page, detail, target);
  expect(sourceConfig(desk, target)).toMatchObject({ status: 'paused', config_revision: 3 });
  await expect(detail.getByRole('button', { name: 'Collect Now' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Resume collection' }).click();
  await apply(page, detail, target);
  expect(sourceConfig(desk, target)).toMatchObject({ status: 'enabled', config_revision: 4 });
  await collect(page, 0);
  await detail.getByRole('button', { name: 'Disconnect source' }).click();
  await apply(page, detail, target);
  expect(sourceConfig(desk, target)).toMatchObject({ status: 'disconnected', config_revision: 5 });
  await expect(detail.getByRole('button', { name: /Collect Now|Resume collection|Change frequency/ })).toHaveCount(0);
  await page.reload();
  await sourceButton(page, target).click();
  await expect(detail.getByText('Disconnected', { exact: false })).toBeVisible();
}

test('GitHub field corrections prevent invalid requests and distinguish missing paths from token failures', async ({ page, collection }) => {
  const desk = await collection.start();
  collection.upstream.putFile('docs/guide.md', '# Guide\n');
  await page.goto(`${desk.url}/settings/collection`);
  await openGithub(page, `https://github.com/${collectionRepo}`, '/docs');
  const start = startButton(page);
  const path = page.getByLabel('Repository-relative path');
  const branch = page.getByLabel('Branch', { exact: true });
  await expect(path).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Access token').fill('bad token');
  await expect(start).toBeDisabled();
  await page.getByLabel('Access token').fill(`  ${collectionToken}  `);
  await expect(start).toBeDisabled();
  await page.getByRole('button', { name: 'Remove slash' }).click();
  await expect(path).toHaveValue('docs');
  await branch.fill('wrong..ref');
  await expect(start).toBeDisabled();
  await branch.fill(collectionBranch);
  expect(collection.upstream.githubRequests).toEqual([]);
  await path.fill('missing');
  await start.click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Path not found');
  await expect(path).toBeFocused();
  expect(sourceConfig(desk, githubTarget('docs'))).toBeUndefined();
  await path.fill('docs');
  await start.click();
  await expect(success(page)).toContainText(githubTarget('docs'));
  await expect(page.getByLabel('Registered target')).toHaveCount(0);
  await expect(detailRegion(page)).toContainText(githubTarget('docs'));
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByLabel('Access token').focus();
  await page.keyboard.press('Tab');
  await expect(sourceForm(page).getByLabel(frequency)).toBeFocused();
  await page.getByLabel('Access token').fill('new-token');
  await expect(page.getByLabel('Access token')).toBeFocused();
  await expect(success(page)).toHaveCount(0);
  await expect(start).toBeEnabled();
  expect(sourceConfig(desk, githubTarget('docs'))).toMatchObject({ config_revision: 1 });
});

test('GitHub verifies and saves a path in one click, then collects after a restart', async ({ page, collection }) => {
  let desk = await collection.start();
  const text = '# Scoped fixture guide\n- [ ] Add support for offline drafts\n';
  const blobPath = collection.upstream.putFile('docs/guide.md', text);
  const outsidePath = collection.upstream.putFile('docs-private/hidden.md', '# Excluded\n');
  const target = githubTarget('docs');
  await page.goto(`${desk.url}/settings/collection`);
  await openGithub(page, collectionRepo, './docs/');
  await startGithub(page, 'invalid-fixture-token');
  await expect(page.locator('main').getByRole('alert')).toContainText('GitHub rejected this token');
  expect(sourceConfig(desk, target)).toBeUndefined();

  const region = sourceForm(page);
  expect(await region.getByLabel(frequency).locator('option').evaluateAll((items) => items.map((item) => item.getAttribute('value'))))
    .toEqual(['poll', '30m', '1h', '6h', '24h']);
  await region.getByLabel(frequency).selectOption('30m');
  await expect(region.getByRole('checkbox')).toHaveCount(0);
  const staged = await startGithub(page, collectionToken);
  await expect(success(page)).toContainText(target);
  await expect(page.getByRole('button', { name: 'Confirm and apply' })).toHaveCount(0);
  const saved = sourceConfig(desk, target);
  await expect(startButton(page)).toBeDisabled();
  const tokenInput = page.getByLabel('Access token');
  await expect(tokenInput).toHaveValue('');
  await expect(tokenInput).toHaveAttribute('aria-invalid', 'false');
  await tokenInput.focus();
  await tokenInput.blur();
  await expect(tokenInput).toHaveAttribute('aria-invalid', 'true');
  await expect(tokenInput).toHaveAccessibleDescription('Fill in this field.');
  expect(saved).toMatchObject({ connector_type: 'github', status: 'enabled', config_revision: 1, frequency: '30m', has_trigger_rule: 0 });
  expect(saved?.credential_ref).toMatch(/^conn_/u);
  expect(saved?.credential_ref).not.toBe(staged);
  expect(statSync(join(desk.dataDir, 'credentials', 'sources', saved!.credential_ref!)).mode & 0o777).toBe(0o600);

  desk = await collection.start();
  await page.goto(`${desk.url}/settings/collection`);
  await sourceButton(page, target).click();
  await collect(page, 1);
  await expect(detailRegion(page)).toContainText('First successful collection');
  expect(await contentsFor(desk, target)).toEqual([{ locator: 'docs/guide.md', contents: text }]);
  expect(collection.upstream.githubRequests.slice(-2)).toEqual([collectionTreePath, blobPath]);
  expect(collection.upstream.githubRequests).not.toContain(outsidePath);
  expect(admittedWork(desk)).toEqual({ n: 0 });
  await page.getByRole('checkbox', { name: /Add support for offline drafts/ }).check();
  await page.getByRole('button', { name: /Start selected/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => admittedWork(desk)).toEqual({ n: 1 });
  await collect(page, 0);
  await manageSource(page, desk, target, '6h');
});

test('GitHub accepts a repository URL and saves an explicitly approved repository root', async ({ page, collection }) => {
  const desk = await collection.start();
  const target = githubTarget('.');
  collection.upstream.putFile('README.md', '# Root\n');
  collection.upstream.putFile('docs/guide.md', '# Nested\n');
  await page.goto(`${desk.url}/settings/collection`);
  await openGithub(page, `https://github.com/${collectionRepo}.git`, '.');
  await startGithub(page, collectionToken);
  await expect(success(page)).toContainText(target);
  await page.reload();
  await sourceButton(page, target).click();
  await collect(page, 2);
  expect(await contentsFor(desk, target)).toEqual([
    { locator: 'README.md', contents: '# Root\n' }, { locator: 'docs/guide.md', contents: '# Nested\n' },
  ]);
  expect(admittedWork(desk)).toEqual({ n: 0 });
});

test('replacing a GitHub token clears prior success and cannot overwrite the saved source', async ({ page, collection }) => {
  const desk = await collection.start();
  collection.upstream.putFile('docs/guide.md', '# Verified\n');
  await page.goto(`${desk.url}/settings/collection`);
  await openGithub(page, collectionRepo, 'docs');
  await startGithub(page, collectionToken);
  await expect(success(page)).toBeVisible();
  const previous = sourceConfig(desk, githubTarget('docs'));

  await startGithub(page, 'invalid-replacement-token');
  await expect(success(page)).toHaveCount(0);
  await expect(page.locator('main').getByRole('alert')).toBeVisible();
  expect(sourceConfig(desk, githubTarget('docs'))).toEqual(previous);
});

test('the unavailable GitHub credential provider prevents staging and creating a source', async ({ page, collection }) => {
  const desk = await collection.start({ credentialProvider: false });
  await page.goto(`${desk.url}/settings/collection`);
  await openGithub(page, collectionRepo, 'docs');
  await page.getByLabel('Access token').fill(collectionToken);
  const response = page.waitForResponse((reply) => reply.url().endsWith('/sources/credentials'));
  await startButton(page).click();
  const returned = await response;
  expect(returned.status()).toBe(503);
  expect(await returned.json()).toMatchObject({ code: 'UNAVAILABLE', params: { reason: 'credential_provider_not_configured' } });
  await expect(page.locator('main').getByRole('alert')).toBeVisible();
  await expect(startButton(page)).toBeEnabled();
  expect(collection.upstream.githubRequests).toEqual([]);
  expect(sourceConfig(desk, githubTarget('docs'))).toBeUndefined();
});

test('an approved local folder collects actual files and persists lifecycle changes', async ({ page, collection }) => {
  const desk = await collection.start();
  const initial = '# Original folder document\n- [ ] Fix the sign-in form\n';
  writeFileSync(join(collection.folder, 'note.md'), initial);
  await page.goto(`${desk.url}/settings/collection`);
  await page.getByLabel('Source type').selectOption('directory');
  await page.getByLabel('Folder path').fill(collection.folder);
  await expect(sourceForm(page).getByRole('checkbox')).toHaveCount(0);
  await startButton(page).click();
  const target = await success(page).locator('code').innerText();
  expect(target).toContain('source-files');
  await page.reload();
  await sourceButton(page, target).click();
  await expect(detailRegion(page)).toContainText('Directory reading is available.');
  await collect(page, 1);
  expect(await contentsFor(desk, target)).toEqual([{ locator: 'note.md', contents: initial }]);
  await page.goto(`${desk.url}/decisions`);
  await expect(page.getByRole('checkbox', { name: /Fix the sign-in form/ })).toBeVisible();
  await expect(page.locator('main .empty-state')).not.toBeVisible();
  await page.getByRole('button', { name: 'Dismiss all' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Suggestions dismissed. No tasks created.', { exact: false })).toBeVisible();
  await expect(page.locator('.source-suggestions a')).toHaveCount(0);
  expect(admittedWork(desk)).toEqual({ n: 0 });
  await page.goto(`${desk.url}/settings/collection`);
  await sourceButton(page, target).click();
  await manageSource(page, desk, target, '24h');
});

test('the source inventory paginates without carrying a selection to the next page', async ({ page, collection }) => {
  const desk = await collection.start();
  const target = (index: number) => `https://inventory.example.test/source-${String(index).padStart(2, '0')}`;
  inspect(desk, (db) => {
    const now = new Date().toISOString();
    const insert = db.prepare(`INSERT INTO source_configs (source_id,account_id,data_domain,connector_type,normalized_target,
      physical_root,scope_json,excludes_json,credential_ref,frequency,history,has_trigger_rule,enabled,status,config_revision,
      schema_version,created_at,updated_at) VALUES (?,'owner','personal','directory',?,?,'{}','[]',NULL,'poll','none',0,0,'paused',1,'1.0',?,?)`);
    for (let index = 0; index < 51; index += 1) {
      insert.run(`src_inventory_${String(index).padStart(2, '0')}`, target(index), target(index), now, now);
    }
  });
  await page.goto(`${desk.url}/settings/collection`);
  await sourceButton(page, target(0)).click();
  await expect(detailRegion(page)).toContainText(target(0));
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(sourceButton(page, target(50))).toBeVisible();
  await expect(sourceButton(page, target(0))).toHaveCount(0);
  await expect(detailRegion(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to first page' }).click();
  await expect(sourceButton(page, target(0))).toBeVisible();
  await expect(sourceButton(page, target(50))).toHaveCount(0);
});
