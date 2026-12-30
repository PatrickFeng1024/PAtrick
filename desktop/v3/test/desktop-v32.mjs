// Uses a disposable profile even with the packaged application.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { historyFixture } from "./fixtures/history.mjs";

const f = historyFixture();
let app;
const steps = [];
try {
  const root = f.env.CODEX_HOME;
  for (const folder of ["sessions", "archived_sessions"])
    mkdirSync(join(root, folder), { recursive: true });
  const db = new DatabaseSync(join(root, "state_5.sqlite"));
  try {
    db.exec(
      "CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER, source TEXT, updated_at INTEGER)",
    );
    const stmt = db.prepare("INSERT INTO threads VALUES (?,?,'cli',?)");
    for (let n = 0; n < 105; n++) {
      const id = randomUUID(),
        archived = n % 4 === 0;
      stmt.run(id, Number(archived), 1700000000 + n);
      const path = join(
        root,
        archived ? "archived_sessions" : "sessions",
        "rollout-2025-02-01T13-00-00-" + id + ".jsonl",
      );
      writeFileSync(
        path,
        [
          { type: "session_meta", payload: { id, source: "cli" } },
          {
            type: "event_msg",
            payload: {
              type: "user_message",
              turn_id: "q",
              message: "合成私密内容" + n,
            },
          },
          {
            type: "event_msg",
            payload: {
              type: "agent_message",
              turn_id: "q",
              message: "合成回答" + n,
            },
          },
        ]
          .map((v) => JSON.stringify(v) + "\n")
          .join(""),
      );
    }
  } finally {
    db.close();
  }
  Object.assign(process.env, f.env);
  const { _electron } = await import("playwright");
  const executablePath = process.env.APP_BIN;
  app = await _electron.launch({
    executablePath,
    env: f.env,
    args: [
      ...(executablePath ? [] : ["."]),
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
  });
  assert.equal(
    await app.evaluate(({ app }) => app.isPackaged),
    !!executablePath,
  );
  const page = await app.firstWindow();
  page.setDefaultTimeout(16000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const click = async (name) => {
    await page.getByRole("button", { name, exact: true }).click();
    steps.push(name);
  };
  const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
  const waitForBatch = async (predicate) => {
    const until = Date.now() + 30000;
    for (;;) {
      const state = await snapshot();
      if (state.historyBatches.some(predicate)) return;
      if (Date.now() > until) throw Error(JSON.stringify(state.historyBatches));
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  };
  const field = page.getByRole("group", { name: "从会话历史学习" });
  await field.waitFor();
  await page
    .getByText(/后台学习会用临时代号/)
    .first()
    .waitFor();
  assert.equal((await snapshot()).learningBatches.length, 0);
  assert.equal((await snapshot()).dir, f.dir);
  assert.equal(await field.getByRole("checkbox", { checked: true }).count(), 0);
  assert.equal(await field.locator("svg.agent-icon image").count(), 2);
  await field.getByRole("checkbox", { name: /Codex/ }).check();
  assert.deepEqual((await snapshot()).historyBatches, []);
  await click("允许统计会话");
  await field.getByText("最近 50 个", { exact: true }).waitFor();
  assert.equal(await field.getByRole("radio").count(), 3);
  assert.equal(
    await field.getByRole("radio", { name: /最近 50 个/ }).isChecked(),
    true,
  );
  assert.deepEqual((await snapshot()).historyBatches, []);
  await click("下一步");
  await click("返回");
  await click("下一步");
  await click("允许读取并在本机整理");
  await waitForBatch((b) => b.state === "located");
  const first = await snapshot();
  assert.equal(first.historyBatches[0].progress.located, 50);
  assert.equal(first.historyBatches[0].progress.processed, 0);
  assert.equal(first.items.length, 0);
  assert.deepEqual(f.calls(), []);
  await click("设置");
  await page
    .locator(".tabs")
    .getByRole("button", { name: "学习", exact: true })
    .click();
  await click("查看或扩大范围");
  await page.getByRole("radio", { name: /最近 100 个/ }).check();
  await click("下一步");
  await field.getByText(/新增 50 /).waitFor();
  await click("允许读取并在本机整理");
  await waitForBatch((b) => b.selectedCount === 100 && b.state === "located");
  const last = await snapshot();
  assert.equal(
    last.historyBatches[0].snapshotId,
    first.historyBatches[0].snapshotId,
  );
  assert.equal(last.historyBatches[0].progress.located, 100);
  assert.doesNotMatch(JSON.stringify(last), /合成私密内容/);
  await page
    .getByRole("button", { name: "撤回本批", exact: true })
    .first()
    .click();
  await click("确认撤回");
  await waitForBatch((b) => b.state === "revoked");
  assert.deepEqual(f.calls(), []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      steps,
      initial: 50,
      expanded: 100,
      external: 0,
      packaged: !!executablePath,
    }),
  );
} catch (e) {
  console.error("Stage", steps.at(-1) ?? "start");
  const page = app?.windows()[0];
  if (page) console.error((await page.locator("body").innerText()).slice(-650));
  throw e;
} finally {
  await app?.close();
  f.cleanup();
}
