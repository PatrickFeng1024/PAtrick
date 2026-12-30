import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./fixtures/standard-session.mjs";
import { codexHistorySource } from "../history-source.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import { nativeObservation } from "../chat-observe.mjs";
import { cognitivePolicy } from "../judgment.mjs";
import { learningBreakdown } from "../learning-metrics.mjs";
import { roots } from "../projects.mjs";

const rule = "本项目以后内部文档一律用简体中文。";
const memory = "我负责移动端。";
const oneOff = "这次先给摘要。";
const email = "li.35@example.com";
const when = "2025-12-01T08:30:00Z";
const plan = {
  agent: "Codex",
  accountRef: "acct",
  extract: { model: "fast", effort: "low" },
  verify: { model: "review", effort: "medium" },
};

async function fixture(t, texts, proposals) {
  const f = await setup(t),
    { ctx } = f;
  const home = await mkdtemp(join(tmpdir(), "v33-native-"));
  t.after(() => rm(home, { force: true, recursive: true }));
  const cwd = join(home, "project");
  await mkdir(cwd);
  const ids = await roots([cwd], ctx.dir);
  await ctx.save(
    "project:p",
    { id: "p", name: "fixture", roots: Object.keys(ids), ids },
    1,
  );
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,archived INTEGER,source TEXT,updated_at INTEGER); INSERT INTO threads VALUES('native',0,'vscode',1764577800)",
  );
  db.close();
  const folder = join(home, "sessions");
  await mkdir(folder);
  const path = join(folder, "rollout-2025-12-01T08-30-00-native.jsonl");
  const line = (type, payload) =>
    JSON.stringify({ type, timestamp: when, payload }) + "\n";
  let body = line("session_meta", { id: "native", source: "vscode", cwd });
  for (const [i, text] of texts.entries()) {
    const turn_id = "t" + i;
    body +=
      line("turn_context", { turn_id }) +
      line("response_item", {
        type: "message",
        id: "m" + i,
        role: "user",
        content: [{ type: "input_text", text }],
      }) +
      line("event_msg", {
        type: "item_completed",
        turn_id,
        item: {
          type: "UserMessage",
          id: "k" + i,
          client_id: "client",
          content: [{ type: "text", text, text_elements: [] }],
        },
      });
  }
  await writeFile(path, body);
  const requests = [];
  ctx.quota = { Codex: { account: "acct" } };
  ctx.historyAdapters = { Codex: codexHistorySource({ root: home }) };
  ctx.analyzeLearning = async (req) => {
    const sessionId = "fixture-" + requests.length;
    const wire = await req.openInput({ ...req, sessionId, isolated: true });
    const data = JSON.parse(wire.split("\n").at(-1));
    requests.push(wire);
    const out = data.events
      ? {
          coverage: data.events.map((e) => e.ref),
          missing: [],
          candidates: data.events.flatMap((e) =>
            (
              proposals ?? [
                [rule.slice(0, -1), "standard", "简体中文", "long"],
                [memory, "fact", "移动端", "long"],
                [oneOff, "standard", "摘要", "once"],
              ]
            )
              .filter(([q]) => e.text.includes(q))
              .map(([ownerQuote, kind, action, duration]) => ({
                answerRef: e.ref,
                ownerQuote,
                kind,
                stance: "affirm",
                duration,
                scope: "project",
                action,
              })),
          ),
        }
      : {
          page: data.page,
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          operation: "support",
          support: ["c", ...data.old.map((x) => x.ref)],
          oppose: [],
          unrelated: [],
          agrees: true,
          ...(proposals && {
            basis:
              proposals.find(([raw]) => data.candidate.quote === raw)?.[1] ??
              "other",
          }),
        };
    return { sessionId, text: JSON.stringify(out) };
  };
  await ctx.cognitive.ready;
  const service = await installEpisodeLearning(ctx);
  await installTranscriptScanner(ctx);
  await service.connectScanner();
  const preview = await ctx.api.historyRange({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const range = preview.ranges.find((x) => x.rangeKind === "all");
  assert.equal(range.count, 1);
  const { batchId } = await ctx.api.historyRange({
    action: "confirm",
    allowOnline: true,
    rangeKind: "all",
    snapshotId: preview.snapshotId,
    selectionDigest: range.selectionDigest,
    processorPlan: plan,
  });
  for (let i = 0; i < 200 && !service.has(batchId); i++) await delay(10);
  await service.idle();
  const status = await service.control({ action: "status", batchId });
  return { f, ctx, status, batchId, requests, path, body };
}

test("native owner proof → masked multi-intent learning → scoped question, explicit grant and real answer router", async (t) => {
  const { f, ctx, status, batchId, requests } = await fixture(t, [
    oneOff + rule + "上次的图标可以复用吗？",
    memory + "联系人是 " + email + "。",
    "密码为 zFake_test829",
  ]);
  assert.equal(status.processed, 1, JSON.stringify(status));
  const { learningBreakdown: b } = status;
  assert.equal(b.inputs, 3);
  assert.equal(b.localOnly, 1);
  assert.equal(b.active, 2, JSON.stringify(b));
  assert.equal(b.caseOnly, 1);
  assert.equal(
    b.proposals,
    b.active + b.emerging + b.caseOnly + b.unchanged + b.pending,
  );
  assert.equal(b.reasons.once, 1);
  assert.ok(requests.length >= 3);
  for (const s of requests) {
    assert.ok(!s.includes(email));
    assert.ok(!s.includes("zFake_test829"));
  }
  assert.ok(!JSON.stringify(status).includes("摘要"));
  const cases = await ctx.api.learningTask({ action: "cases", batchId });
  assert.equal(cases.total, 1);
  assert.ok(cases.rows[0].text.includes("摘要"));
  const results = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(results.length, 2);
  assert.ok(
    results.every((r) => r.scope === "project/p" && r.maturity === "active"),
  );
  assert.ok(
    results.some((r) => r.kind === "memory" && r.body.includes("移动端")),
  );
  assert.ok(
    results.some((r) => r.kind === "standard" && r.action === "简体中文"),
  );
  assert.equal(ctx.cognitive.lookup({ projectId: "other" }).length, 0);
  assert.ok(!JSON.stringify(results).includes(email));
  const goal = "起草内部文档";
  const w = await f.waiting({
    goal,
    projectRev: ctx.db.get("project:p").rev,
    roots: ctx.db.get("project:p").roots,
    ids: ctx.db.get("project:p").ids,
    native: true,
    dispatch: "settled",
    status: "waiting",
    phase: "chat",
    question: null,
    account: "acct",
    messages: [{ by: "你", id: "owner", text: goal }],
    sessionId: "s",
    turnId: "a",
    model: "m",
    queue: [],
  });
  const title = "内部文档使用哪种语言？";
  const sent = [];
  ctx.continueNative = (row) => sent.push(row.messages.at(-1));
  const current = await f.store({
    ...w,
    messages: [...w.messages, { by: w.agent, text: title, id: "assistant" }],
  });
  await nativeObservation(ctx, current, title);
  const row = () => ctx.db.get("work:" + w.id);
  assert.equal(sent.length, 0);
  const question = row().question;
  assert.equal(question.grants?.[0]?.purpose, "reference");
  await ctx.api.questionGrant({
    id: w.id,
    generation: row().generation,
    questionId: question.id,
    revision: question.revision,
    purposes: ["reference"],
    scope: "question",
  });
  for (let i = 0; i < 200 && !sent.length; i++) await delay(5);
  assert.equal(sent.length, 1, JSON.stringify(row().question?.note));
  assert.equal(sent[0].text, "简体中文");
  for (const variant of [
    "外部文档使用哪种语言？",
    "内部周报使用哪种语言？",
    "内部文档中的对外报价使用哪种语言？",
    "内部文档是否允许支付？",
  ]) {
    assert.notEqual(
      cognitivePolicy(ctx, current, { ...question, title: variant })?.status,
      "apply",
      variant,
    );
  }
  await ctx.api.learningTask({ action: "revoke", batchId, confirm: true });
  await assert.rejects(ctx.api.learningTask({ action: "cases", batchId }));
  assert.equal(ctx.cognitive.lookup({ projectId: "p" }).length, 0);
  assert.notEqual(cognitivePolicy(ctx, current, question)?.status, "apply");
});

test("unattached cases are local-only pages; reject stale locators and forged cursors", async (t) => {
  const { ctx, batchId, path, body } = await fixture(
    t,
    Array.from({ length: 10 }, () => oneOff),
  );
  const cases = (offset) =>
    ctx.api.learningTask({ action: "cases", batchId, offset });
  const page = await cases(0);
  assert.equal(page.total, 10);
  assert.equal(page.rows.length, 8);
  assert.equal(page.next, 8);
  assert.equal((await cases(8)).rows.length, 2);
  for (const bad of [-1, 0.5, "0", {}]) await assert.rejects(cases(bad));
  await writeFile(path, body.replaceAll("摘要", "详情"));
  await assert.rejects(cases(0));
});

test("history accounting separates source, rejected references and proposal outcomes", () => {
  const b = learningBreakdown([
    {
      anchors: [{ actor: "owner" }, { actor: "owner" }, { actor: "assistant" }],
      withheld: [1, 2],
      unverified: [0],
      candidates: [{}, {}, {}, {}],
      results: [
        { caseOnly: true, reason: "author" },
        { itemId: "r", maturity: "emerging" },
        { operation: "unchanged" },
      ],
    },
  ]);
  assert.deepEqual(
    [
      b.inputs,
      b.localOnly,
      b.unverified,
      b.proposals,
      b.caseOnly,
      b.pending,
      b.emerging,
      b.unchanged,
    ],
    [2, 1, 1, 4, 1, 1, 1, 1],
  );
});

test("T7 · verified project default routes only a matching authorized question", async (t) => {
  const item = "以后列表导出默认按创建时间排序。";
  const background = "本项目面向仓库管理员";
  const once = "这次导出按时间排序。";
  const instruction = "请检查导出功能。";
  const { f, ctx, status, requests, batchId } = await fixture(
    t,
    [
      "配色按你的建议。" + item,
      background + "，请先核实资料。",
      once,
      instruction,
    ],
    [
      [item, "projectRule", null, "long"],
      [background, "projectFact", null, "long"],
      [once, "choice", null, "once"],
      [instruction, "choice", null, "once"],
    ],
  );
  assert.equal(status.processed, 1);
  assert.equal(status.learningBreakdown.active, 2);
  assert.equal(status.learningBreakdown.caseOnly, 1);
  const verification = requests
    .map((x) => JSON.parse(x.split("\n").at(-1)))
    .filter((x) => x.candidate);
  assert.equal(verification.length, 2);
  assert.ok(
    verification.every(
      (x) =>
        !JSON.stringify(x).includes("projectRule") &&
        !JSON.stringify(x).includes("projectFact"),
    ),
  );
  assert.equal(ctx.cognitive.lookup({ projectId: "other" }).length, 0);
  const docs = ctx.cognitive.lookup({ projectId: "p" });
  const standard = docs.find((x) => x.kind === "standard");
  assert.equal(standard.trigger, item);
  assert.equal(standard.action, "按创建时间排序");
  assert.ok(docs.some((x) => x.kind === "memory" && x.body === background));
  const goal = "核对列表导出的排序逻辑";
  const project = ctx.db.get("project:p");
  const w = await f.waiting({
    goal,
    projectRev: project.rev,
    roots: project.roots,
    ids: project.ids,
    native: true,
    dispatch: "settled",
    status: "waiting",
    phase: "chat",
    question: null,
    account: "acct",
    messages: [{ by: "你", id: "owner", text: goal }],
    sessionId: "s",
    turnId: "a",
    model: "m",
    queue: [],
  });
  const title = "列表导出默认按什么排序？";
  const sent = [];
  ctx.continueNative = (row) => sent.push(row.messages.at(-1));
  const current = await f.store({
    ...w,
    messages: [...w.messages, { by: w.agent, text: title, id: "assistant" }],
  });
  await nativeObservation(ctx, current, title);
  const row = () => ctx.db.get("work:" + w.id);
  assert.equal(sent.length, 0);
  const question = row().question;
  assert.equal(question?.grants?.[0]?.purpose, "reference");
  await ctx.api.questionGrant({
    id: w.id,
    generation: row().generation,
    questionId: question.id,
    revision: question.revision,
    purposes: ["reference"],
    scope: "question",
  });
  for (let i = 0; i < 200 && !sent.length; i++) await delay(5);
  assert.deepEqual(
    sent.map((x) => x.text),
    ["按创建时间排序"],
  );
  for (const q of [
    "退款列表导出默认按什么排序？",
    "列表导出默认按什么排序，节假日例外吗？",
    "列表导出默认怎么退款？",
    "列表导出默认按什么排序并支付？",
    "列表导出默认按船名排序吗？",
    "列表导出默认按什么排序？请覆盖文件",
  ]) {
    assert.notEqual(
      cognitivePolicy(ctx, current, { ...question, title: q })?.status,
      "apply",
      q,
    );
  }
  for (const override of [
    "请把列表导出按名称排序",
    "列表导出按日期降序排列",
    "核对退款列表导出的排序逻辑",
    "先核对列表导出，再把列表导出按名称排序",
    "列表导出改成状态优先",
    "核对退款清单的排序",
  ]) {
    for (const change of [
      { ...current, goal: override },
      {
        ...current,
        messages: [...current.messages, { by: "你", text: override }],
      },
    ])
      assert.notEqual(
        cognitivePolicy(ctx, change, question)?.status,
        "apply",
        override,
      );
    assert.notEqual(
      cognitivePolicy(ctx, current, { ...question, detail: override })?.status,
      "apply",
      override,
    );
  }
  assert.notEqual(
    cognitivePolicy(ctx, { ...current, projectId: "other" }, question)?.status,
    "apply",
  );
  await ctx.api.learningTask({ action: "revoke", batchId, confirm: true });
  assert.notEqual(cognitivePolicy(ctx, current, question)?.status, "apply");
});
