import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeQuestion,
  canDiscardReply,
  composerAction,
  composerMode,
  createChatEditor,
  draftQueue,
  pendingReply,
  shortcut,
} from "../composer-state.mjs";

test("draft bursts are bounded, latest roots and text survive failed predecessors", async () => {
  const calls = [];
  const queue = draftQueue(async (d) => {
    calls.push(d);
    if (d.text === 0 || d.text === 100) throw Error("save");
  });
  for (let i = 0; i < 100; i++) queue.put({ text: i, roots: [i] });
  await queue.flush();
  assert.deepEqual(calls, [
    { text: 0, roots: [0] },
    { text: 99, roots: [99] },
  ]);
  queue.put({ text: 100 });
  await assert.rejects(queue.flush(), /save/);
  queue.put({ text: 101 });
  await queue.flush();
  assert.equal(calls.at(-1).text, 101);
});
test("preview, submit, stop, interrupted and reply use a single button", () => {
  const w = { status: "draft" };
  assert.equal(composerMode(w), "preview");
  assert.equal(composerMode(w, {}), "send");
  assert.equal(composerMode(w, {}, true), "stop");
  w.status = "active";
  assert.equal(composerMode(w), "stop");
  assert.equal(composerMode(w, null, false, true), "disabled");
  w.status = "paused";
  assert.equal(composerMode(w), "disabled");
  w.status = "waiting";
  w.phase = "reply";
  w.question = { researching: true };
  assert.equal(composerMode(w), "stop");
  w.question.researching = false;
  assert.equal(composerMode(w), "send");
  for (const extra of [
    { shiftKey: true },
    { isComposing: true },
    { repeat: true },
    { keyCode: 229 },
  ]) {
    assert.equal(shortcut({ key: "Enter", ...extra }), false);
  }
  assert.equal(shortcut({ key: "Enter" }), true);
});

test("V3.2 blocking questions precede queue and materials, dispatch uncertainty precedes everything", () => {
  const w = { status: "active", native: true, capabilities: { steer: true } };
  const draft = { text: "reply", attachments: [{ status: "failed" }] };
  assert.equal(composerAction(w, draft).reason, "attachments");
  assert.equal(composerAction(w, draft).canStop, true);
  const request = { kind: "permission", allowText: true };
  assert.equal(composerAction({ ...w, request }, draft).reason, "permission");
  request.kind = "question";
  request.allowText = false;
  assert.equal(composerAction({ ...w, request }, draft).reason, "options");
  request.allowText = true;
  assert.equal(
    composerAction({ ...w, request }, { text: "reply" }).mode,
    "answer",
  );
  assert.equal(
    composerAction({ ...w, request, dispatch: "unknown" }, { text: "reply" })
      .disabled,
    true,
  );
  assert.equal(composerAction(w, { text: "follow" }).alternate, "steer");
  assert.equal(
    composerAction(w, { text: "follow" }, { switching: true }).alternate,
    undefined,
  );
  assert.equal(
    composerAction(w, { text: "follow" }, { preferSteer: true }).mode,
    "steer",
  );
  assert.equal(
    composerAction(w, { text: "reply" }, { transcribing: true }).canStop,
    true,
  );
});

test("question slots and frozen next choice survive a delayed answer without eating follow-up edits", async () => {
  const w = {
    id: "work",
    generation: 3,
    rev: 1,
    native: true,
    status: "active",
    agent: "Codex",
    model: "base",
    phase: "chat",
  };
  const ack = Promise.withResolvers(),
    calls = [];
  const editor = createChatEditor(w, async (method, data) => {
    calls.push({ method, ...data });
    return data.action === "answer" ? ack.promise : { queued: true };
  });
  editor.draft(w, "  original \n");
  editor.select({ start: 2, end: 5, top: 4 });
  editor.choose({
    manual: "Antigravity",
    model: "sample",
    attachments: [{ ref: "a" }],
  });
  editor.editQueue({ id: "entry", text: "unsaved" });
  const q = {
    ...w,
    queue: [{ id: "entry" }],
    request: {
      kind: "question",
      id: "q",
      revision: 4,
      allowText: true,
      complex: false,
      fields: [{ type: "string" }],
    },
  };
  editor.observe(q);
  assert.equal(editor.snapshot().text, "");
  assert.deepEqual(editor.snapshot().choice.attachments, []);
  editor.draft(q, "  是  ");
  const answer = editor.send(q, false, { versioned: true });
  assert.equal(calls[0].action, "answer");
  assert.equal(calls[0].text, "  是  ");
  assert.equal(calls[0].requestedConfig, undefined);
  editor.observe({ ...w, queue: q.queue });
  assert.deepEqual(editor.selection(), { start: 2, end: 5, top: 4 });
  assert.equal(editor.snapshot().queueEdit.text, "unsaved");
  assert.equal(editor.snapshot().text, "  original \n");
  editor.draft(w, "later");
  ack.resolve({ generation: 3 });
  await answer;
  assert.equal(editor.snapshot().text, "later");
  await editor.send(w, false, { versioned: true });
  assert.equal(calls[1].requestedConfig.agent, "Antigravity");
  assert.equal(calls[1].clientMessageId, calls[1].requestId);
  assert.deepEqual(calls[1].attachments, [{ ref: "a" }]);
});

const question = {
  id: "q1",
  revision: 1,
  step: 0,
  manualOnly: true,
  private: true,
  title: "提醒服务要暂停推送吗？",
  allowText: true,
  options: [],
  returnMode: "followUp",
  grantRev: 4,
  sourceSession: { agent: "Codex", sessionId: "original", turnId: "turn" },
};
const waiting = {
  id: "work",
  rev: 12,
  generation: 7,
  native: true,
  nativeVersion: 2,
  status: "waiting",
  phase: "chat",
  dispatch: "settled",
  ...question.sourceSession,
  activeSession: { sessionId: "original" },
  question,
};
const linked = { replyKey: activeQuestion(waiting).key, grantRev: 4 };
const text = "  仅在站点停运时暂停。\n\t保留原文  ";
const attachments = [
  { name: "状态.png", ref: "picked", mimeType: "image/png" },
];
const prepared = {
  ...waiting,
  status: "paused",
  dispatch: "prepared",
  question: null,
  generation: 8,
  rev: 15,
  dispatchConfig: { replySessionId: "original" },
  pendingId: "message",
  clientMessageId: "message",
  messages: [
    {
      id: "message",
      by: "你",
      questionId: question.id,
      text,
      attachments: [{ name: "状态.png" }],
    },
  ],
};

function fixture(result, w = waiting) {
  const calls = [];
  const editor = createChatEditor(w, async (method, data) => {
    calls.push({ method, ...data });
    return method === "reply" ? result : { accepted: true };
  });
  editor.draft(w, text);
  editor.choose({ attachments });
  return { editor, calls };
}

test("manual prompts share the ordinary draft and never take over an unlinked send", async () => {
  const { editor, calls } = fixture(null, { ...waiting, question: null });
  const { draftId, draftRev } = editor.snapshot();
  editor.select({ start: 2, end: 5, top: 4 });
  editor.observe(waiting);
  assert.equal(activeQuestion(waiting).q, question);
  assert.equal(composerAction(waiting, { text }).mode, "send");
  assert.equal(composerAction(waiting, { attachments }).disabled, false);
  assert.equal(composerAction(waiting, { text }, linked).mode, "answer");
  assert.equal(composerAction(waiting, { attachments }, linked).disabled, true);
  assert.equal(
    composerAction(
      waiting,
      { text, attachments },
      { ...linked, unsupported: true },
    ).reason,
    "attachments",
  );
  assert.equal(editor.snapshot().draftId, draftId);
  assert.deepEqual(editor.selection(), { start: 2, end: 5, top: 4 });
  for (const action of ["reply", "answer", "review", "complete"])
    assert.equal(await editor.act(waiting, action, { cancelled: true }), false);
  await editor.interrupt(waiting);
  assert.deepEqual(calls, []);
  await editor.send(waiting, false, { versioned: true, grantRev: 4 });
  assert.equal(calls.length, 1);
  const [sent] = calls;
  assert.equal(sent.method, "chat");
  assert.equal(sent.action, "send");
  assert.equal(sent.questionId, undefined);
  assert.equal(sent.text, text);
  assert.deepEqual(sent.attachments, attachments);
  assert.equal(sent.draftId, draftId);
  assert.equal(sent.draftRev, draftRev);
  assert.equal(sent.expectedRev, waiting.rev);
  assert.equal(editor.snapshot().text, "");
});

test("an explicit manual reply sends the exact draft once and waits for acceptance", async () => {
  const receipt = Promise.withResolvers();
  const { editor, calls } = fixture(receipt.promise);
  const { draftId, draftRev } = editor.snapshot();
  const sent = editor.send(waiting, false, linked);
  await editor.send(waiting, false, linked);
  await editor.send(waiting, false);
  assert.deepEqual(calls, [
    {
      method: "reply",
      id: waiting.id,
      generation: waiting.generation,
      questionId: question.id,
      revision: 1,
      step: 0,
      text,
      attachments,
      independent: false,
      draftId,
      draftRev,
      expectedRev: waiting.rev,
      grantRev: 4,
    },
  ]);
  assert.equal(editor.snapshot().text, text);
  editor.observe({ ...prepared, status: "active" });
  assert.deepEqual(editor.snapshot().choice.attachments, attachments);
  editor.draft(prepared, "新的草稿");
  receipt.resolve({ accepted: true, dispatch: "accepted" });
  assert.equal(await sent, true);
  assert.equal(editor.snapshot().text, "新的草稿");
  assert.deepEqual(editor.snapshot().choice.attachments, []);
  await editor.send(waiting, false, linked);
  assert.equal(calls.length, 1);
});

test("an outstanding receipt blocks replay of either action on the same work revision", async () => {
  for (const dispatch of ["prepared", "unknown", "accepted"]) {
    const { editor, calls } = fixture({ dispatch });
    await editor.send(waiting, false, linked);
    assert.equal(editor.snapshot().text, dispatch === "accepted" ? "" : text);
    editor.draft(waiting, "下一条");
    await editor.send(waiting, false, linked);
    await editor.send(waiting, false);
    assert.equal(calls.length, 1);
  }
});

test("invalid links never degrade to a send, an RPC, or a different question", async () => {
  const { editor, calls } = fixture();
  for (const patch of [
    { id: "other" },
    { generation: 8 },
    { rev: 13 },
    { sessionId: "other" },
    { activeSession: { sessionId: "other" } },
    { sessionId: null, activeSession: null },
    { model: "other" },
    { turnId: "later" },
    { revoked: true },
    { stopping: true },
    { uncertain: true },
    { status: "stopped" },
    { request: { kind: "question", allowText: true, id: "rpc" } },
    { question: null },
    ...[
      { id: "q2" },
      { revision: 2 },
      { step: 1 },
      { manualOnly: false },
      { grantRev: 5 },
      { sourceSession: null },
    ].map((change) => ({ question: { ...question, ...change } })),
  ]) {
    const w = { ...waiting, ...patch };
    assert.equal(
      composerAction(w, { text }, linked).disabled,
      true,
      JSON.stringify(patch),
    );
    await editor.send(w, false, linked);
  }
  for (const flags of [
    { replyKey: "" },
    { replyKey: null },
    { replyKey: "old" },
    { grantRev: 5 },
    { grantRev: undefined },
    { switching: true },
  ])
    await editor.send(waiting, false, { ...linked, ...flags });
  editor.observe({ ...waiting, authorized: false });
  await editor.send(waiting, false, linked);
  editor.observe(waiting);
  editor.choose({ model: "next" });
  await editor.send(waiting, false, linked);
  assert.deepEqual(calls, []);
  await editor.send(waiting, false, { versioned: true, grantRev: 5 });
  assert.equal(calls[0].action, "send");
  assert.equal(calls[0].requestedConfig.model, "next");
});

test("a prepared answer can only resume in place, then consumes only the original revision", async () => {
  for (const edited of [false, true]) {
    const { editor, calls } = fixture({
      accepted: false,
      dispatch: "prepared",
    });
    assert.equal(await editor.send(waiting, false, linked), false);
    editor.observe(prepared);
    assert.equal(await editor.act(prepared, "newSession"), false);
    assert.equal(
      await editor.act({ ...prepared, dispatchConfig: null }, "newSession"),
      false,
    );
    assert.equal(pendingReply({ ...prepared, messages: [] }), true);
    assert.equal(await editor.act(prepared, "resume"), true);
    const writing = {
      ...prepared,
      status: "active",
      generation: 9,
      dispatch: "writing",
    };
    editor.observe(writing);
    await editor.send(writing, false);
    assert.deepEqual(
      calls.map((c) => c.action ?? c.method),
      ["reply", "resume"],
    );
    assert.equal(editor.snapshot().text, text);
    assert.deepEqual(editor.snapshot().choice.attachments, attachments);
    const added = { name: "新图.png", ref: "new" };
    if (edited) {
      editor.draft(writing, "另一条");
      editor.choose({ attachments: [...attachments, added] });
    }
    editor.observe(
      edited
        ? { ...writing, dispatch: "accepted" }
        : {
            ...writing,
            status: "waiting",
            dispatch: "settled",
            pendingId: null,
            dispatchConfig: null,
          },
    );
    assert.equal(editor.snapshot().text, edited ? "另一条" : "");
    assert.deepEqual(
      editor.snapshot().choice.attachments,
      edited ? [added] : [],
    );
  }
});

test("discard restores the pending text after restart, preserves edits and removes only consumed files", async () => {
  const { editor, calls } = fixture({ accepted: false, dispatch: "prepared" });
  await editor.send(waiting, false, linked);
  editor.observe(prepared);
  editor.draft(prepared, "另写的内容");
  const added = { name: "新图.png", ref: "new" };
  editor.choose({ attachments: [...attachments, added] });
  assert.equal(await editor.act(prepared, "discardReply"), true);
  assert.deepEqual(calls.at(-1), {
    method: "chat",
    action: "discardReply",
    id: prepared.id,
    generation: prepared.generation,
    expectedRev: prepared.rev,
  });
  assert.equal(editor.snapshot().text, "另写的内容");
  assert.deepEqual(editor.snapshot().choice.attachments, [added]);
  assert.equal(editor.snapshot().reattach, true);
  const ready = { ...waiting, question: null, generation: 9, rev: 16 };
  editor.observe(ready);
  await editor.send(ready, false, { versioned: true, grantRev: 5 });
  assert.equal(calls.at(-1).action, "send");
  assert.equal(calls.at(-1).text, "另写的内容");
  assert.deepEqual(calls.at(-1).attachments, [added]);
  assert.equal(editor.snapshot().reattach, false);
  const restarted = createChatEditor(prepared, async () => ({}));
  await restarted.act(prepared, "discardReply");
  assert.equal(restarted.snapshot().text, text);
  assert.deepEqual(restarted.snapshot().choice.attachments, []);
  assert.equal(restarted.snapshot().reattach, true);
  restarted.choose({ attachments: [added] });
  assert.equal(restarted.snapshot().reattach, false);
});

test("unknown delivery, failed discard and ordinary prepared sends keep their separate controls", async () => {
  const { editor, calls } = fixture({ dispatch: "unknown", accepted: false });
  assert.equal(await editor.send(waiting, false, linked), false);
  for (const patch of [
    { uncertain: true },
    { dispatch: "unknown" },
    { status: "active" },
    { dispatchConfig: null },
  ]) {
    const w = { ...prepared, ...patch };
    assert.equal(canDiscardReply(w), false);
    assert.equal(await editor.act(w, "discardReply"), false);
    await editor.send(w, false);
  }
  assert.equal(calls.length, 1);
  assert.equal(editor.snapshot().text, text);
  const failed = createChatEditor(prepared, async () => {
    throw Error("changed");
  });
  await assert.rejects(failed.act(prepared, "discardReply"), /changed/);
  assert.equal(failed.snapshot().text, "");
  const ordinary = {
    ...prepared,
    dispatchConfig: {},
    messages: [{ id: "message", text }],
  };
  assert.equal(await editor.act(ordinary, "newSession"), true);
  assert.equal(
    await editor.act({ ...waiting, question: null }, "complete"),
    true,
  );
  assert.equal(calls.at(-1).method, "markComplete");
});
