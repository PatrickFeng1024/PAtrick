import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  setImmediate as nextTurn,
  setTimeout as delay,
} from "node:timers/promises";
import { receiptWriter, version332 } from "./v331-receipt-writer.mjs";
import { openJournal } from "../journal.mjs";
import { installBudget } from "../budget.mjs";
import { installCognitiveStore } from "../cognitive-store.mjs";
import {
  installLearning,
  installEpisodeLearning,
  estimateLearning,
} from "../learning.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import {
  anchorEvent,
  splitExtraction,
  adjudicate,
  extractionPrompt,
  verificationPages,
  parseVerification,
} from "../episode-consolidator.mjs";

const text = "本项目以后内部文档一律用简体中文。";
const retry = { action: "retry", batchId: "s" };
const statusOf = (f) =>
  f.ctx.api.learningTask({ action: "status", batchId: "s" });
const plan = {
  agent: "Codex",
  accountRef: "owner",
  extract: { model: "light", effort: "low" },
  verify: { model: "deep", effort: "medium" },
};
const grant = (refs, expiry = Date.now() + 100000, grantRev = 1) => ({
  grantRev,
  readRange: refs,
  processors: ["extract", "verify"].map((purpose) => ({
    agent: "Codex",
    accountRef: "owner",
    allowedRefs: refs,
    purpose,
    expiry,
  })),
});
const event = (id = "a", value = text) => ({
  text: value,
  actor: "user",
  origin: "owner",
  eventId: id,
  at: Date.now() - 10000,
});
function job(id) {
  return {
    sourceRef: id,
    sourceRev: "r1",
    sessionId: id,
    accountRef: "a",
    projectId: "p",
    workId: id,
    lineageId: id,
    range: [0, 1],
  };
}
function answer(data) {
  if (data.events)
    return {
      coverage: data.events.map((x) => x.ref),
      candidates: data.events
        .filter((x) => x.actor === "owner")
        .map((x) => ({
          answerRef: x.ref,
          ownerQuote: x.text,
          kind: "standard",
          stance: "affirm",
          duration: "long",
          scope: "project",
          action: "简体中文",
        })),
      missing: [],
    };
  return {
    targetId: data.targetId,
    page: data.page,
    baseVersion: data.baseVersion,
    operation: "support",
    support: ["c", ...data.old.map((x) => x.ref)],
    oppose: [],
    agrees: true,
  };
}
async function fixture(t, scanner = false, originalVersion) {
  const dir = await mkdtemp(join(import.meta.dirname, ".episodes-"));
  const f = { calls: [], data: new Map(), reads: 0, clock: Date.now() };
  // Advancing the queue clock must not rewrite a frozen source timestamp.
  const sourceAt = f.clock - 100000;
  let sequence = 0;
  async function close() {
    await f.ctx?.episodeLearning?.close();
    if (f.ctx) for (const fn of f.ctx.dispose) await fn();
    await f.ctx?.db.close();
  }
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  f.boot = async () => {
    await close();
    const db = await openJournal(dir);
    const ctx = (f.ctx = {
      dir,
      db,
      save: db.save,
      views: [],
      dispose: [],
      api: {},
      settings: () => ({ capacity: 48 }),
      now: () => f.clock,
      async rereadLearning(j) {
        f.reads++;
        return f.data.get(j.sourceRef);
      },
      async analyzeLearning(req) {
        const sessionId = "session-" + ++sequence;
        const payload = await req.openInput({
          ...req,
          sessionId,
          isolated: true,
          ...f.init,
        });
        const data = JSON.parse(payload.split("\n").at(-1));
        f.calls.push({ data, stage: req.stage, model: req.model });
        const result = await (f.answer ?? answer)(data, req);
        return { sessionId, text: JSON.stringify(result), ...f.receipt };
      },
    });
    installBudget(ctx);
    f.store = await installCognitiveStore(ctx);
    await f.store.ready;
    if (scanner) {
      ctx.historyAdapters = {
        Codex: {
          list: async () => ({
            sessions: [
              {
                id: "s",
                sourceRev: "v",
                accountRef: "a",
                archived: false,
                end: 1,
                at: sourceAt,
              },
            ],
            stamp: "1",
          }),
          readRange: async () => ({
            rows: [
              {
                actor: "user",
                origin: "owner",
                text,
                itemId: "a",
                index: 0,
                at: sourceAt,
              },
            ],
          }),
        },
      };
      await installLearning(ctx);
      await installTranscriptScanner(ctx);
      await ctx.episodeLearning.connectScanner();
    } else if (originalVersion && !f.service) {
      const host = await receiptWriter(originalVersion);
      await host.installEpisodeLearning(ctx);
    } else await installEpisodeLearning(ctx);
    f.service = ctx.episodeLearning;
  };
  await f.boot();
  f.run = async (id = "s", overrides = {}) => {
    if (!f.data.has(id)) f.data.set(id, [event(id)]);
    await f.service.enqueue({
      batchId: id,
      jobs: [job(id)],
      processorPlan: plan,
      grant: grant([id]),
      ...overrides,
    });
    await f.service.idle();
    return f.service.control({
      batchId: overrides.batchId ?? id,
      action: "status",
    });
  };
  return f;
}
test("two isolated stages, exact evidence, durable replay, withdrawal and no silent re-import", async (t) => {
  const f = await fixture(t);
  const status = await f.run();
  assert.equal(status.processed, 1, JSON.stringify(status));
  assert.deepEqual(
    f.calls.map((c) => c.model),
    ["light", "deep"],
  );
  assert.ok(f.reads >= 5);
  assert.equal(f.store.lookup({ projectId: "p" })[0]?.maturity, "active");
  assert.ok(!JSON.stringify(f.ctx.db.all("episodeJob:")).includes(text));
  await f.boot();
  assert.equal(f.store.lookup({ projectId: "p" }).length, 1);
  const reuse = await f.run("s", { batchId: "again" });
  assert.deepEqual(
    [reuse.processed, reuse.verified, reuse.noVerification],
    [1, 0, 0],
  );
  assert.equal(reuse.learningBreakdown.active, 0);
  assert.equal(f.calls.length, 2);
  await f.service.control({ action: "revoke", batchId: "s", confirm: true });
  assert.equal(f.store.lookup({ projectId: "p" }).length, 0);
  await f.boot();
  await f.run("s", { batchId: "other" });
  assert.equal(f.calls.length, 2);
});
test("invalid initialization, local only and expired processor never release content", async (t) => {
  const f = await fixture(t);
  f.init = { model: "replacement" };
  assert.equal((await f.run()).reasonCode, "binding");
  assert.equal((await f.run("b", { processorPlan: null })).state, "local");
  assert.equal(
    (await f.run("c", { grant: grant(["c"], 1) })).reasonCode,
    "grant",
  );
  assert.equal(f.calls.length, 0);
});
async function scanHistory(f) {
  const history = f.ctx.api.historyRange;
  const preview = await history({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const b = await history({
    action: "confirm",
    snapshotId: preview.snapshotId,
    ...preview.ranges[0],
    processorPlan: plan,
    allowOnline: true,
  });
  for (let i = 0; i < 100 && !f.service.has(b.batchId); i++) await delay(10);
  await f.service.idle();
  return history({ action: "status", batchId: b.batchId });
}
test("T6 online feed reaches T5, scanner commits only after both stages", async (t) => {
  const f = await fixture(t, true);
  const status = await scanHistory(f);
  assert.equal(
    status.progress.processed,
    1,
    JSON.stringify([status, f.service.snapshot()]),
  );
  assert.deepEqual(
    f.calls.map((x) => x.stage),
    ["extract", "verify"],
  );
  assert.equal(f.store.list().length, 1);
});
test("T23c 真实扫描检查点区分无需复核与复核后未写入，重启不重发", async (t) => {
  for (const declined of [false, true]) {
    const f = await fixture(t, true);
    f.answer = (data) => {
      const result = answer(data);
      if (!declined) return { ...result, candidates: [] };
      return data.events ? result : { ...result, operation: "reject" };
    };
    const { batchId, progress } = await scanHistory(f);
    assert.equal(progress.processed, 1);
    assert.equal(progress.noReview, declined ? 0 : 1);
    const key = "rangePoint:" + batchId + ":0";
    const point = f.ctx.db.get(key);
    assert.equal(point.checked, true);
    assert.equal(point.state, declined ? "processed" : "no_content");
    await f.boot();
    await f.service.idle();
    const [b] = f.service.snapshot().learningBatches;
    assert.equal(b.verified, declined ? 1 : 0);
    assert.equal(b.noVerification, declined ? 0 : 1);
    assert.equal(b.learningBreakdown.accepted, 0);
    assert.deepEqual(f.ctx.db.get(key), point);
    assert.equal(f.calls.length, declined ? 2 : 1);
    assert.equal(f.store.list().length, 0);
  }
});
test("ETA uses request counts and subtracts active time", () => {
  const now = Date.now();
  const samples = ["extract", "verify"].flatMap((stage) =>
    [6000, 6000, 9000, 12000, 12000].map((ms) => ({ at: now, ms, stage })),
  );
  const eta = estimateLearning({ samples, extract: 60, verify: 20, ratio: 0 });
  assert.deepEqual([eta.lowMs, eta.highMs], [480000, 960000]);
  assert.equal(
    estimateLearning({ samples, extract: 30, verify: 10, ratio: 0 }).highMs,
    480000,
  );
  assert.equal(
    estimateLearning({
      samples,
      inflight: { stage: "verify", elapsedMs: 6000 },
    }).highMs,
    6000,
  );
  assert.equal(
    estimateLearning({ samples, blocked: "quota" }).highMs,
    undefined,
  );
  assert.equal(
    estimateLearning({ samples: samples.slice(0, 5), verify: 1 }).state,
    "extract",
  );
});
test("UTF-8 slices have no byte gaps, counter in final page blocks promotion", () => {
  const events = [event("x", "🚲中文".repeat(4000) + "并非我的规则")];
  const anchors = events.map(anchorEvent);
  const { pages } = splitExtraction(events, anchors, 8192);
  assert.ok(pages.length > 1);
  assert.equal(
    pages
      .map((page) => {
        const prompt = extractionPrompt(events, anchors, page);
        assert.ok(Buffer.byteLength(prompt) <= 8192);
        return JSON.parse(prompt.split("\n").at(-1)).events[0].text;
      })
      .join(""),
    events[0].text,
  );
  const checks = verificationPages(
    {},
    Array.from({ length: 9 }, (_, i) => ({ ref: "o" + i })),
    "t",
    2,
    8192,
  );
  assert.equal(checks.length, 2);
  const verdicts = checks.map((p) =>
    parseVerification(
      {
        targetId: "t",
        baseVersion: 2,
        page: p.page,
        operation: "support",
        support: p.page === 1 ? p.refs : ["c"],
        oppose: p.page === 1 ? [] : p.refs.slice(1),
        agrees: true,
      },
      p,
    ),
  );
  assert.equal(
    adjudicate({ explicit: true }, [], verdicts).operation,
    "conflict",
  );
});
test("old evidence needs an intersection grant, supplementation resumes verify only, withdrawal rebuilds surviving item", async (t) => {
  const f = await fixture(t);
  await f.run("first");
  const limited = await f.run("next");
  assert.equal(limited.reasonCode, "blocked");
  assert.equal(f.calls.length, 3);
  await f.service.supplement(
    "next",
    grant(["first", "next"], Date.now() + 100000, 2),
  );
  await f.service.idle();
  assert.equal(f.calls.length, 4);
  assert.equal(f.store.lookup({ projectId: "p" })[0].evidenceRefs.length, 2);
  await f.service.revokeBatch("first");
  await f.service.idle();
  const result = f.store.lookup({ projectId: "p" });
  assert.equal(result.length, 1, JSON.stringify(f.service.snapshot()));
  assert.equal(result[0].evidenceRefs.length, 1);
});
test("preempt, reject late output and require explicit retry when delivery is ambiguous", async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers(),
    end = Promise.withResolvers();
  f.answer = async (data) => {
    started.resolve();
    await end.promise;
    return answer(data);
  };
  const task = f.run("a");
  await started.promise;
  assert.equal(await f.service.foreground(() => 17), 17);
  end.resolve();
  const status = await task;
  assert.equal(status.reasonCode, "unknown");
  await assert.rejects(f.service.control({ batchId: "a", action: "retry" }));
  assert.equal(f.store.list().length, 0);
  await f.service.control({
    batchId: "a",
    action: "retry",
    confirm: true,
    retryScope: status.retryScope,
  });
  await f.service.idle();
  assert.equal(f.store.list().length, 1);
});
test("failed structured output retries once across a reboot and cannot count as empty", async (t) => {
  const f = await fixture(t);
  f.answer = () => ({ coverage: [], candidates: [] });
  assert.equal((await f.run()).retryAt, f.clock + 5000);
  f.clock += 5000;
  await f.boot();
  await f.service.idle();
  const [b] = f.service.snapshot().learningBatches;
  assert.equal(f.calls.length, 2);
  assert.equal(b.failed, 1);
  assert.equal(b.processed, 0);
  assert.equal(b.noVerification, 0);
});
test("no candidate makes one extraction only, and outcome proofs do not create independent votes", async (t) => {
  const f = await fixture(t);
  f.answer = (data) => ({
    coverage: data.events.map((x) => x.ref),
    candidates: [],
  });
  assert.equal((await f.run()).noVerification, 1);
  assert.equal(f.calls.length, 1);
  const c = {
    independent: true,
    key: "q",
    lineageId: "a",
    eventId: "1",
    workId: "1",
    direction: "A",
    scope: "project/p",
    proofs: [{ result: "passed" }],
  };
  const v = [
    { agrees: true, oppose: [], support: ["c", "old"], operation: "support" },
  ];
  const old = { ...c, eventId: "2", workId: "2", ref: "old", proofs: [] };
  assert.equal(adjudicate(c, [old], v).maturity, "emerging");
  assert.equal(
    adjudicate(c, [{ ...old, lineageId: "b" }], v).maturity,
    "active",
  );
});
test("live decision and late proof use the committed work and the exact artifact digest", async (t) => {
  const f = await fixture(t);
  const artifact = "a".repeat(64);
  const w = {
    id: "w",
    projectId: "p",
    agent: "Codex",
    messages: [],
    decisions: [
      {
        id: "q",
        revision: 1,
        title: "内部文档用哪种语言？",
        constraints: ["发布说明"],
        options: [
          { id: "A", title: "英文" },
          { id: "B", title: "简体中文" },
        ],
        choiceIndex: 1,
        answer: "简体中文",
        channel: "desktop",
        at: f.clock - 1000,
        artifactDigest: artifact,
      },
    ],
  };
  f.answer = (data) => {
    if (!data.events) return answer(data);
    const result = answer(data);
    for (const c of result.candidates)
      Object.assign(c, {
        kind: "choice",
        questionRef: "e0",
        optionId: "B",
        duration: "unknown",
      });
    return result;
  };
  const auth = {
    grant: grant(["work:w"]),
    processorPlan: { ...plan, allowPrevious: true },
  };
  const observe = async (row) => {
    const saved = await f.ctx.save(
      "work:w",
      row,
      f.ctx.db.get("work:w")?.rev ?? 0,
    );
    await f.service.observeWork(saved, auth);
    await f.service.idle();
  };
  await observe(w);
  assert.equal(
    f.store.list()[0]?.maturity,
    "emerging",
    JSON.stringify(f.service.snapshot()),
  );
  const done = (digest) => ({
    ...w,
    status: "done",
    completedAt: f.clock,
    report: { digest },
    verdict: { digest, passed: true },
    evidence: [
      {
        source: "owner",
        verified: true,
        criterionId: "goal",
        digest,
        passed: true,
      },
    ],
  });
  await observe(done("b".repeat(64)));
  assert.equal(f.calls.length, 2);
  await observe(done(artifact));
  assert.equal(f.calls.length, 3, JSON.stringify(f.service.snapshot()));
  assert.deepEqual(f.calls.at(-1).data.candidate.outcomes, ["passed"]);
});
test("withdrawal never implicitly revives a source. Explicit relearning creates new evidence", async (t) => {
  const f = await fixture(t);
  await f.run();
  await f.service.revokeBatch("s");
  assert.equal((await f.run("s", { batchId: "reused" })).skipped, 1);
  const again = await f.run("s", {
    batchId: "explicit",
    relearn: true,
    grant: grant(["s"], Date.now() + 100000, 2),
  });
  assert.equal(again.processed, 1, JSON.stringify(again));
  assert.equal(f.store.list()[0]?.version, 2);
});
test("grant expiry on return, an edited earlier event and an unexpected final model prevent adoption", async (t) => {
  const f = await fixture(t);
  f.answer = (data) => {
    f.clock += 100;
    return answer(data);
  };
  assert.equal(
    (await f.run("a", { grant: grant(["a"], f.clock + 50) })).reasonCode,
    "grant",
  );
  f.answer = (data) => {
    f.data.set("b", [event("b", "后来更正了原文")]);
    return answer(data);
  };
  assert.equal((await f.run("b")).processed, 0);
  f.answer = answer;
  f.receipt = { model: "other" };
  assert.equal((await f.run("c")).reasonCode, "binding");
  assert.equal(f.store.list().length, 0);
});

test("a private sibling and an invalid model quote cannot suppress an independent rule", async (t) => {
  const f = await fixture(t);
  f.data.set("s", [
    event("first"),
    event("private", "我的密码是 fake-pass-17。"),
    event("third", "另一条建议。"),
  ]);
  f.answer = (data) => {
    const out = answer(data);
    if (data.events)
      assert.deepEqual(
        data.events.map((e) => e.ref),
        ["e0", "e2"],
      );
    return out;
  };
  const result = await f.run();
  assert.equal(result.caseOnly, 1);
  assert.equal(result.processed, 1);
  assert.equal(result.localOnly, 1);
  assert.equal(f.store.list().length, 1);
  assert.equal(f.calls.filter((c) => c.stage === "verify").length, 1);
  assert.ok(!JSON.stringify(f.calls).includes("fake-pass"));
});

test("unverified author stays local without a model call and a rejected example never creates a conflict", async (t) => {
  const f = await fixture(t);
  f.data.set("s", [{ ...event(), origin: "unverified" }]);
  const result = await f.run();
  assert.equal(result.localOnly, 1);
  assert.equal(result.candidates.conflict, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.list().length, 0);
  assert.deepEqual(
    adjudicate({}, [], [{ operation: "reject", oppose: ["c"], agrees: false }]),
    { operation: "unchanged" },
  );
});

for (const changed of [false, true])
  test(
    "native partial coverage verifies independent messages and binds gap boundaries, drift=" +
      changed,
    async (t) => {
      const f = await fixture(t, true);
      const src = f.ctx.historyAdapters.Codex;
      let reads = 0;
      const at = f.clock - 5000;
      src.readRange = async () => ({
        rows: [
          { actor: "user", origin: "owner", text, itemId: "a", index: 0, at },
          { actor: "assistant", text: "收到", itemId: "b", index: 1, at },
        ],
        gaps: [
          { code: "INDEX_LAG", start: ++reads > 1 && changed ? 3 : 2, end: 5 },
        ],
      });
      const history = f.ctx.api.historyRange;
      const preview = await history({
        action: "preview",
        sources: ["Codex"],
        processorPlan: plan,
      });
      const b = await history({
        action: "confirm",
        snapshotId: preview.snapshotId,
        ...preview.ranges[0],
        processorPlan: plan,
        allowOnline: true,
      });
      for (let i = 0; i < 100 && !f.service.has(b.batchId); i++)
        await delay(10);
      await f.service.idle();
      const h = await history({ action: "status", batchId: b.batchId });
      assert.equal(h.state, "partial");
      assert.equal(h.progress.running, 0);
      assert.equal(h.progress[changed ? "skipped" : "pending"], 1);
      assert.equal(f.calls.length, changed ? 0 : 2);
      assert.equal(f.store.list().length, changed ? 0 : 1);
    },
  );

test("V3.3 reuses a persisted verification page across restart without reusing its aliases", async (t) => {
  const f = await fixture(t);
  const first = "many",
    last = "next";
  const privateText = text + "联系人是 team@example.org。";
  const pageOne = [];
  const pageTwo = [];
  const anchors = Array.from({ length: 8 }, (_, i) => ({
    ...event("old-" + i, privateText),
    at: f.clock - 10000 + i,
  }));
  f.data.set(first, anchors);
  f.data.set(last, [{ ...event("last", privateText), at: f.clock - 5000 }]);
  let interrupted = false;
  f.answer = (data) => {
    const reply = answer(data);
    if (data.events) for (const c of reply.candidates) c.ownerQuote = text;
    if (data.candidate?.occurredAt === f.clock - 5000) {
      const row = JSON.stringify(data);
      assert.ok(!row.includes("@example.org"));
      if (data.page === 1) pageOne.push(row);
      if (data.page === 2) {
        pageTwo.push(row);
        if (!interrupted) {
          interrupted = true;
          throw Object.assign(Error("test"), { code: "quota" });
        }
      }
    }
    return reply;
  };
  const firstStatus = await f.run(first);
  assert.equal(firstStatus.processed, 1, JSON.stringify(firstStatus));
  const state = await f.run(last, {
    processorPlan: { ...plan, allowPrevious: true },
  });
  assert.equal(state.reasonCode, "quota", JSON.stringify(state));
  assert.equal(pageOne.length, 1);
  assert.equal(pageTwo.length, 1);
  await f.boot();
  await f.service.control({ action: "retry", batchId: last });
  await f.service.idle();
  assert.equal(pageOne.length, 1);
  assert.equal(pageTwo.length, 2);
  assert.notEqual(pageTwo[0], pageTwo[1]);
  const out = await f.service.control({ batchId: last, action: "status" });
  assert.equal(out.processed, 1, JSON.stringify(out));
  assert.equal(out.learningBreakdown.active, 1);
  assert.ok(
    !JSON.stringify(f.ctx.db.all("episodeJob:")).includes("@example.org"),
  );
  assert.ok(!JSON.stringify(f.ctx.db.all("episodeJob:")).includes("⟦P:"));
});

test("V3.3 never sends an old protocol's saved page on upgrade", async (t) => {
  const f = await fixture(t);
  f.service.suspend("maintenance");
  f.data.set("old", [event()]);
  await f.service.enqueue({
    batchId: "old",
    jobs: [job("old")],
    processorPlan: plan,
    grant: grant(["old"]),
  });
  const old = f.ctx.db.get("episodeBatch:old");
  await f.ctx.db.save(
    "episodeBatch:old",
    {
      ...old,
      processorPlan: { ...old.processorPlan, promptVersion: "episode-3.2.1" },
    },
    old.rev,
  );
  await f.boot();
  await f.service.idle();
  const s = await f.service.control({ action: "status", batchId: "old" });
  assert.equal(s.reasonCode, "protocol");
  assert.equal(f.calls.length, 0);
});

test("T9 · every extraction excludes unknown speakers and unrelated assistant prose before dispatch", async (t) => {
  const f = await fixture(t);
  f.data.set("s", [
    { ...event("foreign", "untrusted-source-fragment"), origin: "unverified" },
    {
      ...event("assistant", "irrelevant-assistant-output"),
      actor: "assistant",
      origin: "native",
    },
    event("mine"),
    event("protected", "密码为 zSecret829"),
  ]);
  const status = await f.run();
  assert.equal(status.processed, 1);
  const report = status.learningBreakdown;
  assert.equal(report.inputs, 3);
  assert.equal(report.active, 1);
  assert.equal(report.privacy, 1);
  assert.equal(report.untrusted, 1);
  assert.equal(f.calls.length, 2);
  for (const call of f.calls)
    assert.doesNotMatch(
      JSON.stringify(call),
      /untrusted-source|irrelevant-assistant|zSecret829/,
    );
});
test("T9 · an ambiguous dispatch cannot be repeated through a new grant, cancel, withdrawal or reboot", async (t) => {
  const f = await fixture(t);
  f.answer = () => {
    throw Object.assign(Error("socket lost after release"), {
      code: "transient",
    });
  };
  const first = await f.run();
  assert.equal(first.reasonCode, "unknown");
  assert.equal(first.retryAt, null);
  assert.equal(f.service.deliveryBlocked("s"), true);
  assert.equal(f.service.deliveryBlocked("different"), false);
  await f.service.control({ action: "cancel", batchId: "s" });
  assert.equal(f.service.deliveryBlocked("s"), true);
  await f.boot();
  const repeat = await f.run("s", { batchId: "renew", relearn: true });
  assert.equal(repeat.reasonCode, "unknown");
  await f.service.control({ action: "revoke", batchId: "s", confirm: true });
  await f.boot();
  assert.equal(f.service.deliveryBlocked("s"), true);
  await f.run("s", { batchId: "new-grant", relearn: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.list().length, 0);
});
test("T9 · only confirmed retry of the original job clears an unresolved send", async (t) => {
  const f = await fixture(t);
  f.answer = () => {
    throw Object.assign(Error("lost"), { code: "DISCONNECTED" });
  };
  assert.equal((await f.run()).reasonCode, "unknown");
  await f.boot();
  assert.equal(f.service.deliveryBlocked("s"), true);
  const { retryScope } = await statusOf(f);
  await assert.rejects(
    f.service.control({ ...retry, confirm: false, retryScope }),
    { code: "unknown" },
  );
  f.answer = answer;
  await f.service.control({ ...retry, confirm: true, retryScope });
  await f.service.idle();
  assert.equal(f.service.deliveryBlocked("s"), false);
  assert.equal(f.calls.length, 3);
  assert.equal(f.store.list().length, 1);
});
test("T9 · explicit quota receipt stays separate from delivery loss", async (t) => {
  const f = await fixture(t);
  f.answer = () => {
    throw Object.assign(Error("blocked"), { code: "QUOTA" });
  };
  assert.equal((await f.run()).reasonCode, "quota");
  assert.equal(f.service.deliveryBlocked("s"), false);
  assert.equal(f.calls.length, 1);
});

test("T11 补新批许可不能恢复已到期的旧复核用途许可", async (t) => {
  const f = await fixture(t);
  await f.run("first", { grant: grant(["first"], f.clock + 50) });
  const limited = await f.run("next");
  assert.equal(limited.reasonCode, "blocked");
  f.clock += 100;
  await f.service.supplement(
    "next",
    grant(["first", "next"], f.clock + 10000, 2),
  );
  await f.service.idle();
  const status = await f.service.control({ batchId: "next", action: "status" });
  assert.equal(status.reasonCode, "blocked");
  assert.equal(f.calls.length, 3);
  assert.equal(
    f.calls.some((c) => c.data.old?.length),
    false,
  );
});

test("T10 未知回答引用留下缺口，同页可核实的标准仍复核并保存", async (t) => {
  const f = await fixture(t);
  f.answer = (d) => {
    const out = answer(d);
    if (d.events)
      out.candidates.push({ ...out.candidates[0], answerRef: "e913" });
    return out;
  };
  const status = await f.run();
  assert.equal(status.processed, 0);
  assert.equal(status.reasonCode, "missing");
  assert.equal(status.learningBreakdown.active, 1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.store.list().length, 1);
});
test("T11 普通标准被独立复核为项目事实时不得写入或充当旧票", async (t) => {
  const f = await fixture(t);
  f.answer = (d) =>
    d.events
      ? answer(d)
      : { ...answer(d), basis: "projectFact", complete: true };
  const status = await f.run();
  assert.equal(status.processed, 1);
  assert.equal(f.store.list().length, 0);
  const row = f.ctx.db.all("episodeJob:")[0];
  assert.equal(row.results[0].reason, "typeDisagreement");
  assert.equal(row.results[0].caseOnly, true);
  assert.equal(row.results[0].confirmedUnchanged, undefined);
  assert.equal(row.results[0].association, undefined);
});

test("T25c 仅覆盖两处版本号不能将混版记录冒充旧版确认依据", async (t) => {
  const f = await fixture(t);
  await f.run("previous");
  assert.equal(f.store.list().length, 1);
  const [row] = f.ctx.db.all("episodeJob:");
  const b = f.ctx.db.get("episodeBatch:previous");
  await f.ctx.db.save(
    "episodeJob:" + row.jobId,
    { ...row, extractorVersion: version332 },
    row.rev,
  );
  await f.ctx.db.save(
    "episodeBatch:previous",
    { ...b, processorPlan: { ...b.processorPlan, promptVersion: version332 } },
    b.rev,
  );
  for (let i = 0; i < 2; i++) {
    await f.boot();
    const [stale] = f.store.list();
    assert.equal(stale.status, "candidate");
    assert.equal(stale.problem, "来源待复核");
    assert.deepEqual(f.store.lookup({ scope: "project/p" }), []);
    assert.deepEqual(
      f.calls.map((x) => x.stage),
      ["extract", "verify"],
    );
  }
});

test("T14 依赖旧协议的判断挂起，其他独立信息仍可生效，不重发旧依据", async (t) => {
  const f = await fixture(t, false, version332);
  await f.run("previous");
  const [row] = f.ctx.db.all("episodeJob:");
  const b = f.ctx.db.get("episodeBatch:previous");
  assert.equal(row.extractorVersion, version332);
  assert.equal(b.processorPlan.promptVersion, version332);
  assert.equal(row.audits.length, 2);
  assert(row.audits.every((a) => a.promptVersion === version332));
  await f.boot();
  assert.equal(f.store.lookup({ scope: "project/p" }).length, 1);
  const duty = "我负责车站排班。";
  f.data.set("now", [event("new-rule", text), event("new-duty", duty)]);
  f.answer = (d) => {
    const result = answer(d);
    if (d.events)
      for (const v of result.candidates)
        if (v.ownerQuote === duty)
          Object.assign(v, { kind: "fact", action: null });
    return result;
  };
  const out = await f.run("now", {
    processorPlan: { ...plan, allowPrevious: true },
  });
  assert.equal(out.processed, 1, JSON.stringify(out));
  assert.equal(out.learningBreakdown.reasons.previousProtocol, 1);
  assert.equal(out.learningBreakdown.active, 1);
  assert.deepEqual(
    f.calls.slice(2).map(({ stage }) => stage),
    ["extract", "verify"],
  );
  assert.equal(f.calls.at(-1).data.candidate.quote, duty);
  assert.deepEqual(f.calls.at(-1).data.old, []);
  const cases = await f.ctx.api.learningTask({
    batchId: "now",
    action: "cases",
    offset: 0,
  });
  assert.equal(cases.rows[0].reason, "previousProtocol");
});

test("T14 未能确认条件的候选留在案例，不能阻止下一条独立生效", async (t) => {
  const f = await fixture(t);
  const duty = "我负责场馆排班。";
  f.data.set("s", [event("rule", text), event("duty", duty)]);
  f.answer = (d) => {
    const result = answer(d);
    if (d.events) {
      Object.assign(result.candidates[1], { kind: "fact", action: null });
    } else {
      Object.assign(result, {
        basis: "other",
        complete: true,
        relation: d.candidate.quote === duty ? "independent" : "limited",
      });
    }
    return result;
  };
  const out = await f.run();
  assert.equal(out.processed, 1);
  assert.equal(out.learningBreakdown.reasons.contextUnclear, 1);
  assert.equal(out.learningBreakdown.active, 1);
  const [row] = f.ctx.db.all("episodeJob:");
  assert.equal(row.results[0].caseOnly, true);
  assert.equal(row.results[0].confirmedUnchanged, undefined);
  assert.equal(row.results[0].association, undefined);
  assert.equal(f.store.list().length, 1);
  assert.equal(f.store.list()[0].kind, "memory");
});

const loginTimeout = () =>
  Object.assign(Error("Synthetic transient sign-in"), { code: "AUTH_TIMEOUT" });
async function afterBackoff(f, out) {
  assert.ok(out.retryAt > f.clock && out.retryAt - f.clock <= 30000);
  f.clock = out.retryAt + 1;
  f.service.wake();
  await f.service.idle();
  return f.service.control({ action: "status", batchId: "s" });
}
test("T9 · expiry of sign-in retries is durable and explicit retry keeps finished pages", async (t) => {
  const f = await fixture(t);
  const valid = f.ctx.analyzeLearning;
  let count = 0;
  f.ctx.analyzeLearning = async (req) => {
    if (req.stage === "verify") {
      count++;
      throw loginTimeout();
    }
    return valid(req);
  };
  let out = await f.run();
  for (let i = 0; i < 3; i++) {
    assert.equal(out.reasonCode, "authWaiting");
    out = await afterBackoff(f, out);
  }
  assert.equal(count, 4);
  assert.equal(out.retryAt, null);
  assert.equal(out.failed, 1);
  assert.equal(out.reasonCode, "authTimeout");
  assert.match(out.reasonText, /登录核验未完成/);
  f.clock += 1000;
  await f.boot();
  await f.service.idle();
  assert.equal(
    (await f.service.control({ action: "status", batchId: "s" })).reasonCode,
    "authTimeout",
  );
  await f.service.control({ action: "retry", batchId: "s" });
  await f.service.idle();
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract"],
  );
  await f.ctx.api.learningTask({ action: "retryAuth", batchId: "s" });
  await f.service.idle();
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
  assert.equal(f.store.list().length, 1);
  await assert.rejects(
    f.ctx.api.learningTask({ action: "retryAuth", batchId: "s" }),
  );
});

test("T9 · unavailable after bounded retries is not shown as waiting forever", async (t) => {
  const f = await fixture(t);
  f.ctx.analyzeLearning = async () => {
    throw Object.assign(Error("offline"), { code: "UNAVAILABLE" });
  };
  let out = await f.run();
  for (let i = 0; i < 3; i++) out = await afterBackoff(f, out);
  assert.equal(out.reasonCode, "unavailable");
  assert.equal(out.retryAt, null);
  assert.equal(out.failed, 1);
  assert.match(out.reasonText, /暂时不可用/);
});
test("T9 · sign-in timeout after releasing a page is an ambiguous send", async (t) => {
  const f = await fixture(t);
  f.answer = () => {
    throw loginTimeout();
  };
  const result = await f.run();
  assert.equal(result.reasonCode, "unknown");
  assert.equal(result.retryAt, null);
  await assert.rejects(
    f.ctx.api.learningTask({
      action: "retryAuth",
      batchId: "s",
      confirm: true,
    }),
  );
  assert.equal(f.calls.length, 1);
});
test("T9 · sign-in timeout retries recheck the account, grant and stop signals", async (t) => {
  for (const action of ["revoke", "cancel", "expiry", "account", "recover"]) {
    await t.test(action, async (t) => {
      const f = await fixture(t);
      const valid = f.ctx.analyzeLearning;
      f.ctx.analyzeLearning = async () => {
        throw loginTimeout();
      };
      const out = await f.run("s", {
        grant: grant(["s"], f.clock + (action === "expiry" ? 3000 : 90000)),
      });
      assert.equal(out.reasonCode, "authWaiting");
      f.ctx.analyzeLearning = valid;
      if (action === "account") f.ctx.quota = { Codex: { account: "changed" } };
      if (["cancel", "revoke"].includes(action))
        await f.service.control({ action, batchId: "s", confirm: true });
      const status = await afterBackoff(f, out);
      if (action === "expiry") assert.equal(status.reasonCode, "grant");
      if (action === "account") assert.equal(status.reasonCode, "binding");
      if (action === "recover") assert.equal(status.processed, 1);
      assert.equal(f.calls.length, action === "recover" ? 2 : 0);
    });
  }
});

test("T9 · scanner retains its cursor after login retries and resumes from Settings", async (t) => {
  const f = await fixture(t, true);
  const valid = f.ctx.analyzeLearning;
  f.ctx.analyzeLearning = async (req) => {
    if (req.stage === "verify") throw loginTimeout();
    return valid(req);
  };
  const history = f.ctx.api.historyRange;
  const preview = await history({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const { batchId } = await history({
    action: "confirm",
    snapshotId: preview.snapshotId,
    ...preview.ranges[0],
    processorPlan: plan,
    allowOnline: true,
  });
  for (let i = 0; i < 100 && !f.service.has(batchId); i++) await delay(10);
  const status = async () => {
    await f.service.idle();
    return f.ctx.api.learningTask({ batchId, action: "status" });
  };
  let out = await status();
  for (let i = 0; i < 3; i++) {
    assert.equal(out.reasonCode, "authWaiting");
    f.clock = out.retryAt + 1;
    f.service.wake();
    out = await status();
  }
  assert.equal(out.reasonCode, "authTimeout");
  assert.equal(out.failed, 1);
  f.ctx.analyzeLearning = valid;
  await f.ctx.api.learningTask({ batchId, action: "retryAuth" });
  out = await status();
  assert.equal(out.processed, 1, JSON.stringify(out));
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
  const scanner = await history({ batchId, action: "status" });
  assert.equal(scanner.progress.processed, 1);
});
test("T9 · retrying a login page leaves an unrelated unknown delivery and a blocked quota untouched", async (t) => {
  const f = await fixture(t);
  f.data.set("other", [event("other", "以后所有报告一律用英文。")]);
  const valid = f.ctx.analyzeLearning;
  f.ctx.analyzeLearning = async (req) => {
    if (req.stage === "verify") throw loginTimeout();
    return valid(req);
  };
  f.answer = (data) => {
    if (JSON.stringify(data).includes("英文"))
      throw Object.assign(Error(), { code: "transient" });
    return answer(data);
  };
  let out = await f.run("s", {
    jobs: [job("s"), job("other")],
    grant: grant(["s", "other"]),
  });
  for (let i = 0; i < 3; i++) {
    const row = out.issues.find((q) => q.reason === "authWaiting");
    assert.ok(row?.retryAt, JSON.stringify(out));
    out = await afterBackoff(f, row);
  }
  assert.deepEqual(out.issues.map((q) => q.reason).sort(), [
    "authTimeout",
    "unknown",
  ]);
  checkedScope(out, 1);
  f.ctx.analyzeLearning = async () => {
    throw Object.assign(Error(), { code: "QUOTA" });
  };
  await f.run("blocked");
  const [quota] = f.ctx.db.all("episodeQuota:");
  assert.equal(quota.blocked, true);
  f.ctx.analyzeLearning = valid;
  await f.ctx.api.learningTask({ batchId: "s", action: "retryAuth" });
  await f.service.idle();
  out = await f.ctx.api.learningTask({ batchId: "s", action: "status" });
  assert.deepEqual(out.issues.map((q) => q.reason).sort(), [
    "quota",
    "unknown",
  ]);
  checkedScope(out, 2, 1);
  assert.equal(f.ctx.db.all("episodeQuota:")[0].blocked, true);
  assert.equal(f.calls.length, 2);
});

// The writer has committed, but saveJob has not received the new revision.
// Hold that acknowledgement through the interrupt, never the model response.
async function interruptWrite(f, matches, interrupt) {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const save = f.ctx.save;
  const errors = [];
  let held = false;
  f.ctx.save = async (key, row, ...args) => {
    const saved = await save(key, row, ...args).catch((error) => {
      errors.push(error.message);
      throw error;
    });
    if (!held && matches(key, row)) {
      held = true;
      entered.resolve(true);
      await resume.promise;
    }
    return saved;
  };
  const task = f.run();
  const reached = await Promise.race([entered.promise, task.then(() => false)]);
  assert.equal(reached, true, "未到达指定写入点");
  const stop = Promise.resolve().then(interrupt);
  try {
    // Let the control queue and abort listeners run while the write is held.
    await Promise.race([stop, nextTurn()]);
  } finally {
    resume.resolve();
  }
  await Promise.all([task, stop]);
  await f.service.idle();
  assert.deepEqual(errors, []);
}

const sending = (key, row) =>
  key.startsWith("episodeJob:") && row.state === "sending";

for (const point of ["episodeSession", "sending"])
  for (const action of ["foreground", "cancel", "revoke"])
    test(`T19b · ${point} 写入中 ${action}，旧请求不能放行`, async (t) => {
      const f = await fixture(t);
      const analyze = f.ctx.analyzeLearning;
      const attempts = [];
      f.ctx.analyzeLearning = (req) => {
        const result = analyze(req);
        attempts.push({ signal: req.signal, result });
        return result;
      };
      await interruptWrite(
        f,
        point === "episodeSession"
          ? (key) => key.startsWith("episodeSession:")
          : sending,
        () =>
          action === "foreground"
            ? f.service.foreground(() => true)
            : f.service.control({ batchId: "s", action, confirm: true }),
      );
      assert.equal(attempts[0].signal.aborted, true);
      await assert.rejects(attempts[0].result);
      const resumed = action === "foreground";
      assert.equal(attempts.length, resumed ? 3 : 1);
      const state = {
        foreground: "done",
        cancel: "cancelled",
        revoke: "revoked",
      };
      const out = await statusOf(f);
      assert.equal(out.state, state[action]);
      assert.notEqual(out.reason, "storage");
      await f.boot();
      await f.service.idle();
      assert.equal(f.service.deliveryBlocked("s"), false);
      assert.deepEqual(
        f.calls.map((c) => c.stage),
        resumed ? ["extract", "verify"] : [],
      );
      assert.equal(f.store.list().length, resumed ? 1 : 0);
    });

test("T19b · 重启仅见 sending 意图时不得沿用本进程尚未放行的判断", async (t) => {
  const f = await fixture(t);
  await interruptWrite(f, sending, () => f.service.close());
  assert.equal(f.ctx.db.all("episodeJob:")[0].state, "sending");
  await f.boot();
  await f.service.idle();
  const out = await statusOf(f);
  assert.equal(out.reasonCode, "unknown");
  assert.equal(out.issues[0].deliveryUnknown, true);
  assert.equal(f.service.deliveryBlocked("s"), true);
  await assert.rejects(
    f.service.control({ ...retry, retryScope: checkedScope(out, 1) }),
  );
  assert.equal(f.calls.length, 0);
});

test("T19b · sending 落盘时许可到期，未交出输入可在补授权后继续", async (t) => {
  const f = await fixture(t);
  const save = f.ctx.save;
  const expiry = f.clock + 100;
  f.ctx.save = async (key, row, ...args) => {
    const saved = await save(key, row, ...args);
    if (sending(key, row)) f.clock = expiry;
    return saved;
  };
  const out = await f.run("s", { grant: grant(["s"], expiry) });
  assert.equal(out.reasonCode, "grant");
  assert.equal(f.calls.length, 0);
  assert.equal(f.service.deliveryBlocked("s"), false);
  checkedScope(out, 1, 0);
  await f.service.supplement("s", grant(["s"], f.clock + 100000, 2));
  await f.service.idle();
  assert.equal((await statusOf(f)).processed, 1);
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
});

for (const stage of ["extract", "verify"]) {
  test(`T19b · ${stage} 回执落盘时抢占，重启只继续未完成的步骤`, async (t) => {
    const f = await fixture(t);
    await interruptWrite(
      f,
      (key, row) => {
        if (
          !key.startsWith("episodeJob:") ||
          row.audits.at(-1)?.stage !== stage
        )
          return false;
        f.service.suspend("restart");
        return true;
      },
      () => f.service.foreground(() => true),
    );
    const [saved] = f.ctx.db.all("episodeJob:");
    assert.equal(saved.state, "queued");
    assert.ok(!saved.session);
    assert.equal(saved.audits.at(-1).stage, stage);
    if (stage === "extract") {
      assert.equal(saved.stage, "verify");
      assert.equal(saved.candidates.length, 1);
    } else assert.equal(saved.verdicts.length, 1);
    await checkSinglePass(f);
  });

  test(`T19b · ${stage} 耗时统计写入失败不能丢失已接受页`, async (t) => {
    const f = await fixture(t);
    const save = f.ctx.save;
    let checkpoint;
    f.ctx.save = async (key, row, ...args) => {
      if (
        key.startsWith("episodeSpeed:") &&
        row.rows.some((r) => r.stage === stage)
      ) {
        [checkpoint] = f.ctx.db.all("episodeJob:");
        throw new Error("synthetic timing failure");
      }
      return save(key, row, ...args);
    };
    await f.run();
    assert.ok(checkpoint, "未触发统计写入故障");
    assert.equal(checkpoint.audits.at(-1)?.stage, stage);
    assert.ok(!checkpoint.session);
    await checkSinglePass(f);
  });
}

async function checkSinglePass(f) {
  await f.boot();
  await f.service.idle();
  const [row] = f.ctx.db.all("episodeJob:");
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
  assert.deepEqual(
    row.audits.map((a) => a.stage),
    ["extract", "verify"],
  );
  assert.equal(row.state, "done");
  assert.equal(f.service.deliveryBlocked("s"), false);
  assert.equal(f.store.list().length, 1);
}

function checkedScope(status, count, unknown = count) {
  assert.equal(status.retryCount, count);
  assert.equal(status.unknownCount, unknown);
  assert.equal(typeof status.retryScope, "string");
  assert.ok(status.retryScope.length > 0);
  return status.retryScope;
}

for (const [fault, receipt] of [
  ["回执账号不符", { accountRef: "other" }],
  ["回执会话不符", { sessionId: "other" }],
  ["宿主切换账号"],
  ["许可到期"],
])
  test(`T19b · 交出后${fault}，保留原因和送达锁直到原批次确认`, async (t) => {
    const f = await fixture(t);
    const expired = fault === "许可到期";
    if (receipt) f.receipt = receipt;
    else
      f.answer = (data) => {
        if (expired) f.clock += 100;
        else f.ctx.quota = { Codex: { account: "other" } };
        return answer(data);
      };
    const first = await f.run("s", { grant: grant(["s"], f.clock + 100) });
    const reason = expired ? "grant" : "binding";
    assert.equal(first.issues[0].stage, "extract");
    assert.equal(first.issues[0].deliveryUnknown, true);
    assert.equal(first.issues[0].timeoutPhase, undefined);
    const retryScope = checkedScope(first, 1);
    f.receipt = undefined;
    f.ctx.quota = undefined;
    f.answer = answer;
    const locked = () => {
      assert.equal(f.service.deliveryBlocked("s"), true);
      assert.equal(f.calls.length, 1);
      assert.equal(f.store.list().length, 0);
    };
    locked();
    await assert.rejects(f.service.control({ ...retry, retryScope }));
    await assert.rejects(f.ctx.api.learningTask({ ...retry, confirm: true }));
    await f.service.supplement("s", grant(["s"], f.clock + 100000, 2));
    await f.service.idle();
    locked();
    await f.boot();
    await f.service.idle();
    locked();
    assert.notEqual(checkedScope(await statusOf(f), 1), retryScope);
    await assert.rejects(
      f.ctx.api.learningTask({ ...retry, confirm: true, retryScope }),
    );
    await f.service.control({ action: "cancel", batchId: "s" });
    await f.boot();
    locked();
    const other = await f.run("s", { batchId: "renew", relearn: true });
    assert.equal(other.reasonCode, "unknown");
    await tryBlockedRetry(f, other);
    locked();
    assert.equal(first.reasonCode, reason);
    assert.equal(first.issues[0].reason, reason);
  });

// The host may refuse immediately or recheck in the worker. In either case
// the pending dispatch must survive an otherwise correctly scoped retry.
async function tryBlockedRetry(f, status) {
  const { batchId, retryScope } = status;
  try {
    await f.ctx.api.learningTask({
      action: "retry",
      batchId,
      confirm: true,
      retryScope,
    });
  } catch (error) {
    assert.ok(["grant", "unknown"].includes(error.code), error.message);
  }
  await f.service.idle();
  assert.equal(f.service.deliveryBlocked("s"), true);
  assert.equal(f.calls.length, 1);
}

function lostReceipt() {
  throw Object.assign(Error("lost"), { code: "DISCONNECTED" });
}

for (const expiry of ["确认前", "排队中"])
  test(`T19b · ${expiry}许可到期，重试确认不能留给补授权后使用`, async (t) => {
    const f = await fixture(t);
    f.answer = lostReceipt;
    const first = await f.run("s", { grant: grant(["s"], f.clock + 100) });
    const retryScope = checkedScope(first, 1);
    f.answer = answer;
    if (expiry === "确认前") {
      f.clock += 100;
      await tryBlockedRetry(f, first);
    } else {
      f.service.suspend("queued");
      await f.ctx.api.learningTask({ ...retry, confirm: true, retryScope });
      f.clock += 100;
      f.service.suspend("");
      await f.service.idle();
      const out = await statusOf(f);
      assert.equal(out.reasonCode, "grant");
      assert.equal(out.issues[0].deliveryUnknown, true);
    }
    await f.service.supplement("s", grant(["s"], f.clock + 100000, 2));
    await f.service.idle();
    assert.equal(f.service.deliveryBlocked("s"), true);
    assert.equal(f.calls.length, 1);
  });

test("T19b · 普通重试可绑定范围，许可换版后只接受新摘要", async (t) => {
  const f = await fixture(t);
  f.init = { model: "other" };
  const stale = checkedScope(await f.run(), 1, 0);
  f.init = undefined;
  await f.service.supplement("s", grant(["s"], f.clock + 100000, 2));
  await f.service.idle();
  const retryScope = checkedScope(await statusOf(f), 1, 0);
  assert.notEqual(retryScope, stale);
  await assert.rejects(f.ctx.api.learningTask({ ...retry, retryScope: stale }));
  assert.equal(f.calls.length, 0);
  await f.ctx.api.learningTask({ ...retry, retryScope });
  await f.service.idle();
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
});

for (const change of ["新增", "减少", "等量替换"])
  test(`T19b · 待补范围${change}后拒绝旧确认，只重发当前范围`, async (t) => {
    const f = await fixture(t);
    const ids = ["a", "b"];
    for (const id of ids) f.data.set(id, [event(id, text + id)]);
    const before = change === "减少" ? 2 : 1;
    f.answer = () => {
      if (f.calls.length === before) f.service.suspend("review");
      lostReceipt();
    };
    const first = await f.run("s", { jobs: ids.map(job), grant: grant(ids) });
    const stale = checkedScope(first, before);
    const expected = new Set(ids);
    if (change !== "新增") {
      const removed = f.ctx.db
        .all("episodeJob:")
        .find((j) => j.reason === "unknown");
      expected.delete(removed.sourceRef);
      await f.service.invalidateSource(
        removed.sourceRef,
        removed.sourceRev,
        "source",
      );
    }
    f.service.suspend("");
    await f.service.idle();
    const current = checkedScope(await statusOf(f), expected.size);
    assert.notEqual(current, stale);
    assert.equal(f.calls.length, 2);
    f.answer = (data) => ({
      coverage: data.events.map((e) => e.ref),
      candidates: [],
    });
    await assert.rejects(
      f.ctx.api.learningTask({ ...retry, confirm: true, retryScope: stale }),
    );
    await f.service.idle();
    assert.equal(f.calls.length, 2);
    assert.equal((await statusOf(f)).retryScope, current);
    await f.ctx.api.learningTask({
      ...retry,
      confirm: true,
      retryScope: current,
    });
    await f.service.idle();
    assert.deepEqual(
      f.calls
        .slice(2)
        .map((c) => c.data.events[0].text)
        .sort(),
      [...expected].map((id) => text + id).sort(),
    );
    assert.equal((await statusOf(f)).processed, expected.size);
    for (const id of ids)
      assert.equal(f.service.deliveryBlocked(id), !expected.has(id));
  });

for (const [stage, phase] of [
  ["extract", "prepare"],
  ["verify", "reply"],
])
  test(`T19b · ${stage} ${phase} 超时中止回读，同账号后续任务可继续`, async (t) => {
    const f = await fixture(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const analyze = f.ctx.analyzeLearning;
    const read = f.ctx.rereadLearning;
    let request, aborted;
    f.ctx.analyzeLearning = (req) => {
      request = req;
      return analyze(req);
    };
    f.ctx.rereadLearning = async (j, signal) => {
      if (
        j.sourceRef === "s" &&
        request?.stage === stage &&
        (phase === "prepare" || f.calls.at(-1)?.stage === stage)
      ) {
        t.mock.timers.tick(90000);
        aborted = signal.aborted;
        signal.throwIfAborted();
      }
      return read(j, signal);
    };
    const out = await f.run();
    assert.equal(aborted, true);
    assert.equal(out.issues[0].stage, stage);
    assert.equal(out.issues[0].timeoutPhase, phase);
    assert.equal(f.service.deliveryBlocked("s"), phase === "reply");
    assert.equal(f.calls.length, phase === "prepare" ? 0 : 2);
    assert.equal(f.store.list().length, 0);
    const next = await f.run("same-account");
    assert.equal(next.processed, 1);
    assert.equal(f.calls.length, phase === "prepare" ? 2 : 4);
  });

test("T19 · slow startup does not take time from extraction or verification", async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const analyze = f.ctx.analyzeLearning;
  f.ctx.analyzeLearning = (req) => {
    t.mock.timers.tick(77_255);
    return analyze(req);
  };
  f.answer = (data, req) => {
    t.mock.timers.tick(18_000);
    req.signal.throwIfAborted();
    return answer(data);
  };
  const status = await f.run();
  assert.equal(status.processed, 1);
  assert.equal(f.store.list().length, 1);
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "verify"],
  );
  await f.boot();
  await f.service.idle();
  assert.equal(f.calls.length, 2);
});

for (const after of [false, true])
  test(`T19 · stuck provider ${after ? "after" : "before"} handoff cannot send or write late`, async (t) => {
    const f = await fixture(t);
    const ready = Promise.withResolvers();
    const slow = Promise.withResolvers();
    const analyze = f.ctx.analyzeLearning;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const released = Promise.withResolvers();
    f.ctx.analyzeLearning = async (req) => {
      ready.resolve(req);
      if (!after) await slow.promise;
      return analyze(req);
    };
    if (after)
      f.answer = async (data) => {
        released.resolve();
        await slow.promise;
        return answer(data);
      };
    const job = f.run();
    const request = await ready.promise;
    if (after)
      await Promise.race([
        released.promise,
        job.then(() => assert.fail("not released")),
      ]);
    t.mock.timers.tick(90_000);
    const status = await job;
    assert.equal(request.signal.aborted, true);
    assert.equal(status.issues[0].timeoutPhase, after ? "reply" : "prepare");
    assert.equal(status.reasonCode, after ? "unknown" : "transient");
    assert.equal(f.service.deliveryBlocked("s"), after);
    slow.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    await f.service.idle();
    assert.equal(f.store.list().length, 0);
    assert.equal(f.calls.length, Number(after));
    assert.equal(
      (await f.service.control({ action: "status", batchId: "s" })).reasonCode,
      status.reasonCode,
    );
  });

test("T19b · 自动重试在准备和 sending 期间都不进入手动重试范围", async (t) => {
  const f = await fixture(t);
  const analyze = f.ctx.analyzeLearning;
  f.ctx.analyzeLearning = lostReceipt;
  const first = await f.run();
  const during = [];
  f.ctx.analyzeLearning = async (req) => {
    if (req.stage === "extract") during.push(await statusOf(f));
    return analyze(req);
  };
  f.answer = async (data) => {
    if (data.events) during.push(await statusOf(f));
    return answer(data);
  };
  const out = await afterBackoff(f, first);
  assert.deepEqual(
    during.map((s) => s.retryCount ?? 0),
    [0, 0],
  );
  assert.ok(during.every((s) => !s.retryScope));
  assert.equal(out.processed, 1);
  await checkSinglePass(f);
});

test("T19b · 同源次页不计送达不明，原页确认重发后继续次页", async (t) => {
  const f = await fixture(t);
  const pages = [event("a"), event("b", "本项目报告一律用英文。")];
  f.ctx.rereadLearning = async ({ range }) => [pages[range[0]]];
  f.answer = lostReceipt;
  const out = await f.run("s", {
    jobs: [job("s"), { ...job("s"), range: [1, 2] }],
  });
  assert.equal(f.calls.length, 1);
  const request = { ...retry, retryScope: checkedScope(out, 1) };
  assert.equal(out.issues.filter((i) => i.reason === "unknown").length, 1);
  assert.equal(out.issues.filter((i) => i.deliveryUnknown).length, 1);
  await assert.rejects(f.service.control(request));
  f.answer = (data) => ({
    coverage: data.events.map((e) => e.ref),
    candidates: [],
  });
  await f.service.control({ ...request, confirm: true });
  await f.service.idle();
  assert.deepEqual(
    f.calls.map((c) => c.data.events[0].text),
    [text, text, pages[1].text],
  );
  assert.equal((await statusOf(f)).processed, 1);
});

test("T19b · 确认重发后登录预检失败，未决页仍须用新摘要确认", async (t) => {
  const f = await fixture(t);
  f.answer = lostReceipt;
  const stale = checkedScope(await f.run(), 1);
  const analyze = f.ctx.analyzeLearning;
  f.answer = answer;
  f.ctx.analyzeLearning = async () => {
    throw loginTimeout();
  };
  await f.service.control({ ...retry, confirm: true, retryScope: stale });
  await f.service.idle();
  let out = await statusOf(f);
  for (let i = 0; i < 3 && out.retryAt; i++) out = await afterBackoff(f, out);
  f.ctx.analyzeLearning = analyze;
  const retryScope = checkedScope(out, 1);
  assert.notEqual(retryScope, stale);
  await assert.rejects(
    f.service.control({ batchId: "s", action: "retryAuth" }),
  );
  await assert.rejects(
    f.service.control({ ...retry, confirm: true, retryScope: stale }),
  );
  await assert.rejects(f.service.control({ ...retry, retryScope }));
  assert.equal(f.calls.length, 1);
  await f.service.control({ ...retry, confirm: true, retryScope });
  await f.service.idle();
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["extract", "extract", "verify"],
  );
  assert.equal((await statusOf(f)).processed, 1);
  assert.equal(f.service.deliveryBlocked("s"), false);
});

test("T19b · 暂停后前台抢占，继续时不遗留 sending 或自动重发", async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  f.answer = async (data) => {
    started.resolve();
    await reply.promise;
    return answer(data);
  };
  const task = f.run();
  await Promise.race([
    started.promise,
    task.then(() => assert.fail("未交出输入")),
  ]);
  await f.service.control({ batchId: "s", action: "pause" });
  await f.service.foreground(() => true);
  reply.resolve();
  await task;
  await f.service.control({ batchId: "s", action: "resume" });
  await f.service.idle();
  assert.notEqual(f.ctx.db.all("episodeJob:")[0].state, "sending");
  checkedScope(await statusOf(f), 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.list().length, 0);
});
