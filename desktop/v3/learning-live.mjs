import { outcome, ownerInput } from "./experience.mjs";
import { anchorEvent } from "./episode-consolidator.mjs";
import { fingerprint } from "./learning-access.mjs";

export function workEvents(w) {
  if (!w || w.holdout || w.independent || w.blindGroup != null) return [];
  const events = [],
    seen = new Set();
  for (const q of w.decisions ?? []) {
    if (!q.id || !q.title || q.kind === "approval" || q.requiresApproval)
      continue;
    const common = {
      questionId: q.id,
      questionRev: q.revision,
      at: q.at ?? q.answeredAt,
      workId: w.id,
      recommendationSeen: !!(
        q.exposed ||
        q.recommended ||
        q.acceptedSuggestion
      ),
    };
    events.push({
      ...common,
      eventId: "question:" + q.id,
      text: q.title,
      actor: "assistant",
      kind: "question",
      options: q.options,
      constraints: q.constraints,
      revision: q.revision,
    });
    if (
      !q.answer ||
      !ownerInput(q) ||
      !["desktop", "feishu"].includes(q.channel)
    )
      continue;
    events.push({
      ...common,
      eventId: "answer:" + q.id,
      text: q.answer,
      actor: "user",
      origin: "owner",
      channel: q.channel,
      choiceIndex: q.choiceIndex,
      optionId: q.selectedOptionId,
      artifactDigest: q.artifactDigest,
    });
    seen.add(q.id);
  }
  for (const m of w.messages ?? []) {
    if (
      !m.id ||
      m.internal ||
      m.origin === "patrick_internal" ||
      m.approval ||
      !m.text ||
      seen.has(m.questionId)
    )
      continue;
    if (m.by !== "你" && m.by !== w.agent) continue;
    const owner =
      m.by === "你" && ownerInput(m) && !m.pasted && !m.textElements?.length;
    events.push({
      eventId: m.id,
      actor: m.by === "你" ? "user" : "assistant",
      origin: owner ? "owner" : "unverified",
      text: m.text,
      occurredAt: m.at,
      turnKey: m.turnId,
      questionId: m.questionId,
      workId: w.id,
    });
  }
  const proof = outcome(w);
  if (proof) {
    const verifiedAt =
      w.delivery?.acceptedAt ??
      w.delivery?.outcomes?.[0]?.verifiedAt ??
      w.completedAt;
    events.push({
      eventId: "outcome:" + proof.digest + ":" + proof.result,
      actor: "host",
      text: "",
      workId: w.id,
      occurredAt: verifiedAt,
      outcome: {
        verified: true,
        artifactDigest: proof.digest,
        result: proof.result,
        verifiedAt,
        proofRef: w.delivery?.messageId ?? proof.digest,
        criterion: "goal",
      },
    });
  }
  return events;
}

export function workBatch(work, authorization, previous) {
  const all = workEvents(work);
  const events = all.filter((e) => !previous.has(fingerprint(anchorEvent(e))));
  if (!events.length) return;
  const sourceRef = "work:" + work.id,
    sourceRev = fingerprint(events.map(anchorEvent));
  const range = events.map((e) => e.eventId);
  return {
    ...authorization,
    live: true,
    batchId: fingerprint(sourceRef, sourceRev, authorization.grant.grantRev),
    jobs: [
      {
        workId: work.id,
        projectId: work.projectId,
        accountRef: "local",
        sourceRef,
        sourceRev,
        sessionId: work.id,
        range,
        lineageId: work.lineage ?? work.id,
        events,
      },
    ],
  };
}
