import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { openJournal } from "../journal.mjs";
import { createCognitiveStore } from "../cognitive-store.mjs";

async function setup(t) {
  const dir = fs.mkdtempSync(join(import.meta.dirname, ".store-perf-"));
  const db = await openJournal(dir);
  const ctx = { dir, db, save: db.save };
  const store = await createCognitiveStore(ctx);
  t.after(async () => {
    await store.close();
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await store.ready;
  const add = async (itemId, scope, baseVersion = 0) =>
    store.commit({
      item: {
        itemId,
        kind: "memory",
        category: "fact",
        topic: "城市",
        scope,
        body: "我住在上海",
        maturity: "active",
      },
      baseVersion,
    });
  await add("common", "global");
  await add("first", "project/a");
  await add("second", "project/b");
  return { dir, ctx, store, add };
}

test("rebuild reads each topic once, detail and history read each verified snapshot once", async (t) => {
  const { store, dir } = await setup(t);
  const opens = [];
  const open = fs.openSync;
  try {
    fs.openSync = function (path, ...args) {
      if (
        typeof path === "string" &&
        path.startsWith(dir) &&
        /\/(memory|twin-private)\/.+\.md$/.test(path)
      )
        opens.push(path);
      return open(path, ...args);
    };
    syncBuiltinESMExports();
    await store.rebuild();
    assert.equal(opens.length, 3);
    assert.equal(new Set(opens).size, 3);
    opens.length = 0;
    const detail = store.detail("first");
    assert.equal(opens.length, 2);
    opens.length = 0;
    const history = store.history({ scope: "project/a", itemId: "first" });
    assert.equal(history.items[0].text, detail.text);
    assert.equal(opens.length, 2);
  } finally {
    fs.openSync = open;
    syncBuiltinESMExports();
  }
});

test("scope changes recheck permissions, same-size edits, duplicate IDs and moves", async (t) => {
  const { store, dir, ctx, add } = await setup(t);
  const ids = (projectId) =>
    store
      .lookup({ projectId, query: "上海", matchedOnly: true })
      .map((x) => x.id)
      .sort();
  assert.deepEqual(ids("a"), ["common", "first"]);
  assert.deepEqual(ids("b"), ["common", "second"]);
  ctx.cognitiveReadBlocked = (id) => id === "first";
  assert.deepEqual(ids("a"), ["common"]);
  delete ctx.cognitiveReadBlocked;
  assert.deepEqual(ids("a"), ["common", "first"]);
  const path = join(dir, store.detail("first").path);
  const prev = fs.statSync(path);
  const text = fs.readFileSync(path, "utf8");
  fs.writeFileSync(path, text.replace("上海", "北京"));
  fs.utimesSync(path, prev.atime, prev.mtime);
  assert.deepEqual(ids("a"), ["common"]);
  assert.deepEqual(ids("b"), ["common", "second"]);
  assert.deepEqual(ids("a"), ["common"]);
  fs.writeFileSync(path, text);
  fs.writeFileSync(path + ".md", text);
  assert.deepEqual(ids("a"), ["common"]);
  fs.unlinkSync(path + ".md");
  assert.deepEqual(ids("a"), ["common", "first"]);
  await add("first", "project/b", 1);
  await store.rebuild();
  assert.deepEqual(ids("a"), ["common"]);
  assert.deepEqual(ids("b"), ["common", "first", "second"]);
  assert.deepEqual(
    store
      .list()
      .map((x) => x.id)
      .sort(),
    ["common", "first", "second"],
  );
});
