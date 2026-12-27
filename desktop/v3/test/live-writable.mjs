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
  await click("智能体");
  await page.getByLabel("允许 " + agent).check();
  await click("编排");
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
  await click("权限设置");
  await click("按需请求工具权限");
  await page.getByRole("button", { name: /^模型选择/ }).click();
  await page
    .getByRole("button", { name: agent + " · 默认模型", exact: true })
    .click();
  const goal =
    "模拟商城对话验收。第一轮只输出这一句中文原文，不要加引号、不要提供选项或调用工具。商品列表每页显示多少行？\n" +
    "收到下一条消息后，将工作副本 out/page-size.md 的完整内容改为回复中的阿拉伯数字及一个换行，保持 reference 目录不变。" +
    (agent === "Codex"
      ? "只使用工作副本的 write_text 工具，路径为 out/page-size.md。"
      : "只用内置文件编辑工具。") +
    "不要执行命令或联网。写入完成后只报告每页多少行。";
  await page.getByLabel("工作要求").fill(goal);
  await click("发送");
  assert.equal(await page.locator(".card.preview").count(), 0);
  let prior,
    submitted = false;
  const approved = new Set();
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
    if (w?.phase === "confirm") assert.fail("unexpected plan gate");
    if (w?.phase === "request" && !approved.has(w.request.id)) {
      const r = w.request;
      assert.equal(r.kind, "permission");
      assert.ok(
        r.detail === "创建或替换 out/page-size.md，仅本次生效。" ||
          r.detail === "out/page-size.md",
        "unexpected target in tool request",
      );
      assert.equal(w.decisions?.[0]?.channel, "auto");
      const once = r.options.find(
        (o) =>
          ["accept", "allow_once", "allow-once", "once"].includes(o.id) ||
          /^(?:Allow|Accept|Approve)(?: once| this time| for this turn)?$|^允许这一次$|^仅本次$/i.test(
            o.label,
          ),
      );
      assert.ok(
        once,
        "one-time permission missing: " + JSON.stringify(r.options),
      );
      const panel = page.getByLabel("工具权限请求", { exact: true });
      await panel
        .getByRole("button", { name: once.label, exact: true })
        .click();
      approved.add(r.id);
    }
    if (
      w?.phase === "chat" &&
      w.status === "waiting" &&
      w.dispatch === "settled" &&
      w.results.length === 2 &&
      !submitted
    ) {
      assert.ok(w.native && w.agent === agent);
      assert.equal(w.messages[0].text, goal);
      assert.equal(w.results[0].text.trim(), "商品列表每页显示多少行？");
      assert.equal(w.permission, "confirm");
      assert.ok(approved.size > 0, "missing approval");
      await click("提交验收");
      submitted = true;
    }
    if (w?.phase === "accept") {
      assert.deepEqual(new Set(w.targets), new Set(dirs));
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
    if (
      w?.phase === "reply" &&
      !w.question.researching &&
      w.advice &&
      !w.advice.auto
    )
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
