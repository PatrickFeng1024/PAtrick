// Packaged Electron E2E test for V3.4 (clean-slate root, exclusion gate + offline
// skip, Mode A/B switcher, 8 permissions, 4-notice consent, audit verify/export/purge).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

const home = mkdtempSync(join(tmpdir(), "pat-e2e-v34-"));
const legacy = mkdtempSync(join(tmpdir(), "pat-e2e-leg-"));
writeFileSync(join(legacy, "learning-exclusions.json"), JSON.stringify({ paths: [], fingerprints: [] }));
const executablePath = process.env.APP_BIN;
const app = await electron.launch({
  ...(executablePath ? { executablePath } : { args: [join(import.meta.dirname, "..")] }),
  env: {
    ...process.env,
    PATRICK_V3_HOME: home,
    PATRICK_LEGACY_HOME: legacy,
    PATRICK_CODEX_PATH: join(home, "no-codex"),
    PATRICK_AGY_PATH: join(home, "no-agy"),
  },
});

try {
  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="v34-learning-panel"]', { timeout: 15_000 });
  const notices = await page.locator('[data-testid="v34-consent-notices"]').textContent();
  assert.match(notices, /50×–73×/);
  await page.locator('[data-testid="v34-confirm-exclusions"]').click();
  await page.getByText(/已完成禁学清单确认|Exclusion gate confirmed/).waitFor({ timeout: 10_000 });

  // Skip to offline workbench.
  await page.getByRole("button", { name: /跳过，直接开工|Skip/ }).click();
  await page.getByRole("button", { name: /分身|Twin/ }).click();
  await page.waitForSelector('[data-testid="v34-governance-panel"]', { timeout: 10_000 });
  const govText = await page.locator('[data-testid="v34-governance-panel"]').textContent();
  assert.match(govText, /写文件|Write files/);
  assert.match(govText, /移到废纸篓|Move to Trash/);
  await page.getByRole("button", { name: /校验防篡改审计链|Verify audit chain/ }).click();
  await page.getByRole("button", { name: /导出审计日志|Export audit log/ }).click();
  await page.locator('[data-testid="v34-reset-perms"]').click();

  const status = await page.evaluate(() => globalThis.patrick.v34({ action: "status" }));
  assert.equal(status.config.schema_version, "3.4.0");
  assert.equal(status.config.exclusion_list_confirmed, 1);
  assert.equal(status.highRiskFlagEnabled, false);
  console.log("desktop-v34 E2E OK", status.config.schema_version);
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(legacy, { recursive: true, force: true });
}
