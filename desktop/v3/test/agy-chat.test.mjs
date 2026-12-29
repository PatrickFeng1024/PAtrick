import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { openSession } from "../agy-chat.mjs";

const model = "gemini-4-carbon-low",
  sid = "s-synthetic";
const account = createHash("sha256")
  .update("agy\0synthetic@example.invalid")
  .digest("hex");
const config = (id, currentValue, items) => ({
  category: id,
  id,
  type: "select",
  currentValue,
  options: items.map((value) => ({ value })),
});
const session = () => ({
  sessionId: sid,
  models: {
    currentModelId: "gemini-4-neon-high",
    availableModels: [{ modelId: model }, { modelId: "gemini-4-neon-high" }],
  },
  modes: { currentModeId: "default" },
  configOptions: [
    config("model", "gemini-4-neon", ["gemini-4-neon", "gemini-4-carbon"]),
    config("thought_level", "high", ["low", "high"]),
    config("mode", "default", ["default", "auto"]),
  ],
});
const chunk = (text, props = {}) => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
  ...props,
});
const end = { stopReason: "end_turn" };
const denied = { outcome: { outcome: "cancelled" } };
const selected = (optionId) => ({ outcome: { outcome: "selected", optionId } });
const permission = {
  sessionId: sid,
  toolCall: {
    toolCallId: "read-1",
    title: "查看示例",
    kind: "read",
    locations: [{ path: "sample.txt" }],
  },
  options: [
    { optionId: "once", kind: "allow_once", name: "仅本次" },
    { optionId: "always", kind: "allow_always", name: "始终允许" },
    { optionId: "no", kind: "reject_once", name: "拒绝" },
  ],
};

// Simulate the two child processes only. All JSON, split UTF-8 frames,
// server requests, early events and errors pass through the shared peer.
async function fixture(t) {
  const root = await fs.mkdtemp(
    join(await fs.realpath(os.tmpdir()), "p10-acp-test-"),
  );
  const cwd = join(root, "copy"),
    command = join(root, "mock-agy");
  await fs.mkdir(cwd);
  await fs.writeFile(command, "");
  const state = {
    root,
    cwd,
    command,
    procs: [],
    sent: [],
    answers: [],
    opened: session(),
    caps: {
      loadSession: true,
      sessionCapabilities: { close: {}, resume: {} },
      promptCapabilities: { embeddedContext: true },
    },
    opts: { cwd, model, account, command, readOnly: true },
    login: "Signed in as synthetic@example.invalid (Google OAuth).\n",
  };
  t.mock.method(os, "tmpdir", () => root);
  t.mock.method(os, "homedir", () => join(root, "home"));
  t.mock.method(os, "platform", () => "darwin");
  t.mock.method(childProcess, "execFile", (file, args, opts, cb) => {
    assert.equal(file, "/usr/bin/sandbox-exec");
    assert.deepEqual(args.slice(-2), ["login", "--status"]);
    state.loginHome = opts.env.HOME;
    cb(null, state.login);
  });
  t.mock.method(childProcess, "spawn", (file, args, opts) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {
        this.signalCode = "SIGTERM";
        this.emit("close");
      },
    });
    const send = (msg) => {
      const bytes = Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n",
      );
      const index = bytes.findIndex((x) => x >= 128);
      child.stdout.write(bytes.subarray(0, index + 1));
      child.stdout.write(bytes.subarray(index + 1));
    };
    const update = (update, params = {}) =>
      send({
        method: "session/update",
        params: { sessionId: sid, update, ...params },
      });
    const request = (id, params, method = "session/request_permission") =>
      send({ method, params, id });
    const proc = { file, args, opts, child, send, update, request };
    state.procs.push(proc);
    const opened = structuredClone(state.opened);
    let prompt;
    child.stdin.on("data", (buf) => {
      const msg = JSON.parse(buf);
      const { method, params, id } = msg;
      state.sent.push(msg);
      const reply = (result) => send({ id, result });
      switch (method) {
        case "initialize":
          return reply({
            protocolVersion: 1,
            agentInfo: { version: "1.6.4" },
            agentCapabilities: state.caps,
            ...state.init,
          });
        case "session/load":
        case "session/resume":
          state.replay?.(proc);
          return reply(opened);
        case "session/new":
          return reply(opened);
        case "session/set_config_option":
          if (!state.ignored)
            opened.configOptions.find(
              (c) => c.id === params.configId,
            ).currentValue = params.value;
          return reply({ configOptions: opened.configOptions });
        case "session/set_model":
          return reply({ currentModelId: params.modelId });
        case "session/prompt":
          prompt = {
            ...proc,
            reply,
            params,
            fail: (error) => send({ id, error }),
          };
          if (state.prompt) return state.prompt(prompt);
          update(chunk("好"));
          return reply(end);
        case "session/cancel":
          return state.cancel?.(prompt);
        case "session/close":
          return reply({});
        case undefined:
          state.answers.push(msg);
          return state.answer?.(msg, prompt);
        default:
          return send({ id, error: { code: -32601 } });
      }
    });
    return child;
  });
  const sessions = [];
  state.open = async (override) => {
    const s = await openSession({ ...state.opts, ...override });
    sessions.push(s);
    return s;
  };
  t.after(async () => {
    for (const s of sessions) await s.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return state;
}

test("authenticated ACP negotiates the advertised family, effort and mode, with private storage and no prompt prefix", async (t) => {
  const f = await fixture(t);
  f.opened.configOptions[2].currentValue = "auto";
  const s = await f.open();
  const { file, args, opts } = f.procs[0];
  assert.equal(file, "/usr/bin/sandbox-exec");
  assert.equal(opts.shell, false);
  assert.equal(opts.cwd, f.cwd);
  assert.deepEqual(Object.keys(opts.env).sort(), [
    "AGY_CLI_DISABLE_AUTO_UPDATE",
    "HOME",
    "LANG",
    "PATH",
    "TMPDIR",
  ]);
  assert.equal(args[args.indexOf(f.command) + 1], "acp");
  assert.ok(args.includes("--sandbox"));
  assert.ok(
    !args.some((x) =>
      /^--(?:add-dir|agent|settings|dangerously|json-schema|prompt)/.test(x),
    ),
  );
  assert.match(args[1], /deny file-read-data file-write\* process-exec/);
  assert.doesNotMatch(args[1], /allow file-write\* \(subpath \(param "WORK"/);
  assert.deepEqual(await fs.readdir(f.cwd), []);
  const settings = JSON.parse(
    await fs.readFile(
      join(
        args[args.indexOf("--gemini-dir") + 1],
        "antigravity-cli/settings.json",
      ),
      "utf8",
    ),
  );
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.ok(settings.permissions.deny.includes("write_file(*)"));
  assert.equal(s.sessionId, sid);
  assert.equal(s.canResume, true);
  assert.equal(s.steer, undefined);
  assert.deepEqual(
    f.sent.map((x) => x.method),
    [
      "initialize",
      "session/new",
      ...Array(3).fill("session/set_config_option"),
    ],
  );
  assert.equal(f.sent[0].params.protocolVersion, 1);
  assert.deepEqual(f.sent[0].params.clientCapabilities, {
    elicitation: { form: {} },
  });
  assert.deepEqual(f.sent[1].params, { cwd: f.cwd, mcpServers: [] });
  assert.deepEqual(
    f.sent.slice(2).map((x) => x.params.value),
    ["default", "gemini-4-carbon", "low"],
  );
  const text = '  \t请输出 JSON。\r\n{"ownerText":"e\u0301🌿"}  ';
  const attachments = [{ name: "片段.md", text: " 附件\n" }];
  const calls = [];
  const first = await s.send({
    text,
    attachments,
    context: "ignored",
    onWriting: async () => {
      await tick();
      assert.ok(!f.sent.some((x) => x.method === "session/prompt"));
      calls.push("writing");
    },
    onAccepted: (r) => calls.push(r),
    onText: (x) => calls.push(x),
  });
  assert.deepEqual(calls, ["writing", { sessionId: sid }, "好"]);
  assert.deepEqual(first, { text: "好", sessionId: sid });
  assert.deepEqual(f.sent.at(-1).params, {
    sessionId: sid,
    prompt: [
      { type: "text", text },
      {
        type: "resource",
        resource: {
          uri: "attachment:///1/" + encodeURIComponent("片段.md"),
          mimeType: "text/plain",
          text: " 附件\n",
        },
      },
    ],
  });
  await s.send({ text });
  assert.equal(f.procs.length, 1);
  assert.deepEqual(f.sent.at(-1).params, {
    sessionId: sid,
    prompt: [{ type: "text", text }],
  });
  await s.close();
  await s.close();
  assert.equal(f.sent.at(-1).method, "session/close");
  await assert.rejects(s.send({ text }), { code: "DISCONNECTED" });
});

test("unsupported materials, malformed input and failed durable write never enter the pipe", async (t) => {
  const f = await fixture(t);
  f.caps.promptCapabilities = {};
  const s = await f.open();
  let writes = 0;
  for (const attachments of [
    [{ name: "sample", text: "hi" }],
    [{ path: "sample" }],
    null,
  ]) {
    await assert.rejects(
      s.send({ text: "hello", attachments, onWriting: () => writes++ }),
      { code: "ATTACHMENT" },
    );
  }
  for (const text of ["  \n", "\ud800"])
    await assert.rejects(s.send({ text, onWriting: () => writes++ }), {
      code: "INPUT",
    });
  assert.equal(writes, 0);
  await assert.rejects(
    s.send({
      text: "a",
      onWriting: async () => {
        throw Error("uncommitted");
      },
    }),
    /uncommitted/,
  );
  assert.ok(!f.sent.some((x) => x.method === "session/prompt"));
  assert.equal((await s.send({ text: "a" })).text, "好");
});

test("early events, private thoughts, keyed replay, repeated text and tools draining after end_turn", async (t) => {
  const f = await fixture(t);
  const s = await f.open(),
    received = [],
    tools = [],
    usage = [],
    accepted = [];
  const pending = Promise.withResolvers();
  f.prompt = ({ update, reply }) => {
    update(chunk("wrong"), { sessionId: "another" });
    update(chunk("history"), { replay: true });
    update({ sessionUpdate: "usage_update", used: 8, size: 40 });
    update({ sessionUpdate: "usage_update", used: -1, size: 40 });
    update({ ...chunk("private"), sessionUpdate: "agent_thought_chunk" });
    update({
      sessionUpdate: "user_message_chunk",
      turnId: "t1",
      content: { type: "text", text: "echo" },
    });
    update(chunk("other"), { turnId: "other" });
    update(chunk("⚠ Model produced invalid output."));
    update(chunk("同", { messageId: "step-2", seq: 1 }));
    update(chunk("同", { messageId: "step-2", seq: 1 }));
    update(chunk("同", { messageId: "step-2", seq: 2 }));
    update(chunk("同", { messageId: "step-2" }));
    update({
      sessionUpdate: "tool_call",
      toolCallId: "tool1",
      title: "查看",
      status: "in_progress",
      rawInput: { thought: "private" },
    });
    update(chunk('{"stopReason":"cancelled"}'));
    reply(end);
    pending.resolve(update);
  };
  let settled = false;
  const result = s
    .send({
      text: "hi",
      onText: (x) => received.push(x),
      onAccepted: (x) => accepted.push(x),
      onTool: (x) => tools.push(x),
      onUsage: (x) => usage.push(x),
    })
    .finally(() => (settled = true));
  const update = await pending.promise;
  await tick();
  assert.equal(settled, false);
  await assert.rejects(s.send({ text: "busy" }), { code: "BUSY" });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "tool1",
    status: "completed",
    rawOutput: "private",
  });
  const text = '同同同{"stopReason":"cancelled"}';
  assert.deepEqual(await result, { sessionId: sid, turnId: "t1", text });
  assert.deepEqual(accepted, [{ sessionId: sid, turnId: "t1" }]);
  assert.equal(received.join(""), text);
  assert.deepEqual(usage, [{ used: 8, limit: 40 }]);
  assert.deepEqual(
    tools,
    ["in_progress", "completed"].map((status) => ({
      title: "查看",
      status,
      id: "tool1",
    })),
  );
  f.prompt = ({ update, reply }) => {
    update(chunk("old", { messageId: "step-2" }));
    update(chunk("late", { turnId: "t1" }));
    update(chunk("new", { turnId: "t2" }));
    reply(end);
  };
  assert.equal((await s.send({ text: "next" })).text, "new");
});

test("native single-choice and write-in forms resolve the original RPC, unknown schemas cancel", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const form = {
    sessionId: sid,
    toolCallId: "call-1",
    mode: "form",
    message: "The agent has a question.",
    requestedSchema: {
      type: "object",
      properties: {
        q1: {
          type: "string",
          title: "颜色",
          oneOf: [
            { const: "red", title: "红" },
            { const: "blue", title: "蓝" },
          ],
        },
        q1_other: { type: "string", title: "其他" },
      },
    },
  };
  const answers = [
    { optionId: "blue" },
    { text: "  绿  " },
    { optionId: "pink" },
  ];
  f.prompt = ({ request }) => request(21, form, "elicitation/create");
  f.answer = ({ id }, { request, update, reply }) => {
    if (id < 23) request(id + 1, form, "elicitation/create");
    else if (id === 23)
      request(24, { ...form, message: "untrusted" }, "elicitation/create");
    else {
      update(chunk("done"));
      reply(end);
    }
  };
  const received = [];
  await s.send({
    text: "select",
    onRequest: async (r) => {
      received.push(r);
      await tick();
      return answers.shift();
    },
  });
  assert.equal(received.length, 3);
  assert.deepEqual(received[0], {
    kind: "question",
    id: "21",
    title: "颜色",
    detail: "",
    allowText: true,
    options: [
      { id: "red", label: "红" },
      { id: "blue", label: "蓝" },
    ],
  });
  assert.deepEqual(
    f.answers.map((x) => x.result),
    [
      { action: "accept", content: { q1: "blue" } },
      { action: "accept", content: { q1_other: "  绿  " } },
      { action: "cancel" },
      { action: "cancel" },
    ],
  );
});

test("one-shot confined permissions and interaction choices never promote a command, persistent or external grant", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const change = (delta) => ({
    ...permission,
    toolCall: { ...permission.toolCall, ...delta },
  });
  const list = [
    permission,
    permission,
    permission,
    change({ kind: "execute" }),
    change({ kind: "edit" }),
    change({ locations: [{ path: "../outside" }] }),
    {
      ...permission,
      toolCall: { toolCallId: "interaction_1", title: "继续吗？" },
    },
    { ...permission, sessionId: "wrong" },
    change({ kind: "execute", toolCallId: "interaction_2" }),
  ];
  const requests = [];
  f.prompt = ({ request }) => request(0, list[0]);
  f.answer = ({ id }, { request, update, reply }) => {
    if (id + 1 < list.length) request(id + 1, list[id + 1]);
    else {
      update(chunk("done"));
      reply(end);
    }
  };
  await s.send({
    text: "read",
    onRequest: async (r) => {
      requests.push(r);
      return { optionId: { 1: "always", 2: "no" }[r.id] ?? "once" };
    },
  });
  assert.equal(requests[0].kind, "permission");
  assert.equal(requests.at(-1).kind, "question");
  assert.ok(requests.every((r) => !r.options.some((o) => o.id === "always")));
  assert.deepEqual(
    f.answers.map((x) => x.result),
    [
      selected("once"),
      denied,
      selected("no"),
      denied,
      denied,
      denied,
      selected("once"),
      denied,
      denied,
    ],
  );
});

test("new work keeps the OAuth login HOME and confines state to its own absolute Gemini directory", async (t) => {
  const f = await fixture(t);
  f.init = { agentInfo: { version: "1.6.5" } };
  const slots = [];
  for (const workId of ["one", "two"]) {
    const s = await f.open({ workId });
    const { args, opts } = f.procs.at(-1);
    const slot = opts.env.TMPDIR;
    slots.push(slot);
    assert.equal(opts.env.HOME, f.loginHome);
    assert.equal(f.loginHome, os.homedir());
    assert.notEqual(slot, f.loginHome);
    assert.ok(args.includes("PRIVATE=" + slot));
    assert.equal(args[args.indexOf("--gemini-dir") + 1], join(slot, "gemini"));
    assert.ok(args.includes("--sandbox"));
    assert.ok(args.includes("--include-default-customizations=false"));
    assert.match(args[1], /deny file-read-data file-write\* process-exec/);
    assert.ok(!args[1].includes(f.loginHome));
    assert.ok(!args.includes("--login"));
    const settings = JSON.parse(
      await fs.readFile(
        join(slot, "gemini", "antigravity-cli", "settings.json"),
        "utf8",
      ),
    );
    assert.equal(settings.allowNonWorkspaceAccess, false);
    assert.equal(settings.toolPermission, "strict");
    assert.ok(settings.permissions.deny.includes("write_file(*)"));
    await s.close();
  }
  assert.notEqual(slots[0], slots[1]);
  assert.deepEqual(await fs.readdir(f.cwd), []);
});

test("new work resumes only a locally bound session in the original work slot", async (t) => {
  const f = await fixture(t);
  const workId = "one";
  const s = await f.open({ workId });
  const { sessionId } = s;
  const slot = f.procs.at(-1).opts.env.TMPDIR;
  assert.equal(s.canResume, true);
  await s.close();
  const resumed = await f.open({ workId, sessionId });
  assert.equal(resumed.sessionId, sessionId);
  assert.equal(f.procs.at(-1).opts.env.TMPDIR, slot);
  await resumed.close();
  await assert.rejects(f.open({ workId: "two", sessionId }), {
    code: "RESUME",
  });
  await assert.rejects(f.open({ workId, sessionId: "unbound" }), {
    code: "RESUME",
  });
  await assert.rejects(f.open({ workId, sessionId, readOnly: false }), {
    code: "RESUME",
  });
  await fs.rm(slot, { recursive: true });
  await assert.rejects(f.open({ workId, sessionId }), { code: "RESUME" });
  assert.deepEqual(
    f.sent
      .map(({ method }) => method)
      .filter((m) =>
        [
          "session/new",
          "session/resume",
          "session/load",
          "session/prompt",
        ].includes(m),
      ),
    ["session/new", "session/resume"],
  );
});

test("resume prefers resume, load quarantines history and declines replayed prompts; no implicit session replacement", async (t) => {
  const f = await fixture(t);
  await (await f.open()).close();
  delete f.opened.sessionId;
  f.replay = ({ update, request }) => {
    update(chunk("replay", { messageId: "step-0" }));
    request("old", permission);
  };
  for (const method of ["session/resume", "session/load"]) {
    const s = await f.open({ sessionId: sid });
    assert.deepEqual(f.sent.find((x) => x.method === method).params, {
      cwd: f.cwd,
      sessionId: sid,
      mcpServers: [],
    });
    let count = 0;
    f.prompt = ({ update, reply }) => {
      update(chunk("late", { messageId: "step-0" }));
      update(chunk("new", { messageId: "step-1" }));
      reply(end);
    };
    const r = await s.send({ text: "next", onRequest: () => count++ });
    assert.equal(count, 0);
    assert.equal(r.text, "new");
    assert.deepEqual(f.answers.at(-1).result, denied);
    await s.close();
    delete f.caps.sessionCapabilities.resume;
  }
  f.caps.loadSession = false;
  await assert.rejects(f.open({ sessionId: sid }), { code: "RESUME" });
  f.caps.loadSession = true;
  f.opened.sessionId = "another";
  await assert.rejects(f.open({ sessionId: sid }), { code: "RESUME" });
  await assert.rejects(f.open({ sessionId: sid, readOnly: false }), {
    code: "RESUME",
  });
  assert.equal(f.sent.filter((x) => x.method === "session/new").length, 1);
});

test("unconfirmed model, protocol or account fails before sending, legacy model method verifies its result", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.open({ account: "wrong" }), { code: "ACCOUNT" });
  f.init = { protocolVersion: 2 };
  await assert.rejects(f.open(), { code: "VERSION" });
  f.init = {};
  f.ignored = true;
  await assert.rejects(f.open(), { code: "MODEL" });
  f.ignored = false;
  await assert.rejects(f.open({ model: "missing" }), { code: "MODEL" });
  delete f.opened.configOptions;
  f.caps = {};
  const s = await f.open();
  assert.equal(s.canResume, false);
  assert.equal(f.sent.at(-1).method, "session/set_model");
  f.opened.models.availableModels = [];
  await assert.rejects(f.open(), { code: "MODEL" });
  assert.ok(!f.sent.some((x) => x.method === "session/prompt"));
});

test("cancellation rejects outstanding approval and waits for both prompt and tool completion", async (t) => {
  const f = await fixture(t),
    s = await f.open();
  const ac = new AbortController(),
    asked = Promise.withResolvers(),
    answer = Promise.withResolvers();
  let finish,
    settled = false;
  f.prompt = ({ request, update }) => {
    update({
      sessionUpdate: "tool_call",
      toolCallId: "read-1",
      title: "read",
      status: "in_progress",
    });
    request("active", permission);
  };
  f.cancel = ({ reply, update }) => {
    finish = () =>
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "read-1",
        status: "failed",
      });
    setImmediate(() => reply({ stopReason: "cancelled" }));
  };
  const result = s
    .send({
      text: "hi",
      signal: ac.signal,
      onRequest: () => {
        asked.resolve();
        return answer.promise;
      },
    })
    .finally(() => (settled = true));
  await asked.promise;
  ac.abort();
  await tick();
  await tick();
  assert.deepEqual(f.answers.at(-1).result, denied);
  assert.equal(settled, false);
  assert.equal(f.sent.filter((x) => x.method === "session/cancel").length, 1);
  assert.equal(f.sent.find((x) => x.method === "session/cancel").id, undefined);
  finish();
  await assert.rejects(result, { cancelled: true, code: "ABORT_ERR" });
  answer.resolve({ optionId: "once" });
  await tick();
  assert.equal(f.answers.length, 1);
});

test("lost connection during stop stays unknown and preserves already visible text", async (t) => {
  const f = await fixture(t),
    s = await f.open(),
    ac = new AbortController();
  let visible = "";
  f.prompt = ({ update }) => update(chunk("partial"));
  f.cancel = ({ child }) => child.stdout.end();
  await assert.rejects(
    s.send({
      text: "hi",
      signal: ac.signal,
      onText: (x) => {
        visible += x;
        ac.abort();
      },
    }),
    (e) => e.code === "DISCONNECTED" && !e.cancelled,
  );
  assert.equal(visible, "partial");
});

test("no retry or fake success for an empty, incomplete, provider-error or RPC-error response", async (t) => {
  const f = await fixture(t);
  for (const [code, handler] of [
    ["EMPTY_REPLY", ({ reply }) => reply(end)],
    [
      "INCOMPLETE",
      ({ update, reply }) => {
        update(chunk("incomplete"));
        reply({ stopReason: "max_tokens" });
      },
    ],
    [
      "QUOTA",
      ({ update, reply }) => {
        update(chunk("\n⚠ Individual quota reached. internal\n"));
        reply(end);
      },
    ],
    [
      "PROTOCOL",
      ({ fail }) =>
        fail({ code: -32603, message: "internal", data: "private" }),
    ],
  ]) {
    const s = await f.open();
    let visible = "";
    f.prompt = handler;
    await assert.rejects(
      s.send({ text: "hi", onText: (x) => (visible += x) }),
      (e) => e.code === code && !e.message.includes("internal") && !e.data,
    );
    assert.equal(visible, code === "INCOMPLETE" ? "incomplete" : "");
    await s.close();
  }
  assert.equal(f.sent.filter((x) => x.method === "session/prompt").length, 4);
});

test("writable sessions constrain edits to the original copy, and suppress thinking tools", async (t) => {
  const f = await fixture(t),
    s = await f.open({ readOnly: false });
  const tools = [];
  assert.match(
    f.procs[0].args[1],
    /allow file-write\* \(subpath \(param "WORK"/,
  );
  f.prompt = ({ update, request }) => {
    update({
      sessionUpdate: "tool_call",
      kind: "think",
      title: "private",
      toolCallId: "thought",
      status: "in_progress",
    });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "thought",
      title: "private",
      status: "completed",
    });
    request("edit", {
      ...permission,
      toolCall: { ...permission.toolCall, kind: "edit" },
    });
  };
  f.answer = (_, { update, reply }) => {
    update(chunk("ok"));
    reply(end);
  };
  await s.send({
    text: "edit",
    onRequest: () => ({ optionId: "once" }),
    onTool: (x) => tools.push(x),
  });
  assert.deepEqual(tools, []);
  assert.deepEqual(f.answers[0].result, selected("once"));
  await fs.rename(f.cwd, join(f.root, "old"));
  await fs.mkdir(f.cwd);
  let writes = 0;
  await assert.rejects(s.send({ text: "next", onWriting: () => writes++ }), {
    code: "ISOLATION",
  });
  assert.equal(writes, 0);
});

test("missing cancellation terminal times out as unknown even after a tool finished", async (t) => {
  const f = await fixture(t),
    s = await f.open(),
    ac = new AbortController();
  const ready = Promise.withResolvers();
  f.prompt = ({ update }) => {
    update({
      sessionUpdate: "tool_call",
      toolCallId: "done",
      status: "completed",
    });
    ready.resolve();
  };
  const sent = s.send({ text: "stop", signal: ac.signal });
  await ready.promise;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  ac.abort();
  t.mock.timers.tick(10001);
  await assert.rejects(sent, (e) => e.code === "DISCONNECTED" && !e.cancelled);
});

test("V3.2 ACP verifies all additional directories, actual option IDs and image blocks", async (t) => {
  const f = await fixture(t),
    other = join(f.root, "other");
  await fs.mkdir(other);
  f.init = { agentInfo: { version: "1.6.5" } };
  f.caps.promptCapabilities.image = true;
  f.caps._meta = { antigravity: { systemPrompt: { append: true } } };
  f.opened.configOptions[0].id = "real-model";
  f.opened.configOptions[1].id = "real-effort";
  const options = {
    additionalDirectories: [other],
    developerInstructions: "背景",
  };
  await assert.rejects(f.open(options), /目录|恢复/);
  f.opened.additionalDirectories = [other];
  const s = await f.open(options);
  assert.equal(s.capabilities.directories, true);
  assert.equal(s.capabilities.effort, true);
  assert.ok(f.sent.some((p) => p.params?.configId === "real-effort"));
  assert.equal(
    f.sent.findLast((p) => p.method === "session/new").params._meta.antigravity
      .systemPrompt.append,
    "背景",
  );
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg==";
  await s.send({
    text: "",
    attachments: [{ name: "test.png", mimeType: "image/png", data }],
  });
  assert.deepEqual(f.sent.at(-1).params.prompt, [
    { type: "text", text: "" },
    { type: "image", data, mimeType: "image/png" },
  ]);
  await assert.rejects(
    s.send({
      text: "x",
      attachments: [
        { name: "test.png", mimeType: "image/png", data: "file:///private" },
      ],
    }),
    { code: "ATTACHMENT" },
  );
  await fs.rename(other, other + "-old");
  await fs.mkdir(other);
  await assert.rejects(s.send({ text: "x" }), { code: "ISOLATION" });
});

test("ACP concurrent prompt acknowledgements serialize without completing the parent", async (t) => {
  const f = await fixture(t);
  f.caps.promptCapabilities.concurrentPrompt = true;
  const s = await f.open();
  const ready = Promise.withResolvers(),
    first = Promise.withResolvers();
  const sent = [];
  f.prompt = (packet) => {
    const value = packet.params.prompt[0].text;
    sent.push(value);
    if (value === "main") {
      packet.update(chunk("answer", { turnId: "active" }));
      ready.resolve(packet);
    } else if (value === "a") first.resolve(packet);
    else packet.reply({ turnId: "active" });
  };
  let done = false;
  const main = s.send({ text: "main" }).finally(() => {
    done = true;
  });
  const parent = await ready.promise;
  const jobs = ["a", "b"].map((text) =>
    s.steer({ text, expectedTurnId: "active" }),
  );
  const a = await first.promise;
  assert.deepEqual(sent, ["main", "a"]);
  a.reply({ turnId: "active" });
  await Promise.all(jobs);
  assert.deepEqual(sent, ["main", "a", "b"]);
  assert.equal(done, false);
  parent.reply({ ...end, turnId: "active" });
  assert.equal((await main).text, "answer");
});
