// G1, fully offline. Run from desktop/v3 with PATRICK_SCREEN=/absolute/path.
// Only the renderer and preload are production builds. A disposable Electron
// host drives deterministic agent events and substitutes for TCC and the picker.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { _electron } from "playwright";

const root = resolve(import.meta.dirname, "..");
const evidence =
  process.env.PATRICK_SCREEN || (await mkdtemp(join(tmpdir(), "patrick-g1-")));
assert.ok(isAbsolute(evidence));
await mkdir(evidence, { recursive: true });
const electronDir = join(root, "node_modules", "electron");
const executablePath = join(
  electronDir,
  "dist",
  readFileSync(join(electronDir, "path.txt"), "utf8").trim(),
);
assert.ok(existsSync(executablePath), "Install cached Electron first");
const profile = await mkdtemp(join(evidence, "profile-"));
const dist = join(profile, "dist");
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==";

// This function runs in a separate Electron main process with its own HOME.
// No agent executable, external history, system audio, clipboard or real work.
async function host(assets, files, fixture) {
  const require = process.getBuiltinModule("node:module").createRequire(files);
  const { app, BrowserWindow, ipcMain, session } = require("electron");
  const { join } = require("node:path");
  const { pickAttachments, checkedAttachments, saveWithAttachments } =
    await import(assets);
  app.setPath("userData", process.env.HOME);
  await app.whenReady();
  const blocked = [];
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (e, done) => {
      blocked.push(e.url);
      done({ cancel: true });
    },
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) =>
    done(false),
  );
  globalThis.fetch = async () => {
    throw Error("Offline G1 host");
  };
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 1280,
    height: 820,
    webPreferences: {
      preload: join(files, "dist", "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const { data } = fixture;
  let work = data.works[0],
    picks = [],
    recording;
  const calls = [];
  const ctx = {
    pick: async () => picks.splice(0).map((name) => join(files, name)),
  };
  function patch(next) {
    Object.assign(work, next);
    work.rev++;
    data.seq++;
    win.webContents.send("change", {});
  }
  const f = (globalThis.g1 = {
    win,
    blocked,
    calls,
    patch,
    work,
    setPicks(names) {
      picks = names;
    },
    deny: false,
    async reference() {
      picks = ["示例.png"];
      return (
        await pickAttachments(ctx, { ...f.lastScope, action: "pick" })
      )[0];
    },
    flow(delta, offset = 0) {
      win.webContents.send("change", {
        flow: {
          id: work.id,
          agent: work.agent,
          rev: work.rev,
          offset,
          delta,
          stream: 1,
        },
      });
    },
  });
  ipcMain.handle("patrick", async (e, method, d) => {
    if (
      e.sender !== win.webContents ||
      e.senderFrame !== win.webContents.mainFrame
    )
      throw Error("Untrusted frame");
    if (method === "snapshot") return data;
    if (method === "probe") return data.quota;
    if (method === "attachments") {
      if (d.action === "pick")
        f.lastScope = {
          workId: d.workId,
          draftId: d.draftId,
          draftRev: d.draftRev,
        };
      return pickAttachments(ctx, d);
    }
    if (method === "dictate") {
      if (d.action === "start") {
        if (f.deny) throw Error("合成麦克风拒绝");
        return new Promise((resolve) => {
          recording = { resolve, id: d.recordingId };
        });
      }
      if (recording?.id !== d.recordingId) throw Error("Stale dictation");
      recording.resolve(d.action === "finish" ? "听写片段" : "");
      recording = null;
      return;
    }
    calls.push({ method, ...d });
    if (method === "questionGrant")
      return patch({ request: { ...work.request, grants: [] } });
    if (method === "markComplete")
      return patch({ status: "done", phase: "done" });
    if (method === "reply" || d.action === "answer") {
      const q = work.request ?? work.question;
      if (
        !q ||
        d.questionId !== q.id ||
        d.revision !== q.revision ||
        d.generation !== work.generation
      )
        throw Error("陈旧答复");
      return patch({ request: null, question: null, phase: "chat" });
    }
    if (method !== "chat") throw Error("Unexpected IPC " + method);
    switch (d.action) {
      case "send":
      case "steer": {
        if (f.reject) {
          f.reject = false;
          throw Error("合成发送失败");
        }
        const attachments = checkedAttachments(ctx, d.attachments, {
          workId: work.id,
          draftId: d.draftId,
          draftRev: d.draftRev,
          capabilities: data.quota[d.manual].capabilities,
        });
        const line = {
          id: d.requestId,
          by: "你",
          to: d.manual,
          text: d.text,
          attachments,
          requestedConfig: d.requestedConfig,
          native: true,
        };
        const queued = work.status === "active" && d.action === "send";
        await saveWithAttachments(ctx, attachments, async () =>
          patch(
            queued
              ? { queue: [...work.queue, line] }
              : {
                  messages: [...work.messages, line],
                  status: "active",
                  dispatch: "accepted",
                  agent: d.manual,
                  model: d.model,
                },
          ),
        );
        return { generation: work.generation, queued };
      }
      case "edit":
        return patch({
          queue: work.queue.map((m) =>
            m.id === d.queueId ? { ...m, text: d.text } : m,
          ),
        });
      case "remove":
        return patch({ queue: work.queue.filter((m) => m.id !== d.queueId) });
      case "sendNow":
        return patch({ queue: [], generation: work.generation + 1 });
      case "stop":
        return patch({ stopping: true });
      default:
        throw Error("Unexpected command " + d.action);
    }
  });
  await win.loadFile(join(files, "dist", "index.html"));
}

const capabilities = {
  images: true,
  steer: true,
  permissions: [
    "confirm",
    "readOnly",
    { id: "fullAccess", expandsRoots: true },
  ],
};
const work = {
  id: "atlas",
  rev: 1,
  projectId: "atlas-docs",
  native: true,
  nativeVersion: 2,
  agent: "Codex",
  model: "GPT-6.3 Astra",
  effort: "medium",
  status: "active",
  phase: "chat",
  dispatch: "accepted",
  generation: 7,
  permission: "confirm",
  roots: ["/demo/atlas-docs"],
  branch: "main",
  usage: {
    used: 13500,
    limit: 30000,
    estimated: true,
    source: "合成窗口",
    breakdown: { 会话: 12000, 工具: 1500 },
  },
  capabilities,
  queue: [],
  goal: "发布说明与更新日志",
  messages: [
    {
      id: "u",
      by: "你",
      to: "Codex",
      native: true,
      text: "帮我把这次更新整理成两份发布说明，内部和官网各一份。",
    },
    {
      id: "a",
      by: "Codex",
      to: "你",
      native: true,
      text: "我核对了本周的改动。对外只需介绍两项变化，内部还需要补齐升级步骤。\n\n内部文档和官网分别用什么语言？",
    },
    {
      id: "p",
      by: "PAtrick",
      to: "Codex",
      native: true,
      automatic: true,
      text: "内部用简体中文，官网用英文。",
    },
    {
      id: "b",
      by: "Codex",
      to: "你",
      native: true,
      text: "官网要怎么呈现升级步骤？",
    },
  ],
};
const data = {
  seq: 1,
  caps: { platform: "darwin" },
  settings: { rev: 1, onboarded: true, agents: ["Codex", "Antigravity"] },
  projects: [{ id: "atlas-docs", name: "Atlas", roots: work.roots }],
  works: [work],
  historyBatches: [{ state: "running" }],
  quota: {
    Codex: {
      available: true,
      model: work.model,
      models: [
        {
          id: work.model,
          efforts: ["low", "medium", "high"],
          defaultEffort: "medium",
        },
        "GPT-6.2 Sol",
        "GPT-6.2 Astra",
      ],
      at: Date.now(),
      capabilities,
    },
    Antigravity: {
      available: true,
      at: Date.now(),
      model: "Carbon",
      models: [
        {
          id: "Carbon",
          efforts: ["low", "medium", "high"],
          defaultEffort: "medium",
          speeds: ["default", "fast"],
        },
        "Ion",
      ],
      capabilities: { embeddedContext: true, images: true },
    },
  },
};
const question = {
  id: "q1",
  title: "官网要怎么呈现升级步骤？",
  revision: 3,
  kind: "question",
  allowText: true,
  returnMode: "rpc",
  options: [
    {
      id: "steps",
      label: "在说明中列出三步",
      pros: ["读者无需切换页面"],
      cons: ["正文稍长"],
    },
    {
      id: "link",
      label: "单独链接升级指南",
      pros: ["正文简洁，便于更新"],
      cons: ["多一次跳转"],
    },
  ],
  recommendation: "优先 A，读者无需跳转",
};
const report = {
  scope:
    "Bundled production renderer and preload, isolated synthetic IPC, local attachment validation",
  synthetic: true,
  screenshots: [],
  checks: [],
  errors: [],
  focus: [],
};
let app, page;
const control = (name) => page.locator('[data-key="' + name + '"]');
const btn = (name) => page.getByRole("button", { name, exact: true });
const hostCall = (fn, arg) => app.evaluate(fn, arg);
const tick = () =>
  page.evaluate(
    () =>
      new Promise((done) =>
        globalThis.requestAnimationFrame(() =>
          globalThis.requestAnimationFrame(() => done()),
        ),
      ),
  );
const patch = async (delta) => {
  await hostCall((_, p) => globalThis.g1.patch(p), delta);
  await tick();
};
const calls = () => hostCall(() => globalThis.g1.calls);
const pick = (names) => hostCall((_, n) => globalThis.g1.setPicks(n), names);
const escape = () => page.keyboard.press("Escape");
const width = async (n) => {
  await hostCall((_, n) => globalThis.g1.win.setContentSize(n, 820), n);
  await page.waitForFunction((n) => globalThis.innerWidth === n, n);
  await tick();
};
async function check(name, run) {
  const focusStart = await page.evaluate(() => globalThis.focusLog.length);
  try {
    await run();
    report.checks.push({ name, focusStart, pass: true });
    console.log("PASS", name);
  } catch (e) {
    const screenshot = "failure-" + (report.checks.length + 1) + ".png";
    report.checks.push({
      name,
      focusStart,
      pass: false,
      error: e.message,
      stack: e.stack,
      screenshot,
    });
    console.error("FAIL", name, e.message.slice(0, 520));
    await page.screenshot({ path: join(evidence, screenshot) }).catch(() => {});
    await page.mouse.move(3, 3);
    if (await page.locator(".dock-pop").count()) await escape();
  }
}
async function shot(label) {
  await tick();
  const geometry = await page.evaluate(() => {
    const doc = globalThis.document;
    const rect = (el) => {
      const { left, top, right, bottom, width, height } =
        el.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const dockHidden = !!doc.querySelector('.composer[data-dock-hidden="true"]');
    const controls = dockHidden
      ? []
      : [
          ...doc.querySelectorAll(".dock-row [data-key]:not([data-folded])"),
        ].map((el) => {
          const box = rect(el);
          return {
            key: el.dataset.key,
            box,
            hittable: el.contains(
              doc.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              ),
            ),
          };
        });
    const panel = doc.querySelector(".dock-pop");
    return {
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
      scrollWidth: doc.documentElement.scrollWidth,
      dockHidden,
      controls,
      editor: rect(doc.querySelector(".composer textarea")),
      panel: panel ? rect(panel) : null,
      mode: globalThis.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light",
    };
  });
  const name = geometry.width + "-" + geometry.mode + "-" + label + ".png";
  await page.screenshot({
    path: join(evidence, name),
    scale: "css",
    animations: "disabled",
  });
  const { panel, editor } = geometry;
  const editorOverlap =
    panel && panel.right > editor.left && panel.left < editor.right
      ? Math.max(
          0,
          Math.min(panel.bottom, editor.bottom) -
            Math.max(panel.top, editor.top),
        )
      : 0;
  report.screenshots.push({ name, ...geometry, editorOverlap });
  assert.equal(geometry.scrollWidth, geometry.width, name);
  if (!geometry.dockHidden)
    for (const key of ["models", "primary"])
      assert.ok(
        geometry.controls.find((c) => c.key === key)?.hittable,
        name + " " + key,
      );
  for (const c of geometry.controls) {
    assert.ok(
      c.box.left >= 0 &&
        c.box.right <= geometry.width &&
        c.box.bottom <= geometry.height &&
        c.box.top >= 0,
      name + " " + c.key,
    );
    assert.ok(c.hittable, name + " obstructs " + c.key);
  }
  const p = geometry.panel;
  if (p)
    assert.ok(
      p.left >= 7.5 &&
        p.top >= 7.5 &&
        p.right <= geometry.width - 7.5 &&
        p.bottom <= geometry.height - 7.5,
      name + " panel " + JSON.stringify(p),
    );
}
async function main() {
  execFileSync(process.execPath, ["build.mjs", "--outdir", dist], {
    cwd: root,
    stdio: "inherit",
  });
  const script = join(profile, "g1.cjs");
  const args = [
    pathToFileURL(join(root, "attachments.mjs")).href,
    profile,
    { data },
  ];
  await writeFile(
    script,
    "(" +
      host.toString() +
      ")(..." +
      JSON.stringify(args) +
      ").catch(e=>{console.error(e);process.exit(1);});",
  );
  await writeFile(join(profile, "原稿.md"), "仅供测试的合成资料");
  await writeFile(join(profile, "超限.txt"), "a".repeat(32769));
  await writeFile(join(profile, "示例.png"), Buffer.from(pixel, "base64"));
  app = await _electron.launch({
    executablePath,
    timeout: 15000,
    args: [
      script,
      "--user-data-dir=" + profile,
      "--disable-background-networking",
      "--disable-component-update",
      "--use-mock-keychain",
      "--password-store=basic",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    env: {
      HOME: profile,
      USERPROFILE: profile,
      TMPDIR: profile,
      CFFIXED_USER_HOME: profile,
      XDG_CONFIG_HOME: profile,
      XDG_CACHE_HOME: profile,
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
    },
  });
  page = await app.firstWindow({ timeout: 10000 });
  page.setDefaultTimeout(3000);
  page.on("pageerror", (e) => {
    report.errors.push(e.message);
    console.error(e.message);
  });
  page.on("dialog", async (d) => {
    report.errors.push("Unexpected " + d.type());
    await d.dismiss();
  });
  report.version = await hostCall(({ app }) => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    isolated: app.getPath("userData") === process.env.HOME,
  }));
  assert.ok(report.version.isolated);
  await page.locator("nav .work").first().click();
  const field = page.locator(".composer textarea"),
    models = control("models"),
    send = control("primary");
  await field.waitFor();
  await field.evaluate((el) => {
    globalThis.originalEditor = el;
    globalThis.focusLog = [];
    globalThis.document.addEventListener("focusin", ({ target }) => {
      globalThis.focusLog.push({
        width: globalThis.innerWidth,
        tag: target.tagName,
        label:
          target.getAttribute("aria-label") ?? target.textContent.slice(0, 45),
        start: el.selectionStart,
        end: el.selectionEnd,
      });
    });
  });
  const input = "  发布说明 e\u0301 🌍\n第二行  ";
  const original = async () => {
    assert.equal(await field.inputValue(), input);
    assert.ok(await field.evaluate((el) => el === globalThis.originalEditor));
  };
  async function target(key, label) {
    const trigger = control(key);
    if (await trigger.isVisible()) return trigger;
    await control("more").click();
    return page.locator(".dock-pop.more button").filter({ hasText: label });
  }
  await field.fill(input);
  await field.evaluate((el) => el.setSelectionRange(2, 5));
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("wide");
  await models.click();
  await shot("models");
  await btn("Antigravity").click();
  await shot("browse");
  await escape();
  await check(
    "inspect three research options and close without submitting",
    async () => {
      const before = (await calls()).length;
      const research = {
        candidates: ["三步说明", "链接升级指南", "录制演示"].map(
          (title, i) => ({
            title,
            source: "合成指南",
            quote: ["无需跳转", "易于维护", "展示交互"][i],
            counterevidence: ["占用篇幅", "多一次跳转", "难以搜索"][i],
            unknown: "覆盖面未知",
          }),
        ),
        eliminated: [{ title: "录制演示", reason: "维护成本高" }],
      };
      await patch({ request: { ...question, research } });
      await btn("选择单独链接升级指南").waitFor();
      await shot("decision");
      const summary = page.locator(".research-details summary");
      await summary.press("Enter");
      await page.getByText("录制演示 · 维护成本高").waitFor();
      await shot("research");
      await summary.press("Space");
      assert.equal((await calls()).length, before);
    },
  );
  await patch({ request: null });
  for (const n of [720, 390, 320])
    for (const theme of ["dark", "light"]) {
      await check(
        n + " " + theme + " toolbar, focus, menus, decision",
        async () => {
          await width(n);
          await page.emulateMedia({ colorScheme: theme });
          await field.focus();
          await page.mouse.move(1, 1);
          await shot("draft");
          await field.evaluate((el) => el.setSelectionRange(2, 5));
          await models.press("ArrowUp");
          const search = page.getByRole("searchbox");
          await search.waitFor();
          assert.ok(
            await search.evaluate(
              (el) => el === globalThis.document.activeElement,
            ),
          );
          await shot("models");
          await btn("Antigravity").click();
          assert.equal(await page.locator(".next-choice").count(), 0);
          await search.fill("no matches");
          await btn("清空搜索").waitFor();
          await search.press("Escape");
          assert.equal(await search.inputValue(), "");
          await escape();
          assert.deepEqual(
            await field.evaluate((el) => [
              el === globalThis.document.activeElement,
              el.selectionStart,
              el.selectionEnd,
            ]),
            [true, 2, 5],
          );
          await (await target("access", "权限设置")).click();
          await btn("完全访问").waitFor();
          assert.equal(await btn("完全访问").isDisabled(), true);
          await shot("permission");
          await escape();
          await (await target("usage", "上下文用量")).click();
          await page.locator(".dock-pop.usage").waitFor();
          assert.match(
            await page.locator(".dock-pop.usage").innerText(),
            /估算/,
          );
          await shot("usage");
          await escape();
          const before = (await calls()).length;
          const activate = (el) =>
            theme === "light" ? el.click() : el.press("Enter");
          await pick(["示例.png"]);
          await activate(await target("attach", "添加附件"));
          await btn("示例.png").waitFor();
          await shot("attachment");
          await activate(btn("移除 示例.png"));
          await activate(await target("mic", "语音输入"));
          await btn("结束听写").waitFor();
          await shot("dictation-active");
          await activate(btn("取消听写"));
          assert.equal((await calls()).length, before);
          await patch({ request: question });
          await btn("选择单独链接升级指南").waitFor();
          await shot("decision");
          await patch({ request: null });
          await original();
        },
      );
      await patch({ request: null });
      if (await btn("取消听写").isVisible()) await btn("取消听写").click();
      if (await btn("移除 示例.png").isVisible())
        await btn("移除 示例.png").click();
    }
  await check(
    "expanded controls survive resize, keyboard More menu, Esc, Tab and reduced motion",
    async () => {
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await width(720);
      await models.click();
      await width(320);
      await page.getByRole("searchbox").waitFor();
      await shot("resized");
      await escape();
      await control("more").press("Enter");
      await page.locator(".dock-pop.more").waitFor();
      await shot("more");
      await escape();
      await control("more").focus();
      await page.keyboard.press("Tab");
      assert.ok(
        await models.evaluate((el) => el === globalThis.document.activeElement),
      );
      await original();
      assert.equal(
        await page
          .locator(".dock-primary")
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
        0,
      );
    },
  );
  await check(
    "narrow keyboard file picker, preview and removal, microphone pinned from More",
    async () => {
      const before = (await calls()).length;
      await field.focus();
      await pick(["示例.png"]);
      await (await target("attach", "添加附件")).press("Enter");
      await btn("示例.png").press("Space");
      await page.locator(".file-preview").waitFor();
      await shot("file-preview");
      await escape();
      await btn("移除 示例.png").press("Enter");
      await (await target("mic", "语音输入")).press("Enter");
      await btn("结束听写").waitFor();
      await shot("recording");
      await btn("取消听写").press("Enter");
      await original();
      assert.equal((await calls()).length, before);
    },
  );
  if (await btn("取消听写").isVisible()) await btn("取消听写").click();
  if (await btn("移除 示例.png").isVisible())
    await btn("移除 示例.png").click();
  await width(720);

  await page.emulateMedia({ colorScheme: "dark" });
  const ready = () =>
    page.locator('.dock-primary[aria-busy="false"]').waitFor();
  const waitText = (value) =>
    page.waitForFunction(
      (s) =>
        globalThis.document.querySelector(".composer textarea").value === s,
      value,
    );
  const cancelNext = async () => {
    if (await btn("取消切换").isVisible()) await btn("取消切换").click();
  };
  await check(
    "IME 229, composing, repeated Enter, literal Shift+Enter, autogrow and mid-buffer caret",
    async () => {
      const count = (await calls()).length;
      await field.fill("第一行");
      for (const flag of [
        { isComposing: true },
        { keyCode: 229 },
        { repeat: true },
      ])
        await field.dispatchEvent("keydown", {
          key: "Enter",
          code: "Enter",
          ...flag,
        });
      await field.press("Shift+Enter");
      await field.pressSequentially("next");
      assert.equal(await field.inputValue(), "第一行\nnext");
      assert.equal((await calls()).length, count);
      const long = Array.from({ length: 120 }, (_, i) => "line " + i).join(
        "\n",
      );
      await field.fill(long);
      await tick();
      const scroll = () =>
        field.evaluate((el) => ({
          diff: el.scrollHeight - el.scrollTop - el.clientHeight,
          height: el.clientHeight,
        }));
      assert.ok((await scroll()).diff < 2);
      assert.ok((await scroll()).height <= 450);
      await field.evaluate((el) => {
        el.setSelectionRange(3, 3);
        el.scrollTop = 0;
      });
      await field.pressSequentially("x");
      assert.ok((await scroll()).diff > 100);
      await shot("long");
      await field.fill(input);
      await original();
    },
  );
  await field.fill(input);
  await check(
    "permission change by arrow keys, cancel pending, clear search, choose on Enter",
    async () => {
      await control("access").press("Space");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      assert.match(await page.locator(".next-choice").innerText(), /只读/);
      await cancelNext();
      await models.click();
      await page.getByRole("searchbox").fill("carb");
      await page.getByRole("searchbox").press("Enter");
      assert.equal(await page.locator(".dock-pop").count(), 0);
      assert.match(
        await page.locator(".next-choice").innerText(),
        /Antigravity.*Carbon/,
      );
      await cancelNext();
      await original();
    },
  );
  await cancelNext();
  await check(
    "usage hover, pointer transfer, repeated clicks, escape, no placeholder for unknown",
    async () => {
      await field.focus();
      const ring = control("usage"),
        panel = page.locator(".dock-pop.usage");
      await ring.hover();
      await panel.waitFor();
      await panel.hover();
      await tick();
      assert.ok(await panel.isVisible());
      await ring.click();
      await ring.click();
      assert.ok(await panel.isVisible());
      assert.ok(
        await field.evaluate((el) => el === globalThis.document.activeElement),
      );
      await escape();
      await page.mouse.move(2, 2);
      await patch({ usage: null });
      assert.equal(await ring.count(), 0);
      await patch({ usage: work.usage });
    },
  );
  await check(
    "file multi-select, per-item rejection, retry, preview, unsupported target, remove, picker cancel",
    async () => {
      await pick(["原稿.md", "超限.txt"]);
      await control("attach").click();
      await btn("原稿.md").waitFor();
      assert.match(await page.locator(".chat-error").innerText(), /32 KiB/);
      assert.ok(await send.isDisabled());
      await shot("file-error");
      await btn("原稿.md").click();
      assert.match(
        await page.locator(".dock-pop pre").textContent(),
        /合成资料/,
      );
      await escape();
      await pick(["示例.png"]);
      await btn("重试 超限.txt").click();
      await btn("示例.png").click();
      await page.locator(".file-preview").waitFor();
      await shot("file-retry");
      await escape();
      assert.ok(await send.isDisabled(), "Codex must reject text files");
      await btn("移除 原稿.md").click();
      assert.equal(await send.isDisabled(), false);
      await btn("移除 示例.png").click();
      await control("attach").click();
      await tick();
      assert.equal(await page.locator(".dock-chip").count(), 0);
      await original();
    },
  );
  const clearFiles = async () => {
    const buttons = page.locator(".dock-chip button:last-child");
    for (let i = await buttons.count(); i > 0; i--)
      await buttons.first().click();
    if (await page.locator(".chat-error").isVisible())
      await page.locator(".chat-error").click();
  };
  await clearFiles();
  async function transfer(kind, name) {
    await field.evaluate(
      (el, { kind, name, raw }) => {
        const dt = new globalThis.DataTransfer();
        const bytes = Uint8Array.fromBase64(raw);
        dt.items.add(new globalThis.File([bytes], name, { type: "image/png" }));
        const event =
          kind === "drop"
            ? new globalThis.DragEvent("drop", {
                dataTransfer: dt,
                bubbles: true,
                cancelable: true,
              })
            : new globalThis.ClipboardEvent("paste", {
                clipboardData: dt,
                bubbles: true,
                cancelable: true,
              });
        el.dispatchEvent(event);
      },
      { kind, name, raw: pixel },
    );
    await btn(name).waitFor();
  }
  await check(
    "paste and drop share host validation, grant-bound image stays separate",
    async () => {
      await transfer("paste", "粘贴.png");
      await transfer("drop", "拖入.png");
      assert.equal(await page.locator(".dock-chip img").count(), 2);
      await shot("images");
      await clearFiles();
      await original();
    },
  );
  await clearFiles();
  await check(
    "scoped @ reference, slash command keyboard choice, mode selection and cancellation",
    async () => {
      const before = (await calls()).length;
      const ref = await hostCall(() => globalThis.g1.reference());
      assert.ok(ref.ref);
      await patch({
        capabilities: {
          ...capabilities,
          modes: ["plan", "goal"],
          commands: ["plan", "publish"],
          references: [ref, { name: "unauthorized.md" }],
        },
      });
      await field.fill("@");
      const choices = page.locator(".dock-pop.candidates button");
      await choices.first().waitFor();
      assert.equal(await choices.count(), 1);
      await field.press("Enter");
      await btn("示例.png").waitFor();
      await waitText("");
      await btn("移除 示例.png").click();
      await field.fill("/p");
      await choices.first().waitFor();
      await field.press("ArrowDown");
      await field.press("Enter");
      await waitText("/publish ");
      await field.fill(input);
      await control("mode").press("ArrowDown");
      await btn("goal").press("Enter");
      await btn("取消切换").waitFor();
      await cancelNext();
      await original();
      assert.equal((await calls()).length, before);
    },
  );
  await patch({ capabilities });
  await cancelNext();
  await clearFiles();
  await field.fill(input);
  await check(
    "browse without switching, mouse pick, effort and speed, queue keeps original target, answer goes back to old agent",
    async () => {
      await models.click();
      await btn("Antigravity").click();
      assert.equal(await page.locator(".next-choice").count(), 0);
      await page.locator('[data-model="Carbon"]').click();
      await page.locator(".model-param input").press("ArrowRight");
      await page.locator(".model-param select").selectOption("default");
      await shot("parameters");
      await escape();
      await btn("取消切换").waitFor();
      await pick(["原稿.md"]);
      await control("attach").click();
      await btn("原稿.md").waitFor();
      await shot("pending");
      await patch({ request: question });
      await btn("选择单独链接升级指南").waitFor();
      await waitText("");
      assert.equal(await page.locator(".dock-chip").count(), 0);
      await field.fill("  直接答复\n");
      await field.press("Enter");
      await btn("原稿.md").waitFor();
      await ready();
      const answer = (await calls()).at(-1);
      assert.equal(answer.action, "answer");
      assert.equal(answer.text, "  直接答复\n");
      assert.equal(answer.requestId, question.id);
      assert.equal(answer.revision, question.revision);
      assert.ok(
        !answer.attachments && !answer.manual && !answer.requestedConfig,
      );
      await original();
      assert.match(
        await page.locator(".next-choice").innerText(),
        /Antigravity.*Carbon.*high/,
      );
      await send.click();
      await page.locator(".queued-text").waitFor();
      const line = (await calls()).at(-1);
      assert.equal(line.requestedConfig.agent, "Antigravity");
      assert.equal(line.requestedConfig.effort, "high");
      assert.equal(line.text, input);
      assert.equal(line.attachments[0].text, "仅供测试的合成资料");
      assert.match(await models.innerText(), /Codex/);
      await field.fill(input);
    },
  );
  await patch({ request: null });
  await cancelNext();
  await clearFiles();
  await check(
    "edit and cancel queue item, save, remove and interrupt-and-send",
    async () => {
      await field.fill(input);
      await patch({
        queue: [
          {
            id: "q",
            text: "排队的原文",
            rev: 1,
            requestedConfig: { agent: "Codex", model: work.model },
          },
        ],
      });
      const edit = btn("编辑排队消息 1");
      await edit.click();
      const editor = page.getByLabel("编辑排队消息", { exact: true });
      await editor.fill("取消后应丢弃");
      await editor.press("Escape");
      await original();
      await edit.click();
      assert.equal(await editor.inputValue(), "排队的原文");
      await editor.fill("修改后的原文");
      await shot("queue-edit");
      await btn("保存").click();
      await page
        .locator(".queued-text")
        .filter({ hasText: "修改后的原文" })
        .waitFor();
      await btn("移除排队消息 1").click();
      await page.locator(".chat-queue").waitFor({ state: "detached" });
      await original();
      await patch({ queue: [{ id: "q2", text: "优先处理" }] });
      await btn("中断并发送").click();
      await ready();
      assert.equal((await calls()).at(-1).interrupt, true);
      await original();
    },
  );
  await patch({ queue: [], request: null });
  await check(
    "immediate selection after fill is honored by pointer-down dictation",
    async () => {
      const before = (await calls()).length;
      await field.fill(input);
      await field.evaluate((el) => el.setSelectionRange(2, 5));
      assert.deepEqual(
        await field.evaluate((el) => [el.selectionStart, el.selectionEnd]),
        [2, 5],
      );
      await control("mic").click();
      await btn("结束听写").waitFor();
      await shot("dictation");
      await btn("结束听写").click();
      await btn("语音输入").waitFor();
      assert.equal(
        await field.inputValue(),
        input.slice(0, 2) + "听写片段" + input.slice(5),
      );
      assert.equal((await calls()).length, before);
    },
  );
  await check("keyboard selection and tap dictation", async () => {
    await field.fill("第一部分第二部分");
    await field.press("Shift+ArrowLeft");
    await field.press("Shift+ArrowLeft");
    assert.deepEqual(
      await field.evaluate((el) => [el.selectionStart, el.selectionEnd]),
      [6, 8],
    );
    await tick();
    await control("mic").click();
    await btn("结束听写").click();
    await btn("语音输入").waitFor();
    assert.equal(await field.inputValue(), "第一部分第二听写片段");
  });
  await check(
    "press and hold dictation, cancel, denied, edited draft recovery",
    async () => {
      const before = (await calls()).length;
      await field.fill(input);
      await control("mic").click({ delay: 380 });
      await btn("语音输入").waitFor();
      assert.equal(await field.inputValue(), input + "听写片段");
      await field.fill(input);
      await control("mic").click();
      await btn("取消听写").click();
      await original();
      await control("mic").press("Enter");
      await btn("结束听写").waitFor();
      await field.fill("改过的草稿");
      await btn("结束听写").click();
      await btn("插入识别结果").waitFor();
      assert.equal(await field.inputValue(), "改过的草稿");
      await btn("插入识别结果").click();
      await waitText("改过的草稿听写片段");
      await field.fill(input);
      await hostCall(() => {
        globalThis.g1.deny = true;
      });
      await control("mic").click();
      await page
        .locator(".chat-error")
        .filter({ hasText: "合成麦克风拒绝" })
        .click();
      await original();
      assert.equal((await calls()).length, before);
    },
  );
  await hostCall(() => {
    globalThis.g1.deny = false;
  });
  if (await btn("取消听写").isVisible()) await btn("取消听写").click();
  await field.fill(input);
  await check(
    "steer vs queue keyboard shortcut, stop stays locked until terminal receipt",
    async () => {
      await field.press("Control+Enter");
      await waitText("");
      assert.equal((await calls()).at(-1).action, "steer");
      await btn("停止本轮").click();
      await btn("正在停止").waitFor();
      await field.press("Enter");
      assert.equal(
        (await calls()).filter((c) => c.action === "stop").length,
        1,
      );
      await shot("stopping");
      await patch({ stopping: false, status: "waiting", dispatch: "settled" });
      await btn("发送").waitFor();
      assert.ok(await send.isDisabled());
    },
  );
  await patch({
    stopping: false,
    status: "waiting",
    dispatch: "settled",
    request: null,
  });
  await check(
    "rejected send preserves draft, unknown delivery blocks resends, retry double click only sends once",
    async () => {
      await field.fill(input);
      await hostCall(() => {
        globalThis.g1.reject = true;
      });
      await send.click();
      await page
        .locator(".chat-error")
        .filter({ hasText: "合成发送失败" })
        .click();
      await original();
      await patch({ status: "paused", uncertain: true, dispatch: "unknown" });
      const count = (await calls()).length;
      await field.press("Enter");
      assert.equal((await calls()).length, count);
      await shot("unknown");
      await patch({ status: "waiting", uncertain: false, dispatch: "settled" });
      await send.dblclick();
      await waitText("");
      assert.equal((await calls()).length, count + 1);
      assert.equal((await calls()).at(-1).text, input);
    },
  );

  await field.fill(input);
  await check(
    "native enum and tool approval cannot accept typed text, Escape cancels only the request",
    async () => {
      for (const kind of ["permission", "question"]) {
        const before = (await calls()).length;
        await patch({
          request: {
            ...question,
            id: kind,
            kind,
            allowText: false,
            title:
              kind === "permission"
                ? "写入合成目录 /demo/atlas-docs"
                : "选择输出格式",
            options: [
              { id: "once", label: "同意一次" },
              { id: "no", label: "拒绝" },
              { id: "skip", label: "跳过" },
            ],
          },
        });
        await btn(
          kind === "permission" ? "同意一次" : "选择同意一次",
        ).waitFor();
        await field.press("Enter");
        assert.equal((await calls()).length, before);
        assert.equal(await page.locator(".request-content button").count(), 3);
        await shot(kind === "permission" ? "approval" : "enum");
        if (kind === "permission") await btn("拒绝").click();
        else await field.press("Escape");
        await btn("取消请求").waitFor({ state: "detached" });
        const result = (await calls()).at(-1);
        assert.equal(result.action, "answer");
        if (kind === "permission") assert.equal(result.optionId, "no");
        else assert.ok(result.cancelled);
        await original();
      }
    },
  );
  await patch({ request: null });
  await check(
    "typed forms validate boolean, numeric bounds and multiple options; one final submission",
    async () => {
      const before = (await calls()).length;
      const fields = [
        {
          name: "copies",
          type: "integer",
          title: "份数",
          required: true,
          options: [],
          minimum: 1,
          maximum: 3,
        },
        {
          name: "english",
          type: "boolean",
          title: "英文版",
          required: true,
          options: [],
        },
        {
          name: "parts",
          type: "array",
          itemType: "string",
          title: "选择材料",
          minItems: 2,
          maxItems: 2,
          required: true,
          options: [
            { id: "a", label: "概况", value: "a" },
            { id: "b", label: "详情", value: "b" },
          ],
        },
      ];
      await patch({
        request: {
          ...question,
          id: "form",
          complex: true,
          fields,
          options: [],
          allowText: false,
        },
      });
      const finish = btn("提交全部回答");
      await page.getByLabel("份数").fill("4");
      await page.getByLabel("英文版").selectOption("false");
      await page.getByLabel("概况").check();
      await page.getByLabel("详情").check();
      assert.ok(await finish.isDisabled());
      await page.getByLabel("份数").fill("2");
      await shot("form");
      await finish.click();
      await finish.waitFor({ state: "detached" });
      const received = await calls();
      assert.equal(received.length, before + 1);
      assert.deepEqual(received.at(-1).values, {
        copies: 2,
        english: false,
        parts: ["a", "b"],
      });
      await original();
    },
  );
  await patch({ request: null });
  await check(
    "grant preview defaults to this question and refusal leaves manual answer available",
    async () => {
      const grant = {
        purpose: "search",
        token: "demo",
        material: ["公开发布指南"],
        recipient: "Codex",
        accountRef: "demo",
        model: work.model,
        expiresAt: Date.now() + 60000,
        revokeAt: "本题",
      };
      await patch({ request: { ...question, grants: [grant] } });
      await page.locator(".question-grant summary").click();
      assert.ok(await btn("允许所选项").isDisabled());
      await page.locator(".question-grant input").first().check();
      await shot("grant");
      await btn("拒绝，直接回答").click();
      await page.locator(".question-grant").waitFor({ state: "detached" });
      const last = (await calls()).at(-1);
      assert.equal(last.method, "questionGrant");
      assert.equal(last.scope, "question");
      assert.equal(last.denied, true);
      await btn("选择单独链接升级指南").click();
      await ready();
      assert.equal((await calls()).at(-1).optionId, "link");
      await original();
    },
  );
  await patch({ request: null });
  await check("Tab to inline original and Enter to open it", async () => {
    const message = page.locator(".chat-message.incoming").first();
    await page.mouse.move(1, 1);
    await page.keyboard.press("Tab");
    await message.focus();
    const open = message.getByRole("button", { name: "查看原文" });
    await open.waitFor();
    await shot("message-focus");
    const isOpenFocused = () =>
      message.evaluate(
        (el) =>
          el.querySelector(".message-tools button[aria-expanded]") ===
          globalThis.document.activeElement,
      );
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      if (
        (await isOpenFocused()) ||
        !(await message.evaluate((el) =>
          el.contains(globalThis.document.activeElement),
        ))
      )
        break;
    }
    assert.ok(
      await isOpenFocused(),
      "Tab left this message before reaching 查看原文",
    );
    await page.keyboard.press("Enter");
    assert.equal(
      await message.locator(".raw-message").textContent(),
      work.messages[1].text,
    );
    await btn("返回正文").click();
    await page.locator(".message-source").waitFor({ state: "detached" });
    await page.mouse.move(1, 1);
    await message.locator(".message-tools").waitFor({ state: "hidden" });
    await original();
  });
  await check(
    "hover opens inline source and Escape closes it without interrupting",
    async () => {
      const before = (await calls()).length;
      const message = page.locator(".chat-message.incoming").first();
      // Check both keyboard listener orderings: immediately after opening and
      // after a render. Neither should forward Escape to the composer.
      for (const capture of [true, false, false]) {
        await message.hover();
        await message.getByRole("button", { name: "查看原文" }).click();
        await message.locator(".message-source:focus").waitFor();
        if (capture) await shot("inline-original");
        await escape();
        await message.locator(".message-source").waitFor({ state: "detached" });
        await tick();
        if ((await calls()).length !== before) break;
      }
      const extra = (await calls())
        .slice(before)
        .map((c) => c.method + "." + c.action);
      assert.deepEqual(
        extra,
        [],
        "Escape in message source must not interrupt the active turn",
      );
    },
  );
  await patch({ status: "active", stopping: false });
  await check(
    "stream preserves selection, jump returns to latest",
    async () => {
      const lines = Array.from({ length: 90 }, (_, i) => "合成内容 " + i).join(
        "\n",
      );
      await hostCall((_, text) => globalThis.g1.flow(text), lines);
      const streaming = page.locator(".streaming .message-plain");
      await streaming.waitFor();
      const region = page.locator(".chat-scroll");
      await region.evaluate((el) => {
        el.scrollTop = 45;
      });
      await btn("回到底部").waitFor();
      await streaming.evaluate((el) => {
        const selection = globalThis.getSelection();
        selection.setBaseAndExtent(el.firstChild, 0, el.firstChild, 4);
      });
      const anchor = await region.evaluate((el) => el.scrollTop);
      await hostCall(
        (_, offset) => globalThis.g1.flow("\n最后一行", offset),
        lines.length,
      );
      await tick();
      assert.equal(
        await page.evaluate(() => globalThis.getSelection().toString()),
        "合成内容",
      );
      assert.equal(await region.evaluate((el) => el.scrollTop), anchor);
      await page.evaluate(() => globalThis.getSelection().removeAllRanges());
      await btn("回到底部").click();
      await streaming.filter({ hasText: "最后一行" }).waitFor();
      await tick();
      assert.ok(
        await region.evaluate(
          (el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 4,
        ),
      );
      await original();
    },
  );
  await patch({
    status: "waiting",
    dispatch: "settled",
    request: null,
    question: null,
    messages: work.messages,
  });
  await check(
    "complete the current delivery with the exact work generation and message ID",
    async () => {
      await btn("标记完成").waitFor();
      await shot("delivery");
      await btn("标记完成").click();
      await field.waitFor({ state: "detached" });
      const last = (await calls()).at(-1);
      assert.equal(last.method, "markComplete");
      assert.equal(last.messageId, "b");
      assert.equal(
        last.generation,
        await hostCall(() => globalThis.g1.work.generation),
      );
    },
  );

  report.blocked = await hostCall(() => globalThis.g1.blocked);
  assert.deepEqual(report.blocked, []);
}
try {
  await main();
} catch (error) {
  report.errors.push(error.stack);
  console.error(error);
} finally {
  if (page)
    report.focus = await page
      .evaluate(() => globalThis.focusLog ?? [])
      .catch(() => []);
  report.checks.forEach((c, i) => {
    c.focusEnd = report.checks[i + 1]?.focusStart ?? report.focus.length;
  });
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
  await writeFile(
    join(evidence, "focus.json"),
    JSON.stringify(report.focus, null, 2),
  );
  await writeFile(
    join(evidence, "results.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    "G1",
    report.version,
    report.checks.filter((c) => c.pass).length + "/" + report.checks.length,
    "checks,",
    report.screenshots.length,
    "screenshots",
    evidence,
  );
  if (report.errors.length || report.checks.some((c) => !c.pass))
    process.exitCode = 1;
}
