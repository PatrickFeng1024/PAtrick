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
      PATRICK_CODEX_PATH: join(home, "no-codex"),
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
  // Only the file selection is simulated. Reject network and subprocess attempts.
  await app.evaluate(({ dialog, session }, paths) => {
    const checks = (globalThis.learningChecks = {
      dialogs: [],
      outbound: 0,
      children: 0,
    });
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*"] },
      (_event, cb) => {
        checks.outbound++;
        cb({ cancel: true });
      },
    );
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
  assert.equal(checks.outbound, 0, "Unexpected renderer request");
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
async function run() {
  step("first run and consent defaults");
  await boot();
  const welcome = page.locator(".welcome");
  await welcome
    .getByRole("heading", { name: "让 PAtrick 从你做过的工作开始" })
    .waitFor();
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
  await button(page, "历史会话").click();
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

  step("save candidate and reject stale item revision");
  await button(twin, "保存为候选").click();
  await paper.waitFor();
  const saved = await item();
  assert.equal(saved.version, 2);
  assert.equal(saved.text, edited);
  assert.equal(saved.global, true);
  assert.equal(saved.topic, "demo.report");
  assert.equal(saved.status, "candidate");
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
  await button(twin, "保存为候选").click();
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
  await button(twin, "核对并启用").click();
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
  await button(page, "历史会话").click();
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
}
try {
  await mkdir(home);
  await mkdir(data);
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
