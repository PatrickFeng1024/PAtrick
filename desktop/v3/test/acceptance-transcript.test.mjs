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
test("Preview, step and research use only the matching outgoing envelope and keep permissions visible", () => {
  const first = make(
    {
      ownerText: "  goal\n",
      context: [{ text: "25 行" }],
      scope: { operation: "只计划", directories: ["A", "B"] },
      allocation: "分工原文",
      request: "protocol",
    },
    "PAtrick",
  );
  assert.equal(first.body, "  goal\n");
  assert.deepEqual(
    first.fields.map((x) => x[1]),
    ["A · B", "只计划", "分工原文", "25 行"],
  );
  const step = make(
    {
      step: "检查",
      stepNumber: 1,
      approvedWriteTargets: [],
      materials: { files: [{ path: "a.md", content: "not the title" }] },
    },
    "PAtrick",
  );
  assert.match(step.body, /检查/);
  assert.deepEqual(
    step.fields.map((x) => x[1]),
    ["只读", "a.md"],
  );
  const review = transcript(
    researchRequest({ goal: "设计" }, { title: "选什么？" }),
    "PAtrick",
  );
  assert.equal(review.body, "选什么？");
  assert.equal(review.fields.at(-1)[1], "设计");
});
test("Plans, questions, choices and evidence show up as prose and labeled fields", () => {
  const plan = make({
    plan: "完成计划",
    steps: [{ agent: "Codex", model: "sample", task: "复核" }],
  });
  assert.equal(plan.body, "完成计划");
  assert.match(plan.fields[0][0], /Codex \/ sample/);
  assert.equal(plan.fields[0][1], "复核");
  const option = {
    title: "轻量",
    pros: ["快"],
    cons: ["窄"],
    quote: "测试依据",
    instruction: "按原文执行",
  };
  const question = make({
    status: "needs_input",
    question: "哪一种？",
    options: [option],
  });
  assert.equal(question.body, "哪一种？");
  assert.deepEqual(
    question.fields.map((x) => x[1]),
    ["轻量", "快", "窄", "测试依据", "按原文执行"],
  );
  assert.deepEqual(make({ candidates: [option] }).fields, question.fields);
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
