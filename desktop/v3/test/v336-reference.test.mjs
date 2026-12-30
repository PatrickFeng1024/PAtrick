import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./fixtures/standard-session.mjs";
import {
  createIndex,
  policyCandidates,
  resolvePolicy,
} from "../cognitive-index.mjs";
import { cognitivePolicy, evaluatePolicyForQuestion } from "../judgment.mjs";
import { activeQuestion } from "../chat-flow.mjs";

const title = "站点停运时，工单验收标准选哪一项？";
const action = "显示处理人";
const query = { projectId: "p", query: title };
const question = {
  id: "q",
  revision: 1,
  kind: "question",
  returnMode: "followUp",
  title,
  allowText: true,
  options: [],
};
const direct = {
  opId: "op",
  baseVersion: 0,
  batchId: "batch",
  sourceRef: "synthetic",
  sourceRev: 1,
  grantRev: 1,
  evidenceRefs: ["job"],
  item: {
    itemId: "rule",
    scope: "project/p",
    kind: "standard",
    maturity: "active",
    topic: "工单验收",
    trigger: title,
    action,
    caseIds: ["case"],
    conditions: { object: "工单", audience: "any", workType: "any" },
  },
};
const input = { ...direct, referenceOnly: true };

async function fixture(t, value = input) {
  const f = await setup(t);
  await f.ctx.cognitive.ready;
  const saved = await f.ctx.cognitive.commit(value, () => true);
  assert.equal(saved.referenceOnly, value.referenceOnly);
  return f;
}

test("T18d · 写入用途随操作重启和重建，原稿、依据及本人编辑仍可用", async (t) => {
  const f = await fixture(t);
  const original = f.ctx.cognitive.detail("rule");
  assert.doesNotMatch(original.text, /referenceOnly/);
  assert.equal(f.ctx.db.all("cognitive:op:")[0].referenceOnly, true);
  await assert.rejects(f.ctx.cognitive.commit(direct), /VERSION_CONFLICT/);
  await f.restart();
  const { ctx } = f;
  const store = ctx.cognitive;
  await store.ready;
  await store.revalidate(() => true);
  await store.rebuild();
  const row = store.detail("rule");
  assert.deepEqual(row, original);
  assert.equal(row.status, "active");
  assert.equal(row.problem, "");
  for (const x of [
    row,
    store.list()[0],
    store.lookup(query)[0],
    store.lookup({ scope: "project/p" })[0],
    store.history(query).items[0],
    store.policyCandidates(query).possible[0],
  ])
    assert.equal(x.referenceOnly, true);
  assert.deepEqual(store.lookup({ projectId: "other" }), []);
  ctx.readItemCases = (item) => [item.evidenceRefs, item.caseIds];
  assert.deepEqual(await f.change("evidence", row), [["job"], ["case"]]);
  const edited = await f.change("save", row, {
    text: row.text.replace(action, "显示完成时间"),
  });
  assert.equal(edited.origin, "owner");
  assert.equal(edited.action, "显示完成时间");
  assert.equal(edited.referenceOnly, true);
  // Even an erroneous positive check cannot turn the edited reference into advice.
  ctx.evaluatePolicyForQuestion = ({ revision }) => ({
    revision,
    complete: true,
    status: "apply",
    refs: [edited],
    answer: edited.action,
  });
  const advice = cognitivePolicy(ctx, await f.waiting(), question);
  assert.equal(advice.answer, undefined);
  assert.notEqual(advice.status, "apply");
  assert.equal(store.history({ ...query, version: 1 }).items[0].action, action);
  await store.invalidateBatch(input.batchId);
  assert.equal(store.detail("rule").action, "显示完成时间");
  assert.deepEqual(store.history({ ...query, version: 1 }).items, []);
});

test("T18d · 补证只可新增，依赖版本沿用限制，独立重算不继承旧用途", async (t) => {
  const { ctx } = await fixture(t);
  const store = ctx.cognitive;
  const next = { ...direct, baseVersion: 1, opId: "next", relation: "support" };
  await assert.rejects(
    store.commit({ ...next, referenceOnly: true }, () => true),
    /VERSION_CONFLICT/,
  );
  const supported = await store.commit(
    { ...next, evidenceRefs: ["job", "support"] },
    () => true,
  );
  assert.equal(supported.referenceOnly, true);
  await store.invalidateBatch(input.batchId);
  assert.deepEqual(store.lookup(query), []);
  await store.commit(
    {
      ...direct,
      baseVersion: supported.version,
      opId: "fresh",
      relation: "replace",
      recompute: true,
      batchId: "new",
      sourceRef: "new-source",
      evidenceRefs: ["new-job"],
    },
    () => true,
  );
  assert.equal(store.detail("rule").referenceOnly, undefined);
});

test("T18d · 原文相同也要更新用途、核对版本和前八之外的候选", async (t) => {
  const { ctx } = await fixture(t);
  const [row] = ctx.cognitive.lookup(query);
  const index = createIndex({ fts: false });
  t.after(() => index.close());
  const snapshot = () =>
    policyCandidates(index, index.get(query), query, ctx.now(), true);
  for (let i = 0; i < 8; i++)
    index.upsert({
      ...row,
      referenceOnly: false,
      itemId: "other" + i,
      opId: "other" + i,
    });
  index.upsert({ ...row, referenceOnly: false });
  const before = snapshot();
  assert.equal(before.candidates.length, 8);
  index.upsert(row);
  const after = snapshot();
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.candidates[8].referenceOnly, true);
});

test("T18d · 条件完全匹配时，普通和例外核对均不能把参考计入适用项", async (t) => {
  const { ctx } = await fixture(t, {
    ...input,
    item: {
      ...input.item,
      exceptions: [{ audience: "internal" }],
      exception: "显示完成时间",
    },
  });
  for (const [audience, result] of [
    ["internal", "exception"],
    ["external", "apply"],
  ]) {
    const q = { ...query, audience };
    const snapshot = ctx.cognitive.policyCandidates(q);
    assert.equal(snapshot.possible[0].unknown, false);
    const checks = [{ itemId: "rule", version: 1, result }];
    const proof = { ...q, checks, revision: snapshot.revision };
    for (const decision of [
      ctx.evaluatePolicyForQuestion(proof),
      resolvePolicy(snapshot, proof, () => true),
    ]) {
      assert.deepEqual(decision.pending, ["rule"]);
      assert.deepEqual(decision.checked, []);
      assert.deepEqual(decision.refs, []);
      assert.equal(decision.answer, undefined);
      assert.notEqual(decision.status, "apply");
    }
  }
});

// Use the question router and journal. Simulate a permissive share check and
// capture dispatch locally without granting access or opening a provider.
for (const [name, value] of [
  ["参考交还本人", input],
  ["直接标准仍可代答", direct],
])
  test("T18d · 原题和选项逐字命中，" + name, async (t) => {
    const f = await fixture(t, value);
    const { ctx } = f;
    ctx.evaluatePolicyForQuestion = (q) =>
      resolvePolicy(ctx.cognitive.policyCandidates(q), q, () => true);
    const sent = [];
    ctx.continueNative = (w) => sent.push(w.messages.at(-1));
    for (const goal of ["站点已停运", "站点未停运", "站点状态未知"]) {
      const w = await f.waiting({
        native: true,
        sessionId: "synthetic",
        ids: {},
        goal,
        messages: [
          { by: "你", text: goal },
          { by: "Codex", text: title },
        ],
        question: {
          ...question,
          effect: "acceptance",
          options: [
            { id: "a", label: action },
            { id: "b", label: "暂不显示" },
          ],
        },
      });
      await ctx.routeNativeQuestion(w);
      const current = ctx.db.get("work:" + w.id);
      if (value.referenceOnly) {
        assert.equal(sent.length, 0);
        assert.equal(activeQuestion(current)?.title, title);
        assert.ok(!current.question.grants?.length);
        assert.ok(!current.decisions?.length);
        assert.equal(current.forecast, undefined);
        await ctx.api.reply({
          id: w.id,
          generation: w.generation,
          questionId: w.question.id,
          revision: 1,
          text: "本次另行核对",
        });
        assert.equal(sent[0].text, "本次另行核对");
        assert.equal(sent[0].automatic, false);
      } else {
        assert.equal(sent[0]?.text, action);
        assert.equal(sent[0].automatic, true);
        assert.equal(current.decisions[0].selectedOptionId, "a");
      }
      assert.equal(sent.pop().questionId, w.question.id);
      assert.equal(sent.length, 0);
    }
  });

test("T18d · 参考不能用于验收复核、旧建议重放或独立预测", async (t) => {
  const { ctx, waiting } = await fixture(t);
  const w = await waiting({ goal: "核对工单列表" });
  const rule = {
    ...ctx.cognitive.detail("rule"),
    body: "工单列表每页显示20条。",
  };
  const event = { kind: "question", text: "工单列表每页显示多少条？" };
  ctx.rulesFor = () => [{ ...rule, referenceOnly: false }];
  const review = await ctx.assess(w, event, { localOnly: true });
  const q = { ...question, title: event.text, review };
  assert.equal(ctx.checkAssessment(w, q)?.answer, "20条");
  ctx.rulesFor = () => [rule];
  assert.equal(ctx.checkAssessment(w, q), undefined);
  const predict = () =>
    ctx.assess({ ...w, independent: true }, event, {
      localOnly: true,
      blind: true,
    });
  assert.equal((await predict())?.ref, undefined);
  ctx.rulesFor = () => [{ ...rule, referenceOnly: false, previous: rule }];
  const current = await predict();
  assert.equal(current.answer, "20条");
  assert.equal(current.previous, undefined);
  ctx.rulesFor = () => [rule];
  ctx.request = () => assert.fail("参考不得送交成果复核");
  const result = await ctx.assess(w, {
    kind: "result",
    text: "工单列表每页显示10条。",
  });
  assert.equal(result?.ref, undefined);
  ctx.advise = () => ({ refs: [rule], text: action, auto: true });
  const advice = evaluatePolicyForQuestion(ctx, w, question);
  assert.equal(advice.answer, undefined);
  assert.notEqual(advice.status, "apply");
});

test("T18d · 交付复述参考做法，仍须独立的验收依据", async (t) => {
  const { ctx, waiting } = await fixture(t);
  const goal = "检查工单\n验收条件\n- " + action;
  const w = await waiting({
    native: true,
    phase: "chat",
    dispatch: "settled",
    question: null,
    goal,
    messages: [
      { id: "owner", by: "你", text: goal },
      {
        id: "artifact",
        by: "Codex",
        text: ctx.cognitive.detail("rule").action,
      },
    ],
  });
  await ctx.routeCompleted(w, action);
  const saved = ctx.db.get("work:" + w.id);
  assert.equal(saved.status, "waiting");
  assert.equal(saved.delivery.outcomes[0].result, "unknown");
  assert.equal(saved.delivery.passed, false);
});

test("T18d · 对象明确无关的项目参考不遮挡独立的文档标准", async (t) => {
  const text = "如果站点停运，提醒服务必须暂停推送。";
  const { ctx, waiting } = await fixture(t, {
    ...input,
    item: {
      ...input.item,
      topic: "提醒服务",
      trigger: text,
      action: text,
      conditions: {
        object: "提醒服务",
        audience: "unknown",
        workType: "unknown",
      },
    },
  });
  const trigger = "内部文档使用哪种语言？";
  await ctx.cognitive.commit({
    baseVersion: 0,
    item: {
      ...input.item,
      itemId: "language",
      topic: "文档语言",
      trigger,
      action: "中文",
      conditions: {
        object: "document",
        audience: "internal",
        workType: "writing",
      },
    },
  });
  const w = await waiting({ goal: "起草内部文档" });
  const advice = cognitivePolicy(ctx, w, { ...question, title: trigger });
  assert.equal(advice.answer, "中文");
  assert.deepEqual(
    advice.refs.map((x) => x.itemId),
    ["language"],
  );
});
