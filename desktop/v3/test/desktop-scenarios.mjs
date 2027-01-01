// Regression suite adapted from Antigravity's independent session.
// Run in desktop/v3 with APP_BIN pointing to a packaged executable.
// Only synthetic profiles, mock Keychain, no real provider or Feishu login.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron } from "playwright";
import retrieval from "./fixtures/compare-retrieval.json" with { type: "json" };
import language from "./fixtures/report-judgment.json" with { type: "json" };

assert.ok(process.env.APP_BIN);
const executablePath = realpathSync(resolve(process.env.APP_BIN));
assert.ok(
  existsSync(executablePath),
  `Packaged binary missing: ${executablePath}`,
);

const sandboxRoot = realpathSync(
  mkdtempSync(join(tmpdir(), "patrick-indep-qa-")),
);
const makeDir = (...parts) => {
  const p = join(sandboxRoot, ...parts);
  mkdirSync(p, { recursive: true, mode: 0o700 });
  return p;
};

// Both adapters run the same offline executable under their normal sandbox.
// Native turns cannot read a control file, the project or the packaged app.
const samples = {
  language,
  retrieval,
  reportGoal: "生成离线检索测试报告，附术语表，满足命中率要求",
  markdownGoal: "请用表格和代码展示每页 25 行的分页示例",
  reviewQuestion: retrieval.issue.question + "应选择哪种索引方案？",
  stopGoal: "测试中断后补充",
  lostGoal: "运行中断线，送达未知",
  deniedGoal: "触发越权写入测试",
};
const stubDir = makeDir("stub-bin");
const fakeCodexPath = join(stubDir, "scenario-agent.mjs");
symlinkSync(realpathSync(process.execPath), join(stubDir, "node"));
writeFileSync(
  fakeCodexPath,
  [
    "#!/usr/bin/env node",
    readFileSync(
      new URL("./fixtures/scenario-agent.mjs", import.meta.url),
      "utf8",
    ),
    "scenarioAgent(" + JSON.stringify(samples) + ");",
  ].join("\n"),
  { mode: 0o700 },
);

function nativeThreads(temp) {
  return readdirSync(temp)
    .filter((n) => /^patrick-codex-chat-[a-f0-9]{64}$/.test(n))
    .flatMap((n) => {
      const path = join(temp, n, "state", "scenario.json");
      return existsSync(path) ? [JSON.parse(readFileSync(path, "utf8"))] : [];
    });
}

const results = {
  passed: [],
  issuesVerified: [],
  unexpectedFailures: [],
};

function recordPass(name) {
  results.passed.push(name);
  console.log("[PASS]", name);
}

function recordIssue(id, summary, details) {
  results.issuesVerified.push({ id, summary, details });
  console.log(`[ISSUE-VERIFIED] ${id}: ${summary} -> ${details}`);
}

async function check(name, fn) {
  try {
    await fn();
    recordPass(name);
  } catch (err) {
    results.unexpectedFailures.push({ name, error: err.message });
    console.error("[UNEXPECTED-FAIL]", name, err.stack || err.message);
  }
}

async function launchPackagedApp(patrickHome, extraEnv = {}) {
  const isolatedHome = makeDir("homes", randomUUID());
  const isolatedTmp = makeDir("tmps", randomUUID());
  const codexHome = makeDir("codex-homes", randomUUID());
  writeFileSync(
    join(codexHome, "auth.json"),
    JSON.stringify({ synthetic: true }),
    {
      mode: 0o600,
    },
  );

  // Explicitly follow required _electron.launch signature with unique PATRICK_V3_HOME
  // while overriding HOME/CODEX_HOME/PATRICK_CODEX_PATH to prevent touching real user data.
  const app = await _electron.launch({
    executablePath,
    args: [
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
    ],
    env: {
      ...process.env,
      PATRICK_AGY_PATH: join(isolatedHome, "no-agy"),
      HOME: isolatedHome,
      CFFIXED_USER_HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      XDG_CONFIG_HOME: join(isolatedHome, ".config"),
      XDG_CACHE_HOME: join(isolatedHome, ".cache"),
      TMPDIR: isolatedTmp,
      TEMP: isolatedTmp,
      TMP: isolatedTmp,
      CODEX_HOME: codexHome,
      PATRICK_CODEX_PATH: fakeCodexPath,
      PATRICK_V3_HOME: patrickHome,
      ...extraEnv,
    },
    timeout: 25000,
  });

  const pageErrors = [];
  const page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await untilVerified(
    page,
    () => typeof globalThis.patrick?.snapshot === "function",
  );

  // Install strict offline network kill-switch in main process (net/tls + webRequest)
  // and stub native file/directory dialog queue.
  await app.evaluate(({ dialog, session }) => {
    globalThis.__qaGuard = {
      blockedSockets: [],
      versionChecks: [],
      blockedWebRequests: [],
      dialogQueue: [],
    };
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (details, cb) => {
        globalThis.__qaGuard.blockedWebRequests.push(details.url);
        cb({ cancel: true });
      },
    );
    // Version checks use fetch in the main process, outside webRequest.
    globalThis.fetch = async (url) => {
      globalThis.__qaGuard.versionChecks.push(new URL(url).hostname);
      throw Error("Offline QA blocked fetch");
    };
    const net = process.getBuiltinModule("node:net");
    const tls = process.getBuiltinModule("node:tls");
    process.getBuiltinModule("node:https").request = () => {
      globalThis.__qaGuard.blockedSockets.push("discovery");
      throw Error("Offline QA blocked HTTPS request");
    };
    const origConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      const first = args[0];
      const isUnixPipe =
        typeof first === "string" ||
        (first && typeof first === "object" && typeof first.path === "string");
      if (isUnixPipe) return origConnect.apply(this, args);
      const target =
        typeof first === "object"
          ? `${first.host || "localhost"}:${first.port}`
          : String(first);
      globalThis.__qaGuard.blockedSockets.push(target);
      const err = Object.assign(
        new Error("Offline QA blocked outbound socket: " + target),
        {
          code: "ENETUNREACH",
        },
      );
      queueMicrotask(() => this.destroy(err));
      return this;
    };
    tls.connect = function (...args) {
      const sock = new net.Socket();
      const first = args[0];
      const target =
        typeof first === "object"
          ? `${first.host || first.servername || "tls"}:${first.port}`
          : String(first);
      globalThis.__qaGuard.blockedSockets.push("tls:" + target);
      const err = Object.assign(
        new Error("Offline QA blocked TLS socket: " + target),
        {
          code: "ENETUNREACH",
        },
      );
      queueMicrotask(() => sock.destroy(err));
      return sock;
    };
    dialog.showOpenDialog = async (_win, options) => {
      const next = globalThis.__qaGuard.dialogQueue.shift() || [];
      return {
        canceled: next.length === 0,
        filePaths: next,
        properties: options.properties,
      };
    };
  });

  return { app, page, pageErrors, isolatedTmp };
}

async function closeApp(instance) {
  if (!instance?.app) return;
  const proc = instance.app.process();
  const killTimer = setTimeout(() => {
    if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGKILL");
  }, 15000);
  try {
    await instance.app.close();
    assert.equal(proc.exitCode, 0, `Non-zero exit code: ${proc.exitCode}`);
  } finally {
    clearTimeout(killTimer);
  }
}

async function queueDialog(app, paths) {
  await app.evaluate((_, p) => {
    globalThis.__qaGuard.dialogQueue.push(p);
  }, paths);
}

async function untilVerified(page, fn, arg) {
  for (let i = 0; i < 250; i++) {
    if (await page.evaluate(fn, arg)) return;
    await delay(50);
  }
  throw Error("Condition not met " + fn);
}
const snap = (page, compact = false) =>
  page.evaluate((c) => globalThis.patrick.snapshot({ compact: c }), compact);
const call = (page, method, payload) =>
  page.evaluate(([m, p]) => globalThis.patrick[m](p), [method, payload]);

let current = null;

try {
  // =========================================================================
  // PHASE 1: Packaged Launch, Window Close-to-Background, High-Impact Settings
  // =========================================================================
  const by = (name) => page.getByRole("button", { name, exact: true });
  const editor = () => page.getByLabel("工作要求", { exact: true });
  const byGoal = async (goal) =>
    (await snap(page)).works.find((w) => w.goal === goal);
  function wire(w) {
    assert.ok(w?.native && w.sessionId);
    const threads = nativeThreads(current.isolatedTmp).filter(
      (t) => t.id === w.sessionId,
    );
    assert.equal(threads.length, 1);
    const [thread] = threads;
    assert.equal(thread.cwd, w.copy?.cwd ?? w.cwd);
    if (!w.copy) assert.deepEqual(thread.roots.toSorted(), w.roots.toSorted());
    assert.equal(thread.model, w.model);
    return thread;
  }
  async function workAt(goal, phase, count, status = "waiting") {
    let w;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      w = await byGoal(goal);
      if (
        w?.native &&
        w.status === status &&
        w.phase === phase &&
        (count == null || w.results?.length === count) &&
        (phase !== "chat" ||
          status !== "waiting" ||
          w.dispatch === "settled") &&
        (phase !== "reply" || !w.question?.researching)
      )
        return w;
      await delay(50);
    }
    assert.fail(
      JSON.stringify({
        expected: { status, phase, count },
        actual: {
          status: w?.status,
          phase: w?.phase,
          count: w?.results?.length,
          dispatch: w?.dispatch,
          warning: w?.warning,
          mode: w?.advice?.mode,
          reason: w?.advice?.reason,
          issue: w?.question?.matchIssue,
          request: w?.request?.kind,
          decisions: w?.decisions?.length,
        },
      }),
    );
  }
  // No analysis, search or reference material leaves the work until the
  // owner authorizes the preview for this exact question and purpose.
  async function allowQuestion(goal, purpose) {
    const deadline = Date.now() + 6000;
    let q;
    while (Date.now() < deadline) {
      const current = await byGoal(goal);
      q = current?.request ?? current?.question;
      if (q?.grants?.length) break;
      if (current?.dispatch === "settled" && current.results?.length > 1) break;
      await delay(55);
    }
    if (purpose === "reference" && q?.grants?.[0]?.purpose === "analysis") {
      await allowQuestion(goal, "analysis");
      return allowQuestion(goal, "reference");
    }
    assert.equal(
      q?.grants?.[0]?.purpose,
      purpose,
      "Expected consent for " +
        purpose +
        " " +
        JSON.stringify([q?.title, q?.matchIssue, q?.route, q?.note]),
    );
    const box = page.locator(".question-grant");
    if (!(await box.evaluate((el) => el.open)))
      await box.locator("summary").click();
    await box.getByRole("checkbox").first().check();
    await box.getByRole("button", { name: "允许所选项" }).click();
    await untilVerified(
      page,
      async ([id, purpose]) =>
        !(await globalThis.patrick.snapshot()).works.some(
          (w) =>
            w.question?.id === id &&
            w.question?.grants?.some((g) => g.purpose === purpose),
        ),
      [q.id, purpose],
    );
  }
  async function choosePermission(writable) {
    await by("权限设置").click();
    await by(writable ? "按需授权" : "只读").click();
  }
  async function beginSynthetic(goal, writable = false, project = true) {
    await page
      .getByTitle(project ? "在 检索工作台 新建工作" : "无项目对话", {
        exact: true,
      })
      .click();
    await editor().fill(goal);
    await choosePermission(writable);
    await by("发送").click();
    assert.equal(await page.locator(".card.preview").count(), 0);
    await untilVerified(
      page,
      async (goal) =>
        (await globalThis.patrick.snapshot()).works.some(
          (w) =>
            w.goal === goal &&
            w.native &&
            w.sessionId &&
            w.messages[0]?.by === "你",
        ),
      goal,
    );
    const work = await byGoal(goal);
    assert.equal(work.permission, writable ? "confirm" : "readOnly");
    assert.equal(work.messages[0].text, goal);
    if (!writable) assert.deepEqual(work.targets, []);
  }
  async function approveCopy(path) {
    const panel = page.getByLabel("工具权限请求", { exact: true });
    await panel.getByText("修改已授权目录", { exact: true }).waitFor();
    const target = join(projOutDir, path.split("/").at(-1));
    const before = existsSync(target) ? readFileSync(target, "utf8") : null;
    assert.ok((await panel.innerText()).includes(path));
    await panel
      .getByRole("button", { name: "允许这一次", exact: true })
      .click();
    await panel.waitFor({ state: "detached" });
    await untilVerified(
      page,
      async () =>
        !(await globalThis.patrick.snapshot()).works.some(
          (w) => w.request?.kind === "permission",
        ),
    );
    const end = Date.now() + 6000;
    while (
      (!existsSync(target) || readFileSync(target, "utf8") === before) &&
      Date.now() < end
    )
      await delay(30);
    assert.notEqual(readFileSync(target, "utf8"), before);
  }
  async function review(goal, turns) {
    const w = await workAt(goal, "chat", turns);
    assert.ok(!w.verdict);
    // Exercise the existing evidence/revision path separately from one-click marking.
    await call(page, "chat", { id: w.id, action: "review" });
    await page.getByText("核对交付证据", { exact: true }).waitFor();
    return workAt(goal, "accept", turns);
  }

  const profile1 = makeDir("patrick-home-1");
  assert.deepEqual(readdirSync(profile1), []);
  current = await launchPackagedApp(profile1);
  let { app, page, pageErrors } = current;

  await check(
    "packaged binary metadata, userData isolation, and CSP",
    async () => {
      const meta = await app.evaluate(({ app }) => ({
        isPackaged: app.isPackaged,
        name: app.getName(),
        userData: app.getPath("userData"),
      }));
      assert.equal(meta.isPackaged, true);
      assert.equal(meta.name, "PAtrick");
      assert.equal(realpathSync(meta.userData), realpathSync(profile1));
      const s = await snap(page);
      assert.equal(realpathSync(s.dir), realpathSync(profile1));
      assert.equal(s.caps.checked, false);
      assert.equal(s.caps.secure, false);
      await page.getByRole("button", { name: "跳过，直接开工" }).last().click();
      await page.getByText("今天想完成什么？").waitFor();
    },
  );

  await check(
    "macOS window close hides to background and activate restores state",
    async () => {
      await page.getByLabel("工作要求").fill("关窗后台保持草稿");
      await untilVerified(
        page,
        async () => (await globalThis.patrick.snapshot()).works.length === 1,
      );
      const afterClose = await app.evaluate(({ BrowserWindow }) => {
        const [w] = BrowserWindow.getAllWindows();
        w.close();
        return { destroyed: w.isDestroyed(), visible: w.isVisible() };
      });
      assert.deepEqual(afterClose, { destroyed: false, visible: false });

      const afterActivate = await app.evaluate(({ app, BrowserWindow }) => {
        app.emit("activate");
        const [w] = BrowserWindow.getAllWindows();
        return { destroyed: w.isDestroyed(), visible: w.isVisible() };
      });
      assert.deepEqual(afterActivate, { destroyed: false, visible: true });
      assert.equal(
        await page.getByLabel("工作要求").inputValue(),
        "关窗后台保持草稿",
      );
    },
  );

  await check("empty draft is cleared from sidebar", async () => {
    // Clear the composer back to empty string
    await page.getByLabel("工作要求").fill("");
    await delay(150);
    const s = await snap(page);
    const emptyDraft = s.works.find((w) => w.goal === "");
    assert.ok(!emptyDraft);
    assert.equal(await page.locator("nav .work").count(), 0);
  });

  await check(
    "settings exact boundary validation and unauthorized IPC method rejection",
    async () => {
      const base = (await snap(page)).settings;
      // Exact lower boundaries (128, 10)
      const low = await call(page, "preferences", {
        ...base,
        memory: 128,
        capacity: 10,
        policy: "",
        language: "zh",
      });
      assert.equal(low.memory, 128);
      assert.equal(low.capacity, 10);

      // Exact upper boundaries (65536, 102400, 4096 chars policy)
      const high = await call(page, "preferences", {
        ...low,
        memory: 65536,
        capacity: 102400,
        policy: "P".repeat(4096),
        language: "en",
      });
      assert.equal(high.memory, 65536);
      assert.equal(high.capacity, 102400);
      assert.equal(high.policy.length, 4096);

      // Invalid types: NaN, null policy, non-array agents, nonexistent IPC method
      for (const bad of [
        { ...high, memory: Number.NaN },
        { ...high, capacity: -1 },
        { ...high, policy: null },
        { ...high, agents: "Codex" },
      ]) {
        await assert.rejects(call(page, "preferences", bad), /设置范围/);
      }
      await assert.rejects(
        page.evaluate(() => globalThis.patrick["__nonexistent"]()),
        /is not a function|未授权/,
      );
    },
  );

  await check(
    "high-impact settings audit: language toggle and return to settings with unsaved edits",
    async () => {
      // Currently language === "en" from previous check! Reload and even inspect UI:
      await page.reload();
      await page.getByLabel("Task request").waitFor();
      const s = await snap(page);
      assert.equal(s.settings.language, "en");
      const uiCheck = await page.evaluate(() => ({
        htmlLang: globalThis.document.documentElement.lang,
        bodyText: globalThis.document.body.innerText,
      }));
      if (
        uiCheck.htmlLang === "zh-CN" &&
        uiCheck.bodyText.includes("项目") &&
        uiCheck.bodyText.includes("无项目") &&
        uiCheck.bodyText.includes("今天想完成什么？")
      ) {
        recordIssue(
          "ISS-02",
          "Settings -> Language ('English') persists language='en' but has zero effect on UI or document lang",
          `settings.language="${s.settings.language}" while <html lang="${uiCheck.htmlLang}"> and 100% of labels remain Simplified Chinese`,
        );
      }

      assert.equal(uiCheck.htmlLang, "en");
      await call(page, "preferences", { ...s.settings, language: "zh" });
      await untilVerified(
        page,
        () => globalThis.document.documentElement.lang === "zh-CN",
      );
      // Check unsaved settings discard without warning vs Twin's draft warning
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "编排", exact: true }).click();
      await page
        .getByRole("textbox", { name: "编排", exact: true })
        .fill("UNSAVED_ALLOCATION_DRAFT");
      await page.getByRole("button", { name: "← 返回对话" }).click();
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "编排", exact: true }).click();
      const afterReturn = await page
        .getByRole("textbox", { name: "编排", exact: true })
        .inputValue();
      if (afterReturn !== "UNSAVED_ALLOCATION_DRAFT") {
        recordIssue(
          "ISS-03",
          "Settings silently discards unsaved edits when navigating back without confirmation",
          "Edited 编排 textarea and clicked '← 返回对话'; no confirmation alert was shown and unsaved policy text was lost (inconsistent with Twin editor and product spec §5)",
        );
      }
      await page.getByRole("button", { name: "← 返回对话" }).click();
    },
  );

  // =========================================================================
  // PHASE 2: Mobile Chat Config (Offline Only, Mock Keychain, Zero Network)
  // =========================================================================
  await check(
    "mobile chat configuration offline flow, credential gate, validation, and pairing cancel",
    async () => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      // Verify Feishu is NOT a top-level settings tab, per product spec §5/§6
      const tabNames = await page.locator(".pane .tabs button").allInnerTexts();
      assert.deepEqual(tabNames, ["偏好", "编排", "智能体", "聊天", "学习"]);
      await page.getByRole("button", { name: "聊天", exact: true }).click();
      await page.getByRole("heading", { name: "飞书配置" }).waitFor();
      await page
        .getByText("系统凭据库不可用，请先解锁安全存储。飞书已停用。")
        .waitFor();
      assert.ok(
        await page.getByRole("button", { name: "连接飞书" }).isDisabled(),
        "Connect button must be disabled before unlocking safeStorage",
      );
      await assert.rejects(
        call(page, "mobile", {
          action: "connect",
          appId: "cli_0123456789abcdef",
          appSecret: "synthetic_secret_1234",
        }),
        /无法安全更改飞书配置/,
      );

      // Unlock mock safeStorage (--use-mock-keychain ensures zero macOS Keychain access)
      await page.getByRole("button", { name: "启用系统凭据库" }).click();
      await untilVerified(
        page,
        async () => (await globalThis.patrick.snapshot()).caps.secure === true,
      );
      await page
        .locator(".patrick-feishu button:enabled")
        .filter({ hasText: "连接飞书" })
        .waitFor();
      assert.equal(
        await page.getByRole("button", { name: "连接飞书" }).isDisabled(),
        false,
      );

      // Offline format validation (rejected before start2 / before any socket attempt)
      for (const [badId, badSecret] of [
        ["invalid_app_id", "synthetic_secret_1234"],
        ["cli_12345", "synthetic_secret_1234"],
        ["cli_0123456789abcdef", "short"],
        ["cli_0123456789abcdef", "bad\nsecret\tchars"],
      ]) {
        await assert.rejects(
          call(page, "mobile", {
            action: "connect",
            appId: badId,
            appSecret: badSecret,
          }),
          /操作未完成|凭据/,
        );
      }

      // Invalid state transitions while idle
      await assert.rejects(
        call(page, "mobile", { action: "test", candidate: "x" }),
        /操作未完成/,
      );
      await assert.rejects(
        call(page, "mobile", { action: "configure", mode: "cards", rev: 0 }),
        /操作未完成/,
      );
      await assert.rejects(
        call(page, "mobile", { action: "retry" }),
        /操作未完成/,
      );

      // Submit valid-format synthetic credentials via UI form; our offline socket guard
      // blocks outbound TCP immediately with ENETUNREACH so zero packets leave the machine.
      const secretSentinel = "SYNTHETIC_SECRET_DO_NOT_LEAK_98765";
      const feishuSection = page.getByLabel("飞书配置");
      await feishuSection.getByLabel("App ID").fill("cli_0123456789abcdef");
      await feishuSection.getByLabel("App Secret").fill(secretSentinel);
      await feishuSection.getByRole("button", { name: "连接飞书" }).click();

      await untilVerified(page, async () => {
        const m = (await globalThis.patrick.snapshot()).mobile;
        return m.stage === "pairing" && m.link === "failed";
      });
      const mSnap = (await snap(page)).mobile;
      assert.equal(mSnap.stage, "pairing");
      assert.equal(mSnap.link, "failed");
      assert.match(mSnap.issue, /长连接失败/);
      // Ensure secret was cleared from input and never exposed in snapshot or DOM
      assert.ok(!JSON.stringify(await snap(page)).includes(secretSentinel));
      assert.ok(!(await page.content()).includes(secretSentinel));

      // Verify our offline socket guard caught the SDK discovery attempt locally
      const blockedCount = await app.evaluate(
        () => globalThis.__qaGuard.blockedSockets.length,
      );
      assert.ok(
        blockedCount >= 1,
        "Expected offline socket guard to intercept Feishu SDK",
      );

      // Cancel pairing via UI ("取消配对") and confirm clean reset to idle/offline
      await feishuSection.getByRole("button", { name: "取消配对" }).click();
      await untilVerified(page, async () => {
        const m = (await globalThis.patrick.snapshot()).mobile;
        return m.stage === "idle" && m.link === "offline" && !m.configured;
      });
      await page.getByRole("button", { name: "← 返回对话" }).click();
    },
  );

  // =========================================================================
  // PHASE 3: Twin Validation, Priority Overrides, Memory Cap Bug & Forget
  // =========================================================================
  const projAlphaDir = makeDir("projects", "src");
  const projOutDir = makeDir("projects", "out");
  writeFileSync(
    join(projAlphaDir, "spec.txt"),
    "SPEC_V1_OFFLINE_ONLY\n",
    "utf8",
  );
  const readOnlyDir = makeDir("projects", "readonly-dir");
  chmodSync(readOnlyDir, 0o500);

  let projectAlpha;
  await check(
    "project creation rejects non-writable directory and accepts multi-root project",
    async () => {
      await queueDialog(app, [readOnlyDir]);
      await assert.rejects(
        call(page, "pick", { scope: "project:ro" }),
        /EACCES|不可用|权限/,
      );
      chmodSync(readOnlyDir, 0o700);

      await page.getByTitle("新建项目", { exact: true }).click();
      const form = page.locator("form.card");
      await form.getByLabel("项目名称").fill("检索工作台");
      await form.getByLabel("描述").fill("离线检索多目录验收项目");
      await queueDialog(app, [projAlphaDir, projOutDir]);
      await form.getByRole("button", { name: "添加目录" }).click();
      await form.getByText(projAlphaDir, { exact: true }).waitFor();
      await form.getByText(projOutDir, { exact: true }).waitFor();
      await form.getByRole("button", { name: "保存项目" }).click();
      await form.waitFor({ state: "detached" });

      const s = await snap(page);
      assert.equal(s.projects.length, 1);
      projectAlpha = s.projects[0];
      assert.deepEqual(projectAlpha.roots, [projAlphaDir, projOutDir].sort());
    },
  );

  await check(
    "Twin tabs, Markdown injection/path validation, draft guard, override priority, and forget erasure",
    async () => {
      await page.getByRole("button", { name: "分身" }).click();
      const twin = page.getByLabel("我的分身");
      await twin.waitFor();

      // Verify strictly two tabs: 记忆 and 判断标准
      const twinTabs = await twin.locator(".tw-tabs button").allInnerTexts();
      assert.deepEqual(twinTabs, ["记忆", "判断标准"]);

      // Test unsaved draft close guard on Twin
      await twin.getByRole("button", { name: "新建记忆" }).click();
      await twin.getByLabel("Markdown 原文").fill("未保存的分身草稿");
      await twin.getByLabel("关闭分身").click();
      await twin.getByText("关闭将放弃未保存草稿。").waitFor();
      await twin.getByRole("button", { name: "继续编辑" }).click();
      assert.equal(
        await twin.getByLabel("Markdown 原文").inputValue(),
        "未保存的分身草稿",
      );

      // Test Markdown security & syntax validation (forbidden file:/javascript:/../ links & bad frontmatter)
      for (const [badMd, expectedLinePattern] of [
        [
          "# 标题\n查看 [密钥](file:///etc/passwd)",
          /INVALID_MARKDOWN · 第 2 行 · 禁止本机路径或可执行链接/,
        ],
        [
          "[点我](javascript:alert(1))",
          /INVALID_MARKDOWN · 第 1 行 · 禁止本机路径或可执行链接/,
        ],
        [
          "[越界](../secret.md)",
          /INVALID_MARKDOWN · 第 1 行 · 禁止本机路径或可执行链接/,
        ],
        ["---\nunknownKey: 123\n---\n正文", /INVALID_MARKDOWN · 第 2 行/],
      ]) {
        await twin.getByLabel("Markdown 原文").fill(badMd);
        await twin.getByRole("button", { name: "保存并核对" }).click();
        const alertText = await twin
          .locator('[role="alert"]')
          .first()
          .innerText();
        assert.match(alertText, expectedLinePattern);
        // Draft preserved after error
        assert.equal(
          await twin.getByLabel("Markdown 原文").inputValue(),
          badMd,
        );
      }

      // Discard draft
      await twin.getByRole("button", { name: "放弃修改" }).click();

      // Create Global Memory vs Project Memory on same topic ("report.style") to verify override
      const globalMem = await call(page, "item", {
        action: "create",
        kind: "memory",
        global: true,
        topic: "report.style",
        agents: ["Codex"],
        text: "全局默认：报告采用简洁列表风格。",
      });
      const globalActive = await call(page, "item", {
        action: "confirm",
        id: globalMem.id,
        rev: globalMem.rev,
        digest: globalMem.diskDigest,
      });
      assert.equal(globalActive.status, "active");

      const projMem = await call(page, "item", {
        action: "create",
        kind: "memory",
        projectId: projectAlpha.id,
        global: false,
        topic: "report.style",
        agents: ["Codex"],
        text: "检索工作台项目专用：报告必须附离线命中率表格。",
      });
      const projActive = await call(page, "item", {
        action: "confirm",
        id: projMem.id,
        rev: projMem.rev,
        digest: projMem.diskDigest,
      });
      assert.equal(projActive.status, "active");

      // Verify global memory shows blocked/overridden reason under projectAlpha!
      const refreshedTwin = await snap(page, false);
      const gView = refreshedTwin.items.find((i) => i.id === globalMem.id);
      assert.match(
        gView.overrides?.[projectAlpha.id] || "",
        /已由项目或短期条目覆盖/,
      );

      // Create a second memory and test "忘记" (forget) complete file & private snapshot erasure
      const toForget = await call(page, "item", {
        action: "create",
        kind: "memory",
        global: true,
        topic: "temp.forget",
        agents: ["Codex"],
        text: "这条敏感偏好需要被彻底忘记。",
      });
      const mdDiskPath = join(profile1, toForget.path);
      assert.ok(
        existsSync(mdDiskPath),
        "Markdown file should exist before forget",
      );
      await call(page, "item", {
        action: "forget",
        id: toForget.id,
        rev: toForget.rev,
      });
      assert.equal(
        existsSync(mdDiskPath),
        false,
        "Markdown file must be unlinked on forget",
      );
      const afterForget = await snap(page, false);
      assert.equal(
        afterForget.items.find((i) => i.id === toForget.id),
        undefined,
      );

      await page.getByRole("button", { name: "← 返回对话" }).click();
    },
  );

  // =========================================================================
  // PHASE 4: Probe, recall budget, native dialogue, review and delivery,
  //          judgment, blind evaluation, permissions and interruption.
  // =========================================================================
  await check(
    "authorize synthetic local Codex stub, probe quota, and check the disclosed 2048-byte per-request limit",
    async () => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByText(/记忆检索上限.*最多 2048/).waitFor();
      // Set memory cap to 8192 bytes and policy text
      const curSettings = (await snap(page)).settings;
      await call(page, "preferences", {
        ...curSettings,
        language: "zh",
        memory: 8192,
        capacity: 512,
        policy: "调研优先快速模型，实施与写入用代码模型。",
        agents: ["Codex"],
      });
      // Entering 智能体 must perform both checks without a manual refresh.
      await page.getByRole("button", { name: "智能体", exact: true }).click();
      const cards = page.locator(".pane .card");
      const codex = cards.filter({ has: page.getByLabel("允许 Codex") });
      await codex.getByText(/可用.*gpt-synthetic-code/).waitFor();
      await codex.getByText("暂时无法检查", { exact: true }).waitFor();
      await codex.getByText(/5 小时剩 75%/).waitFor();
      assert.equal(
        await page.getByRole("button", { name: /刷新状态|检查版本/ }).count(),
        0,
      );
      assert.ok(
        await app.evaluate(() =>
          globalThis.__qaGuard.versionChecks.includes("registry.npmjs.org"),
        ),
      );
      const q = (await snap(page)).quota;
      assert.equal(
        q.Codex.available,
        true,
        `Stub probe failed: ${q.Codex?.reason}`,
      );
      assert.equal(q.Codex.model, "gpt-synthetic-code");
      assert.deepEqual(q.Codex.windows, [
        [300, 75],
        [10080, 90],
      ]);

      // Test ISS-04: settings.memory is explicitly configured to 8192 bytes (allowed range 128..65536),
      // yet recall() hard-clamps budget to Math.min(2048, settings.memory)!
      const largeBody = "大型检索记忆条目 " + "甲乙丙丁".repeat(210); // ~2260 UTF-8 bytes (< 8192, > 2048)
      assert.ok(
        Buffer.byteLength(largeBody, "utf8") > 2100 &&
          Buffer.byteLength(largeBody, "utf8") < 4000,
      );
      const largeShortMem = await call(page, "item", {
        action: "create",
        kind: "memory",
        projectId: projectAlpha.id,
        topic: "large.context",
        validUntil: "2027-12-31",
        lifetime: "short",
        agents: ["Codex"],
        text: largeBody,
      });
      await call(page, "item", {
        action: "confirm",
        id: largeShortMem.id,
        rev: largeShortMem.rev,
        digest: largeShortMem.diskDigest,
      });

      const draftForLarge = await call(page, "draft", {
        id: randomUUID(),
        projectId: projectAlpha.id,
        text: "请参考大型检索记忆条目生成方案",
      });
      let clampedErr = null;
      try {
        await call(page, "preview", {
          id: draftForLarge.id,
          manual: "auto",
          exclude: [],
        });
      } catch (e) {
        clampedErr = e.message;
      }
      assert.match(clampedErr, /超出上下文限制/);
      // Keep the old preview API's budget test. A native message never
      // includes recalled memory and must still get through at this limit.
      await call(page, "chat", {
        action: "send",
        id: draftForLarge.id,
        requestId: randomUUID(),
        manual: "Codex",
        permission: "readOnly",
        text: draftForLarge.goal,
      });
      const sent = await workAt(draftForLarge.goal, "chat", 1);
      assert.deepEqual(wire(sent).inputs, [draftForLarge.goal]);
      assert.equal(
        sent.results[0].text,
        "已收到原文<<" + draftForLarge.goal + ">>",
      );
      // Clean up the synthetic memory
      const latestLarge = (await snap(page, false)).items.find(
        (i) => i.id === largeShortMem.id,
      );
      await call(page, "item", {
        action: "forget",
        id: latestLarge.id,
        rev: latestLarge.rev,
      });
      await page.getByRole("button", { name: "← 返回对话" }).click();
    },
  );

  await check(
    "native first message, removable attachment, decision, native question, per-root approval, two revisions, acceptance and persistence",
    async () => {
      // Create and confirm a Judgment Standard on topic "report.language" choosing "zh"
      const stdText = [
        "# 项目报告默认语言标准",
        "",
        "只读阶段默认使用中文撰写报告。",
        "",
        "```patrick",
        JSON.stringify(
          {
            when: [
              ["hasProject", "EQ", true],
              ["readOnly", "EQ", true],
            ],
            unless: [],
            choose: "zh",
          },
          null,
          2,
        ),
        "```",
      ].join("\n");
      const stdCreated = await call(page, "item", {
        action: "create",
        kind: "standard",
        projectId: projectAlpha.id,
        topic: "report.language",
        agents: ["Codex"],
        text: stdText,
      });
      const stdActive = await call(page, "item", {
        action: "confirm",
        id: stdCreated.id,
        rev: stdCreated.rev,
        digest: stdCreated.diskDigest,
      });
      assert.equal(stdActive.status, "active");

      // An applicable project memory still must not appear on the wire.
      const extraMem = await call(page, "item", {
        action: "create",
        kind: "memory",
        projectId: projectAlpha.id,
        topic: "report.extra",
        agents: ["Codex"],
        text: "可选背景偏好：报告末尾附术语表。",
      });
      await call(page, "item", {
        action: "confirm",
        id: extraMem.id,
        rev: extraMem.rev,
        digest: extraMem.diskDigest,
      });

      const goalText = samples.reportGoal;
      await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
      await editor().fill(goalText);
      await choosePermission(true);
      const optional = join(sandboxRoot, "optional.md");
      writeFileSync(optional, "本次临时材料，移除后不得发送。");
      await queueDialog(app, [optional]);
      await by("添加附件").click();
      await by("optional.md").click();
      assert.match(
        await page.locator(".dock-pop pre").textContent(),
        /临时材料/,
      );
      await by("移除 optional.md").click();
      assert.equal(await page.locator(".dock-files").count(), 0);
      assert.equal(await editor().inputValue(), goalText);
      await by("发送").click();
      const first = await workAt(goalText, "reply", 1);
      assert.deepEqual(
        first.messages.map((m) => m.by),
        ["你", "Codex"],
      );
      assert.equal(first.messages[0].text, goalText);
      assert.equal(first.messages[0].attachments, undefined);
      assert.equal(first.results[0].text, language.question.question);
      assert.deepEqual(wire(first).inputs, [goalText]);
      assert.deepEqual(wire(first).requests, []);
      assert.equal(await page.locator(".card.preview").count(), 0);
      const owner = page.locator("article.chat-message.user").first();
      assert.equal(
        await owner.locator(".message-body").textContent(),
        goalText,
      );
      await owner.hover();
      await owner.getByRole("button", { name: "查看原文" }).click();
      const source = page.getByRole("dialog", { name: "原始消息" });
      assert.equal(
        await source.locator(".raw-message").textContent(),
        goalText,
      );
      await source.getByRole("button", { name: "返回正文" }).click();

      // This rule explicitly requires readOnly. The writable job still needs an owner choice.
      await page
        .locator("article.incoming .message-body")
        .filter({ hasText: "本次报告使用哪种语言？" })
        .waitFor();
      await page.getByRole("heading", { name: "需要你决定" }).waitFor();
      assert.equal(
        await page.getByText("本次报告使用哪种语言？", { exact: true }).count(),
        1,
      );
      await page.getByText("优点　便于中文读者阅读").waitFor();
      await page.getByText("缺点　英文读者需要翻译").waitFor();
      await page.getByRole("button", { name: "稍后决定" }).click();
      const continueDecide = page.getByRole("button", { name: "继续决定" });
      await continueDecide.waitFor();
      assert.equal(
        (await snap(page)).works.find((w) => w.goal === goalText).status,
        "waiting",
      );
      await continueDecide.click();

      const wBeforeReply = (await snap(page)).works.find(
        (w) => w.goal === goalText,
      );
      const q1 = wBeforeReply.question;
      await page.getByRole("button", { name: "选择中文" }).click();

      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((x) => x.id === id)
            ?.decisions?.length === 1,
        wBeforeReply.id,
      );
      // Competing/duplicate reply to the already-answered question must be rejected
      await assert.rejects(
        call(page, "reply", {
          id: wBeforeReply.id,
          generation: wBeforeReply.generation,
          questionId: q1.id,
          revision: q1.revision,
          text: "迟到的重复答复",
        }),
        /问题已关闭|收件人已变/,
      );

      // Codex asks its second question by RPC, not as a new prompt.
      const question = page.getByLabel("智能体提问", { exact: true });
      await question.getByText(/请补充验收备注原文/).waitFor();
      const pending = await workAt(goalText, "request", 1);
      assert.equal(pending.request.kind, "question");
      assert.equal(pending.request.allowText, true);
      const verbatimReply =
        "  第一行保留前导空格\n    if (offline === true) {\n      return '17/20 — 达标!';\n    }\n末尾标点？！  ";
      await editor().fill(verbatimReply);
      await by("回答问题").click();
      await approveCopy("out/result.md");
      await assert.rejects(
        call(page, "chat", {
          action: "answer",
          id: first.id,
          requestId: pending.request.id,
          text: "迟到答复",
        }),
        /问题已失效/,
      );
      const wAccept = await review(goalText, 2);
      assert.equal(wAccept.sessionId, first.sessionId);
      assert.equal(
        wAccept.messages.find((m) => m.by === "你" && m.text === verbatimReply)
          ?.text,
        verbatimReply,
      );
      assert.equal(
        await page.locator("article.user .message-body").nth(1).textContent(),
        verbatimReply,
      );
      assert.ok(
        wAccept.results.at(-1).text.includes("<<" + verbatimReply + ">>"),
      );
      assert.deepEqual(wire(wAccept).inputs, [goalText, language.answer]);
      assert.equal(wire(wAccept).note, verbatimReply);
      assert.deepEqual(wire(wAccept).requests, [
        { tool: "read_text", path: "src/spec.txt", success: true },
        { tool: "write_text", path: "out/result.md", success: true },
      ]);
      assert.deepEqual(
        wAccept.requestReceipts.map((x) => x.kind),
        ["question", "permission"],
      );
      assert.ok(
        readFileSync(join(projOutDir, "result.md"), "utf8").includes(
          verbatimReply,
        ),
      );

      assert.equal(wAccept.copy, undefined);
      assert.equal(wAccept.targets.length, 0);

      // Test 2 rounds of revision ("要求修订") and verify ISS-05 (no "未达标" / failed terminal action after 2 revisions)
      const revBox = page.getByPlaceholder("未通过的条件与修改要求");
      const feedback = [
        "第一轮修订：补充漏查样本说明",
        "第二轮修订：核对断网复测结果",
      ];
      let prior = wAccept;
      for (const [i, text] of feedback.entries()) {
        await revBox.fill(text);
        await by("要求修订").click();
        await approveCopy("out/result.md");
        const revision = await review(goalText, 3 + i);
        assert.equal(revision.revisions, i + 1);
        assert.equal(revision.sessionId, first.sessionId);
        assert.notEqual(revision.report.digest, prior.report.digest);
        assert.deepEqual(wire(revision).inputs, [
          goalText,
          language.answer,
          ...feedback.slice(0, i + 1),
        ]);
        await assert.rejects(
          call(page, "accept", {
            id: prior.id,
            rev: prior.rev,
            digest: prior.report.digest,
            decision: "approve",
          }),
          /验收版本已失效/,
        );
        assert.ok(
          readFileSync(join(projOutDir, "result.md"), "utf8").includes(text),
        );
        prior = revision;
      }
      await revBox.fill("尝试第三轮修订");
      assert.equal(
        await page.getByRole("button", { name: "要求修订" }).isDisabled(),
        true,
      );
      const hasFailBtn = await page
        .getByRole("button", { name: /未达标|不再修订|结束为未达标/ })
        .count();
      if (hasFailBtn === 0) {
        recordIssue(
          "ISS-05",
          "Work cannot conclude as '未达标' (failed) after reaching the 2-revision limit",
          "At revisions=2, '要求修订' is disabled, leaving only '确认验收' (marks passed/done) or '停止工作' (marks stopped); no UI or IPC path ever transitions status to 'failed' ('未达标', product spec §2 & §4.4)",
        );
      }

      // Approve acceptance ("确认验收") -> moves into "已完成工作" while keeping conversation open
      await page.getByRole("button", { name: "确认验收" }).click();
      await page.getByText("已验收 · 已归档").waitFor();
      assert.equal(await by("授权写回").count(), 0);

      const writtenContent = readFileSync(
        join(projOutDir, "result.md"),
        "utf8",
      );
      assert.match(writtenContent, /SPEC_V1_OFFLINE_ONLY/);
      assert.ok(writtenContent.includes(verbatimReply));
      assert.equal(
        readFileSync(join(projAlphaDir, "spec.txt"), "utf8"),
        "SPEC_V1_OFFLINE_ONLY\n",
      );
      assert.match(writtenContent, /第二轮修订：核对断网复测结果/);
    },
  );

  await check(
    "exclude an exposed suggestion from blind evaluation and open the work scope from its title",
    async () => {
      const priorMode = (await snap(page, false)).settings.judgmentMode;
      await call(page, "preferences", {
        ...(await snap(page, false)).settings,
        judgmentMode: "suggest",
      });
      try {
        // The legacy API still supports explicit exclusions. Never submit its
        // envelope to the foreground session.
        const goal = "独立留出样本只读调研，核对报告命中率与术语表";
        const roDraft = await call(page, "draft", {
          id: randomUUID(),
          projectId: projectAlpha.id,
          text: goal,
        });
        const old = await call(page, "preview", {
          id: roDraft.id,
          manual: "Codex",
          exclude: [],
        });
        assert.match(old.text, /检索工作台项目专用/);
        assert.doesNotMatch(old.text, /全局默认：报告采用简洁列表风格/);
        assert.match(old.text, /报告末尾附术语表/);
        const items = (await snap(page)).items;
        const reduced = await call(page, "preview", {
          id: roDraft.id,
          manual: "Codex",
          exclude: items.filter((i) => i.kind === "memory").map((i) => i.id),
        });
        assert.deepEqual(
          reduced.context.map((i) => i.id),
          [items.find((x) => x.topic === "report.language").id],
        );
        await call(page, "chat", {
          action: "send",
          id: roDraft.id,
          requestId: randomUUID(),
          text: goal,
          manual: "Codex",
          permission: "readOnly",
        });
        const wWaiting = await workAt(goal, "reply", 1);
        assert.deepEqual(wWaiting.targets, []);
        assert.deepEqual(wire(wWaiting).inputs, [goal]);
        // Observe advice: active standard matches, yet mode is "suggest" and auto is false
        assert.equal(
          wWaiting.advice?.mode,
          "suggest",
          JSON.stringify(wWaiting.advice),
        );
        assert.equal(wWaiting.advice?.auto, false);

        const zhOpt = wWaiting.question.options.find((o) => o.title === "中文");
        await call(page, "reply", {
          id: roDraft.id,
          generation: wWaiting.generation,
          questionId: wWaiting.question.id,
          revision: wWaiting.question.revision,
          optionId: zhOpt.id,
        });
        const answered = await workAt(goal, "chat", 2);
        assert.deepEqual(wire(answered).inputs, [goal, language.answer]);
        await call(page, "chat", { id: roDraft.id, action: "review" });
        const wToAccept = await workAt(goal, "accept", 2);
        await call(page, "accept", {
          id: roDraft.id,
          rev: wToAccept.rev,
          digest: wToAccept.report.digest,
          decision: "approve",
        });

        const wDone = (await snap(page, false)).works.find(
          (w) => w.id === roDraft.id,
        );
        // Evaluate the Judgment Standard now!
        const stdItem = (await snap(page, false)).items.find(
          (i) => i.kind === "standard",
        );
        const evaluated = await call(page, "item", {
          action: "evaluate",
          id: stdItem.id,
          rev: stdItem.rev,
          digest: stdItem.diskDigest,
        });
        assert.equal(wDone.holdout, undefined);
        assert.equal(evaluated.report.independent, 0);
        assert.equal(evaluated.report.passed, false);
        // Check header title clickability & work scope detail view (product spec §2 & §5)
        await page
          .locator("nav button")
          .filter({ hasText: /已完成工作/ })
          .click();
        await page
          .locator("nav .work")
          .filter({ hasText: "独立留出样本只读调研" })
          .click();
        const headerStrong = await page
          .locator("main > header strong")
          .innerText();
        await page.locator("main > header strong").click();
        assert.match(headerStrong, /独立留出样本只读调研/);
        const scope = page.getByRole("dialog", { name: "本次工作范围" });
        await scope.waitFor();
        assert.ok((await scope.innerText()).includes(projOutDir));
        assert.ok((await scope.innerText()).includes(projAlphaDir));
        await scope.getByRole("button", { name: "关闭" }).click();
        await scope.waitFor({ state: "detached" });
      } finally {
        await call(page, "preferences", {
          ...(await snap(page, false)).settings,
          judgmentMode: priorMode,
        });
      }
    },
  );

  await check(
    "completed draft is corrected automatically despite a failed optional evaluation",
    async () => {
      await beginSynthetic(language.goal);
      await allowQuestion(language.goal, "reference");
      const updated = await review(language.goal, 2);
      assert.equal(updated.decisions[0].channel, "auto");
      assert.equal(updated.decisions[0].fromResult, true);
      assert.ok(updated.decisions[0].standards.length);
      const draft = page
        .locator("article.incoming .message-body")
        .filter({ hasText: "Weekly report." });
      assert.doesNotMatch(await draft.innerText(), /"status"|"result"/);
      assert.equal(updated.results[0].text, language.draft.result);
      assert.equal(updated.results[1].text, language.final.result);
      assert.equal(updated.messages[2].by, "PAtrick");
      assert.deepEqual(wire(updated).inputs, [
        language.goal,
        updated.messages[2].text,
      ]);
    },
  );

  const bg = (loc) =>
    loc.evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);
  const light = await page.evaluate(
    () => globalThis.matchMedia("(prefers-color-scheme: light)").matches,
  );
  const userBlue = light ? "rgb(240, 240, 240)" : "rgb(33, 33, 33)";

  async function checkMarkdown(work) {
    const last = page.locator("article.incoming").last();
    await page.mouse.move(3, 3);
    const rail = last.locator(".message-tools");
    await rail.waitFor({ state: "visible" });
    assert.equal(await last.locator(".message-code .code-head button").first().isVisible(), true);
    const height = () =>
      page.locator(".chat-scroll").evaluate((el) => el.scrollHeight);
    const beforeHeight = await height();
    await last.hover();
    await rail.waitFor();
    assert.ok((await rail.innerText()).includes("Codex"));
    assert.ok((await rail.innerText()).includes("PAtrick"));
    assert.match(await rail.locator("time").innerText(), /\d+:\d+/);
    assert.equal(beforeHeight, await height());
    await page.mouse.move(3, 3);
    await rail.waitFor({ state: "visible" });
    await page.keyboard.press("Tab");
    await last.focus();
    await rail.waitFor();
    await last.blur();
    await last.hover();

    assert.equal(
      await last.locator(".message-body strong").innerText(),
      "25 行",
    );
    assert.equal(
      await last.locator("pre code").textContent(),
      "const size = 25;",
    );
    assert.equal(await last.locator("td").last().innerText(), "25");
    assert.equal(await last.locator("a,img,script").count(), 0);
    assert.ok(
      (await last.locator(".message-url").innerText()).includes(
        "https://example.invalid/no.png",
      ),
    );
    // Keep QA entirely off the user's actual clipboard.
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value) => {
            globalThis.copied = value;
          },
        },
      }),
    );
    try {
      const copy = async (name, expected) => {
        await last.getByRole("button", { name, exact: true }).click();
        assert.equal(await page.evaluate(() => globalThis.copied), expected);
      };
      const wrapBtn = last.getByRole("button", {
        name: "切换自动换行",
        exact: true,
      });
      assert.equal(await wrapBtn.getAttribute("aria-pressed"), "false");
      await wrapBtn.click();
      assert.equal(await wrapBtn.getAttribute("aria-pressed"), "true");
      await copy("复制代码", "const size = 25;");
      // Scrolling to the code block or another foreground window can end
      // the previous hover. Re-enter the message for its separate action.
      await last.hover();
      await rail.waitFor();
      await copy("复制正文", work.results.at(-1).text);
      await last.getByRole("button", { name: "查看原文" }).click();
      assert.equal(
        await last.locator(".raw-message").textContent(),
        work.messages.at(-1).text,
      );
      await copy("复制原文", work.messages.at(-1).text);
      await last.getByRole("button", { name: "返回正文" }).click();
    } finally {
      await page.evaluate(() => {
        delete navigator.clipboard;
        delete globalThis.copied;
      });
      if (await last.locator("dialog[open]").count())
        await page.keyboard.press("Escape");
    }
    await last.locator(".message-prose").waitFor();
    await page.mouse.move(3, 3);
    const earlierIncoming = page.locator("article.incoming");
    if ((await earlierIncoming.count()) > 1) {
      await earlierIncoming
        .first()
        .locator(".message-tools")
        .waitFor({ state: "hidden" });
    }
  }
  // Exercise rich messages independently as well, so an unrelated failure in
  // judgment or tool approval cannot hide a renderer regression.
  await check(
    "native Markdown, inert external image, original message and clipboard",
    async () => {
      await beginSynthetic(samples.markdownGoal);
      const work = await review(samples.markdownGoal, 1);
      assert.deepEqual(wire(work).inputs, [samples.markdownGoal]);
      await checkMarkdown(work);
    },
  );
  await check(
    "three researched approaches, two actionable choices and only the selected instruction in continuation",
    async () => {
      await beginSynthetic(retrieval.goal);
      const card = page.locator("article.decision-card");
      await page
        .locator("article.incoming .message-body")
        .filter({ hasText: samples.reviewQuestion })
        .waitFor();
      await allowQuestion(retrieval.goal, "analysis");
      await page.locator("article.decision-card .research-details").waitFor();
      const waiting = await workAt(retrieval.goal, "reply", 1);
      const asked = page
        .locator("article.incoming")
        .filter({ hasText: samples.reviewQuestion });
      await asked.hover();
      await asked.getByRole("button", { name: "查看原文" }).click();
      const original = page.getByRole("dialog", { name: "原始消息" });
      assert.equal(
        await original.locator(".raw-message").textContent(),
        samples.reviewQuestion,
      );
      assert.equal(waiting.advice.mode, "ask");
      await original.getByText("为什么未自动代答", { exact: true }).click();
      assert.match(waiting.advice.reason, /标准|适用项/);
      assert.ok((await original.innerText()).includes(waiting.advice.reason));
      await original.getByRole("button", { name: "返回正文" }).click();
      assert.equal(
        waiting.question.research?.candidates?.length,
        3,
        JSON.stringify({
          issue: waiting.question.matchIssue,
          mode: waiting.advice?.mode,
          reason: waiting.advice?.reason,
        }),
      );
      await card.getByRole("button", { name: "选择双索引" }).waitFor();
      assert.equal(await card.locator(".choices button").count(), 2);
      assert.equal(
        await bg(card),
        light ? "rgb(255, 248, 236)" : "rgb(40, 36, 31)",
      );
      assert.equal(
        await bg(
          page.locator(".chat-scroll article.user .message-body").first(),
        ),
        userBlue,
      );
      assert.deepEqual(
        await card.locator(".choices strong").allTextContents(),
        ["增强关键词", "双索引"],
      );
      assert.equal(
        await card.locator(".research-details").getAttribute("open"),
        null,
      );
      await card.locator(".research-details summary").click();
      const text = await card.innerText();
      assert.match(text, /纯向量.*低于 17 条门槛/);
      for (const r of retrieval.review.candidates) {
        assert.ok(text.includes(r.quote));
        if (!r.feasible) continue;
        const item = await card
          .locator(".choices > button")
          .filter({ hasText: r.title })
          .innerText();
        assert.ok(item.includes("优点") && item.includes(r.pros[0]));
        assert.ok(item.includes("缺点") && item.includes(r.cons[0]));
      }
      await card.getByRole("button", { name: "选择双索引" }).click();
      const w = await review(retrieval.goal, 2);
      assert.deepEqual(wire(w).inputs, [
        retrieval.goal,
        retrieval.review.candidates[1].instruction,
      ]);
      assert.equal(w.decisions.length, 1);
      assert.equal(w.decisions[0].research.candidates.length, 3);
      assert.ok(
        w.results
          .at(-1)
          .text.includes(retrieval.review.candidates[1].instruction),
      );
      assert.equal(
        w.results
          .at(-1)
          .text.includes(retrieval.review.candidates[2].instruction),
        false,
      );
    },
  );

  {
    const original = (await snap(page, false)).settings;
    const settings = async (mode) =>
      call(page, "preferences", {
        ...(await snap(page, false)).settings,
        judgmentMode: mode,
      });
    const item = (x, action, data = {}) =>
      call(page, "item", {
        id: x.id,
        action,
        rev: x.rev,
        digest: x.diskDigest,
        ...data,
      });
    let x;
    await check(
      "unevaluated paging standard, automatic reply, approved root write and Markdown display",
      async () => {
        x = await item(
          await call(page, "item", {
            action: "create",
            kind: "standard",
            topic: "paging.size",
            text: "分页列表每页使用 25 行。",
            agents: ["Codex"],
            global: true,
          }),
          "confirm",
        );
        assert.ok(!x.report && !x.adopted);
        const directGoal = "合成分页 · 未评测";
        await beginSynthetic(directGoal, true);
        await allowQuestion(directGoal, "reference");
        await workAt(directGoal, "request", 1);
        await approveCopy("out/page-size.md");
        const direct = await review(directGoal, 2);
        assert.equal(direct.decisions[0].channel, "auto");
        assert.equal(direct.decisions[0].answer, "25 行");
        assert.equal(direct.decisions[0].standards[0].id, x.id);
        assert.deepEqual(direct.targets, []);
        assert.ok(direct.roots.includes(projOutDir));
        assert.deepEqual(wire(direct).inputs, [directGoal, "25 行"]);
        assert.deepEqual(wire(direct).requests, [
          { tool: "write_text", path: "out/page-size.md", success: true },
        ]);
        assert.equal(direct.requestReceipts[0].kind, "permission");
        assert.equal(direct.requestReceipts[0].optionId, "accept");
        assert.equal(
          readFileSync(join(projOutDir, "page-size.md"), "utf8"),
          "25 行",
        );
        assert.equal(direct.copy, undefined);
        assert.equal(direct.writeback, undefined);
        const last = page.locator("article.incoming").last();
        const first = page.locator(".chat-scroll article.chat-message").first();
        const auto = page.locator(".chat-scroll article.automatic");
        const clear = "rgba(0, 0, 0, 0)";
        assert.equal(
          await first.locator(".message-body").textContent(),
          directGoal,
        );
        assert.equal(
          await auto.locator(".message-body").textContent(),
          "25 行",
        );
        assert.equal(
          await page.locator(".chat-scroll .outgoing.card").count(),
          0,
        );
        assert.deepEqual(
          direct.messages.map((m) => m.by),
          ["你", "Codex", "PAtrick", "你", "Codex"],
        );
        assert.equal(
          await page.locator(".chat-scroll .chat-message").count(),
          direct.messages.length,
        );
        assert.equal(await bg(first.locator(".message-body")), userBlue);
        assert.equal(await bg(last.locator(".message-body")), clear);
        assert.equal(
          await bg(auto.locator(".message-body")),
          light ? "rgb(238, 246, 233)" : "rgb(36, 51, 38)",
        );
        assert.notEqual(await bg(page.locator(".chat-scroll")), clear);
        if (process.env.PATRICK_SCREEN)
          await page.screenshot({
            path: join(process.env.PATRICK_SCREEN, "dialogue.png"),
          });
        await checkMarkdown(direct);
      },
    );
    await check(
      "blind choices → adopted Markdown standard → real automatic continuation in the packaged app",
      async () => {
        assert.ok(x, "Missing paging standard");
        await settings("blind");
        try {
          for (const subject of ["商品", "账本", "发票", "客户", "库存"]) {
            // A blind forecast is strictly local. Use the unambiguous
            // global standard, without an unrelated project's overrides.
            const goal = "合成分页列表 · " + subject;
            await beginSynthetic(goal, false, false);
            const pending = await workAt(goal, "reply", 1);
            const box = page.getByLabel("未参考建议，由我独立作答");
            await box.waitFor();
            assert.equal(pending.advice.mode, "ask");
            assert.equal(pending.forecast, undefined);
            assert.equal(pending.question.review, undefined);
            await editor().fill("25 行");
            await box.check();
            await page
              .getByRole("button", { name: "回答问题", exact: true })
              .click();
            const manual = page
              .locator(".chat-scroll article.user .message-body")
              .last();
            const blind = await review(goal, 2);
            assert.deepEqual(wire(blind).inputs, [goal, "25 行"]);
            assert.equal(await manual.innerText(), "25 行");
            assert.equal(await bg(manual), userBlue);
            await page.getByRole("button", { name: "确认验收" }).click();
            await untilVerified(
              page,
              async (id) =>
                (await globalThis.patrick.snapshot()).works.find(
                  (w) => w.id === id,
                )?.status === "done",
              pending.id,
            );
          }
          const scored = await item(x, "evaluate");
          assert.equal(scored.report.independent, 5);
          assert.equal(scored.report.current.correct, 5);
          assert.ok(scored.report.passed);
          const adopted = await item(scored, "adopt", {
            reportId: scored.report.id,
          });
          assert.equal(original.judgmentMode, "auto");
          await settings(original.judgmentMode);
          const goal = "合成分页 · 目录";
          await beginSynthetic(goal);
          await allowQuestion(goal, "reference");
          const final = await review(goal, 2);
          assert.equal(final.decisions[0].channel, "auto");
          assert.equal(final.decisions[0].answer, "25 行");
          assert.ok(final.results.at(-1).text.includes("25 行"));
          assert.deepEqual(wire(final).inputs, [goal, "25 行"]);
          await page.locator("article.automatic").hover();
          await page
            .getByText(/PAtrick 已代答/)
            .first()
            .waitFor();
          await item(adopted, "disable");
        } finally {
          if (
            (await snap(page)).settings.judgmentMode !== original.judgmentMode
          )
            await settings(original.judgmentMode);
        }
      },
    );
  }
  await check(
    "read-only and out-of-scope file writes are refused, conversation remains usable",
    async () => {
      const goal = samples.deniedGoal;
      await beginSynthetic(goal);
      const panel = page.getByLabel("工具权限请求", { exact: true });
      await panel.getByText("直接修改本机文件", { exact: true }).waitFor();
      const w = await workAt(goal, "request", 0);
      assert.deepEqual(w.targets, []);
      assert.deepEqual(
        w.request.options.map((o) => o.id),
        ["decline"],
      );
      assert.equal(
        await panel.getByRole("button", { name: /允许/ }).count(),
        0,
      );
      const target = { action: "answer", id: w.id, requestId: w.request.id };
      await assert.rejects(
        call(page, "chat", { ...target, text: "允许" }),
        /只能回答|原生表单约束/,
      );
      await assert.rejects(
        call(page, "chat", { ...target, optionId: "accept" }),
        /只能回答|原生表单约束/,
      );
      await panel.getByRole("button", { name: "拒绝", exact: true }).click();
      const result = await workAt(goal, "chat", 1);
      assert.match(result.results[0].text, /越权写入已拒绝/);
      assert.deepEqual(wire(result).requests, [
        { tool: "write_text", path: "src/spec.txt", success: false },
      ]);
      assert.ok(!wire(result).tools.includes("write_text"));
      for (const dir of [projAlphaDir, w.roots.find((r) => r.endsWith("/src"))])
        assert.equal(
          readFileSync(join(dir, "spec.txt"), "utf8"),
          "SPEC_V1_OFFLINE_ONLY\n",
        );
      await assert.rejects(
        call(page, "chat", { ...target, optionId: "decline" }),
        /问题已失效/,
      );
      await by("标记完成").waitFor();
    },
  );

  await check(
    "selected model, usage, confirmed interruption, paused queue and retained draft",
    async () => {
      const modelGoal = "核对会话模型和上下文用量";
      await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
      await editor().fill(modelGoal);
      await choosePermission(false);
      await page.getByRole("button", { name: /^模型选择/ }).click();
      await page.getByRole("searchbox").fill("gpt-synthetic-fast");
      await page.getByRole("searchbox").press("Enter");
      await by("发送").click();
      const selected = await workAt(modelGoal, "chat", 1);
      assert.equal(selected.requested, "gpt-synthetic-fast");
      assert.equal(wire(selected).model, selected.requested);
      assert.equal(selected.permission, "readOnly");
      assert.deepEqual(selected.targets, []);
      assert.deepEqual(selected.usage, { used: 640, limit: 2000 });
      await by("上下文用量 · 32%").click();
      assert.match(await page.locator(".dock-pop").innerText(), /640/);
      await page.keyboard.press("Escape");

      // A project keeps its directory row throughout the conversation, so
      // compare absolute button coordinates, including across stop and resume.
      await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
      await editor().fill(samples.stopGoal);
      await choosePermission(false);
      const bounds = (name) => by(name).boundingBox();
      const initial = await bounds("发送");
      await by("发送").click();
      const stream = page.locator(".streaming");
      await stream.getByText("正在整理对话示例", { exact: true }).waitFor();
      assert.deepEqual(await bounds("停止本轮"), initial);
      assert.ok(!(await stream.innerText()).includes('"plan":'));
      const queued = "中断之前排队";
      await editor().fill(queued);
      await by("加入队列").click();
      await page
        .getByLabel("排队消息")
        .getByText(queued, { exact: true })
        .waitFor();
      const saved = "保留本轮未发补充";
      await editor().fill(saved);
      if (process.env.PATRICK_SCREEN)
        await page.screenshot({
          path: join(process.env.PATRICK_SCREEN, "running.png"),
        });
      // A nonempty editor switches the primary action to Queue. Escape still
      // interrupts the running turn and never submits the current draft.
      await editor().press("Escape");
      await by("恢复队列").waitFor();
      const paused = await workAt(samples.stopGoal, "chat", 0, "paused");
      assert.equal(paused.uncertain, false);
      assert.equal(paused.dispatch, "settled");
      assert.equal(paused.queueHeld, true);
      assert.deepEqual(
        paused.queue.map((q) => q.text),
        [queued],
      );
      assert.deepEqual(wire(paused).inputs, [samples.stopGoal]);
      assert.equal(await editor().inputValue(), saved);
      await stream.waitFor({ state: "detached" });
      const partial = page
        .locator("article.incoming")
        .filter({ has: page.locator(".message-incomplete") });
      await partial.getByText("正在整理对话示例", { exact: true }).waitFor();
      await by("恢复队列").click();
      const resumed = await workAt(samples.stopGoal, "chat", 1);
      assert.equal(resumed.sessionId, paused.sessionId);
      assert.deepEqual(wire(resumed).inputs, [samples.stopGoal, queued]);
      assert.equal(await editor().inputValue(), saved);
      assert.deepEqual(await bounds("发送"), initial);
      assert.deepEqual(wire(selected).inputs, [modelGoal]);
    },
  );

  await check(
    "disconnect on stop freezes an unconfirmed send and forbids replay",
    async () => {
      await page.getByTitle("无项目对话", { exact: true }).click();
      await editor().fill(samples.lostGoal);
      await choosePermission(false);
      await by("发送").click();
      await page
        .locator(".streaming")
        .getByText("正在整理对话示例", { exact: true })
        .waitFor();
      await by("停止本轮").click();
      await by("放弃跟踪").waitFor();
      const paused = await workAt(samples.lostGoal, "chat", 0, "paused");
      assert.equal(paused.uncertain, true);
      assert.equal(paused.permission, "readOnly");
      assert.deepEqual(paused.roots, []);
      assert.deepEqual(paused.targets, []);
      assert.equal(paused.dispatch, "unknown");
      assert.equal(await by("继续对话").count(), 0);
      assert.equal(await by("重新发送").count(), 0);
      await assert.rejects(
        call(page, "chat", { action: "resume", id: paused.id }),
        /核对上一轮/,
      );
      await assert.rejects(
        call(page, "chat", {
          action: "send",
          id: paused.id,
          requestId: randomUUID(),
          text: samples.lostGoal,
        }),
        /核对送达/,
      );
      assert.deepEqual(wire(paused).inputs, [samples.lostGoal]);
      assert.deepEqual(pageErrors, []);
      const netGuard = await app.evaluate(() => globalThis.__qaGuard);
      assert.deepEqual(
        netGuard.blockedWebRequests,
        [],
        "Unexpected renderer web request",
      );
    },
  );

  // Cold restart on profile1 and verify state durability
  const beforeColdRestart = await snap(page, false);
  await closeApp(current);
  current = await launchPackagedApp(profile1);
  ({ app, page, pageErrors } = current);

  await check(
    "cold restart preserves projects, completed/archived works, delivered files, Twin items, and settings",
    async () => {
      const afterCold = await snap(page, false);
      assert.equal(
        afterCold.projects.length,
        beforeColdRestart.projects.length,
      );
      assert.equal(afterCold.works.length, beforeColdRestart.works.length);
      assert.equal(afterCold.items.length, beforeColdRestart.items.length);
      assert.equal(
        afterCold.settings.policy,
        beforeColdRestart.settings.policy,
      );
      assert.equal(afterCold.mobile.configured, false);
      const done = await byGoal(samples.reportGoal);
      assert.equal(done.status, "done");
      assert.equal(done.writeback, undefined);
      assert.equal(done.verdict.passed, true);
      assert.match(
        readFileSync(join(projOutDir, "result.md"), "utf8"),
        /第二轮修订/,
      );
      const unknown = await byGoal(samples.lostGoal);
      assert.equal(unknown.dispatch, "unknown");
      assert.equal(unknown.uncertain, true);
      await assert.rejects(
        call(page, "chat", { id: unknown.id, action: "resume" }),
        /核对上一轮/,
      );
      await page
        .locator("nav .work")
        .filter({ hasText: samples.lostGoal })
        .click();
      await by("放弃跟踪").click();
      const stopped = await workAt(samples.lostGoal, "stopped", 0, "stopped");
      assert.equal(stopped.messages[0].text, samples.lostGoal);
      assert.equal(nativeThreads(current.isolatedTmp).length, 0);
      assert.deepEqual(pageErrors, []);
    },
  );
  await closeApp(current);
  current = null;

  // =========================================================================
  // PHASE 5: Data Safety Under On-Disk Blob Tampering / Corruption
  // =========================================================================
  const corruptedProfile = makeDir("patrick-home-corrupt");
  cpSync(profile1, corruptedProfile, { recursive: true });
  const objectsDir = join(corruptedProfile, "objects");
  const blobNames = readdirSync(objectsDir).filter((n) =>
    /^[0-9a-f]{64}$/.test(n),
  );
  assert.ok(
    blobNames.length > 0,
    "Expected content-addressed blobs in objects/",
  );
  // Corrupt 1 byte of the latest blob referenced by events.db
  const victimBlob = join(objectsDir, blobNames[0]);
  chmodSync(victimBlob, 0o600);
  writeFileSync(victimBlob, '{"corrupted":true}', "utf8");

  current = await launchPackagedApp(corruptedProfile);
  ({ app, page, pageErrors } = current);

  await check(
    "tampered object blob triggers read-only fail-safe mode and blocks all mutations without crashing",
    async () => {
      const badSnap = await snap(page);
      assert.match(badSnap.error, /^只读 · 内容校验失败/);
      // Alert banner visible in UI
      await page
        .locator('[role="alert"]')
        .filter({ hasText: /只读 · 内容校验失败/ })
        .waitFor();

      // Every mutating IPC endpoint must refuse writes while read-only
      await assert.rejects(
        call(page, "draft", {
          id: randomUUID(),
          projectId: null,
          text: "不应写入",
        }),
        /只读/,
      );
      await assert.rejects(
        call(page, "preferences", { ...badSnap.settings, language: "en" }),
        /只读/,
      );
      await assert.rejects(
        call(page, "item", {
          action: "create",
          kind: "memory",
          global: true,
          topic: "ro.test",
          text: "不应写入",
        }),
        /只读/,
      );
      assert.equal(badSnap.mobile.issue, "资料库只读，飞书已停用。");
      assert.deepEqual(pageErrors, []);
    },
  );

  await closeApp(current);
  current = null;
} finally {
  if (current) {
    await closeApp(current).catch(() => {});
  }
  const relax = (dir) => {
    chmodSync(dir, 0o700);
    for (const e of readdirSync(dir, { withFileTypes: true }))
      if (e.isDirectory()) relax(join(dir, e.name));
  };
  relax(sandboxRoot);
  rmSync(sandboxRoot, {
    recursive: true,
    force: true,
    maxRetries: 12,
    retryDelay: 350,
  });
}

console.log("\n=== INDEPENDENT QA SUMMARY ===");
console.log(
  JSON.stringify(
    {
      passedCount: results.passed.length,
      issuesVerifiedCount: results.issuesVerified.length,
      unexpectedFailureCount: results.unexpectedFailures.length,
      issuesVerified: results.issuesVerified,
      unexpectedFailures: results.unexpectedFailures,
    },
    null,
    2,
  ),
);

if (
  results.unexpectedFailures.length > 0 ||
  results.issuesVerified.length > 0
) {
  process.exitCode = 1;
}
