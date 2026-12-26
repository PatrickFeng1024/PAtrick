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
