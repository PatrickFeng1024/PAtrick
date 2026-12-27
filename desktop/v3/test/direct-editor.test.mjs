import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composerMode,
  createChatEditor,
  continueList,
  shortcut,
} from "../composer-state.mjs";
import { conversation, transcript } from "../transcript.mjs";

const text =
  "  \t逐字 e\u0301 🌍\r\n" + '{"status":"completed","result":"你好"}  ';
const work = {
  id: "work",
  native: true,
  agent: "Codex",
  model: "example",
  permission: "readOnly",
  generation: 12,
  status: "waiting",
  phase: "chat",
  dispatch: "settled",
};
const active = { ...work, status: "active", dispatch: "accepted" };
const draft = {
  id: "work",
  projectId: null,
  status: "draft",
  goal: "",
  roots: [],
};
const request = (kind) => ({
  ...active,
  status: "waiting",
  phase: "request",
  request: {
    id: "req",
    kind,
    allowText: true,
    options: [{ id: "one", label: "仅一次" }],
  },
});
function fixture(w, handle) {
  const calls = [];
  const editor = createChatEditor(w, async (method, data) => {
    calls.push({ method, ...data });
    return handle ? handle(method, data) : { generation: 12 };
  });
  return { editor, calls };
}

test("first send flushes the exact latest draft before one chat request, with separate options", async () => {
  const saved = Promise.withResolvers();
  const { editor, calls } = fixture(draft, (method) =>
    method === "draft" ? saved.promise : { generation: 9 },
  );
  const attachments = [{ name: "例子.md", text: "材料" }];
  editor.draft(draft, "first");
  editor.draft(draft, text);
  editor.choose({
    manual: "Codex",
    model: "model",
    permission: "readOnly",
    attachments,
  });
  const done = editor.send(draft);
  await editor.send(draft);
  assert.deepEqual(
    calls.map((x) => x.method),
    ["draft"],
  );
  saved.resolve();
  await done;
  assert.deepEqual(
    calls.map((x) => x.method),
    ["draft", "draft", "chat"],
  );
  assert.equal(calls[1].text, text);
  const { requestId, ...actual } = calls[2];
  assert.match(requestId, /^[\da-f-]{36}$/i);
  assert.deepEqual(actual, {
    method: "chat",
    action: "send",
    id: draft.id,
    text,
    attachments,
    manual: "Codex",
    permission: "readOnly",
    model: "model",
  });
  assert.equal(editor.snapshot().text, "");
  assert.deepEqual(editor.snapshot().choice.attachments, []);
});

test("rejected persistence and rejected chat preserve the original and attachment for explicit retry", async () => {
  let failure = "draft";
  const { editor, calls } = fixture(draft, (method) => {
    if (failure === method) throw Error("refused");
    return { generation: 8 };
  });
  const attachments = [{ name: "例子.md", text: "示例" }];
  editor.draft(draft, text);
  editor.choose({ attachments });
  await assert.rejects(editor.send(draft), /refused/);
  assert.equal(calls.length, 1);
  failure = "chat";
  await assert.rejects(editor.send(draft), /refused/);
  assert.equal(editor.snapshot().text, text);
  assert.deepEqual(editor.snapshot().choice.attachments, attachments);
  failure = null;
  await editor.send(draft);
  assert.equal(calls.at(-1).text, text);
  assert.equal(editor.snapshot().text, "");
});

test("Escape while awaiting IPC targets the returned generation once and keeps newer input", async () => {
  const ack = Promise.withResolvers();
  const { editor, calls } = fixture(work, (_, d) =>
    d.action === "send" ? ack.promise : undefined,
  );
  editor.draft(work, text);
  const sending = editor.send(work);
  editor.draft(work, "newer");
  await editor.interrupt(work);
  await editor.interrupt(work);
  ack.resolve({ generation: 99 });
  await sending;
  assert.equal(editor.snapshot().text, "newer");
  assert.deepEqual(calls[1], {
    method: "chat",
    action: "stop",
    id: work.id,
    generation: 99,
  });
  const running = { ...active, generation: 99 };
  editor.observe(running);
  await editor.interrupt(running);
  await editor.send(running);
  assert.equal(calls.length, 2);
  editor.observe({ ...running, status: "paused" });
  assert.equal(editor.snapshot().stopping, false);
});

test("busy text queues, empty button stops, queue actions leave the unrelated draft alone", async () => {
  const w = { ...active, queue: [{ id: "line", text }] };
  const { editor, calls } = fixture(w);
  assert.equal(composerMode(w, { text: "   " }), "stop");
  assert.equal(composerMode(w, { text }), "queue");
  assert.equal(composerMode(w, { attachments: [{}] }), "queue");
  editor.draft(w, text);
  await editor.send(w);
  editor.draft(w, text);
  await editor.send(w);
  assert.notEqual(calls[0].requestId, calls[1].requestId);
  assert.equal(calls[0].action, "send");
  assert.equal(calls[0].text, text);
  editor.draft(w, "not queued");
  await editor.act(w, "edit", { queueId: "line", text: "  修订  " });
  await editor.act(w, "remove", { queueId: "line" });
  await editor.interrupt(w);
  assert.deepEqual(calls.slice(2), [
    {
      method: "chat",
      id: w.id,
      action: "edit",
      queueId: "line",
      text: "  修订  ",
    },
    { method: "chat", id: w.id, action: "remove", queueId: "line", text },
    { method: "chat", id: w.id, action: "stop", generation: w.generation },
  ]);
  assert.equal(editor.snapshot().text, "not queued");
});

test("questions and permissions answer only the offered request, with no permission via text", async () => {
  const w = request("permission");
  const { editor, calls } = fixture(w);
  editor.draft(w, text);
  await editor.send(w);
  await editor.interrupt(w);
  await editor.act(w, "answer", { text: "同意" });
  await editor.act(w, "answer", { optionId: "not-offered" });
  assert.equal(calls.length, 0);
  await editor.act(w, "answer", { optionId: "one" });
  assert.equal(editor.snapshot().text, text);
  await editor.act(w, "answer", { cancelled: true });
  const question = request("question");
  question.request.allowText = false;
  await editor.send(question);
  question.request.allowText = true;
  editor.choose({ attachments: [{ name: "a.md", text: "eg" }] });
  await editor.send(question);
  editor.choose({ attachments: [] });
  await editor.send(question);
  const target = {
    method: "chat",
    action: "answer",
    id: w.id,
    requestId: "req",
  };
  assert.deepEqual(calls, [
    { ...target, optionId: "one" },
    { ...target, cancelled: true },
    { ...target, text },
  ]);
});

test("uncertain only permits abandon, closed work is inert, known unsent work can resume", async () => {
  const w = {
    ...work,
    status: "paused",
    uncertain: true,
    dispatch: "unknown",
    queue: [{ id: "q", text }],
  };
  const { editor, calls } = fixture(w);
  editor.draft(w, text);
  for (const target of [
    w,
    { ...w, uncertain: false },
    { ...work, status: "done" },
    { ...work, phase: "accept" },
  ]) {
    await editor.send(target);
    await editor.act(target, "review");
    await editor.act(target, "resume");
    await editor.interrupt(target);
  }
  assert.equal(calls.length, 0);
  await editor.act(w, "abandon");
  assert.equal(editor.snapshot().text, text);
  await editor.act(
    { ...work, status: "paused", dispatch: "prepared" },
    "resume",
  );
  await editor.act({ ...work, status: "paused", queue: w.queue }, "resume");
  await editor.act(work, "review");
  assert.deepEqual(
    calls.map((x) => x.action),
    ["abandon", "resume", "resume", "review"],
  );
});

test("legacy interrupts and both decision paths retain the original question binding", async () => {
  const q = { id: "card", revision: 4 };
  for (const native of [false, true]) {
    const w = { ...work, native, phase: "reply", question: q };
    const { editor, calls } = fixture(w);
    editor.draft(w, text);
    await editor.act(w, "reply", { optionId: "b" });
    await editor.send(w, true);
    const target = {
      method: "reply",
      id: w.id,
      questionId: q.id,
      generation: 12,
      revision: q.revision,
    };
    assert.deepEqual(calls, [
      { ...target, optionId: "b" },
      { ...target, independent: true, text, attachments: [] },
    ]);
  }
  const old = { ...active, native: false };
  const { editor, calls } = fixture(old);
  editor.draft(old, text);
  await editor.send(old);
  await editor.interrupt(old);
  assert.deepEqual(calls, [
    { method: "control", action: "interrupt", id: old.id, generation: 12 },
  ]);
});

test("native visible text bypasses all legacy envelopes, including mixed history and long streams", () => {
  const packet = '{"status":"completed","result":"literal"}';
  const samples = [
    packet,
    '{"type":"reasoning","text":"例子"}',
    '{"ownerText":"标题","scope":{"operation":"例子"},"context":[]}',
    '{"step":"x","stepNumber":2,"approvedWriteTargets":[]}',
    '{"method":"turn/completed","params":{}}',
    "<think>示例</think> 原文",
    "  \t🌍\n" + "长".repeat(65537),
  ];
  const old = { by: "Codex", text: packet };
  const research = {
    by: "PAtrick",
    text: '{"operation":"compare-alternatives","question":"q","sources":[]}',
  };
  for (const by of ["你", "PAtrick", "Codex", "Antigravity"]) {
    const messages = samples.map((text) => ({ native: true, text, by }));
    const rows = conversation([old, research, ...messages]);
    assert.deepEqual(
      rows.map((m) => m.body),
      ["literal", ...samples],
    );
    for (const text of samples)
      assert.equal(
        transcript(text, by, { native: true, streaming: true }).body,
        text,
      );
  }
});

test("IME, repetition, modifiers and list continuations do not accidentally send", () => {
  const enter = { key: "Enter" };
  for (const key of [
    "altKey",
    "shiftKey",
    "metaKey",
    "ctrlKey",
    "repeat",
    "isComposing",
  ])
    assert.equal(shortcut({ ...enter, [key]: true }), false);
  assert.equal(shortcut({ ...enter, keyCode: 229 }), false);
  assert.equal(shortcut({ ...enter, metaKey: true }, "mod-enter"), true);
  assert.equal(shortcut({ ...enter, shiftKey: true }, "shift-enter"), true);
  const list = (s) => continueList(s, s.length, s.length);
  assert.deepEqual(list("  - [x] ok"), { start: 10, text: "\n  - [ ] " });
  assert.deepEqual(list("9.  test"), { start: 8, text: "\n10.  " });
  assert.deepEqual(list("line\n* "), { start: 5, text: "" });
  assert.equal(continueList("- ok", 1, 3), undefined);
});
