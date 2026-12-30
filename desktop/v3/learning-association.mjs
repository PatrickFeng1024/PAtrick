import { realpathSync, statSync } from "node:fs";
import { hash } from "./journal.mjs";
import { resolveDirectory } from "./history-study.mjs";
import { fingerprint, promptVersion, requireThat } from "./learning-access.mjs";
import { adjudicate, materialize } from "./episode-consolidator.mjs";
import { cognitiveFiles, topicPath } from "./cognitive-files.mjs";

export const targetIdFor = (x) =>
  fingerprint(
    x.kind,
    x.scope,
    x.topic,
    x.kind === "standard" ? x.conditions : null,
  );

// The first digest attests the actual cwd. The remaining digests are only
// useful for detecting overlapping registrations, never for choosing a root.
export function unboundDirectory(j, directory) {
  const refs = directory?.rootRefs;
  if (
    j.scanner &&
    !j.live &&
    j.directoryBound &&
    !j.projectId &&
    j.extractorVersion === promptVersion &&
    directory?.scope === "directory" &&
    Array.isArray(refs) &&
    refs.length &&
    refs.length <= 16 &&
    refs.every((r) => typeof r === "string" && /^[a-f0-9]{64}$/.test(r))
  )
    return refs;
}

function exactProject(rootRefs, projects) {
  const id = resolveDirectory({ rootRefs }, projects);
  if (id && resolveDirectory({ rootRefs: [rootRefs[0]] }, projects) === id)
    return projects.find((p) => p.id === id);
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
  );
}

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
  if (
    current.at > now ||
    (current.validUntil != null && now >= current.validUntil)
  )
    return { ...local, reason: "limited" };
  if (
    verdict.operation !== "support" ||
    verdict.maturity !== "emerging" ||
    verdicts.length !== 1 ||
    (current.projectBasis && verdicts[0].basis !== current.projectBasis) ||
    j.gap ||
    j.recompute ||
    result.dependencies.length !== 1 ||
    result.dependencies[0] !== j.jobId
  )
    return local;
  // parseVerification returns only enums, local refs and a difference hash.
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
  const resultFor = (j, op) =>
    j.results.find((r) => r.association?.opId === op.opId);
  function guard(j, b, a, project, signal) {
    checkAccess(j, b, "extract", signal);
    checkAccess(j, b, "verify", signal);
    const latest = projectFor(a);
    const range = db.get("rangeBatch:" + b.batchId);
    const withdrawal = db.get("episodeWithdrawn:" + fingerprint(j.sourceRef));
    requireThat(
      j.state === "done" &&
        !j.reason &&
        !j.gap &&
        !j.projectId &&
        j.grantRev === b.grant.grantRev &&
        b.scanner &&
        b.state === "running" &&
        ((!range && !b.snapshotId) ||
          (range?.epoch === b.epoch &&
            range.snapshotId === b.snapshotId &&
            range.selectionDigest === b.selectionDigest &&
            range.processorPlan?.contractVersion === promptVersion &&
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
    const a = resultFor(j, op)?.association;
    if (
      !a ||
      op.scope !== "project/" + a.projectId ||
      fingerprint(unboundDirectory(j, directory)) !== fingerprint(a.rootRefs)
    )
      return false;
    try {
      const project = projectFor(a);
      guard(j, b, a, project);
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

  async function prepare(j, b, a, project, signal) {
    guard(j, b, a, project, signal);
    requireThat(
      proof(j, b, a) === a.proof &&
        j.audits[a.audit]?.stage === "verify" &&
        fingerprint(j.anchors) === j.eventDigest,
      "source",
    );
    const events = await read(j, b, null, signal);
    guard(j, b, a, project, signal);
    const c = j.candidates[a.index];
    const event = events[c.index];
    requireThat(
      c.caseId === j.results[a.index].caseId &&
        c.scope === "project" &&
        event.sourceRef === j.sourceRef &&
        event.sourceRev === j.sourceRev &&
        [event, events[0]].every(
          (e) =>
            fingerprint(unboundDirectory(j, e.directory)) ===
            fingerprint(a.rootRefs),
        ),
      "source",
    );
    const x = materialize({ ...j, projectId: project.id }, c, events);
    const verdict = adjudicate(x, [], [a.review]);
    requireThat(
      x.explicit &&
        x.scope === "project/" + project.id &&
        subjectFor(x) === a.subject &&
        x.direction === a.direction &&
        safeConclusion(x) &&
        (!x.projectBasis || a.review.basis === x.projectBasis) &&
        verdict.operation === "support" &&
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
    requireThat(input && (!a.opId || a.opId === input.opId), "source");
    remember(j, events);
    return input;
  }

  // Never merge into an existing item, even a disabled, edited or withdrawn
  // one that the normal ranked lookup would omit. Check again inside commit.
  function vacant(input) {
    const { item, opId } = input;
    const { itemId, scope, topic } = item;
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
    const a = resultFor(j, op)?.association;
    const project = a && projectFor(a);
    if (
      !project ||
      project.id !== a.projectId ||
      op.scope !== "project/" + a.projectId ||
      op.evidenceRefs.length !== 1
    )
      return false;
    const input = await prepare(j, b, a, project, AbortSignal.timeout(15000));
    return (
      op.inputDigest === fingerprint(input) &&
      (op.state === "confirmed" ||
        (a.projectRev === project.rev && vacant(input)))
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
      j = await saveJob({ ...j, results });
      guard(j, b, a, project, signal);
    };
    const input = await prepare(j, b, a, project, signal);
    const { opId, item } = input;
    let op = operation(opId);
    if (op && (!a.opId || op.inputDigest !== fingerprint(input))) return;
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
    if (op?.state !== "confirmed" || op.inputDigest !== fingerprint(input))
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
    for (const j of rows.values()) {
      if (j.state !== "done" || j.invalid) continue;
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
    for (const row of rows.values()) {
      if (row.state !== "done" || row.invalid) continue;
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
  return { run, active, verify, hasPendingIntent };
}
