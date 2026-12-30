import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  anchorEvent,
  restoredCases,
  materialize,
  adjudicate,
} from "../episode-consolidator.mjs";
import { promptVersion } from "../learning-access.mjs";
import { numberUnits, selectedUnit } from "../learning-units.mjs";
import { cognitivePolicy } from "../judgment.mjs";
import { policyCandidates, resolvePolicy } from "../cognitive-index.mjs";

// Fictional messages only. ◆ includes the original final stop, ◇ stops just
// before punctuation. The boolean records a previously correct 3.3.9 reply.
const groups = JSON.parse(
  readFileSync(new URL("fixtures/v3310-scope.json", import.meta.url), "utf8"),
);

function locate(text, quote) {
  const row = { ref: "e0", text, start: 0 },
    source = { text };
  numberUnits(row, source);
  const refs = Object.keys(row.units);
  for (const first of refs)
    for (const last of refs) {
      const pos = selectedUnit(source, first, last);
      if (pos && text.slice(pos.from, pos.to) === quote) {
        const start = Buffer.byteLength(text.slice(0, pos.from));
        return [start, start + Buffer.byteLength(quote)];
      }
    }
  assert.fail("Not a selectable range: " + text);
}

function evaluate(text, quote, object) {
  const events = [
    {
      actor: "user",
      origin: "owner",
      at: 1748554195000,
      text,
      eventId: "event",
    },
  ];
  const job = {
    anchors: events.map(anchorEvent),
    scanner: true,
    extractorVersion: promptVersion,
    projectId: "p",
    sessionKey: "s",
    jobId: "j",
    workId: "w",
  };
  job.cases = restoredCases(job, events);
  const pos = locate(text, quote);
  const current = materialize(
    job,
    {
      index: 0,
      caseId: job.cases[0].caseId,
      quote: pos,
      action: pos,
      kind: "standard",
      projectBasis: "projectRule",
      perItem: true,
      scope: "project",
      stance: "affirm",
      duration: "long",
    },
    events,
  );
  // Stress the local check with an overconfident verifier. This is not
  // the expected real-world rate at which the model makes this mistake.
  const decision = adjudicate(
    current,
    [],
    [
      {
        operation: "create",
        agrees: true,
        basis: "projectRule",
        support: ["c"],
        oppose: [],
        unrelated: [],
        relation: "independent",
        horizon: "ongoing",
        complete: true,
        witness: true,
      },
    ],
  );
  if (current.caseOnly || decision.maturity !== "active") return "held";
  assert.equal(current.quote, quote);
  const rule = {
    ...current,
    itemId: "std",
    opId: "op",
    version: 1,
    trigger: quote,
    origin: "automatic",
    enabled: true,
    maturity: "active",
    exceptions: [],
    exception: "无",
    referenceOnly: !!current.projectReviewOnly,
    digest: "d",
  };
  const index = { rank: (rows) => rows, has: () => false };
  const snapshot = (q) => policyCandidates(index, [rule], q, 0, true);
  const title = object + "默认按什么排序？",
    goal = "核对" + object + "的默认排序";
  const ctx = {
    settings: () => ({ judgmentMode: "auto", agents: ["Codex"], rev: 1 }),
    cognitive: { policyCandidates: snapshot },
    evaluatePolicyForQuestion: (q) => resolvePolicy(snapshot(q), q, () => true),
  };
  const answer = cognitivePolicy(
    ctx,
    {
      id: "work",
      projectId: "p",
      roots: [],
      targets: [],
      goal,
      messages: [
        { by: "你", text: goal },
        { by: "Codex", text: title },
      ],
    },
    { id: "q", kind: "question", title, allowText: true, options: [] },
  );
  return answer?.status === "apply" ? "apply" : "reference";
}

for (const group of "ABCDE")
  test("T23 条件、完整要求与独立邻句 · 虚构组 " + group, () => {
    const totals = { direct: 0, held: 0, bounded: 0, baseline: 0 };
    for (const row of groups.filter((r) => r.group === group)) {
      const { object, by } = row,
        rule = object + "默认按" + by + "排序";
      function select(pattern) {
        const quote = rule + (pattern.includes("◆") ? "。" : "");
        const text = pattern.replace(/[◆◇]/u, quote);
        return { text, result: evaluate(text, quote, object) };
      }
      for (const [pattern, wasCorrect] of row.direct) {
        totals.direct++;
        const { text, result } = select(pattern);
        if (wasCorrect) {
          totals.baseline++;
          assert.equal(result, "apply", text);
        }
      }
      for (const pattern of row.hold) {
        totals.held++;
        const { text, result } = select(pattern);
        assert.equal(result, "held", text);
      }
      for (const text of row.bounded) {
        totals.bounded++;
        assert.notEqual(evaluate(text, text, object), "apply", text);
      }
    }
    const [direct, held, bounded, baseline] = {
      A: [60, 120, 30, 58],
      B: [48, 96, 24, 43],
      C: [108, 144, 36, 92],
      D: [108, 144, 36, 92],
      E: [120, 160, 40, 79],
    }[group];
    assert.deepEqual(totals, { direct, held, bounded, baseline });
  });
