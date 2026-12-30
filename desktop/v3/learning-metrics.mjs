import { matchesProtocol, usesRuleBoundaries } from "./learning-access.mjs";

const windowMs = 14 * 86400000;
export function recentTimings(rows, now) {
  return ["extract", "verify"].flatMap((stage) =>
    rows
      .filter(
        (r) =>
          r.stage === stage &&
          r.at <= now &&
          r.at > now - windowMs &&
          Number.isFinite(r.ms) &&
          r.ms >= 0,
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, 100),
  );
}

export function estimateLearning({
  samples = [],
  now = Date.now(),
  extract = 0,
  verify = 0,
  inflight,
  unlocated = [],
  pendingCandidates = false,
  ratio,
  waitMs = 0,
  tailMs = 0,
  blocked,
  done,
} = {}) {
  if (done) return { state: "done" };
  if (blocked) return { state: "waiting", reason: blocked };
  const recent = recentTimings(samples, now);
  const byStage = (stage) => recent.filter((r) => r.stage === stage);
  const e = byStage("extract"),
    v = byStage("verify");
  const cold = { state: "measuring" };
  if (e.length < 5) return cold;
  for (const band of unlocated) {
    const group = e.filter((s) => s.band === band && s.fragments > 0);
    if (!group.length) return cold;
    extract += group.reduce((n, r) => n + r.fragments, 0) / group.length;
  }
  extract = Math.ceil(extract);
  const remaining = extract + Number(inflight?.stage === "extract");
  const projected = ratio ?? v.length / e.length;
  const upper = verify + Math.ceil(remaining * projected);
  const partial =
    v.length < 5 &&
    (pendingCandidates ||
      (remaining && ratio !== 0) ||
      upper ||
      inflight?.stage === "verify");
  const quantile = (rows, q) =>
    rows.map((r) => r.ms).sort((a, b) => a - b)[
      Math.ceil(q * rows.length) - 1
    ] ?? 0;
  function time(q) {
    const a = quantile(e, q),
      b = partial ? 0 : quantile(v, q);
    const rest = inflight
      ? Math.max(0, (inflight.stage === "extract" ? a : b) - inflight.elapsedMs)
      : 0;
    return Math.ceil(rest + extract * a + upper * b + waitMs + tailMs);
  }
  return {
    state: partial ? "extract" : "total",
    lowMs: time(0.25),
    highMs: time(0.75),
    extract,
    verify: upper,
  };
}

// The host appends an audit only after accepting the page response. A
// dispatch, a pending verdict or a write alone is not a review receipt.
function receipt(job, audit, stage) {
  return (
    audit?.stage === stage &&
    typeof audit.session === "string" &&
    audit.session.trim().length > 0 &&
    (!job.extractorVersion || matchesProtocol(audit, job.extractorVersion)) &&
    (audit.inputRefs === undefined ||
      (Array.isArray(audit.inputRefs) && audit.inputRefs.includes(job.jobId)))
  );
}

export function hasVerification(job) {
  return (
    Array.isArray(job.audits) &&
    job.audits.some((audit) => receipt(job, audit, "verify"))
  );
}

// One receipt per accepted page. A locally rejected oversize page leaves
// a short log, so neither an empty proposal list nor the cursor suffices.
function completeExtraction(job) {
  if (!Array.isArray(job.pages) || !Array.isArray(job.audits)) return false;
  const sessions = new Set();
  for (const audit of job.audits) {
    if (audit?.stage === "verify") continue;
    if (!receipt(job, audit, "extract") || sessions.has(audit.session))
      return false;
    sessions.add(audit.session);
  }
  return sessions.size === job.pages.length;
}

export function noReviewNeeded(job) {
  // Older writers also used contextUnclear after a failed review and
  // cleared requiresVerification. A short audit log cannot disambiguate it.
  return (
    job.extracted === true &&
    !job.requiresVerification &&
    completeExtraction(job) &&
    job.audits.every((a) => a.stage === "extract") &&
    job.candidates?.length === job.results?.length &&
    job.results?.every(
      (r) =>
        r.caseOnly &&
        !r.association &&
        (localDecisions.has(r.reason) ||
          (r.reason === "contextUnclear" &&
            job.requiresVerification === false &&
            usesRuleBoundaries(job.extractorVersion))),
    )
  );
}

export function learningProgress(batch, jobs) {
  const sessions = new Map();
  const outcomes = {
    failed: 0,
    pending: 0,
    skipped: 0,
    processing: 0,
    processed: 0,
  };
  const input = { raw: 0, aliases: 0, unique: 0, unauthorized: 0, damaged: 0 };
  const events = { reviewed: 0, queued: 0, pending: 0, failed: 0 };
  const candidates = {
    created: 0,
    updated: 0,
    merged: 0,
    conflict: 0,
    unchanged: 0,
  };
  let located = 0,
    analyzed = 0,
    verified = 0,
    noVerification = 0,
    verificationUnknown = 0,
    updatedAt = batch.createdAt;
  for (const j of jobs) {
    if (!sessions.has(j.sessionKey)) sessions.set(j.sessionKey, []);
    sessions.get(j.sessionKey).push(j);
    updatedAt = Math.max(updatedAt, j.updatedAt);
    for (const k of Object.keys(input)) input[k] += j.input?.[k] ?? 0;
    const bucket =
      j.state === "failed"
        ? "failed"
        : j.state === "done"
          ? "reviewed"
          : ["pending", "skipped", "local"].includes(j.state)
            ? "pending"
            : "queued";
    events[bucket] += j.input?.unique ?? 0;
    for (const r of j.results ?? [])
      if (Object.hasOwn(candidates, r.operation)) candidates[r.operation]++;
  }
  for (const list of sessions.values()) {
    const has = (...states) => list.some((j) => states.includes(j.state));
    if (list.every((j) => j.located)) located++;
    if (list.every((j) => j.extracted)) analyzed++;
    // A partial page must not make the remaining pages appear stopped.
    const state = has("queued", "sending", "committing")
      ? "processing"
      : has("failed")
        ? "failed"
        : has("pending", "local")
          ? "pending"
          : has("skipped")
            ? "skipped"
            : list.every((j) => j.state === "done")
              ? "processed"
              : "processing";
    outcomes[state]++;
    if (state !== "processed") continue;
    const fresh = list.filter((j) => !j.invalid && !j.reuse);
    if (!fresh.length) continue;
    if (fresh.some(hasVerification)) verified++;
    else if (fresh.every(noReviewNeeded)) noVerification++;
    else verificationUnknown++;
  }
  const total = batch.selectedCount;
  outcomes.pending += Math.max(0, total - sessions.size);
  return {
    total,
    located,
    analyzed,
    verified,
    noVerification,
    verificationUnknown,
    ...outcomes,
    input,
    events,
    candidates,
    updatedAt,
  };
}

const ownerInput = (anchor) => anchor?.actor === "owner" && !anchor.excluded;
// Only these local decisions may appear in a summary or accompany a quote.
// Older or unknown values must never become IPC keys or expose a case.
const localDecisions = new Set([
  "once",
  "scope",
  "targetExists",
  "previousProtocol",
  "author",
  "influence",
  "privacy",
  "fragment",
  "ambiguous",
  "independence",
  "unverified",
]);
const localReasons = new Set([
  ...localDecisions,
  "contextUnclear",
  "typeDisagreement",
  "classificationMissing",
  "witnessMismatch",
  "targetUnavailable",
  "notSupported",
  "awaitingProject",
  "conflict",
  "unchanged",
  "review",
  "limited",
  "protocol",
]);
const hiddenReason = (reason) =>
  reason === "author" ||
  reason === "privacy" ||
  (reason != null && !localReasons.has(reason));

export function writtenItem(result) {
  return (
    !result.caseOnly &&
    typeof result.itemId === "string" &&
    result.itemId.trim().length > 0 &&
    (result.operation == null ||
      ["created", "updated", "merged", "conflict"].includes(result.operation))
  );
}

// A rejected quote falls back to the whole input. Never use that path to
// reveal a private sibling of an otherwise readable, bounded quote.
function caseAccess(job) {
  const withheld = new Set(job.withheld);
  const eligible = (index) => {
    const anchor = job.anchors[index];
    return (
      Number.isSafeInteger(index) && ownerInput(anchor) && !withheld.has(index)
    );
  };
  // Older projections can still supply counts without proving authorship.
  const unverified = new Set();
  let rejected = 0;
  for (const index of new Set(job.unverified)) {
    if (!eligible(index) || job.anchors[index].trusted === false) continue;
    rejected++;
    if (job.anchors[index].trusted === true) unverified.add(index);
  }
  if (unverified.size) {
    for (const [i, result] of job.results.entries())
      if (hiddenReason(result.reason))
        unverified.delete(job.candidates[i]?.index);
  }
  const readable = (i) => {
    const result = job.results[i];
    const index = job.candidates[i]?.index;
    return (
      result.caseOnly &&
      !hiddenReason(result.reason) &&
      eligible(index) &&
      job.anchors[index].trusted === true
    );
  };
  return { withheld, rejected, unverified, readable };
}

function noProposalCount(job, withheld) {
  if (
    job.state !== "done" ||
    job.extracted !== true ||
    job.gap ||
    job.gaps?.length ||
    job.gapDigest ||
    job.input?.damaged ||
    !Array.isArray(job.pages) ||
    !job.pages.length ||
    !completeExtraction(job) ||
    !Array.isArray(job.unverified)
  )
    return;

  const validIndex = (i) => Number.isSafeInteger(i) && !!job.anchors[i];
  const proposed = new Set(job.candidates.map((c) => c?.index));
  const rejected = new Set(job.unverified);
  for (const i of proposed) if (!validIndex(i)) return;
  for (const i of rejected) if (!validIndex(i)) return;

  // Page offsets and anchor lengths are bytes. A gap or overlap permanently
  // disqualifies that input, without suppressing complete siblings.
  const ends = new Map();
  for (const page of job.pages) {
    if (!Array.isArray(page) || !page.length) return;
    for (const part of page) {
      if (!validIndex(part?.index)) return;
      const { index, start, end } = part;
      const anchor = job.anchors[index];
      if (
        !ownerInput(anchor) ||
        anchor.trusted !== true ||
        withheld.has(index) ||
        rejected.has(index)
      )
        continue;
      if (
        start !== (ends.get(index) ?? 0) ||
        !Number.isSafeInteger(end) ||
        end <= start ||
        end > anchor.length
      )
        rejected.add(index);
      else ends.set(index, end);
    }
  }
  let count;
  for (const [i, end] of ends) {
    if (rejected.has(i) || end !== job.anchors[i].length) continue;
    count ??= 0;
    if (!proposed.has(i)) count++;
  }
  return count;
}

// Several accepted proposals can contribute to the same active item.
export function learningBreakdown(jobs) {
  const active = new Set();
  const out = {
    inputs: 0,
    localOnly: 0,
    untrusted: 0,
    privacy: 0,
    proposals: 0,
    accepted: 0,
    caseOnly: 0,
    readableCases: 0,
    unverified: 0,
    active: 0,
    emerging: 0,
    unchanged: 0,
    pending: 0,
    reasons: {},
  };
  const add = (key, n = 1) => {
    if (key === "private") key = "privacy";
    if (!localReasons.has(key)) key = "unknownReason";
    if (n > 0) out.reasons[key] = (out.reasons[key] ?? 0) + n;
  };
  for (const j of jobs) {
    if (j.invalid || j.reuse) continue;
    const { withheld, rejected, unverified, readable } = caseAccess(j);
    const count = noProposalCount(j, withheld);
    // Leave the field absent for legacy batches without a verified denominator.
    if (count != null) out.noProposal = (out.noProposal ?? 0) + count;
    for (const [i, anchor] of j.anchors.entries()) {
      if (!ownerInput(anchor)) continue;
      out.inputs++;
      if (!withheld.has(i)) continue;
      out.localOnly++;
      if (anchor.trusted === false) out.untrusted++;
      else out.privacy++;
    }
    out.unverified += rejected;
    out.readableCases += unverified.size;
    out.proposals += j.candidates.length;
    out.pending += Math.max(0, j.candidates.length - j.results.length);
    add("unverified", rejected);
    for (const [i, r] of j.results.entries()) {
      if (r.caseOnly) {
        out.caseOnly++;
        if (readable(i)) out.readableCases++;
        add(r.reason ?? "unverified");
      } else if (
        writtenItem(r) &&
        ["active", "emerging"].includes(r.maturity)
      ) {
        out.accepted++;
        if (r.maturity === "active") active.add(r.itemId);
        else {
          out.emerging++;
          add(r.reason ?? "independence");
        }
      } else {
        out.unchanged++;
        add(
          r.reason ?? (r.operation === "conflict" ? "conflict" : "unchanged"),
        );
      }
    }
  }
  out.active = active.size;
  return out;
}

// Only host-owned addresses. IPC clients may select a batch and a page, never
// an event id or a source locator. Resolve author, revision and grant on read.
export function* localCases(jobs) {
  for (const job of jobs) {
    if (job.invalid || job.reuse) continue;
    const { unverified, readable } = caseAccess(job);
    for (const [i, result] of job.results.entries()) {
      const c = job.candidates[i];
      if (readable(i))
        yield {
          job,
          index: c.index,
          reason: result.reason ?? "unverified",
          quote: c.quote,
        };
    }
    for (const index of unverified) yield { job, index, reason: "unverified" };
  }
}
