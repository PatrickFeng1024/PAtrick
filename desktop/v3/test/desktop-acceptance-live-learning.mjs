// APP_BIN=/path/to/PAtrick.app/Contents/MacOS/PAtrick node test/desktop-acceptance-live-learning.mjs
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { realpath } from "node:fs/promises";
import { isolatedProfile } from "./fixtures/live-learning-env.mjs";
import {
  fact,
  preference,
  replies,
  standard,
} from "./fixtures/live-learning.mjs";

assert.ok(
  process.env.APP_BIN,
  "Set APP_BIN to the packaged application executable",
);
const executablePath = await realpath(process.env.APP_BIN);
const profile = await isolatedProfile();
let app;
try {
  process.env.TMPDIR = profile.env.TMPDIR;
  const { _electron } = await import("playwright");
  app = await _electron.launch({
    executablePath,
    env: profile.env,
    args: [
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    timeout: 40000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { packaged, home } = await app.evaluate(({ app, session }) => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_details, done) => done({ cancel: true }),
    );
    return {
      packaged: app.isPackaged,
      home: process.getBuiltinModule("node:os").homedir(),
    };
  });
  assert.equal(packaged, true);
  assert.equal(home, profile.env.HOME);
  const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.locator(".welcome").waitFor();
  const initial = await snapshot();
  assert.equal(initial.dir, profile.data);
  assert.deepEqual(initial.jobs, []);
  const quota = await page.evaluate(async (settings) => {
    await globalThis.patrick.preferences({ ...settings, agents: ["Codex"] });
    return globalThis.patrick.probe();
  }, initial.settings);
  assert.equal(quota.Codex.model, "synthetic", quota.Codex.reason);
  assert.equal(quota.Antigravity.available, false);
  await page.getByTitle("无项目对话", { exact: true }).click();
  const input = page.getByLabel("工作要求", { exact: true });
  await input.fill(preference);
  await button("核对首条").click();
  await page.locator(".preview .message-body").waitFor();
  assert.deepEqual((await snapshot()).jobs, []);
  await button("发送").click();
  await button("确认并开始").click();
  for (const [question, text] of replies) {
    await page
      .locator("article.incoming .message-body")
      .filter({ hasText: question })
      .waitFor();
    await input.fill(text);
    await button("发送").click();
  }
  await button("确认验收").click();
  async function committed(predicate) {
    for (let i = 0; i < 300; i++) {
      const s = await snapshot();
      if (predicate(s)) return s;
      await sleep(50);
    }
    assert.fail("Timed out waiting for committed snapshot: " + predicate);
  }
  const state = await committed(
    (s) => !s.learning && s.jobs.some((j) => j.type === "receipt"),
  );
  const [work] = state.works;
  assert.equal(work.status, "done");
  assert.equal(work.verdict.digest, work.report.digest);
  assert.ok(
    work.evidence.some(
      (e) =>
        e.verified &&
        e.passed &&
        e.source === "owner" &&
        e.digest === work.report.digest,
    ),
  );
  assert.equal(work.decisions.length, replies.length);
  assert.deepEqual(state.items, []);
  assert.ok(
    state.jobs.every(
      (j) => j.source === "PAtrick" && j.workId === work.id && !j.projectId,
    ),
  );
  const owner = state.jobs.filter((j) => j.type === "owner");
  assert.deepEqual(
    owner.flatMap((j) => j.candidates.map((c) => c.text)).sort(),
    [preference, fact, standard].sort(),
  );
  await page.locator('button[title="学习任务"]').click();
  const card = page
    .locator(".lr-job")
    .filter({ has: page.locator("blockquote", { hasText: standard }) });
  await card.locator("summary").click();
  await card.getByText("判断标准 · 待核对", { exact: true }).waitFor();
  await card.getByRole("button", { name: "确认收录" }).click();
  const [item] = (await committed((s) => s.items.length === 1)).items;
  assert.equal(item.text, standard);
  assert.equal(item.workId, work.id);
  assert.equal(item.status, "candidate");
  assert.equal(item.adopted, false);
  assert.deepEqual(item.agents, []);
  assert.deepEqual(errors, []);
  console.log("PASS packaged live learning with synthetic Codex");
} finally {
  try {
    await app?.close();
  } finally {
    await profile.clean();
  }
}
