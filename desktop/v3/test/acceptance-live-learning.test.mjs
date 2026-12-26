import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Codex from "../codex.mjs";
import { runtime } from "../runtime.mjs";
import { isolatedProfile } from "./fixtures/live-learning-env.mjs";
import {
  agentPlan,
  agentResult,
  choice,
  fact,
  followup,
  once,
  order,
  preference,
  quoted,
  replies,
  respond,
  rule,
  sensitive,
  standard,
} from "./fixtures/live-learning.mjs";

const history = (j, action) => ({
  id: j.id,
  rev: j.rev,
  candidateId: j.candidates[0]?.id,
  action,
});
const edit = (x, action) => ({
  id: x.id,
  rev: x.rev,
  digest: x.diskDigest,
  action,
});
const request = (w) => ({
  id: w.id,
  generation: w.generation,
  questionId: w.question.id,
  revision: w.question.revision,
});

async function start(t) {
  const profile = await isolatedProfile();
  const previous = new Map(
    Object.keys(profile.env).map((k) => [k, process.env[k]]),
  );
  let app;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await profile.clean();
    }
  });
  Object.assign(process.env, profile.env);
  // The shipped adapter requires macOS seatbelt. Other hosts use the exact
  // same synthetic turn function behind the runtime provider interface.
  const synthetic = {
    probe: async () => ({ available: true, model: "synthetic" }),
    run: async ({ prompt, checkpoint }) => ({
      text: JSON.stringify(respond(prompt, checkpoint)),
      model: "synthetic",
    }),
  };
  const calls = [];
  const provider = process.platform === "darwin" ? Codex : synthetic;
  async function boot() {
    await app?.close();
    app = await runtime({
      dir: profile.data,
      historyHome: profile.env.HOME,
      caps: { secure: false },
      changed() {},
      pick: async () => [profile.project],
      providers: {
        Codex: {
          probe: provider.probe,
          async run(options) {
            assert.equal(options.write, false);
            calls.push(options.prompt);
            return provider.run(options);
          },
        },
        Antigravity: synthetic,
      },
    });
    const { api } = app;
    const { settings, error } = api.snapshot();
    assert.ok(!error, error);
    if (!settings.onboarded)
      await api.preferences({ ...settings, agents: ["Codex", "Antigravity"] });
    const { Codex: status } = await api.probe();
    assert.equal(status.available, true, status.reason);
    assert.equal(status.model, "synthetic");
    return api;
  }
  const api = await boot();
  const projectId = (
    await api.project({ name: "星桥", roots: await api.pick() })
  ).id;
  const snapshot = () => app.api.snapshot();
  const work = (id) => snapshot().works.find((w) => w.id === id);
  const jobs = (id) => snapshot().jobs.filter((j) => j.workId === id);
  async function waiting(id, phase) {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      const w = work(id);
      assert.notEqual(w.status, "paused", w.warning);
      if (w.status === "waiting" && w.phase === phase && !snapshot().learning)
        return w;
      await delay(10);
    }
    assert.fail(id + " did not reach " + phase + " from " + work(id).phase);
  }
  async function preview(id, text, project = projectId) {
    await app.api.draft({ id, text, projectId: project });
    return app.api.preview({ id, manual: "Codex" });
  }
  async function begin(id, text, phase, project = projectId) {
    const v = await preview(id, text, project);
    await app.api.submit({ id, manual: "Codex", digest: v.digest });
    const plan = await waiting(id, "confirm");
    assert.equal(calls.at(-1), v.text);
    await app.api.confirm({ id, rev: plan.rev });
    return waiting(id, phase);
  }
  async function approve(w) {
    const data = {
      id: w.id,
      rev: w.rev,
      digest: w.report.digest,
      decision: "approve",
    };
    await app.api.accept(data);
    await assert.rejects(app.api.accept(data), /失效/);
    const done = work(w.id);
    assert.equal(done.status, "done");
    assert.equal(done.verdict.archive, true);
    assert.equal(done.verdict.digest, w.report.digest);
    assert.ok(
      done.evidence.some(
        (e) =>
          e.source === "owner" &&
          e.verified &&
          e.passed &&
          e.criterionId === "goal" &&
          e.digest === w.report.digest &&
          e.ref === "owner/" + w.id + "/" + w.rev,
      ),
    );
  }
  return {
    api,
    boot,
    projectId,
    calls,
    work,
    jobs,
    waiting,
    preview,
    begin,
    approve,
    snapshot,
  };
}

async function conversation(f) {
  const id = "brief";
  const draft = await f.preview(id, preference);
  assert.deepEqual(draft.context, []);
  assert.deepEqual(f.snapshot().jobs, []);
  assert.deepEqual(f.calls, []);
  let w = await f.begin(id, preference, "reply");
  assert.deepEqual(
    f.jobs(id).flatMap((j) => j.candidates.map((c) => c.text)),
    [preference],
  );
  assert.ok(
    w.messages.some((m) => m.by === "Codex" && m.text.includes(agentPlan)),
  );
  for (const [i, [question, text]] of replies.entries()) {
    assert.equal(w.question.title, question);
    const args = { ...request(w), text };
    await f.api.reply(args);
    await assert.rejects(
      f.api.reply({ ...args, text: "以后只写标题。" }),
      /已关闭/,
    );
    w = await f.waiting(id, i + 1 === replies.length ? "accept" : "reply");
    assert.equal(f.calls.at(-1), text);
  }
  assert.equal(w.results[0].text, agentResult);
  assert.equal(f.calls.length, 2 + replies.length);
  assert.deepEqual(
    w.messages.filter((m) => m.by === "你").map((m) => m.text),
    replies.map(([, text]) => text),
  );
  return w;
}

test("submitted goal and successive owner replies yield exact, distinct local proposals only", async (t) => {
  const f = await start(t);
  const w = await conversation(f);
  const expected = [
    [preference, "memory"],
    [fact, "memory"],
    [standard, "standard"],
  ].sort();
  const proposals = () =>
    f
      .jobs(w.id)
      .flatMap((j) => j.candidates.map((c) => [c.text, c.kind]))
      .sort();
  assert.deepEqual(proposals(), expected);
  for (const j of f.jobs(w.id)) {
    assert.equal(j.source, "PAtrick");
    assert.equal(j.type, "owner");
    assert.equal(j.projectId, f.projectId);
    assert.equal(j.candidates[0].threadId, w.id);
    assert.equal(j.semantic, 0);
  }
  assert.deepEqual(f.snapshot().items, []);
  await f.approve(w);
  await f.boot();
  const receipts = f.jobs(w.id).filter((j) => j.type === "receipt");
  assert.equal(receipts.length, 1);
  const receipt = receipts[0].candidates[0];
  assert.ok(receipt.text.includes(w.report.digest.slice(0, 8)));
  assert.ok(
    !receipt.text.includes(preference) && !receipt.text.includes(agentResult),
  );
  assert.deepEqual(proposals(), [...expected, [receipt.text, "memory"]].sort());
  assert.deepEqual((await f.preview("later", followup)).context, []);
});

test("one-off, private and quoted goals stay out of learning even after acceptance and restart", async (t) => {
  const f = await start(t);
  for (const [i, text] of [once, sensitive, quoted].entries()) {
    const w = await f.begin("skip-" + i, text, "accept", null);
    assert.deepEqual(f.jobs(w.id), []);
    await f.approve(w);
  }
  await f.boot();
  const s = f.snapshot();
  assert.deepEqual(s.jobs, []);
  assert.deepEqual(s.items, []);
  assert.deepEqual(await readdir(join(s.dir, "learning-previews")), []);
});

test("review, sharing, project boundaries, exclusion, suggestion and withdrawal govern later work", async (t) => {
  const f = await start(t);
  const w = await conversation(f);
  const active = [];
  for (const [text, topic] of [
    [fact, "交付复核"],
    [standard, "report.order"],
  ]) {
    const j = f.jobs(w.id).find((j) => j.candidates[0]?.text === text);
    await f.api.history(history(j, "accept"));
    await assert.rejects(f.api.history(history(j, "accept")), /变化/);
    const x = f.snapshot().items.find((x) => x.id === j.candidates[0].id);
    assert.equal(x.status, "candidate");
    assert.equal(x.text, text);
    assert.equal(x.workId, w.id);
    assert.equal(x.projectId, f.projectId);
    assert.deepEqual(x.agents, []);
    assert.equal(x.global, false);
    assert.deepEqual(
      (await f.preview("later", followup)).context.map((c) => c.id),
      active.map((a) => a.id),
    );
    // Only an explicit owner edit supplies executable conditions and sharing.
    const saved = await f.api.item({
      ...edit(x, "save"),
      text: text === standard ? rule : text,
      topic,
      agents: ["Codex"],
    });
    const confirmed = await f.api.item(edit(saved, "confirm"));
    assert.equal(confirmed.adopted, false);
    active.push(confirmed);
  }
  assert.deepEqual((await f.preview("solo", followup, null)).context, []);
  assert.deepEqual(
    (await f.api.preview({ id: "later", manual: "Antigravity" })).context,
    [],
  );
  const [memory, criterion] = active;
  const trimmed = await f.api.preview({
    id: "later",
    manual: "Codex",
    exclude: [criterion.id],
  });
  assert.deepEqual(
    trimmed.context.map((c) => c.text),
    [fact],
  );
  // An accepted source still needs an active rule and a recipient grant.
  // With both in place, auto mode can answer before optional evaluation.
  const answered = await f.begin("auto", followup, "accept");
  assert.equal(answered.decisions[0].channel, "auto");
  assert.equal(answered.decisions[0].answer, choice);
  assert.equal(answered.decisions[0].standards[0].id, criterion.id);
  await f.approve(answered);
  await f.api.preferences({
    ...f.snapshot().settings,
    judgmentMode: "suggest",
  });
  const q = await f.begin("later", followup, "reply");
  const sent = JSON.parse(f.calls.at(-2));
  assert.deepEqual(sent.context, q.context);
  assert.deepEqual(sent.context.map((c) => c.text).sort(), [rule, fact].sort());
  assert.equal(q.advice.mode, "suggest");
  assert.equal(q.advice.auto, false);
  assert.equal(
    q.advice.optionId,
    q.question.options.find((o) => o.title === choice).id,
  );
  assert.deepEqual(
    q.advice.refs.map((r) => r.id),
    [criterion.id],
  );
  assert.equal(q.decisions, undefined);
  for (const x of [memory, criterion]) {
    const j = f.jobs(w.id).find((j) => j.affected.includes(x.id));
    await f.api.history(history(j, "revoke"));
  }
  assert.equal(f.work(q.id).advice.mode, "ask");
  await f.api.preferences({ ...f.snapshot().settings, judgmentMode: "auto" });
  assert.deepEqual((await f.preview("revoked", followup)).context, []);
  const revoked = await f.begin("revoked", followup, "reply");
  assert.equal(revoked.advice.mode, "ask");
  assert.equal(revoked.advice.auto, false);
  assert.equal(revoked.decisions, undefined);
});

test("two separate project decisions link to owner-verified deliveries without automatic adoption", async (t) => {
  const f = await start(t);
  const other = await f.api.project({
    name: "另一项目",
    roots: await f.api.pick(),
  });
  for (const [id, project] of [
    ["first", f.projectId],
    ["outside", other.id],
    ["second", f.projectId],
  ]) {
    const q = await f.begin(id, id + " 周报排序", "reply", project);
    assert.equal(q.question.title, order);
    assert.equal(q.advice.auto, false);
    const option = q.question.options.find((o) => o.title === choice);
    await f.api.reply({ ...request(q), optionId: option.id });
    const w = await f.waiting(id, "accept");
    assert.equal(f.calls.at(-1), option.instruction);
    assert.equal(w.decisions[0].answer, choice);
    assert.equal(w.decisions[0].id, q.question.id);
    assert.equal(w.holdout, undefined);
    await assert.rejects(
      f.api.accept({ id, rev: w.rev, digest: "invalid", decision: "approve" }),
      /失效/,
    );
    assert.deepEqual(
      f.jobs(id).map((j) => j.type),
      ["decision"],
    );
    const decision = f.jobs(id)[0];
    assert.equal(decision.candidates[0].text, choice);
    if (id !== "second") {
      assert.equal(decision.candidates[0].kind, "case");
      await assert.rejects(f.api.history(history(decision, "accept")), /核对/);
    }
    await f.approve(w);
    const receipts = f.jobs(id).filter((j) => j.type === "receipt");
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].projectId, project);
    assert.ok(
      receipts[0].candidates[0].text.includes(w.report.digest.slice(0, 8)),
    );
  }
  const api = await f.boot();
  const j = f.jobs("second").find((j) => j.type === "decision");
  const [candidate] = j.candidates;
  assert.equal(candidate.kind, "standard");
  assert.equal(candidate.caseCount, 2);
  assert.deepEqual(f.snapshot().items, []);
  await api.history(history(j, "accept"));
  const [item] = f.snapshot().items;
  assert.equal(item.kind, "standard");
  assert.equal(item.status, "candidate");
  assert.equal(item.adopted, false);
  assert.deepEqual(item.agents, []);
  await assert.rejects(api.item(edit(item, "adopt")), /评测/);
  assert.deepEqual((await f.preview("new", followup)).context, []);
  assert.deepEqual(item.cases, ["first", "second"]);
  const withdraw = (id) =>
    api.history(
      history(
        f.jobs(id).find((j) => j.type === "decision"),
        "revoke",
      ),
    );
  await withdraw("outside");
  assert.equal(f.snapshot().items[0].problem, "");
  await withdraw("first");
  assert.match(f.snapshot().items[0].problem, /撤销/);
});

test("matching statements from separate works share one item and keep independent sources", async (t) => {
  const f = await start(t);
  for (const id of ["original", "repeat", "excluded"]) {
    await f.begin(id, fact, "accept");
    const [job] = f.jobs(id);
    assert.equal(job.candidates[0].text, fact);
    await f.api.history(history(job, id === "excluded" ? "exclude" : "accept"));
  }
  const api = await f.boot();
  const { items } = f.snapshot();
  assert.equal(items.length, 1);
  assert.equal(items[0].text, fact);
  assert.equal(f.jobs("excluded")[0].excluded, 1);
  const saved = await api.item({
    ...edit(items[0], "save"),
    text: fact,
    topic: "交付复核",
    agents: ["Codex"],
  });
  await api.item(edit(saved, "confirm"));
  await api.history(history(f.jobs("original")[0], "revoke"));
  const v = await f.preview("next", followup);
  assert.deepEqual(
    v.context.map((c) => c.text),
    [fact],
  );
  await api.history(history(f.jobs("repeat")[0], "revoke"));
  await assert.rejects(
    api.submit({ id: "next", manual: "Codex", digest: v.digest }),
    /重新预览/,
  );
  assert.deepEqual(
    (await api.preview({ id: "next", manual: "Codex" })).context,
    [],
  );
});

test("a temporary option and a non-owner reply never become learning sources", async (t) => {
  const f = await start(t);
  const option = await f.begin(
    "temporary",
    "核对周报排序的临时选项。",
    "reply",
  );
  assert.equal(option.question.options[0].title, once);
  await f.api.reply({
    ...request(option),
    optionId: option.question.options[0].id,
  });
  await f.waiting(option.id, "accept");
  const q = await f.begin("channel", preference, "reply");
  await assert.rejects(
    f.api.reply({ ...request(q), text: fact, channel: "agent" }),
    /来源无效/,
  );
  await f.waiting(q.id, "reply");
  await f.boot();
  assert.deepEqual(f.jobs(option.id), []);
  assert.deepEqual(
    f.jobs(q.id).flatMap((j) => j.candidates.map((c) => c.text)),
    [preference],
  );
});
