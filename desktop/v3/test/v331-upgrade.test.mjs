import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import { scannerPlan } from "../learning-scanner.mjs";
import { createTranscriptScanner } from "../transcript-scanner.mjs";

const plan = {
  agent: "Antigravity",
  accountRef: "processor",
  extractModel: "light",
  verifyModel: "deep",
};
const other = { ...plan, accountRef: "other", extractModel: "another" };
const legacy = "episode-3.3.0";

// Only the journal and the host's unresolved delivery set survive a restart.
// Like the real journal, all() returns the most recently updated batch first.
function fixture(t, count = 1) {
  const records = new Map();
  const db = {
    get: (key) => records.get(key),
    all: (prefix) =>
      [...records]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, row]) => row)
        .reverse(),
    async save(key, value, expected = 0) {
      assert.equal(records.get(key)?.rev ?? 0, expected, key);
      const row = structuredClone({ ...value, rev: expected + 1 });
      records.delete(key);
      records.set(key, row);
      return row;
    },
  };
  const sessions = Array.from({ length: count }, (_, i) => ({
    id: "synthetic-" + i,
    accountRef: "library",
    sourceRev: "v1",
    end: 100,
    archived: false,
    at: 1000 - i,
  }));
  const blocked = new Set();
  const calls = [],
    reads = [];
  const ctx = {
    db,
    historyNow: () => 2000,
    historyAdapters: {
      Codex: {
        list: async () => ({ sessions, stamp: "stable" }),
        readRange: async (e) => {
          reads.push(e.sourceRef);
          return { rows: [] };
        },
      },
    },
    episodeLearning: { deliveryBlocked: (sourceRef) => blocked.has(sourceRef) },
    onHistoryBatch: (batch) => calls.push(batch),
  };
  let scanner = createTranscriptScanner(ctx);
  t.after(() => scanner.close());
  const call = (d) => scanner.historyRange(d);
  const batch = (id) => db.get("rangeBatch:" + id);
  return {
    sessions,
    calls,
    reads,
    blocked,
    batch,
    call,
    db,
    read: (batchId, ordinal) =>
      scanner.readRange({ batchId, ordinal, source: "Codex" }),
    preview: (data = {}) =>
      call({
        action: "preview",
        sources: ["Codex"],
        processorPlan: plan,
        ...data,
      }),
    async confirm(view, data = {}) {
      const rangeKind = data.rangeKind ?? view.defaultRange;
      const result = await call({
        action: "confirm",
        snapshotId: view.snapshotId,
        rangeKind,
        selectionDigest: view.ranges.find((r) => r.rangeKind === rangeKind)
          .selectionDigest,
        processorPlan: plan,
        allowOnline: true,
        ...data,
      });
      await flush();
      return result;
    },
    async finish(batchId, ordinal = 0) {
      const input = { batchId, ordinal, source: "Codex" };
      const page = await scanner.readRange(input);
      await scanner.checkpoint({ ...input, page });
      await scanner.settle({
        ...input,
        epoch: batch(batchId).epoch,
        state: "no_content",
        analyzed: true,
        checked: true,
      });
    },
    async version(id, contractVersion, state = batch(id).state) {
      const b = batch(id);
      const processorPlan = { ...b.processorPlan, contractVersion };
      if (contractVersion == null) delete processorPlan.contractVersion;
      await db.save("rangeBatch:" + id, { ...b, state, processorPlan }, b.rev);
    },
    async restart() {
      await scanner.close();
      calls.length = reads.length = 0;
      scanner = createTranscriptScanner(ctx);
      scanner.recover();
      await flush();
    },
  };
}

test("确认时重查 deliveryBlocked，只有宿主能解除未知，不能伪造统计或强制重学", async (t) => {
  const f = fixture(t);
  const ref = fingerprint("Codex", "library", f.sessions[0].id);
  const options = { relearn: true, processorPlan: other };
  const clear = await f.preview(options);
  f.blocked.add(ref);
  await assert.rejects(f.confirm(clear, options), /重新预览/);
  const locked = await f.preview({ ...options, snapshotId: clear.snapshotId });
  assert.equal(locked.ranges[0].unknown, 1);
  assert.equal(locked.ranges[0].unavailable, 0);
  assert.notEqual(
    locked.ranges[0].selectionDigest,
    clear.ranges[0].selectionDigest,
  );
  assert.ok(!JSON.stringify(locked).includes(ref));
  const denied = await f.confirm(locked, {
    ...options,
    unknown: 0,
    grantRefs: [ref],
    blocked: false,
  });
  assert.deepEqual(denied.feeds.Codex, []);
  assert.deepEqual(f.batch(denied.batchId).grantRefs, []);
  assert.equal(f.batch(denied.batchId).state, "partial");
  await assert.rejects(f.read(denied.batchId, 0));
  await assert.rejects(f.call({ action: "resume", batchId: denied.batchId }));
  const stale = await f.preview();
  f.blocked.clear();
  await assert.rejects(f.confirm(stale), /重新预览/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.reads, []);
  await f.confirm(await f.preview());
  assert.deepEqual(f.calls[0].grantRefs, [ref]);
});

test("旧协议送达未知与撤回交错，换范围、换模型、改修订及重新学习都只放行其余会话", async (t) => {
  const f = fixture(t, 51);
  const first = await f.confirm(await f.preview());
  const ref = first.feeds.Codex[1].sourceRef;
  await f.version(first.batchId, legacy, "partial");
  f.blocked.add(ref);
  await f.call({ action: "revoke", batchId: first.batchId });
  await f.restart();
  const frozen = await f.preview({ snapshotId: first.snapshotId });
  assert.deepEqual(
    frozen.ranges.map((r) => [r.unknown, r.unavailable, r.added]),
    [
      [1, 49, 0],
      [1, 49, 1],
    ],
  );
  f.sessions[1].sourceRev = "v2";
  const options = { processorPlan: other, relearn: true };
  const refresh = await f.preview(options);
  assert.deepEqual(
    refresh.ranges.map((r) => [r.unknown, r.unavailable, r.added]),
    [
      [1, 0, 49],
      [1, 0, 50],
    ],
  );
  const expanded = await f.confirm(refresh, { ...options, rangeKind: "all" });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].selectedCount, 50);
  assert.ok(!f.calls[0].grantRefs.includes(ref));
  assert.ok(!expanded.feeds.Codex.some((e) => e.sourceRef === ref));
  await assert.rejects(f.read(expanded.batchId, 1));
  f.blocked.clear();
  const withdrawn = await f.preview();
  assert.equal(withdrawn.ranges[0].unavailable, 1);
  assert.equal(withdrawn.ranges[0].unknown, 0);
  const regrant = await f.preview({ relearn: true });
  await assert.rejects(f.confirm(regrant));
  await f.confirm(regrant, { relearn: true });
  assert.deepEqual(f.calls[1].grantRefs, [ref]);
  assert.equal((await f.preview()).ranges[0].reused, 50);
});

test("晚写的旧重新学习批次不能盖过后来的撤回，未入队重启也不得重放", async (t) => {
  const f = fixture(t);
  const options = { relearn: true };
  const old = await f.confirm(await f.preview(options), options);
  f.sessions[0].sourceRev = "v2";
  const recent = await f.confirm(await f.preview());
  await f.call({ action: "revoke", batchId: recent.batchId });
  await f.version(old.batchId, promptVersion, "queued");
  await f.restart();
  assert.equal(f.batch(old.batchId).reasonCode, "withdrawn");
  assert.deepEqual(f.calls, []);
  const view = await f.preview();
  assert.equal(view.ranges[0].unavailable, 1);
  const ref = recent.feeds.Codex[0].sourceRef;
  f.blocked.add(ref);
  const locked = await f.preview(options);
  assert.equal(locked.ranges[0].unknown, 1);
  assert.equal(locked.ranges[0].added, 0);
  f.blocked.clear();
  const reopened = await f.confirm(await f.preview(options), options);
  await f.finish(reopened.batchId);
  await f.restart();
  assert.equal((await f.preview()).ranges[0].processed, 1);
  assert.deepEqual(f.calls, []);
});

test("同版批次落盘后变为送达未知，重启前的授权不能绕过原任务", async (t) => {
  const f = fixture(t);
  const options = { relearn: true };
  const { batchId, feeds } = await f.confirm(await f.preview(options), options);
  f.blocked.add(feeds.Codex[0].sourceRef);
  await f.restart();
  assert.deepEqual(f.calls, []);
  assert.equal(f.batch(batchId).reasonCode, "unknown");
  await assert.rejects(f.read(batchId, 0));
  f.blocked.clear();
  await f.restart();
  assert.deepEqual(f.calls, []);
  await f.confirm(await f.preview());
  assert.equal(f.calls.length, 1);
});

test("撤回先于范围状态写入，旧授权和确认摘要都不能跨过新撤回", async (t) => {
  const f = fixture(t);
  const first = await f.confirm(await f.preview());
  const ref = first.feeds.Codex[0].sourceRef;
  const key = "episodeWithdrawn:" + fingerprint(ref);
  const options = { relearn: true };
  const before = await f.preview(options);
  await f.db.save(key, { withdrawnAt: 1500 });
  await assert.rejects(f.confirm(before, options), /重新预览/);
  assert.equal((await f.preview()).ranges[0].unavailable, 1);
  const authorized = await f.confirm(await f.preview(options), options);
  await f.finish(authorized.batchId);
  assert.equal((await f.preview()).ranges[0].processed, 1);
  await f.db.save(key, { withdrawnAt: 1600 }, 1);
  await f.restart();
  assert.deepEqual(f.calls, []);
  assert.equal((await f.preview()).ranges[0].unavailable, 1);
});

test("取消后只给未完成会话新授权，本机批次不遮掉已结算的同版结果", async (t) => {
  const f = fixture(t, 2);
  const { batchId } = await f.confirm(await f.preview());
  await f.finish(batchId, 0);
  await f.call({ action: "cancel", batchId });
  const local = { processorPlan: null, allowOnline: false };
  await f.confirm(await f.preview(local), local);
  const view = await f.preview();
  assert.equal(view.ranges[0].processed, 1);
  assert.equal(view.ranges[0].added, 1);
  const again = await f.confirm(view);
  assert.deepEqual(
    again.feeds.Codex.map((e) => e.ordinal),
    [1],
  );
  const status = await f.call({ action: "status", batchId: again.batchId });
  assert.equal(status.progress.processed, 1);
});

test("旧批次待补不等于送达未知，旧协议标识变化会使预览摘要失效", async (t) => {
  const f = fixture(t);
  const { batchId, snapshotId } = await f.confirm(await f.preview());
  await f.db.save("rangePoint:" + batchId + ":0", {
    batchId,
    ordinal: 0,
    state: "pending",
    analyzed: true,
  });
  await f.version(batchId, legacy, "partial");
  await assert.rejects(f.call({ action: "resume", batchId }), /重新选择/);
  const view = await f.preview({ snapshotId });
  assert.equal(view.ranges[0].unknown, 0);
  assert.equal(view.ranges[0].reanalyze, 1);
  await f.version(batchId, undefined);
  await assert.rejects(f.confirm(view), /重新预览/);
  const refreshed = await f.preview({ snapshotId });
  assert.equal(refreshed.ranges[0].reanalyze, 1);
  assert.notEqual(
    view.ranges[0].selectionDigest,
    refreshed.ranges[0].selectionDigest,
  );
  await f.confirm(refreshed);
  assert.equal(f.calls.length, 2);
});

test("协议由宿主固定，同版已完成和进行中的证据换模型、换账号或重选都不重发", async (t) => {
  const f = fixture(t);
  const first = await f.preview();
  const forged = { ...plan, contractVersion: legacy, promptVersion: legacy };
  const preview = await f.preview({
    snapshotId: first.snapshotId,
    processorPlan: forged,
  });
  assert.equal(
    preview.ranges[0].selectionDigest,
    first.ranges[0].selectionDigest,
  );
  await assert.rejects(f.confirm(preview, { processorPlan: other }));
  const { batchId } = await f.confirm(preview);
  assert.equal(f.batch(batchId).processorPlan.contractVersion, promptVersion);
  assert.equal(f.calls[0].processorPlan.contractVersion, promptVersion);
  assert.equal(scannerPlan(forged).contractVersion, legacy);
  assert.equal((await f.preview({ processorPlan: other })).ranges[0].reused, 1);
  await f.finish(batchId);
  const options = { processorPlan: other, relearn: true };
  const again = await f.preview(options);
  assert.equal(again.ranges[0].processed, 1);
  assert.equal(again.ranges[0].reanalyze, 0);
  const duplicate = await f.confirm(again, options);
  assert.deepEqual(duplicate.feeds.Codex, []);
  assert.equal(f.calls.length, 1);
  f.sessions[0].end++;
  assert.equal((await f.preview()).ranges[0].changed, 1);
});

test("T22 已保存范围同时标出两个协议时不得重新入队或沿用进度", async (t) => {
  const f = fixture(t);
  const { batchId } = await f.confirm(await f.preview());
  const b = f.batch(batchId);
  await f.db.save(
    "rangeBatch:" + batchId,
    { ...b, processorPlan: { ...b.processorPlan, promptVersion: legacy } },
    b.rev,
  );
  await f.restart();
  assert.equal(f.calls.length, 0);
  assert.equal(f.batch(batchId).reasonCode, "protocol");
  assert.equal((await f.preview()).ranges[0].reused, 0);
  await assert.rejects(f.call({ action: "resume", batchId }), /重新选择/);
});

for (const version of [undefined, legacy]) {
  test(`已完成的旧协议 ${version ?? "缺失"} 单列重分析，须重新预览并授权`, async (t) => {
    const f = fixture(t);
    const first = await f.preview();
    const { batchId, snapshotId } = await f.confirm(first);
    await f.finish(batchId);
    await f.version(batchId, version);
    await f.restart();
    await assert.rejects(f.confirm(first));
    const local = await f.preview({ snapshotId, processorPlan: null });
    assert.equal(local.ranges[0].reanalyze, 0);
    const refreshed = await f.preview({ snapshotId });
    const range = refreshed.ranges[0];
    assert.equal(range.reanalyze, 1);
    assert.equal(
      range.reused + range.processed + range.changed + range.added,
      0,
    );
    await assert.rejects(f.confirm(refreshed, { allowOnline: false }));
    await assert.rejects(f.confirm(first));
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.reads, []);
    const next = await f.confirm(refreshed, {
      processorPlan: { ...plan, contractVersion: legacy },
    });
    assert.notEqual(next.batchId, batchId);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].processorPlan.contractVersion, promptVersion);
    assert.equal(f.batch(batchId).processorPlan.contractVersion, version);
    assert.deepEqual(
      f.batch(next.batchId).grantRefs,
      f.batch(batchId).grantRefs,
    );
  });

  test(`落盘未入队的 ${version ?? "无版本"} 批次在重启和继续时都不能调用 onHistoryBatch`, async (t) => {
    const f = fixture(t);
    const { batchId, snapshotId } = await f.confirm(await f.preview());
    await f.version(batchId, version, version ? "running" : "queued");
    await f.restart();
    const status = await f.call({ action: "status", batchId });
    assert.equal(status.state, "pending");
    assert.equal(status.reasonCode, "protocol");
    assert.equal(status.progress.pending, 1);
    assert.equal(status.progress.running, 0);
    await assert.rejects(f.read(batchId, 0));
    await assert.rejects(
      f.call({
        action: "resume",
        batchId,
        processorPlan: { ...plan, contractVersion: promptVersion },
      }),
      /重新选择/,
    );
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.reads, []);
    const fresh = await f.confirm(await f.preview({ snapshotId }));
    assert.deepEqual(
      f.calls.map((b) => b.batchId),
      [fresh.batchId],
    );
    await f.restart();
    assert.deepEqual(
      f.calls.map((b) => b.batchId),
      [fresh.batchId],
    );
  });
}
