import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  rmSync,
  readFileSync,
  writeFileSync,
  statSync,
  utimesSync,
  unlinkSync,
  symlinkSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { openJournal } from "../journal.mjs";
import { installBudget } from "../budget.mjs";
import { installCognitiveStore } from "../cognitive-store.mjs";
import { cognitiveFiles } from "../cognitive-files.mjs";
import { installTwin } from "../twin.mjs";

const start = Date.parse("2026-12-01T00:00:00Z");
const fact = (itemId = "f1", extra = {}) => ({
  itemId,
  kind: "memory",
  topic: "城市",
  body: "我住在上海",
  scope: "project/p",
  maturity: "active",
  category: "fact",
  ...extra,
});
const rule = (id, extra = {}) => ({
  itemId: id,
  kind: "standard",
  topic: "语言",
  scope: "project/p",
  maturity: "active",
  conditions: { audience: "internal", workType: "writing" },
  trigger: "文档使用语言",
  action: "中文",
  ...extra,
});
const q = {
  agent: "Codex",
  accountRef: "a",
  sessionId: "s",
  projectId: "p",
  goal: "上海文档",
  conditions: { audience: "internal", workType: "writing" },
};
const dep = (n = 1) => ({
  sourceRef: "src" + n,
  sourceRev: "v",
  batchId: "b" + n,
  grantRev: 3,
  evidenceRefs: ["e" + n],
});
const verify = () => true;
async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(import.meta.dirname, ".cognitive-"));
  const f = { dir, time: start, capacity: 32 };
  async function close() {
    for (const stop of f.ctx.dispose) await stop();
    await f.ctx.db.close();
  }
  f.restart = async (opts = {}) => {
    if (f.ctx) await close();
    const db = await openJournal(dir);
    assert.equal(db.error, "");
    f.ctx = {
      dir,
      db,
      save: db.save,
      settings: () => ({ capacity: f.capacity }),
      dispose: [],
      api: {},
      views: [],
      now: () => f.time,
      verifyCognitiveContribution: verify,
    };
    installBudget(f.ctx);
    f.s = await installCognitiveStore(f.ctx, opts);
    await f.s.ready;
    await installTwin(f.ctx);
  };
  await f.restart(options);
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  f.path = (x) => join(dir, x.path);
  return f;
}
test("real journal + twin, single-file CAS, external digest, hand confirmation and expiry", async (t) => {
  const f = await fixture(t);
  const { s } = f;
  const v = await s.commit({ item: fact(), baseVersion: 0 });
  assert.equal(s.status.degraded, false);
  assert.equal(s.lookup(q).length, 1);
  assert.equal((await f.ctx.api.item({ id: v.id, action: "read" })).id, "f1");
  assert.equal(s.lookup({ ...q, projectId: "b" }).length, 0);
  const path = f.path(v);
  const prev = statSync(path),
    raw = readFileSync(path, "utf8");
  writeFileSync(path, raw.replace("上海", "北京"));
  utimesSync(path, prev.atime, prev.mtime);
  assert.deepEqual(s.lookup(q), []);
  const view = s.detail(v.id);
  assert.ok(view.external.includes("北京"));
  await assert.rejects(s.confirmExternal(v.id, "wrong"));
  await s.confirmExternal(v.id, view.diskDigest);
  assert.equal(s.lookup(q)[0].body, "我住在北京");
  const result = await Promise.allSettled(
    [3, 4].map((i) =>
      s.commit({
        item: fact("f1", { body: "工作在杭州" + i, validUntil: start + 100 }),
        baseVersion: 2,
      }),
    ),
  );
  assert.equal(result.filter((x) => x.status === "fulfilled").length, 1);
  f.time += 100;
  assert.equal(s.lookup(q).length, 0);
  assert.equal(s.history({ ...q, at: start }).items[0].version, 3);
  await f.restart();
  assert.deepEqual(f.s.lookup(q), []);
});
test("background authorization filters before limits, expiry, revocation, corrections and degraded fallback", async (t) => {
  const { s } = await fixture(t, { fts: false });
  for (const item of [
    fact(),
    fact("g", { scope: "global" }),
    fact("e", { maturity: "emerging" }),
    fact("p", { category: "preference" }),
    rule("r"),
  ])
    await s.commit({ item, baseVersion: 0 });
  assert.equal(s.status.degraded, true);
  assert.deepEqual(s.compileSessionMemoryInstructions(q).versions, []);
  await s.grant({
    ...q,
    expiry: start + 3000,
    allowedRefs: s.lookup(q).filter((x) => x.maturity === "active"),
  });
  const result = s.compileSessionMemoryInstructions({ ...q, goal: "沪海" });
  assert.equal(result.versions.length, 2);
  assert.ok(s.validateSessionMemory(q, result.versions));
  assert.equal(
    s.compileSessionMemoryInstructions({ ...q, accountRef: "wrong" })
      .instructions,
    "",
  );
  assert.equal(
    s.compileSessionMemoryInstructions({ ...q, byteBudget: 2 }).instructions,
    "",
  );
  await s.revoke(q);
  assert.equal(s.validateSessionMemory(q, result.versions), false);
  assert.deepEqual(s.compileSessionMemoryInstructions(q).versions, []);
});
test("more than eight applicable standards, cross-topic exception, unknowns and stale proof", async (t) => {
  const { s } = await fixture(t);
  for (let i = 0; i < 10; i++)
    await s.commit({ item: rule("j" + i), baseVersion: 0 });
  await s.commit({
    item: rule("x", {
      topic: "报价",
      trigger: "报价",
      exceptions: [{ audience: "internal" }],
      exception: "English",
    }),
    baseVersion: 0,
  });
  const { revision, possible, candidates } = s.policyCandidates(q);
  assert.equal(possible.length, 11);
  assert.ok(candidates.some((x) => x.itemId === "x"));
  const checks = possible.map((x) => ({
    itemId: x.id,
    version: 1,
    result: x.id === "x" ? "exception" : "excluded",
  }));
  await s.grant({ ...q, expiry: start + 100, allowedRefs: possible });
  assert.equal(
    s.evaluatePolicyForQuestion({ ...q, revision, checks: checks.slice(0, 8) })
      .status,
    "suggest",
  );
  assert.equal(
    s.evaluatePolicyForQuestion({ ...q, revision, checks }).answer,
    "English",
  );
  await s.commit({ item: rule("new"), baseVersion: 0 });
  assert.notEqual(
    s.evaluatePolicyForQuestion({ ...q, revision, checks }).status,
    "apply",
  );
});
test("source and batch invalidation are immediate, durable and transitive across all ten versions", async (t) => {
  const f = await fixture(t);
  for (let i = 1; i <= 10; i++)
    await f.s.commit(
      {
        item: fact("f", { body: "上海" + i }),
        baseVersion: i - 1,
        ...dep(i),
        relation: "support",
      },
      verify,
    );
  assert.equal(f.s.affectedByBatch("b1").length, 10);
  await f.restart();
  assert.equal(f.s.affectedBySource("src5", "v").length, 6);
  const removing = f.s.invalidateBatch("b1");
  assert.deepEqual(f.s.lookup(q), []);
  assert.equal((await removing).complete, true);
  await f.restart();
  assert.deepEqual(f.s.history({ ...q, includeHistory: true }).items, []);
  assert.equal(f.s.detail("f"), undefined);
  await assert.rejects(
    f.s.commit({ item: fact("new"), baseVersion: 0, ...dep() }, verify),
  );
});
for (const stage of ["intent", "temporary", "replaced", "confirmed"]) {
  test("recover only verified bytes after " + stage, async (t) => {
    const f = await fixture(t, {
      checkpoint: (name) => {
        if (stage === name) throw Error("crash");
      },
    });
    const input = { item: fact(), baseVersion: 0, ...dep(), opId: "op" };
    await assert.rejects(f.s.commit(input, verify), /crash/);
    await f.restart();
    assert.equal(
      f.s.lookup(q).length,
      ["intent", "temporary"].includes(stage) ? 0 : 1,
    );
    await f.s.commit(input, verify);
    assert.equal(f.s.history({ ...q, includeHistory: true }).items.length, 1);
  });
}
test("third digest and symlink never replace the competing draft", async (t) => {
  const f = await fixture(t, {
    checkpoint: (name, op) => {
      if (name === "temporary") writeFileSync(f.path(op), "third");
    },
  });
  await assert.rejects(f.s.commit({ item: fact(), baseVersion: 0 }));
  await f.restart();
  assert.equal(f.s.status.pending[0].state, "quarantined");
  assert.deepEqual(f.s.lookup(q), []);
  const v = await f.s.commit({
    item: fact("more", { topic: "other" }),
    baseVersion: 0,
  });
  renameSync(f.path(v), f.path(v) + ".other");
  symlinkSync(f.path(v) + ".other", f.path(v));
  assert.deepEqual(f.s.lookup(q), []);
  await assert.rejects(f.s.commit({ item: fact("more"), baseVersion: 1 }));
});
test("capacity is enforced but safety markers remain possible; external deletion survives restart", async (t) => {
  const f = await fixture(t);
  const a = await f.s.commit(
    { item: fact(), baseVersion: 0, ...dep() },
    verify,
  );
  f.capacity = 0.00001;
  await assert.rejects(f.s.commit({ item: fact("more"), baseVersion: 0 }), {
    code: "CAPACITY",
  });
  await f.ctx.invalidateSource("src1", null, "deleted");
  assert.equal(f.s.sourceInvalid("src1", "anything"), true);
  f.capacity = 32;
  const b = await f.s.commit({
    item: fact("other", { topic: "other" }),
    baseVersion: 0,
  });
  const raw = readFileSync(f.path(b));
  unlinkSync(f.path(b));
  assert.deepEqual(f.s.lookup(q), []);
  await f.restart();
  writeFileSync(f.path(b), raw);
  assert.deepEqual(f.s.lookup(q), []);
  assert.equal(readFileSync(f.path(a), "utf8"), "");
});
test("migration retains legacy editor revision, content version and original time across reclassification", async (t) => {
  const f = await fixture(t);
  const item = rule("legacy", { version: 4, maturity: "emerging" });
  const input = {
    item,
    baseVersion: 0,
    migration: true,
    legacyRev: 12,
    recordedAt: start - 1000,
    opId: "legacy4",
  };
  const old = await f.s.commit(input);
  assert.equal(old.rev, 12);
  assert.equal(old.version, 4);
  assert.equal(
    f.s.detail(item.itemId).recordedAt,
    new Date(start - 1000).toISOString(),
  );
  assert.deepEqual(f.s.lookup(q), []);
  f.ctx.cognitiveScopeReady = () => true;
  const later = await f.s.commit({
    item: { ...item, topic: "另一个主题" },
    baseVersion: 4,
  });
  assert.equal(later.version, 5);
  assert.equal(later.rev, 13);
  assert.equal(readFileSync(f.path(old), "utf8"), "");
  await f.restart();
  f.ctx.cognitiveScopeReady = () => true;
  assert.equal(f.s.lookup(q)[0].maturity, "emerging");
  assert.equal(f.s.detail("legacy").rev, 13);
});
test("source withdrawal during replacement cannot be accepted and a later authorized recomputation has a new version", async (t) => {
  const f = await fixture(t);
  await f.s.commit({ item: fact(), baseVersion: 0, ...dep() }, verify);
  await f.s.invalidateSource("src1", "v", "missing");
  await f.s.commit(
    {
      item: fact(),
      baseVersion: 1,
      ...dep(2),
      relation: "replace",
      recompute: true,
    },
    verify,
  );
  assert.equal(f.s.lookup(q)[0].version, 2);
  const path = f.path(f.s.detail("f1"));
  writeFileSync(path, readFileSync(path, "utf8") + "\n备注\n");
  assert.equal(f.s.lookup(q).length, 1);
  const other = await f.s.invalidateBatch("b2", "withdraw");
  assert.equal(other.complete, false);
  assert.ok(readFileSync(path, "utf8").includes("备注"));
  assert.deepEqual(f.s.lookup(q), []);
});
test("permissions or grant change after rename require revalidation during recovery", async (t) => {
  const f = await fixture(t, {
    checkpoint: (name) => {
      if (name === "replaced") throw Error("interrupted");
    },
  });
  await assert.rejects(
    f.s.commit({ item: fact(), baseVersion: 0, ...dep() }, verify),
  );
  await f.s.invalidateSource("src1", "v", "revoked");
  await f.restart();
  assert.deepEqual(f.s.lookup(q), []);
  assert.equal(f.s.status.pending[0].state, "quarantined");
});

test("a replacement ancestor cannot redirect a read or create a sibling", async (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, ".pinned-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fs = cognitiveFiles({ dir, db: {} });
  const rel = "workspace/cognitive/project/memory/a.md";
  const parent = join(dir, "workspace/cognitive");
  mkdirSync(join(parent, "project/memory"), { recursive: true });
  writeFileSync(join(dir, rel), "original");
  assert.equal(fs.read(rel).text, "original");
  renameSync(parent, parent + "-old");
  cpSync(parent + "-old", parent, { recursive: true });
  assert.throws(() => fs.read(rel), /COGNITIVE_FILE_CHANGED/);
  await assert.rejects(
    fs.replace("workspace/cognitive/other/x.md", "new", null),
    /COGNITIVE_FILE_CHANGED/,
  );
  assert.equal(
    statSync(join(parent, "other"), { throwIfNoEntry: false }),
    undefined,
  );
  rmSync(parent, { recursive: true });
  symlinkSync(parent + "-old", parent, "junction");
  assert.throws(() => fs.read(rel), /COGNITIVE_FILE_CHANGED/);
});
