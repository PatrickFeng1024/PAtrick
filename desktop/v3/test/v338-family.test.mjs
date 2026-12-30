import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  anchorEvent,
  materialize,
  restoredCases,
} from "../episode-consolidator.mjs";
import { noDecision } from "../learning-statements.mjs";
import { promptVersion } from "../learning-access.mjs";
import {
  numberUnits,
  selectedUnit,
  projectTextRange,
} from "../learning-units.mjs";

// Independently written fiction. This is not a model or an activation score.
// Act as if extraction located the intended row, but called even a negative
// example a positive standing rule. No agent, project or user profile is used.
const file = new URL("./fixtures/v338-lists.json", import.meta.url);
// Frozen on the parent commit. Each negative has a four-bit mask for
// (no period, period) x (normal, reversed). A 1 means eligible for review.
const baseline = {
  baseCommit: "5f8c9d30813a10b59f68648ca7abdd93933761f1",
  sourceDigest:
    "a28bd5ae9db220a41c33892e6a26ce75fdfb5b14d4e0cb8193a841f60cf99d7f",
  complete: [
    3, 5, 6, 7, 9, 13, 14, 15, 20, 21, 25, 27, 28, 29, 33, 37, 41, 44, 45, 46,
    48, 49, 52, 54, 58,
  ],
  negativeCount: 206,
  eligibleNegatives: {
    command: {
      1011: [
        1, 4, 6, 7, 9, 11, 12, 16, 17, 18, 22, 23, 24, 26, 30, 32, 34, 37, 38,
        39, 40, 41, 43, 48, 49, 50, 51, 53, 54, 56, 57,
      ],
      1111: [3, 58],
    },
    question: { 1011: [14, 16, 38, 49, 56] },
    delayed: { 1011: [5, 11, 29, 32, 39, 48], 1111: [42, 47] },
    corrected: {
      1111: [7, 11, 13, 14, 15, 17, 21, 22, 27, 35, 41, 44, 52, 53, 59, 60],
    },
  },
};
const data = readFileSync(file);
const families = JSON.parse(data);
function eligibleBefore(id, name, i) {
  return Object.entries(baseline.eligibleNegatives[name] ?? {}).some(
    ([mask, ids]) => mask[i] === "1" && ids.includes(id),
  );
}

function inspect(owner, line) {
  const source = { text: owner };
  numberUnits({ ref: "e0", start: 0, text: owner }, source);
  const idx = owner.indexOf(line);
  assert(idx >= 0);
  let first, last;
  for (const [id, [lo, hi]] of source.bounds) {
    if (lo <= idx && idx < hi) first = id;
    if (lo < idx + line.length && idx + line.length <= hi) last = id;
  }
  const loc = selectedUnit(source, first, last);
  assert.ok(loc);
  const quote = projectTextRange(
    owner,
    [loc.from, loc.to].map((n) => Buffer.byteLength(owner.slice(0, n))),
  );
  const events = [
    {
      actor: "user",
      origin: "owner",
      at: 1748554195000,
      text: owner,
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
  if (!job.cases[0]) return false;
  const c = {
    index: 0,
    caseId: job.cases[0].caseId,
    quote,
    action: quote,
    kind: "standard",
    projectBasis: "projectRule",
    perItem: true,
    scope: "project",
    stance: "affirm",
    duration: "long",
  };
  if (noDecision(owner, c)) return false;
  const result = materialize(job, c, events);
  if (result.caseOnly) return false;
  assert.ok(
    result.projectReviewOnly,
    "additional evidence must never grant direct authority",
  );
  return true;
}

const neat = (x) => x.trim().replace(/[。;；！.]+$/u, "");
const negativeNames = ["command", "question", "delayed", "corrected", "shared"];

function measure(o) {
  const [a, b] = o.statements.map((x) => neat(x.subject + x.predicate)),
    u = neat(o.unrelated);
  const negatives = Object.fromEntries(negativeNames.map((x) => [x, []]));
  const primary = [];
  for (const dots of ["", "。"])
    for (const reverse of [false, true]) {
      const seq = reverse ? [b, a] : [a, b];
      const build = (xs) =>
        xs
          .map((x, i) => i + 1 + ". " + x + (/[?？]$/u.test(x) ? "" : dots))
          .join("\n");
      for (const sides of [seq, [...seq, u], [u, ...seq]])
        for (const x of seq) primary.push(inspect(build(sides), x));
      for (const name of ["command", "question", "delayed"]) {
        const r = o[name];
        negatives[name].push(inspect(build(reverse ? [b, r] : [r, b]), r));
      }
      negatives.corrected.push(inspect(build([a, b, o.correction]), a));
      negatives.shared.push(inspect("仅供展会演示：\n" + build(seq), a));
    }
  return { pass: primary.every(Boolean), negatives };
}

test("T20d · 60 组独立虚构清单按题族计分，逐一检查反例", (t) => {
  assert.equal(
    createHash("sha256").update(data).digest("hex"),
    baseline.sourceDigest,
  );
  assert.deepEqual(
    families.map((f) => f.id),
    Array.from({ length: 60 }, (_, i) => i + 1),
  );
  const held = new Set(baseline.complete);
  const changes = [];
  let count = 0,
    stillEligible = 0;
  for (const family of families) {
    const { pass, negatives } = measure(family);
    if (pass) count++;
    if (held.has(family.id) !== pass) changes.push(pass ? 1 : -1);
    for (const [name, obs] of Object.entries(negatives)) {
      for (const [i, admitted] of obs.entries()) {
        if (admitted) stillEligible++;
        if (admitted)
          assert.ok(
            eligibleBefore(family.id, name, i),
            "newly admitted negative " + [family.id, name, i].join("/"),
          );
      }
    }
  }
  // One-sided exact paired sign test, using one vote per distinct family.
  const loss = changes.filter((n) => n < 0).length;
  let combinations = 1,
    tail = 0;
  for (let i = 0; i <= loss; i++) {
    tail += combinations;
    combinations = (combinations * (changes.length - i)) / (i + 1);
  }
  const p = tail / 2 ** changes.length;
  t.diagnostic(
    JSON.stringify({
      base: held.size,
      count,
      loss,
      p,
      negativeBase: baseline.negativeCount,
      stillEligible,
    }),
  );
  assert.ok(count - held.size >= 6 && p < 0.05);
  assert.ok(stillEligible <= 78);
});
