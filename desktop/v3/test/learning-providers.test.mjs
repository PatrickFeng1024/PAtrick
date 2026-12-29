import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installLearningProviders } from "../learning-providers.mjs";
test("the renderer selects a verified model pair and never supplies identity or capability flags", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "v32-provider-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let n = 0,
    account = "old",
    received;
  const model = "gpt-6.2-sol";
  const ctx = {
    dir,
    api: {
      historyRange: (p) => {
        received = p;
        return { ok: true };
      },
    },
    providers: {
      Codex: {
        probe: async () => {
          n++;
          return {
            available: true,
            account,
            learningModels: [{ model, efforts: ["low", "medium"] }],
          };
        },
        async run(p) {
          assert.equal(p.write, false);
          assert.equal(p.accountRef, account);
          assert.equal(p.prompt, undefined);
          assert.equal(await p.openInput({ sessionId: "s1" }), "authorized");
          return { session: "s1", text: "{}", model };
        },
      },
    },
  };
  installLearningProviders(ctx);
  assert.equal(n, 0);
  await ctx.api.historyRange({ action: "preview", sources: ["Codex"] });
  assert.equal(n, 0);
  const [item] = await ctx.api.learningProviders();
  const request = {
    action: "preview",
    snapshotId: "a",
    processorPlan: { ...item.plan, accountRef: "client" },
  };
  await assert.rejects(ctx.api.historyRange(request));
  request.processorPlan = item.plan;
  await ctx.api.historyRange(request);
  assert.equal(received.processorPlan.accountRef, account);
  const result = await ctx.analyzeLearning({
    agent: "Codex",
    accountRef: account,
    model,
    effort: "low",
    signal: new AbortController().signal,
    openInput: async () => "authorized",
  });
  assert.equal(result.sessionId, "s1");
  assert.equal(result.model, undefined);
  assert.deepEqual(await readdir(dir), []);
  account = "new";
  await assert.rejects(
    ctx.api.historyRange({ ...request, action: "confirm", allowOnline: true }),
  );
});

test("live enrollment binds one project, work and account and can stop without touching history grants", async () => {
  const rows = new Map([["work:w", { id: "w", rev: 4, projectId: "p" }]]);
  const ctx = {
    api: {},
    views: [],
    db: {
      get: (k) => rows.get(k),
      all: (p) => [...rows].filter(([k]) => k.startsWith(p)).map(([, v]) => v),
    },
    providers: {
      Codex: {
        probe: async () => ({
          available: true,
          account: "a",
          learningModels: [{ model: "m", efforts: ["medium"] }],
        }),
        run: assert.fail,
      },
    },
    save: async (k, v, rev) => {
      assert.equal(rows.get(k)?.rev ?? 0, rev);
      rows.set(k, { ...v, rev: rev + 1 });
    },
    episodeLearning: {
      async observeWork(w) {
        assert.ok(ctx.learningGrantForWork(w));
      },
    },
  };
  installLearningProviders(ctx);
  const [{ plan }] = await ctx.api.learningProviders();
  const request = {
    action: "enroll",
    workId: "w",
    rev: 4,
    processorPlan: plan,
  };
  await assert.rejects(ctx.api.workStudy(request));
  await assert.rejects(
    ctx.api.workStudy({ ...request, rev: 2, confirm: true }),
  );
  await ctx.api.workStudy({ ...request, confirm: true });
  assert.equal(ctx.views[0]().workStudies.length, 1);
  const w = rows.get("work:w");
  assert.deepEqual(ctx.learningGrantForWork(w).grant.readRange, ["work:w"]);
  for (const patch of [
    { id: "w2" },
    { projectId: "q" },
    { independent: true },
    { holdout: true },
  ])
    assert.equal(ctx.learningGrantForWork({ ...w, ...patch }), undefined);
  await ctx.api.workStudy({ action: "stop", workId: "w", rev: 1 });
  assert.equal(ctx.learningGrantForWork(w), undefined);
});
