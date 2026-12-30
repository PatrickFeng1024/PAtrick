import test from "node:test";
import { read, rows } from "./v3311-fixture.mjs";
import assert from "node:assert/strict";
import {
  createIndex,
  policyCandidates,
  resolvePolicy,
} from "../cognitive-index.mjs";
import { topicFor } from "../experience.mjs";
import { cognitivePolicy } from "../judgment.mjs";

function standard(itemId, trigger, action, conditions) {
  const topic = topicFor(trigger, "standard");
  return {
    itemId,
    opId: itemId,
    digest: itemId,
    version: 1,
    kind: "standard",
    scope: "project/p",
    origin: "automatic",
    maturity: "active",
    enabled: true,
    topic,
    trigger,
    action,
    conditions: conditions ?? {
      object: topic,
      audience: "unknown",
      workType: "unknown",
    },
    exception: "无",
    exceptions: [],
  };
}

const language = standard("语言", "本项目内部周报一律用中文。", "中文", {
  object: "report",
  audience: "internal",
  workType: "writing",
});
const sort = standard(
  "排序",
  "订单列表默认按创建时间排序。",
  "按创建时间排序",
  {
    object: "订单列表",
    audience: "any",
    workType: "any",
  },
);
const report = { goal: "起草内部周报", title: "内部周报使用哪种语言？" };
const orders = {
  goal: "核对订单列表的默认排序",
  title: "订单列表默认按什么排序？",
};

const reference = (id, text) => ({
  ...standard(id, text, text),
  referenceOnly: true,
});
const log = reference("日志", "日志系统不只是记录操作，还得保存快照。");
const lab = reference(
  "称量",
  "实验记录表不只是要保存每次称量的数值，还必须为每个数值标明计量单位。",
);

function policy(t, ...rows) {
  const index = createIndex();
  t.after(() => index.close());
  for (const row of rows) index.upsert(row);
  const snapshot = (q) => policyCandidates(index, index.get(q), q, 0, true);
  const ctx = {
    settings: () => ({ judgmentMode: "auto" }),
    cognitive: { policyCandidates: snapshot },
    evaluatePolicyForQuestion: (q) => resolvePolicy(snapshot(q), q, () => true),
  };
  function ask({ goal, ...question }) {
    const work = {
      id: "work",
      projectId: "p",
      roots: [],
      targets: [],
      goal,
      messages: [{ by: "你", text: goal }],
    };
    return cognitivePolicy(ctx, work, {
      id: "q",
      kind: "question",
      allowText: true,
      options: [],
      ...question,
    });
  }
  return { ask, add: index.upsert, drop: index.drop };
}

function expectAnswer(result, rule) {
  assert.equal(result?.status, "apply");
  assert.equal(result.shared, true);
  assert.equal(result.answer, rule.action);
  assert.deepEqual(
    result.refs.map((r) => r.itemId),
    [rule.itemId],
  );
}

for (const [question, rule] of [
  [report, language],
  [orders, sort],
]) {
  for (const added of [[log], [lab], [log, lab]]) {
    const names = added.map((r) => r.itemId).join("、");
    test(`T24c · 新增${names}参考前后，${rule.itemId}只引用原标准代答`, (t) => {
      const { add, ask } = policy(t, language, sort);
      expectAnswer(ask(question), rule);
      for (const row of added) add(row);
      expectAnswer(ask(question), rule);
    });
  }
  test(`T24c · 撤回${rule.itemId}标准后，参考不能恢复代答`, (t) => {
    const { ask, drop } = policy(t, language, sort, log, lab);
    drop(rule.itemId);
    assert.notEqual(ask(question)?.status, "apply");
  });
}

const logSaving = (what) =>
  reference("日志", log.trigger.replace("快照", what));
const orderTitle = {
  topic: "订单列表",
  conditions: { ...log.conditions, object: "订单列表" },
};
for (const [reason, question, patch] of [
  [
    "泛化语言要求",
    report,
    reference(
      "办公",
      "办公系统不只是归档文件，还得确保每份内部文件均以西班牙文撰写。",
    ),
  ],
  ["同一列表", orders, logSaving("订单列表")],
  ["同一业务对象", orders, logSaving("订单快照")],
  ["排序字段", orders, logSaving("创建时间")],
  ["周报", report, logSaving("内部周报")],
  ["语言", report, logSaving("英文快照")],
  ["指代不明", orders, logSaving("该项")],
  ["相关标题", orders, orderTitle],
  ["本人编辑", report, { origin: "owner", version: 2 }],
  ["人工改写", orders, { origin: "owner", version: 2, action: "按金额排序" }],
  ["例外", report, { exception: "用英文", exceptions: [{ object: "report" }] }],
  ["已有冲突", orders, { conflict: true }],
  ["撤回反例", orders, { counterRefs: ["withdrawal"] }],
]) {
  test(`T24c · 参考涉及${reason}时交还本人`, (t) => {
    const { ask } = policy(t, language, sort, { ...log, ...patch });
    assert.equal(ask(question)?.status, "conflict");
  });
}

for (const row of [log, lab]) {
  test(`T24c · 单独的${row.itemId}参考即使原句和选项命中也不代答`, (t) => {
    const { ask } = policy(t, row);
    const result = ask({
      goal: "核对项目要求",
      title: row.trigger,
      effect: "local_advice",
      options: [{ id: "match", label: row.action }],
    });
    assert.equal(result?.status, "conflict");
    assert.equal(result.answer, undefined);
  });
}

test("T24c 虚构题中独立的操作既不能参与代答，也不能妨碍原有的两条规则", (t) => {
  const { ask, add } = policy(t, language, sort);
  let count = 0;
  for (const [line] of rows) {
    const selected = read(line);
    if (!selected || selected.caseOnly) continue;
    add(reference("ref-" + ++count, line));
    expectAnswer(ask(report), language);
    expectAnswer(ask(orders), sort);
  }
  assert(count >= 35);
});
test("T24c 全部只限定本操作的快照", (t) => {
  const { ask } = policy(t, language, sort, logSaving("全部快照"));
  expectAnswer(ask(report), language);
  expectAnswer(ask(orders), sort);
});
