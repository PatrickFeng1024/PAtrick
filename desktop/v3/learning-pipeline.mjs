import {
  hasLearningReceipts,
  reviewKey,
  matchesAnswer,
} from "./learning-receipts.mjs";
import { postposedClaim } from "./learning-contract.mjs";
import { learningDeadline } from "./learning-deadline.mjs";
import {
  compare,
  semanticId,
  relatedOnPage,
  RetiredEvidence,
} from "./learning-comparison.mjs";
import { resolveDirectory } from "./history-study.mjs";
import {
  originalDirectory,
  unboundDirectory,
  awaitingProject,
  projectAssociations,
  targetIdFor,
} from "./learning-association.mjs";
import { originalNumber } from "./learning-units.mjs";
// V3.4: lexical veto engine (learning-statements.mjs) retired; host checks
// privacy & structure only, leaving semantic decisions to the isolated agent.
const publishable = (s) => typeof s === "string" && !/[\r\n]/u.test(s) && s.trim().length > 0 && privacyRanges(s)?.length === 0;
const noDecision = () => false;
const missingRuleContext = () => false;
const assistanceOffer = () => false;
import {
  learningOptionId,
  occurrenceOf,
  privacyRanges,
  includesPrivateValue,
  maskedPromptBytes,
} from "./learning-privacy.mjs";
import { randomUUID } from "node:crypto";
import { hash } from "./journal.mjs";
import {
  learningQueue,
  learningReaders,
  calibrationOrder,
} from "./study-queue.mjs";
import {
  estimateLearning,
  hasVerification,
  learningProgress,
  learningBreakdown,
  localCases,
  recentTimings,
} from "./learning-metrics.mjs";
import {
  installLearningScanner,
  checkReadOnlyGaps,
  durableLocator,
  scannerPlan,
  scannerChild,
} from "./learning-scanner.mjs";
import {
  workEvents,
  workBatch,
  matchesDecisionProof,
} from "./learning-live.mjs";
import {
  freezeGrant,
  freezeLearningPlan,
  fingerprint,
  matchesProtocol,
  permits,
  requireThat,
  ref,
  inputLimit,
  isolatedAnalysis,
  promptVersion,
  usesAdditionalSubject,
  usesOfferBoundary,
  usesRuleBoundaries,
  usesWitness,
  fail,
} from "./learning-access.mjs";
import {
  anchorEvent,
  restoredCases,
  unmaskedRows,
  splitExtraction,
  extractionPrompt,
  parseExtraction,
  materialize,
  verificationPages,
  parseVerification,
  adjudicate,
} from "./episode-consolidator.mjs";

const batchKey = (id) => "episodeBatch:" + id;
const jobKey = (id) => "episodeJob:" + id;
const timingKey = (plan) => "episodeSpeed:" + plan.key;
const quotaKey = (plan) =>
  "episodeQuota:" + fingerprint(plan.agent, plan.accountRef);
const closed = (b) => !b || ["revoking", "revoked"].includes(b.state);
const reasonText = {
  grant: "待补授权",
  source: "来源变化或无法复核",
  missing: "证据不完整",
  binding: "模型或账号回执不符",
  protocol: "学习规则已更新，请重新选择范围并授权",
  format: "分析结果格式有误",
  quota: "等待额度",
  unknown: "送达不明，重试可能重复消耗",
  otherPage: "同一会话的其他页尚未确认，本次请求未发送",
  transient: "等待重试",
  unavailable: "处理端暂时不可用，请稍后重试",
  authWaiting: "等待重试",
  authTimeout: "登录核验未完成，请检查登录后重试",
  unsupported: "处理端不支持隔离分析",
  storage: "保存失败，请检查磁盘",
  oversize: "片段超出可核对范围",
  version: "条目版本变化",
  private: "仅在本机保留",
  withdrawn: "已撤回，需单独重新分析",
  cancelled: "已取消",
  local: "待在线分析",
  edited: "手动修改待核对",
  blocked: "等待旧例授权",
  locator: "无法安全定位",
  failed: "分析未完成",
  gap: "来源存在缺口",
};
const band = (n) =>
  n == null ? "unknown" : n < 4096 ? "short" : n < 32768 ? "medium" : "long";
// Only a trusted source adapter can establish work independence. Equal
// directories, session ids and model-provided identifiers are not votes.
function trustedWork(events) {
  const first = events[0];
  if (
    !first ||
    ![first.verifiedWorkId, first.verifiedLineageId].every(
      (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x),
    )
  )
    return {};
  return events.every(
    (e) =>
      e.verifiedWorkId === first.verifiedWorkId &&
      e.verifiedLineageId === first.verifiedLineageId,
  )
    ? { workId: first.verifiedWorkId, lineageId: first.verifiedLineageId }
    : {};
}
const shareQuestion = (q) =>
  privacyRanges(q.text) !== null &&
  (q.options ?? []).every(
    (o) => privacyRanges(o.title ?? o.label) !== null && learningOptionId(o.id),
  );
const questionContext = (index, q) => ({
  ref: "q" + index,
  actor: "assistant",
  text: q.text,
  options: q.options?.map((o) => ({ id: o.id, title: o.title ?? o.label })),
});
const acrossScan = (job, c) =>
  c.answer && c.question && c.question.jobId !== job.jobId;
const hasScanQuestions = (job) =>
  job.scanner && job.cases.some((c) => acrossScan(job, c));

// An old page plan or a saved proposal is not a privacy decision. Screen the
// full answer page with its linked questions, even when the wire page will
// contain only one later owner event. Retain only the affected row indexes.
function exposedAnswers(job, events, questions) {
  if (!questions.length) return new Set();
  const hidden = unmaskedRows(
    events,
    questions.map(({ index, original }) => questionContext(index, original)),
  );
  for (const { index, original, withheld } of questions)
    if (withheld || !shareQuestion(original)) hidden.add(index);
  for (const { answer, question } of job.cases)
    if (answer && question?.jobId === job.jobId && hidden.has(question.index))
      hidden.add(answer.index);
  return hidden;
}

function visiblePages(slices, { anchors, cases, jobId }, hidden) {
  // Only include a local question on the page of its visible answer.
  return slices
    .map((p) =>
      p.filter(
        (r) =>
          !hidden.has(r.index) &&
          (anchors[r.index].actor !== "assistant" ||
            cases.some(
              (c) =>
                c.question?.jobId === jobId &&
                c.question.index === r.index &&
                c.answer &&
                p.some(
                  (a) => a.index === c.answer.index && !hidden.has(a.index),
                ),
            )),
      ),
    )
    .filter((p) => p.some((r) => anchors[r.index].actor === "owner"));
}
const safeConclusion = (x) =>
  [
    x.topic,
    x.quote,
    x.action,
    x.reason,
    x.kind === "standard" ? x.question : null,
    x.conditions?.object,
  ].every((s) => s == null || publishable(s));
const finished = (j) => j.state === "done";
const jobSignature = (j, version = promptVersion) =>
  fingerprint(
    j.sourceRef,
    j.sourceRev,
    j.scanner ? { end: j.range.end, cursor: j.range.cursor } : j.range,
    version,
  );
const retryable = (err) =>
  err?.code === "transient" ||
  err?.notSent ||
  err?.delivery === "not_sent" ||
  err?.delivery === "failed";
const errorCode = (err, sent) => {
  if (
    ["QUOTA_EXCEEDED", "QUOTA", "RATE_LIMIT", 429, 402, "quota"].includes(
      err?.code,
    )
  )
    return "quota";
  // A dropped connection after release does not tell us whether the agent
  // accepted the request. Only a confirmed negative receipt can clear it.
  if (
    sent &&
    !err?.notSent &&
    err?.delivery !== "not_sent" &&
    (retryable(err) ||
      ["TIMEOUT", "UNAVAILABLE", "DISCONNECTED"].includes(err?.code))
  )
    return "unknown";
  if (err?.code === "AUTH_TIMEOUT") return sent ? "unknown" : "authTimeout";
  if (err?.code === "ACCOUNT_CHANGED") return "binding";
  if (Object.hasOwn(reasonText, err?.code)) return err.code;
  if (["ENOSPC", "CAPACITY_FULL"].includes(err?.code)) return "storage";
  if (err?.message?.includes("VERSION_CONFLICT")) return "version";
  if (!sent && ["TIMEOUT", "UNAVAILABLE", "DISCONNECTED"].includes(err?.code))
    return "transient";
  if (!sent && ["LOGIN", "MODEL", "ISOLATION", "VERSION"].includes(err?.code))
    return "binding";
  if (retryable(err)) return "transient";
  return sent ? "unknown" : "failed";
};

function jobRow(raw, b, sample) {
  const {
    sourceRef,
    sourceRev,
    sessionId,
    accountRef,
    range,
    workId,
    projectId,
    lineageId,
  } = raw;
  ref(String(sourceRev ?? ""));
  requireThat(range != null, "locator");
  const sessionKey = fingerprint(ref(accountRef), ref(sessionId), raw.source);
  const j = {
    batchId: b.batchId,
    sessionKey,
    sourceRef: ref(sourceRef),
    sourceRev,
    accountRef,
    sessionId,
    workId: workId && ref(workId),
    projectId: projectId && ref(projectId),
    lineageId: lineageId && ref(lineageId),
    range: durableLocator(range),
    scanner: !!raw.scanner,
    source: raw.source && ref(raw.source),
    ordinal: raw.ordinal,
    cursorToken: raw.cursorToken,
    sample,
    band: band(raw.lengthHint),
    live: b.live,
    extractorVersion: promptVersion,
  };
  j.signature = jobSignature(j);
  j.jobId = fingerprint(b.batchId, j.signature);
  return {
    ...j,
    state: "queued",
    stage: "locate",
    attempts: 0,
    epoch: b.epoch,
    grantRev: b.grant.grantRev,
    cursor: 0,
    anchors: [],
    cases: [],
    candidates: [],
    results: [],
    audits: [],
    elapsedMs: 0,
  };
}

export async function installEpisodeLearning(
  ctx,
  { separateView = true } = {},
) {
  if (ctx.episodeLearning) return ctx.episodeLearning;
  const { db } = ctx;
  const now = () => ctx.now?.() ?? ctx.historyNow?.() ?? Date.now();
  const batches = new Map(db.all("episodeBatch:").map((b) => [b.batchId, b]));
  const rows = new Map(db.all("episodeJob:").map((j) => [j.jobId, j]));
  const members = (id) => [...rows.values()].filter((j) => j.batchId === id);
  const readers = learningReaders(),
    next = learningQueue(),
    sessions = new Set();
  const store = () => ctx.cognitive ?? ctx.cognitiveStore;
  const withheld = new Set(),
    verified = new Map(),
    retired = new Set();
  let active,
    worker,
    alarm,
    stopped = false,
    front,
    suspended = "",
    storageError = "",
    tail = Promise.resolve();
  let insideStore = false;
  const cleanupTasks = new Set();
  // Local proof for the tiny gap between journal intent and handing off
  // input. A restarted process cannot assume an old intent was unsent.
  const notReleased = new WeakSet();
  async function withStore(run) {
    insideStore = true;
    try {
      return await run();
    } finally {
      insideStore = false;
    }
  }
  const serialize = (fn) => {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  };
  const notify = () => ctx.changed?.();
  async function save(key, value) {
    const saved = await ctx.save(
      key,
      { ...value, updatedAt: now() },
      value.rev ?? 0,
      undefined,
      "episode",
    );
    notify();
    return saved;
  }
  async function saveBatch(b) {
    const saved = await save(batchKey(b.batchId), b);
    batches.set(saved.batchId, saved);
    return saved;
  }
  async function saveJob(j) {
    if (j.invalid || j.state === "skipped")
      j.unresolvedSource ??=
        pendingDispatch(rows.get(j.jobId) ?? j) ?? undefined;
    const saved = await save(jobKey(j.jobId), j);
    rows.set(saved.jobId, saved);
    return saved;
  }
  // Keep a one-way source reference through cancellation and withdrawal.
  // No session text, account, path or reusable grant is kept by this lock.
  function pendingDispatch(j) {
    if (j.unresolvedSource) return j.unresolvedSource;
    if (notReleased.has(j)) return null;
    return j.sourceRef &&
      (j.state === "sending" || (j.session && j.reason === "unknown"))
      ? fingerprint(j.sourceRef)
      : null;
  }
  function blockingJob(sourceRef, except) {
    const key = fingerprint(sourceRef);
    for (const j of rows.values())
      if (j.jobId !== except && pendingDispatch(j) === key) return j;
  }
  const deliveryBlocked = (sourceRef, except) =>
    !!blockingJob(sourceRef, except);
  const usable = (j) =>
    !!j &&
    !j.invalid &&
    !closed(batches.get(j.batchId)) &&
    !retired.has(j.jobId);
  // A confirmed operation can remain byte-for-byte authentic and still
  // carry an incomplete rule. Match the exact selection, never its page.
  // Keep only IDs in memory. Source checks and revocation remain separate.
  const incompleteRules = new Set();
  ctx.cognitiveRuleRestricted = (opId) => incompleteRules.has(opId);
  function checkLegacyScope(j, events) {
    const checkScope = !usesRuleBoundaries(j.extractorVersion);
    const checkOffer = j.scanner && !usesOfferBoundary(j.extractorVersion);
    if (!checkScope && !checkOffer) return;
    for (const [i, candidate] of j.candidates.entries()) {
      if (candidate.kind !== "standard" || !matchesAnswer(j, candidate))
        continue;
      const result = j.results[i];
      const id = result?.opId ?? (i === j.cursor && j.opId);
      if (!id || incompleteRules.has(id)) continue;
      const text = events[candidate.index].text;
      const offer = checkOffer && assistanceOffer(text, candidate);
      if (!offer && !checkScope) continue;
      const op = db.get("cognitive:op:" + hash(id));
      if (
        op?.state !== "confirmed" ||
        op.kind !== "standard" ||
        !op.evidenceRefs.includes(j.jobId) ||
        (result &&
          (op.itemId !== result.itemId || op.version !== result.version)) ||
        !op.caseIds?.includes(candidate.caseId)
      )
        continue;
      // A non-answering reference still participates in project lookup.
      if (
        offer ||
        (!op.referenceOnly && missingRuleContext(text, candidate.quote))
      )
        incompleteRules.add(id);
    }
  }
  // A verified reading is tied to the host's directory claim. Project roots
  // may be edited or become ambiguous without changing the source event.
  function remember(j, events) {
    checkLegacyScope(j, events);
    verified.set(j.jobId, j.directoryBound ? events[0]?.directory : null);
  }
  // A subsequent version can depend on a statement linked after the
  // original scan. Validate that proof, not the other statements on its page.
  function proofFor(j, op) {
    if (typeof op?.opId !== "string" || !op.opId.trim()) return;
    if (j.results.some((r) => r.association?.opId === op.opId)) return op;
    const result = j.results.find(
      (r) =>
        !r.caseOnly &&
        r.itemId === op.itemId &&
        r.opId &&
        r.association?.opId === r.opId &&
        "project/" + r.association.projectId === op.scope,
    );
    if (!result) return;
    const source = db.get("cognitive:op:" + hash(result.opId));
    if (
      source?.state === "confirmed" &&
      source.itemId === op.itemId &&
      source.scope === op.scope
    )
      return source;
  }
  // A registration changes neither the provenance nor the authority of an
  // already confirmed, work-only reference. It remains unusable for votes.
  function workReference(j, op) {
    if (
      !j.scanner ||
      !j.directoryBound ||
      j.projectId ||
      op.state !== "confirmed" ||
      op.maturity !== "emerging" ||
      op.scope !== "work/" + (j.workId ?? j.sessionKey) ||
      op.batchId !== j.batchId ||
      op.grantRev !== j.grantRev ||
      op.evidenceRefs.length !== 1 ||
      op.evidenceRefs[0] !== j.jobId ||
      !j.results.some(
        (r) =>
          !r.caseOnly &&
          r.opId === op.opId &&
          r.itemId === op.itemId &&
          r.maturity === "emerging" &&
          r.version === op.version,
      )
    )
      return false;
    const saved = db.get("cognitive:op:" + hash(op.opId));
    return (
      saved?.state === "confirmed" &&
      saved.rev === op.rev &&
      saved.inputDigest === op.inputDigest &&
      saved.scope === op.scope
    );
  }
  function verifiedSource(id, op) {
    const j = rows.get(id);
    if (!verified.has(id) || !usable(j) || withheld.has(j.batchId))
      return false;
    const batch = batches.get(j.batchId);
    if (j.directoryBound && !j.projectId && op.scope?.startsWith("project/")) {
      const proof = proofFor(j, op);
      return !!proof && associations.active(j, batch, proof, verified.get(id));
    }
    return (
      permits(batch.grant, j, null, null, now()) &&
      (!j.directoryBound ||
        (workReference(j, op) && !!originalDirectory(j, verified.get(id))) ||
        resolveDirectory(verified.get(id), db.all("project:")) === j.projectId)
    );
  }
  const priorActive = ctx.cognitiveSourceActive;
  ctx.cognitiveSourceActive = (op) => {
    if (!batches.has(op.batchId)) return !priorActive || priorActive(op);
    return (
      !closed(batches.get(op.batchId)) &&
      !withheld.has(op.batchId) &&
      op.evidenceRefs.every((id) => verifiedSource(id, op))
    );
  };
  // A request's plan never upgrades its evidence. Each source belongs to
  // its own batch and, for history, a separately confirmed scanner range.
  function sourceProtocol(j, owner, version, confirmed = false) {
    const rangePlan =
      j.scanner && db.get("rangeBatch:" + j.batchId)?.processorPlan;
    // Only the original 3.3.0 scanner omitted this field. On read-only
    // recovery require its other version fields to agree, if present.
    const legacyRange =
      confirmed &&
      version === "episode-3.3.0" &&
      rangePlan &&
      !Object.hasOwn(rangePlan, "contractVersion");
    return (
      j.range != null &&
      j.batchId === owner.batchId &&
      !!j.scanner === !!owner.scanner &&
      !!j.live === !!owner.live &&
      matchesProtocol(j, version, "extractorVersion") &&
      matchesProtocol(owner.processorPlan, version) &&
      Array.isArray(j.audits) &&
      j.audits.every((audit) => matchesProtocol(audit, version)) &&
      j.signature === jobSignature(j, version) &&
      j.jobId === fingerprint(owner.batchId, j.signature) &&
      (!j.scanner ||
        matchesProtocol(
          legacyRange ? { ...rangePlan, contractVersion: version } : rangePlan,
          version,
          "contractVersion",
        ))
    );
  }
  const currentProtocol = (j, owner) => sourceProtocol(j, owner, promptVersion);
  function currentGeneration(j, owner) {
    if (
      !Number.isSafeInteger(j.grantRev) ||
      j.grantRev <= 0 ||
      j.grantRev !== owner.grant?.grantRev ||
      !Number.isSafeInteger(j.epoch) ||
      j.epoch <= 0 ||
      j.epoch !== owner.epoch
    )
      return false;
    if (!j.live) return true;
    // A later enrollment is a different grant, even if its processor and
    // scope match. An explicit work batch can also exist without enrollment.
    const study = db.get("workStudy:" + j.workId);
    if (!study) return !ctx.learningGrantForWork;
    const original = owner.supplemented ? owner.originalGrant : owner.grant;
    return (
      study.workId === j.workId &&
      (study.projectId ?? null) === (j.projectId ?? null) &&
      study.rev === original?.grantRev &&
      study.expiry > now() &&
      matchesProtocol(study.processorPlan, promptVersion, "contractVersion") &&
      study.processorPlan.agent === owner.processorPlan.agent &&
      study.processorPlan.accountRef === owner.processorPlan.accountRef
    );
  }
  function canContinue(j, owner) {
    return currentProtocol(j, owner) && currentGeneration(j, owner);
  }
  // Validate before advancing the batch. Otherwise a mismatched future
  // revision could become eligible without ever being granted to this job.
  function jobsToAdvance(b) {
    const jobs = members(b.batchId).filter((j) => !j.invalid);
    requireThat(
      !jobs.some((j) => j.epoch > b.epoch || j.grantRev > b.grant.grantRev),
      "grant",
    );
    return jobs.filter((j) => canContinue(j, b));
  }
  function checkOnline(j, owner, signal) {
    requireThat(currentProtocol(j, owner), "protocol");
    const withdrawn = db.get("episodeWithdrawn:" + fingerprint(j.sourceRef));
    requireThat(
      currentGeneration(j, owner) &&
        owner.state === "running" &&
        rows.get(j.jobId) === j &&
        db.get(jobKey(j.jobId))?.rev === j.rev &&
        db.get(batchKey(owner.batchId))?.rev === owner.rev &&
        (!withdrawn ||
          (owner.relearn && withdrawn.withdrawnAt <= owner.createdAt)),
      "grant",
    );
    if (j.scanner) scanner.readOnlyVersion(j, owner, signal);
  }
  function checkAccess(j, b, stage, signal) {
    signal?.throwIfAborted();
    requireThat(
      !stopped &&
        !db.error &&
        usable(j) &&
        b.epoch === batches.get(b.batchId)?.epoch &&
        !withheld.has(b.batchId),
      "grant",
    );
    const owner = batches.get(j.batchId);
    const previous = b.batchId !== j.batchId;
    requireThat(
      !withheld.has(owner.batchId) &&
        permits(owner.grant, j, null, null, now()),
      "grant",
    );
    if (stage) {
      requireThat(matchesProtocol(b.processorPlan, promptVersion), "protocol");
      requireThat(batches.get(b.batchId) === b, "grant");
      checkOnline(j, owner, signal);
      if (stage === "locate") return;
      const account = ctx.quota?.[b.processorPlan.agent]?.account;
      requireThat(
        account == null || account === b.processorPlan.accountRef,
        "ACCOUNT_CHANGED",
      );
      const granted = permits(b.grant, j, b.processorPlan, stage, now());
      if (previous)
        requireThat(
          // A new request may narrow, never renew, the old processor grant.
          owner.processorPlan.agent === b.processorPlan.agent &&
            owner.processorPlan.accountRef === b.processorPlan.accountRef &&
            permits(owner.grant, j, b.processorPlan, stage, now()) &&
            (!owner.supplemented ||
              permits(owner.originalGrant, j, b.processorPlan, stage, now())) &&
            (b.allowPrevious || (b.supplemented && granted)),
          "blocked",
        );
      else requireThat(granted, "grant");
    }
  }
  // A local read can outlive changes to either journal projection. Pin both
  // even for a job whose evidence later proves unreadable.
  function localReadVersion(j, b, signal) {
    checkAccess(j, b, null, signal);
    const withdrawn = db.get("episodeWithdrawn:" + fingerprint(j.sourceRef));
    requireThat(
      j.batchId === b.batchId &&
        !!j.scanner === !!b.scanner &&
        !!j.live === !!b.live &&
        b.state === "running" &&
        j.grantRev === b.grant.grantRev &&
        (!withdrawn || (b.relearn && withdrawn.withdrawnAt <= b.createdAt)),
      "grant",
    );
    requireThat(
      batches.get(b.batchId) === b &&
        rows.get(j.jobId) === j &&
        db.get(batchKey(b.batchId))?.rev === b.rev &&
        db.get(jobKey(j.jobId))?.rev === j.rev,
      "version",
    );
    const plan = b.processorPlan;
    if (j.scanner)
      requireThat(
        plan?.promptVersion && plan.promptVersion === j.extractorVersion,
        "protocol",
      );
    const account = plan && ctx.quota?.[plan.agent]?.account;
    requireThat(
      account == null || account === plan.accountRef,
      "ACCOUNT_CHANGED",
    );
    const study = j.live && db.get("workStudy:" + j.workId);
    if (study)
      requireThat(study.rev === j.grantRev && study.expiry > now(), "grant");
    return fingerprint(
      b.rev,
      b.epoch,
      b.grant.expiry,
      j.rev,
      j.state,
      j.eventDigest,
      j.sourceRev,
      j.grantRev,
      withdrawn?.rev,
      !!store()?.sourceInvalid?.(j.sourceRef, j.sourceRev),
      account,
      study?.rev,
      j.live && db.get("work:" + j.workId)?.rev,
      j.scanner && scanner.readOnlyVersion(j, b, signal),
    );
  }
  async function read(j, b, stage, signal, { readOnly = false } = {}) {
    if (readOnly) requireThat(stage == null, "grant");
    let version;
    function check() {
      if (!readOnly) return checkAccess(j, b, stage, signal);
      const current = localReadVersion(j, b, signal);
      version ??= current;
      requireThat(current === version, "version");
    }
    check();
    return readers(j.accountRef, async () => {
      check();
      if (readOnly)
        requireThat(
          j.located &&
            !store()?.sourceInvalid?.(j.sourceRef, j.sourceRev) &&
            (!j.scanner || j.locators?.length) &&
            fingerprint(j.anchors) === j.eventDigest,
          "source",
        );
      let data;
      if (j.live) {
        const w = db.get("work:" + j.workId);
        requireThat(
          w && (w.projectId ?? null) === (j.projectId ?? null),
          "source",
        );
        const all = workEvents(w);
        data = j.range.map((id) => all.find((e) => e.eventId === id));
      } else if (j.scanner && j.locators)
        data = await scanner.reread(j, signal, { readOnly });
      else data = await ctx.rereadLearning?.(structuredClone(j), signal);
      check();
      const events = data?.events ?? data;
      if (readOnly) {
        checkReadOnlyGaps(data?.gaps);
        if (Array.isArray(events))
          requireThat(
            events.every(
              (e) => e?.accountRef == null || e.accountRef === j.accountRef,
            ),
            "ACCOUNT_CHANGED",
          );
      }
      requireThat(
        Array.isArray(events) &&
          !data?.gaps?.length &&
          events.every(
            (e) =>
              e &&
              (e.sourceRef == null || e.sourceRef === j.sourceRef) &&
              (e.sourceRev == null || e.sourceRev === j.sourceRev) &&
              (e.accountRef == null || e.accountRef === j.accountRef) &&
              (e.sessionId == null || e.sessionId === j.sessionId),
          ),
        "source",
      );
      if (j.located) {
        requireThat(
          fingerprint(events.map(anchorEvent)) === j.eventDigest,
          "source",
        );
        // The anchor digest pins the original cwd. Only a local inspection
        // may use the old unbound directory after registration.
        const directory = events[0]?.directory;
        if (readOnly && j.scanner)
          requireThat(j.directoryBound === !!directory, "source");
        if (readOnly && j.directoryBound && !j.projectId)
          requireThat(originalDirectory(j, directory), "source");
        else if (j.directoryBound && !unboundDirectory(j, directory))
          requireThat(
            resolveDirectory(directory, db.all("project:")) === j.projectId,
            "source",
          );
      }
      return events;
    });
  }

  // Resolve only the preceding questions already bound by restoredCases.
  // No session-wide index, value digest or reusable alias is stored.
  async function scanQuestions(job, load) {
    const questions = [];
    if (!job.scanner) return questions;
    for (const link of job.cases) {
      if (!acrossScan(job, link)) continue;
      const { answer, question } = link;
      const source = rows.get(question.jobId);
      requireThat(usable(source) && source.located, "missing");
      requireThat(
        matchesProtocol(source, job.extractorVersion, "extractorVersion"),
        "protocol",
      );
      requireThat(
        source.scanner &&
          source.sessionKey === job.sessionKey &&
          source.sourceRef === job.sourceRef &&
          answer.jobId === job.jobId &&
          job.anchors[answer.index]?.actor === "owner" &&
          source.anchors[question.index]?.question &&
          fingerprint(source.anchors[question.index]) === link.questionAnchor,
        "source",
      );
      const original = (await load(source))[question.index];
      requireThat(
        original && fingerprint(anchorEvent(original)) === link.questionAnchor,
        "source",
      );
      questions.push({
        index: answer.index,
        original,
        withheld: source.withheld?.includes(question.index),
      });
    }
    return questions;
  }

  const readSealed = (row, signal) =>
    read(row, batches.get(row.batchId), null, signal, { readOnly: true });

  const associations = projectAssociations(ctx, {
    rows,
    batches,
    now,
    checkAccess,
    async read(job, batch, stage, signal, options) {
      const events = await read(job, batch, stage, signal, options);
      const questions = await scanQuestions(job, (source) =>
        readSealed(source, signal),
      );
      // prepare() checks all rows locally before materializing one original
      // index. Supply the linked labels without changing any source index.
      return questions.length
        ? events.concat(questions.map(({ original }) => original))
        : events;
    },
    remember,
    saveJob,
    withStore,
    safeConclusion,
    contribution,
  });
  let associationRequested = false;
  let onlineRequested = false;
  function associateProjects() {
    if (stopped || !scanner.ready) return;
    associationRequested = true;
    startWorker();
  }

  async function enqueue(raw) {
    const id = ref(raw.batchId ?? randomUUID());
    const existing = batches.get(id);
    if (existing) {
      requireThat(
        !closed(existing) && existing.selectionDigest === raw.selectionDigest,
        "grant",
      );
      if (raw.epoch > existing.epoch && existing.state === "paused")
        await control({ action: "resume", batchId: id, epoch: raw.epoch });
      return { batchId: id };
    }
    const processorPlan = freezeLearningPlan(scannerPlan(raw.processorPlan));
    const b = {
      batchId: id,
      grant: freezeGrant(raw.grant),
      processorPlan,
      allowPrevious: raw.processorPlan?.allowPrevious === true,
      scanner: raw.scanner === true,
      live: raw.live === true,
      relearn: raw.relearn === true,
      createdAt: now(),
      snapshotId: raw.snapshotId,
      selectionDigest: raw.selectionDigest,
      rangeKind: raw.rangeKind,
      cutoff: raw.cutoff,
      state: "preparing",
      epoch: raw.epoch ?? 1,
    };
    const sample = new Set(calibrationOrder(raw.jobs));
    const list = raw.jobs.map((r) => jobRow(r, b, sample.has(r)));
    b.selectedCount =
      raw.selectedCount ?? new Set(list.map((j) => j.sessionKey)).size;
    requireThat(
      b.selectedCount > 0 &&
        new Set(list.map((j) => j.jobId)).size === list.length,
      "missing",
    );
    for (const j of list)
      requireThat(permits(b.grant, j, null, null, now()), "grant");
    const saved = await saveBatch(b);
    for (const [i, j] of list.entries()) {
      const prior = [...rows.values()].filter(
        (o) => o.signature === j.signature,
      );
      const withdrawn = db.get("episodeWithdrawn:" + fingerprint(j.sourceRef));
      if (withdrawn && !b.relearn)
        Object.assign(j, { state: "skipped", reason: "withdrawn" });
      else {
        const match = prior.find((o) => usable(o) && finished(o));
        if (match && !b.relearn && !b.scanner)
          Object.assign(j, {
            state: "done",
            located: true,
            extracted: true,
            reuse: match.jobId,
            requiresVerification: match.requiresVerification,
          });
        else if (raw.jobs[i].events) {
          const events = raw.jobs[i].events;
          j.eventDigest = fingerprint(events.map(anchorEvent));
          j.located = true;
          j.anchors = events.map(anchorEvent);
          j.correction = j.anchors.some((a) => a.correction);
        }
      }
      await saveJob(j);
    }
    await saveBatch({ ...saved, state: "running" });
    wake();
    return { batchId: id, selectedCount: b.selectedCount };
  }

  async function runTask(initial, token) {
    const b = batches.get(initial.batchId),
      plan = b.processorPlan;
    const signal = token.controller.signal;
    let j = initial;
    const accessStage =
      initial.stage === "locate" && !plan && !j.scanner ? null : initial.stage;
    const guard = () => {
      checkAccess(j, b, accessStage, signal);
      const lock = blockingJob(j.sourceRef, j.jobId);
      if (lock)
        fail(
          lock.batchId === j.batchId && !pendingDispatch(j)
            ? "otherPage"
            : "unknown",
        );
    };
    async function track(writing) {
      token.writing = writing;
      try {
        return await writing;
      } finally {
        token.writing = undefined;
      }
    }
    const update = async (patch) => {
      guard();
      await track(
        saveJob({ ...j, ...patch }).then((saved) => {
          j = saved;
          if (dependencies.has(j.jobId)) dependencies.set(j.jobId, j);
          if (patch.state === "sending") notReleased.add(j);
        }),
      );
      guard();
    };
    const clean = {
      attempts: 0,
      failures: 0,
      formatErrors: 0,
      reason: null,
      retryAt: null,
      state: "queued",
      session: null,
      timeoutPhase: undefined,
      unresolvedSource: undefined,
    };
    // Privacy-only reads have the same grant and freshness checks as inputs.
    // They are not sent, counted as evidence or added to a durable receipt.
    const screening = new Map(),
      dependencies = new Map(),
      evidencePages = new Map();
    async function readEvidence(row, stage, screenOnly = false) {
      // One task only. Do not reuse this cache in recheck() at either boundary.
      checkAccess(row, b, stage, signal);
      if (!evidencePages.has(row.jobId))
        evidencePages.set(
          row.jobId,
          screenOnly
            ? await readSealed(row, signal)
            : await read(row, b, stage, signal),
        );
      (screenOnly ? screening : dependencies).set(row.jobId, row);
      return evidencePages.get(row.jobId);
    }
    const screenedAnswers = new Map();
    async function screen(row, events) {
      if (!screenedAnswers.has(row.jobId)) {
        const questions = await scanQuestions(row, (source) =>
          readEvidence(source, initial.stage, true),
        );
        screenedAnswers.set(row.jobId, exposedAnswers(row, events, questions));
      }
      return screenedAnswers.get(row.jobId);
    }
    const linked = new Map();
    function checkAssociation(row, result, data) {
      const op = db.get("cognitive:op:" + hash(result.opId));
      requireThat(
        rows.get(row.jobId) === row &&
          op?.state === "confirmed" &&
          op.itemId === result.itemId &&
          op.scope === "project/" + result.association.projectId &&
          associations.active(
            row,
            batches.get(row.batchId),
            op,
            data[0]?.directory,
          ),
        "source",
      );
      linked.set(row.jobId, result);
    }
    // Recheck this call's inputs and the sealed pages used to screen them.
    // A final full pass guards adjudication and writes.
    function checkGrants() {
      guard();
      for (const row of dependencies.values())
        if (row !== j) checkAccess(row, b, initial.stage, signal);
      for (const row of screening.values())
        if (!dependencies.has(row.jobId))
          checkAccess(row, b, initial.stage, signal);
    }
    async function recheck(refs = dependencies.keys(), callSignal = signal) {
      callSignal.throwIfAborted();
      checkGrants();
      for (const ref of new Set([...refs, ...screening.keys()])) {
        const row = dependencies.get(ref) ?? screening.get(ref);
        requireThat(row, "missing");
        const data = dependencies.has(ref)
          ? await read(row, b, initial.stage, callSignal)
          : await readSealed(row, callSignal);
        const associated = linked.get(row.jobId);
        if (associated) checkAssociation(row, associated, data);
      }
      callSignal.throwIfAborted();
      checkGrants();
    }

    // The durable unit is a whole page (evidence, audit and next position).
    // A failure to update optional estimates must not replay a confirmed page.
    async function savePage(patch, timing) {
      await update(patch);
      if (!timing) return;
      token.sent = false;
      const key = timingKey(plan),
        prev = db.get(key);
      try {
        await save(key, {
          rev: prev?.rev,
          rows: recentTimings([timing, ...(prev?.rows ?? [])], now()),
        });
      } catch {
        if (db.error) storageError = reasonText.storage;
      }
    }

    let timeoutPhase;
    async function call(text, parse, refs = [...dependencies.keys()]) {
      checkGrants();
      const start = now();
      const quota = db.get(quotaKey(plan));
      if (quota?.blocked && (!quota.retryAt || quota.retryAt > now()))
        throw Object.assign(Error("quota"), {
          code: "quota",
          retryAt: quota.retryAt,
        });
      timeoutPhase = undefined;
      token.matched = false;
      const deadline = learningDeadline(signal, (phase) => {
        timeoutPhase = phase;
        return Object.assign(Error("TIMEOUT"), { code: "TIMEOUT" });
      });
      const combined = deadline.signal;
      const cancelled = Promise.withResolvers();
      const stop = () => cancelled.reject(combined.reason);
      combined.addEventListener("abort", stop, { once: true });
      try {
        deadline.check();
        const output = await Promise.race([
          cancelled.promise,
          isolatedAnalysis({
            analyze: ctx.analyzeLearning,
            plan,
            stage: j.stage,
            signal: combined,
            prompt: text,
            check: () => recheck(refs, combined),
            sessionUsed: (id) => {
              const k = fingerprint(id);
              if (sessions.has(k) || db.get("episodeSession:" + k)) return true;
              sessions.add(k);
              return false;
            },
            dispatch: async (id) => {
              deadline.check();
              checkGrants();
              await track(
                save("episodeSession:" + fingerprint(id), { internal: true }),
              );
              deadline.check();
              await update({
                state: "sending",
                reason: null,
                timeoutPhase: undefined,
                retryAt: null,
                attempts: j.attempts + 1,
                session: fingerprint(id),
              });
            },
            onMatched() {
              token.matched = true;
            },
            onRelease() {
              checkGrants();
              deadline.release();
              notReleased.delete(j);
              token.sent = true;
            },
          }),
        ]);
        deadline.check();
        const result = parse(output.value);
        checkGrants();
        const ms = Math.max(0, now() - start);
        const audit = {
          ...output.audit,
          inputRefs: [...refs],
          inputDigest: hash(text),
        };
        if (
          j.scanner &&
          j.stage === "verify" &&
          usesOfferBoundary(j.extractorVersion)
        )
          audit.reviewKey = reviewKey(j, j.cursor, audit);
        return {
          result,
          timing: {
            at: now(),
            ms,
            band: j.band,
            stage: j.stage,
            fragments: j.pages.length,
          },
          patch: {
            ...clean,
            elapsedMs: j.elapsedMs + ms,
            audits: [...j.audits, audit],
          },
        };
      } finally {
        combined.removeEventListener("abort", stop);
        deadline.close();
        // Abort wins immediately over a stuck provider. Only wait for journal
        // writes already in progress, never for another model response.
        if (token.writing) await token.writing;
      }
    }

    try {
      requireThat(
        ["locate", "extract", "verify"].includes(initial.stage),
        "protocol",
      );
      guard();
      if (j.stage === "locate") {
        let page, events;
        if (j.scanner) {
          page = await readers(j.accountRef, () => {
            guard();
            return scanner.locate(j, signal);
          });
          guard();
          events = page.events;
          requireThat(
            Array.isArray(events) &&
              events.every(
                (e) =>
                  e.sourceRef === j.sourceRef && e.sourceRev === j.sourceRev,
              ),
            "source",
          );
        } else events = await read(j, b, accessStage, signal);
        const anchors = events.map(anchorEvent);
        const directoryBound = !!(j.scanner && events[0]?.directory);
        const projectId = directoryBound
          ? resolveDirectory(events[0].directory, db.all("project:"))
          : j.projectId;
        const provenance = j.scanner ? trustedWork(events) : {};
        const previous = [...rows.values()].filter(
          (o) =>
            o.jobId !== j.jobId &&
            usable(o) &&
            (o.batchId === j.batchId ||
              (o.extractorVersion === promptVersion &&
                !["cancelled", "withdrawn", "local"].includes(o.reason) &&
                o.state !== "skipped")) &&
            (o.sessionKey === j.sessionKey ||
              (j.workId && j.workId === o.workId)),
        );
        const answered = new Set(
          previous.flatMap((o) =>
            o.cases.filter((c) => c.answer).map((c) => c.caseId),
          ),
        );
        const open = previous.flatMap((o) =>
          o.cases.filter((c) => !c.answer && !answered.has(c.caseId)),
        );
        const damaged = page?.gaps?.length ?? 0;
        // Unreadable data breaks adjacency. Never link a later answer to
        // a choice from across a hole, including a hole on a prior page.
        const cases = restoredCases(
          { ...j, ...provenance, anchors },
          events,
          damaged || previous.some((o) => o.gapDigest) ? [] : open,
        );
        const seen = new Set(
          previous.flatMap((o) =>
            o.anchors.map((a) => fingerprint(a.eventId, a.digest)),
          ),
        );
        let aliases = 0;
        const selected = anchors.map((a) => {
          const key = fingerprint(a.eventId, a.digest);
          if (seen.has(key)) {
            aliases++;
            return { ...a, excluded: true };
          }
          seen.add(key);
          return a;
        });
        const { pages: slices, withheld: privateRows } = plan
          ? splitExtraction(
              events,
              selected,
              inputLimit(plan, "extract"),
              [],
              new Set(
                cases
                  .filter(
                    ({ answer, question }) =>
                      answer &&
                      selected[answer.index]?.trusted &&
                      !selected[answer.index].excluded &&
                      question?.jobId === j.jobId,
                  )
                  .map(({ question }) => question.index),
              ),
            )
          : { pages: [], withheld: [] };
        // Keep withheld content local. Skip an answer when its question
        // is withheld; unrelated complete evidence remains eligible.
        const hidden = new Set(privateRows);
        for (const c of cases) {
          if (
            c.answer &&
            c.question &&
            (damaged ||
              (c.question.jobId === j.jobId
                ? hidden.has(c.question.index)
                : rows
                    .get(c.question.jobId)
                    ?.withheld?.includes(c.question.index)))
          ) {
            hidden.add(c.answer.index);
          }
        }
        const pages = visiblePages(
          slices,
          { anchors, cases, jobId: j.jobId },
          hidden,
        );
        const gap = damaged ? "gap" : null;
        const state = !plan
          ? "local"
          : pages.length
            ? "queued"
            : gap
              ? "pending"
              : "done";
        const checkpoint = !!page;
        // A crash here reopens the same page. The scanner only advances after
        // both the locators and the following page task are durable.
        const stage = checkpoint ? "locate" : "extract";
        await update({
          ...clean,
          ...provenance,
          anchors,
          cases,
          pages,
          directoryBound,
          projectId,
          eventDigest: fingerprint(anchors),
          located: true,
          correction: anchors.some((a) => a.correction),
          gapDigest: damaged ? fingerprint(page.gaps) : undefined,
          withheld: [...hidden],
          locators: page?.events.map((e) => durableLocator(e.locator)),
          input: {
            raw: anchors.length + damaged,
            aliases,
            unique: anchors.length - aliases,
            damaged,
            unauthorized: 0,
          },
          gap,
          reason: !plan ? "local" : gap,
          stage,
          state: checkpoint ? "queued" : state,
          extracted: state === "done",
        });
        if (page) {
          if (page.next != null && !page.done) {
            const child = jobRow(scannerChild(j, page.next), b, false);
            requireThat(child.jobId !== j.jobId, "gap");
            if (!rows.has(child.jobId)) await saveJob(child);
          }
          await scanner.checkpoint(j, page);
          await update({ stage: "extract", state });
        }
        remember(j, events);
        await feedback(j);
        return;
      }
      const events = await readEvidence(j, j.stage);
      if (j.stage === "extract") {
        // Screen after the scanner checkpoint so an unreadable question
        // cannot prevent discovery of the next independent scanner page.
        const hidden = await screen(j, events);
        const pending = hidden.size ? j.pages.slice(j.cursor) : [];
        if (pending.some((p) => p.some((r) => hidden.has(r.index)))) {
          // Preserve completed pages and bind the cursor to the filtered
          // plan before dispatch, including after an interrupted replan.
          await update({
            pages: [
              ...j.pages.slice(0, j.cursor),
              ...visiblePages(pending, j, hidden),
            ],
            withheld: [...new Set([...(j.withheld ?? []), ...hidden])],
          });
        }
        const page = j.pages[j.cursor] ?? [];
        const context = [];
        for (const { index } of page) {
          const entry = j.cases.find((x) => x.answer?.index === index);
          const q = entry?.question;
          if (
            !q ||
            (q.jobId === j.jobId && page.some((r) => r.index === q.index))
          )
            continue;
          const source = rows.get(q.jobId);
          requireThat(usable(source), "missing");
          const original = (
            source.jobId === j.jobId
              ? events
              : await readEvidence(source, "extract")
          )[q.index];
          requireThat(shareQuestion(original), "private");
          context.push(questionContext(index, original));
        }
        const prompt = page.length
          ? extractionPrompt(events, j.anchors, page, context)
          : null;
        // A cross-page question can push an otherwise valid page over the
        // wire limit. Replan first; never truncate the original question.
        const tooLarge =
          prompt !== null &&
          maskedPromptBytes(prompt, true) > inputLimit(plan, "extract");
        const owners = page.filter((r) => j.anchors[r.index].actor === "owner");
        if (tooLarge && page.length > 1) {
          const pages = [...j.pages];
          pages.splice(j.cursor, 1, ...owners.map((r) => [r]));
          await update({ pages });
          return;
        }
        const { result, patch, timing } =
          tooLarge || prompt === null
            ? {
                result: {
                  candidates: [],
                  missing: [],
                  unverified: owners.map((r) => r.index),
                },
                patch: clean,
              }
            : await call(prompt, (v) => parseExtraction(v, j, events, page));
        const seen = new Set(j.candidates.map(semanticId));
        const candidates = [...j.candidates];
        for (const candidate of result.candidates) {
          if (noDecision(events[candidate.index].text, candidate)) continue;
          const key = semanticId(candidate);
          if (!seen.has(key)) candidates.push(candidate);
          seen.add(key);
        }
        // A supported page can contain a partial *proposal*. Its own result
        // is case-only. It does not imply that another source event was lost.
        const gap =
          j.gap ??
          (result.missing.length || result.invalidRef ? "missing" : null);
        const extracted = j.cursor + 1 >= j.pages.length;
        const waiting = extracted && gap && !candidates.length;
        const state = !extracted
          ? "queued"
          : waiting
            ? "pending"
            : candidates.length
              ? "queued"
              : "done";
        await savePage(
          {
            ...patch,
            candidates,
            unverified: [
              ...new Set([...(j.unverified ?? []), ...result.unverified]),
            ],
            extracted,
            requiresVerification: !!candidates.length,
            gap,
            state,
            reason: waiting ? (gap ?? "missing") : null,
            cursor: extracted ? 0 : j.cursor + 1,
            stage: extracted ? "verify" : "extract",
          },
          timing,
        );
        return;
      }
      const c = j.candidates[j.cursor];
      // Comparing a saved proposal may require opening a whole scanner
      // page. Count it as evidence only if a candidate survives screening.
      const readComparison = (row, stage) =>
        readEvidence(row, stage, hasScanQuestions(row));
      async function restore(row, candidate, data) {
        if ((await screen(row, data)).has(candidate.index))
          return { caseOnly: true, caseReason: "privacy" };
        if (!dependencies.has(row.jobId))
          await readEvidence(screening.get(row.jobId), "verify");
        const refs = new Set([row.jobId]);
        async function dependency(other) {
          refs.add(other.jobId);
          return readEvidence(other, "verify");
        }
        const item = row.cases.find((x) => x.caseId === candidate.caseId);
        let question;
        if (item.question) {
          const q = rows.get(item.question.jobId);
          requireThat(usable(q), "missing");
          question = (q.jobId === row.jobId ? data : await dependency(q))[
            item.question.index
          ];
          requireThat(shareQuestion(question), "private");
        }
        const proofs = [];
        for (const o of rows.values()) {
          if (
            !usable(o) ||
            !row.live ||
            !o.live ||
            !row.workId ||
            o.workId !== row.workId
          )
            continue;
          for (const a of o.anchors)
            if (matchesDecisionProof(item, a)) {
              if (o.jobId !== row.jobId) await dependency(o);
              proofs.push(a.proof);
            }
        }
        const x = materialize(row, candidate, data, question, proofs);
        // Restoring an exact quote locally never authorizes its publication.
        // Reject unsafe titles, conditions and reasons as well as main text.
        if (!x.caseOnly && !safeConclusion(x)) {
          x.caseOnly = true;
          x.caseReason = "privacy";
        }
        // Local provenance only. wire() projects an explicit field list.
        return { ...x, refs: [...refs] };
      }
      const current = await restore(j, c, events);
      async function finishCandidate(result) {
        const cursor = j.cursor + 1;
        await update({
          ...clean,
          cursor,
          groupDigest: null,
          pageCount: 0,
          verdicts: [],
          opId: null,
          results: [...j.results, result],
          requiresVerification:
            cursor < j.candidates.length || hasVerification(j),
          state:
            cursor < j.candidates.length
              ? "queued"
              : j.gap
                ? "pending"
                : "done",
          reason: cursor === j.candidates.length ? j.gap : null,
        });
        if (finished(j) && j.results.some((r) => r.association))
          associateProjects();
      }
      // Local source restrictions cannot be overridden by a second model.
      // Retain the case and exact spans, with no external verification.
      if (current.caseOnly) {
        await finishCandidate({
          operation: "unchanged",
          caseId: c.caseId,
          caseOnly: true,
          reason: current.caseReason ?? "unverified",
          dependencies: [...dependencies.keys()],
        });
        return;
      }
      // Only review the statement itself. Work-level history and write
      // permissions cannot establish a future project's target or version.
      const unbound =
        current.referenceOnly && unboundDirectory(j, events[c.index].directory);
      let evidence;
      try {
        evidence = unbound
          ? { old: [], targetId: targetIdFor(current), baseVersion: 0 }
          : await compare(
              ctx,
              j,
              c,
              current,
              rows,
              usable,
              restore,
              readComparison,
              checkAssociation,
            );
      } catch (error) {
        if (!(error instanceof RetiredEvidence)) throw error;
        await finishCandidate({
          operation: "unchanged",
          caseOnly: true,
          caseId: c.caseId,
          reason: "previousProtocol",
          dependencies: [...dependencies.keys()],
        });
        return;
      }
      if (
        evidence.occupied ||
        (current.projectReviewOnly &&
          (evidence.baseVersion !== 0 || (!unbound && !j.projectId)))
      ) {
        await finishCandidate({
          caseOnly: true,
          operation: "unchanged",
          reason:
            evidence.occupied || evidence.baseVersion !== 0
              ? "targetExists"
              : "scope",
          caseId: c.caseId,
          dependencies: [...dependencies.keys()],
        });
        return;
      }
      const { old, targetId, baseVersion, prior } = evidence;
      let group;
      try {
        // Only the host can request a different instruction. No new field
        // goes to the processor, and receipt or answer rules stay identical.
        const additionalSubject =
          usesAdditionalSubject(j.extractorVersion) &&
          current.requireWitness === true &&
          current.projectReviewOnly === true &&
          current.kind === "standard" &&
          baseVersion === 0 &&
          old.length === 0 &&
          postposedClaim(current.quote);
        group = verificationPages(
          {
            ...wire(current),
            reviewMode: unbound ? "semanticOnly" : "compare",
          },
          old.map(wire),
          targetId,
          baseVersion,
          inputLimit(plan, "verify"),
          additionalSubject,
        );
      } catch (error) {
        if (error.code !== "oversize" && error.code !== "private") throw error;
        await finishCandidate({
          operation: "unchanged",
          caseId: c.caseId,
          caseOnly: true,
          reason: error.code === "private" ? "privacy" : "fragment",
          dependencies: [...dependencies.keys()],
        });
        return;
      }
      // These are stable local plans, before per-request pseudonymization.
      const digest = fingerprint(
        promptVersion,
        b.grant.grantRev,
        plan.key,
        [...dependencies.values()].map((r) => [
          r.jobId,
          r.eventDigest,
          r.sourceRev,
          r.grantRev,
        ]),
        group.map((p) => hash(p.text)),
      );
      let verdicts = j.groupDigest === digest ? j.verdicts : [];
      const sources = new Map([
        ["c", current.refs],
        ...old.map((x) => [x.ref, x.refs]),
      ]);
      // Continue in the same abortable task. Each completed page has its
      // own journal checkpoint, so preemption never resends accepted pages.
      while (verdicts.length < group.length) {
        const page = group[verdicts.length];
        const refs = new Set(page.refs.flatMap((ref) => sources.get(ref)));
        const { patch, result, timing } = await call(
          page.text,
          (v) =>
            parseVerification(
              v,
              page,
              ctx.analyzeLearning?.numbered === true,
              current.requireWitness ? current.quote : undefined,
            ),
          refs,
        );
        verdicts = [...verdicts, result];
        await savePage(
          {
            ...patch,
            groupDigest: digest,
            verdicts,
            pageCount: group.length,
          },
          timing,
        );
      }
      if (group.length > 1) await recheck();
      // The last response cannot write through an intervening edit or another producer.
      const target =
        !unbound && store()?.detail ? await store().detail(targetId) : prior;
      if (
        (target?.version ?? 0) !== (prior?.version ?? 0) ||
        target?.digest !== prior?.digest
      )
        fail("version");
      const verdict = adjudicate(current, old, verdicts);
      const deps = [...dependencies.values()];
      // Attribute a refusal from host checks only. Never retain returned
      // fragments or explanations, including when only one page failed.
      let refusal;
      if (verdict.reason === "typeDisagreement")
        refusal = verdicts.some((v) => v.basis == null)
          ? "classificationMissing"
          : "typeDisagreement";
      else if (
        current.requireWitness &&
        verdicts.some((v) => v.witness !== true)
      )
        refusal = "witnessMismatch";
      else if (verdict.reason === "contextUnclear") refusal = "contextUnclear";
      else if (
        verdicts.some((v) => v.complete === false) ||
        (current.projectBasis && verdict.operation === "unchanged")
      )
        refusal = "notSupported";
      if (refusal) {
        await finishCandidate({
          caseOnly: true,
          operation: "unchanged",
          caseId: c.caseId,
          reason: refusal,
          dependencies: deps.map((d) => d.jobId),
        });
        return;
      }
      let result = {
        operation: verdict.operation,
        // An explicitly endorsed no-op may be compared later, even when
        // it did not write a new version. It is never an independent vote.
        ...(current.explicit &&
          verdict.operation === "unchanged" &&
          verdicts.every(
            (v) => v.operation === "unchanged" && v.agrees && !v.oppose.length,
          ) && { confirmedUnchanged: true }),
        reason:
          verdict.operation === "conflict"
            ? "conflict"
            : verdicts.some((v) => !v.agrees || v.operation === "reject")
              ? "review"
              : "unchanged",
        caseId: c.caseId,
        dependencies: deps.map((d) => d.jobId),
      };
      if (unbound) {
        await finishCandidate(
          awaitingProject(j, b, {
            current,
            result,
            rootRefs: unbound,
            verdict,
            verdicts,
            now: now(),
          }),
        );
        return;
      }
      if (verdict.operation !== "unchanged") {
        const input = contribution(j, b, current, c, verdict, evidence, deps);
        if (
          current.projectReviewOnly &&
          (!input || !associations.vacant(input))
        ) {
          await finishCandidate({
            ...result,
            caseOnly: true,
            reason: input ? "targetUnavailable" : "notSupported",
            operation: "unchanged",
          });
          return;
        }
        if (input) {
          await recheck();
          await update({ state: "committing", opId: input.opId });
          checkGrants();
          requireThat(store()?.commit, "storage");
          for (const dep of deps) remember(dep, evidencePages.get(dep.jobId));
          const saved = await withStore(() =>
            store().commit(input, async () => {
              await recheck();
              return !current.projectReviewOnly || associations.vacant(input);
            }),
          );
          guard();
          result = {
            ...result,
            opId: input.opId,
            itemId: targetId,
            version: saved.version,
            maturity: input.item.maturity,
            reason: input.conflict
              ? "conflict"
              : input.item.maturity === "active"
                ? undefined
                : !current.explicit && c.scope === "project" && !j.projectId
                  ? "scope"
                  : current.independent
                    ? "independence"
                    : "limited",
            operation: input.conflict
              ? "conflict"
              : baseVersion === 0
                ? "created"
                : input.relation === "support"
                  ? "merged"
                  : "updated",
          };
        } else result.operation = "unchanged";
      }
      await finishCandidate(result);
    } catch (err) {
      if (
        signal.aborted ||
        closed(batches.get(j.batchId)) ||
        stopped ||
        token.stale
      )
        return;
      if (batches.get(j.batchId)?.state === "paused" && j.scanner) {
        await saveJob({
          ...j,
          state: token.sent ? "pending" : "queued",
          reason: token.sent ? "unknown" : null,
        });
        return;
      }
      const reason = errorCode(err, token.sent);
      // An authorization or receipt mismatch is still a possible send. A
      // confirmed quota refusal, a matched malformed reply, or an explicit
      // negative transport receipt already has its own retry policy.
      const unresolved =
        token.sent &&
        !err?.notSent &&
        err?.delivery !== "not_sent" &&
        reason !== "quota" &&
        !(reason === "format" && token.matched);

      const formatErrors = (j.formatErrors ?? 0) + Number(reason === "format");
      const retry =
        reason === "quota"
          ? Number(err.resetAt ?? err.retryAt)
          : (reason === "transient" ||
                reason === "authTimeout" ||
                (reason === "format" && formatErrors < 2) ||
                reason === "version") &&
              Math.max(j.attempts, j.failures ?? 0) < 3
            ? now() +
              (Math.max(j.attempts, j.failures ?? 0) <= 1 ? 5000 : 30000)
            : 0;
      const retryAt =
        !unresolved && retry > now() && Number.isFinite(retry) ? retry : null;
      if (reason === "quota" && plan) {
        const key = quotaKey(plan);
        const old = db.get(key);
        if (!old?.blocked || old.retryAt !== retryAt)
          await save(key, { blocked: true, retryAt, rev: old?.rev });
      }
      const state = retryAt
        ? "queued"
        : [
              "private",
              "protocol",
              "grant",
              "quota",
              "unknown",
              "otherPage",
              "blocked",
              "missing",
              "binding",
              "oversize",
              "edited",
              "unsupported",
            ].includes(reason)
          ? "pending"
          : "failed";
      if (signal.aborted || token.stale) return;
      await track(
        saveJob({
          ...j,
          state,
          unresolvedSource: unresolved
            ? fingerprint(j.sourceRef)
            : !token.sent
              ? j.unresolvedSource
              : undefined,
          timeoutPhase,
          reason:
            retryAt && reason === "authTimeout"
              ? "authWaiting"
              : !retryAt && reason === "transient"
                ? "unavailable"
                : reason,
          formatErrors,
          retryAt,
          failures: (j.failures ?? 0) + 1,
        }),
      );
      if (reason === "source")
        await invalidateSource(j.sourceRef, j.sourceRev, reason);
    }
  }

  async function feedback(j) {
    for (const a of j.anchors) {
      if (!a.proof && !a.corrects) continue;
      for (const old of rows.values()) {
        if (
          !usable(old) ||
          !finished(old) ||
          !old.candidates.length ||
          old.jobId === j.jobId
        )
          continue;
        const affected =
          old.cases.some(
            (c) =>
              old.live &&
              j.live &&
              old.workId === j.workId &&
              matchesDecisionProof(c, a),
          ) ||
          (a.corrects &&
            old.sessionKey === j.sessionKey &&
            old.anchors.some((e) => fingerprint(e.eventId) === a.corrects));
        if (!affected) continue;
        if (a.corrects || a.proof?.result !== "passed") {
          await store()?.invalidateSource(
            old.sourceRef,
            old.sourceRev,
            "correction",
          );
          retired.add(old.jobId);
          await saveJob({
            ...old,
            invalid: true,
            state: "skipped",
            reason: "source",
          });
        } else await requeue(old);
      }
    }
  }
  // Revoking another source invalidates dependent verdicts. It grants no
  // permission to repeat a request that might already have been delivered.
  const requeue = (j) => {
    // Requeue resets every result and resends the page. A later contribution
    // being withdrawn cannot authorize replay of a local project decision.
    const owner = batches.get(j.batchId);
    if (j.results.some((r) => r.association) || !canContinue(j, owner)) return;
    const unknown = j.reason === "unknown" || !!pendingDispatch(j);
    return saveJob({
      ...j,
      state: unknown ? "pending" : "queued",
      stage: "verify",
      cursor: 0,
      results: [],
      verdicts: [],
      groupDigest: null,
      recompute: true,
      attempts: 0,
      reason: unknown ? "unknown" : null,
      retryAt: null,
    });
  };
  // The scheduler runs separately from controls. A queued preflight must
  // not start again while its cancellation or replacement grant is saving.
  const changing = new Set();
  async function changeBatch(id, reason, persist) {
    requireThat(!changing.has(id), "blocked");
    changing.add(id);
    try {
      await halt(id, reason);
      await persist();
    } finally {
      changing.delete(id);
    }
  }
  function halt(id, reason) {
    const t = active;
    if (!t || (id && t.batchId !== id)) return;
    t.stale = true;
    t.controller.abort(Error(reason));
    return t.writing;
  }
  async function invalidateSource(sourceRef, sourceRev, reason) {
    const changed = [...rows.values()].filter(
      (j) =>
        !j.invalid &&
        j.sourceRef === sourceRef &&
        (sourceRev == null || j.sourceRev === sourceRev),
    );
    for (const j of changed) {
      retired.add(j.jobId);
      verified.delete(j.jobId);
      await halt(j.batchId, reason);
    }
    const target = store();
    if (!changed.length && target?.sourceInvalid?.(sourceRef, sourceRev))
      return;
    const mark = target?.invalidateSource(sourceRef, sourceRev, reason);
    // A T6 reread can discover a rewrite while T5 owns its serial writer.
    // Invalidate synchronously. Wait for cleanup outside the writer callback.
    if (insideStore) {
      const task = Promise.resolve(mark).then((result) =>
        retire(changed, result),
      );
      cleanupTasks.add(task);
      task
        .catch(() => {
          storageError = reasonText.storage;
          notify();
        })
        .finally(() => cleanupTasks.delete(task));
      return;
    }
    return retire(changed, await mark);
  }
  async function retire(changed, result) {
    for (const row of changed)
      await saveJob({
        ...rows.get(row.jobId),
        state: "skipped",
        invalid: true,
        reason: "source",
      });
    await rebuild(changed, result?.affected);
    return result;
  }
  async function rebuild(changed, affected = []) {
    const ids = new Set(changed.map((j) => j.jobId));
    const targets = new Map();
    for (const r of affected)
      targets.set(r.itemId, Math.max(targets.get(r.itemId) ?? 0, r.version));
    for (const j of changed)
      for (const r of j.results)
        if (r.itemId && !targets.has(r.itemId))
          targets.set(r.itemId, r.version);
    for (const [id, version] of targets) {
      const key = "episodeInvalidVersion:" + id;
      const old = db.get(key);
      if (!old || old.version < version)
        await save(key, { version, rev: old?.rev });
    }
    for (const j of rows.values()) {
      if (
        !usable(j) ||
        ids.has(j.jobId) ||
        !j.extracted ||
        !j.candidates.length
      )
        continue;
      if (
        j.results.some(
          (r) =>
            targets.has(r.itemId) || r.dependencies?.some((id) => ids.has(id)),
        )
      ) {
        await requeue({ ...j, invalidVersions: [...targets] });
      }
    }
    wake();
  }
  async function revokeBatch(id) {
    const b = batches.get(id);
    if (b.state === "revoked") return true;
    withheld.add(id);
    await halt(id, "withdraw");
    const pending =
      b.state === "revoking"
        ? b
        : await saveBatch({ ...b, state: "revoking", epoch: b.epoch + 1 });
    const changed = members(id);
    const result = await store()?.invalidateBatch(id, "withdraw");
    for (const j of changed) {
      if (!j.sourceRef) continue;
      const key = "episodeWithdrawn:" + fingerprint(j.sourceRef);
      await save(key, { rev: db.get(key)?.rev, withdrawnAt: now() });
      verified.delete(j.jobId);
    }
    if (result?.complete === false) return false;
    await rebuild(changed, result?.affected);
    for (const j of changed)
      await saveJob({
        jobId: j.jobId,
        batchId: id,
        sessionKey: j.sessionKey,
        rev: j.rev,
        state: "skipped",
        reason: "withdrawn",
        unresolvedSource: pendingDispatch(j),
        anchors: [],
        cases: [],
        candidates: [],
        results: [],
        audits: [],
        invalid: true,
      });
    await saveBatch({
      ...pending,
      grant: null,
      originalGrant: undefined,
      state: "revoked",
    });
    return true;
  }
  // Bind the warning to the exact retryable rows shown when it opened.
  // A fixed count is insufficient: another task can replace one in the list.
  function retryPlan(b, jobs, onlyAuth = false) {
    const list = jobs.filter(
      (j) =>
        !j.invalid &&
        j.jobId !== active?.jobId &&
        j.state !== "sending" &&
        (onlyAuth
          ? j.reason === "authTimeout" &&
            j.state === "failed" &&
            !j.retryAt &&
            !pendingDispatch(j)
          : ![
              "gap",
              "missing",
              "private",
              "protocol",
              "otherPage",
              "authWaiting",
            ].includes(j.reason) &&
            (j.reason !== "authTimeout" || !!pendingDispatch(j)) &&
            (["pending", "failed"].includes(j.state) || j.retryAt)) &&
        canContinue(j, b),
    );
    const unknownCount = list.filter(
      (j) => j.reason === "unknown" || pendingDispatch(j),
    ).length;
    const retryScope = list.length
      ? fingerprint(
          b.batchId,
          b.rev,
          b.epoch,
          b.grant?.grantRev,
          b.processorPlan,
          list.map((j) => [
            j.jobId,
            j.rev,
            j.stage,
            j.reason,
            j.cursor,
            j.session,
          ]),
        )
      : undefined;
    return { list, retryScope, retryCount: list.length, unknownCount };
  }
  async function control({ batchId: id, action, confirm, epoch, retryScope }) {
    const b = batches.get(id);
    requireThat(b, "missing");
    if (action === "status") return status(b);
    if (action === "impact")
      return {
        affected: new Set(
          (store()?.affectedByBatch(id) ?? []).map((r) => r.itemId),
        ).size,
      };
    if (action === "revoke") {
      requireThat(confirm === true, "grant");
      return revokeBatch(id);
    }
    requireThat(!closed(b) && b.state !== "cancelled", "grant");
    if (action === "pause") await saveBatch({ ...b, state: "paused" });
    else if (action === "cancel") {
      await changeBatch(id, "cancel", () =>
        saveBatch({ ...b, epoch: b.epoch + 1, state: "cancelled" }),
      );
      for (const j of members(id))
        if (!finished(j))
          await saveJob({
            ...j,
            state: "skipped",
            reason: "cancelled",
            unresolvedSource: pendingDispatch(j),
          });
    } else if (["resume", "retry", "retryAuth"].includes(action)) {
      if (action !== "resume") {
        const onlyAuth = action === "retryAuth";
        if (onlyAuth) requireThat(b.state === "running", "grant");
        const {
          list,
          retryScope: current,
          unknownCount,
        } = retryPlan(b, members(id), onlyAuth);
        if (onlyAuth) requireThat(list.length > 0, "missing");
        else {
          if (unknownCount) {
            requireThat(confirm === true && retryScope === current, "unknown");
            // Confirmation belongs to this task. It neither authorizes
            // a different source nor revives an expired processing grant.
            for (const j of list) {
              if (!pendingDispatch(j) && j.reason !== "unknown") continue;
              requireThat(!deliveryBlocked(j.sourceRef, j.jobId), "unknown");
              checkAccess(j, b, j.stage);
            }
          }
          if (retryScope !== undefined)
            requireThat(retryScope === current, "version");
        }
        if (!list.length) {
          requireThat(
            !members(id).some((j) => pendingDispatch(j) && !canContinue(j, b)),
            "unknown",
          );
          return true;
        }
        if (b.processorPlan && list.some((j) => j.reason === "quota")) {
          const key = quotaKey(b.processorPlan),
            old = db.get(key);
          if (old) await save(key, { rev: old.rev, blocked: false });
        }
        for (const j of list)
          await saveJob({
            ...j,
            unresolvedSource: pendingDispatch(j) ?? undefined,
            timeoutPhase: undefined,
            state: "queued",
            attempts: 0,
            failures: 0,
            formatErrors: 0,
            retryAt: null,
            reason: null,
          });
        if (onlyAuth) {
          wake();
          return true;
        }
        storageError = "";
      }
      if (action === "resume" && epoch != null && epoch !== b.epoch) {
        // A scanner pause/resume advances its range epoch, not the grant.
        // Only move jobs that belonged to the immediately preceding epoch.
        requireThat(
          b.scanner &&
            epoch > b.epoch &&
            db.get("rangeBatch:" + id)?.epoch === epoch,
          "grant",
        );
        for (const j of jobsToAdvance(b)) await saveJob({ ...j, epoch });
      }
      await saveBatch({
        ...b,
        state: "running",
        epoch: action === "resume" ? (epoch ?? b.epoch) : b.epoch,
      });
    } else fail("grant");
    wake();
    return true;
  }
  async function supplement(id, g) {
    const b = batches.get(id),
      grant = freezeGrant(g);
    requireThat(
      !closed(b) &&
        b.state !== "cancelled" &&
        grant.grantRev > b.grant.grantRev,
      "grant",
    );
    await changeBatch(id, "grant", async () => {
      const epoch = b.scanner ? b.epoch : b.epoch + 1;
      const jobs = jobsToAdvance(b);
      await saveBatch({
        ...b,
        grant,
        epoch,
        supplemented: true,
        originalGrant: b.supplemented ? b.originalGrant : b.grant,
      });
      for (const j of jobs) {
        if (["done", "skipped", "local"].includes(j.state)) continue;
        const resume =
          ["blocked", "grant"].includes(j.reason) || j.state === "sending";
        const pending = pendingDispatch(j);
        await saveJob({
          ...j,
          epoch,
          grantRev: grant.grantRev,
          groupDigest: null,
          ...(pending
            ? { state: "pending", reason: "unknown", unresolvedSource: pending }
            : resume
              ? { state: "queued", reason: null }
              : {}),
        });
      }
    });
    wake();
  }
  function status(b) {
    const jobs = members(b.batchId);
    const counts = learningProgress(b, jobs);
    const { retryScope, retryCount, unknownCount } = retryPlan(b, jobs);
    const breakdown = learningBreakdown(closed(b) ? [] : jobs);
    if (
      b.scanner &&
      scanner.ready &&
      b.selectedCount > new Set(jobs.map((j) => j.sessionKey)).size
    ) {
      const p = ctx.transcriptScanner.status(b.batchId).progress;
      Object.assign(counts, {
        processed: p.processed,
        located: p.located,
        analyzed: p.analyzed,
        pending: p.pending,
        processing: p.running,
        failed: p.failed,
        skipped: p.skipped,
      });
    }
    const inFlight = active?.batchId === b.batchId ? active : null;
    const plan = b.processorPlan;
    const pending = jobs.find((j) => j.reason);
    const state =
      b.state === "paused" && inFlight
        ? "pausing"
        : b.state !== "running"
          ? b.state
          : inFlight
            ? "running"
            : counts.processed === counts.total
              ? "done"
              : !counts.processing
                ? plan
                  ? "partial"
                  : "local"
                : "queued";
    const blocked =
      storageError ||
      suspended ||
      (front ? "foreground" : "") ||
      ([
        "paused",
        "pausing",
        "cancelled",
        "revoked",
        "revoking",
        "local",
      ].includes(state)
        ? state
        : null) ||
      (pending && (!counts.processing || pending.retryAt > now())
        ? pending.reason
        : null);
    const unstarted = jobs.filter(
      (j) => j.state === "queued" && j.jobId !== inFlight?.jobId,
    );
    const extract = unstarted.reduce(
      (n, j) => n + (j.stage === "extract" ? j.pages.length - j.cursor : 0),
      0,
    );
    const verify = unstarted.reduce(
      (n, j) =>
        n +
        (j.stage === "verify"
          ? j.candidates.length -
            j.cursor +
            Math.max(0, (j.pageCount ?? 0) - (j.verdicts?.length ?? 0) - 1)
          : 0),
      0,
    );
    const eta = estimateLearning({
      samples: plan ? db.get(timingKey(plan))?.rows : [],
      now: now(),
      extract,
      verify,
      unlocated: unstarted
        .filter((j) => j.stage === "locate")
        .map((j) => j.band),
      pendingCandidates: verify > 0,
      blocked,
      done: state === "done",
      inflight:
        inFlight && inFlight.stage !== "locate"
          ? { stage: inFlight.stage, elapsedMs: now() - inFlight.started }
          : null,
    });
    return {
      ...counts,
      learningBreakdown: breakdown,
      caseOnly: breakdown.caseOnly + breakdown.unverified,
      localOnly: jobs.reduce((n, j) => n + (j.withheld?.length ?? 0), 0),
      id: b.batchId,
      liveWorkId: b.live ? jobs[0]?.workId : undefined,
      batchId: b.batchId,
      rev: b.rev,
      state,
      status: state,
      stage: inFlight?.stage ?? unstarted[0]?.stage,
      processorPlan: plan
        ? {
            agent: plan.agent,
            accountRef: plan.accountRef.slice(0, 6) + "…",
            extract: { ...plan.extract },
            verify: { ...plan.verify },
          }
        : null,
      createdAt: b.createdAt,
      elapsedMs: jobs.reduce((n, j) => n + (j.elapsedMs ?? 0), 0),
      eta,
      retryAt: pending?.retryAt,
      reason: storageError ? "storage" : (pending?.reason ?? ""),
      reasonText: storageError || reasonText[pending?.reason] || "",
      reasonCode: pending?.reason,
      ...(retryScope && { retryScope, retryCount, unknownCount }),
      background: inFlight ? 1 : 0,
      rangeKind: b.rangeKind,
      sourceCount: new Set(jobs.map((j) => j.source)).size,
      issues: jobs
        .filter((j) => j.reason)
        .map((j) => ({
          jobId: j.jobId,
          reason: j.reason,
          retryAt: j.retryAt,
          stage: j.stage,
          ...(pendingDispatch(j) && { deliveryUnknown: true }),
          ...(j.timeoutPhase && { timeoutPhase: j.timeoutPhase }),
        })),
    };
  }
  const snapshot = () => ({
    learningActive: !!active && !active.stale,
    learningBatches: [...batches.values()]
      .map(status)
      .sort((a, b) => b.createdAt - a.createdAt),
  });
  async function pump() {
    while (!stopped && !front && !suspended && !storageError) {
      if (associationRequested && !onlineRequested) {
        associationRequested = false;
        await associations.run();
        continue;
      }
      if (!onlineRequested) break;
      const list = [...rows.values()].filter(
        (j) =>
          (j.state === "queued" ||
            (j.state === "pending" &&
              j.reason === "otherPage" &&
              !deliveryBlocked(j.sourceRef, j.jobId))) &&
          usable(j) &&
          !changing.has(j.batchId) &&
          !withheld.has(j.batchId) &&
          batches.get(j.batchId).state === "running" &&
          (!j.scanner || scanner.ready),
      );
      const row = next(list.filter((j) => !(j.retryAt > now())));
      if (!row) {
        onlineRequested = false;
        const retryAt = Math.min(...list.map((j) => j.retryAt).filter(Boolean));
        if (Number.isFinite(retryAt)) {
          clearTimeout(alarm);
          alarm = setTimeout(
            wake,
            Math.max(1, Math.min(2147483647, retryAt - now())),
          );
          alarm.unref();
        }
        continue;
      }
      const token = {
        jobId: row.jobId,
        batchId: row.batchId,
        stage: row.stage,
        started: now(),
        controller: new AbortController(),
      };
      active = token;
      notify();
      try {
        await runTask(row, token);
        const j = rows.get(row.jobId);
        if (
          (!token.stale || j.invalid) &&
          row.scanner &&
          j.state !== "queued" &&
          canContinue(j, batches.get(row.batchId)) &&
          batches.get(row.batchId).state === "running"
        ) {
          try {
            await scanner.settle(
              j,
              members(row.batchId),
              batches.get(row.batchId),
            );
          } catch {
            if (!token.stale && batches.get(row.batchId).state === "running")
              throw Error("checkpoint");
          }
        }
      } finally {
        active = null;
        notify();
      }
    }
  }
  function wake() {
    onlineRequested = true;
    startWorker();
  }
  function startWorker() {
    if (!worker && !stopped)
      worker = Promise.resolve()
        .then(pump)
        .catch(() => {
          storageError = reasonText.storage;
          notify();
        })
        .finally(() => {
          worker = null;
          if (
            (associationRequested || onlineRequested) &&
            !front &&
            !suspended &&
            !storageError
          )
            startWorker();
        });
  }
  async function foreground(fn, { serial = true } = {}) {
    requireThat(!front, "blocked");
    front = new AbortController();
    const settled = Promise.withResolvers();
    front.settled = settled.promise;
    const token = active;
    const finishing = serial && halt(null, "foreground");
    const timeout = AbortSignal.timeout(8000);
    const signal = AbortSignal.any([front.signal, timeout]);
    try {
      const result = Promise.resolve().then(() => fn(signal));
      return await Promise.race([
        result,
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        ),
      ]);
    } finally {
      try {
        if (token?.stale) {
          if (finishing) await finishing;
          const j = rows.get(token.jobId);
          if (
            j.state === "sending" &&
            usable(j) &&
            ["running", "paused"].includes(batches.get(j.batchId).state)
          ) {
            const unsent =
              notReleased.has(j) ||
              (await ctx.reconcileLearning?.(j.session)) === "not_sent";
            await saveJob({
              ...j,
              state: unsent ? "queued" : "pending",
              reason: unsent ? null : "unknown",
            });
          }
        }
      } finally {
        front = null;
        wake();
        settled.resolve();
      }
    }
  }
  // Only the operation pinned by this cursor can finish an ordinary write.
  // Check the same tuple as contribution(), never search by item or case.
  function matchesCommit(j, op) {
    const c = j.candidates[j.cursor];
    return (
      j.stage === "verify" &&
      j.results.length === j.cursor &&
      c?.caseId &&
      op.automatic &&
      op.opId === j.opId &&
      op.batchId === j.batchId &&
      op.grantRev === j.grantRev &&
      op.evidenceRefs.includes(j.jobId) &&
      op.caseIds?.includes(c.caseId) &&
      op.opId ===
        fingerprint(
          op.itemId,
          op.baseVersion,
          op.evidenceRefs,
          c.caseId,
          c.action,
          op.relation,
        )
    );
  }
  // Sibling jobs supply context, never the scanner write itself. Match a
  // settled result or the one cursor whose confirmation raced shutdown.
  function scannerWrite(j, op) {
    if (!j?.scanner || j.batchId !== op.batchId || j.grantRev !== op.grantRev)
      return false;
    // The first work-scoped format has no per-candidate stamp or session
    // token. Require both stage records, a matching original operation and
    // the original checked work reference. Never use this for project scope.
    if (j.extractorVersion === "episode-3.3.0" && workReference(j, op))
      return (
        Array.isArray(j.audits) &&
        ["extract", "verify"].every((stage) =>
          j.audits.some((a) => a?.stage === stage),
        )
      );
    const plan = batches.get(j.batchId)?.processorPlan;
    if (matchesCommit(j, op))
      return (
        matchesAnswer(j, j.candidates[j.cursor]) &&
        hasLearningReceipts(j, j.cursor, plan)
      );
    return j.results.some((r, i) => {
      const c = j.candidates[i];
      if (
        !matchesAnswer(j, c) ||
        !op.caseIds?.includes(c.caseId) ||
        r.caseId !== c.caseId ||
        !hasLearningReceipts(j, i, plan)
      )
        return false;
      if (
        r.association?.opId === op.opId &&
        j.extractorVersion === promptVersion
      )
        return true; // proofFor and associations.verify revalidate the intent.
      return (
        !r.caseOnly &&
        r.opId === op.opId &&
        r.itemId === op.itemId &&
        r.version === op.version &&
        op.opId ===
          fingerprint(
            op.itemId,
            op.baseVersion,
            op.evidenceRefs,
            c.caseId,
            c.action,
            op.relation,
          )
      );
    });
  }
  // One source can contain several distinct decisions. Recover exactly
  // the earlier items used to compare this proposal. Later siblings and
  // the current index must never change what the original reviewer saw.
  function confirmsReference(j, owner, op, events) {
    const i =
      j.opId === op.opId
        ? j.cursor
        : j.results.findIndex((r) => r.opId === op.opId);
    const c = j.candidates[i];
    if (!matchesAnswer(j, c)) return false;
    const x = materialize(j, c, events);
    if (x.caseOnly || !x.explicit || x.kind !== op.kind || x.scope !== op.scope)
      return false;
    const targetId = targetIdFor(x);
    const old = [],
      seen = new Set();
    for (const { other, key } of relatedOnPage(j, i, c, x, targetId)) {
      if (seen.has(key)) continue;
      if (!matchesAnswer(j, other)) return false;
      const question = j.cases.find((r) => r.caseId === other.caseId)?.question;
      if (question && question.jobId !== j.jobId) return false;
      const prev = materialize(
        j,
        other,
        events,
        question && events[question.index],
      );
      if (
        prev.scope !== x.scope ||
        prev.kind !== x.kind ||
        prev.caseOnly ||
        !safeConclusion(prev)
      )
        continue;
      old.push(wire({ ...prev, ref: "o" + old.length }));
      seen.add(key);
    }
    const pages = verificationPages(
      { ...wire(x), reviewMode: "compare" },
      old,
      targetId,
      0,
      inputLimit(owner.processorPlan, "verify"),
      !old.length &&
        usesAdditionalSubject(j.extractorVersion) &&
        x.projectReviewOnly === true &&
        x.kind === "standard" &&
        x.requireWitness === true &&
        postposedClaim(x.quote),
    );
    if (
      !pages.length ||
      !pages.every((page) =>
        hasLearningReceipts(j, i, owner.processorPlan, hash(page.text)),
      )
    )
      return false;
    const input = contribution(
      j,
      owner,
      x,
      c,
      { operation: "support", maturity: "active", caseIds: [c.caseId] },
      { targetId, baseVersion: 0 },
      [j],
    );
    return (
      !!input && input.opId === op.opId && fingerprint(input) === op.inputDigest
    );
  }
  const previousCheck = ctx.verifyCognitiveContribution;
  ctx.verifyCognitiveContribution = async (op) => {
    const batch = batches.get(op.batchId);
    if (!batch) return previousCheck?.(op) ?? false;
    if (typeof op.opId !== "string" || !op.opId.trim()) return false;
    const confirmed = op.state === "confirmed";
    const pending = op.state === "intent" || op.state === "quarantined";
    const signal = new AbortController().signal;
    if (confirmed || pending) {
      const saved = db.get("cognitive:op:" + hash(op.opId));
      if (
        saved?.state !== op.state ||
        saved.rev !== op.rev ||
        saved.inputDigest !== op.inputDigest ||
        saved.referenceOnly !== op.referenceOnly ||
        saved.batchId !== op.batchId ||
        saved.grantRev !== op.grantRev
      )
        return false;
    }
    if (
      confirmed &&
      batch.scanner &&
      !op.evidenceRefs.some((id) => scannerWrite(rows.get(id), op))
    )
      return false;
    let bound = confirmed;
    for (const id of op.evidenceRefs) {
      const j = rows.get(id);
      if (!usable(j) || (j.scanner && !scanner.ready)) return false;
      const owner = batches.get(j.batchId);
      // Cached source bytes cannot authorize a write. Check every dependency
      // under the committing batch as well as its own original grant.
      if (!confirmed) checkAccess(j, batch, "verify", signal);
      else if (!sourceProtocol(j, owner, j.extractorVersion, true))
        return false;
      if (
        j.directoryBound &&
        !j.projectId &&
        op.scope?.startsWith("project/")
      ) {
        const proof = proofFor(j, op);
        if (!proof || !(await associations.verify(j, owner, proof)))
          return false;
        // Provisional association checks its own unpublished local intent.
        if (proof === op) return op.evidenceRefs.length === 1;
        continue;
      }
      // Earlier recovery could persist queued + opId before confirming.
      // Association intents use proofFor instead.
      if (!bound && j.batchId === op.batchId && j.grantRev === op.grantRev) {
        bound = pending
          ? ["committing", "queued"].includes(j.state) &&
            j.reason !== "unknown" &&
            !pendingDispatch(j) &&
            matchesCommit(j, op)
          : op.state == null &&
            j.results.some(
              (r) => r.opId === op.opId && r.itemId === op.item?.itemId,
            );
      }
      const retired = confirmed && j.extractorVersion !== promptVersion;
      // A verified sibling cannot authorize a different candidate on this
      // page. Recheck the precise cases cited by a saved receipt or intent.
      const cross = hasScanQuestions(j);
      const direct =
        confirmed &&
        j.scanner &&
        j.projectId &&
        op.scope === "project/" + j.projectId &&
        op.maturity === "active" &&
        op.relation === "create" &&
        op.caseIds?.length === 1 &&
        usesAdditionalSubject(j.extractorVersion) &&
        !op.baseVersion &&
        op.evidenceRefs.length === 1;
      if (pending || retired || cross || direct || !verified.has(id)) {
        const events = await read(
          j,
          confirmed ? owner : batch,
          confirmed ? null : "verify",
          signal,
          { readOnly: retired || (confirmed && cross) || workReference(j, op) },
        );
        if (direct && !confirmsReference(j, owner, op, events)) return false;
        if (cross) {
          const questions = await scanQuestions(j, (source) => {
            if (!confirmed) checkAccess(source, batch, "verify", signal);
            return readSealed(source, signal);
          });
          const hidden = exposedAnswers(j, events, questions);
          if (
            j.candidates.some(
              (c, i) =>
                hidden.has(c.index) &&
                (op.caseIds?.includes(c.caseId) ||
                  j.results[i]?.opId === op.opId ||
                  (j.opId === op.opId && i === j.cursor)),
            )
          )
            return false;
        }
        remember(j, events);
      }
    }
    return bound && ctx.cognitiveSourceActive(op);
  };
  // A crash can precede the store's first intent. Any outstanding write
  // citing this job vetoes a retry, never supplies a replacement opId.
  function beforeIntent(j) {
    const ledger = store();
    const outstanding = (op) =>
      op.evidenceRefs.includes(j.jobId) &&
      !j.results.some((r) => r.opId === op.opId);
    return (
      j.stage === "verify" &&
      typeof j.opId === "string" &&
      j.opId.trim() &&
      ledger?.status?.pending?.some(outstanding) === false &&
      ledger.affectedByBatch?.(j.batchId).some(outstanding) === false
    );
  }
  const waitingForScanner = new Set();
  async function recover(scanning = false) {
    for (const b of batches.values())
      if (b.state === "revoking") await revokeBatch(b.batchId);
    // Revalidation can confirm a replaced file. Keep the job off the queue
    // until we have read its final receipt, including after a second crash.
    const confirmed = new Map();
    const deferred = !scanning && associations.hasPendingIntent();
    if (batches.size && !deferred)
      await withStore(() =>
        store()?.revalidate?.(async (op) => {
          const valid = await ctx.verifyCognitiveContribution(op);
          if (valid && op.state === "confirmed") confirmed.set(op.opId, op.rev);
          return valid;
        }),
      );
    for (let j of rows.values()) {
      // Park queued scanner writes before connectScanner makes them runnable.
      const queuedCommit = j.state === "queued" && j.opId;
      if (scanning) {
        if (!j.scanner && !waitingForScanner.delete(j.jobId)) continue;
      } else if (j.scanner && !queuedCommit) continue;
      if (
        j.scanner &&
        j.invalid &&
        j.state === "skipped" &&
        batches.get(j.batchId)?.state === "running" &&
        canContinue(j, batches.get(j.batchId))
      ) {
        const info = ctx.transcriptScanner.status(j.batchId);
        if (
          info.state === "running" &&
          info.epoch === batches.get(j.batchId).epoch
        )
          await scanner.settle(j, members(j.batchId), batches.get(j.batchId));
      }
      if (!usable(j)) continue;
      if (j.state === "sending") {
        const unsent =
          canContinue(j, batches.get(j.batchId)) &&
          !!j.session &&
          (await ctx.reconcileLearning?.(j.session)) === "not_sent";
        await saveJob({
          ...j,
          unresolvedSource: unsent
            ? j.unresolvedSource
            : (pendingDispatch(j) ?? undefined),
          state: unsent ? "queued" : "pending",
          reason: unsent ? null : "unknown",
        });
      }
      if (j.state === "committing" || queuedCommit) {
        if (j.reason === "unknown" || pendingDispatch(j)) {
          await saveJob({ ...j, state: "pending", reason: "unknown" });
          continue;
        }
        const op =
          typeof j.opId === "string" && db.get("cognitive:op:" + hash(j.opId));
        const current = canContinue(j, batches.get(j.batchId));
        const matched = op && matchesCommit(j, op);
        if (
          current &&
          (op ? matched && op.state === "requeue" : beforeIntent(j))
        ) {
          if (j.state !== "queued") await saveJob({ ...j, state: "queued" });
          continue;
        }
        const legacy =
          j.state === "committing" && j.extractorVersion !== promptVersion;
        if (
          matched &&
          (current || legacy) &&
          !scanning &&
          (deferred || op.evidenceRefs.some((id) => rows.get(id)?.scanner))
        ) {
          if (!j.scanner) waitingForScanner.add(j.jobId);
          if (j.state === "queued")
            await saveJob({ ...j, state: "committing" });
          continue;
        }
        if (
          matched &&
          op.state === "confirmed" &&
          op.rev != null &&
          confirmed.get(op.opId) === op.rev &&
          (current || legacy)
        ) {
          const cursor = j.cursor + 1;
          j = await saveJob({
            ...j,
            state:
              cursor < j.candidates.length
                ? "queued"
                : j.gap
                  ? "pending"
                  : "done",
            reason: cursor === j.candidates.length ? j.gap : null,
            cursor,
            opId: null,
            groupDigest: null,
            pageCount: 0,
            verdicts: [],
            results: [
              ...j.results,
              {
                operation: op.conflict
                  ? "conflict"
                  : !op.baseVersion
                    ? "created"
                    : op.relation === "support"
                      ? "merged"
                      : "updated",
                maturity: op.maturity,
                caseId: j.candidates[j.cursor].caseId,
                opId: op.opId,
                itemId: op.itemId,
                version: op.version,
                dependencies: op.evidenceRefs,
              },
            ],
          });
        } else await saveJob({ ...j, state: "pending", reason: "protocol" });
      }
      if (
        j.scanner &&
        finished(j) &&
        canContinue(j, batches.get(j.batchId)) &&
        batches.get(j.batchId).state === "running"
      ) {
        const info = ctx.transcriptScanner.status(j.batchId);
        if (
          info.state === "running" &&
          info.epoch === batches.get(j.batchId).epoch
        ) {
          const point = await ctx.transcriptScanner.checkpoint(j);
          if (point?.located && !point.checked)
            await scanner.settle(j, members(j.batchId), batches.get(j.batchId));
        }
      }
    }
    if (scanning) associateProjects();
    wake();
  }
  const internal = ctx.isInternalSession;
  ctx.isInternalSession = (agent, id) =>
    !!db.get("episodeSession:" + fingerprint(id)) || !!internal?.(agent, id);
  async function observeWork(w, authorization) {
    if (!w || stopped) return false;
    const allowed = authorization ?? (await ctx.learningGrantForWork?.(w));
    if (!allowed) return false;
    const previous = new Set(
      [...rows.values()]
        .filter((j) => j.live && j.workId === w.id && j.reason !== "cancelled")
        .flatMap((j) => j.anchors.map((a) => fingerprint(a))),
    );
    const data = workBatch(w, allowed, previous);
    if (data) await enqueue(data);
    return true;
  }
  const service = (ctx.episodeLearning = {
    enqueue: (d) => serialize(() => enqueue(d)),
    has: (id) => batches.has(id),
    deliveryBlocked: (sourceRef) => deliveryBlocked(sourceRef),
    recover,
    snapshot,
    invalidateSource,
    revokeBatch,
    foreground,
    supplement,
    wake,
    control: (d) => serialize(() => control(d)),
    observeWork: (w, g) => serialize(() => observeWork(w, g)),
    connectScanner: () => scanner.connect(),
    associateProjects,
    async idle() {
      await tail;
      while (worker || front) await (worker ?? front.settled);
    },
    suspend(reason) {
      // Never auto-wake after sleep resume latch; require explicit wake().
      if (!reason && suspended === "sleep_resume_manual") return;
      suspended = reason;
      notify();
      if (!reason) wake();
    },
    async close() {
      stopped = true;
      clearTimeout(alarm);
      front?.abort();
      halt(null, "close");
      await worker;
      await tail;
      await Promise.allSettled(cleanupTasks);
    },
  });
  const scanner = installLearningScanner(ctx, service);
  // Retain the original save semantics. Learning observes only successfully
  // committed, explicitly enrolled work, including approvals and rework that
  // do not go through the legacy owner-message callback.
  const originalSave = ctx.save;
  if (ctx.learningGrantForWork)
    ctx.save = async function (key, ...args) {
      const saved = await originalSave.call(ctx, key, ...args);
      if (key.startsWith("work:") && !stopped)
        void service.observeWork(saved).catch(() => {
          storageError = reasonText.storage;
          notify();
        });
      return saved;
    };
  ctx.invalidateSource = invalidateSource;
  // The renderer supplies an item version, never an arbitrary source handle.
  // Follow its confirmed case IDs and revalidate every locator on demand.
  ctx.readItemCases = async (item) => {
    const timeout = AbortSignal.timeout(15000);
    const allowed = new Set(item.evidenceRefs);
    const wanted = new Set(item.caseIds ?? []);
    const cache = new Map();
    async function load(j) {
      requireThat(usable(j) && allowed.has(j.jobId), "source");
      const batch = batches.get(j.batchId);
      if (!cache.has(j.jobId))
        cache.set(j.jobId, {
          batch,
          version: localReadVersion(j, batch, timeout),
          events: await read(j, batch, null, timeout, { readOnly: true }),
        });
      return cache.get(j.jobId).events;
    }
    const details = [];
    for (const id of allowed) {
      const job = rows.get(id);
      requireThat(usable(job), "source");
      for (const [i, candidate] of job.candidates.entries()) {
        const result = job.results[i];
        // A single reply may be the origin of several different items. A
        // shared case id is insufficient to select the right quote.
        if (
          result?.opId !== item.opId &&
          !(wanted.has(candidate.caseId) && result?.itemId === item.id)
        )
          continue;
        const link = job.cases.find((x) => x.caseId === candidate.caseId);
        if (!link || details.some((d) => d.id === candidate.caseId)) continue;
        const events = await load(job);
        const q = link.question;
        const question = q && (await load(rows.get(q.jobId)))[q.index];
        const x = materialize(job, candidate, events, question);
        const receipts = [];
        if (link.question)
          for (const ref of allowed) {
            const source = rows.get(ref);
            for (const a of source?.anchors ?? []) {
              if (
                !job.live ||
                !source.live ||
                job.workId !== source.workId ||
                !matchesDecisionProof(link, a)
              )
                continue;
              await load(source);
              receipts.push({ result: a.proof.result, at: a.at });
            }
          }
        details.push({
          id: x.caseId,
          at: x.at,
          source: job.source,
          question: x.question,
          options: x.options?.map((o) => o.title),
          quote:
            usesWitness(job.extractorVersion) &&
            candidate.perItem &&
            x.quote &&
            !candidate.pageRange &&
            privacyRanges(events[candidate.index].text)?.length === 0
              ? originalNumber(events[candidate.index].text, candidate.quote) +
                x.quote
              : x.quote,
          action: x.action,
          correction: x.correction,
          influenced: x.recommendation,
          receipts,
        });
      }
    }
    for (const [id, { batch, version, events }] of cache) {
      const job = rows.get(id);
      requireThat(localReadVersion(job, batch, timeout) === version, "version");
      if (job.directoryBound && job.projectId)
        requireThat(
          resolveDirectory(events[0].directory, db.all("project:")) ===
            job.projectId,
          "version",
        );
    }
    const latest = store().detail(item.id);
    requireThat(
      latest &&
        !latest.problem &&
        latest.opId === item.opId &&
        latest.diskDigest === item.diskDigest &&
        details.length,
      "source",
    );
    return details;
  };
  function localCase(entry, events) {
    const { job, index, reason, quote } = entry;
    const event = events?.[index];
    const anchor = job.anchors[index];
    if (
      !event ||
      !anchor.trusted ||
      anchor.actor !== "owner" ||
      anchor.excluded
    )
      return { reason: "unavailable" };
    // The recorded quote may predate the current privacy rule. Inspect
    // its complete source again before returning any part through IPC.
    if (privacyRanges(event.text)?.length !== 0) return { reason: "privacy" };
    let text = event.text;
    if (Object.hasOwn(entry, "quote")) {
      // A corrupt byte range must never fall back to the entire message.
      if (
        !Array.isArray(quote) ||
        quote.length !== 2 ||
        !quote.every(Number.isSafeInteger) ||
        quote[0] < 0 ||
        quote[0] >= quote[1] ||
        quote[1] > anchor.length
      )
        return { reason: "unavailable" };
      const bytes = Buffer.from(text).subarray(...quote);
      text = bytes.toString("utf8");
      if (!Buffer.from(text).equals(bytes)) return { reason: "unavailable" };
    }
    const occurrence = quote && occurrenceOf(event.text, quote);
    return { text, reason, at: anchor.at, ...(occurrence && { occurrence }) };
  }
  async function readLocalCases(id, offset) {
    const batch = batches.get(id);
    requireThat(
      !stopped &&
        !db.error &&
        batch?.state === "running" &&
        !withheld.has(id) &&
        batch.grant &&
        (batch.grant.expiry == null || batch.grant.expiry > now()),
      "grant",
    );
    requireThat(Number.isSafeInteger(offset) && offset >= 0, "locator");
    const timeout = AbortSignal.timeout(15000);
    const jobs = members(id);
    const page = [];
    let total = 0;
    for (const entry of localCases(jobs))
      if (total++ >= offset && page.length < 8) page.push(entry);

    // Pin the entire page before the first await. A failed job is also a
    // dependency, both for sibling quotes and for the final access check.
    const loaded = new Map();
    for (const { job } of page)
      if (!loaded.has(job))
        loaded.set(job, { version: localReadVersion(job, batch, timeout) });
    for (const [job, record] of loaded) {
      try {
        record.events = await read(job, batch, null, timeout, {
          readOnly: true,
        });
      } catch (error) {
        if (error?.code !== "source") throw error;
      }
    }
    const items = page.map((entry) =>
      localCase(entry, loaded.get(entry.job).events),
    );
    const current = members(id);
    requireThat(
      current.length === jobs.length && jobs.every((j, i) => current[i] === j),
      "version",
    );
    for (const [job, { version, events }] of loaded) {
      requireThat(localReadVersion(job, batch, timeout) === version, "version");
      if (events && job.directoryBound && job.projectId)
        requireThat(
          resolveDirectory(events[0].directory, db.all("project:")) ===
            job.projectId,
          "version",
        );
    }
    requireThat(
      batches.get(id) === batch && !closed(batch) && !withheld.has(id),
      "grant",
    );
    requireThat(
      !items.length ||
        items.some((item) => "text" in item || item.reason === "privacy"),
      "source",
    );
    const end = offset + items.length;
    return { total, next: end < total ? end : null, rows: items };
  }
  ctx.api.learningTask = async (d) => {
    const { action, batchId, confirm } = d ?? {};
    requireThat(typeof batchId === "string", "missing");
    if (action === "cases") return readLocalCases(batchId, d.offset ?? 0);
    if (
      batches.get(batchId)?.scanner &&
      ["pause", "resume", "cancel", "revoke"].includes(action)
    ) {
      if (action === "revoke") requireThat(confirm === true, "grant");
      return ctx.api.historyRange({ action, batchId, confirm });
    }
    return service.control({
      batchId,
      action,
      confirm,
      retryScope: d.retryScope,
    });
  };
  if (separateView) ctx.views.push(snapshot);
  if (separateView) ctx.dispose.push(service.close);
  await recover();
  return service;
}

// Keep native names, work/account identities and proof handles local. References
// in the verification context are valid only for the current evidence set.
function wire(x) {
  return {
    ref: x.ref ?? "c",
    scope: x.scope.split("/")[0],
    kind: x.kind,
    conditions: x.conditions,
    owner: x.owner,
    occurrence: x.occurrence,
    quote: x.quote,
    action: x.action,
    reason: x.reason,
    question: x.question,
    options: x.options,
    recommendationSeen: x.recommendation,
    occurredAt: x.at,
    outcomes: x.proofs?.map((p) => p.result),
  };
}

function contribution(j, b, x, c, v, { targetId, baseVersion, prior }, deps) {
  if (
    x.projectReviewOnly &&
    (prior ||
      baseVersion !== 0 ||
      j.recompute ||
      !x.explicit ||
      !x.scope.startsWith("project/") ||
      x.independent ||
      x.correction ||
      v.operation !== "support" ||
      v.maturity !== "active" ||
      v.caseIds?.length !== 1 ||
      v.caseIds[0] !== c.caseId)
  )
    return;
  if (prior && (Date.parse(prior.validFrom) > x.at || !prior.enabled)) return;
  if (x.validUntil != null && !(x.validUntil > x.at)) return;
  const conflict =
    v.operation === "conflict" ||
    (prior &&
      prior.action !== undefined &&
      prior.action !== x.action &&
      !(v.operation === "replace" && x.explicit && x.correction));
  if (conflict && !prior) return;
  const caseIds = v.caseIds ?? [c.caseId];
  const common = {
    itemId: targetId,
    scope: x.scope,
    kind: x.kind,
    topic: x.topic,
    enabled: true,
    maturity: v.maturity ?? "emerging",
    validFrom: x.at,
    validUntil: x.validUntil,
  };
  const item = conflict
    ? { ...prior, maturity: "emerging" }
    : x.kind === "memory"
      ? {
          ...common,
          body: x.quote,
          category: c.kind === "fact" ? "fact" : "preference",
          duration: x.validUntil ? "short" : "long",
          purpose: "相关工作背景",
        }
      : {
          ...common,
          // Preserve the owner's complete applicability statement. A broad
          // inferred topic alone must never become the trigger.
          trigger: x.explicit ? x.quote : (x.question ?? x.quote),
          action: x.action,
          conditions: x.conditions,
          exceptions: [],
          exception: "无",
          reason:
            x.reason ?? (x.explicit ? "本人明确规定" : "来自可核对的选择"),
          caseIds,
          cases: caseIds.join("，"),
        };
  if (
    includesPrivateValue(
      [x.owner, x.question, ...(x.options ?? []).map((o) => o.title)],
      [
        item.topic,
        item.body,
        item.trigger,
        item.action,
        item.reason,
        item.exception,
        ...Object.values(item.conditions ?? {}),
      ],
    )
  )
    return;
  const relation = conflict
    ? "conflict"
    : !baseVersion
      ? "create"
      : j.recompute || v.operation === "replace"
        ? "replace"
        : "support";
  const evidenceRefs = deps.map((d) => d.jobId).sort();
  const opId = fingerprint(
    targetId,
    baseVersion,
    evidenceRefs,
    c.caseId,
    c.action,
    relation,
  );
  return {
    item,
    opId,
    relation,
    // Old registrations re-create exactly their original input. Every
    // new creation-only rule keeps its usage restriction after editing.
    ...(usesWitness(j.extractorVersion) &&
      x.projectReviewOnly &&
      x.kind === "standard" && { referenceOnly: true }),
    evidenceRefs,
    baseVersion,
    caseIds,
    batchId: b.batchId,
    batchIds: [...new Set(deps.map((d) => d.batchId))],
    sources: deps.map(({ sourceRef, sourceRev }) => ({ sourceRef, sourceRev })),
    occurredAt: x.at,
    grantRev: b.grant.grantRev,
    recompute: !!j.recompute || b.relearn,
    conflict: !!conflict,
    counterRefs: conflict ? [j.jobId] : [],
  };
}
