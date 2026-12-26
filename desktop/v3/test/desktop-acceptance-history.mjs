// From desktop/v3, with an already packaged macOS build:
// APP_BIN="/absolute/path/PAtrick.app/Contents/MacOS/PAtrick" node test/desktop-acceptance-history.mjs
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { historyFixture, checkImport, collect } from "./fixtures/history.mjs";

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
  const checkbox = (source) =>
    page
      .locator("label.lr-option")
      .filter({ hasText: source })
      .getByRole("checkbox");
  await checkbox("Antigravity").check();
  // Codex identifies asynchronously, so wait for the resulting UI state.
  await checkbox("Codex").click();
  const processor = page.getByRole("combobox", { name: "处理方" });
  await processor.waitFor();
  assert.equal(await processor.inputValue(), "");
  assert.deepEqual(f.calls(), ["initialize", "initialized", "account/read"]);
  await page.getByRole("button", { name: "允许并在后台学习" }).click();
  const entries = await checkImport(api, f);
  await collect(api, f, entries, { scope: "global" });
  for (const { id, rev } of (await api.snapshot()).jobs)
    await api.history({ id, rev, action: "revoke" });
  const latest = await api.snapshot();
  assert.equal(latest.items.length, 8);
  assert.ok(latest.items.every((x) => x.problem.includes("撤销")));
  f.checkOriginals();
  console.log(
    "PASS packaged history consent, four partitions, review, 8 Markdown items and revocation",
  );
} finally {
  try {
    await app?.close();
  } finally {
    f.cleanup();
  }
}
