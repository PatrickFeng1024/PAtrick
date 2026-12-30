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
    noVerification = 0,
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
    if (state === "processed" && list.every((j) => !j.requiresVerification))
      noVerification++;
  }
  const total = batch.selectedCount;
  outcomes.pending += Math.max(0, total - sessions.size);
  return {
    total,
    located,
    analyzed,
    verified: outcomes.processed,
    noVerification,
    ...outcomes,
    input,
    events,
    candidates,
    updatedAt,
  };
}

// The three denominators are intentionally separate. A conversation can have
// many inputs; a single input can have several decisions or no proposal at all.
export function learningBreakdown(jobs) {
  const out = {
    inputs: 0,
    localOnly: 0,
    proposals: 0,
    caseOnly: 0,
    unverified: 0,
    active: 0,
    emerging: 0,
    unchanged: 0,
    pending: 0,
    reasons: {},
  };
  const add = (key, n = 1) => {
    if (n > 0) out.reasons[key] = (out.reasons[key] ?? 0) + n;
  };
  for (const j of jobs) {
    if (j.invalid || j.reuse) continue;
    const owner = (i) =>
      j.anchors[i]?.actor === "owner" && !j.anchors[i].excluded;
    const local = (j.withheld ?? []).filter(owner).length;
    const bad = (j.unverified ?? []).filter(owner).length;
    out.inputs += j.anchors.filter((_, i) => owner(i)).length;
    out.localOnly += local;
    out.unverified += bad;
    out.proposals += j.candidates.length;
    out.pending += Math.max(0, j.candidates.length - j.results.length);
    add("privacy", local);
    add("unverified", bad);
    for (const r of j.results) {
      if (r.caseOnly) {
        out.caseOnly++;
        add(r.reason ?? "unverified");
      } else if (r.maturity === "active" && r.itemId) out.active++;
      else if (r.maturity === "emerging" && r.itemId) {
        out.emerging++;
        add(r.reason ?? "independence");
      } else {
        out.unchanged++;
        add(
          r.reason ?? (r.operation === "conflict" ? "conflict" : "unchanged"),
        );
      }
    }
  }
  return out;
}

// Only host-owned addresses. IPC clients may select a batch and a page, never
// an event id or a source locator. Resolve author, revision and grant on read.
export function* localCases(jobs) {
  for (const job of jobs) {
    if (job.invalid || job.reuse) continue;
    for (const [i, result] of job.results.entries()) {
      const c = job.candidates[i];
      if (c && result.caseOnly && job.anchors[c.index]?.actor === "owner")
        yield {
          job,
          index: c.index,
          reason: result.reason ?? "unverified",
          quote: c.quote,
        };
    }
    for (const index of job.unverified ?? []) {
      if (job.anchors[index]?.actor === "owner" && !job.anchors[index].excluded)
        yield { job, index, reason: "unverified" };
    }
  }
}
