import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./fixtures/standard-session.mjs";
import { installProjects } from "../projects.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import {
  createIndex,
  policyCandidates,
  resolvePolicy,
} from "../cognitive-index.mjs";
import { cognitivePolicy } from "../judgment.mjs";

const offer = "有样张需要我复核的，可以直接让我看看。";
const duty = "以后交样都要标版号。";
const language = "本项目内部周报一律用中文。";
const sorting = "订单列表默认按创建时间排序。";
const report = { goal: "起草内部周报", title: "内部周报使用哪种语言？" };
const orders = {
  goal: "核对订单列表的默认排序",
  title: "订单列表默认按什么排序？",
};

// The scanner, review receipts and project association are real. Both inputs
// and responses come exclusively from this in-process fictional adapter.
async function learned(t, linked, rule = duty) {
  const { ctx } = await setup(t);
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "v3313-disjoint-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const texts = [language, sorting, offer + rule];
  const at = ctx.now() - 1000;
  ctx.historyAdapters = {
    Codex: {
      list: async () => ({
        sessions: [
          {
            id: "s",
            sourceRev: "v1",
            accountRef: "fiction",
            archived: true,
            at,
            end: texts.length,
          },
        ],
        stamp: "1",
      }),
      readRange: async () => ({
        cwd,
        rows: texts.map((text, index) => ({
          actor: "user",
          origin: "owner",
          itemId: "m" + index,
          index,
          at: at + index,
          text,
        })),
      }),
    },
  };
  let calls = 0;
  ctx.analyzeLearning = async (req) => {
    const sessionId = "fiction-" + ++calls;
    const wire = await req.openInput({ ...req, sessionId, isolated: true });
    const data = JSON.parse(wire.split("\n").at(-1));
    const value = data.events
      ? {
          coverage: data.events.map((e) => e.ref),
          unreadableRefs: [],
          candidates: data.events.flatMap(({ ref, units }) => {
            const keys = Object.keys(units);
            const select = (first, last) => ({
              first,
              last,
              answerRef: ref,
              kind: "projectRule",
              scope: "project",
              duration: "long",
              stance: "affirm",
              recommendationSeen: false,
            });
            return keys.length === 1
              ? [select(keys[0], keys[0])]
              : [
                  select(keys[0], keys.at(-2)),
                  select(keys.at(-1), keys.at(-1)),
                ];
          }),
        }
      : {
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          page: data.page,
          operation: "create",
          support: ["c"],
          oppose: [],
          unrelated: data.old.map((x) => x.ref),
          agrees: true,
          complete: true,
          relation: "independent",
          horizon: "ongoing",
          basis: "projectRule",
        };
    return { sessionId, text: JSON.stringify(value) };
  };
  ctx.analyzeLearning.numbered = true;
  ctx.pick = async () => [cwd];
  installProjects(ctx);
  await ctx.cognitive.ready;
  const service = await installEpisodeLearning(ctx);
  await installTranscriptScanner(ctx);
  await service.connectScanner();
  const register = async () => {
    const roots = await ctx.api.pick({ scope: "project:p" });
    await ctx.api.project({ id: "p", name: "合成项目", rev: 1, roots });
    await service.idle();
  };
  if (!linked) await register();
  const processorPlan = {
    agent: "Codex",
    accountRef: "fiction",
    extract: { model: "extract", effort: "low" },
    verify: { model: "verify", effort: "medium" },
  };
  const history = ctx.api.historyRange;
  const preview = await history({
    action: "preview",
    sources: ["Codex"],
    processorPlan,
  });
  const { batchId } = await history({
    action: "confirm",
    snapshotId: preview.snapshotId,
    ...preview.ranges[0],
    processorPlan,
    allowOnline: true,
  });
  for (let i = 0; i < 100 && !service.has(batchId); i++) await delay(5);
  await service.idle();
  if (linked) await register();
  const [job] = ctx.db.all("episodeJob:");
  assert.equal(job.state, "done");
  assert.equal(job.results[2].caseOnly, true);
  assert.equal(!!job.results[3].association, linked);
  const rows = ctx.cognitive.lookup({ projectId: "p" });
  const ref = rows.find((r) => r.trigger === rule);
  assert.equal(ref?.referenceOnly, true);
  assert.equal(rows.length, 3);
  return { ctx, job, ref, rows };
}

// Replay exactly the same versions with and without the extra reference.
function ask(t, { ctx, rows }, { goal, ...question }, db = ctx.db) {
  const index = createIndex({ fts: false });
  t.after(() => index.close());
  for (const row of rows) index.upsert(row);
  const snapshot = (q) =>
    policyCandidates(index, index.get(q), q, ctx.now(), true);
  return cognitivePolicy(
    {
      db,
      settings: ctx.settings,
      cognitive: { policyCandidates: snapshot },
      evaluatePolicyForQuestion: (q) =>
        resolvePolicy(snapshot(q), q, () => true),
    },
    {
      id: "work",
      projectId: "p",
      roots: [],
      targets: [],
      goal,
      messages: [{ by: "你", text: goal }],
    },
    { id: "q", kind: "question", allowText: true, options: [], ...question },
  );
}

for (const linked of [false, true]) {
  test(
    "T26 协作后的独立要求仅作参考，保留原有答案和依据 · " +
      (linked ? "补登记" : "已登记"),
    async (t) => {
      const f = await learned(t, linked);
      const rows = f.rows.filter((x) => !x.referenceOnly);
      for (const [q, source] of [
        [report, language],
        [orders, sorting],
      ]) {
        const before = ask(t, { ...f, rows }, q);
        const after = ask(t, f, q);
        const original = rows.find((x) => x.trigger === source);
        assert.equal(before.status, "apply");
        assert.equal(after.status, "apply");
        assert.equal(after.shared, true);
        assert.equal(after.answer, original.action);
        assert.deepEqual(after.refs, before.refs);
        assert.deepEqual(
          after.refs.map((x) => x.itemId),
          [original.itemId],
        );
        assert.notEqual(
          ask(t, { ...f, rows: f.rows.filter((x) => x !== original) }, q)
            ?.status,
          "apply",
        );
      }
      const same = ask(t, f, {
        goal: "核对交样要求",
        title: duty,
        effect: "local_advice",
        options: [{ id: "a", label: duty }],
      });
      assert.equal(same.status, "conflict");
      assert.equal(same.answer, undefined);
    },
  );
}

test("T26 其他操作同样按原文判断，当前工作涉及该操作时仍冲突", async (t) => {
  const f = await learned(t, false, "今后装箱必须标注批号。");
  for (const q of [report, orders]) {
    assert.equal(ask(t, f, q).status, "apply");
    assert.equal(
      ask(t, f, { ...q, goal: "核对装箱并" + q.goal }).status,
      "conflict",
    );
  }
});

test("T26 业务对象、排序字段或当次要求重合，不能排除参考", async (t) => {
  const f = await learned(t, false);
  for (const [name, field] of [
    ["交样列表", "创建时间"],
    ["样品清单", "价格"],
    ["订单列表", "版号"],
    ["订单列表", "产品版本号"],
    ["列表导出", "创建时间"],
  ]) {
    const rows = f.rows.map((r) =>
      r.trigger !== sorting
        ? r
        : {
            ...r,
            trigger: name + "默认按" + field + "排序。",
            action: "按" + field + "排序",
            conditions: { ...r.conditions, object: name },
          },
    );
    const q = { goal: "核对" + name, title: name + "默认按什么排序？" };
    assert.equal(
      ask(t, { ...f, rows: rows.filter((r) => !r.referenceOnly) }, q).status,
      "apply",
    );
    assert.equal(ask(t, { ...f, rows }, q).status, "conflict", name + field);
  }
  assert.equal(
    ask(t, f, { ...report, goal: "起草交样的内部周报" }).status,
    "conflict",
  );
  assert.notEqual(
    ask(t, f, { ...report, goal: "这份周报不要用中文" }).status,
    "apply",
  );
  assert.notEqual(
    ask(t, f, { ...orders, goal: "订单列表不按创建时间排序" }).status,
    "apply",
  );
});

test("T26 本人改写、例外、反例、否定和不明指代仍须本人处理", async (t) => {
  const f = await learned(t, false);
  for (const patch of [
    { origin: "owner" },
    { version: 2 },
    { conflict: true },
    { counterRefs: ["撤回"] },
    { exceptions: [{ object: "report" }] },
    { exception: "除外" },
    { maturity: "emerging" },
    { evidenceRefs: [] },
    { caseIds: ["其他案例"] },
    { action: "按版号排序" },
    { topic: "订单" },
    ...[
      "以后交样都不要标版号。",
      "以后该项都要标版号。",
      "以后周报必须用英文。",
      "以后交样必须按创建时间排序。",
    ].map((s) => ({ trigger: s, action: s })),
  ]) {
    const rows = f.rows.map((r) => (r === f.ref ? { ...r, ...patch } : r));
    for (const q of [report, orders])
      assert.equal(
        ask(t, { ...f, rows }, q).status,
        "conflict",
        JSON.stringify(patch),
      );
  }
});

test("T26 旧协议、缺少复核、错位、撤回或不明确的依据不能排除参考", async (t) => {
  const f = await learned(t, true);
  for (const change of [
    (j) => {
      j.extractorVersion = "episode-3.3.12";
    },
    (j) => {
      j.audits = j.audits.filter((a) => a.stage !== "verify");
    },
    (j) => {
      j.results.at(-1).association.index = 0;
    },
    (j) => {
      j.invalid = true;
    },
    (j) => {
      j.anchors.at(-1).trusted = false;
    },
    (j) => {
      j.candidates.at(-1).ambiguous = true;
    },
    (j) => {
      j.candidates.at(-1).stance = "deny";
    },
    (j) => {
      j.candidates.at(-1).projectBasis = "projectFact";
    },
  ]) {
    const job = structuredClone(f.job);
    change(job);
    const db = {
      get: (key) => (key === "episodeJob:" + job.jobId ? job : undefined),
    };
    for (const q of [report, orders])
      assert.equal(ask(t, f, q, db).status, "conflict", String(change));
  }
});
