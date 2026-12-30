import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { anchorEvent } from "../episode-consolidator.mjs";
import { openJournal } from "../journal.mjs";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { createTranscriptScanner } from "../transcript-scanner.mjs";

const at = Date.UTC(2026, 11, 20);
const plan = {
  agent: "Codex",
  accountRef: "processor",
  extract: { model: "fast", effort: "low" },
  verify: { model: "review", effort: "medium" },
};

// Locate synthetic pages with the real scanner. Seed the already-reviewed
// journal directly, so opening an old case never needs an extraction request.
async function fixture(t, sizes, version = promptVersion, jobFields, source) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "v332-cases-")));
  const cwd = join(dir, "project");
  await mkdir(cwd);
  const db = await openJournal(dir);
  const f = { db, clock: at + 1000, reads: [], effects: [] };
  const ready = Promise.withResolvers();
  const adapter = {
    list: async () => ({
      stamp: "stable",
      sessions: sizes.map((end, i) => ({
        id: "s" + i,
        accountRef: "library",
        sourceRev: "v1",
        archived: true,
        at: at - i,
        end,
      })),
    }),
    async readRange({ ordinal, end }) {
      f.reads.push(ordinal);
      const page = {
        cwd,
        rows: Array.from({ length: end }, (_, index) => ({
          actor: "user",
          origin: "owner",
          text: source?.(index) ?? "这次先给摘要。" + ordinal + "-" + index,
          at: at + index,
          itemId: "m" + index,
          index,
        })),
      };
      await f.onRead?.(ordinal, page);
      return page;
    },
  };
  const ctx = (f.ctx = {
    db,
    save: db.save,
    api: {},
    now: () => f.clock,
    historyAdapters: { Codex: adapter },
    onHistoryBatch: ready.resolve,
    analyzeLearning: () => f.effects.push("send"),
    cognitive: {
      commit: () => f.effects.push("commit"),
      invalidateSource: () => f.effects.push("invalidate"),
      invalidateBatch: () => ({ complete: true }),
    },
  });
  const scanner = (ctx.transcriptScanner = createTranscriptScanner(ctx));
  t.after(async () => {
    await ctx.episodeLearning?.close();
    await scanner.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const history = (ctx.api.historyRange = scanner.historyRange);
  const view = await history({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const { batchId } = await history({
    action: "confirm",
    processorPlan: plan,
    allowOnline: true,
    snapshotId: view.snapshotId,
    rangeKind: "all",
    selectionDigest: view.ranges.find((r) => r.rangeKind === "all")
      .selectionDigest,
  });
  const batch = await ready.promise;
  f.batchId = batchId;
  f.rangeKey = "rangeBatch:" + batchId;
  f.batchKey = "episodeBatch:" + batchId;
  f.change = (key, patch) => {
    const old = db.get(key);
    return db.save(key, { ...old, ...patch }, old.rev);
  };
  const processorPlan = { ...plan, promptVersion: version };
  await db.save(f.batchKey, {
    batchId,
    scanner: true,
    state: "running",
    epoch: batch.epoch,
    snapshotId: batch.snapshotId,
    selectionDigest: batch.selectionDigest,
    cutoff: batch.cutoff,
    createdAt: f.clock,
    selectedCount: sizes.length,
    grant: { grantRev: 1, readRange: batch.grantRefs, processors: [] },
    processorPlan: { ...processorPlan, key: fingerprint(processorPlan) },
  });
  f.jobIds = [];
  // The journal enumerates the most recently saved job first.
  for (const source of batch.feeds.Codex.toReversed()) {
    const { ordinal, sourceRef, sourceRev, accountRef, end } = source;
    const input = { batchId, ordinal, source: "Codex" };
    const page = await scanner.readRange(input);
    await scanner.checkpoint({ ...input, page });
    await scanner.settle({
      ...input,
      epoch: batch.epoch,
      state: "no_content",
      checked: true,
      analyzed: true,
    });
    const anchors = page.events.map(anchorEvent);
    const signature = fingerprint(sourceRef, sourceRev, { end }, version);
    const jobId = fingerprint(batchId, signature);
    f.jobIds[ordinal] = jobId;
    await db.save("episodeJob:" + jobId, {
      ...input,
      jobId,
      signature,
      audits: [
        { stage: "extract", promptVersion: version },
        { stage: "verify", promptVersion: version },
      ],
      scanner: true,
      sourceRef,
      sourceRev,
      accountRef,
      sessionId: sourceRef,
      sessionKey: fingerprint(accountRef, sourceRef, "Codex"),
      range: { ordinal, end },
      epoch: batch.epoch,
      grantRev: 1,
      extractorVersion: version,
      state: "done",
      directoryBound: true,
      projectId: null,
      located: true,
      anchors,
      eventDigest: fingerprint(anchors),
      locators: page.events.map((e) => e.locator),
      cases: [],
      candidates: anchors.map(({ length }, index) => ({
        index,
        quote: [Buffer.byteLength("这次"), length],
      })),
      results: anchors.map(() => ({
        caseOnly: true,
        operation: "unchanged",
        reason: "once",
        dependencies: [jobId],
      })),
      ...jobFields?.(ordinal, anchors),
    });
  }
  const rangePlan = { ...batch.processorPlan, contractVersion: version };
  if (version === "episode-3.3.0") delete rangePlan.contractVersion;
  await f.change(f.rangeKey, { processorPlan: rangePlan });
  const service = await installEpisodeLearning(ctx, { separateView: false });
  await service.connectScanner();
  await service.idle();
  f.reads.length = 0;
  f.register = async () => {
    const s = await stat(cwd, { bigint: true });
    await db.save("project:p", {
      id: "p",
      roots: [cwd],
      ids: { [cwd]: s.dev + ":" + s.ino },
    });
  };
  f.cases = (offset = 0) =>
    ctx.api.learningTask({ action: "cases", batchId, offset });
  return f;
}

for (const version of ["episode-3.3.0", "episode-3.3.1", promptVersion])
  test("T12 登记原未绑定目录后，只查原版本本人原话 " + version, async (t) => {
    const f = await fixture(t, [1], version);
    const active = () =>
      f.ctx.cognitiveSourceActive({
        batchId: f.batchId,
        evidenceRefs: [f.jobIds[0]],
        scope: "work",
      });
    const original = await f.cases();
    assert.equal(original.rows[0].text, "先给摘要。0-0");
    assert.equal(active(), false);
    await f.register();
    const seq = f.db.seq;
    assert.deepEqual(await f.cases(), original);
    assert.equal(f.db.seq, seq);
    assert.deepEqual(f.effects, []);
    assert.equal(active(), false);
  });

test("T12 同页各任务只读一次，失效依据共用空占位，保留总数和偏移", async (t) => {
  const f = await fixture(t, [2, 7]);
  const seq = f.db.seq;
  f.onRead = (i, page) => {
    if (!i) page.rows[0].text = "已替换";
  };
  const first = await f.cases();
  assert.equal(first.total, 9);
  assert.equal(first.next, 8);
  assert.equal(first.rows.length, 8);
  assert.deepEqual(first.rows.slice(0, 2), [
    { reason: "unavailable" },
    { reason: "unavailable" },
  ]);
  assert.deepEqual(first.rows[2], {
    text: "先给摘要。1-0",
    at,
    reason: "once",
  });
  assert.deepEqual(f.reads, [0, 1]);
  const last = await f.cases(first.next);
  assert.deepEqual(last, {
    total: 9,
    next: null,
    rows: [{ text: "先给摘要。1-6", at: at + 6, reason: "once" }],
  });
  assert.deepEqual(f.reads, [0, 1, 1]);
  assert.equal(f.db.seq, seq);
  assert.deepEqual(f.effects, []);
});

test("T12 单条与多条原文均不可读时拒绝整页，失败无写入且可重新回看", async (t) => {
  const f = await fixture(t, [1, 2]);
  const seq = f.db.seq;
  f.onRead = (i, page) => {
    if (!i) throw Object.assign(Error("moved"), { code: "CHANGED" });
    page.gaps = [{ code: "MOVED" }];
  };
  await assert.rejects(f.cases(), { code: "source" });
  assert.deepEqual(f.reads, [0, 1]);
  assert.equal(f.db.seq, seq);
  assert.deepEqual(f.effects, []);
  f.onRead = null;
  assert.equal((await f.cases()).rows.length, 3);
});

test("T12 换号不能降为占位，单条异常和多条缺口保留 ACCOUNT_CHANGED", async (t) => {
  const f = await fixture(t, [1, 2]);
  const seq = f.db.seq;
  for (const bad of [0, 1]) {
    f.onRead = (i, page) => {
      if (i !== bad) return;
      const code = "ACCOUNT_CHANGED";
      if (!i) throw Object.assign(Error(code), { code });
      page.gaps = [{ code: "CHANGED" }, { code }];
    };
    await assert.rejects(f.cases(), { code: "ACCOUNT_CHANGED" });
  }
  assert.equal(f.db.seq, seq);
  assert.deepEqual(f.effects, []);
});

test("T12 旧目录例外仍核对作者、目录和原文，不能提交查阅页为检查点", async (t) => {
  const f = await fixture(t, [1, 1], "episode-3.3.0");
  await f.register();
  const seq = f.db.seq;
  const input = { batchId: f.batchId, source: "Codex", ordinal: 0 };
  const scanner = f.ctx.transcriptScanner;
  const page = await scanner.readOnlyRange(input);
  await assert.rejects(scanner.checkpoint({ ...input, page }));
  for (const change of [
    (p) => {
      p.rows[0].origin = "unverified";
    },
    (p) => {
      p.cwd = undefined;
    },
    (p) => {
      p.rows[0].text = "这次先给详情。0-0";
    },
  ]) {
    f.onRead = (i, p) => {
      if (i === 0) change(p);
    };
    const result = await f.cases();
    assert.deepEqual(result.rows[0], { reason: "unavailable" });
    assert.equal(result.rows[1].text, "先给摘要。1-0");
  }
  assert.equal(f.db.seq, seq);
  assert.deepEqual(f.effects, []);
});

test("T12 已知失效来源不再读正文，独立来源仍可核实", async (t) => {
  const f = await fixture(t, [2, 1]);
  const invalid = f.db.get("episodeJob:" + f.jobIds[0]).sourceRef;
  f.ctx.cognitive.sourceInvalid = (ref) => ref === invalid;
  const seq = f.db.seq;
  assert.deepEqual((await f.cases()).rows, [
    { reason: "unavailable" },
    { reason: "unavailable" },
    { text: "先给摘要。1-0", at, reason: "once" },
  ]);
  assert.deepEqual(f.reads, [1]);
  assert.equal(f.db.seq, seq);
});

test("T12 资料库授权错误和未知异常都不能算作单项失效", async (t) => {
  const f = await fixture(t, [1, 1]);
  const seq = f.db.seq;
  for (const code of ["SOURCE", "PERMISSION", "READ", "NEW_ERROR", null]) {
    f.onRead = (i, page) => {
      if (!i) return;
      if (!code) throw Error("unexpected");
      page.gaps = [{ code }];
    };
    await assert.rejects(f.cases());
  }
  assert.equal(f.db.seq, seq);
  assert.deepEqual(f.effects, []);
});

test("T12 仅原先未绑定且版本已知的目录可以绕过新登记", async (t) => {
  const unknown = await fixture(t, [1], "episode-unknown");
  await unknown.register();
  await assert.rejects(unknown.cases());
  const bound = await fixture(t, [1], "episode-3.3.0", () => ({
    projectId: "original",
  }));
  await bound.register();
  await assert.rejects(bound.cases());
  assert.deepEqual(unknown.effects, []);
  assert.deepEqual(bound.effects, []);
});

test("T12 无有效操作 ID 时不匹配未关联结果，也不借用同条目的关联证明", async (t) => {
  const f = await fixture(t, [2], promptVersion, () => ({
    results: [
      { caseOnly: true },
      {
        itemId: "item",
        opId: "prior",
        association: { opId: "prior", projectId: "p" },
      },
    ],
  }));
  const get = t.mock.method(f.db, "get");
  for (const opId of [undefined, null, "", "  ", 1]) {
    const valid = await f.ctx.verifyCognitiveContribution({
      batchId: f.batchId,
      evidenceRefs: [f.jobIds[0]],
      itemId: "item",
      scope: "project/p",
      opId,
    });
    assert.equal(valid, false);
  }
  assert.ok(
    !get.mock.calls.some(({ arguments: [key] }) =>
      key.startsWith("cognitive:op:"),
    ),
  );
  assert.deepEqual(f.reads, []);
});

test("T12 错位引文不能退回整段原文，独立的未核实原话仍可查", async (t) => {
  const f = await fixture(t, [3], promptVersion, () => ({
    unverified: [2],
    candidates: [
      { index: 0, quote: [1, 6] },
      { index: 1, quote: null },
    ],
    results: [{ caseOnly: true }, { caseOnly: true }],
  }));
  const page = await f.cases();
  assert.deepEqual(page.rows, [
    { reason: "unavailable" },
    { reason: "unavailable" },
    { text: "这次先给摘要。0-2", reason: "unverified", at: at + 2 },
  ]);
  assert.deepEqual(f.reads, [0]);
});

test("T12 首条已读，第二条读取中整批撤权，迟到结果和后续请求都被拒绝", async (t) => {
  const f = await fixture(t, [1, 1]);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  f.onRead = async (i) => {
    if (i === 1) {
      entered.resolve();
      await resume.promise;
    }
  };
  const pending = f.cases();
  await entered.promise;
  try {
    await f.ctx.api.learningTask({
      action: "revoke",
      batchId: f.batchId,
      confirm: true,
    });
  } finally {
    resume.resolve();
  }
  await assert.rejects(pending);
  await assert.rejects(f.cases());
  assert.deepEqual(f.reads, [0, 1]);
});

for (const [name, change] of [
  [
    "到期",
    (f) => {
      f.clock = f.db.get(f.rangeKey).expiry;
    },
  ],
  [
    "换号",
    (f) => {
      f.ctx.quota = { Codex: { account: "other" } };
    },
  ],
  [
    "授权代次变化",
    (f) =>
      f.ctx.episodeLearning.supplement(f.batchId, {
        ...f.db.get(f.batchKey).grant,
        grantRev: 2,
      }),
  ],
  ["范围批次改版", (f) => f.change(f.rangeKey, { state: "partial" })],
  ["授权页被替换", (f) => f.change("rangeGrant:" + f.batchId + ":0", {})],
  ["已读来源检查点改版", (f) => f.change("rangePoint:" + f.batchId + ":0", {})],
  ["学习批次改版", (f) => f.change(f.batchKey, { state: "paused" })],
  [
    "已读任务改版",
    (f) => f.change("episodeJob:" + f.jobIds[0], { invalid: true }),
  ],
  [
    "已读来源失效标记变化",
    (f) => {
      const ref = f.db.get("episodeJob:" + f.jobIds[0]).sourceRef;
      f.ctx.cognitive.sourceInvalid = (id) => id === ref;
    },
  ],
  [
    "已读来源被排除",
    (f) => {
      f.ctx.isInternalSession = (_, id) => id === "s0";
    },
  ],
  [
    "已读来源已撤回",
    (f) =>
      f.db.save(
        "episodeWithdrawn:" +
          fingerprint(f.db.get("episodeJob:" + f.jobIds[0]).sourceRef),
        { withdrawnAt: f.clock },
      ),
  ],
]) {
  test("T12 返回前重验全部任务，包括占位项 · " + name, async (t) => {
    const f = await fixture(t, [1, 1]);
    f.onRead = async (i, p) => {
      if (i === 0) p.rows[0].text = "局部失效";
      else await change(f);
    };
    await assert.rejects(f.cases());
    assert.deepEqual(f.reads, [0, 1]);
    assert.deepEqual(f.effects, []);
  });
}

for (const mixed of [false, true])
  test(
    "T12 已确认的旧工作参考保留范围，查看不等于项目授权 " +
      (mixed ? "范围混版" : "原版"),
    async (t) => {
      const { hash } = await import("../journal.mjs");
      const input = {
        itemId: "old-reference",
        opId: "completed",
        maturity: "emerging",
        version: 1,
      };
      const f = await fixture(t, [1], "episode-3.3.0", () => ({
        results: [input],
      }));
      const job = f.db.get("episodeJob:" + f.jobIds[0]);
      await f.register();
      const plan = f.db.get(f.rangeKey).processorPlan;
      assert(!Object.hasOwn(plan, "contractVersion"));
      if (mixed)
        await f.change(f.rangeKey, {
          processorPlan: { ...plan, promptVersion },
        });
      const op = await f.db.save("cognitive:op:" + hash(input.opId), {
        ...input,
        batchId: f.batchId,
        grantRev: 1,
        evidenceRefs: [job.jobId],
        state: "confirmed",
        inputDigest: fingerprint(input),
        scope: "work/" + job.sessionKey,
      });
      assert.equal(f.ctx.cognitiveSourceActive(op), false);
      if (mixed) {
        assert.equal(await f.ctx.verifyCognitiveContribution(op), false);
        assert.equal(f.ctx.cognitiveSourceActive(op), false);
        assert.deepEqual(f.effects, []);
        return;
      }
      assert.equal(await f.ctx.verifyCognitiveContribution(op), true);
      assert.equal(f.ctx.cognitiveSourceActive(op), true);
      for (const patch of [
        { scope: "project/p" },
        { scope: "work/other" },
        { state: "intent" },
        { maturity: "active" },
        { inputDigest: "changed" },
        { opId: "other" },
        { version: 2 },
      ])
        assert.equal(f.ctx.cognitiveSourceActive({ ...op, ...patch }), false);
      assert.deepEqual(f.effects, []);
    },
  );

test("T29 旧引用未包含末尾拒绝，整页只给原因，后页仍可读", async (t) => {
  const safe = "这次先给摘要。";
  const f = await fixture(
    t,
    [9],
    "episode-3.3.13",
    (_n, anchors) => ({
      candidates: anchors.map((_a, index) => ({
        index,
        quote: [0, Buffer.byteLength(safe)],
      })),
    }),
    (index) => safe + (index < 8 ? "此消息严禁用于学习。" : "照常执行。"),
  );
  const first = await f.cases();
  assert.deepEqual(
    first.rows,
    Array.from({ length: 8 }, () => ({ reason: "privacy" })),
  );
  assert.equal(first.next, 8);
  const second = await f.cases(first.next);
  assert.equal(second.rows[0].text, safe);
  assert.equal(second.next, null);
  assert.deepEqual(f.effects, []);
});
