import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { openSession } from "../codex-chat.mjs";

const account = createHash("sha256")
  .update(JSON.stringify(["patrick-codex-v1", "demo", "workspace"]))
  .digest("hex");
const message = (text, id = "message") => ({
  id,
  type: "agentMessage",
  phase: "final_answer",
  text,
});
const q = {
  itemId: "item",
  questions: [
    {
      id: "question",
      header: "方向",
      question: "选择方向",
      isOther: true,
      isSecret: false,
      options: [
        { label: "左", description: "往左走" },
        { label: "右", description: "往右走" },
      ],
    },
  ],
};

// Real createRPC, synthetic subprocess. Capture packets at the pipe boundary
// without depending on the developer's CLI, profile, login or network.
async function fixture(t) {
  const root = await fs.mkdtemp(
    join(await fs.realpath(os.tmpdir()), "patrick-chat-test-"),
  );
  const cwd = join(root, "copy");
  await fs.mkdir(cwd);
  const f = {
    root,
    cwd,
    calls: [],
    peers: [],
    turns: [],
    identity: "demo",
    override: {},
    responses: new Map(),
  };
  t.mock.method(os, "platform", () => "darwin");
  t.mock.method(os, "tmpdir", () => root);
  t.after(async () => {
    for (const peer of f.peers) peer.kill();
    await fs.rm(root, { force: true, recursive: true });
  });
  t.mock.method(childProcess, "spawn", (file, args, options) => {
    f.spawn = { file, args, options };
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {
        if (this.exitCode === 0) return;
        this.exitCode = 0;
        this.stdout.end();
        this.emit("exit", 0);
        this.emit("close", 0);
      },
    });
    f.peers.push(child);
    const emit = (p) =>
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...p }) + "\n");
    f.emit = emit;
    child.stdin.on("data", (data) => {
      const m = JSON.parse(data);
      f.calls.push(m);
      const { id, method, params: p } = m;
      const reply = (result) => emit({ id, result });
      switch (method) {
        case undefined:
          return f.responses.get(id)?.resolve(m);
        case "initialize":
          return reply({
            codexHome: options.env.CODEX_HOME,
            userAgent: "patrick/" + (f.version ?? "0.180.0") + " (test)",
          });
        case "initialized":
          return;
        case "account/read":
          return reply({
            account: { type: "chatgpt" },
            userId: f.identity,
            workspaceRouting: { chatgptAccountId: "workspace" },
          });
        case "model/list":
          return reply(
            p.cursor
              ? {
                  data: [
                    { model: "chat", inputModalities: ["text"], ...f.model },
                  ],
                }
              : {
                  data: [
                    { model: "hidden", hidden: true },
                    { model: "default", isDefault: true },
                  ],
                  nextCursor: "page2",
                },
          );
        case "thread/start":
        case "thread/resume": {
          const thread = {
            id: "session",
            cwd: p.cwd,
            environments: [],
            ephemeral: false,
            status: { type: "idle" },
            turns: [],
            ...f.thread,
          };
          f.onOpen?.(emit);
          return reply({
            thread,
            model: p.model,
            cwd: p.cwd,
            modelProvider: "openai",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            instructionSources: [],
            sandbox: { type: "readOnly", networkAccess: false },
            runtimeWorkspaceRoots: [],
            ...f.override,
          });
        }
        case "turn/start": {
          const turnId = "turn" + (f.turns.length + 1),
            threadId = "session";
          const event = (method, params) =>
            emit({ method, params: { threadId, turnId, ...params } });
          const response = (props = {}) =>
            reply({
              turn: { id: turnId, status: "inProgress", items: [], ...props },
            });
          const complete = (items = [], status = "completed", error = null) =>
            emit({
              method: "turn/completed",
              params: { threadId, turn: { id: turnId, status, error, items } },
            });
          const delta = (delta, more = {}) =>
            event("item/agentMessage/delta", {
              itemId: "message",
              delta,
              ...more,
            });
          const request = (
            method,
            params = {},
            id = "request" + f.responses.size,
          ) => {
            const done = Promise.withResolvers();
            f.responses.set(id, done);
            emit({ method, id, params: { threadId, turnId, ...params } });
            return done.promise;
          };
          const turn = { event, p, response, complete, delta, request, turnId };
          f.turns.push(turn);
          return f.start?.(turn) ?? undefined;
        }
        case "turn/interrupt": {
          const error = f.interrupt?.(p);
          return error ? emit({ id, error }) : reply({});
        }
        case "turn/steer":
          if (f.steer) return f.steer({ p, emit, reply, id });
          return reply({ turnId: p.expectedTurnId });
        default:
          throw Error("unexpected request " + method);
      }
    });
    return child;
  });
  f.open = (options) =>
    openSession({
      cwd,
      account,
      model: "chat",
      command: process.execPath,
      ...options,
    });
  f.start = (x) => {
    x.response();
    x.complete([message("OK")]);
  };
  return f;
}

test("one long-lived scoped v2 thread, verbatim starts, no envelope or hidden instructions", async (t) => {
  const f = await fixture(t),
    session = await f.open();
  const events = [];
  const text = ' \t中🙂e\u0301\r\n{"status":"failed","answer":42}\n  ';
  const writing = Promise.withResolvers();
  const result = session.send({
    text,
    onWriting: () => writing.promise,
    onText: (s) => events.push(s),
    onAccepted: (r) => events.push(r),
    developerInstructions: "never",
    outputSchema: {},
  });
  await new Promise((done) => setImmediate(done));
  assert.equal(f.turns.length, 0);
  writing.resolve();
  assert.deepEqual(await result, {
    text: "OK",
    sessionId: "session",
    turnId: "turn1",
  });
  assert.deepEqual(events, [{ sessionId: "session", turnId: "turn1" }, "OK"]);
  await session.send({ text });
  assert.equal(f.peers.length, 1);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [
      "initialize",
      "initialized",
      "account/read",
      "model/list",
      "model/list",
      "thread/start",
      "turn/start",
      "turn/start",
    ],
  );
  const thread = f.calls[5].params;
  assert.equal(thread.ephemeral, false);
  assert.equal(thread.model, "chat");
  assert.equal(thread.cwd, f.cwd);
  assert.equal(thread.approvalPolicy, "on-request");
  assert.equal(thread.sandbox, "read-only");
  assert.deepEqual(thread.environments, []);
  assert.deepEqual(thread.runtimeWorkspaceRoots, []);
  assert.deepEqual(thread.dynamicTools, []);
  assert.equal(f.spawn.file, "/usr/bin/sandbox-exec");
  assert.equal(f.spawn.options.shell, false);
  assert.notEqual(f.spawn.options.cwd, f.cwd);
  assert.deepEqual(Object.keys(f.spawn.options.env).sort(), [
    "CODEX_HOME",
    "HOME",
    "PATH",
    "TMPDIR",
  ]);
  assert.match(
    f.spawn.args[f.spawn.args.indexOf("-p") + 1],
    /deny file-write\* file-read-data process-exec/,
  );
  for (const { p } of f.turns) {
    assert.deepEqual(p.input, [{ type: "text", text, text_elements: [] }]);
    assert.equal(p.model, "chat");
    assert.deepEqual(p.sandboxPolicy, {
      type: "readOnly",
      networkAccess: false,
    });
    for (const field of [
      "baseInstructions",
      "developerInstructions",
      "additionalContext",
      "outputSchema",
      "history",
    ])
      assert.ok(!(field in p) && !(field in thread));
  }
  assert.notEqual(
    f.turns[0].p.clientUserMessageId,
    f.turns[1].p.clientUserMessageId,
  );
  session.close();
  session.close();
  await assert.rejects(session.send({ text }), { code: "OFFLINE" });
});

test("validation, onWriting failures and pre-write cancellation never post user content", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  let writes = 0;
  for (const attachments of [
    [{ name: "demo.txt", text: "sensitive" }],
    [{ type: "localImage", path: "a" }],
    null,
  ])
    await assert.rejects(
      s.send({ text: "x", attachments, onWriting: () => writes++ }),
      (e) =>
        e.code === "UNSUPPORTED_ATTACHMENT" && !e.message.includes("sensitive"),
    );
  for (const text of ["\ud800", " \r\n ", "abc\0", ""])
    await assert.rejects(s.send({ text, onWriting: () => writes++ }), {
      code: "INPUT",
    });
  assert.equal(writes, 0);
  await assert.rejects(
    s.send({
      text: "a",
      onWriting: async () => {
        throw Error("withdrawn");
      },
    }),
    /withdrawn/,
  );
  const c = new AbortController();
  await assert.rejects(
    s.send({ text: "a", signal: c.signal, onWriting: () => c.abort() }),
    { name: "AbortError" },
  );
  assert.equal(f.turns.length, 0);
  assert.equal((await s.send({ text: "go" })).text, "OK");
});

test("early receipt, old turns, duplicate items, repeated characters, tool and usage streams stay disjoint", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const parts = [],
    tools = [],
    usage = [],
    accepted = [];
  const tool = {
    id: "cmd",
    type: "commandExecution",
    command: "private",
    aggregatedOutput: "private",
  };
  f.start = ({ p, event, complete, response, delta, turnId }) => {
    event("turn/started", { turn: { id: turnId, status: "inProgress" } });
    delta("private", { threadId: "foreign" });
    delta("private", { turnId: "unrelated" });
    event("item/started", {
      item: {
        type: "userMessage",
        clientId: p.clientUserMessageId,
        id: "echo",
        content: p.input,
      },
    });
    event("item/reasoning/textDelta", { delta: "private" });
    event("item/started", {
      item: { type: "reasoning", id: "r", summary: ["private"] },
    });
    event("item/started", { item: tool });
    event("item/commandExecution/outputDelta", { delta: "private" });
    event("item/completed", {
      item: {
        ...message("private", "hidden"),
        moderation: { display: { mode: "hide" } },
      },
    });
    delta("哈", { seq: 1 });
    delta("哈", { seq: 1 });
    delta("哈", { seq: 2 });
    event("thread/tokenUsage/updated", {
      tokenUsage: {
        last: { totalTokens: 23 },
        total: { totalTokens: 234 },
        modelContextWindow: 1234,
      },
    });
    event("item/completed", { item: { ...tool, status: "completed" } });
    event("item/completed", { item: message("哈哈\n") });
    delta("private");
    const items = [message("哈哈\n"), message('{"answer":"plain"}', "last")];
    complete(items);
    complete(items);
    response();
  };
  const result = await s.send({
    text: "hello",
    onAccepted: (r) => accepted.push(r),
    onText: (x) => parts.push(x),
    onTool: (x) => tools.push(x),
    onUsage: (x) => usage.push(x),
  });
  assert.deepEqual(accepted, [{ sessionId: "session", turnId: "turn1" }]);
  assert.deepEqual(parts, ["哈", "哈", "\n", '{"answer":"plain"}']);
  assert.equal(result.text, parts.join(""));
  assert.deepEqual(usage, [{ used: 23, limit: 1234 }]);
  assert.deepEqual(tools, [
    { id: "cmd", title: "执行命令", status: "inProgress" },
    { id: "cmd", title: "执行命令", status: "completed" },
  ]);
  f.start = (x) => {
    f.turns[0].delta("old");
    f.turns[0].complete([message("old")]);
    x.response({ status: "completed", items: [message("new")] });
  };
  assert.equal((await s.send({ text: "next" })).text, "new");
});

test("answers are bound to the RPC and question, never interpreted as command approvals", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const got = [],
    ready = Promise.withResolvers();
  f.start = (x) => {
    x.response();
    ready.resolve(x);
  };
  const send = s.send({
    text: "hi",
    onRequest: async (req) => {
      got.push(req);
      if (req.kind === "permission") return { optionId: "accept" };
      return req.id === "free"
        ? { text: "  自己的答案\n" }
        : { optionId: req.options[1]?.id };
    },
  });
  const x = await ready.promise;
  const request = (...a) => x.request(...a).then((m) => m.result);
  const questions = {
    ...q,
    questions: [
      ...q.questions,
      { id: "free", header: "内容", question: "说明", options: null },
    ],
  };
  assert.deepEqual(await request("item/tool/requestUserInput", questions, 37), {
    answers: {
      question: { answers: ["右"] },
      free: { answers: ["  自己的答案\n"] },
    },
  });
  assert.equal(got[0].options[0].description, "往左走");
  assert.equal(got[1].allowText, true);
  assert.deepEqual(
    await request("item/tool/requestUserInput", { ...q, turnId: "old" }),
    { answers: {} },
  );
  assert.deepEqual(
    await request("item/tool/requestUserInput", {
      ...q,
      questions: [{ ...q.questions[0], isSecret: true }],
    }),
    { answers: {} },
  );
  assert.equal(got.length, 2);
  assert.deepEqual(
    await request("item/commandExecution/requestApproval", {
      itemId: "id",
      additionalPermissions: { network: true },
      command: "private",
    }),
    { decision: "decline" },
  );
  assert.deepEqual(
    await request("item/fileChange/requestApproval", {
      itemId: "id",
      grantRoot: "elsewhere",
    }),
    { decision: "decline" },
  );
  assert.deepEqual(
    await request("item/permissions/requestApproval", {
      itemId: "id",
      permissions: { network: { enabled: true } },
    }),
    { permissions: {}, scope: "turn" },
  );
  assert.ok(
    got
      .slice(2)
      .every(
        (r) =>
          r.kind === "permission" &&
          r.options.length === 1 &&
          r.options[0].id === "decline",
      ),
  );
  assert.ok(!JSON.stringify(got).includes("private"));
  assert.equal(
    (await x.request("unexpected/request", { itemId: "id" })).error.code,
    -32601,
  );
  x.complete([message("keep going")]);
  assert.equal((await send).text, "keep going");
});

test("interrupt is bound to a late turn id, rejects unanswered approvals and waits for the tool to drain", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const c = new AbortController(),
    entered = Promise.withResolvers(),
    ack = Promise.withResolvers();
  const late = Promise.withResolvers();
  const tool = { type: "commandExecution", id: "cmd" };
  f.start = (x) => {
    x.response();
    x.delta("partial");
    x.event("item/started", { item: tool });
  };
  f.interrupt = (p) => ack.resolve(p);
  const first = s.send({
    text: "a",
    signal: c.signal,
    onRequest() {
      entered.resolve();
      return late.promise;
    },
  });
  const result = assert.rejects(
    first,
    (e) => e.name === "AbortError" && e.cancelled && e.text === "partial",
  );
  while (!f.turns[0]) await new Promise((done) => setImmediate(done));
  const x = f.turns[0];
  const approval = x.request("item/commandExecution/requestApproval", {
    itemId: "cmd",
  });
  await entered.promise;
  c.abort();
  assert.deepEqual(await ack.promise, { threadId: "session", turnId: "turn1" });
  assert.deepEqual((await approval).result, { decision: "decline" });
  late.resolve({ optionId: "accept" });
  x.complete([{ ...tool, status: "inProgress" }], "interrupted");
  await assert.rejects(s.send({ text: "too soon" }), { code: "BUSY" });
  x.event("item/completed", { item: { ...tool, status: "failed" } });
  await result;
  assert.equal(f.calls.filter((x) => x.method === "turn/interrupt").length, 1);
  f.start = (x) => {
    x.response();
    x.complete([message("new")]);
  };
  assert.equal((await s.send({ text: "next" })).text, "new");
});

test("abort before receipt cannot release the turn or claim a lost interrupt succeeded", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const c = new AbortController(),
    written = Promise.withResolvers(),
    interrupt = Promise.withResolvers();
  f.start = (x) => written.resolve(x);
  f.interrupt = (p) => interrupt.resolve(p);
  const result = s.send({ text: "a", signal: c.signal });
  const x = await written.promise;
  c.abort();
  x.response();
  assert.equal((await interrupt.promise).turnId, "turn1");
  const unknown = assert.rejects(
    result,
    (e) => e.code === "OFFLINE" && !e.cancelled,
  );
  s.close();
  await unknown;
});

const noActiveTurn = { code: -32600, message: "no active turn to interrupt" };

async function stopOnReceipt(t, rejection, { echoFirst, acceptance } = {}) {
  const f = await fixture(t);
  const session = await f.open();
  const ctrl = new AbortController();
  const attempts = [];
  const sent = Promise.withResolvers();
  const echo = (overrides = {}, clientId = f.turns[0].p.clientUserMessageId) =>
    f.turns[0].event("item/started", {
      item: { type: "userMessage", clientId },
      ...overrides,
    });
  f.start = (x) => x.response();
  f.interrupt = (params) => {
    attempts.push(params);
    if (attempts.length === 1) {
      if (echoFirst) echo();
      sent.resolve();
      return rejection;
    }
    // Exercise both an acknowledged retry and a second explicit rejection.
    if (echoFirst) return rejection;
  };
  const result = session.send({
    text: "once",
    signal: ctrl.signal,
    onAccepted() {
      ctrl.abort();
      return acceptance;
    },
  });
  await sent.promise;
  await new Promise((resolve) => setImmediate(resolve));
  return { f, session, attempts, echo, result, turn: f.turns[0] };
}

for (const echoFirst of [false, true]) {
  test(
    "early stop retries once on the matching echo " +
      (echoFirst ? "before" : "after") +
      " a no-active-turn rejection",
    async (t) => {
      const { f, session, attempts, echo, result, turn } = await stopOnReceipt(
        t,
        noActiveTurn,
        { echoFirst },
      );
      if (!echoFirst) {
        echo({ threadId: "other" });
        echo({ turnId: "stale" });
        echo({}, "other-message");
        turn.event("turn/started", { turn: { id: turn.turnId } });
        assert.equal(attempts.length, 1);
        echo();
      }
      // A repeated rejection or duplicate echo must not start a retry loop.
      await new Promise((resolve) => setImmediate(resolve));
      echo();
      assert.deepEqual(attempts, [
        { threadId: "session", turnId: turn.turnId },
        { threadId: "session", turnId: turn.turnId },
      ]);
      await assert.rejects(session.send({ text: "too soon" }), {
        code: "BUSY",
      });
      assert.equal(f.turns.length, 1);
      turn.complete([], "interrupted");
      await assert.rejects(
        result,
        (e) => e.cancelled && e.turnId === turn.turnId,
      );
    },
  );
}

test("a buffered terminal event prevents a retry while acceptance is pending", async (t) => {
  const gate = Promise.withResolvers();
  const { attempts, echo, result, turn } = await stopOnReceipt(
    t,
    noActiveTurn,
    {
      acceptance: gate.promise,
    },
  );
  turn.complete([], "interrupted");
  echo();
  gate.resolve();
  await assert.rejects(result, (e) => e.cancelled);
  assert.equal(attempts.length, 1);
});

test("interrupt success, unrelated rejection or a late echo after completion never retries", async (t) => {
  for (const rejection of [
    undefined,
    { ...noActiveTurn, code: -32602 },
    { ...noActiveTurn, message: "invalid turn" },
    noActiveTurn,
  ]) {
    await t.test(
      rejection ? rejection.code + " " + rejection.message : "ack",
      async (t) => {
        const { attempts, echo, result, turn } = await stopOnReceipt(
          t,
          rejection,
        );
        if (rejection !== noActiveTurn) echo();
        turn.complete([], "interrupted");
        await assert.rejects(result, (e) => e.cancelled);
        echo();
        assert.equal(attempts.length, 1);
      },
    );
  }
});

test("steer uses expectedTurnId, checks again after the asynchronous write fence and never launches a substitute turn", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const accepted = Promise.withResolvers();
  f.start = (x) => x.response();
  const result = s.send({
    text: "start",
    onAccepted: (r) => {
      accepted.resolve(r);
    },
  });
  const { turnId } = await accepted.promise;
  await new Promise((done) => setImmediate(done));
  const calls = [];
  await s.steer({
    text: "  追加\n",
    expectedTurnId: turnId,
    onWriting: () => calls.push(1),
    onAccepted: () => calls.push(2),
  });
  const packet = f.calls.find((m) => m.method === "turn/steer").params;
  assert.equal(packet.expectedTurnId, turnId);
  assert.equal(packet.input[0].text, "  追加\n");
  assert.deepEqual(calls, [1, 2]);
  await assert.rejects(s.steer({ text: "go", expectedTurnId: "stale" }), {
    code: "STALE",
  });
  await assert.rejects(
    s.steer({
      text: "x",
      onWriting: () => f.turns[0].complete([message("ok")]),
    }),
    { code: "STALE" },
  );
  assert.equal((await result).text, "ok");
  assert.equal(f.calls.filter((m) => m.method === "turn/steer").length, 1);
  assert.equal(f.turns.length, 1);
});

test("explicit failure, model reroute and disconnect retain visible fragments without echoing private diagnostics or retrying", async (t) => {
  for (const reason of ["QUOTA", "MODEL", "OFFLINE"])
    await t.test(reason, async (t) => {
      const f = await fixture(t),
        s = await f.open(),
        started = Promise.withResolvers();
      f.start = (x) => {
        x.response();
        x.delta("fragment");
      };
      const result = s.send({ text: "a", onText: () => started.resolve() });
      await started.promise;
      const x = f.turns[0];
      x.event("error", { error: { message: "private" }, willRetry: true });
      if (reason === "QUOTA")
        x.complete([], "failed", {
          message: "private",
          codexErrorInfo: "usageLimitExceeded",
        });
      else if (reason === "MODEL")
        x.event("model/rerouted", { toModel: "private" });
      else f.peers[0].stdout.emit("error", new Error("private"));
      await assert.rejects(
        result,
        (e) =>
          e.code === reason &&
          !e.cancelled &&
          e.text === "fragment" &&
          e.turnId === x.turnId &&
          !e.message.includes("private"),
      );
      assert.equal(f.turns.length, 1);
      s.close();
    });
});

test("resume verifies copy, account and native id before contacting the thread and has no fresh-start fallback", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  await s.send({ text: "first" });
  const sessionId = s.sessionId;
  s.close();
  f.onOpen = (emit) => {
    emit({
      method: "item/agentMessage/delta",
      params: { threadId: sessionId, turnId: "turn1", delta: "old" },
    });
  };
  const resumed = await f.open({ sessionId });
  assert.equal((await resumed.send({ text: "second" })).text, "OK");
  assert.equal(
    f.calls.find((m) => m.method === "thread/resume").params.threadId,
    sessionId,
  );
  assert.deepEqual(
    f.turns.map((x) => x.p.input[0].text),
    ["first", "second"],
  );
  resumed.close();
  await assert.rejects(f.open({ sessionId: "other" }), { code: "RESUME" });
  await assert.rejects(f.open({ sessionId, readOnly: false }), {
    code: "RESUME",
  });
  f.identity = "other";
  await assert.rejects(f.open({ sessionId }), { code: "LOGIN" });
  f.identity = "demo";
  f.thread = { id: "wrong" };
  await assert.rejects(f.open({ sessionId }), { code: "ISOLATION" });
  f.thread = { status: { type: "active" } };
  await assert.rejects(f.open({ sessionId }), { code: "ISOLATION" });
  assert.equal(f.calls.filter((m) => m.method === "thread/start").length, 1);
});

test("refuses unverified settings, missing models and directory substitutions before onWriting", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.open({ model: "hidden" }), { code: "MODEL" });
  for (const override of [
    { model: "replacement" },
    { approvalsReviewer: "auto_review" },
    { approvalPolicy: "never" },
    { sandbox: { type: "workspaceWrite" } },
    { sandbox: { type: "readOnly", networkAccess: true } },
    { runtimeWorkspaceRoots: ["extra"] },
    { instructionSources: ["other"] },
  ]) {
    f.override = override;
    await assert.rejects(f.open(), {
      code: override.model ? "MODEL" : "ISOLATION",
    });
  }
  f.override = {};
  const s = await f.open();
  await fs.rename(f.cwd, join(f.root, "prior"));
  await fs.mkdir(f.cwd);
  let sent = false;
  await assert.rejects(s.send({ text: "a", onWriting: () => (sent = true) }), {
    code: "ISOLATION",
  });
  assert.equal(sent, false);
  assert.equal(f.turns.length, 0);
});

test(
  "copy tools enforce read-only mode, one-time permission, lexical, symlink and hard link boundaries",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const f = await fixture(t);
    const outside = join(f.root, "other");
    await fs.writeFile(outside, "external");
    await fs.symlink(outside, join(f.cwd, "soft"));
    await fs.link(outside, join(f.cwd, "hard"));
    await fs.writeFile(join(f.cwd, "note"), "copy");
    for (const readOnly of [true, false]) {
      const s = await f.open({ readOnly });
      const ready = Promise.withResolvers();
      f.start = (x) => {
        x.response();
        ready.resolve(x);
      };
      let n = 0,
        decision = "decline";
      const result = s.send({
        text: "hi",
        onRequest: async () => ({ optionId: decision }),
      });
      const x = await ready.promise;
      const tool = async (tool, path) =>
        (
          await x.request("item/tool/call", {
            tool,
            namespace: null,
            callId: "c" + ++n,
            arguments: {
              path,
              ...(tool === "write_text" ? { text: "new" } : {}),
            },
          })
        ).result;
      assert.equal(
        (await tool("read_text", "note")).contentItems[0].text,
        "copy",
      );
      assert.equal((await tool("write_text", "note")).success, false);
      decision = "accept";
      for (const path of [
        "../other",
        outside,
        "hard",
        "soft",
        ".codex/auth.json",
      ]) {
        assert.equal((await tool("read_text", path)).success, false);
        assert.equal((await tool("write_text", path)).success, false);
      }
      assert.equal((await tool("write_text", "note")).success, !readOnly);
      assert.equal(
        await fs.readFile(join(f.cwd, "note"), "utf8"),
        readOnly ? "copy" : "new",
      );
      assert.equal(await fs.readFile(outside, "utf8"), "external");
      x.complete([message("ok")]);
      await result;
      s.close();
    }
  },
);

test("V3.2 binds real roots, effort, native images and authorized instructions separately", async (t) => {
  const f = await fixture(t),
    other = join(f.root, "extra");
  await fs.mkdir(other);
  f.model = {
    inputModalities: ["text", "image"],
    supportedReasoningEfforts: [{ reasoningEffort: "low" }],
  };
  f.version = "0.109.9";
  await assert.rejects(f.open(), { code: "VERSION" });
  f.version = "0.180.0";
  await assert.rejects(f.open({ effort: "high" }), { code: "MODEL" });
  const options = {
    additionalDirectories: [other],
    effort: "low",
    developerInstructions: "仅供参考的事实",
  };
  f.override = { reasoningEffort: "low" };
  await assert.rejects(f.open(options), { code: "ISOLATION" });
  f.override = {
    runtimeWorkspaceRoots: [f.cwd, other],
    reasoningEffort: "low",
  };
  const session = await f.open(options);
  assert.equal(session.capabilities.directories, true);
  assert.equal(session.capabilities.attachments, true);
  const image = {
    name: "test.png",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==",
  };
  const text = "  原文\r\n中文e\u0301  ";
  await session.send({
    text,
    clientMessageId: "client-42",
    attachments: [image],
  });
  const packet = f.turns[0].p;
  assert.equal(packet.input[0].text, text);
  assert.equal(packet.clientUserMessageId, "client-42");
  assert.equal(packet.effort, "low");
  assert.deepEqual(packet.input[1], {
    type: "image",
    url: "data:image/png;base64," + image.data,
  });
  assert.equal(
    f.calls.filter((c) => c.method === "thread/start").at(-1).params
      .developerInstructions,
    options.developerInstructions,
  );
  await fs.rename(other, other + "-old");
  await fs.mkdir(other);
  await assert.rejects(session.send({ text }), { code: "ISOLATION" });
  await session.close();
});
