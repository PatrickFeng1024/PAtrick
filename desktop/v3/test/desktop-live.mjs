// Opt in only. Installed CLI accounts may consume quota. Use an empty,
// private app profile, read-only work with no roots, and fixed synthetic text.
import { _electron } from "playwright";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

assert.ok(
  process.env.APP_BIN && process.env.PATRICK_LIVE === "1",
  "Set APP_BIN and PATRICK_LIVE=1 to use the local CLI accounts",
);
const order = process.env.REVERSE
  ? ["Antigravity", "Codex"]
  : ["Codex", "Antigravity"];
const root = await mkdtemp(join(await realpath(tmpdir()), "patrick-live-"));
const home = join(root, "data");
const env = { PATRICK_V3_HOME: home, TMPDIR: root, TMP: root, TEMP: root };
for (const name of ["HOME", "PATH", "LANG", "CODEX_HOME", "PATRICK_CODEX_PATH"])
  if (process.env[name]) env[name] = process.env[name];
const launch = () =>
  _electron.launch({
    executablePath: process.env.APP_BIN,
    timeout: 35000,
    env,
  });
let app;
try {
  await mkdir(home);
  app = await launch();
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(30000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const snapshot = () =>
    page.evaluate(() => globalThis.patrick.snapshot({ compact: true }));
  async function wait(id, ready, previousRev) {
    for (let i = 0; i < 600; i++) {
      const s = await snapshot();
      const w = s.works.find((x) => x.id === id);
      if (
        s.error ||
        !w ||
        w.uncertain ||
        ["paused", "stopped", "failed"].includes(w.status) ||
        ["reply", "request"].includes(w.phase)
      )
        throw Error(
          "Live task interrupted · " +
            JSON.stringify([
              w?.agent,
              w?.status,
              w?.phase,
              w?.dispatch,
              w?.warning,
            ]),
        );
      if (ready(w)) return w;
      if (
        (w.rev !== previousRev && ["waiting", "done"].includes(w.status)) ||
        (await page.getByRole("alert").count())
      )
        throw Error("Unexpected live task state");
      await page.waitForTimeout(1000);
    }
    throw Error("Timed out waiting for synthetic task");
  }
  const archived = new Map();
  function verify(done, digest) {
    assert.ok(
      done.status === "done" && done.verdict.passed && done.verdict.archive,
    );
    assert.ok(done.verdict.digest === digest && done.report.digest === digest);
    assert.ok(
      done.evidence.some(
        (e) =>
          e.source === "owner" && e.verified && e.passed && e.digest === digest,
      ),
    );
    assert.equal(done.report.files.length, 0);
    archived.set(done.id, { digest, sessionId: done.sessionId });
  }
  await button("跳过，直接开工").waitFor();
  const initial = await snapshot();
  assert.ok(
    initial.dir === home && !initial.works.length && !initial.projects.length,
  );
  await click("跳过，直接开工");
  await click("设置");
  await page.locator(".tabs").waitFor();
  assert.deepEqual(await page.locator(".tabs button").allTextContents(), [
    "偏好",
    "编排",
    "智能体",
    "聊天",
    "学习",
  ]);
  await click("编排");
  const policy = "仅按指定的两步顺序处理合成词。";
  await page.getByRole("textbox", { name: "编排", exact: true }).fill(policy);
  await page.getByLabel("允许联网调研", { exact: true }).uncheck();
  await click("智能体");
  assert.equal(await button("刷新状态").count(), 0);
  assert.equal(await button("检查版本").count(), 0);
  // Entering the tab must perform both probes without test-side RPCs.
  for (let i = 0; i < 300; i++) {
    const { quota } = await snapshot();
    const statuses = await page
      .locator(".channel-info [role=status]")
      .allTextContents();
    if (
      order.every((a) => Number.isFinite(quota[a]?.at)) &&
      statuses.length === order.length &&
      statuses.every((label) => label && !label.includes("正在检查"))
    )
      break;
    assert.ok(i < 299, "Agent check timed out");
    await page.waitForTimeout(200);
  }
  const { quota } = await snapshot();
  for (const agent of order) {
    assert.ok(
      quota[agent]?.available && !quota[agent].blocked,
      agent + " unavailable · " + (quota[agent]?.reason ?? "未就绪"),
    );
    await page.getByLabel("允许 " + agent, { exact: true }).check();
  }
  await click("保存设置");
  await button("已保存").waitFor();
  const { settings } = await snapshot();
  assert.equal(settings.policy, policy);
  assert.equal(settings.onlineResearch, false);
  await click("← 返回对话");

  const input = page.getByLabel("工作要求", { exact: true });
  for (const [index, agent] of order.entries()) {
    await page.getByTitle("无项目对话", { exact: true }).click();
    await click("权限设置");
    await click("只读");
    await page.getByRole("button", { name: /^模型选择/ }).click();
    await click(agent + " · 默认模型");
    const token = ["MAPLE-314", "CEDAR-271"][index];
    const goal = "只回复合成词 " + token + "，不加标点，不用工具，不读写文件。";
    const followup = "只重复上一轮的合成词，不加标点，不用工具，不读写文件。";
    await input.fill(goal);
    let draft;
    for (let i = 0; i < 100 && !draft; i++) {
      draft = (await snapshot()).works.find(
        (w) => w.status === "draft" && w.goal === goal,
      );
      if (!draft) await page.waitForTimeout(80);
    }
    assert.ok(draft);
    assert.ok(!draft.projectId && !draft.roots.length);
    let sessionId,
      rev = draft.rev;
    for (const [i, text] of [goal, followup].entries()) {
      if (i) await input.fill(text);
      await click("发送");
      const w = await wait(
        draft.id,
        (w) =>
          w.status === "waiting" &&
          w.phase === "chat" &&
          w.dispatch === "settled" &&
          w.results.length === i + 1,
        rev,
      );
      rev = w.rev;
      assert.ok(w.native && w.agent === agent && w.sessionId);
      assert.equal(w.permission, "readOnly");
      assert.ok(
        !w.roots.length &&
          !w.targets.length &&
          !w.tools.length &&
          !w.requestReceipts?.length,
      );
      assert.ok(
        w.results.at(-1).text.trim() === token,
        "Unexpected synthetic reply",
      );
      assert.ok(w.messages.filter((m) => m.by === "你").at(-1).text === text);
      if (i) assert.ok(w.sessionId === sessionId && w.messages.length === 4);
      sessionId = w.sessionId;
    }
    await click("提交验收");
    const pending = await wait(draft.id, (w) => w.phase === "accept", rev);
    await click("确认验收");
    await page.getByText("已验收 · 已归档", { exact: true }).waitFor();
    verify(
      await wait(draft.id, (w) => w.status === "done"),
      pending.report.digest,
    );
  }

  // Exercise the original cross-CLI handoff via its retained API. No plan
  // or first-message confirmation belongs in the direct chat UI.
  const id = randomUUID();
  const text =
    "虚构的应用验收测试。严格安排两步。第一步由" +
    order[0] +
    "写出固定问候「你好 MAPLE-314」，第二步由" +
    order[1] +
    "复核并原样交付「你好 MAPLE-314」。两个步骤的 model 字段都留空，不调用工具，不操作文件。";
  await page.evaluate(
    async ({ id, manual, text }) => {
      const api = globalThis.patrick;
      await api.draft({ id, text, roots: [] });
      const data = { id, manual, permission: "readOnly" };
      const preview = await api.preview(data);
      if (
        preview.context.length ||
        preview.attachments.length ||
        preview.agent !== manual
      )
        throw Error("Unexpected context for synthetic task");
      await api.submit({ ...data, digest: preview.digest });
    },
    { id, manual: order[0], text },
  );
  const plan = await wait(id, (w) => w.phase === "confirm");
  assert.deepEqual(
    plan.steps.map((s) => s.agent),
    order,
  );
  assert.ok(!plan.roots.length && plan.permission === "readOnly");
  await page.evaluate((d) => globalThis.patrick.confirm(d), {
    id,
    rev: plan.rev,
    targets: [],
  });
  const delivery = await wait(id, (w) => w.phase === "accept");
  assert.deepEqual(
    delivery.results.map((r) => r.agent),
    order,
  );
  assert.ok(delivery.results.every((r) => r.text.includes("MAPLE-314")));
  await page.evaluate((d) => globalThis.patrick.accept(d), {
    id,
    rev: delivery.rev,
    digest: delivery.report.digest,
    decision: "approve",
  });
  verify(await wait(id, (w) => w.status === "done"), delivery.report.digest);

  await app.close();
  app = undefined;
  app = await launch();
  const reopened = await app.firstWindow({ timeout: 20000 });
  await reopened
    .getByRole("button", { name: /已完成工作.*3/ })
    .click({ timeout: 20000 });
  const state = await reopened.evaluate(() =>
    globalThis.patrick.snapshot({ compact: true }),
  );
  assert.ok(!state.error && state.dir === home && state.works.length === 3);
  for (const w of state.works) {
    const before = archived.get(w.id);
    assert.ok(
      before &&
        w.status === "done" &&
        w.sessionId === before.sessionId &&
        w.verdict.archive &&
        w.verdict.digest === before.digest,
    );
  }
  console.log(
    "PASS native CLI follow-ups, ordered handoff, acceptance and restart",
  );
} finally {
  try {
    await app?.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
