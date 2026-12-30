import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./fixtures/standard-session.mjs";
import { codexHistorySource } from "../history-source.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import {
  activeQuestion,
  composerAction,
  createChatEditor,
} from "../composer-state.mjs";
import { installChat } from "../native-chat.mjs";
import { installRouting } from "../routing.mjs";
import { deliveryEvidence } from "../experience.mjs";
import { workEvents } from "../learning-live.mjs";
import { conversation } from "../transcript.mjs";
import { cognitivePolicy } from "../judgment.mjs";
import { learningBreakdown } from "../learning-metrics.mjs";
import { installProjects, roots } from "../projects.mjs";

const rule = "本项目以后内部文档一律用简体中文。";
const sorting = "以后列表导出默认按创建时间排序。";
const inventory = "以后库存列表导出默认按创建时间排序。";
const conditional = "如果站点停运，提醒服务必须暂停推送。";
const languageQuestion = "内部文档使用哪种语言？";
const sortingQuestion = "列表导出默认按什么排序？";
const inventoryQuestion = "库存列表导出默认按什么排序？";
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

const defaults = [
  [rule, "standard", "简体中文", "long"],
  [memory, "fact", "移动端", "long"],
  [oneOff, "standard", "摘要", "once"],
  [sorting, "projectRule", null, "long"],
  [inventory, "projectRule", null, "long"],
  [conditional, "projectRule", null, "long"],
];

function numberedCandidates({ ref, units }, proposals) {
  const parts = Object.entries(units);
  return parts.flatMap(([first], i) => {
    let quote = "";
    for (const [last, text] of parts.slice(i)) {
      quote += text;
      const match = proposals.find(
        ([raw]) => raw === quote.replace(/，$/u, ""),
      );
      if (!match) continue;
      const [, kind, action, duration] = match;
      return [
        {
          answerRef: ref,
          first,
          last,
          kind,
          stance: "affirm",
          duration,
          recommendationSeen: false,
          scope: "project",
          action,
        },
      ];
    }
    return [];
  });
}

async function fixture(t, texts, proposals = defaults, review = () => ({})) {
  const { ctx } = await setup(t);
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
    const kind = proposals.find(([raw]) => data.candidate?.quote === raw)?.[1];
    const out = data.events
      ? {
          coverage: data.events.map((e) => e.ref),
          unreadableRefs: [],
          candidates: data.events.flatMap((e) =>
            numberedCandidates(e, proposals),
          ),
        }
      : {
          page: data.page,
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          operation: data.baseVersion ? "support" : "create",
          support: ["c"],
          oppose: [],
          unrelated: data.old.map((x) => x.ref),
          agrees: true,
          basis: ["projectRule", "projectFact"].includes(kind) ? kind : "other",
          relation: "independent",
          horizon: "ongoing",
          complete: true,
          difference: null,
          ...review(data.candidate),
        };
    return { sessionId, text: JSON.stringify(out) };
  };
  ctx.analyzeLearning.numbered = true;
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
  return { ctx, status, batchId, requests, path, body };
}

// 模拟接收端。路由完成前可能短暂出现问题，必须等到授权和代答均已判定。
async function desktop(t, ctx) {
  const sessions = new Map();
  ctx.providers = {
    Codex: {
      openSession({ workId }) {
        const { sessionId, sent, replies } = sessions.get(workId);
        return {
          sessionId,
          close() {},
          capabilities: { attachments: true, images: true },
          async send({
            text,
            clientMessageId,
            onWriting,
            onAccepted,
            attachments,
          }) {
            await onWriting();
            sent.push({
              text,
              id: clientMessageId,
              ...(attachments.length ? { files: attachments } : {}),
            });
            await onAccepted({ sessionId, turnId: "turn-" + sent.length });
            return { text: replies.shift() };
          },
        };
      },
    },
  };
  installProjects(ctx);
  installRouting(ctx);
  ctx.quota.Codex = { account: "acct", available: true, model: "m" };
  await installChat(ctx);
  const routed = t.mock.method(ctx, "routeCompleted");
  return async ({
    goal,
    title,
    latest,
    projectId = "p",
    refs,
    artifact = "完成。",
  }) => {
    const id = randomUUID();
    const sessionId = "session-" + id;
    const sent = [];
    const inputs = latest ? [goal, latest] : [goal];
    const replies = latest
      ? ["已收到任务。", title, artifact]
      : [title, artifact];
    sessions.set(id, { sessionId, sent, replies });
    const row = () => ctx.db.get("work:" + id);
    async function turn(n) {
      for (let i = 0; i < 400; i++) {
        const call = routed.mock.calls.find(
          ({ arguments: [w] }) => w.id === id && w.results.length === n,
        );
        if (call) {
          await call.result;
          return row();
        }
        if (row().status === "paused") break;
        await delay(5);
      }
      assert.fail(
        JSON.stringify([
          title,
          n,
          row().dispatch,
          row().warning,
          row().question?.note,
          sent,
        ]),
      );
    }
    await ctx.api.draft({ id, projectId, text: goal });
    if (refs) {
      await ctx.cognitive.grant({
        workId: id,
        projectId,
        sessionId,
        agent: "Codex",
        accountRef: "acct",
        expiry: ctx.now() + 60000,
        allowedRefs: refs,
      });
    }
    for (const [i, text] of inputs.entries()) {
      await ctx.api.chat({
        action: "send",
        id,
        requestId: randomUUID(),
        text,
        permission: "readOnly",
      });
      await turn(i + 1);
    }
    const current = row();
    const question = current.question;
    function expectQuestion() {
      const w = row();
      assert.equal(w.status, "waiting");
      assert.deepEqual(
        sent.map((m) => m.text),
        inputs,
        title,
      );
      assert.equal(w.decisions.length, 0);
      const last = conversation(w.messages, w.decisions).at(-1);
      assert.equal(last.by, w.agent);
      assert.equal(last.body, title, "对话正文遗漏了需要本人决定的问题");
      const visible = activeQuestion(w);
      assert.equal(visible?.q.title, title, "对话中必须保留本人可回答的原问题");
      assert.ok(visible.id && visible.id === question.id);
      const action = composerAction(w, { text: "本人答复" });
      assert.equal(action.mode, "answer");
      assert.equal(action.disabled, false);
    }
    async function permit({ denied = false } = {}) {
      expectQuestion();
      assert.equal(
        cognitivePolicy(ctx, current, question)?.status,
        "apply",
        title,
      );
      assert.equal(
        question.grants?.[0]?.purpose,
        "reference",
        question.note || title,
      );
      await ctx.api.questionGrant({
        id,
        generation: current.generation,
        questionId: question.id,
        revision: question.revision,
        purposes: ["reference"],
        scope: "question",
        denied,
      });
    }
    return {
      current,
      question,
      sent,
      expectQuestion,
      permit,
      finish: () => turn(inputs.length + 1),
    };
  };
}

async function projectRules(t, order = inventory) {
  const texts = [rule, order, conditional];
  const { ctx, status, requests } = await fixture(t, texts);
  assert.equal(status.processed, 1);
  assert.equal(
    status.learningBreakdown.active,
    texts.length,
    JSON.stringify(status.learningBreakdown),
  );
  const [page, ...reviews] = requests.map((wire) =>
    JSON.parse(wire.split("\n").at(-1)),
  );
  assert.deepEqual(page.events[2].units, {
    "e2.1": "如果站点停运，",
    "e2.2": "提醒服务必须暂停推送。",
  });
  assert.ok(page.events.every((e) => !Object.hasOwn(e, "text")));
  assert.deepEqual(
    reviews.map(({ candidate }) => [candidate.owner, candidate.quote]),
    texts.map((text) => [text, text]),
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.deepEqual(refs.map((r) => r.trigger).sort(), [...texts].sort());
  assert.ok(
    refs.every(
      (r) =>
        r.maturity === "active" &&
        r.scope === "project/p" &&
        r.kind === "standard",
    ),
  );
  return { ctx, refs, ask: await desktop(t, ctx) };
}

function checkSent(work, chat, standard) {
  const [decision] = work.decisions;
  const [question, message, artifact] = work.messages.slice(-3);
  assert.equal(work.decisions.length, 1);
  assert.equal(decision.dispatch, "settled");
  assert.equal(decision.channel, "auto");
  assert.equal(decision.title, chat.question.title);
  assert.equal(decision.id, chat.question.id);
  assert.equal(decision.revision, chat.question.revision);
  assert.equal(decision.title, question.text);
  assert.equal(message.questionId, decision.id);
  assert.equal(message.id, decision.answerId);
  assert.equal(message.by, "PAtrick");
  assert.equal(message.to, work.agent);
  assert.equal(message.automatic, true);
  assert.deepEqual(message.standards, decision.standards);
  const { itemId, version, digest, evidenceRefs, caseIds } = standard;
  assert.deepEqual(message.standards, [
    { itemId, version, digest, evidenceRefs, caseIds },
  ]);
  assert.equal(decision.answer, standard.action);
  assert.equal(message.text, standard.action);
  assert.deepEqual(chat.sent, [
    { id: work.messages[0].id, text: work.goal },
    { id: message.id, text: standard.action },
  ]);
  assert.equal(artifact.by, work.agent);
  assert.equal(artifact.text, work.results.at(-1).text);
  const receipt = deliveryEvidence(work);
  assert.equal(receipt.messageId, artifact.id);
  assert.deepEqual(receipt.outcomes, []);
  assert.equal(decision.artifactDigest, undefined);
  assert.equal(decision.deliveryBinding, undefined);
  const events = workEvents(work);
  assert.deepEqual(
    events.map((e) => [e.actor, e.eventId]),
    [
      ["user", work.messages[0].id],
      ["assistant", question.id],
      ["assistant", artifact.id],
    ],
  );
  assert.ok(!events.some((e) => e.questionId || e.outcome));
  return artifact.text;
}

test("native owner proof → masked multi-intent learning → scoped question, explicit grant and real answer router", async (t) => {
  const { ctx, status, batchId, requests } = await fixture(t, [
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
  const ask = await desktop(t, ctx);
  const chat = await ask({ goal: "起草内部文档", title: languageQuestion });
  const { current, question } = chat;
  await chat.permit();
  checkSent(
    await chat.finish(),
    chat,
    results.find((r) => r.kind === "standard"),
  );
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
  const background = "本项目面向仓库管理员";
  const once = "这次导出按时间排序。";
  const instruction = "请检查导出功能。";
  const { ctx, status, requests, batchId } = await fixture(
    t,
    [
      "配色按你的建议。" + sorting,
      background + "，请先核实资料。",
      once,
      instruction,
    ],
    [
      [sorting, "projectRule", null, "long"],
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
  assert.equal(standard.trigger, sorting);
  assert.equal(standard.action, "按创建时间排序");
  assert.ok(docs.some((x) => x.kind === "memory" && x.body === background));
  const ask = await desktop(t, ctx);
  const chat = await ask({
    goal: "核对列表导出的排序逻辑",
    title: sortingQuestion,
  });
  const { current, question } = chat;
  await chat.permit();
  checkSent(await chat.finish(), chat, standard);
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

test("T14 · 多条规则并存，中文默认值让位于当次英文要求，下次恢复原版本", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  const standard = refs.find((r) => r.trigger === rule);
  assert.equal(standard.action, "简体中文");
  const goal = "起草内部文档";
  const title = languageQuestion;
  const chinese = async () => {
    const chat = await ask({ goal, title, artifact: "仓库每天盘点一次。" });
    await chat.permit();
    assert.equal(
      checkSent(await chat.finish(), chat, standard),
      "仓库每天盘点一次。",
    );
  };
  await chinese();
  const latest = "这份用英文";
  const chat = await ask({
    goal,
    latest,
    title,
    refs,
    artifact: "Count inventory daily.",
  });
  chat.expectQuestion();
  const { current, question } = chat;
  assert.notEqual(cognitivePolicy(ctx, current, question)?.status, "apply");
  await ctx.api.reply({
    id: current.id,
    generation: current.generation,
    questionId: question.id,
    revision: question.revision,
    text: "英文",
  });
  const done = await chat.finish();
  assert.deepEqual(
    chat.sent.map((m) => m.text),
    [goal, latest, "英文"],
  );
  assert.equal(done.decisions[0].channel, "desktop");
  assert.equal(done.decisions[0].standards, undefined);
  assert.equal(done.messages.at(-1).text, "Count inventory daily.");
  await chinese();
  assert.deepEqual(ctx.cognitive.lookup({ projectId: "p" }), refs);
});

test("T14 · 已获引用许可也不能覆盖最初目标、最新指令、问题或详情", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  for (const [goal, title, instruction, answer] of [
    ["起草内部文档", languageQuestion, "这份用英文", "简体中文"],
    [
      "核对库存列表导出",
      inventoryQuestion,
      "这份库存列表导出按名称排序",
      "按创建时间排序",
    ],
  ]) {
    for (const turn of [
      { goal: goal + "，" + instruction, latest: "继续核对", title },
      { goal, latest: instruction, title },
      { goal, title: instruction + "。" + title },
    ]) {
      const chat = await ask({ ...turn, refs });
      chat.expectQuestion();
      assert.notEqual(
        cognitivePolicy(ctx, chat.current, chat.question)?.status,
        "apply",
        JSON.stringify(turn),
      );
    }
    const allowed = await ask({ goal, title, refs });
    const done = await allowed.finish();
    const [decision] = done.decisions;
    assert.equal(decision.channel, "auto");
    assert.deepEqual(
      allowed.sent.map((m) => m.text),
      [goal, answer],
    );
    const { current, question } = await ask({ goal, title });
    assert.equal(cognitivePolicy(ctx, current, question)?.status, "apply");
    assert.notEqual(
      cognitivePolicy(ctx, current, { ...question, detail: instruction })
        ?.status,
      "apply",
    );
  }
});

test("T14 · 原有列表导出、文档语言和提醒服务并存时只应用同一对象的标准", async (t) => {
  const { refs, ask } = await projectRules(t, sorting);
  for (const [goal, title, trigger] of [
    ["起草内部文档", languageQuestion, rule],
    ["核对列表导出", sortingQuestion, sorting],
  ]) {
    await t.test(title, async () => {
      const chat = await ask({ goal, title });
      await chat.permit();
      checkSent(
        await chat.finish(),
        chat,
        refs.find((r) => r.trigger === trigger),
      );
    });
  }
});

test("T14 · 站点条件只供参考，三种未经核实的说法都须把问题交还本人", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  const service = refs.find((r) => r.trigger === conditional);
  assert.equal(service.action, conditional);
  for (const claim of ["站点已停运", "站点未停运", "站点状态未知"]) {
    const title = claim + "，提醒服务是否需要暂停推送？";
    const chat = await ask({ goal: "核对提醒服务", title, refs });
    chat.expectQuestion();
    const possible = ctx.cognitive.policyCandidates({
      projectId: "p",
      query: title,
    }).possible;
    assert.equal(
      possible.find((r) => r.itemId === service.itemId)?.unknown,
      true,
    );
    assert.notEqual(
      cognitivePolicy(ctx, chat.current, chat.question)?.status,
      "apply",
      claim,
    );
  }
});

test("T14 · 同一列表还有未核实的条件时不能只按默认排序代答", async (t) => {
  const exception = "如果站点停运，库存列表导出必须按名称排序。";
  const { ctx } = await fixture(
    t,
    [inventory, exception],
    [...defaults, [exception, "projectRule", null, "long"]],
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.deepEqual(
    refs.map((r) => r.trigger).sort(),
    [inventory, exception].sort(),
  );
  const ask = await desktop(t, ctx);
  const chat = await ask({
    goal: "核对库存列表导出",
    title: inventoryQuestion,
    refs,
  });
  chat.expectQuestion();
  assert.equal(
    cognitivePolicy(ctx, chat.current, chat.question)?.status,
    "conflict",
  );
});

test("T14 · 拒绝引用和跨项目都保留问题，不发送历史答案", async (t) => {
  const { ctx, ask } = await projectRules(t);
  const input = { goal: "起草内部文档", title: languageQuestion };
  const denied = await ask(input);
  await denied.permit({ denied: true });
  denied.expectQuestion();
  const path = join(ctx.db.get("project:p").roots[0], "..", "other");
  await mkdir(path);
  ctx.pick = () => [path];
  await ctx.api.project({
    id: "other",
    name: "另一个项目",
    roots: await ctx.api.pick(),
  });
  const other = await ask({ ...input, projectId: "other" });
  other.expectQuestion();
  assert.deepEqual(ctx.cognitive.lookup({ projectId: "other" }), []);
  assert.ok(!other.question.grants?.some((g) => g.purpose === "reference"));
  assert.notEqual(
    cognitivePolicy(ctx, other.current, other.question)?.status,
    "apply",
  );
});

test("T15 · 原生编号历史到真实发送，按交付清单只读区分遵守、违反和未核实", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  const standard = refs.find((r) => r.trigger === inventory);
  assert.equal(standard.action, "按创建时间排序");
  // 按创建时间给出完整的合成清单。原话未指定升降序，单凭自述无法核实。
  const rows = ["乙,2026-01-01", "甲,2026-01-02", "丙,2026-01-03"];
  const audit = (text) => {
    const lines = text.split("\n");
    if (lines.toSorted().join("\n") !== rows.toSorted().join("\n"))
      return "未核实";
    return [rows, rows.toReversed()].some((order) => order.join("\n") === text)
      ? "遵守"
      : "违反";
  };
  const jobs = structuredClone(ctx.db.all("episodeJob:"));
  assert.equal(jobs.length, 1);
  const result = jobs[0].results.find((r) => r.itemId === standard.itemId);
  assert.equal(result.version, standard.version);
  assert.deepEqual(standard.caseIds, [result.caseId]);
  for (const [artifact, expected] of [
    [rows.join("\n"), "遵守"],
    [[rows[1], rows[0], rows[2]].join("\n"), "违反"],
    ["已按创建时间排序。", "未核实"],
  ]) {
    await t.test(expected, async () => {
      const chat = await ask({
        goal: "核对库存列表导出",
        title: inventoryQuestion,
        artifact,
      });
      await chat.permit();
      const work = await chat.finish();
      const seq = ctx.db.seq;
      const actual = checkSent(work, chat, standard);
      assert.equal(actual, artifact);
      assert.equal(audit(actual), expected);
      await ctx.episodeLearning.idle();
      await ctx.cognitive.flush();
      assert.equal(ctx.db.seq, seq);
      assert.deepEqual(ctx.db.all("episodeJob:"), jobs);
      assert.deepEqual(ctx.cognitive.lookup({ projectId: "p" }), refs);
    });
  }
});

test("T15 · 核对代答后的实际验收条件，不能把代答或交付自述当作验收证据", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  const standard = refs.find((r) => r.trigger === rule);
  const jobs = structuredClone(ctx.db.all("episodeJob:"));
  for (const [condition, artifact, expected] of [
    ["正文包含“交接记录”", "交接记录已经整理完毕。", "passed"],
    ["符合内部写作规范", "已符合内部写作规范。", "unknown"],
  ]) {
    const chat = await ask({
      goal: "起草内部文档\n验收条件\n- " + condition,
      title: languageQuestion,
      artifact,
    });
    await chat.permit();
    const work = await chat.finish();
    assert.equal(chat.sent.at(-1).text, standard.action);
    assert.equal(work.decisions[0].standards[0].version, standard.version);
    assert.equal(work.decisions[0].deliveryBinding, undefined);
    assert.equal(work.delivery.messageId, work.messages.at(-1).id);
    assert.equal(work.delivery.outcomes.length, 1);
    assert.equal(work.delivery.outcomes[0].result, expected);
    assert.equal(
      work.delivery.outcomes[0].artifactDigest,
      work.delivery.artifactDigest,
    );
    if (expected === "passed") {
      const revised = {
        ...work,
        messages: work.messages.with(-1, {
          ...work.messages.at(-1),
          text: "已经全部满足。",
        }),
      };
      const check = deliveryEvidence(revised);
      assert.notEqual(check.artifactDigest, work.delivery.artifactDigest);
      assert.equal(check.outcomes[0].result, "failed");
    }
    assert.deepEqual(ctx.db.all("episodeJob:"), jobs);
  }
});

test("T13 · 首段限定与转述跨页保留，不允许核对结果覆盖本人标准", async (t) => {
  const old = "列表每页必须显示20条。",
    proposed = "列表每页显示50条。",
    item = "车辆列表默认按返场时间排序。";
  const long = "检查派单台示例和页面细节。".repeat(235) + item;
  const { ctx, status, requests } = await fixture(
    t,
    [
      old,
      "客户已确认，" + proposed + "我没有确认。",
      "下列要求仅用于夜班。" + long,
      "以下各项仅 " + email + " 可用。" + long,
    ],
    [old, proposed, item].map((text) => [text, "projectRule", null, "long"]),
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(status.processed, 1, JSON.stringify(status));
  assert.equal(
    status.learningBreakdown.caseOnly,
    3,
    JSON.stringify(status.learningBreakdown),
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].maturity, "active");
  assert.equal(refs[0].version, 1);
  assert.match(refs[0].trigger, /20/);
  const payloads = requests.map((x) => JSON.parse(x.split("\n").at(-1)));
  assert.ok(payloads.filter((p) => p.events).length > 2);
  assert.deepEqual(
    payloads.filter((p) => p.candidate).map((p) => p.candidate.quote),
    [old],
  );
  assert.ok(!requests.join("").includes(email));
});

const shortQuestion = "提醒服务要暂停推送吗？";
const shortTask = { title: shortQuestion, goal: "核对提醒服务" };
const linked = (w) => ({
  versioned: true,
  grantRev: w.question.grantRev,
  replyKey: activeQuestion(w).key,
});
function typeReply(ctx, w, text) {
  const editor = createChatEditor(w, (method, data) => ctx.api[method](data));
  editor.draft(w, text);
  return editor;
}
function answerData(w) {
  return {
    id: w.id,
    generation: w.generation,
    expectedRev: w.rev,
    questionId: w.question.id,
    revision: w.question.revision,
    step: 0,
    draftId: randomUUID(),
    draftRev: 1,
    grantRev: w.question.grantRev,
    text: "手动处理。",
  };
}

test("T16 · 固定四次代答和八次交还，原会话逐条核对接收正文、引用和交付", async (t) => {
  const { ctx, refs, ask } = await projectRules(t);
  const cases = [
    ["起草内部文档", languageQuestion, undefined, rule],
    ["核对库存列表导出", inventoryQuestion, undefined, inventory],
    ["起草内部文档", languageQuestion, "这份用英文"],
    ["核对库存列表导出", inventoryQuestion, "这份库存列表导出按名称排序"],
    ["核对库存列表导出", inventoryQuestion, "库存列表导出按序号排序"],
    ["核对库存列表导出", inventoryQuestion, "库存列表导出按时长排序"],
    ["起草外部文档", "外部文档使用哪种语言？"],
    ["起草周报", "内部周报使用哪种语言？"],
    ["核对行程列表导出", "行程列表导出默认按什么排序？"],
    [shortTask.goal, shortQuestion],
    ["起草内部文档", languageQuestion, undefined, rule],
    ["核对库存列表导出", inventoryQuestion, undefined, inventory],
  ];
  let auto = 0,
    handed = 0;
  for (const [goal, title, latest, trigger] of cases) {
    const standard = refs.find((r) => r.trigger === trigger);
    const answer = standard?.action ?? "  本次请等我核实。\n";
    const artifact = standard?.action ?? "收到。";
    const chat = await ask({ goal, title, latest, refs, artifact });
    const { current: w, question: q } = chat;
    const inputs = latest ? [goal, latest] : [goal];
    if (!trigger) {
      assert.deepEqual(
        chat.sent.map((m) => m.text),
        inputs,
      );
      assert.equal(w.status, "waiting");
      assert.equal(conversation(w.messages, w.decisions).at(-1).body, title);
      const target = activeQuestion(w);
      assert.equal(target?.q.title, title);
      assert.equal(!!q.manualOnly, title === shortQuestion);
      const opts = q.manualOnly
        ? linked(w)
        : { versioned: true, grantRev: ctx.settings().rev };
      assert.equal(composerAction(w, { text: answer }, opts).mode, "answer");
      const editor = typeReply(ctx, w, answer);
      assert.equal(await editor.send(w, false, opts), true);
      handed++;
    } else auto++;
    const done = await chat.finish();
    assert.equal(w.sessionId, done.sessionId);
    assert.equal(done.decisions.length, 1, title);
    const [decision] = done.decisions;
    assert.equal(decision.title, title);
    assert.equal(decision.channel, trigger ? "auto" : "desktop");
    assert.equal(decision.dispatch, "settled");
    assert.equal(decision.answer, answer);
    assert.equal(chat.sent.at(-1).id, decision.answerId);
    assert.deepEqual(
      chat.sent.map((m) => m.text),
      [...inputs, answer],
    );
    assert.equal(done.results.at(-1).text, artifact);
    assert.equal(activeQuestion(done), undefined);
    if (trigger) {
      const { itemId, version, digest, evidenceRefs, caseIds } = standard;
      assert.deepEqual(decision.standards, [
        { itemId, version, digest, evidenceRefs, caseIds },
      ]);
    } else {
      assert.equal(decision.standards, undefined);
      assert.ok(
        workEvents(done).some(
          (e) =>
            e.actor === "user" && e.text === answer && e.questionId === q.id,
        ),
      );
    }
  }
  assert.deepEqual({ auto, handed }, { auto: 4, handed: 8 });
});

test("T16 · 等待本人无需新授权，普通发送不关联，旧题和跨端均失效", async (t) => {
  const { ctx, ask, refs } = await projectRules(t);
  ctx.request = () => assert.fail("不能分析或调研");
  ctx.assess = () => assert.fail("不能封存预测");
  const seen = [];
  ctx.onWork = (w) => seen.push(!!w.question?.manualOnly);
  const chat = await ask({ ...shortTask, refs });
  const { current: w } = chat;
  assert.equal(w.question?.manualOnly, true);
  assert.equal(w.question.grants, undefined);
  assert.equal(w.question.private, true);
  assert.deepEqual(w.question.options, []);
  assert.ok(!seen.includes(true));
  assert.equal(composerAction(w, { text: "继续" }).mode, "send");
  await ctx.routeNativeQuestion(w);
  const data = answerData(w);
  for (const mod of [
    { channel: "feishu" },
    { generation: w.generation - 1 },
    { expectedRev: w.rev - 1 },
    { grantRev: w.question.grantRev - 1 },
    { draftId: undefined },
    { useAdvice: true },
    { text: undefined, cancelled: true },
    { text: undefined, optionId: "yes" },
  ])
    await assert.rejects(ctx.api.reply({ ...data, ...mod }));
  await assert.rejects(
    ctx.api.questionGrant({ ...data, purposes: [], denied: true }),
  );
  await assert.rejects(ctx.api.markComplete({ ...data, rev: w.rev }));
  await assert.rejects(ctx.api.chat({ ...data, action: "review" }));
  const text = "  请核对下一份文件。 ";
  const editor = typeReply(ctx, w, text);
  assert.equal(
    await editor.send(w, false, {
      versioned: true,
      grantRev: w.question.grantRev,
    }),
    true,
  );
  const done = await chat.finish();
  assert.equal(done.decisions.length, 0);
  assert.equal(done.messages.at(-2).questionId, undefined);
  assert.equal(done.question, null);
  assert.equal(done.messages.at(-2).text, text);
  await assert.rejects(ctx.api.reply(data));
  assert.equal(chat.sent.length, 2);
});

test("T16 · 两个提交竞争同一题，只有一次真正发出", async (t) => {
  const { ctx, ask } = await projectRules(t);
  for (const kind of ["reply", "chat"]) {
    const chat = await ask(shortTask);
    const w = chat.current;
    const data = answerData(w);
    const second =
      kind === "reply"
        ? ctx.api.reply({ ...data, text: "另一答复" })
        : ctx.api.chat({
            action: "send",
            id: w.id,
            text: "另一任务",
            generation: w.generation,
            expectedRev: w.rev,
            requestId: randomUUID(),
            permission: w.permission,
          });
    const res = await Promise.allSettled([second, ctx.api.reply(data)]);
    const done = await chat.finish();
    assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(chat.sent.length, 2);
    assert.equal(done.sessionId, w.sessionId);
    assert.equal(done.messages.at(-2).text, chat.sent.at(-1).text);
  }
});

test("T16 · 本人关联答复只接受当前草稿的附件，原生调用不携带临时凭据", async (t) => {
  const { ctx, ask } = await projectRules(t);
  const { pickAttachments } = await import("../attachments.mjs");
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==",
    "base64",
  );
  const chat = await ask(shortTask);
  const w = chat.current;
  const data = answerData(w);
  const [file] = await pickAttachments(ctx, {
    action: "import",
    workId: w.id,
    draftId: data.draftId,
    draftRev: 1,
    files: [{ name: "proof.png", type: "image/png", bytes }],
  });
  assert.ok(file.ref);
  data.attachments = [file];
  await assert.rejects(ctx.api.reply({ ...data, draftId: "another" }));
  assert.equal(chat.sent.length, 1);
  assert.ok(ctx.attachmentGrants.has(file.ref));
  assert.equal((await ctx.api.reply(data)).accepted, true);
  const done = await chat.finish();
  assert.equal(ctx.attachmentGrants.has(file.ref), false);
  assert.deepEqual(chat.sent.at(-1).files, [
    {
      name: "proof.png",
      mimeType: "image/png",
      data: bytes.toString("base64"),
    },
  ]);
  assert.equal(chat.sent.at(-1).text, data.text);
  assert.equal(done.sessionId, w.sessionId);
});
test("T16 · 盲评时的补充追问不能封存预测或取得本人的独立选择标记", async (t) => {
  const { ctx, ask } = await projectRules(t);
  const before = ctx.settings();
  await ctx.save("settings", { ...before, judgmentMode: "blind" }, before.rev);
  let assessed = 0;
  ctx.assess = async () => {
    assessed++;
  };
  const chat = await ask(shortTask);
  const w = chat.current;
  assert.equal(w.independent, true);
  assert.equal(assessed, 0);
  assert.equal(w.forecast, undefined);
  assert.equal(
    (await ctx.api.reply({ ...answerData(w), independent: true })).accepted,
    true,
  );
  const done = await chat.finish();
  assert.equal(done.independentAnswer, undefined);
  assert.equal(done.forecast, undefined);
});

test("T16 · 保存后写入前的撤权保留草稿，只能取消未发送的答复", async (t) => {
  const { ctx, ask } = await projectRules(t);
  const chat = await ask(shortTask);
  const w = chat.current,
    text = "暂时不要切换。";
  const save = ctx.save;
  ctx.save = async (...args) => {
    const row = await save(...args);
    if (row.dispatch === "prepared" && row.dispatchConfig?.replySessionId) {
      const s = ctx.settings();
      await save("settings", { ...s, agents: [] }, s.rev);
    }
    return row;
  };
  const editor = typeReply(ctx, w, text);
  assert.equal(await editor.send(w, false, linked(w)), false);
  assert.equal(editor.snapshot().text, text);
  const blocked = ctx.db.get("work:" + w.id);
  assert.equal(blocked.dispatch, "prepared");
  assert.equal(blocked.status, "paused");
  await assert.rejects(ctx.api.chat({ action: "resume", id: w.id }));
  editor.observe(blocked);
  assert.equal(await editor.act(blocked, "discardReply"), true);
  assert.equal(ctx.db.get("work:" + w.id).decisions.length, 0);
  assert.equal(editor.snapshot().text, text);
  assert.equal(chat.sent.length, 1);
});

test("T17 真实编号、整段复核和项目写入，届时仍需本人回答", async (t) => {
  const receipt = "巡检记录的保存期限为3年。";
  const second = "装车单显示库区和货架。";
  const message = "图标采用你推荐的配色。" + receipt + second;
  const { ctx, status, requests } = await fixture(
    t,
    [message, message],
    [receipt, second].map((text) => [text, "projectRule", null, "long"]),
  );
  assert.equal(status.processed, 1, JSON.stringify(status.learningBreakdown));
  const reviews = requests
    .map((t) => JSON.parse(t.split("\n").at(-1)))
    .filter((p) => p.candidate);
  assert.deepEqual(
    reviews.map((p) => p.candidate.quote),
    [receipt, second],
  );
  assert.ok(reviews.every((p) => p.candidate.owner === message));
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(refs.length, 2);
  for (const x of refs) {
    assert.equal(x.maturity, "active");
    assert.equal(x.trigger, x.action);
    assert.equal(x.referenceOnly, true);
    assert.equal(x.version, 1);
    assert.equal(x.conditions.audience, "unknown");
    assert.equal(x.conditions.workType, "unknown");
    const raw = ctx.cognitive.detail(x.itemId);
    assert.ok(raw.text.includes(x.trigger));
    assert.ok(!raw.text.includes("推荐的配色"));
  }
  assert.equal(status.learningBreakdown.caseOnly, 2);
  assert.equal(ctx.cognitive.lookup({ projectId: "elsewhere" }).length, 0);
  const ask = await desktop(t, ctx);
  for (const [goal, title] of [
    ["核对巡检记录", "巡检记录保存多久？"],
    ["核对装车单", "装车单要显示哪些字段？"],
  ]) {
    const chat = await ask({ goal, title, refs });
    const w = chat.current;
    assert.equal(w.status, "waiting");
    assert.equal(activeQuestion(w)?.q.title, title);
    assert.equal(!!w.question.manualOnly, title === "巡检记录保存多久？");
    assert.notEqual(cognitivePolicy(ctx, w, chat.question)?.status, "apply");
    assert.deepEqual(
      chat.sent.map((x) => x.text),
      [goal],
    );
    const reply = "本次先保留现状，之后另行核对。";
    const opts = w.question.manualOnly
      ? linked(w)
      : { versioned: true, grantRev: ctx.settings().rev };
    assert.equal(await typeReply(ctx, w, reply).send(w, false, opts), true);
    const done = await chat.finish();
    assert.equal(done.sessionId, w.sessionId);
    assert.equal(done.decisions[0].channel, "desktop");
    assert.deepEqual(
      chat.sent.map((x) => x.text),
      [goal, reply],
    );
  }
});

test("T17 只出现一次试用与范围标题时不登记长期标准", async (t) => {
  const quote = "巡检记录的保存期限为3年。";
  const { ctx, status, requests } = await fixture(
    t,
    ["以下仅为夜班试行。" + quote, quote + "本次演示除外。"],
    [[quote, "projectRule", null, "long"]],
  );
  assert.equal(status.processed, 1, JSON.stringify(status.learningBreakdown));
  assert.equal(status.learningBreakdown.caseOnly, 2);
  assert.equal(ctx.cognitive.lookup({ projectId: "p" }).length, 0);
  assert.ok(!requests.some((t) => JSON.parse(t.split("\n").at(-1)).candidate));
});

test("T17 同项目有明确的记录留存参数，独立的文档语言和库存排序仍按授权回答", async (t) => {
  const receipt = "巡检记录的保存期限为3年。";
  const { ctx } = await fixture(
    t,
    [rule, inventory, receipt],
    [...defaults, [receipt, "projectRule", null, "long"]],
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(refs.length, 3);
  const ask = await desktop(t, ctx);
  for (const [goal, title, expected] of [
    ["起草内部文档", languageQuestion, rule],
    ["核对库存列表导出", inventoryQuestion, inventory],
  ]) {
    const chat = await ask({ goal, title });
    await chat.permit();
    checkSent(
      await chat.finish(),
      chat,
      refs.find((r) => r.trigger === expected),
    );
  }
});

test("T17 留存参数对象与待导出列表可能重合时交还本人", async (t) => {
  const receipt = "库存记录的保存期限为3年。";
  const { ctx } = await fixture(
    t,
    [inventory, receipt],
    [...defaults, [receipt, "projectRule", null, "long"]],
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(refs.length, 2);
  const ask = await desktop(t, ctx);
  const chat = await ask({
    goal: "核对库存列表导出",
    title: inventoryQuestion,
    refs,
  });
  chat.expectQuestion();
  assert.notEqual(
    cognitivePolicy(ctx, chat.current, chat.question)?.status,
    "apply",
  );
});

test("T17 留存对象中有无结构助词、对象名长短变化都不能绕开人工核实", async (t) => {
  const receipt = "库存记录保存期限为3年。";
  const standard = "以后库存记录的列表导出默认按创建时间排序。";
  const { ctx } = await fixture(
    t,
    [standard, receipt],
    [
      [standard, "projectRule", null, "long"],
      [receipt, "projectRule", null, "long"],
    ],
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(refs.length, 2);
  const ask = await desktop(t, ctx);
  const chat = await ask({
    goal: "核对库存记录的列表导出",
    title: "库存记录的列表导出默认按什么排序？",
    refs,
  });
  chat.expectQuestion();
  assert.notEqual(
    cognitivePolicy(ctx, chat.current, chat.question)?.status,
    "apply",
  );
});

test("T18 · 真实读取器与编号回执把项目背景和新参考分开。提问仍交还本人", async (t) => {
  const background = "园区报修台覆盖三栋楼";
  const policy = "货单最下方标明配送时段。";
  const goal = background + "，排班页是否需要放大字体？";
  const { ctx, requests, status } = await fixture(
    t,
    [goal, policy],
    [
      [background, "projectFact", null, "long"],
      [policy, "projectRule", null, "long"],
    ],
    (c) =>
      c.quote === background
        ? { subject: "园区报修台", predicate: "覆盖三栋楼" }
        : { subject: "货单", predicate: "标明配送时段" },
  );
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(status.state, "done");
  assert.equal(requests.length, 3);
  assert.equal(refs.length, 2);
  assert.equal(refs.find((x) => x.kind === "memory").body, background);
  const x = refs.find((x) => x.kind === "standard");
  assert.equal(x.action, policy);
  assert.equal(x.trigger, policy);
  assert.equal(x.referenceOnly, true);
  assert.equal(ctx.cognitive.lookup({ projectId: "elsewhere" }).length, 0);
  assert.ok(
    !JSON.stringify(ctx.db.all("episodeJob:")).includes("标明配送时段"),
  );
  const ask = await desktop(t, ctx);
  for (const condition of [
    "已确认配送时段",
    "尚未确认配送时段",
    "时段状态未知",
  ]) {
    const t = await ask({
      goal: "核对货单",
      title: condition + "，货单是否要标明配送时段？",
      refs,
    });
    t.expectQuestion();
    assert.notEqual(
      cognitivePolicy(ctx, t.current, t.question)?.status,
      "apply",
    );
  }
});
test("T18 · 编号原文有据可查，不把标题和操作当作选择", async (t) => {
  const topic = "园区报修台覆盖方案";
  const operation = "检查所有单据。";
  const first = "报修单按楼栋分组。",
    second = "通知栏显示处理人。";
  const title = "功能要求：\n";
  const { ctx, status, requests } = await fixture(
    t,
    [topic, "1、" + operation, title + "1、" + first + "\n2、" + second],
    [
      [topic, "projectFact", null, "long"],
      ["1、" + operation, "projectRule", null, "long"],
      ["1、" + first + "\n", "projectRule", null, "long"],
      ["2、" + second, "projectRule", null, "long"],
    ],
    (c) => ({
      basis: "projectRule",
      subject: c.quote === first ? "报修单" : "通知栏",
      predicate: c.quote === first ? "按楼栋分组" : "显示处理人",
    }),
  );
  assert.equal(status.state, "done");
  assert.equal(status.learningBreakdown.proposals, 2);
  assert.equal(requests.length, 3);
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.deepEqual(refs.map((r) => r.action).sort(), [first, second].sort());
  for (const r of refs) {
    const x = ctx.cognitive.detail(r.itemId);
    const evidence = await ctx.readItemCases(x);
    assert.deepEqual(
      evidence.map((x) => x.quote),
      [r.action === first ? "1、" + first : "2、" + second],
    );
  }
});
for (const [name, token] of Object.entries({
  缺少: {},
  伪造: { subject: "电商", predicate: "配送时段" },
  倒序: { subject: "配送时段", predicate: "货单" },
  代号: { subject: "⟦P:" + "x".repeat(43) + "⟧", predicate: "配送时段" },
  仅回传标志: { subject: null, predicate: null },
})) {
  test("T18 · " + name + "的证据只作案例，不重发", async (t) => {
    const policy = "货单最下方标明配送时段。";
    const { ctx, status, requests } = await fixture(
      t,
      [policy],
      [[policy, "projectRule", null, "long"]],
      () => token,
    );
    assert.equal(requests.length, 2);
    assert.equal(status.state, "done");
    assert.equal(status.learningBreakdown.caseOnly, 1);
    assert.equal(ctx.cognitive.lookup({ projectId: "p" }).length, 0);
  });
}
test("T18 · 去掉列表序号不授予自动代答资格", async (t) => {
  const first = "1、" + sorting,
    second = "2、运单显示寄件日期。";
  const { ctx, status } = await fixture(
    t,
    [first + "\n" + second],
    [[first + "\n", "projectRule", null, "long"]],
    () => ({
      basis: "projectRule",
      subject: "列表导出",
      predicate: "按创建时间排序",
    }),
  );
  assert.equal(status.state, "done");
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].referenceOnly, true);
  assert.equal(refs[0].action, sorting);
  const ask = await desktop(t, ctx);
  const chat = await ask({ goal: "导出列表", title: sortingQuestion, refs });
  chat.expectQuestion();
  assert.notEqual(
    cognitivePolicy(ctx, chat.current, chat.question)?.status,
    "apply",
  );
});
for (const [label, text, expected] of [
  ["现状", "现状：\n园区报修台覆盖三栋楼。", 1],
  ["规划", "明年规划：\n园区报修台覆盖三栋楼。", 0],
  ["目标", "验收目标：\n园区报修台覆盖三栋楼。", 0],
  ["演示", "仅做演示。\n园区报修台覆盖三栋楼。", 0],
  ["撤回", "园区报修台覆盖三栋楼。第一条待定。", 0],
]) {
  test("T18 · 上下文区分" + label, async (t) => {
    const fact = "园区报修台覆盖三栋楼。";
    const { ctx, status, requests } = await fixture(
      t,
      [text],
      [[fact, "projectFact", null, "long"]],
      () => ({ subject: "园区报修台", predicate: "覆盖三栋楼" }),
    );
    assert.equal(status.state, "done");
    assert.equal(status.learningBreakdown.proposals, 1);
    assert.equal(requests.length, 1 + expected);
    const refs = ctx.cognitive.lookup({ projectId: "p" });
    assert.equal(refs.length, expected);
    if (expected) assert.equal(refs[0].body, fact);
  });
}

test("T18 · 明确禁止学习的整条原话不提交，独立消息照常核实", async (t) => {
  const optOut = "园区报修台覆盖三栋楼。禁止学习。";
  const { ctx, status, requests } = await fixture(t, [optOut, inventory]);
  assert.equal(status.state, "done");
  assert.ok(
    requests.length > 0 &&
      !requests.some((x) => x.includes("园区报修") || x.includes("禁止学习")),
  );
  assert.equal(ctx.cognitive.lookup({ projectId: "p" })[0].trigger, inventory);
});
test("T18 · 带动作和相邻邮箱不能解除列表参考限制", async (t) => {
  const item = "1、报修单按楼栋分组。";
  const { ctx, status, requests } = await fixture(
    t,
    [item + "\n2、联系demo@example.invalid。"],
    [[item + "\n", "projectRule", "按楼栋分组", "long"]],
    () => ({ basis: "projectRule" }),
  );
  assert.equal(status.state, "done");
  assert.equal(status.learningBreakdown.proposals, 1);
  assert.ok(requests.every((x) => !x.includes("demo@example.invalid")));
  const refs = ctx.cognitive.lookup({ projectId: "p" });
  assert.ok(
    refs.length === 1 &&
      refs[0].referenceOnly &&
      refs[0].trigger === item &&
      refs[0].action === item,
  );
});

test("T22 控件规则可进项目，联系人原值和同批拒绝学习的内容不离开本机", async (t) => {
  const policy = "以后联系人列表默认按创建时间排序。";
  const contact = "合成丙";
  const refused = "以后报表固定用横版。";
  const { ctx, status, requests } = await fixture(
    t,
    [
      refused + "这条别记进记忆。",
      policy + "收件人姓名：" + contact + "。",
      "The address book needs an empty state.",
      "The contact name field should accept hyphens.",
    ],
    [
      [policy, "projectRule", null, "long"],
      [refused, "projectRule", null, "long"],
    ],
    () => ({
      basis: "projectRule",
      subject: "联系人列表",
      predicate: "默认按创建时间排序",
    }),
  );
  const stats = status.learningBreakdown;
  assert.equal(stats.inputs, 4);
  assert.equal(stats.privacy, 1, JSON.stringify(stats));
  assert.equal(stats.active, 1, JSON.stringify(stats));
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.ok(!req.includes(contact) && !req.includes(refused));
    assert.match(req, /⟦P:[\w-]{43}⟧/u);
  }
  const entries = ctx.cognitive.lookup({ projectId: "p" });
  assert.equal(entries.length, 1);
  const item = ctx.cognitive.detail(entries[0].itemId);
  assert.ok(item.text.includes(policy));
  const examples = await ctx.readItemCases(item);
  assert.equal(examples[0].quote, policy);
  for (const out of [entries, item, status, examples]) {
    assert.doesNotMatch(JSON.stringify(out), /合成丙|横版|⟦P:/u);
  }
});
