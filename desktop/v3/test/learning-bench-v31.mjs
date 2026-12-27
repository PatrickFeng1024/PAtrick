// Compare two trusted desktop/v3 trees. Synthetic pages, a fixed in-process
// answer and a fresh journal for every pass. Never reads either CLI's history.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const messages = Array.from(
  { length: 24 },
  (_, i) => "我负责第" + (i + 1) + "片区的生鲜配送调度。",
);
const page = messages.map((text, i) => ({
  turnId: "turn",
  item: {
    type: "userMessage",
    id: "item" + i,
    content: [{ type: "text", text }],
  },
}));
const pageDelay = Number(process.argv[3] ?? 0);
assert.ok(Number.isInteger(pageDelay) && pageDelay >= 0 && pageDelay <= 100);
async function measure(root) {
  const load = (file) => import(pathToFileURL(join(root, file + ".mjs")));
  const { openJournal } = await load("journal");
  const { installLearning } = await load("learning");
  const { installTwin } = await load("twin");
  const dir = await mkdtemp(join(tmpdir(), "patrick-synthetic-"));
  const db = await openJournal(dir);
  const seen = [];
  let reads = 0,
    batches = 0;
  const ctx = {
    dir,
    db,
    api: {},
    views: [],
    dispose: [],
    historyHome: dir,
    save: (...args) => db.save(...args),
    openHistoryCodex: async () => ({
      close() {},
      async request(name, params) {
        switch (name) {
          case "account/read":
            return {
              account: { type: "chatgpt", email: "fixture@example.invalid" },
            };
          case "thread/list":
            return {
              data: params.archived
                ? []
                : [{ id: "thread", source: "cli", cwd: dir }],
              nextCursor: null,
            };
          case "thread/turns/list":
            return {
              data: [
                { id: "turn", status: "completed", completedAt: 1700000000 },
              ],
              itemsRevision: "v1",
              nextCursor: null,
            };
          case "thread/items/list":
            reads++;
            if (pageDelay) await delay(pageDelay);
            return { data: structuredClone(page), nextCursor: null };
          default:
            assert.fail(name);
        }
      },
    }),
    async reason({ prompt }) {
      const rows = JSON.parse(prompt.split("\n").at(-1));
      seen.push(...rows);
      batches++;
      return JSON.stringify(rows.map((_, index) => ({ index, kind: "fact" })));
    },
  };
  try {
    await installLearning(ctx);
    await installTwin(ctx);
    const api = ctx.api.history;
    const { account } = await api({ action: "identify" });
    const start = performance.now();
    await api({
      action: "authorize",
      sources: ["Codex"],
      account,
      agent: "source",
      allowOnline: true,
      study: true,
    });
    while (
      ctx.views[0]().jobs.some((j) =>
        ["queued", "running", "waiting"].includes(j.status),
      )
    ) {
      assert.ok(performance.now() - start < 60000, "timeout");
      await delay(5);
    }
    const ms = Math.round(performance.now() - start);
    assert.deepEqual(seen.sort(), [...messages].sort());
    const active = ctx.views[1]().items.filter(
      (x) => x.status === "active" && !x.problem,
    );
    assert.equal(active.length, messages.length);
    assert.equal(batches, 4);
    return {
      ms,
      reads,
      pageDelay,
      writes: db.seq,
      batches,
      active: active.length,
    };
  } finally {
    for (const stop of ctx.dispose) await stop();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const roots = { current: resolve(import.meta.dirname, "..") };
if (process.argv[2]) roots.baseline = resolve(process.argv[2]);
const samples = {};
for (const [key, root] of Object.entries(roots)) {
  await measure(root); // warm-up
  samples[key] = [];
}
for (let i = 0; i < 5; i++) {
  const order = Object.entries(roots);
  if (i % 2) order.reverse();
  for (const [key, root] of order) samples[key].push(await measure(root));
}
for (const [key, values] of Object.entries(samples)) {
  const ms = values.map((v) => v.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ key, ...values[0], ms, medianMs: ms[2] }));
}
