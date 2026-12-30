import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installCognitiveStore } from "../cognitive-store.mjs";
import { prepareCognitiveUpgrade } from "../cognitive-upgrade.mjs";
import { hash } from "../journal.mjs";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";

const retired = "episode-3.3.8";
const now = Date.UTC(2026, 11, 30);
const expiry = now + 86400000;
const rule = "本项目以后内部文档一律用简体中文。";
const plan = {
  agent: "Codex",
  accountRef: "synthetic",
  extract: { model: "light" },
  verify: { model: "deep" },
};

// Pin just the writer's protocol before it derives signatures, operation IDs
// and audit rows. The normal imports above handle every subsequent restart.
async function oldWriter() {
  const writer = new URL(
    "../learning-pipeline.mjs?quarantine",
    import.meta.url,
  );
  const access = new URL("../learning-access.mjs?quarantine", import.meta.url);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (
        context.parentURL === writer.href &&
        specifier === "./learning-access.mjs"
      )
        return { url: access.href, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      const result = next(url, context);
      if (url !== access.href) return result;
      const source = result.source
        .toString()
        .replace(
          `export const promptVersion = "${promptVersion}"`,
          `export const promptVersion = "${retired}"`,
        );
      return { ...result, source };
    },
  });
  try {
    return (await import(writer)).installEpisodeLearning;
  } finally {
    hook.deregister();
  }
}

// Keep the real renamed Markdown and only the journal rows durable at the
// checkpoint. Throwing alone lets the worker journal a failure after the crash.
async function fixture(t, point, scan = false, version = promptVersion) {
  const dir = await mkdtemp(join(tmpdir(), "v339-quarantine-"));
  let records = new Map();
  const db = {
    get: (key) => records.get(key),
    all: (prefix) =>
      [...records]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => v)
        .reverse(),
  };
  const f = { calls: [], reads: [], writes: [], commits: [], save };
  async function save(key, value, rev = 0) {
    assert.equal(db.get(key)?.rev ?? 0, rev, key);
    const row = structuredClone({ ...value, rev: rev + 1 });
    if (key.startsWith("cognitive:op:")) f.writes.push(row.state);
    records.delete(key);
    records.set(key, row);
    return row;
  }
  let serial = 0;
  async function analyzeLearning(req) {
    f.calls.push(req.stage);
    const sessionId = "mock-" + ++serial;
    const prompt = await req.openInput({ ...req, sessionId, isolated: true });
    const data = JSON.parse(prompt.split("\n").at(-1));
    const result = data.events
      ? {
          coverage: data.events.map((e) => e.ref),
          missing: [],
          candidates: data.events.map((e) => ({
            answerRef: e.ref,
            ownerQuote: e.text,
            kind: "standard",
            scope: "project",
            stance: "affirm",
            duration: "long",
          })),
        }
      : {
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          page: data.page,
          operation: data.baseVersion ? "unchanged" : "support",
          support: ["c", ...data.old.map((e) => e.ref)],
          oppose: [],
          unrelated: [],
          agrees: true,
        };
    return { sessionId, text: JSON.stringify(result) };
  }
  const source = { sourceRef: "source", sourceRev: "v1", ordinal: 0, end: 1 };
  const event = {
    ...source,
    actor: "user",
    origin: "owner",
    eventId: "m",
    at: now - 1,
    text: rule,
    locator: { index: 0 },
    directory: { scope: "directory", rootRefs: [fingerprint("root", "1:2")] },
  };
  const page = { events: [event], gaps: [], done: true };
  async function close() {
    await f.ctx?.episodeLearning?.close();
    await f.ctx?.cognitive?.close();
  }
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  let crash;
  f.boot = async (stop, install = installEpisodeLearning) => {
    await close();
    const ctx = (f.ctx = {
      dir,
      db,
      save,
      now: () => now,
      api: {},
      analyzeLearning,
    });
    prepareCognitiveUpgrade(ctx);
    const store = await installCognitiveStore(ctx, {
      checkpoint(name) {
        if (name !== stop) return;
        crash = structuredClone(records);
        throw Error("synthetic interruption");
      },
    });
    await store.ready;
    // A duplicate commit can return the existing receipt without a journal write.
    const commit = store.commit;
    store.commit = (input, verify) => {
      f.commits.push(input.opId);
      return commit(input, verify);
    };
    const service = await install(ctx, { separateView: false });
    if (scan) {
      ctx.transcriptScanner = {
        status: () => ({ state: "completed" }),
        checkpoint() {},
        settle() {},
        readOnlyVersion(j) {
          const range = db.get("rangeBatch:" + j.batchId);
          assert.equal(range.processorPlan.contractVersion, j.extractorVersion);
          return range.rev;
        },
        readOnlyRange() {
          f.reads.push("local");
          return page;
        },
        readRange() {
          f.reads.push("range");
          return page;
        },
        reread() {
          f.reads.push("normal");
          return event;
        },
      };
      await service.connectScanner();
    }
    await service.idle();
    return store.lookup({ projectId: "p" });
  };
  await f.boot(
    point,
    version === retired ? await oldWriter() : installEpisodeLearning,
  );
  if (scan) {
    await save("project:p", { id: "p", roots: ["root"], ids: { root: "1:2" } });
    const range = await save("rangeBatch:b", {
      batchId: "b",
      epoch: 1,
      expiry,
      feeds: { Codex: [source] },
      processorPlan: { ...plan, contractVersion: version },
    });
    await f.ctx.onHistoryBatch(range);
  } else {
    const work = await save("work:w", {
      id: "w",
      projectId: "p",
      agent: "Codex",
      messages: [{ id: "m", by: "你", text: rule, at: now - 1 }],
    });
    const readRange = ["work:w"];
    await f.ctx.episodeLearning.observeWork(work, {
      processorPlan: plan,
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
  }
  await f.ctx.episodeLearning.idle();
  await close();
  f.ctx = null;
  assert.deepEqual(f.calls, ["extract", "verify"]);
  if (point) {
    assert.ok(crash, point);
    records = crash;
  }
  assert.equal(f.commits.length, 1);
  f.calls.length = f.reads.length = f.writes.length = f.commits.length = 0;
  t.after(() => {
    assert.deepEqual(f.calls, [], "恢复不得再次请求模型");
    assert.deepEqual(f.commits, [], "恢复不得再次提交学习写入");
  });
  f.job = () => db.all("episodeJob:")[0];
  f.op = () => db.all("cognitive:op:")[0];
  f.batch = db.all("episodeBatch:")[0];
  f.range = db.get("rangeBatch:b");
  assert.equal(f.job().extractorVersion, version);
  assert.equal(f.batch.processorPlan.promptVersion, version);
  assert.deepEqual(
    f.job().audits.map((a) => a.promptVersion),
    [version, version],
  );
  f.digest = async () => hash(await readFile(join(dir, f.op().path)));
  assert.equal(f.job().state, point ? "committing" : "done");
  assert.equal(f.op().state, point === "replaced" ? "intent" : "confirmed");
  assert.equal(f.op().scope, "project/p");
  assert.equal(
    f.job().results.some((r) => r.association),
    false,
  );
  return f;
}

for (const scan of [false, true]) {
  const source = scan ? "已绑定项目的扫描" : "工作学习";
  test(`T22 ${source}旧版替换后中断，两次启动都不能补确认`, async (t) => {
    const f = await fixture(t, "replaced", scan, retired);
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await f.boot(), []);
      assert.equal(f.op().state, "quarantined");
      assert.equal(await f.digest(), f.op().newDigest);
    }
    assert.ok(!f.writes.includes("confirmed"));
    assert.deepEqual(f.calls, []);
  });

  for (const [when, point, queued] of [
    ["替换后", "replaced", false],
    ["排队待补确认时", "replaced", true],
    ["确认后", "confirmed", false],
    ["补确认后再次", "confirmed", true],
  ])
    test(`T22 ${source}本版${when}中断，只补记原结果`, async (t) => {
      const f = await fixture(t, point, scan);
      const { opId, inputDigest, itemId, version, newDigest } = f.op();
      const { audits, candidates } = f.job();
      // Earlier recovery persisted queued + opId before confirming the intent.
      if (queued) f.job().state = "queued";
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(
          (await f.boot()).map((x) => x.opId),
          [opId],
        );
        assert.equal(f.op().state, "confirmed");
        assert.equal(f.op().inputDigest, inputDigest);
        assert.equal(await f.digest(), newDigest);
        const job = f.job();
        assert.equal(job.state, "done");
        assert.equal(job.cursor, 1);
        assert.equal(job.opId, null);
        assert.deepEqual(job.audits, audits);
        assert.equal(job.results.length, 1);
        assert.partialDeepStrictEqual(job.results[0], {
          opId,
          itemId,
          version,
          caseId: candidates[0].caseId,
          operation: "created",
          maturity: f.op().maturity,
          dependencies: f.op().evidenceRefs,
        });
      }
      assert.equal(
        f.writes.filter((s) => s === "confirmed").length,
        point === "replaced" ? 1 : 0,
      );
    });
}

for (const [name, change] of [
  [
    "同一案例的不同候选",
    (f) => {
      f.job().candidates[0].action = [0, 3];
    },
  ],
  [
    "操作号错配",
    (f) => {
      f.job().opId = fingerprint("other");
    },
  ],
  [
    "授权代数不符",
    (f) => {
      f.op().grantRev++;
    },
  ],
  [
    "未决送达",
    (f) => {
      f.job().unresolvedSource = fingerprint(f.job().sourceRef);
    },
  ],
])
  test("T22 排队任务不能借确认回执跳过核对 · " + name, async (t) => {
    const f = await fixture(t, "confirmed");
    f.job().state = "queued";
    change(f);
    const { opId, unresolvedSource } = f.job();
    for (let i = 0; i < 2; i++) {
      await f.boot();
      assert.equal(f.job().cursor, 0);
      assert.deepEqual(f.job().results, []);
      assert.equal(f.job().opId, opId);
      assert.equal(f.job().unresolvedSource, unresolvedSource);
      if (unresolvedSource) assert.equal(f.job().reason, "unknown");
    }
    assert.deepEqual(f.writes, []);
  });

for (const point of ["confirmed", undefined])
  test(`T22 旧扫描回执只读复核，${point ? "补记一次结果" : "已结算结果不变"}`, async (t) => {
    const f = await fixture(t, point, true, retired);
    const op = structuredClone(f.op());
    let job = point ? null : structuredClone(f.job());
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(
        (await f.boot()).map((x) => x.opId),
        [op.opId],
      );
      assert.deepEqual(f.op(), op);
      assert.equal(await f.digest(), op.newDigest);
      assert.deepEqual(
        f.job().results.map((r) => r.opId),
        [op.opId],
      );
      job ??= structuredClone(f.job());
      assert.deepEqual(f.job(), job);
    }
    assert.deepEqual(f.reads, ["local", "local"]);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.writes, []);
  });

test("T22 旧工作回执不能借缓存绕过撤回，也不接受伪造的确认", async (t) => {
  const f = await fixture(t, undefined, false, retired);
  const op = structuredClone(f.op());
  assert.deepEqual(
    (await f.boot()).map((x) => x.opId),
    [op.opId],
  );
  const { cognitive, verifyCognitiveContribution } = f.ctx;
  for (const patch of [{ inputDigest: "other" }, { referenceOnly: true }])
    assert.equal(await verifyCognitiveContribution({ ...op, ...patch }), false);
  await f.save("episodeWithdrawn:" + fingerprint(f.job().sourceRef), {
    withdrawnAt: now,
  });
  await cognitive.revalidate(verifyCognitiveContribution);
  assert.deepEqual(cognitive.lookup({ projectId: "p" }), []);
  assert.deepEqual(await f.boot(), []);
  assert.deepEqual(f.op(), op);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.writes, []);
});

test("T22 本版操作不能把另一批次的旧任务当成本版复核证据", async (t) => {
  const old = await fixture(t, undefined, false, retired);
  const f = await fixture(t, "replaced", true);
  const prior = old.job();
  await f.save("episodeBatch:" + prior.batchId, old.batch);
  await f.save("episodeJob:" + prior.jobId, prior);
  await f.save("work:w", {
    id: "w",
    projectId: "p",
    agent: "Codex",
    messages: [{ id: "m", by: "你", text: rule, at: now - 1 }],
  });
  f.batch.allowPrevious = true;
  f.op().evidenceRefs.push(prior.jobId);
  f.op().batchIds.push(prior.batchId);
  f.op().sources.push(...old.op().sources);
  assert.deepEqual(await f.boot(), []);
  assert.equal(f.op().state, "quarantined");
  assert.ok(!f.writes.includes("confirmed"));
});

test("T22 本版意图不能借旧扫描范围补确认", async (t) => {
  const f = await fixture(t, "replaced", true);
  f.range.processorPlan.contractVersion = retired;
  assert.deepEqual(await f.boot(), []);
  assert.equal(f.op().state, "quarantined");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.reads, []);
});

for (const [name, change] of [
  [
    "任务旧版",
    (f) => {
      f.job().extractorVersion = retired;
    },
  ],
  [
    "原复核回执旧版",
    (f) => {
      f.job().audits.at(-1).promptVersion = retired;
    },
  ],
  [
    "批次缺版",
    (f) => {
      delete f.batch.processorPlan.promptVersion;
    },
  ],
  [
    "复核许可已过期",
    (f) => {
      f.batch.grant.processors[1].expiry = now;
    },
  ],
  [
    "操作授权代数错误",
    (f) => {
      f.op().grantRev++;
    },
  ],
  [
    "任务与操作不符",
    (f) => {
      f.job().opId = fingerprint("other");
    },
  ],
  [
    "同一案例的不同候选",
    (f) => {
      f.job().candidates[0].action = [0, 3];
    },
  ],
  [
    "排队任务仍有送达锁",
    (f) => {
      Object.assign(f.job(), {
        state: "queued",
        unresolvedSource: fingerprint(f.job().sourceRef),
      });
    },
  ],
  [
    "送达不明",
    (f) => {
      Object.assign(f.job(), {
        state: "pending",
        reason: "unknown",
        session: "pending",
      });
    },
  ],
])
  test("T22 未确认操作不得借当前授权落地 · " + name, async (t) => {
    const f = await fixture(t, "replaced");
    change(f);
    assert.deepEqual(await f.boot(), []);
    assert.equal(f.op().state, "quarantined");
    assert.ok(!f.writes.includes("confirmed"));
    assert.deepEqual(f.calls, []);
  });
