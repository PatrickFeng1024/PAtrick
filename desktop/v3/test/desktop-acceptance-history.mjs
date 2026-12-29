// From desktop/v3, with an already packaged macOS build:
// APP_BIN="/absolute/path/PAtrick.app/Contents/MacOS/PAtrick" node test/desktop-acceptance-history.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  historyFixture,
  checkImport,
  collect,
  waitForJobs,
  otherOwner,
} from "./fixtures/history.mjs";

const executablePath = process.env.APP_BIN;
assert.ok(
  executablePath && isAbsolute(executablePath),
  "Set APP_BIN to the packaged executable",
);
const f = historyFixture();
let app;
try {
  // Keep Playwright's own scratch data in the disposable profile as well.
  Object.assign(process.env, f.env);
  const { _electron } = await import("playwright");
  app = await _electron.launch({
    executablePath,
    env: f.env,
    args: [
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const profile = await app.evaluate(({ app, session }, peer) => {
    const children = process.getBuiltinModule("child_process");
    const spawn = children.spawn;
    children.spawn = (path, args, options) => {
      if (
        path !== peer ||
        args[0] !== "app-server" ||
        args[1] !== "--listen" ||
        args[2] !== "stdio://"
      )
        throw Error("Unexpected child process");
      return spawn(path, args, options);
    };
    process.getBuiltinModule("module").syncBuiltinESMExports();
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_event, cb) => cb({ cancel: true }),
    );
    return [
      app.isPackaged,
      process.getBuiltinModule("os").homedir(),
      process.env.CODEX_HOME,
      process.env.USERPROFILE,
      app.getPath("userData"),
    ];
  }, f.env.PATRICK_CODEX_PATH);
  assert.deepEqual(profile, [true, f.home, f.env.CODEX_HOME, f.home, f.dir]);
  const api = {
    snapshot: () => page.evaluate(() => globalThis.patrick.snapshot()),
    history: (data) =>
      page.evaluate((d) => globalThis.patrick.history(d), data),
  };
  await page.waitForFunction(
    () => typeof globalThis.patrick?.snapshot === "function",
  );
  const state = await api.snapshot();
  assert.equal(state.dir, f.dir);
  assert.deepEqual(state.jobs, []);
  assert.deepEqual(f.calls(), []);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const allow = page.getByRole("button", {
    name: /^允许并(?:开始|在后台学习)/,
  });
  const codex = page.getByRole("checkbox", { name: /Codex/ });
  const agy = page.getByRole("checkbox", { name: /Antigravity/ });

  async function authorize(includeAgy) {
    await allow.waitFor();
    const before = f.calls().length;
    const { jobs } = await api.snapshot();
    assert.equal(await codex.isChecked(), false);
    assert.equal(await agy.isChecked(), false);
    assert.ok(await allow.isDisabled());
    if (includeAgy) {
      await agy.click();
      await page
        .getByText("Antigravity · 本机资料库", { exact: true })
        .waitFor();
      await allow.and(page.locator(":enabled")).waitFor();
      assert.equal(await agy.isChecked(), true);
      assert.equal(f.calls().length, before);
    }
    // Checking a source can identify the account, never enumerate history.
    await codex.click();
    const processor = page.getByRole("combobox", { name: "处理方" });
    await processor.waitFor();
    await page.getByText(/Codex\s*·\s*[a-f0-9]{10}/i).waitFor();
    await allow.and(page.locator(":enabled")).waitFor();
    assert.equal(await processor.inputValue(), "");
    assert.equal(await codex.isChecked(), true);
    assert.equal(await agy.isChecked(), includeAgy);
    assert.deepEqual(f.calls().slice(before), [
      "initialize",
      "initialized",
      "account/read",
    ]);
    assert.deepEqual((await api.snapshot()).jobs, jobs);
    await allow.click();
  }
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  await authorize(true);
  await page.locator(".welcome").waitFor({ state: "hidden" });
  // These original ten suggestions have neither a bound project nor
  // explicit cross-project scope. Antigravity's index cannot attest identity.
  const entries = await checkImport(api, f);
  const first = await api.snapshot();
  assert.equal(first.settings.onboarded, true);
  assert.equal(first.learning, false);
  for (const j of first.jobs) {
    assert.equal(j.autoApply, true);
    assert.ok(!j.agent);
    assert.equal(j.accepted, 0);
    assert.deepEqual(j.changes, []);
    assert.ok(
      j.candidates.every(
        (c) =>
          c.gap ===
          (j.source === "Antigravity" ? "unknown_owner" : "missing_scope"),
      ),
    );
  }
  await collect(api, f, entries, { scope: "global" });
  assert.ok(
    !(await api.snapshot()).items.some((item) => item.text === otherOwner),
  );
  const revoke = async (jobs) => {
    for (const { id, rev } of jobs)
      await api.history({ id, rev, action: "revoke" });
  };
  await revoke((await api.snapshot()).jobs);
  const latest = await api.snapshot();
  assert.equal(latest.items.length, 8);
  assert.ok(latest.items.every((x) => x.problem.includes("撤销")));
  assert.ok(latest.jobs.every((j) => j.status === "revoked"));
  f.checkOriginals();

  // Add explicit owner statements ONLY to the disposable peer after the
  // original grant has ended. A new opt-in must be required to read them.
  const examples = [
    {
      kind: "memory",
      partition: "active",
      prefix: "这次例外，",
      text: "以后所有项目的周报先写结论。",
    },
    {
      kind: "standard",
      partition: "archive",
      prefix: "",
      text: "所有项目，我的规则是每页显示 25 条记录。",
    },
  ];
  for (const [i, x] of examples.entries()) {
    f.codex.threads.push({
      id: "global-" + x.partition,
      archived: x.partition === "archive",
      revision: "global-v1",
      time: 1700100000000 + i * 1000,
      messages: [x.prefix + x.text],
      assistant: "我喜欢冒充本人回复。",
    });
  }
  f.saveCodex();
  const contents = () =>
    [join(f.home, "codex.json"), ...f.indexes].map((path) =>
      readFileSync(path),
    );
  const frozen = contents();
  const beforeSettings = f.calls();
  await button("设置").click();
  const tabs = page.locator(".tabs");
  await tabs.waitFor();
  assert.deepEqual(await tabs.getByRole("button").allTextContents(), [
    "偏好",
    "编排",
    "智能体",
    "聊天",
    "学习",
  ]);
  await button("编排").click();
  await page.getByRole("textbox", { name: "编排", exact: true }).waitFor();
  await button("学习").click();
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  await allow.waitFor();
  assert.deepEqual(f.calls(), beforeSettings);
  assert.deepEqual((await api.snapshot()).jobs, latest.jobs);
  await authorize(false);
  const all = await waitForJobs(api, 6);
  const second = all.filter((j) => j.batch !== first.jobs[0].batch);
  assert.equal(second.length, 2);
  assert.equal(new Set(second.map((j) => j.batch)).size, 1);
  const published = await api.snapshot();
  assert.equal(published.learning, false);
  assert.equal(published.items.length, 10);
  const learned = published.items.filter((x) => x.automatic);
  assert.equal(learned.length, 2);
  for (const x of examples) {
    const j = second.find((j) => j.partition === x.partition);
    assert.equal(j.source, "Codex");
    assert.equal(j.autoApply, true);
    assert.equal(j.status, "done", j.reason);
    assert.equal(j.semantic, 0);
    assert.equal(j.failed, 0);
    assert.equal(j.checkedThreads, 2);
    assert.equal(
      j.duplicates,
      entries.filter((e) => e.source === "Codex" && e.partition === x.partition)
        .length,
    );
    assert.equal(j.results[x.kind], 1);
    assert.equal(j.accepted, 1);
    assert.deepEqual(j.candidates, []);
    assert.equal(j.changes.length, 1);
    const [change] = j.changes;
    assert.equal(change.operation, "created");
    assert.equal(change.active, true);
    const partition = x.partition === "archive" ? "归档会话" : "现有会话";
    const card = page.locator("details.lr-job").filter({
      has: page
        .locator("summary")
        .filter({ hasText: "Codex · " + partition })
        .filter({ hasText: "已整理" }),
    });
    await card.locator("summary").click();
    const label = x.kind === "memory" ? "记忆" : "判断标准";
    await card.getByText(label + " · v1 · 生效中", { exact: true }).waitFor();
    const item = learned.find((item) => item.id === change.itemId);
    assert.equal(item.kind, x.kind);
    assert.equal(item.text, x.text);
    assert.equal(item.global, true);
    assert.equal(item.status, "active");
    assert.equal(item.version, 1);
    assert.equal(item.problem, "");
    assert.deepEqual(item.agents, []);
    assert.equal(readFileSync(join(f.dir, item.path), "utf8"), x.text);
    assert.deepEqual(
      item.evidence.map((e) => [e.id, e.threadId, e.active]),
      [[change.candidateId, "global-" + x.partition, true]],
    );
    const verification = await api.history({
      action: "verify",
      id: j.id,
      rev: j.rev,
      candidateId: change.candidateId,
    });
    assert.deepEqual(verification, {
      verified: true,
      id: change.candidateId,
      start: Buffer.byteLength(x.prefix),
      end: Buffer.byteLength(x.prefix + x.text),
    });
  }
  await revoke(second);
  const final = await api.snapshot();
  assert.ok(
    final.jobs.every((j) => j.status === "revoked" && !j.candidates.length),
  );
  assert.equal(final.items.length, 8);
  assert.ok(
    final.items.every((x) => !x.automatic && x.problem.includes("撤销")),
  );
  assert.deepEqual(contents(), frozen);
  assert.deepEqual(errors, []);
  console.log(
    "PASS packaged consent, four partitions, eight reviewed Markdown items, two automatic items, byte verification and withdrawal",
  );
} finally {
  try {
    await app?.close();
  } finally {
    f.cleanup();
  }
}
