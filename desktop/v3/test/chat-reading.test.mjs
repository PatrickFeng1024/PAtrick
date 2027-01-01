import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { conversation, transcript } from "../transcript.mjs";

const json = JSON.stringify;
const agents = ["Codex", "Antigravity"];
const stream = (s, by = "Codex") => transcript(s, by, { streaming: true }).body;
const answer = '第一行 "引号" \\ 路径\n\n**中文** 🪐';
const result = { status: "completed", result: answer, question: "" };
const question = {
  status: "needs_input",
  kind: "fact",
  result: "",
  question: "采用哪份？",
};
const plan = {
  plan: "核对目标和范围",
  steps: [{ task: "核对", agent: "Codex", model: "" }],
};
const code = (value) => "\x60\x60\x60json\n" + value + "\n\x60\x60\x60";
const item = (text) => ({
  type: "agentMessage",
  phase: "final_answer",
  id: "m",
  text,
});
const done = (response) => ({
  event: "result",
  result: { status: "SUCCESS", num_turns: 1, response },
});
const noise = { type: "reasoning", text: "never visible" };
const tool = {
  event: "step_update",
  step_update: {
    step_type: "tool",
    tool_info: { parameters: { query: "never visible" } },
  },
};

test("every split of real plan, question and patch-first result yields only safe prefixes", () => {
  for (const by of agents)
    for (const [wire, expected] of [
      [json({ steps: plan.steps, plan: plan.plan }), plan.plan],
      [
        json({
          options: [{ title: "fake", instruction: '"}', result: "secret" }],
          ...question,
        }),
        question.question,
      ],
      [
        json({
          patches: [{ content: '{"result":"fake"}', before: "secret" }],
          requiresApproval: false,
          ...result,
        }),
        answer,
      ],
      [code(json(result)), answer],
      [
        json({ question: "", ...result }).replace("🪐", "\\ud83e\\ude90"),
        answer,
      ],
    ]) {
      let prior = "";
      for (let n = 0; n <= wire.length; n++) {
        const body = stream(wire.slice(0, n), by);
        assert.ok(
          body.isWellFormed() &&
            expected.startsWith(body) &&
            body.startsWith(prior),
          json({ n, body, prior, wire }),
        );
        prior = body;
      }
      assert.equal(prior, expected);
      assert.equal(transcript(wire, by).body, expected);
    }
});
test("bounded stream never promotes hidden fields or partial characters, final copy is complete", () => {
  for (const text of [
    '{"status":"failed","result":"never visible',
    '{"type":"tool","status":"completed","result":"never visible',
    '{"patches":[{"result":"never visible"}],"status":"completed",',
    '{"event":"result","result":{"status":"SUCCESS","response":"never visible',
    '{"x":' + "[".repeat(10000) + '{"result":"never visible',
    '{"status":"completed","result":"fake"}\n{"type":"reasoning"',
    "<think>private",
  ])
    assert.equal(stream(text), "");
  const start = '{"status":"completed","result":"前';
  for (const ending of ["\\", "\\u123", "\\uD83D", "\\uDE00", "\\x", "\ud800"])
    assert.equal(stream(start + ending), "前");
  assert.equal(stream("普通文字\ud800"), "普通文字");
  assert.equal(stream(start + '\\uD800"}'), "前");
  const huge = "长".repeat(200000) + "结束";
  const wire = json({ ...result, result: huge });
  const partial = stream(wire);
  assert.ok(
    partial.length > 0 && partial.length <= 65536 && huge.startsWith(partial),
  );
  assert.equal(transcript(wire, "Codex").body, huge);
});
test("Codex completed items, app-server turns, CLI and response events only render final assistant output", () => {
  const final = item(json(result));
  for (const x of [
    final,
    { method: "item/completed", params: { item: final } },
    {
      method: "turn/completed",
      params: {
        turn: {
          status: "completed",
          items: [noise, final, { ...item("ignore"), phase: "commentary" }],
        },
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [noise, { type: "output_text", text: json(result) }],
      },
    },
    {
      type: "item.completed",
      item: { type: "agent_message", text: json(result) },
    },
    {
      type: "event_msg",
      payload: { type: "agent_message", message: json(result) },
    },
  ])
    assert.equal(transcript(json(x), "Codex").body, answer);
  for (const x of [
    noise,
    { ...final, phase: "commentary" },
    { ...final, moderation: { display: { mode: "hide" } } },
    {
      type: "response_item",
      payload: { type: "function_call", arguments: json(result) },
    },
    {
      method: "item/completed",
      params: { item: { type: "commandExecution", text: "hidden" } },
    },
    {
      method: "turn/completed",
      params: { turn: { status: "failed", items: [final] } },
    },
  ])
    assert.equal(transcript(json(x), "Codex").body, "");
  assert.equal(
    transcript(
      [noise, final]
        .map((x) => json({ method: "item/completed", params: { item: x } }))
        .join("\n"),
      "Codex",
    ).body,
    answer,
  );
});

test("Antigravity successful final only, related records and raw text survive projection", () => {
  const raw = done(code(json(question)));
  for (const x of [
    raw,
    raw.result,
    {
      event: "result",
      result: { status: "SUCCESS", structured_output: question },
    },
  ])
    assert.equal(transcript(json(x), "Antigravity").body, question.question);
  for (const x of [
    tool,
    done(""),
    { event: "result", result: { status: "ERROR", response: "secret" } },
  ])
    assert.equal(transcript(json(x), "Antigravity").body, "");
  assert.equal(
    transcript([json(tool), json(raw)].join("\n"), "Antigravity").body,
    question.question,
  );
  const messages = [tool, raw].map((x) => ({
    by: "Antigravity",
    text: json(x),
  }));
  const before = json(messages);
  const rows = conversation(messages);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, json(raw));
  assert.deepEqual(rows[0].related, [messages[0]]);
  assert.equal(json(messages), before);
  assert.equal(conversation(messages.slice(0, 1))[0].text, json(tool));
});

test("no recursive packet mining, role confusion or rewriting code examples and unknown content", () => {
  const sample = code(json(result));
  for (const by of agents) {
    for (const text of [
      "示例\n\n" + sample,
      sample + "\n结束",
      code(json(noise)),
      code('{"result":"literal"}'),
      json({ steps: [{ task: "unknown" }] }),
      json({ example: result }),
      json({ status: "unknown", result: "原样" }),
      '{"status":"completed","result":"unfinished',
    ])
      assert.equal(transcript(text, by).body, text);
    assert.equal(
      transcript(json({ status: "completed", result: sample }), by).body,
      sample,
    );
    assert.equal(transcript("<think>private</think>\n公开", by).body, "公开");
    assert.equal(
      transcript(code("<think>sample</think>"), by).body,
      code("<think>sample</think>"),
    );
  }
  for (const by of ["你", "PAtrick"])
    for (const text of [
      json(result),
      json(item("raw")),
      json(tool),
      sample,
      "<think>literal</think>",
    ])
      assert.equal(transcript(text, by).body, text);
  const hidden = json({
    ...result,
    result: "<think>private</think><analysis>hidden</analysis>公开",
  });
  for (let i = 1; i <= hidden.length; i++)
    assert.ok("公开".startsWith(stream(hidden.slice(0, i))));
  assert.equal(transcript(hidden, "Codex").body, "公开");
  const fake = json({
    step: "literal",
    stepNumber: 1,
    approvedWriteTargets: [],
  });
  const [row] = conversation(
    [{ by: "PAtrick", text: fake }],
    [{ channel: "desktop", answer: fake }],
  );
  assert.equal(row.body, fake);
  assert.equal(row.decision.channel, "desktop");
});

test("chat renders stable Markdown, inert links, language and per-block copy without changing message roles", async () => {
  const compiled = await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ["../ChatMessage.jsx"],
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    bundle: true,
    external: ["react", "react/jsx-runtime", "lucide-react"],
    write: false,
  });
  const mod = { exports: {} };
  // Invoke the actual copy handlers using a synthetic navigator, without
  // touching the host clipboard or needing a browser.
  const require = createRequire(import.meta.url);
  const runtime = require("react/jsx-runtime");
  const buttons = [],
    copied = [];
  const track = (fn) => (tag, props, key) => {
    if (tag === "button") buttons.push(props);
    return fn(tag, props, key);
  };
  const jsx = {
    ...runtime,
    jsx: track(runtime.jsx),
    jsxs: track(runtime.jsxs),
  };
  new Function("module", "require", "navigator", compiled.outputFiles[0].text)(
    mod,
    (key) => (key === "react/jsx-runtime" ? jsx : require(key)),
    { clipboard: { writeText: async (value) => copied.push(value) } },
  );
  const render = (text, props = {}) =>
    renderToStaticMarkup(
      createElement(mod.exports.ChatMessage, {
        text,
        by: "Antigravity",
        ...props,
      }),
    );
  const prose =
    "第一段 **重点**\n\n第二段\n\n> 引用\n\n3. 三\n4. 四\n\n- [x] 核对\n\n|列|单位|\n|:-:|-:|\n|值|42|\n\n~~~ts title=demo\nconst a = 1;\n~~~\n\n![image](https://example.invalid)\n\n<script>bad()</script>";
  const html = render(json(done(json({ status: "completed", result: prose }))));
  for (const part of [
    "<blockquote>",
    '<ol start="3">',
    "☑",
    '<th scope="col" data-align="center"',
    '<td data-align="right">42',
    "TypeScript",
    "切换自动换行",
    "滚至消息顶部",
    "复制代码",
    "查看原文",
    "复制正文",
    "<code>const a = 1;</code>",
  ])
    assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, /<(?:script|iframe|img|a|input)\b|title=demo|复制段落/);
  for (const label of ["复制代码", "复制正文"])
    await buttons.find((b) => b["aria-label"] === label).onClick();
  assert.deepEqual(copied, ["const a = 1;", prose]);
  const untagged = render("~~~\nplain line\n~~~");
  assert.doesNotMatch(untagged, /class="code-head"|class="code-language"/);
  assert.match(untagged, /class="message-code no-lang"/);
  const growing = render("已完 **重点**\n\n~~~ts\nlet a = 1;\n\n未结束", {
    streaming: true,
  });
  assert.match(growing, /<strong>重点<\/strong>/);
  assert.match(growing, /~~~ts/);
  assert.doesNotMatch(growing, /<button|<pre>/);
  assert.match(
    render("~~~ts\nlet x\n~~~\n\n未结束", { streaming: true }),
    /<pre><code>let x/,
  );
  assert.match(render(prose, { by: "你" }), /outgoing user/);
  assert.doesNotMatch(
    render(prose, { by: "PAtrick" }),
    /outgoing user|<blockquote>/,
  );
  assert.match(
    render("自动", {
      by: "PAtrick",
      view: { body: "自动", decision: { channel: "auto" } },
    }),
    /outgoing +automatic/,
  );
});
