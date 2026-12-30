import { outcome, ownerInput } from "./experience.mjs";
import { decisionCriteria, decisionReceipt } from "./delivery.mjs";
import { anchorEvent } from "./episode-consolidator.mjs";
import { fingerprint } from "./learning-access.mjs";
import { transcriptOrigin } from "./transcript.mjs";

// The host adds this event after the answer has already been journalled.
// Reconstruct its identity from the persisted projections on both sides.
const receiptId = ({ workId, questionId, revision, selectedRef }, proof) =>
  "outcome:" + fingerprint(workId, questionId, revision, selectedRef, proof);

export function matchesDecisionProof(item, anchor) {
  const proof = anchor?.proof;
  return !!(
    proof &&
    !anchor.excluded &&
    anchor.actor === "other" &&
    item?.question &&
    item.answer &&
    item.workId &&
    item.questionId &&
    item.selectedRef &&
    Number.isSafeInteger(item.revision) &&
    item.revision > 0 &&
    anchor.questionId === item.questionId &&
    anchor.revision === item.revision &&
    anchor.at === proof.verifiedAt &&
    (item.askedAt == null || proof.verifiedAt >= item.askedAt) &&
    (item.artifactDigest == null ||
      item.artifactDigest === proof.artifactDigest) &&
    anchor.eventId === receiptId(item, proof)
  );
}

// V3.2.1 owner reviews had one goal and an explicit digest on the choice.
// Do not infer a binding from the work, ordering, or a shared digest.
function legacyReceipt(w, d, proof) {
  const [check, duplicate] = (w.evidence ?? []).filter(
    (r) =>
      r.source === "owner" &&
      r.verified === true &&
      r.digest === proof.digest &&
      r.criterionId === "goal",
  );
  const choice =
    d.choiceIndex == null
      ? d.options?.find((o) => o.id === d.selectedOptionId)
      : d.options?.[d.choiceIndex];
  if (
    w.native ||
    !check ||
    duplicate ||
    !choice?.id ||
    (choice.title ?? choice.label) !== d.answer ||
    (d.selectedOptionId != null && d.selectedOptionId !== choice.id) ||
    (check.decisionId != null && check.decisionId !== d.id) ||
    (check.decisionRev != null && check.decisionRev !== d.revision) ||
    w.decisions.filter((q) => q.id === d.id).length !== 1
  )
    return;
  return {
    criterionId: "goal",
    proofRef: check.ref ?? proof.digest,
    verifiedAt: w.completedAt,
    result: proof.result,
  };
}

function receiptEvent(w, proof, d, receipt) {
  const verifiedAt =
    receipt?.verifiedAt ??
    w.delivery?.acceptedAt ??
    w.delivery?.outcomes?.[0]?.verifiedAt ??
    w.completedAt;
  const event = {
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
      proofRef: receipt?.proofRef ?? w.delivery?.messageId ?? proof.digest,
      criterion: receipt?.criterionId ?? "goal",
    },
  };
  if (d) {
    event.questionId = d.id;
    event.questionRev = d.revision;
    const a = anchorEvent(event);
    const selectedRef = fingerprint(d.selectedOptionId ?? d.choiceIndex);
    event.eventId = receiptId(
      {
        workId: w.id,
        questionId: a.questionId,
        revision: d.revision,
        selectedRef,
      },
      a.proof,
    );
  }
  return event;
}

// Older desktop inputs have no origin. Only fill that gap on clean host
// input. Keep explicit provenance for anchorEvent on enqueue and reread.
function ownerFields(row, text = row.text) {
  const kind = transcriptOrigin(
    text === row.text ? row : { ...row, text },
    "user",
  );
  const eligible =
    ownerInput(row) &&
    row.isOwner !== false &&
    !row.unverified &&
    !row.internal &&
    !row.approval &&
    !row.outputDeferred &&
    (row.actor == null || ["owner", "user", "human"].includes(row.actor));
  const original = kind === "owner" || kind === "unverified";
  return {
    origin:
      row.origin ??
      (eligible && original && row.ownerVerified !== false
        ? "owner"
        : "unverified"),
    ownerVerified: eligible ? row.ownerVerified : false,
    isOwner: row.isOwner,
    unverified: row.unverified,
    copied: row.copied,
    imported: row.imported,
    pasted: row.pasted || kind === "pasted",
    quoted: kind === "quoted",
    automatic: kind === "automatic",
    autoReply: row.autoReply,
    requiresConfirmation: row.requiresConfirmation,
    requiresApproval: row.requiresApproval,
  };
}

// Assistant questions can travel as context even though they are never
// owner evidence. Check for carried input before assigning the agent role.
function shareableQuestion(m) {
  return (
    (m.origin == null ||
      ["native", "desktop", "feishu", "model_suggestion", "assistant"].includes(
        m.origin,
      )) &&
    m.ownerVerified !== false &&
    !m.unverified &&
    !m.internal &&
    !m.approval &&
    !m.requiresApproval &&
    !m.requiresConfirmation &&
    ["owner", "unverified"].includes(transcriptOrigin(m, "user"))
  );
}

// A manual option can be journalled as a PAtrick instruction. Only the
// decision supplies its label. A denial on either projection still wins.
function trustedReply(m, answer, agent, isReply) {
  if (agent && m.by === agent) return !isReply && shareableQuestion(m);
  const picked =
    m.by === "PAtrick" &&
    (answer.optionId != null || answer.choiceIndex != null);
  if (m.by !== "你" && !picked) return false;
  const source = picked ? { ...m, by: undefined } : m;
  return anchorEvent({ ...answer, ...ownerFields(source) }).trusted;
}

export function workEvents(w) {
  if (
    !w ||
    w.holdout ||
    w.independent ||
    w.blindGroup != null ||
    w.imported ||
    w.copied ||
    w.replay ||
    w.ownerVerified === false ||
    w.unverified ||
    w.origin === "unverified"
  )
    return [];
  const events = [],
    questions = new Map(),
    replies = new Map();
  for (const q of w.decisions ?? []) {
    // Reserve both identifiers even for a rejected decision. Its duplicate
    // message must never be reconsidered as an independent chat input.
    const pair = {};
    if (q.id) questions.set(q.id, pair);
    if (q.answerId) replies.set(q.answerId, pair);
    if (
      !q.id ||
      !q.title ||
      q.kind === "approval" ||
      q.requiresApproval ||
      !q.answer ||
      !ownerInput(q) ||
      !["desktop", "feishu"].includes(q.channel)
    )
      continue;
    const checklist =
      w.native &&
      q.returnMode === "rpc" &&
      q.selectedOptionId &&
      q.constraints == null
        ? decisionCriteria(w, q)
        : [];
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
      constraints: checklist.length
        ? checklist.map((c) => c.text)
        : q.constraints,
      revision: q.revision,
    });
    pair.answer = {
      ...common,
      eventId: "answer:" + q.id,
      text: q.answer,
      actor: "user",
      ...ownerFields(q, q.answer),
      channel: q.channel,
      choiceIndex: q.choiceIndex,
      optionId: q.selectedOptionId,
      // A later native receipt must not change an already imported answer.
      artifactDigest: w.native ? undefined : q.artifactDigest,
    };
    events.push(pair.answer);
  }
  for (const m of w.messages ?? []) {
    const reply = replies.get(m.id);
    const pair = reply ?? questions.get(m.questionId);
    if (pair) {
      if (pair.answer && !trustedReply(m, pair.answer, w.agent, !!reply))
        pair.answer.ownerVerified = false;
      continue;
    }
    if (
      !m.id ||
      m.internal ||
      m.origin === "patrick_internal" ||
      m.approval ||
      !m.text
    )
      continue;
    if (m.by !== "你" && (!w.agent || m.by !== w.agent)) continue;
    const owner = m.by === "你";
    events.push({
      eventId: m.id,
      actor: owner ? "user" : "assistant",
      ...(owner
        ? ownerFields(m)
        : {
            origin: m.origin ?? "unverified",
            ownerVerified: m.ownerVerified,
            copied: m.copied,
            imported: m.imported,
            internal: !shareableQuestion(m),
          }),
      text: m.text,
      occurredAt: m.at,
      turnKey: m.turnId,
      questionId: m.questionId,
      workId: w.id,
    });
  }
  const proof = outcome(w);
  if (proof) {
    const matching = (w.decisions ?? []).filter(
      (d) => d.artifactDigest === proof.digest,
    );
    const before = events.length;
    for (const d of matching) {
      const answer = questions.get(d.id)?.answer;
      if (
        !answer ||
        !anchorEvent(answer).trusted ||
        !Number.isSafeInteger(d.revision) ||
        d.revision < 1
      )
        continue;
      const receipt = w.delivery
        ? decisionReceipt(w, d)
        : matching.length === 1 && legacyReceipt(w, d, proof);
      if (
        receipt &&
        receipt.result === proof.result &&
        Number.isFinite(receipt.verifiedAt)
      )
        events.push(receiptEvent(w, proof, d, receipt));
    }
    // Keep the work-level receipt for display. It cannot match any choice.
    if (events.length === before) events.push(receiptEvent(w, proof));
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
