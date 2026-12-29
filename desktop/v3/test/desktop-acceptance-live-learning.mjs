// APP_BIN=/path/to/PAtrick.app/Contents/MacOS/PAtrick node test/desktop-acceptance-live-learning.mjs
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { realpath, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { workEvents } from "../learning-live.mjs";
import { isolatedProfile } from "./fixtures/live-learning-env.mjs";
import {
  agentResult,
  choice,
  fact,
  followup,
  order,
  preference,
  replies,
  rule,
  standard,
} from "./fixtures/live-learning.mjs";

assert.ok(
  process.env.APP_BIN,
  "Set APP_BIN to the packaged application executable",
);
const executablePath = await realpath(process.env.APP_BIN);
const profile = await isolatedProfile();
let app;
try {
  // The sandbox allows only the executable entry point. Bundle the two
  // synthetic fixture modules in the private test profile, never in the app.
  const entry = profile.env.PATRICK_CODEX_PATH;
  const bundle = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  await writeFile(entry, bundle.outputFiles[0].contents);
  process.env.TMPDIR = profile.env.TMPDIR;
  const { _electron } = await import("playwright");
  app = await _electron.launch({
    executablePath,
    env: profile.env,
    args: [
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    timeout: 40000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { packaged, home } = await app.evaluate(({ app, session }) => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_details, done) => done({ cancel: true }),
    );
    globalThis.fetch = async () => {
      throw Error("Synthetic offline profile");
    };
    return {
      packaged: app.isPackaged,
      home: process.getBuiltinModule("node:os").homedir(),
    };
  });
  assert.equal(packaged, true);
  assert.equal(home, profile.env.HOME);
  const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
  async function committed(predicate) {
    for (let i = 0; i < 300; i++) {
      const s = await snapshot();
      assert.ok(
        !s.error && !s.works.some((w) => w.status === "paused" || w.uncertain),
        "Unexpected paused work or storage error",
      );
      if (predicate(s)) return s;
      await sleep(50);
    }
    assert.fail("Timed out waiting for committed snapshot: " + predicate);
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  const input = page.getByLabel("工作要求", { exact: true });
  const send = async (text, label = "发送") => {
    await input.fill(text);
    await button(label).click();
  };
  const incoming = (text) =>
    page
      .locator("article.incoming:not(.streaming) .message-body")
      .filter({ hasText: text });
  const work = (s, id) => s.works.find((w) => w.id === id);
  // V3.2 records owner acceptance on the delivered message. There is no
  // verifiable checklist in either goal and no online study enrollment.
  async function accept(id) {
    await button("标记完成").waitFor();
    const pending = work(await snapshot(), id);
    assert.equal(pending.status, "waiting");
    assert.equal(pending.phase, "chat");
    assert.equal(pending.dispatch, "settled");
    assert.ok(!workEvents(pending).some((e) => e.outcome));
    const message = pending.messages.at(-1);
    assert.ok(message.id);
    assert.equal(message.by, "Codex");
    assert.equal(message.text, agentResult);
    const digest = hash("sha256", agentResult);
    await button("标记完成").click();
    const state = await committed(
      (s) => work(s, id)?.status === "done" && !s.learning,
    );
    const done = work(state, id);
    assert.equal(done.phase, "done");
    assert.equal(done.rev, pending.rev + 1);
    assert.ok(done.completedAt >= message.at);
    assert.deepEqual(done.delivery, {
      messageId: message.id,
      artifactDigest: digest,
      workRev: pending.rev,
      generation: pending.generation,
      criteria: [],
      outcomes: [],
      canMark: true,
      passed: false,
      acceptedBy: "owner",
      acceptedAt: done.completedAt,
      acceptedRev: pending.rev,
    });
    // The live-learning projection must yield one verified host receipt.
    const receipts = workEvents(done).filter((e) => e.outcome);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].actor, "host");
    assert.equal(receipts[0].workId, id);
    assert.deepEqual(receipts[0].outcome, {
      verified: true,
      artifactDigest: digest,
      result: "passed",
      verifiedAt: done.completedAt,
      proofRef: message.id,
      criterion: "goal",
    });
    assert.ok(done.decisions.every((d) => d.dispatch === "settled"));
    return state;
  }

  await page.locator(".welcome").waitFor();
  const initial = await snapshot();
  assert.equal(initial.dir, profile.data);
  assert.deepEqual(initial.jobs, []);
  const quota = await page.evaluate(async (settings) => {
    await globalThis.patrick.preferences({
      ...settings,
      agents: ["Codex"],
      onlineResearch: false,
      policy: "本机编排测试，仅用于分配。",
    });
    return globalThis.patrick.probe();
  }, initial.settings);
  assert.equal(quota.Codex.model, "synthetic", quota.Codex.reason);
  assert.equal(quota.Antigravity.available, false);
  await page.getByTitle("无项目对话", { exact: true }).click();
  await input.fill(preference);
  await committed((s) =>
    s.works.some((w) => w.status === "draft" && w.goal === preference),
  );
  assert.deepEqual((await snapshot()).jobs, []);
  await button("发送").click();

  // A real server question must return through its request, not turn/start.
  await page
    .getByRole("article", { name: "智能体提问", exact: true })
    .getByText("样本编号是什么？", { exact: true })
    .waitFor();
  const [first] = (await snapshot()).works;
  assert.ok(first.native && first.sessionId);
  assert.equal(first.dispatch, "accepted");
  assert.equal(first.phase, "request");
  assert.equal(first.request.kind, "question");
  assert.equal(first.request.method, "item/tool/requestUserInput");
  assert.equal(first.request.returnMode, "rpc");
  assert.equal(first.request.sourceSession.sessionId, first.sessionId);
  assert.ok(first.request.sourceSession.requestId);
  assert.equal(first.messages[0].text, preference);
  assert.equal(first.messages[0].by, "你");
  assert.equal(await page.locator(".preview").count(), 0);
  const sample = "  MAPLE-314  ";
  await send(sample, "回答问题");

  // Ordinary questions without options use the composer hint. Each is a
  // separate decision following the original RPC in the same session.
  const questions = [first.request];
  for (const [i, [title, text]] of replies.entries()) {
    await incoming(title).waitFor();
    await page
      .getByText("暂无决策建议，需要你直接输入回复", { exact: true })
      .waitFor();
    const current = work(await snapshot(), first.id);
    assert.equal(current.sessionId, first.sessionId);
    assert.equal(current.turnId, "turn-" + (i + 1));
    assert.equal(current.phase, "reply");
    assert.equal(current.decisions.length, i + 1);
    assert.equal(current.question.title, title);
    assert.equal(current.question.route, "manual_hint");
    assert.equal(current.question.returnMode, "followUp");
    assert.equal(current.question.sourceSession.sessionId, first.sessionId);
    assert.equal(current.question.sourceSession.turnId, current.turnId);
    questions.push(current.question);
    await send(text, "回答问题");
  }
  await incoming(agentResult).waitFor();
  const state = await accept(first.id);
  const finished = work(state, first.id);
  assert.equal(finished.sessionId, first.sessionId);
  assert.equal(finished.dispatch, "settled");
  assert.deepEqual(
    finished.results.map((r) => r.text),
    [...replies.map(([title]) => title), agentResult],
  );
  assert.deepEqual(finished.requestReceipts, [
    {
      id: first.request.id,
      title: "样本编号是什么？",
      revision: first.request.revision,
      step: first.request.step,
      kind: "question",
      channel: "desktop",
      generation: first.generation,
      sourceSession: first.request.sourceSession,
      dispatch: "settled",
      text: sample,
    },
  ]);
  const answers = [sample, ...replies.map(([, text]) => text)];
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
  assert.deepEqual(
    finished.decisions.map((d) => [
      d.id,
      d.title,
      d.returnMode,
      d.channel,
      d.answer,
    ]),
    questions.map((q, i) => [
      q.id,
      q.title,
      q.returnMode,
      "desktop",
      answers[i],
    ]),
  );
  assert.deepEqual(
    finished.messages.filter((m) => m.by === "你").map((m) => m.text),
    [preference, ...answers],
  );
  assert.equal(state.jobs.length, 3);
  assert.ok(
    state.jobs.every(
      (j) =>
        j.source === "PAtrick" &&
        j.type === "owner" &&
        j.workId === first.id &&
        !j.projectId &&
        j.autoApply &&
        j.semantic === 0 &&
        j.accepted === 1 &&
        j.changes.length === 1 &&
        j.changes[0].operation === "created" &&
        j.changes[0].active,
    ),
  );
  assert.deepEqual(
    state.items.map((x) => [x.text, x.kind]).sort(),
    [
      [preference, "memory"],
      [fact, "memory"],
      [standard, "standard"],
    ].sort(),
  );
  for (const item of state.items) {
    assert.equal(item.scope, "work");
    assert.equal(item.workId, first.id);
    assert.equal(item.global, false);
    assert.equal(item.status, "active");
    assert.equal(item.automatic, true);
    assert.equal(item.adopted, false);
    assert.deepEqual(item.agents, []);
    assert.ok(item.evidence.some((e) => e.active));
  }
  await page.locator('button[title="学习任务"]').click();
  const card = page.locator(".lr-job").filter({ hasText: /判断标准\s*\+1/ });
  await card.locator("summary").click();
  await card.getByText(/判断标准 · v1 · 生效中/).waitFor();
  assert.equal(await card.getByRole("button", { name: "确认收录" }).count(), 0);
  await button("← 返回对话").click();

  // The owner explicitly scopes the learned standard to a synthetic project
  // and authorizes Codex. The fixture rejects any first-turn context wrapper.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, profile.project);
  const criterion = state.items.find((x) => x.text === standard);
  const granted = await page.evaluate(
    async ({ item, text }) => {
      const api = globalThis.patrick;
      const project = await api.project({
        name: "星桥",
        roots: await api.pick(),
      });
      return api.item({
        action: "save",
        id: item.id,
        rev: item.rev,
        digest: item.diskDigest,
        text,
        topic: "report.order",
        projectId: project.id,
        agents: ["Codex"],
      });
    },
    { item: criterion, text: rule },
  );
  assert.equal(granted.status, "active");
  assert.equal(granted.adopted, false);
  assert.equal(granted.scope, "project");
  assert.deepEqual(granted.agents, ["Codex"]);
  await page.getByTitle("在 星桥 新建工作", { exact: true }).click();
  await button("权限设置").click();
  await button("只读").click();
  await send(followup);

  // Project scope makes the rule eligible. Review and share only this
  // conclusion with this question's recipient before PAtrick can answer.
  await incoming(order).waitFor();
  const request = page.getByRole("article", {
    name: "需要你决定",
    exact: true,
  });
  await request.getByText("查看并允许", { exact: true }).click();
  const pending = (await snapshot()).works.find(
    (w) => w.projectId === granted.projectId,
  );
  assert.equal(pending.phase, "reply");
  assert.equal(pending.permission, "readOnly");
  assert.equal(pending.question.title, order);
  assert.deepEqual(pending.decisions, []);
  assert.deepEqual(
    pending.messages.map((m) => m.text),
    [followup, order],
  );
  assert.equal(pending.question.grants.length, 1);
  const [preview] = pending.question.grants;
  assert.equal(preview.purpose, "reference");
  assert.equal(preview.recipient, "Codex");
  assert.equal(preview.accountRef, pending.account);
  assert.equal(preview.model, "synthetic");
  const { id, rev, version, digest } = granted;
  assert.deepEqual(preview.material, {
    answer: "本次对话中的报告先写结论，再写过程。",
    refs: [{ id, rev, version, digest }],
  });
  assert.deepEqual(
    JSON.parse(await request.locator("pre").innerText()),
    preview.material,
  );
  const reference = request.getByRole("checkbox", {
    name: "引用结论",
    exact: true,
  });
  const session = request.getByRole("checkbox", {
    name: "扩至本次会话（默认仅本题）",
    exact: true,
  });
  assert.equal(await reference.isChecked(), false);
  assert.equal(await button("允许所选项").isDisabled(), true);
  await reference.check();
  assert.equal(await session.isChecked(), false);
  await button("允许所选项").click();
  await incoming(agentResult).waitFor();
  await page.locator("article.automatic .message-body").waitFor();
  const auto = work(await snapshot(), pending.id);
  assert.ok(auto.native && auto.sessionId !== first.sessionId);
  assert.equal(auto.sessionId, pending.sessionId);
  assert.equal(auto.questionGrants.length, 1);
  const [grant] = auto.questionGrants;
  assert.equal(grant.scope, "question");
  assert.equal(grant.questionId, pending.question.id);
  assert.equal(grant.generation, pending.generation);
  assert.equal(grant.purpose, "reference");
  assert.equal(grant.token, preview.token);
  assert.equal(auto.permission, "readOnly");
  assert.deepEqual(
    auto.results.map((r) => r.text),
    [order, agentResult],
  );
  assert.deepEqual(
    auto.messages.map((m) => m.by),
    ["你", "Codex", "PAtrick", "Codex"],
  );
  assert.equal(auto.decisions.length, 1);
  const [decision] = auto.decisions;
  assert.equal(decision.id, pending.question.id);
  assert.equal(decision.channel, "auto");
  assert.equal(decision.answer, choice);
  assert.deepEqual(decision.standards, preview.material.refs);
  assert.equal(auto.messages[2].text, preview.material.answer);
  assert.equal(
    auto.messages[2].text,
    decision.options[decision.choiceIndex].instruction,
  );
  const final = await accept(auto.id);
  // The automatic answer and owner completion create no new preferences.
  assert.deepEqual(
    final.jobs.map((j) => j.id).sort(),
    state.jobs.map((j) => j.id).sort(),
  );
  assert.equal(final.items.length, 3);
  assert.deepEqual(errors, []);
  console.log(
    "PASS packaged native Codex learning, scoped automatic reply and owner acceptance",
  );
} finally {
  try {
    await app?.close();
  } finally {
    await profile.clean();
  }
}
