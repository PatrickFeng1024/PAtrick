import { expect } from '@playwright/test';
import { test } from './settings-setup-fixture.js';

const views = ['decisions', 'work', 'standards', 'knowledge', 'delegations', 'system', 'stats'];

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(`Workbench layout ${locale}`, () => {
    test.use({ locale, reducedMotion: 'reduce' });
    test('matches the seven TJ views on desktop and fits compact widths', async ({ page, runDesk }, info) => {
      const desk = await runDesk();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      for (const view of views) {
        await page.setViewportSize({ width: 1280, height: 864 });
        await page.goto(`${desk.url}/${view}`);
        const panel = page.locator(view === 'system' ? '.system-row' : view === 'stats' ? '.stats-header'
          : view === 'delegations' ? '.delegation-list button' : '.empty-state').first();
        await expect(panel).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        if (view === 'knowledge' || view === 'standards') {
          await expect(page.locator('.workspace-panel[data-compact=true]')).toBeVisible();
        }
        if (view === 'stats') {
          await expect(page.locator('.stats-usage p')).toHaveText(locale === 'zh-CN' ? '还没有模型调用记录。' : 'No model calls have been recorded yet.');
          await expect(page.locator('.stats-metric')).toHaveCount(6);
          expect.soft(await page.locator('.stats-metric').first().boundingBox()).toMatchObject({ width: 276, height: 112 });
        } else if (view === 'system') {
          await expect(page.locator('.system-row')).toHaveCount(4);
          await expect(page.locator('.system-row').nth(2)).toContainText(locale === 'zh-CN' ? '暂无待处理通知。' : 'No pending notifications.');
          for (const card of await page.locator('.system-view > .card').all()) {
            expect.soft(await card.boundingBox()).toMatchObject({ width: 864, height: 124 });
          }
        } else if (view === 'delegations') {
          expect.soft(await panel.boundingBox()).toMatchObject({ x: 324, y: 202, width: 864, height: 124 });
          await expect(panel).toContainText(locale === 'zh-CN' ? '本机默认委托' : 'Default local delegation');
          await expect(panel).not.toContainText('mandate-local-default');
        } else {
          expect.soft(await panel.boundingBox(), view).toMatchObject({
            x: 324, y: view === 'work' || view === 'knowledge' ? 264 : 202, width: 864, height: 324,
          });
          await expect(panel.locator('.primary')).toBeVisible();
        }
        await expect(page.locator('main')).not.toContainText(/spend_logs|v2-lite|QUOTA_EXCEEDED|FTS5/u);
        for (const width of [1280, 768, 390, 320]) {
          await page.setViewportSize({ width, height: width === 1280 ? 864 : 844 });
          const name = `${locale}-${view}-${width}`;
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(width);
          if (process.env.PATRICK_LAYOUT_CAPTURE && width !== 768) await page.screenshot({ path: info.outputPath(`${name}.png`) });
        }
      }
      expect(errors).toEqual([]);
    });
  });
}

test('empty actions, filter focus, Markdown tools and search recovery remain usable', async ({ page, runDesk }) => {
  const desk = await runDesk();
  await page.goto(`${desk.url}/decisions`);
  await page.getByRole('link', { name: 'View work' }).click();
  const filter = page.getByLabel('Filter work');
  await filter.focus();
  await filter.selectOption('delivered');
  await expect(page.getByRole('button', { name: 'View open work' })).toBeVisible();
  await expect(filter).toBeFocused();
  await page.getByRole('button', { name: 'View open work' }).click();
  await page.getByRole('link', { name: 'Add source' }).click();
  await expect(page.locator('[name=repo]')).toBeVisible();
  await page.locator('.crumb a').click();
  await expect(page.locator('.settings-row')).toHaveCount(6);
  await page.goto(`${desk.url}/knowledge`);
  await page.getByRole('searchbox').fill('not-in-the-workspace');
  await page.getByRole('searchbox').press('Enter');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
  await expect(page.locator('.empty-state a')).toHaveAttribute('href', '/settings/collection');
  await page.getByRole('button', { name: 'Browse all categories' }).click();
  await expect(page.getByLabel(/^Search titles/)).toBeFocused();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.goto(`${desk.url}/delegations`);
  await page.getByRole('button', { name: 'Default local delegation' }).click();
  await expect(page.locator('.delegation-detail')).not.toContainText('Budget');
  await expect(page.getByRole('button', { name: 'Pause delegation' })).toBeVisible();
});

test('shared session and vault queries survive switching views without a reload', async ({ page, runDesk }) => {
  const desk = await runDesk();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${desk.url}/settings/interaction`);
  await expect(page.locator('.feishu-fields')).toBeVisible();
  for (const [route, selector] of [['delegations', '.delegation-list'], ['settings', '.settings-grid'],
    ['settings/materials', '[data-testid=markdown-workspace-settings]'], ['knowledge', '.knowledge-search'],
    ['delegations', '.delegation-list']]) {
    await page.locator(`a[href="/${route}"]`).first().click();
    await expect(page.locator(selector).first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('default delegation can be paused, resumed, stopped and reauthorized explicitly', async ({ page, runDesk }) => {
  const desk = await runDesk();
  await page.goto(`${desk.url}/delegations`);
  await page.getByRole('button', { name: 'Default local delegation' }).click();
  const detail = page.locator('.delegation-detail');
  const dialog = page.getByRole('dialog');
  await detail.getByRole('button', { name: 'Stop delegation' }).click();
  await expect(dialog).toContainText('Revoke all execution grants');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  for (const action of ['Pause', 'Resume', 'Stop', 'Resume']) {
    const title = `${action} delegation`;
    await detail.getByRole('button', { name: title }).click();
    await dialog.getByRole('button', { name: 'Review permissions' }).click();
    const confirm = dialog.getByRole('button', { name: `Confirm: ${title}` });
    const owner = dialog.getByTestId('local-owner-confirm');
    await expect(owner.or(confirm)).toBeVisible();
    if (await owner.isVisible()) await owner.click();
    await confirm.click();
    await dialog.getByRole('button', { name: 'Done' }).click();
    if (action === 'Stop') {
      await page.reload();
      await page.getByRole('button', { name: 'Default local delegation' }).click();
      await expect(detail).toContainText('revoked');
    }
  }
  await expect(detail.getByRole('button', { name: 'Pause delegation' })).toBeVisible();
});

test('failed reads offer retry without a misleading empty state', async ({ page, runDesk }) => {
  const desk = await runDesk();
  await page.route('**/api/v1/knowledge*', (route) => route.abort(), { times: 1 });
  await page.goto(`${desk.url}/knowledge`);
  await expect(page.locator('.error-panel')).toBeVisible();
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.empty-state')).toBeVisible();
  await page.route('**/api/v1/spend*', (route) => route.abort(), { times: 1 });
  await page.goto(`${desk.url}/stats`);
  const usage = page.getByTestId('stats-spend-summary');
  await expect(usage.getByRole('alert')).toContainText('Model usage is unavailable');
  await expect(usage).not.toContainText('No model calls');
  await usage.getByRole('button', { name: 'Try again' }).click();
  await expect(usage).toContainText('No model calls');
});
