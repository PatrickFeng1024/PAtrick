import { realpathSync, statSync } from "node:fs";
import { hash } from "./journal.mjs";
import { resolveDirectory } from "./history-study.mjs";
import {
  fingerprint,
  matchesProtocol,
  permits,
  promptVersion,
  usesNumberedItems,
  usesWitness,
  requireThat,
} from "./learning-access.mjs";
import { adjudicate, materialize } from "./episode-consolidator.mjs";
import { dependsOnLabel } from "./learning-identifiers.mjs";
import { exposedRows } from "./learning-privacy.mjs";
import { cognitiveFiles, topicPath } from "./cognitive-files.mjs";

export const targetIdFor = (x) =>
  fingerprint(
    x.kind,
    x.scope,
    x.topic,
    x.kind === "standard" ? x.conditions : null,
  );

const version331 = "episode-3.3.1";
const version332 = "episode-3.3.2";
const version333 = "episode-3.3.3";
const version335 = "episode-3.3.5";
const version336 = "episode-3.3.6";
const version338 = "episode-3.3.8";
const version339 = "episode-3.3.9";
const version3310 = "episode-3.3.10";
const retiredAssociation = (version) =>
  version === version331 ||
  version === version332 ||
  version === version333 ||
  version === version335 ||
  version === version336 ||
  version === version338 ||
  version === version339 ||
  version === version3310 ||
  version === "episode-3.3.11" ||
  version === "episode-3.3.12";

// This identifies the scanner's original cwd, without granting permission to
// associate it. Ancestors only detect overlapping registrations.
export function originalDirectory(j, directory) {
  const refs = directory?.rootRefs;
  if (
    j?.scanner === true &&
    !j.live &&
    j.directoryBound === true &&
    j.projectId == null &&
    (j.extractorVersion === "episode-3.3.0" ||
      retiredAssociation(j.extractorVersion) ||
      j.extractorVersion === promptVersion) &&
    directory?.scope === "directory" &&
    Array.isArray(refs) &&
    refs.length &&
    refs.length <= 16
  ) {
    for (const r of refs)
      if (typeof r !== "string" || !/^[a-f0-9]{64}$/.test(r)) return;
    return refs;
  }
}

export function unboundDirectory(j, directory) {
  if (j?.extractorVersion === promptVersion)
    return originalDirectory(j, directory);
}

function exactProject(rootRefs, projects) {
  const id = resolveDirectory({ rootRefs }, projects);
  if (id && resolveDirectory({ rootRefs: [rootRefs[0]] }, projects) === id)
    return projects.find((p) => p.id === id);
}

const workScope = (j) => "work/" + (j.workId ?? j.sessionKey);

function associationProtocol(j, b, version) {
  return (
    matchesProtocol(j, version, "extractorVersion") &&
    matchesProtocol(b.processorPlan, version) &&
    Array.isArray(j.audits) &&
    j.audits.every((audit) => matchesProtocol(audit, version))
  );
}

function proof(j, b, { index, rootRefs, audit, review, subject, direction }) {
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
    rootRefs,
    index,
    j.candidates[index],
    j.audits[audit],
    review,
    subject,
    direction,
    // 3.3.2 added the work scope. Keep the original review, including
    // relation (3.3.3), horizon (3.3.5) and any local witness (3.3.6).
    ...(j.extractorVersion === version331 ? [] : [workScope(j)]),
  );
}

function supportedReview(version, review, basis) {
  // A semantic-only page has just one reference and no prior item to alter.
  if (
    review?.agrees !== true ||
    !["create", "support"].includes(review.operation) ||
    !Array.isArray(review.support) ||
    review.support.length !== 1 ||
    review.support[0] !== "c" ||
    !Array.isArray(review.oppose) ||
    review.oppose.length !== 0 ||
    !Array.isArray(review.unrelated) ||
    review.unrelated.length !== 0 ||
    Object.hasOwn(review, "subject") ||
    Object.hasOwn(review, "predicate") ||
    (review.difference !== null &&
      (typeof review.difference !== "string" ||
        !/^[a-f0-9]{64}$/.test(review.difference)))
  )
    return false;
  const expected = basis ?? "other";
  if (!["projectFact", "projectRule", "other"].includes(expected)) return false;
  const complete =
    review.reviewMode === "semanticOnly" && review.complete === true;
  if (
    Object.hasOwn(review, "witness") &&
    (!usesWitness(version) || expected === "other" || review.witness !== true)
  )
    return false;
  const hasHorizon = usesWitness(version) || version === version335;
  if (!hasHorizon && Object.hasOwn(review, "horizon")) return false;
  if (hasHorizon || version === version333)
    return (
      complete &&
      review.relation === "independent" &&
      review.basis === expected &&
      (version === version333 ||
        expected === "other" ||
        review.horizon === "ongoing")
    );
  // Only historical local adapters could omit the ordinary classification.
  const { basis: recorded = "other" } = review;
  if (
    !retiredAssociation(version) ||
    Object.hasOwn(review, "relation") ||
    recorded !== expected
  )
    return false;
  return version === version332
    ? complete
    : !Object.hasOwn(review, "reviewMode") &&
        !Object.hasOwn(review, "complete");
}

// The receipt cannot opt itself into the witness path. Check the local
// classification both before saving it and after rereading the source.
function matchingWitness(x, review) {
  return Object.hasOwn(review, "witness")
    ? x.requireWitness === true && x.projectReviewOnly === true
    : !x.requireWitness;
}

// A numbered fact in 3.3.8 can be creation-only solely because of its
// position. matchingWitness still requires the exact local witness verdict.
function historicalReview(version, x) {
  if ((version === version335 || usesWitness(version)) && x.projectBasis) {
    if (x.requireHorizon !== true) return false;
    if (usesWitness(version) && x.projectBasis === "projectFact")
      return (
        !x.requireRelation &&
        (!x.projectReviewOnly ||
          (x.contextReview === true &&
            (usesNumberedItems(version) || x.requireWitness === true)))
      );
    if (x.projectBasis === "projectRule")
      return (
        x.requireRelation === true &&
        (!x.projectReviewOnly || x.contextReview === true)
      );
  } else if (x.requireHorizon) return false;
  if (x.projectReviewOnly) return false;
  if (version === version333 && x.projectBasis === "projectRule")
    return x.requireRelation === true;
  return !x.requireRelation && !x.contextReview;
}

const creationOnly = (value) =>
  value?.baseVersion === 0 &&
  value.relation === "create" &&
  value.conflict === false &&
  Array.isArray(value.counterRefs) &&
  value.counterRefs.length === 0;

// Product defaults can have different literal topics for different actions
// on the same object. Ordinary rules still distinguish topic and conditions.
function subjectFor(x) {
  const conditions = x.kind === "standard" ? x.conditions : null;
  const product =
    conditions?.workType === "any" && conditions.audience === "any";
  return fingerprint(x.kind, product ? null : x.topic, conditions);
}

export function awaitingProject(
  j,
  b,
  { current, result, rootRefs, verdict, verdicts, now },
) {
  const local = { ...result, caseOnly: true, operation: "unchanged" };
  const audit = j.audits?.at(-1);
  if (
    current.at > now ||
    (current.validUntil != null && now >= current.validUntil)
  )
    return { ...local, reason: "limited" };
  if (
    !associationProtocol(j, b, promptVersion) ||
    audit?.stage !== "verify" ||
    j.candidates[j.cursor]?.scope !== "project" ||
    j.candidates[j.cursor].projectBasis !== current.projectBasis ||
    current.scope !== workScope(j) ||
    verdict?.operation !== "support" ||
    verdict.maturity !== "emerging" ||
    !Array.isArray(verdicts) ||
    verdicts.length !== 1 ||
    !supportedReview(promptVersion, verdicts[0], current.projectBasis) ||
    !matchingWitness(current, verdicts[0]) ||
    j.gap ||
    j.recompute ||
    result.dependencies.length !== 1 ||
    result.dependencies[0] !== j.jobId
  )
    return local;
  // parseVerification keeps only local flags, enums, refs and a difference hash.
  // Keep the original review, never the quote, path or a work write grant.
  const association = {
    index: j.cursor,
    rootRefs,
    audit: j.audits.length - 1,
    review: verdicts[0],
    subject: subjectFor(current),
    direction: current.direction,
  };
  association.proof = proof(j, b, association);
  return { ...local, reason: "awaitingProject", association };
}

export function projectAssociations(
  ctx,
  {
    rows,
    batches,
    now,
    checkAccess,
    read,
    remember,
    saveJob,
    withStore,
    safeConclusion,
    contribution,
  },
) {
  const { db } = ctx;
  const store = () => ctx.cognitive ?? ctx.cognitiveStore;
  let files;
  const operation = (id) => db.get("cognitive:op:" + hash(id));
  const projectFor = (a) => exactProject(a.rootRefs, db.all("project:"));
  // remember() covers a whole scanner page. Only an individually checked
  // proof may activate its own confirmed input, even on the same page.
  const verifiedInputs = new WeakMap();

  // The current protocol may recover an intent. For retired versions both the
  // operation and the corresponding result must already be final.
  function associationFor(j, op) {
    if (!op?.opId || !creationOnly(op) || op.version !== 1) return;
    const r = j.results.find((r) => r.association?.opId === op.opId);
    const a = r?.association;
    if (!a || op.scope !== "project/" + a.projectId) return;
    if (j.extractorVersion === promptVersion) return a;
    if (
      retiredAssociation(j.extractorVersion) &&
      j.scanner === true &&
      !j.live &&
      op.state === "confirmed" &&
      typeof op.inputDigest === "string" &&
      j.results[a.index] === r &&
      !r.caseOnly &&
      !r.reason &&
      r.operation === "created" &&
      r.maturity === "active" &&
      r.opId === op.opId &&
      r.itemId === op.itemId &&
      r.version === op.version &&
      r.dependencies?.length === 1 &&
      r.dependencies[0] === j.jobId &&
      op.maturity === "active" &&
      op.batchId === j.batchId &&
      op.grantRev === j.grantRev &&
      op.evidenceRefs?.length === 1 &&
      op.evidenceRefs[0] === j.jobId &&
      op.caseIds?.length === 1 &&
      op.caseIds[0] === r.caseId &&
      op.sources?.length === 1 &&
      op.sources[0]?.sourceRef === j.sourceRef &&
      op.sources[0].sourceRev === j.sourceRev
    )
      return a;
  }
  function guard(j, b, a, project, signal, op) {
    const version = j.extractorVersion;
    requireThat(associationProtocol(j, b, version), "protocol");
    if (version === promptVersion) {
      checkAccess(j, b, "extract", signal);
      checkAccess(j, b, "verify", signal);
    } else {
      const saved = op && operation(a.opId);
      // The scanner's identity includes its original protocol. Re-labelling
      // a whole receipt must not make another version's job usable.
      const signature = fingerprint(
        j.sourceRef,
        j.sourceRev,
        { end: j.range.end, cursor: j.range.cursor },
        version,
      );
      requireThat(
        retiredAssociation(version) &&
          j.signature === signature &&
          j.jobId === fingerprint(j.batchId, signature) &&
          saved?.state === "confirmed" &&
          saved.rev === op.rev &&
          saved.referenceOnly === op.referenceOnly &&
          saved.inputDigest === op.inputDigest,
        "protocol",
      );
      // Check the original grants locally. Never request an online stage
      // for the retired protocol or substitute the current processor plan.
      checkAccess(j, b, null, signal);
      for (const stage of ["extract", "verify"])
        requireThat(
          permits(b.grant, j, b.processorPlan, stage, now()),
          "grant",
        );
    }
    const audit = j.audits[a.audit];
    const candidate = j.candidates[a.index];
    requireThat(
      candidate?.scope === "project" &&
        audit?.stage === "verify" &&
        supportedReview(version, a.review, candidate.projectBasis) &&
        proof(j, b, a) === a.proof,
      "source",
    );
    const account = ctx.quota?.[b.processorPlan.agent]?.account;
    requireThat(
      account == null || account === b.processorPlan.accountRef,
      "ACCOUNT_CHANGED",
    );
    const latest = projectFor(a);
    const range = db.get("rangeBatch:" + b.batchId);
    const withdrawal = db.get("episodeWithdrawn:" + fingerprint(j.sourceRef));
    requireThat(
      j.state === "done" &&
        j.batchId === b.batchId &&
        !j.reason &&
        !j.gap &&
        !j.recompute &&
        !j.projectId &&
        j.grantRev === b.grant.grantRev &&
        b.scanner &&
        b.state === "running" &&
        ((!range && !b.snapshotId) ||
          (range?.epoch === b.epoch &&
            range.snapshotId === b.snapshotId &&
            range.selectionDigest === b.selectionDigest &&
            matchesProtocol(range.processorPlan, version, "contractVersion") &&
            range.processorPlan.agent === b.processorPlan.agent &&
            range.processorPlan.accountRef === b.processorPlan.accountRef &&
            ["running", "partial", "completed"].includes(range.state) &&
            range.expiry > now())) &&
        (!withdrawal || (b.relearn && withdrawal.withdrawnAt <= b.createdAt)) &&
        batches.get(j.batchId) === b &&
        rows.get(j.jobId) === j &&
        db.get("episodeJob:" + j.jobId)?.rev === j.rev &&
        db.get("episodeBatch:" + j.batchId)?.rev === b.rev &&
        !ctx.episodeLearning.deliveryBlocked(j.sourceRef) &&
        !store().sourceInvalid?.(j.sourceRef, j.sourceRev) &&
        !!project &&
        latest?.id === project.id &&
        latest.rev === project.rev &&
        !j.results.some(
          (r) =>
            r.association?.projectId && r.association.projectId !== project.id,
        ),
      "source",
    );
  }
  // Bind only this result. Other results, even in the same message, retain
  // the scope and evidence of the original job.
  function active(j, b, op, directory) {
    const a = associationFor(j, op);
    if (
      !a ||
      op.state !== "confirmed" ||
      !op.inputDigest ||
      verifiedInputs.get(j)?.get(a.proof) !== op.inputDigest ||
      fingerprint(originalDirectory(j, directory)) !== fingerprint(a.rootRefs)
    )
      return false;
    try {
      const project = projectFor(a);
      guard(j, b, a, project, undefined, op);
      // The scanner rereads cwd at each write boundary. Between writes a
      // synchronous lookup must also reject a replaced or redirected root.
      const root = project.roots.find(
        (r) => fingerprint(r, project.ids[r]) === a.rootRefs[0],
      );
      const stat = statSync(root, { bigint: true });
      return (
        stat.isDirectory() &&
        realpathSync(root) === root &&
        project.ids[root] === stat.dev + ":" + stat.ino
      );
    } catch {
      return false;
    }
  }

  async function prepare(j, b, a, project, signal, op) {
    guard(j, b, a, project, signal, op);
    const c = j.candidates[a.index];
    const readOnly = j.extractorVersion !== promptVersion;
    requireThat(fingerprint(j.anchors) === j.eventDigest, "source");
    const events = await read(j, b, null, signal, { readOnly });
    guard(j, b, a, project, signal, op);
    const event = events[c.index];
    requireThat(
      c.caseId === j.results[a.index].caseId &&
        event.sourceRef === j.sourceRef &&
        event.sourceRev === j.sourceRev &&
        [event, events[0]].every(
          (e) =>
            fingerprint(originalDirectory(j, e.directory)) ===
            fingerprint(a.rootRefs),
        ),
      "source",
    );
    // A retired quote may have been split from its label or repeated a
    // labelled value from another event on the same scanner page.
    requireThat(
      !(c.pageRange && dependsOnLabel(event.text)) &&
        !exposedRows(
          events.map((e) => [
            e.text,
            ...(e.options ?? []).map((o) => o.title ?? o.label),
          ]),
        ).has(c.index),
      "private",
    );
    const x = materialize({ ...j, projectId: project.id }, c, events);
    requireThat(matchingWitness(x, a.review), "source");
    // Reconstruct the confirmed input from its recorded outcome. A retired
    // receipt cannot answer a new context review or authorize a new verdict.
    const verdict = readOnly
      ? {
          // A "create" review also produced a support verdict for a
          // confirmed creation. Keep the signed review itself unchanged.
          operation: x.projectReviewOnly ? "support" : a.review.operation,
          maturity: op.maturity,
          caseIds: op.caseIds,
        }
      : adjudicate(x, [], [a.review]);
    requireThat(
      x.explicit &&
        x.scope === "project/" + project.id &&
        subjectFor(x) === a.subject &&
        x.direction === a.direction &&
        safeConclusion(x) &&
        x.projectBasis === c.projectBasis &&
        (readOnly
          ? historicalReview(j.extractorVersion, x)
          : verdict.operation === "support") &&
        verdict.maturity === "active" &&
        x.at <= now() &&
        (x.validUntil == null || now() < x.validUntil),
      "source",
    );
    const input = contribution(
      j,
      b,
      x,
      c,
      verdict,
      { targetId: targetIdFor(x), baseVersion: 0 },
      [j],
    );
    const digest = fingerprint(input);
    requireThat(
      creationOnly(input) &&
        (!a.opId || a.opId === input.opId) &&
        (!op ||
          (op.itemId === input.item.itemId &&
            op.referenceOnly === input.referenceOnly &&
            op.inputDigest === digest)),
      "source",
    );
    // The store checks active() immediately after confirming, before
    // commit() returns. Pin the verified input, never activate an intent.
    if (a.opId) {
      if (!verifiedInputs.has(j)) verifiedInputs.set(j, new Map());
      verifiedInputs.get(j).set(a.proof, digest);
    }
    remember(j, events);
    return input;
  }

  // Never merge into an existing item, even a disabled, edited or withdrawn
  // one that the normal ranked lookup would omit. Check again inside commit.
  function vacant(input) {
    if (!creationOnly(input)) return false;
    const { item, opId } = input;
    const { itemId, scope, topic } = item;
    if (db.get("episodeInvalidVersion:" + itemId)?.version) return false;
    const s = store();
    const path = topicPath(item);
    // A manually added, unconfirmed section has neither a ledger entry nor
    // a lookup result. Only our own just-renamed bytes may occupy this file.
    const disk = (files ??= cognitiveFiles(ctx)).read(path).digest;
    if (disk != null && disk !== operation(opId)?.newDigest) return false;
    const subject = subjectFor(item);
    return (
      !s.has?.(itemId) &&
      !s.detail?.(itemId) &&
      !s.refresh?.({ scope })?.length &&
      !s
        .lookup({ scope, query: topic })
        .some(
          (x) =>
            x.topic === topic ||
            x.itemId === itemId ||
            subjectFor(x) === subject,
        ) &&
      !db
        .all("cognitive:op:")
        .some(
          (o) =>
            o.opId !== opId &&
            (o.itemId === itemId ||
              o.path === path ||
              (o.caseIds?.includes(input.caseIds[0]) &&
                o.scope !== scope &&
                o.scope?.startsWith("project/"))),
        )
    );
  }

  // The store can ask for verification after rename but before the original
  // result was settled. Only the exact, durable local intent may confirm it.
  async function verify(j, b, op) {
    const a = associationFor(j, op);
    if (!a || op.evidenceRefs.length !== 1) return false;
    verifiedInputs.get(j)?.delete(a.proof);
    const project = projectFor(a);
    if (!project || project.id !== a.projectId) return false;
    const input = await prepare(
      j,
      b,
      a,
      project,
      AbortSignal.timeout(15000),
      op,
    );
    return (
      op.state === "confirmed" ||
      (a.projectRev === project.rev && vacant(input))
    );
  }

  async function associate(j, index, project) {
    const b = batches.get(j.batchId);
    const result = j.results[index];
    let a = result.association;
    const signal = AbortSignal.timeout(15000);
    const update = async (patch) => {
      guard(j, b, a, project, signal);
      const results = [...j.results];
      results[index] = patch;
      // The journal clones every result, including verified siblings.
      const checked = verifiedInputs.get(j);
      j = await saveJob({ ...j, results });
      guard(j, b, a, project, signal);
      if (checked) verifiedInputs.set(j, checked);
    };
    const input = await prepare(j, b, a, project, signal);
    const { opId, item } = input;
    let op = operation(opId);
    if (
      op &&
      (!a.opId || !creationOnly(op) || op.inputDigest !== fingerprint(input))
    )
      return;
    if (!op || op.state === "requeue") {
      if ((a.opId && a.projectRev !== project.rev) || !vacant(input)) return;
      if (!a.opId) {
        // Never change job.state, cursor or job.opId. They belong exclusively
        // to the online worker, including its crash recovery and retry paths.
        a = { ...a, opId, projectId: project.id, projectRev: project.rev };
        await update({ ...result, association: a });
      }
      await withStore(() =>
        store().commit(input, async () => {
          const fresh = await prepare(j, b, a, project, signal);
          return fingerprint(fresh) === fingerprint(input) && vacant(input);
        }),
      );
      op = operation(opId);
    }
    if (
      op?.state !== "confirmed" ||
      !creationOnly(op) ||
      op.version !== 1 ||
      op.inputDigest !== fingerprint(input)
    )
      return;
    const saved = store().detail(item.itemId);
    if (!saved || saved.problem || saved.opId !== opId || saved.external)
      return;
    await update({
      caseId: result.caseId,
      dependencies: result.dependencies,
      association: a,
      operation: "created",
      maturity: op.maturity,
      opId,
      itemId: op.itemId,
      version: op.version,
    });
  }

  async function run() {
    // Check the entire set before its first write. Otherwise iteration order
    // would decide which of two opposing, equally reviewed rules wins.
    const directions = new Map();
    const eligible = [...rows.values()].filter(
      (j) =>
        j.extractorVersion === promptVersion &&
        j.state === "done" &&
        !j.invalid,
    );
    for (const j of eligible) {
      for (const r of j.results) {
        const a = r.association;
        if (!a || !r.caseOnly) continue;
        const project = projectFor(a);
        if (!project || (a.projectId && a.projectId !== project.id)) continue;
        const key = fingerprint(project.id, a.subject);
        if (!directions.has(key)) directions.set(key, a.direction);
        else if (directions.get(key) !== a.direction) directions.set(key, null);
      }
    }
    for (const row of eligible) {
      for (const [index, result] of row.results.entries()) {
        const a = result.association;
        if (
          !a ||
          a.index !== index ||
          !result.caseOnly ||
          result.reason !== "awaitingProject"
        )
          continue;
        try {
          const project = projectFor(a);
          if (
            project &&
            directions.get(fingerprint(project.id, a.subject)) === a.direction
          )
            await associate(rows.get(row.jobId), index, project);
        } catch {
          // No online retry. A later save or startup may reconcile the log.
        }
      }
    }
  }
  const hasPendingIntent = () =>
    store()?.status?.pending?.some((op) =>
      op.evidenceRefs.some((id) =>
        rows.get(id)?.results.some((r) => r.association?.opId === op.opId),
      ),
    );
  return { run, active, verify, hasPendingIntent, vacant };
}
