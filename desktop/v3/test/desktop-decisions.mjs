// APP_BIN=/absolute/path/PAtrick.app/Contents/MacOS/PAtrick node test/desktop-decisions.mjs
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { historyFixture, waitForJobs } from "./fixtures/history.mjs";

const executablePath = process.env.APP_BIN;
assert.ok(
  executablePath && isAbsolute(executablePath),
  "Set APP_BIN to the packaged executable",
);
const f = historyFixture();
const question = "合成清单如何排列？\nA. 按日期（推荐）\nB. 按目的地";
const sentences = (offset) =>
  Array.from(
    { length: 36 },
    (_, i) => "我负责第" + (offset + i + 1) + "片区的生鲜配送调度。",
  );

function source(id, rows) {
  f.codex.threads = [
    {
      id,
      archived: false,
      revision: "v1",
      time: 1700000000000,
      assistant: question,
      messages: ["B", ...rows],
    },
  ];
  f.saveCodex();
}

// The only subprocess allowed is the fixture's read-only history peer.
// Simulate the isolated online processor entirely in the packaged main process.
function isolate({ app, session }, peer) {
  const checks = (globalThis.decisions = {
    groups: [],
    failures: 0,
    blocked: [],
  });
  const reject = () => {
    checks.blocked.push("unexpected outbound request or process");
    throw Error("Offline decisions test");
  };
  globalThis.fetch = reject;
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (_, done) => {
      checks.blocked.push("network");
      done({ cancel: true });
    },
  );
  const { PassThrough } = process.getBuiltinModule("node:stream");
  const { EventEmitter } = process.getBuiltinModule("node:events");
  const child = process.getBuiltinModule("node:child_process");
  const spawn = child.spawn;
  for (const op of [
    "spawnSync",
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "fork",
  ])
    child[op] = reject;
  child.spawn = (file, args, options) => {
    if (
      file === peer &&
      args[0] === "app-server" &&
      args[1] === "--listen" &&
      args[2] === "stdio://"
    )
      return spawn(file, args, options);
    if (
      file !== "/usr/bin/sandbox-exec" ||
      !args.includes(peer) ||
      !args.includes("--stdio") ||
      !args.includes('web_search="disabled"') ||
      options.shell !== false
    )
      return reject();
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    proc.stdin.once("finish", () => {
      proc.stdout.end();
      proc.emit("close", 0);
    });
    const send = (packet) => proc.stdout.write(JSON.stringify(packet) + "\n");
    proc.stdin.on("data", (line) => {
      const { id, method, params: p } = JSON.parse(line);
      const reply = (result) => send({ id, result });
      if (method === "initialize")
        return reply({
          codexHome: options.env.CODEX_HOME,
          userAgent: "patrick/0.180.0 (synthetic)",
        });
      if (method === "initialized") return;
      if (method === "account/read")
        return reply({
          account: { type: "chatgpt", email: "synthetic@example.invalid" },
        });
      if (method === "account/rateLimits/read") return reply({});
      if (method === "model/list")
        return reply({
          data: [{ model: "synthetic", isDefault: true }],
          nextCursor: null,
        });
      if (method === "thread/start" && p.ephemeral && !p.dynamicTools.length)
        return reply({
          model: p.model,
          modelProvider: "openai",
          approvalPolicy: p.approvalPolicy,
          isolatedDynamicTools: p.isolatedDynamicTools,
          cwd: p.cwd,
          instructionSources: [],
          runtimeWorkspaceRoots: [],
          sandbox: { type: "readOnly", networkAccess: false },
          thread: {
            id: "study",
            ephemeral: true,
            cwd: p.cwd,
            environments: [],
          },
        });
      if (method !== "turn/start" || p.threadId !== "study") return reject();
      const prompt = p.input[0].text;
      if (/合成清单|按日期|按目的地/.test(prompt)) return reject();
      const rows = JSON.parse(prompt.split("\n").at(-1));
      if (rows.length > 6 || !rows.length) return reject();
      const fail = checks.failures > 0;
      if (fail) checks.failures--;
      else checks.groups.push(rows);
      // A personal fact misclassified as a rule must be rejected locally.
      const text = fail ? "invalid" : '[{"index":0,"kind":"standard"}]';
      const turn = { id: "batch", status: "inProgress" };
      reply({ turn });
      const item = {
        type: "agentMessage",
        phase: "final_answer",
        id: "result",
        text,
      };
      send({
        method: "turn/completed",
        params: {
          threadId: p.threadId,
          turn: { ...turn, status: "completed", items: [item] },
        },
      });
    });
    return proc;
  };
  process.getBuiltinModule("node:module").syncBuiltinESMExports();
  return [
    app.isPackaged,
    app.getPath("userData"),
    process.getBuiltinModule("node:os").homedir(),
    process.env.CODEX_HOME,
  ];
}

let app;
try {
  source("defaults", []);
  const env = { ...f.env, CFFIXED_USER_HOME: f.home };
  Object.assign(process.env, env);
  const { _electron } = await import("playwright");
  app = await _electron.launch({
    executablePath,
    env,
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
  assert.deepEqual(await app.evaluate(isolate, env.PATRICK_CODEX_PATH), [
    true,
    f.dir,
    f.home,
    env.CODEX_HOME,
  ]);
  const api = {
    snapshot: () => page.evaluate(() => globalThis.patrick.snapshot()),
  };
  const checks = () => app.evaluate(() => globalThis.decisions);
  const button = (root, name) =>
    root.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  const consent = page.locator(".lr-consent");
  const box = (name) => consent.getByRole("checkbox", { name });
  const codex = box(/Codex/);
  const context = box(/在本机恢复相邻问题/);
  const all = box(/分批发送全部/);
  const reuse = box(/后续工作中引用/);
  const agent = consent.getByRole("combobox", { name: "处理方" });
  const allow = button(consent, "允许并在后台学习");
  const card = page
    .locator("details.lr-job")
    .filter({ hasText: "Codex · 现有会话", hasNotText: "已撤回" });
  const active = async (n) => {
    const jobs = await waitForJobs(api, n);
    const current = jobs.filter(
      (j) => j.partition === "active" && j.status !== "revoked",
    );
    assert.equal(current.length, 1);
    return current[0];
  };
  async function revoke() {
    await button(card, "撤回本批").click();
    await button(card, "确认撤回").click();
    await card.waitFor({ state: "detached" });
  }

  await allow.waitFor();
  assert.equal((await api.snapshot()).dir, f.dir);
  assert.equal(await context.count(), 0);
  assert.equal(await all.count(), 0);
  assert.ok(await allow.isDisabled());
  await codex.check();
  assert.equal(await context.isChecked(), false);
  assert.equal(await agent.inputValue(), "");
  assert.equal(await all.count(), 0);
  await context.check();
  await agent.selectOption("source");
  assert.equal(await all.isChecked(), false);
  await consent.getByText(/每个分区最多 24 条.*暂停/).waitFor();
  await all.check();
  assert.equal(await reuse.isChecked(), false);
  await reuse.check();
  await agent.selectOption("Codex");
  assert.ok(await context.isChecked());
  assert.equal(await all.isChecked(), false);
  assert.equal(await reuse.isChecked(), false);
  await all.check();
  const manual = box(/选择本人导出的文件/);
  await manual.check();
  assert.equal(await context.isChecked(), false);
  assert.equal(await agent.inputValue(), "");
  assert.equal(await all.count(), 0);
  await codex.uncheck();
  assert.equal(await context.count(), 0);
  assert.equal(await agent.count(), 0);
  await manual.uncheck();
  const agy = box(/Antigravity/);
  await agy.check();
  await box(/共享设备/).check();
  await agent.selectOption("source");
  assert.equal(await context.count(), 0);
  assert.equal(await all.isChecked(), false);
  await agy.uncheck();
  await codex.check();
  assert.equal(await context.isChecked(), false);
  assert.deepEqual((await api.snapshot()).jobs, []);
  assert.ok(
    f
      .calls()
      .every((m) => ["initialize", "initialized", "account/read"].includes(m)),
  );
  await allow.click();
  await page.locator(".welcome").waitFor({ state: "hidden" });
  const first = await active(2);
  assert.ok(!first.agent && !first.paired && first.read === 1);
  assert.equal(first.ambiguous, 1);
  assert.deepEqual(first.candidates, []);
  assert.deepEqual((await checks()).groups, []);
  await button(page, "设置").click();
  await button(page.locator(".tabs"), "学习").click();
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  await card.locator("summary").click();
  await card.getByText("有歧义 1", { exact: true }).waitFor();
  await revoke();

  // Explicit question recovery, capped online processing and a separate extension.
  const limited = sentences(0);
  source("limited", limited);
  await codex.check();
  assert.equal(await context.isChecked(), false);
  await context.check();
  await agent.selectOption("source");
  assert.equal(await all.isChecked(), false);
  await allow.click();
  const paused = await active(4);
  assert.equal(paused.status, "paused", paused.reason);
  assert.equal(paused.budgetPaused, true);
  assert.deepEqual([paused.sent, paused.remaining], [24, 12]);
  assert.equal(paused.paired, 1);
  assert.equal(paused.candidates.length, 1);
  const [choice] = paused.candidates;
  assert.ok(choice.paired && choice.risk === "suggested");
  assert.ok(!JSON.stringify(paused).includes("合成清单"));
  await card.locator("summary").click();
  const extend = button(card, "同意在线处理余下所有批次");
  await extend.waitFor();
  assert.equal(await button(card, "继续").count(), 0);
  for (const s of [
    "问答已配对 1",
    "有歧义 0",
    "已发送 24",
    "已返回 4",
    "已拒绝 4",
    "重试 0",
    "待归纳 12",
  ])
    await card.getByText(s, { exact: true }).waitFor();

  const row = card.locator(".lr-candidate");
  const view = row.locator(".lr-evidence");
  const inspect = button(row, "在本机查看问答");
  await row.getByText("含推荐意见", { exact: true }).waitFor();
  assert.equal(await row.locator("select,textarea,.lr-primary").count(), 0);
  assert.deepEqual(await row.getByRole("button").allTextContents(), [
    "在本机查看问答",
    "排除这条",
  ]);
  assert.ok(!(await row.textContent()).includes("合成清单"));
  const before = f.calls().length;
  await inspect.click();
  await view.waitFor();
  assert.deepEqual(await view.locator("dd").allTextContents(), [
    question,
    "B",
    "按目的地",
  ]);
  assert.ok(f.calls().slice(before).includes("thread/items/list"));
  assert.ok(!JSON.stringify(await api.snapshot()).includes("合成清单"));
  await extend.click();
  await view.waitFor({ state: "detached" });
  await card.getByText("已发送 36", { exact: true }).waitFor();
  const complete = await active(4);
  assert.equal(complete.status, "done", complete.reason);
  assert.equal(complete.remaining, 0);
  assert.deepEqual((await checks()).groups.flat().sort(), limited.sort());
  await inspect.click();
  await view.waitFor();
  await card.locator("summary").click();
  await view.waitFor({ state: "detached" });
  await card.locator("summary").click();
  await inspect.click();
  await view.waitFor();
  await button(row, "收起问答").click();
  f.codex.threads[0].assistant = question.replace("按目的地", "按成本");
  f.saveCodex();
  await inspect.click();
  await row.getByRole("alert").waitFor();
  assert.equal(await view.count(), 0);
  assert.doesNotMatch(await row.textContent(), /按目的地|按成本/);
  f.codex.threads[0].assistant = question;
  f.saveCodex();
  await inspect.click();
  await view.waitFor();
  await revoke();
  assert.equal(await page.locator(".lr-evidence").count(), 0);
  await assert.rejects(
    page.evaluate((data) => globalThis.patrick.history(data), {
      action: "inspect",
      id: complete.id,
      rev: complete.rev,
      candidateId: choice.id,
    }),
  );

  // All batches may be authorized up front. A service failure still needs
  // ordinary resume, without asking for (or silently granting) extra scope.
  const full = sentences(100);
  source("full", full);
  await app.evaluate(() => {
    globalThis.decisions.failures = 3;
    globalThis.decisions.groups = [];
  });
  await codex.check();
  assert.equal(await context.isChecked(), false);
  assert.equal(await agent.inputValue(), "");
  await agent.selectOption("Codex");
  await all.check();
  assert.equal(await context.isChecked(), false);
  await allow.click();
  const interrupted = await active(6);
  assert.equal(interrupted.status, "paused");
  assert.equal(interrupted.budgetPaused, false);
  assert.equal(interrupted.retries, 3);
  await card.locator("summary").click();
  await card.getByText("重试 3", { exact: true }).waitFor();
  assert.equal(await extend.count(), 0);
  await button(card, "继续").click();
  await card.getByText("待归纳 0", { exact: true }).waitFor();
  const done = await active(6);
  assert.equal(done.status, "done", done.reason);
  assert.equal(done.paired, 0);
  assert.deepEqual((await checks()).groups.flat().sort(), full.sort());
  await revoke();
  const final = await api.snapshot();
  assert.deepEqual(final.items, []);
  assert.ok(
    final.jobs
      .filter((j) => j.partition === "active")
      .every((j) => j.status === "revoked" && !j.candidates.length),
  );
  assert.deepEqual((await checks()).blocked, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS packaged decision consent, batch limits, resume, local Q&A and withdrawal",
  );
} finally {
  try {
    await app?.close();
  } finally {
    f.cleanup();
  }
}
