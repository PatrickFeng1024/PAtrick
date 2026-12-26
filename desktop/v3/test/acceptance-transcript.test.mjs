import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { transcript } from "../transcript.mjs";
import { researchRequest } from "../research.mjs";

const make = (x, by = "Codex") => transcript(JSON.stringify(x), by);
test("Agent envelopes display the complete original payload once, including fenced JSON and literal data", () => {
  const result =
    '  解释\n\n```js\nconst x = "🪐";\n```\n\n{"status":"completed","result":"data"}  ';
  for (const agent of ["Codex", "Antigravity"]) {
    const packet = { status: "completed", result };
    const text = "```json\n" + JSON.stringify(packet) + "\n```";
    assert.equal(transcript(text, agent).body, result);
    assert.equal(transcript(text, "你").body, text);
    assert.equal(make(packet, "PAtrick").body, JSON.stringify(packet));
    for (const data of [
      { status: "unknown", result: "unchanged" },
      { result: 23 },
      { status: "completed", result: { number: 1 } },
      { status: "needs_input", question: null },
      { steps: [false] },
    ]) {
      assert.equal(make(data, agent).body, JSON.stringify(data));
    }
    assert.equal(
      transcript('{"result": "unfinished', agent).body,
      '{"result": "unfinished',
    );
  }
});
test("Only the original goal, questions, replies and results appear. Details stay accessible without altering the journal", async () => {
  const { conversation } = await import("../transcript.mjs");
  const make = (by, x) => ({
    by,
    text: typeof x === "string" ? x : JSON.stringify(x),
  });
  const initial = make("PAtrick", {
    ownerText: "  设计\n列表  ",
    scope: { operation: "计划" },
    context: [{ text: "偏好" }],
    allocation: "policy",
  });
  const prompt = make("PAtrick", {
    step: "问问题",
    stepNumber: 1,
    approvedWriteTargets: ["a"],
    ownerAnswers: [],
  });
  const request = make(
    "PAtrick",
    researchRequest({ goal: "设计" }, { title: "位置？" }),
  );
  const messages = [
    initial,
    make("Codex", {
      plan: "实现列表",
      steps: [{ agent: "Antigravity", task: "问问题" }],
    }),
    prompt,
    make("Antigravity", {
      status: "needs_input",
      question: "位置？",
      options: [{ title: "右边" }],
    }),
    request,
    make("Antigravity", { candidates: [{ title: "选择" }] }),
    make("PAtrick", "底部"),
    make("Antigravity", {
      status: "completed",
      result: "结束",
      patches: [{ path: "a" }],
    }),
  ];
  const before = JSON.stringify(messages);
  const rows = conversation(messages, [{ channel: "auto", answer: "底部" }]);
  assert.deepEqual(
    rows.map((x) => x.body),
    ["  设计\n列表  ", "实现列表", "位置？", "底部", "结束"],
  );
  assert.equal(rows[3].decision.channel, "auto");
  assert.equal(rows[0].owner, true);
  assert.equal(rows[0].text, initial.text);
  assert.ok(rows.flatMap((x) => x.related ?? []).includes(prompt));
  assert.ok(rows.flatMap((x) => x.related ?? []).includes(request));
  assert.equal(before, JSON.stringify(messages));
});
test("Instructions chosen by the owner, multiline input and revision feedback survive without classifying them as automatic", async () => {
  const { conversation } = await import("../transcript.mjs");
  const input = '  {"stepNumber":1,"step":"raw","approvedWriteTargets":[]}\n';
  const msgs = [
    { by: "你", text: input },
    { by: "PAtrick", text: "第二项的原文" },
    {
      by: "PAtrick",
      text: JSON.stringify({
        step: "x",
        stepNumber: 1,
        approvedWriteTargets: [],
        ownerAnswers: ["请修订原文"],
      }),
    },
  ];
  const rows = conversation(msgs, [
    { channel: "desktop", answer: input },
    {
      channel: "desktop",
      answer: "第二项",
      choiceIndex: 1,
      options: [{}, { instruction: "第二项的原文" }],
    },
  ]);
  assert.deepEqual(
    rows.map((x) => x.body),
    [input, "第二项的原文", "请修订原文"],
  );
  assert.equal(rows[1].decision.channel, "desktop");
  assert.ok(rows.every((x) => x.decision?.channel !== "auto"));
  assert.equal(
    make({
      steps: [
        { agent: "Codex", task: "设计" },
        { agent: "Antigravity", task: "验收" },
      ],
    }).body,
    "1. 设计\n2. 验收",
  );
});
test("Partial JSON cannot flash metadata, incomplete character escapes or nested fake results", () => {
  const stream = (s) => transcript(s, "Antigravity", { streaming: true }).body;
  for (const key of ["question", "result", "plan"]) {
    const start = '```json\n{"status":"completed","' + key + '":"';
    assert.equal(stream(start + 'a\\n\\"b\\'), 'a\n"b');
    assert.equal(stream(start + "a\\u4"), "a");
    assert.equal(stream(start + "a\\uD83D"), "a");
    assert.equal(stream(start + "a\\uD83D\\uDE00"), "a😀");
    assert.equal(stream(start + '好","metadata":'), "好");
  }
  assert.equal(stream('{"inner":{"result":"fake"'), "");
  assert.equal(stream("逐字回复"), "逐字回复");
});
test("Chat markup renders lists, code and tables without loading agent-supplied HTML, scripts, images or links", async () => {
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
  new Function("module", "require", compiled.outputFiles[0].text)(
    mod,
    createRequire(import.meta.url),
  );
  const result =
    "# 标题\n\n1. **重点**\n\n~~~ts\nlet a = 1\n~~~\n\n| A |\n| --- |\n| B |\n\n![x](https://example.invalid/x)\n\n<a href='file:///'>X</a><script>alert(1)</script>";
  const render = (text, by) =>
    renderToStaticMarkup(
      createElement(mod.exports.ChatMessage, { text, by, en: true }),
    );
  const html = render(JSON.stringify({ status: "completed", result }), "Codex");
  for (const tag of ["ol", "strong", "code", "table"])
    assert.ok(html.includes("<" + tag));
  assert.doesNotMatch(
    html,
    /<(img|script|a|iframe)\b|file:\/{3}">|"completed"/i,
  );
  assert.match(html, /View original/);
  assert.match(html, /Copy code/);
  assert.doesNotMatch(render(result, "你"), /<strong>/);
});
