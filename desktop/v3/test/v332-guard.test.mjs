import assert from "node:assert/strict";
import test from "node:test";
import {
  adjudicate,
  anchorEvent,
  extractionPrompt,
  materialize,
  parseExtraction,
  parseVerification,
  restoredCases,
} from "../episode-consolidator.mjs";
import { maskLearningPrompt } from "../learning-privacy.mjs";

const rule = "泊位列表默认按到港时间排序。";
const proposal = (answerRef, kind = "standard") => ({
  answerRef,
  first: answerRef + ".1",
  last: answerRef + ".1",
  kind,
  scope: "project",
  duration: "long",
  stance: "affirm",
  action: null,
  reason: null,
  questionRef: null,
  optionId: null,
  recommendationSeen: false,
});

function fixture(t) {
  // e0 is a real event on another page. Its text also occurs on this page.
  const texts = [rule, rule, "我负责排班。", "本项目面向港口调度人员。"];
  const events = texts.map((text, i) => ({
    eventId: "reply-" + i,
    actor: "user",
    origin: "owner",
    at: 1750000000000 + i,
    text,
  }));
  const job = {
    jobId: "job",
    sessionKey: "session",
    projectId: "harbor",
    anchors: events.map(anchorEvent),
  };
  job.cases = restoredCases(job, events);
  const page = [1, 2, 3].map((index) => ({
    index,
    start: 0,
    end: job.anchors[index].length,
  }));
  const prompt = extractionPrompt(events, job.anchors, page);
  const masked = maskLearningPrompt(prompt, "extract", undefined, true);
  t.after(() => masked.dispose());
  const parse = (candidates, extra = {}) =>
    parseExtraction(
      masked.restore({
        coverage: ["e1", "e2", "e3"],
        unreadableRefs: [],
        candidates,
        ...extra,
      }),
      job,
      events,
      page,
    );
  return { parse, restore: (c) => materialize(job, c, events) };
}

test("T10 未知、跨页或伪造的回答编号只记缺口，不借用同文的合法位置", (t) => {
  const { parse, restore } = fixture(t);
  const good = proposal("e1");
  const clean = parse([good]);
  assert.ok(!clean.invalidRef);
  assert.equal(clean.candidates.length, 1);
  assert.equal(restore(clean.candidates[0]).quote, rule);
  for (const bad of [
    proposal("e9"),
    proposal("e0"),
    { ...good, answerRef: "e01", stance: "reject" },
    { ...good, answerRef: "q1" },
  ]) {
    for (const mixed of [
      [good, bad],
      [bad, good],
    ]) {
      assert.deepEqual(parse(mixed), { ...clean, invalidRef: true });
    }
    assert.deepEqual(parse([bad]), {
      candidates: [],
      missing: [],
      unverified: [],
      invalidRef: true,
    });
  }
});

test("T10 区分无法归属的提议、已定位的错误选段与明确缺失，整页覆盖仍须严格匹配", (t) => {
  const { parse } = fixture(t);
  const bad = proposal("e9");
  const wrongUnit = { ...proposal("e1"), last: "e2.1" };
  assert.deepEqual(parse([wrongUnit]), {
    candidates: [],
    missing: [],
    unverified: [1],
  });
  const mixed = parse([bad, proposal("e1"), proposal("e2", "fact")], {
    unreadableRefs: ["e2"],
  });
  assert.equal(mixed.invalidRef, true);
  assert.deepEqual(mixed.missing, ["e2"]);
  assert.deepEqual(mixed.unverified, [2]);
  assert.deepEqual(
    mixed.candidates.map((c) => c.index),
    [1],
  );
  for (const extra of [
    { coverage: ["e1", "e2"] },
    { coverage: ["e2", "e1", "e3"] },
    { unreadableRefs: ["e9"] },
    { invalidRef: false },
  ])
    assert.throws(() => parse([bad, proposal("e1")], extra), {
      code: "format",
    });
});

function review(basis, page = 1, reviewMode = "compare") {
  const meta = { targetId: "a".repeat(64), baseVersion: 0, page };
  return parseVerification(
    {
      ...meta,
      operation: "create",
      basis,
      complete: true,
      relation: "independent",
      horizon: "ongoing",
      agrees: true,
      support: ["c"],
      oppose: [],
      unrelated: [],
      difference: null,
    },
    { ...meta, refs: ["c"], reviewMode },
    true,
  );
}

test("T11 普通标准和个人事实不能借复核改成项目依据，反向和跨页分歧也须拦截", (t) => {
  const { parse, restore } = fixture(t);
  for (const [ref, kind, expected] of [
    ["e1", "standard", "other"],
    ["e2", "fact", "other"],
    ["e1", "projectRule", "projectRule"],
    ["e3", "projectFact", "projectFact"],
  ]) {
    const [c] = parse([proposal(ref, kind)]).candidates;
    const current = restore(c);
    assert.equal(current.explicit, true);
    const ok = review(expected);
    assert.equal(adjudicate(current, [], [ok]).maturity, "active");
    for (const basis of ["other", "projectFact", "projectRule"]) {
      if (basis === expected) continue;
      for (const votes of [[review(basis)], [ok, review(basis, 2)]])
        assert.deepEqual(adjudicate(current, [], votes), {
          operation: "unchanged",
          reason: "typeDisagreement",
        });
    }
  }
});

test("T11 仅核语义的普通提议不能因复核改类而待关联或制造冲突", () => {
  const current = { referenceOnly: true, scope: "work/session" };
  const vote = review("projectRule", 1, "semanticOnly");
  for (const operation of ["create", "conflict", "unchanged"])
    assert.deepEqual(adjudicate(current, [], [{ ...vote, operation }]), {
      operation: "unchanged",
      reason: "typeDisagreement",
    });
});

test("T11 原生复核缺分类不能当作 other，旧本机适配器仍可核对普通标准", () => {
  const current = { explicit: true, kind: "standard" };
  for (const basis of [undefined, null]) {
    const checkpoint = JSON.parse(JSON.stringify(review(basis)));
    assert.equal(
      adjudicate(current, [], [checkpoint]).reason,
      "typeDisagreement",
    );
  }
  const legacy = { operation: "support", agrees: true, support: ["c"] };
  assert.equal(adjudicate(current, [], [legacy]).maturity, "active");
  const project = { ...current, projectBasis: "projectRule" };
  assert.equal(adjudicate(project, [], [legacy]).reason, "typeDisagreement");
});
