// Run from desktop/v3 after building, with node /path/to/test/desktop-learning.mjs.
// Set APP_BIN to the packaged Electron executable for the same smoke test.
// Exercise the shipped renderer, preload, host and real on-disk journal together.
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const cwd = process.cwd();
const binary = process.env.APP_BIN && resolve(process.env.APP_BIN);
const require = createRequire(join(cwd, "package.json"));
assert.equal(
  require("./package.json").name,
  "patrick-desktop",
  "Run from desktop/v3",
);
const imports = [
  [
    "first.json",
    JSON.stringify({
      messages: [
        { role: "user", text: "以后合成周报先写结论。" },
        { role: "assistant", text: "我喜欢这段不应出现的回复。" },
        { role: "user", text: "仅本次使用另一种格式。" },
      ],
    }),
  ],
  [
    "second.jsonl",
    JSON.stringify({ role: "user", text: "我喜欢用合成图表展示进度。" }) + "\n",
  ],
];
const restated = "以后合成周报先写结论，再列风险。";
const edited =
  "# 合成周报\n\n先写**结论**，再列风险。\n\n[示例](https://preview.invalid/doc) ![占位](https://preview.invalid/img)";
const draft = edited + "\n\n本地草稿：添加下一步。";
const external = edited + "\n\n外部编辑：补充日期。";
const merged = external + "\n\n本地草稿：添加下一步。";

// Keep the temporary profile outside the checkout even if copied into its test/ directory.
const base =
  resolve(import.meta.dirname, "..") === cwd ? tmpdir() : import.meta.dirname;
const sandbox = await mkdtemp(join(await realpath(base), ".e2e-"));
const home = join(sandbox, "home");
const data = join(sandbox, "data");
const files = imports.map(([name]) => join(sandbox, name));
const peer = join(home, "synthetic-codex");
const historical = "以后所有项目的月报先列风险。";
const threshold = "所有项目以后验收 20 题，至少答对 18 题才沿用单索引。";
const correction = "以后所有项目的月报改为先写结论。";
const agentReply = "我偏好月报先写其他结论。";
const button = (where, name) =>
  where.getByRole("button", { name, exact: true });
const previousTmp = process.env.TMPDIR;
let app, page, phase;
const errors = [];
function step(name) {
  phase = name;
  console.log("Checking", name);
}
const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
// Await one complete preload round trip before testing or polling again.
// A Promise returned from a browser predicate can itself be truthy.
async function waitForSnapshot(description, ready) {
  const deadline = Date.now() + 20000;
  do {
    const state = await snapshot();
    assert.equal(state.error, "");
    if (ready(state)) return state;
    await delay(75);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for " + description);
}
const item = () =>
  snapshot().then((s) => {
    assert.equal(s.items.length, 1);
    return s.items[0];
  });
const job = () =>
  snapshot().then((s) => {
    assert.equal(s.jobs.length, 1);
    return s.jobs[0];
  });
async function boot() {
  // Playwright's own artifacts and the child environment are both disposable.
  process.env.TMPDIR = sandbox;
  const { _electron } = await import("playwright");
  app = await _electron.launch({
    cwd,
    ...(binary ? { executablePath: binary } : {}),
    args: [
      // executablePath skips Playwright's default Electron launch switches.
      ...(binary
        ? [
            "--no-first-run",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-features=PaintHolding",
          ]
        : ["."]),
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    timeout: 60000,
    env: {
      HOME: home,
      USERPROFILE: home,
      TMPDIR: sandbox,
      TEMP: sandbox,
      TMP: sandbox,
      XDG_CONFIG_HOME: home,
      XDG_CACHE_HOME: home,
      PATRICK_V3_HOME: data,
      CODEX_HOME: join(home, ".codex"),
      PATRICK_CODEX_PATH: peer,
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
    },
  });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  const host = await app.evaluate(({ app }) => ({
    root: app.getAppPath(),
    packaged: app.isPackaged,
  }));
  assert.equal(host.packaged, !!binary);
  const entry = join(
    host.packaged ? host.root : join(cwd, "dist"),
    "index.html",
  );
  await page.waitForURL(pathToFileURL(entry).href);
  await page.waitForFunction(
    () => typeof globalThis.patrick?.snapshot === "function",
  );
  const state = await snapshot();
  assert.equal(await realpath(state.dir), await realpath(data));
  assert.equal(state.error, "");
  assert.deepEqual(state.settings.agents, []);
  assert.equal(
    await page.evaluate(() => typeof globalThis.require),
    "undefined",
  );
  // Simulate file selection and deny all outbound traffic and real subprocesses.
  await app.evaluate(({ dialog, session }, paths) => {
    const checks = (globalThis.learningChecks = {
      dialogs: [],
      outbound: 0,
      children: 0,
      history: [],
      turns: [],
      versions: [],
    });
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_event, cb) => {
        checks.outbound++;
        cb({ cancel: true });
      },
    );
    // Agent version lookup runs in the host. Block it separately from
    // Chromium and respond only to the public metadata requests under test.
    globalThis.fetch = async (url, options) => {
      if (
        checks.checkVersions &&
        !options?.body &&
        !options?.headers &&
        (!options?.method || options.method === "GET")
      ) {
        if (url === "https://registry.npmjs.org/@openai%2fcodex/latest") {
          checks.versions.push("Codex");
          return Response.json({ name: "@openai/codex", version: "0.181.0" });
        }
        if (
          url ===
          "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json"
        ) {
          checks.versions.push("Antigravity");
          return Response.json({ version: "1.6.5" });
        }
      }
      checks.outbound++;
      throw Error("Offline test forbids host network access");
    };
    const child = process.getBuiltinModule("child_process");
    for (const op of [
      "spawn",
      "spawnSync",
      "execFile",
      "execFileSync",
      "exec",
      "execSync",
      "fork",
    ]) {
      child[op] = () => {
        checks.children++;
        throw Error("Offline test forbids child processes");
      };
    }
    process.getBuiltinModule("module").syncBuiltinESMExports();
    dialog.showOpenDialog = async (_win, options) => {
      checks.dialogs.push(options.properties);
      const canceled = checks.dialogs.length === 1;
      return { canceled, filePaths: canceled ? [] : paths };
    };
  }, files);
}
async function verifyOffline(dialogCount) {
  const checks = await app.evaluate(() => globalThis.learningChecks);
  assert.equal(checks.children, 0, "Unexpected subprocess");
  assert.equal(checks.outbound, 0, "Unexpected network request");
  assert.equal(checks.dialogs.length, dialogCount);
  for (const properties of checks.dialogs)
    assert.deepEqual(properties.toSorted(), ["multiSelections", "openFile"]);
  assert.deepEqual(errors, []);
}
async function stop() {
  const instance = app;
  app = undefined;
  if (instance) await instance.close();
}
// The host still runs the shipped adapters. Only their stdio peer is
// simulated. The original subprocess deny-list stays in force for every
// other invocation, including any provider the test did not choose.
async function installPeer() {
  await writeFile(peer, "", { mode: 0o700, flag: "wx" });
  await app.evaluate(
    (_, { historical, threshold, agentReply }) => {
      const checks = globalThis.learningChecks;
      const { PassThrough } = process.getBuiltinModule("node:stream");
      const { EventEmitter } = process.getBuiltinModule("node:events");
      const children = process.getBuiltinModule("node:child_process");
      const reject = children.spawn;
      const executable = process.env.PATRICK_CODEX_PATH;
      children.spawn = (file, args, opts) => {
        const history =
          file === executable &&
          args[0] === "app-server" &&
          args[1] === "--listen" &&
          args[2] === "stdio://";
        const foreground =
          file === "/usr/bin/sandbox-exec" &&
          args.includes(executable) &&
          args.includes("app-server") &&
          args.includes("--stdio") &&
          opts.shell === false;
        if (!history && !foreground) return reject();
        const proc = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill() {
            if (this.exitCode === 0) return;
            this.exitCode = 0;
            this.stdout.end();
            this.emit("exit", 0);
            this.emit("close", 0);
          },
        });
        proc.stdin.once("finish", () => proc.kill());
        const page = (data) => ({ data, nextCursor: null });
        proc.stdin.on("data", (line) => {
          const { id, method, params: p } = JSON.parse(line);
          const reply = (result) =>
            proc.stdout.write(
              JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n",
            );
          if (history) checks.history.push(method);
          if (method === "initialize")
            return reply({
              codexHome: opts.env?.CODEX_HOME,
              userAgent: "patrick/0.180.0 (fixture)",
            });
          if (method === "initialized") return;
          if (method === "account/read")
            return reply({
              userId: "fixture",
              account: { type: "chatgpt", email: "fixture@example.invalid" },
            });
          if (history) {
            if (method === "thread/list") {
              if (
                p.currentAccountOnly !== true ||
                typeof p.archived !== "boolean"
              )
                return reject();
              return reply(
                page([{ source: "cli", id: p.archived ? "past" : "recent" }]),
              );
            }
            if (method === "thread/turns/list")
              return reply({
                ...page([
                  { id: "turn", status: "completed", completedAt: 1700000000 },
                ]),
                itemsRevision: "v1",
              });
            if (method === "thread/items/list" && p.turnId === "turn") {
              const text = p.threadId === "past" ? threshold : historical;
              const owner = (id, text) => ({
                turnId: "turn",
                item: {
                  type: "userMessage",
                  id,
                  content: [{ type: "text", text }],
                },
              });
              return reply(
                page([
                  owner("statement", text),
                  owner("once", "仅本次我喜欢另一种排版。"),
                  {
                    turnId: "turn",
                    item: {
                      id: "answer",
                      type: "agentMessage",
                      text: agentReply,
                    },
                  },
                ]),
              );
            }
            return reject();
          }
          if (method === "model/list")
            return reply(page([{ model: "fixture", isDefault: true }]));
          if (method === "account/rateLimits/read") return reply({});
          if (method === "thread/start")
            return reply({
              model: p.model,
              modelProvider: "openai",
              approvalPolicy: p.approvalPolicy,
              approvalsReviewer: "user",
              isolatedDynamicTools: p.ephemeral,
              cwd: p.cwd,
              instructionSources: [],
              runtimeWorkspaceRoots: [],
              sandbox: { type: "readOnly", networkAccess: false },
              thread: {
                id: p.ephemeral ? "probe" : "direct",
                ephemeral: p.ephemeral,
                cwd: p.cwd,
                turns: [],
                environments: [],
              },
            });
          if (method === "turn/start" && p.threadId === "direct") {
            checks.turns.push(p.input);
            return reply({
              turn: {
                id: "reply",
                status: "completed",
                items: [
                  {
                    id: "answer",
                    type: "agentMessage",
                    phase: "final_answer",
                    text: agentReply,
                  },
                ],
              },
            });
          }
          return reject();
        });
        return proc;
      };
      process.getBuiltinModule("node:module").syncBuiltinESMExports();
    },
    { historical, threshold, agentReply },
  );
}

const taskByTitle = (title) =>
  page
    .locator(".lr-job")
    .filter({ has: page.getByText(title, { exact: true }) });
const codexTask = (partition) =>
  taskByTitle(
    partition === "archive" ? "Codex · 归档会话" : "Codex · 现有会话",
  );

async function automaticLearning(tab, manualId) {
  step(
    "one authorization, local current and archived statements become active without per-item actions",
  );
  await installPeer();
  const codex = page
    .locator(".lr-option")
    .filter({ hasText: "Codex" })
    .getByRole("checkbox");
  await codex.click();
  const processor = page.getByRole("combobox", { name: "处理方" });
  await processor.waitFor();
  assert.equal(await processor.inputValue(), "");
  assert.equal(await page.locator(".lr-consent input:checked").count(), 1);
  const allow = button(page, "允许并在后台学习");
  await page.locator(".lr-consent .lr-primary:enabled").waitFor();
  const inspected = await app.evaluate(() => globalThis.learningChecks.history);
  assert.ok(inspected.includes("account/read"));
  assert.ok(
    inspected.every((m) =>
      ["initialize", "initialized", "account/read"].includes(m),
    ),
  );
  assert.ok(!(await snapshot()).jobs.some((j) => j.source === "Codex"));
  await allow.click();
  const s = await waitForSnapshot("both Codex partitions to finish", (s) => {
    const jobs = s.jobs.filter((j) => j.source === "Codex");
    return (
      jobs.length === 2 &&
      !s.learning &&
      jobs.every((j) => !["running", "waiting", "queued"].includes(j.status))
    );
  });
  const jobs = s.jobs.filter((j) => j.source === "Codex");
  assert.deepEqual(jobs.map((j) => j.partitionKey).sort(), [
    "archive",
    "current",
  ]);
  assert.equal(s.items.length, 3);
  for (const j of jobs) {
    assert.equal(j.status, "done", j.reason);
    assert.equal(j.semantic, 0);
    assert.equal(j.autoApply, true);
    assert.equal(j.accepted, 1);
    assert.equal(j.changes.length, 1);
    assert.deepEqual(j.gaps, []);
    assert.deepEqual(j.candidates, []);
    const [change] = j.changes;
    const kind = j.partitionKey === "archive" ? "standard" : "memory";
    const x = s.items.find((x) => x.id === change.itemId);
    assert.equal(change.operation, "created");
    assert.equal(j.results[kind], 1);
    assert.equal(x.kind, kind);
    assert.equal(x.text, kind === "standard" ? threshold : historical);
    assert.equal(x.status, "active");
    assert.ok(x.global && x.topic && x.automatic && !x.problem);
    assert.equal(x.evidence[0].jobId, j.id);
    assert.equal(x.evidence[0].active, true);
    assert.equal(x.version, 1);
    assert.deepEqual(x.agents, []);
    assert.equal(await readFile(join(data, x.path), "utf8"), x.text);
    const task = codexTask(j.partitionKey);
    await task.locator("summary").click();
    const label = kind === "memory" ? "记忆" : "判断标准";
    await task.getByText(label + " · v1 · 生效中", { exact: true }).waitFor();
    assert.equal(await task.locator(".lr-candidate").count(), 0);
  }
  assert.deepEqual(await readdir(join(data, "learning-previews")), []);
  assert.deepEqual(
    await app.evaluate(() => globalThis.learningChecks.turns),
    [],
  );
  const memory = s.items.find((x) => x.text === historical);
  await button(page, "分身").click();
  const twin = page.getByLabel("我的分身");
  await twin.locator(".tw-list button").filter({ hasText: historical }).click();
  await button(twin, "停用").waitFor();
  assert.equal(await twin.locator("pre.tw-paper").textContent(), historical);
  assert.equal(await button(twin, "核对并启用").count(), 0);

  step("agent tab automatically checks availability and release versions");
  await button(page, "设置").click();
  await app.evaluate(() => {
    globalThis.learningChecks.checkVersions = true;
  });
  await tab("智能体").click();
  assert.equal(await button(page, "刷新状态").count(), 0);
  assert.equal(await button(page, "检查版本").count(), 0);
  await page
    .getByText(/0\.181\.0/)
    .first()
    .waitFor();
  await waitForSnapshot(
    "both agent probes",
    ({ quota }) => !!quota.Codex?.at && !!quota.Antigravity?.at,
  );
  const versions = await app.evaluate(() => globalThis.learningChecks.versions);
  assert.equal(versions.filter((a) => a === "Codex").length, 1);
  if (process.platform === "darwin" && process.arch === "arm64")
    assert.ok(versions.includes("Antigravity"));
  // Only the macOS desktop adapter currently accepts a foreground session.
  const canSend = process.platform === "darwin";
  if (canSend) await correctByDirectSend(memory);

  step("withdraw historical evidence and keep independently authored results");
  await page.getByTitle("学习任务", { exact: true }).click();
  if (canSend) {
    const owner = taskByTitle("工作中学习 · 本人发言");
    await owner.locator("summary").click();
    await owner.getByText("记忆 · v2 · 生效中", { exact: true }).waitFor();
    await owner.getByText(/更正 1/).waitFor();
  }
  for (const j of jobs) {
    const task = codexTask(j.partitionKey);
    await task.locator("summary").click();
    await button(task, "撤回本批").click();
    await button(task, "确认撤回").click();
    await task.locator(".lr-status").filter({ hasText: "已撤回" }).waitFor();
  }
  const final = await snapshot();
  assert.ok(
    final.jobs
      .filter((j) => j.source === "Codex")
      .every((j) => j.status === "revoked"),
  );
  assert.deepEqual(
    final.items.map((x) => x.id).sort(),
    canSend ? [manualId, memory.id].sort() : [manualId],
  );
  if (canSend) {
    const retained = final.items.find((x) => x.id === memory.id);
    assert.equal(retained.text, correction);
    assert.equal(retained.status, "active");
    assert.equal(retained.problem, "");
    assert.equal(retained.version, 2);
    assert.equal(retained.evidence[0].active, true);
  }
  assert.deepEqual(await readdir(join(data, "learning-previews")), []);
}

async function correctByDirectSend(memory) {
  step("one direct send corrects the existing memory without a confirmation");
  const ready = await snapshot();
  assert.equal(ready.quota.Codex.available, true, ready.quota.Codex.reason);
  assert.equal(ready.quota.Antigravity.available, false);
  await page.getByRole("checkbox", { name: /Codex/ }).check();
  await button(page, "保存设置").click();
  await waitForSnapshot("Codex authorization", ({ settings }) =>
    settings.agents.includes("Codex"),
  );
  await page.getByTitle("无项目对话", { exact: true }).click();
  const input = page.getByLabel("工作要求", { exact: true });
  await input.fill(correction);
  assert.equal(await button(page, "核对首条").count(), 0);
  assert.equal(
    (await snapshot()).items.find((x) => x.id === memory.id).version,
    1,
  );
  await button(page, "发送").click();
  const after = await waitForSnapshot(
    "a settled turn and corrected memory",
    (s) =>
      !s.learning &&
      s.items.some((x) => x.id === memory.id && x.version === 2) &&
      s.works.some((w) => w.native && w.dispatch === "settled"),
  );
  assert.equal(
    await page.getByRole("dialog", { name: "本次工作范围" }).count(),
    0,
  );
  const revised = after.items.find((x) => x.id === memory.id);
  assert.equal(revised.text, correction);
  assert.equal(revised.status, "active");
  assert.deepEqual(revised.agents, []);
  assert.equal(revised.evidence[0].source, "PAtrick");
  assert.equal(after.items.length, 3);
  const local = after.jobs.filter((j) => j.source === "PAtrick");
  assert.deepEqual(
    local.map((j) => j.type),
    ["owner"],
  );
  assert.equal(local[0].results.corrected, 1);
  assert.deepEqual(local[0].candidates, []);
  assert.equal(revised.evidence[0].jobId, local[0].id);
  assert.deepEqual(await app.evaluate(() => globalThis.learningChecks.turns), [
    [{ type: "text", text: correction, text_elements: [] }],
  ]);
  assert.equal(await readFile(join(data, revised.path), "utf8"), correction);
}

async function run() {
  step("first run and consent defaults");
  await boot();
  const welcome = page.locator(".welcome");
  await welcome
    .getByRole("heading", { name: "让 PAtrick 从你做过的工作开始" })
    .waitFor();
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  assert.equal(await welcome.getByRole("checkbox").count(), 3);
  assert.equal(await welcome.locator("input:checked").count(), 0);
  assert.ok(await button(welcome, "允许并在后台学习").isDisabled());
  const initial = await snapshot();
  assert.ok(!initial.settings.onboarded);
  assert.deepEqual(initial.jobs, []);
  assert.deepEqual(initial.items, []);
  await verifyOffline(0);

  step("skip and reload without importing");
  await welcome.getByText("跳过，直接开工", { exact: true }).click();
  await page.getByText("今天想完成什么？").waitFor();
  await page.reload();
  await page.getByLabel("工作要求").waitFor();
  const skipped = await snapshot();
  assert.equal(skipped.settings.onboarded, true);
  assert.deepEqual(skipped.jobs, []);
  assert.equal(skipped.learning, false);
  await verifyOffline(0);

  step("cancel picker then import two manual exports in settings");
  await button(page, "设置").click();
  const tabs = page.locator(".tabs");
  const tab = (name) => button(page.locator(".tabs"), name);
  await tab("偏好").waitFor();
  assert.deepEqual(
    (await tabs.locator("button").allTextContents()).map((text) => text.trim()),
    ["偏好", "编排", "智能体", "聊天", "学习"],
  );
  await tab("编排").click();
  await page.locator('textarea[aria-label="编排"]').waitFor();
  await tab("学习").click();
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  const manual = page.getByRole("checkbox", { name: /选择本人导出的文件/ });
  await manual.check();
  const start = button(page, "允许并在后台学习");
  await start.click();
  await page.waitForFunction(
    () => !globalThis.document.querySelector(".lr-consent fieldset")?.disabled,
  );
  await verifyOffline(1);
  assert.deepEqual((await snapshot()).jobs, []);
  await manual.check();
  assert.equal(await page.locator(".lr-consent input:checked").count(), 1);
  await start.click();
  const task = page.locator(".lr-job");
  await task
    .locator(".lr-status")
    .filter({ hasText: /已整理|读取失败|覆盖不完整/ })
    .waitFor();
  const imported = await job();
  assert.equal(imported.status, "done", imported.reason);
  assert.equal(imported.source, "Manual");
  assert.equal(imported.read, 3); // Three user rows, including the one-off instruction.
  assert.equal(imported.skipped, 2);
  assert.equal(imported.semantic, 0);
  assert.deepEqual(
    imported.candidates.map((c) => c.text),
    ["以后合成周报先写结论。", "我喜欢用合成图表展示进度。"],
  );
  assert.ok(imported.candidates.every((c) => c.unverified && !c.claim));
  assert.ok(!JSON.stringify(imported).includes(sandbox));
  await verifyOffline(2);

  step("claim, reject stale review and require owner restatement");
  await task.locator("summary").click();
  const c = task
    .locator(".lr-candidate")
    .filter({ hasText: "以后合成周报先写结论。" });
  await c.getByLabel("认领范围").selectOption("global");
  await button(c, "认领后核对").click();
  const box = c.getByRole("textbox");
  await box.waitFor();
  assert.equal(await box.inputValue(), "");
  assert.ok(await button(c, "确认收录").isDisabled());
  assert.equal((await job()).candidates[0].claim.scope, "global");
  assert.deepEqual((await snapshot()).items, []);
  await assert.rejects(
    page.evaluate(
      (j) =>
        globalThis.patrick.history({
          action: "exclude",
          id: j.id,
          rev: j.rev,
          candidateId: j.candidates[0].id,
        }),
      imported,
    ),
    /任务已变化/,
  );
  await assert.rejects(
    page.evaluate(
      (j) =>
        globalThis.patrick.history({
          action: "accept",
          id: j.id,
          rev: j.rev,
          candidateId: j.candidates[0].id,
        }),
      await job(),
    ),
    /重新陈述/,
  );
  assert.deepEqual((await snapshot()).items, []);
  await box.fill(restated);
  await button(c, "确认收录").click();
  await c.waitFor({ state: "detached" });
  assert.equal((await job()).accepted, 1);
  assert.equal((await job()).candidates.length, 1);
  const original = await item();
  assert.equal(original.text, restated);
  assert.equal(original.source, "本人重新陈述");
  assert.equal(original.status, "candidate");
  assert.equal(original.version, 1);
  assert.deepEqual(original.agents, []);
  assert.match(original.path, /^workspace\/memory\/[a-f0-9-]{36}\.md$/);
  const path = join(data, original.path);
  assert.equal(await realpath(path), path);
  const disk = () => readFile(path, "utf8");
  assert.equal(await disk(), restated);

  step("Markdown draft and inert preview without writes");
  await button(page, "分身").click();
  const twin = page.getByLabel("我的分身");
  await twin.locator(".tw-list button").filter({ hasText: restated }).click();
  const source = twin.getByLabel("Markdown 原文");
  const paper = twin.locator("pre.tw-paper");
  await paper.waitFor();
  assert.equal(await paper.textContent(), restated);
  const before = (await snapshot()).seq;
  await button(twin, "编辑").click();
  await source.fill(edited);
  await twin.getByLabel("适用范围").selectOption("global");
  await twin.getByPlaceholder("如 report.language").fill("demo.report");
  await button(twin, "预览").click();
  const preview = twin.locator("article.tw-paper");
  await preview.getByRole("heading", { name: "合成周报" }).waitFor();
  assert.equal(await preview.locator("strong").textContent(), "结论");
  assert.equal(
    await preview.locator("a,img,iframe,script,[src],[href]").count(),
    0,
  );
  assert.equal(await preview.getByText(/未加载/).count(), 2);
  assert.equal((await snapshot()).seq, before);
  assert.equal(await disk(), restated);
  await verifyOffline(2);
  await button(twin, "编辑").click();
  assert.equal(await source.inputValue(), edited);

  step("validate owner edit on save and reject stale item revision");
  await button(twin, "保存并核对").click();
  await paper.waitFor();
  const saved = await item();
  assert.equal(saved.version, 2);
  assert.equal(saved.text, edited);
  assert.equal(saved.global, true);
  assert.equal(saved.topic, "demo.report");
  assert.equal(saved.status, "active");
  assert.deepEqual(saved.agents, []);
  assert.equal(await button(twin, "核对并启用").count(), 0);
  assert.equal(await disk(), edited);
  await assert.rejects(
    page.evaluate(
      ({ id, rev, digest }) =>
        globalThis.patrick.item({
          action: "save",
          id,
          rev,
          digest,
          text: "不应落盘的过期编辑",
        }),
      { id: saved.id, rev: original.rev, digest: saved.diskDigest },
    ),
    /VERSION_CONFLICT/,
  );
  assert.equal((await item()).rev, saved.rev);
  assert.equal(await disk(), edited);

  step("competing external edit, three-way comparison and explicit merge");
  await button(twin, "编辑").click();
  await source.fill(draft);
  await writeFile(path, external);
  await button(twin, "保存并核对").click();
  const conflict = twin.locator(".tw-alert").filter({ hasText: "草稿仍保留" });
  await conflict.waitFor();
  await twin
    .locator(".tw-alert")
    .filter({ hasText: "VERSION_CONFLICT" })
    .waitFor();
  assert.deepEqual(await conflict.locator("pre").allTextContents(), [
    edited,
    draft,
    external,
  ]);
  assert.equal(await disk(), external);
  assert.equal((await item()).version, 2);
  assert.ok(await button(twin, "保存合并版本").isDisabled());
  await button(conflict, "保留草稿，以当前磁盘版本继续合并").click();
  assert.equal(await source.inputValue(), draft);
  await source.fill(merged);
  await button(twin, "保存合并版本").click();
  await paper.waitFor();
  assert.equal(await disk(), merged);
  assert.equal((await item()).version, 3);
  assert.equal((await item()).problem, "");
  await twin.locator("summary").filter({ hasText: "版本对照" }).click();
  await twin.getByRole("button", { name: /^v1 ·/ }).click();
  const compare = twin.locator("details .tw-compare");
  await compare.waitFor();
  assert.deepEqual(await compare.locator("pre").allTextContents(), [
    restated,
    merged,
  ]);
  assert.equal(await button(twin, "核对并启用").count(), 0);
  await button(twin, "停用").waitFor();
  assert.equal((await item()).status, "active");

  step("revoke remaining unverified material and retain owner-authored item");
  await page.getByTitle("学习任务").click();
  await task.locator("summary").click();
  await task.getByText("我喜欢用合成图表展示进度。", { exact: true }).waitFor();
  await button(task, "撤回本批").click();
  await button(task, "确认撤回").click();
  await task.locator(".lr-status").filter({ hasText: "已撤回" }).waitFor();
  await task.locator(".lr-candidate").waitFor({ state: "detached" });
  assert.equal((await job()).status, "revoked");
  assert.deepEqual((await job()).candidates, []);
  assert.equal((await item()).text, merged);
  await verifyOffline(2);
  await stop();
  assert.deepEqual(await readdir(join(data, "learning-previews")), []);

  step("cold restart, withdrawal persistence and untouched source files");
  await boot();
  await page.getByLabel("工作要求").waitFor();
  assert.equal((await snapshot()).settings.onboarded, true);
  assert.equal((await job()).status, "revoked");
  assert.deepEqual((await job()).candidates, []);
  assert.equal((await item()).status, "active");
  assert.equal((await item()).version, 3);
  assert.equal(await disk(), merged);
  for (const [i, [, content]] of imports.entries())
    assert.equal(await readFile(files[i], "utf8"), content);
  await button(page, "分身").click();
  await page.locator(".tw-list button").filter({ hasText: "合成周报" }).click();
  assert.equal(await page.locator("pre.tw-paper").textContent(), merged);
  await verifyOffline(0);

  step("reimport previously withdrawn exports without reviving candidates");
  await button(page, "设置").click();
  await tab("学习").click();
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  const again = page.getByRole("checkbox", { name: /选择本人导出的文件/ });
  await again.check();
  const submit = button(page, "允许并在后台学习");
  await submit.click();
  await page.locator(".lr-consent fieldset:enabled").waitFor();
  await verifyOffline(1);
  await again.check();
  await submit.click();
  await page.locator(".lr-status").filter({ hasText: "已整理" }).waitFor();
  const replay = await snapshot();
  assert.equal(replay.jobs.length, 2);
  assert.equal(replay.jobs.find((j) => j.id === imported.id).status, "revoked");
  const fresh = replay.jobs.find((j) => j.id !== imported.id);
  assert.equal(fresh.duplicates, 2);
  assert.deepEqual(fresh.candidates, []);
  assert.equal((await item()).id, original.id);
  assert.equal((await item()).version, 3);
  assert.equal(await disk(), merged);
  assert.deepEqual(await readdir(join(data, "learning-previews")), []);
  await verifyOffline(2);

  await automaticLearning(tab, original.id);
  await verifyOffline(2);
}
try {
  await mkdir(home);
  await mkdir(data);
  await mkdir(join(home, ".codex"));
  for (const [i, [, content]] of imports.entries())
    await writeFile(files[i], content, { flag: "wx" });
  await run();
  console.log("Desktop learning E2E passed");
} catch (e) {
  console.error("Failed during", phase);
  if (page && !page.isClosed())
    console.error(
      "App alerts:",
      await page
        .getByRole("alert")
        .allTextContents()
        .catch(() => []),
    );
  throw e;
} finally {
  try {
    await stop();
  } finally {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(sandbox, { recursive: true, force: true });
  }
}
