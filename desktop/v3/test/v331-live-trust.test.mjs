import assert from "node:assert/strict";
import test from "node:test";
import {
  anchorEvent,
  extractionPrompt,
  splitExtraction,
} from "../episode-consolidator.mjs";
import { workEvents } from "../learning-live.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { installLearningProviders } from "../learning-providers.mjs";

const at = 1785000000000;
const user = (id, text, extra) => ({ id, by: "你", at, text, ...extra });
const agent = (id, text, extra) => ({ id, by: "Codex", at, text, ...extra });
const work = (messages, decisions = []) => ({
  id: "w",
  rev: 1,
  native: true,
  agent: "Codex",
  messages,
  decisions,
});
const example = user("u", "合成演示内容", {
  origin: "unverified",
  ownerVerified: false,
});

// Enroll through the desktop API. The journal, model probe and receiving peer
// stay in memory. Only openInput can release a page to the peer.
async function enroll(t, initial, beforeOpen) {
  const rows = new Map([["work:w", initial]]);
  const received = [];
  let calls = 0;
  const ctx = {
    api: {},
    db: {
      get: (key) => rows.get(key),
      all: (prefix) =>
        [...rows].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v),
    },
    async save(key, value, rev = 0) {
      assert.equal(rows.get(key)?.rev ?? 0, rev);
      const row = structuredClone({ ...value, rev: rev + 1 });
      rows.set(key, row);
      return row;
    },
    providers: {
      Codex: {
        probe: async () => ({
          available: true,
          account: "fixture",
          learningModels: [{ model: "fixture", efforts: ["low"] }],
        }),
        run: assert.fail,
      },
    },
    async analyzeLearning(req) {
      const sessionId = "peer-" + ++calls;
      beforeOpen?.(rows.get("work:w"));
      const prompt = await req.openInput({ ...req, sessionId, isolated: true });
      const data = JSON.parse(prompt.split("\n").at(-1));
      received.push(data);
      const coverage = data.events.map((e) => e.ref);
      return { sessionId, text: JSON.stringify({ coverage, candidates: [] }) };
    },
  };
  installLearningProviders(ctx);
  const service = await installEpisodeLearning(ctx, { separateView: false });
  t.after(() => service.close());
  const [{ plan }] = await ctx.api.learningProviders();
  await ctx.api.workStudy({
    action: "enroll",
    workId: initial.id,
    rev: initial.rev,
    processorPlan: plan,
    confirm: true,
  });
  await service.idle();
  return {
    received,
    calls: () => calls,
    jobs: () => ctx.db.all("episodeJob:"),
    async append(...messages) {
      const w = rows.get("work:w");
      await ctx.save(
        "work:w",
        { ...w, messages: [...w.messages, ...messages] },
        w.rev,
      );
      await service.idle();
    },
  };
}

test("实时原文保留来源和否定标记，分页与强行构造的发送页都拒绝", () => {
  const denied = [
    example,
    ...[
      { origin: "unverified", ownerVerified: true },
      { origin: "owner", ownerVerified: false },
      { origin: "native" },
      { copied: true },
      { origin: "owner", imported: true },
      { origin: "desktop", ownerVerified: true, autoReply: true },
      { requiresConfirmation: true },
      { requiresApproval: true },
      { isOwner: false },
      { unverified: true },
      { author: "assistant" },
      { forwarded: true },
      { pasted: true },
      { fromHistory: true },
      { textElements: [{}] },
    ].map((extra, i) => user("m" + i, "合成片段" + i, extra)),
  ];
  const events = workEvents(work(denied));
  assert.equal(events.length, denied.length);
  const anchors = events.map(anchorEvent);
  for (const [i, row] of denied.entries()) {
    for (const key of ["origin", "ownerVerified", "copied", "imported"])
      if (key in row)
        assert.equal(events[i][key], row[key], row.id + " " + key);
    assert.equal(anchors[i].trusted, false, row.id);
    assert.throws(
      () =>
        extractionPrompt(events, anchors, [
          { index: i, start: 0, end: anchors[i].length },
        ]),
      { code: "private" },
    );
  }
  assert.deepEqual(splitExtraction(events, anchors, 8192), {
    pages: [],
    withheld: denied.map((_, i) => i),
  });
});

test("授权后只有未核实、复制和导入回答时不生成页、不调用 peer", async (t) => {
  const f = await enroll(
    t,
    work([
      example,
      agent("q", "合成问题选哪个？"),
      user("a", "A", { copied: true }),
      user("b", "合成导入段落。".repeat(600), { imported: true }),
    ]),
  );
  assert.equal(f.calls(), 0);
  assert.deepEqual(f.received, []);
  assert.deepEqual(
    f.jobs().map((j) => j.pages),
    [[]],
  );
  assert.deepEqual(f.jobs()[0].withheld, [0, 2, 3]);
});

test("混合页和授权后增量只传可信原文及本人选择需要的问题", async (t) => {
  const f = await enroll(
    t,
    work([
      example,
      agent("bad", "无关合成问题？"),
      user("copy", "A", { copied: true }),
      user("ok", "正常合成聊天"),
      agent("good", "合成版式怎么选？"),
      user("pick", "B", { origin: "native", ownerVerified: true }),
    ]),
  );
  await f.append(
    agent("import", "导入合成问题？", { imported: true }),
    user("reply", "A"),
    agent("unknown", "未核实的合成问题？", { origin: "unverified" }),
    user("reply2", "B"),
    user("next", "继续正常合成聊天", { origin: "owner" }),
  );
  assert.deepEqual(
    f.received.map((p) => p.context),
    [[], []],
  );
  assert.deepEqual(
    f.received.map((p) => p.events.map((e) => [e.actor, e.text])),
    [
      [
        ["owner", "正常合成聊天"],
        ["assistant", "合成版式怎么选？"],
        ["owner", "B"],
      ],
      [
        ["owner", "A"],
        ["owner", "B"],
        ["owner", "继续正常合成聊天"],
      ],
    ],
  );
});

test("决策与消息任一侧的否定标记均有效，保留本人点选的卡片", async (t) => {
  const choice = (id, extra) => ({
    id,
    title: "合成问题" + id + "？",
    at,
    revision: 1,
    options: [
      { id: "A", title: "单栏" },
      { id: "B", title: "双栏" },
    ],
    answer: "单栏",
    answerId: "msg-" + id,
    selectedOptionId: "A",
    choiceIndex: 0,
    channel: "desktop",
    ...extra,
  });
  const decisions = [
    choice("copied", { copied: true }),
    choice("foreign", { origin: "unverified", ownerVerified: false }),
    choice("import"),
    choice("linked"),
    choice("clean", { channel: "feishu" }),
  ];
  const messages = decisions.map((q) =>
    user(q.id === "linked" ? "different-id" : q.answerId, q.answer, {
      questionId: q.id === "import" ? undefined : q.id,
      channel: q.channel,
      by: q.id === "clean" ? "PAtrick" : "你",
      imported: q.id === "import",
      copied: q.id === "linked",
    }),
  );
  const f = await enroll(t, work(messages, decisions));
  assert.equal(f.received.length, 1);
  assert.deepEqual(f.received[0].context, []);
  assert.deepEqual(
    f.received[0].events.map((e) => e.text),
    ["合成问题clean？", "单栏"],
  );
  assert.deepEqual(
    f.received[0].events[0].options.map((o) => o.id),
    ["A", "B"],
  );
});

test("发送前仅复制标记改变也会使旧页失效", async (t) => {
  const f = await enroll(t, work([user("ok", "合成待复核内容")]), (w) => {
    w.messages[0].copied = true;
  });
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.received, []);
  assert.equal(f.jobs()[0].reason, "source");
});
