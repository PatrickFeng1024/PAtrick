// Packaged native settings journey. No Agent is authorized and no history imported.
import { _electron } from "playwright";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
assert.ok(process.env.APP_BIN);
const home = await mkdtemp(join(tmpdir(), "patrick-desktop-defaults-"));
let app, page;
const click = (name) =>
  page.getByRole("button", { name, exact: true }).last().click();
const web = () => page.getByLabel("允许联网调研");
const mode = () => page.getByLabel("标准代答");
const read = () =>
  page.evaluate(async () => (await globalThis.patrick.snapshot()).settings);
const save = async () => {
  await click("保存设置");
  await page.getByRole("button", { name: "已保存" }).waitFor();
};
async function launch(first = false) {
  if (app) await app.close();
  app = await _electron.launch({
    executablePath: process.env.APP_BIN,
    args: ["--use-mock-keychain", "--disable-background-networking"],
    env: {
      HOME: home,
      USERPROFILE: home,
      CFFIXED_USER_HOME: home,
      CODEX_HOME: join(home, ".codex"),
      PATRICK_CODEX_PATH: join(home, "no-codex"),
      PATRICK_AGY_PATH: join(home, "no-agy"),
      PATRICK_V3_HOME: home,
    },
    timeout: 35000,
  });
  page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  if (first) {
    await page.getByText(/新工作默认允许用公开关键词/).waitFor();
    await click("跳过，直接开工");
  }
  await click("设置");
  await click("编排");
  await page.getByRole("textbox", { name: "编排", exact: true }).waitFor();
}
async function check(enabled, judgmentMode) {
  assert.equal(await web().isChecked(), enabled);
  assert.deepEqual(
    await mode()
      .locator("option")
      .evaluateAll((options) => options.map((option) => option.value).sort()),
    ["auto", "blind", "suggest"],
  );
  assert.equal(await mode().inputValue(), judgmentMode);
  const stored = await read();
  assert.equal(stored.onlineResearch, enabled);
  assert.equal(stored.judgmentMode, judgmentMode);
  assert.deepEqual(stored.agents, []);
}
try {
  await launch(true);
  await check(true, "auto");
  await web().uncheck();
  await mode().selectOption("suggest");
  await save();
  await launch();
  await check(false, "suggest");
  await click("恢复默认值（开启联网调研和自动代答）");
  assert.equal(await web().isChecked(), true);
  assert.equal(await mode().inputValue(), "auto");
  assert.equal((await read()).onlineResearch, false);
  assert.equal((await read()).judgmentMode, "suggest");
  await save();
  await launch();
  await check(true, "auto");
  await click("← 返回对话");
  await click("分身");
  await page.getByText("本机资料 · 自动代答已开启", { exact: true }).waitFor();
  console.log(
    "PASS packaged defaults, no implicit Agent grants, opt-out, restart and restore",
  );
} finally {
  await app?.close();
  await rm(home, { recursive: true, force: true });
}
