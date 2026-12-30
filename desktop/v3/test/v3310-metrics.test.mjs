import assert from "node:assert/strict";
import test from "node:test";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import {
  learningBreakdown,
  learningProgress,
  localCases,
} from "../learning-metrics.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { installLearningScanner } from "../learning-scanner.mjs";
import { setup } from "./fixtures/standard-session.mjs";

const extract = { stage: "extract", session: "e" };
const verify = { stage: "verify", session: "v" };
const owner = { actor: "owner", trusted: true, length: 12 };
const declined = {
  caseOnly: true,
  operation: "unchanged",
  reason: "notSupported",
};
const job = (patch = {}) => ({
  sessionKey: "one",
  state: "done",
  updatedAt: 1,
  located: true,
  extracted: true,
  anchors: [owner],
  pages: [[{ index: 0, start: 0, end: 12 }]],
  candidates: [{ index: 0, quote: [0, 12] }],
  results: [declined],
  audits: [extract, verify],
  requiresVerification: false,
  ...patch,
});
const progress = (...jobs) =>
  learningProgress(
    {
      createdAt: 0,
      selectedCount: new Set(jobs.map((j) => j.sessionKey)).size,
    },
    jobs,
  );

test("T23c 同会话跨页多次复核全退回只计一次，所有页完成后才计", () => {
  const first = job({
    audits: [extract, verify, { ...verify, session: "v2" }],
  });
  for (const state of [
    "local",
    "queued",
    "sending",
    "committing",
    "failed",
    "skipped",
    "pending",
  ]) {
    const p = progress(first, job({ state }));
    assert.deepEqual(
      [p.processed, p.verified, p.noVerification],
      [0, 0, 0],
      state,
    );
  }
  const p = progress(first, job(), job({ sessionKey: "two" }));
  assert.deepEqual([p.processed, p.verified, p.noVerification], [2, 2, 0]);
  assert.equal(learningBreakdown([first, job()]).active, 0);
});

test("T23c 无提议、本机筛掉、复用和旧回执缺失分开，写入不能证明复核", () => {
  const empty = job({ candidates: [], results: [], audits: [extract] });
  const local = job({
    audits: [extract],
    results: [{ ...declined, reason: "once" }],
  });
  for (const row of [
    empty,
    local,
    { ...empty, pages: [], audits: [], withheld: [0] },
  ]) {
    const p = progress(row);
    assert.deepEqual(
      [p.verified, p.noVerification, p.verificationUnknown],
      [0, 1, 0],
    );
  }
  for (const row of [
    job({ invalid: true }),
    job({ reuse: "previous" }),
    { ...empty, reuse: "previous" },
  ]) {
    const p = progress(row);
    assert.deepEqual(
      [p.verified, p.noVerification, p.verificationUnknown],
      [0, 0, 0],
    );
  }
  for (const audits of [
    undefined,
    [],
    [extract],
    [extract, { stage: "verify" }],
    [extract, { ...verify, session: "  " }],
    [extract, { ...verify, inputRefs: ["other"] }],
  ]) {
    const p = progress(job({ audits }));
    assert.deepEqual(
      [p.verified, p.noVerification, p.verificationUnknown],
      [0, 0, 1],
    );
  }
  const active = { maturity: "active", itemId: "rule", operation: "created" };
  const old = job({
    extractorVersion: "episode-3.3.8",
    requiresVerification: true,
    results: [active],
    audits: [{ ...verify, promptVersion }],
  });
  assert.equal(progress(old).verified, 0);
  assert.equal(progress(old).noVerification, 0);
  old.audits[0].promptVersion = old.extractorVersion;
  assert.equal(progress(old).verified, 1);
  const localContext = job({
    extractorVersion: promptVersion,
    audits: [{ ...extract, promptVersion }],
    results: [{ ...declined, reason: "contextUnclear" }],
  });
  assert.equal(progress(localContext).noVerification, 1);
  localContext.extractorVersion = "episode-3.3.10";
  localContext.audits[0].promptVersion = localContext.extractorVersion;
  assert.equal(progress(localContext).noVerification, 1);
  localContext.extractorVersion = old.extractorVersion;
  localContext.audits[0].promptVersion = old.extractorVersion;
  assert.equal(progress(localContext).verificationUnknown, 1);
});

test("T23c 已生效按条目标识去重，参考计入，案例、待关联和未写入均不计", () => {
  const active = { maturity: "active", itemId: "first", operation: "created" };
  const results = [
    active,
    { ...active, operation: "updated" },
    { ...active, itemId: "ref", referenceOnly: true },
    { ...active, itemId: "candidate", maturity: "emerging" },
    { ...active, itemId: "case", ...declined },
    { ...declined, reason: "awaitingProject", association: { opId: "intent" } },
    { ...active, operation: "unchanged", itemId: "other" },
    { ...active, itemId: "" },
  ];
  const jobs = results.map((r) => job({ results: [r] }));
  const b = learningBreakdown(jobs);
  assert.deepEqual(
    [b.proposals, b.accepted, b.active, b.emerging],
    [8, 4, 2, 1],
  );
  assert.deepEqual([b.caseOnly, b.unchanged, b.pending], [2, 2, 0]);
  assert.equal(progress(...jobs).verified, 1);
});

test("T23c 汇总不读正文，未知原因不进入统计键、案例原话或整条回退", () => {
  const jobs = ["__proto__", "constructor", "MODEL-EXPLANATION", "private"].map(
    (reason) =>
      job({
        anchors: [
          {
            ...owner,
            get text() {
              throw Error("不应读取正文");
            },
          },
        ],
        unverified: [0],
        results: [{ ...declined, reason }],
      }),
  );
  assert.equal(progress(...jobs).verified, 1);
  const data = learningBreakdown(jobs);
  assert.deepEqual(data.reasons, {
    unverified: 4,
    unknownReason: 3,
    privacy: 1,
  });
  assert.equal(data.readableCases, 0);
  assert.deepEqual([...localCases(jobs)], []);
});

test("T23c 扫描器只按实际条目记写入，空结果也结清，未完成的相邻页不结算", async () => {
  const points = [];
  const scanner = installLearningScanner({
    transcriptScanner: { settle: (point) => points.push(point) },
  });
  const row = job({ requiresVerification: true });
  const settle = (other) => scanner.settle(row, [row, other], { epoch: 1 });
  await settle(job({ state: "queued" }));
  await settle(job({ state: "local" }));
  assert.equal(points.length, 0);
  await settle(
    job({ results: [{ operation: "unchanged", confirmedUnchanged: true }] }),
  );
  await settle(
    job({
      results: [{ itemId: "ref", operation: "created", maturity: "active" }],
    }),
  );
  await settle(job({ state: "pending" }));
  assert.deepEqual(
    points.map((p) => [p.state, p.checked]),
    [
      ["processed", true],
      ["written", true],
      ["pending", false],
    ],
  );
});

test("T23c 真实分页回执保留拒收原因，复用范围不覆盖计数，重启不重复结算", async (t) => {
  const f = await setup(t);
  const root = "/synthetic/project";
  await f.put("project:p", { id: "p", roots: [root], ids: { [root]: "1:2" } });
  const batchId = "mixed";
  const processorPlan = {
    agent: "Codex",
    accountRef: "synthetic",
    contractVersion: promptVersion,
    extract: { model: "extract" },
    verify: { model: "review" },
  };
  const source = { sourceRef: "source", sourceRev: "r1", ordinal: 0, end: 5 };
  const batch = await f.put("rangeBatch:" + batchId, {
    batchId,
    epoch: 1,
    selectedCount: 3,
    processorPlan,
    feeds: { Codex: [source] },
    expiry: f.ctx.now() + 60000,
  });
  const examples = [
    ["报修单", "witnessMismatch", { subject: "MODEL-FRAGMENT" }],
    ["派送单", "contextUnclear", { relation: "unclear" }],
    ["收货单", "typeDisagreement", { basis: "projectFact" }],
    ["调拨单", "classificationMissing", { basis: null }],
    ["维修单", "notSupported", { operation: "reject" }],
  ];
  const events = examples.map(([subject], index) => ({
    ...source,
    eventId: "m" + index,
    actor: "user",
    origin: "owner",
    at: f.ctx.now() - 100 + index,
    text: subject + "依楼栋归类。",
    directory: { scope: "directory", rootRefs: [fingerprint(root, "1:2")] },
    locator: { index },
  }));
  const page = { events, done: true, gaps: [] };
  const calls = [],
    points = [];
  let reads = 0;
  async function analyze(req) {
    const sessionId = "synthetic-" + calls.length;
    const wire = await req.openInput({ ...req, sessionId, isolated: true });
    calls.push(req.stage);
    const data = JSON.parse(wire.split("\n").at(-1));
    if (data.events) {
      const candidates = data.events.map(({ ref, units }) => ({
        answerRef: ref,
        first: Object.keys(units)[0],
        last: Object.keys(units).at(-1),
        kind: "projectRule",
        scope: "project",
        duration: "long",
        stance: "affirm",
        recommendationSeen: false,
      }));
      return {
        sessionId,
        text: JSON.stringify({
          coverage: data.events.map((e) => e.ref),
          unreadableRefs: [],
          candidates,
        }),
      };
    }
    const [subject, , patch] = examples.find(([s]) =>
      data.candidate.quote.startsWith(s),
    );
    return {
      sessionId,
      text: JSON.stringify({
        targetId: data.targetId,
        baseVersion: data.baseVersion,
        page: data.page,
        operation: "create",
        agrees: true,
        support: ["c"],
        oppose: [],
        basis: "projectRule",
        complete: true,
        horizon: "ongoing",
        relation: "independent",
        subject,
        predicate: "依楼栋归类",
        difference: "MODEL-EXPLANATION",
        ...patch,
      }),
    };
  }
  analyze.numbered = true;
  async function boot() {
    f.ctx.analyzeLearning = analyze;
    f.ctx.transcriptScanner = {
      readRange: () => page,
      readOnlyRange: () => {
        reads++;
        return page;
      },
      readOnlyVersion: () => batch.rev,
      checkpoint: () => ({ located: true, checked: points.at(-1)?.checked }),
      settle: (point) => points.push(point),
      status: () => ({
        epoch: 1,
        state: "running",
        progress: {
          processed: 3,
          located: 3,
          analyzed: 3,
          checked: 3,
          noReview: 2,
          failed: 0,
          pending: 0,
          skipped: 0,
          running: 0,
        },
      }),
    };
    const service = await installEpisodeLearning(f.ctx);
    await service.connectScanner();
    return service;
  }
  const service = await boot();
  await f.ctx.onHistoryBatch(batch);
  await service.idle();
  const status = () => f.ctx.api.learningTask({ action: "status", batchId });
  const before = await status();
  assert.deepEqual(
    [before.processed, before.verified, before.noVerification],
    [3, 1, 0],
  );
  const b = before.learningBreakdown;
  assert.deepEqual([b.accepted, b.active, b.caseOnly], [0, 0, 5]);
  assert.deepEqual(
    b.reasons,
    Object.fromEntries(examples.map(([, code]) => [code, 1])),
  );
  assert.equal(reads, 0);
  const [row] = f.ctx.db.all("episodeJob:");
  assert.equal(row.audits.filter((a) => a.stage === "verify").length, 5);
  assert.equal(row.requiresVerification, true);
  assert.doesNotMatch(JSON.stringify([before, row]), /MODEL-|依楼栋归类/);
  assert.deepEqual(
    points.map((p) => [p.state, p.checked]),
    [["processed", true]],
  );
  const sent = [...calls];
  await f.restart();
  const restored = await boot();
  await restored.idle();
  assert.equal((await status()).verified, 1);
  assert.deepEqual((await status()).learningBreakdown, b);
  assert.equal(points.length, 1);
  const cases = await f.ctx.api.learningTask({ action: "cases", batchId });
  assert.deepEqual(
    cases.rows.map((r) => r.reason),
    examples.map(([, code]) => code),
  );
  assert.equal(reads, 1);
  await restored.revokeBatch(batchId);
  assert.equal((await status()).verified, 0);
  await assert.rejects(f.ctx.api.learningTask({ action: "cases", batchId }));
  assert.deepEqual(calls, sent);
});
