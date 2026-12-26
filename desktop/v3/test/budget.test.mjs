import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  symlink,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { createBudget, installBudget } from "../budget.mjs";

const MB = 1024 ** 2;
const full = { code: "CAPACITY" };
async function fixture(t) {
  const dir = await mkdtemp(join(import.meta.dirname, ".budget-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = async (name, n) => {
    const p = join(dir, name);
    await writeFile(p, Buffer.alloc(n));
    return p;
  };
  return { dir, file, b: createBudget({ dir, capacity: 1 }) };
}
test("shared userData ignores caches, locks and unrelated projects, refresh is explicit", async (t) => {
  const { dir, file, b } = await fixture(t);
  await mkdir(join(dir, "Cache"));
  await file("Cache/data", 2 * MB);
  await file("notes", MB);
  await symlink("notes", join(dir, "SingletonLock"));
  await file("events.db", 100);
  for (const name of [
    "objects",
    "workspace",
    "learning-previews",
    "twin-private",
    "attempt-123abC",
  ]) {
    await mkdir(join(dir, name));
    await file(name + "/data", 20);
  }
  await b.check(MB - 200);
  assert.equal(b.status().usedBytes, 200);
  await assert.rejects(b.check(MB - 199), full);
  await file("objects/extra", MB);
  await b.check();
  await b.refresh();
  assert.equal(b.status().overLimit, true);
  await assert.rejects(b.check(), full);
});
test("concurrent reservations, partial failure and recovery without deletion", async (t) => {
  const { dir, b } = await fixture(t);
  await mkdir(join(dir, "workspace"));
  const target = join(dir, "workspace", "draft");
  const start = Promise.withResolvers(),
    end = Promise.withResolvers();
  const first = b.files([target], 700000, async () => {
    start.resolve();
    await end.promise;
    await writeFile(target, "中文");
    throw Error("interrupted");
  });
  await start.promise;
  await assert.rejects(
    b.files([target + "2"], 400000, () => assert.fail()),
    full,
  );
  end.resolve();
  await assert.rejects(first, /interrupted/);
  assert.equal(b.status().usedBytes, 6);
  assert.equal(b.status().reservedBytes, 0);
  assert.equal(await readFile(target, "utf8"), "中文");
  await b.files([target], MB, () => writeFile(target, Buffer.alloc(MB)), {
    essential: true,
  });
  await assert.rejects(b.check(), full);
  await b.files([target], 0, () => rm(target), { essential: true });
  assert.equal((await b.check()).usedBytes, 0);
});
test("copy uses the remaining space and releases unused reservation", async (t) => {
  const { b, file, dir } = await fixture(t);
  await file("events.db", MB - 500);
  const result = await b.prepare(
    { dir, work: {} },
    async ({ dir, limits }) => {
      assert.equal(dir, await realpath(dir));
      assert.equal(limits.maxBytes, 500);
      await assert.rejects(b.check(), full);
      const cwd = await mkdtemp(join(dir, "attempt-"));
      await writeFile(join(cwd, "doc"), "abc");
      return { cwd, usage: { bytes: 3 } };
    },
    MB,
  );
  assert.equal(result.usage.bytes, 3);
  assert.equal(b.status().remainingBytes, 497);
  await assert.rejects(
    b.prepare(
      { dir },
      async () => {
        throw Object.assign(Error(), { code: "COPY_BUDGET" });
      },
      MB,
    ),
    full,
  );
  assert.equal(b.status().reservedBytes, 0);
  await b.refresh();
  assert.equal(b.status().remainingBytes, 497);
});
test("draft and import blocked at capacity, acceptance, revoke, pause and settings work", async (t) => {
  const { dir, file } = await fixture(t);
  await file("events.db", MB);
  let capacity = 1;
  const records = new Map();
  const ctx = {
    dir,
    settings: () => ({ capacity }),
    views: [],
    dispose: [],
    db: { get: (key) => records.get(key) },
    save: async (k, v) => {
      records.set(k, v);
      if (k === "settings") capacity = v.capacity;
      return v;
    },
  };
  const b = installBudget(ctx);
  await b.flush();
  for (const [key, value] of [
    ["work:1", { status: "draft" }],
    ["project:p", {}],
    ["learning:i", { status: "queued" }],
  ])
    await assert.rejects(ctx.save(key, value), full);
  assert.equal(records.size, 0);
  await ctx.save("work:2", { status: "done" });
  await ctx.save("learning:i", { status: "paused" });
  await ctx.save("learning:i", { status: "revoked" });
  await ctx.save("learning:r", { type: "receipt" });
  await ctx.save("settings", { capacity: 2 });
  await ctx.save("work:1", { status: "draft" });
  assert.equal(ctx.views[0]().budget.remainingBytes, MB);
  assert.equal(records.get("learning:i").status, "revoked");
  await ctx.dispose[0]();
});
test("managed links fail closed, read-only never invokes a file writer", async (t) => {
  const { dir, file, b } = await fixture(t);
  await file("other", 23);
  await symlink("other", join(dir, "workspace"));
  await assert.rejects(b.check(), { code: "CAPACITY_UNKNOWN" });
  assert.equal(b.status().usedBytes, null);
  const ro = createBudget({ dir, capacity: 1, readOnly: () => true });
  await assert.rejects(
    ro.files([join(dir, "events.db")], 0, () => assert.fail(), {
      essential: true,
    }),
    { code: "READ_ONLY" },
  );
});

test("journal counts SQLite sidecars, deduplicated objects and bytes left after CAS errors", async (t) => {
  const { dir, b } = await fixture(t);
  await mkdir(join(dir, "objects"));
  const { createHash } = await import("node:crypto");
  const write = async (key, value, expected) => {
    const payload = JSON.stringify(value);
    const ref = createHash("sha256").update(payload).digest("hex");
    await writeFile(join(dir, "objects", ref), payload);
    if (expected === 99) throw Error("conflict");
    await writeFile(join(dir, "events.db-journal"), Buffer.alloc(12312));
    await writeFile(join(dir, "events.db"), Buffer.alloc(16384));
  };
  const put = (goal, rev) =>
    b.save(write, () => undefined, ["work:1", { status: "draft", goal }, rev]);
  await put("演示", 0);
  assert.equal(
    b.status().usedBytes,
    12312 +
      16384 +
      Buffer.byteLength(JSON.stringify({ status: "draft", goal: "演示" })),
  );
  const initial = b.status().usedBytes;
  await put("演示", 1);
  assert.equal(b.status().usedBytes, initial);
  await assert.rejects(put("冲突", 99), /conflict/);
  const settled = b.status().usedBytes;
  assert.ok(settled > initial);
  await b.refresh();
  assert.equal(b.status().usedBytes, settled);
});

test("a control write during the cold scan cannot reject the first draft or hide its cost", async (t) => {
  const { dir, b, file } = await fixture(t);
  await mkdir(join(dir, "objects"));
  await Promise.all(
    Array.from({ length: 256 }, (_, i) => file("objects/" + i, 128)),
  );
  const db = join(dir, "events.db");
  const scan = b.refresh().then(
    () => null,
    (e) => e.code,
  );
  let writes = 0;
  await b.files(
    [db],
    1024,
    async () => {
      writes++;
      await writeFile(db, Buffer.alloc(1024));
    },
    { essential: true },
  );
  // Deliberately no wait for the stale scan before the first guarded save.
  await b.files([join(dir, "objects", "draft")], 5, async () => {
    writes++;
    await file("objects/draft", 5);
  });
  assert.ok([null, "CAPACITY_BUSY"].includes(await scan));
  assert.equal(writes, 2);
  assert.equal(b.status().usedBytes, 256 * 128 + 1024 + 5);
  await assert.rejects(b.check(MB - 256 * 128), full);
});
