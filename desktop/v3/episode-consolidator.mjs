import {
  inNumberedLine,
  projectTextRange,
  originalNumber,
  utf8Range,
} from "./learning-units.mjs";
import { dependsOnLabel } from "./learning-identifiers.mjs";
import { hash } from "./journal.mjs";
import { episode, ownerInput, topicFor, meaning } from "./experience.mjs";
import { choiceLabel, pairRisk, resolveChoice } from "./decisions.mjs";
import {
  fingerprint,
  requireThat,
  ref,
  timeOf,
  usesAdditive,
  usesAdditionalSubject,
  usesOfferBoundary,
  usesNumberedItems,
  usesRuleBoundaries,
  usesWitness,
} from "./learning-access.mjs";

import {
  exposedRows,
  learningOptionId,
  privacyRanges,
  maskedPromptBytes,
  selectedLocation,
  occurrenceOf,
} from "./learning-privacy.mjs";
// V3.4: lexical veto engine (learning-statements.mjs) retired. Semantic
// extraction & review belong to the isolated zero-tool agent; host enforces
// only UTF-8 anchoring, privacy gating, and structural shape invariants.
const _finalMarks = /[。.!！；;？?\s]+$/u;
const core = (s) => String(s ?? "").trimStart().replace(_finalMarks, "");
const publishable = (s) => typeof s === "string" && !/[\r\n]/u.test(s) && s.trim().length > 0 && privacyRanges(s)?.length === 0;
const overlaps = (ranges, [lo, hi]) => ranges == null || ranges.some(({ start, end }) => start < hi && end > lo);
const cutsRange = (ranges, at) => ranges.some(({ start, end }) => start < at && at < end);
const qualified = () => false;
const missingRuleContext = () => false;
const assistanceOffer = () => false;
const statementVeto = () => false;
const presentProjectFact = () => true;
const projectIntentHeld = () => false;
const contextReviewEligible = () => true;
const projectReviewEligible = () => true;
const witnessEligible = () => true;
const additiveObligation = () => null;
const retentionSubject = () => null;
const productDefault = () => null;
const interpret = (part, candidate) =>
  !part
    ? { text: "", action: "", global: false, project: false, suggested: false }
    : {
        text: part.text,
        action: core(part.text),
        global: candidate?.scope === "global",
        project: candidate?.scope === "project",
        suggested: false,
        duration: candidate?.duration || "long",
        stance: candidate?.stance || "affirm",
        scope: candidate?.scope || "project",
      };
const locateStatement = (text, quoteRange, ranges = []) => {
  if (typeof text !== "string" || !Array.isArray(quoteRange) || quoteRange.length !== 2) return null;
  const [lo, hi] = quoteRange;
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo < 0 || hi <= lo) return null;
  if (ranges?.length && overlaps(ranges, [lo, hi])) return null;
  try {
    return { range: [lo, hi], text: utf8Range(text, lo, hi) };
  } catch {
    return null;
  }
};

import {
  extractContract,
  verifyContract,
  additionalSubjectContract,
  additionalSubjectPage,
  postposedClaim,
  relations,
  horizons,
} from "./learning-contract.mjs";
const prompt = (contract, data) => contract + "\n" + JSON.stringify(data);
const shape = (v, keys) =>
  requireThat(
    v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      Object.keys(v).every((k) => keys.includes(k)),
  );
const bytes = Buffer.byteLength;
const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
const slice = (text, start, end) =>
  decoder.decode(Buffer.from(text).subarray(start, end));

function naturalQuestion(text) {
  if (typeof text !== "string" || bytes(text) > 65536) return;
  const q = resolveChoice(text, "A");
  if (!q.gap) return q;
  // Accept inline "A. …，B. …" as well as the native list/table formats.
  const lines = text
    .replace(/(?:^|[：:，,；;\s]|(?<=[?？]))\s*(?=[A-F][.．)、：:）])/gu, "\n")
    .replace(/([A-F])．/gu, "$1.");
  const inline = resolveChoice(lines, "A");
  if (!inline.gap) return inline;
}

const optionRef = (o) =>
  fingerprint(
    o.id,
    o.title ?? o.label,
    o.available,
    o.recommended,
    ...(o.disabled != null || o.feasible != null
      ? [o.disabled, o.feasible]
      : []),
  );
const optionList = (q) =>
  q.options?.length
    ? q.options.map((o) => ({ ...o, title: o.title ?? o.label }))
    : (naturalQuestion(q.text)?.options.map((o) => ({
        id: o.id,
        title: o.body,
      })) ?? []);
const composite = (s) => /(?:^|[^a-z])[A-F](?:[^a-z]+)[A-F](?![a-z])/iu.test(s);
const markedSuggestion = (e) =>
  !!(
    e.recommendationSeen ||
    e.recommended ||
    e.recommendation ||
    e.acceptedSuggestion ||
    e.exposed ||
    e.suggested ||
    e.suggestion ||
    e.options?.some((o) => o.recommended)
  );

// The persisted projection contains no conversation text, including option
// titles. Hash all authority-bearing context, even when the quote is unchanged.
export function anchorEvent(e) {
  const text = e.text ?? "";
  requireThat(typeof text === "string" && text.isWellFormed(), "source");
  const eventId = ref(e.eventId ?? e.itemId ?? e.id);
  const actor = e.actor ?? e.role;
  const at = timeOf(e.occurredAt ?? e.at);
  const options = e.options ?? [];
  requireThat(Array.isArray(options), "source");
  const questionId = e.questionId ?? (options.length ? eventId : undefined);
  const owner = ["user", "owner", "human"].includes(actor);
  const choice =
    owner &&
    (e.optionId != null ||
      e.selectedOptionId != null ||
      e.choiceIndex != null ||
      !!choiceLabel(text));
  const risk = pairRisk(text);
  const trusted =
    owner &&
    ownerInput(e) &&
    !e.pasted &&
    !e.autoReply &&
    !e.copied &&
    !e.imported &&
    e.ownerVerified !== false &&
    !e.internal &&
    !e.requiresConfirmation &&
    (e.origin === "owner" ||
      (e.ownerVerified === true &&
        ["native", "desktop", "feishu"].includes(e.origin))) &&
    risk !== "approval" &&
    risk !== "survey" &&
    !e.requiresApproval;
  const outcome = e.outcome;
  const proof =
    outcome?.verified === true &&
    /^[a-f0-9]{64}$/.test(outcome.artifactDigest) &&
    ["passed", "failed", "rework"].includes(outcome.result) &&
    outcome.proofRef &&
    outcome.criterion &&
    Number.isFinite(timeOf(outcome.verifiedAt))
      ? {
          artifactDigest: outcome.artifactDigest,
          result: outcome.result,
          proofRef: fingerprint(outcome.proofRef),
          criterion: fingerprint(outcome.criterion),
          verifiedAt: timeOf(outcome.verifiedAt),
        }
      : null;
  const natural =
    actor === "assistant" && !options.length && naturalQuestion(text);
  const question =
    actor === "assistant" &&
    e.kind !== "approval" &&
    !e.requiresApproval &&
    (options.length > 0 ||
      e.kind === "question" ||
      !!natural ||
      (risk !== "approval" &&
        risk !== "survey" &&
        /^[^？?]+[？?]\s*$/u.test(text)));
  return {
    eventId,
    actor: owner ? "owner" : actor === "assistant" ? "assistant" : "other",
    at: Number.isFinite(at) ? at : null,
    digest: hash(text),
    length: bytes(text),
    trusted,
    question,
    choice,
    proof,
    questionId: questionId && fingerprint(questionId),
    revision: e.questionRev ?? e.revision ?? null,
    optionRefs: options.map(optionRef),
    influenced: markedSuggestion(e) || risk === "suggested",
    artifactDigest: /^[a-f0-9]{64}$/.test(e.artifactDigest)
      ? e.artifactDigest
      : null,
    corrects: e.corrects && fingerprint(e.corrects),
    correction:
      !!e.corrects || (owner && /更正|纠正|改用|改为|instead/iu.test(text)),
    context: fingerprint(
      e.digest,
      e.origin,
      e.turnKey,
      e.locator,
      e.workId,
      e.projectId,
      e.lineageId,
      e.channel,
      e.optionId,
      e.selectedOptionId,
      e.choiceIndex,
      e.constraints,
      e.requiresApproval,
      e.kind,
      e.aliases,
      e.sourceRev,
      e.sourceRef,
      e.accountRef,
      e.sessionId,
      e.recommendation,
      e.directory,
      ...(e.verifiedWorkId != null || e.verifiedLineageId != null
        ? [e.verifiedWorkId, e.verifiedLineageId]
        : []),
    ),
    excluded: !!(
      e.internal ||
      e.origin === "patrick_internal" ||
      e.blindGroup != null ||
      e.holdout ||
      e.independent
    ),
  };
}

// A native reply can name an earlier question. Without an ID, the only
// eligible question is the unique one in the uninterrupted exchange.
export function restoredCases(job, events, previous = []) {
  const broken = !!(job.gapDigest || job.gaps?.length || job.gap === "gap");
  const open = new Map(
    (broken ? [] : previous).filter((c) => !c.answer).map((c) => [c.caseId, c]),
  );
  const cases = new Map();
  let nearby = [...open.values()].filter(
    (c) =>
      c.sessionKey === job.sessionKey &&
      c.tail &&
      c.nextIndex != null &&
      c.nextIndex === (events[0]?.index ?? events[0]?.locator?.start),
  );
  for (const [i, a] of job.anchors.entries()) {
    const e = events[i],
      prev = events[i - 1];
    const address = { jobId: job.jobId, index: i };
    if (
      e.gapBefore ||
      e.gap ||
      prev?.gapAfter ||
      (Number.isInteger(prev?.index) &&
        Number.isInteger(e.index) &&
        prev.index + 1 !== e.index)
    ) {
      nearby = [];
      open.clear();
    }
    if (a.excluded || a.actor === "other") {
      nearby = [];
      continue;
    }
    if (a.question) {
      const id = fingerprint(job.sessionKey, a.eventId, a.revision);
      const options = optionList(e);
      const c = {
        caseId: id,
        question: address,
        questionId: a.questionId,
        revision: a.revision,
        questionAnchor: fingerprint(a),
        optionRefs: a.optionRefs,
        optionIds: options.map((o) => fingerprint(o.id)),
        titles: options.map((o) => fingerprint(o.title)),
        influenced: a.influenced,
        workId: job.workId,
        sessionKey: job.sessionKey,
        tail: i === events.length - 1,
        nextIndex: Number.isInteger(e.index)
          ? e.index + 1
          : (e.locator?.end ?? null),
        askedAt: a.at,
      };
      open.set(id, c);
      cases.set(id, c);
      nearby.push(c);
      continue;
    }
    if (a.actor !== "owner") {
      nearby = [];
      continue;
    }
    const matches = (a.questionId ? [...open.values()] : nearby).filter(
      (c) =>
        (!a.questionId || c.questionId === a.questionId) &&
        (a.revision == null || a.revision === c.revision) &&
        (c.askedAt == null || a.at == null || c.askedAt <= a.at) &&
        (!job.workId || !c.workId || job.workId === c.workId) &&
        (job.sessionKey === c.sessionKey ||
          (a.questionId && job.workId && job.workId === c.workId)),
    );
    const possible = !broken && matches.length === 1 ? matches[0] : null;
    const q =
      possible &&
      (a.choice ||
        a.questionId ||
        composite(e.text) ||
        possible.titles?.includes(fingerprint(core(e.text))) ||
        /^(?:好的?|同意|不同意|可以|按你的推荐|不行|是|否)[。！!.]*$/u.test(
          e.text.trim(),
        ))
        ? possible
        : null;
    nearby = [];
    if (q) open.delete(q.caseId);
    const caseId = q?.caseId ?? fingerprint(job.sessionKey, a.eventId);
    cases.set(caseId, {
      ...q,
      caseId,
      answer: address,
      lineageId: job.lineageId,
      influenced: !!(q?.influenced || a.influenced),
      artifactDigest: a.artifactDigest,
      selectedRef: fingerprint(
        e.selectedOptionId ??
          e.optionId ??
          e.choiceIndex ??
          choiceLabel(e.text),
      ),
      workId: job.workId,
      sessionKey: job.sessionKey,
    });
  }
  return [...cases.values()];
}

export function unmaskedRows(events, context = []) {
  const fields = (e) => [
    e.text,
    ...(e.options ?? []).flatMap((o) => [o?.id, o?.title ?? o?.label]),
  ];
  const rows = events.map(fields);
  for (const q of context) rows[Number(q.ref.slice(1))]?.push(...fields(q));
  return exposedRows(rows);
}
function safeOptions(options = []) {
  return options.every(
    (o) =>
      learningOptionId(o?.id) && privacyRanges(o.title ?? o.label) !== null,
  );
}
function wireEvent(e, a, index, start, end) {
  const row = {
    ref: "e" + index,
    actor: a.actor,
    start,
    end,
    text: slice(e.text, start, end),
  };
  if (a.question && e.options?.length)
    row.options = e.options.map((o) => ({
      id: o.id,
      title: o.title ?? o.label,
      recommended: !!o.recommended,
    }));
  return row;
}
function buildExtraction(events, anchors, page, context) {
  return prompt(extractContract, {
    context: context.filter((q) => page.some((r) => q.ref === "q" + r.index)),
    events: page.map(({ index, start, end }) =>
      wireEvent(events[index], anchors[index], index, start, end),
    ),
  });
}
export function extractionPrompt(events, anchors, page, context = []) {
  const bare = unmaskedRows(events, context);
  for (const { index, start, end } of page) {
    const e = events[index],
      a = anchors[index];
    const ranges = privacyRanges(e.text);
    requireThat(
      !a.excluded &&
        !bare.has(index) &&
        ((!start && end === a.length) ||
          ranges?.length === 0 ||
          !dependsOnLabel(e.text)) &&
        (a.actor === "assistant" ||
          (a.actor === "owner" &&
            a.trusted &&
            a.at &&
            anchorEvent(e).trusted)) &&
        e.origin !== "attachment" &&
        a.digest === hash(e.text) &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        start < end &&
        end <= a.length &&
        ranges &&
        !cutsRange(ranges, start) &&
        !cutsRange(ranges, end) &&
        safeOptions(e.options),
      "private",
    );
  }
  const text = buildExtraction(events, anchors, page, context);
  requireThat(Number.isFinite(maskedPromptBytes(text, true)), "private");
  return text;
}

export function splitExtraction(
  events,
  anchors,
  limit,
  context = [],
  linkedQuestions,
) {
  const pages = [],
    withheld = [];
  const bare = unmaskedRows(events, context);
  let page = [];
  const measure = (rows) =>
    maskedPromptBytes(buildExtraction(events, anchors, rows, context), true);
  for (const [index, a] of anchors.entries()) {
    const e = events[index];
    if (a.excluded || a.actor === "other" || !a.length) continue;
    if (
      a.actor === "owner" &&
      (!a.trusted || !a.at || !anchorEvent(e).trusted)
    ) {
      withheld.push(index);
      continue;
    }
    const ranges = privacyRanges(e.text);
    if (
      bare.has(index) ||
      e.origin === "attachment" ||
      !ranges ||
      !safeOptions(e.options)
    ) {
      withheld.push(index);
      continue;
    }
    if (
      a.actor === "assistant" &&
      linkedQuestions &&
      !linkedQuestions.has(index)
    )
      continue;
    // Budget short answers by output capacity, not just input bytes. Flush
    // before a question so it stays with its owner answer where possible.
    if (page.filter((r) => anchors[r.index].actor === "owner").length >= 6) {
      pages.push(page);
      page = [];
    }
    const range = { index, start: 0, end: a.length };
    const combined = measure([...page, range]);
    if (combined <= limit) {
      page.push(range);
      continue;
    }
    const size = measure([range]);
    if (
      !Number.isFinite(size) ||
      !Number.isFinite(combined) ||
      (size > limit && ranges.length > 0 && dependsOnLabel(e.text))
    ) {
      withheld.push(index);
      continue;
    }
    if (page.length) pages.push(page);
    page = [];
    if (size <= limit) {
      page = [range];
      continue;
    }
    const data = Buffer.from(e.text),
      pieces = [];
    let start = 0;
    while (start < a.length) {
      // A long address can shrink to a single alias. Include it in full
      // on the next page, or back up before its first byte.
      let end = Math.min(a.length, start + limit);
      const first = ranges.find((r) => r.start === start);
      if (first) end = Math.max(end, first.end);
      let found = false;
      while (end > start) {
        while ((data[end] & 192) === 128) end--;
        const cut = ranges.find((r) => r.start < end && end < r.end);
        if (cut) end = cut.start;
        if (end <= start) break;
        const row = { index, start, end };
        const overflow = measure([row]) - limit;
        if (overflow <= 0) {
          // Prefer a nearby sentence boundary so independent statements
          // can still be checked against their entire source paragraph.
          const part = decoder.decode(data.subarray(start, end));
          const boundary = part.search(/[。！？；;\n][^。！？；;\n]*$/u);
          if (end < a.length && boundary > part.length / 2) {
            const stop = start + bytes(part.slice(0, boundary + 1));
            if (
              !cutsRange(ranges, stop) &&
              measure([{ ...row, end: stop }]) <= limit
            )
              row.end = stop;
          }
          pieces.push([row]);
          start = row.end;
          found = true;
          break;
        }
        end -= Math.max(1, Math.min(overflow, Math.floor((end - start) / 2)));
      }
      if (!found) break;
    }
    // Never publish just the beginning of an unsplittable message.
    if (start === a.length) pages.push(...pieces);
    else withheld.push(index);
  }
  if (page.length) pages.push(page);
  return { pages, withheld };
}

// Alias restoration happens before parsing. Do not write the restored value
// to the projection, or accept a substring of an address as public text.
function excerpt(text, part, ranges, lo, hi, punctuation = false) {
  requireThat(typeof part === "string" && part.trim() && part.isWellFormed());
  const within = slice(text, lo, hi);
  let needle = part.trim();
  if (punctuation && !within.includes(needle)) needle = core(needle);
  const at = within.indexOf(needle);
  requireThat(needle && at >= 0 && at === within.lastIndexOf(needle));
  const start = lo + bytes(within.slice(0, at)),
    end = start + bytes(needle);
  requireThat(!cutsRange(ranges, start) && !cutsRange(ranges, end));
  return [start, end];
}
export function parseExtraction(value, job, events, page) {
  shape(value, ["coverage", "candidates", "missing"]);
  const refs = page.map((r) => "e" + r.index);
  requireThat(
    JSON.stringify(value.coverage) === JSON.stringify(refs) &&
      Array.isArray(value.candidates) &&
      value.candidates.length <= 64,
  );
  const missing = value.missing ?? [];
  requireThat(Array.isArray(missing) && missing.every((x) => refs.includes(x)));
  const owners = new Map();
  for (const row of page)
    if (job.anchors[row.index].actor === "owner")
      owners.set("e" + row.index, row);
  function decode(c) {
    shape(c, [
      "kind",
      "answerRef",
      "ownerQuote",
      "stance",
      "scope",
      "duration",
      "reason",
      "questionRef",
      "optionId",
      "recommendationSeen",
      "action",
    ]);
    const row = owners.get(c.answerRef);
    requireThat(
      row &&
        [
          "fact",
          "projectRule",
          "projectFact",
          "preference",
          "standard",
          "choice",
          "correction",
          "exception",
          "rejection",
        ].includes(c.kind) &&
        ["affirm", "reject", "uncertain"].includes(c.stance) &&
        ["long", "limited", "once", "unknown"].includes(c.duration) &&
        ["project", "global", "work"].includes(c.scope) &&
        (c.optionId == null || learningOptionId(c.optionId)) &&
        (c.recommendationSeen == null ||
          typeof c.recommendationSeen === "boolean"),
    );
    const { index, start, end } = row;
    const text = events[index].text;
    const ranges = privacyRanges(text);
    requireThat(
      ranges &&
        job.anchors[index].digest === hash(text) &&
        !job.anchors[index].excluded &&
        !cutsRange(ranges, start) &&
        !cutsRange(ranges, end),
    );
    const selected = selectedLocation(c);
    if (selected)
      requireThat(
        selected[0] >= start &&
          selected[1] <= end &&
          selected[0] < selected[1] &&
          !cutsRange(ranges, selected[0]) &&
          !cutsRange(ranges, selected[1]) &&
          slice(text, ...selected) === c.ownerQuote,
      );
    const numbered =
      selected &&
      usesNumberedItems(job.extractorVersion) &&
      ["projectFact", "projectRule"].includes(c.kind) &&
      c.recommendationSeen === false;
    // First validate the exact original selection. A numbering prefix can
    // be outside the claim, but never remove data from a partial message.
    const quote =
      numbered &&
      !start &&
      end === bytes(text) &&
      !ranges.length &&
      c.action == null &&
      c.reason == null
        ? projectTextRange(text, selected)
        : (selected ?? excerpt(text, c.ownerQuote, ranges, start, end, true));
    const action =
      c.action == null
        ? quote
        : excerpt(text, c.action, ranges, ...quote, true);
    const reason =
      c.reason == null
        ? null
        : excerpt(text, c.reason, ranges, ...(selected ?? [start, end]));
    const projectBasis = ["projectFact", "projectRule"].includes(c.kind)
      ? c.kind
      : undefined;
    const kind = projectBasis
      ? projectBasis === "projectFact"
        ? "fact"
        : "standard"
      : c.kind;
    const part = locateStatement(text, quote, ranges, projectBasis);
    const caseItem = job.cases.find((x) => x.answer?.index === index);
    requireThat(
      caseItem &&
        (c.questionRef == null ||
          (caseItem.question &&
            c.questionRef ===
              (caseItem.question.jobId === job.jobId &&
              refs.includes("e" + caseItem.question.index)
                ? "e" + caseItem.question.index
                : "q" + index))),
    );
    const topic = topicFor(
      slice(text, ...quote),
      kind === "fact" || kind === "preference" ? "memory" : "standard",
    );
    return {
      index,
      caseId: caseItem.caseId,
      quote,
      action,
      reason,
      kind,
      ...(projectBasis && { projectBasis }),
      // A statement found by searching the text cannot opt into a wider
      // review. Only exact, host-resolved units with a per-item answer can.
      ...(numbered && { perItem: true }),
      scope: c.scope,
      stance: c.stance,
      duration: c.duration,
      influenced:
        (caseItem.question && caseItem.influenced) ||
        markedSuggestion(events[index]) ||
        !!c.recommendationSeen,
      questionLinked: c.questionRef != null,
      ...(start > 0 || end < bytes(text) ? { pageRange: [start, end] } : {}),
      optionHash: c.optionId == null ? null : fingerprint(c.optionId),
      topicHash: fingerprint(topic),
      fragment: (start > 0 || end < bytes(text)) && !part.complete,
    };
  }
  // A malformed proposal must not erase a separately verifiable sentence
  // from the same answer. Coverage and explicit missing refs remain strict.
  const rejected = new Set(missing),
    decoded = new Map();
  let retry = false,
    invalidRef = false;
  for (const c of value.candidates) {
    try {
      const d = decode(c);
      if (missing.includes(c.answerRef)) continue;
      const id = fingerprint(
        d.index,
        d.kind,
        d.quote[0],
        core(slice(events[d.index].text, ...d.quote)),
      );
      const prior = decoded.get(id);
      if (!prior) decoded.set(id, d);
      else if (
        [
          "stance",
          "duration",
          "scope",
          "optionHash",
          "influenced",
          "perItem",
          "projectBasis",
        ].some((k) => prior[k] !== d[k]) ||
        fingerprint(prior.action, prior.reason) !==
          fingerprint(d.action, d.reason)
      )
        prior.ambiguous = true;
    } catch (err) {
      if (err.code !== "format") throw err;
      // Only page-local owner refs can identify a source. Report a gap
      // separately when there is no safe event to attach the failure to.
      if (owners.has(c?.answerRef)) rejected.add(c.answerRef);
      else invalidRef = true;
      // Empty quotes are the explicit per-proposal rejection sentinel of
      // isolatedAnalysis. Other all-malformed responses still get a retry.
      if (c?.ownerQuote !== "") retry = true;
    }
  }
  const candidates = [...decoded.values()];
  for (const d of candidates) {
    if (
      candidates.some(
        (o) =>
          o.index === d.index &&
          o !== d &&
          o.quote[0] === d.quote[0] &&
          (o.stance !== d.stance ||
            (o.quote[1] === d.quote[1] && o.kind !== d.kind)),
      )
    )
      d.ambiguous = true;
  }
  requireThat(!retry || candidates.length || missing.length);
  // An attributable bad quote is a local case, not a missing source.
  // Store only indexes into the original evidence, never the invented text.
  const unverified = [...rejected]
    .filter((ref) => owners.has(ref))
    .map((ref) => owners.get(ref).index);
  return { candidates, missing, unverified, ...(invalidRef && { invalidRef }) };
}

function decision(link, question, answer, c, job) {
  if (
    !link?.question ||
    !question ||
    !c.questionLinked ||
    composite(answer.text) ||
    question.requiresApproval ||
    question.kind === "approval" ||
    fingerprint(anchorEvent(question)) !== link.questionAnchor ||
    (question.questionRev ?? question.revision ?? null) !== link.revision ||
    (question.questionId != null &&
      fingerprint(question.questionId) !== link.questionId) ||
    (answer.selectedOptionId != null &&
      answer.optionId != null &&
      answer.selectedOptionId !== answer.optionId) ||
    (answer.questionId != null &&
      fingerprint(answer.questionId) !== link.questionId) ||
    (answer.questionRev != null && answer.questionRev !== link.revision)
  )
    return;
  const options = optionList(question);
  if (
    !options.length ||
    !safeOptions(options) ||
    fingerprint(options.map((o) => fingerprint(o.id))) !==
      fingerprint(link.optionIds) ||
    fingerprint(options.map((o) => fingerprint(o.title))) !==
      fingerprint(link.titles) ||
    (question.options?.length &&
      fingerprint(options.map(optionRef)) !== fingerprint(link.optionRefs))
  )
    return;
  const exact = core(answer.text);
  const label = choiceLabel(answer.text);
  const selected =
    options.find((o) => o.title === exact || o.id === exact) ??
    (label &&
      (options.find((o) => o.id === label) ??
        options[label.charCodeAt(0) - 65]));
  if (
    !selected ||
    (c.optionHash && c.optionHash !== fingerprint(selected.id)) ||
    (answer.choiceIndex != null && selected !== options[answer.choiceIndex]) ||
    ((answer.optionId ?? answer.selectedOptionId) != null &&
      selected.id !== (answer.optionId ?? answer.selectedOptionId))
  )
    return;

  // Natural-language labels are useful local evidence. Never synthesize
  // a native revision, a decision ID or a delivery binding for them.
  const local = {
    selected: selected.title,
    selectedRef: selected.id,
    gap: "missing_context",
  };
  if (
    !question.options?.length ||
    !link.questionId ||
    !Number.isSafeInteger(link.revision) ||
    link.revision < 1 ||
    (answer.questionId != null &&
      answer.questionRev == null &&
      answer.revision == null) ||
    (question.title != null && question.title !== question.text) ||
    qualified(question.text) ||
    options.some((o) => qualified(o.title)) ||
    pairRisk(question.text) !== "unknown" ||
    !Array.isArray(question.constraints) ||
    question.constraints.some((t) => !publishable(t) || qualified(t))
  )
    return local;
  const id = question.questionId ?? question.eventId;
  const resolved = episode(
    {
      ...question,
      id,
      title: question.text,
      revision: link.revision,
      options,
      choiceIndex: answer.choiceIndex,
      selectedOptionId: selected.id,
    },
    answer.text,
    { id, revision: link.revision, lineage: job.lineageId },
  );
  return resolved.selectedRef === selected.id ? resolved : local;
}

function conditionsFor(context, topic) {
  const document = /文档|document/iu.test(context);
  const report = /报告|周报|月报|日报|汇报|report/iu.test(context);
  const internal = /内部|internal/iu.test(context);
  const external = /外部|对外|external/iu.test(context);
  return {
    object: document ? "document" : report ? "report" : topic,
    audience:
      internal === external ? "unknown" : internal ? "internal" : "external",
    workType: document || report ? "writing" : "unknown",
  };
}

export function materialize(job, c, events, question, proofs = []) {
  const a = job.anchors[c.index],
    e = events[c.index],
    text = e.text;
  const link = job.cases.find(
    (x) => x.caseId === c.caseId && x.answer?.index === c.index,
  );
  const raw = slice(text, ...c.quote),
    excerpt = slice(text, ...c.action);
  const ranges = privacyRanges(text);
  const checkOffer =
    usesOfferBoundary(job.extractorVersion) &&
    job.scanner === true &&
    c.scope === "project" &&
    c.kind === "standard";
  const part = locateStatement(
    text,
    c.quote,
    ranges ?? [],
    c.projectBasis,
    checkOffer && c.perItem && !c.pageRange && !job.recompute,
  );
  const spec = interpret(part, c, a.at);
  const choosing = c.kind === "choice";
  const kind = ["fact", "preference"].includes(c.kind) ? "memory" : "standard";
  const q = choosing && link?.question ? question : undefined;
  const choice = choosing && decision(link, q, e, c, job);
  const recommendation = !!(
    c.influenced ||
    markedSuggestion(e) ||
    spec.suggested ||
    pairRisk(part.text ?? raw) === "suggested" ||
    (q && (markedSuggestion(q) || pairRisk(q.text) === "suggested"))
  );
  const global = c.scope === "global" && spec.global && !spec.project;
  const scope = global
    ? "global"
    : c.scope === "project" && job.projectId
      ? "project/" + job.projectId
      : "work/" + (job.workId ?? job.sessionKey);
  const current = usesNumberedItems(job.extractorVersion);
  const witnessed = usesWitness(job.extractorVersion);
  // CRLF used to keep a whole message local. Preserve this limitation on
  // authority even if its complete, numbered rows can now be screened.
  const windowsRow = text.includes("\r");
  const currentProtocol = witnessed || job.extractorVersion === "episode-3.3.5";
  // Rebuild confirmed historical input exactly, including the review of
  // adjacent clauses that first appeared in 3.3.3. Never send an old job.
  const contextProtocol =
    currentProtocol || job.extractorVersion === "episode-3.3.3";
  const multiline =
    contextProtocol &&
    /[\r\n]/u.test(raw) &&
    publishable(raw.replace(/[\r\n]+/gu, " "));
  const privateQuote =
    !ranges || part.private || overlaps(ranges, c.quote) || !publishable(raw);
  const quote = privateQuote ? "" : raw;
  const additive =
    usesAdditive(job.extractorVersion) &&
    c.kind === "standard" &&
    c.projectBasis === "projectRule" &&
    c.perItem === true &&
    !!additiveObligation(quote);
  // A proposed action may be just the object of a prohibition. Keep the
  // entire negative sentence, including its subject, instead of inverting it.
  const defaultRule =
    c.projectBasis === "projectRule" ? productDefault(quote) : null;
  const language =
    kind === "standard" &&
    !choosing &&
    !spec.negative &&
    !qualified(quote) &&
    /(?:内部|外部|对外|自用)(?:文档|报告|周报|月报|日报)(?:以后|今后|都|默认|一律|统一|必须|应当|使用|采用|写成|用|以|[，, ])+(简体中文|繁体中文|中文|英文|双语)(?:撰写|编写)?[。！! ]*$/u.exec(
      quote,
    )?.[1];
  const selected =
    choice?.selected ??
    (spec.negative
      ? quote
      : defaultRule?.action || language || (c.projectBasis ? quote : excerpt));
  const action = !privateQuote && publishable(selected) ? selected : "";
  const reason =
    ranges && c.reason && !overlaps(ranges, c.reason)
      ? slice(text, ...c.reason)
      : null;
  const context =
    q && !q.options?.length
      ? (naturalQuestion(q.text)?.title ?? q.text)
      : (q?.text ?? quote);
  const questionRanges = q && privacyRanges(q.text);
  const retention =
    currentProtocol && c.projectBasis === "projectRule"
      ? retentionSubject(quote)
      : undefined;
  const subject =
    q && questionRanges?.length !== 0
      ? ""
      : topicFor(retention ? retention + "保存期限" : context, kind);
  const topic = publishable(subject) && !privateQuote ? subject : "";
  const conditions =
    c.projectBasis === "projectRule" && qualified(quote)
      ? { object: topic, audience: "unknown", workType: "unknown" }
      : defaultRule
        ? { object: defaultRule.object, audience: "any", workType: "any" }
        : conditionsFor(context, topic);
  const options = q && optionList(q);
  const shareable = q && questionRanges !== null && safeOptions(options);
  const narrow = c.scope === "project" && !job.projectId;
  const authenticated =
    job.workId &&
    job.lineageId &&
    (!job.scanner || (e.verifiedWorkId && e.verifiedLineageId)) &&
    (!e.verifiedWorkId || e.verifiedWorkId === job.workId) &&
    (!e.verifiedLineageId || e.verifiedLineageId === job.lineageId) &&
    !e.possibleDuplicate &&
    !e.aliases?.length;
  let caseReason;
  if (
    !a.trusted ||
    a.excluded ||
    !a.at ||
    !link ||
    fingerprint(a) !== fingerprint(anchorEvent(e))
  )
    caseReason = "author";
  else if (multiline && ranges && !part.private && !overlaps(ranges, c.quote))
    caseReason = "contextUnclear";
  else if (
    privateQuote ||
    !action ||
    (q && (!shareable || questionRanges?.length !== 0))
  )
    caseReason = "privacy";
  else if (c.fragment || !part.complete) caseReason = "fragment";
  else if (
    windowsRow &&
    !(
      current &&
      c.projectBasis === "projectRule" &&
      c.kind === "standard" &&
      c.perItem &&
      !c.pageRange &&
      ranges?.length === 0 &&
      originalNumber(text, c.quote)
    )
  )
    caseReason = "contextUnclear";
  else if (
    usesAdditionalSubject(job.extractorVersion) &&
    quote.trimStart().startsWith("不只是") &&
    !postposedClaim(quote)
  )
    caseReason = "contextUnclear";
  else if (current && !choosing && statementVeto(text, c, additive))
    caseReason = "contextUnclear";
  else if (checkOffer && assistanceOffer(text, c))
    caseReason = "contextUnclear";
  else if (spec.once) caseReason = "once";
  else if (recommendation) caseReason = "influence";
  else if (witnessed && c.projectBasis && projectIntentHeld(text, c, part))
    caseReason = "contextUnclear";
  else if (
    (c.scope === "global" && !global) ||
    (scope.startsWith("work/") && !job.workId && !job.sessionKey) ||
    (narrow && (choosing || !job.scanner))
  )
    caseReason = "scope";
  else if (
    c.ambiguous ||
    (currentProtocol &&
      c.projectBasis === "projectFact" &&
      !presentProjectFact(quote)) ||
    spec.uncertain ||
    c.stance !== "affirm" ||
    c.kind === "exception" ||
    c.kind === "rejection" ||
    !topic
  )
    caseReason = "ambiguous";
  else if (choosing) {
    if (
      !choice ||
      !q ||
      composite(text) ||
      choice.gap === "forced_choice" ||
      c.quote[0] !== bytes(text) - bytes(text.trimStart()) ||
      core(text) !== core(quote)
    )
      caseReason = "ambiguous";
    else if (!authenticated || choice.gap !== "") caseReason = "independence";
  } else if (
    !spec.explicit ||
    a.choice ||
    a.questionId ||
    c.optionHash ||
    c.questionLinked
  )
    caseReason = "unverified";

  // Only a full, single owner event may resolve a possible neighbouring
  // constraint. The verifier still has to confirm every page. Never apply
  // this new interpretation to a proof created with a retired contract.
  const mayReview =
    c.scope === "project" &&
    c.duration === "long" &&
    c.stance === "affirm" &&
    !c.ambiguous &&
    !c.pageRange &&
    !!topic &&
    !a.choice &&
    !a.questionId &&
    !c.questionLinked &&
    !c.optionHash &&
    !!link &&
    !link.question &&
    !privateQuote;
  const reviewable =
    mayReview && c.projectBasis === "projectRule" && c.kind === "standard";
  // A retention parameter always takes the creation-only path, even
  // when spaces make the duration look unlike an expiry to an old parser.
  if ((additive || windowsRow || retention !== undefined) && !caseReason)
    caseReason = "unverified";
  const unresolved = caseReason === "ambiguous" || caseReason === "unverified";
  const priorReview =
    !additive &&
    !windowsRow &&
    retention === undefined &&
    contextProtocol &&
    unresolved &&
    reviewable &&
    !a.influenced &&
    !link.influenced &&
    contextReviewEligible(text, c, part, spec, currentProtocol);
  // The text-wide risk signal may refer to a separate requirement. Never
  // override an event marker, a recommendation on this item, or a question.
  const extraReview =
    !additive &&
    !windowsRow &&
    retention !== null &&
    currentProtocol &&
    !priorReview &&
    (unresolved || caseReason === "once") &&
    reviewable &&
    c.perItem === true &&
    !recommendation &&
    !job.recompute &&
    (!link.influenced || a.influenced) &&
    projectReviewEligible(text, c, part, spec);
  // A lexical miss is not a veto. Demand an independent pair of literal
  // spans before publishing a new project fact or reference. Never allow
  // a held or incomplete item to opt into this path.
  const requireWitness =
    witnessed &&
    unresolved &&
    !priorReview &&
    !extraReview &&
    mayReview &&
    c.perItem === true &&
    !job.recompute &&
    !a.influenced &&
    !link.influenced &&
    !recommendation &&
    retention === undefined &&
    ranges?.length === 0 &&
    (reviewable || (c.projectBasis === "projectFact" && c.kind === "fact")) &&
    witnessEligible(text, c, part, spec, current && reviewable, additive);
  // The only difference may be a list marker. Removing it must never
  // turn a project reference into an unqualified product default.
  const item = witnessed && c.projectBasis && inNumberedLine(text, c.quote);
  const itemReview =
    item &&
    c.perItem === true &&
    (!caseReason || priorReview) &&
    mayReview &&
    !job.recompute &&
    !recommendation;
  if (item && !itemReview && !caseReason) caseReason = "contextUnclear";
  // A recovered neighbour is creation-only. It cannot take part in voting,
  // promotion or changes to an existing rule.
  const neighbor =
    part.afterOffer &&
    !caseReason &&
    reviewable &&
    !a.influenced &&
    !link.influenced &&
    !recommendation;
  if (part.afterOffer && !neighbor) caseReason = "contextUnclear";
  const projectReviewOnly =
    extraReview || requireWitness || itemReview || neighbor;
  const contextReview = (priorReview && !item) || projectReviewOnly;
  if (contextReview && (!part.afterOffer || neighbor)) caseReason = undefined;
  if (
    !caseReason &&
    usesRuleBoundaries(job.extractorVersion) &&
    kind === "standard" &&
    !choosing &&
    (additive ||
      part.afterOffer ||
      !projectReviewOnly ||
      defaultRule ||
      language) &&
    missingRuleContext(text, c.quote, itemReview)
  )
    caseReason = "contextUnclear";
  const occurrence =
    contextProtocol && !privateQuote ? occurrenceOf(text, c.quote) : undefined;
  // An unassigned archive may retain a local, emerging reference in
  // its original session. It cannot establish a project rule or vote.
  const explicit = !caseReason && !choosing && !narrow;
  const independent = !caseReason && choosing;
  return {
    scope,
    topic,
    kind,
    conditions: contextReview
      ? { object: topic, audience: "unknown", workType: "unknown" }
      : conditions,
    caseId: c.caseId,
    quote,
    action: contextReview ? quote : action,
    ...(contextReview && { contextReview: true }),
    ...(contextProtocol &&
      c.projectBasis === "projectRule" && { requireRelation: true }),
    ...(currentProtocol && c.projectBasis && { requireHorizon: true }),
    ...(projectReviewOnly && { projectReviewOnly: true }),
    ...(requireWitness && { requireWitness: true }),
    ...(occurrence && { occurrence }),
    owner:
      // Extraction may be paged. A live verification must see the whole
      // utterance (including other pages), or fail closed at the byte limit.
      c.pageRange &&
      !occurrence &&
      (caseReason || (!contextProtocol && !part.needsContext))
        ? slice(text, ...c.pageRange)
        : text,
    question: shareable ? q.text : undefined,
    options: shareable
      ? options.map((o) => ({ id: o.id, title: o.title }))
      : undefined,
    reason: publishable(reason) ? reason : null,
    at: a.at,
    explicit,
    independent,
    ...(c.projectBasis && { projectBasis: c.projectBasis }),
    referenceOnly: !caseReason && narrow,
    once: spec.once && !projectReviewOnly,
    recommendation,
    lineageId: job.lineageId,
    workId: job.workId,
    eventId: a.eventId,
    sourceKey: job.sourceRef ? fingerprint(job.sourceRef) : undefined,
    key: choice?.questionKey,
    direction:
      choice?.value ?? fingerprint(meaning(contextReview ? quote : action)),
    correction: !!(
      explicit &&
      !contextReview &&
      spec.correction &&
      a.correction
    ),
    validUntil: spec.validUntil,
    proofs: independent
      ? proofs.filter(
          (p) =>
            p.verified !== false &&
            p.criterion &&
            p.proofRef &&
            /^[a-f0-9]{64}$/u.test(p.artifactDigest) &&
            Number.isFinite(p.verifiedAt) &&
            (!link.artifactDigest ||
              p.artifactDigest === link.artifactDigest) &&
            p.verifiedAt >= a.at,
        )
      : [],
    caseOnly: !!caseReason,
    ...(caseReason ? { caseReason } : {}),
  };
}

export function verificationPages(
  current,
  old,
  targetId,
  baseVersion,
  limit,
  additionalSubject = false,
) {
  const data = { targetId, baseVersion, candidate: current };
  const groups = [];
  let rows = [];
  const build = (old, page, total) =>
    prompt(verifyContract, { ...data, page, total, old });
  // Measure the full evidence set first. A privacy refusal across rows
  // cannot be fixed by splitting them into smaller batches.
  if (old.length)
    requireThat(
      Number.isFinite(maskedPromptBytes(build(old, 1, 1))),
      "private",
    );
  for (const row of old) {
    const next = [...rows, row];
    if (
      next.length > 7 ||
      maskedPromptBytes(build(next, old.length, old.length)) > limit
    ) {
      if (rows.length) groups.push(rows);
      rows = [];
    }
    rows.push(row);
  }
  groups.push(rows);
  return groups.map((old, i) => {
    const payload = { ...data, page: i + 1, total: groups.length, old };
    let text = prompt(verifyContract, payload);
    const size = maskedPromptBytes(text);
    requireThat(Number.isFinite(size), "private");
    requireThat(size <= limit, "oversize");
    // Never repaginate, truncate evidence or retry to fit the optional hint.
    if (additionalSubject && additionalSubjectPage(payload)) {
      const guided = prompt(additionalSubjectContract, payload);
      const bytes = maskedPromptBytes(guided);
      requireThat(Number.isFinite(bytes), "private");
      if (bytes <= limit) text = guided;
    }
    return {
      text,
      refs: ["c", ...old.map((x) => x.ref)],
      page: i + 1,
      targetId,
      baseVersion,
      reviewMode: current.reviewMode,
    };
  });
}
// The response contains no trusted locations. Require exactly one ordered,
// non-overlapping pair anchored to this particular unmasked, public quote.
// Keep only the host result, never the model's strings or reported offsets.
function witnessPair(quote, subject, predicate) {
  if (typeof quote !== "string" || !quote) return false;
  // A Chinese full stop can be part of the original predicate. Verify
  // it at the same position, and still require a unique, safe body.
  if (
    typeof predicate === "string" &&
    predicate.endsWith("。") &&
    quote.endsWith(predicate)
  )
    predicate = predicate.slice(0, -1);
  if (
    ![subject, predicate].every(
      (s) =>
        typeof s === "string" &&
        s.length <= 256 &&
        s === s.trim() &&
        s.isWellFormed() &&
        (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2 &&
        !/[\r\n。！？!?；;⟦⟧]/u.test(s) &&
        publishable(s),
    )
  )
    return false;
  if (quote.includes("不只是")) {
    // A literal but partial quote of the first action proves neither the
    // second obligation nor its subject. Only keep this boolean in the log.
    const proof = additiveObligation(quote);
    if (!proof || subject !== proof.subject || predicate !== proof.predicate)
      return false;
  }
  const i = quote.indexOf(subject);
  const j = quote.indexOf(predicate);
  if (
    i < 0 ||
    j < i + subject.length ||
    quote.indexOf(subject, i + 1) !== -1 ||
    quote.indexOf(predicate, j + 1) !== -1
  )
    return false;
  // Never bridge an omitted negation, exception or sentence boundary.
  const gap = quote.slice(i + subject.length, j);
  return (
    !/[\r\n。！？!?；;]|\.(?=\s)/u.test(quote.slice(i, j + predicate.length)) &&
    !/(?:不|未|没|别|无须|禁止|避免|除|仅|限于|如果|只有|\b(?:not|no|never|unless|except|without)\b)/iu.test(
      gap,
    )
  );
}

export function parseVerification(value, page, native = false, witnessQuote) {
  shape(value, [
    "targetId",
    "baseVersion",
    "page",
    "operation",
    "support",
    "oppose",
    "unrelated",
    "agrees",
    "basis",
    "relation",
    "horizon",
    "subject",
    "predicate",
    "complete",
    "difference",
  ]);
  const {
    targetId,
    baseVersion,
    operation,
    support,
    oppose,
    unrelated = [],
    agrees,
    difference,
  } = value;
  requireThat(
    targetId === page.targetId &&
      value.page === page.page &&
      Number.isSafeInteger(baseVersion) &&
      [
        "create",
        "support",
        "limit",
        "replace",
        "conflict",
        "reject",
        "unchanged",
      ].includes(operation) &&
      Array.isArray(support) &&
      Array.isArray(oppose) &&
      Array.isArray(unrelated) &&
      typeof agrees === "boolean" &&
      (value.relation === undefined || relations.includes(value.relation)) &&
      (value.horizon === undefined || horizons.includes(value.horizon)) &&
      (value.complete === undefined || typeof value.complete === "boolean") &&
      (value.basis == null ||
        ["projectFact", "projectRule", "other"].includes(value.basis)) &&
      (difference == null || typeof difference === "string"),
  );
  requireThat(baseVersion === page.baseVersion, "version");
  const refs = [...support, ...oppose, ...unrelated];
  requireThat(
    new Set(refs).size === refs.length &&
      refs.length === page.refs.length &&
      refs.every((x) => page.refs.includes(x)),
  );
  return {
    operation,
    oppose,
    support,
    unrelated,
    agrees: agrees && support.includes("c"),
    // Only legacy local adapters may omit the classification. Preserve a
    // missing native classification as null across a checkpoint.
    ...((native || value.basis) && { basis: value.basis ?? null }),
    ...((native || value.relation) && { relation: value.relation ?? null }),
    ...((native || value.horizon) && { horizon: value.horizon ?? null }),
    ...(witnessQuote !== undefined && {
      witness: witnessPair(witnessQuote, value.subject, value.predicate),
    }),
    ...(page.reviewMode && { reviewMode: page.reviewMode }),
    ...(native || value.complete !== undefined
      ? { complete: value.complete === true }
      : {}),
    difference: difference ? hash(difference) : null,
  };
}

const sameConditions = (x, y) =>
  ["object", "audience", "workType"].every(
    (k) => x.conditions?.[k] === y.conditions?.[k],
  );
function sameTarget(x, y) {
  return !!(
    x.topic &&
    x.scope &&
    x.topic === y.topic &&
    x.scope === y.scope &&
    x.kind === y.kind &&
    sameConditions(x, y)
  );
}
const eligible = (x) =>
  !x.caseOnly && !x.once && !x.recommendation && !x.referenceOnly;
const comparable = (x, y) =>
  eligible(y) &&
  y.independent &&
  !!x.key &&
  !!x.scope &&
  !!x.direction &&
  y.key === x.key &&
  y.scope === x.scope &&
  y.kind === x.kind &&
  sameConditions(x, y);
const distinct = (x, y) =>
  ["workId", "lineageId", "eventId"].every(
    (k) => x[k] && y[k] && x[k] !== y[k],
  ) &&
  (!x.caseId || !y.caseId || x.caseId !== y.caseId) &&
  (!x.sourceKey || !y.sourceKey || x.sourceKey !== y.sourceKey);
const passed = (x) =>
  x.proofs?.some((p) => p.result === "passed" && p.verified !== false);
const failed = (x) => x.proofs?.some((p) => p.result !== "passed");

export function adjudicate(current, others, verdicts) {
  requireThat(verdicts.length, "missing");
  const unchanged = { operation: "unchanged" };
  const expected = current.projectBasis ?? "other";
  if (verdicts.some(({ basis = "other" }) => basis !== expected))
    return { ...unchanged, reason: "typeDisagreement" };
  // Evaluate the current evidence on *every* page before allowing any
  // opposition to affect an existing, potentially unrelated rule.
  if (
    verdicts.some(
      (v) =>
        (current.requireWitness && v.witness !== true) ||
        (current.requireHorizon &&
          (v.horizon !== "ongoing" ||
            v.relation !== "independent" ||
            v.complete !== true)) ||
        ((current.requireRelation ||
          current.contextReview ||
          Object.hasOwn(v, "relation")) &&
          (v.relation !== "independent" || v.complete !== true)),
    )
  )
    return { ...unchanged, reason: "contextUnclear" };
  // A rejected candidate cannot turn into a counterexample against an
  // existing rule. Likewise "limit" cannot invent a structured condition.
  if (
    current.caseOnly ||
    verdicts.some((v) => v.complete === false) ||
    current.once ||
    current.recommendation ||
    verdicts.some(
      (v) =>
        v.operation === "reject" ||
        v.operation === "limit" ||
        v.oppose?.includes("c"),
    )
  )
    return unchanged;
  if (
    verdicts.some((v) => !v.agrees || !v.support?.includes("c")) ||
    verdicts.every((v) => v.operation === "unchanged")
  )
    return unchanged;
  if (
    current.projectReviewOnly &&
    (current.conflict ||
      others.some((o) => sameTarget(current, o)) ||
      verdicts.some(
        (v) =>
          !["support", "create"].includes(v.operation) ||
          v.oppose?.length ||
          v.support?.length !== 1 ||
          v.support[0] !== "c",
      ))
  )
    return { ...unchanged, reason: "contextUnclear" };
  const opposed = new Set(verdicts.flatMap((v) => v.oppose ?? []));
  const supported = new Set(verdicts.flatMap((v) => v.support ?? []));
  const replacing = verdicts.some((v) => v.operation === "replace");
  const affected = others.filter(
    (o) => opposed.has(o.ref) || supported.has(o.ref),
  );
  const correction =
    replacing &&
    current.explicit &&
    current.correction &&
    affected.length > 0 &&
    affected.every(
      (o) =>
        eligible(o) &&
        sameTarget(current, o) &&
        (o.at == null || (current.at != null && o.at <= current.at)),
    ) &&
    [...opposed].every((ref) => affected.some((o) => o.ref === ref));
  if (
    verdicts.some((v) => v.operation === "conflict") ||
    (opposed.size && !correction)
  )
    return { operation: "conflict" };
  const covered = new Set(
    verdicts.flatMap((v) => [
      ...v.support,
      ...(v.oppose ?? []),
      ...(v.unrelated ?? []),
    ]),
  );
  if (others.some((o) => !covered.has(o.ref))) return unchanged;
  if (
    current.conflict ||
    others.some((o) => o.conflict && sameTarget(current, o))
  )
    return { operation: "conflict" };
  const related = others.filter((o) => eligible(o) && sameTarget(current, o));
  if (
    related.some(
      (o) =>
        o.explicit &&
        o.direction &&
        current.direction &&
        o.direction !== current.direction &&
        !(correction && affected.includes(o)),
    )
  )
    return { operation: "conflict" };
  if (replacing && !correction) return unchanged;

  // The proof must belong to a decision participating in a genuinely
  // independent pair. Counting distinct columns separately is insufficient.
  const comparableOld = others.filter((o) => comparable(current, o));
  const matches = comparableOld.filter(
    (o) => supported.has(o.ref) && o.direction === current.direction,
  );
  const counter =
    current.independent &&
    (failed(current) ||
      comparableOld.some(
        (o) => o.direction !== current.direction || failed(o),
      ));
  if (counter) return { operation: "conflict", maturity: "emerging" };
  const inference =
    current.independent &&
    eligible(current) &&
    matches.some((o) => distinct(current, o) && (passed(current) || passed(o)));
  if (!current.explicit && !current.independent && !current.referenceOnly)
    return unchanged;
  const support = current.independent
    ? matches
    : related.filter(
        (o) =>
          !o.projectReviewOnly &&
          supported.has(o.ref) &&
          o.direction === current.direction,
      );
  return {
    operation: correction ? "replace" : "support",
    maturity:
      eligible(current) && (current.explicit || inference)
        ? "active"
        : "emerging",
    caseIds: [
      ...new Set(
        [current.caseId, ...support.map((o) => o.caseId)].filter(Boolean),
      ),
    ],
  };
}
