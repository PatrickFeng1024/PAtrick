// Isolated index fixture. No access to the logged-in user's profile.
import { _electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { fixture, memory, standard } from "./agy-index-fixture.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(), "agy-desktop-")));
let app;
try {
  const a = fixture(home),
    b = fixture(home, "antigravity");
  a.add("one", false, [
    memory,
    "这次临时调整。",
    "这是工作请求。",
    "我喜欢密码 123456。",
  ]);
  b.add("two", true, [standard]);
  a.db.close();
  b.db.close();
  const before = [a, b].map((f) => readFileSync(f.path));
  app = await _electron.launch({
    ...(process.env.APP_BIN ? { executablePath: process.env.APP_BIN } : {}),
    args: [
      ...(process.env.APP_BIN ? [] : ["."]),
      "--use-mock-keychain",
      "--disable-background-networking",
    ],
    env: {
      HOME: home,
      USERPROFILE: home,
      PATRICK_V3_HOME: join(home, "app"),
      PATH: "/usr/bin:/bin",
    },
  });
  const page = await app.firstWindow();
  assert.equal(
    await app.evaluate(() => process.getBuiltinModule("os").homedir()),
    home,
  );
  const snapshot = () => page.evaluate(() => globalThis.patrick.snapshot());
  const call = (action, j, params = {}) =>
    page.evaluate((d) => globalThis.patrick.history(d), {
      action,
      id: j.id,
      rev: j.rev,
      candidateId: j.candidates[0]?.id,
      ...params,
    });
  assert.deepEqual((await snapshot()).jobs, []);
  await page
    .locator("label.lr-option")
    .filter({ hasText: "Antigravity" })
    .getByRole("checkbox")
    .check();
  await page.getByRole("button", { name: "允许并在后台学习" }).click();
  for (let i = 0; i < 150; i++) {
    const { jobs } = await snapshot();
    if (jobs.length === 2 && jobs.every((j) => j.status === "done")) break;
    await delay(100);
  }
  const state = await snapshot();
  assert.equal(state.jobs.length, 2);
  for (const j of state.jobs) {
    assert.equal(j.status, "done", j.reason);
    assert.equal(j.source, "Antigravity");
    assert.equal(j.semantic, 0);
    assert.deepEqual(
      j.candidates.map((c) => [c.kind, c.text]),
      [j.partition === "archive" ? ["standard", standard] : ["memory", memory]],
    );
    assert.equal(JSON.stringify(j).includes(home), false);
    await call("claim", j, { scope: "global" });
  }
  assert.deepEqual(
    [a, b].map((f) => readFileSync(f.path)),
    before,
  );
  const latest = async (partition) =>
    (await snapshot()).jobs.find((j) => j.partition === partition);
  await call("accept", await latest("archive"));
  assert.equal((await latest("archive")).accepted, 1);
  const modified = new DatabaseSync(a.path);
  modified.exec(
    "UPDATE conversations_fts SET user_body='内容已修改' WHERE chunk_index=0",
  );
  modified.close();
  await assert.rejects(call("accept", await latest("active")), /复核/);
  for (const j of (await snapshot()).jobs) await call("revoke", j);
  assert.ok(
    (await snapshot()).jobs.every(
      (j) => j.status === "revoked" && !j.candidates.length,
    ),
  );
  console.log(
    "PASS Antigravity local v3 indexes, consent, archive, user-only excerpts, recheck and revoke",
  );
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
