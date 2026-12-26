// Exercise the real Electron layout, native picker boundary and draft queue.
// Synthetic app data only. No voice capture, accounts or external services.
import { _electron } from "playwright";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const home = mkdtempSync(join(tmpdir(), "pat-composer-"));
const app = await _electron.launch({
  ...(process.env.APP_BIN
    ? { executablePath: process.env.APP_BIN }
    : { args: ["."] }),
  env: { ...process.env, PATRICK_V3_HOME: join(home, "data") },
  timeout: 30000,
});
try {
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(8000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await button("跳过，直接开工").last().click();
  const editor = page.getByLabel("工作要求", { exact: true });
  await editor.waitFor();
  async function geometry() {
    return page.evaluate(() => {
      const box = (s) =>
        globalThis.document.querySelector(s).getBoundingClientRect();
      const root = box(".composer"),
        el = globalThis.document.querySelector(".composer textarea"),
        action = box(".dock-primary");
      return {
        bottom: root.bottom - action.bottom,
        right: root.right - action.right,
        diameter: action.width,
        y: action.bottom,
        w: el.clientWidth,
        h: el.clientHeight,
        diff: el.scrollHeight - el.scrollTop - el.clientHeight,
        overflow: el.scrollHeight - el.clientHeight,
        extra:
          globalThis.document.documentElement.scrollWidth -
          globalThis.innerWidth,
      };
    });
  }
  const empty = await geometry();
  assert.equal(empty.diameter, 32);
  assert.ok(
    empty.bottom >= 6 && empty.bottom <= 8 && empty.right === empty.bottom,
  );
  assert.equal(await button("核对首条").isDisabled(), true);
  await editor.fill("新的对话");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("abc");
  const multi = await geometry();
  assert.ok(multi.h > empty.h);
  const long = Array.from({ length: 100 }, (_, i) => "line " + i).join("\n");
  await editor.fill(long);
  const tall = await geometry();
  assert.ok(
    tall.h > multi.h && tall.h <= 450 && tall.diff <= 1 && tall.overflow > 100,
  );
  assert.equal(tall.y, empty.y);
  await editor.evaluate((el) => {
    el.scrollTop = 0;
  });
  await editor.press("End");
  await editor.pressSequentially("!");
  assert.ok((await geometry()).diff < 2);
  if (process.env.PATRICK_SCREEN)
    await page.screenshot({
      path: join(process.env.PATRICK_SCREEN, "long.png"),
    });
  await editor.fill("短句");
  const short = await geometry();
  assert.equal(short.h, empty.h);
  assert.equal(short.y, tall.y);
  await editor.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    isComposing: true,
  });
  await page.locator("nav .work").filter({ hasText: "短句" }).waitFor();
  assert.equal(await page.locator(".preview, .toast").count(), 0);
  await button("权限设置").click();
  await button("只读").click();
  assert.ok((await button("权限设置").textContent()).includes("只读"));
  await page.getByRole("button", { name: /^模型选择/ }).click();
  await button("自动选择").click();
  await page.getByRole("button", { name: /^上下文用量/ }).click();
  assert.match(await page.locator(".dock-pop").innerText(), /未报告/);
  await page.keyboard.press("Escape");
  assert.equal(await button("语音输入").count(), 1);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(640, 550),
  );
  await editor.fill(long);
  await page.waitForFunction(() => globalThis.innerWidth < 700);
  const narrow = await geometry();
  assert.equal(narrow.extra, 0);
  assert.ok(narrow.h < tall.h && narrow.diff <= 2);
  await editor.fill("恢复短句");
  const file = join(home, "资料.md");
  writeFileSync(file, "本次临时材料，供测试");
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, file);
  await button("添加附件").click();
  await button("资料.md").click();
  assert.match(await page.locator(".dock-pop pre").textContent(), /临时材料/);
  await button("移除 资料.md").click();
  assert.equal(await page.locator(".dock-files").count(), 0);
  assert.equal(await editor.inputValue(), "恢复短句");
  assert.deepEqual(errors, []);
  console.log("PASS composer", JSON.stringify({ empty, multi, tall, narrow }));
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
