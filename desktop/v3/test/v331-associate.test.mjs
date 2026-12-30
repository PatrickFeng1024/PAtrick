import assert from "node:assert/strict";
import test from "node:test";
import {
  receiptWriter,
  version331,
  version332,
  version333,
  version335,
  version336,
  version338,
  version339,
  version3310,
  version3311,
  version3312,
  version3313,
  withHorizon,
  previousVersions,
} from "./v331-receipt-writer.mjs";
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  rename,
  writeFile,
  readFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { hash, openJournal } from "../journal.mjs";
import { installCognitiveStore } from "../cognitive-store.mjs";
import { topicPath } from "../cognitive-files.mjs";
import { renderItem } from "../cognitive-markdown.mjs";
import {
  additionalSubjectContract,
  verifyContract,
} from "../learning-contract.mjs";
import { installEpisodeLearning } from "../learning-pipeline.mjs";
import { anchorEvent, materialize } from "../episode-consolidator.mjs";
import { installProjects } from "../projects.mjs";
import { installTranscriptScanner } from "../transcript-scanner.mjs";
import { fingerprint, promptVersion } from "../learning-access.mjs";
import {
  awaitingProject,
  originalDirectory,
  unboundDirectory,
} from "../learning-association.mjs";

const rule = "本项目以后内部文档一律用简体中文。";
const fact = "本项目面向仓库管理员。";
const product = "定下来，以后列表导出默认按创建时间排序。";
const invoiceRule = "发票列表默认按创建日期排序。";
const at = Date.UTC(2026, 11, 29);
const plan = {
  agent: "Codex",
  accountRef: "synthetic",
  extract: { model: "extract", effort: "low" },
  verify: { model: "review", effort: "medium" },
};
function kind(text) {
  return text === fact
    ? "projectFact"
    : text === product || text === invoiceRule
      ? "projectRule"
      : "standard";
}

// Recreate the full host from a temporary journal on restart. No native
// history, provider, default home or persisted permissions enter the fixture.
async function fixture(t, texts = [rule], originalVersion) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "v331-associate-")));
  const dir = join(root, "data");
  const parent = join(root, "container");
  const cwd = join(parent, "source");
  const other = join(root, "other");
  for (const path of [dir, parent, cwd, other]) await mkdir(path);
  const f = {
    cwd,
    parent,
    other,
    dir,
    texts,
    originalVersion,
    clock: at + 1000,
    calls: [],
    reviews: new Map(),
    reads: 0,
  };
  const adapter = {
    list: async () => ({
      sessions: (f.second ? ["session", "second"] : ["session"]).map((id) => ({
        id,
        sourceRev: "v1",
        accountRef: "history",
        archived: true,
        at,
        end: texts.length,
      })),
      stamp: "1",
    }),
    async readRange({ id }) {
      f.reads++;
      await f.onRead?.(id);
      return {
        cwd: f.noDirectory ? undefined : id === "second" ? other : cwd,
        rows: (id === "second" ? f.second : f.texts).map((text, index) => ({
          actor: "user",
          origin: f.origin ?? "owner",
          itemId: "m" + index,
          index,
          at: at + index,
          text,
        })),
      };
    },
  };
  async function analyzeLearning(req) {
    const sessionId = "review-" + f.calls.length;
    f.calls.push(req.stage);
    const wire = await req.openInput({ ...req, sessionId, isolated: true });
    const data = JSON.parse(wire.split("\n").at(-1));
    if (data.candidate) await f.onReview?.(data, wire.split("\n")[0]);
    const value = data.events
      ? (f.extract?.(data.events) ?? {
          coverage: data.events.map((e) => e.ref),
          missing: [],
          candidates: data.events.flatMap((e) =>
            (f.quotes ?? [e.text]).map((ownerQuote) => ({
              kind: kind(ownerQuote),
              scope: "project",
              stance: "affirm",
              duration: "long",
              answerRef: e.ref,
              ownerQuote,
            })),
          ),
        })
      : {
          targetId: data.targetId,
          baseVersion: data.baseVersion,
          page: data.page,
          operation: "support",
          support: ["c"],
          oppose: [],
          unrelated: [],
          agrees: true,
          complete: true,
          relation: "independent",
          horizon: "ongoing",
          subject: null,
          predicate: null,
          basis:
            kind(data.candidate.quote) === "standard"
              ? "other"
              : kind(data.candidate.quote),
          ...f.verdict,
        };
    const text = JSON.stringify(value);
    if (data.candidate) f.reviews.set(hash(text), value);
    return { sessionId, text };
  }
  async function close() {
    if (!f.ctx) return;
    await f.service.close();
    await f.ctx.transcriptScanner.close();
    await f.store.close();
    await f.ctx.db.close();
    f.ctx = null;
  }
  t.after(async () => {
    await close();
    await rm(root, { recursive: true, force: true });
  });
  f.boot = async () => {
    await close();
    const host =
      originalVersion && !f.store
        ? await receiptWriter(originalVersion)
        : { installEpisodeLearning, installTranscriptScanner };
    const db = await openJournal(dir);
    assert.equal(db.error, "");
    const ctx = (f.ctx = {
      db,
      dir,
      views: [],
      dispose: [],
      api: {},
      now: () => f.clock,
      pick: async () => f.paths,
      save: db.save,
      historyAdapters: { Codex: adapter },
      rereadLearning: f.rereadLearning,
      analyzeLearning,
    });
    installProjects(ctx);
    f.store = await installCognitiveStore(ctx, {
      checkpoint: (...args) => f.checkpoint?.(...args),
    });
    await f.store.ready;
    f.service = await host.installEpisodeLearning(ctx);
    await host.installTranscriptScanner(ctx);
    await f.service.connectScanner();
    await f.service.idle();
  };
  f.scan = async (expected = "done") => {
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
    f.batchId = batchId;
    for (let i = 0; i < 100 && !f.service.has(batchId); i++) await delay(5);
    await f.service.idle();
    assert.equal(
      f.job()?.state,
      expected,
      JSON.stringify(f.service.snapshot()),
    );
  };
  f.saveProject = async (id = "p", paths = [cwd]) => {
    const old = f.ctx.db.get("project:" + id);
    f.paths = paths;
    const roots = await f.ctx.api.pick({
      scope: old ? "project:" + id : "project:new",
    });
    return f.ctx.api.project({ name: id, id, rev: old?.rev, roots });
  };
  f.project = async (...args) => {
    await f.saveProject(...args);
    await f.service.idle();
  };
  f.job = () =>
    f.ctx.db.all("episodeJob:").find((j) => j.batchId === f.batchId);
  f.page = ({ batchId, source, ordinal, cursorToken }) =>
    f.ctx.transcriptScanner.readOnlyRange({
      batchId,
      source,
      ordinal,
      cursor: cursorToken,
    });
  f.items = (id = "p") => f.store.lookup({ scope: "project/" + id });
  f.ops = () => f.ctx.db.all("cognitive:op:");
  f.blockDelivery = () =>
    f.ctx.db.save("episodeJob:blocked", {
      jobId: "blocked",
      batchId: "other",
      invalid: true,
      state: "skipped",
      unresolvedSource: fingerprint(f.job().sourceRef),
      results: [],
    });
  f.revoke = () =>
    f.ctx.api.learningTask({
      action: "revoke",
      batchId: f.batchId,
      confirm: true,
    });
  await f.boot();
  return f;
}

// Sign the original ordered fields independently of the production reader.
// The host's item, operation and input digest stay intact across the upgrade.
function signedProof(j, b, a) {
  return fingerprint(
    j.jobId,
    j.batchId,
    j.sourceRef,
    j.sourceRev,
    j.accountRef,
    j.sessionKey,
    j.range,
    j.locators,
    j.eventDigest,
    j.grantRev,
    j.extractorVersion,
    b.snapshotId,
    b.selectionDigest,
    b.processorPlan.key,
    b.epoch,
    a.rootRefs,
    a.index,
    j.candidates[a.index],
    j.audits[a.audit],
    a.review,
    a.subject,
    a.direction,
    ...(j.extractorVersion === version331
      ? []
      : ["work/" + (j.workId ?? j.sessionKey)]),
  );
}

async function persistPrevious(f) {
  const version = f.originalVersion;
  assert.ok(previousVersions.includes(version));
  const { db } = f.ctx;
  const j = structuredClone(f.job());
  const b = db.get("episodeBatch:" + j.batchId);
  const range = db.get("rangeBatch:" + j.batchId);
  assert.equal(range.processorPlan.contractVersion, version);
  assert.equal(b.processorPlan.promptVersion, version);
  assert.equal(j.extractorVersion, version);
  assert.ok(j.audits.every((audit) => audit.promptVersion === version));
  assert.equal(
    j.signature,
    fingerprint(
      j.sourceRef,
      j.sourceRev,
      { end: j.range.end, cursor: j.range.cursor },
      version,
    ),
  );
  assert.equal(j.jobId, fingerprint(j.batchId, j.signature));
  if (
    version === version336 ||
    version === version338 ||
    version === version339 ||
    version === version3310 ||
    version === version3311 ||
    version === version3312 ||
    version === version3313
  ) {
    for (const { association: a } of j.results)
      if (a) assert.equal(a.proof, signedProof(j, b, a));
    return;
  }
  for (const { association: a } of j.results) {
    if (!a) continue;
    const audit = j.audits[a.audit];
    const output = structuredClone(f.reviews.get(audit.outputDigest));
    delete output.subject;
    delete output.predicate;
    assert.equal(Object.hasOwn(a.review, "witness"), false);
    if (version !== version335) {
      delete output.horizon;
      delete a.review.horizon;
    }
    if (version === version331 || version === version332) {
      delete output.relation;
      delete a.review.relation;
      // Some ordinary standards came from adapters without basis.
      if (a.review.basis === "other") {
        delete output.basis;
        delete a.review.basis;
      }
    }
    if (version === version331) {
      delete output.complete;
      delete a.review.reviewMode;
      delete a.review.complete;
    }
    audit.outputDigest = hash(JSON.stringify(output));
    a.proof = signedProof(j, b, a);
  }
  await db.save("episodeJob:" + j.jobId, j, j.rev);
}

test("T12 原目录只接受已知协议的未绑定 scanner 身份，只有当前协议可待关联", () => {
  const rootRefs = ["a".repeat(64), "b".repeat(64)];
  const directory = { scope: "directory", rootRefs };
  const job = { scanner: true, directoryBound: true, projectId: null };
  for (const extractorVersion of [
    "episode-3.3.0",
    ...previousVersions,
    promptVersion,
  ]) {
    const j = { ...job, extractorVersion };
    assert.equal(originalDirectory(j, directory), rootRefs);
    assert.equal(
      unboundDirectory(j, directory),
      extractorVersion === promptVersion ? rootRefs : undefined,
    );
    for (const patch of [
      { live: true },
      { scanner: false },
      { directoryBound: false },
      { projectId: "p" },
      { extractorVersion: undefined },
      { extractorVersion: "episode-3.3.99" },
    ])
      assert.equal(originalDirectory({ ...j, ...patch }, directory), undefined);
    for (const invalid of [
      null,
      { scope: "project", rootRefs },
      ...[[], [rootRefs[0], "bad"], Array(17).fill(rootRefs[0]), Array(1)].map(
        (refs) => ({ ...directory, rootRefs: refs }),
      ),
    ])
      assert.equal(originalDirectory(j, invalid), undefined);
  }
});

test("T18c 待关联只接受当前协议完整回执，只有补证入口要求严格为真的本机核验", () => {
  assert.equal(promptVersion, "episode-3.3.14");
  const j = {
    jobId: "job",
    sessionKey: "session",
    extractorVersion: promptVersion,
    cursor: 0,
    candidates: [{ scope: "project" }],
    audits: [{ stage: "verify", promptVersion }],
  };
  const b = { processorPlan: { key: "plan", promptVersion } };
  const review = {
    operation: "create",
    agrees: true,
    support: ["c"],
    oppose: [],
    unrelated: [],
    basis: "other",
    complete: true,
    relation: "independent",
    reviewMode: "semanticOnly",
    difference: null,
  };
  const pending = (patch, job = j, flags = {}) =>
    awaitingProject(job, b, {
      current: {
        at,
        kind:
          job.candidates[0].projectBasis === "projectFact"
            ? "memory"
            : "standard",
        scope: "work/session",
        projectBasis: job.candidates[0].projectBasis,
        ...flags,
      },
      rootRefs: ["a".repeat(64)],
      result: { dependencies: [j.jobId] },
      verdict: { operation: "support", maturity: "emerging" },
      verdicts: [{ ...review, ...patch }],
      now: at,
    }).association;
  assert.deepEqual(pending({}).review, review);
  assert.equal(pending({ operation: "support" }).review.operation, "support");
  for (const patch of [
    { basis: undefined },
    { basis: "projectRule" },
    { relation: undefined },
    { relation: "limited" },
    { relation: "suggested" },
    { relation: "denied" },
    { relation: "unclear" },
    { operation: undefined },
    { operation: "conflict" },
    { operation: "limit" },
    { operation: "replace" },
    { operation: "unchanged" },
    { operation: "reject" },
    { reviewMode: "compare" },
    { reviewMode: undefined },
    { complete: undefined },
    { complete: false },
    { agrees: undefined },
    { agrees: false },
    { support: [] },
    { support: ["c", "o1"] },
    { oppose: ["c"] },
    { unrelated: ["c"] },
    { difference: "free text" },
    { difference: undefined },
    { witness: true },
    { witness: false },
    { subject: "原文" },
    { predicate: "原文" },
  ])
    assert.equal(pending(patch), undefined);
  for (const extractorVersion of ["episode-3.3.0", ...previousVersions])
    assert.equal(pending({}, { ...j, extractorVersion }), undefined);
  for (const basis of ["projectFact", "projectRule"]) {
    const job = {
      ...j,
      candidates: [{ scope: "project", projectBasis: basis }],
    };
    const supported = { basis, horizon: "ongoing" };
    assert.equal(pending(supported, job).review.horizon, "ongoing");
    const required = { requireWitness: true, projectReviewOnly: true };
    const witnessed = { ...supported, witness: true };
    const association = pending(witnessed, job, required);
    assert.equal(association.review.witness, true);
    assert.equal(association.proof, signedProof(job, b, association));
    assert.equal(pending(supported, job, required), undefined);
    for (const witness of [false, null, 1, "true", undefined])
      assert.equal(
        pending({ ...supported, witness }, job, required),
        undefined,
      );
    for (const flags of [
      {},
      { projectReviewOnly: true },
      { requireWitness: true },
      { ...required, requireWitness: 1 },
      { ...required, projectReviewOnly: 1 },
    ])
      assert.equal(pending(witnessed, job, flags), undefined);
    for (const patch of [
      { horizon: undefined },
      { horizon: "single" },
      { horizon: "unclear" },
      { complete: false },
      { relation: "limited" },
    ]) {
      assert.equal(pending({ ...supported, ...patch }, job), undefined);
      assert.equal(
        pending({ ...witnessed, ...patch }, job, required),
        undefined,
      );
    }
  }
});

test("T14 相邻操作有独立条件时，补关联沿用整段复核，重启后仍只保留原选段", async (t) => {
  const owner = invoiceRule + "当库存不足时，补货页面必须显示原因。";
  const f = await fixture(t, [owner]);
  f.quotes = [invoiceRule];
  let reviewed;
  f.onReview = ({ candidate }) => {
    reviewed = candidate;
  };
  await f.scan();
  assert.equal(reviewed.owner, owner);
  assert.equal(reviewed.quote, invoiceRule);
  assert.equal(reviewed.reviewMode, "semanticOnly");
  const { association } = f.job().results[0];
  assert.equal(association.review.relation, "independent");
  assert.equal(association.review.horizon, "ongoing");
  await f.boot();
  await f.project();
  await f.boot();
  assert.equal(f.items().length, 1);
  const [item] = f.items();
  assert.equal(item.trigger, invoiceRule);
  assert.equal(item.conditions.workType, "unknown");
  assert.equal(f.job().results[0].association.proof, association.proof);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T8 新旧明确表达只留案例，精确登记后沿用同一原批、原决定与复核", async (t) => {
  const f = await fixture(t, [rule, fact, product]);
  await f.scan();
  const j = f.job();
  assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
  assert.equal(j.results.length, 3);
  assert.ok(
    j.results.every((r) => r.caseOnly && r.reason === "awaitingProject"),
  );
  for (const { association } of j.results) {
    assert.equal(association.review.relation, "independent");
    assert.equal(association.review.horizon, "ongoing");
    assert.equal(association.review.complete, true);
    assert.equal(association.review.reviewMode, "semanticOnly");
    assert.equal(
      association.proof,
      signedProof(j, f.ctx.db.get("episodeBatch:" + j.batchId), association),
    );
  }
  assert.equal(j.results[0].association.review.basis, "other");
  assert.equal(f.ops().length, 0);
  assert.deepEqual(f.store.list(), []);
  assert.doesNotMatch(
    JSON.stringify(j),
    /仓库管理员|列表导出|简体中文|v331-associate-/,
  );
  const cases = () =>
    f.ctx.api.learningTask({ action: "cases", batchId: f.batchId });
  assert.equal((await cases()).total, 3);
  await f.project();
  assert.equal(
    f.items().length,
    3,
    JSON.stringify([f.job().results, f.ops(), f.store.status]),
  );
  assert.ok(
    f.items().every((x) => x.maturity === "active" && x.batchId === f.batchId),
  );
  assert.equal(f.items().find((x) => x.kind === "memory").body, fact);
  assert.equal(f.items().find((x) => x.trigger === rule).action, "简体中文");
  assert.equal(
    f.items().find((x) => x.trigger === product).conditions.object,
    "列表导出",
  );
  assert.equal(f.job().projectId, null);
  assert.equal((await cases()).total, 0);
  assert.deepEqual(
    f.job().results.map((r) => r.caseId),
    j.results.map((r) => r.caseId),
  );
  assert.deepEqual(f.ctx.db.all("cognitive:grant:"), []);
  assert.equal(
    f.service.snapshot().learningBatches[0].learningBreakdown.active,
    3,
  );
  await f.project();
  await f.boot();
  assert.equal(f.items().length, 3);
  assert.equal(f.ops().length, 3);
  for (const op of f.ops()) {
    assert.equal(op.version, 1);
    assert.deepEqual(op.evidenceRefs, [j.jobId]);
    assert.equal(op.batchId, j.batchId);
    assert.equal(op.caseIds.length, 1);
    assert.deepEqual(op.sources, [
      { sourceRef: j.sourceRef, sourceRev: j.sourceRev },
    ]);
  }
  await f.revoke();
  await f.boot();
  assert.equal(f.items().length, 0);
  assert.deepEqual(f.job().results, []);
  assert.equal(f.calls.length, 4);
});

test("T8 两次判读须一致且支持原句，拒绝或缺分类不会被后补", async (t) => {
  for (const verdict of [
    { basis: "projectFact" },
    { basis: undefined },
    { agrees: false },
    { complete: false },
    { complete: undefined },
    { relation: undefined },
    { relation: "limited" },
    { horizon: undefined },
    { horizon: "unclear" },
    { horizon: "single" },
    { support: [], unrelated: ["c"] },
    { operation: "reject" },
    { operation: "conflict" },
  ]) {
    const f = await fixture(t, [product]);
    f.verdict = verdict;
    await f.scan();
    assert.equal(f.job().results[0]?.caseOnly, true);
    assert.equal(f.job().results[0].association, undefined);
    const reads = f.reads;
    await f.project();
    assert.equal(f.reads, reads);
    assert.deepEqual(f.ops(), []);
    assert.equal(f.calls.length, 2);
  }
});

async function checkPreviousAccess(t, version) {
  const f = await fixture(t, [fact, product], version);
  await f.scan();
  await f.project();
  const q = {
    agent: "Codex",
    accountRef: "synthetic",
    sessionId: "later",
    projectId: "p",
    goal: "仓库管理员",
  };
  const memory = () => f.store.compileSessionMemoryInstructions(q);
  assert.deepEqual(memory().versions, []);
  await f.store.grant({
    ...q,
    purpose: "background",
    expiry: f.clock + 500,
    allowedRefs: f.items().filter((x) => x.kind === "memory"),
  });
  const before = memory();
  assert.equal(before.versions.length, 1);
  const ops = f.ops();
  const grants = f.ctx.db.all("cognitive:grant:");
  await persistPrevious(f);
  const old = f.job();
  assert.equal(old.extractorVersion, version);
  for (const { association: a } of old.results) {
    assert.equal(Object.hasOwn(a.review, "witness"), false);
    assert.equal(
      a.review.horizon,
      withHorizon.includes(version) ? "ongoing" : undefined,
    );
    assert.equal(
      a.review.relation,
      version === version333 || withHorizon.includes(version)
        ? "independent"
        : undefined,
    );
    assert.equal(a.review.complete, version === version331 ? undefined : true);
    assert.equal(
      a.review.reviewMode,
      version === version331 ? undefined : "semanticOnly",
    );
  }
  await f.boot();
  assert.equal(f.items().length, 2);
  for (const item of f.items()) {
    assert.equal(item.maturity, "active");
    const cases = await f.ctx.readItemCases(f.store.detail(item.itemId));
    assert.equal(cases[0].quote, item.kind === "memory" ? fact : product);
  }
  assert.deepEqual(memory(), before);
  assert.ok(f.store.validateSessionMemory(q, before.versions));
  f.ctx.quota = { Codex: { account: "other" } };
  assert.deepEqual(memory().versions, []);
  f.ctx.quota.Codex.account = q.accountRef;
  assert.deepEqual(memory(), before);
  f.clock += 500;
  assert.deepEqual(memory().versions, []);
  assert.equal(f.store.validateSessionMemory(q, before.versions), false);
  await f.project();
  await f.boot();
  assert.equal(f.items().length, 2);
  assert.deepEqual(memory().versions, []);
  assert.deepEqual(f.ctx.db.all("cognitive:grant:"), grants);
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.ops(), ops);
  const reads = f.reads;
  await f.revoke();
  assert.deepEqual(f.items(), []);
  await f.boot();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job().results, []);
  assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
}

for (const version of previousVersions)
  test(
    "T14 升级后按原操作查看和引用，引用权到期不续，撤回后不复活 " + version,
    (t) => checkPreviousAccess(t, version),
  );

async function checkPreviousContext(t, version) {
  const owner = invoiceRule + "当库存不足时，补货页面必须显示原因。";
  const f = await fixture(t, [owner], version);
  f.quotes = [invoiceRule];
  f.verdict = { operation: "create" };
  await f.scan();
  await f.project();
  const [item] = f.items();
  assert.equal(item.trigger, invoiceRule);
  assert.equal(item.action, invoiceRule);
  assert.equal(item.conditions.workType, "unknown");
  assert.equal(item.conditions.audience, "unknown");
  const ops = f.ops();
  const path = join(f.dir, ops[0].path);
  const bytes = await readFile(path);
  await persistPrevious(f);
  const old = f.job();
  const { association } = old.results[0];
  assert.equal(association.review.basis, "projectRule");
  assert.equal(association.review.relation, "independent");
  assert.equal(
    association.review.horizon,
    version === version335 ? "ongoing" : undefined,
  );
  assert.equal(Object.hasOwn(association.review, "witness"), false);
  await f.boot();
  await f.project();
  assert.deepEqual(f.items(), [item]);
  const cases = await f.ctx.readItemCases(f.store.detail(item.itemId));
  assert.equal(cases[0].quote, invoiceRule);
  assert.equal(cases[0].action, invoiceRule);

  f.texts = [owner.replace("补货页面", "发票列表")];
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(f.ctx.db.all("cognitive:invalid:"), []);
  assert.deepEqual(f.calls, ["extract", "verify"]);
}

for (const version of [version333, version335])
  test("T18c 已确认的复杂要求按原语境只读，邻句变化后失效 " + version, (t) =>
    checkPreviousContext(t, version),
  );

async function checkPreviousReview(t, version) {
  const f = await fixture(t, [fact, product, rule], version);
  await f.scan();
  await f.project();
  await persistPrevious(f);
  const ops = f.ops();
  await f.boot();
  assert.equal(f.items().length, 3);
  for (const patch of [
    { baseVersion: 1 },
    { relation: "replace" },
    { conflict: true },
    { counterRefs: ["other"] },
  ])
    assert.equal(f.ctx.cognitiveSourceActive({ ...ops[0], ...patch }), false);
  const j = structuredClone(f.job());
  const b = f.ctx.db.get("episodeBatch:" + j.batchId);
  const [first, second, third] = j.results.map((r) => r.association);
  if (version === version335) {
    first.review.witness = true;
    second.review.witness = false;
  } else {
    first.review.horizon = "ongoing";
    second.review.relation = "limited";
  }
  for (const a of [first, second]) a.proof = signedProof(j, b, a);
  const saved = await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
  await f.boot();
  assert.deepEqual(
    f.items().map((x) => x.trigger),
    [rule],
  );
  for (const op of ops)
    assert.equal(f.ctx.cognitiveSourceActive(op), op.opId === third.opId);

  delete first.review.horizon;
  if (version === version335) {
    delete first.review.witness;
    delete second.review.witness;
    second.review.horizon = "single";
    for (const a of [first, second]) a.proof = signedProof(j, b, a);
    third.review.difference = hash("changed");
  } else {
    first.proof = signedProof(j, b, first);
    first.review.difference = hash("changed");
    delete second.review.relation;
    second.proof = signedProof(j, b, second);
    delete third.review.basis;
    third.proof = signedProof(j, b, third);
  }
  const changed = await f.ctx.save("episodeJob:" + j.jobId, j, saved.rev);
  const reads = f.reads;
  await f.boot();
  await f.project();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), changed);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
}

test("T17 3.3.3 逐项拒绝补造的持续性、错误关系、缺分类和摘要篡改", (t) =>
  checkPreviousReview(t, version333));
test("T18c 3.3.5 逐项核验持续性，补入任何 witness 即使重算证明也无效", (t) =>
  checkPreviousReview(t, version335));

test("T14 3.3.2 升级后逐项核验完整回执和原工作范围，不接受补造的相邻关系", async (t) => {
  const f = await fixture(t, [fact, product, rule], version332);
  f.verdict = { operation: "create" };
  await f.scan();
  await f.project();
  await persistPrevious(f);
  const ops = f.ops();
  await f.boot();
  assert.equal(f.items().length, 3);

  const j = structuredClone(f.job());
  const b = f.ctx.db.get("episodeBatch:" + j.batchId);
  const [first, second, third] = j.results.map((r) => r.association);
  first.review.difference = hash("changed");
  second.review.relation = "independent";
  second.proof = signedProof(j, b, second);
  const saved = await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
  await f.boot();
  assert.deepEqual(
    f.items().map((x) => x.trigger),
    [rule],
  );
  for (const op of ops)
    assert.equal(f.ctx.cognitiveSourceActive(op), op.opId === third.opId);

  const reads = f.reads;
  const changed = await f.ctx.save(
    "episodeJob:" + j.jobId,
    { ...saved, workId: "different" },
    saved.rev,
  );
  await f.boot();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), changed);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
});

test("T17 当前协议重启后复验项目事实和规则的持续性，即使摘要一致也不补权", async (t) => {
  const f = await fixture(t, [fact, product]);
  await f.scan();
  const j = structuredClone(f.job());
  const b = f.ctx.db.get("episodeBatch:" + j.batchId);
  const [first, second] = j.results.map((r) => r.association);
  delete first.review.horizon;
  second.review.horizon = "single";
  for (const a of [first, second]) a.proof = signedProof(j, b, a);
  const saved = await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
  const reads = f.reads;
  await f.boot();
  await f.project();
  await f.boot();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.job(), saved);
  assert.deepEqual(f.ops(), []);
  assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
});

test("T14 当前协议重启后拒绝回执缺项、否决和未重新核实的改动", async (t) => {
  const f = await fixture(t, [fact, product, rule]);
  await f.scan();
  const j = structuredClone(f.job());
  const b = f.ctx.db.get("episodeBatch:" + j.batchId);
  const [first, second, third] = j.results.map((r) => r.association);
  delete first.review.relation;
  first.proof = signedProof(j, b, first);
  second.review.operation = "reject";
  second.proof = signedProof(j, b, second);
  third.review.difference = hash("changed");
  const saved = await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
  const reads = f.reads;
  await f.boot();
  await f.project();
  await f.boot();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.job(), saved);
  assert.deepEqual(f.ops(), []);
  assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
});

test("T14 当前协议补关联在复读前后及引用时核对处理账号", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const reads = f.reads;
  f.ctx.quota = { Codex: { account: "different" } };
  await f.project();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.ops(), []);
  f.ctx.quota.Codex.account = plan.accountRef;
  f.onRead = () => {
    f.ctx.quota.Codex.account = "different";
  };
  await f.project();
  assert.ok(f.reads > reads);
  assert.deepEqual(f.ops(), []);
  f.onRead = undefined;
  f.ctx.quota.Codex.account = plan.accountRef;
  await f.project();
  assert.equal(f.items().length, 1);
  f.ctx.quota.Codex.account = "different";
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T12 已确认的 3.3.1 只跟随原根目录和原项目，移交不改绑", async (t) => {
  const f = await fixture(t, [rule], version331);
  await f.scan();
  await f.project();
  await persistPrevious(f);
  await f.boot();
  assert.equal(f.items()[0]?.trigger, rule);
  const ops = f.ops();
  await f.project("p", [f.other]);
  assert.deepEqual(f.items(), []);
  await f.project("new");
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.items("new"), []);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

for (const version of [
  version331,
  version338,
  version339,
  version3310,
  version3311,
  version3312,
  version3313,
])
  for (const purpose of ["extract", "verify"]) {
    test("T12 升级不延长原处理授权 " + version + " " + purpose, async (t) => {
      const f = await fixture(t, [rule], version);
      await f.scan();
      await f.project();
      await persistPrevious(f);
      const key = "episodeBatch:" + f.batchId;
      const b = structuredClone(f.ctx.db.get(key));
      b.grant.processors.find((p) => p.purpose === purpose).expiry =
        f.clock + 1;
      const saved = await f.ctx.save(key, b, b.rev);
      await f.boot();
      assert.equal(f.items().length, 1);
      f.clock++;
      assert.deepEqual(f.items(), []);
      const reads = f.reads;
      await f.boot();
      assert.equal(f.reads, reads);
      assert.deepEqual(f.items(), []);
      assert.deepEqual(f.ctx.db.get(key), saved);
      assert.equal(f.ops().length, 1);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    });
  }

test("T12 旧关联逐项核对证明与操作，原文或作者变化时只读失败", async (t) => {
  const f = await fixture(t, [fact, product, rule], version331);
  await f.scan();
  await f.project();
  await persistPrevious(f);
  const j = structuredClone(f.job());
  j.candidates[0].quote[0] += 3;
  await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
  const op = f.ops().find((x) => x.opId === j.results[1].opId);
  await f.ctx.save(
    "cognitive:op:" + hash(op.opId),
    { ...op, inputDigest: fingerprint("different input") },
    op.rev,
  );
  const ops = f.ops();
  const old = f.job();
  await f.boot();
  assert.deepEqual(
    f.items().map((x) => x.trigger),
    [rule],
  );
  for (const op of ops)
    assert.equal(
      f.ctx.cognitiveSourceActive(op),
      op.opId === j.results[2].opId,
    );
  f.texts = [fact, product, rule.replace("简体中文", "英文")];
  await f.boot();
  assert.deepEqual(f.items(), []);
  f.texts = [fact, product, rule];
  f.origin = "unverified";
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(f.ctx.db.all("cognitive:invalid:"), []);
  assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
});

test("T12 同一回答中只有已结算的旧条目能继续引用，另一项的意图不补写", async (t) => {
  const f = await fixture(t, [fact + product], version331);
  f.quotes = [fact, product];
  await f.scan();
  const commit = f.store.commit;
  f.store.commit = (input, verify) => {
    if (input.item.kind === "standard") throw Error("synthetic interruption");
    return commit(input, verify);
  };
  await f.project();
  await persistPrevious(f);
  const old = f.job();
  const [created, pending] = old.results;
  assert.equal(created.caseId, pending.caseId);
  assert.equal(created.maturity, "active");
  assert.equal(pending.reason, "awaitingProject");
  assert.ok(pending.association.opId);
  await f.boot();
  await f.project();
  await f.boot();
  assert.deepEqual(
    f.items().map((x) => x.body),
    [fact],
  );
  assert.deepEqual(
    f.ops().map((x) => x.opId),
    [created.opId],
  );
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
});

async function checkPreviousPending(t, version, stage) {
  const f = await fixture(
    t,
    [version === version335 ? product : rule],
    version,
  );
  await f.scan();
  if (stage !== "pending") {
    f.checkpoint = (name) => {
      if (name === stage) throw Error("synthetic interruption");
    };
    await f.project();
    f.checkpoint = null;
    assert.equal(
      f.ops()[0].state,
      stage === "replaced" ? "intent" : "confirmed",
    );
  }
  await persistPrevious(f);
  const old = f.job();
  assert.equal(old.results[0].reason, "awaitingProject");
  const reads = f.reads;
  await f.boot();
  await f.project();
  await f.boot();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), old);
  assert.equal(f.ops().length, stage === "pending" ? 0 : 1);
  if (stage === "replaced") assert.notEqual(f.ops()[0].state, "confirmed");
  assert.deepEqual(f.calls, ["extract", "verify"]);
}

async function checkPreviousBlocked(t, version) {
  const f = await fixture(t, [product], version);
  await f.scan();
  await f.project();
  await persistPrevious(f);
  const old = f.job();
  const ops = f.ops();
  await f.blockDelivery();
  const reads = f.reads;
  await f.boot();
  await f.project();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.ops(), ops);
  await f.revoke();
  await f.boot();
  assert.deepEqual(f.job().results, []);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.calls, ["extract", "verify"]);
}

for (const version of [version333, ...withHorizon])
  test("T18c 已确认的来源有送达未决时不回读，撤权后不恢复 " + version, (t) =>
    checkPreviousBlocked(t, version),
  );

for (const version of previousVersions)
  for (const stage of ["pending", "replaced", "confirmed"]) {
    test("T14 未结算的关联不恢复、不重放 " + version + " " + stage, (t) =>
      checkPreviousPending(t, version, stage),
    );
  }

test("T8 无目录沿用原工作级参考，登记和重启不迁移", async (t) => {
  const f = await fixture(t);
  f.noDirectory = true;
  await f.scan();
  await f.project();
  await f.boot();
  assert.equal(f.ops().length, 1);
  assert.match(f.ops()[0].scope, /^work\//u);
  assert.equal(f.ops()[0].maturity, "emerging");
  assert.equal(f.job().results[0].association, undefined);
  assert.deepEqual(f.items(), []);
  assert.equal(f.calls.length, 2);
});

test("T8 复核返回前登记，迟到结果只按本机流程结算一次", async (t) => {
  const f = await fixture(t);
  f.onReview = async () => f.saveProject();
  await f.scan();
  assert.equal(f.ops().length, 1);
  assert.equal(f.job().results[0].association.projectId, "p");
  assert.equal(f.items()[0]?.trigger, rule);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T8 已归属项目在复核中改绑，迟到结果不能转交新项目", async (t) => {
  const f = await fixture(t);
  await f.project();
  f.onReview = async () => {
    await f.saveProject("p", [f.other]);
    await f.saveProject("new");
  };
  await f.scan("skipped");
  assert.equal(f.job().invalid, true);
  await f.boot();
  assert.deepEqual(f.ops(), []);
  assert.equal(f.calls.length, 2);
});

test("T8 父目录、重叠和重复登记均不读正文，解除歧义才补，已绑定不迁移", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const reads = f.reads;
  await f.project("parent", [f.parent]);
  await f.project();
  await f.project("duplicate");
  await f.project("parent", [f.other]);
  await f.boot();
  assert.equal(f.reads, reads);
  assert.equal(f.ops().length, 0);
  await f.project("duplicate", [f.other]);
  assert.equal(f.items().length, 1);
  await f.project("p", [f.parent]);
  assert.equal(f.items().length, 0, "同一项目改为父目录也应立即失效");
  await f.project("p", [f.other]);
  await f.project("new");
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.items("new"), []);
  assert.equal(f.ops().length, 1);
  assert.equal(f.calls.length, 2);
});

test("T8 路径同名但身份已变时不命中", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const reads = f.reads;
  await rename(f.cwd, f.cwd + "-old");
  await mkdir(f.cwd);
  await f.project();
  assert.equal(f.reads, reads);
  assert.deepEqual(f.ops(), []);
  assert.equal(f.calls.length, 2);
});

test("T8 登记前重启、登记后尚未执行即重启，以及撤销后重启", async (t) => {
  const f = await fixture(t);
  await f.scan();
  await f.boot();
  assert.deepEqual(f.ops(), []);
  f.service.suspend("test");
  await f.project();
  assert.deepEqual(f.ops(), []);
  await f.boot();
  assert.equal(f.items().length, 1);
  await f.revoke();
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.equal(f.calls.length, 2);
});

for (const stage of [
  "prepared",
  "intent",
  "temporary",
  "replaced",
  "confirmed",
]) {
  test(
    "T8 本地写入中断重启只核验原操作，不进入在线任务 " + stage,
    async (t) => {
      const f = await fixture(t);
      await f.scan();
      let interrupted = 0;
      const crash = () => {
        interrupted++;
        throw Error("synthetic interruption");
      };
      if (stage === "prepared") f.store.commit = crash;
      else
        f.checkpoint = (name) => {
          if (name === stage) crash();
        };
      await f.project();
      assert.equal(interrupted, 1);
      const j = f.job();
      const opId = j.results[0].association.opId;
      assert.ok(opId);
      assert.equal(j.state, "done");
      assert.equal(j.opId, null);
      assert.ok(j.results[0].caseOnly);
      f.checkpoint = null;
      await f.boot();
      assert.equal(f.items().length, 1, JSON.stringify(f.store.status));
      assert.equal(f.job().results[0].opId, opId);
      assert.equal(f.ops()[0].opId, opId);
      await f.boot();
      assert.equal(f.ops().length, 1);
      assert.equal(f.ops()[0].version, 1);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    },
  );
}

for (const reason of [
  "expired",
  "revoked",
  "unknown",
  "proof",
  "author",
  "body",
  "version",
]) {
  test("T8 失效、未决或被修改的依据不再写入 " + reason, async (t) => {
    const f = await fixture(t);
    await f.scan();
    const j = f.job();
    switch (reason) {
      case "expired":
        f.clock += 86400000;
        break;
      case "revoked":
        await f.revoke();
        break;
      case "unknown":
        await f.blockDelivery();
        break;
      case "proof":
        await f.ctx.save(
          "episodeJob:" + j.jobId,
          {
            ...j,
            candidates: [{ ...j.candidates[0], action: [0, 3] }],
          },
          j.rev,
        );
        break;
      case "author":
        f.origin = "unverified";
        break;
      case "body":
        f.texts = [rule.replace("简体中文", "英文")];
        break;
      case "version":
        await f.ctx.save(
          "episodeJob:" + j.jobId,
          { ...j, sourceRev: "v2" },
          j.rev,
        );
        break;
    }
    const before = f.reads;
    await f.boot();
    await f.project();
    await f.boot();
    if (!["body", "author"].includes(reason)) assert.equal(f.reads, before);
    assert.deepEqual(f.ops(), []);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  });
}

test("T8 复读中撤销，迟到的目录核验没有写入资格", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const reading = Promise.withResolvers(),
    resume = Promise.withResolvers();
  f.onRead = () => {
    reading.resolve();
    return resume.promise;
  };
  await f.saveProject();
  await reading.promise;
  try {
    await f.revoke();
  } finally {
    resume.resolve();
  }
  await f.service.idle();
  assert.deepEqual(f.ops(), []);
  await f.boot();
  assert.deepEqual(f.job().results, []);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T8 提交前改绑和送达不明均拦截，不能把已登记的本地意图挪给新项目", async (t) => {
  const f = await fixture(t);
  await f.scan();
  let blocked = false;
  const canSend = f.service.deliveryBlocked;
  f.service.deliveryBlocked = (ref) => blocked || canSend(ref);
  const commit = f.store.commit;
  f.store.commit = async (input, verify) => {
    blocked = true;
    return commit(input, verify);
  };
  await f.project();
  assert.ok(f.job().results[0].association.opId);
  assert.equal(f.ops().length, 0);
  blocked = false;
  await f.project("p", [f.other]);
  await f.project("new");
  await f.boot();
  assert.deepEqual(f.ops(), []);
  assert.equal(f.calls.length, 2);
});

test("T8 原批已撤销，重启不能从本地准备记录复活", async (t) => {
  const f = await fixture(t);
  await f.scan();
  f.store.commit = async () => {
    throw Error("synthetic storage failure");
  };
  await f.project();
  assert.ok(f.job().results[0].association.opId);
  await f.revoke();
  await f.boot();
  assert.deepEqual(f.ops(), []);
  assert.deepEqual(f.job().results, []);
  assert.equal(f.calls.length, 2);
});

const ownerRule = {
  itemId: "manual",
  kind: "standard",
  topic: "回复语言",
  scope: "project/p",
  trigger: "内部文档使用哪种语言？",
  action: "英文",
  maturity: "active",
  conditions: { object: "document", audience: "internal", workType: "writing" },
};

// Select one complete numbered event, exactly as it appeared in the scan.
function selectProjectItem(f, index, basis = "projectRule") {
  f.ctx.analyzeLearning.numbered = true;
  f.extract = (events) => {
    const { ref, units } = events[index];
    const keys = Object.keys(units);
    return {
      coverage: events.map((e) => e.ref),
      unreadableRefs: [],
      candidates: [
        {
          answerRef: ref,
          first: keys[0],
          last: keys.at(-1),
          kind: basis,
          scope: "project",
          duration: "long",
          stance: "affirm",
          ...((!f.originalVersion ||
            withHorizon.includes(f.originalVersion)) && {
            recommendationSeen: false,
          }),
        },
      ],
    };
  };
  f.verdict = { basis };
}

const retention = "检索日志的保存期限为 3 年。";
test("T18c 3.3.5 已确认的逐项参考按原 create 回执只读重建，不补证、不续写", async (t) => {
  const f = await fixture(t, [retention], version335);
  selectProjectItem(f, 0);
  f.verdict.operation = "create";
  await f.scan();
  // The retired writer had no usage flag on either its operation or its
  // input. Build that exact fixture before exercising the real reader.
  let legacyInput;
  const commit = f.store.commit;
  f.store.commit = (input, verify) => {
    const { referenceOnly, ...prior } = input;
    assert.equal(referenceOnly, true);
    legacyInput = prior;
    return commit(input, verify);
  };
  await f.project();
  const [today] = f.items();
  const { referenceOnly, ...item } = today;
  assert.equal(referenceOnly, true);
  assert.equal(item.trigger, retention);
  const [{ referenceOnly: flag, ...legacyOp }] = f.ops();
  assert.equal(flag, true);
  await f.ctx.save(
    "cognitive:op:" + hash(legacyOp.opId),
    { ...legacyOp, inputDigest: fingerprint(legacyInput) },
    legacyOp.rev,
  );
  const seq = f.ctx.db.records.get("cognitive:op:" + hash(legacyOp.opId)).seq;
  const items = [{ ...item, seq }];
  const ops = f.ops();
  await persistPrevious(f);
  const old = f.job();
  assert.equal(old.candidates[0].perItem, true);
  const { review } = old.results[0].association;
  assert.equal(review.operation, "create");
  assert.equal(review.horizon, "ongoing");
  assert.equal(Object.hasOwn(review, "witness"), false);
  await f.boot();
  await f.project();
  assert.deepEqual(f.items(), items);
  assert.deepEqual(f.job(), old);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

for (const [basis, subject, predicate] of [
  ["projectFact", "园区报修台", "覆盖三栋楼"],
  ["projectRule", "报修单", "依楼栋归类"],
])
  test("T18c 补证仅保留本机核验结果，登记后只新增一次 " + basis, async (t) => {
    const quote = subject + predicate + "。";
    const f = await fixture(t, [quote]);
    selectProjectItem(f, 0, basis);
    f.verdict = { basis, subject, predicate };
    await f.scan();
    const j = f.job();
    const a = j.results[0].association;
    assert.equal(a?.review.witness, true);
    assert.equal(
      a.proof,
      signedProof(j, f.ctx.db.get("episodeBatch:" + j.batchId), a),
    );
    assert.ok(!JSON.stringify(j).includes(subject));
    assert.ok(!JSON.stringify(j).includes(predicate));
    await f.boot();
    await f.project();
    await f.boot();
    await f.project();
    const [item] = f.items();
    assert.equal(basis === "projectFact" ? item.body : item.trigger, quote);
    assert.equal(f.ops().length, 1);
    assert.equal(f.ops()[0].relation, "create");
    if (basis === "projectRule") assert.equal(f.ops()[0].referenceOnly, true);
    assert.equal(f.job().results[0].association.proof, a.proof);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  });

test("T17 新参考只在空闲项目目标新增一次，登记前后沿用同一原话", async (t) => {
  for (const registered of [false, true]) {
    const f = await fixture(t, [retention]);
    selectProjectItem(f, 0);
    if (registered) await f.project();
    await f.scan();
    assert.equal(f.job().candidates[0].perItem, true);
    if (!registered) {
      assert.equal(f.job().results[0].reason, "awaitingProject");
      assert.deepEqual(f.ops(), []);
      await f.project();
    }
    await f.boot();
    await f.project();
    const [item] = f.items();
    assert.equal(item.trigger, retention);
    assert.equal(item.action, retention);
    assert.equal(item.conditions.workType, "unknown");
    assert.equal(item.conditions.audience, "unknown");
    assert.equal(f.ops().length, 1);
    const [op] = f.ops();
    assert.equal(op.relation, "create");
    assert.equal(op.baseVersion, 0);
    assert.equal(op.version, 1);
    assert.deepEqual(op.counterRefs, []);
    assert.deepEqual(op.caseIds, [f.job().results[0].caseId]);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});

test("T17 同一目录的新待关联参考不能修改已确认的 3.3.3 同主题版本", async (t) => {
  const previous = "检索列表默认按创建日期排序。";
  const f = await fixture(t, [previous, retention], version333);
  selectProjectItem(f, 0);
  await f.scan();
  await f.project();
  await persistPrevious(f);
  await f.boot();
  const old = f.job();
  const ops = f.ops();
  const path = join(f.dir, ops[0].path);
  const bytes = await readFile(path);
  assert.equal(f.items()[0].trigger, previous);

  // A separate, explicitly requested scan proposes a different rule for
  // the same topic while the original directory is unregistered.
  await f.project("p", [f.other]);
  f.originalVersion = undefined;
  selectProjectItem(f, 1);
  await f.scan();
  assert.equal(f.job().results[0].reason, "awaitingProject");
  await f.project();
  await f.boot();
  assert.equal(f.job().results[0].reason, "awaitingProject");
  assert.equal(f.job().results[0].association.opId, undefined);
  assert.deepEqual(
    f.items().map((x) => x.trigger),
    [previous],
  );
  assert.deepEqual(f.ctx.db.get("episodeJob:" + old.jobId), old);
  assert.deepEqual(f.ops(), ops);
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(f.calls, ["extract", "verify", "extract", "verify"]);
});

test("T8 未经确认的手写原稿也不追加", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const path = join(f.dir, topicPath(ownerRule));
  await mkdir(dirname(path), { recursive: true });
  const markdown = renderItem({
    ...ownerRule,
    version: 1,
    enabled: true,
    validFrom: at,
  });
  await writeFile(path, markdown);
  await f.project();
  await f.boot();
  assert.equal(await readFile(path, "utf8"), markdown);
  assert.deepEqual(f.ops(), []);
  assert.equal(f.calls.length, 2);
});

test("T8 绑定后原目录被同名替换，未重启也不能继续引用", async (t) => {
  const f = await fixture(t);
  await f.scan();
  await f.project();
  assert.equal(f.items().length, 1);
  await rename(f.cwd, f.cwd + "-old");
  await mkdir(f.cwd);
  assert.equal(f.items().length, 0);
  await f.boot();
  assert.equal(f.items().length, 0);
  assert.equal(f.calls.length, 2);
});
for (const stage of ["prior", "edited", "interleaved"]) {
  test("T8 已有同主题或人工并发修改不追加、不覆盖 " + stage, async (t) => {
    const f = await fixture(t);
    await f.scan();
    const commit = f.store.commit;
    const manual = () =>
      commit({ item: ownerRule, baseVersion: 0, relation: "owner" });
    let path, text;
    if (stage === "interleaved") {
      f.store.commit = async (...args) => {
        await manual();
        return commit(...args);
      };
    } else {
      const row = await manual();
      path = join(f.dir, row.path);
      text = await readFile(path, "utf8");
      if (stage === "edited") {
        text = text.replace("英文", "繁体中文");
        await writeFile(path, text);
      }
    }
    await f.project();
    await f.boot();
    assert.equal(f.ops().length, 1);
    assert.equal(f.ops()[0].itemId, ownerRule.itemId);
    assert.equal(f.ops()[0].version, 1);
    assert.equal(f.job().results[0].reason, "awaitingProject");
    if (path) assert.equal(await readFile(path, "utf8"), text);
    assert.equal(f.calls.length, 2);
  });
}

test("T8 同一依据重复出现只记一条，互相冲突的候选都不生效", async (t) => {
  const same = await fixture(t, [rule, rule]);
  await same.scan();
  await same.project();
  assert.equal(same.items().length, 1);
  assert.equal(same.ops().length, 1);
  assert.equal(same.ops()[0].version, 1);
  assert.equal(same.ops()[0].caseIds.length, 1);
  const conflict = await fixture(t, [rule, rule.replace("简体中文", "英文")]);
  await conflict.scan();
  await conflict.project();
  assert.deepEqual(conflict.items(), []);
  assert.deepEqual(conflict.ops(), []);
  assert.equal(conflict.calls.length, 3);
});

test("T8 同一条回答的两项候选独立结算，错误引文只影响自身", async (t) => {
  const f = await fixture(t, [fact + product]);
  f.quotes = [fact, "没有这句话。", product];
  await f.scan();
  const j = f.job();
  assert.deepEqual(j.unverified, [0]);
  assert.equal(j.results.length, 2);
  assert.equal(j.results[0].caseId, j.results[1].caseId);
  assert.ok(j.results.every((r) => r.reason === "awaitingProject"));
  await f.project();
  await f.boot();
  await f.project();
  assert.equal(f.items().length, 2);
  assert.equal(new Set(f.ops().map((o) => o.opId)).size, 2);
  for (const item of f.items()) {
    const cases = await f.ctx.readItemCases(f.store.detail(item.itemId));
    assert.equal(cases[0].quote, item.kind === "standard" ? product : fact);
  }
  const counts = f.service.snapshot().learningBatches[0].learningBreakdown;
  assert.deepEqual([counts.active, counts.unverified], [2, 1]);
  assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
});

test("T8 同批不同目录，同主题互不干扰，保存仅复读命中页", async (t) => {
  const f = await fixture(t);
  f.second = [rule.replace("简体中文", "英文")];
  await f.scan();
  const pages = new Set();
  f.onRead = (id) => pages.add(id);
  await f.project();
  assert.deepEqual([...pages], ["session"]);
  assert.equal(f.items()[0].trigger, rule);
  pages.clear();
  await f.project("different", [f.other]);
  assert.deepEqual([...pages], ["second"]);
  assert.equal(f.items("different")[0].trigger, f.second[0]);
  await f.boot();
  assert.equal(f.ops().length, 2);
  assert.equal(f.calls.length, 4);
});

test("T8 文件替换前收到并发撤回，未确认意图不能在重启后写入", async (t) => {
  const f = await fixture(t);
  await f.scan();
  const writing = Promise.withResolvers(),
    resume = Promise.withResolvers();
  f.checkpoint = (name) => {
    if (name !== "temporary") return;
    writing.resolve();
    return resume.promise;
  };
  await f.saveProject();
  await writing.promise;
  const undo = f.revoke();
  try {
    const state = () => f.ctx.db.get("episodeBatch:" + f.batchId).state;
    for (let i = 0; i < 100 && state() === "running"; i++) await delay(5);
    assert.equal(state(), "revoking");
  } finally {
    resume.resolve();
  }
  await undo;
  await f.service.idle();
  await f.boot();
  assert.equal(f.ops().filter((op) => op.state === "confirmed").length, 0);
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.job().results, []);
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T8 即将替换文件时项目目录移交，原意图失效且不转给新项目", async (t) => {
  const f = await fixture(t);
  await f.scan();
  let moved = false;
  f.checkpoint = async (name) => {
    if (name !== "temporary" || moved) return;
    moved = true;
    await f.saveProject("p", [f.other]);
    await f.saveProject("new");
  };
  await f.project();
  assert.equal(moved, true);
  assert.equal(f.ops()[0]?.state, "intent");
  assert.equal(f.job().results[0].association.projectId, "p");
  await f.boot();
  assert.deepEqual(f.items(), []);
  assert.deepEqual(f.items("new"), []);
  assert.ok(f.ops().every((o) => o.state !== "confirmed"));
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

test("T8 撤回同一条目的后续贡献不把原关联送回在线复核", async (t) => {
  const f = await fixture(t);
  await f.scan();
  await f.project();
  const [item] = f.items();
  const batchId = "later";
  f.ctx.rereadLearning = async () => [];
  await f.service.enqueue({
    batchId,
    grant: { grantRev: 1, readRange: [batchId] },
    jobs: [
      {
        sourceRef: batchId,
        sourceRev: "v",
        sessionId: batchId,
        accountRef: "test",
        range: [0, 1],
      },
    ],
  });
  await f.service.idle();
  const later = f.ctx.db.all("episodeJob:").find((j) => j.batchId === batchId);
  await f.store.commit(
    {
      item: { ...item, caseIds: [later.jobId], cases: later.jobId },
      baseVersion: 1,
      batchId,
      grantRev: 1,
      relation: "support",
      sources: [{ sourceRef: batchId, sourceRev: "v" }],
      evidenceRefs: [later.jobId],
    },
    () => true,
  );
  await f.service.control({ action: "revoke", batchId, confirm: true });
  await f.service.idle();
  await f.boot();
  assert.deepEqual(f.calls, ["extract", "verify"]);
  assert.equal(f.job().results[0].opId, item.opId);
});

test("T11 补关联只把获准的已确认条目提供给后续工作，重启后依据仍可查", async (t) => {
  const f = await fixture(t, [product, fact]);
  await f.scan();
  await f.project();
  assert.equal(f.items().length, 2);
  const batchId = "later-work";
  const messages = [];
  f.onReview = (data) => {
    messages.push(data);
    f.verdict = { support: ["c", ...data.old.map((o) => o.ref)] };
  };
  f.ctx.rereadLearning = f.rereadLearning = async () => [
    {
      text: product,
      actor: "user",
      origin: "owner",
      eventId: "second-claim",
      at: f.clock - 1,
    },
  ];
  await f.service.enqueue({
    batchId,
    processorPlan: { ...plan, allowPrevious: true },
    grant: {
      grantRev: 1,
      readRange: [batchId],
      processors: ["extract", "verify"].map((purpose) => ({
        agent: plan.agent,
        accountRef: plan.accountRef,
        purpose,
        expiry: f.clock + 5000,
        allowedRefs: [batchId],
      })),
    },
    jobs: [
      {
        sourceRef: batchId,
        sourceRev: "v",
        sessionId: batchId,
        accountRef: "test",
        range: [0, 1],
        projectId: "p",
        workId: batchId,
      },
    ],
  });
  await f.service.idle();
  const state = await f.service.control({ action: "status", batchId });
  assert.equal(
    state.state,
    "done",
    JSON.stringify([state.reasonCode, f.calls]),
  );
  assert.equal(messages.length, 1);
  assert.deepEqual(
    messages[0].old.map((x) => [x.scope, x.quote]),
    [["project", product]],
  );
  for (const n of [0, 1]) {
    if (n) await f.boot();
    const item = f.items().find((x) => x.kind === "standard");
    assert.ok(item);
    assert.equal(item.evidenceRefs.length, 2);
    const cases = await f.ctx.readItemCases(f.store.detail(item.itemId));
    assert.equal(cases.length, 2);
  }
});

function selectAllReferences(f) {
  selectProjectItem(f, 0);
  const orig = f.extract;
  f.extract = (events) => {
    const first = orig(events);
    return {
      ...first,
      candidates: events.map((e) => {
        const keys = Object.keys(e.units);
        return {
          ...first.candidates[0],
          answerRef: e.ref,
          first: keys[0],
          last: keys.at(-1),
        };
      }),
    };
  };
}

for (const confirmed of [false, true])
  test(
    "T18c 同页逐项重读，补证标记不能删去或挪给旧入口 " +
      (confirmed ? "已确认" : "待登记"),
    async (t) => {
      const f = await fixture(t, [
        "报修单依楼栋归类。",
        retention,
        invoiceRule,
      ]);
      selectAllReferences(f);
      f.verdict.subject = "报修单";
      f.verdict.predicate = "依楼栋归类";
      await f.scan();
      if (confirmed) await f.project();
      const j = structuredClone(f.job());
      const b = f.ctx.db.get("episodeBatch:" + j.batchId);
      const [first, second] = j.results.map((r) => r.association);
      assert.equal(first.review.witness, true);
      assert.equal(Object.hasOwn(second.review, "witness"), false);
      assert.equal(f.ops().length, confirmed ? 3 : 0);
      delete first.review.witness;
      second.review.witness = true;
      for (const a of [first, second]) a.proof = signedProof(j, b, a);
      await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
      await f.boot();
      await f.project();
      await f.boot();
      assert.deepEqual(
        f.items().map((x) => x.trigger),
        [invoiceRule],
      );
      assert.equal(f.ops().length, confirmed ? 3 : 1);
      for (const op of f.ops())
        assert.equal(
          f.ctx.cognitiveSourceActive(op),
          op.opId === f.job().results[2].opId,
        );
      assert.deepEqual(f.calls, ["extract", "verify", "verify", "verify"]);
    },
  );

test("T17 未登记时同时收到同种记录的不同期限，登记不能按遍历顺序定夺", async (t) => {
  const texts = ["巡检记录的保存期限为3年。", "巡检记录保留期限为5年。"];
  const f = await fixture(t, texts);
  selectAllReferences(f);
  await f.scan();
  assert.deepEqual(
    f.job().results.map((r) => r.reason),
    ["awaitingProject", "awaitingProject"],
  );
  await f.project();
  await f.boot();
  await f.project();
  assert.equal(f.items().length, 0);
  assert.equal(f.ops().length, 0);
  assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
});
test("T17 已登记的期限版本不因空格、单位或后来的冲突而变化", async (t) => {
  const texts = [
    "检索日志的保存期限为3年。",
    "检索日志的保存期限为3 年。",
    "检索日志的保存期限为5 年。",
  ];
  const f = await fixture(t, texts);
  await f.project();
  selectAllReferences(f);
  await f.scan();
  const ops = f.ops();
  const [item] = f.items();
  assert.equal(ops.length, 1);
  assert.equal(item.version, 1);
  for (const i of [1, 2]) {
    assert.equal(f.job().results[i].caseOnly, true);
    assert.equal(f.job().results[i].reason, "targetExists");
  }
  await f.boot();
  assert.deepEqual(f.ops(), ops);
  assert.equal(f.items()[0].trigger, texts[0]);
  assert.equal(f.items()[0].maturity, "active");
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

for (const [basis, subject, predicate] of [
  ["projectRule", "报修单", "依楼栋归类"],
  ["projectFact", "园区报修台", "覆盖三栋楼"],
]) {
  test(
    "T20c 3.3.6 和 3.3.7 已确认的补证保留原摘要、项目与用途 " + basis,
    async (t) => {
      const quote = subject + predicate + "。";
      const f = await fixture(t, [quote], version336);
      selectProjectItem(f, 0, basis);
      f.verdict = { basis, subject, predicate };
      await f.scan();
      await f.project();
      const items = f.items(),
        ops = f.ops();
      assert.equal(items.length, 1);
      assert.equal(ops.length, 1);
      assert.equal(ops[0].referenceOnly === true, basis === "projectRule");
      await persistPrevious(f);
      const prior = f.job();
      assert.equal(prior.results[0].association.review.witness, true);
      for (let count = 0; count < 2; count++) {
        await f.boot();
        await f.project();
        assert.deepEqual(f.job(), prior);
        assert.deepEqual(f.ops(), ops);
        assert.deepEqual(f.items(), items);
        assert.ok(f.ctx.cognitiveSourceActive(ops[0]));
      }
      await f.revoke();
      await f.boot();
      assert.deepEqual(f.items(), []);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    },
  );
}
// Use the host's numbered transport and real journal. The second line has
// the same bytes in both cases, but CRLF requires an additional witness.
async function numberedReceipt(t, eol) {
  const f = await fixture(
    t,
    ["1. " + fact + eol + "2. " + invoiceRule],
    version338,
  );
  selectProjectItem(f, 0);
  const select = f.extract;
  f.extract = (events) => {
    const page = select(events);
    const [both] = page.candidates;
    page.candidates = [{ ...both, first: both.last }];
    if (eol === "\n")
      page.candidates.unshift({
        ...both,
        kind: "projectFact",
        last: both.first,
      });
    return page;
  };
  f.onReview = ({ candidate }) => {
    f.verdict = {
      operation: "create",
      basis: kind(candidate.quote),
      ...(eol === "\r\n" && {
        subject: "发票列表",
        predicate: "默认按创建日期排序",
      }),
    };
  };
  await f.scan();
  await f.project();
  return f;
}

for (const [name, eol] of [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])
  test(
    "T22 3.3.8 编号关联两次重启保留原文位置、用途和原回执 " + name,
    async (t) => {
      const f = await numberedReceipt(t, eol);
      const items = f.items();
      const ops = f.ops();
      await persistPrevious(f);
      const j = f.job();
      const witnessed = eol === "\r\n";
      assert.equal(items.length, witnessed ? 1 : 2);
      assert.deepEqual(f.calls, ["extract", ...items.map(() => "verify")]);
      assert.equal(j.extractorVersion, version338);
      assert.ok(j.candidates.every((c) => c.perItem === true));
      assert.deepEqual(
        j.candidates.map((c) => c.projectBasis),
        witnessed ? ["projectRule"] : ["projectFact", "projectRule"],
      );
      const start = Buffer.byteLength("1. " + fact + eol + "2. ");
      assert.deepEqual(j.candidates.at(-1).quote, [
        start,
        start + Buffer.byteLength(invoiceRule),
      ]);
      const { events } = await f.page(j);
      for (const { association: a } of j.results) {
        const x = materialize(
          { ...j, projectId: a.projectId },
          j.candidates[a.index],
          events,
        );
        assert.equal(x.projectReviewOnly, true);
        assert.equal(x.requireWitness, witnessed ? true : undefined);
        assert.equal(a.review.witness, x.requireWitness);
      }
      const files = await Promise.all(
        ops.map((op) => readFile(join(f.dir, op.path))),
      );
      f.calls.length = 0;
      for (let i = 0; i < 2; i++) {
        await f.boot();
        assert.deepEqual(f.items(), items);
        await f.project();
        assert.deepEqual(f.items(), items);
        assert.deepEqual(f.job(), j);
        assert.deepEqual(f.ops(), ops);
        for (const [index, op] of ops.entries()) {
          assert.ok(f.ctx.cognitiveSourceActive(op));
          assert.equal(
            op.referenceOnly,
            op.kind === "standard" ? true : undefined,
          );
          assert.deepEqual(await readFile(join(f.dir, op.path)), files[index]);
          const [evidence] = await f.ctx.readItemCases(
            f.store.detail(op.itemId),
          );
          assert.equal(
            evidence.quote,
            op.kind === "standard" ? "2. " + invoiceRule : "1. " + fact,
          );
        }
        assert.deepEqual(f.calls, []);
      }
      await f.revoke();
      await f.boot();
      assert.deepEqual(f.items(), []);
      assert.deepEqual(f.calls, []);
    },
  );

test("T22 3.3.8 回执不能补造或删去补证，操作也不能去掉仅供参考", async (t) => {
  for (const change of ["add", "remove", "usage"]) {
    const f = await numberedReceipt(t, change === "add" ? "\n" : "\r\n");
    await persistPrevious(f);
    const j = structuredClone(f.job());
    const b = f.ctx.db.get("episodeBatch:" + f.batchId);
    if (change === "usage") {
      const [{ referenceOnly, ...op }] = f.ops();
      assert.equal(referenceOnly, true);
      await f.ctx.save("cognitive:op:" + hash(op.opId), op, op.rev);
    } else {
      const a = j.results[0].association;
      if (change === "add") a.review.witness = true;
      else delete a.review.witness;
      a.proof = signedProof(j, b, a);
      await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
    }
    const ops = f.ops();
    f.calls.length = 0;
    for (let i = 0; i < 2; i++) {
      await f.boot();
      assert.deepEqual(
        f.items().map((x) => x.trigger),
        change === "add" ? [invoiceRule] : [],
      );
      assert.deepEqual(f.ops(), ops);
      assert.deepEqual(f.calls, []);
    }
  }
});

test("T22 回执、任务、批次和扫描范围的版本须一致，混版不回读", async (t) => {
  for (const target of ["extract", "job", "signature", "batch", "range"]) {
    const f = await fixture(t, [fact], version338);
    await f.scan();
    await f.project();
    await persistPrevious(f);
    const j = f.job();
    const key =
      target === "range"
        ? "rangeBatch:" + j.batchId
        : target === "batch"
          ? "episodeBatch:" + j.batchId
          : "episodeJob:" + j.jobId;
    const row = structuredClone(f.ctx.db.get(key));
    if (target === "extract") row.audits[0].promptVersion = promptVersion;
    if (target === "job") row.contractVersion = promptVersion;
    if (target === "signature")
      row.signature = fingerprint(
        row.sourceRef,
        row.sourceRev,
        { end: row.range.end, cursor: row.range.cursor },
        promptVersion,
      );
    if (target === "batch") row.processorPlan.contractVersion = promptVersion;
    if (target === "range") row.processorPlan.promptVersion = promptVersion;
    await f.ctx.save(key, row, row.rev);
    const reads = f.reads;
    const ops = f.ops();
    await f.boot();
    await f.project();
    await f.boot();
    assert.equal(f.reads, reads, target);
    assert.deepEqual(f.items(), []);
    assert.deepEqual(f.ops(), ops);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});

test("T22 原始位置和证明都匹配的旧回执仍服从当前隐私检查", async (t) => {
  const f = await fixture(t, [fact, "已完成。"], version338);
  selectProjectItem(f, 0, "projectFact");
  await f.scan();
  await f.project();
  const items = f.items();
  assert.equal(items.length, 1);
  await persistPrevious(f);
  const ops = f.ops();
  const b = f.ctx.db.get("episodeBatch:" + f.batchId);
  // Seed the old scanner's original owner context, including both matching
  // locators and anchors, so a changed-source rejection cannot pass this test.
  for (const [suffix, other, allowed] of [
    ["外面下雨。", "已完成。", true],
    ["不用把这段写进个人档案。", "已完成。", false],
    ["外面下雨。", "收件人：仓库管理员。", false],
  ]) {
    f.texts = [fact + suffix, other];
    const j = structuredClone(f.job());
    const { events } = await f.page(j);
    j.locators = events.map((e) => e.locator);
    j.anchors = events.map(anchorEvent);
    j.eventDigest = fingerprint(j.anchors);
    const a = j.results[0].association;
    a.proof = signedProof(j, b, a);
    const saved = await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
    for (let i = 0; i < 2; i++) {
      const reads = f.reads;
      await f.boot();
      assert.ok(f.reads > reads);
      assert.equal(f.items().length, allowed ? 1 : 0);
      if (allowed) assert.deepEqual(f.items(), items);
      assert.deepEqual(f.job(), saved);
      assert.deepEqual(f.ops(), ops);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    }
  }
});

test("T20b 纯操作与未决定的疑问没有复核调用，条目不可生效", async (t) => {
  for (const [i, s] of [
    "清空构建目录",
    "座位图沿舞台方向排列？",
    "要不要沿舞台方向排列",
  ].entries()) {
    const f = await fixture(t, [s]);
    selectProjectItem(f, 0);
    f.verdict = {
      basis: "projectRule",
      subject: s.slice(0, 2),
      predicate: s.slice(2),
    };
    await f.scan();
    await f.project();
    if (i === 0) assert.equal(f.job().candidates.length, 0);
    assert.deepEqual(f.calls, ["extract"]);
    assert.deepEqual(f.items(), []);
  }
});

// Both the directly assigned project and a later directory association
// must survive upgrade without inheriting an omitted condition.
for (const linked of [false, true])
  test(
    "T23 同页两项旧标准只停用截断的一项，保留独立项和原件 " +
      (linked ? "登记目录" : "已登记"),
    async (t) => {
      const other = "车辆列表默认按返场时间排序。";
      const f = await fixture(t, ["夜班，" + other, invoiceRule], version339);
      if (!linked) await f.project();
      selectAllReferences(f);
      const all = f.extract;
      f.extract = (events) => {
        const page = all(events);
        const [first] = page.candidates;
        first.first = first.last;
        return page;
      };
      f.verdict = { operation: "create", basis: "projectRule" };
      await f.scan();
      if (linked) await f.project();
      const old = f.items();
      assert.equal(old.length, 2, JSON.stringify(f.job().results));
      const clipped = old.find((s) => s.trigger === other);
      const kept = old.find((s) => s.trigger === invoiceRule);
      assert.equal(clipped.conditions.audience, "any");
      assert.ok(kept);
      const original = f.store.detail(clipped.itemId);
      const disk = await readFile(join(f.dir, original.path));
      const ops = f.ops(),
        calls = f.calls.slice();
      await persistPrevious(f);
      for (let i = 0; i < 2; i++) {
        await f.boot();
        assert.deepEqual(f.calls, calls);
        assert.deepEqual(f.ops(), ops);
        const held = f.store.detail(clipped.itemId);
        assert.match(held.problem, /适用条件/u);
        assert.equal(held.text, original.text);
        assert.deepEqual(await readFile(join(f.dir, original.path)), disk);
        assert.deepEqual(
          f.items().map((x) => x.itemId),
          [kept.itemId],
        );
        assert.equal(
          f.store.policyCandidates({ projectId: "p", query: "发票列表" })
            .complete,
          true,
        );
        const grant = {
          agent: "Codex",
          accountRef: "synthetic",
          sessionId: "later",
          projectId: "p",
          purpose: "judge",
          expiry: f.clock + 500,
        };
        await assert.rejects(
          f.store.grant({ ...grant, allowedRefs: [clipped] }),
          /授权版本/u,
        );
        await f.store.grant({ ...grant, allowedRefs: [kept] });
      }
      const revised = "车辆列表默认按登记号排序。";
      await f.store.commit({
        item: {
          ...clipped,
          origin: "owner",
          trigger: revised,
          action: "按登记号排序",
        },
        baseVersion: clipped.version,
        relation: "owner",
      });
      await f.boot();
      assert.equal(
        f.items().find((x) => x.itemId === clipped.itemId)?.trigger,
        revised,
      );
      assert.equal(f.items().length, 2);
    },
  );

for (const linked of [true, false])
  for (const same of [true, false])
    test(
      "T23 旧授权不能绕过倒序例外，不牵连独立的发票列表 " +
        (linked ? "关联" : "直写") +
        (same ? "同一对象" : "两个对象"),
      async (t) => {
        const rule = "车辆列表默认按返场时间排序。";
        const f = await fixture(
          t,
          [rule + (same ? "白班按登记时间倒序。" : invoiceRule)],
          version339,
        );
        if (!linked) await f.project();
        selectProjectItem(f, 0);
        const select = f.extract;
        f.extract = (events) => {
          const page = select(events),
            [both] = page.candidates;
          page.candidates = [{ ...both, last: both.first }];
          if (!same) page.candidates.push({ ...both, first: both.last });
          return page;
        };
        f.verdict = { operation: "create", basis: "projectRule" };
        await f.scan();
        if (linked) await f.project();
        const initial = f.items();
        assert.equal(initial.length, same ? 1 : 2);
        const q = {
          projectId: "p",
          sessionId: "later",
          accountRef: "synthetic",
          agent: "Codex",
          object: "车辆列表",
          query: "白班车辆列表默认按什么排序",
          goal: "车辆列表",
          audience: "internal",
          workType: "writing",
        };
        const granted = { ...q, expiry: f.clock + 800, allowedRefs: initial };
        const decide = () => {
          const snapshot = f.store.policyCandidates(q);
          return f.store.evaluatePolicyForQuestion({
            ...q,
            revision: snapshot.revision,
            checks: initial.map(({ itemId, version, trigger }) => ({
              itemId,
              version,
              result: trigger === rule ? "apply" : "excluded",
            })),
          });
        };
        await f.store.grant(granted);
        assert.equal(decide().status, "apply");
        await persistPrevious(f);
        const calls = f.calls.slice();
        for (let i = 0; i < 2; i++) {
          await f.boot();
          assert.equal(f.items().length, same ? 0 : 2);
          assert.equal(decide().status === "apply", !same);
          if (same) await assert.rejects(f.store.grant(granted), /授权版本/u);
          else await f.store.grant(granted);
        }
        assert.deepEqual(f.calls, calls);
      },
    );

const additiveLog = "日志系统不只是记录操作，还得保存快照。";
const proof24 = {
  basis: "projectRule",
  subject: "日志系统",
  predicate: "不只是记录操作，还得保存快照",
};
for (const registered of [true, false])
  test(
    "T24c 追加要求只创建一条项目参考，重启与撤权 " +
      (registered ? "先登记" : "补登记"),
    async (t) => {
      const f = await fixture(t, [additiveLog]);
      if (registered) await f.project();
      selectProjectItem(f, 0);
      f.verdict = proof24;
      await f.scan();
      if (!registered) {
        assert.deepEqual(f.ops(), []);
        const [result] = f.job().results;
        assert.equal(result.reason, "awaitingProject");
        assert.equal(result.association.review.witness, true);
        await f.boot();
        await f.project();
      }
      const ops = f.ops();
      assert.equal(ops.length, 1);
      assert.equal(ops[0].relation, "create");
      assert.equal(ops[0].version, 1);
      assert.equal(ops[0].referenceOnly, true);
      assert.deepEqual(ops[0].counterRefs, []);
      for (let n = 0; n < 2; n++) {
        await f.boot();
        await f.project();
        assert.deepEqual(f.ops(), ops);
        const [entry] = f.items();
        assert.equal(entry.trigger, additiveLog);
        assert.equal(entry.action, additiveLog);
        assert.equal(entry.referenceOnly, true);
        assert.equal(entry.scope, "project/p");
        assert.deepEqual(f.items("q"), []);
        assert.equal(entry.caseIds.length, 1);
      }
      await f.revoke();
      await f.boot();
      assert.deepEqual(f.items(), []);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    },
  );
test("T24c 只证明第一项时，无论是否已登记项目都不留下可生效的回执", async (t) => {
  for (const registered of [true, false]) {
    const f = await fixture(t, [additiveLog]);
    if (registered) await f.project();
    selectProjectItem(f, 0);
    f.verdict = { ...proof24, predicate: "不只是记录操作" };
    await f.scan();
    assert.equal(f.job().results[0].association, undefined);
    assert.equal(f.job().results[0].reason, "witnessMismatch");
    await f.boot();
    await f.project();
    assert.deepEqual(f.ops(), []);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});
test("T24d 旧协议不能获得新的追加复核资格，3.3.10 的独立补证仍可只读复原", async (t) => {
  const f = await fixture(t, [additiveLog, "报修单依楼栋归类。"], version3310);
  selectAllReferences(f);
  f.verdict = {
    basis: "projectRule",
    subject: "报修单",
    predicate: "依楼栋归类",
  };
  await f.scan();
  await f.project();
  assert.equal(f.job().results[0].caseOnly, true);
  assert.equal(f.job().results[1].association.review.witness, true);
  await persistPrevious(f);
  const ops = f.ops(),
    prior = f.job();
  assert.equal(ops.length, 1);
  for (let n = 0; n < 2; n++) {
    await f.boot();
    await f.project();
    assert.deepEqual(f.job(), prior);
    assert.deepEqual(f.ops(), ops);
    const [kept] = f.items();
    assert.equal(kept.trigger, "报修单依楼栋归类。");
    assert.equal(kept.referenceOnly, true);
  }
  assert.deepEqual(f.calls, ["extract", "verify"]);
});

const addedSubject = "不只是明细表，季度汇总表也需要显示净用量。";
const proof25 = {
  basis: "projectRule",
  subject: "季度汇总表",
  predicate: "也需要显示净用量",
};
for (const registered of [true, false]) {
  test(
    "T25c 对象后置复核必须使用指定说明，核实后只留一项项目参考 " +
      (registered ? "已登记" : "后登记"),
    async (t) => {
      const f = await fixture(t, [addedSubject]);
      if (registered) await f.project();
      selectProjectItem(f, 0);
      f.verdict = proof25;
      f.onReview = (data, header) => {
        assert.equal(header, additionalSubjectContract);
        assert.equal(
          data.candidate.reviewMode,
          registered ? "compare" : "semanticOnly",
        );
        assert.equal(data.candidate.quote, addedSubject);
        assert.equal(data.candidate.action, addedSubject);
        assert.equal(data.baseVersion, 0);
        assert.deepEqual(data.old, []);
      };
      await f.scan();
      if (!registered) {
        const [result] = f.job().results;
        assert.equal(result.reason, "awaitingProject");
        assert.equal(result.association.review.witness, true);
        assert(!Object.hasOwn(result.association.review, "subject"));
        assert(!Object.hasOwn(result.association.review, "predicate"));
        assert.deepEqual(f.ops(), []);
        await f.boot();
        await f.project();
      }
      const ops = f.ops();
      assert.equal(ops.length, 1);
      assert.equal(ops[0].referenceOnly, true);
      assert.equal(ops[0].relation, "create");
      assert.equal(ops[0].version, 1);
      for (let k = 0; k < 2; k++) {
        await f.boot();
        await f.project();
        assert.deepEqual(f.ops(), ops);
        assert.deepEqual(f.items("q"), []);
        const [item] = f.items();
        assert.equal(item.scope, "project/p");
        assert.equal(item.trigger, addedSubject);
        assert.equal(item.action, addedSubject);
        assert.equal(item.referenceOnly, true);
        assert.equal(item.caseIds.length, 1);
      }
      await f.revoke();
      await f.boot();
      assert.deepEqual(f.items(), []);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    },
  );
}
test("T25c 3.3.11 已确认整句按原用途只读复原，升级不补写未登记内容", async (t) => {
  for (const associated of [true, false]) {
    const f = await fixture(t, [addedSubject], version3311);
    selectProjectItem(f, 0);
    f.onReview = (_data, header) => assert.equal(header, verifyContract);
    f.verdict = proof25;
    await f.scan();
    const [result] = f.job().results;
    assert.equal(result.association.review.witness, true);
    if (associated) await f.project();
    await persistPrevious(f);
    const prior = f.job(),
      ops = f.ops();
    assert.equal(ops.length, +associated);
    for (let n = 0; n < 2; n++) {
      await f.boot();
      await f.project();
      assert.deepEqual(f.ops(), ops);
      assert.deepEqual(f.job(), prior);
      assert.equal(f.items().length, +associated);
      if (associated) {
        assert.equal(f.items()[0].referenceOnly, true);
        assert.equal(f.items()[0].trigger, addedSubject);
      }
    }
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});
test("T25c 不接受整段作对象或漏掉递进词，重启、登记均不能恢复", async (t) => {
  for (const falsified of [
    { subject: "不只是明细表，季度汇总表" },
    { predicate: "需要显示净用量" },
  ]) {
    const f = await fixture(t, [addedSubject]);
    selectProjectItem(f, 0);
    f.verdict = { ...proof25, ...falsified };
    await f.scan();
    assert.equal(f.job().results[0].reason, "witnessMismatch");
    assert(!f.job().results[0].association);
    await f.boot();
    await f.project();
    assert.deepEqual(f.items(), []);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});

test("T25c 已登记项目恢复原版本，拒绝批次、范围或提取复核审计混版", async (t) => {
  for (const change of [
    "intact",
    "extract",
    "verify",
    "range",
    "field",
    "signature",
  ]) {
    const f = await fixture(t, [addedSubject], version3311);
    await f.project();
    selectProjectItem(f, 0);
    f.verdict = proof25;
    await f.scan();
    await persistPrevious(f);
    const j = structuredClone(f.job());
    const [op] = f.ops();
    assert.equal(f.items().length, 1);
    assert.equal(op.state, "confirmed");
    if (change === "range") {
      const key = "rangeBatch:" + j.batchId;
      const b = structuredClone(f.ctx.db.get(key));
      b.processorPlan.contractVersion = promptVersion;
      await f.ctx.save(key, b, b.rev);
    } else if (change !== "intact") {
      if (change === "field") j.contractVersion = promptVersion;
      else if (change === "signature") j.signature = "z".repeat(64);
      else
        j.audits.find((a) => a.stage === change).promptVersion = promptVersion;
      await f.ctx.save("episodeJob:" + j.jobId, j, j.rev);
    }
    for (let n = 0; n < 2; n++) {
      await f.boot();
      assert.equal(f.items().length, +(change === "intact"), change);
      assert.equal(
        await f.ctx.verifyCognitiveContribution(op),
        change === "intact",
        change,
      );
      assert.equal(
        f.ctx.cognitiveSourceActive(op),
        change === "intact",
        change,
      );
    }
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});

const helpOffer = "有样张需要我复核的，可以直接让我核对。";
for (const linked of [true, false]) {
  const mode = linked ? "补登记" : "已登记";
  test("T26a 重复许可不进入持久复核，不关联、不投票 " + mode, async (t) => {
    const f = await fixture(t, [helpOffer, helpOffer, invoiceRule]);
    if (!linked) await f.project();
    selectAllReferences(f);
    f.verdict = { operation: "create", basis: "projectRule" };
    await f.scan();
    if (linked) await f.project();
    for (let i = 0; i < 2; i++) {
      if (i) await f.boot();
      const results = f.job().results;
      assert.equal(results.length, 3);
      assert.ok(
        results
          .slice(0, 2)
          .every(
            (r) =>
              r.caseOnly &&
              r.reason === "contextUnclear" &&
              !r.association &&
              !r.opId,
          ),
      );
      assert.deepEqual(
        f.items().map((x) => x.trigger),
        [invoiceRule],
      );
      assert.equal(f.ops().length, 1);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    }
    await f.revoke();
    await f.boot();
    assert.deepEqual(f.items(), []);
  });

  test(
    "T26b 邻句的看看不干扰独立的长期要求，收到的上下文仍完整 " + mode,
    async (t) => {
      const offer = "有样张需要我复核的，可以直接让我看看。";
      const duty = "以后交样都要标版号。";
      const f = await fixture(t, [offer + duty]);
      if (!linked) await f.project();
      selectProjectItem(f, 0);
      const all = f.extract;
      f.extract = (events) => {
        const packet = all(events),
          c = packet.candidates[0];
        const keys = Object.keys(events[0].units);
        const cut = keys.findIndex((key) =>
          events[0].units[key].includes("以后"),
        );
        assert.ok(cut > 0);
        packet.candidates = [
          { ...c, last: keys[cut - 1] },
          { ...c, first: keys[cut] },
        ];
        return packet;
      };
      f.verdict = { basis: "projectRule", operation: "create" };
      const reviewed = [];
      f.onReview = (data) => reviewed.push(data);
      await f.scan();
      assert.equal(reviewed.length, 1, JSON.stringify(f.job().results));
      assert.equal(reviewed[0].candidate.quote, duty);
      assert.ok(JSON.stringify(reviewed[0]).includes(offer));
      assert.equal(f.job().results[0].caseOnly, true);
      if (linked) await f.project();
      await f.boot();
      const [saved] = f.items();
      assert.equal(f.ops().length, 1, JSON.stringify(f.job().results));
      assert.equal(saved.trigger, duty);
      assert.equal(saved.referenceOnly, true);
      assert.deepEqual(f.calls, ["extract", "verify"]);
    },
  );

  test(
    "T26c 两次判别都同意的旧许可暂停使用，保留相邻标准和本人修改 " + mode,
    async (t) => {
      const f = await fixture(t, [helpOffer, invoiceRule], version3312);
      selectAllReferences(f);
      f.verdict = { operation: "create", basis: "projectRule" };
      if (!linked) await f.project();
      await f.scan();
      if (linked) await f.project();
      const both = f.items();
      assert.equal(both.length, 2, JSON.stringify(f.job().results));
      const held = both.find((x) => x.trigger === helpOffer),
        keep = both.find((x) => x.trigger === invoiceRule);
      const prior = f.store.detail(held.itemId),
        disk = await readFile(join(f.dir, prior.path)),
        ops = f.ops();
      await persistPrevious(f);
      for (let i = 0; i < 2; i++) {
        await f.boot();
        assert.deepEqual(f.ops(), ops);
        const after = f.store.detail(held.itemId);
        assert.match(after.problem, /暂停使用/u);
        assert.equal(after.status, "candidate");
        assert.equal(after.version, prior.version);
        assert.equal(after.text, prior.text);
        assert.deepEqual(await readFile(join(f.dir, prior.path)), disk);
        assert.deepEqual(
          f.items().map((x) => x.itemId),
          [keep.itemId],
        );
        assert.equal(f.store.isRestricted(held.opId), true);
        assert.equal(f.store.isRestricted(keep.opId), false);
        assert.equal(
          f.store.policyCandidates({ projectId: "p", query: invoiceRule })
            .complete,
          true,
        );
        assert.ok(
          !f.store
            .policyCandidates({ projectId: "p", query: helpOffer })
            .possible.some((x) => x.itemId === held.itemId),
        );
        const grant = {
          agent: "Codex",
          accountRef: "synthetic",
          sessionId: "later",
          projectId: "p",
          purpose: "judge",
          expiry: f.clock + 500,
        };
        await assert.rejects(
          f.store.grant({ ...grant, allowedRefs: [held] }),
          /授权版本/u,
        );
        await f.store.grant({ ...grant, allowedRefs: [keep] });
        assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
      }
      const revised = "以后每张样张都要交验收经理复核。";
      await f.store.commit({
        item: {
          ...held,
          origin: "owner",
          trigger: revised,
          action: "交验收经理复核",
        },
        baseVersion: held.version,
        relation: "owner",
      });
      await f.boot();
      assert.equal(f.items().length, 2);
      assert.equal(
        f.items().find((x) => x.itemId === held.itemId).trigger,
        revised,
      );
      assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
    },
  );
}

test("T26c 缺失回执或提议与已确认操作错位时不能从同页借用", async (t) => {
  for (const kind of [
    "no receipts",
    "missing extract",
    "missing verify",
    "wrong action",
    "wrong version",
    "wrong position",
  ]) {
    const f = await fixture(t, [invoiceRule], version3312);
    await f.project();
    selectProjectItem(f, 0);
    await f.scan();
    assert.equal(f.items().length, 1);
    await persistPrevious(f);
    const j = structuredClone(f.job());
    if (kind === "no receipts") j.audits = [];
    if (kind === "missing extract")
      j.audits = j.audits.filter((x) => x.stage !== "extract");
    if (kind === "missing verify")
      j.audits = j.audits.filter((x) => x.stage !== "verify");
    if (kind === "wrong action") j.candidates[0].action[0] += 3;
    if (kind === "wrong version") j.results[0].version++;
    if (kind === "wrong position") j.results[0].caseId = "other";
    await f.ctx.db.save("episodeJob:" + j.jobId, j, j.rev);
    await f.boot();
    assert.equal(f.items().length, 0, kind);
    assert.deepEqual(f.calls, ["extract", "verify"]);
  }
});

for (const version of [version3312, version3313, undefined]) {
  test(
    "T26d 逐项恢复不能挪用同页另一条的原句、回执和操作 " +
      (version ?? promptVersion),
    async (t) => {
      const other = "库存列表默认按更新时间排序。";
      for (const change of [
        "index",
        "quote",
        "first",
        "second",
        "duplicate",
        "interrupt",
        "digest",
        "audit",
        "processor",
        "accountRef",
        "model",
        "actualModel",
        "initializedModel",
        "effort",
      ]) {
        const f = await fixture(t, [invoiceRule, other], version);
        selectAllReferences(f);
        f.verdict = { operation: "create", basis: "projectRule" };
        await f.project();
        await f.scan();
        assert.equal(f.items().length, 2, change);
        if (version) await persistPrevious(f);
        const j = structuredClone(f.job()),
          [v1, v2] = j.audits.filter((x) => x.stage === "verify");
        assert(v1 && v2);
        if (change === "index")
          [j.candidates[0].index, j.candidates[1].index] = [1, 0];
        if (change === "quote") j.candidates[1].quote[0] += 3;
        if (change === "digest") {
          const op = f.ops().find((x) => x.opId === j.results[1].opId);
          await f.ctx.save(
            "cognitive:op:" + hash(op.opId),
            { ...op, inputDigest: "a".repeat(64) },
            op.rev,
          );
        }
        if (
          [
            "processor",
            "accountRef",
            "model",
            "actualModel",
            "initializedModel",
            "effort",
          ].includes(change)
        )
          v2[change] = "unrelated";
        if (change === "audit") v2.inputDigest = "a".repeat(64);
        if (change === "duplicate") Object.assign(v2, v1);
        if (change === "first") j.audits = j.audits.filter((x) => x !== v1);
        if (change === "second" || change === "interrupt")
          j.audits = j.audits.filter((x) => x !== v2);
        if (change === "interrupt") {
          j.state = "committing";
          j.cursor = 1;
          j.opId = j.results.pop().opId;
        }
        await f.ctx.db.save("episodeJob:" + j.jobId, j, j.rev);
        await f.boot();
        assert.deepEqual(
          f.items().map((x) => x.trigger),
          change === "index"
            ? []
            : change === "first"
              ? [other]
              : [invoiceRule],
          change,
        );
        assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
      }
    },
  );
}
test("T26d 交换临时协作和长期分工的来源时两项都不能借用，不能反向暂停", async (t) => {
  const f = await fixture(t, [helpOffer, invoiceRule], version3312);
  selectAllReferences(f);
  f.verdict = { operation: "create", basis: "projectRule" };
  await f.project();
  await f.scan();
  await persistPrevious(f);
  const ops = f.ops();
  const j = structuredClone(f.job());
  [j.candidates[0].index, j.candidates[1].index] = [1, 0];
  await f.ctx.db.save("episodeJob:" + j.jobId, j, j.rev);
  await f.boot();
  assert.equal(f.items().length, 0);
  assert(ops.every((op) => !f.store.isRestricted(op.opId)));
});

for (const version of [version3312, version3313, undefined]) {
  test(
    "T26e 同一来源中的不同受众在逐项复核后重启仍有效 " +
      (version ?? promptVersion),
    async (t) => {
      const external = "本项目以后外部文档一律用英文。";
      for (const pair of [
        [rule, external],
        [external, rule],
      ]) {
        const f = await fixture(t, pair, version);
        selectAllReferences(f);
        const comparisons = [];
        f.onReview = async (data) => {
          comparisons.push(data.old.map((x) => x.quote));
          f.verdict = {
            operation: "create",
            basis: "projectRule",
            unrelated: data.old.map((x) => x.ref),
          };
        };
        await f.project();
        await f.scan();
        assert.deepEqual(comparisons, [[], [pair[0]]]);
        const live = f
          .items()
          .map((x) => x.trigger)
          .sort();
        assert.deepEqual(
          live,
          [...pair].sort(),
          JSON.stringify(f.job().results),
        );
        if (version) await persistPrevious(f);
        for (let i = 0; i < 2; i++) {
          await f.boot();
          assert.deepEqual(
            f
              .items()
              .map((x) => x.trigger)
              .sort(),
            live,
          );
          assert(
            f.store.policyCandidates({ projectId: "p", query: rule }).complete,
          );
          assert.deepEqual(f.calls, ["extract", "verify", "verify"]);
        }
        const j = structuredClone(f.job());
        j.audits.pop();
        await f.ctx.db.save("episodeJob:" + j.jobId, j, j.rev);
        await f.boot();
        assert.deepEqual(
          f.items().map((x) => x.trigger),
          [pair[0]],
        );
      }
    },
  );
}
