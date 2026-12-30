import test from "node:test";
import assert from "node:assert/strict";
import { nativeObservation } from "../chat-observe.mjs";
import { normalizeNativeQuestion } from "../decisions.mjs";
import {
  anchorEvent,
  materialize,
  parseExtraction,
  restoredCases,
} from "../episode-consolidator.mjs";
import { deliveryEvidence } from "../experience.mjs";
import { fingerprint } from "../learning-access.mjs";
import {
  matchesDecisionProof,
  workBatch,
  workEvents,
} from "../learning-live.mjs";
import {
  installQuestionRouter,
  settledDecisions,
} from "../question-router.mjs";

// Only the journal and native transport are in memory. Answers, settled
// decisions, acceptance and live projections use the production entry points.
function session(goal = "整理报告") {
  let clock = 1800000000000;
  let w = {
    id: "work",
    native: true,
    agent: "Codex",
    goal,
    rev: 1,
    generation: 1,
    phase: "chat",
    status: "active",
    decisions: [],
    messages: [{ id: "input", by: "你", text: goal, at: clock }],
  };
  const ctx = {
    api: {},
    now: () => ++clock,
    settings: () => ({ agents: ["Codex"], judgmentMode: "manual", rev: 1 }),
    db: { get: (key) => (key === "work:work" ? w : undefined) },
    save(key, data, rev) {
      assert.equal(key, "work:work");
      assert.equal(rev, w.rev);
      w = structuredClone({ ...data, rev: rev + 1 });
      return w;
    },
    continueNative() {},
  };
  installQuestionRouter(ctx);
  const update = (patch) => ctx.save("work:work", { ...w, ...patch }, w.rev);
  async function reply(text) {
    const messages = [
      ...w.messages,
      { id: "m" + w.rev, by: w.agent, text, at: ++clock },
    ];
    const requestReceipts = w.requestReceipts?.map((r) => ({
      ...r,
      dispatch: "settled",
    }));
    const decisions = settledDecisions({ ...w, messages, requestReceipts });
    update({
      messages,
      requestReceipts,
      decisions,
      dispatch: "settled",
      status: "waiting",
      phase: "chat",
    });
    await nativeObservation(ctx, w, text);
    return w;
  }
  async function choose(label) {
    const q = w.request ?? w.question;
    const optionId = q.options.find((o) => o.title === label).id;
    await ctx.answerActiveQuestion(
      {
        id: w.id,
        generation: w.generation,
        questionId: q.id,
        revision: q.revision,
        optionId,
      },
      {
        check() {},
        resolve: (result) => assert.equal(result.optionId, optionId),
      },
    );
  }
  async function rpc(id, title, labels) {
    const request = normalizeNativeQuestion(
      "item/tool/requestUserInput",
      {
        questions: [
          { id, question: title, options: labels.map((label) => ({ label })) },
        ],
      },
      { id, revision: 2 },
    );
    update({ request, phase: "request", status: "waiting" });
    await choose(labels[0]);
  }
  async function accept() {
    await ctx.api.markComplete({
      id: w.id,
      generation: w.generation,
      rev: w.rev,
      messageId: w.messages.at(-1).id,
    });
    return w;
  }
  return { ctx, reply, choose, rpc, accept };
}

const cases = (w) => {
  const events = workEvents(w);
  return restoredCases(
    {
      jobId: "job",
      workId: w.id,
      sessionKey: "session",
      anchors: events.map(anchorEvent),
    },
    events,
  ).filter((c) => c.answer && c.question);
};
const proofs = (w) =>
  workEvents(w)
    .filter((e) => e.outcome && e.questionId)
    .map(anchorEvent);
const report = "# 结论\n可行。\n# 过程\n核对完成。";

test("owner acceptance of a checked order card adds one late proof without changing prior answers", async () => {
  const f = session();
  await f.reply("本次报告使用哪种语言？");
  await f.choose("中文");
  await f.reply("本次报告先写结论还是过程？");
  await f.choose("结论在前");
  const before = await f.reply(report);
  const [language, order] = cases(before);
  const seen = new Set(
    workEvents(before).map((e) => fingerprint(anchorEvent(e))),
  );
  const done = await f.accept();
  assert.equal(done.decisions[0].artifactDigest, undefined);
  assert.equal(done.decisions[1].artifactDigest, done.delivery.artifactDigest);
  const grant = { grantRev: 1 };
  const { events } = workBatch(done, { grant }, seen).jobs[0];
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome.criterion, "report.order/conclusion_first");
  const proof = anchorEvent(events[0]);
  assert.equal(matchesDecisionProof(order, proof), true);
  assert.equal(matchesDecisionProof(language, proof), false);
  for (const change of [
    { revision: 2 },
    { workId: "other" },
    { selectedRef: "other" },
    { artifactDigest: "0".repeat(64) },
  ])
    assert.equal(matchesDecisionProof({ ...order, ...change }, proof), false);
  for (const field of ["criterion", "artifactDigest", "proofRef", "result"])
    assert.equal(
      matchesDecisionProof(order, {
        ...proof,
        proof: { ...proof.proof, [field]: "different" },
      }),
      false,
    );
  seen.add(fingerprint(proof));
  assert.equal(
    workBatch(JSON.parse(JSON.stringify(done)), { grant }, seen),
    undefined,
  );
});

test("marking work done, ambiguous headings and quoted examples cannot endorse an arbitrary answer", async () => {
  for (const text of [
    "已通过",
    "# 过程\n# 结论",
    "# 结论\n# 过程",
    "# 过程\n核对。\n# 结论\n可行。",
    "<pre>\n" + report + "\n</pre>",
    report + "\n# 过程",
    "~~~\n" + report + "\n~~~",
  ]) {
    const f = session();
    await f.reply("本次报告先写结论还是过程？");
    await f.choose("结论在前");
    await f.reply(text);
    const done = await f.accept();
    const receipt = workEvents(done).find((e) => e.outcome);
    assert.equal(receipt.outcome.criterion, "goal");
    assert.equal(
      matchesDecisionProof(cases(done)[0], anchorEvent(receipt)),
      false,
    );
    assert.deepEqual(proofs(done), []);
  }
});

async function withReceipt(change = {}, duplicate) {
  const f = session("整理报告\n验收条件\n- 版式检查");
  await f.rpc("format", "报告使用哪种版式？", ["单栏", "双栏"]);
  await f.rpc("color", "报告使用哪种颜色？", ["蓝色", "灰色"]);
  f.ctx.deliveryReceipts = (w) => {
    const { artifactDigest, criteria } = deliveryEvidence(w);
    const receipt = {
      decisionId: "format",
      decisionRev: 2,
      artifactDigest,
      criterionId: criteria[0].id,
      proofRef: "run/1",
      verifiedAt: f.ctx.now(),
      verified: true,
      source: "tool",
      passed: true,
      ...change,
    };
    return duplicate ? [receipt, { ...receipt, ...duplicate }] : [receipt];
  };
  return f.reply("版式交付。");
}

test("a checked host receipt addresses exactly one of two settled reverse RPC decisions", async () => {
  const w = await withReceipt();
  const [format, color] = cases(w);
  const [proof] = proofs(w);
  assert.equal(matchesDecisionProof(format, proof), true);
  assert.equal(matchesDecisionProof(color, proof), false);
  assert.equal(proof.proof.criterion, fingerprint(w.delivery.criteria[0].id));
  assert.equal(proof.proof.proofRef, fingerprint("run/1"));
  assert.deepEqual(proofs(await withReceipt({}, { decisionId: "color" })), []);
  assert.deepEqual(proofs(await withReceipt({}, { passed: false })), []);
  assert.equal(
    proofs(await withReceipt({ passed: false }))[0].proof.result,
    "failed",
  );
  for (const change of [
    { decisionRev: 1 },
    { decisionId: undefined },
    { artifactDigest: "0".repeat(64) },
    { criterionId: "other" },
    { verified: false },
    { source: "agent" },
    { verifiedAt: 1 },
  ])
    assert.deepEqual(proofs(await withReceipt(change)), []);
  for (const edit of [
    (x) => x.decisions[0].revision++,
    (x) => (x.decisions[0].deliveryBinding.criterionId = "other"),
    (x) => (x.requestReceipts[0].dispatch = "writing"),
    (x) => (x.delivery.outcomes[0].proofRef = "other"),
    (x) => (x.delivery.criteria[0].text = "另一项验收"),
    (x) => (x.messages[0].text = "验收条件\n- 新条件"),
    (x) => (x.messages[0].pasted = true),
    (x) => (x.messages.at(-1).text += "改动"),
    (x) => x.generation++,
  ]) {
    const changed = structuredClone(w);
    edit(changed);
    assert.deepEqual(proofs(changed), []);
  }
});

test("a native checklist is comparable context, only its explicitly bound decision receives a vote", async () => {
  const work = await withReceipt();
  const events = workEvents(work);
  const job = {
    jobId: "job",
    workId: work.id,
    sessionKey: "session",
    lineageId: work.id,
    anchors: events.map(anchorEvent),
  };
  job.cases = restoredCases(job, events);
  const page = events
    .slice(0, 4)
    .map((e, index) => ({ index, start: 0, end: Buffer.byteLength(e.text) }));
  const { candidates } = parseExtraction(
    {
      coverage: page.map((r) => "e" + r.index),
      candidates: [1, 3].map((i) => ({
        kind: "choice",
        scope: "work",
        duration: "unknown",
        stance: "affirm",
        answerRef: "e" + i,
        questionRef: "e" + (i - 1),
        optionId: events[i].optionId,
        ownerQuote: events[i].text,
      })),
    },
    job,
    events,
    page,
  );
  const votes = candidates.map((c) => {
    const link = job.cases.find((x) => x.caseId === c.caseId);
    const receipts = job.anchors
      .filter((a) => matchesDecisionProof(link, a))
      .map((a) => a.proof);
    const x = materialize(
      job,
      c,
      events,
      events[link.question.index],
      receipts,
    );
    assert.equal(x.independent, true, x.caseReason);
    return x.proofs.map((p) => p.result);
  });
  assert.deepEqual(votes, [["passed"], []]);
});

test("legacy owner goal proof requires an explicit, unique decision digest", () => {
  const digest = "a".repeat(64);
  const decision = {
    id: "old",
    revision: 1,
    title: "报告版式？",
    at: 100,
    channel: "desktop",
    answer: "单栏",
    options: [
      { id: "a", title: "单栏" },
      { id: "b", title: "双栏" },
    ],
    choiceIndex: 0,
    artifactDigest: digest,
  };
  const w = {
    id: "work",
    decisions: [decision],
    messages: [],
    status: "done",
    completedAt: 200,
    report: { digest },
    verdict: { digest, passed: true },
    evidence: [
      {
        source: "owner",
        criterionId: "goal",
        digest,
        verified: true,
        passed: true,
      },
    ],
  };
  assert.equal(matchesDecisionProof(cases(w)[0], proofs(w)[0]), true);
  assert.deepEqual(
    proofs({ ...w, decisions: [decision, { ...decision, id: "duplicate" }] }),
    [],
  );
  assert.deepEqual(
    proofs({ ...w, decisions: [{ ...decision, artifactDigest: undefined }] }),
    [],
  );
});
