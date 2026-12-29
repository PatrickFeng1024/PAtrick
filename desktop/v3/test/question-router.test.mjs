import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { normalizeNativeQuestion, nativeAnswer } from "../decisions.mjs";
import { terminalQuestion } from "../chat-flow.mjs";
import { deliveryEvidence, outcome } from "../experience.mjs";
import { lowRisk } from "../judgment.mjs";
import { setup } from "./fixtures/standard-session.mjs";
import { nativeObservation } from "../chat-observe.mjs";
import data from "./fixtures/compare-retrieval.json" with { type: "json" };

const codex = "item/tool/requestUserInput";
const form = "elicitation/create";
const fields = (properties, required = Object.keys(properties)) => ({
  mode: "form",
  requestedSchema: { type: "object", properties, required },
});
const options = [{ label: "中文" }, { label: "英文" }];
test("Codex whole submissions map versioned choices to labels and preserve custom input", () => {
  const first = { id: "lang", question: "语言？", options };
  const q = normalizeNativeQuestion(
    codex,
    { questions: [first, { id: "why", question: "理由？" }] },
    { id: "a", revision: 9 },
  );
  const choice = q.fields[0].options[1].id;
  assert.equal(q.complex, true);
  assert.deepEqual(
    nativeAnswer(q, { values: { lang: choice, why: "  原文\n" } }),
    {
      answers: { lang: { answers: ["英文"] }, why: { answers: ["  原文\n"] } },
    },
  );
  for (const values of [
    { lang: choice },
    { lang: "B", why: "test" },
    { lang: { text: "custom" }, why: "ok" },
    { lang: choice, why: "ok", x: true },
  ])
    assert.throws(() => nativeAnswer(q, { values }));
  assert.deepEqual(nativeAnswer(q, { cancelled: true }), { answers: {} });
  for (const questions of [
    [first, first],
    [{ ...first, isSecret: true }],
    [{ ...first, options: [options[0], options[0]] }],
  ])
    assert.equal(normalizeNativeQuestion(codex, { questions }), undefined);
  const free = normalizeNativeQuestion(codex, {
    questions: [{ ...first, isOther: true }],
  });
  assert.deepEqual(
    nativeAnswer(free, { text: " 中文 " }).answers.lang.answers,
    [" 中文 "],
  );
});

test("schema types and constraints are enforced without coercion", () => {
  const q = normalizeNativeQuestion(
    form,
    fields({
      confirm: { type: "boolean" },
      count: { type: "integer", minimum: 1 },
      size: { type: "number", maximum: 2 },
      color: {
        type: "string",
        oneOf: [
          { const: "blue", title: "蓝" },
          { const: "red", title: "红" },
        ],
      },
      tags: {
        type: "array",
        items: { type: "string", enum: ["a", "b"] },
        minItems: 1,
      },
    }),
  );
  const values = {
    confirm: false,
    count: 1,
    size: 1.5,
    color: "blue",
    tags: ["b", "a"],
  };
  assert.deepEqual(nativeAnswer(q, { values }), {
    action: "accept",
    content: values,
  });
  for (const invalid of [
    { confirm: "false" },
    { count: 1.3 },
    { count: 0 },
    { size: Infinity },
    { tags: ["a", "a"] },
    { tags: [] },
    { color: "蓝" },
  ])
    assert.throws(() => nativeAnswer(q, { values: { ...values, ...invalid } }));
  const other = normalizeNativeQuestion(
    form,
    fields(
      { a: { type: "string", enum: ["x", "y"] }, a_other: { type: "string" } },
      [],
    ),
  );
  assert.deepEqual(nativeAnswer(other, { text: " z " }), {
    action: "accept",
    content: { a_other: " z " },
  });
  assert.throws(() =>
    nativeAnswer(other, { values: { a: "x", a_other: "z" } }),
  );
  for (const p of [
    fields({}),
    { ...fields({ a: { type: "string" } }), mode: "url" },
    fields({ a: { type: "object" } }),
    fields({ a: { type: "boolean" } }, ["oops"]),
  ])
    assert.equal(normalizeNativeQuestion(form, p), undefined);
});

test("ACP interaction IDs alone never authorize a tool", () => {
  const m = "session/request_permission";
  const p = {
    toolCall: { toolCallId: "interaction_1", title: "选哪种格式？" },
    options: ["md", "txt"].map((optionId) => ({
      name: optionId,
      optionId,
      kind: "allow_once",
    })),
  };
  const q = normalizeNativeQuestion(m, p);
  assert.deepEqual(nativeAnswer(q, { optionId: "txt" }), {
    outcome: { outcome: "selected", optionId: "txt" },
  });
  assert.deepEqual(nativeAnswer(q, { cancelled: true }), {
    outcome: { outcome: "cancelled" },
  });
  for (const patch of [
    { kind: "execute" },
    { locations: [] },
    { rawInput: {} },
    { access: "write" },
    { title: "批准操作？" },
  ])
    assert.equal(
      normalizeNativeQuestion(m, {
        ...p,
        toolCall: { ...p.toolCall, ...patch },
      }),
      undefined,
    );
  for (const effect of [
    "production",
    "unknown",
    { kind: "format", authorized: false },
  ])
    assert.equal(
      lowRisk(
        { messages: [], roots: [], targets: [], goal: "报告" },
        { ...q, effect },
      ),
      false,
    );
});

test("completed message detection ignores quoted prompts, code, progress and bare lists", () => {
  for (const text of [
    "> 请问哪一个？",
    "~~~js\n请问哪一个？\n~~~",
    "A. 甲\nB. 乙",
    "难道不是吗？",
    "进度：需要哪一天？",
  ])
    assert.equal(terminalQuestion(text), undefined);
  assert.equal(
    terminalQuestion("~~~\n" + "x".repeat(20000) + "\n~~~\n请问哪一天？"),
    "请问哪一天？",
  );
});

async function work(t, goal = "整理报告") {
  const f = await setup(t);
  const w = await f.waiting({
    goal,
    ids: {},
    native: true,
    dispatch: "settled",
    status: "waiting",
    phase: "chat",
    question: null,
    messages: [{ by: "你", id: "owner", text: goal }],
    sessionId: "s",
    turnId: "a",
    model: "m",
    queue: [],
    onlineResearch: true,
  });
  const { ctx } = f;
  const sent = [];
  ctx.continueNative = (row) => sent.push(row.messages.at(-1));
  const row = () => ctx.db.get("work:" + w.id);
  const observe = async (text) => {
    const x = row();
    const current = await f.store({
      ...x,
      status: "waiting",
      phase: "chat",
      dispatch: "settled",
      turnId: "t" + x.rev,
      messages: [...x.messages, { by: w.agent, text, id: "m" + x.rev }],
    });
    await nativeObservation(ctx, current, text);
    return row();
  };
  const key = () => ({
    id: w.id,
    generation: row().generation,
    questionId: row().question.id,
    revision: row().question.revision,
  });
  const permit = (purpose, scope = "question") =>
    ctx.api.questionGrant({ ...key(), purposes: [purpose], scope });
  const until = async (test) => {
    for (let i = 0; i < 200; i++) {
      if (test(row())) return row();
      await sleep(5);
    }
    assert.fail(
      "timed out " +
        JSON.stringify([
          row().phase,
          row().question?.note,
          row().question?.grants,
        ]),
    );
  };
  return { f, ctx, w, row, sent, observe, key, permit, until };
}

test("late permission starts a fresh attempt; two interventions hand control back to the owner", async (t) => {
  const { f, row, sent, observe, permit, until } = await work(t);
  await f.standard();
  const question = "本次报告使用哪种语言？";
  await observe(question);
  assert.equal(sent.length, 0);
  assert.equal(row().question.grants[0].purpose, "reference");
  f.advance(9001);
  await permit("reference", "session");
  await until(() => sent.length === 1);
  assert.equal(sent[0].by, "PAtrick");
  await observe(question);
  assert.equal(sent.length, 2);
  await observe(question);
  assert.equal(sent.length, 2);
  assert.equal(row().question.title, question);
});

test("approved analysis and search are separate; manual answer aborts the isolated reviewer", async (t) => {
  const { ctx, row, sent, observe, key, permit, until } = await work(
    t,
    "比较索引方案",
  );
  const queries = [];
  let signal;
  ctx.providers = { Codex: { search() {} } };
  ctx.request = async (d) => {
    if (d.searchQuery) {
      queries.push(d.searchQuery);
      return {
        queries: [d.searchQuery],
        sources: [
          {
            url: "https://example.org/docs",
            title: "索引",
            excerpt: "检索方案示例",
          },
        ],
      };
    }
    if (JSON.parse(d.prompt).operation === "prepare-public-query")
      return {
        output: {
          query: "document search",
          directions: ["vector costs", "keyword limits", "hybrid migration"],
        },
      };
    signal = d.signal;
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve({ output: data.review })),
    );
  };
  await observe("应选择哪一种索引方案？");
  assert.equal(row().question.grants[0].purpose, "analysis");
  await permit("analysis");
  await until((r) => r.question?.grants?.[0]?.purpose === "search");
  assert.equal(queries.length, 0);
  await permit("search");
  await until(() => signal);
  assert.equal(queries.length, 4);
  const input = key();
  await ctx.api.reply({ ...input, text: "  自己选  " });
  assert.equal(signal.aborted, true);
  assert.equal(sent[0].text, "  自己选  ");
  assert.equal(row().question, null);
  await assert.rejects(
    ctx.api.questionGrant({ ...input, purposes: ["analysis"] }),
  );
});

test("acceptance binds literal checks to one delivery, ordinary owner confirmation is separate", async (t) => {
  const a = await work(t, "写报告\n验收清单：\n- 包含「结论」");
  const w = await a.observe("结论是可行。");
  assert.equal(w.status, "done");
  assert.equal(outcome(w).source, "tool");
  const tampered = structuredClone(w);
  tampered.messages.at(-1).text = "自称已通过";
  assert.equal(outcome(tampered), undefined);
  const b = await work(t);
  const draft = await b.observe("我已经完成了。");
  assert.equal(deliveryEvidence(draft).canMark, true);
  const input = {
    id: draft.id,
    generation: draft.generation,
    rev: draft.rev,
    messageId: draft.messages.at(-1).id,
  };
  await assert.rejects(b.ctx.api.markComplete({ ...input, messageId: "old" }));
  await b.ctx.api.markComplete(input);
  assert.equal(outcome(b.row()).source, "owner");
  await assert.rejects(b.ctx.api.markComplete(input));
});

test("V3.2 policy uses the live scope, specific account and verified version before sharing", async (t) => {
  const { ctx, f, row, sent, observe, permit, until } = await work(
    t,
    "整理报告",
  );
  await ctx.cognitive.ready;
  const title = "内部文档使用哪种语言？";
  await ctx.cognitive.commit({
    item: {
      itemId: "lang",
      kind: "standard",
      topic: "语言",
      scope: "project/p",
      maturity: "active",
      conditions: { audience: "internal", workType: "writing" },
      trigger: title,
      action: "简体中文",
      reason: "本人确认",
    },
    baseVersion: 0,
  });
  ctx.quota = { Codex: { account: "acct" } };
  await f.store({ ...row(), account: "acct" });
  const pending = await observe(title);
  assert.equal(sent.length, 0);
  assert.equal(pending.question.grants[0].purpose, "reference");
  await permit("reference");
  await until(() => sent.length === 1);
  assert.equal(sent[0].text, "简体中文");
  assert.equal(sent[0].standards[0].itemId, "lang");
  await observe(title);
  assert.equal(sent.length, 1);
});

test("RPC owner and mobile race once; approvals cannot be answered from a card", async (t) => {
  const { ctx, f, row, w } = await work(t);
  const request = {
    id: "q",
    revision: 1,
    step: 0,
    kind: "question",
    returnMode: "rpc",
    title: "选哪项？",
    options: [
      { id: "a", label: "左" },
      { id: "b", label: "右" },
    ],
  };
  await f.store({ ...row(), phase: "request", request });
  const input = {
    id: w.id,
    generation: w.generation,
    requestId: "q",
    revision: 1,
    optionId: "a",
  };
  const replies = [];
  const answer = (d) =>
    ctx.answerActiveQuestion(
      { ...input, ...d },
      { resolve: (x) => replies.push(x) },
    );
  await Promise.allSettled([
    answer({ channel: "desktop" }),
    answer({ channel: "feishu", optionId: "b" }),
  ]);
  assert.equal(replies.length, 1);
  assert.equal(row().decisions.length, 1);
  assert.equal(row().requestReceipts[0].optionId, replies[0].optionId);
  await f.store({
    ...row(),
    status: "waiting",
    phase: "request",
    request: { ...request, id: "approve", kind: "permission" },
  });
  await assert.rejects(answer({ requestId: "approve", channel: "feishu" }));
  await answer({ requestId: "approve" });
  assert.equal(row().decisions.length, 1);
  assert.equal(row().messages.at(-1).approval, true);
});

test("failed literal proof triggers independent revisions twice, never infers success", async (t) => {
  const { row, sent, observe } = await work(
    t,
    "写报告\n验收清单：\n- 包含「结论」",
  );
  await observe("初稿");
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /结论/);
  await observe("第二版");
  await observe("第三版");
  assert.equal(sent.length, 2);
  assert.equal(row().status, "waiting");
  assert.equal(outcome(row()).result, "failed");
  assert.notEqual(
    row().decisions[0].correction.artifactDigest,
    row().delivery.artifactDigest,
  );
});

test("runtime: Codex reverse RPC uses stable IDs and returns exactly one original label", async (t) => {
  const { runtime } = await import("../runtime.mjs");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const dir = await mkdtemp(import.meta.dirname + "/.questions-");
  const sent = [];
  const provider = {
    probe: async () => ({
      available: true,
      account: "synthetic",
      model: "m",
      models: ["m"],
    }),
    openSession: async () => ({
      sessionId: "s",
      close() {},
      async send(hooks) {
        await hooks.onWriting();
        await hooks.onAccepted({ sessionId: "s", turnId: "t" });
        const rpc = await hooks.onNativeQuestion(
          codex,
          {
            questions: [
              { id: "original", question: "项目使用哪种语言？", options },
            ],
          },
          { rpcId: 41, turnId: "t", sessionId: "s" },
        );
        sent.push(rpc);
        return { text: "按所选语言完成。" };
      },
    }),
  };
  const app = await runtime({
    dir,
    changed() {},
    providers: { Codex: provider },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { api } = app,
    id = "rpc-test",
    text = "整理报告";
  await api.preferences({ ...api.snapshot().settings, agents: ["Codex"] });
  await api.probe();
  await api.draft({ id, text });
  await api.chat({
    id,
    action: "send",
    text,
    requestId: "start",
    manual: "Codex",
  });
  const wait = async (predicate) => {
    for (let i = 0; i < 300; i++) {
      const w = api.snapshot().works[0];
      if (w.status === "paused") assert.fail(w.warning);
      if (predicate(w)) return w;
      await sleep(5);
    }
    assert.fail("runtime did not settle");
  };
  const w = await wait((r) => r.request);
  const q = w.request;
  const input = {
    id,
    generation: w.generation,
    questionId: q.id,
    revision: q.revision,
  };
  await assert.rejects(api.reply({ ...input, text: "B" }));
  await api.reply({ ...input, optionId: q.options[1].id });
  const done = await wait((r) => r.dispatch === "settled");
  assert.deepEqual(sent, [{ answers: { original: { answers: ["英文"] } } }]);
  assert.equal(done.requestReceipts[0].dispatch, "settled");
  assert.equal(done.requestReceipts[0].sourceSession.requestId, 41);
  await api.markComplete({
    id,
    generation: done.generation,
    rev: done.rev,
    messageId: done.messages.at(-1).id,
  });
  assert.equal(api.snapshot().works[0].delivery.acceptedBy, "owner");
});
