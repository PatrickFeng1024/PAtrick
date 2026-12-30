import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openJournal } from "../journal.mjs";
import { promptVersion } from "../learning-access.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { createTranscriptScanner } from "../transcript-scanner.mjs";

const now = Date.UTC(2026, 11, 30);
const expiry = now + 86400000;
const retired = "episode-3.3.8";
const rule = "本项目以后内部文档一律用简体中文。";
const plan = {
  agent: "Codex",
  accountRef: "synthetic",
  extract: { model: "light", effort: "low" },
  verify: { model: "deep", effort: "medium" },
};
function grant(readRange, grantRev = 1) {
  return {
    grantRev,
    expiry,
    readRange,
    processors: ["extract", "verify"].map((purpose) => ({
      purpose,
      agent: plan.agent,
      accountRef: plan.accountRef,
      allowedRefs: readRange,
      expiry,
    })),
  };
}

// Reopen the journal, including its task cursors. Count attempts separately
// from input releases and calls into the store, even if a guard later throws.
async function fixture(t, history = false) {
  const dir = await mkdtemp(join(tmpdir(), "episode-access-"));
  const f = { attempts: [], sends: [], commits: [], reads: [] };
  let sequence = 0;
  async function close() {
    await f.service?.close();
    await f.ctx?.transcriptScanner?.close();
    await f.db?.close();
  }
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  f.boot = async () => {
    await close();
    const db = (f.db = await openJournal(dir));
    const ctx = (f.ctx = {
      db,
      api: {},
      now: () => now,
      reconcileLearning: () => f.reconcile?.(),
      async save(key, row, ...rest) {
        const saved = await db.save(key, row, ...rest);
        if (key.startsWith("episodeJob:")) {
          if (row.stage === f.stop && row.state === "queued")
            ctx.episodeLearning.suspend("checkpoint");
          await f.onSave?.(saved);
        }
        return saved;
      },
      async rereadLearning(j) {
        f.reads.push(j.sourceRef);
        return [
          {
            text: rule,
            eventId: j.sourceRef,
            actor: "user",
            origin: "owner",
            at: now - 1000,
          },
        ];
      },
      async analyzeLearning(req) {
        f.attempts.push(req.stage);
        const sessionId = "synthetic-" + ++sequence;
        const text = await req.openInput({ ...req, sessionId, isolated: true });
        f.sends.push(req.stage);
        const data = JSON.parse(text.split("\n").at(-1));
        if (f.disconnect) throw Error("lost");
        const result = data.events
          ? {
              coverage: data.events.map((e) => e.ref),
              missing: [],
              candidates: data.events
                .filter((e) => e.actor === "owner")
                .map((e) => ({
                  answerRef: e.ref,
                  ownerQuote: e.text,
                  kind: "standard",
                  scope: "project",
                  duration: "long",
                  stance: "affirm",
                })),
            }
          : {
              targetId: data.targetId,
              baseVersion: data.baseVersion,
              page: data.page,
              operation: "support",
              agrees: true,
              support: ["c", ...data.old.map((e) => e.ref)],
              oppose: [],
              complete: !f.incomplete,
            };
        return { sessionId, text: JSON.stringify(result) };
      },
      cognitive: {
        async commit(input, check) {
          f.commits.push(input);
          await check();
          return { version: 1 };
        },
        invalidateBatch: async () => ({ complete: true }),
      },
    });
    f.service = await installEpisodeLearning(ctx, { separateView: false });
    if (history) {
      ctx.historyAdapters = {
        Codex: {
          list: async () => ({
            stamp: "fixed",
            sessions: [
              {
                id: "session",
                accountRef: "library",
                sourceRev: "v1",
                end: 1,
                archived: false,
                at: now - 1000,
              },
            ],
          }),
          async readRange() {
            f.reads.push("scanner");
            return {
              rows: [
                {
                  actor: "user",
                  origin: "owner",
                  text: rule,
                  itemId: "event",
                  index: 0,
                  at: now - 1000,
                },
              ],
            };
          },
        },
      };
      ctx.transcriptScanner = createTranscriptScanner(ctx);
      ctx.api.historyRange = ctx.transcriptScanner.historyRange;
      ctx.transcriptScanner.recover();
      await f.service.connectScanner();
    }
    await f.service.idle();
  };
  f.scan = async () => {
    const queued = Promise.withResolvers();
    const enqueue = f.ctx.onHistoryBatch;
    f.ctx.onHistoryBatch = (b) =>
      enqueue(b).then(queued.resolve, queued.reject);
    const history = f.ctx.api.historyRange;
    const view = await history({
      action: "preview",
      sources: ["Codex"],
      processorPlan: plan,
    });
    const { batchId } = await history({
      action: "confirm",
      allowOnline: true,
      processorPlan: plan,
      snapshotId: view.snapshotId,
      rangeKind: "all",
      selectionDigest: view.ranges.find((r) => r.rangeKind === "all")
        .selectionDigest,
    });
    await queued.promise;
    await f.service.idle();
    return batchId;
  };
  f.job = (id) => f.db.all("episodeJob:").find((j) => j.batchId === id);
  f.batch = (id) => f.db.get("episodeBatch:" + id);
  f.patch = (key, patch) => {
    const row = f.db.get(key);
    return f.db.save(key, { ...row, ...patch }, row.rev);
  };
  f.patchJob = (id, patch) => f.patch("episodeJob:" + f.job(id).jobId, patch);
  f.patchPlan = (id, promptVersion) =>
    f.patch("episodeBatch:" + id, {
      processorPlan: { ...f.batch(id).processorPlan, promptVersion },
    });
  f.run = async (
    batchId,
    allowPrevious = false,
    permission = grant([batchId]),
  ) => {
    await f.service.enqueue({
      batchId,
      processorPlan: { ...plan, allowPrevious },
      grant: permission,
      jobs: [
        {
          sourceRef: batchId,
          sourceRev: "r1",
          sessionId: batchId,
          accountRef: "library",
          range: [0, 1],
          projectId: "p",
        },
      ],
    });
    await f.service.idle();
  };
  f.reset = () => {
    f.stop = undefined;
    f.attempts.length = f.sends.length = f.commits.length = f.reads.length = 0;
  };
  f.effects = () => [f.attempts, f.sends, f.commits.length];
  await f.boot();
  return f;
}

for (const stage of ["locate", "extract", "verify"])
  for (const extractorVersion of [retired, undefined])
    test(`T22 重启 ${stage}，当前批次不能沿用${extractorVersion ?? "缺版本"}任务`, async (t) => {
      const f = await fixture(t);
      f.stop = stage;
      await f.run("current");
      assert.equal(f.job("current").stage, stage);
      assert.equal(f.job("current").state, "queued");
      assert.equal(
        f.batch("current").processorPlan.promptVersion,
        promptVersion,
      );
      await f.patchJob("current", { extractorVersion });
      f.reset();
      await f.boot();
      assert.deepEqual(f.effects(), [[], [], 0]);
      assert.deepEqual(f.reads, []);
      assert.equal(f.job("current").reason, "protocol");
    });

test("T22 同版断点可继续一次复核和提交", async (t) => {
  const f = await fixture(t);
  f.stop = "verify";
  await f.run("current");
  f.reset();
  await f.boot();
  assert.deepEqual(f.effects(), [["verify"], ["verify"], 1]);
  assert.equal(f.job("current").state, "done");
});

test("T22 原工作已重新登记，补授权不能把旧任务绑定到下一代工作许可", async (t) => {
  const f = await fixture(t);
  const processorPlan = { ...plan, contractVersion: promptVersion };
  const work = await f.db.save("work:live", {
    id: "live",
    projectId: "p",
    agent: "Codex",
    messages: [{ id: "m", text: rule, by: "你", at: now - 1000 }],
  });
  await f.db.save("workStudy:live", {
    workId: work.id,
    projectId: work.projectId,
    processorPlan,
    expiry,
  });
  f.stop = "verify";
  await f.service.observeWork(work, {
    processorPlan,
    grant: grant(["work:live"]),
  });
  await f.service.idle();
  assert.deepEqual(f.sends, ["extract"]);
  const [{ batchId }] = f.db.all("episodeJob:");
  await f.patch("workStudy:live", { expiry: expiry + 1000 });
  f.reset();
  await f.boot();
  assert.deepEqual(f.effects(), [[], [], 0]);
  await f.service.supplement(batchId, grant(["work:live"], 2));
  await f.service.idle();
  assert.deepEqual(f.effects(), [[], [], 0]);
  assert.equal(f.job(batchId).grantRev, 1);
});

test("T22 给原任务补授权只允许完成本次复核，不替后来批次续期", async (t) => {
  const f = await fixture(t);
  const original = grant(["first"]);
  original.processors[1].expiry = now;
  await f.run("first", false, original);
  assert.equal(f.job("first").reason, "grant");
  await f.service.supplement("first", grant(["first"], 2));
  await f.service.idle();
  assert.equal(f.commits.length, 1);
  f.reset();
  await f.boot();
  await f.run("second", true);
  assert.deepEqual(f.effects(), [["extract"], ["extract"], 0]);
  assert.equal(f.job("second").reason, "blocked");
  assert.ok(!f.reads.includes("first"));
  await f.service.revokeBatch("first");
  assert.equal(f.batch("first").originalGrant, undefined);
});

test("T22 同版历史暂停后可按原范围继续，授权代数不变", async (t) => {
  const f = await fixture(t, true);
  f.stop = "verify";
  const batchId = await f.scan();
  const before = f.job(batchId);
  assert.equal(before.state, "queued");
  for (const action of ["pause", "resume"])
    await f.ctx.api.learningTask({ action, batchId });
  f.reset();
  f.service.suspend("");
  await f.service.idle();
  assert.deepEqual(f.effects(), [["verify"], ["verify"], 1]);
  assert.equal(f.job(batchId).grantRev, before.grantRev);
  assert.equal(f.job(batchId).epoch, f.db.get("rangeBatch:" + batchId).epoch);
});

for (const [name, patch] of [
  [
    "任务同时声明旧协议",
    (f) => f.patchJob("current", { contractVersion: retired }),
  ],
  [
    "提取回执来自旧协议",
    (f) =>
      f.patchJob("current", {
        audits: f
          .job("current")
          .audits.map((a) => ({ ...a, promptVersion: retired })),
      }),
  ],
  [
    "任务被移入另一批次",
    async (f) => {
      const b = f.batch("current");
      await f.db.save("episodeBatch:other", { ...b, batchId: "other" });
      await f.patchJob("current", { batchId: "other" });
    },
  ],
  [
    "批次授权已换代",
    (f) => f.patch("episodeBatch:current", { grant: grant(["current"], 2) }),
  ],
])
  test(`T22 ${name}时不能恢复复核`, async (t) => {
    const f = await fixture(t);
    f.stop = "verify";
    await f.run("current");
    await patch(f);
    f.reset();
    await f.boot();
    assert.deepEqual(f.effects(), [[], [], 0]);
  });

for (const [name, patch] of [
  ["旧批次", (f) => f.patchPlan("first", retired)],
  ["缺批次协议", (f) => f.patchPlan("first", undefined)],
  [
    "批次协议冲突",
    (f) =>
      f.patch("episodeBatch:first", {
        processorPlan: {
          ...f.batch("first").processorPlan,
          contractVersion: retired,
        },
      }),
  ],
  ["过期授权代数", (f) => f.patchJob("first", { grantRev: 2 })],
  ["过期任务代次", (f) => f.patchJob("first", { epoch: 0 })],
  [
    "原复核许可到期",
    (f) => {
      const original = grant(["first"]);
      original.processors[1].expiry = now;
      return f.patch("episodeBatch:first", { grant: original });
    },
  ],
])
  test(`T22 补充新授权不能让前序证据越权，${name}`, async (t) => {
    const f = await fixture(t);
    await f.run("first");
    assert.equal(f.commits.length, 1);
    await f.run("second");
    assert.equal(f.job("second").reason, "blocked");
    await patch(f);
    f.reset();
    await f.boot();
    await f.service.supplement("second", grant(["first", "second"], 2));
    await f.service.idle();
    assert.deepEqual(f.effects(), [[], [], 0]);
    assert.ok(!f.reads.includes("first"));
  });

for (const state of ["sending", "committing"])
  test(`T22 ${state} 意图落盘时前序任务已换版`, async (t) => {
    const f = await fixture(t);
    await f.run("first");
    f.stop = "verify";
    await f.run("second", true);
    f.reset();
    let changed = false;
    f.onSave = async (row) => {
      if (row.state === state && !changed) {
        changed = true;
        await f.patchJob("first", { extractorVersion: retired });
      }
    };
    await f.boot();
    assert.ok(changed);
    assert.deepEqual(f.sends, state === "committing" ? ["verify"] : []);
    assert.equal(f.commits.length, 0);
  });

test("T22 换版后不能用原重试摘要或补授权重发未决交接，撤回仍保留锁", async (t) => {
  const f = await fixture(t);
  f.disconnect = true;
  await f.run("first");
  const batchId = "first";
  const { retryScope } = await f.ctx.api.learningTask({
    action: "status",
    batchId,
  });
  assert.ok(retryScope);
  await f.patchJob(batchId, { extractorVersion: retired });
  f.disconnect = false;
  f.reset();
  await f.boot();
  const retry = { action: "retry", batchId, confirm: true, retryScope };
  await assert.rejects(f.ctx.api.learningTask(retry));
  assert.equal(
    (await f.ctx.api.learningTask({ action: "status", batchId })).retryScope,
    undefined,
  );
  await f.service.supplement(batchId, grant([batchId], 2));
  await f.service.idle();
  assert.equal(f.job(batchId).grantRev, 1);
  assert.equal(
    (await f.ctx.api.learningTask({ action: "status", batchId })).retryScope,
    undefined,
  );
  assert.equal(f.service.deliveryBlocked(batchId), true);
  await f.service.control({ action: "revoke", batchId, confirm: true });
  await f.boot();
  assert.equal(f.service.deliveryBlocked(batchId), true);
  assert.deepEqual(f.effects(), [[], [], 0]);
});

test("T22 旧协议发送意图不能因重启后的未发送判断而解锁", async (t) => {
  const f = await fixture(t);
  f.stop = "extract";
  await f.run("first");
  await f.patchJob("first", {
    state: "sending",
    extractorVersion: retired,
  });
  f.reset();
  let checks = 0;
  f.reconcile = () => {
    checks++;
    return "not_sent";
  };
  await f.boot();
  assert.equal(checks, 0);
  assert.equal(f.service.deliveryBlocked("first"), true);
  const status = await f.ctx.api.learningTask({
    action: "status",
    batchId: "first",
  });
  assert.equal(status.retryScope, undefined);
  await assert.rejects(
    f.ctx.api.learningTask({
      action: "retry",
      batchId: "first",
      confirm: true,
    }),
  );
  assert.deepEqual(f.effects(), [[], [], 0]);
});

test("T22 超前记录的授权代数不能在补授权时碰巧生效", async (t) => {
  const f = await fixture(t);
  f.stop = "verify";
  await f.run("first");
  await f.patchJob("first", { grantRev: 2, epoch: 2 });
  f.reset();
  await f.boot();
  assert.deepEqual(f.effects(), [[], [], 0]);
  await assert.rejects(f.service.supplement("first", grant(["first"], 2)), {
    code: "grant",
  });
  const status = await f.ctx.api.learningTask({
    action: "status",
    batchId: "first",
  });
  assert.equal(status.retryScope, undefined);
  await f.boot();
  assert.deepEqual(f.effects(), [[], [], 0]);
});

for (const [name, versions] of [
  ["过旧", { contractVersion: retired }],
  ["缺失", { contractVersion: undefined }],
  ["冲突", { promptVersion: retired }],
])
  test(`T22 原历史范围协议${name}不能用新任务续跑`, async (t) => {
    const f = await fixture(t, true);
    f.stop = "verify";
    const id = await f.scan();
    assert.deepEqual(f.sends, ["extract"]);
    const key = "rangeBatch:" + id;
    const range = await f.patch(key, {
      processorPlan: { ...f.db.get(key).processorPlan, ...versions },
    });
    const checkpoint = f.db.get("rangePoint:" + id + ":0");
    f.reset();
    await f.boot();
    assert.deepEqual(f.effects(), [[], [], 0]);
    assert.deepEqual(f.reads, []);
    assert.equal(f.job(id).reason, "protocol");
    assert.equal(f.db.get(key).rev, range.rev);
    assert.equal(f.db.get("rangePoint:" + id + ":0").rev, checkpoint.rev);
  });

test("T22 旧历史的已核实案例仍能按原协议在本机读取，撤回后失效", async (t) => {
  const f = await fixture(t, true);
  f.incomplete = true;
  const id = await f.scan();
  const job = f.job(id);
  assert.equal(job.state, "done");
  assert.equal(job.results[0].caseOnly, true);
  const key = "rangeBatch:" + id;
  await f.patch(key, {
    processorPlan: { ...f.db.get(key).processorPlan, contractVersion: retired },
  });
  await f.patchPlan(id, retired);
  await f.patchJob(id, {
    extractorVersion: retired,
    audits: job.audits.map((a) => ({ ...a, promptVersion: retired })),
  });
  f.reset();
  const cases = () => f.ctx.api.learningTask({ action: "cases", batchId: id });
  const before = f.job(id);
  for (let i = 0; i < 2; i++) {
    await f.boot();
    assert.equal((await cases()).rows[0].text, rule);
    assert.deepEqual(f.job(id), before);
  }
  await f.ctx.api.learningTask({
    action: "revoke",
    batchId: id,
    confirm: true,
  });
  await assert.rejects(cases());
  assert.deepEqual(f.effects(), [[], [], 0]);
});
