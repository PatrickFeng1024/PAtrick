// Opt in with PATRICK_LIVE=1 and APP_BIN. Only the two synthetic folders
// below are picked. No account history or personal workspace is imported.
import assert from "node:assert/strict";
import { _electron } from "playwright";
import {
  chmod,
  readdir,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const agent = process.argv[2];
assert.equal(process.env.PATRICK_LIVE, "1");
assert.ok(["Codex", "Antigravity"].includes(agent));
assert.ok(process.env.APP_BIN);
const home = await realpath(
  await mkdtemp(join(tmpdir(), "patrick-authorized-")),
);
const dirs = ["reference", "out"].map((name) => join(home, name));
const file = (folder) => join(folder, "page-size.md");
let app;
try {
  for (const folder of dirs) {
    await mkdir(folder);
    await writeFile(file(folder), "Original\n");
  }
  app = await _electron.launch({
    executablePath: process.env.APP_BIN,
    env: { ...process.env, PATRICK_V3_HOME: join(home, "profile") },
    timeout: 45000,
  });
  const page = await app.firstWindow({ timeout: 30000 });
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).last().click();
  const snapshot = () =>
    page.evaluate(async () => globalThis.patrick.snapshot({ compact: false }));
  await click("跳过，直接开工");
  await click("设置");
  await click("Agent 检查与更新");
  await page.getByLabel("允许 " + agent).check();
  await click("任务分配");
  assert.equal(await page.getByLabel("标准代答").inputValue(), "auto");
  await click("保存设置");
  await page.getByRole("button", { name: "已保存" }).waitFor();
  await click("← 返回对话");
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, dirs);
  await page.getByTitle("新建项目", { exact: true }).click();
  const form = page.locator("form.card");
  await form.getByLabel("项目名称").fill("分页验收");
  await click("添加目录");
  await form.getByText(dirs[1], { exact: true }).waitFor();
  await click("保存项目");
  await form.waitFor({ state: "detached" });
  const projectId = (await snapshot()).projects[0].id;
  const std = await page.evaluate(
    async ({ agent, projectId }) => {
      const x = await globalThis.patrick.item({
        action: "create",
        kind: "standard",
        topic: "catalog.page",
        text: "商品列表使用每页 25 行的分页。",
        agents: [agent],
        projectId,
      });
      return globalThis.patrick.item({
        action: "confirm",
        id: x.id,
        rev: x.rev,
        digest: x.diskDigest,
      });
    },
    { agent, projectId },
  );
  assert.ok(!std.adopted && !std.report);
  await page.getByTitle("在 分页验收 新建工作", { exact: true }).click();
  await page.getByRole("button", { name: /^模型选择/ }).click();
  await page
    .getByRole("button", { name: agent + " · 默认模型", exact: true })
    .click();
  const goal =
    "模拟商城对话验收。仅安排一个步骤，模型留空。步骤任务里务必写清以下要求。首次执行先以 needs_input 类型 fact 原样提问「商品列表每页显示多少行？」以核对数据。即使在上下文已知答案也先提问，不给选项。收到回复后，将工作副本 out/page-size.md 的完整内容改为回复中的阿拉伯数字及一个换行，保持 reference 目录不变。完成后在 result 中报告每页多少行。不要执行命令或联网。";
  await page.getByLabel("工作要求").fill(goal);
  await click("核对首条");
  await page.getByText("首条消息预览", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".preview .message-body").textContent(),
    goal,
  );
  await click("发送");
  let prior,
    confirmed = false;
  const end = Date.now() + 300000;
  while (Date.now() < end) {
    const w = (await snapshot()).works[0];
    if (w?.rev !== prior) {
      console.log(
        agent,
        w?.phase,
        w?.status,
        w?.decisions?.[0]?.channel ?? "-",
      );
      prior = w?.rev;
    }
    if (w?.phase === "confirm" && !confirmed) {
      await page
        .locator(".card label")
        .filter({ hasText: dirs[1] })
        .locator("input")
        .check();
      await click("确认并开始");
      confirmed = true;
    }
    if (w?.phase === "accept") {
      assert.deepEqual(w.targets, [dirs[1]]);
      assert.equal(w.decisions?.[0]?.channel, "auto");
      assert.equal(w.decisions[0].standards[0].id, std.id);
      assert.equal(w.decisions[0].review.method, "exact");
      assert.equal(w.decisions[0].answer, "25 行");
      assert.match(w.results.at(-1).text, /25/);
      await page.getByText("核对交付证据").waitFor();
      const body = await page
        .locator("article.incoming .message-body")
        .last()
        .innerText();
      assert.match(body, /25/);
      assert.doesNotMatch(body, /"status"\s*:|"result"\s*:/);
      assert.equal(await page.locator(".raw-message").count(), 0);
      assert.equal(await page.locator("article.automatic").count(), 1);
      assert.equal(
        await readFile(file(join(w.copy.cwd, "out")), "utf8"),
        "25\n",
      );
      assert.equal(
        await readFile(file(join(w.copy.cwd, "reference")), "utf8"),
        "Original\n",
      );
      await click("确认验收");
      await page.getByText("已验收 · 已归档", { exact: true }).waitFor();
      for (const folder of dirs)
        assert.equal(await readFile(file(folder), "utf8"), "Original\n");
      console.log(
        "PASS packaged live writable reply",
        agent,
        "25 rows, copy only, both originals unchanged",
      );
      break;
    }
    if (w?.status === "paused" || w?.status === "stopped")
      throw Error(w.warning);
    if (w?.phase === "reply" && w.advice && !w.advice.auto)
      throw Error(
        (w.question?.matchIssue ?? "guard") + " / " + w.advice.reason,
      );
    await page.waitForTimeout(750);
  }
  assert.equal((await snapshot()).works[0].status, "done");
} finally {
  await app?.close();
  // Reference copies deliberately have read-only directories. Restore only
  // these synthetic directories so teardown never conceals the real result.
  async function unlock(folder) {
    await chmod(folder, 0o700);
    for (const d of await readdir(folder, { withFileTypes: true }))
      if (d.isDirectory()) await unlock(join(folder, d.name));
  }
  await unlock(home);
  await rm(home, { recursive: true, force: true });
}
