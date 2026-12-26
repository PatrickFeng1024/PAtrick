import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { probe, run, search } from "../agy.mjs";

// Synthetic stream-json frames with the fields observed on agy 1.6.4.
// The registry is populated even when a particular agent has no tools.
const model = "gemini-4-carbon-low",
  other = "gemini-helium-medium";
const id = "c33ce310-934f-4bfd-ba1b-56c48188ab29";
const query = "WCAG 2.2";
const actual = "W3C WCAG 2.2 recommendation";
const source = {
  title: "Web Content Accessibility Guidelines (WCAG) 2.2",
  url: "https://www.w3.org/TR/WCAG22/",
  excerpt: "网页内容无障碍指南。",
};
const text = "这是测试答复。";
const answer = (rows) => text + "\n\nPATRICK_SOURCES=" + JSON.stringify(rows);
const result = (overrides = {}) => ({
  event: "result",
  result: {
    conversation_id: id,
    status: "SUCCESS",
    num_turns: 1,
    response: answer([source]),
    ...overrides,
  },
});
const step = (step_type, step_index, fields = {}) => ({
  event: "step_update",
  step_update: {
    conversation_id: id,
    step_type,
    step_index,
    state: "DONE",
    ...fields,
  },
});
const info = (q = actual) => ({ name: "search_web", parameters: { query: q } });
const tool = (fields = {}) =>
  step("tool", 2, { tool_name: "search_web", tool_info: info(), ...fields });
const active = tool({ state: "ACTIVE" }),
  done = tool({ duration_seconds: 5.37 });

async function mockCli(t) {
  const home = await fs.mkdtemp(join(process.cwd(), ".agy8-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  t.mock.method(os, "homedir", () => home);
  t.mock.method(os, "tmpdir", () => home);
  t.mock.method(os, "platform", () => "darwin");
  await fs.mkdir(join(home, ".local/bin"), { recursive: true });
  await fs.writeFile(join(home, ".local/bin/agy"), "");
  await fs.mkdir(join(home, ".gemini/config/projects"), { recursive: true });
  await fs.writeFile(
    join(home, ".gemini/config/projects/default-cli-project.json"),
    JSON.stringify({
      id: "default-cli-project",
      name: "CLI Project",
      projectResources: {},
    }),
  );
  const state = {
    home,
    calls: [],
    events: [active, done, result()],
    "--version": "1.6.4",
    login: "Signed in as synthetic@example.invalid (Google OAuth).",
    models:
      model + "\tGemini Carbon (Low)\n" + other + "\tGemini Helium (Medium)",
    usage: "{}",
  };
  t.mock.method(childProcess, "spawn", (bin, argv, options) => {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stdin: new PassThrough(),
    });
    const cmd = argv[argv.indexOf("--log-file") + 2];
    const call = { bin, argv, options, cmd, input: "" };
    state.calls.push(call);
    proc.stdin.on("data", (chunk) => {
      call.input += chunk;
    });
    setImmediate(() => {
      const send = (frame) => {
        const bytes = Buffer.from(JSON.stringify(frame) + "\n");
        const cut = bytes.indexOf(Buffer.from("测")) + 1;
        proc.stdout.write(bytes.subarray(0, cut));
        proc.stdout.write(bytes.subarray(cut));
      };
      if (cmd === "--agent") {
        call.agent = readFileSync(
          join(options.cwd, ".agents/agents/patrick.md"),
          "utf8",
        );
        send({
          event: "init",
          conversation_id: id,
          init: {
            agent: "patrick",
            model: argv[argv.indexOf("--model") + 1],
            cwd: options.cwd,
            permission_mode: "strict",
            tools: ["run_command", "search_web", "finish"],
            ...state.init,
          },
        });
        state.afterInit?.();
        for (const event of state.events) send(event);
      } else proc.stdout.write(state[cmd] + "\n");
      proc.stdout.end();
      proc.emit("close", cmd === "--agent" ? (state.exit ?? 0) : 0);
    });
    return proc;
  });
  return state;
}

test("search binds native search_web receipts, separates agent claims and keeps the isolated profile", async (t) => {
  const s = await mockCli(t);
  s.events = [
    step("user_input", 0),
    step("agent_response", 1),
    active,
    done,
    step("agent_response", 3, { state: "ACTIVE", text_delta: "partial" }),
    step("agent_response", 3, { text_delta: "more" }),
    result({
      response:
        answer([source, source, { ...source, url: "http://www.w3.org/" }]) +
        "\n",
    }),
  ];
  const request = '/skill "quoted" @path';
  const response = await search({
    query: request,
    model: other,
    signal: new AbortController().signal,
  });
  assert.deepEqual(response, {
    text,
    queries: [actual],
    sources: [
      {
        ...source,
        excerpt: "【Agent 自报摘要，来源未独立核验】" + source.excerpt,
      },
    ],
  });
  assert.deepEqual(
    s.calls.map((c) => c.cmd),
    ["--version", "login", "models", "--agent"],
  );
  const { argv, options, bin, agent, input } = s.calls.at(-1);
  assert.equal(bin, "/usr/bin/sandbox-exec");
  assert.equal(options.shell, false);
  assert.equal(options.detached, true);
  assert.match(argv[1], /deny file-write\* process-exec file-read-data/);
  assert.equal(options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
  assert.equal(options.env.GEMINI_API_KEY, undefined);
  assert.ok(
    argv.includes("--no-server") && argv.includes("--disable-slash-commands"),
  );
  assert.equal(argv[argv.indexOf("--model") + 1], other);
  assert.ok(!argv.includes("--json-schema"));
  assert.deepEqual(
    agent.split("\n").filter((l) => l.startsWith("tools:")),
    ["tools: [search_web]"],
  );
  assert.match(agent, /excludeDefaultComponents: true/);
  assert.ok(!JSON.stringify([argv, agent, options.env]).includes("/skill"));
  const message = JSON.parse(input);
  assert.equal(message.event, "user");
  assert.equal(JSON.parse(message.message.content.split("\n").at(-1)), request);
  const settings = JSON.parse(argv[argv.indexOf("--settings") + 1]);
  assert.equal(settings.toolPermission, "strict");
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.equal(settings.useG1Credits, false);
  assert.deepEqual(settings.permissions.deny, [
    "read_file(*)",
    "write_file(*)",
    "command(*)",
    "mcp(*)",
    "read_url(*)",
    "execute_url(*)",
  ]);
  await assert.rejects(fs.stat(options.cwd), { code: "ENOENT" });
});

test("a registry listing, agent text, missing, failed, mismatched or extra steps never prove search", async (t) => {
  const s = await mockCli(t);
  for (const events of [
    [],
    [result()],
    [step("agent_response", 1, { text_delta: JSON.stringify(done) }), result()],
    [active, result()],
    [done, result()],
    [active, done],
    [active, done, active, done, result()],
    [active, done, step("finish", 3), result()],
    [
      active,
      done,
      step("agent_response", 3, { tool_name: "run_command" }),
      result(),
    ],
    ...[
      { state: "ERROR" },
      { state: "CANCELLED" },
      { error: "private diagnostic" },
      { tool_info: { ...info(), is_error: true } },
      { conversation_id: "different" },
      { step_index: 5 },
      { step_type: "search_web" },
      { tool_name: "read_url_content" },
      { tool_info: { ...info(), name: "run_command" } },
      { tool_info: info("") },
      { tool_info: info("different") },
      { tool_info: info(null) },
      { tool_info: { ...info(), parameters: { query: actual, path: "/tmp" } } },
      { tool_info: undefined },
    ].map((fields) => [active, tool(fields), result()]),
    ...[
      "run_command",
      "view_file",
      "write_to_file",
      "mcp",
      "read_url_content",
    ].map((name) => [
      active,
      done,
      tool({ tool_name: name, tool_info: { name } }),
      result(),
    ]),
    ...[
      { status: "ERROR" },
      { error_code: "FAILED" },
      { model: other },
      { num_turns: 2 },
      { conversation_id: "other" },
    ].map((fields) => [active, done, result(fields)]),
    [active, done, result(), result()],
  ]) {
    s.events = events;
    await assert.rejects(search({ query }), { code: "PROTOCOL" });
  }
  s.events = [
    active,
    done,
    result({ status: "ERROR", error_code: "QUOTA_EXCEEDED" }),
  ];
  await assert.rejects(search({ query }), { code: "QUOTA" });
  s.events = [active, done, result()];
  s.exit = 1;
  await assert.rejects(search({ query }), { code: "UNAVAILABLE" });
});

test("rejects responses without a public HTTPS source, title, excerpt and normal answer", async (t) => {
  const s = await mockCli(t);
  for (const response of [
    text,
    answer([]),
    answer({}),
    answer([source]).replace(text, ""),
    text + "\nPATRICK_SOURCES={bad private diagnostic",
    answer([source]) + "\nPATRICK_SOURCES=[]",
    ...[
      null,
      { ...source, title: " " },
      { ...source, excerpt: "" },
      { ...source, excerpt: 123 },
    ].map((r) => answer([r])),
    ...[
      "not a url",
      "http://www.w3.org",
      "file:///tmp/secret",
      "https://name:password@www.w3.org",
      "https://localhost",
      "https://machine.local",
      "https://private.internal",
      "https://[::1]",
      "https://127.1",
      "https://10.0.0.4",
      "https://0x7f000001",
      "https://www.w3.org\\private",
    ].map((url) => answer([{ ...source, url }])),
  ]) {
    s.events = [active, done, result({ response })];
    await assert.rejects(
      search({ query }),
      (e) => e.code === "PROTOCOL" && !e.message.includes("diagnostic"),
    );
  }
});

test("search checks inputs, model, version, login and strict init before writing stdin", async (t) => {
  const s = await mockCli(t);
  for (const input of [
    undefined,
    null,
    0,
    [],
    {},
    " ",
    "a\0b",
    "a\nb",
    "\ud800",
    "x".repeat(2049),
  ])
    await assert.rejects(search({ query: input }), { code: "INPUT" });
  for (const extra of [{ model: "--resume" }, { model: 1 }, { signal: {} }])
    await assert.rejects(search({ query, ...extra }), { code: "INPUT" });
  await assert.rejects(search({ query, signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(s.calls.length, 0);
  await assert.rejects(search({ query, model: "missing" }), { code: "MODEL" });
  s["--version"] = "1.6.5";
  await assert.rejects(search({ query }), { code: "VERSION" });
  s["--version"] = "1.6.4";
  const login = s.login;
  s.login = "not logged in";
  await assert.rejects(search({ query }), { code: "LOGIN" });
  assert.ok(!s.calls.some((c) => c.cmd === "--agent"));
  s.login = login;
  s.init = { permission_mode: "always-proceed" };
  await assert.rejects(search({ query }), { code: "PROTOCOL" });
  assert.equal(s.calls.at(-1).input, "");
});

test("abort and timeout discard late successes and clean the workspace", async (t) => {
  const s = await mockCli(t);
  const controller = new AbortController();
  s.afterInit = () => controller.abort();
  await assert.rejects(search({ query, signal: controller.signal }), {
    name: "AbortError",
    code: "ABORT_ERR",
  });
  await assert.rejects(fs.stat(s.calls.at(-1).options.cwd), { code: "ENOENT" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  s.afterInit = () => t.mock.timers.tick(120000);
  await assert.rejects(search({ query }), { code: "TIMEOUT" });
  await assert.rejects(fs.stat(s.calls.at(-1).options.cwd), { code: "ENOENT" });
});

test("run cannot opt in to search and probe never starts an agent", async (t) => {
  const s = await mockCli(t);
  for (const schema of [undefined, { type: "object" }]) {
    await assert.rejects(
      run({
        prompt: query,
        cwd: s.home,
        write: false,
        schema,
        web: true,
        search: true,
      }),
      { code: "PROTOCOL" },
    );
    assert.match(
      s.calls.at(-1).agent,
      schema ? /tools: \[finish\]/ : /tools: \[\]/,
    );
  }
  const schema = { type: "object" };
  const request = { prompt: query, cwd: s.home, write: false, schema };
  const structured = result({
    json_schema: schema,
    structured_output: {},
    response: "{}",
  });
  s.events = [
    step("finish", 1, { tool_name: "finish", tool_info: { name: "finish" } }),
    structured,
  ];
  assert.deepEqual((await run(request)).output, {});
  s.events = [
    step("finish", 1, { tool_name: "search_web", tool_info: info() }),
    structured,
  ];
  await assert.rejects(run(request), { code: "PROTOCOL" });
  s.calls.length = 0;
  await probe();
  assert.deepEqual(
    s.calls.map((c) => c.cmd),
    ["--version", "login", "models", "usage"],
  );
});
