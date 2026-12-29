import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { installTwin } from "../twin.mjs";
import { openJournal, hash } from "../journal.mjs";
import { installCognitiveStore } from "../cognitive-store.mjs";
import { installBudget } from "../budget.mjs";
import {
  inventoryLegacy,
  prepareCognitiveUpgrade,
  mapLegacyPermissions,
} from "../cognitive-upgrade.mjs";

const time = Date.parse("2026-12-21T00:00:00Z");
if (process.argv[2] === "--interrupt-after-stage") {
  const dir = process.argv[3];
  const db = await openJournal(dir);
  const ctx = {
    dir,
    db,
    save: db.save,
    settings: () => ({ capacity: 64 }),
    now: () => time,
    api: {},
    views: [],
    dispose: [],
  };
  installBudget(ctx);
  const up = prepareCognitiveUpgrade(ctx, {
    checkpoint() {
      process.exit(71);
    },
  });
  await installTwin(ctx);
  await up.run();
  process.exit(72);
}
async function fixture(t) {
  const dir = mkdtempSync(join(import.meta.dirname, ".upgrade-"));
  const f = { dir };
  async function close() {
    if (!f.ctx) return;
    for (const cleanup of f.ctx.dispose) await cleanup();
    await f.ctx.db.close();
    f.ctx = null;
  }
  f.close = close;
  f.open = async () => {
    if (f.ctx) await close();
    const db = await openJournal(dir);
    const ctx = (f.ctx = {
      dir,
      db,
      save: db.save,
      now: () => time,
      dispose: [],
      views: [],
      api: {},
      settings: () => ({ capacity: 64 }),
    });
    installBudget(ctx);
    return ctx;
  };
  f.boot = async (options) => {
    const ctx = await f.open();
    const upgrade = prepareCognitiveUpgrade(ctx, options);
    await installCognitiveStore(ctx);
    await installTwin(ctx);
    f.s = ctx.cognitive;
    return upgrade;
  };
  await f.open();
  await installTwin(f.ctx);
  f.make = (fields = {}) =>
    f.ctx.api.item({
      action: "create",
      kind: "memory",
      projectId: "p",
      topic: "城市",
      text: "我住在杭州",
      ...fields,
    });
  f.edit = (x, fields) =>
    f.ctx.api.item({
      id: x.id,
      action: "save",
      digest: x.diskDigest,
      rev: x.rev,
      ...fields,
    });
  f.read = (x) => readFileSync(join(dir, x.path), "utf8");
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}
test("read-only inventory, exact revisions, cases, expiry, cutover once, and untouched unfinished work", async (t) => {
  const f = await fixture(t);
  const v1 = await f.make();
  const v2 = await f.edit(v1, { text: "我住在北京", autoApply: true });
  const disabled = await f.ctx.api.item({
    action: "disable",
    id: v2.id,
    rev: v2.rev,
  });
  const standard = await f.make({
    kind: "standard",
    text: "以后内部文档使用中文",
    topic: "语言",
    global: true,
    projectId: null,
    agents: ["Codex"],
  });
  const candidate = await f.make({
    text: "仅供参考",
    topic: "建议",
    autoApply: false,
  });
  const expired = await f.make({
    text: "短期状态",
    topic: "期限",
    validUntil: "2025-01-01",
  });
  const work = await f.ctx.save("work:w", {
    id: "w",
    status: "waiting",
    writeback: "pending",
    rev: 0,
  });
  const seq = f.ctx.db.seq;
  const inventory = inventoryLegacy(f.ctx);
  assert.equal(f.ctx.db.seq, seq);
  assert.equal(inventory.items, 4);
  assert.equal(inventory.versions, 5);
  assert.equal(inventory.unfinished.length, 1);
  assert.ok(!JSON.stringify(inventory).includes("我住在"));
  const up = await f.boot();
  const report = await up.run();
  assert.deepEqual(
    report.scopes.map((x) => x.state),
    ["active", "active"],
  );
  assert.deepEqual(f.ctx.db.get("work:w"), work);
  assert.equal(f.read(v2), v2.text);
  assert.equal(f.s.detail(v2.id).rev, disabled.rev);
  assert.equal(f.s.detail(v2.id).version, 2);
  assert.equal(f.s.detail(v2.id).status, "disabled");
  assert.equal(f.s.detail(candidate.id).maturity, "emerging");
  assert.ok(f.s.detail(expired.id).expired);
  assert.equal(f.s.detail(standard.id).agents.length, 0);
  assert.equal(
    f.s.history({ projectId: "p", version: 1, itemId: v1.id }).items[0].body,
    v1.text,
  );
  const before = f.ctx.db.seq;
  await up.run();
  assert.equal(f.ctx.db.seq, before);
  const again = await f.boot();
  assert.deepEqual(
    (await again.run()).scopes.map((x) => x.state),
    ["active", "active"],
  );
  assert.equal(f.ctx.db.seq, before);
  assert.equal(f.ctx.views.flatMap((v) => v().items ?? []).length, 4);
});
test("fail closed on cutoff changes, route divergence, orphan and linked files", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const up = await f.boot({
    checkpoint(stage) {
      if (stage === "staged") writeFileSync(join(f.dir, x.path), "我住在上海");
    },
  });
  assert.equal((await up.run()).scopes[0].state, "readOnly");
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  assert.equal(f.read(x), "我住在上海");
  unlinkSync(join(f.dir, x.path));
  symlinkSync(join(f.dir, "events.db"), join(f.dir, x.path));
  assert.ok(inventoryLegacy(f.ctx).issues.length);
});
test("failed comparison keeps legacy files, does not make staged editions searchable, and allows explicit retry", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const up = await f.boot({ compareRoute: () => false });
  assert.equal((await up.run()).scopes[0].state, "failed");
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  assert.equal(f.read(x), x.text);
  const retry = await f.boot();
  assert.equal((await retry.run({ retry: true })).scopes[0].state, "active");
  assert.equal(f.s.lookup({ projectId: "p" }).length, 1);
});
test("rollback leaves owner edits, forget and the original independent across reboots", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const up = await f.boot();
  await up.run();
  await f.s.forget(x.id, x.rev);
  const result = await up.rollback("project/p");
  assert.equal(result.state, "readOnly");
  assert.equal(f.read(x), x.text);
  const again = await f.boot();
  assert.equal((await again.run()).scopes[0].state, "readOnly");
  assert.equal(f.ctx.views.flatMap((v) => v().items ?? []).length, 0);
  await assert.rejects(f.ctx.api.item({ action: "read", id: x.id }));
});
test("legacy grants require explicit bindings and never infer sharing from agents", () => {
  const j = {
    id: "j",
    source: "Codex",
    partition: "archive",
    account: hash("synthetic"),
    cutoff: time - 1,
    grantRev: 2,
    status: "done",
    agent: "Codex",
    reuse: true,
  };
  const mapped = mapLegacyPermissions(j, time);
  assert.equal(mapped.readRange.length, 1);
  assert.deepEqual(mapped.processors, []);
  assert.deepEqual(mapped.recipients, []);
  for (const changes of [
    { status: "revoked" },
    { account: "" },
    { cutoff: time + 1 },
    { partition: "unknown" },
    { grantRev: null },
  ]) {
    assert.deepEqual(
      mapLegacyPermissions({ ...j, ...changes }, time).readRange,
      [],
    );
  }
});
test("hard exit after staging resumes a single edition without touching the original", async (t) => {
  const f = await fixture(t);
  const old = await f.make();
  await f.close();
  const child = spawnSync(
    process.execPath,
    [import.meta.filename, "--interrupt-after-stage", f.dir],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(child.status, 71, child.stderr);
  const up = await f.boot();
  assert.equal(f.ctx.db.all("cognitiveUpgrade:")[0].state, "preparing");
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  assert.equal((await up.run()).scopes[0].state, "active");
  assert.equal(f.ctx.db.all("cognitive:op:").length, 1);
  assert.equal(f.read(old), old.text);
  assert.equal(f.s.lookup({ projectId: "p" })[0].body, old.text);
});
test("source proof is rechecked, legacy grant revocation invalidates migrated content and survives rollback", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const r = f.ctx.db.get("item:" + x.id);
  const job = await f.ctx.save("learning:j", {
    id: "j",
    source: "Codex",
    account: hash("synthetic"),
    partition: "active",
    status: "done",
    cutoff: time - 1,
    grantRev: 1,
    candidates: [{ id: "proof", review: { state: "accepted", id: x.id } }],
  });
  await f.ctx.save(
    "item:" + x.id,
    { ...r, evidenceIds: ["proof"], learned: { manual: false } },
    r.rev,
  );
  const up = await f.boot();
  f.ctx.learningSourceActive = (id) =>
    id === "proof" && f.ctx.db.get("learning:j").status === "done";
  f.ctx.revokeOffer = () => assert.fail("must not delete the legacy source");
  assert.equal((await up.run()).scopes[0].state, "active");
  assert.equal(f.s.lookup({ projectId: "p" })[0].origin, "automatic");
  assert.equal(up.permissions("j").readRange.length, 1);
  await f.ctx.save(
    "learning:j",
    { ...job, grantRev: 2, status: "revoked" },
    job.rev,
  );
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  assert.deepEqual(up.permissions("j").readRange, []);
  await f.ctx.revokeOffer(x.id, "proof");
  assert.equal((await up.rollback("project/p")).state, "readOnly");
  assert.equal(f.read(x), x.text);
  const next = await f.boot();
  assert.equal((await next.run()).scopes[0].state, "readOnly");
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  await assert.rejects(f.ctx.api.item({ action: "read", id: x.id }));
});
test("owner-only rollback is durable and a changed fingerprint cannot be used to cut over", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const up = await f.boot();
  await up.run();
  assert.equal((await up.rollback("project/p")).state, "rollback");
  assert.equal(
    (await f.ctx.api.item({ action: "read", id: x.id })).text,
    x.text,
  );
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
  const next = await f.boot();
  assert.equal((await next.run()).scopes[0].state, "rollback");
  writeFileSync(join(f.dir, "twin-private/fingerprint"), Buffer.alloc(32, 8));
  assert.equal((await next.run({ retry: true })).scopes[0].state, "readOnly");
  assert.deepEqual(f.s.lookup({ projectId: "p" }), []);
});
test("invalid legacy snapshot cannot disable migration of unrelated scopes", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  await f.make({ projectId: "other", text: "另一项目" });
  const ref = f.ctx.db.get("item:" + x.id).versions[0].ref;
  writeFileSync(join(f.dir, "twin-private", ref), "{}");
  const up = await f.boot();
  const result = await up.run();
  assert.equal(
    result.scopes.find((x) => x.scope === "project/p").state,
    "readOnly",
  );
  assert.equal(
    result.scopes.find((x) => x.scope === "project/other").state,
    "active",
  );
  assert.equal(f.s.lookup({ projectId: "other" }).length, 1);
  assert.equal(f.s.lookup({ projectId: "p" }).length, 0);
});
test("new legacy IDs after cutover cannot overwrite independent edits to earlier IDs", async (t) => {
  const f = await fixture(t);
  const x = await f.make();
  const up = await f.boot();
  await up.run();
  const first = f.s.detail(x.id);
  await f.edit(first, { text: first.text.replace("杭州", "南京") });
  const second = await f.make({ text: "第二条", topic: "测试" });
  const next = await f.boot();
  assert.equal((await next.run()).scopes[0].state, "active");
  assert.equal(f.s.detail(x.id).body, "我住在南京");
  assert.equal(f.s.detail(second.id).body, "第二条");
  assert.equal(f.read(x), "我住在杭州");
});
