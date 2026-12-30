import assert from "node:assert/strict";
import test from "node:test";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";

const now = Date.UTC(2026, 11, 30);
const expiry = now + 86400000;
const rule = "本项目以后内部文档一律用简体中文。";
const order = "本项目以后内部周报一律先写结论。";
const plan = {
  agent: "Codex",
  accountRef: "fixture",
  extract: { model: "light" },
  verify: { model: "deep" },
};

// Only the journal survives a restart. Every installation gets fresh hooks,
// queues and evidence caches. Record sends after openInput releases content.
async function fixture(t, scope = "project") {
  const records = new Map();
  const db = {
    get: (key) => records.get(key),
    all: (prefix) =>
      [...records]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, row]) => row)
        .reverse(),
  };
  async function save(key, value, expected = 0) {
    assert.equal(db.get(key)?.rev ?? 0, expected, key);
    const row = structuredClone({ ...value, rev: expected + 1 });
    records.delete(key);
    records.set(key, row);
    return row;
  }
  const f = { calls: [] };
  let sequence = 0;
  async function analyzeLearning(req) {
    const sessionId = "fixture-" + ++sequence;
    const prompt = await req.openInput({ ...req, sessionId, isolated: true });
    const data = JSON.parse(prompt.split("\n").at(-1));
    f.calls.push(data);
    await f.onReply?.(data);
    if (f.disconnect && data.candidate?.quote === f.disconnect) {
      f.disconnect = null;
      throw Error("connection lost after dispatch");
    }
    const result = data.events
      ? {
          coverage: data.events.map((e) => e.ref),
          missing: [],
          candidates: data.events
            .filter((e) => e.actor === "owner")
            .map((e) => ({
              answerRef: e.ref,
              ownerQuote: e.text,
              kind: "standard",
              stance: "affirm",
              duration: "long",
              scope,
            })),
        }
      : {
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          page: data.page,
          operation: f.ctx.cognitive ? "support" : "unchanged",
          support: ["c", ...data.old.map((e) => e.ref)],
          oppose: [],
          unrelated: [],
          agrees: true,
        };
    return { sessionId, text: JSON.stringify(result) };
  }
  f.boot = async () => {
    await f.service?.close();
    f.ctx = { db, save, api: {}, now: () => now, analyzeLearning };
    f.service = await installEpisodeLearning(f.ctx, { separateView: false });
    await f.service.idle();
  };
  t.after(() => f.service?.close());
  await f.boot();
  f.status = (batchId) => f.service.control({ batchId, action: "status" });
  f.work = async (id, texts, allowPrevious = false) => {
    const readRange = ["work:" + id];
    const work = await save(readRange[0], {
      id,
      projectId: "p",
      agent: "Codex",
      messages: texts.map((text, i) => ({
        id: id + "-" + i,
        by: "你",
        text,
        at: now - 1000 + i,
      })),
    });
    await f.service.observeWork(work, {
      processorPlan: { ...plan, allowPrevious },
      grant: {
        grantRev: 1,
        expiry,
        readRange,
        processors: ["extract", "verify"].map((purpose) => ({
          purpose,
          agent: plan.agent,
          accountRef: plan.accountRef,
          allowedRefs: readRange,
          expiry,
        })),
      },
    });
    await f.service.idle();
    return f.service
      .snapshot()
      .learningBatches.find((b) => b.liveWorkId === id);
  };
  return f;
}

// Model the scanner's directory claim without opening any real directories.
async function history(t) {
  const f = await fixture(t);
  const root = "/synthetic/one";
  const project = { id: "p", roots: [root], ids: { [root]: "1:2" } };
  await f.ctx.save("project:p", project);
  const entry = { sourceRef: "source", sourceRev: "r1", ordinal: 0, end: 1 };
  const event = {
    sourceRef: entry.sourceRef,
    sourceRev: entry.sourceRev,
    eventId: "message",
    actor: "user",
    origin: "owner",
    text: rule,
    at: now - 1000,
    directory: {
      scope: "directory",
      rootRefs: [fingerprint(root, project.ids[root])],
    },
    locator: { index: 0 },
  };
  f.ctx.transcriptScanner = {
    readOnlyVersion(job, owner) {
      const range = f.ctx.db.get("rangeBatch:" + job.batchId);
      assert.equal(range.epoch, owner.epoch);
      assert.equal(range.processorPlan.contractVersion, job.extractorVersion);
      assert.equal(job.sourceRef, entry.sourceRef);
      return range.rev;
    },
    readRange: async () => ({ events: [event], done: true, gaps: [] }),
    reread: async () => event,
    checkpoint({ page }) {
      if (page && f.stopAfterLocate) f.service.suspend("checkpoint");
    },
    settle() {},
  };
  await f.service.connectScanner();
  f.scan = async (batchId) => {
    const range = await f.ctx.save("rangeBatch:" + batchId, {
      batchId,
      feeds: { Codex: [entry] },
      processorPlan: { ...plan, contractVersion: promptVersion },
      expiry,
      epoch: 1,
    });
    await f.ctx.onHistoryBatch(range);
    await f.service.idle();
    return f.status(batchId);
  };
  return f;
}

test("重启后撤回旧批次，第二条送达不明的提议须确认后才能重发", async (t) => {
  const f = await fixture(t);
  const first = await f.work("first", [rule]);
  assert.equal(first.state, "done");
  f.disconnect = order;
  const { batchId, reasonCode } = await f.work("next", [rule, order], true);
  assert.equal(reasonCode, "unknown");
  assert.ok(
    f.calls.some((d) => d.candidate?.quote === rule && d.old.length === 1),
  );
  const sends = () =>
    f.calls.filter((d) => d.candidate?.quote === order).length;
  assert.equal(sends(), 1);

  await f.boot();
  assert.equal((await f.status(batchId)).reasonCode, "unknown");
  assert.equal(sends(), 1);
  await f.service.control({
    action: "revoke",
    batchId: first.batchId,
    confirm: true,
  });
  await f.service.idle();
  assert.equal((await f.status(first.batchId)).state, "revoked");
  assert.equal(sends(), 1, "撤回旧批次不代表同意重发");
  assert.equal((await f.status(batchId)).reasonCode, "unknown");
  const retry = { action: "retry", batchId };
  await assert.rejects(f.service.control(retry), { code: "unknown" });
  assert.equal(sends(), 1);
  await f.service.control({
    ...retry,
    confirm: true,
    retryScope: (await f.status(batchId)).retryScope,
  });
  await f.service.idle();
  assert.equal(sends(), 2);
  assert.equal((await f.status(batchId)).state, "done");
});

test("项目 ID 不变但根目录改绑后，已核验的旧目录证据立即停止参与召回", async (t) => {
  const f = await history(t);
  let op;
  f.ctx.cognitive = {
    async commit(input, check) {
      await check();
      op = input;
      return { version: 1 };
    },
  };
  assert.equal((await f.scan("original")).state, "done");
  assert.equal(op.item.scope, "project/p");
  assert.equal(op.item.maturity, "active");
  assert.equal(f.ctx.cognitiveSourceActive(op), true);
  assert.equal(await f.ctx.verifyCognitiveContribution(op), true);

  const root = "/synthetic/two";
  await f.ctx.save(
    "project:p",
    { id: "p", roots: [root], ids: { [root]: "1:3" } },
    1,
  );
  assert.equal(f.ctx.cognitiveSourceActive(op), false);
  assert.equal(await f.ctx.verifyCognitiveContribution(op), false);
});

test("定位后、提取前取消，再次授权同一修订必须实际提取和复核", async (t) => {
  const f = await history(t);
  f.stopAfterLocate = true;
  const before = await f.scan("cancelled");
  assert.equal(before.located, 1);
  assert.equal(before.analyzed, 0);
  assert.equal(f.calls.length, 0);
  await f.service.control({ action: "cancel", batchId: before.batchId });
  assert.equal((await f.status(before.batchId)).state, "cancelled");
  f.stopAfterLocate = false;
  f.service.suspend("");
  const next = await f.scan("authorized");
  assert.equal(next.state, "done");
  assert.deepEqual(
    f.calls.map((d) => (d.events ? "extract" : "verify")),
    ["extract", "verify"],
  );
  assert.equal(f.calls[0].events[0].text, rule);
  assert.equal(f.calls[1].candidate.quote, rule);
});

test("同项目不同工作中的同主题工作级规则，无旧例许可也能各自复核", async (t) => {
  const f = await fixture(t, "work");
  const text = "以后内部文档一律用简体中文。";
  const a = await f.work("a", [text]);
  assert.equal(a.state, "done");
  const b = await f.work("b", [text]);
  assert.equal(b.state, "done", b.reasonCode);
  const reviews = f.calls.filter((d) => d.candidate);
  assert.equal(reviews.length, 2);
  assert.notEqual(reviews[0].targetId, reviews[1].targetId);
  for (const d of reviews) {
    assert.equal(d.candidate.scope, "work");
    assert.deepEqual(d.old, []);
  }
});

test("T11 按本页发送的证据核验，56条旧证据的回读量随证据数线性增长", async (t) => {
  const f = await fixture(t);
  const count = 56;
  for (let n = 0; n < count; n++) await f.work("before" + n, [rule], true);
  let reads = 0;
  const get = f.ctx.db.get;
  f.ctx.db.get = (key) => {
    if (key.startsWith("work:before")) reads++;
    return get(key);
  };
  f.calls.length = 0;
  let writes = 0;
  f.ctx.cognitive = {
    async commit(input, check) {
      await check();
      writes++;
      assert.equal(input.evidenceRefs.length, count + 1);
      return { version: 1 };
    },
  };
  const last = await f.work("final", [rule], true);
  assert.equal(writes, 1);
  assert.equal(last.state, "done");
  const pages = f.calls.filter((c) => c.candidate);
  assert.equal(pages.length, 8);
  assert.equal(pages.flatMap((c) => c.old).length, count);
  assert.ok(
    pages.every(
      (p) => p.old.length === 7 && !JSON.stringify(p).includes("before"),
    ),
  );
  const row = f.ctx.db.all("episodeJob:").find((j) => j.workId === "final");
  assert.deepEqual(
    row.audits.slice(1).map((a) => a.inputRefs.length),
    pages.map((p) => p.old.length + 1),
  );
  assert.equal(
    new Set(row.audits.slice(1).flatMap((a) => a.inputRefs)).size,
    count + 1,
  );
  t.diagnostic("old work reads: " + reads);
  assert.ok(reads >= 4 * count && reads <= 6 * count);
});

test("T22 第一页落盘后旧证据换代，不能发起不含该证据的第二页复核", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) await f.work("old" + i, [rule], true);
  const { save, analyzeLearning, db } = f.ctx;
  const attempts = [];
  f.ctx.analyzeLearning = (req) => {
    attempts.push(req.stage);
    return analyzeLearning(req);
  };
  let replaced = false;
  f.ctx.save = async (key, row, ...args) => {
    const saved = await save(key, row, ...args);
    if (!replaced && row.workId === "new" && row.verdicts?.length === 1) {
      const refs = row.audits.at(-1).inputRefs;
      const id = refs.find((ref) => ref !== row.jobId);
      const old = db.get("episodeJob:" + id);
      const owner = db.get("episodeBatch:" + old.batchId);
      await save(
        "episodeBatch:" + old.batchId,
        {
          ...owner,
          grant: { ...owner.grant, grantRev: owner.grant.grantRev + 1 },
        },
        owner.rev,
      );
      replaced = true;
    }
    return saved;
  };
  let commits = 0;
  f.ctx.cognitive = { commit: async () => ({ version: ++commits }) };
  const status = await f.work("new", [rule], true);
  assert.ok(replaced);
  assert.equal(status.reasonCode, "grant");
  assert.deepEqual(attempts, ["extract", "verify"]);
  assert.equal(commits, 0);
});

test("T11 已核实的第一页在第二页返回前被改写，不能沿用第一份复核", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) await f.work("old" + i, [rule], true);
  let commits = 0;
  f.ctx.cognitive = {
    async commit() {
      commits++;
      return { version: 1 };
    },
    async invalidateSource() {
      return {};
    },
  };
  let changed = false;
  f.onReply = (data) => {
    if (data.page !== 2) return;
    const job = f.ctx.db.all("episodeJob:").find((j) => j.workId === "current");
    const dep = job.audits.at(-1).inputRefs.find((id) => id !== job.jobId);
    const old = f.ctx.db.get("episodeJob:" + dep);
    f.ctx.db.get("work:" + old.workId).messages[0].text = order;
    changed = true;
  };
  const status = await f.work("current", [rule], true);
  assert.ok(changed);
  assert.equal(commits, 0);
  assert.notEqual(status.state, "done");
});
