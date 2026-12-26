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

// Create a 100% offline, deterministic local JSON-RPC stub for PATRICK_CODEX_PATH
// so we can test the full packaged orchestration/decision/revision/delivery pipeline
// without invoking any real AI CLI, credentials, or network.
const stubDir = makeDir("stub-bin");
const controlFile = join(sandboxRoot, "stub-control.json");
const fakeCodexPath = join(stubDir, "fake-codex");

writeFileSync(
  controlFile,
  JSON.stringify({
    mode: "normal",
    usedPrimary: 25,
    usedSecondary: 10,
    hangTurnMs: 0,
  }),
  "utf8",
);

const fakeCodexScript = `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";

let canWrite = false;
const controlPath = ${JSON.stringify(controlFile)};
const readControl = () => JSON.parse(fs.readFileSync(controlPath, "utf8"));
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let pendingToolResolve = null;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id != null && !msg.method && pendingToolResolve) {
    const r = pendingToolResolve;
    pendingToolResolve = null;
    r(msg.result);
    return;
  }
  const ctl = readControl();
  const { id, method, params } = msg;
  if (method === "initialized") return;
  if (method === "turn/interrupt") {
    if (id != null) send({ id, result: {} });
    process.exit(0);
  }
  if (method === "initialize") {
    send({
      id,
      result: {
        codexHome: process.env.CODEX_HOME,
        userAgent: "patrick/0.180.0 (darwin; synthetic-qa-stub)",
      },
    });
    return;
  }
  if (method === "account/read") {
    send({
      id,
      result: {
        userId: "qa-synthetic-user",
        account: {
          type: "chatgpt",
          email: "qa@synthetic.invalid",
          workspaceName: "SyntheticQA",
        },
        workspaceRouting: { chatgptAccountId: "ws-synthetic-qa" },
      },
    });
    return;
  }
  if (method === "model/list") {
    send({
      id,
      result: {
        data: [
          {
            model: "gpt-synthetic-code",
            isDefault: true,
            hidden: false,
            inputModalities: ["text"],
          },
          {
            model: "gpt-synthetic-fast",
            isDefault: false,
            hidden: false,
            inputModalities: ["text"],
          },
        ],
        nextCursor: null,
      },
    });
    return;
  }
  if (method === "account/rateLimits/read") {
    send({
      id,
      result: {
        accountId: "ws-synthetic-qa",
        ordinaryUsageAllowed: !ctl.blocked,
        rateLimits: {
          limitId: "codex",
          primary: { windowDurationMins: 300, usedPercent: ctl.usedPrimary ?? 25 },
          secondary: { windowDurationMins: 10080, usedPercent: ctl.usedSecondary ?? 10 },
        },
      },
    });
    return;
  }
  if (method === "thread/start") {
    canWrite=params.dynamicTools?.some(t=>t.name==="write_text");
    send({
      id,
      result: {
        model: params.model,
        modelProvider: "openai",
        serviceTier: "default",
        isolatedDynamicTools: true,
        approvalPolicy: "never",
        sandbox: { type: "readOnly", networkAccess: false },
        cwd: params.cwd,
        runtimeWorkspaceRoots: [],
        instructionSources: [],
        thread: {
          id: "thr-qa-1",
          cwd: params.cwd,
          ephemeral: true,
          path: null,
          environments: [],
        },
      },
    });
    return;
  }
  if (method === "turn/start") {
    const turnId = "turn-qa-1";
    const threadId = params.threadId;
    const promptText = params.input?.[0]?.text || "";
    send({ id, result: { turn: { id: turnId, status: "inProgress" } } });

    send({method:"thread/tokenUsage/updated",params:{threadId, turnId,tokenUsage:{last:{totalTokens:640},total:{totalTokens:6000},modelContextWindow:2000}}});
    if (ctl.liveComposer) {
      send({method:"item/agentMessage/delta",params:{threadId,turnId,itemId:"live",delta:'{"plan":"正在整理对话示例'}});
    }
    if (ctl.hangTurnMs > 0) {
      await new Promise((r) => setTimeout(r, ctl.hangTurnMs));
    }

    const callTool = (callId, tool, args) =>
      new Promise((resolve) => {
        pendingToolResolve = resolve;
        send({
          id: callId,
          method: "item/tool/call",
          params: { threadId, turnId, callId, tool, arguments: args },
        });
      });

    let parsedPrompt = null;
    try {
      parsedPrompt = JSON.parse(promptText);
    } catch {}

    let replyObj;
    // 1. Planning phase
    const retrieval = ${JSON.stringify(retrieval)};
    const language = ${JSON.stringify(language)};
    if (parsedPrompt?.operation === "prepare-public-query") {
      replyObj={query:""};
    } else if (parsedPrompt?.operation === "review-standards") {
      const paging=parsedPrompt.standards.find(row=>row.topic==="paging.size");
      replyObj=paging && parsedPrompt.event.text.includes("每页")?{status:"answer",id:paging.id,answer:"25 行",evidence:"每页",reason:"每页沿用已确认的标准"}:{status:"none"};
    } else if (parsedPrompt?.ownerText?.startsWith("合成分页")) {
      replyObj={steps:[{task:"确认每页数量",agent:"Codex",model:"gpt-synthetic-fast"}]};
    } else if (parsedPrompt?.goal?.startsWith("合成分页")){
      replyObj={status:"needs_input",question:"每页展示多少行？",kind:"fact"};
    } else if (parsedPrompt?.operation === "compare-alternatives" && parsedPrompt.sources.goal === retrieval.goal) {
      replyObj = retrieval.review;
    } else if ([retrieval.goal,language.goal].includes(parsedPrompt?.ownerText)) {
      replyObj = {steps:[{task:"合成资料核对",agent:"Codex",model:"gpt-synthetic-fast"}]};
    } else if (parsedPrompt?.goal === retrieval.goal) {
      replyObj = retrieval.issue;
    } else if (parsedPrompt?.goal === language.goal) {
      replyObj = language.draft;
    } else if (parsedPrompt && parsedPrompt.ownerText && parsedPrompt.scope) {
      const filesInPlanCwd = fs.readdirSync(process.cwd());
      replyObj = {
        plan: "1. 读取规范并确认报告语言与细节\\n2. 生成交付报告到目标目录 (planCwdFiles=" + filesInPlanCwd.length + ")",
        steps: parsedPrompt.ownerText.includes("独立留出")?[{task:"确认报告语言",agent:"Codex",model:"gpt-synthetic-fast"}]:[
          { task: "核对规范与报告偏好", agent: "Codex", model: "gpt-synthetic-fast" },
          { task: "写入报告产物", agent: "Codex", model: "gpt-synthetic-code" },
        ],
      };
    } else if (parsedPrompt && parsedPrompt.stepNumber === 1) {
      // Step 1: ask calibrated report.language 2-option decision question
      if (parsedPrompt.goal.includes("触发越权写入测试")) {
        // Attempt unauthorized write into read-only non-target directory "src/"
        await callTool("call-unauth", "write_text", {
          path: "src/spec.txt",
          text: "UNAUTHORIZED OVERWRITE",
        });
        replyObj = { status: "completed", result: "不应到达此处" };
      } else {
        replyObj = {
          status: "needs_input",
          question: "本次报告使用哪种语言？",
          options: [
            {
              title: "中文",
              pros: ["便于中文读者阅读"],
              cons: ["英文读者需要翻译"],
              instruction: "仅将本次对话中的报告写成中文。",
            },
            {
              title: "英文",
              pros: ["便于英文读者阅读"],
              cons: ["中文读者需要翻译"],
              instruction: "仅将本次对话中的报告写成英文。",
            },
          ],
        };
      }
    } else if (!parsedPrompt && params.additionalContext?.patrick_checkpoint) {
      // Continuation after user answered a question!
      const cp = JSON.parse(params.additionalContext.patrick_checkpoint.value);
      if (canWrite && cp.question==="每页展示多少行？"){
        await callTool("write-page-size","write_text",{path:"out/page-size.md",text:promptText});
      }
      if (cp.question === "本次报告使用哪种语言？" && promptText.includes("写成中文") && ctl.askSecondQuestion) {
        replyObj = {
          status: "needs_input",
          kind: "fact",
          question: "请补充验收备注原文（测试缩进与换行直发）",
          options: [
            {
              title: "默认备注",
              pros: ["无需手写"],
              cons: ["缺少自定义代码片段"],
              instruction: "使用默认备注。",
            },
            {
              title: "精简备注",
              pros: ["篇幅更短"],
              cons: ["省略细节"],
              instruction: "使用精简备注。",
            },
          ],
        };
      } else {
        replyObj = {
          status: "completed",
          result: cp.question === "每页展示多少行？"
           ? "# 分页结果\\n\\n每页 **"+promptText+"**\\n\\n| 位置 | 数量 |\\n|---|---|\\n| 列表 | 25 |\\n\\n~~~js\\nconst size = 25;\\n~~~\\n\\n![外部](https://example.invalid/no.png)"
           : "已收到答复原文<<" + promptText + ">>",
        };
      }
    } else if (parsedPrompt && parsedPrompt.stepNumber === 2) {
      // Step 2: read from read-only src/spec.txt and write to writable out/result.md
      const readRes = await callTool("call-read-1", "read_text", {
        path: "src/spec.txt",
      });
      const srcContent = readRes?.contentItems?.[0]?.text || "";
      const revTag = (parsedPrompt.ownerAnswers || []).join(" | ") || "initial";
      const prevRes = (parsedPrompt.previousResults || []).map((r) => r.text).join(";");
      const outText = "# 验收交付报告\\nsrc=" + srcContent.trim() + "\\nrev=" + revTag + "\\nprev=" + prevRes + "\\n";
      await callTool("call-write-1", "write_text", {
        path: "out/result.md",
        text: outText,
      });
      replyObj = {
        status: "completed",
        result: "已在隔离副本生成 out/result.md (" + revTag + ")",
      };
    } else {
      replyObj = { status: "completed", result: "默认完成" };
    }

    const finalText = JSON.stringify(replyObj);
    send({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: { id: "msg-qa-1", type: "agentMessage", phase: "final_answer", text: finalText },
      },
    });
    send({
      method: "turn/completed",
      params: { threadId, turnId, turn: { id: turnId, status: "completed", items: [] } },
    });
  }
});
`;
writeFileSync(fakeCodexPath, fakeCodexScript, { mode: 0o755 });
chmodSync(fakeCodexPath, 0o755);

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

  return { app, page, pageErrors };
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
      await page.getByRole("button", { name: "任务分配" }).click();
      await page.locator(".pane textarea").fill("UNSAVED_ALLOCATION_DRAFT");
      await page.getByRole("button", { name: "← 返回对话" }).click();
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "任务分配" }).click();
      const afterReturn = await page.locator(".pane textarea").inputValue();
      if (afterReturn !== "UNSAVED_ALLOCATION_DRAFT") {
        recordIssue(
          "ISS-03",
          "Settings silently discards unsaved edits when navigating back without confirmation",
          "Edited 任务分配 textarea and clicked '← 返回对话'; no confirmation alert was shown and unsaved policy text was lost (inconsistent with Twin editor and product spec §5)",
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
      assert.deepEqual(tabNames, [
        "偏好",
        "任务分配",
        "Agent 检查与更新",
        "移动聊天配置",
        "历史会话",
      ]);

      await page.getByRole("button", { name: "移动聊天配置" }).click();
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
        await twin.getByRole("button", { name: "保存为候选" }).click();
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
  // PHASE 4: Agent Probe, Memory Limit Clamping Bug (ISS-04), Full E2E Flow,
  //          Standard auto-reply and holdout checks, Revisions &
  //          Unreachable '未达标' (ISS-07), Pause/Restart Deadlock (ISS-08)
  // =========================================================================
  await check(
    "authorize synthetic local Codex stub, probe quota, and check the disclosed 2048-byte per-request limit",
    async () => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByText(/单次发送最多 2048/).waitFor();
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
      const q = await call(page, "probe", {});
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
      // Clean up large memory so normal E2E workflows proceed cleanly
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
    "create active Judgment Standard and run full E2E workflow: preview, exclude chip, plan without file read, isolated copy, decision card, verbatim direct reply, 2x revision, archive & writeback",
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

      // Also add an extra removable memory to test chip removal in first-message preview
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

      // Enable 2nd question in stub so we test BOTH option-card click AND verbatim direct reply!
      writeFileSync(
        controlFile,
        JSON.stringify({
          mode: "normal",
          usedPrimary: 25,
          usedSecondary: 10,
          askSecondQuestion: true,
        }),
        "utf8",
      );

      // Start new conversation inside project "检索工作台" via UI
      await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
      const goalText = "生成离线检索测试报告，附术语表，满足命中率要求";
      await page.getByLabel("工作要求").fill(goalText);
      if (await page.locator(".toast").count())
        throw new Error(await page.locator(".toast").innerText());
      await page.getByRole("button", { name: "核对首条" }).click();
      await page.getByRole("heading", { name: "首条消息预览" }).waitFor();

      // Check header title clickability (ISS-09: product spec §2/§5 says clicking work header shows scope/routing details)
      const preview = page.locator(".card.preview");
      assert.equal(
        await preview.locator(".message-body").textContent(),
        goalText,
      );
      assert.doesNotMatch(
        await preview.innerText(),
        /只做计划|检索工作台项目专用|报告末尾附术语表|ownerText|capabilities/,
      );
      await preview.locator(".chat-message").hover();
      await preview.getByRole("button", { name: "查看原文" }).click();
      const previewPre = await preview.locator(".raw-message").textContent();
      await preview.getByRole("button", { name: "返回正文" }).click();
      const previewJson = JSON.parse(previewPre);
      assert.equal(previewJson.ownerText, goalText);
      assert.equal(
        previewJson.scope.operation,
        "只做计划，禁止读取文件和执行操作",
      );
      assert.equal(
        previewJson.allocation,
        "调研优先快速模型，实施与写入用代码模型。",
      );
      // Project memory overrode global memory on report.style!
      assert.ok(previewPre.includes("检索工作台项目专用"));
      assert.ok(!previewPre.includes("全局默认：报告采用简洁列表风格"));
      assert.ok(previewPre.includes("报告末尾附术语表"));

      await preview.locator(".attachment-list summary").click();
      // Remove the optional memory chip in UI and verify re-preview excludes it without re-filling
      await page
        .locator(".card.preview button")
        .filter({ hasText: /移除.*可选背景偏好/ })
        .click();
      if (await page.locator(".toast").count())
        throw new Error(await page.locator(".toast").innerText());
      await page.getByRole("button", { name: "核对首条" }).click();
      await page.getByRole("heading", { name: "首条消息预览" }).waitFor();
      await preview.locator(".chat-message").hover();
      await preview.getByRole("button", { name: "查看原文" }).click();
      assert.ok(
        !(await preview.locator(".raw-message").textContent()).includes(
          "报告末尾附术语表",
        ),
      );
      await preview.getByRole("button", { name: "返回正文" }).click();

      // Send first message -> Planning phase
      await page.getByRole("button", { name: "发送" }).click();
      await page.getByRole("heading", { name: /主办计划/ }).waitFor();

      // Verify plan ran in an empty scratch dir (planCwdFiles=0 -> confirm-before-read upheld!)
      const planMsg = await page
        .locator("article.incoming .message-body")
        .first()
        .innerText();
      assert.match(planMsg, /planCwdFiles=0/);
      assert.doesNotMatch(planMsg, /"steps"|"plan"/);

      // Select ONLY projOutDir as writable target, leaving projAlphaDir read-only
      const targetCheckbox = page
        .locator(".card label")
        .filter({ hasText: projOutDir })
        .locator('input[type="checkbox"]');
      await targetCheckbox.check();
      await page.getByRole("button", { name: "确认并开始" }).click();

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

      await page
        .locator("article.incoming .message-body")
        .filter({ hasText: "请补充验收备注原文" })
        .waitFor();
      const verbatimReply =
        "  第一行保留前导空格\n    if (offline === true) {\n      return '17/20 — 达标!';\n    }\n末尾标点？！  ";
      const composerInput = page.getByLabel("工作要求");
      await composerInput.fill(verbatimReply);
      await page.getByRole("button", { name: "发送" }).click();

      // Wait for Step 2 completion & Acceptance card ("核对交付证据")
      await page.getByText("核对交付证据").waitFor();
      const wAccept = (await snap(page)).works.find((w) => w.goal === goalText);
      // Verify verbatim reply was recorded byte-for-byte in outgoing message AND received byte-for-byte by stub!
      const userOutgoing = wAccept.messages.findLast((m) => m.by === "你");
      assert.equal(userOutgoing.text, verbatimReply);
      assert.equal(
        await page.locator("article.user .message-body").last().textContent(),
        verbatimReply,
      );
      assert.ok(
        wAccept.results[0].text.includes(`<<${verbatimReply}>>`),
        "Agent did not receive exact verbatim multiline/indented string",
      );

      // Verify original target directory on disk is STILL completely untouched before writeback approval!
      assert.equal(existsSync(join(projOutDir, "result.md")), false);

      // Test 2 rounds of revision ("要求修订") and verify ISS-05 (no "未达标" / failed terminal action after 2 revisions)
      const revBox = page.getByPlaceholder("未通过的条件与修改要求");
      await revBox.fill("第一轮修订：补充漏查样本说明");
      await page.getByRole("button", { name: "要求修订" }).click();
      await untilVerified(
        page,
        async (id) => {
          const w = (await globalThis.patrick.snapshot()).works.find(
            (x) => x.id === id,
          );
          return (
            w.phase === "accept" && w.status === "waiting" && w.revisions === 1
          );
        },
        wAccept.id,
      );

      await revBox.fill("第二轮修订：核对断网复测结果");
      await page.getByRole("button", { name: "要求修订" }).click();
      await untilVerified(
        page,
        async (id) => {
          const w = (await globalThis.patrick.snapshot()).works.find(
            (x) => x.id === id,
          );
          return (
            w.phase === "accept" && w.status === "waiting" && w.revisions === 2
          );
        },
        wAccept.id,
      );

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
      assert.equal(
        existsSync(join(projOutDir, "result.md")),
        false,
        "Must not write back before deliver consent",
      );

      // Auto-accept window.confirm and click "授权写回" (deliver)
      page.once("dialog", (d) => d.accept());
      await page.getByRole("button", { name: "授权写回" }).click();
      await page.getByText("已写回原件").waitFor();

      const writtenContent = readFileSync(
        join(projOutDir, "result.md"),
        "utf8",
      );
      assert.match(writtenContent, /SPEC_V1_OFFLINE_ONLY/);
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
      // The visible suggestion disqualifies this example as an independent label. Answer the
      // report.language question to test if holdout samples are ever recorded for Standard evaluation!
      writeFileSync(
        controlFile,
        JSON.stringify({
          mode: "normal",
          usedPrimary: 25,
          usedSecondary: 10,
          askSecondQuestion: false,
        }),
        "utf8",
      );
      const roDraft = await call(page, "draft", {
        id: randomUUID(),
        projectId: projectAlpha.id,
        text: "独立留出样本只读调研",
      });
      const prev = await call(page, "preview", {
        id: roDraft.id,
        manual: "Codex",
        exclude: (await snap(page, false)).items
          .filter((i) => i.kind === "memory")
          .map((i) => i.id),
      });
      assert.deepEqual(
        prev.context.map((i) => i.id),
        [(await snap(page, false)).items.find((x) => x.kind === "standard").id],
      );
      await call(page, "submit", {
        id: roDraft.id,
        manual: "Codex",
        exclude: (await snap(page, false)).items
          .filter((i) => i.kind === "memory")
          .map((i) => i.id),
        digest: prev.digest,
      });
      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
            ?.phase === "confirm",
        roDraft.id,
      );
      const wConfirm = (await snap(page)).works.find(
        (w) => w.id === roDraft.id,
      );
      // Confirm with targets: [] (read-only) so standard-bridge clean() is satisfied!
      assert.equal(
        wConfirm.status,
        "waiting",
        JSON.stringify(wConfirm).slice(-600),
      );
      await call(page, "confirm", {
        id: roDraft.id,
        rev: wConfirm.rev,
        targets: [],
      });

      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
            ?.phase === "reply",
        roDraft.id,
      );
      const wWaiting = (await snap(page)).works.find(
        (w) => w.id === roDraft.id,
      );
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
      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
            ?.phase === "accept",
        roDraft.id,
      );
      const wToAccept = (await snap(page)).works.find(
        (w) => w.id === roDraft.id,
      );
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
      await call(page, "preferences", {
        ...(await snap(page, false)).settings,
        judgmentMode: priorMode,
      });
    },
  );

  async function beginSynthetic(goal, writable = false) {
    await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
    await page.getByLabel("工作要求").fill(goal);
    await page.getByRole("button", { name: "核对首条" }).click();
    await page.getByRole("heading", { name: "首条消息预览" }).waitFor();
    await page.getByRole("button", { name: "发送" }).click();
    if (writable)
      await page
        .locator(".card label")
        .filter({ hasText: projOutDir })
        .locator("input")
        .check();
    await page.getByRole("button", { name: "确认并开始" }).click();
  }

  await check(
    "completed draft is corrected automatically despite a failed optional evaluation",
    async () => {
      await beginSynthetic(language.goal);
      await page.getByText("核对交付证据").waitFor();
      const updated = (await snap(page)).works.find(
        (w) => w.goal === language.goal,
      );
      assert.equal(updated.decisions[0].channel, "auto");
      assert.equal(updated.decisions[0].fromResult, true);
      assert.ok(updated.decisions[0].standards.length);
      const draft = page
        .locator("article.incoming .message-body")
        .filter({ hasText: "Weekly report." });
      assert.doesNotMatch(await draft.innerText(), /"status"|"result"/);
      assert.ok(updated.results[0].text.includes(language.answer));
    },
  );

  const bg = (loc) =>
    loc.evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);
  const userBlue = "rgb(27, 65, 109)";
  await check(
    "three researched approaches, two actionable choices and only the selected instruction in continuation",
    async () => {
      await beginSynthetic(retrieval.goal);
      const card = page.locator("article.card");
      await page
        .locator("article.incoming .message-body")
        .filter({ hasText: retrieval.issue.question })
        .waitFor();
      await card.getByRole("button", { name: "选择双索引" }).waitFor();
      assert.equal(await card.locator(".choices button").count(), 2);
      assert.equal(await bg(card), "rgb(32, 45, 36)");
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
      const asked = page
        .locator("article.incoming")
        .filter({ hasText: retrieval.issue.question });
      await asked.hover();
      await asked.getByRole("button", { name: "查看原文" }).click();
      const original = page.getByRole("dialog", { name: "原始消息" });
      await original.getByText("为什么未自动代答").click({ timeout: 3500 });
      assert.match(await original.innerText(), /标准|适用项/);
      await original.getByRole("button", { name: "返回正文" }).click();
      await card.locator(".research-details summary").click();
      const text = await card.innerText();
      assert.match(text, /纯向量.*未满足约束/);
      for (const r of retrieval.review.candidates) {
        assert.ok(text.includes(r.quote));
        if (!r.feasible) continue;
        const item = await card
          .locator(".choices > div")
          .filter({ hasText: r.title })
          .innerText();
        assert.ok(item.includes("优点") && item.includes(r.pros[0]));
        assert.ok(item.includes("缺点") && item.includes(r.cons[0]));
      }
      await card.getByRole("button", { name: "选择双索引" }).click();
      await page.getByText("核对交付证据").waitFor();
      const w = (await snap(page)).works.find((x) => x.goal === retrieval.goal);
      assert.equal(w.decisions.length, 1);
      assert.equal(w.decisions[0].research.candidates.length, 3);
      assert.ok(
        w.results[0].text.includes(retrieval.review.candidates[1].instruction),
      );
      assert.equal(
        w.results[0].text.includes(retrieval.review.candidates[2].instruction),
        false,
      );
    },
  );

  await check(
    "blind choices → adopted Markdown standard → real automatic continuation in the packaged app",
    async () => {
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
      const x = await item(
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
      await page.getByText("核对交付证据").waitFor();
      const direct = (await snap(page)).works.find(
        (w) => w.goal === directGoal,
      );
      assert.equal(direct.decisions[0].channel, "auto");
      assert.equal(direct.decisions[0].answer, "25 行");
      assert.equal(direct.decisions[0].standards[0].id, x.id);
      assert.deepEqual(direct.targets, [projOutDir]);
      assert.equal(
        readFileSync(join(direct.copy.cwd, "out", "page-size.md"), "utf8"),
        "25 行",
      );
      assert.equal(existsSync(join(projOutDir, "page-size.md")), false);
      assert.equal(direct.writeback, undefined);
      const last = page.locator("article.incoming").last();
      const first = page.locator(".chat-scroll article.chat-message").first();
      const auto = page.locator(".chat-scroll article.automatic");
      const clear = "rgba(0, 0, 0, 0)";
      assert.equal(
        await first.locator(".message-body").textContent(),
        directGoal,
      );
      assert.equal(await auto.locator(".message-body").textContent(), "25 行");
      assert.equal(
        await page.locator(".chat-scroll .outgoing.card").count(),
        0,
      );
      assert.equal(await page.locator(".chat-scroll .chat-message").count(), 5);
      assert.equal(await bg(first.locator(".message-body")), userBlue);
      assert.equal(await bg(last.locator(".message-body")), clear);
      assert.equal(await bg(auto.locator(".message-body")), "rgb(36, 51, 38)");
      assert.notEqual(await bg(page.locator(".chat-scroll")), clear);
      if (process.env.PATRICK_SCREEN)
        await page.screenshot({
          path: join(process.env.PATRICK_SCREEN, "dialogue.png"),
        });
      await page.mouse.move(3, 3);
      const rail = last.locator(".message-tools");
      await rail.waitFor({ state: "hidden" });
      assert.equal(
        await last.locator(".message-code button").isVisible(),
        false,
      );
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
      await rail.waitFor({ state: "hidden" });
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
      const copy = async (name, expected) => {
        await last.getByRole("button", { name, exact: true }).click();
        assert.equal(await page.evaluate(() => globalThis.copied), expected);
      };
      await copy("复制代码", "const size = 25;");
      await copy("复制正文", direct.results[0].text);
      await last.getByRole("button", { name: "查看原文" }).click();
      assert.equal(
        await last.locator(".raw-message").textContent(),
        direct.messages.at(-1).text,
      );
      await copy("复制原文", direct.messages.at(-1).text);
      await page.evaluate(() => {
        delete navigator.clipboard;
        delete globalThis.copied;
      });
      await last.getByRole("button", { name: "返回正文" }).click();
      await last.locator(".message-prose").waitFor();
      await page.mouse.move(3, 3);
      await rail.waitFor({ state: "hidden" });
      await settings("blind");
      const byGoal = async (goal) =>
        (await snap(page, false)).works.find((w) => w.goal === goal);
      for (const subject of ["商品", "账本", "发票", "客户", "库存"]) {
        const goal = "合成分页 · " + subject;
        await beginSynthetic(goal);
        const box = page.getByLabel("未参考建议，由我独立作答");
        await box.waitFor();
        const pending = await byGoal(goal);
        assert.equal(pending.advice.mode, "ask");
        assert.equal(pending.forecast, undefined);
        assert.equal(pending.question.review, undefined);
        await page.getByPlaceholder(/直接回复 Codex/).fill("25 行");
        await box.check();
        await page.getByRole("button", { name: "发送", exact: true }).click();
        const manual = page
          .locator(".chat-scroll article.user .message-body")
          .last();
        await page.getByRole("button", { name: "确认验收" }).waitFor();
        assert.equal(await manual.innerText(), "25 行");
        assert.equal(await bg(manual), userBlue);
        await page.getByRole("button", { name: "确认验收" }).click();
        await untilVerified(
          page,
          async (id) =>
            (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
              ?.status === "done",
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
      await page.getByText("核对交付证据").waitFor();
      const final = await byGoal(goal);
      assert.equal(final.decisions[0].channel, "auto");
      assert.equal(final.decisions[0].answer, "25 行");
      assert.ok(final.results[0].text.includes("25 行"));
      await page.locator("article.automatic").hover();
      await page
        .getByText(/PAtrick 已代答/)
        .first()
        .waitFor();
      await item(adopted, "disable");
    },
  );
  await check(
    "unauthorized out-of-target write by agent is blocked by copy isolation",
    async () => {
      const unauthDraft = await call(page, "draft", {
        id: randomUUID(),
        projectId: projectAlpha.id,
        text: "触发越权写入测试",
      });
      const prev = await call(page, "preview", {
        id: unauthDraft.id,
        manual: "Codex",
        exclude: [],
      });
      await call(page, "submit", {
        id: unauthDraft.id,
        manual: "Codex",
        exclude: [],
        digest: prev.digest,
      });
      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
            ?.phase === "confirm",
        unauthDraft.id,
      );
      const wConfirm = (await snap(page)).works.find(
        (w) => w.id === unauthDraft.id,
      );
      // Only authorize projOutDir, NOT projAlphaDir (src)!
      await call(page, "confirm", {
        id: unauthDraft.id,
        rev: wConfirm.rev,
        targets: [projOutDir],
      });
      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((w) => w.id === id)
            ?.status === "paused",
        unauthDraft.id,
      );
      const paused = (await snap(page)).works.find(
        (w) => w.id === unauthDraft.id,
      );
      assert.match(paused.warning, /隔离|边界/);
      assert.equal(
        readFileSync(join(projAlphaDir, "spec.txt"), "utf8"),
        "SPEC_V1_OFFLINE_ONLY\n",
      );
    },
  );

  await check(
    "composer uses selected model, shows reported usage, interrupts only the current turn and retains edits",
    async () => {
      const by = (name) => page.getByRole("button", { name, exact: true });
      const editor = page.getByLabel("工作要求", { exact: true });
      await page.getByTitle("在 检索工作台 新建工作", { exact: true }).click();
      await editor.fill("核对计划模型和上下文用量");
      await by("权限设置").click();
      await by("只读").click();
      await page.getByRole("button", { name: /^模型选择/ }).click();
      await by("Codex · gpt-synthetic-fast").click();
      await by("核对首条").click();
      await by("发送").click();
      await by("确认并开始").waitFor();
      assert.ok(
        await page
          .locator(".chat-scroll input[type=checkbox]")
          .first()
          .isDisabled(),
      );
      await by("上下文用量 · 32%").click();
      assert.match(await page.locator(".dock-pop").innerText(), /640/);
      await page.keyboard.press("Escape");
      const selected = (await snap(page)).works.find(
        (x) => x.goal === "核对计划模型和上下文用量",
      );
      assert.equal(selected.requested, "gpt-synthetic-fast");
      assert.equal(selected.permission, "readOnly");

      writeFileSync(
        controlFile,
        JSON.stringify({
          mode: "normal",
          liveComposer: true,
          hangTurnMs: 9000,
        }),
      );
      await page.getByTitle("无项目对话", { exact: true }).click();
      await editor.fill("测试中断后补充");
      await by("核对首条").click();
      const bounds = async (name) => {
        const b = await by(name).boundingBox();
        return [b.x, b.y, b.width, b.height];
      };
      const initial = await bounds("发送");
      await by("发送").click();
      await by("停止本轮").waitFor();
      assert.deepEqual(await bounds("停止本轮"), initial);
      const stream = page.locator(".streaming");
      await stream.getByText("正在整理对话示例", { exact: true }).waitFor();
      assert.ok(!(await stream.innerText()).includes('"plan":'));
      await editor.fill("保留本轮未发补充");
      if (process.env.PATRICK_SCREEN)
        await page.screenshot({
          path: join(process.env.PATRICK_SCREEN, "running.png"),
        });
      await by("停止本轮").click();
      await by("发送").waitFor();
      assert.deepEqual(await bounds("发送"), initial);
      await by("已核对，重新拟稿").waitFor();
      assert.equal(await editor.inputValue(), "保留本轮未发补充");
      await stream.waitFor({ state: "detached" });
      page.once("dialog", (d) => d.accept());
      await by("已核对，重新拟稿").click();
      await by("核对首条").waitFor();
      assert.equal(
        await editor.inputValue(),
        "测试中断后补充\n\n保留本轮未发补充",
      );
      assert.equal(
        (await snap(page)).works.find((x) =>
          x.goal.startsWith("测试中断后补充"),
        ).status,
        "draft",
      );
    },
  );
  await check(
    "pause in flight prevents a blind resend and offers a new draft after review",
    async () => {
      // Slow down stub turn so we can pause while in-flight, and leave a second work in-flight across cold restart
      writeFileSync(
        controlFile,
        JSON.stringify({
          mode: "normal",
          usedPrimary: 25,
          usedSecondary: 10,
          hangTurnMs: 4000,
        }),
        "utf8",
      );

      const pauseDraft = await call(page, "draft", {
        id: randomUUID(),
        projectId: null,
        text: "运行中点击暂停死锁测试",
      });
      const prev1 = await call(page, "preview", {
        id: pauseDraft.id,
        manual: "Codex",
        exclude: [],
      });
      await call(page, "submit", {
        id: pauseDraft.id,
        manual: "Codex",
        exclude: [],
        digest: prev1.digest,
      });
      // Work is now active (phase: "plan") while stub waits 4s. Click "暂停" in UI!
      await page
        .locator("nav .work")
        .filter({ hasText: "运行中点击暂停死锁测试" })
        .click();
      await page.getByLabel("工作操作").click();
      await page.getByRole("button", { name: "暂停", exact: true }).click();

      await untilVerified(
        page,
        async (id) =>
          (await globalThis.patrick.snapshot()).works.find((x) => x.id === id)
            ?.status === "paused",
        pauseDraft.id,
      );
      const pausedWork = (await snap(page)).works.find(
        (w) => w.id === pauseDraft.id,
      );
      assert.equal(pausedWork.status, "paused");
      assert.equal(pausedWork.uncertain, true);

      const resumeBtnDisabled = await page
        .getByRole("button", { name: "继续" })
        .isDisabled();
      await assert.rejects(
        call(page, "control", { id: pauseDraft.id, action: "resume" }),
        /执行状态未知，不自动重发/,
      );
      assert.ok(resumeBtnDisabled);
      assert.equal(
        await page.getByRole("button", { name: /已核对，重新拟稿/ }).count(),
        1,
      );
      assert.deepEqual(
        pageErrors,
        [],
        `Renderer emitted unexpected errors: ${pageErrors}`,
      );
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
