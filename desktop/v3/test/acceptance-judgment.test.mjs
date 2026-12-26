import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { setup } from "./fixtures/standard-session.mjs";
import data from "./fixtures/report-judgment.json" with { type: "json" };

// Confirm an active standard in a temporary journal. Evaluation and adoption
// are exercised independently of the automatic reply path.
// No test switch is exposed to the packaged app, renderer or Agent.
async function start(
  t,
  agent,
  input,
  { mode, samples = 0, adopt = false, goal = data.goal, compete } = {},
) {
  const f = await setup(t, agent);
  for (let i = 0; i < samples; i++) await f.independent(i);
  let rule = await f.standard();
  if (samples) {
    rule = await f.evaluate(rule);
    assert.equal(rule.report.independent, samples);
    assert.equal(rule.report.passed, samples >= 5);
    if (adopt) rule = await f.adopt(rule);
  } else assert.equal(rule.report, null);
  assert.equal(rule.status, "active");
  assert.equal(rule.adopted, adopt);
  const dir = f.ctx.dir;
  await f.close();
  const id = "acceptance",
    d = { id, manual: agent },
    calls = [];
  let race, app;
  const work = () => app.api.snapshot().works.find((w) => w.id === id);
  app = await runtime({
    dir,
    changed() {
      if (!app || !compete || race || work()?.phase !== "reply") return;
      const { question: q, generation } = work();
      race = app.api.reply({
        id,
        generation,
        questionId: q.id,
        revision: q.revision,
        text: compete,
      });
    },
    providers: {
      [agent]: {
        probe: async () => ({ available: true, models: [] }),
        run: async (o) => {
          calls.push(o);
          const output = [
            { steps: [{ agent, task: data.step }] },
            input,
            data.final,
          ][calls.length - 1];
          if (!output) throw Error("unexpected provider invocation");
          return { text: JSON.stringify(output), model: "synthetic" };
        },
      },
    },
  });
  // Each test closes this runtime before the fixture removes its directory.
  const { api } = app;
  const wait = async (phase) => {
    for (let i = 0; i < 400; i++) {
      const w = work();
      if (w?.phase === phase && w.status === "waiting") return w;
      if (w?.status === "paused") assert.fail(w.warning);
      await sleep(10);
    }
    assert.fail(
      "Timeout waiting for " +
        phase +
        " at " +
        work()?.phase +
        " / " +
        work()?.advice?.reason,
    );
  };
  try {
    assert.equal(api.snapshot().settings.judgmentMode, "auto");
    if (mode)
      await api.preferences({ ...api.snapshot().settings, judgmentMode: mode });
    await api.probe();
    await api.draft({ id, text: goal, projectId: "p" });
    const preview = await api.preview(d);
    await api.submit({ ...d, digest: preview.digest });
    const plan = await wait("confirm");
    await api.confirm({ id, rev: plan.rev });
    return { app, api, wait, calls, rule, checkRace: () => race };
  } catch (e) {
    await app.close();
    throw e;
  }
}

for (const agent of ["Codex", "Antigravity"]) {
  for (const kind of ["question", "titleOnly", "draft"])
    test(
      agent +
        " / " +
        kind +
        " / active unevaluated standard answers once, preserves the checkpoint and requires acceptance",
      async (t) => {
        const { app, api, wait, calls, rule } = await start(
          t,
          agent,
          kind === "titleOnly"
            ? { status: "needs_input", question: data.question.question }
            : data[kind],
        );
        try {
          const w = await wait("accept");
          assert.equal(calls.length, 3);
          assert.equal(calls[2].prompt, data.answer);
          assert.equal(calls[2].write, false);
          assert.equal(calls[2].checkpoint.question, data.question.question);
          if (kind === "draft")
            assert.ok(calls[2].checkpoint.task.includes(data.draft.result));
          assert.equal(w.decisions.length, 1);
          const d = w.decisions[0];
          assert.equal(d.channel, "auto");
          assert.equal(d.answer, "中文");
          assert.equal(d.standards[0].id, rule.id);
          assert.equal(d.standards[0].version, rule.version);
          assert.ok(d.reason);
          assert.equal(w.results[0].text, data.final.result);
          assert.equal(
            w.messages.filter(
              (m) =>
                m.by === "PAtrick" && m.to === agent && m.text === data.answer,
            ).length,
            1,
          );
          assert.equal(w.holdout, undefined);
          assert.equal(
            api
              .snapshot()
              .jobs.some((j) => j.workId === w.id && j.type === "decision"),
            false,
          );
          assert.equal(w.status, "waiting");
          await assert.rejects(
            api.reply({
              id: w.id,
              generation: w.generation - 1,
              questionId: d.id,
              revision: d.revision,
              text: "late",
            }),
          );
          await api.accept({
            id: w.id,
            rev: w.rev,
            digest: w.report.digest,
            decision: "approve",
          });
          assert.equal(
            api.snapshot().works.find((x) => x.id === w.id).verdict.passed,
            true,
          );
          assert.equal(calls.length, 3);
        } finally {
          await app.close();
        }
      },
    );
}
for (const [label, options] of [
  ["formatting question in a publishing task", { goal: "整理报告并发布" }],
  ["failed optional evaluation", { samples: 4 }],
  ["passed but not adopted", { samples: 5 }],
  ["optional adoption", { samples: 5, adopt: true }],
])
  test("fixed card still answers after " + label, async (t) => {
    const { app, wait, calls, rule } = await start(
      t,
      "Codex",
      data.question,
      options,
    );
    try {
      const w = await wait("accept");
      assert.equal(calls.length, 3);
      assert.equal(calls[2].prompt, data.answer);
      assert.equal(w.decisions.length, 1);
      assert.equal(w.decisions[0].channel, "auto");
      assert.equal(w.decisions[0].standards[0].rev, rule.rev);
      assert.equal(w.verdict, undefined);
    } finally {
      await app.close();
    }
  });

for (const [label, input, options, mode] of [
  [
    "owner opted for suggestions",
    data.question,
    { mode: "suggest" },
    "suggest",
  ],
  ["draft mismatch after opt-out", data.draft, { mode: "suggest" }, "suggest"],
  ["exposed recommendation", { ...data.question, exposed: true }, {}, "ask"],
  [
    "publication approval stays manual",
    { ...data.question, kind: "approval" },
    { goal: "整理报告并发布" },
    "ask",
  ],
  [
    "current explicit instruction overrides standard",
    data.question,
    { goal: "改为英文报告" },
    "ask",
  ],
  [
    "approval required",
    { ...data.question, requiresApproval: true },
    {},
    "ask",
  ],
  [
    "altered instruction",
    {
      ...data.question,
      options: data.question.options.map((o) => ({
        ...o,
        instruction: "外发",
      })),
    },
    {},
    "ask",
  ],
])
  test("fail closed / " + label, async (t) => {
    const { app, api, wait, calls } = await start(t, "Codex", input, options);
    try {
      const w = await wait("reply");
      assert.equal(w.advice.mode, mode);
      assert.equal(w.advice.auto, false);
      await assert.rejects(
        api.reply({
          id: w.id,
          generation: w.generation,
          questionId: w.question.id,
          revision: 1,
          channel: "auto",
          text: "spoof",
        }),
      );
      assert.equal(calls.length, 2);
    } finally {
      await app.close();
    }
  });
test("an owner reply during verification wins exactly once", async (t) => {
  const compete = "本次请用英文";
  const { app, wait, calls, checkRace } = await start(
    t,
    "Codex",
    data.question,
    { compete },
  );
  try {
    const w = await wait("accept");
    await checkRace();
    assert.equal(calls.length, 3);
    assert.equal(calls[2].prompt, compete);
    assert.deepEqual(
      w.decisions.map((d) => d.channel),
      ["desktop"],
    );
  } finally {
    await app.close();
  }
});

for (const flag of [
  { kind: "approval" },
  { authorized: false },
  { requiresApproval: true },
]) {
  test("draft correction never bypasses " + Object.keys(flag)[0], async (t) => {
    const { app, wait, calls } = await start(t, "Codex", {
      ...data.draft,
      ...flag,
    });
    try {
      const w = await wait("accept");
      assert.equal(calls.length, 2);
      assert.equal(w.decisions?.length ?? 0, 0);
      assert.equal(w.verdict, undefined);
      assert.equal(w.results[0].text, data.draft.result);
    } finally {
      await app.close();
    }
  });
}
