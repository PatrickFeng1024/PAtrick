// PREVIOUS_APP_BIN=<V3.1 .../MacOS/PAtrick> APP_BIN=<current .../MacOS/PAtrick>
// Replace only a test installation. Never open or migrate the installed user profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  realpath,
  rename,
  rm,
  readFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { _electron } from "playwright";

const { PREVIOUS_APP_BIN, APP_BIN } = process.env;
assert.ok(PREVIOUS_APP_BIN && APP_BIN && PREVIOUS_APP_BIN !== APP_BIN);
const root = await mkdtemp(join(await realpath(tmpdir()), "patrick-upgrade-"));
const home = join(root, "data"),
  installed = join(root, "Applications", "PAtrick.app");
const id = randomUUID();
const goal = "  继续改合成月报\n保留两行  ";
const text = "我的月报总是先写结果。";
let app;
async function boot(binary) {
  const source = await realpath(resolve(binary, "../../.."));
  assert.ok(source.endsWith("/PAtrick.app"));
  execFileSync("codesign", ["--verify", "--strict", "--deep", source]);
  execFileSync("ditto", [source, installed]);
  execFileSync("codesign", ["--verify", "--strict", "--deep", installed]);
  app = await _electron.launch({
    executablePath: join(installed, "Contents/MacOS/PAtrick"),
    args: [
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
    ],
    env: {
      HOME: home,
      USERPROFILE: home,
      CFFIXED_USER_HOME: home,
      PATRICK_V3_HOME: home,
      CODEX_HOME: join(home, ".codex"),
      PATRICK_CODEX_PATH: join(home, "no-codex"),
      PATRICK_AGY_PATH: join(home, "no-agy"),
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForFunction(
    () => typeof globalThis.patrick?.snapshot === "function",
  );
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  const call = (name, input) =>
    page.evaluate(([k, input]) => globalThis.patrick[k](input), [name, input]);
  for (let i = 0; i < 200; i++) {
    const s = await call("snapshot");
    if (s.settings) {
      assert.equal(s.dir, home);
      assert.equal(s.error, "");
      return { call, page, state: s };
    }
    await page.waitForTimeout(60);
  }
  throw Error("Missing verified snapshot");
}
try {
  await mkdir(home);
  await mkdir(join(root, "Applications"));
  const before = await boot(PREVIOUS_APP_BIN);
  await before.call("preferences", {
    ...before.state.settings,
    policy: "合成编排规则",
    agents: [],
    judgmentMode: "suggest",
    onlineResearch: false,
  });
  await before.call("draft", { id, text: goal });
  const item = await before.call("item", {
    action: "create",
    kind: "memory",
    global: true,
    topic: "upgrade.report",
    agents: [],
    text,
  });
  const active = await before.call("item", {
    action: "confirm",
    id: item.id,
    rev: item.rev,
    digest: item.diskDigest,
  });
  const bytes = await readFile(join(home, active.path));
  await app.close();
  app = null;
  await rename(installed, join(root, "previous.app"));
  const { page, state, call } = await boot(APP_BIN);
  await page.locator("nav .work").filter({ hasText: "继续改合成月报" }).click();
  assert.equal(
    await page.getByLabel("工作要求", { exact: true }).inputValue(),
    goal,
  );
  assert.equal(state.works.find((w) => w.id === id)?.status, "draft");
  assert.equal(state.settings.policy, "合成编排规则");
  assert.deepEqual(state.settings.agents, []);
  assert.equal(state.settings.judgmentMode, "suggest");
  assert.equal(state.settings.onlineResearch, false);
  assert.equal(state.jobs.length, 0);
  const current = state.items.find((x) => x.id === item.id);
  assert.equal(current.status, "active");
  assert.equal(current.cognitive, true);
  assert.equal(current.body, text);
  assert.equal(current.version, active.version);
  assert.deepEqual(current.agents, []);
  assert.match(current.path, /^workspace\/cognitive\//);
  assert.equal(
    (await readFile(join(home, current.path), "utf8")).includes(text),
    true,
  );
  assert.deepEqual(await readFile(join(home, active.path)), bytes);
  const again = await call("item", { action: "read", id: item.id });
  assert.equal(again.diskDigest, current.diskDigest);
  assert.equal(await page.locator("aside .patrick-icon").count(), 1);
  console.log(
    "PASS isolated signed app replacement, policy, draft, Markdown, permissions and brand",
  );
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
