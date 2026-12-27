import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { nativeObservation } from "../chat-observe.mjs";

const goal = "  早上好。\n```js\nlet n = 1;\n```\n原样回答🙂  ";
async function fixture(t, respond, agents = ["Codex"]) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "native-test-")));
  let app;
  const texts = [],
    opened = [];
  const providers = Object.fromEntries(
    agents.map((agent) => [
      agent,
      {
        async probe() {
          return { available: true, model: "m", models: ["m"], account: agent };
        },
        async openSession({ cwd, sessionId }) {
          opened.push({ agent, cwd });
          assert.ok(cwd.startsWith(dir + "/attempt-"));
          const sid = sessionId || randomUUID();
          return {
            sessionId: sid,
            close() {},
            async send(input) {
              await input.onWriting();
              texts.push(input.text);
              await input.onAccepted({
                sessionId: sid,
                turnId: "turn-" + texts.length,
              });
              return respond(input, agent, texts.length);
            },
          };
        },
      },
    ]),
  );
  const start = () => runtime({ dir, changed() {}, providers });
  t.after(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });
  app = await start();
  const api = app.api;
  await api.preferences({
    ...api.snapshot().settings,
    agents,
    policy: "不能拼到首条的偏好",
  });
  await api.probe();
  const id = randomUUID();
  await api.draft({ id, text: goal });
  const status = () => app.api.snapshot().works.find((w) => w.id === id);
  const until = async (fn) => {
    for (let n = 0; n < 200; n++) {
      const w = status();
      if (fn(w)) return w;
      await wait(15);
    }
    const r = status();
    throw Error(
      "Timed out: " +
        JSON.stringify([r?.phase, r?.status, r?.dispatch, r?.warning]),
    );
  };
  const call = (d) => app.api.chat({ id, ...d });
  const send = (text = goal, requestId = randomUUID()) =>
    call({ action: "send", text, requestId });
  return {
    api,
    id,
    until,
    call,
    send,
    texts,
    opened,
    status,
    async restart() {
      await app.close();
      app = await start();
      await app.api.probe();
    },
  };
}
test("raw Codex text, same-id duplicate and queued edits use one connection; receipt is separate", async (t) => {
  const defer = Promise.withResolvers();
  const a = await fixture(t, async (input, agent, n) => {
    if (n === 1) await defer.promise;
    input.onText("回答");
    return { text: "回答" + n };
  });
  const nonce = randomUUID();
  await Promise.all([a.send(goal, nonce), a.send(goal, nonce)]);
  await assert.rejects(a.send("不同正文", nonce), /发送标识/);
  await assert.rejects(
    a.call({
      action: "send",
      requestId: nonce,
      text: goal,
      attachments: [{ name: "altered.md", text: "altered" }],
    }),
    /附件/,
  );
  await a.until((w) => w.dispatch === "accepted");
  await a.send("第一条", "second");
  await a.send("删掉", "third");
  await a.call({ action: "remove", queueId: "third" });
  await assert.rejects(a.send("删掉", "third"), /队列移除/);
  await a.call({ action: "edit", queueId: "second", text: "  编辑后\n" });
  defer.resolve();
  const w = await a.until(
    (x) => x.status === "waiting" && x.messages.length === 4,
  );
  assert.deepEqual(a.texts, [goal, "  编辑后\n"]);
  assert.equal(a.opened.length, 1);
  assert.equal(w.messages[0].text, goal);
  assert.equal(w.phase, "chat");
  assert.ok(!w.verdict);
  await a.call({ action: "review" });
  const pending = a.status();
  assert.equal(pending.phase, "accept");
  await a.api.accept({
    id: a.id,
    rev: pending.rev,
    digest: pending.report.digest,
    decision: "approve",
  });
  assert.equal(a.status().verdict.passed, true);
});
test("Antigravity tool waits for exact option, stale, text and duplicate approval cannot answer", async (t) => {
  const a = await fixture(
    t,
    async (input) => {
      const decision = await input.onRequest({
        id: 14,
        title: "写副本",
        kind: "permission",
        options: [{ id: "no", label: "拒绝" }],
      });
      assert.deepEqual(decision, { optionId: "no" });
      return { text: "未执行" };
    },
    ["Antigravity"],
  );
  await a.send();
  const { request } = await a.until((w) => w.request);
  const action = { action: "answer", requestId: request.id };
  await assert.rejects(a.call({ ...action, text: "yes" }));
  await assert.rejects(a.call({ ...action, optionId: "all" }));
  await a.call({ ...action, optionId: "no" });
  await assert.rejects(a.call({ ...action, optionId: "no" }));
  await a.until((w) => w.dispatch === "settled");
});
test("unknown after pipe write is frozen across restart; explicit abandon cannot resend", async (t) => {
  const a = await fixture(t, async () => {
    throw Error("disconnect");
  }, ["Codex", "Antigravity"]);
  await a.send();
  await a.until((w) => w.uncertain);
  await a.restart();
  await assert.rejects(a.call({ action: "resume" }));
  await assert.rejects(a.send("again"));
  await a.call({ action: "abandon" });
  assert.equal(a.status().status, "stopped");
  assert.deepEqual(a.texts, [goal]);
});
test("cancel is a barrier before subsequent queue entries", async (t) => {
  const a = await fixture(t, async ({ signal }, agent, n) => {
    if (n === 1) {
      if (!signal.aborted)
        await new Promise((r) =>
          signal.addEventListener("abort", r, { once: true }),
        );
      return { cancelled: true };
    }
    return { text: "done" };
  });
  await a.send();
  await a.until((w) => w.dispatch === "accepted");
  await a.send("next");
  await a.call({ action: "stop", generation: a.status().generation });
  const r = await a.until((w) => w.status === "paused");
  assert.equal(r.queue.length, 1);
  assert.equal(a.texts.length, 1);
  await a.call({ action: "resume" });
  await a.until((w) => w.status === "waiting");
  assert.deepEqual(a.texts, [goal, "next"]);
});
test("only terminal question becomes a card, owner answer is submitted once with exact text", async (t) => {
  const a = await fixture(t, async (input, agent, n) => {
    input.onText("你确定？");
    return { text: n === 1 ? "需要哪天的日期？" : "明白。" };
  });
  await a.send();
  const w = await a.until((w) => w.question);
  assert.deepEqual(w.context, []);
  assert.equal(w.generation, 2);
  const d = {
    id: a.id,
    generation: w.generation,
    questionId: w.question.id,
    revision: w.question.revision,
    text: "  明天\n",
  };
  const results = await Promise.allSettled([
    a.api.reply(d),
    a.api.reply({ ...d, text: "重复", channel: "feishu" }),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  await a.until((w) => w.messages.length === 4);
  assert.deepEqual(a.texts, [goal, d.text]);
});

test("native revision stays in the originally accepted thread and invalidates the old receipt", async (t) => {
  const a = await fixture(t, async (_input, _agent, n) => ({
    text: "结果第" + n + "版",
  }));
  await a.send();
  await a.until((w) => w.dispatch === "settled");
  await a.call({ action: "review" });
  const r = a.status();
  const snapshot = { id: r.id, rev: r.rev, digest: r.report.digest };
  const feedback = "  只改第二段。\n";
  await a.api.accept({ ...snapshot, decision: "revise", feedback });
  const updated = await a.until(
    (w) => w.dispatch === "settled" && w.revisions === 1,
  );
  assert.deepEqual(a.texts, [goal, feedback]);
  assert.equal(updated.messages[2].by, "你");
  assert.equal(updated.sessionId, r.sessionId);
  assert.equal(a.opened.length, 1);
  await assert.rejects(a.api.accept({ ...snapshot, decision: "approve" }));
  await a.call({ action: "review" });
  assert.notEqual(a.status().report.digest, snapshot.digest);
});

test("a missing or unrelated rule starts comparison, a conflict or an invalid review never does", async () => {
  for (const issue of [
    "empty",
    "unrelated",
    "conditions",
    "conflict",
    "changed",
    "invalid",
  ]) {
    const start = {
      id: "card",
      rev: 7,
      generation: 5,
      native: true,
      dispatch: "settled",
      settingsRev: 1,
      goal: "比较检索方案",
      messages: [],
    };
    let current = start,
      investigations = 0;
    await nativeObservation(
      {
        db: { get: () => current },
        settings: () => ({ rev: 1 }),
        assess: async () => ({ issue }),
        save: async (_key, row, rev) => {
          assert.equal(rev, 7);
          current = { ...row, rev: 8 };
          return current;
        },
        investigateNative: async (w) => {
          assert.equal(w.generation, 6);
          investigations++;
        },
      },
      start,
      "应选择哪一种索引方案？",
    );
    assert.equal(current.generation, 6);
    assert.equal(
      investigations,
      ["empty", "unrelated", "conditions"].includes(issue) ? 1 : 0,
      issue,
    );
  }
});
test("an owner's later message wins while assessment is pending", async () => {
  const start = {
    id: "owner",
    rev: 7,
    generation: 4,
    native: true,
    dispatch: "settled",
    settingsRev: 1,
    messages: [],
  };
  let current = start;
  await nativeObservation(
    {
      db: { get: () => current },
      settings: () => ({ rev: 1 }),
      assess: async () => {
        current = { ...start, rev: 8 };
        return { issue: "empty" };
      },
      save: async () => assert.fail("stale question committed"),
      investigateNative: async () => assert.fail("stale research started"),
    },
    start,
    "应选择哪一种方案？",
  );
});

test("automatic reply uses the persisted question generation, not the observed turn", async () => {
  const start = {
    id: "owner",
    rev: 7,
    generation: 4,
    native: true,
    dispatch: "settled",
    settingsRev: 1,
    messages: [],
    roots: [],
    ids: {},
  };
  let current = start,
    received;
  await nativeObservation(
    {
      dir: tmpdir(),
      db: { get: () => current },
      settings: () => ({ rev: 1 }),
      assess: async () => ({ answer: "25 行" }),
      save: async (_key, row) => {
        current = { ...row, rev: 8 };
        return current;
      },
      advise: () => ({ auto: true, text: "25 行" }),
      answerNative: async (input, advice) => {
        received = { input, advice };
      },
    },
    start,
    "每页显示多少条？",
  );
  assert.equal(received.input.generation, 5);
  assert.equal(received.input.generation, current.generation);
  assert.equal(received.input.questionId, current.question.id);
  assert.equal(received.advice.text, "25 行");
});

test("original native turn remains verbatim while local related items require scope and recipient, disappear on opt-out", async (t) => {
  const a = await fixture(t, async (input) => {
    input.onText("已收到。");
    return { text: "已收到。" };
  });
  const x = await a.api.item({
    action: "create",
    kind: "memory",
    global: true,
    text: "我偏好周报先写结论。",
    topic: "周报",
    agents: ["Codex"],
  });
  const query = () => a.api.item({ action: "related", workId: a.id });
  assert.deepEqual(await query(), []);
  const text = "请准备周报";
  await a.api.draft({ id: a.id, text });
  await a.send(text);
  await a.until((w) => w.status === "waiting");
  assert.deepEqual(a.texts, [text]);
  assert.deepEqual(
    (await query()).map((i) => i.id),
    [x.id],
  );
  await a.api.preferences({
    ...a.api.snapshot().settings,
    judgmentMode: "blind",
  });
  assert.deepEqual(await query(), []);
  await a.api.preferences({
    ...a.api.snapshot().settings,
    judgmentMode: "auto",
    agents: [],
  });
  assert.deepEqual(await query(), []);
});
