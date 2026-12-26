// Opt in only. Uses installed accounts for an isolated two-step text task.
import { _electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
assert.ok(
  process.env.APP_BIN && process.env.PATRICK_LIVE === "1",
  "Set APP_BIN and PATRICK_LIVE=1 to use the local CLI accounts",
);
const home = mkdtempSync(join(tmpdir(), "patrick-live-app-"));
const launch = () =>
  _electron.launch({
    executablePath: process.env.APP_BIN,
    timeout: 35000,
    env: { ...process.env, PATRICK_V3_HOME: home },
  });
let app = await launch();
try {
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(30000);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).last();
  const click = (name) => {
    console.log(name);
    return button(name).click();
  };
  const work = () =>
    page.evaluate(async () => (await globalThis.patrick.snapshot()).works[0]);
  const wait = async (phase) => {
    let rev;
    for (let i = 0; i < 600; i++) {
      const w = await work();
      if (w?.rev !== rev) {
        console.log(
          w.rev,
          w.phase,
          w.status,
          w.agent,
          w.steps?.map((x) => x.agent),
        );
        rev = w.rev;
      }
      if (w?.phase === phase) return w;
      if (["paused", "stopped"].includes(w?.status)) throw Error(w.warning);
      await page.waitForTimeout(1000);
    }
    throw Error("Timed out waiting for " + phase);
  };
  await click("跳过，直接开工");
  await click("设置");
  await click("Agent 检查与更新");
  for (const a of ["Codex", "Antigravity"])
    await page.getByLabel("允许 " + a).check();
  await click("保存设置");
  await button("已保存").waitFor();
  await click("← 返回对话");
  const order = process.env.REVERSE
    ? ["Antigravity", "Codex"]
    : ["Codex", "Antigravity"];
  if (process.env.REVERSE) {
    await page.getByRole("button", { name: /^模型选择/ }).click();
    await click(order[0] + " · 默认模型");
  }
  await page
    .getByLabel("工作要求")
    .fill(
      "虚构的应用验收测试，严格安排两步。第一步由" +
        order[0] +
        "写一句包含 MAPLE-314 的中文问候，第二步由" +
        order[1] +
        "复核并原样交付同一句包含 MAPLE-314 的问候。两个步骤的 model 字段都留空，不调用工具，不操作文件。",
    );
  await click("核对首条");
  await page.waitForFunction(
    () =>
      globalThis.document.querySelector(".preview") ||
      globalThis.document.querySelector("[role=alert]"),
  );
  const warning = await page.locator("[role=alert]").allTextContents();
  if (warning.length) throw Error(warning.join(" "));
  await click("发送");
  const plan = await wait("confirm");
  assert.deepEqual(
    plan.steps.map((x) => x.agent),
    order,
  );
  await click("确认并开始");
  const done = await wait("accept");
  assert.ok(done.results.every((x) => x.text.includes("MAPLE-314")));
  await click("确认验收");
  await page.getByText("已验收 · 已归档", { exact: true }).waitFor();
  assert.equal((await work()).status, "done");
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow({ timeout: 20000 });
  await reopened
    .getByRole("button", { name: /已完成工作.*1/ })
    .click({ timeout: 12000 });
  assert.equal(
    await reopened.evaluate(
      async () => (await globalThis.patrick.snapshot()).works[0].status,
    ),
    "done",
  );
  console.log("live cross-CLI execution, acceptance and restart OK");
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
