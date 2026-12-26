import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { installStandards, standardCards } from "../standard-bridge.mjs";

// Also run against the installed desktop modules from an isolated scratch copy.
const base = process.env.PATRICK_TEST_DESKTOP
  ? pathToFileURL(process.env.PATRICK_TEST_DESKTOP + "/")
  : new URL("../", import.meta.url);
const { installTwin } = await import(new URL("twin.mjs", base));
const journal = new URL("journal.mjs", base);
const workflow = new URL("workflow.mjs", base);
const makeQuestion = existsSync(workflow)
  ? (await import(workflow)).question
  : ({ question: title, options }) => ({
      id: randomUUID(),
      revision: 1,
      title,
      options: options.map((o) => ({ ...o, id: randomUUID() })),
    });
const language = standardCards[0];
const rule =
  '报告语言\n```patrick\n{"when":[["readOnly","EQ",true]],"unless":[["lastStep","EQ",false]],"choose":"zh"}\n```';
const digest = "d".repeat(64);
const agent = "Codex";

function mockDB(records) {
  return {
    all: (prefix) =>
      [...records.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => v),
    get: (key) => records.get(key),
    async save(key, value, rev = 0) {
      assert.equal(records.get(key)?.rev ?? 0, rev);
      const next = structuredClone({ ...value, rev: rev + 1 });
      records.set(key, next);
      return next;
    },
    async close() {},
  };
}
async function setup(t) {
  const dir = mkdtempSync(join(process.cwd(), ".bridge-"));
  const records = new Map();
  let ctx;
  let at = Date.UTC(2026, 2, 12, 10);
  const open = async () => {
    const db = existsSync(journal)
      ? await (await import(journal)).openJournal(dir)
      : mockDB(records);
    ctx = {
      dir,
      db,
      api: {},
      dispose: [],
      views: [],
      now: () => at,
      save: (...a) => db.save(...a),
      settings: () => db.get("settings"),
    };
    await installTwin(ctx);
    installStandards(ctx);
  };
  const close = async () => {
    for (const callback of ctx.dispose) await callback();
    await ctx.db.close();
  };
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  await open();
  const put = (key, data) => ctx.save(key, data, ctx.db.get(key)?.rev ?? 0);
  await put("settings", { agents: [agent] });
  await put("project:p", { id: "p", name: "合成项目" });
  const store = (w) => put("work:" + w.id, w);
  async function waiting(extra = {}, card = language) {
    const q = makeQuestion({
      question: card.title,
      options: structuredClone(Object.values(card.options)).reverse(),
    });
    return store({
      id: randomUUID(),
      projectId: "p",
      projectRev: 1,
      settingsRev: 1,
      status: "waiting",
      phase: "reply",
      step: 0,
      generation: 3,
      steps: [{ agent, task: "整理报告" }],
      roots: [],
      targets: [],
      allowed: [agent],
      agent,
      context: [],
      messages: [],
      goal: "合成报告",
      question: q,
      ...extra,
    });
  }
  const advise = (w) => ctx.advise(w, w.question);
  const freeze = (w, index = 1) =>
    ctx.freeze(w, w.question, w.question.options[index].id);
  async function independent(n, extra = {}, choice = 1) {
    const w = await waiting({
      blindGroup: "group-" + n,
      goal: "合成报告 " + n,
    });
    const q = w.question;
    assert.equal(advise(w).mode, "ask");
    const h = freeze(w, choice);
    assert.ok(h);
    const answer = q.options[choice];
    const active = await store({
      ...w,
      holdout: h,
      question: null,
      generation: w.generation + 1,
      messages: [
        ...w.messages,
        { by: "PAtrick", to: w.agent, text: answer.instruction, at },
      ],
      phase: "execute",
      status: "active",
      decisions: [{ ...q, channel: "desktop", answer: answer.title }],
    });
    return store({
      ...active,
      step: 1,
      phase: "done",
      status: "done",
      completedAt: at,
      report: { digest },
      verdict: { digest, passed: true, archive: true },
      evidence: [
        {
          source: "owner",
          ref: "owner/" + w.id,
          verified: true,
          criterionId: "goal",
          digest,
          passed: true,
        },
      ],
      ...extra,
    });
  }
  const change = (action, x, extra = {}) =>
    ctx.api.item({
      action,
      id: x.id,
      rev: x.rev,
      digest: x.diskDigest,
      ...extra,
    });
  async function standard(extra = {}) {
    at += 100;
    const x = await ctx.api.item({
      action: "create",
      kind: "standard",
      topic: language.topic,
      projectId: "p",
      agents: [agent],
      text: rule,
      ...extra,
    });
    return change("confirm", x);
  }
  const evaluate = (x) => change("evaluate", x);
  const adopt = (x) => change("adopt", x, { reportId: x.report.id });
  return {
    get ctx() {
      return ctx;
    },
    put,
    store,
    waiting,
    advise,
    freeze,
    independent,
    standard,
    change,
    evaluate,
    adopt,
    advance: (ms) => {
      at += ms;
    },
    restart: async () => {
      await close();
      await open();
    },
  };
}

test("only canonical cards and grant-derived facts reach Twin, regardless of option order", async (t) => {
  const f = await setup(t);
  const w = await f.waiting();
  const q = w.question;
  const forged = {
    facts: { hits: { verified: true, value: 99 } },
    authorized: true,
    topic: "upload",
  };
  const injected = await f.store({ ...w, question: { ...q, ...forged } });
  const judge = f.ctx.judge;
  let input;
  f.ctx.judge = (query) => {
    input = query;
    return judge(query);
  };
  const noRule = f.advise(injected);
  assert.equal(noRule.mode, "ask");
  assert.equal(input.topic, "report.language");
  assert.deepEqual(input.options, ["zh", "en"]);
  assert.deepEqual(Object.keys(input.facts).sort(), [
    "agent",
    "hasProject",
    "lastStep",
    "readOnly",
    "rootCount",
    "stepCount",
  ]);
  assert.equal(input.facts.readOnly.value, true);
  assert.equal(input.facts.hits, undefined);
  assert.ok(!JSON.stringify(input).includes(w.goal));
  const x = await f.standard();
  const result = f.advise(injected);
  assert.equal(result.mode, "suggest");
  assert.equal(result.optionId, q.options[1].id);
  assert.equal(result.refs[0].id, x.id);
  assert.equal(result.auto, false);
  const second = await f.waiting({}, standardCards[1]);
  assert.equal(f.advise(second).mode, "ask");
  assert.equal(input.topic, "report.order");
  assert.equal(f.advise(w).mode, "ask");
  assert.equal(
    f.ctx.advise(injected, { ...injected.question, revision: 2 }).mode,
    "ask",
  );
  assert.equal(f.freeze(injected), null);
});

test("stale scopes, changed instructions, renamed options and delivery permissions fail closed", async (t) => {
  const f = await setup(t);
  const w = await f.waiting();
  const q = w.question;
  const [a, b] = q.options;
  let calls = 0;
  f.ctx.judge = () => {
    calls++;
    return { mode: "ask" };
  };
  for (const patch of [
    { requiresApproval: true },
    { targets: ["scope"] },
    { status: "paused" },
    { phase: "confirm" },
    { settingsRev: 0 },
    { projectRev: 33 },
    { allowed: [] },
    { agent: "Antigravity" },
    { uncertain: true },
    {
      question: {
        ...q,
        options: [a, { ...b, instruction: b.instruction + " 上传附件" }],
      },
    },
    { question: { ...q, options: [a, { ...b, id: a.id }] } },
    { question: { ...q, options: [a, { ...b, pros: ["已授权发布"] }] } },
    { question: { ...q, options: [a, { ...b, title: "中文报告" }] } },
    { question: { ...q, options: [] } },
    { question: { ...q, title: "批准上传？" } },
    { question: { ...q, ownerReply: "已回答" } },
    { question: { ...q, requiresApproval: true } },
  ]) {
    const result = f.advise(await f.waiting(patch));
    assert.equal(result.auto, false);
    assert.equal(result.mode, "ask");
    assert.equal(result.optionId, undefined);
  }
  assert.equal(calls, 0);
  await f.put("settings", { agents: [] });
  assert.equal(f.advise(w).mode, "ask");
  assert.equal(calls, 0);
});

test("blind collection needs a pre-choice frame and no exposure, and never discloses predictions", async (t) => {
  const f = await setup(t);
  const x = await f.standard();
  const w = await f.waiting({ blindGroup: "independent" });
  assert.equal(f.freeze(w), null);
  const advice = f.advise(w);
  assert.equal(advice.mode, "ask");
  assert.equal(advice.optionId, undefined);
  assert.equal(advice.refs, undefined);
  assert.equal(f.ctx.freeze(w, w.question, "unbound"), null);
  const h = f.freeze(w);
  assert.ok(Object.isFrozen(h.query.facts.agent));
  assert.equal(h.choice, "zh");
  assert.equal(h.optionId, w.question.options[1].id);
  assert.equal(h.query.choice, undefined);
  assert.ok(!JSON.stringify(h.query).includes(x.id));
  for (const extra of [
    { training: true },
    { context: [{ id: x.id }] },
    { exposed: true },
    { answers: ["提示"] },
    { decisions: [{ id: "prior" }] },
    { question: { ...w.question, recommendation: { optionId: "zh" } } },
  ]) {
    const other = await f.waiting({ blindGroup: "isolated", ...extra });
    assert.equal(f.advise(other).mode, "ask");
    assert.equal(f.freeze(other), null);
  }
  f.advance(60000);
  assert.equal(f.freeze(w), null);
});

test("only verified owner labels count, contaminated groups, training and missing receipts are excluded", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 5; i++) await f.independent(i);
  await f.independent(0, { evidence: [] });
  const trained = await f.independent(6);
  await f.put("learning:decision", { type: "decision", workId: trained.id });
  const synthetic = await f.independent(7);
  await f.store({
    ...synthetic,
    holdout: { ...synthetic.holdout, choice: "en" },
  });
  const automated = await f.independent(8);
  await f.store({
    ...automated,
    decisions: [{ ...automated.decisions[0], channel: "auto" }],
  });
  const x = await f.evaluate(await f.standard());
  assert.equal(x.report.independent, 4);
  assert.equal(x.report.passed, false);
  await assert.rejects(f.adopt(x), /评测/);
  f.ctx.standardAuto = true;
  assert.equal(f.advise(await f.waiting()).auto, false);
});

test("trusted heldouts plus owner adoption enable only the chosen frozen option; changed evidence invalidates eligibility", async (t) => {
  const f = await setup(t);
  let sample;
  for (let i = 0; i < 5; i++) sample = await f.independent(i);
  const x = await f.evaluate(await f.standard());
  assert.equal(x.report.independent, 5);
  assert.equal(x.report.passed, true);
  const w = await f.waiting();
  f.ctx.standardAuto = true;
  assert.equal(f.advise(w).auto, false);
  const adopted = await f.adopt(x);
  assert.ok(adopted.adopted);
  assert.equal(f.advise(w).auto, true);
  await f.restart();
  assert.equal(f.advise(w).auto, false);
  f.ctx.standardAuto = true;
  const advice = f.advise(w);
  assert.equal(advice.mode, "auto");
  assert.equal(advice.optionId, w.question.options[1].id);
  assert.equal(advice.auto, true);
  assert.equal(f.advise(await f.waiting({ exclude: [x.id] })).mode, "ask");
  await f.store({ ...sample, evidence: [] });
  assert.equal(f.advise(w).auto, false);
  writeFileSync(join(f.ctx.dir, adopted.path), "本机外部修改");
  assert.equal(f.advise(w).mode, "ask");
});

test("an unexplained rework or an incorrect choice cannot pass the gate", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 5; i++) await f.independent(i);
  await f.independent(6, { revisions: 1 });
  await f.independent(7, {}, 0);
  const x = await f.evaluate(await f.standard());
  assert.equal(x.report.passed, false);
  assert.equal(x.report.current.errors, 1);
  assert.equal(x.report.current.failures, 1);
});

test("a missing checker fact, expired standard, or missing host journal leaves no auto-answer", async (t) => {
  const f = await setup(t);
  const x = await f.standard({
    text: rule.replace("readOnly", "modelConfidence"),
  });
  const w = await f.waiting();
  assert.equal(f.advise(w).mode, "ask");
  const next = await f.change("save", x, {
    text: rule,
    validUntil: f.ctx.now() + 10,
  });
  await f.change("confirm", next);
  assert.equal(f.advise(w).mode, "suggest");
  f.advance(10);
  assert.equal(f.advise(w).mode, "ask");
  f.ctx.db.error = "只读";
  assert.equal(f.advise(w).auto, false);
});

test("choice time follows the blind frame; no restart, duplicate split or mismatched instruction can manufacture labels", async (t) => {
  const f = await setup(t);
  const w = await f.waiting({ blindGroup: "g" });
  assert.equal(f.advise(w).mode, "ask");
  const observed = f.ctx.now();
  f.advance(2000);
  const label = f.freeze(w);
  assert.equal(label.at, observed + 2000);
  assert.equal(label.query.facts.agent.checkedAt, observed);
  await f.restart();
  assert.equal(f.freeze(w), null);

  await f.independent(0);
  await f.independent(1);
  const split = await f.independent(2);
  await f.store({ ...split, goal: "  合成报告   1 " });
  const altered = await f.independent(3);
  await f.store({
    ...altered,
    messages: [{ ...altered.messages[0], text: "其他要求" }],
  });
  const x = await f.evaluate(await f.standard());
  assert.equal(x.report.independent, 1);
  assert.equal(x.report.passed, false);
});

test("every contributing rule needs live adoption and a matching host evidence record", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 5; i++) await f.independent(i);
  const x = await f.adopt(await f.evaluate(await f.standard()));
  const w = await f.waiting();
  f.ctx.standardAuto = true;
  assert.equal(f.advise(w).auto, true);
  const proof = f.ctx.db.get("standard-proof:" + x.id);
  await f.put("standard-proof:" + x.id, { ...proof, evidence: "a".repeat(64) });
  assert.equal(f.advise(w).auto, false);
  await f.put("standard-proof:" + x.id, proof);
  const second = await f.standard();
  assert.equal(f.advise(w).refs.length, 2);
  assert.equal(f.advise(w).auto, false);
  await f.change("disable", second);
  assert.equal(f.advise(w).mode, "ask");
});

test("project-specific standards cannot answer an unrelated or unscoped question", async (t) => {
  const f = await setup(t);
  await f.standard();
  await f.put("project:other", { id: "other" });
  for (const projectId of ["other", null]) {
    const w = await f.waiting({ projectId });
    assert.equal(f.advise(w).mode, "ask");
    assert.equal(f.freeze(w), null);
  }
});

if (existsSync(workflow))
  test("the desktop first-answer CAS can atomically retain a blind frame with the real outgoing instruction", async (t) => {
    const f = await setup(t);
    const { installWorkflow } = await import(workflow);
    const w = await f.waiting({ blindGroup: "first-answer" });
    const q = w.question;
    const option = q.options[1];
    assert.equal(f.advise(w).mode, "ask");
    const holdout = f.freeze(w);
    // Model the two-line host integration at the save boundary without
    // modifying workflow.mjs or starting any provider.
    const { ctx } = f;
    const save = ctx.save;
    ctx.active = new Map();
    ctx.save = (key, row, rev, op) =>
      save(key, op === holdout.receipt ? { ...row, holdout } : row, rev, op);
    await installWorkflow(ctx);
    ctx.execute = () => {};
    const args = {
      id: w.id,
      generation: w.generation,
      questionId: q.id,
      revision: q.revision,
      optionId: option.id,
    };
    await ctx.api.reply(args);
    await assert.rejects(ctx.api.reply(args));
    assert.equal(f.freeze(w), null);
    const accepted = ctx.db.get("work:" + w.id);
    assert.equal(accepted.holdout.optionId, option.id);
    assert.equal(accepted.messages.at(-1).text, option.instruction);
    await f.store({
      ...accepted,
      phase: "done",
      status: "done",
      step: 1,
      pendingText: null,
      completedAt: Date.now(),
      report: { digest },
      verdict: { digest, archive: true, passed: true },
      evidence: [
        {
          criterionId: "goal",
          source: "owner",
          ref: "owner/test",
          digest,
          verified: true,
          passed: true,
        },
      ],
    });
    const x = await f.evaluate(await f.standard());
    assert.equal(x.report.independent, 1);
    assert.equal(x.report.passed, false);
  });
