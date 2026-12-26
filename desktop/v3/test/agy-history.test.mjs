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
