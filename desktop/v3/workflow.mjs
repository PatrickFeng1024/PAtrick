import { checkedAttachments, saveWithAttachments } from "./attachments.mjs";
import { withPatchMaterials } from "./agy.mjs";
import { matchesGrant, verifyCopy } from "./delivery.mjs";
import { patchInput, applyPatches } from "./patches.mjs";
import { standardCards, isFormatQuestion } from "./standard-bridge.mjs";
import { needsComparison, researchRequest, compare } from "./research.mjs";
import { sealForecast } from "./judgment.mjs";
import { gather } from "./internet.mjs";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { msg, parsed, verify } from "./routing.mjs";
export function question(result) {
  if (typeof result.question !== "string" || !result.question.trim())
    throw Error("缺少问题原文");
  const ok = (s) => typeof s === "string" && s.trim().length > 0;
  const list = (a) => Array.isArray(a) && a.length > 0 && a.every(ok);
  // A literal host-defined format question may arrive with no options,
  // particularly after a structured continuation. Never repair partial,
  // renamed, or otherwise changed choices using the original template.
  let options = result.options ?? [];
  if (
    Array.isArray(options) &&
    options.length === 0 &&
    !result.requiresApproval &&
    result.kind !== "approval" &&
    result.authorized !== false
  ) {
    const card = standardCards.find((c) => c.title === result.question);
    if (card) options = Object.values(card.options);
  }
  if (
    !Array.isArray(options) ||
    options.length !== 2 ||
    !options.every(
      (o) =>
        o && ok(o.title) && ok(o.instruction) && list(o.pros) && list(o.cons),
    ) ||
    options[0].title === options[1].title
  )
    options = [];
  return {
    id: randomUUID(),
    revision: 1,
    title: result.question,
    ...(result.requiresApproval ||
    result.kind === "approval" ||
    result.authorized === false
      ? { requiresApproval: true }
      : {}),
    ...(result.exposed ||
    result.automatic ||
    result.advice ||
    result.suggestion ||
    result.recommendation ||
    result.auto ||
    result.optionId
      ? { exposed: true }
      : {}),
    options: options.map(({ title, pros, cons, instruction }) => ({
      title,
      pros,
      cons,
      instruction,
      id: randomUUID(),
    })),
  };
}
function prompt(row, s, materials) {
  return JSON.stringify(
    {
      goal: row.goal,
      step: s.task,
      stepNumber: row.step + 1,
      plan: row.steps,
      approvedWriteTargets: row.targets.map((p) => basename(p)),
      materials,
      reportQuestions:
        !row.independent && /报告|周报|月报|report/i.test(row.goal)
          ? {
              instruction:
                "确有需要且问题完全相同时，原样使用对应问题和两个选项。不要为了套用模板提问。交付完整报告时可在首行写「报告语言：中文」或「报告语言：英文」，以便校验，并按实际内容标注小标题。",
              templates: standardCards.map((card) => ({
                question: card.title,
                options: Object.values(card.options),
              })),
            }
          : undefined,
      previousResults: row.results || [],
      ownerAnswers: row.answers || [],
      request: row.independent
        ? '请仅完成当前步骤，不写入、不外发、不转派。需取舍时只提出中立问题，绝不展示任何选项、示例、答案或倾向，返回 {"status":"needs_input","question":"中立问题"}。完成用 {"status":"completed","result":"完整结果与证据"}。'
        : '只完成当前已授权步骤，不能递归委托，不得修改授权目录外的文件，不做外发。成果必须包含可核验事实。若有重大方案取舍，用 needs_input 并标明 kind 为 tradeoff，由 PAtrick 在你提出问题后独立调研三种方案。即使尚缺公开资料，也应先提出取舍问题，切勿要求主人代查网络。缺少只有用户知道的事实时用 fact，需要新增授权时用 approval。固定格式问题原样返回模板与选项。仅返回 JSON。完成用 {"status":"completed","result":"完整结果和证据"}，需用户答复用 {"status":"needs_input","kind":"tradeoff 或 fact 或 approval","question":"问题","options":[{"title":"方案","pros":["优点"],"cons":["缺点"],"instruction":"所选具体指令"}]}。缺事实只追问，不虚构选项。',
    },
    null,
    2,
  );
}
// Only Antigravity's text bridge may propose patches. The host validates and
// applies them to the confirmed copy, never to an original directory.
const patchSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["path", "before", "content"],
    properties: {
      path: { type: "string" },
      before: { type: ["string", "null"] },
      content: { type: "string" },
    },
  },
};
export async function installWorkflow(ctx) {
  const { api, db, save, active, settings } = ctx;
  const get = (id) => db.get("work:" + id);
  const store = (w, patch, op) =>
    save("work:" + w.id, { ...w, ...patch }, w.rev, op);
  const live = (w) => get(w.id)?.rev === w.rev;
  const emit = async (w) => {
    ctx.notify?.(w.id);
    await ctx.onWork?.(w);
  };
  const jobs = new Set();
  const researching = new Map();
  let closing = false;
  function launch(fn) {
    const job = fn()
      .catch((e) => console.warn("work update:", e.message))
      .finally(() => jobs.delete(job));
    jobs.add(job);
  }
  ctx.dispose.push(async () => {
    closing = true;
    await Promise.allSettled([...jobs]);
  });
  for (const w of db.all("work:"))
    if (!w.native && w.status === "active")
      await store(w, {
        status: "paused",
        uncertain: true,
        warning: "应用已重启，投递结果未知。请先核对执行现场。",
      });
    else if (w.question?.researching && w.status === "waiting")
      await store(w, {
        question: {
          ...w.question,
          researching: false,
          note: "调研已中断，可补充资料或直接作答。",
        },
      });
  function allowed(w, a) {
    if (!w.allowed.includes(a) || !settings().agents.includes(a))
      throw Error("缺少处理许可");
  }
  function checkWriteGrant(w) {
    if (
      !matchesGrant(w) ||
      (w.permission === "readOnly" && w.targets.length > 0) ||
      (w.targets.length &&
        (w.revoked ||
          w.authorized === false ||
          w.settingsRev !== settings().rev ||
          (w.projectId &&
            db.get("project:" + w.projectId)?.rev !== w.projectRev)))
    )
      throw Error("目录或授权已变化，请重新确认");
  }
  ctx.investigateNative = investigate;
  ctx.answerNative = answer;
  async function investigate(w, model) {
    const q = w.question;
    const agent = w.agent;
    const messages = [...w.messages];
    let comparison, internet;
    const permitted = () =>
      live(w) &&
      !closing &&
      w.settingsRev === settings().rev &&
      settings().agents.includes(agent) &&
      (!w.projectId || db.get("project:" + w.projectId)?.rev === w.projectRev);
    function call(input) {
      if (!permitted()) throw Error("调研许可已变化");
      const request = ctx.request({
        agent,
        model,
        id: w.id,
        write: false,
        reviewer: !!w.native,
        ...input,
      });
      researching.set(w.id, request);
      return request;
    }
    try {
      internet = await gather(
        w,
        q,
        call,
        () => permitted() && settings().onlineResearch === true,
        typeof ctx.providers?.[agent]?.search === "function",
      );
      if (!live(w) || closing) return;
      const prompt = researchRequest(w, q, internet);
      if (!w.native) messages.push(msg("PAtrick", prompt, agent));
      const result = await call({ prompt });
      if (!live(w) || closing) return;
      if (!w.native) messages.push(msg(agent, result.text, "PAtrick"));
      comparison = compare(prompt, parsed(result));
    } catch {
      comparison = {
        options: [],
        note: "本次调研未成功。请补充资料或直接作答。",
      };
    } finally {
      researching.delete(w.id);
    }
    if (closing || !live(w)) return;
    if (
      w.settingsRev !== settings().rev ||
      (w.projectId && db.get("project:" + w.projectId)?.rev !== w.projectRev)
    )
      comparison = { options: [], note: "项目或许可已变更，请重新核对。" };
    const options = question({
      question: q.title,
      options: comparison.options,
    }).options;
    const current = await store(w, {
      messages,
      question: {
        ...q,
        revision: q.revision + 1,
        researching: false,
        note:
          internet?.state === "searched" &&
          comparison.research &&
          !comparison.research.candidates.some((c) =>
            c.source.startsWith("web-"),
          )
            ? "搜索结果未用作选项依据，本次比较仅引用工作资料。"
            : comparison.note,
        ...(internet ? { internet } : {}),
        ...(comparison.research ? { research: comparison.research } : {}),
        options,
      },
    });
    await emit(current);
  }
  async function execute(original) {
    let w = original;
    try {
      if (!live(w) || closing) return;
      await verify(ctx, w);
      if (!w.copy && w.roots.length) {
        if (!ctx.prepare) throw Error("未配置副本保护");
        const copy = await ctx.prepare({ dir: ctx.dir, work: w });
        w = await store(w, { copy });
        if (w.targets.length) await verifyCopy(w, ctx.dir);
      }
      checkWriteGrant(w);
      const step = w.steps[w.step],
        agent = w.override || step.agent;
      allowed(w, agent);
      if (!live(w) || closing) return;
      // A completed draft may already have changed the copy. Its correction
      // is a separate text-only turn, even if it asks a follow-up question.
      const writable = w.targets.length > 0 && !w.textOnly;
      const codexCopy = agent === "Codex" && !w.textOnly ? w.copy : null;
      const bridge =
        agent === "Antigravity" &&
        !!w.copy &&
        !w.textOnly &&
        (w.pendingText == null || writable);
      const materials = bridge ? await patchInput(w.copy) : undefined;
      const patchReply = bridge && writable && !!w.checkpoint;
      const checkpoint = patchReply
        ? withPatchMaterials(w.checkpoint, materials)
        : w.checkpoint;
      const text = w.pendingText ?? prompt(w, step, materials);
      if (!live(w) || closing) return;
      const messages =
        w.pendingText != null
          ? w.messages
          : [...w.messages, msg("PAtrick", text, agent)];
      const requested = w.override ? "" : step.model;
      const models = ctx.quota[agent]?.models || [];
      let model =
        requested && models.includes(requested)
          ? requested
          : ctx.quota[agent]?.model;
      const note =
        requested && requested !== model
          ? "计划模型不可用，使用该端默认模型"
          : w.warning;
      w = await store(w, {
        agent,
        model: null,
        requested: model,
        usage: undefined,
        phase: "running",
        messages,
        pendingText: null,
        warning: note,
      });
      if (closing || !live(w)) return;
      checkWriteGrant(w);
      const result = await ctx.request({
        agent,
        prompt: text,
        id: w.id,
        cwd: codexCopy?.cwd,
        write: agent === "Codex" && writable,
        folders: codexCopy
          ? w.targets.map((path) => basename(path))
          : undefined,
        model,
        checkpoint: checkpoint ?? undefined,
        schema: w.checkpoint
          ? {
              type: "object",
              additionalProperties: false,
              properties: {
                ...(patchReply ? { patches: patchSchema } : {}),
                status: { type: "string", enum: ["completed", "needs_input"] },
                result: {
                  type: "string",
                  description:
                    "Deliver the completed work here, with evidence. Empty if still blocked.",
                },
                question: {
                  type: "string",
                  description:
                    "Ask for a missing fact only when blocked. Empty on completion.",
                },
              },
              required: [
                "status",
                "result",
                "question",
                ...(patchReply ? ["patches"] : []),
              ],
            }
          : undefined,
      });
      if (!live(w) || closing) return;
      const output = parsed(result);
      const patch = {
        model: result.model,
        session: result.session,
        usage: result.usage,
        generation: w.generation + 1,
        messages: [...messages, msg(agent, result.text, "PAtrick")],
      };
      // Use the same approval and exposure checks for fixed-card draft
      // corrections and for the general standards reviewer.
      const needsApproval =
        output.requiresApproval ||
        output.kind === "approval" ||
        output.authorized === false;
      const complete =
        output.status === "completed" &&
        typeof output.result === "string" &&
        !!output.result.trim();
      if (output.patches !== undefined && !Array.isArray(output.patches))
        throw Error("文本变更格式无效");
      if (w.targets.length) {
        await verify(ctx, w);
        if (!live(w) || closing) return;
        allowed(w, agent);
        checkWriteGrant(w);
      }
      if (output.patches?.length) {
        if (!complete || needsApproval || !bridge || !writable)
          throw Error("不在本步允许的文本变更范围");
        await applyPatches(w.copy, output.patches);
        if (!live(w) || closing) return;
      }
      const reviewable =
        (!w.independent ||
          (!w.targets.length &&
            !w.messages.some((m) => m.attachments?.length))) &&
        !needsApproval &&
        !output.exposed &&
        !output.advice &&
        !output.recommendation &&
        !output.suggestion &&
        !output.auto &&
        !output.automatic &&
        !output.optionId &&
        !w.checkpoint;
      const pending = output.status === "needs_input";
      const checkDraft = !w.independent && complete;
      const mismatch =
        reviewable && checkDraft && ctx.formatMismatch?.(w, output.result);
      const fixed =
        pending && standardCards.some((x) => x.title === output.question);
      let assessment, matchIssue;
      if (
        reviewable &&
        !mismatch &&
        (pending || checkDraft) &&
        (!fixed || w.independent || ctx.reviewFormat?.(w, question(output)))
      ) {
        try {
          const outcome = await ctx.assess?.(w, {
            kind: pending ? "question" : "result",
            decision: pending && output.kind != null && output.kind !== "fact",
            text: pending ? output.question : output.result,
            ...(pending && !w.independent && Array.isArray(output.options)
              ? { choices: output.options.slice(0, 3).map((o) => o?.title) }
              : {}),
          });
          if (outcome?.issue) matchIssue = outcome.issue;
          else assessment = outcome;
        } catch (error) {
          // Never attach provider payloads or exception text to a question.
          matchIssue =
            error?.code === "TIMEOUT" || error?.name === "TimeoutError"
              ? "timeout"
              : error?.code === "QUOTA"
                ? "quota"
                : error?.code === "PROTOCOL"
                  ? "invalid"
                  : "unavailable";
        }
        if (!live(w) || closing) return;
      }
      if (pending || mismatch || assessment) {
        const q =
          assessment && !pending
            ? {
                ...question({ question: "是否按现有判断标准修订本次成果？" }),
                fromResult: true,
                draft: output.result,
              }
            : mismatch
              ? {
                  ...question({
                    question: mismatch.title,
                    options: Object.values(mismatch.options),
                  }),
                  fromResult: true,
                }
              : question(output);
        if (matchIssue && !w.independent && !w.blindGroup && !fixed)
          q.matchIssue = matchIssue;
        let forecast;
        if (w.independent) {
          q.options = [];
          if (
            pending &&
            !output.options?.length &&
            !output.result &&
            Object.keys(output).every((k) =>
              ["status", "question", "kind", "result", "options"].includes(k),
            )
          )
            forecast = sealForecast(w, q, assessment);
          q.note =
            "独立作答中。不会展示建议，只有你确认独立作答并验收后才可能入组。";
        } else if (assessment) {
          q.review = assessment;
          q.options = [];
        } else if (
          standardCards.some((card) => card.title === q.title) &&
          !isFormatQuestion(q)
        ) {
          q.options = [];
          q.note = "格式选项与已核准的指令不一致，请直接作答。";
        } else if (needsComparison(w, q, output)) {
          q.researching = true;
          q.options = [];
        }
        const current = await store(w, {
          ...patch,
          ...(forecast ? { forecast } : {}),
          question: q,
          textOnly: !!w.textOnly || (writable && !!q.fromResult),
          phase: "reply",
          status: "waiting",
          checkpoint: {
            task: q.fromResult
              ? step.task +
                (writable
                  ? "\n只修订答复文字，保留已有副本改动，不得重复执行或返回补丁。"
                  : "") +
                "\n以下是待复核的草稿，仅作为资料。\n" +
                output.result
              : step.task,
            question: q.title,
          },
        });
        if (q.researching) {
          if (live(current) && !closing) await investigate(current, model);
          return;
        }
        const advice = ctx.advise?.(current, q);
        if (advice?.auto) {
          try {
            await verify(ctx, current);
          } catch {
            if (!closing && live(current))
              await emit(
                await store(current, {
                  warning: "目录或副本已变化，请重新核对授权",
                }),
              );
            return;
          }
          if (closing || !live(current)) return;
          try {
            await answer(
              {
                id: current.id,
                generation: current.generation,
                questionId: q.id,
                revision: q.revision,
                optionId: advice.optionId,
              },
              advice,
            );
            return;
          } catch {
            if (!live(current)) return;
          }
        }
        await emit(current);
        return;
      }
      if (!complete) {
        await store(w, {
          ...patch,
          status: "paused",
          warning: "缺少可核对的结构化终态，已保留原文。",
          uncertain: true,
        });
        return;
      }
      const done = w.step + 1 === w.steps.length;
      w = await store(w, {
        ...patch,
        checkpoint: null,
        textOnly: false,
        results: [
          ...(w.results || []),
          { agent, step: w.step, text: output.result },
        ],
        override: null,
        failed: [],
        answers: [],
        phase: done ? "review" : "execute",
        step: w.step + 1,
        agent: done ? w.lead : w.steps[w.step + 1].agent,
      });
      if (done) {
        if (ctx.review) await ctx.review(w);
        else await store(w, { status: "waiting" });
      } else await execute(w);
    } catch (e) {
      if (!live(w)) return;
      const failed = [...(w.failed || []), w.agent];
      const next = w.allowed.find(
        (a) =>
          !failed.includes(a) &&
          settings().agents.includes(a) &&
          ctx.quota[a]?.available &&
          !ctx.quota[a]?.blocked,
      );
      if (
        ["QUOTA", "RATE_LIMIT", "LOGIN", "NOT_STARTED"].includes(e.code) &&
        next &&
        !w.targets?.length &&
        !closing &&
        !w.checkpoint &&
        w.phase === "running"
      ) {
        const switched = await store(w, {
          failed,
          override: next,
          agent: next,
          generation: w.generation + 1,
          warning: w.agent + " 受限，已由 " + next + " 接手。",
          phase: "execute",
        });
        await execute(switched);
        return;
      }
      await store(w, {
        status: "paused",
        warning: e.message,
        uncertain: w.phase === "running",
      });
    }
  }
  ctx.execute = (w) => launch(() => execute(w));
  // Only this closure can supply a machine decision. The renderer and mobile
  // ingress share the first-answer write but cannot supply an automatic decision.
  api.reply = (input) => answer(input);
  async function answer(
    {
      id,
      generation,
      questionId,
      revision,
      optionId,
      text,
      channel,
      attachments: input,
      independent,
      useAdvice,
    },
    automatic,
  ) {
    const w = get(id),
      q = w?.question;
    if (
      !q ||
      w.status !== "waiting" ||
      w.phase !== "reply" ||
      q.id !== questionId ||
      q.revision !== revision ||
      w.generation !== generation
    )
      throw Error("问题已关闭或收件人已变");
    allowed(w, w.agent);
    const attachments = checkedAttachments(ctx, input);
    if (w.native && w.agent === "Codex" && attachments.length)
      throw Error("Codex 暂不支持独立发送文本附件，请移除后重试。");
    if (
      attachments.length &&
      (automatic ||
        optionId ||
        useAdvice ||
        (channel != null && channel !== "desktop"))
    )
      throw Error("仅本人在桌面直接回复时可添加附件");
    const option = q.options.find((o) => o.id === optionId);
    const acceptedSuggestion =
      useAdvice === true && !automatic && !optionId && !channel;
    const advice = acceptedSuggestion ? ctx.advise?.(w, q) : undefined;
    if (acceptedSuggestion && !advice?.text)
      throw Error("标准已变化，请重新核对");
    const raw = optionId
      ? option?.instruction
      : (automatic?.text ?? advice?.text ?? text);
    if (typeof raw !== "string" || !raw.trim() || raw.length > 65536)
      throw Error("答复无效");
    if (automatic) {
      const current = ctx.advise(w, q);
      if (
        !current.auto ||
        (!option && (!automatic.text || current.text !== automatic.text)) ||
        current.optionId !== optionId ||
        !isDeepStrictEqual(current.refs, automatic.refs)
      )
        throw Error("代答依据已变化");
    } else if (channel && !["desktop", "feishu"].includes(channel))
      throw Error("答复来源无效");
    // Materials can influence both the question and the answer. Keep the
    // entire work out of independent samples, including later follow-ups.
    const withFiles =
      attachments.length > 0 || w.messages.some((m) => m.attachments?.length);
    const holdout = !automatic && !withFiles && ctx.freeze?.(w, q, option?.id);
    const answered = {
      ...q,
      answer: option?.title || raw,
      ...(option ? { choiceIndex: q.options.indexOf(option) } : {}),
      ...(automatic
        ? {
            channel: "auto",
            reason: automatic.reason,
            standards: automatic.refs,
          }
        : acceptedSuggestion
          ? {
              channel: "suggestion",
              standards: advice.refs,
              reason: advice.reason,
            }
          : { channel: channel || "desktop" }),
    };
    const nativeId = randomUUID();
    const outgoing = msg(
      option || automatic || acceptedSuggestion ? "PAtrick" : "你",
      raw,
      w.agent,
      attachments,
    );
    const row = await saveWithAttachments(
      ctx,
      attachments,
      store,
      w,
      {
        question: null,
        ...(withFiles && (w.independent || w.blindGroup != null)
          ? {
              independentAnswer: undefined,
              holdout: undefined,
              forecast: undefined,
            }
          : {}),
        ...(holdout ? { holdout } : {}),
        ...(w.independent &&
        !withFiles &&
        w.forecast?.question === q.id &&
        independent === true &&
        !option &&
        !channel &&
        !automatic &&
        !acceptedSuggestion &&
        !w.decisions?.length
          ? { independentAnswer: { id: q.id, at: Date.now() } }
          : {}),
        decisions: [...(w.decisions || []), answered],
        answers: [...(w.answers || []), raw],
        messages: [
          ...w.messages,
          w.native ? { ...outgoing, native: true, id: nativeId } : outgoing,
        ],
        pendingText: attachments.length
          ? JSON.stringify({ ownerText: raw, attachments })
          : raw,
        generation: generation + 1,
        status: "active",
        phase: "execute",
        ...(w.native
          ? {
              phase: "chat",
              pendingText: undefined,
              pendingId: nativeId,
              dispatch: "prepared",
              request: null,
              tools: [],
              turnId: null,
              warning: "",
            }
          : {}),
      },
      "answer:" + id + ":" + q.id + ":" + q.revision,
    );
    const review = researching.get(id);
    if (review) {
      active.get(id)?.abort();
      await review.catch(() => {});
    }
    if (!closing && live(row)) {
      if (w.native) ctx.continueNative(row);
      else ctx.execute(row);
    }
    launch(async () => {
      if (
        !automatic &&
        !acceptedSuggestion &&
        !w.independent &&
        w.blindGroup == null
      )
        await ctx.learn?.({
          id: q.id,
          workId: id,
          projectId: w.projectId,
          text: answered.answer,
          kind: option ? "decision" : "owner",
          source: id,
        });
      await ctx.onWork?.(row);
    });
    return row.id;
  }
  api.control = async ({ id, action, rev, generation, supplement = "" }) => {
    const w = get(id);
    if (w?.native) {
      if (action === "interrupt")
        return api.chat({ action: "stop", id, generation });
      if (
        ["pause", "resume"].includes(action) &&
        generation === w.generation &&
        rev === w.rev &&
        w.status === (action === "pause" ? "active" : "paused")
      )
        return api.chat({
          action: action === "pause" ? "stop" : "resume",
          id,
          generation,
          expectedRev: rev,
        });
      throw Error("请使用当前会话的操作");
    }
    if (!w || !["waiting", "active", "paused"].includes(w.status))
      throw Error("工作已结束");
    if (action === "interrupt") {
      if (
        w.generation !== generation ||
        !(
          w.status === "active" ||
          (w.status === "waiting" && w.question?.researching)
        )
      )
        throw Error("该轮已经结束，请核对当前进度");
      action = "pause";
    }
    if (action === "redraft") {
      if (
        w.status !== "paused" ||
        !w.uncertain ||
        active.has(id) ||
        rev !== w.rev
      )
        throw Error("请先停止并核对现场");
      if (
        typeof supplement !== "string" ||
        w.goal.length + (supplement.trim() ? supplement.length + 2 : 0) > 65536
      )
        throw Error("请缩短补充要求后重试");
      const restored = await save(
        "work:" + id,
        {
          id,
          projectId: w.projectId,
          projectRev: w.projectRev,
          goal: supplement.trim() ? w.goal + "\n\n" + supplement : w.goal,
          previousTurns: [
            ...(w.previousTurns ?? []),
            { messages: w.messages, decisions: w.decisions },
          ],
          status: "draft",
          roots: w.roots,
          ids: w.ids,
          autoAt: w.autoAt,
          initial: w.initial,
          messages: [],
          generation: w.generation + 1,
          reconciledRevision: w.rev,
        },
        w.rev,
      );
      await ctx.onWork?.(restored);
      return restored.id;
    }
    if (action === "resume" && w.status === "paused") {
      if (w.uncertain || active.has(id))
        throw Error("执行状态未知，不自动重发");
      const start = w.phase === "execute";
      const row = await store(w, {
        ...(w.question?.researching
          ? {
              question: {
                ...w.question,
                researching: false,
                note: "调研已中断，请直接作答。",
              },
            }
          : {}),
        status: start ? "active" : "waiting",
        warning: "",
      });
      if (start) ctx.execute(row);
      return;
    }
    if (!["stop", "pause"].includes(action)) throw Error("操作不可用");
    const inFlight =
      !w.question?.researching &&
      (active.has(id) || w.phase === "running" || w.phase === "plan");
    const row = await store(w, {
      generation: w.generation + 1,
      status: action === "pause" ? "paused" : "stopped",
      uncertain: inFlight || w.uncertain,
      warning: inFlight ? "已请求中断，外部结果需核对。" : "已暂停",
    });
    active.get(id)?.abort();
    await ctx.onWork?.(row);
  };
}
