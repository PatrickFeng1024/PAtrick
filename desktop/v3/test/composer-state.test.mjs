import assert from "node:assert/strict";
import { test } from "node:test";
import { composerMode, draftQueue, shortcut } from "../composer-state.mjs";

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

import { composerAction, createChatEditor } from "../composer-state.mjs";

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
