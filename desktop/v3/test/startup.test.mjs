import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { openJournal, hash } from "../journal.mjs";
import { runtime } from "../runtime.mjs";
import { installBudget, scanBudget } from "../budget.mjs";

async function fixture(t) {
  const dir = mkdtempSync(join(import.meta.dirname, ".startup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = await openJournal(dir);
  await db.close();
  return dir;
}

// Real SQLite and content files. Reuse one object for repeated events unless
// the test needs enough distinct historical objects to exercise a helper.
function seed(dir, count = 4100, distinct = false) {
  const sql = new DatabaseSync(join(dir, "events.db"));
  const insert = sql.prepare(
    "INSERT INTO events(owner,scope,stream,rev,event_key,kind,at_ms,payload) VALUES ('local','local',?,?,?,'save',1,?)",
  );
  const put = (stream, rev, value) => {
    const text = JSON.stringify(value),
      ref = hash(text);
    const path = join(dir, "objects", ref);
    if (!existsSync(path)) writeFileSync(path, text);
    insert.run(
      stream,
      rev,
      stream + "-" + rev,
      JSON.stringify({
        v: 1,
        ref,
        digest: hash(JSON.stringify([stream, ref, "save", rev - 1])),
      }),
    );
    return path;
  };
  try {
    sql.exec("BEGIN");
    let past;
    for (let i = 1; i <= count; i++)
      past = put("work:a", i, {
        id: "a",
        goal: "old" + (distinct ? i : ""),
        status: "draft",
      });
    for (let i = 0; i < 64; i++)
      put("work:" + i, 1, { id: String(i), goal: "task " + i, status: "done" });
    put("work:63", 2, { id: "63", goal: "  ", status: "draft" });
    put("work:62", 2, { id: "62", goal: "replacement", status: "waiting" });
    const current = put("work:a", count + 1, {
      id: "a",
      goal: "新".repeat(101),
      status: "active",
      messages: ["private"],
    });
    put("item:one", 1, { goal: "not a work title" });
    sql.exec("COMMIT");
    return { past, current };
  } finally {
    sql.close();
  }
}

test("preview is the 50 newest distinct nonblank current works, verified and title-only", async (t) => {
  const dir = await fixture(t);
  seed(dir);
  const seen = [];
  const db = await openJournal(dir, (rows) => seen.push(rows));
  try {
    assert.equal(db.error, "");
    assert.equal(seen.length, 1);
    const rows = seen[0];
    assert.equal(rows.length, 50);
    assert.deepEqual(rows[0], {
      seq: db.seq - 1,
      goal: "新".repeat(100),
      status: "active",
    });
    assert.deepEqual(
      rows.slice(1).map((r) => r.goal),
      [
        "replacement",
        ...Array.from({ length: 48 }, (_, i) => "task " + (61 - i)),
      ],
    );
    assert.equal(db.get("work:a").goal.length, 101);
    assert.equal(db.get("work:63").goal, "  ");
    assert.equal(db.get("work:a").rev, 4101);
  } finally {
    await db.close();
  }
});

test("a bad shard blocks recovery writes, orphan cleanup, commands and background services", async (t) => {
  const dir = await fixture(t);
  const { past } = seed(dir, 8200, true);
  writeFileSync(past, "{}");
  const orphan = join(dir, "objects", hash("orphan"));
  writeFileSync(orphan, "orphan");
  const before = readFileSync(join(dir, "events.db"));
  const previews = [];
  const host = await runtime({
    dir,
    changed: () => assert.fail("unexpected change"),
    providers: { Codex: { probe: () => assert.fail("provider started") } },
    onPreview: (rows) => previews.push(rows),
  });
  try {
    assert.equal(previews.length, 1);
    assert.equal(host.readOnly, true);
    assert.deepEqual(Object.keys(host.api), ["snapshot"]);
    const state = host.api.snapshot();
    assert.match(state.error, /只读 · 内容校验失败/);
    assert.equal(state.works.find((w) => w.id === "a").status, "active");
    assert.match(state.mobile.issue, /只读/);
    assert.deepEqual(readdirSync(dir).sort(), ["events.db", "objects"]);
    assert.equal(readFileSync(orphan, "utf8"), "orphan");
    assert.deepEqual(readFileSync(join(dir, "events.db")), before);
  } finally {
    await host.close();
  }
});

for (const target of ["current", "past"]) {
  for (const damage of ["modified", "missing", "symlink", "hardlink"]) {
    test(
      target +
        " " +
        damage +
        " blocks writes and never previews corrupt or stale content",
      async (t) => {
        const dir = await fixture(t);
        const path = seed(dir)[target],
          other = join(dir, "same-bytes");
        if (damage === "modified") writeFileSync(path, '{"goal":"tampered"}');
        if (damage === "missing") unlinkSync(path);
        if (damage === "hardlink") linkSync(path, other);
        if (damage === "symlink") {
          renameSync(path, other);
          symlinkSync(other, path);
        }
        const seen = [];
        const db = await openJournal(dir, (rows) => seen.push(...rows));
        try {
          assert.match(db.error, /只读/);
          if (target === "current") assert.equal(seen.length, 0);
          else assert.equal(seen[0].goal, "新".repeat(100));
          await assert.rejects(db.save("work:b", {}), /只读/);
        } finally {
          await db.close();
        }
      },
    );
  }
}

test("recheck previewed bytes before enabling writes", async (t) => {
  const dir = await fixture(t);
  const { current } = seed(dir);
  const db = await openJournal(dir, () => writeFileSync(current, "{}"));
  try {
    assert.match(db.error, /只读/);
    await assert.rejects(db.save("work:b", {}), /只读/);
  } finally {
    await db.close();
  }
});

test("a slow preview must finish before replay, writes and cleanup", async (t) => {
  const dir = await fixture(t);
  const { current } = seed(dir);
  const orphan = join(dir, "objects", hash("orphan"));
  writeFileSync(orphan, "orphan");
  const shown = Promise.withResolvers();
  const release = Promise.withResolvers();
  const opening = openJournal(dir, async () => {
    shown.resolve();
    await release.promise;
    writeFileSync(current, "{}");
  });
  await shown.promise;
  // Give the worker time to finish a replay if it ignores the callback.
  await new Promise((resolve) => setTimeout(resolve, 250));
  release.resolve();
  const db = await opening;
  try {
    assert.match(db.error, /只读 · 内容校验失败/);
    await assert.rejects(db.save("work:b", {}), /只读/);
    assert.equal(readFileSync(orphan, "utf8"), "orphan");
  } finally {
    await db.close();
  }
});

test("failed host preview opens read-only without exposing the exception", async (t) => {
  const dir = await fixture(t);
  seed(dir);
  const host = await runtime({
    dir,
    changed: () => assert.fail("unexpected change"),
    async onPreview() {
      throw Error("sensitive preview details");
    },
  });
  try {
    assert.equal(host.readOnly, true);
    assert.equal(host.api.snapshot().error, "只读 · 启动预览未确认");
    assert.deepEqual(Object.keys(host.api), ["snapshot"]);
  } finally {
    await host.close();
  }
});

for (const name of ["events.db", "objects"]) {
  test("a linked " + name + " is not opened or cleaned up", async (t) => {
    const dir = await fixture(t);
    const path = join(dir, name);
    renameSync(path, path + ".old");
    symlinkSync(path + ".old", path);
    const db = await openJournal(dir);
    try {
      assert.match(db.error, /只读/);
      await assert.rejects(db.save("x", {}), /只读/);
    } finally {
      await db.close();
    }
  });
}

test("first draft waits for capacity and a cleaned journal discards the earlier count", async (t) => {
  const dir = await fixture(t);
  const extra = join(dir, "objects", "non-object");
  writeFileSync(extra, Buffer.alloc(1024 ** 2));
  const attach = async (initialScan) => {
    const db = await openJournal(dir);
    const ctx = {
      dir,
      db,
      settings: () => ({ capacity: 1 }),
      views: [],
      dispose: [],
      save: (...args) => db.save(...args),
    };
    const budget = installBudget(ctx, initialScan);
    const draft = () => ctx.save("work:1", { goal: "one", status: "draft" });
    return { db, budget, draft };
  };
  const full = await attach(scanBudget(dir));
  try {
    await assert.rejects(full.draft(), { code: "CAPACITY" });
    assert.equal(full.db.seq, 0);
  } finally {
    await full.db.close();
  }
  renameSync(extra, join(dir, "objects", hash("orphan")));
  const previous = await scanBudget(dir);
  assert.ok(previous.size > 1024 ** 2);
  const cleaned = await attach(previous);
  try {
    assert.ok(cleaned.db.cleaned);
    await cleaned.draft();
    const used = cleaned.budget.status().usedBytes;
    assert.ok(used > 0 && used < 1024 ** 2);
    await cleaned.budget.refresh();
    assert.equal(cleaned.budget.status().usedBytes, used);
  } finally {
    await cleaned.db.close();
  }
});

test("V3.2 never lists history or probes either agent on clean start, skip or restart", async (t) => {
  const dir = await fixture(t);
  let calls = 0;
  const disallow = async () => {
    calls++;
    throw Error("unexpected enrollment");
  };
  const stub = {
    list: disallow,
    readRange: disallow,
    run: disallow,
    probe: disallow,
  };
  const adapters = { Codex: stub, Antigravity: stub };
  for (let attempt = 0; attempt < 2; attempt++) {
    const app = await runtime({
      dir,
      providers: adapters,
      historyAdapters: adapters,
      changed() {},
    });
    try {
      const s = app.api.snapshot();
      assert.deepEqual(s.historyBatches, []);
      assert.deepEqual(s.learningBatches, []);
      assert.equal(s.historyFollow.state, "off");
      assert.equal(!!s.settings.onboarded, !!attempt);
      if (!attempt) await app.api.preferences(s.settings);
    } finally {
      await app.close();
    }
  }
  assert.equal(calls, 0);
});
