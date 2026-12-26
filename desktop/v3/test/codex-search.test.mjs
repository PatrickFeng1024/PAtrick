import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import os from "node:os";
import { probe, run, search } from "../codex.mjs";

const query = "WCAG 2.2";
const ids = { threadId: "thread", turnId: "turn" };
const row = {
  title: "WCAG",
  url: "https://www.w3.org/TR/WCAG22/",
  snippet: "Native snippet",
};
const event = (item, method = "item/completed") => ({
  method,
  params: { ...ids, item },
});
const raw = (item) => event(item, "rawResponseItem/completed");
const dispatch = {
  type: "custom_tool_call",
  name: "exec",
  call_id: "c1",
  input: 'text(await tools.web__run({search_query:[{q:"WCAG 2.2"}]}))\n',
};
const web = (fields = {}) =>
  event({
    type: "webSearch",
    id: "search",
    action: { type: "search", query },
    results: [row],
    ...fields,
  });
const answer = {
  type: "agentMessage",
  id: "m",
  phase: "final_answer",
  text: JSON.stringify({
    text: "Answer",
    sources: [
      { title: "Forged", url: "https://forged.org/", excerpt: "agent" },
    ],
  }),
};
const finish = (items = [answer], status = "completed") => ({
  method: "turn/completed",
  params: { threadId: ids.threadId, turn: { id: ids.turnId, status, items } },
});

// Fake stdio only. Neither the real CLI nor its credentials are used.
async function fixture(t) {
  const tmp = await mkdtemp(join(os.tmpdir(), "codex8-"));
  const env = {
    TMPDIR: tmp,
    CODEX_HOME: join(tmp, "dummy"),
    PATRICK_CODEX_PATH: process.execPath,
  };
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k];
    process.env[k] = v;
    t.after(() => {
      if (old === undefined) delete process.env[k];
      else process.env[k] = old;
    });
  }
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const f = {
    tmp,
    calls: [],
    launches: [],
    events: [web(), finish()],
    mode: "live",
    version: "0.180.0",
  };
  f.search = (options = {}) =>
    search({ query, signal: new AbortController().signal, ...options });
  t.mock.method(os, "platform", () => "darwin");
  t.mock.method(childProcess, "spawn", (file, argv, options) => {
    f.launches.push({ file, argv, options });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
    });
    const send = (m) => child.stdout.write(JSON.stringify(m) + "\n");
    child.stdin.on("finish", () => {
      child.stdout.end();
      child.emit("close", 0);
    });
    child.stdin.on("data", (data) => {
      const m = JSON.parse(data);
      f.calls.push(m);
      const { method, params, id } = m;
      const reply = (result) => send({ id, result });
      switch (method) {
        case "initialize":
          return reply({
            codexHome: options.env.CODEX_HOME,
            userAgent: "patrick/" + f.version + " (fake)",
          });
        case "account/read":
          return reply({ account: { type: "chatgpt" } });
        case "model/list":
          return reply({ data: [{ model: "fake", isDefault: true }] });
        case "config/read":
          return reply({ config: { web_search: f.mode } });
        case "thread/start":
          return reply({
            isolatedDynamicTools: params.isolatedDynamicTools,
            thread: {
              id: "thread",
              ephemeral: true,
              cwd: options.cwd,
              environments: [],
            },
            instructionSources: [],
            runtimeWorkspaceRoots: [],
            approvalPolicy: "never",
            model: "fake",
            modelProvider: "openai",
            sandbox: { type: "readOnly", networkAccess: false },
            cwd: options.cwd,
            ...f.thread,
          });
        case "account/rateLimits/read":
          return reply({});
        case "turn/start":
          if (f.early) send(f.early);
          reply({ turn: { id: "turn", status: "inProgress" } });
          for (const e of f.events) send(e);
          if (f.onStart) setImmediate(f.onStart);
      }
    });
    return child;
  });
  return f;
}

test("standalone search takes native results and actual terms, discarding self-reported sources", async (t) => {
  const f = await fixture(t);
  f.early = raw(dispatch);
  f.events = [
    event({ type: "webSearch", id: "search", action: null }, "item/started"),
    web({
      action: { type: "search", query: null, queries: ["actual", "second"] },
      results: [row, row, { ...row, url: "http://bad.org" }],
    }),
    raw({ type: "custom_tool_call_output", call_id: "c1", output: "ignored" }),
    finish(),
  ];
  assert.deepEqual(await f.search({ model: "fake" }), {
    text: "Answer",
    queries: ["actual", "second"],
    sources: [{ title: row.title, url: row.url, excerpt: row.snippet }],
  });
  const [{ file, argv, options }] = f.launches;
  assert.equal(file, "/usr/bin/sandbox-exec");
  assert.equal(options.shell, false);
  for (const opt of [
    'web_search="live"',
    "standalone_web_search",
    "shell_tool",
    "view_image",
    "unified_exec",
  ])
    assert.ok(argv.includes(opt));
  assert.ok(!argv.join(" ").includes(query));
  const { params: p } = f.calls.find((c) => c.method === "thread/start");
  assert.deepEqual(
    [p.dynamicTools, p.environments, p.runtimeWorkspaceRoots],
    [[], [], []],
  );
  assert.equal(p.useSearchMcp, false);
  assert.equal(p.approvalPolicy, "never");
  assert.equal(p.sandbox, "read-only");
  assert.equal(p.ephemeral, true);
  assert.deepEqual(await readdir(f.tmp), []);
});

test("no credit for agent claims, wrong turn, start only, error, or fake dispatcher output", async (t) => {
  const f = await fixture(t);
  for (const events of [
    [],
    [
      raw(dispatch),
      raw({
        type: "custom_tool_call_output",
        call_id: "c1",
        output: JSON.stringify(row),
      }),
    ],
    [{ ...web(), method: "item/started" }],
    [{ ...web(), params: { ...web().params, turnId: "other" } }],
    [web({ action: null })],
    [web({ action: { type: "search", query: " " } })],
    [web({ error: "oops" })],
    [web({ status: "failed" })],
    [web({ results: null })],
    [web(), web()],
    [
      raw(dispatch),
      web(),
      raw({ type: "custom_tool_call_output", call_id: "c1", status: "failed" }),
    ],
    [web({ results: [] })],
    [web({ results: [{ ...row, snippet: "" }] })],
    ...[
      "http://bad.org",
      "file:///tmp/example",
      "https://x:y@example.org",
      "https://127.1",
      "https://[::1]",
      "https://a.local",
      "https://localhost",
      "https://0x7f000001",
    ].map((url) => [web({ results: [{ ...row, url }] })]),
  ]) {
    f.events = [...events, finish()];
    await assert.rejects(f.search(), { code: "SEARCH_UNVERIFIED" });
  }
  f.events = [finish([web().params.item, answer])];
  await assert.rejects(f.search(), { code: "SEARCH_UNVERIFIED" });
  f.events = [web(), finish([], "failed")];
  await assert.rejects(f.search(), { code: "CODEX" });
});

test("reject extra tools, raw calls, approvals, snapshot tools and changed isolation", async (t) => {
  const f = await fixture(t);
  for (const e of [
    event({ type: "commandExecution" }),
    event({ type: "fileChange" }),
    event({ type: "mcpToolCall" }),
    event({ type: "dynamicToolCall" }),
    event({ type: "unknown" }),
    raw({ ...dispatch, namespace: "extra" }),
    raw({ ...dispatch, input: dispatch.input + "text(1)" }),
    web({ action: { type: "openPage" } }),
    { method: "item/tool/call", id: 7, params: ids },
    finish([answer, { type: "imageView" }]),
  ]) {
    f.events = [e, web(), finish()];
    await assert.rejects(f.search(), { code: "ISOLATION" });
  }
  f.mode = "cached";
  await assert.rejects(f.search(), { code: "ISOLATION" });
  f.mode = "live";
  f.thread = { sandbox: { type: "readOnly", networkAccess: true } };
  await assert.rejects(f.search(), { code: "ISOLATION" });
  f.version = "0.179.0";
  await assert.rejects(f.search(), { code: "ISOLATION" });
});

test("ordinary run and probe keep search disabled and reject webSearch in final snapshots", async (t) => {
  const f = await fixture(t);
  assert.equal((await probe()).available, true);
  for (const events of [
    [web(), finish()],
    [finish([web().params.item, answer])],
  ]) {
    f.events = events;
    await assert.rejects(
      run({
        cwd: f.tmp,
        prompt: query,
        signal: new AbortController().signal,
        write: false,
      }),
      { code: "ISOLATION" },
    );
  }
  for (const { argv } of f.launches) {
    assert.ok(argv.includes('web_search="disabled"'));
    assert.ok(!argv.includes("standalone_web_search"));
  }
  for (const { params } of f.calls.filter((c) => c.method === "thread/start"))
    assert.equal(params.isolatedDynamicTools, true);
});

test("check input before launch and interrupt cancellation", async (t) => {
  const f = await fixture(t);
  for (const options of [
    { query: " " },
    { query: "\0" },
    { query: 1 },
    { query: "x".repeat(2049) },
    { signal: null },
    { model: "a/b" },
  ])
    await assert.rejects(f.search(options), TypeError);
  await assert.rejects(f.search({ signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(f.launches.length, 0);
  const controller = new AbortController();
  f.onStart = () => controller.abort();
  f.events = [];
  await assert.rejects(f.search({ signal: controller.signal }), {
    name: "AbortError",
  });
  assert.deepEqual(f.calls.at(-1), {
    method: "turn/interrupt",
    params: ids,
    id: f.calls.at(-1).id,
  });
  assert.deepEqual(await readdir(f.tmp), []);
});

test("standalone single query with a native result, no links in the agent answer", async (t) => {
  const f = await fixture(t);
  f.events = [
    raw({ type: "additional_tools" }),
    raw(dispatch),
    event({ type: "webSearch", id: "search", action: null }, "item/started"),
    web({ query, action: { type: "search", query, queries: null } }),
    raw({ type: "custom_tool_call_output", call_id: "c1", output: [] }),
    finish([
      { ...answer, text: JSON.stringify({ text: "A summary.", sources: [] }) },
    ]),
  ];
  assert.deepEqual(await f.search(), {
    text: "A summary.",
    queries: [query],
    sources: [{ title: row.title, url: row.url, excerpt: row.snippet }],
  });
});

test("timeout interrupts a stalled search and cleans its scratch directory", async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.onStart = () => t.mock.timers.tick(120000);
  f.events = [web()];
  await assert.rejects(f.search(), { code: "TIMEOUT" });
  assert.equal(f.calls.at(-1).method, "turn/interrupt");
  assert.deepEqual(await readdir(f.tmp), []);
});
