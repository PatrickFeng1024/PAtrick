// Isolated v3 indexes only. Never launch a provider or load a real profile.
import { _electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { fixture, memory, standard } from "./agy-index-fixture.mjs";
import { waitForJobs } from "./fixtures/history.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(), "agy-desktop-")));
const dir = join(home, "app");
const repaired = "我负责核对发货日期。";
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
  b.add("lag", false, [repaired], { steps: 11 });
  b.add("child", false, [memory], { spawner: "one" });
  b.add("unfinished", true, [standard], { busy: 1 });
  a.db.close();
  b.db.close();
  const originals = () => [a, b].map((f) => readFileSync(f.path));
  const before = originals();
  app = await _electron.launch({
    ...(process.env.APP_BIN ? { executablePath: process.env.APP_BIN } : {}),
    args: [
      ...(process.env.APP_BIN ? [] : ["."]),
      "--no-first-run",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    ],
    env: {
      HOME: home,
      USERPROFILE: home,
      PATRICK_V3_HOME: dir,
      CODEX_HOME: join(home, ".codex"),
      PATRICK_CODEX_PATH: join(home, "no-codex"),
      TMPDIR: home,
      PATH: "/usr/bin:/bin",
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const profile = await app.evaluate(({ app, session }) => {
    // The local index adapter uses a worker, never a provider process.
    const children = process.getBuiltinModule("child_process");
    children.spawn = () => {
      throw Error("Unexpected provider launch during index-only learning");
    };
    process.getBuiltinModule("module").syncBuiltinESMExports();
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (_event, cb) => cb({ cancel: true }),
    );
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
  });
  assert.deepEqual(profile, [home, dir]);
  const api = {
    snapshot: () => page.evaluate(() => globalThis.patrick.snapshot()),
    history: (data) =>
      page.evaluate((d) => globalThis.patrick.history(d), data),
  };
  const call = (action, j, params = {}) =>
    api.history({ action, id: j.id, rev: j.rev, ...params });
  await page.getByRole("button", { name: "导入文件与旧版来源" }).click();
  const welcome = page.locator(".welcome");
  const source = (name) => welcome.getByRole("checkbox", { name });
  const allow = welcome.getByRole("button", {
    name: /^允许并(?:开始|在后台学习)/,
  });
  await allow.waitFor();
  const initial = await api.snapshot();
  assert.equal(initial.dir, dir);
  assert.deepEqual(initial.jobs, []);
  assert.equal(await source(/Codex/).isChecked(), false);
  assert.equal(await source(/Antigravity/).isChecked(), false);
  assert.ok(await allow.isDisabled());
  await source(/Antigravity/).click();
  await welcome
    .getByText("Antigravity · 本机资料库", { exact: true })
    .waitFor();
  await allow.and(page.locator(":enabled")).waitFor();
  assert.equal(await source(/Antigravity/).isChecked(), true);
  assert.equal(await source(/Codex/).isChecked(), false);
  assert.deepEqual((await api.snapshot()).jobs, []);
  assert.deepEqual(originals(), before);
  await allow.click();
  await welcome.waitFor({ state: "hidden" });

  const jobs = await waitForJobs(api, 2);
  const current = jobs.find((j) => j.partitionKey === "current");
  const archive = jobs.find((j) => j.partitionKey === "archive");
  assert.ok(current && archive);
  assert.equal(current.batch, archive.batch);
  assert.equal(current.cutoff, archive.cutoff);
  assert.equal(current.status, "partial", current.reason);
  assert.equal(archive.status, "done", archive.reason);
  assert.equal(current.excludedByReason.child, 1);
  assert.equal(archive.excludedByReason.unfinished, 1);
  assert.equal(current.read, 4);
  assert.equal(archive.read, 1);
  for (const j of jobs) {
    assert.equal(j.source, "Antigravity");
    assert.equal(j.autoApply, true);
    assert.equal(j.checkedThreads, 1);
    assert.equal(j.semantic, 0);
    assert.equal(j.accepted, 0);
    assert.deepEqual(j.changes, []);
    assert.deepEqual(
      j.candidates.map((c) => [c.kind, c.text, c.gap]),
      [
        j === archive
          ? ["standard", standard, "unknown_owner"]
          : ["memory", memory, "unknown_owner"],
      ],
    );
    assert.equal(JSON.stringify(j).includes(home), false);
  }
  // User-step indexes cannot establish authorship on a shared machine.
  assert.deepEqual((await api.snapshot()).items, []);
  assert.deepEqual(originals(), before);
  const retryable = current.gaps.filter((g) => g.retryable);
  assert.equal(retryable.length, 1);
  assert.equal(retryable[0].code, "INDEX_LAG");
  assert.ok(!archive.gaps.some((g) => g.retryable));

  const refresh = async (job) =>
    (await api.snapshot()).jobs.find((j) => j.id === job.id);
  // Exercise the original explicit review API separately from automatic use.
  for (const j of jobs)
    await call("claim", j, {
      candidateId: j.candidates[0].id,
      scope: "global",
    });
  await call("accept", await refresh(archive), {
    candidateId: archive.candidates[0].id,
  });
  const accepted = await refresh(archive);
  assert.equal(accepted.accepted, 1);
  assert.deepEqual(originals(), before);

  // Finish just the delayed synthetic index row. No new grant, no archive scan.
  const index = new DatabaseSync(b.path);
  try {
    index.exec(`
      UPDATE conversations_fts SET step_count=11 WHERE conversation_id='lag' AND chunk_index=-1;
      UPDATE conversations_fts SET chunk_last_step=10 WHERE conversation_id='lag' AND chunk_index=0;
    `);
  } finally {
    index.close();
  }
  const updated = originals();
  await page.getByTitle("学习任务", { exact: true }).click();
  const card = page
    .locator("details.lr-job")
    .filter({ hasText: "Antigravity · 现有会话" });
  await card.locator("summary").click();
  await card.getByText("已整理部分记录", { exact: true }).waitFor();
  await card.getByText("无法核实作者", { exact: true }).waitFor();
  // Wait for the claim's new revision before submitting a UI command.
  await card.getByText(/仅用于\s*全局共享/).waitFor();
  const retry = card.getByRole("button", {
    name: "只补读缺失部分",
    exact: true,
  });
  await retry.click();
  await card.getByText(/已读\s*5\s*·/).waitFor();
  await card.getByText("已整理", { exact: true }).waitFor();
  assert.equal(await retry.count(), 0);
  const after = await waitForJobs(api, 2);
  const fixed = after.find((j) => j.id === current.id);
  assert.equal(fixed.status, "done", fixed.reason);
  assert.equal(fixed.cutoff, current.cutoff);
  assert.equal(fixed.checkedThreads, 2);
  assert.equal(fixed.read, 5);
  assert.equal(fixed.duplicates, 0);
  assert.ok(!fixed.gaps.some((g) => g.retryable));
  assert.deepEqual(
    fixed.candidates.map((c) => c.text).sort(),
    [memory, repaired].sort(),
  );
  assert.equal(after.find((j) => j.id === archive.id).rev, accepted.rev);
  assert.deepEqual(originals(), updated);
  const { items } = await api.snapshot();
  assert.deepEqual(
    items.map((x) => [x.text, x.status, x.automatic]),
    [[standard, "candidate", false]],
  );

  const modified = new DatabaseSync(a.path);
  try {
    modified.exec(
      "UPDATE conversations_fts SET user_body='内容已修改' WHERE chunk_index=0",
    );
  } finally {
    modified.close();
  }
  const changed = originals();
  await assert.rejects(
    call("accept", fixed, { candidateId: current.candidates[0].id }),
    /复核/,
  );
  for (const j of (await api.snapshot()).jobs) await call("revoke", j);
  const final = await api.snapshot();
  assert.ok(
    final.jobs.every((j) => j.status === "revoked" && !j.candidates.length),
  );
  assert.equal(final.items.length, 1);
  assert.match(final.items[0].problem, /撤销/);
  assert.deepEqual(originals(), changed);
  assert.deepEqual(errors, []);
  console.log(
    "PASS Antigravity consent, isolated active/archive indexes, localized retry, attribution, recheck and withdrawal",
  );
} finally {
  try {
    await app?.close();
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
