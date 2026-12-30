import {
  fingerprint,
  matchesProtocol,
  usesOfferBoundary,
} from "./learning-access.mjs";

// The host appends an audit only after accepting the page response. A
// dispatch, a pending verdict or a write alone is not a review receipt.
export function receipt(job, audit, stage) {
  return (
    audit?.stage === stage &&
    typeof audit.session === "string" &&
    audit.session.trim().length > 0 &&
    (!job.extractorVersion || matchesProtocol(audit, job.extractorVersion)) &&
    (audit.inputRefs === undefined ||
      (Array.isArray(audit.inputRefs) && audit.inputRefs.includes(job.jobId)))
  );
}

// Bind accepted responses to a single source selection, not all
// proposals on a page. Store just a digest, never the event or output.
export function reviewKey(job, index, audit) {
  return fingerprint(
    job.jobId,
    index,
    job.candidates[index],
    audit.session,
    audit.inputDigest,
    audit.outputDigest,
  );
}

// A version-consistent receipt can still belong to another processor.
// Validate each candidate separately so a bad sibling cannot remove a
// different, correctly reviewed rule. Never infer a model from the output.
const digest = (x) => typeof x === "string" && /^[0-9a-f]{64}$/u.test(x);
export function hasLearningReceipts(job, index, plan, inputDigest) {
  if (!matchesProtocol(plan, job.extractorVersion)) return false;
  const accepts = (a, stage) => {
    if (!receipt(job, a, stage)) return false;
    const binding = plan[stage];
    return (
      !!binding &&
      a.processor === plan.agent &&
      a.accountRef === plan.accountRef &&
      a.model === binding.model &&
      a.effort === binding.effort &&
      a.initializedModel === binding.model &&
      (a.actualModel == null || a.actualModel === binding.model) &&
      digest(a.inputDigest) &&
      digest(a.outputDigest) &&
      digest(a.session) &&
      Array.isArray(a.inputRefs)
    );
  };
  return (
    Array.isArray(job.audits) &&
    job.audits.some((a) => accepts(a, "extract")) &&
    job.audits.some(
      (a) =>
        accepts(a, "verify") &&
        (inputDigest === undefined || a.inputDigest === inputDigest) &&
        (!usesOfferBoundary(job.extractorVersion) ||
          a.reviewKey === reviewKey(job, index, a)),
    )
  );
}

export function matchesAnswer(j, c) {
  return (
    !!c &&
    Number.isSafeInteger(c.index) &&
    c.index >= 0 &&
    !!j.anchors?.[c.index] &&
    Array.isArray(j.cases) &&
    j.cases.some(
      (x) =>
        x.caseId === c.caseId &&
        x.answer?.jobId === j.jobId &&
        x.answer.index === c.index,
    )
  );
}

// The store already checks source validity. Bind the new exclusion to
// this exact reviewed project rule, including a later project association.
// Earlier protocols and other proposals on the same page cannot supply it.
export function confirmedProjectEnding(db, r, projectId) {
  const [id] = r.evidenceRefs;
  const job = db?.get?.("episodeJob:" + id);
  if (
    !job?.scanner ||
    job.invalid ||
    job.recompute ||
    job.state !== "done" ||
    job.jobId !== id ||
    job.batchId !== r.batchId ||
    !usesOfferBoundary(job.extractorVersion) ||
    !matchesProtocol(job, job.extractorVersion, "extractorVersion") ||
    !Array.isArray(job.results)
  )
    return false;
  const i = job.results.findIndex((x) => x?.opId === r.opId);
  const result = job.results[i];
  const c = job.candidates?.[i];
  const anchor = job.anchors?.[c?.index];
  const link = result?.association;
  return (
    result?.operation === "created" &&
    !result.caseOnly &&
    result.itemId === r.itemId &&
    result.version === r.version &&
    result.caseId === r.caseIds[0] &&
    (link
      ? !job.projectId &&
        link.projectId === projectId &&
        link.index === i &&
        link.opId === r.opId
      : job.projectId === projectId) &&
    c?.caseId === result.caseId &&
    c.kind === "standard" &&
    c.projectBasis === "projectRule" &&
    c.scope === "project" &&
    c.perItem === true &&
    c.duration === "long" &&
    c.stance === "affirm" &&
    !c.ambiguous &&
    !c.pageRange &&
    !c.influenced &&
    !c.reason &&
    !c.fragment &&
    !c.questionLinked &&
    !c.optionHash &&
    c.topicHash === fingerprint(r.topic) &&
    anchor?.trusted === true &&
    !anchor.excluded &&
    !anchor.influenced &&
    c.quote?.[0] > 0 &&
    c.quote[1] === anchor.length &&
    c.quote[1] - c.quote[0] === Buffer.byteLength(r.trigger) &&
    matchesAnswer(job, c) &&
    hasLearningReceipts(
      job,
      i,
      db.get("episodeBatch:" + job.batchId)?.processorPlan,
    )
  );
}
