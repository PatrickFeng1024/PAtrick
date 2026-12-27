// APP_BIN=/path/to/PAtrick.app/Contents/MacOS/PAtrick node test/desktop-acceptance-live-learning.mjs
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { realpath, writeFile } from "node:fs/promises";
import { build } from "esbuild";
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
  async function accept(id) {
    await button("提交验收").click();
    const pending = work(
      await committed((s) => work(s, id)?.phase === "accept"),
      id,
    );
    assert.ok(!pending.verdict);
    await button("确认验收").click();
    const state = await committed(
      (s) =>
        work(s, id)?.status === "done" &&
        !s.learning &&
        s.jobs.some((j) => j.workId === id && j.type === "receipt"),
    );
    const done = work(state, id);
    assert.equal(done.verdict.archive, true);
    assert.equal(done.verdict.digest, pending.report.digest);
    assert.ok(
      done.evidence.some(
        (e) =>
          e.source === "owner" &&
          e.verified &&
          e.passed &&
          e.criterionId === "goal" &&
          e.ref === "owner/" + id + "/" + pending.rev &&
          e.digest === done.report.digest,
      ),
    );
    const receipts = state.jobs.filter(
      (j) => j.workId === id && j.type === "receipt",
    );
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].outcome, "passed");
    assert.ok(
      receipts[0].candidates[0].text.includes(done.report.digest.slice(0, 8)),
    );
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
    .getByRole("region", { name: "智能体提问" })
    .getByText("样本编号是什么？")
    .waitFor();
  const [first] = (await snapshot()).works;
  assert.ok(first.native && first.sessionId);
  assert.equal(first.dispatch, "accepted");
  assert.equal(first.phase, "request");
  assert.equal(first.request.kind, "question");
  assert.equal(first.messages[0].text, preference);
  assert.equal(first.messages[0].by, "你");
  assert.equal(await page.locator(".preview").count(), 0);
  const sample = "  MAPLE-314  ";
  await send(sample, "回答问题");

  // Each subsequent ordinary question becomes a separate owner decision.
  for (const [i, [q, text]] of replies.entries()) {
    const title = q.replace(/。$/u, "？");
    await incoming(title).waitFor();
    await page.getByRole("article", { name: title, exact: true }).waitFor();
    const current = work(await snapshot(), first.id);
    assert.equal(current.sessionId, first.sessionId);
    assert.equal(current.turnId, "turn-" + (i + 1));
    assert.equal(current.phase, "reply");
    assert.equal(current.decisions.length, i);
    await send(text);
  }
  await incoming(agentResult).waitFor();
  const state = await accept(first.id);
  const finished = work(state, first.id);
  assert.equal(finished.sessionId, first.sessionId);
  assert.equal(finished.dispatch, "settled");
  assert.equal(finished.results.length, replies.length + 1);
  assert.equal(finished.results.at(-1).text, agentResult);
  assert.deepEqual(finished.requestReceipts, [
    { id: first.request.id, kind: "question", text: sample },
  ]);
  assert.deepEqual(
    finished.decisions.map((d) => [d.channel, d.answer]),
    replies.map(([, text]) => ["desktop", text]),
  );
  assert.deepEqual(
    finished.messages.filter((m) => m.by === "你").map((m) => m.text),
    [preference, sample, ...replies.map(([, text]) => text)],
  );
  assert.ok(
    state.jobs.every(
      (j) =>
        j.source === "PAtrick" &&
        j.workId === first.id &&
        !j.projectId &&
        j.autoApply,
    ),
  );
  const owner = state.jobs.filter((j) => j.type === "owner");
  assert.equal(owner.length, 3);
  assert.ok(
    owner.every(
      (j) =>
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
  await incoming(agentResult).waitFor();
  await page.locator("article.automatic .message-body").waitFor();
  const auto = (await snapshot()).works.find(
    (w) => w.projectId === granted.projectId,
  );
  assert.ok(auto.native && auto.sessionId !== first.sessionId);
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
  assert.equal(decision.channel, "auto");
  assert.equal(decision.answer, choice);
  assert.equal(decision.standards[0].id, granted.id);
  assert.equal(decision.standards[0].version, granted.version);
  assert.equal(
    auto.messages[2].text,
    decision.options[decision.choiceIndex].instruction,
  );
  const final = await accept(auto.id);
  assert.deepEqual(
    final.jobs.filter((j) => j.workId === auto.id).map((j) => j.type),
    ["receipt"],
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
