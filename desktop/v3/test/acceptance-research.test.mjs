import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { compare, researchRequest, needsComparison } from "../research.mjs";
import data from "./fixtures/compare-retrieval.json" with { type: "json" };

const prompt = researchRequest(
  { goal: data.goal },
  { title: data.issue.question },
);
for (const [label, mutate] of [
  ["missing source", (r) => (r[1].source = "file:/private")],
  ["invented quote", (r) => (r[0].quote += "!")],
  ["missing downside", (r) => (r[2].cons = [])],
  ["missing risk", (r) => (r[0].counterevidence = " ")],
  ["duplicate title", (r) => (r[1].title = " 纯向量 ")],
  ["duplicate action", (r) => (r[1].instruction = r[2].instruction)],
  ["out of range score", (r) => (r[2].scores[1] = 6)],
  ["insufficient comparisons", (r) => r.pop()],
])
  test("incomplete research stays a clarification / " + label, () => {
    const rows = structuredClone(data.review.candidates);
    mutate(rows);
    const result = compare(prompt, { candidates: rows });
    assert.deepEqual(result.options, []);
    assert.match(result.note, /证据不足/);
  });
test("only viable candidates survive, with explicit deferral if just one remains", () => {
  const result = structuredClone(data.review);
  result.candidates[1].feasible = false;
  assert.deepEqual(
    compare(prompt, result).options.map((o) => o.title),
    ["增强关键词", "暂缓"],
  );
  result.candidates[2].feasible = false;
  assert.deepEqual(compare(prompt, result).options, []);
  result.candidates.forEach((c) => (c.feasible = true));
  assert.deepEqual(
    compare(prompt, result).options.map((o) => o.title),
    ["纯向量", "增强关键词"],
  );
});
test("permissions, facts and holdouts never trigger a research call", () => {
  assert.equal(
    needsComparison({}, { requiresApproval: true }, data.issue),
    false,
  );
  assert.equal(needsComparison({}, {}, { kind: "fact", options: [{}] }), false);
  assert.equal(
    needsComparison({ blindGroup: "unexposed" }, {}, data.issue),
    false,
  );
  assert.equal(needsComparison({}, {}, { options: [{}, {}] }), true);
});
async function start(t, agent, review) {
  const dir = await mkdtemp(join(tmpdir(), "acceptance-research-")),
    calls = [];
  const provider = {
    probe: async () => ({ available: true }),
    run: async (o) => {
      calls.push(o);
      const response =
        calls.length === 1
          ? { steps: [{ agent, task: data.goal }] }
          : calls.length === 2
            ? data.issue
            : calls.length === 3
              ? await review(o)
              : data.final;
      return { model: "synthetic", text: JSON.stringify(response) };
    },
  };
  const { api, close } = await runtime({
    dir,
    changed() {},
    providers: { [agent]: provider },
  });
  t.after(async () => {
    await close();
    await rm(dir, { force: true, recursive: true });
  });
  await api.preferences({
    ...api.snapshot().settings,
    agents: [agent],
    onlineResearch: false,
  });
  await api.probe();
  const id = "comparison",
    d = { id, manual: agent };
  const wait = async (f) => {
    for (let i = 0; i < 350; i++) {
      const row = api.snapshot().works[0];
      if (f(row)) return row;
      if (row.status === "paused") assert.fail(row.warning);
      await sleep(10);
    }
    assert.fail("timed out waiting for comparison / " + calls.length);
  };
  await api.draft({ id, text: data.goal });
  const first = await api.preview(d);
  await api.submit({ ...d, digest: first.digest });
  const p = await wait((w) => w.phase === "confirm");
  await api.confirm({ id, rev: p.rev });
  const reply = (w, answer) =>
    api.reply({
      id,
      generation: w.generation,
      questionId: w.question.id,
      revision: w.question.revision,
      ...answer,
    });
  return { api, wait, calls, reply };
}
for (const agent of ["Codex", "Antigravity"])
  test(
    agent +
      " / new work → independent read-only comparison → two options → one instruction → archive",
    async (t) => {
      const { api, wait, calls, reply } = await start(
        t,
        agent,
        () => data.review,
      );
      const w = await wait((w) => w.question?.revision === 2);
      const q = w.question;
      assert.equal(calls.length, 3);
      assert.equal(calls[2].write, false);
      assert.notEqual(calls[2].cwd, calls[1].cwd);
      assert.equal(calls[2].checkpoint, undefined);
      const request = JSON.parse(calls[2].prompt);
      assert.equal(request.operation, "compare-alternatives");
      assert.deepEqual(request.sources, { goal: data.goal });
      assert.equal(q.research.candidates.length, 3);
      assert.deepEqual(
        q.options.map((o) => o.title),
        ["增强关键词", "双索引"],
      );
      assert.ok(q.options.every((o) => o.pros.length && o.cons.length));
      assert.equal(q.answer, undefined);
      assert.equal(w.advice.auto, false);
      await assert.rejects(reply(w, { revision: 1, text: "old" }), /已关闭/);
      await reply(w, { optionId: q.options[1].id });
      await assert.rejects(reply(w, { optionId: q.options[0].id }), /已关闭/);
      const delivered = await wait((w) => w.phase === "accept");
      assert.equal(calls.length, 4);
      assert.equal(calls[3].prompt, data.review.candidates[1].instruction);
      assert.equal(calls[3].checkpoint.question, q.title);
      assert.equal(delivered.decisions[0].answer, "双索引");
      await api.accept({
        id: w.id,
        rev: delivered.rev,
        digest: delivered.report.digest,
        decision: "approve",
      });
      assert.deepEqual(
        api.snapshot().works[0].decisions[0].research,
        q.research,
      );
    },
  );
test("owner answering before research completes aborts only the read-only comparison", async (t) => {
  const { calls, wait, reply } = await start(
    t,
    "Codex",
    (o) =>
      new Promise((_, reject) => {
        o.signal.addEventListener("abort", () => reject(Error("cancelled")), {
          once: true,
        });
      }),
  );
  const w = await wait((w) => w.question?.researching && calls.length === 3);
  const text = "保留现状，请先说明测试方法。";
  await reply(w, { text });
  const finished = await wait((w) => w.phase === "accept");
  assert.equal(calls[2].signal.aborted, true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].prompt, text);
  assert.equal(finished.decisions.length, 1);
  assert.equal(finished.question, null);
});
test("research provider failure keeps original question and accepts a custom answer", async (t) => {
  const { wait, calls, reply } = await start(t, "Codex", () => {
    throw Error("offline");
  });
  const w = await wait((w) => w.question?.revision === 2);
  assert.equal(w.question.title, data.issue.question);
  assert.deepEqual(w.question.options, []);
  assert.match(w.question.note, /未成功/);
  await reply(w, { text: "请补充样本" });
  await wait((w) => w.phase === "accept");
  assert.equal(calls[3].prompt, "请补充样本");
});

test("V3.2 comparisons require two feasible routes and preserve the native option boundary", () => {
  const input = structuredClone(data.review);
  input.candidates[1].feasible = false;
  assert.deepEqual(compare(prompt, input, { strict: true }).options, []);
  const original = data.review.candidates.map((c) => ({ label: c.title }));
  const constrained = researchRequest(
    { goal: data.goal },
    {
      title: data.issue.question,
      returnMode: "rpc",
      options: original,
    },
  );
  assert.equal(
    compare(constrained, data.review, { strict: true }).options.length,
    2,
  );
  const forged = structuredClone(data.review);
  forged.candidates[1].title = "未提供的路线";
  assert.deepEqual(compare(constrained, forged, { strict: true }).options, []);
});
