import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { migrateWorkspace, verifyWorkspace } from "../workspace.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const get = (path) => fs.readFile(path, "utf8");
async function fixture(t) {
  const base = await fs.mkdtemp(join(import.meta.dirname, ".ws-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const from = join(base, "old"),
    to = join(base, "new");
  for (const path of [
    from,
    to,
    join(from, "objects"),
    join(from, "workspace/memory"),
    join(from, "workspace/standards"),
    join(from, "twin-private"),
  ])
    await fs.mkdir(path, { recursive: true, mode: 0o700 });
  await fs.writeFile(
    join(from, "twin-private/fingerprint"),
    Buffer.alloc(32, 1),
  );
  const path = join(from, "events.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE events(seq INTEGER PRIMARY KEY, owner TEXT, scope TEXT, stream TEXT, rev INTEGER, payload TEXT)",
  );
  db.close();
  async function add(stream, value) {
    const text = JSON.stringify(value),
      ref = hash(text);
    await fs.writeFile(join(from, "objects", ref), text);
    const db = new DatabaseSync(path);
    try {
      db.prepare(
        "INSERT INTO events(owner,scope,stream,rev,payload) SELECT 'local','local',?,count(*)+1,? FROM events WHERE stream=?",
      ).run(stream, JSON.stringify({ v: 1, ref }), stream);
    } finally {
      db.close();
    }
    return join(from, "objects", ref);
  }
  const settings = await add("settings", { language: "zh" });
  const migrate = (options = {}) =>
    migrateWorkspace({ from, to, expectedSettingsRev: 1, ...options });
  return { base, from, to, add, settings, migrate };
}

test("closed store, verified manifest, preserved Markdown, drafts, snapshots, old store and excluded caches", async (t) => {
  const { from, to, add, migrate } = await fixture(t);
  const file = randomUUID(),
    ref = randomUUID() + ".json",
    text = "中文\r\n";
  const snapshot = JSON.stringify({ text });
  await fs.writeFile(join(from, "workspace/memory", file + ".md"), text);
  await fs.writeFile(join(from, "twin-private", ref), snapshot);
  await add("item:1", {
    kind: "memory",
    file,
    versions: [{ ref, hash: hash(snapshot), digest: hash(text) }],
  });
  await add("work:1", { status: "draft", goal: "example" });
  for (const folder of [
    "Cache",
    "Code Cache",
    "learning-previews",
    "Local Storage",
  ]) {
    await fs.mkdir(join(from, folder));
    await fs.writeFile(join(from, folder, "ignored"), "cache");
  }
  await fs.symlink("synthetic-lock", join(from, "SingletonLock"));
  const receipt = await migrate();
  assert.equal(receipt.dir, to);
  assert.equal(receipt.seq, 3);
  assert.equal(receipt.settingsRev, 1);
  assert.equal(
    await verifyWorkspace(JSON.parse(JSON.stringify(receipt))),
    true,
  );
  assert.deepEqual((await fs.readdir(to)).sort(), [
    "events.db",
    "objects",
    "twin-private",
    "workspace",
  ]);
  for (const item of receipt.manifest) {
    const original = join(from, item.path),
      dest = join(to, item.path);
    assert.notEqual((await fs.stat(original)).ino, (await fs.stat(dest)).ino);
    if (item.type === "file") {
      assert.equal(hash(await fs.readFile(original)), item.sha256);
      assert.equal(hash(await fs.readFile(dest)), item.sha256);
      assert.equal((await fs.stat(dest)).mode & 0o077, 0);
    }
  }
  assert.equal(await get(join(from, "learning-previews/ignored")), "cache");
  await fs.writeFile(join(to, "workspace/memory", file + ".md"), "edit");
  await assert.rejects(verifyWorkspace(receipt));
  assert.equal(await get(join(from, "workspace/memory", file + ".md")), text);
});

test("must choose an empty, existing, disjoint directory without links", async (t) => {
  const { base, from, to, migrate } = await fixture(t);
  await assert.rejects(migrate({ to: from }), {
    code: "OVERLAPPING_WORKSPACES",
  });
  await assert.rejects(migrate({ to: join(from, "objects") }), {
    code: "OVERLAPPING_WORKSPACES",
  });
  await assert.rejects(migrate({ to: base }), {
    code: "OVERLAPPING_WORKSPACES",
  });
  await assert.rejects(migrate({ to: "relative" }), {
    code: "INVALID_DIRECTORY",
  });
  await assert.rejects(migrate({ to: join(base, "missing") }), {
    code: "ENOENT",
  });
  await fs.symlink(to, join(base, "alias"), "dir");
  await assert.rejects(migrate({ to: join(base, "alias") }));
  await fs.writeFile(join(to, ".DS_Store"), "existing");
  await assert.rejects(migrate(), { code: "DESTINATION_NOT_EMPTY" });
  assert.equal(await get(join(to, ".DS_Store")), "existing");
});

test("stale settings, busy journal, unfinished copies, unknown top-level data and limits leave old source intact", async (t) => {
  const { from, to, settings, migrate } = await fixture(t);
  const original = await get(settings);
  await assert.rejects(migrate({ expectedSettingsRev: 0 }), {
    code: "STALE_SETTINGS",
  });
  await assert.rejects(migrate({ maxBytes: 10 }), { code: "WORKSPACE_LIMIT" });
  for (const [name, code] of [
    ["events.db-wal", "JOURNAL_BUSY"],
    ["events.db-journal", "JOURNAL_BUSY"],
    ["attempt-abc", "OUTSTANDING_COPY"],
    ["unexpected", "UNKNOWN_WORKSPACE_DATA"],
  ]) {
    const path = join(from, name);
    await fs.writeFile(path, "data");
    await assert.rejects(migrate(), { code });
    await fs.unlink(path);
  }
  assert.equal(await get(settings), original);
  assert.deepEqual(await fs.readdir(to), []);
});

for (const [key, value, code] of [
  [
    "work:1",
    { status: "done", copy: { cwd: "/synthetic" } },
    "PATH_DEPENDENCY",
  ],
  [
    "work:1",
    { status: "done", receipt: { recovery: "/synthetic" } },
    "PATH_DEPENDENCY",
  ],
  ["work:1", { status: "active" }, "WORK_BUSY"],
  ["item:1", { kind: "memory", pending: {} }, "INVALID_ITEM"],
  ["learning:1", { files: [{ path: "/synthetic/sample" }] }, "PATH_DEPENDENCY"],
  ["learning:1", { status: "queued" }, "LEARNING_BUSY"],
]) {
  test(
    "reject incompatible " + key + " " + JSON.stringify(value),
    async (t) => {
      const { to, add, migrate } = await fixture(t);
      await add(key, value);
      await assert.rejects(migrate(), { code });
      assert.deepEqual(await fs.readdir(to), []);
    },
  );
}

test("embedded source paths, project overlap and broken version refs fail closed", async (t) => {
  const { from, to, base, add, migrate } = await fixture(t);
  const doc = join(from, "workspace/memory/draft.md");
  await fs.writeFile(doc, "link " + from + "/workspace");
  await assert.rejects(migrate(), { code: "PATH_DEPENDENCY" });
  await fs.unlink(doc);
  await add("project:1", { roots: [base] });
  await assert.rejects(migrate(), { code: "PROJECT_OVERLAP" });
  assert.deepEqual(await fs.readdir(to), []);
});

test("reject missing, corrupt, symlinked and hard-linked data", async (t) => {
  const { settings, base, to, migrate } = await fixture(t);
  const other = join(base, "external");
  await fs.link(settings, other);
  await assert.rejects(migrate(), { code: "UNSAFE_FILE" });
  await fs.unlink(settings);
  await fs.symlink(other, settings);
  await assert.rejects(migrate(), { code: "UNSAFE_FILE" });
  await fs.unlink(settings);
  await assert.rejects(migrate(), { code: "INVALID_REFERENCE" });
  await fs.writeFile(settings, "{}");
  await assert.rejects(migrate(), { code: "OBJECT_MISMATCH" });
  assert.deepEqual(await fs.readdir(to), []);
});

test("mid-copy addition in destination is never merged, deleted or overwritten", async (t) => {
  const { from, to, migrate } = await fixture(t);
  const open = fs.open;
  const mock = t.mock.method(fs, "open", async (path, ...args) => {
    if (path === join(to, "events.db"))
      await fs.writeFile(join(to, "foreign"), "other");
    return open(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(migrate(), { code: "UNKNOWN_WORKSPACE_DATA" });
    assert.deepEqual(await fs.readdir(to), ["foreign"]);
    assert.equal(await get(join(to, "foreign")), "other");
    assert.ok((await fs.stat(join(from, "events.db"))).size);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test("V3.2 verifies adjacent topic sections and snapshots independently during workspace move", async (t) => {
  const { base, to } = await fixture(t);
  const from = await fs.mkdtemp(join(base, "v32-"));
  const migrate = (opts = {}) => migrateWorkspace({ from, to, ...opts });
  const { openJournal } = await import("../journal.mjs");
  const { installCognitiveStore } = await import("../cognitive-store.mjs");
  const db = await openJournal(from);
  await fs.mkdir(join(from, "twin-private"), { recursive: true, mode: 0o700 });
  await fs.writeFile(
    join(from, "twin-private/fingerprint"),
    Buffer.alloc(32, 1),
  );
  let path;
  try {
    const store = await installCognitiveStore({
      dir: from,
      db,
      save: db.save,
      dispose: [],
      views: [],
    });
    await store.ready;
    for (const id of ["one", "two"]) {
      const result = await store.commit({
        item: {
          itemId: id,
          kind: "memory",
          topic: "城市",
          body: "住在上海" + id,
          scope: "global",
          maturity: "active",
          category: "fact",
        },
        baseVersion: 0,
      });
      path = result.path;
    }
    await store.close();
  } finally {
    await db.close();
  }
  const before = await get(join(from, path));
  await fs.writeFile(join(from, path), before.replace("上海one", "苏州one"));
  await assert.rejects(migrate(), /ITEM_CONFLICT/);
  await fs.writeFile(join(from, path), before);
  const target = await fs.mkdtemp(join(to, "candidate-"));
  await migrate({ to: target });
  assert.equal(await get(join(target, path)), before);
});
