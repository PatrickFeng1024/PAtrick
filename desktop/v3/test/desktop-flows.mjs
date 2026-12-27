// Run with node /path/to/test/desktop-flows.mjs from a built desktop/v3.
// The only UI stub is Electron's native directory chooser. No build, agent,
// history, real credentials, or preexisting application profile is needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const cwd = process.cwd();
const require = createRequire(join(cwd, "package.json"));
assert.equal(
  require("./package.json").name,
  "patrick-desktop",
  "Run from desktop/v3",
);
const { _electron } = require("playwright");
const binary = process.env.APP_BIN && realpathSync(process.env.APP_BIN);
const electron = binary || require("electron");
const appRoot = binary
  ? join(binary, "../../Resources/app.asar")
  : join(cwd, "dist");
const build = () => {
  const h = createHash("sha256");
  if (binary) return h.update(readFileSync(appRoot)).digest("hex").slice(0, 16);
  for (const name of [
    "main.mjs",
    "writer.mjs",
    "preload.cjs",
    "index.html",
    "ui.js",
    "ui.css",
    "patrick.png",
  ])
    h.update(readFileSync(join(cwd, "dist", name)));
  return h.digest("hex").slice(0, 16);
};
const revision = build();
console.log(
  "Build",
  revision,
  "Electron",
  require("electron/package.json").version,
  "Playwright",
  require("playwright/package.json").version,
);

const root = realpathSync(mkdtempSync(join(tmpdir(), "p3-")));
const folder = (...parts) => {
  const path = join(root, ...parts);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
};
let app, page;
const failures = [],
  errors = [];
let passes = 0;
function pass(label) {
  passes++;
  console.log("PASS", label);
}
// Independent failures must not prevent testing later permission boundaries.
async function check(label, fn) {
  try {
    await fn();
    pass(label);
  } catch (e) {
    failures.push(label);
    console.error("FAIL", label, e.message);
  }
}
const button = (name, container = page) =>
  container.getByRole("button", { name, exact: true });
const title = (name) => page.getByTitle(name, { exact: true });
const input = () => page.getByLabel("工作要求", { exact: true });
const policyInput = (name = "编排") =>
  page.getByRole("textbox", { name, exact: true });
const memoryLimit = () =>
  page.getByRole("spinbutton", { name: /记忆检索上限/ });
const directories = () => page.locator(".chat-dock .dock-directories");
const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
const invoke = (name, data) =>
  page.evaluate(
    ([method, payload]) => globalThis.patrick[method](payload),
    [name, data],
  );
const state = async () => {
  const { seq, error, settings, projects, works, quota } = await snapshot();
  assert.ok(!error, error);
  assert.deepEqual(settings.agents, []);
  assert.deepEqual(quota, {});
  return { seq, settings, projects, works };
};
async function rejected(method, data, expected) {
  const before = await state();
  const error = await invoke(method, data).then(
    () => null,
    (e) => e.message,
  );
  const after = await state();
  assert.ok(
    error,
    `${method} accepted, seq ${before.seq} → ${after.seq}, projects ${before.projects.length} → ${after.projects.length}, drafts ${before.works.length} → ${after.works.length}`,
  );
  assert.match(error, expected);
  assert.deepEqual(after, before);
}

async function launch(env, args) {
  app = await _electron.launch({
    ...(binary ? { executablePath: binary } : {}),
    artifactsDir: folder("artifacts"),
    cwd,
    args,
    env,
    timeout: 20000,
  });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), !!binary);
  page = await app.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.waitForURL(pathToFileURL(join(appRoot, "index.html")).href);
  await page.waitForFunction(() => !!globalThis.patrick?.snapshot);
  assert.equal((await snapshot()).dir, env.PATRICK_V3_HOME);
  assert.equal(
    await app.evaluate(({ app }) => app.getPath("userData")),
    env.PATRICK_V3_HOME,
  );
  await app.evaluate(({ dialog, BrowserWindow }) => {
    const queue = [];
    globalThis.flowPicker = { queue, calls: [] };
    dialog.showOpenDialog = async (owner, options) => {
      if (!queue.length) throw Error("Unexpected native dialog");
      globalThis.flowPicker.calls.push({
        main: owner === BrowserWindow.getAllWindows()[0],
        properties: options.properties,
      });
      const filePaths = queue.shift();
      return { canceled: !filePaths.length, filePaths };
    };
  });
}
async function close() {
  if (!app) return;
  const instance = app;
  app = undefined;
  const child = instance.process();
  const timer = setTimeout(() => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  }, 20000);
  try {
    await instance.close();
    assert.equal(
      child.signalCode,
      null,
      "Electron stopped by signal or exceeded the 20s close timeout",
    );
    assert.equal(child.exitCode, 0, "Electron did not exit normally");
  } finally {
    clearTimeout(timer);
  }
}
async function choose(paths, action = () => invoke("pick")) {
  await app.evaluate((_, paths) => {
    globalThis.flowPicker.queue.push(paths);
  }, paths);
  try {
    return await action();
  } finally {
    const call = await app.evaluate(() => {
      const { queue, calls } = globalThis.flowPicker;
      if (queue.length || calls.length !== 1)
        throw Error("Picker was not called exactly once");
      return calls.shift();
    });
    assert.ok(call.main);
    assert.deepEqual([...call.properties].sort(), [
      "multiSelections",
      "openDirectory",
    ]);
  }
}
async function savedDraft(goal, projectId, roots) {
  // Poll in Node so the test observes the committed value even while
  // the renderer is still draining per-keystroke saves.
  const deadline = Date.now() + 6000;
  let matches;
  for (;;) {
    const current = await state();
    matches = current.works.filter((w) => w.goal === goal);
    if (
      matches.length &&
      JSON.stringify(matches[0].roots) === JSON.stringify(roots)
    )
      break;
    if (Date.now() > deadline)
      assert.fail(
        "Expected " +
          JSON.stringify(goal) +
          ", UI " +
          JSON.stringify(await input().inputValue()) +
          ", persisted " +
          JSON.stringify(current.works.map((w) => [w.goal, w.roots])),
      );
    await delay(25);
  }
  assert.equal(matches.length, 1);
  const [w] = matches;
  assert.equal(w.status, "draft");
  assert.equal(w.projectId, projectId);
  assert.deepEqual(w.roots, roots);
  assert.deepEqual(Object.keys(w.ids), roots);
  assert.deepEqual(w.messages, []);
  return w;
}
async function openDraft(w, group) {
  const section = page.locator("nav section").filter({ hasText: group });
  await section
    .locator(".work")
    .filter({ hasText: w.goal.trim().split("\n")[0] })
    .click();
  assert.equal(await input().inputValue(), w.goal);
  assert.equal(await page.locator("header strong").innerText(), group);
}
async function duplicate(env, args) {
  const before = await state();
  const text = await input().inputValue();
  const original = await app.evaluate(({ app, BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows();
    win.hide();
    globalThis.secondLaunch = 0;
    app.on("second-instance", () => globalThis.secondLaunch++);
    return win.id;
  });
  // The second instance exits before Playwright can attach its debugger.
  const child = spawn(electron, args, {
    cwd,
    env,
    stdio: "ignore",
    timeout: 10000,
    killSignal: "SIGKILL",
    shell: false,
  });
  const [code, signal] = await once(child, "exit");
  assert.deepEqual([code, signal], [0, null]);
  const result = await app.evaluate(async ({ BrowserWindow }) => {
    const end = Date.now() + 4000;
    while (!globalThis.secondLaunch && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 25));
    return {
      events: globalThis.secondLaunch,
      windows: BrowserWindow.getAllWindows().map((w) => [w.id, w.isVisible()]),
    };
  });
  assert.deepEqual(result, { events: 1, windows: [[original, true]] });
  assert.equal(await input().inputValue(), text);
  assert.deepEqual(await state(), before);
}

async function flows() {
  const home = folder("home"),
    profile = folder("profile"),
    tmp = folder("tmp");
  // Allowlist instead of inheriting host login, API keys or CLI locations.
  const env = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    PATH: folder("bin"),
    XDG_CONFIG_HOME: folder("config"),
    XDG_CACHE_HOME: folder("cache"),
    PATRICK_V3_HOME: profile,
    CODEX_HOME: folder("empty-codex"),
    PATRICK_CODEX_PATH: join(root, "missing-codex"),
    PATRICK_AGY_PATH: join(root, "missing-agy"),
    LANG: "en_US.UTF-8",
  };
  const args = [
    ...(binary ? [] : ["."]),
    "--user-data-dir=" + profile,
    "--use-mock-keychain",
    "--password-store=basic",
    "--disable-background-networking",
  ];
  const a = folder("project", "alpha"),
    b = folder("project", "beta"),
    other = folder("not-selected"),
    alias = join(root, "alias");
  symlinkSync(a, alias, "dir");
  await launch(env, args);
  const initial = await state();
  assert.deepEqual(initial.projects, []);
  assert.deepEqual(initial.works, []);
  await button("跳过，直接开工").last().click();
  await input().waitFor();
  assert.equal((await state()).settings.onboarded, true);
  pass("clean isolated launch and skip learning");

  const projectName = "Flow 北",
    renamed = "Flow 南",
    description = "Synthetic inputs only";
  const form = page.locator("form.card");
  const add = () => button("添加目录", form).click();
  await title("新建项目").click();
  await form.getByLabel("项目名称").fill(projectName);
  await form.getByLabel("描述").fill(description);
  await choose([b, a, alias, a], add);
  await form.getByText(a, { exact: true }).waitFor();
  await form.getByText(b, { exact: true }).waitFor();
  await choose([], add);
  await button("保存项目", form).click();
  await form.waitFor({ state: "detached" });
  await title("设置 " + projectName).waitFor();
  const created = await state();
  assert.equal(created.projects.length, 1);
  const [project] = created.projects;
  assert.deepEqual(project.roots, [a, b]);
  assert.equal(project.description, description);
  assert.equal(new Set(Object.values(project.ids)).size, 2);
  assert.equal(created.works.length, 0);
  assert.equal(await input().inputValue(), "");
  assert.match(
    await page.locator(".chat .center small").innerText(),
    /2\s*个目录/,
  );
  assert.deepEqual(
    await page
      .locator(".chat-dock .dock-workspace span")
      .evaluateAll((nodes) => nodes.map((node) => node.title)),
    [a, b],
  );
  pass(
    "UI project creation, multi-selection, duplicate paths, alias and picker cancellation",
  );

  const first = "  第一份草稿\n保留换行和空格  ";
  await input().fill(first);
  const firstDraft = await savedDraft(first, project.id, [a, b]);
  assert.equal(firstDraft.projectRev, project.rev);
  await title("在 " + projectName + " 新建工作").click();
  await title("在 " + projectName + " 新建工作").click();
  assert.equal(await input().inputValue(), "");
  assert.equal((await state()).works.length, 1);
  await input().fill("第二份草稿");
  await input().press("Shift+Enter");
  await input().pressSequentially("line 2");
  const second = await savedDraft("第二份草稿\nline 2", project.id, [a, b]);
  assert.notEqual(second.id, firstDraft.id);
  await openDraft(firstDraft, projectName);
  pass("independent project drafts, blank conversations and Shift+Enter");

  await title("设置 " + projectName).click();
  await form.getByLabel("项目名称").fill("Discard this edit");
  await button("取消", form).click();
  assert.deepEqual((await state()).projects, [project]);
  assert.equal(await input().inputValue(), first);
  await title("设置 " + projectName).click();
  await form.getByLabel("项目名称").fill(renamed);
  await form.getByLabel("描述").fill("Updated");
  await button("保存项目", form).click();
  await title("设置 " + renamed).waitFor();
  const [updated] = (await state()).projects;
  assert.deepEqual(updated, {
    ...project,
    rev: project.rev + 1,
    name: renamed,
    description: "Updated",
  });
  await openDraft(firstDraft, renamed);
  await rejected("preview", { id: firstDraft.id }, /项目已改变|核对目录/);
  const revised = first + "\n已重新核对";
  await input().fill(revised);
  const refreshed = await savedDraft(revised, project.id, [a, b]);
  assert.equal(refreshed.id, firstDraft.id);
  assert.equal(refreshed.projectRev, updated.rev);
  pass(
    "rename preserves project and draft IDs, stale scope requires reconfirmation",
  );

  await title("无项目对话").click();
  assert.equal(await input().inputValue(), "");
  await input().fill("独立工作 A");
  const zero = await savedDraft("独立工作 A", null, []);
  await choose([a], () => button("添加目录", directories()).click());
  const solo = await savedDraft("独立工作 A", null, [a]);
  assert.equal(solo.id, zero.id);
  await title("无项目对话").click();
  await input().fill("独立工作 B");
  const blank = await savedDraft("独立工作 B", null, []);
  assert.notEqual(blank.id, solo.id);
  await openDraft(solo, "无项目");
  await directories().getByText(a, { exact: true }).waitFor();
  await openDraft(blank, "无项目");
  await button("添加目录", directories()).waitFor();
  assert.equal(await directories().getByText(a, { exact: true }).count(), 0);
  pass(
    "standalone conversations do not inherit project or one another's roots in UI",
  );

  const prefs = (await state()).settings,
    policy = "仅合成数据\n先核对范围";
  await button("设置", page.locator("aside")).click();
  await page.getByLabel("语言").selectOption("en");
  await memoryLimit().fill("4096");
  await page.getByLabel(/最大占用空间/).fill("512");
  await button("编排").click();
  await policyInput().fill(policy);
  await button("保存设置").click();
  await button("Saved").waitFor();
  const settings = (await state()).settings;
  assert.deepEqual(settings, {
    ...prefs,
    rev: prefs.rev + 1,
    language: "en",
    memory: 4096,
    capacity: 512,
    policy,
  });
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await page.reload();
  await page.getByLabel("Task request").waitFor();
  await button("Settings", page.locator("aside")).click();
  assert.equal(await page.getByLabel("Language").inputValue(), "en");
  assert.deepEqual(await page.locator(".tabs button").allInnerTexts(), [
    "Preferences",
    "Orchestration",
    "Agents",
    "Chat",
    "Learning",
  ]);
  await button("Orchestration").click();
  assert.equal(await policyInput("Orchestration").inputValue(), policy);
  await button("Preferences").click();
  await page.getByLabel("Language").selectOption("zh");
  await button("Save settings").click();
  await button("已保存").waitFor();
  await button("← 返回对话").click();
  await page
    .locator("nav .work")
    .filter({ hasText: blank.goal })
    .first()
    .click();
  assert.equal(await input().inputValue(), blank.goal);
  pass("settings round-trip without authorizing an agent");

  const beforeReload = await state();
  await page.reload();
  await input().waitFor();
  assert.deepEqual(await state(), beforeReload);
  assert.equal(await page.locator("nav .work").count(), 4);
  await openDraft(second, renamed);
  await openDraft(solo, "无项目");
  await openDraft(blank, "无项目");
  await openDraft(refreshed, renamed);
  pass("renderer reload, grouping and exact draft restoration");
  await check("real duplicate process exits and reopens original window", () =>
    duplicate(env, args),
  );
  await close();
  await launch(env, args);
  await input().waitFor();
  assert.deepEqual(await state(), beforeReload);
  await openDraft(refreshed, renamed);
  await button("设置", page.locator("aside")).click();
  assert.equal(await page.getByLabel("语言").inputValue(), "zh");
  assert.equal(await memoryLimit().inputValue(), "4096");
  assert.equal(await page.getByLabel(/最大占用空间/).inputValue(), "512");
  await button("编排").click();
  assert.equal(await policyInput().inputValue(), policy);
  await button("← 返回对话").click();
  pass(
    "cold restart restores persisted settings, projects, identities and four drafts",
  );

  await check(
    "sandboxed renderer, denied popup and permission check",
    async () => {
      const info = await page.evaluate(async () => ({
        node: typeof globalThis.require,
        process: typeof globalThis.process,
        ipc: typeof globalThis.ipcRenderer,
        popup: globalThis.open("about:blank") === null,
        permission: (await navigator.permissions.query({ name: "geolocation" }))
          .state,
      }));
      assert.deepEqual(info, {
        node: "undefined",
        process: "undefined",
        ipc: "undefined",
        popup: true,
        permission: "denied",
      });
    },
  );
  await check(
    "untrusted window cannot use the real preload bridge",
    async () => {
      const file = join(root, "secondary.html");
      writeFileSync(
        file,
        "<!doctype html><title>Synthetic secondary window</title>",
      );
      const denied = await app.evaluate(
        async ({ BrowserWindow }, { file, preload }) => {
          const win = new BrowserWindow({
            show: false,
            webPreferences: {
              preload,
              sandbox: true,
              nodeIntegration: false,
              contextIsolation: true,
            },
          });
          try {
            await win.loadFile(file);
            return await win.webContents.executeJavaScript(
              'typeof globalThis.patrick?.snapshot!=="function" ? "bridge missing" : globalThis.patrick.snapshot().then(()=>"accepted", e=>e.message)',
            );
          } finally {
            win.destroy();
          }
        },
        { file, preload: join(appRoot, "preload.cjs") },
      );
      assert.match(denied, /拒绝未授权/);
    },
  );
  for (const [name, data, pattern] of [
    ["memory too low", { memory: 127 }, /设置范围/],
    ["memory too high", { memory: 65537 }, /设置范围/],
    ["capacity too low", { capacity: 9 }, /设置范围/],
    ["invalid language", { language: "xx" }, /设置范围/],
    ["oversize allocation policy", { policy: "x".repeat(4097) }, /设置范围/],
    ["capacity too high", { capacity: 102401 }, /设置范围/],
    ["unrecognized provider", { agents: ["unknown"] }, /设置范围/],
    ["stale revision", { rev: prefs.rev }, /版本已变化/],
  ])
    await check("settings reject " + name, () =>
      rejected("preferences", { ...settings, ...data }, pattern),
    );

  for (const [label, paths, pattern] of [
    ["profile", [profile], /个人资料重叠/],
    ["profile parent", [root], /个人资料重叠/],
    ["nested selection", [a, folder("project", "alpha", "child")], /嵌套/],
    ["ambiguous basename", [a, folder("another", "alpha")], /重名/],
  ])
    await check("picker rejects " + label, () =>
      choose(paths, () => rejected("pick", {}, pattern)),
    );
  await check("unpicked root cannot be supplied by renderer", async () => {
    await rejected(
      "project",
      { name: "Unpicked", roots: [other] },
      /目录选择器/,
    );
    await rejected(
      "draft",
      { id: randomUUID(), text: "Unpicked", roots: [other] },
      /目录选择器/,
    );
  });
  await check("picker selections do not survive a cold restart", async () => {
    await rejected(
      "draft",
      { id: randomUUID(), text: "Independent", roots: [a] },
      /目录选择器/,
    );
  });
  await check("duplicate project name and stale edits", async () => {
    await choose([a]);
    await rejected("project", { name: "flow 南", roots: [a] }, /同名项目/);
    await rejected("project", { ...project, name: "Stale" }, /版本已变化/);
  });
  await check(
    "draft reassignment, stale authorization and offline preview",
    async () => {
      await rejected(
        "draft",
        { id: solo.id, projectId: project.id, text: "moved" },
        /草稿已变化/,
      );
      await rejected(
        "draft",
        { id: randomUUID(), projectId: "missing", text: "orphan" },
        /项目不存在/,
      );
      await rejected("preview", { id: second.id }, /项目已改变/);
      await rejected("preview", { id: refreshed.id }, /允许处理|未授权|不可用/);
      await rejected(
        "confirm",
        { id: refreshed.id, rev: refreshed.rev, targets: [other] },
        /确认已失效/,
      );
    },
  );
  await check("changed directory identity invalidates preview", async () => {
    const moved = join(root, "parked");
    renameSync(a, moved);
    mkdirSync(a);
    try {
      await rejected("preview", { id: refreshed.id }, /目录身份已改变/);
    } finally {
      rmSync(a, { recursive: true });
      renameSync(moved, a);
    }
  });

  await check(
    "project scope edits preserve prior draft until rechecked",
    async () => {
      const form = page.locator("form.card");
      await title("设置 " + renamed).click();
      await form
        .locator(".line")
        .filter({ hasText: b })
        .getByRole("button")
        .click();
      await button("保存项目", form).click();
      await form.waitFor({ state: "detached" });
      const changed = await state();
      assert.deepEqual(changed.projects[0].roots, [a]);
      assert.deepEqual(
        changed.works.find((w) => w.id === refreshed.id),
        refreshed,
      );
      await rejected("preview", { id: refreshed.id }, /项目已改变|核对目录/);
      await title("在 " + renamed + " 新建工作").click();
      await input().fill("新的范围");
      const current = await savedDraft("新的范围", project.id, [a]);
      assert.equal(current.projectRev, changed.projects[0].rev);
    },
  );

  // Separate authorization cases run last so a failure cannot taint reload checks.
  const isolated = folder("scope-only");
  const selected = folder("replace-me");
  const identity = (path) => {
    const { dev, ino } = statSync(path, { bigint: true });
    return String(dev) + ":" + ino;
  };
  const original = identity(selected);
  await check(
    "standalone draft cannot borrow a different work's picker grant",
    async () => {
      await title("无项目对话").click();
      await input().fill("Scope donor");
      await savedDraft("Scope donor", null, []);
      await choose([isolated], () => button("添加目录", directories()).click());
      await savedDraft("Scope donor", null, [isolated]);
      await rejected(
        "draft",
        { id: blank.id, text: blank.goal, roots: [isolated] },
        /选择器|权限|范围|授权/,
      );
    },
  );
  await check(
    "picker grant cannot authorize a replacement directory at the same path",
    async () => {
      await choose([selected]);
      renameSync(selected, join(root, "previous-dir"));
      mkdirSync(selected);
      assert.notEqual(original, identity(selected));
      await rejected(
        "project",
        { name: "Identity binding", roots: [selected] },
        /选择器|身份|改变|授权/,
      );
    },
  );
  await check(
    "editing an existing standalone draft cannot silently rebind a replaced root",
    async () => {
      await openDraft(solo, "无项目");
      const moved = join(root, "solo-backup");
      renameSync(a, moved);
      mkdirSync(a);
      try {
        const value = "独立工作 A edited";
        await input().fill(value);
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const work = (await state()).works.find((w) => w.id === solo.id);
          if (work.rev !== solo.rev) {
            assert.notEqual(
              work.ids[a],
              identity(a),
              "UI edit persisted the new directory identity without re-selection",
            );
            return;
          }
          if (await page.locator(".toast").isVisible()) {
            assert.match(
              await page.locator(".toast").innerText(),
              /身份|选择|确认|改变/,
            );
            return;
          }
          await delay(25);
        }
        assert.fail("Draft edit did not settle");
      } finally {
        rmSync(a, { recursive: true });
        renameSync(moved, a);
      }
    },
  );
  await check("UI does not emit renderer exceptions", () =>
    assert.deepEqual(errors, []),
  );
  const endState = await state();
  await close();
  await launch(env, args);
  await input().waitFor();
  const replay = await state();
  assert.deepEqual(replay, endState);
  console.log(
    "After cold restart",
    JSON.stringify({
      borrowedRootPersisted: replay.works
        .find((w) => w.id === blank.id)
        .roots.includes(isolated),
      replacementIdentityPersisted: replay.projects.some(
        (p) => p.ids[selected] === identity(selected),
      ),
      soloBindingChanged:
        replay.works.find((w) => w.id === solo.id).ids[a] !== solo.ids[a],
      seq: replay.seq,
    }),
  );
  assert.equal(build(), revision, "dist changed during this run");
}

try {
  await flows();
} finally {
  try {
    await close();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
console.log(`${passes} passed, ${failures.length} failed`);
if (failures.length) process.exitCode = 1;
