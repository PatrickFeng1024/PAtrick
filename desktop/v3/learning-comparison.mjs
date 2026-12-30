import { fingerprint, requireThat } from "./learning-access.mjs";
import { targetIdFor } from "./learning-association.mjs";

// Only this incompatibility is local to one candidate. An access, source
// or delivery failure must still block the task at the original boundary.
export class RetiredEvidence extends Error {
  code = "protocol";
}

export const semanticId = (c) =>
  fingerprint(c.caseId, c.kind, c.quote, c.action);
export function relatedOnPage(
  o,
  count,
  c,
  current,
  targetId,
  relevant = false,
  store,
) {
  // Select per result, before reading any old text. A project may claim
  // one reviewed statement without claiming a sibling in the same job.
  const related = [];
  for (let i = 0; i < count; i++) {
    const other = o.candidates[i],
      result = o.results[i];
    if (
      !other ||
      !result ||
      result.caseOnly ||
      (result.opId && store?.isRestricted?.(result.opId)) ||
      (!result.confirmedUnchanged && (!result.opId || !result.itemId)) ||
      result.caseId !== other.caseId ||
      result.reason === "review"
    )
      continue;
    const linked = result.association;
    if (linked && (linked.opId !== result.opId || result.itemId !== targetId))
      continue;
    const project = linked?.projectId ?? o.projectId;
    const work = "work/" + (o.workId ?? o.sessionKey);
    const sameScope =
      other.scope === "project" && project
        ? current.scope === "project/" + project
        : other.scope === "global"
          ? current.scope === "global" || current.scope === work
          : current.scope === work;
    if (
      !sameScope ||
      !(
        other.topicHash === c.topicHash ||
        (other.kind === "choice" && c.kind === "choice") ||
        (relevant && result.itemId === targetId)
      )
    )
      continue;
    const key = semanticId(other);
    if (key === semanticId(c)) continue;
    related.push({ other, result, key });
  }

  return related;
}

export async function compare(
  ctx,
  j,
  c,
  current,
  rows,
  usable,
  restore,
  readEvidence,
  checkAssociation,
) {
  const store = ctx.cognitive ?? ctx.cognitiveStore;
  const lookup =
    (await store?.lookup?.({
      scope: current.scope,
      query: current.topic,
      kind: current.kind,
    })) ?? [];
  const same = lookup.find(
    (x) =>
      x.topic === current.topic &&
      (x.kind === "memory" ||
        fingerprint(x.conditions) === fingerprint(current.conditions)),
  );
  const targetId = same?.itemId ?? targetIdFor(current);
  const prior = same ?? (await store?.detail?.(targetId));
  // A project reference is creation-only. Even a manual draft on this
  // subject must not be sent for comparison or changed by a model.
  if (
    (prior?.opId && store?.isRestricted?.(prior.opId)) ||
    (current.projectReviewOnly &&
      (prior || lookup.some((row) => row.topic === current.topic)))
  )
    return { occupied: true };
  requireThat(
    !prior || (prior.origin === "automatic" && prior.enabled && !prior.problem),
    "edited",
  );
  const invalidVersion =
    new Map(j.invalidVersions).get(targetId) ??
    ctx.db.get("episodeInvalidVersion:" + targetId)?.version;
  const baseVersion = prior?.version ?? invalidVersion ?? 0;
  const old = [],
    seen = new Set();
  const relevant = new Set();
  for (const x of lookup) {
    if (
      x.itemId !== targetId &&
      !x.matched &&
      !x.conflict &&
      !x.exceptions?.length &&
      !x.counterRefs?.length
    )
      continue;
    requireThat(x.origin === "automatic" && x.evidenceRefs?.length, "blocked");
    for (const id of x.evidenceRefs) {
      requireThat(usable(rows.get(id)), "blocked");
      relevant.add(id);
    }
  }
  for (const o of rows.values()) {
    if (
      !usable(o) ||
      !o.extracted ||
      (o.jobId === j.jobId && !j.cursor) ||
      ["skipped", "failed"].includes(o.state)
    )
      continue;
    const count = o.jobId === j.jobId ? j.cursor : o.results.length;
    const related = relatedOnPage(
      o,
      count,
      c,
      current,
      targetId,
      relevant.has(o.jobId),
      store,
    ).filter(({ key }) => !seen.has(key));
    if (!related.length) continue;
    // A retired projection is not permission to re-analyse its source.
    if (o.extractorVersion !== j.extractorVersion)
      throw new RetiredEvidence("protocol");
    const data = await readEvidence(o, "verify");
    for (const { other, result, key } of related) {
      if (seen.has(key)) continue;
      let row = o;
      if (result.association) {
        checkAssociation(o, result, data);
        row = { ...o, projectId: result.association.projectId };
      }
      const x = await restore(row, other, data);
      if (x.scope !== current.scope || x.kind !== current.kind || x.caseOnly)
        continue;
      old.push({ ...x, ref: "o" + old.length });
      seen.add(key);
    }
  }
  return { targetId, baseVersion, prior, old };
}
