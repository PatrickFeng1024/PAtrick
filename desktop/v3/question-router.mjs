import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import {
  activeQuestion,
  manualFollowup,
  repeatsQuestion,
  terminalQuestion,
} from "./chat-flow.mjs";
import { validateAnswer } from "./decisions.mjs";
import { sealForecast } from "./judgment.mjs";
import { deliveryEvidence } from "./experience.mjs";
import { bindDecisionDelivery } from "./delivery.mjs";
import { isFormatQuestion, standardCards } from "./standard-bridge.mjs";
import {
  cognitivePolicy,
  evaluatePolicyForQuestion,
  interventions,
  lowRisk,
} from "./judgment.mjs";
import { msg, verify } from "./routing.mjs";
import { hash } from "./journal.mjs";
import { checkedAttachments, saveWithAttachments } from "./attachments.mjs";
import {
  needsComparison,
  publicTradeoff,
  researchQueries,
  researchQuestion,
} from "./research.mjs";

const now = (ctx) => ctx.now?.() ?? Date.now();
const get = (ctx, id) => ctx.db.get("work:" + id);
const check = (ok, reason = "问题已关闭或收件人已变") => {
  if (!ok) throw Error(reason);
};
const source = (w, requestId) => ({
  agent: w.agent,
  accountRef: w.account ?? w.activeSession?.accountRef ?? null,
  sessionId: w.sessionId ?? w.activeSession?.sessionId ?? null,
  turnId: w.turnId ?? null,
  requestId: requestId ?? null,
});
const snapshot = (w, q) => ({
  id: w.id,
  generation: w.generation,
  questionId: q.id,
  revision: q.revision,
  step: q.step ?? 0,
});
const field = (w) => (w.request ? "request" : "question");
function current(ctx, d) {
  const w = get(ctx, d.id),
    q = activeQuestion(w);
  check(
    w?.native &&
      q &&
      d.generation === w.generation &&
      q.id === (d.questionId ?? d.requestId) &&
      (q.revision ?? 1) === (d.revision ?? 1) &&
      (d.step ?? 0) === (q.step ?? 0) &&
      (d.expectedRev == null || w.rev === d.expectedRev),
  );
  return [w, q];
}
function authorized(ctx, w, q) {
  return (
    !ctx.db.error &&
    get(ctx, w.id)?.rev === w.rev &&
    !w.revoked &&
    w.authorized !== false &&
    !w.stopping &&
    !ctx.active?.get(w.id)?.signal.aborted &&
    ctx.settings().agents.includes(w.agent) &&
    (!w.account || ctx.quota?.[w.agent]?.account === w.account) &&
    (!w.projectId ||
      ctx.db.get("project:" + w.projectId)?.rev === w.projectRev) &&
    (!q.sourceSession ||
      equal(
        { accountRef: null, turnId: null, ...q.sourceSession },
        source(w, q.sourceSession.requestId),
      )) &&
    ctx.questionAuthorized?.(w, q) !== false
  );
}
function notify(ctx, row) {
  ctx.notify?.(row.id);
  void Promise.resolve()
    .then(() => ctx.onWork?.(row))
    .catch(() => {});
}
const save = (ctx, w, fields) =>
  ctx.save("work:" + w.id, { ...w, ...fields }, w.rev);

export function installQuestionRouter(ctx) {
  if (ctx.routeNativeQuestion) return;
  const tasks = new Map();
  ctx.cancelQuestion = (id) => {
    tasks.get(id)?.abort();
    tasks.delete(id);
  };
  ctx.dispose?.unshift(() => {
    for (const id of tasks.keys()) ctx.cancelQuestion(id);
  });
  const oldReply = ctx.api.reply;
  ctx.api.reply = async (input) => {
    const w = get(ctx, input.id);
    if (!w?.native || (!w.request && !w.question?.returnMode))
      return oldReply(input);
    if (w.request) {
      const [, q] = current(ctx, input);
      check(q.kind === "question", "工具审批仅可在桌面处理");
      return ctx.api.chat({ ...input, action: "answer", requestId: q.id });
    }
    return answerActiveQuestion(ctx, input);
  };
  ctx.answerActiveQuestion = (input, hooks) =>
    answerActiveQuestion(
      ctx,
      input.generation == null && input.requestId && !input.questionId
        ? { ...input, generation: get(ctx, input.id)?.generation }
        : input,
      hooks,
    );
  ctx.routeNativeQuestion = (row) => routeQuestion(ctx, row, tasks);
  ctx.routeCompleted = (w, text, makeQuestion) =>
    completed(ctx, w, text, makeQuestion);
  ctx.api.questionGrant = (input) => grant(ctx, input);
  ctx.api.markComplete = (input) => markComplete(ctx, input);
  const previous = ctx.onCognitiveInvalidation;
  ctx.onCognitiveInvalidation = (event) => {
    const affected = new Set(event.itemIds);
    for (const w of ctx.db.all("work:")) {
      const q = activeQuestion(w);
      if (!w.native || !q) continue;
      const references = [
        ...(q.grants ?? []).flatMap((g) => g.material?.refs ?? []),
        ...(w.messages ?? []).flatMap((m) => m.standards ?? []),
        ...(w.activeSession?.versions ?? []),
      ];
      if (!references.some((r) => affected.has(r.itemId ?? r.id))) continue;
      ctx.cancelQuestion(w.id);
      ctx.cancelNative?.(w.id);
      void save(ctx, w, {
        request: null,
        question: null,
        status: "paused",
        phase: "chat",
        revoked: true,
        queueHeld: true,
        warning: "引用资料已撤回或更改，请重新打开会话。",
      })
        .then((row) => notify(ctx, row))
        .catch(() => {});
    }
    previous?.(event);
  };
}

// Only a host-created invocation has this capability. It cannot be carried
// over IPC or reconstructed by setting a channel string.
const automatic = Symbol("automatic decision");
export async function answerActiveQuestion(
  ctx,
  input,
  { resolve, check: verifyWork } = {},
) {
  const [w, q] = current(ctx, input);
  const rpc = !!w.request,
    permission = q.kind === "permission";
  const auto = input[automatic];
  const channel = auto ? "auto" : (input.channel ?? "desktop");
  // Optional prompts are plain owner text on this desktop. They are never
  // grants, remote replies, predictions, or implicit answers on Enter.
  if (q.manualOnly) {
    check(
      !rpc &&
        channel === "desktop" &&
        !auto &&
        !input.cancelled &&
        !input.useAdvice &&
        typeof input.text === "string" &&
        input.text.isWellFormed() &&
        !input.text.includes("\0") &&
        input.text.length <= 65536 &&
        typeof input.draftId === "string" &&
        input.draftId.length > 0 &&
        Number.isSafeInteger(input.draftRev) &&
        input.draftRev >= 0 &&
        input.expectedRev === w.rev &&
        input.grantRev === q.grantRev &&
        q.grantRev === ctx.settings().rev &&
        q.sourceSession?.sessionId &&
        !w.pendingChoice &&
        w.dispatch === "settled" &&
        w.status === "waiting" &&
        w.phase === "chat" &&
        !w.queue?.length,
      "原会话或授权已变化，请核对后再答复",
    );
  }
  check(
    auto ||
      channel === "desktop" ||
      (channel === "feishu" &&
        !permission &&
        !q.requiresApproval &&
        !q.complex &&
        !q.private &&
        q.options.length >= 2 &&
        q.options.length <= 4 &&
        (input.optionId != null || (q.allowText && input.text != null))),
    "当前问题只能由本人在桌面处理",
  );
  check(!rpc || typeof resolve === "function", "原会话已断开，请核对答复");
  const result = validateAnswer(q, input);
  const picked = q.options?.find((o) => o.id === result.optionId);
  const raw = result.cancelled
    ? "已取消"
    : (result.text ??
      picked?.instruction ??
      picked?.label ??
      picked?.title ??
      JSON.stringify(result.values));
  const files = checkedAttachments(ctx, input.attachments, {
    workId: w.id,
    draftId: input.draftId,
    draftRev: input.draftRev,
    capabilities: ctx.quota?.[w.agent]?.capabilities ?? w.capabilities,
  });
  check(
    !files.length ||
      (!rpc &&
        !auto &&
        channel === "desktop" &&
        result.text &&
        (w.agent !== "Codex" || files.every((f) => f.mimeType))),
    "当前题目不支持附件",
  );
  if (!result.cancelled) {
    await (verifyWork ? verifyWork(w) : verify(ctx, w));
    check(authorized(ctx, w, q), "问题、账号或授权已变化");
    if (auto) check(validAuto(ctx, w, q, auto), "代答依据已变化");
  }
  const messageId = randomUUID();
  const decision = {
    ...q,
    // Question metadata can originate at the agent. Only the host may
    // associate an answered question with a subsequently verified artifact.
    artifactDigest: undefined,
    deliveryBinding: undefined,
    grants: undefined,
    researching: false,
    answer: picked?.title ?? picked?.label ?? raw,
    channel,
    answeredAt: now(ctx),
    generation: w.generation,
    answerId: messageId,
    dispatch: result.cancelled ? "cancelled" : rpc ? "writing" : "prepared",
    ...(picked
      ? {
          optionId: picked.id,
          selectedOptionId: picked.id,
          choiceIndex: q.options.indexOf(picked),
        }
      : {}),
    ...(auto ? { standards: auto.refs, reason: auto.reason } : {}),
    ...(q.recommended ? { exposed: true } : {}),
  };
  const message = {
    ...msg(
      auto || (picked && !permission) ? "PAtrick" : "你",
      raw,
      w.agent,
      files,
    ),
    id: messageId,
    native: true,
    questionId: q.id,
    channel,
    automatic: !!auto,
    ...(auto ? { reason: auto.reason, standards: auto.refs } : {}),
    ...(permission ? { approval: true } : {}),
  };
  const fields = {
    phase: "chat",
    status: !rpc && result.cancelled ? "waiting" : "active",
    [field(w)]: null,
    ...(w.independent &&
    w.forecast?.question === q.id &&
    input.independent === true &&
    !rpc &&
    !picked &&
    !w.decisions?.length &&
    !files.length &&
    channel === "desktop" &&
    !result.cancelled
      ? { independentAnswer: { id: q.id, at: now(ctx) } }
      : {}),
    messages: [...w.messages, message],
    ...(!permission && !result.cancelled
      ? {
          decisions: [...(w.decisions ?? []), decision],
          answers: [...(w.answers ?? []), raw],
        }
      : {}),
    ...(rpc
      ? {
          requestReceipts: [
            ...(w.requestReceipts ?? []),
            {
              id: q.id,
              title: q.title,
              revision: q.revision,
              step: q.step,
              kind: q.kind,
              channel,
              generation: w.generation,
              sourceSession: q.sourceSession,
              dispatch: decision.dispatch,
              ...result,
            },
          ],
        }
      : result.cancelled
        ? {}
        : {
            generation: w.generation + 1,
            pendingId: messageId,
            dispatch: "prepared",
            clientMessageId: messageId,
            messageDigest: hash(JSON.stringify([raw, files])),
            dispatchConfig: {
              agent: w.agent,
              account: w.account,
              model: w.model,
              effort: w.effort,
              permission: w.permission,
              cwd: w.cwd,
              ...(q.manualOnly
                ? {
                    grantRev: q.grantRev,
                    replySessionId: q.sourceSession.sessionId,
                  }
                : {}),
            },
            writingSessionId: null,
            stopping: false,
            turnId: null,
            tools: [],
            warning: "",
            request: null,
          }),
  };
  // V3.4 Step 6 write-before-act gate: execute 6-step linear pipeline BEFORE saveWithAttachments.
  const v34EpochAtEntry = ctx.v34?.getGenerationEpoch?.() ?? 0;
  let v34AuditSeq = null;
  if (auto && ctx.v34?.evaluateAutoReply && auto.v34Rule) {
    const gate = await ctx.v34.evaluateAutoReply({
      source: "patrick_work",
      sessionId: w.id,
      projectId: w.projectId || "global",
      projectRoot: w.cwd || "",
      rule: auto.v34Rule,
      structuredPayload: q.structuredPayload || {
        tool_name: q.kind === "permission" ? q.toolName || "exec_command" : "question",
        toolKind: q.toolKind || q.kind,
        argv: q.argv,
        cwd_realpath: w.cwd || "",
        paths: q.paths,
        truncated: q.truncated,
        requiresApproval: Boolean(q.requiresApproval),
      },
      replyText: String(result?.text ?? picked?.label ?? ""),
      onlyOnceApproval: input?.onlyOnceApproval ?? null,
    });
    if (!gate.allowed) {
      throw Error(`V34_GATE_BLOCKED:${gate.reason}`);
    }
    v34AuditSeq = gate.auditSeq;
  }
  // A unique operation per contender is essential. Journal replay of a shared
  // operation key would let the losing contender send the winner's row again.
  const row = await saveWithAttachments(ctx, files, save, ctx, w, fields);
  ctx.cancelQuestion(w.id);
  if (rpc) {
    const epochValid =
      !auto || !ctx.v34 || ctx.v34.getGenerationEpoch() === v34EpochAtEntry;
    const valid =
      result.cancelled ||
      (epochValid && authorized(ctx, row, q) && (!auto || stillValid(ctx, w, q, auto)));
    const wire =
      picked?.instruction &&
      q.allowText &&
      q.research &&
      !q.fields?.[0]?.options.length
        ? { text: picked.instruction }
        : { ...result, ...(auto ? { automatic: true, v34AuditSeq } : {}) };
    resolve(valid ? wire : { cancelled: true });
  } else if (!result.cancelled) {
    const epochValid =
      !auto || !ctx.v34 || ctx.v34.getGenerationEpoch() === v34EpochAtEntry;
    if (
      !epochValid ||
      !authorized(ctx, row, {}) ||
      (q.manualOnly && ctx.settings().rev !== q.grantRev) ||
      (auto && !stillValid(ctx, w, q, auto))
    ) {
      await save(ctx, row, {
        status: "paused",
        queueHeld: true,
        dispatch: q.manualOnly ? "prepared" : "cancelled",
        warning: "授权已变化，答复未发出。",
      });
      return q.manualOnly
        ? { generation: row.generation, accepted: false, dispatch: "prepared" }
        : w.id;
    }
    if (q.manualOnly) {
      // Resolve on the adapter's accepted event, never on the journal write.
      const receipt = Promise.withResolvers();
      ctx.continueNative(row, receipt);
      notify(ctx, row);
      return receipt.promise;
    }
    ctx.continueNative(row);
  }
  notify(ctx, row);
  if (
    !permission &&
    !result.cancelled &&
    !w.independent &&
    !w.blindGroup &&
    !auto &&
    !q.private &&
    !q.complex &&
    !q.isSecret &&
    !q.requiresApproval
  )
    void Promise.resolve()
      .then(() =>
        ctx.recordLiveConversationEpisode
          ? ctx.recordLiveConversationEpisode({
              workId: w.id,
              generation: w.generation,
              questionId: q.id,
              messageId,
              revision: q.revision,
            })
          : !rpc &&
            ctx.learn?.({
              id: q.id,
              workId: w.id,
              projectId: w.projectId,
              text: decision.answer,
              kind: picked ? "decision" : "owner",
              source: w.id,
            }),
      )
      .catch(() => {});
  return row.id;
}

export function settledDecisions(w) {
  // Settle follow-ups only after the corresponding turn has really ended.
  // For reverse RPCs the transport records the final status on its receipt.
  const settled = (d) =>
    (d.dispatch === "prepared" && d.answerId === w.messages.at(-2)?.id) ||
    (d.dispatch === "writing" &&
      w.requestReceipts?.some(
        (r) =>
          r.id === d.id &&
          r.revision === d.revision &&
          r.generation === d.generation &&
          r.dispatch === "settled",
      ));
  return w.decisions?.map((d) =>
    settled(d) ? { ...d, dispatch: "settled" } : d,
  );
}

// An owner accepting the whole work does not confirm arbitrary choices.
// The built-in order card has a directly observable condition: the two
// actual report headings. A language label or an agent's claim proves nothing.
function acceptedOrder(w) {
  const card = standardCards.find((c) => c.topic === "report.order");
  const choices = w.decisions?.filter(
    (d) =>
      d.title === card.title &&
      d.returnMode === "followUp" &&
      d.generation + 1 === w.generation &&
      isFormatQuestion(d),
  );
  if (choices?.length !== 1) return [];
  const [d] = choices;
  const text = w.messages.at(-1).text;
  if (/```|~~~|<\/?[a-z!]/i.test(text)) return [];
  const headings = [...text.matchAll(/^(#{1,3}) +(结论|过程) *\r?$/gm)];
  if (
    headings.length !== 2 ||
    headings[0][1] !== headings[1][1] ||
    headings.some(
      (m, i) =>
        !text.slice(m.index + m[0].length, headings[i + 1]?.index).trim(),
    )
  )
    return [];
  const order = Object.keys(card.options).find(
    (k) => card.options[k].title === d.answer,
  );
  if (
    !order ||
    !equal(
      headings.map((m) => m[2]),
      order === "conclusion_first" ? ["结论", "过程"] : ["过程", "结论"],
    )
  )
    return [];
  return [
    {
      decisionId: d.id,
      decisionRev: d.revision,
      criterionId: card.topic + "/" + order,
    },
  ];
}

async function markComplete(ctx, input) {
  let w = get(ctx, input.id);
  check(
    w?.native &&
      w.rev === input.rev &&
      w.generation === input.generation &&
      w.status === "waiting" &&
      w.phase === "chat" &&
      w.dispatch === "settled" &&
      !w.request &&
      !w.question &&
      !w.queue?.length &&
      !w.uncertain,
    "交付已变化，请重新核对",
  );
  const at = now(ctx);
  const delivery = deliveryEvidence(w, at);
  check(
    delivery?.canMark &&
      delivery.messageId === input.messageId &&
      !w.delivery?.outcomes?.some(
        (r) =>
          r.artifactDigest === delivery.artifactDigest && r.source === "tool",
      ),
    "请核对当前交付与验收条件",
  );
  w = { ...w, decisions: settledDecisions(w) };
  const accepted = {
    ...delivery,
    acceptedBy: "owner",
    acceptedAt: at,
    acceptedRev: w.rev,
  };
  const row = await save(ctx, w, {
    decisions: bindDecisionDelivery(w, accepted, acceptedOrder(w)),
    status: "done",
    phase: "done",
    completedAt: at,
    delivery: accepted,
  });
  notify(ctx, row);
  return row.id;
}

async function completed(ctx, w, text, makeQuestion) {
  if (
    get(ctx, w.id)?.rev !== w.rev ||
    w.dispatch !== "settled" ||
    w.status !== "waiting" ||
    w.question ||
    w.request ||
    w.uncertain ||
    w.queue?.length
  )
    return;
  w = { ...w, decisions: settledDecisions(w) };
  const title = terminalQuestion(text);
  const followup = title ? undefined : manualFollowup(text);
  if (
    (title || followup) &&
    w.requestReceipts?.some(
      (r) =>
        r.generation === w.generation &&
        repeatsQuestion(title ?? followup, r.title),
    )
  )
    return;
  if (followup) {
    if (
      w.revoked ||
      w.stopping ||
      w.pendingChoice ||
      !w.sessionId ||
      !authorized(ctx, w, {})
    )
      return;
    // Local suggestion only. Keep the ordinary composer enabled and never
    // send this prompt to an adviser, prediction engine or mobile channel.
    return save(ctx, w, {
      phase: "chat",
      generation: w.generation + 1,
      question: {
        ...makeQuestion({ question: followup }),
        kind: "question",
        returnMode: "followUp",
        step: 0,
        route: "manual_hint",
        manualOnly: true,
        private: true,
        options: [],
        allowText: true,
        sourceSession: source(w),
        receivedAt: now(ctx),
        grantRev: ctx.settings().rev,
      },
    });
  }
  let delivery, correction, mismatch;
  if (!title) {
    const receipts = ctx.deliveryReceipts?.(w) ?? [];
    delivery = deliveryEvidence(w, now(ctx), receipts);
    if (!delivery?.criteria.length) {
      mismatch = !w.independent && ctx.formatMismatch?.(w, text);
      // A plain reply is already durable at settlement. Do not race the
      // owner's next send or review with a redundant empty delivery write.
      if (!mismatch) return;
    }
    if (!mismatch) {
      const failed = delivery.outcomes.filter((o) => o.result === "failed");
      if (
        !failed.length ||
        ctx.settings().judgmentMode !== "auto" ||
        interventions(w) >= 2
      ) {
        const row = await save(ctx, w, {
          delivery,
          decisions: bindDecisionDelivery(w, delivery, receipts),
          ...(delivery.passed
            ? { status: "done", phase: "done", completedAt: now(ctx) }
            : {}),
        });
        notify(ctx, row);
        return row;
      }
      correction = {
        artifactDigest: delivery.artifactDigest,
        messageId: delivery.messageId,
        differences: failed.map((o) => o.criterion),
        text:
          "请按以下未满足的验收条件修订当前交付，保留其他内容。\n" +
          failed.map((o) => o.criterion).join("\n"),
      };
    }
  }
  const q = {
    ...makeQuestion({
      question: title ?? mismatch?.title ?? "是否按验收标准修订当前交付？",
    }),
    ...(mismatch ? { fromResult: true, draft: text } : {}),
    step: 0,
    kind: "question",
    returnMode: "followUp",
    sourceSession: source(w),
    allowText: true,
    receivedAt: now(ctx),
    ...(correction ? { fromResult: true, correction } : {}),
  };
  let forecast;
  if (w.independent) {
    q.options = [];
    const sealed = await ctx.assess?.(
      w,
      { kind: "question", text: q.title, choices: [] },
      { localOnly: true, blind: true },
    );
    if (sealed?.ref) forecast = sealForecast(w, q, sealed);
  }
  q.route = q.options.length ? "decision_card" : "manual_hint";
  const row = await save(ctx, w, {
    generation: w.generation + 1,
    phase: "reply",
    question: q,
    ...(forecast ? { forecast } : {}),
    ...(delivery ? { delivery } : {}),
  });
  notify(ctx, row);
  await ctx.routeNativeQuestion(row);
}

const ruleSet = (ctx, w) =>
  (ctx.rulesFor?.(w) ?? []).map(({ id, rev, version, digest, body, rule }) => ({
    id,
    rev,
    version,
    digest,
    body,
    rule,
  }));
const ruleRev = (ctx, w) => hash(JSON.stringify(ruleSet(ctx, w)));
const sessionKey = (w) =>
  hash(
    JSON.stringify([
      w.id,
      w.agent,
      w.account,
      w.sessionId,
      w.model,
      w.settingsRev,
      w.grantRev,
    ]),
  );
const permitKey = (purpose, material) =>
  hash(JSON.stringify([purpose, material]));
function allowed(ctx, w, q, purpose, material) {
  const token = permitKey(purpose, material);
  return w.questionGrants?.some(
    (g) =>
      g.session === sessionKey(w) &&
      g.token === token &&
      (g.scope === "session" ||
        (g.questionId === q.id && g.generation === w.generation)) &&
      g.expiresAt > now(ctx) &&
      g.settingsRev === ctx.settings().rev,
  );
}
function preview(ctx, w, purpose, material) {
  return {
    purpose,
    material,
    recipient: w.agent,
    accountRef: w.account,
    model: w.model,
    token: permitKey(purpose, material),
    expiresAt: now(ctx) + 3600000,
    revokeAt: "当前问题或会话设置",
  };
}

async function grant(ctx, d) {
  const [w, q] = current(ctx, d);
  const { purposes = [], scope = "question" } = d;
  check(
    !q.manualOnly &&
      !q.requiresApproval &&
      q.kind === "question" &&
      ["question", "session"].includes(scope) &&
      Array.isArray(purposes) &&
      new Set(purposes).size === purposes.length &&
      (d.revoke === true ||
        purposes.every((p) => q.grants?.some((g) => g.purpose === p))),
    "当前问题没有这项授权",
  );
  const chosen = (q.grants ?? []).filter((g) => purposes.includes(g.purpose));
  const accept = chosen.length && !d.revoke && !d.denied;
  if (accept) {
    check(
      authorized(ctx, w, q) &&
        w.settingsRev === ctx.settings().rev &&
        chosen.every(
          (g) =>
            g.expiresAt > now(ctx) &&
            g.recipient === w.agent &&
            g.accountRef === w.account &&
            g.model === w.model,
        ) &&
        q.grantBinding === ruleRev(ctx, w),
      "授权预览已失效，请重新核对",
    );
  }
  const target = {
    projectId: w.projectId,
    workId: w.id,
    agent: w.agent,
    accountRef: w.account,
    sessionId: w.sessionId,
    questionId: scope === "session" ? null : q.id,
    purpose: "share",
  };
  if (
    accept &&
    ctx.cognitive &&
    chosen.some(
      (g) => g.purpose === "reference" && g.material.refs.some((r) => r.itemId),
    )
  ) {
    const g = chosen.find((g) => g.purpose === "reference");
    const advice = cognitivePolicy(ctx, w, q);
    check(
      advice?.status === "apply" &&
        g.token === permitKey("reference", reference(advice)),
      "标准已变化",
    );
    await ctx.cognitive.grant({
      ...target,
      expiry: g.expiresAt,
      allowedRefs: advice.refs,
    });
  }
  if (
    d.revoke &&
    ctx.cognitive &&
    (!purposes.length || purposes.includes("reference"))
  ) {
    await ctx.cognitive.revoke(target);
    if (
      target.questionId &&
      w.questionGrants?.some(
        (g) => g.scope === "session" && g.purpose === "reference",
      )
    )
      await ctx.cognitive.revoke({ ...target, questionId: null });
    if (get(ctx, w.id)?.rev !== w.rev) return w.id;
  }
  ctx.cancelQuestion(w.id);
  const keep = (w.questionGrants ?? []).filter(
    (g) =>
      g.expiresAt > now(ctx) &&
      g.session === sessionKey(w) &&
      (!d.revoke || (purposes.length && !purposes.includes(g.purpose))),
  );
  if (accept)
    for (const g of chosen)
      keep.push({
        purpose: g.purpose,
        token: g.token,
        scope,
        session: sessionKey(w),
        questionId: q.id,
        generation: w.generation,
        expiresAt: g.expiresAt,
        settingsRev: w.settingsRev,
      });
  const row = await save(ctx, w, {
    questionGrants: keep,
    [field(w)]: {
      ...q,
      grants: [],
      researching: false,
      note: accept ? "" : "未授权，可直接作答。",
      attempt: (q.attempt ?? 0) + 1,
      receivedAt: now(ctx),
    },
  });
  notify(ctx, row);
  if (accept) void ctx.routeNativeQuestion(row).catch(() => {});
  return row.id;
}

function currentAdvice(ctx, w, q) {
  if (q.correction) {
    const { text, artifactDigest } = q.correction;
    if (
      w.delivery?.artifactDigest === artifactDigest &&
      lowRisk(w, q, text) &&
      interventions(w) < 2 &&
      ctx.settings().judgmentMode === "auto"
    )
      return {
        status: "apply",
        text,
        answer: text,
        reason: "当前交付未满足本人明确的验收条件",
        refs: [],
      };
    return { status: "none" };
  }
  const policy = cognitivePolicy(ctx, w, q);
  if (policy) return policy;
  return evaluatePolicyForQuestion(ctx, w, q);
}
const reference = (a) => ({ answer: a.answer, refs: a.refs });
function stillValid(ctx, w, q, auto) {
  if (
    w.settingsRev !== ctx.settings().rev ||
    ruleRev(ctx, w) !== auto.binding ||
    now(ctx) >= auto.deadline
  )
    return false;
  if (auto.cognitive) {
    const policy = cognitivePolicy(ctx, w, q);
    return (
      policy?.shared &&
      policy.policyRevision === auto.policyRevision &&
      equal(reference(policy), reference(auto))
    );
  }
  return !auto.refs.length || allowed(ctx, w, q, "reference", reference(auto));
}
function validAuto(ctx, w, q, auto) {
  const advice = currentAdvice(ctx, w, q);
  return (
    advice.status === "apply" &&
    equal(reference(advice), reference(auto)) &&
    stillValid(ctx, w, q, auto)
  );
}

async function routeQuestion(ctx, w, tasks) {
  const q = activeQuestion(w);
  const v34PermAllowed = Boolean(q?.kind === "permission" && ctx.v34?.evaluateAutoReply);
  if (
    !q ||
    (q.kind !== "question" && !v34PermAllowed) ||
    q.manualOnly ||
    q.complex ||
    (q.requiresApproval && !v34PermAllowed) ||
    w.independent ||
    w.blindGroup ||
    !authorized(ctx, w, q) ||
    w.settingsRev !== ctx.settings().rev
  )
    return;
  ctx.cancelQuestion(w.id);
  const ctrl = new AbortController(),
    { signal } = ctrl;
  tasks.set(w.id, ctrl);
  let timer, deadline;
  const binding = ruleRev(ctx, w);
  const requestId = "question:" + w.id + ":" + randomUUID();
  let analysisGrant, searchGrant;
  const live = () =>
    !signal.aborted &&
    authorized(ctx, w, q) &&
    w.settingsRev === ctx.settings().rev &&
    now(ctx) < deadline &&
    (!analysisGrant || allowed(ctx, w, q, "analysis", analysisGrant)) &&
    (!searchGrant || allowed(ctx, w, q, "search", searchGrant)) &&
    ruleRev(ctx, w) === binding;
  const boundary = () => check(live(), "问题、标准或授权已变化");
  const call = async (data) => {
    boundary();
    const out = await ctx.request({
      agent: w.agent,
      model: w.model,
      write: false,
      reviewer: true,
      signal,
      id: requestId,
      ...data,
    });
    boundary();
    return out;
  };
  const schedule = (ms, start = now(ctx)) => {
    clearTimeout(timer);
    deadline = start + ms;
    timer = setTimeout(
      () => ctrl.abort(new Error("timeout")),
      Math.max(0, deadline - now(ctx)),
    );
    timer.unref?.();
  };
  const update = async (patch) => {
    if (get(ctx, w.id)?.rev !== w.rev) return;
    const row = await save(ctx, w, { [field(w)]: { ...q, ...patch } });
    notify(ctx, row);
    return row;
  };
  const requestPermission = (purpose, material, patch = {}) =>
    update({
      ...patch,
      grants: [preview(ctx, w, purpose, material)],
      grantBinding: binding,
      researching: false,
      note: "查看并允许，或直接作答。",
    });
  async function processQuestion() {
    const settings = ctx.settings();
    const tradeoff = needsComparison(w, q, {}) && !q.fromResult;
    const advice = currentAdvice(ctx, w, q);
    const rules = ruleSet(ctx, w);
    const analysis = {
      goal: w.goal,
      question: q.title,
      ...(q.draft ? { draft: q.draft } : {}),
      options: q.options.map((o) => o.label ?? o.title),
      standards: rules,
      task: w.steps?.[w.step]?.task,
    };
    const mayAnalyze = allowed(ctx, w, q, "analysis", analysis);
    if (mayAnalyze) analysisGrant = analysis;
    if (
      advice.status === "none" &&
      !q.correction &&
      !q.review &&
      !q.matchIssue &&
      !advice.refs?.length &&
      rules.length &&
      lowRisk(w, q)
    ) {
      const assess = (prioritySignal) =>
        ctx.assess(
          w,
          {
            kind: "question",
            text: q.title,
            decision: tradeoff,
            choices: analysis.options,
          },
          {
            localOnly: !mayAnalyze,
            requestId,
            signal: prioritySignal
              ? AbortSignal.any([signal, prioritySignal])
              : signal,
            verify: boundary,
          },
        );
      const result =
        mayAnalyze && ctx.episodeLearning
          ? await ctx.episodeLearning.foreground(assess)
          : await assess();
      boundary();
      if (result?.issue === "analysis")
        return requestPermission("analysis", analysis);
      if (result && !result.issue) {
        const row = await update({ review: result });
        if (row) return ctx.routeNativeQuestion(row);
        return;
      }
      if (
        result?.issue &&
        !["empty", "conditions", "unrelated"].includes(result.issue)
      )
        return update({
          matchIssue: result.issue,
          note: "标准存在冲突或未能核实，请直接回答。",
        });
    }
    if (advice.status === "apply") {
      if (
        advice.refs.length &&
        (advice.cognitive
          ? !advice.shared
          : !allowed(ctx, w, q, "reference", reference(advice)))
      )
        return requestPermission("reference", reference(advice));
      boundary();
      const input = {
        ...snapshot(w, q),
        [automatic]: { ...advice, deadline, binding },
        ...(advice.optionId
          ? { optionId: advice.optionId }
          : { text: advice.text }),
      };
      if (w.request)
        return ctx.api.chat({ ...input, action: "answer", requestId: q.id });
      return answerActiveQuestion(ctx, input);
    }
    if (
      !tradeoff ||
      advice.status !== "none" ||
      q.research ||
      q.private ||
      q.isSecret ||
      (w.request && !q.allowText && q.options.length < 3)
    )
      return;
    if (!mayAnalyze) return requestPermission("analysis", analysis);
    schedule(120000, q.researchStartedAt);
    let queries = q.queries;
    if (
      !queries &&
      settings.onlineResearch !== false &&
      publicTradeoff(w, q) &&
      ctx.providers?.[w.agent]?.search
    )
      queries = await researchQueries(w, q, call);
    boundary();
    if (queries?.length && !allowed(ctx, w, q, "search", queries))
      return requestPermission("search", queries, { queries });
    if (queries?.length) searchGrant = queries;
    if (!q.researching) {
      const row = await update({
        researching: true,
        queries: queries ?? [],
        grants: [],
        receivedAt: now(ctx),
        researchStartedAt: deadline - 120000,
      });
      if (row) return ctx.routeNativeQuestion(row);
      return;
    }
    const results = await researchQuestion(w, q, queries ?? [], call, live);
    boundary();
    const options =
      w.request && q.options.length
        ? q.options.map((o) => {
            const match = results.options.find(
              (r) => r.title === (o.label ?? o.title),
            );
            return match
              ? {
                  ...o,
                  pros: match.pros,
                  cons: match.cons,
                  source: match.source,
                }
              : o;
          })
        : results.options.map((o) => ({
            ...o,
            id: randomUUID(),
            label: o.title,
          }));
    return update({
      ...results,
      options,
      revision: q.revision + 1,
      researching: false,
      route: options.length ? "decision_card" : "manual_hint",
    });
  }
  schedule(8000, q.receivedAt);
  try {
    if (now(ctx) >= deadline) return;
    await Promise.race([
      processQuestion(),
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
    ]);
  } catch {
    if (tasks.get(w.id) === ctrl && get(ctx, w.id)?.rev === w.rev)
      await update({
        researching: false,
        note: signal.aborted
          ? "已超时，请直接作答。"
          : "未能核实依据，请直接作答。",
      });
  } finally {
    clearTimeout(timer);
    if (tasks.get(w.id) === ctrl) tasks.delete(w.id);
  }
}
