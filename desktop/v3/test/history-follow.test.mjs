import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { openJournal } from "../journal.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import { installHistoryFollow } from "../history-follow.mjs";

const start = Date.parse("2026-10-01T12:00:00Z");
const old = (id, extra = {}) => ({
  id,
  sourceRev: "v1",
  end: 2,
  at: start - 300,
  createdAt: start - 400,
  archived: false,
  accountRef: "library",
  ...extra,
});
const fresh = (id, extra = {}) =>
  old(id, { createdAt: start + 100, at: start + 200, ...extra });
const body = "私密会话原文";
const sources = ["Codex"];
async function setup(t, { native = false } = {}) {
  const dir = await mkdtemp(join(import.meta.dirname, ".history-follow-"));
  const f = { dir, now: start, entries: [old("old")], reads: [], lists: 0 };
  f.adapter = {
    async list() {
      f.lists++;
      return {
        sessions: structuredClone(f.entries),
        stamp: "rev",
        gaps: f.gaps,
      };
    },
    async readRange(e, options) {
      f.reads.push(e.id);
      if (f.read) return f.read(e, options);
      return {
        rows: [
          {
            text: body,
            index: 0,
            at: e.createdAt,
            itemId: "secret-id",
            actor: "user",
          },
        ],
      };
    },
  };
  async function close() {
    if (!f.ctx) return;
    for (const fn of [...f.ctx.dispose].reverse()) await fn();
    await f.ctx.db.close();
    f.ctx = null;
  }
  f.boot = async () => {
    await close();
    const db = await openJournal(dir);
    const ctx = (f.ctx = {
      dir,
      historyHome: dir,
      db,
      save: db.save,
      api: {},
      views: [],
      dispose: [],
      historyNow: () => f.now,
      analyzeLearning: () => assert.fail("must stay offline"),
      isInternalSession: (_source, id) => id === "internal",
      historyAdapters: native
        ? undefined
        : {
            Codex: f.adapter,
            Antigravity: {
              list() {
                assert.fail("unselected account");
              },
            },
          },
    });
    await installTranscriptScanner(ctx);
    await installHistoryFollow(ctx);
    f.call = ctx.api.historyFollow;
    f.status = () => ctx.views.at(-1)().historyFollow;
    f.check = () => f.call({ action: "check" });
    f.preview = (options) => f.call({ action: "preview", sources, ...options });
    f.enroll = async (p) => {
      const { previewId, baselineAt, sources } = p ?? (await f.preview());
      return f.call({
        action: "enroll",
        previewId,
        sources,
        baselineAt,
        confirm: true,
      });
    };
  };
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  await f.boot();
  return f;
}
test("off by default, explicit local-only enrollment freezes the metadata baseline and exact accounts", async (t) => {
  const f = await setup(t);
  assert.equal(f.status().state, "off");
  await assert.rejects(f.check());
  assert.equal(f.lists, 0);
  const p = await f.preview();
  assert.equal(p.canEnroll, true);
  assert.equal(p.baselineCount, 1);
  assert.doesNotMatch(JSON.stringify(p), /library|old|私密/);
  const req = {
    action: "enroll",
    previewId: p.previewId,
    baselineAt: p.baselineAt,
    sources,
    confirm: true,
  };
  for (const extra of [
    { sources: ["Antigravity"] },
    { baselineAt: 0 },
    { confirm: false },
    { allowOnline: true },
    { processorPlan: { agent: "Codex" } },
  ])
    await assert.rejects(f.call({ ...req, ...extra }));
  assert.equal((await f.call(req)).state, "active");
  await assert.rejects(f.call(req));
  await assert.rejects(f.preview());
  assert.deepEqual(f.reads, []);
  f.now += 1000;
  f.entries.push(
    fresh("new"),
    fresh("historic", { createdAt: start - 1, archived: true }),
    fresh("internal"),
    fresh("no-date", { createdAt: null }),
    fresh("fork", { copied: true }),
  );
  f.entries[0] = fresh("old", { sourceRev: "v2", end: 4 });
  const view = await f.check();
  assert.deepEqual(f.reads, ["new"]);
  assert.equal(view.located, 1);
  assert.equal(view.events, 1);
  assert.equal(view.skipped, 4);
  assert.match(view.reason, /边界/);
  assert.doesNotMatch(
    JSON.stringify([...f.ctx.db.records.values()]),
    /私密|secret-id/,
  );
  await f.boot();
  assert.equal(f.status().state, "active");
  await f.check();
  assert.deepEqual(f.reads, ["new"]);
});
test("drift between preview and confirmation, login drift, missing metadata and clock rollback cannot widen the grant", async (t) => {
  const f = await setup(t);
  const p = await f.preview();
  f.entries[0].accountRef = "other";
  await assert.rejects(f.enroll(p));
  f.entries[0].accountRef = "library";
  await f.enroll();
  f.now += 1000;
  f.entries.push(fresh("new"));
  f.gaps = [{ code: "INDEX_LAG" }];
  assert.equal((await f.check()).issues[0].code, "METADATA");
  f.gaps = [];
  f.entries.push(fresh("new-account", { accountRef: "another" }));
  const view = await f.check();
  assert.equal(view.state, "paused");
  assert.equal(view.issues[0].code, "ACCOUNT");
  await f.boot();
  assert.equal(f.status().state, "paused");
  f.entries.pop();
  f.now = start - 5000;
  await f.call({ action: "resume" });
  // Resume schedules a fresh metadata pass. Wait for the persisted reason
  // instead of assuming the journal worker will commit within 25 ms.
  for (let i = 0; i < 300 && f.status().issues[0]?.code !== "CLOCK"; i++)
    await delay(10);
  assert.equal(f.status().issues[0].code, "CLOCK");
  assert.deepEqual(f.reads, []);
});
test("only selected T6 session append boundaries can use readIncrement; changed revisions never call readRange", async (t) => {
  const f = await setup(t);
  f.entries = Array.from({ length: 51 }, (_, i) =>
    old("s" + i, { at: start - 1000 - i }),
  );
  const history = f.ctx.api.historyRange;
  const view = await history({ action: "preview", sources });
  const range = view.ranges.find((r) => r.rangeKind === "50");
  const { batchId } = await history({
    action: "confirm",
    snapshotId: view.snapshotId,
    rangeKind: "50",
    selectionDigest: range.selectionDigest,
  });
  for (
    let i = 0;
    i < 500 && f.ctx.transcriptScanner.status(batchId).state !== "located";
    i++
  )
    await delay(10);
  assert.equal(f.ctx.transcriptScanner.status(batchId).progress.located, 50);
  f.reads = [];
  await f.enroll(await f.preview({ baselineBatchId: batchId }));
  f.now += 1000;
  f.entries = f.entries.map((e) => ({
    ...e,
    sourceRev: "v2",
    end: 3,
    at: start + 500,
  }));
  for (const i of [0, 50])
    f.entries[i].appendedFrom = { sourceRev: "v1", end: 2 };
  const suffix = [];
  f.adapter.readIncrement = async (
    e,
    { start: offset, previousRev, signal },
  ) => {
    signal.throwIfAborted();
    suffix.push([e.id, offset, previousRev]);
    return { rows: [{ text: body, at: start + 500, index: offset }] };
  };
  assert.equal((await f.check()).located, 1);
  assert.deepEqual(suffix, [["s0", 2, "v1"]]);
  assert.deepEqual(f.reads, []);
  await f.check();
  assert.equal(suffix.length, 1);
  await history({ action: "revoke", batchId });
  assert.equal((await f.check()).state, "paused");
  assert.equal(f.status().issues[0].code, "REVOKED");
});
test("concurrent checks coalesce, pause interrupts a page, restart stays paused, stop survives reopening", async (t) => {
  const f = await setup(t);
  await f.enroll();
  f.now += 1000;
  f.entries.push(fresh("pending"));
  const pending = Promise.withResolvers();
  f.read = async (_entry, { signal }) => {
    pending.resolve();
    await new Promise((done) =>
      signal.addEventListener("abort", done, { once: true }),
    );
    return { rows: [{ index: 0, text: body }] };
  };
  const work = Promise.all([f.check(), f.check()]);
  await pending.promise;
  await f.call({ action: "pause" });
  await work;
  assert.equal(f.reads.length, 1);
  assert.equal(f.status().events, 0);
  assert.equal(f.ctx.db.all("followEvidence:").length, 0);
  await f.boot();
  await assert.rejects(f.check());
  f.read = null;
  await f.call({ action: "resume" });
  const view = await f.check();
  assert.equal(view.events, 1);
  await f.call({ action: "stop" });
  const before = f.lists;
  await f.boot();
  assert.equal(f.status().state, "stopped");
  await assert.rejects(f.check());
  await assert.rejects(f.call({ action: "resume" }));
  assert.equal(f.lists, before);
});
test("a missing page never advances the point, retry does not double count evidence", async (t) => {
  const f = await setup(t);
  await f.enroll();
  f.now += 1000;
  f.entries.push(fresh("new"));
  let broken = true;
  f.read = async (_, o) =>
    !o.cursor
      ? { rows: [{ index: 0, text: body }], next: 1 }
      : broken
        ? { gaps: [{ code: "TAIL" }], rows: [] }
        : { rows: [{ index: 1, text: body }] };
  assert.equal((await f.check()).events, 0);
  assert.equal(f.ctx.db.all("followPoint:").length, 0);
  broken = false;
  await f.boot();
  assert.equal((await f.check()).events, 2);
  assert.equal(f.ctx.db.all("followEvidence:").length, 2);
});
test("native Codex metadata verifies creation; old, rewritten and unprovable sessions stay closed", async (t) => {
  const f = await setup(t, { native: true });
  const root = join(f.dir, ".codex"),
    dir = join(root, "sessions");
  await mkdir(dir, { recursive: true });
  const path = (id) =>
    join(dir, "rollout-2026-10-01T09-00-00-" + id + ".jsonl");
  const state = join(root, "state_5.sqlite");
  const sql = new DatabaseSync(state);
  sql.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY, source TEXT,archived INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER)",
  );
  const line = (message) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: new Date(f.now - 100).toISOString(),
      payload: { type: "user_message", message, turn_id: "t" },
    }) + "\n";
  async function add(id, created) {
    sql
      .prepare("INSERT INTO threads VALUES(?, 'cli',0,?,?)")
      .run(id, created, f.now - 10);
    await writeFile(
      path(id),
      JSON.stringify({ type: "session_meta", payload: { id, source: "cli" } }) +
        "\n" +
        line(body),
    );
  }
  try {
    await add("before", start - 1000);
    await f.enroll();
    f.now += 1000;
    await add("late", start - 500);
    await add("after", start + 500);
    await add("unknown", null);
    const status = await f.check();
    assert.equal(status.events, 1, JSON.stringify(status));
    assert.equal(status.skipped, 2);
    f.now += 1000;
    await appendFile(path("after"), line("新的一句"));
    const next = await f.check();
    assert.equal(next.events, 2, JSON.stringify(next));
    await writeFile(path("after"), "invalid\n");
    await f.check();
    assert.equal(f.status().events, 2);
    assert.doesNotMatch(
      JSON.stringify([...f.ctx.db.records.values()]),
      /私密会话原文|新的一句/,
    );
  } finally {
    sql.close();
  }
});
test("native Antigravity index requires creation metadata, never treats a late archive as a new conversation", async (t) => {
  const { fixture } = await import("./agy-index-fixture.mjs");
  const f = await setup(t, { native: true });
  const a = fixture(f.dir);
  a.add("old");
  a.db.close();
  const p = await f.preview({ sources: ["Antigravity"] });
  assert.equal(p.canEnroll, true, JSON.stringify(p));
  await f.enroll(p);
  f.now += 1000;
  const db = new DatabaseSync(a.path);
  try {
    db.exec("ALTER TABLE conversation_summaries ADD COLUMN creation_time TEXT");
    for (const [id, created, archived] of [
      ["late", start - 3000, 1],
      ["new", start + 200, 0],
    ]) {
      const modified = start + 500;
      db.prepare(
        "INSERT INTO conversation_summaries VALUES(?, '', ?,10,0,'',0,0,'CASCADE_RUN_STATUS_IDLE',0,0,'',?)",
      ).run(
        id,
        new Date(modified).toISOString(),
        new Date(created).toISOString(),
      );
      const add = db.prepare(
        "INSERT INTO conversations_fts VALUES (?,?,?,?,?,10,?,?,?,NULL,'','','',?,NULL)",
      );
      add.run(
        id,
        -1,
        0,
        0,
        BigInt(modified) * 1000000n,
        BigInt(modified) * 1000000n,
        archived,
        null,
        "",
      );
      add.run(id, 0, 0, 9, 0, 0, archived, Buffer.from("[[0,0]]"), body);
    }
  } finally {
    db.close();
  }
  const result = await f.check();
  assert.equal(result.events, 1, JSON.stringify(result));
  assert.equal(f.ctx.db.all("followEvidence:").length, 1);
  assert.doesNotMatch(
    JSON.stringify([...f.ctx.db.records.values()]),
    /私密会话原文/,
  );
});
test("both exact source accounts are checked before any new bodies and late reads cannot survive stop", async (t) => {
  const f = await setup(t);
  const agy = [old("existing", { accountRef: "agy-profile" })];
  let agyReads = 0;
  f.ctx.historyAdapters.Antigravity = {
    list: async () => ({ sessions: structuredClone(agy), stamp: "generation" }),
    readRange: async () => {
      agyReads++;
      return { rows: [{ index: 0, text: body }] };
    },
  };
  const both = ["Codex", "Antigravity"];
  await f.enroll(await f.preview({ sources: both }));
  f.now += 1000;
  f.entries.push(fresh("a"));
  agy.push(fresh("a", { accountRef: "changed-profile" }));
  assert.equal((await f.check()).state, "paused");
  assert.deepEqual(f.reads, []);
  assert.equal(agyReads, 0);
  agy[1].accountRef = "agy-profile";
  await f.call({ action: "resume" });
  const view = await f.check();
  assert.equal(view.events, 2);
  assert.equal(agyReads, 1);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.entries.push(fresh("slow"));
  f.read = async () => {
    started.resolve();
    await release.promise;
    return { rows: [{ index: 0, text: body }] };
  };
  const check = f.check();
  await started.promise;
  assert.equal((await f.call({ action: "stop" })).state, "stopped");
  release.resolve();
  await check;
  assert.equal(f.ctx.db.all("followEvidence:").length, 2);
  assert.equal(f.status().events, 2);
});
