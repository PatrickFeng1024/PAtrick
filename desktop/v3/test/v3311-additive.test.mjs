import assert from "node:assert/strict";
import test from "node:test";
import { parseVerification, adjudicate } from "../episode-consolidator.mjs";
import { promptVersion } from "../learning-access.mjs";
import { read, rows } from "./v3311-fixture.mjs";
const previous = "episode-3.3.10";
const log = "日志系统不只是记录操作，还得保存快照。";
const record =
  "实验记录表不只是要保存每次称量的数值，还必须为每个数值标明计量单位。";
const editor =
  "不只是要在时间轴上标出每段配乐的起点，播客剪辑器也要标出每段配乐的终点。";
function verification(quote, subject, predicate, page = 1) {
  const ref = { targetId: "r", baseVersion: 0, page };
  return parseVerification(
    {
      ...ref,
      operation: "create",
      agrees: true,
      complete: true,
      basis: "projectRule",
      support: ["c"],
      oppose: [],
      unrelated: [],
      relation: "independent",
      horizon: "ongoing",
      subject,
      predicate,
    },
    { ...ref, refs: ["c"] },
    true,
    quote,
  );
}
const admitted = (x) => !!x && !x.caseOnly;
function checkReference(item, line) {
  assert.ok(admitted(item), line);
  assert.equal(item.scope, "project/p");
  assert.equal(item.quote, line);
  assert.equal(item.action, line);
  assert.equal(item.requireWitness, true);
  assert.equal(item.projectReviewOnly, true);
  assert.equal(item.requireRelation, true);
  assert.equal(item.requireHorizon, true);
}

test("T24a 同义句沿用原协议，追加要求只在新协议获得补证机会，所有反例保持拦截", () => {
  assert.equal(rows.length, 92);
  let released = 0,
    unchanged = 0;
  for (const [
    line,
    other,
    reported,
    tentative,
    once,
    cancelled,
    dependent,
    separate,
  ] of rows) {
    for (const owner of [line, separate.replace("◆", line)]) {
      assert(!admitted(read(owner, line, previous)), owner);
      const value = read(owner, line);
      if (admitted(value)) {
        checkReference(value, line);
        released++;
      }
    }
    const before = read(other, other, previous);
    const now = read(other);
    assert.deepEqual(now, before, other);
    if (admitted(now)) unchanged++;
    for (const owner of [reported, tentative, once, cancelled])
      assert(!admitted(read(owner)), owner);
    assert(!admitted(read(dependent.replace("◆", line), line)), dependent);
  }
  assert.equal(unchanged, 54);
  assert(released >= 35);
});

test("T24a 待定、他人做法、例子、不同意、截断、共享限制和跨句覆盖均不能放行", () => {
  for (const s of [
    "友商的" + log,
    "比如" + log,
    "上个项目" + log,
    "据称" + log,
    "上家公司的" + log,
    "日志系统不只是记录操作，还得主管签字才能定。",
    "日志系统不只是记录操作. 每次导出，还得保存快照。",
    "日志系统不只是记录操作，还要等主管同意。",
    "日志系统不只是记录操作，还必须保存快照吗？",
    "日志系统不只是记录操作，还得只是保存快照。",
    "日志系统不只是记录操作，还需再讨论快照。",
  ]) {
    assert(!admitted(read(s)), s);
  }
  for (const tail of [
    "我保留意见。",
    "本人已明确持保留态度。",
    "本人已叫停此需求。",
    "这句话作罢。",
    "只做一次。",
    "待主管签字。",
    "仅限演示。",
    "以上只是我的建议，还得等主管批准再定。",
    "撤回上一条。",
    "不是每次都需要。",
    "?",
  ]) {
    assert(!admitted(read(log + tail, log)), tail);
  }
  for (const h of [
    "演示期间：\n",
    "下面的都还没决定。",
    "别人的做法是：",
    "旧版规定。",
    "这只是例子。",
  ])
    assert(!admitted(read(h + log, log)), h);
  for (const patch of [
    { pageRange: [0, Buffer.byteLength(log)] },
    { perItem: false },
    { ambiguous: true },
    { influenced: true },
    { scope: "global" },
    { duration: "limited" },
    { projectBasis: "projectFact", kind: "fact" },
  ])
    assert(
      !admitted(read(log, log, promptVersion, patch)),
      JSON.stringify(patch),
    );
  assert(!admitted(read(log, log, promptVersion, {}, { recompute: true })));
  assert(!admitted(read(editor, "播客剪辑器也要标出每段配乐的终点。")));
});

test("T24b 前置、后置主体都保留整句，陈述证据到句末，每页都要通过", () => {
  for (const [line, subject, predicate] of [
    [log, "日志系统", "不只是记录操作，还得保存快照"],
    [record, "实验记录表", record.slice("实验记录表".length)],
    [editor, "播客剪辑器", "也要标出每段配乐的终点"],
  ]) {
    const item = read(line);
    checkReference(item, line);
    const proof = verification(line, subject, predicate);
    assert.equal(proof.witness, true);
    assert.equal(adjudicate(item, [], [proof]).maturity, "active");
    assert.equal(adjudicate(item, [item], [proof]).operation, "unchanged");
    for (const [obj, action] of [
      [subject, predicate.slice(0, -3)],
      [subject, predicate.slice(-3)],
      [subject + "要求", predicate],
      [subject, null],
      ["日志系统不只是记录操作", "快照"],
      ["日志系统", "不只是记录操作"],
    ]) {
      const other = verification(line, obj, action, 2);
      assert.equal(other.witness, false);
      assert.equal(adjudicate(item, [], [proof, other]).operation, "unchanged");
    }
  }
});
