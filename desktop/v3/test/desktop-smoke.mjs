import { _electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "patrick-smoke-"));
const app = await _electron.launch({
  ...(process.env.APP_BIN && { executablePath: process.env.APP_BIN }),
  args: [
    ...(process.env.APP_BIN ? [] : ["."]),
    "--use-mock-keychain",
    "--disable-background-networking",
  ],
  env: {
    HOME: dir,
    CFFIXED_USER_HOME: dir,
    USERPROFILE: dir,
    CODEX_HOME: join(dir, ".codex"),
    PATRICK_CODEX_PATH: join(dir, "no-codex"),
    PATRICK_AGY_PATH: join(dir, "no-agy"),
    PATRICK_V3_HOME: dir,
  },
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
  const snapshot = () =>
    page.evaluate(() => globalThis.patrick.snapshot({ compact: true }));
  const { caps, settings } = await snapshot();
  assert.equal(caps.platform, process.platform);
  const mark = await page.locator("aside .patrick-mark").boundingBox();
  if (process.platform === "darwin") assert.ok(mark.y >= 36);
  const folder = page.locator("nav section .line > svg").first();
  const archive = page.getByRole("button", { name: /已完成工作/ });
  const archiveIcon = archive.locator("svg").first();
  assert.equal(
    (await archiveIcon.boundingBox()).x,
    (await folder.boundingBox()).x,
  );
  await archive.click();
  assert.equal(await archive.getAttribute("aria-expanded"), "true");
  await archive.click();
  assert.equal(await archive.getAttribute("aria-expanded"), "false");
  assert.deepEqual(settings.agents, []);
  const box = await page.locator(".composer").boundingBox();
  assert.ok(
    box.y + box.height > page.viewportSize()?.height - 90 ||
      box.y + box.height >
        (await page.evaluate(() => globalThis.innerHeight - 90)),
  );
  const input = page.getByLabel("工作要求", { exact: true });
  const send = page
    .locator(".composer")
    .getByRole("button", { name: "发送", exact: true });
  assert.ok(await send.isDisabled());
  const text = "  本地草稿，保留换行\n第二行  ";
  await input.fill(text);
  await page.locator("nav .work").filter({ hasText: "本地草稿" }).waitFor();
  const { works } = await snapshot();
  assert.equal(works.length, 1);
  assert.equal(works[0].status, "draft");
  assert.equal(works[0].goal, text);
  assert.deepEqual(works[0].messages, []);
  // A single click goes directly to the authorization boundary. An offline
  // rejection must leave the exact text and persisted draft intact.
  await send.click();
  await page
    .locator(".chat-error")
    .filter({ hasText: /允许处理|未授权|不可用/ })
    .waitFor();
  assert.equal(
    await page.getByText("首条消息预览", { exact: true }).count(),
    0,
  );
  assert.equal(
    await page.getByRole("button", { name: "确认并开始", exact: true }).count(),
    0,
  );
  assert.equal(await input.inputValue(), text);
  assert.deepEqual((await snapshot()).works, works);
  await page.reload();
  await page.locator("nav .work").first().click();
  assert.equal(await input.inputValue(), text);
  console.log(
    "desktop offline, IPC, direct send rejection and draft reload OK",
  );
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
