import assert from "node:assert/strict";
import test from "node:test";
import { parseExtraction } from "../episode-consolidator.mjs";
import { hash } from "../journal.mjs";
import { hasLearningReceipts, reviewKey } from "../learning-receipts.mjs";
import { fingerprint } from "../learning-access.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { privacyRanges } from "../learning-privacy.mjs";
import { createTranscriptScanner } from "../transcript-scanner.mjs";

const now = Date.UTC(2026, 11, 30);
const plan = {
  agent: "Codex",
  accountRef: "synthetic",
  extract: { model: "light", effort: "low" },
  verify: { model: "deep", effort: "medium" },
};
const person = "虚构甲";
const label = "联系人：" + person + "。";
const question = label + "周报用什么顺序？\nA. 先写结论\nB. 先写细节";
const report = "以后周报先写结论。";
const bare = report + "发给" + person + "。";
const rule = "以后内部文档一律用简体中文。";
const firstSix = [
  "A",
  ...Array.from({ length: 5 }, (_, i) => "第" + i + "项已检查。"),
];
const proposal = (answerRef) => ({
  answerRef,
  kind: "standard",
  scope: "work",
  duration: "long",
  stance: "affirm",
  recommendationSeen: false,
});

// Exercise the scanner's real grants, cursor binding and replay, and the
// pipeline's numbered transport. Only the source, journal, provider and
// final commit are in-memory doubles. A reboot retains just the journal.
async function fixture(t, pages = [[question], [...firstSix, bare, rule]]) {
  let records = new Map();
  const f = { calls: [], writes: [], reads: [], attempts: 0 };
  const db = {
    get: (key) => records.get(key),
    all: (prefix) =>
      [...records].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v),
  };
  let serial = 0;
  const analyzeLearning = async (request) => {
    f.attempts++;
    const sessionId = "mock-" + ++serial;
    await f.beforeOpen?.();
    const input = await request.openInput({
      ...request,
      sessionId,
      isolated: true,
    });
    const data = JSON.parse(input.split("\n").at(-1));
    f.calls.push(data);
    const result = data.events
      ? {
          coverage: data.events.map((x) => x.ref),
          unreadableRefs: [],
          candidates: data.events.flatMap(({ ref, units }) => {
            const first = ref + ".1";
            return [report, rule].includes(units?.[first])
              ? [{ ...proposal(ref), first, last: first }]
              : [];
          }),
        }
      : {
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          page: data.page,
          operation: "support",
          support: ["c", ...data.old.map((x) => x.ref)],
          oppose: [],
          agrees: true,
          basis: "other",
          complete: true,
          horizon: "ongoing",
          relation: "independent",
        };
    return { sessionId, text: JSON.stringify(result) };
  };
  analyzeLearning.numbered = true;
  const source = {
    list: async () => ({
      stamp: "fixed",
      sessions: [
        {
          id: "session",
          accountRef: "library",
          sourceRev: "v1",
          end: pages.flat().length,
          archived: false,
          at: now - 1000,
        },
      ],
    }),
    async readRange(entry, { cursor }) {
      const n = cursor ?? 0;
      f.reads.push(n);
      const start = pages.slice(0, n).flat().length;
      const rows = pages[n].map((text, i) => ({
        text,
        index: start + i,
        itemId: "event-" + (start + i),
        actor: n || i ? "user" : "assistant",
        origin: n || i ? "owner" : "model_suggestion",
        at: now - 1000 + start + i,
      }));
      return { rows, next: n + 1 < pages.length ? n + 1 : null };
    },
  };
  async function close() {
    await f.service?.close();
    await f.ctx?.transcriptScanner.close();
  }
  t.after(close);
  f.boot = async () => {
    await close();
    if (f.crash) {
      records = f.crash;
      f.crash = undefined;
    }
    const ctx = (f.ctx = {
      db,
      api: {},
      now: () => now,
      historyAdapters: { Codex: source },
      async save(key, value, rev = 0) {
        assert.equal(db.get(key)?.rev ?? 0, rev, key);
        const row = structuredClone({ ...value, rev: rev + 1 });
        records.set(key, row);
        if (key.startsWith("episodeJob:") && f.stop?.(row)) {
          f.stop = undefined;
          f.crash = structuredClone(records);
          f.service.suspend("checkpoint");
        }
        return row;
      },
      analyzeLearning,
      cognitive: {
        async revalidate(check) {
          f.checked = new Map();
          for (const op of db.all("cognitive:op:"))
            f.checked.set(op.opId, await check(op));
        },
        async commit(input, check) {
          await f.beforeCommit?.();
          await check();
          f.writes.push(input);
          return { version: 1 };
        },
        invalidateBatch: async () => ({ complete: true }),
        invalidateSource: async () => ({ complete: true }),
      },
    });
    f.service = await installEpisodeLearning(ctx, { separateView: false });
    ctx.transcriptScanner = createTranscriptScanner(ctx);
    ctx.api.historyRange = ctx.transcriptScanner.historyRange;
    ctx.transcriptScanner.recover();
    await f.service.connectScanner();
    await f.service.idle();
  };
  await f.boot();
  f.run = async () => {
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
    f.batchId = batchId;
    await queued.promise;
    await f.service.idle();
  };
  f.answer = () => db.all("episodeJob:").find((j) => j.cursorToken);
  f.private = () => {
    assert.ok(!JSON.stringify(f.calls).includes(person));
    assert.ok(!JSON.stringify(f.writes).includes(person));
    const journal = JSON.stringify([...records]);
    assert.ok(!journal.includes(person));
    assert.ok(!journal.includes(hash(person)));
    assert.ok(!journal.includes(fingerprint(person)));
    assert.ok(!journal.includes("⟦P:"));
  };
  return f;
}

test("T22 跨扫描页补问先查整组，后一个提取页的裸姓名不能进入复核或长期记录", async (t) => {
  const f = await fixture(t);
  assert.equal(privacyRanges(question).length, 1);
  assert.deepEqual(privacyRanges(bare), []);
  await f.run();
  f.private();
  assert.deepEqual(f.answer().withheld, [6]);
  assert.equal(f.answer().state, "done");
  assert.match(f.calls[0].context[0].text, /联系人：⟦P:/u);
  assert.deepEqual(f.calls[1].context, []);
  assert.deepEqual(
    f.calls.map((x) => x.candidate?.quote ?? "extract"),
    ["extract", "extract", rule],
  );
  assert.deepEqual(
    f.writes.map((x) => x.item.trigger),
    [rule],
  );
  assert.deepEqual(f.writes[0].evidenceRefs, [f.answer().jobId]);
});

test("T22 跨扫描页同一提取页的裸值只拦本条，不挡独立要求", async (t) => {
  const f = await fixture(t, [[question], ["A", bare, rule]]);
  await f.run();
  f.private();
  assert.deepEqual(f.answer().withheld, [1]);
  assert.equal(f.answer().state, "done");
  assert.deepEqual(
    f.writes.map((x) => x.item.trigger),
    [rule],
  );
});

test("T22 末页只剩裸值时不发空请求，先前候选和下一扫描页继续", async (t) => {
  const f = await fixture(t, [
    [question],
    ["A", report, ...firstSix.slice(2), bare],
    [rule],
  ]);
  await f.run();
  f.private();
  assert.equal(f.answer().state, "done");
  assert.deepEqual(f.answer().withheld, [6]);
  assert.deepEqual(
    f.calls
      .filter((c) => c.events)
      .map((c) => c.events.length)
      .sort(),
    [1, 6],
  );
  assert.deepEqual(
    f.writes.map((x) => x.item.trigger).sort(),
    [report, rule].sort(),
  );
});

test("T22 普通要求与再次明确标注的同名值均可继续，复核不携带前页问题", async (t) => {
  const f = await fixture(t, [[question], [...firstSix, report + label, rule]]);
  await f.run();
  f.private();
  assert.deepEqual(f.answer().withheld, []);
  assert.deepEqual(
    f.writes.map((x) => x.item.trigger),
    [report, rule],
  );
  const verified = f.calls.filter((x) => x.candidate);
  assert.match(verified[0].candidate.owner, /联系人：⟦P:/u);
  assert.ok(verified.every((x) => !x.candidate.question));
  const aliases = JSON.stringify(f.calls).match(/⟦P:[^⟧]+⟧/gu);
  assert.equal(new Set(aliases).size, 3);
  assert.deepEqual(
    f.answer().audits.map((a) => a.inputRefs.length),
    [2, 1, 1, 1],
  );
});

// A pre-fix journal may already contain a wire page or a proposal for
// the safe first sentence. Only the source coordinates were saved.
function oldPage(job) {
  const row = { index: 6, start: 0, end: Buffer.byteLength(bare) };
  job.withheld = [];
  if (!job.pages[1].some((r) => r.index === 6)) job.pages[1].unshift(row);
  return row;
}
function oldProposal(job, row) {
  const data = [...firstSix, bare, rule].map((text) => ({ text }));
  const result = parseExtraction(
    {
      coverage: ["e6"],
      candidates: [{ ...proposal("e6"), ownerQuote: report }],
    },
    job,
    data,
    [row],
  );
  assert.equal(result.candidates[0].index, 6);
  return result.candidates[0];
}

for (const stage of ["extract", "verify"]) {
  test(
    "T22 崩溃恢复再核前页问题，跳过已排队的裸值并保留安全页 · " + stage,
    async (t) => {
      const f = await fixture(t);
      f.stop = (j) =>
        j.cursorToken &&
        j.stage === stage &&
        j.state === "queued" &&
        j.cursor === (stage === "extract" ? 1 : 0);
      await f.run();
      assert.ok(f.crash);
      const job = f.crash.get("episodeJob:" + f.answer().jobId);
      const row = oldPage(job);
      if (stage === "verify" && !job.candidates.some((c) => c.index === 6))
        job.candidates.unshift(oldProposal(job, row));
      f.calls.length = 0;
      await f.boot();
      f.private();
      assert.equal(f.answer().state, "done");
      assert.deepEqual(
        f.calls.map((x) => x.candidate?.quote ?? "extract"),
        stage === "extract" ? ["extract", rule] : [rule],
      );
      assert.deepEqual(
        f.writes.map((x) => x.item.trigger),
        [rule],
      );
      if (stage === "verify")
        assert.equal(f.answer().results[0].reason, "privacy");
      await f.boot();
      assert.equal(f.writes.length, 1);
    },
  );
}

test("T22 跨扫描页的安全旧证据可参与比较，补问页不计入新证据", async (t) => {
  const f = await fixture(t, [
    [question],
    [...firstSix, report + label],
    [report],
  ]);
  await f.run();
  f.private();
  const prior = f.answer();
  const comparison = f.calls.find((x) => x.old?.length);
  assert.match(comparison.old[0].owner, /联系人：⟦P:/u);
  const refs = f.writes.find((x) => x.evidenceRefs.length === 2).evidenceRefs;
  assert.ok(refs.includes(prior.jobId));
  assert.ok(!refs.includes(prior.cases[0].question.jobId));
});

test("T22 旧提议含裸值，不可用于新一页的复核或作为新记录的证据", async (t) => {
  const f = await fixture(t, [[question], [...firstSix, bare, rule], [report]]);
  f.stop = (j) =>
    j.cursorToken &&
    j.anchors.length === 1 &&
    j.stage === "verify" &&
    j.state === "queued";
  await f.run();
  const prior = f.crash.get("episodeJob:" + f.answer().jobId);
  const c = oldProposal(prior, oldPage(prior));
  prior.candidates.push(c);
  prior.results.push({
    caseId: c.caseId,
    operation: "created",
    opId: "old",
    itemId: "old-report",
    dependencies: [prior.jobId],
  });
  prior.cursor = prior.results.length;
  f.calls.length = f.writes.length = 0;
  await f.boot();
  f.private();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].old, []);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].item.trigger, report);
  assert.ok(!f.writes[0].evidenceRefs.includes(prior.jobId));
});

for (const state of ["intent", "confirmed"]) {
  test(
    "T22 核验同页安全回执后仍需单独检查有风险的旧写入 · " + state,
    async (t) => {
      const f = await fixture(t);
      await f.run();
      const job = structuredClone(f.answer());
      const input = f.writes[0];
      const safe = {
        automatic: true,
        state: "confirmed",
        rev: 1,
        version: input.baseVersion + 1,
        kind: input.item.kind,
        maturity: input.item.maturity,
        opId: input.opId,
        itemId: input.item.itemId,
        scope: input.item.scope,
        batchId: input.batchId,
        grantRev: input.grantRev,
        baseVersion: input.baseVersion,
        relation: input.relation,
        evidenceRefs: input.evidenceRefs,
        caseIds: input.caseIds,
        inputDigest: fingerprint(input),
      };
      const c = oldProposal(job, oldPage(job));
      const itemId = "old-report";
      const opId = fingerprint(
        itemId,
        0,
        safe.evidenceRefs,
        c.caseId,
        c.action,
        "create",
      );
      const risk = {
        ...safe,
        itemId,
        opId,
        caseIds: [c.caseId],
        inputDigest: "prior",
        state,
      };
      job.candidates.push(c);
      // Supply an independent synthetic review for this selection, so a
      // missing stamp cannot hide a failure to recheck the private page.
      const audit = {
        ...job.audits.find((a) => a.stage === "verify"),
        session: fingerprint("fictional-prior"),
        inputDigest: hash("fictional-review"),
        outputDigest: hash("fictional-verdict"),
      };
      audit.reviewKey = reviewKey(job, job.cursor, audit);
      job.audits.push(audit);
      const processor = f.ctx.db.get(
        "episodeBatch:" + job.batchId,
      ).processorPlan;
      assert.ok(hasLearningReceipts(job, job.cursor, processor));
      assert.equal(
        hasLearningReceipts(job, job.cursor, {
          ...processor,
          accountRef: "unrelated",
        }),
        false,
      );
      job.opId = opId;
      job.state = "committing";
      await f.ctx.save("episodeJob:" + job.jobId, job, job.rev);
      for (const op of [safe, risk])
        await f.ctx.save("cognitive:op:" + hash(op.opId), op);
      f.calls.length = f.writes.length = 0;
      await f.boot();
      assert.equal(f.checked.get(safe.opId), true);
      assert.equal(f.checked.get(opId), false);
      assert.equal(f.answer().results.length, 1);
      assert.deepEqual(f.ctx.db.get("cognitive:op:" + hash(opId)), risk);
      assert.deepEqual(f.calls, []);
      assert.deepEqual(f.writes, []);
      f.private();
    },
  );
}

for (const [name, change, reason] of [
  ["原授权", (j) => j.grantRev++, "grant"],
  [
    "原修订",
    (j) => {
      j.sourceRev = "v2";
    },
    "protocol",
  ],
  ["封存范围", (j) => j.range.end++, "protocol"],
  [
    "原协议",
    (j) => {
      j.extractorVersion = "episode-3.3.8";
    },
    "protocol",
  ],
]) {
  test(
    "T22 重启复核前页" + name + "不符，拒绝读取该页或发出候选",
    async (t) => {
      const f = await fixture(t);
      f.stop = (j) =>
        j.cursorToken && j.stage === "verify" && j.state === "queued";
      await f.run();
      const source = f.answer().cases[0].question.jobId;
      change(f.crash.get("episodeJob:" + source));
      f.calls.length = f.reads.length = 0;
      await f.boot();
      assert.equal(f.answer().reason, reason);
      assert.ok(!f.reads.includes(0));
      assert.deepEqual(f.calls, []);
      assert.deepEqual(f.writes, []);
    },
  );
}

for (const point of ["交接", "写入"]) {
  test(
    "T22 仅供隐私检查的前页在" + point + "前变化，不能沿用旧检查",
    async (t) => {
      const pages = [[question], [...firstSix, bare, rule]];
      const f = await fixture(t, pages);
      const revise = () => {
        pages[0][0] = question.replace("甲", "乙");
      };
      if (point === "交接")
        f.beforeOpen = () => {
          if (f.attempts === 2) revise();
        };
      else f.beforeCommit = revise;
      await f.run();
      assert.equal(f.attempts, point === "交接" ? 2 : 3);
      assert.equal(f.calls.length, point === "交接" ? 1 : 3);
      assert.deepEqual(f.writes, []);
      assert.equal(f.answer().reason, "source");
      f.private();
    },
  );
}

test("T22 后页交接前撤回，重启也不再读取或发出", async (t) => {
  const f = await fixture(t);
  f.beforeOpen = () =>
    f.attempts === 2 &&
    f.ctx.api.historyRange({
      action: "revoke",
      confirm: true,
      batchId: f.batchId,
    });
  await f.run();
  assert.equal(f.attempts, 2);
  const before = f.reads.length;
  await f.boot();
  assert.equal(f.reads.length, before);
  assert.equal(f.attempts, 2);
  assert.equal(f.ctx.transcriptScanner.status(f.batchId).state, "revoked");
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].context[0].text, /联系人：⟦P:/u);
  assert.deepEqual(f.writes, []);
  f.private();
});
