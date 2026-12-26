import { _electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "patrick-smoke-"));
const app = await _electron.launch({
  ...(process.env.APP_BIN
    ? { executablePath: process.env.APP_BIN }
    : { args: ["."] }),
  env: { ...process.env, PATRICK_V3_HOME: dir },
  timeout: 20000,
});
try {
  const page = await app.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(10000);
  await page.getByRole("button", { name: "跳过，直接开工" }).last().click();
  await page.getByText("今天想完成什么？").waitFor();
  assert.equal(
    await page.evaluate(() => typeof globalThis.require),
    "undefined",
  );
  const caps = await page.evaluate(
    async () => (await globalThis.patrick.snapshot()).caps,
  );
  assert.equal(caps.platform, process.platform);
  const box = await page.locator(".composer").boundingBox();
  assert.ok(
    box.y + box.height > page.viewportSize()?.height - 90 ||
      box.y + box.height >
        (await page.evaluate(() => globalThis.innerHeight - 90)),
  );
  await page.getByLabel("工作要求").fill("本地草稿，保留换行\n第二行");
  await page.locator("nav .work").filter({ hasText: "本地草稿" }).waitFor();
  assert.equal(
    await page.evaluate(
      async () => (await globalThis.patrick.snapshot()).works?.length,
    ),
    1,
  );
  await page.reload();
  await page.locator("nav .work").first().click();
  assert.equal(
    await page.getByLabel("工作要求").inputValue(),
    "本地草稿，保留换行\n第二行",
  );
  console.log("desktop offline, IPC, composer and draft reload OK");
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
