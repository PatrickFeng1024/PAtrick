import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { runtime } from "../runtime.mjs";
import { appendFlow, windowUsage } from "../chat-flow.mjs";

test("streaming merges a repeated prefix, repairs gaps and rejects old turns", () => {
  const p = { stream: 2, offset: 0, delta: "甲乙", agent: "Codex", rev: 4 };
  const row = appendFlow(undefined, p, 4);
  assert.equal(appendFlow(row, p, 4), row);
  assert.equal(appendFlow(row, { ...p, stream: 1 }, 4), row);
  assert.equal(appendFlow(row, { ...p, rev: 3 }, 4), row);
  assert.equal(appendFlow(row, { ...p, offset: 3 }, 4), null);
  assert.equal(
    appendFlow(row, { ...p, offset: 1, delta: "乙丙" }, 4).text,
    "甲乙丙",
  );
  for (const n of [-1, NaN, "2", 0.1])
    assert.equal(
      windowUsage({ last: { totalTokens: n }, modelContextWindow: 2 }),
      undefined,
    );
  assert.equal(
    windowUsage({ last: { totalTokens: 3 }, modelContextWindow: null }),
    undefined,
  );
});

test("interrupt cancels only the visible generation and does not resend plans", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pat-nd-"));
  const packets = [];
  let write,
    stopped = false,
    calls = 0;
  const fake = {
    probe: async () => ({ available: true }),
    run: ({ onText, signal }) =>
      new Promise((_, reject) => {
        calls++;
        write = onText;
        write("text");
        signal.addEventListener(
          "abort",
          () => {
            stopped = true;
            reject(Error("cancelled"));
          },
          { once: true },
        );
      }),
  };
  const app = await runtime({
    dir,
    changed(e) {
      if (e?.flow) packets.push(e.flow);
    },
    providers: { Codex: fake },
  });
  t.after(async () => {
    await app.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const { api } = app,
    d = { id: "turn", manual: "Codex" };
  await api.preferences({ ...api.snapshot().settings, agents: ["Codex"] });
  await api.probe();
  await api.draft({ ...d, text: "请求" });
  const v = await api.preview(d);
  await api.submit({ ...d, digest: v.digest });
  async function received(n) {
    for (let i = 0; i < 150 && packets.length < n; i++) await delay(10);
    assert.equal(packets.length, n);
  }
  await received(1);
  write("2");
  await received(2);
  assert.deepEqual(
    packets.map((p) => [p.offset, p.delta]),
    [
      [0, "text"],
      [4, "2"],
    ],
  );
  const w = api.snapshot().works[0];
  assert.equal(packets[0].rev, w.rev);
  const stop = { id: d.id, action: "interrupt", generation: w.generation };
  await assert.rejects(api.control({ ...stop, generation: 0 }), /该轮/);
  assert.equal(stopped, false);
  await api.control(stop);
  write("late");
  await delay(120);
  assert.equal(packets.length, 2);
  assert.equal(calls, 1);
  assert.equal(stopped, true);
  assert.equal(api.snapshot().works[0].status, "paused");
  assert.equal(api.snapshot().streaming[d.id], undefined);
  await assert.rejects(api.control(stop), /该轮/);
});
