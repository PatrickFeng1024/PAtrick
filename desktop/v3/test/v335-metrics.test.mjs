import assert from "node:assert/strict";
import test from "node:test";
import { learningBreakdown, localCases } from "../learning-metrics.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { setup } from "./fixtures/standard-session.mjs";

const owner = { actor: "owner", trusted: true, length: 12 };
const part = (index, start = 0, end = 12) => ({ index, start, end });
const receipt = (session) => ({ stage: "extract", session });
const job = (patch = {}) => ({
  state: "done",
  extracted: true,
  anchors: [owner],
  pages: [[part(0)]],
  audits: [receipt("a")],
  withheld: [],
  candidates: [],
  results: [],
  unverified: [],
  ...patch,
});

test("T17b · 按任务内的输入索引去重，跨页只计一次，多项提议和拒收均排除", () => {
  const row = job({
    anchors: [owner, owner, owner, owner, owner, owner],
    pages: [[part(0, 0, 3)], [part(0, 3), part(1), part(2), part(3)]],
    audits: [receipt("a"), receipt("b"), { stage: "verify" }],
    candidates: [{ index: 1 }, { index: 1 }, { index: 1 }],
    results: [
      { caseOnly: true, reason: "once" },
      { operation: "unchanged" },
      { itemId: "saved", maturity: "active" },
    ],
    unverified: [2, 2],
  });
  const data = learningBreakdown([row]);
  assert.equal(data.inputs, 6);
  assert.equal(data.proposals, 3);
  assert.equal(data.unverified, 1);
  assert.equal(data.noProposal, 2);
  assert.equal(data.active, 1);
  assert.deepEqual(
    [...localCases([row])].map((c) => c.index),
    [1, 2],
  );
  assert.deepEqual(learningBreakdown([structuredClone(row)]), data);
  assert.equal(learningBreakdown([row, job()]).noProposal, 3);
});

test("T17b · 只统计核实的本人输入，统计不回读原文、不扩大案例入口", () => {
  const hidden = {
    ...owner,
    get text() {
      throw Error("不能读取正文");
    },
  };
  const row = job({
    anchors: [
      hidden,
      { ...owner, actor: "assistant" },
      { ...owner, trusted: false },
      { ...owner, excluded: true },
      { actor: "owner", length: 12 },
      hidden,
    ],
    withheld: [5],
    pages: [[0, 1, 2, 3, 4, 5].map((i) => part(i))],
  });
  assert.equal(learningBreakdown([row]).noProposal, 1);
  assert.deepEqual([...localCases([row])], []);
});

test("T17b · 分片缺口、越界、缺失或重复提取回执均不可核实，复核回执不补页", () => {
  const split = job({
    pages: [[part(0, 0, 6)], [part(0, 6)]],
    audits: [receipt("a"), receipt("b")],
  });
  for (const patch of [
    { pages: [[part(0, 0, 3)], [part(0, 6)]] },
    { pages: [[part(0, 0, 9)], [part(0, 6)]] },
    { pages: [[part(0, 0, 6)], [part(0, 6, 15)]] },
    { pages: [[part(0, 0, 6)], [part(0, 6, 9)]] },
    { pages: [[part(0, 3, 6)], [part(0, 6)]] },
    { audits: [receipt("a"), { stage: "verify" }] },
    { audits: [receipt("a"), receipt("a")] },
    { audits: [...split.audits, receipt("c")] },
  ]) {
    const partial = { ...split, ...patch };
    assert.equal(
      Object.hasOwn(learningBreakdown([partial]), "noProposal"),
      false,
    );
    assert.equal(learningBreakdown([partial, split]).noProposal, 1);
  }
  assert.equal(
    learningBreakdown([
      job({
        anchors: [owner, owner],
        pages: [[part(0, 0, 6), part(1)]],
      }),
    ]).noProposal,
    1,
  );
});

test("T17b · 无分母和旧记录保留原形状，确实都有提议时才报告零", () => {
  const old = {
    anchors: [owner],
    candidates: [],
    results: [],
  };
  const original = learningBreakdown([old]);
  assert.equal(Object.hasOwn(original, "noProposal"), false);
  assert.equal(Object.hasOwn(learningBreakdown([]), "noProposal"), false);
  for (const patch of [
    { audits: undefined },
    { audits: [{ stage: "extract" }] },
    { audits: [{ stage: "verify", session: "a" }] },
    { pages: undefined },
    { pages: [] },
    { pages: [[{ index: 0 }]] },
    { anchors: [{ actor: "owner", trusted: true }] },
    { unverified: undefined },
    { extracted: false },
    { candidates: [{}] },
    { candidates: [{ index: 2 }] },
    { unverified: ["0"] },
    { unverified: [0] },
    { withheld: [0] },
    { anchors: [{ ...owner, trusted: false }] },
    { anchors: [{ actor: "owner", length: 12 }] },
  ]) {
    const data = learningBreakdown([job(patch)]);
    assert.equal(
      Object.hasOwn(data, "noProposal"),
      false,
      JSON.stringify(patch),
    );
  }
  assert.deepEqual(learningBreakdown([job({ audits: [] })]), original);
  const proposed = job({
    candidates: [{ index: 0 }],
    results: [{ caseOnly: true, reason: "once" }],
  });
  assert.equal(learningBreakdown([proposed]).noProposal, 0);
});

test("T17b · 仅本机、未完成、失败、缺页、损坏、复用和失效任务不贡献计数", () => {
  const excluded = [
    ...["local", "queued", "sending", "pending", "skipped", "failed"].map(
      (state) => job({ state }),
    ),
    job({ gap: "missing" }),
    job({ gaps: [{ index: 0 }] }),
    job({ gapDigest: "damaged" }),
    job({ input: { damaged: 1 } }),
    job({ invalid: true }),
    job({ reuse: "earlier" }),
  ];
  assert.equal(Object.hasOwn(learningBreakdown(excluded), "noProposal"), false);
  assert.equal(learningBreakdown([...excluded, job()]).noProposal, 1);
});

test("T17b · 本机过滤普通指令后计数，跨页输入冷启动和重读不重发，撤回后清除", async (t) => {
  const f = await setup(t);
  const instruction = "请检查导出功能。";
  const work = await f.store({
    id: "inspection",
    projectId: "p",
    agent: "Codex",
    messages: [instruction, "请核对巡检记录。".repeat(500)].map((text, i) => ({
      id: "m" + i,
      by: "你",
      text,
      at: f.ctx.now() - 100 + i,
    })),
  });
  const processor = { agent: "Codex", accountRef: "synthetic" };
  const readRange = ["work:" + work.id];
  let calls = 0,
    offered = 0;
  async function analyze(req) {
    assert.equal(req.stage, "extract");
    const sessionId = "test-" + ++calls;
    const input = await req.openInput({ ...req, sessionId, isolated: true });
    const { events } = JSON.parse(input.split("\n").at(-1));
    const candidates = events
      .filter((e) => e.text === instruction)
      .map((e) => ({
        answerRef: e.ref,
        ownerQuote: e.text,
        kind: "choice",
        scope: "project",
        duration: "once",
        stance: "affirm",
      }));
    offered += candidates.length;
    return {
      sessionId,
      text: JSON.stringify({ coverage: events.map((e) => e.ref), candidates }),
    };
  }
  f.ctx.analyzeLearning = analyze;
  const service = await installEpisodeLearning(f.ctx);
  await service.observeWork(work, {
    processorPlan: {
      ...processor,
      extract: { model: "extract" },
      verify: { model: "verify" },
    },
    grant: {
      grantRev: 1,
      readRange,
      processors: ["extract", "verify"].map((purpose) => ({
        ...processor,
        purpose,
        allowedRefs: readRange,
        expiry: f.ctx.now() + 60000,
      })),
    },
  });
  await service.idle();
  const [{ batchId, learningBreakdown: before }] =
    service.snapshot().learningBatches;
  assert.equal(offered, 1);
  assert.deepEqual(
    [before.inputs, before.proposals, before.noProposal],
    [2, 0, 2],
  );
  assert.ok(calls > 2);
  const sent = calls;
  await f.restart();
  f.ctx.analyzeLearning = analyze;
  const restored = await installEpisodeLearning(f.ctx);
  await restored.idle();
  const status = () => restored.control({ action: "status", batchId });
  assert.deepEqual((await status()).learningBreakdown, before);
  assert.deepEqual(
    restored.snapshot().learningBatches[0].learningBreakdown,
    before,
  );
  await restored.control({ action: "revoke", batchId, confirm: true });
  assert.equal(
    Object.hasOwn((await status()).learningBreakdown, "noProposal"),
    false,
  );
  assert.equal(calls, sent);
});
