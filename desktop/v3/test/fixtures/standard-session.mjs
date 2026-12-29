import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { installStandards, standardCards } from "../../standard-bridge.mjs";

// Also run against the installed desktop modules from an isolated scratch copy.
const base = process.env.PATRICK_TEST_DESKTOP
  ? pathToFileURL(process.env.PATRICK_TEST_DESKTOP + "/")
  : new URL("../../", import.meta.url);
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
async function setup(t, agent = "Codex") {
  const dir = mkdtempSync(join(tmpdir(), "p3-bridge-"));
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
      // New V3.2 compatibility cards follow runtime.mjs. Unscoped V3.1
      // recipients are independently exercised by cognitive-upgrade.test.
      legacyCompatibility: true,
      now: () => at,
      save: (...a) => db.save(...a),
      settings: () => db.get("settings"),
    };
    await installTwin(ctx);
    installStandards(ctx);
  };
  const close = async () => {
    if (!ctx) return;
    for (const callback of ctx.dispose) await callback();
    await ctx.db.close();
    ctx = null;
  };
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  await open();
  const put = (key, data) => ctx.save(key, data, ctx.db.get(key)?.rev ?? 0);
  await put("settings", {
    judgmentMode: "auto",
    agents: [agent],
    memory: 2048,
    capacity: 1024,
    policy: "",
    language: "zh",
    onboarded: true,
  });
  await put("project:p", { id: "p", name: "合成项目", roots: [], ids: {} });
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
    close,
    advance: (ms) => {
      at += ms;
    },
    restart: async () => {
      await close();
      await open();
    },
  };
}

export { setup, rule, digest, workflow, standardCards };
