import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  symlink,
  rm,
  rename,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { agyPage, agyGrants } from "../agy-history.mjs";
import { fixture, memory, standard } from "./agy-index-fixture.mjs";
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "agy-index-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}
async function job(home, partition = "active") {
  return { partition, cutoff: Date.now(), indexes: await agyGrants(home) };
}
test("v3 search indexes separate metadata and body, page by thread, preserve UTF-8 anchors and never write", async (t) => {
  const home = await setup(t);
  const a = fixture(home),
    b = fixture(home, "antigravity");
  for (let i = 0; i < 13; i++) a.add("t" + i);
  a.add("archived", true, [memory, standard]);
  a.db.close();
  b.add("desktop");
  b.db.close();
  const bytes = await readFile(a.path);
  const j = await job(home),
    p = await agyPage(j, undefined, home);
  assert.equal(p.rows.length, 12);
  assert.equal(p.partial, undefined);
  const q = await agyPage({ ...j, cursor: p.next }, undefined, home);
  assert.equal(q.rows.length, 1);
  const r = await agyPage({ ...j, cursor: q.next }, undefined, home);
  assert.equal(r.rows[0].threadId, "desktop");
  assert.equal(r.next, null);
  j.partition = "archive";
  const archived = await agyPage(j, undefined, home);
  assert.deepEqual(
    archived.rows.map((r) => [r.threadId, r.turnId, r.text]),
    [
      ["archived", "0", memory],
      ["archived", "2", standard],
    ],
  );
  assert.deepEqual(
    (await agyPage(j, undefined, home, archived.rows[0].locator)).rows,
    archived.rows,
  );
  assert.deepEqual(await readFile(a.path), bytes);
  assert.deepEqual(await readdir(join(home, ".gemini", "antigravity-cli")), [
    "conversation_summaries.db",
  ]);
});
test("stale, missing, nested, unfinished and malformed transcripts do not yield evidence", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  for (const [i, options] of [
    { steps: 5 },
    { missing: true },
    { spawner: "parent" },
    { busy: 1 },
    { time: Date.now() + 86400000 },
    {
      positions: [
        [0, 0],
        [2, 1],
      ],
    },
    {
      positions: [
        [4, 0],
        [3, 6],
      ],
    },
  ].entries())
    a.add("skip" + i, false, [memory, standard], options);
  a.add("valid");
  a.db.close();
  const r = await agyPage(await job(home), undefined, home);
  assert.ok(r.partial);
  assert.deepEqual(
    r.rows.map((i) => i.threadId),
    ["valid"],
  );
});
test("unknown schema, changed file, WAL, missing and symlink source produce partial, never false zero", async (t) => {
  const home = await setup(t);
  const reject = async (j = undefined) => {
    const r = await agyPage(j ?? (await job(home)), undefined, home);
    assert.ok(r.partial);
    assert.deepEqual(r.rows, []);
  };
  await reject();
  const a = fixture(home);
  a.add("valid");
  a.db.exec("update search_schema_version set version=4");
  a.db.close();
  await reject();
  const prior = await job(home);
  const actual = a.path + ".original";
  await rename(a.path, actual);
  const b = fixture(home);
  b.add("new");
  b.db.close();
  await reject(prior);
  await writeFile(b.path + "-wal", "writing");
  await reject();
  await rm(b.path + "-wal");
  await rename(b.path, b.path + ".new");
  await symlink(b.path + ".new", b.path);
  await reject();
  const c = new AbortController();
  c.abort();
  await assert.rejects(agyPage(prior, c.signal, home), /abort/i);
});

test("unassigned summaries are counted once, apart from ineligible users, children, cutoff and lag", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("missing", false, [memory], { missing: true });
  a.add("busy", false, [memory], { busy: 1 });
  a.add("child", false, [memory], { spawner: "root" });
  a.add("lag", false, [memory], { steps: 12 });
  a.add("later", false, [memory], { time: 1710000000000 });
  a.add("imported");
  a.add("foreign");
  a.add("valid");
  a.add("archived", true);
  a.db.exec(`
    UPDATE conversation_summaries SET source='import' WHERE conversation_id='imported';
    ALTER TABLE conversation_summaries ADD COLUMN account_id TEXT;
    UPDATE conversation_summaries SET account_id='different' WHERE conversation_id='foreign';
  `);
  a.db.close();
  const active = { ...(await job(home)), cutoff: 1710000000000 };
  const first = await agyPage(active, undefined, home);
  assert.deepEqual(
    first.gaps.map((g) => [g.threadId, g.code, g.partition]),
    [
      ["missing", "METADATA", null],
      ["lag", "INDEX_LAG", "active"],
    ],
  );
  assert.deepEqual(first.excluded, {
    unfinished: 1,
    child: 1,
    cutoff: 1,
    foreign: 2,
  });
  assert.equal(first.skipped, 5);
  assert.deepEqual(
    first.rows.map((r) => r.threadId),
    ["valid"],
  );
  assert.equal(first.rows[0].ownerVerified, false);
  assert.ok(first.partial);
  const archive = await agyPage(
    { ...active, partition: "archive" },
    undefined,
    home,
  );
  assert.deepEqual(archive.gaps, []);
  assert.equal(archive.partial, undefined);
  assert.deepEqual(
    archive.rows.map((r) => r.threadId),
    ["archived"],
  );
});

test("retry reads only the missing native ID in the original library and rechecks the authorized summary", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("done");
  a.add("waiting", false, [standard], { steps: 11 });
  a.add("changed", false, [standard], { steps: 11 });
  a.db.close();
  const j = await job(home);
  const first = await agyPage(j, undefined, home);
  assert.deepEqual(
    first.rows.map((r) => r.threadId),
    ["done"],
  );
  const [retry, changed] = first.gaps.map((g) => g.locator);
  const db = new DatabaseSync(a.path);
  db.exec(`
    UPDATE conversations_fts SET step_count=11 WHERE chunk_index=-1 AND conversation_id IN ('waiting','changed');
    UPDATE conversations_fts SET chunk_last_step=10 WHERE chunk_index=0 AND conversation_id IN ('waiting','changed');
    UPDATE conversation_summaries SET last_modified_time='2023-11-15T00:00:00.000Z' WHERE conversation_id='changed';
  `);
  db.close();
  const partial = await agyPage(j, undefined, home);
  assert.deepEqual(partial.rows, []);
  assert.equal(partial.gaps[0].code, "CHANGED");
  const second = await agyPage(j, undefined, home, retry);
  assert.deepEqual(
    second.rows.map((r) => r.threadId),
    ["waiting"],
  );
  assert.equal(second.next, null);
  assert.deepEqual(second.gaps, []);
  assert.equal(second.rows[0].sourceRef, first.rows[0].sourceRef);
  assert.notEqual(second.snapshotRef, first.snapshotRef);
  const refresh = await agyPage(j, undefined, home, second.rows[0].locator);
  assert.deepEqual(refresh.rows, second.rows);
  assert.deepEqual((await agyPage(j, undefined, home, changed)).rows, []);
  for (const extra of [
    { status: "revoked" },
    { source: "Codex" },
    { account: "foreign" },
    { cutoff: j.cutoff + 1 },
    { partition: "archive" },
  ])
    assert.deepEqual(
      (await agyPage({ ...j, ...extra }, undefined, home, retry)).rows,
      [],
    );
  await rename(a.path, a.path + ".prior");
  const b = fixture(home);
  b.add("waiting", false, [standard], { steps: 11 });
  b.db.close();
  assert.equal(
    (await agyPage(j, undefined, home, retry)).gaps[0].code,
    "SOURCE",
  );
});

test("a corrupt body chunk leaves verified adjacent UTF-8 steps usable, conflicting archive flags never leak", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("split", true);
  a.add("both");
  a.db.exec(`
    UPDATE conversations_fts SET chunk_last_step=4 WHERE conversation_id='split' AND chunk_index=0;
    INSERT INTO conversations_fts SELECT conversation_id,1,5,9,0,0,0,0,'[[6,1]]',null,'','','','bad',''
      FROM conversations_fts WHERE conversation_id='split' AND chunk_index=0;
    INSERT INTO conversations_fts SELECT conversation_id,-1,0,0,last_modified_time,step_count,0,1,null,null,'','','','',''
      FROM conversations_fts WHERE conversation_id='both' AND chunk_index=-1;
  `);
  a.db.close();
  const j = await job(home);
  const a1 = await agyPage(j, undefined, home);
  assert.equal(a1.gaps[0].code, "METADATA");
  assert.deepEqual(a1.rows, []);
  const a2 = await agyPage({ ...j, partition: "archive" }, undefined, home);
  assert.equal(a2.gaps[0].code, "MALFORMED");
  assert.deepEqual(
    a2.rows.map((r) => [r.threadId, r.text]),
    [["split", memory]],
  );
  assert.ok(a2.partial);
  const fix = new DatabaseSync(a.path);
  fix
    .prepare(
      "UPDATE conversations_fts SET user_step_byte_offsets='[[6,0]]', user_body=? WHERE conversation_id='split' AND chunk_index=1",
    )
    .run(standard);
  fix.close();
  const repaired = await agyPage(
    { ...j, partition: "archive" },
    undefined,
    home,
    a2.gaps[0].locator,
  );
  assert.deepEqual(
    repaired.rows.map((r) => r.text),
    [standard],
  );
  assert.equal(repaired.duplicates, 1);
  assert.deepEqual(repaired.gaps, []);
});

test("empty, unavailable, waiting for journal and duplicate native IDs in separate libraries remain distinct", async (t) => {
  const home = await setup(t);
  assert.equal(
    (await agyPage(await job(home), undefined, home)).gaps[0].code,
    "MISSING",
  );
  const a = fixture(home);
  a.db.close();
  const empty = await agyPage(await job(home), undefined, home);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.gaps, []);
  assert.equal(empty.partial, undefined);
  await writeFile(a.path + "-journal", "pending");
  assert.equal(
    (await agyPage(await job(home), undefined, home)).gaps[0].code,
    "JOURNAL",
  );
  await rm(a.path + "-journal");
  await rename(a.path, a.path + ".empty");
  const local = fixture(home),
    desktop = fixture(home, "antigravity");
  local.add("same");
  desktop.add("same");
  local.db.close();
  desktop.db.close();
  const j = await job(home);
  const p = await agyPage(j, undefined, home);
  const q = await agyPage({ ...j, cursor: p.next }, undefined, home);
  assert.notEqual(p.rows[0].sourceRef, q.rows[0].sourceRef);
  assert.equal(JSON.stringify(p).includes(home), false);
  const wrong = await agyPage(j, undefined, home, {
    ...p.rows[0].locator,
    name: "antigravity",
  });
  assert.deepEqual(wrong.rows, []);
});

test("cold WAL inspection leaves no journal, live WAL remains a visible gap", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.db.exec("PRAGMA journal_mode=WAL");
  a.add("one");
  const live = await agyPage(await job(home), undefined, home);
  assert.equal(live.gaps[0].code, "JOURNAL");
  a.db.close();
  const bytes = await readFile(a.path);
  const p = await agyPage(await job(home), undefined, home);
  assert.deepEqual(
    p.rows.map((r) => r.threadId),
    ["one"],
  );
  assert.deepEqual(await readFile(a.path), bytes);
  assert.deepEqual(await readdir(join(home, ".gemini", "antigravity-cli")), [
    "conversation_summaries.db",
  ]);
});
