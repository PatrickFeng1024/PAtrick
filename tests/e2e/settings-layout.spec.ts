import { expect } from '@playwright/test';
import { test } from './settings-setup-fixture.js';

const sections = ['', 'collection', 'materials', 'execution', 'operation', 'interaction', 'preferences'];

for (const locale of ['zh-CN', 'en-US']) {
  test.describe(`Settings layout ${locale}`, () => {
    test.use({ locale, reducedMotion: 'reduce' });
    test('keeps navigation, readable fields and feedback within the viewport', async ({ page, runDesk }, info) => {
      const desk = await runDesk();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      for (const section of sections) {
        await page.setViewportSize({ width: 1280, height: 864 });
        await page.goto(`${desk.url}/settings${section ? `/${section}` : ''}`);
        const panel = page.locator(section ? 'main > .card' : '.settings-grid').first();
        await expect(panel).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await expect(page.locator('main h1')).toBeVisible();
        if (section) {
          await expect(page.locator('.settings-tabs a')).toHaveCount(6);
          await expect(page.locator('.settings-tabs a[aria-current=page]')).toHaveAttribute('href', `/settings/${section}`);
          await expect(page.locator('.crumb a')).toHaveAttribute('href', '/settings');
          if (section === 'collection') {
            await page.locator('[name=repo]').fill('TJ/workbench');
            await page.locator('[name=path]').fill('/docs');
            await expect(page.locator('[name=path]')).toHaveAttribute('aria-invalid', 'true');
          }
        } else {
          await expect(page.locator('.setting-state')).toHaveCount(6);
        }
        for (const width of [1280, 768, 390, 320]) {
          await page.setViewportSize({ width, height: width === 1280 ? 864 : 844 });
          const box = await panel.boundingBox();
          const name = `${locale}-${section || 'settings'}-${width}`;
          if (width === 1280) expect.soft(box, name).toMatchObject({ x: 324, y: section ? 256 : 202, width: 864 });
          if (width === 390) expect.soft(box, name).toMatchObject({ x: 16, width: 358 });
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), name).toBe(width);
          if (process.env.PATRICK_LAYOUT_CAPTURE && width !== 768) await page.screenshot({ path: info.outputPath(`${name}.png`) });
        }
      }
      expect(errors).toEqual([]);
    });
  });
}
