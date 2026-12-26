// Opt-in microbenchmarks. No IPC latency, rendering or provider wait included.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../journal.mjs";
import { installProjects } from "../projects.mjs";
import { conversation, transcript } from "../transcript.mjs";
import { appendFlow } from "../chat-flow.mjs";
import { draftQueue } from "../composer-state.mjs";

function sample(run) {
  const t = performance.now();
  const result = run();
  assert.ok(result);
  return performance.now() - t;
}
function report(label, times) {
  const [before, after] = times.map(
    (x) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)],
  );
  console.log(
    label,
    JSON.stringify({
      beforeMs: +before.toFixed(3),
      afterMs: +after.toFixed(3),
      ratio: +(before / after).toFixed(1),
    }),
  );
}
const works = Array.from({ length: 100 }, (_, i) => ({
  id: String(i),
  rev: 43,
  status: "active",
  messages: [{ text: String(i) + "a".repeat(8192), by: "Codex" }],
}));
const messages = Array.from({ length: 200 }, (_, i) => ({
  by: i % 2 ? "Codex" : "Antigravity",
  text: JSON.stringify({
    status: "completed",
    result: "# Overview\n" + i + "内容".repeat(260),
  }),
}));
const packet = {
  id: "9",
  rev: 43,
  agent: "Codex",
  stream: 1,
  delta: "x".repeat(1024),
  offset: 0,
};
const frames = Array.from({ length: 50 }, (_, i) =>
  JSON.stringify({
    status: "completed",
    result: "x".repeat(i * 40 + 100),
  }).slice(0, -2),
);
for (const [label, before, after] of [
  [
    "100 clones",
    () => {
      let item;
      for (let i = 0; i < 100; i++)
        item = structuredClone({
          works,
          streaming: { 9: { text: packet.delta, agent: "Codex" } },
        });
      return item;
    },
    () => {
      let item;
      for (let i = 0; i < 100; i++) item = structuredClone({ flow: packet });
      return item;
    },
  ],
  [
    "50 live projections",
    () => {
      for (const text of frames) {
        conversation(messages);
        transcript(text, "Codex", { streaming: true });
      }
      return true;
    },
    () => {
      for (const text of frames) transcript(text, "Codex", { streaming: true });
      return true;
    },
  ],
]) {
  const samples = [[], []];
  for (let t = 0; t < 13; t++)
    for (const i of t % 2 ? [1, 0] : [0, 1])
      samples[i].push(sample(i ? after : before));
  report(label, samples);
}
let current,
  oldBytes = 0,
  bytes = 0;
for (let i = 0; i < 256; i++) {
  const next = { ...packet, offset: i * 1024 };
  current = appendFlow(current, next, 43);
  oldBytes += current.text.length;
  bytes += next.delta.length;
}
assert.equal(current.text.length, 262144);
console.log("long stream text bytes", oldBytes, bytes);
const dir = await mkdtemp(join(tmpdir(), "pat-draft-bench-"));
const db = await openJournal(dir);
try {
  const ctx = {
    dir,
    db,
    api: {},
    views: [],
    save: (...args) => db.save(...args),
  };
  installProjects(ctx);
  const results = [[], []];
  for (let round = 0; round < 9; round++)
    for (const i of round % 2 ? [1, 0] : [0, 1]) {
      const id = "draft-" + round + "-" + i,
        start = db.seq;
      const q = draftQueue(ctx.api.draft);
      const before = performance.now();
      for (let j = 1; j <= 100; j++) {
        const data = { id, text: "字".repeat(j) };
        if (i) q.put(data);
        else await ctx.api.draft(data);
      }
      await q.flush();
      results[i].push(performance.now() - before);
      assert.equal(db.seq - start, i ? 2 : 100);
      assert.equal(db.get("work:" + id).goal, "字".repeat(100));
    }
  report("100 draft edits", results);
} finally {
  await db.close();
  await rm(dir, { recursive: true, force: true });
}
