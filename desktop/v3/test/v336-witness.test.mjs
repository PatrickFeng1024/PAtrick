import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVerification, adjudicate } from "../episode-consolidator.mjs";
import { locateStatement, witnessEligible } from "../learning-statements.mjs";

const subject = "报修台",
  predicate = "覆盖三栋楼",
  fact = "园区报修台覆盖三栋楼。";
const current = {
  projectBasis: "projectFact",
  explicit: true,
  requireHorizon: true,
  requireWitness: true,
  projectReviewOnly: true,
  caseId: "e",
};
function verify(quote, fields = {}) {
  const meta = { targetId: "x", baseVersion: 0, page: 1 };
  return parseVerification(
    {
      ...meta,
      operation: "create",
      support: ["c"],
      oppose: [],
      agrees: true,
      complete: true,
      basis: "projectFact",
      relation: "independent",
      horizon: "ongoing",
      subject,
      predicate,
      ...fields,
    },
    { ...meta, refs: ["c"] },
    true,
    quote,
  );
}
test("T18 新验证只留下本机逐字核验的真假值，不保存生成的片段", () => {
  const result = verify(fact);
  assert.equal(result.witness, true);
  assert.ok(!JSON.stringify(result).includes(subject));
  assert.ok(!JSON.stringify(result).includes(predicate));
  assert.equal(verify("🛠️ " + fact).witness, true);
  assert.equal(
    verify("The service portal spans three sites.", {
      subject: "service portal",
      predicate: "spans three sites",
    }).witness,
    true,
  );
  assert.equal(adjudicate(current, [], [result]).operation, "support");
});
test("T18 不得拼接跨句、重复、倒置、重叠、私密、残缺或空白证据", () => {
  for (const [quote, fields] of [
    [fact + fact],
    [subject + fact],
    [fact + predicate],
    [subject + "。" + predicate],
    [subject + "\n" + predicate],
    [subject + "；" + predicate],
    [subject + ". " + predicate],
    [subject + "?" + predicate],
    [predicate + subject],
    [fact, { subject: "报修台覆盖" }],
    [fact, { subject: "报修台 " }],
    [fact, { predicate: "台" }],
    [fact, { subject: null }],
    [fact, { predicate: [] }],
    [fact, { predicate: "" }],
    [fact, { subject: "⟦P:opaque⟧" }],
    [fact, { subject: "" }],
    [fact, { subject: "报修台上" }],
    [
      "通知发到abc@example.com。",
      { subject: "通知", predicate: "abc@example.com" },
    ],
    [fact, { subject: "\ud800报修台" }],
    ["甲甲甲覆盖三栋楼。", { subject: "甲甲" }],
  ]) {
    const row = verify(quote, fields);
    assert.equal(row.witness, false, JSON.stringify([quote, fields]));
    assert.equal(
      adjudicate(current, [], [verify(fact), row]).reason,
      "contextUnclear",
    );
  }
});
test("T18 末页也要有独立、长期、完整、同类、未冲突的证据", () => {
  const ok = verify(fact);
  for (const changes of [
    { relation: "unclear" },
    { horizon: undefined },
    { complete: false },
    { witness: undefined },
    { witness: "true" },
    { operation: "replace" },
    { basis: "other" },
    { oppose: ["a"] },
    { support: ["a", "c"] },
  ])
    assert.equal(
      adjudicate(current, [], [ok, { ...ok, ...changes }]).operation,
      "unchanged",
      JSON.stringify(changes),
    );
  assert.equal(
    adjudicate({ ...current, conflict: true }, [], [ok]).operation,
    "unchanged",
  );
});
function evidence(text, quote = fact, spec = {}) {
  const i = Buffer.byteLength(text.slice(0, text.indexOf(quote))),
    range = [i, i + Buffer.byteLength(quote)];
  const c = { projectBasis: "projectFact", quote: range };
  const part = locateStatement(text, range, [], c.projectBasis);
  return witnessEligible(text, c, part, { explicit: true, ...spec });
}
test("T18 允许现状与独立话题，不把试点、提议、撤销、条件、演示和时间限制当长期事实", () => {
  assert.equal(evidence(fact), true);
  assert.equal(evidence("现状：\n" + fact), true);
  assert.equal(evidence(fact + "报表是否需要放大字体？"), true);
  for (const header of [
    "仅做演示。",
    "明年规划：",
    "验收目标：",
    "实施计划：",
    "设想：",
    "夜班试用：",
    "仅在夜班。",
    "建议如下。",
    "前提是已开通。",
    "如果条件具备。",
    "未经批准。",
    "以下本周暂用。",
  ]) {
    assert.equal(evidence(header + fact), false, header);
  }
  for (const tail of [
    "以上为试用。",
    "第一条待定。",
    "这条撤回。",
    "只限夜班。",
    "试行期间。",
    "仅做演示。",
    "后续再决定。",
  ]) {
    assert.equal(evidence(fact + tail), false, tail);
  }
  for (const spec of [
    { once: true },
    { suggested: true },
    { validUntil: 10 },
    { global: true },
    { correction: true },
    { explicit: false },
  ]) {
    assert.equal(evidence(fact, fact, spec), false);
  }
});

test("T23 只接受原文末尾的单个中文句号，对整段查重且不能遗漏否定和限制", () => {
  const withStop = { predicate: predicate + "。" };
  for (const body of [fact, "🧭" + fact]) {
    const r = verify(body, withStop);
    assert.equal(r.witness, true);
    assert.equal(JSON.stringify(r).includes(predicate), false);
    assert.equal(adjudicate(current, [], [r]).operation, "support");
  }
  for (const [text, fields = withStop] of [
    [fact.slice(0, -1)],
    [fact + "再核对。"],
    [fact + "。", { predicate: predicate + "。。" }],
    [predicate + "，" + fact],
    [predicate + "，" + fact, {}],
    [fact + subject, {}],
    [subject + "不" + predicate + "。"],
    [subject + "仅在工作日" + predicate + "。"],
    [subject + "未" + predicate + "。"],
    [subject + "。" + predicate + "。"],
    [subject + "\n" + predicate + "。"],
    ["报修台覆盖三栋楼。", { subject: "报修台覆盖" }],
  ]) {
    const row = verify(text, fields);
    assert.equal(row.witness, false, text);
    assert.notEqual(
      adjudicate(current, [], [verify(fact, withStop), row]).maturity,
      "active",
    );
  }
});
