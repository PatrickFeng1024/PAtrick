import { hash } from "./journal.mjs";
import { maskLearningPrompt } from "./learning-privacy.mjs";

export const promptVersion = "episode-3.3.14";
export const usesOfferBoundary = (version) =>
  version === "episode-3.3.14" || version === "episode-3.3.13";
// A new instruction never reinterprets previously confirmed operations.
export const usesAdditionalSubject = (version) =>
  usesOfferBoundary(version) || version === "episode-3.3.12";
export const usesAdditive = (version) =>
  usesAdditionalSubject(version) || version === "episode-3.3.11";
export const usesRuleBoundaries = (version) =>
  usesAdditive(version) || version === "episode-3.3.10";
// Keep the numbered item protocol when reading previously confirmed entries.
export const usesNumberedItems = (version) =>
  usesRuleBoundaries(version) ||
  version === "episode-3.3.9" ||
  version === "episode-3.3.8";
// 3.3.7 changed only the transport and kept the 3.3.6 protocol.
export const usesWitness = (version) =>
  usesNumberedItems(version) || version === "episode-3.3.6";
// Accept only issued protocols. Desktop releases 3.3.4 and 3.3.7 kept
// the preceding protocol; an arbitrary self-consistent version cannot opt in.
export const knownProtocol = (version) =>
  usesWitness(version) ||
  [
    "episode-3.3.0",
    "episode-3.3.1",
    "episode-3.3.2",
    "episode-3.3.3",
    "episode-3.3.5",
  ].includes(version);
export const fingerprint = (...args) => hash(JSON.stringify(args));
export const fail = (code) => {
  throw Object.assign(Error(code), { code });
};
export function requireThat(value, code = "format") {
  if (!value) fail(code);
}
// Each record has one required version field. Additional fields, if
// present, must agree with it even when reading an older receipt.
const consistentVersions = (record, version) =>
  [record.promptVersion, record.contractVersion, record.extractorVersion].every(
    (v) => v === undefined || v === version,
  );
export function matchesProtocol(record, version, field = "promptVersion") {
  return (
    knownProtocol(version) &&
    record?.[field] === version &&
    consistentVersions(record, version)
  );
}
function checkPlanVersion(plan) {
  // New model choices can omit the version. A saved plan is already pinned.
  requireThat(
    plan &&
      consistentVersions(plan, promptVersion) &&
      (plan.key === undefined || plan.promptVersion === promptVersion),
    "protocol",
  );
}
export const opaque = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 512 &&
  !/[\p{Cc}\\]|(?:^|:)\/|@|(?:sk-|github_pat_|xox[baprs]-)[\w-]{8,}/iu.test(
    value,
  );
export function ref(value) {
  requireThat(opaque(value), "identity");
  return value;
}
export const timeOf = (v) =>
  typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;

const defaults = {
  Codex: {
    extract: { model: "gpt-6.2-sol", effort: "low" },
    verify: { model: "gpt-6.3-astra", effort: "medium" },
  },
  Antigravity: {
    extract: { model: "gemini-4-carbon-low" },
    verify: { model: "gemini-4-carbon-medium" },
  },
};
function stageConfig(config) {
  const { model, effort, contextWindow } = config ?? {};
  requireThat(opaque(model) && (effort == null || opaque(effort)), "model");
  if (contextWindow != null)
    requireThat(
      Number.isSafeInteger(contextWindow) && contextWindow >= 4096,
      "model",
    );
  return { model, effort, contextWindow };
}
export function freezeLearningPlan(plan) {
  if (plan == null) return null;
  checkPlanVersion(plan);
  requireThat(Object.hasOwn(defaults, plan.agent), "model");
  const { agent, accountRef, extract, verify } = plan;
  const frozen = {
    agent,
    accountRef: ref(accountRef),
    extract: stageConfig(extract),
    verify: stageConfig(verify),
    promptVersion,
  };
  return { ...frozen, key: fingerprint(frozen) };
}
// Used for preview only. The result must be explicitly confirmed before enqueue.
export function recommendLearningPlan({ agent, accountRef, isolated, models }) {
  if (!isolated || !Object.hasOwn(defaults, agent) || !Array.isArray(models))
    return null;
  const plan = { agent, accountRef };
  for (const stage of ["extract", "verify"]) {
    const d = defaults[agent][stage];
    const available = models
      .map((m) => (typeof m === "string" ? { model: m } : m))
      .filter(
        (m) =>
          m &&
          m.available !== false &&
          (agent !== "Codex" ||
            (m.efforts ?? m.supportedReasoningEfforts)?.length),
      );
    const m =
      available.find((m) => (m.model ?? m.id) === d.model) ?? available[0];
    if (!m) return null;
    const efforts = (m.efforts ?? m.supportedReasoningEfforts ?? []).map(
      (x) => x.reasoningEffort ?? x,
    );
    plan[stage] = {
      model: m.model ?? m.id,
      effort: efforts.includes(d.effort) ? d.effort : efforts[0],
      contextWindow: m.contextWindow,
    };
  }
  return freezeLearningPlan(plan);
}

function scopeRef(s) {
  if (typeof s === "string") return ref(s);
  const result = { sourceRef: ref(s.sourceRef) };
  for (const k of ["sessionId", "accountRef", "sourceRev", "range"])
    if (s[k] != null)
      result[k] = k === "range" ? fingerprint(s.range) : ref(String(s[k]));
  return result;
}
export function freezeGrant(g) {
  requireThat(
    g &&
      Number.isSafeInteger(g.grantRev) &&
      g.grantRev > 0 &&
      Array.isArray(g.readRange),
    "grant",
  );
  requireThat(g.expiry == null || Number.isFinite(timeOf(g.expiry)), "grant");
  return {
    grantRev: g.grantRev,
    ownerRef: g.ownerRef && ref(g.ownerRef),
    expiry: g.expiry == null ? null : timeOf(g.expiry),
    readRange: g.readRange.map(scopeRef),
    processors: (g.processors ?? []).map((p) => {
      requireThat(
        ["extract", "verify"].includes(p.purpose) &&
          Array.isArray(p.allowedRefs) &&
          Number.isFinite(timeOf(p.expiry)),
        "grant",
      );
      return {
        agent: ref(p.agent),
        accountRef: ref(p.accountRef),
        purpose: p.purpose,
        expiry: timeOf(p.expiry),
        allowedRefs: p.allowedRefs.map(scopeRef),
      };
    }),
  };
}
function covers(list, j) {
  return list.some((s) =>
    typeof s === "string"
      ? s === j.sourceRef
      : Object.entries(s).every(
          ([k, v]) =>
            v === (k === "range" ? fingerprint(j.range) : String(j[k])),
        ),
  );
}
export function permits(grant, job, plan, stage, now) {
  if (
    !grant ||
    (grant.expiry != null && !(now < grant.expiry)) ||
    !covers(grant.readRange, job)
  )
    return false;
  if (!stage) return true;
  return (
    matchesProtocol(plan, job.extractorVersion) &&
    grant.processors.some(
      (p) =>
        p.agent === plan.agent &&
        p.accountRef === plan.accountRef &&
        p.purpose === stage &&
        now < p.expiry &&
        covers(p.allowedRefs, job),
    )
  );
}

export function inputLimit(plan, stage) {
  return Math.min(8192, (plan[stage].contextWindow ?? 10240) - 2048);
}

export async function isolatedAnalysis(opts) {
  const { prompt, stage, signal } = opts;
  checkPlanVersion(opts.plan);
  const masked = maskLearningPrompt(
    prompt,
    stage,
    signal,
    opts.analyze?.numbered === true,
  );
  try {
    const receipt = await isolatedTransport({ ...opts, prompt: masked.text });
    await opts.check();
    signal.throwIfAborted();
    checkPlanVersion(opts.plan);
    return { ...receipt, value: masked.restore(receipt.value) };
  } finally {
    masked.dispose();
  }
}

// Binding and transport only. Learning requests must enter via isolatedAnalysis.
export async function isolatedTransport({
  analyze,
  plan,
  stage,
  signal,
  prompt,
  check,
  dispatch,
  onRelease,
  onMatched,
  sessionUsed,
}) {
  checkPlanVersion(plan);
  requireThat(typeof analyze === "function", "unsupported");
  const { agent, accountRef } = plan;
  const { model, effort } = plan[stage];
  requireThat(Buffer.byteLength(prompt) <= inputLimit(plan, stage), "oversize");
  let sessionId,
    released = false;
  let accepting = true;
  let result;
  try {
    result = await analyze({
      agent,
      accountRef,
      stage,
      model,
      effort,
      signal,
      maxOutputTokens: 2048,
      tools: [],
      write: false,
      search: false,
      ephemeral: true,
      origin: "patrick_internal",
      async openInput(init) {
        signal.throwIfAborted();
        requireThat(
          accepting &&
            !sessionId &&
            init?.agent === agent &&
            init.accountRef === accountRef &&
            (init.stage == null || init.stage === stage) &&
            init.model === model &&
            (init.effort ?? null) === (effort ?? null) &&
            init.isolated === true &&
            opaque(init.sessionId) &&
            !sessionUsed(init.sessionId),
          "binding",
        );
        sessionId = init.sessionId;
        await check();
        signal.throwIfAborted();
        checkPlanVersion(plan);
        requireThat(accepting, "binding");
        await dispatch(sessionId);
        signal.throwIfAborted();
        checkPlanVersion(plan);
        requireThat(accepting, "binding");
        onRelease?.();
        released = true;
        return prompt;
      },
    });
  } finally {
    accepting = false;
  }
  signal.throwIfAborted();
  requireThat(
    released &&
      result?.sessionId === sessionId &&
      (result.stage == null || result.stage === stage) &&
      !result.toolUse &&
      !result.error &&
      (result.status == null || result.status === "completed") &&
      (result.agent == null || result.agent === agent) &&
      (result.accountRef == null || result.accountRef === accountRef) &&
      (result.model == null || result.model === model) &&
      (result.effort == null || result.effort === effort),
    "binding",
  );
  onMatched?.();
  const output = result.text;
  requireThat(typeof output === "string" && Buffer.byteLength(output) <= 8192);
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    fail("format");
  }
  return {
    value,
    audit: {
      processor: agent,
      accountRef,
      model,
      effort,
      initializedModel: model,
      actualModel: result.model ?? null,
      stage,
      promptVersion,
      session: fingerprint(sessionId),
      outputDigest: hash(output),
    },
  };
}
