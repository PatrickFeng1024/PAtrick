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
    get api() {
      return app.api;
    },
    providers,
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

test("V3.2 freezes queued destinations, answers on original session and only switches on acceptance", async (t) => {
  const ready = Promise.withResolvers();
  const a = await fixture(
    t,
    async (input, agent, n) => {
      if (n === 1) {
        await ready.promise;
        const answer = await input.onRequest({
          kind: "question",
          id: "native",
          title: "日期",
          allowText: true,
          options: [],
        });
        assert.deepEqual(answer, { text: " 明天\n" });
      }
      return { text: "ok " + n };
    },
    ["Codex", "Antigravity"],
  );
  await a.send();
  await a.until((w) => w.dispatch === "accepted");
  await a.send("旧端", "queued");
  await a.call({ action: "select", manual: "Antigravity", model: "m" });
  await a.send("新端", "switched");
  assert.equal(a.status().agent, "Codex");
  assert.deepEqual(
    a.status().queue.map((l) => l.requestedConfig.agent),
    ["Codex", "Antigravity"],
  );
  ready.resolve();
  const w = await a.until((w) => w.request);
  const answer = {
    action: "answer",
    rev: w.rev,
    generation: w.generation,
    revision: w.request.revision,
    requestId: w.request.id,
    channel: "feishu",
    text: " 明天\n",
  };
  for (const invalid of [{ generation: 0 }, { revision: 0 }, { rev: 0 }])
    await assert.rejects(a.call({ ...answer, ...invalid }));
  await a.call(answer);
  await assert.rejects(a.call(answer));
  const last = await a.until(
    (w) => w.dispatch === "settled" && w.agent === "Antigravity",
  );
  assert.equal(last.requestReceipts[0].channel, "feishu");
  assert.equal(last.requestReceipts[0].generation, w.generation);
  assert.equal(last.requestReceipts[0].revision, w.request.revision);
  assert.deepEqual(
    a.opened.map((x) => x.agent),
    ["Codex", "Antigravity"],
  );
  assert.deepEqual(a.texts, [goal, "旧端", "新端"]);
});

test("V3.2 refuses mobile permission and form replies, including forged stale revisions", async (t) => {
  const a = await fixture(t, async (input) => {
    for (const props of [
      { kind: "permission" },
      { kind: "question", fields: [{ type: "string" }] },
    ]) {
      const r = await input.onRequest({
        ...props,
        title: "request",
        options: [{ id: "no", label: "否" }],
      });
      assert.equal(r.cancelled, true);
    }
    return { text: "OK" };
  });
  await a.send();
  for (const kind of ["permission", "question"]) {
    const w = await a.until((w) => w.request?.kind === kind);
    const d = {
      action: "answer",
      requestId: w.request.id,
      generation: w.generation,
      expectedRev: w.rev,
      revision: w.request.revision,
    };
    await assert.rejects(a.call({ ...d, channel: "feishu", optionId: "no" }));
    await a.call({ ...d, cancelled: true });
  }
  await a.until((w) => w.dispatch === "settled");
});

test("auto fails over once before writing; manual and resumed turns never transfer", async (t) => {
  for (const kind of ["auto", "Codex", "resume"])
    await t.test(kind, async (t) => {
      const a = await fixture(t, async () => ({ text: "ok" }), [
        "Codex",
        "Antigravity",
      ]);
      let original;
      if (kind === "resume") {
        await a.send();
        original = await a.until((w) => w.dispatch === "settled");
        await a.restart();
      }
      const attempts = [];
      a.providers.Codex.openSession = async (options) => {
        attempts.push(options);
        throw Object.assign(Error("不可用"), { code: "OFFLINE" });
      };
      if (kind === "resume") await a.send("  续轮\n");
      else
        await a.call({
          action: "send",
          manual: kind,
          text: goal,
          requestId: "first",
        });
      if (kind === "auto") {
        const w = await a.until((w) => w.dispatch === "settled");
        assert.equal(w.agent, "Antigravity");
        assert.equal(w.fallback, true);
        assert.match(w.reason, /Codex/);
        assert.deepEqual(a.texts, [goal]);
      } else {
        const w = await a.until((w) => w.status === "paused");
        assert.equal(w.dispatch, "prepared");
        assert.equal(w.agent, "Codex");
        assert.equal(attempts[0].sessionId, original?.sessionId);
        assert.equal(a.texts.length, kind === "resume" ? 1 : 0);
        if (kind === "resume") {
          await a.call({ action: "newSession", manual: "Antigravity" });
          await a.until((w) => w.dispatch === "settled");
          assert.deepEqual(a.texts, [goal, "  续轮\n"]);
        }
      }
      assert.equal(attempts.length, 1);
    });
});

test("steer writes serialize, receipts do not settle the main turn and an old generation cannot steer", async (t) => {
  const end = Promise.withResolvers();
  const a = await fixture(t, async () => {
    await end.promise;
    return { text: "done" };
  });
  const original = a.providers.Codex.openSession,
    sent = [];
  a.providers.Codex.openSession = async (opts) => ({
    ...(await original(opts)),
    capabilities: { steer: true },
    async steer(input) {
      await input.onWriting();
      assert.equal(input.expectedTurnId, "turn-1");
      sent.push(input.text);
      await input.onAccepted({ turnId: input.expectedTurnId });
    },
  });
  await a.send();
  const w = await a.until((w) => w.dispatch === "accepted");
  const steer = (text, generation = w.generation) =>
    a.call({ action: "steer", generation, text, requestId: randomUUID() });
  try {
    await assert.rejects(steer("old", 0));
    await Promise.all([steer("1"), steer("2")]);
    assert.deepEqual(sent, ["1", "2"]);
    assert.equal(a.status().dispatch, "accepted");
  } finally {
    end.resolve();
  }
  await a.until((w) => w.dispatch === "settled");
});

test("versioned picker grants bind to work and draft; images keep the exact original text", async (t) => {
  const a = await fixture(t, async (input) => {
    assert.equal(input.attachments[0].mimeType, "image/png");
    assert.equal(input.attachments[0].ref, undefined);
    return { text: "ok" };
  });
  const original = a.providers.Codex.openSession;
  const capabilities = { images: true, attachments: true };
  a.providers.Codex.openSession = async (opts) => ({
    ...(await original(opts)),
    capabilities,
  });
  a.providers.Codex.probe = async () => ({
    available: true,
    account: "Codex",
    model: "m",
    models: ["m"],
    capabilities,
  });
  await a.api.probe();
  const scope = { workId: a.id, draftId: "d", draftRev: 1 };
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==",
    "base64",
  );
  const attachments = await a.api.attachments({
    ...scope,
    action: "import",
    files: [{ name: "a.png", bytes, type: "image/png" }],
  });
  assert.ok(attachments[0].ref, attachments[0].error);
  const command = {
    ...scope,
    action: "send",
    requestId: "first",
    text: goal,
    attachments,
  };
  await assert.rejects(a.call({ ...command, draftId: "other" }));
  await a.call(command);
  await a.until((w) => w.dispatch === "settled");
  await assert.rejects(a.call({ ...command, requestId: "second" }));
  assert.deepEqual(a.texts, [goal]);
});

test("a versioned editor retains a rejected switch and the original accepted session", async (t) => {
  const a = await fixture(t, async () => ({ text: "OK" }), [
    "Codex",
    "Antigravity",
  ]);
  await a.send();
  const first = await a.until((w) => w.dispatch === "settled");
  a.providers.Antigravity.openSession = async () => {
    throw Object.assign(Error("模型不可用"), { code: "MODEL" });
  };
  const result = await a.call({
    action: "send",
    requestId: "switch",
    manual: "Antigravity",
    draftId: "d",
    draftRev: 1,
    text: "  next\n",
  });
  assert.equal(result.accepted, false);
  const w = a.status();
  assert.equal(w.status, "paused");
  assert.equal(w.sessionId, first.sessionId);
  assert.equal(w.agent, "Codex");
  assert.equal(w.messages.at(-1).text, "  next\n");
  assert.deepEqual(a.texts, [goal]);
});

const extraPrompt = "提醒服务要暂停推送吗？";
function association(w) {
  return {
    id: w.id,
    questionId: w.question.id,
    revision: w.question.revision,
    step: 0,
    generation: w.generation,
    expectedRev: w.rev,
    draftId: randomUUID(),
    draftRev: 1,
    grantRev: w.question.grantRev,
    text: "  先等站点确认。\n",
  };
}
async function extraConversation(t, agent = "Codex") {
  const a = await fixture(
    t,
    async (_input, _agent, n) => ({ text: n === 1 ? extraPrompt : "收到。" }),
    [agent],
  );
  await a.send();
  const w = await a.until((w) => w.question?.manualOnly);
  assert.equal(w.phase, "chat");
  assert.equal(w.advice, undefined);
  const data = association(w);
  return { a, w, data };
}

test("T16 · 同一原生问题的结尾复述不能再弹一次", async (t) => {
  const a = await fixture(t, async (input) => {
    await input.onRequest({
      id: 21,
      kind: "question",
      title: extraPrompt,
      allowText: true,
      options: [],
    });
    return { text: "已记录原答复。\n" + extraPrompt };
  });
  await a.send();
  const w = await a.until((row) => row.request);
  await a.call({
    action: "answer",
    requestId: w.request.id,
    text: "这次不用。",
  });
  await a.until((row) => row.dispatch === "settled");
  await a.restart();
  assert.equal(a.status().question, null);
  assert.equal(a.status().requestReceipts.length, 1);
  assert.deepEqual(a.texts, [goal]);
});

test("T16 · 两端只在原生接收回执后确认提交，重启后没有旧题", async (t) => {
  for (const agent of ["Codex", "Antigravity"])
    await t.test(agent, async (t) => {
      const { a, w, data } = await extraConversation(t, agent);
      const open = a.providers[agent].openSession;
      const allowed = Promise.withResolvers();
      const invoked = Promise.withResolvers();
      await a.restart();
      a.providers[agent].openSession = async (options) => {
        assert.equal(options.sessionId, w.sessionId);
        const session = await open(options);
        return {
          ...session,
          async send(input) {
            invoked.resolve();
            await allowed.promise;
            return session.send(input);
          },
        };
      };
      let resolved = false;
      const receipt = a.api.reply(data).finally(() => {
        resolved = true;
      });
      try {
        await Promise.race([invoked.promise, receipt]);
        assert.equal(resolved, false);
        assert.equal(a.status().dispatch, "prepared");
      } finally {
        allowed.resolve();
      }
      assert.equal((await receipt).accepted, true);
      const done = await a.until((x) => x.dispatch === "settled");
      assert.equal(done.sessionId, w.sessionId);
      assert.equal(done.messages.at(-2).text, data.text);
      await a.restart();
      await assert.rejects(a.api.reply(data));
      assert.deepEqual(a.texts, [goal, data.text]);
    });
});
test("T16 · 未写入的关联答复只能恢复原会话，撤权或改变配置后禁止转投", async (t) => {
  for (const mode of ["resume", "settings", "swapped", "unknown"])
    await t.test(mode, async (t) => {
      const { a, w, data } = await extraConversation(t);
      await a.restart();
      const original = a.providers.Codex.openSession;
      a.providers.Codex.openSession = async (options) => {
        if (mode === "swapped")
          return original({ ...options, sessionId: "another-thread" });
        if (mode === "unknown")
          return {
            ...(await original(options)),
            async send(input) {
              await input.onWriting();
              throw Error("disconnect");
            },
          };
        throw Error("断线");
      };
      const receipt = await a.api.reply(data);
      assert.equal(receipt.accepted, false);
      const paused = await a.until((row) => row.status === "paused");
      assert.equal(paused.uncertain, mode === "unknown");
      assert.equal(
        paused.dispatch,
        mode === "unknown" ? "unknown" : "prepared",
      );
      assert.equal(paused.dispatchConfig.replySessionId, w.sessionId);
      assert.deepEqual(a.texts, [goal]);
      await assert.rejects(a.call({ action: "newSession", manual: "Codex" }));
      await assert.rejects(a.call({ action: "select", manual: "Codex" }));
      a.providers.Codex.openSession = original;
      if (mode === "settings")
        await a.api.preferences({
          ...a.api.snapshot().settings,
          policy: "授权版本已变化",
        });
      await a.restart();
      if (mode === "unknown" || mode === "settings") {
        await assert.rejects(a.call({ action: "resume" }));
        const cancel = {
          action: "discardReply",
          generation: a.status().generation,
          expectedRev: a.status().rev,
        };
        await assert.rejects(
          a.call({ ...cancel, expectedRev: cancel.expectedRev - 1 }),
        );
        if (mode === "unknown") await assert.rejects(a.call(cancel));
        else {
          await a.call(cancel);
          assert.equal(a.status().status, "waiting");
          assert.equal(a.status().decisions.length, 0);
          assert.equal(a.status().messages.length, 2);
          assert.equal(a.status().messages.at(-1).text, extraPrompt);
          await assert.rejects(a.call(cancel));
          await assert.rejects(a.api.reply(data));
        }
        assert.deepEqual(a.texts, [goal]);
      } else {
        await a.call({ action: "resume" });
        const done = await a.until((x) => x.dispatch === "settled");
        assert.equal(done.sessionId, w.sessionId);
        assert.deepEqual(a.texts, [goal, data.text]);
        await assert.rejects(a.call({ action: "resume" }));
      }
    });
});
