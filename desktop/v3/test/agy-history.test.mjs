import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  link,
  mkdtemp,
  readFile,
  writeFile,
  symlink,
  rm,
  rename,
  readdir,
  stat,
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

test("a checkpointed WAL with a 32 KiB shared index is readable without touching any live file", async (t) => {
  const home = await setup(t);
  const a = fixture(home);
  t.after(() => a.db.close());
  a.db.exec("PRAGMA journal_mode=WAL");
  a.add("checkpointed");
  a.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const files = ["", "-wal", "-shm"].map((suffix) => a.path + suffix);
  async function state() {
    return Promise.all(
      files.map(async (file) => {
        const { ino, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
        return { ino, mtimeNs, ctimeNs, bytes: await readFile(file) };
      }),
    );
  }
  const before = await state();
  assert.equal(before[1].bytes.length, 0);
  assert.equal(before[2].bytes.length, 32768);
  const j = await job(home);
  assert.ok(j.indexes[0].sourceRef);
  const p = await agyPage(j, undefined, home);
  assert.deepEqual(
    p.rows.map((r) => r.text),
    [memory],
  );
  assert.deepEqual(p.gaps, []);
  assert.deepEqual(await agyGrants(home), j.indexes);
  assert.deepEqual(await state(), before);
  a.add("uncheckpointed");
  const live = await agyPage(j, undefined, home);
  assert.deepEqual(live.rows, []);
  assert.equal(live.gaps[0].code, "JOURNAL");
  assert.equal((await agyGrants(home))[0].sourceRef, undefined);
});

test("unsafe sidecars and writable or aliased indexes never confer a grant", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("one");
  a.db.close();
  const denied = async () => {
    const j = await job(home);
    assert.equal(j.indexes[0].sourceRef, undefined);
    const page = await agyPage(j, undefined, home);
    assert.deepEqual(page.rows, []);
    assert.ok(page.partial);
  };
  const other = join(home, "empty");
  await writeFile(other, "");
  for (const suffix of ["-shm", "-wal", "-journal"]) {
    await symlink(other, a.path + suffix);
    await denied();
    await rm(a.path + suffix);
    await link(other, a.path + suffix);
    await denied();
    await rm(a.path + suffix);
  }
  await writeFile(a.path + "-shm", "bad");
  await denied();
  await rm(a.path + "-shm");
  await link(a.path, a.path + ".copy");
  await denied();
  await rm(a.path + ".copy");
  await chmod(a.path, 0o666);
  await denied();
  await chmod(a.path, 0o600);
  await chmod(join(home, ".gemini"), 0o777);
  await denied();
});

test("in-flight grants are value-bound, and stripping locator or cursor bindings never widens a read", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  for (let i = 0; i < 13; i++) a.add("t" + i);
  a.db.close();
  const j = { ...(await job(home)), id: "local", batch: "batch", grantRev: 1 };
  const page = await agyPage(j, undefined, home);
  const pending = Array.from({ length: 8 }, (_, i) => {
    const changing = structuredClone(j);
    const reading = agyPage(changing, undefined, home);
    if (i % 3 === 0) changing.grantRev++;
    else if (i % 3 === 1) changing.indexes[0].stamp = "replaced";
    else changing.localOwner = true;
    return reading;
  });
  for (const result of await Promise.all(pending)) {
    assert.equal(result.gaps[0]?.code, "SOURCE");
    assert.deepEqual(result.rows, []);
  }
  const locator = page.rows[0].locator;
  for (const key of ["binding", "sourceRef", "summaryRef", "snapshotRef"]) {
    const result = await agyPage(j, undefined, home, {
      ...locator,
      [key]: undefined,
    });
    assert.deepEqual(result.rows, []);
  }
  const cursor = { ...page.next, binding: undefined };
  assert.deepEqual((await agyPage({ ...j, cursor }, undefined, home)).rows, []);
  assert.deepEqual(
    (await agyPage({ ...j, localOwner: true }, undefined, home, locator)).rows,
    [],
  );
  const confirmed = await agyPage({ ...j, localOwner: true }, undefined, home);
  assert.ok(confirmed.rows.length);
  assert.ok(
    confirmed.rows.every(
      (r) => r.localOwnerEligible && r.ownerVerified === false,
    ),
  );
});

const modified = 1700000000000;
const indexed = modified - 1000;
const nanos = (ms) => BigInt(ms) * 1000000n;
const sqlTime = (ms) =>
  new Date(ms).toISOString().replace("T", " ").replace("Z", "000000+00:00");
function nativeMetadata(db) {
  db.exec(`
    ALTER TABLE conversation_summaries ADD COLUMN last_user_input_time TEXT;
    ALTER TABLE conversation_summaries ADD COLUMN last_user_input_step_index INTEGER;
    ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT;
  `);
  return (
    id,
    {
      at = indexed,
      last = at,
      user = indexed - 500,
      step = -1,
      folders = [],
    } = {},
  ) => {
    db.prepare(
      `UPDATE conversation_summaries SET last_modified_time=?,last_user_input_time=?,
      last_user_input_step_index=?,workspace_uris=? WHERE conversation_id=?`,
    ).run(sqlTime(modified), sqlTime(user), step, JSON.stringify(folders), id);
    db.prepare(
      `UPDATE conversations_fts SET last_modified_time=?,last_step_created_at=?
      WHERE conversation_id=? AND chunk_index=-1`,
    ).run(nanos(at), nanos(last), id);
  };
}

test("native user and step clocks bound completed indexed input, with missing tails still retryable", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("idle", false, [memory, standard]);
  a.add("short", false, [memory], { steps: 12 });
  a.add("tail", true, [memory, standard]);
  const set = nativeMetadata(a.db);
  set("idle", { step: 2 });
  set("short", { last: indexed - 500 });
  set("tail");
  a.db.exec(
    "UPDATE conversations_fts SET chunk_last_step=6 WHERE conversation_id='tail' AND chunk_index=0",
  );
  a.db.close();
  const j = await job(home);
  const first = await agyPage(j, undefined, home);
  assert.deepEqual(
    first.rows.map((r) => [r.threadId, r.turnId, r.at, r.text]),
    [
      ["idle", "0", indexed, memory],
      ["idle", "2", indexed, standard],
      ["short", "0", indexed, memory],
    ],
  );
  assert.deepEqual(
    first.gaps.map((g) => [g.threadId, g.code]),
    [["short", "INDEX_LAG"]],
  );
  const archive = await agyPage(
    { ...j, partition: "archive" },
    undefined,
    home,
  );
  assert.deepEqual(
    archive.rows.map((r) => r.text),
    [memory, standard],
  );
  assert.equal(archive.gaps[0].code, "INDEX_LAG");
  const retry = first.gaps[0].locator;
  assert.equal(retry.covered.length, 1);
  assert.ok(!JSON.stringify(retry).includes(memory));
  const db = new DatabaseSync(a.path);
  db.exec(`
    UPDATE conversations_fts SET step_count=12,last_modified_time=${nanos(modified)} WHERE chunk_index=-1 AND conversation_id='short';
    UPDATE conversations_fts SET chunk_last_step=11 WHERE chunk_index=0 AND conversation_id='short';
  `);
  const repaired = await agyPage(j, undefined, home, retry);
  assert.equal(repaired.duplicates, 1);
  assert.deepEqual(repaired.rows, []);
  assert.deepEqual(repaired.gaps, []);
  db.exec(
    "UPDATE conversations_fts SET user_body='changed' WHERE chunk_index=0 AND conversation_id='short'",
  );
  db.close();
  const changed = await agyPage(j, undefined, home, retry);
  assert.equal(changed.gaps[0].code, "CHANGED");
  assert.deepEqual(changed.rows, []);
  const stripped = await agyPage(j, undefined, home, { ...retry, covered: [] });
  assert.deepEqual(stripped.rows, []);
  assert.equal(stripped.gaps[0].code, "SOURCE");
});

test("unwitnessed lag, zero-step placeholders and contradictory or future clocks cannot supply evidence", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  const cases = [
    ["unknown", { last: 0 }],
    ["unindexed", { user: indexed + 1 }],
    ["later", { last: indexed + 1 }],
    ["ahead", { at: modified + 1 }],
    ["truncated", {}, 5],
    ["empty", { at: 0, last: 0 }, 0],
    ["userIndex", { step: 5 }],
    ["afterLast", { last: indexed - 600 }],
    ["stale", { at: modified, user: modified + 1 }],
    ["unparsed", {}],
    ["precision", {}],
  ];
  for (const [id, , steps] of cases) a.add(id, false, [memory], { steps });
  const set = nativeMetadata(a.db);
  for (const [id, options] of cases) set(id, options);
  a.db.exec(`
    UPDATE conversations_fts SET step_count=0 WHERE conversation_id='empty' AND chunk_index=-1;
    DELETE FROM conversations_fts WHERE conversation_id='empty' AND chunk_index>=0;
    UPDATE conversation_summaries SET last_user_input_time='invalid' WHERE conversation_id='unparsed';
  `);
  a.db
    .prepare(
      "UPDATE conversation_summaries SET last_user_input_time=? WHERE conversation_id='precision'",
    )
    .run(sqlTime(indexed).replace("000000+", "000001+"));
  a.db.close();
  const page = await agyPage(await job(home), undefined, home);
  assert.deepEqual(page.rows, []);
  assert.equal(page.gaps.length, cases.length);
});

test("only local top-level user rows are eligible for explicit confirmation and only one unambiguous folder binds", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  const folders = [
    ["file:///work/My%20Folder/"],
    ["/work/project"],
    ["file:///a", "file:///b"],
    ["file://elsewhere/share"],
    ["file:///work/%2e%2e/secrets"],
    ["relative"],
    ["file:///work/a%00b"],
    ["file:///work/path?select=other"],
    [],
  ];
  for (const [i] of folders.entries()) a.add("folder" + i);
  a.add("shared");
  a.add("child", false, [memory], { spawner: "first" });
  a.add("unknown");
  a.add("archive", true);
  const set = nativeMetadata(a.db);
  for (const [i, uris] of folders.entries())
    set("folder" + i, { at: modified, folders: uris });
  set("archive", { at: modified, folders: ["file:///work/archive"] });
  a.db.exec(`
    ALTER TABLE conversation_summaries ADD COLUMN is_shared INTEGER DEFAULT 0;
    UPDATE conversation_summaries SET is_shared=1 WHERE conversation_id='shared';
    UPDATE conversation_summaries SET source=NULL WHERE conversation_id='unknown';
    UPDATE conversations_fts SET workspace='/not-a-binding',project='guess' WHERE chunk_index=-1;
  `);
  a.db.close();
  const j = await job(home);
  const current = await agyPage(j, undefined, home);
  assert.deepEqual(
    current.rows.map((r) => r.cwd),
    ["/work/My Folder", "/work/project", ...Array(7).fill(undefined)],
  );
  assert.deepEqual(current.excluded, { foreign: 2, child: 1 });
  const archive = await agyPage(
    { ...j, partition: "archive" },
    undefined,
    home,
  );
  assert.equal(archive.rows[0].cwd, "/work/archive");
  for (const row of [...current.rows, ...archive.rows]) {
    assert.equal(row.ownerVerified, false);
    assert.equal(row.localOwnerEligible, true);
    assert.ok(!JSON.stringify(row.locator).includes("/work"));
  }
});

test("undated native placeholders cannot be dated by the file or by a conflicting FTS entry", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("empty", false, [memory], { steps: 0 });
  a.add("conflict", false, [memory], { steps: 0 });
  const set = nativeMetadata(a.db);
  set("empty", { at: 0 });
  set("conflict");
  a.db.exec(`
    UPDATE conversation_summaries SET last_modified_time='0001-01-01 00:00:00+00:00',
      last_user_input_time='0001-01-01 00:00:00+00:00';
    UPDATE conversations_fts SET step_count=0 WHERE conversation_id='empty' AND chunk_index=-1;
    DELETE FROM conversations_fts WHERE conversation_id='empty' AND chunk_index>=0;
  `);
  a.db.close();
  const page = await agyPage(await job(home), undefined, home);
  assert.deepEqual(page.rows, []);
  assert.deepEqual(
    page.gaps.map((g) => [g.code, g.locator]),
    [
      ["UNDATED", undefined],
      ["UNDATED", undefined],
    ],
  );
  assert.ok(page.partial);
});

test("an independent parent link or changed project prevents ownership and repair across scopes", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("linked");
  a.add("short", false, [memory], { steps: 12 });
  const set = nativeMetadata(a.db);
  set("linked");
  set("short", { folders: ["file:///project"] });
  a.db.exec(`
    CREATE TABLE conversation_parents(conversation_id TEXT, parent_id TEXT);
    INSERT INTO conversation_parents VALUES ('linked','parent');
  `);
  a.db.close();
  const j = await job(home);
  const page = await agyPage(j, undefined, home);
  assert.deepEqual(
    page.rows.map((r) => r.threadId),
    ["short"],
  );
  assert.deepEqual(page.excluded, { child: 1 });
  const db = new DatabaseSync(a.path);
  db.exec(
    `UPDATE conversation_summaries SET workspace_uris='["file:///other"]' WHERE conversation_id='short'`,
  );
  db.close();
  const changed = await agyPage(j, undefined, home, page.gaps[0].locator);
  assert.deepEqual(changed.rows, []);
  assert.equal(changed.gaps[0].code, "CHANGED");
});

test("exact rechecks require the captured snapshot, including older summary anchors", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("stable");
  const set = nativeMetadata(a.db);
  set("stable", { at: modified });
  a.db.close();
  const j = await job(home);
  const { rows } = await agyPage(j, undefined, home);
  const { locator } = rows[0];
  const older = {
    ...locator,
    summaryRef: createHash("sha256")
      .update(JSON.stringify(["stable", sqlTime(modified), 10]))
      .digest("hex"),
  };
  const exact = await agyPage(j, undefined, home, older);
  assert.deepEqual(
    exact.rows.map((r) => r.text),
    [memory],
  );
  const mismatch = await agyPage(j, undefined, home, {
    ...locator,
    snapshotRef: "0".repeat(64),
  });
  assert.deepEqual(mismatch.rows, []);
  const db = new DatabaseSync(a.path);
  db.exec(
    "UPDATE conversations_fts SET user_body='replacement' WHERE chunk_index=0",
  );
  db.close();
  for (const changed of [
    locator,
    { ...locator, snapshotRef: (await agyGrants(home))[0].stamp },
    { ...locator, retry: true },
    { ...locator, retry: true, covered: [] },
    { ...older, retry: true, covered: [] },
  ]) {
    assert.deepEqual((await agyPage(j, undefined, home, changed)).rows, []);
  }
});

test("a truncated database or inconsistent SQLite journal flags fail closed without disk repair", async (t) => {
  const home = await setup(t),
    a = fixture(home);
  a.add("original");
  a.db.close();
  const bytes = await readFile(a.path);
  const badHeader = Buffer.from(bytes);
  badHeader[19] = 2;
  for (const invalid of [badHeader, bytes.subarray(0, bytes.length - 4096)]) {
    await writeFile(a.path, invalid);
    const p = await agyPage(await job(home), undefined, home);
    assert.deepEqual(p.rows, []);
    assert.ok(p.partial);
    assert.deepEqual(await readFile(a.path), invalid);
  }
});

test("range catalog uses native activity and partitions and never projects FTS text", async (t) => {
  const { agyHistorySource } = await import("../agy-history.mjs");
  const home = await setup(t);
  const a = fixture(home);
  a.add("fresh");
  a.add("old", true);
  a.add("missing", false, [memory], { missing: true });
  a.db
    .exec(`UPDATE conversations_fts SET last_step_created_at=1699900000000000000
    WHERE chunk_index=-1 AND conversation_id='old';
    UPDATE conversations_fts SET agent_step_byte_offsets='[[1,0]]'
    WHERE chunk_index=0 AND conversation_id='old'`);
  a.db.close();
  const source = agyHistorySource(home);
  const options = { cutoff: Date.now() };
  const list = await source.list(options);
  assert.deepEqual(
    list.gaps.map((g) => g.code),
    ["METADATA"],
  );
  assert.deepEqual(
    list.sessions.map((s) => [s.id, s.archived, s.at]),
    [
      ["fresh", false, null],
      ["old", true, 1699900000000],
    ],
  );
  assert.doesNotMatch(JSON.stringify(list), /冒充标题|以后|助手|\.gemini/);
  const body = await source.readRange(list.sessions[1], options);
  assert.deepEqual(body.gaps, []);
  assert.deepEqual(
    body.rows.map((row) => [row.actor, row.index]),
    [
      ["user", 0],
      ["assistant", 1],
    ],
  );
  const incomplete = await source.readRange(list.sessions[0], options);
  assert.equal(incomplete.gaps[0].code, "MALFORMED");
  assert.deepEqual(
    (await source.readRange({ ...list.sessions[1], archived: false }, options))
      .rows,
    [],
  );
  const db = new DatabaseSync(a.path);
  db.exec(
    "UPDATE conversations_fts SET user_body='changed' WHERE chunk_index=0",
  );
  db.close();
  assert.equal(
    (await source.readRange(list.sessions[1], options)).gaps[0].code,
    "CHANGED",
  );
});
