import { installQuestionRouter } from "./question-router.mjs";
// Host only. Install after Twin. Neither hook is an IPC endpoint or a sender.
// An answer must go through the workflow's existing first-answer transaction.
import {
  installJudgment,
  independentSample,
  requiresOwner,
} from "./judgment.mjs";
import { matchesGrant } from "./delivery.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";

const ttl = 60000;
const checker = "patrick.report-format.v1";
const hash = (input) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");
const hex = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const id = (value) =>
  typeof value === "string" &&
  value.length <= 160 &&
  !!value.trim() &&
  !/[\r\n\0]/.test(value);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const matchReasons = {
  empty: "当前没有可供这个 Agent 使用的生效标准。",
  conditions: "已有标准的适用条件未满足。",
  unrelated: "已核对可用标准，未找到适用项。",
  uncertain: "审阅未能确认标准适用，需要你决定。",
  invalid: "审阅结果未通过标准原文或问题依据校验。",
  conflict: "多条标准可能同时适用，需要你决定。",
  timeout: "标准审阅超时，未自动发送。",
  quota: "审阅 Agent 额度不足，未自动发送。",
  unavailable: "本次未能完成标准审阅，请直接回复。",
  changed: "核对期间标准或工作范围已变化。",
};
const ask = (reason) => ({ mode: "ask", auto: false, reason });
function immutable(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

// Full templates, including instructions. A semantic key is never inferred from
// order, a partial title, an Agent's proposed topic or its arbitrary option ID.
export const standardCards = immutable([
  {
    topic: "report.language",
    title: "本次报告使用哪种语言？",
    options: {
      zh: {
        title: "中文",
        pros: ["便于中文读者阅读"],
        cons: ["英文读者需要翻译"],
        instruction: "仅将本次对话中的报告写成中文。",
      },
      en: {
        title: "英文",
        pros: ["便于英文读者阅读"],
        cons: ["中文读者需要翻译"],
        instruction: "仅将本次对话中的报告写成英文。",
      },
    },
  },
  {
    topic: "report.order",
    title: "本次报告先写结论还是过程？",
    options: {
      conclusion_first: {
        title: "结论在前",
        pros: ["便于快速了解结果"],
        cons: ["需要后读论证过程"],
        instruction: "本次对话中的报告先写结论，再写过程。",
      },
      process_first: {
        title: "过程在前",
        pros: ["便于逐步核对依据"],
        cons: ["需要后读结论"],
        instruction: "本次对话中的报告先写过程，再写结论。",
      },
    },
  },
]);

export function isFormatQuestion(q) {
  return Boolean(match(q));
}

function match(q) {
  const card = standardCards.find((c) => c.title === q?.title);
  if (
    !card ||
    !id(q.id) ||
    !positive(q.revision) ||
    !Array.isArray(q.options) ||
    q.options.length !== 2
  )
    return null;
  const options = new Map();
  for (const { id: optionId, ...details } of q.options) {
    const key = Object.keys(card.options).find((k) =>
      equal(card.options[k], details),
    );
    const nativeKey =
      q.returnMode === "rpc" &&
      !q.complex &&
      !details.description &&
      Object.keys(card.options).find(
        (k) => card.options[k].title === details.label,
      );
    const resolved = key ?? nativeKey;
    if (!id(optionId) || !resolved || options.has(resolved)) return null;
    options.set(resolved, optionId);
  }
  if (new Set(options.values()).size !== 2) return null;
  return { card, options };
}

function explicitPreference(goal, card) {
  return (
    card.topic === "report.language"
      ? /中文|英文|汉语|英语|日语|法语|德语|日文|法文|德文|双语|chinese|english|bilingual|language\s*[:=]/i
      : /先写|在前|开头|先.{0,5}(?:结论|过程)|(?:结论|过程).{0,5}(?:前|后|先)|first|order\s*[:=]/i
  ).test(goal);
}

function clean(w, q) {
  return (
    w.authorized !== false &&
    q.authorized !== false &&
    !w.uncertain &&
    !w.requiresApproval &&
    !w.revoked &&
    !w.ownerReply &&
    !q.requiresApproval &&
    !q.ownerReply &&
    !q.answer &&
    !q.answered &&
    !q.closed &&
    !w.pendingText &&
    !w.warning &&
    !w.override &&
    !w.editing &&
    !w.cancelled &&
    matchesGrant(w) &&
    Array.isArray(w.steps) &&
    w.steps.length > 0 &&
    Array.isArray(w.allowed) &&
    w.allowed.includes(w.agent) &&
    ["Codex", "Antigravity"].includes(w.agent)
  );
}

function current(ctx, work, q) {
  if (!id(work?.id) || ctx.db.error) return null;
  const w = ctx.db.get("work:" + work.id);
  if (
    !w ||
    !(
      (w.status === "waiting" && w.phase === "reply") ||
      (w.request &&
        ["waiting", "active"].includes(w.status) &&
        q?.returnMode === "rpc")
    ) ||
    !positive(w.rev) ||
    !positive(w.generation) ||
    !Number.isInteger(w.step) ||
    w.step < 0 ||
    !equal(w, work) ||
    !q ||
    !equal(w.request ?? w.question, q) ||
    !clean(w, q) ||
    w.steps[w.step]?.agent !== w.agent ||
    w.decisions?.some((d) => d.id === q.id) ||
    (w.projectId !== null && !id(w.projectId))
  )
    return null;
  const settings = ctx.settings();
  if (
    !positive(w.settingsRev) ||
    settings.rev !== w.settingsRev ||
    !Array.isArray(settings.agents) ||
    !settings.agents.includes(w.agent)
  )
    return null;
  if (
    w.projectId &&
    (!positive(w.projectRev) ||
      ctx.db.get("project:" + w.projectId)?.rev !== w.projectRev)
  )
    return null;
  return w;
}

// Only fixed, canonical values from the host-confirmed plan/grant. Do not copy
// question.facts, user text, model results, arbitrary metadata or paths.
function snapshot(w, q, card, at) {
  const target = hash([
    checker,
    w.id,
    w.rev,
    w.projectId,
    w.projectRev,
    w.settingsRev,
    w.allowed,
    w.agent,
    w.generation,
    w.step,
    w.steps,
    w.roots,
    w.targets,
    w.goal,
    q.id,
    q.revision,
    q.title,
    q.options,
  ]);
  const values = {
    readOnly:
      w.nativeVersion >= 2
        ? w.permission === "readOnly"
        : w.targets.length === 0,
    hasProject: w.projectId !== null,
    rootCount: w.roots.length,
    stepCount: w.steps.length,
    lastStep: w.step === w.steps.length - 1,
    agent: w.agent,
  };
  const facts = Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      {
        value,
        target,
        ref: `work:${w.id}@${w.rev}/${field}`,
        checker,
        digest: hash([target, field, value]),
        checkedAt: at,
        expiresAt: at + ttl,
        verified: true,
      },
    ]),
  );
  return {
    topic: card.topic,
    projectId: w.projectId,
    agent: w.agent,
    target,
    authorized: true,
    options: Object.keys(card.options),
    facts,
  };
}

const noHints = (q) =>
  !q.recommendation &&
  !q.suggestion &&
  !q.optionId &&
  !q.auto &&
  !q.automatic &&
  !q.advice?.optionId &&
  !q.advice?.auto &&
  !q.exposed &&
  !q.training;
function blind(w, q) {
  return (
    !w.targets.length &&
    id(w.blindGroup) &&
    w.projectId !== null &&
    !w.holdout &&
    Array.isArray(w.messages) &&
    typeof w.goal === "string" &&
    !!w.goal.trim() &&
    Array.isArray(w.context) &&
    !w.context.length &&
    !w.advice?.optionId &&
    !w.exposed &&
    !w.training &&
    !w.revisions &&
    !w.decisions?.length &&
    !w.answers?.length &&
    noHints(q)
  );
}
function label(w, q, optionId, observedAt, at) {
  const { card, options } = match(q);
  const choice = [...options].find(([, value]) => value === optionId)?.[0];
  if (!choice) return null;
  return immutable({
    checker,
    topic: card.topic,
    at,
    group: hash([w.projectId, w.blindGroup]),
    receipt: `answer:${w.id}:${q.id}:${q.revision}`,
    frozen: true,
    author: "owner",
    independent: true,
    training: false,
    exposed: false,
    frame: {
      rev: w.rev,
      step: w.step,
      generation: w.generation,
      agent: w.agent,
      observedAt,
      messageIndex: w.messages.length,
    },
    query: snapshot(w, q, card, observedAt),
    choice,
    optionId,
  });
}

// Rebuild the original pre-label query from the persisted plan. Match the
// specific owner option and accepted delivery, never an Agent's success claim.
function verified(w, h) {
  const d = w.decisions?.[0],
    f = h.frame;
  if (
    !d ||
    !f ||
    w.targets?.length ||
    !id(w.blindGroup) ||
    !id(w.projectId) ||
    !positive(h.at) ||
    !positive(f.observedAt) ||
    f.observedAt > h.at ||
    h.at >= f.observedAt + ttl ||
    !Number.isSafeInteger(f.messageIndex) ||
    f.messageIndex < 0 ||
    !positive(f.rev) ||
    !(w.rev > f.rev) ||
    !positive(f.generation) ||
    !(w.generation > f.generation) ||
    !Number.isInteger(f.step) ||
    w.steps?.[f.step]?.agent !== f.agent ||
    !["desktop", "feishu"].includes(d.channel) ||
    (d.author && d.author !== "owner") ||
    !noHints(d) ||
    d.requiresApproval ||
    !Array.isArray(w.context) ||
    w.context.length ||
    w.exposed ||
    w.training ||
    w.status !== "done" ||
    w.phase !== "done" ||
    w.completedAt < h.at ||
    !positive(w.completedAt) ||
    w.verdict?.passed !== true ||
    w.verdict.archive !== true ||
    !hex(w.report?.digest) ||
    w.verdict.digest !== w.report.digest ||
    !Array.isArray(w.evidence) ||
    !w.evidence.some(
      (e) =>
        e.source === "owner" &&
        e.criterionId === "goal" &&
        e.verified === true &&
        e.passed === true &&
        e.digest === w.report.digest &&
        id(e.ref),
    ) ||
    w.evidence.some((e) => e.passed === false)
  )
    return false;
  const q = {
    id: d.id,
    revision: d.revision,
    title: d.title,
    options: d.options,
  };
  const sent = w.messages?.[f.messageIndex];
  const original = {
    ...w,
    ...f,
    messages: w.messages.slice(0, f.messageIndex),
  };
  const chosen = q.options?.find((o) => o.id === h.optionId);
  return (
    clean(original, q) &&
    match(q) &&
    chosen &&
    d.answer === chosen.title &&
    (!d.selectedOptionId || d.selectedOptionId === h.optionId) &&
    sent?.by === "PAtrick" &&
    sent.to === f.agent &&
    sent.text === chosen.instruction &&
    positive(sent.at) &&
    sent.at >= h.at &&
    sent.at <= w.completedAt &&
    equal(h, label(original, q, h.optionId, f.observedAt, h.at))
  );
}

function rowsForTwin(ctx) {
  const trained = new Set(
    ctx.db
      .all("learning:")
      .filter((j) => j.type === "decision")
      .map((j) => j.workId),
  );
  // A host-assigned group covers provenance and near-duplicates. Also reject
  // accidental splits of the exact same request across different groups.
  const rows = ctx.db.all("work:");
  const groups = new Map(),
    split = new Set();
  for (const w of rows) {
    if (!w.holdout || typeof w.goal !== "string") continue;
    const key = hash([
      w.projectId,
      w.holdout.topic,
      w.goal.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim(),
    ]);
    if (groups.has(key) && groups.get(key) !== w.holdout.group) {
      split.add(groups.get(key));
      split.add(w.holdout.group);
    }
    groups.set(key, w.holdout.group);
  }
  return rows.map((w) => {
    if (w.independent) {
      const sample = !trained.has(w.id) && independentSample(w);
      return { ...w, holdout: sample || undefined };
    }
    const h = w.holdout;
    if (!h) return w;
    let valid = false;
    try {
      valid = !trained.has(w.id) && !split.has(h.group) && verified(w, h);
    } catch {
      /* Corrupt frames never count. */
    }
    // Keep a disqualified group visible to the scorer so a related sample
    // cannot re-enter simply because one of its members was contaminated.
    return {
      ...w,
      holdout: valid
        ? { ...h, outcome: w.revisions ? "rework" : "passed" }
        : { group: h.group, topic: h.topic, at: h.at, independent: false },
    };
  });
}

// judge and checkAssessment both resolve the live topic, including agent
// permissions, dates, conflicts and local edits. Bind every contributing
// reference to that exact active revision and its still-authorized sources.
function activeReference(ctx, w, ref) {
  const r = ctx.db.get("item:" + ref.id);
  const v = r?.versions?.at(-1);
  return (
    r?.id === ref.id &&
    r.rev === ref.rev &&
    r.kind === "standard" &&
    r.status === "active" &&
    r.reviewed === true &&
    r.enabled !== false &&
    !r.revoked &&
    (r.maturity == null || r.maturity === "active") &&
    (r.validFrom == null || r.validFrom <= (ctx.now?.() ?? Date.now())) &&
    (r.validUntil == null || r.validUntil > (ctx.now?.() ?? Date.now())) &&
    !r.pending &&
    !w.exclude?.includes(r.id) &&
    (r.global ||
      (w.projectId &&
        (r.projectId === w.projectId || r.shared?.includes(w.projectId)))) &&
    v?.version === ref.version &&
    v.digest === ref.digest &&
    (!r.evidenceIds?.length ||
      r.evidenceIds.some((key) => ctx.learningSourceActive?.(key) === true))
  );
}

/**
 * Call once after installTwin. Only the saved setting enables automation.
 * Before display call advise on the committed waiting/reply work. An opaque
 * work.blindGroup is the host's prior attestation of a sealed, unexposed
 * lineage (including near duplicates), never a client or Agent parameter.
 * Ordinary Markdown uses a separate precommitted forecast and an owner
 * attestation on a suggestion-free work. A blind decision must not
 * enter ctx.learn. For automatic candidates, call advise again at dispatch,
 * check the same option and refs, and retain the normal approval and CAS gates.
 */
export function installStandards(ctx) {
  const now = () => ctx.now?.() ?? Date.now();
  // Journal rows have stable identity until a new revision is committed.
  // Weak keys discard abandoned samples on update or restart.
  const blindFrames = new WeakMap();
  ctx.twinWorks = () => rowsForTwin(ctx);
  installJudgment(ctx, snapshot);
  installQuestionRouter(ctx);
  ctx.reviewFormat = (w, q) => {
    const card = standardCards.find((c) => c.title === q.title);
    return (
      card &&
      match(q) &&
      !explicitPreference(w.goal, card) &&
      !(ctx.rulesFor?.(w) ?? []).some((x) => x.topic === card.topic && x.rule)
    );
  };

  // Only compare explicit format markers in a text report. A draft cannot
  // assert its own eligibility, supply an instruction or approve a delivery.
  ctx.formatMismatch = (w, text) => {
    if (
      w.blindGroup != null ||
      w.answers?.length ||
      w.decisions?.length ||
      w.revisions ||
      !matchesGrant(w) ||
      w.step !== w.steps.length - 1 ||
      !/报告|周报|月报|report/i.test(w.goal) ||
      Buffer.byteLength(text) > 8192
    )
      return;
    const language = /^(?:#+\s*)?报告语言[：:] *(中文|英文) *\r?\n/.exec(
      text.trim(),
    );
    const headings = [...text.matchAll(/^#{1,3} +(结论|过程) *\r?$/gm)].map(
      (m) => m[1],
    );
    for (const card of standardCards) {
      const actual =
        card.topic === "report.language"
          ? language && (language[1] === "中文" ? "zh" : "en")
          : headings.length === 2 &&
            headings[0] !== headings[1] &&
            (headings[0] === "结论" ? "conclusion_first" : "process_first");
      if (!actual || explicitPreference(w.goal, card)) continue;
      const query = snapshot(
        w,
        {
          id: "draft",
          revision: 1,
          title: card.title,
          options: Object.values(card.options),
        },
        card,
        now(),
      );
      const result = ctx.judge(query);
      if (
        result.mode === "suggest" &&
        result.optionId !== actual &&
        Object.hasOwn(card.options, result.optionId) &&
        result.refs.every((r) => !w.exclude?.includes(r.id))
      )
        return card;
    }
  };

  ctx.advise = (work, question) => {
    try {
      const w = current(ctx, work, question);
      if (!w) return ask("问题、收件人或目录授权需要重新核对");
      const mode = ctx.settings().judgmentMode;
      if (w.independent || (mode === "blind" && w.blindGroup == null))
        return ask("请本人独立作答");
      const routed = !!(w.native && question.returnMode);
      const automatic = (mode ?? "auto") === "auto" && !requiresOwner(w.goal);
      if (question.review && noHints(question) && w.blindGroup == null) {
        const result = ctx.checkAssessment(w, question);
        if (!result) return ask("标准或依据已变化，请重新核对");
        const auto =
          automatic &&
          result.fresh &&
          (routed ||
            (!w.revisions &&
              !w.answers?.length &&
              !w.decisions?.some(
                (d) =>
                  d.channel !== "auto" ||
                  d.standards?.some((ref) => ref.id === result.refs[0].id),
              ))) &&
          result.refs.every((ref) => activeReference(ctx, w, ref));
        return { ...result, auto, mode: auto ? "auto" : "suggest" };
      }
      const matched = match(question);
      if (!matched)
        return ask(
          Object.hasOwn(matchReasons, question.matchIssue)
            ? matchReasons[question.matchIssue]
            : "尚未找到能唯一回答本题的已授权标准",
        );
      const { card, options } = matched;
      const at = now();
      if (!positive(at)) return ask("无法核实当前时间");
      const query = snapshot(w, question, card, at);
      if (w.blindGroup != null) {
        if (blind(w, question)) {
          const previous = blindFrames.get(w);
          if (!previous)
            blindFrames.set(w, {
              at,
              target: query.target,
              group: w.blindGroup,
            });
        } else blindFrames.delete(w);
        return ask("请本人独立选择");
      }
      if (explicitPreference(w.goal, card))
        return ask("请优先核对本次语言或顺序要求");
      if (!noHints(question)) return ask("问题已有其他建议，请本人核对");
      const result = ctx.judge(query);
      if (result?.mode !== "suggest")
        return ask(result?.reason || "没有适用标准");
      const optionId = options.get(result.optionId);
      if (
        !optionId ||
        !result.refs?.length ||
        !result.evidence?.length ||
        result.refs.some((ref) => !id(ref.id) || w.exclude?.includes(ref.id)) ||
        result.evidence.some((e) => {
          const fact = query.facts[e.field];
          return (
            !Object.hasOwn(query.facts, e.field) ||
            e.target !== query.target ||
            e.digest !== fact.digest ||
            e.ref !== fact.ref ||
            e.checker !== checker ||
            fact.expiresAt <= now()
          );
        })
      )
        return ask("选项、引用或事实无法复核");
      const refs = result.refs;
      const auto =
        automatic &&
        !/(?:改用|改为|[\p{Script=Han}]{1,3}语|语言|language|order|顺序|直接指定)/iu.test(
          w.goal,
        ) &&
        /报告|周报|月报|report/i.test(w.goal) &&
        (routed ||
          (!w.answers?.length && !w.decisions?.length && !w.revisions)) &&
        refs.every((ref) => activeReference(ctx, w, ref));
      return {
        mode: auto ? "auto" : "suggest",
        optionId,
        refs,
        auto,
        reason: auto
          ? "已生效的授权标准符合当前条件，且未命中例外"
          : "符合当前标准，仅建议本人选择",
      };
    } catch {
      return ask("无法核实本机依据，请本人决定");
    }
  };

  // Call only for an authenticated, independent owner option. Store the
  // returned object as work.holdout in the SAME CAS as that answer. Never
  // feed that answer to learning. No assignment or pre-choice frame => null.
  ctx.freeze = (work, question, optionId) => {
    try {
      const w = current(ctx, work, question);
      if (!w || !blind(w, question)) return null;
      const frame = blindFrames.get(w);
      if (!frame || frame.group !== w.blindGroup || !id(optionId)) return null;
      const at = now();
      if (!positive(at) || at < frame.at || at >= frame.at + ttl) return null;
      const held = label(w, question, optionId, frame.at, at);
      if (!held || held.query.target !== frame.target) return null;
      return held;
    } catch {
      return null;
    }
  };
}
