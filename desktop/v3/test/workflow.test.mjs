import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtime } from "../runtime.mjs";
import { question } from "../workflow.mjs";
import { setTimeout as sleep } from "node:timers/promises";
const pair = ["Codex", "Antigravity"];
test("incomplete comparisons cannot be sent", () =>
  assert.deepEqual(
    question({ question: "Q", options: [{ title: "A" }, {}] }).options,
    [],
  ));
test("plan, confirm, raw answer race, no duplicate work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "patrick-flow-")),
    calls = [];
  const fake = {
    probe: async () => ({ available: true, windows: [[300, 90]], models: [] }),
    run: async (o) => {
      calls.push(o);
      const output = [
        { steps: [{ agent: pair[1], task: "check" }] },
        {
          status: "needs_input",
          question: "Q",
          kind: "fact",
          options: ["A", "B"].map((title) => ({
            title,
            pros: ["p"],
            cons: ["c"],
            instruction: "choose " + title,
          })),
        },
        { status: "completed", result: "done" },
      ][calls.length - 1];
      return { text: JSON.stringify(output), output };
    },
  };
  const app = await runtime({
    dir,
    changed() {},
    providers: { Codex: fake, Antigravity: fake },
  });
  const api = app.api;
  const wait = async (predicate) => {
    for (let i = 0; i < 150; i++) {
      const w = api.snapshot().works[0];
      if (predicate(w)) return w;
      await sleep(10);
    }
    throw Error("work timeout");
  };
  try {
    await api.preferences({
      ...api.snapshot().settings,
      agents: pair,
      policy: "Assign",
    });
    await api.probe();
    const id = "case",
      d = { id, manual: "auto" };
    await api.draft({ id, text: "do this" });
    const first = await api.preview(d);
    assert.equal(first.agent, "Codex");
    await api.submit({ ...d, digest: first.digest });
    const p = await wait((w) => w.phase === "confirm");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].write, false);
    await api.confirm({ id, rev: p.rev });
    await assert.rejects(api.confirm({ id, rev: p.rev }));
    const q = await wait((w) => w.phase === "reply");
    assert.equal(q.agent, "Antigravity");
    const text = "  原样\n回答  ",
      args = {
        id,
        questionId: q.question.id,
        revision: 1,
        generation: q.generation,
        text,
      };
    const race = await Promise.allSettled([
      api.reply(args),
      api.reply({ ...args, channel: "feishu" }),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    await wait((w) => w.results?.length === 1);
    assert.equal(calls[2].prompt, text);
    assert.equal(api.snapshot().works[0].decisions.length, 1);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true });
  }
});

test("live text is temporary, revoking an Agent interrupts planning and drops late deltas", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p3-revoke-"));
  let emit,
    stopped = false;
  const fake = {
    probe: async () => ({ available: true }),
    run: async ({ signal, onText }) =>
      new Promise((_, reject) => {
        emit = onText;
        emit("one");
        emit(" two");
        signal.addEventListener(
          "abort",
          () => {
            stopped = true;
            reject(Error("revoked"));
          },
          { once: true },
        );
      }),
  };
  const app = await runtime({ dir, changed() {}, providers: { Codex: fake } });
  const { api } = app;
  try {
    const s = await api.preferences({
      ...api.snapshot().settings,
      agents: ["Codex"],
    });
    await api.probe();
    const id = "interrupted",
      d = { id, manual: "Codex" };
    await api.draft({ id, text: "preview" });
    const first = await api.preview(d);
    await api.submit({ ...d, digest: first.digest });
    for (let i = 0; i < 100 && !emit; i++) await sleep(10);
    assert.equal(api.snapshot().streaming[id]?.text, "one two");
    assert.equal(api.snapshot().works[0].messages.length, 1);
    await api.preferences({ ...s, agents: [] });
    assert.ok(stopped);
    emit("late");
    assert.equal(api.snapshot().streaming[id], undefined);
    let paused;
    for (let i = 0; i < 100; i++) {
      paused = api.snapshot().works[0];
      if (paused.status === "paused" && paused.uncertain) break;
      await sleep(10);
    }
    assert.equal(paused.uncertain, true);
    await assert.rejects(api.control({ id, action: "resume" }), /状态未知/);
    await assert.rejects(
      api.control({ id, action: "redraft", rev: paused.rev - 1 }),
      /核对现场/,
    );
    await api.control({ id, action: "redraft", rev: paused.rev });
    const restored = api.snapshot().works[0];
    assert.equal(restored.status, "draft");
    assert.equal(restored.goal, "preview");
    assert.equal(restored.generation, paused.generation + 1);
    assert.equal(restored.agent, undefined);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
