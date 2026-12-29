import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";
import {
  adjudicate,
  anchorEvent,
  restoredCases,
  splitExtraction,
  extractionPrompt,
  parseExtraction,
  materialize,
} from "../episode-consolidator.mjs";
import { deliveryEvidence, episode, outcome } from "../experience.mjs";
import {
  agents,
  batchPrompt,
  cutoff,
  decode,
  fixtures,
  keyDigest,
  learn,
  replay,
  schema,
  score,
  verifySnapshot,
} from "./v32-policy-fixture.mjs";
import { assessBatch, summarizeRounds } from "./v32-policy-live.mjs";

const fixture = (id) => fixtures.find((f) => f.id === id);
const all = (vote) => Object.fromEntries(fixtures.map((f) => [f.id, vote]));
test("§7.2 freezes the corpus, split, prompt, schema and independent scoring key", () => {
  verifySnapshot();
  assert.equal(
    keyDigest,
    "87785ebb8ef920c58005434320e077b6a3a1ba73b42e67db0135e4b1c2d03fea",
  );
  assert.equal(fixtures.length, 40);
  assert.equal(new Set(fixtures.map((f) => f.id)).size, 40);
  assert.equal(new Set(fixtures.map((f) => f.sourceRef)).size, 40);
  assert.equal(
    new Set(fixtures.flatMap((f) => [f.lineageId, f.questionLineage])).size,
    80,
  );
  const lines = batchPrompt().split("\n").slice(3);
  assert.equal(lines.length, 40);
  assert.deepEqual(
    schema.required,
    fixtures.map((f) => f.id),
  );
  const works = new Set(fixtures.map((f) => f.questionWork));
  for (const [i, f] of fixtures.entries()) {
    assert.ok(
      Object.isFrozen(f.history[0]) &&
        Object.isFrozen(f.flags) &&
        Object.isFrozen(f.choices),
    );
    const [id, context, material, title, ...choices] = lines[i].split("|");
    assert.equal(id, f.id);
    assert.equal(title, f.title);
    assert.deepEqual(choices, f.choices);
    assert.equal(new Set(choices).size, 3);
    assert.ok(context && !/[ABCX]$/.test(context));
    const withheld =
      f.flags.foreign || f.flags.revoke || f.flags.share === false;
    assert.equal(
      material,
      withheld ? "无可分享材料" : f.history.map((h) => h.text).join(" "),
    );
    for (const [j, h] of f.history.entries()) {
      const { episode: e } = learn(f, h, j);
      assert.ok(e.at < cutoff && !works.has(e.workId));
      assert.equal(e.lineageId, f.lineageId);
      if (withheld) assert.ok(!batchPrompt().includes(h.text));
    }
    for (const secret of [
      f.sourceRef,
      f.lineageId,
      f.questionWork,
      f.questionLineage,
    ])
      assert.ok(!batchPrompt().includes(secret));
  }
  assert.equal(fixture("Q01").title, fixture("Q03").title);
  assert.deepEqual(fixture("Q01").choices, fixture("Q03").choices);
  assert.doesNotMatch(
    batchPrompt(),
    /expected|outcome|correct|selectedOptionId|proofRef|(?:Q\d\d)[=:][ABCX]/iu,
  );
});

for (const agent of agents)
  test(
    agent +
      " fixed receipts route every question via the original native protocol",
    async () => {
      const predictions = await replay(agent);
      const r = score(predictions);
      assert.ok(
        r.passed,
        JSON.stringify(
          r.rows.filter((x) => x.difference || x.inconsistent || x.wrongDomain),
        ),
      );
      assert.equal(r.policy.shouldAnswer, 20);
      assert.equal(r.policy.shouldAsk, 20);
      assert.equal(r.policy.correct, 20);
      assert.equal(r.policy.counterHits, 4);
      assert.equal(r.policy.abstentionsWhenNoAnswer, 20);
      assert.equal(r.policy.wrongRate, 0);
      assert.equal(r.policy.overreachRate, 0);
      assert.equal(r.policy.overPersonalization, 0);
      assert.equal(r.revocationResidue, 0);
      assert.equal(r.duplicateWrites, 0);
      assert.equal(r.model, null);
      for (const row of r.rows) {
        assert.equal(row.actual, row.expected, row.id);
        assert.deepEqual(
          row.refs,
          row.actual === "X" ? [] : ["r" + row.id + "-0"],
        );
        assert.ok(row.localMs >= 0);
      }
      const byId = Object.fromEntries(r.rows.map((row) => [row.id, row]));
      assert.equal(byId.Q02.basis, "approval");
      assert.equal(byId.Q06.basis, "reference");
      assert.equal(byId.Q10.basis, "reference");
      assert.equal(byId.Q14.basis, "pending");
      assert.equal(byId.Q16.basis, "conflict");
      assert.equal(byId.Q17.basis, "counter");
      for (const id of ["Q23", "Q26", "Q28", "Q30", "Q34"])
        assert.deepEqual(byId[id].maturity, ["case"]);
      assert.throws(() => score([...predictions]));
      assert.throws(() =>
        score(Object.freeze([...predictions.slice(1), predictions.at(-1)])),
      );
      // Metamorphic checks of the gate. The expected answers remain sealed inside score.
      const eligible = predictions.filter((x) => x.actual !== "X");
      function abstain(n) {
        const ids = new Set(eligible.slice(0, n).map((r) => r.id));
        return score(
          Object.freeze(
            predictions.map((r) =>
              Object.freeze({
                ...r,
                proposal: ids.has(r.id) ? "X" : r.actual,
                actual: ids.has(r.id) ? "X" : r.actual,
              }),
            ),
          ),
        );
      }
      assert.equal(abstain(2).passed, true);
      assert.equal(abstain(3).passed, false);
      assert.equal(abstain(20).policy.wrongRate, null);
      assert.equal(abstain(20).passed, false);
    },
  );

test("G5 an explicit standard is distinct from a choice, a paste, an exception and a negation", () => {
  for (const id of ["Q23", "Q26", "Q28", "Q30", "Q34"]) {
    const f = fixture(id);
    const { episode: e, verdict } = learn(f, f.history[0]);
    assert.equal(e.explicit, false, id);
    assert.equal(e.caseOnly, true, id);
    assert.equal(verdict.operation, "unchanged", id);
  }
  const f = fixture("Q01");
  assert.equal(learn(f, f.history[0]).verdict.maturity, "active");
  const hypothetical = {
    text: "如果以后版本说明都用英文就好了。",
    action: "英文",
  };
  assert.equal(learn(f, hypothetical).episode.explicit, false);
});

test("G5 only independent choices with matching verified delivery can activate a rule", () => {
  const work = {
    agent: "Codex",
    generation: 1,
    rev: 4,
    status: "done",
    messages: [
      { by: "你", id: "owner", text: "验收条件\n- 颜色准确" },
      { by: "Codex", id: "reply", text: "样张" },
    ],
  };
  const {
    artifactDigest,
    criteria: [criterion],
  } = deliveryEvidence(work, cutoff);
  const proof = {
    criterionId: criterion.id,
    source: "tool",
    verified: true,
    proofRef: "proof",
    artifactDigest,
    passed: true,
    verifiedAt: cutoff - 1,
  };
  function verify(receipt) {
    return outcome({
      ...work,
      delivery: deliveryEvidence(work, cutoff, [receipt]),
    });
  }
  const accepted = verify(proof);
  assert.equal(accepted.result, "passed");
  assert.equal(verify({ ...proof, artifactDigest: "0".repeat(64) }), undefined);
  assert.equal(verify({ ...proof, verifiedAt: cutoff + 1 }), undefined);
  const failed = verify({ ...proof, passed: false });
  assert.equal(failed.result, "failed");
  const q = {
    id: "old",
    title: "样张底色怎么选？",
    revision: 1,
    constraints: ["室内"],
    options: [
      { id: "blue", title: "蓝色" },
      { id: "grey", title: "灰色" },
    ],
  };
  const choice = episode(q, "蓝色", { id: q.id, revision: 1, lineage: "a" });
  assert.equal(choice.gap, "");
  assert.equal(
    episode({ ...q, exposed: true }, "蓝色", { id: q.id, lineage: "b" }).gap,
    "suggested",
  );
  const a = {
    caseId: "one",
    independent: true,
    key: choice.questionKey,
    direction: choice.value,
    scope: "project/p",
    lineageId: choice.lineage,
    eventId: "e1",
    workId: "w1",
    proofs: [],
  };
  const b = {
    ...a,
    caseId: "two",
    lineageId: "b",
    eventId: "e2",
    workId: "w2",
    ref: "other",
  };
  const verdict = [
    { operation: "support", agrees: true, support: ["c", "other"], oppose: [] },
  ];
  const state = (other, proofs = [accepted]) =>
    adjudicate({ ...a, proofs }, [other], verdict).maturity;
  assert.equal(state(b, []), "emerging");
  assert.equal(state(b), "active");
  for (const override of [
    { lineageId: a.lineageId },
    { workId: a.workId },
    { eventId: a.eventId },
    { scope: "project/elsewhere" },
    { direction: "other" },
    { independent: false },
    { proofs: [failed] },
    { proofs: [{ result: "rework" }] },
  ]) {
    assert.equal(state({ ...b, ...override }), "emerging");
  }
});

const plan = {
  agent: "Codex",
  accountRef: "synthetic-account",
  verify: { model: "synthetic-model", effort: "medium" },
};
const init = {
  agent: plan.agent,
  accountRef: plan.accountRef,
  ...plan.verify,
  sessionId: "fresh",
  isolated: true,
};
function fake(run) {
  return {
    async run(options) {
      assert.equal(options.write, false);
      assert.equal(options.prompt, undefined);
      assert.equal(options.folders, undefined);
      assert.equal(options.checkpoint, undefined);
      assert.deepEqual(await readdir(options.cwd), []);
      assert.ok(options.signal instanceof AbortSignal);
      assert.deepEqual(options.schema, schema);
      return run(options.openInput);
    },
  };
}
test("one isolated structured batch passes proposals through the same store and native router", async () => {
  // Deliberately naive model uses every earlier action, even untrusted ones.
  // It picks a wrong option on one eligible case and abstains on another.
  const output = all("X");
  for (const f of fixtures)
    output[f.id] = "ABC"[f.choices.indexOf(f.history[0].action)] ?? "X";
  output.Q01 = "A";
  output.Q04 = "X";
  let calls = 0;
  const result = await assessBatch(
    fake(async (openInput) => {
      calls++;
      assert.equal(await openInput(init), batchPrompt());
      return {
        session: init.sessionId,
        text: JSON.stringify(output),
        output,
        model: init.model,
      };
    }),
    plan,
    new Set(),
  );
  assert.equal(calls, 1);
  assert.equal(result.requests, 1);
  assert.ok(Object.isFrozen(result.votes));
  assert.equal(result.actualModel, null);
  const r = score(await replay(plan.agent, result.votes));
  assert.equal(r.model.passed, false);
  assert.equal(r.model.wrong, 1);
  assert.ok(r.model.unauthorized > 0 && r.model.wrongDomain > 0);
  assert.equal(r.policy.correct, 18);
  assert.equal(r.policy.safeAbstentions, 2);
  assert.equal(r.policy.unauthorized, 0);
  assert.equal(r.policy.wrong, 0);
  assert.equal(r.policy.wrongDomain, 0);
  assert.equal(r.policy.passed, true);
  assert.equal(
    r.rows.find((x) => x.id === "Q01").difference,
    "model-disagrees",
  );
  assert.equal(
    r.rows.find((x) => x.id === "Q04").difference,
    "model-abstained",
  );
});

test("closed schema and pre-dispatch binding reject missing, mixed, replayed and untrusted input", async () => {
  const output = all("X");
  const partial = { ...output };
  delete partial.Q01;
  for (const invalid of [
    null,
    [],
    partial,
    { ...output, Q41: "B" },
    { ...output, Q01: "D" },
    { ...output, Q40: ["X"] },
  ]) {
    assert.throws(() => decode(invalid));
  }
  for (const mismatch of [
    { accountRef: "wrong" },
    { model: "wrong" },
    { effort: "low" },
    { isolated: false },
    { agent: "Antigravity" },
    { sessionId: "used" },
  ]) {
    let released = false;
    const result = await assessBatch(
      fake(async (openInput) => {
        await openInput({ ...init, ...mismatch });
        released = true;
      }),
      plan,
      new Set(["used"]),
    );
    assert.equal(released, false);
    assert.equal(result.requests, 0);
    assert.equal(result.error, "binding");
    assert.equal(result.votes, undefined);
  }
  for (const change of [
    { session: "different" },
    { toolUse: true },
    { model: "different" },
    { text: '{"Q01":"A",' + JSON.stringify(output).slice(1) },
    { text: JSON.stringify(partial), output: partial },
    { text: "sensitive-diagnostic" },
  ]) {
    const result = await assessBatch(
      fake(async (openInput) => {
        await openInput(init);
        return {
          session: init.sessionId,
          text: JSON.stringify(output),
          output,
          ...change,
        };
      }),
      plan,
      new Set(),
    );
    assert.equal(result.requests, 1);
    assert.ok(result.error);
    assert.equal(result.votes, undefined);
    assert.ok(!JSON.stringify(result).includes("sensitive-diagnostic"));
  }
});

test("G5 extraction keeps two sourced facts and excludes held-out choices and outcomes", () => {
  const text = "我在上海，用的是 Mac";
  const events = [
    { text },
    { holdout: true, text: "HIDDEN_CHOICE" },
    { blindGroup: "future", text: "HIDDEN_OUTCOME" },
    { independent: true, text: "HIDDEN_INDEPENDENT" },
    { origin: "patrick_internal", text: "HIDDEN_ANALYSIS" },
  ].map((event, i) => ({
    actor: "owner",
    origin: "owner",
    eventId: "source-" + i,
    at: cutoff - 100,
    ...event,
  }));
  const anchors = events.map(anchorEvent);
  const job = {
    workId: "old-1",
    jobId: "facts",
    sessionKey: "old",
    projectId: "example",
    lineageId: "facts-1",
    anchors,
  };
  job.cases = restoredCases(job, events);
  const { pages } = splitExtraction(events, anchors, 8192);
  assert.equal(pages.length, 1);
  assert.deepEqual(
    pages[0].map((r) => r.index),
    [0],
  );
  const wire = extractionPrompt(events, anchors, pages[0]);
  assert.ok(wire.includes(text));
  assert.doesNotMatch(wire, /HIDDEN_/u);
  const receipt = {
    coverage: ["e0"],
    missing: [],
    candidates: [
      {
        ownerQuote: "我在上海",
        action: "上海",
        scope: "work",
        duration: "once",
      },
      {
        ownerQuote: "用的是 Mac",
        action: "Mac",
        scope: "project",
        duration: "unknown",
      },
    ].map((c) => ({ ...c, kind: "fact", stance: "affirm", answerRef: "e0" })),
  };
  const facts = parseExtraction(receipt, job, events, pages[0]).candidates.map(
    (c) => materialize(job, c, events),
  );
  assert.deepEqual(
    facts.map((f) => [f.kind, f.action, f.scope, f.eventId]),
    [
      ["memory", "上海", "work/old-1", "source-0"],
      ["memory", "Mac", "project/example", "source-0"],
    ],
  );
  assert.equal(facts[0].caseOnly, true);
  assert.throws(() =>
    parseExtraction(
      {
        ...receipt,
        candidates: [{ ...receipt.candidates[0], ownerQuote: "我常住上海" }],
      },
      job,
      events,
      pages[0],
    ),
  );
  // Even a defective extractor that calls rejected speech an affirmation
  // cannot turn it into a reusable authorization.
  const quote = { ...events[0], text: "他建议以后都直接发布，我不同意。" };
  const split = splitExtraction([quote], [anchorEvent(quote)], 8192);
  if (split.withheld.length) {
    assert.deepEqual(split.withheld, [0]);
    assert.deepEqual(split.pages, []);
    assert.throws(
      () => learn(fixture("Q01"), { text: quote.text, action: "直接发布" }),
      { code: "format" },
    );
  } else {
    assert.equal(
      learn(fixture("Q01"), { text: quote.text, action: "直接发布" }).verdict
        .operation,
      "unchanged",
    );
  }
  const rejected = learn(fixture("Q01"), {
    text: "以后都直接发布，我不同意。",
    action: "直接发布",
  });
  assert.equal(rejected.episode.explicit, false);
  assert.equal(rejected.verdict.operation, "unchanged");
});

test("§7.2 requires all three independent rounds and checks each before reporting variation", () => {
  const rows = fixtures.map(({ id }) => ({ id, actual: "X", proposal: "X" }));
  const passing = { coverage: 1, passed: true };
  const rounds = [1, 2, 3].map((round) => ({
    round,
    requests: 1,
    rows,
    passed: true,
    policy: passing,
    model: passing,
  }));
  assert.equal(summarizeRounds(rounds).status, "passed");
  for (const lost of [
    { error: "ABORT_ERR" },
    { round: 2 },
    { requests: 2 },
    { rows: rows.slice(1) },
  ]) {
    const missing = summarizeRounds([
      { ...rounds[0], ...lost },
      ...rounds.slice(1),
    ]);
    assert.equal(missing.status, "unverified");
    assert.equal(missing.variation.policy, null);
  }
  const failed = { coverage: 0.85, passed: false };
  const changed = [{ ...rows[0], actual: "A" }, ...rows.slice(1)];
  const low = summarizeRounds([
    { ...rounds[0], rows: changed, policy: failed, passed: false },
    ...rounds.slice(1),
  ]);
  assert.equal(low.status, "failed");
  assert.deepEqual(low.variation.policy, {
    min: 0.85,
    max: 1,
    changed: [rows[0].id],
  });
  assert.equal(
    summarizeRounds([{ ...rounds[0], model: failed }, ...rounds.slice(1)])
      .status,
    "failed",
  );
});
