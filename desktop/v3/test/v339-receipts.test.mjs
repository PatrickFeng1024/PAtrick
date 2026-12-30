import assert from "node:assert/strict";
import test from "node:test";
import {
  freezeLearningPlan,
  isolatedAnalysis,
  matchesProtocol,
  promptVersion,
  usesNumberedItems,
  usesWitness,
} from "../learning-access.mjs";
import { extractContract } from "../learning-contract.mjs";

const previous = "episode-3.3.8";
const models = {
  agent: "Codex",
  accountRef: "synthetic",
  extract: { model: "extract" },
  verify: { model: "verify" },
};

test("T22 编号和补证分别按原协议解释，未知版没有资格", () => {
  assert.equal(promptVersion, "episode-3.3.14");
  for (const [version, numbered, witness] of [
    [promptVersion, true, true],
    [previous, true, true],
    ["episode-3.3.6", false, true],
    ["episode-3.3.5", false, false],
    ["episode-3.3.9", true, true],
    ["episode-3.3.10", true, true],
    ["episode-3.3.11", true, true],
    ["episode-3.3.12", true, true],
    ["episode-3.3.13", true, true],
    ["episode-3.3.15", false, false],
    [undefined, false, false],
  ]) {
    assert.equal(usesNumberedItems(version), numbered);
    assert.equal(usesWitness(version), witness);
  }
});

test("T22 任务、计划和范围各自必须有主版本，旁路字段不能替代或冲突", () => {
  const fields = ["promptVersion", "contractVersion", "extractorVersion"];
  for (const field of fields) {
    const row = { [field]: previous };
    assert.ok(matchesProtocol(row, previous, field));
    assert.equal(matchesProtocol(row, promptVersion, field), false);
    for (const other of fields.filter((k) => k !== field)) {
      assert.equal(
        matchesProtocol({ [other]: previous }, previous, field),
        false,
      );
      assert.equal(
        matchesProtocol({ ...row, [other]: promptVersion }, previous, field),
        false,
      );
    }
  }
  assert.equal(matchesProtocol({}, undefined), false);
  for (const v of [
    "episode-3.3.15",
    "episode-3.3.7",
    "episode-3.3.4",
    "unknown",
  ]) {
    assert.equal(matchesProtocol({ promptVersion: v }, v), false);
  }
});

test("T22 旧版、缺版和混版的已存计划在解析输入和调用处理方之前拒绝", async (t) => {
  const current = freezeLearningPlan(models);
  assert.equal(current.promptVersion, promptVersion);
  assert.deepEqual(
    freezeLearningPlan({ ...models, contractVersion: promptVersion }),
    current,
  );
  const analyze = t.mock.fn();
  for (const patch of [
    { promptVersion: "episode-3.3.13" },
    { promptVersion: previous },
    { promptVersion: undefined },
    { promptVersion: undefined, contractVersion: promptVersion },
    { contractVersion: previous },
    { extractorVersion: previous },
  ]) {
    const plan = { ...current, ...patch };
    assert.throws(() => freezeLearningPlan(plan), { code: "protocol" });
    await assert.rejects(
      isolatedAnalysis({ plan, analyze, stage: "extract", prompt: "" }),
      { code: "protocol" },
    );
  }
  assert.equal(analyze.mock.callCount(), 0);
});

test("T22 核验或交接中发生协议冲突时不放行，迟到结果也不采纳", async (t) => {
  const text = "本项目面向巡检小组。";
  const events = [
    { ref: "e0", actor: "owner", text, start: 0, end: Buffer.byteLength(text) },
  ];
  for (const point of ["check", "dispatch", "reply"]) {
    const plan = freezeLearningPlan(models);
    const change = () => {
      plan.contractVersion = previous;
    };
    const onRelease = t.mock.fn();
    const dispatch = t.mock.fn(() => {
      if (point === "dispatch") change();
    });
    await assert.rejects(
      isolatedAnalysis({
        plan,
        stage: "extract",
        prompt:
          extractContract + "\n" + JSON.stringify({ events, context: [] }),
        signal: new AbortController().signal,
        sessionUsed: () => false,
        check() {
          if (point === "check") change();
        },
        dispatch,
        onRelease,
        async analyze(req) {
          const sessionId = "synthetic";
          await req.openInput({ ...req, sessionId, isolated: true });
          if (point === "reply") change();
          return {
            sessionId,
            text: JSON.stringify({
              coverage: ["e0"],
              missing: [],
              candidates: [],
            }),
          };
        },
      }),
      { code: "protocol" },
    );
    assert.equal(dispatch.mock.callCount(), point === "check" ? 0 : 1);
    assert.equal(onRelease.mock.callCount(), point === "reply" ? 1 : 0);
  }
});
