import { patchInput, applyPatches } from "./patches.mjs";
import { standardCards } from "./standard-bridge.mjs";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { msg, parsed, verify } from "./routing.mjs";
export function question(result) {
  if (typeof result.question !== "string" || !result.question.trim())
    throw Error("缺少问题原文");
  const ok = (s) => typeof s === "string" && s.trim().length > 0;
  const list = (a) => Array.isArray(a) && a.length > 0 && a.every(ok);
  let options = result.options || [];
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
      reportQuestions: /报告|周报|月报|report/i.test(row.goal)
        ? {
            instruction:
              "确有需要且问题完全相同时，原样使用对应问题和两个选项。不要为了套用模板提问。",
            templates: standardCards.map((card) => ({
              question: card.title,
              options: Object.values(card.options),
            })),
          }
        : undefined,
      previousResults: row.results || [],
      ownerAnswers: row.answers || [],
      request:
        '只完成当前已授权步骤，不能递归委托，不得修改授权目录外的文件，不做外发。成果必须包含可核验事实。若有重大取舍，调查三种可行方案，选至多两种，列出优缺点。仅返回 JSON。完成用 {"status":"completed","result":"完整结果和证据"}，需用户答复用 {"status":"needs_input","question":"问题","options":[{"title":"方案","pros":["优点"],"cons":["缺点"],"instruction":"所选具体指令"}]}。缺事实只追问，不虚构选项。',
    },
    null,
    2,
  );
}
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
    if (w.status === "active")
      await store(w, {
        status: "paused",
        uncertain: true,
        warning: "应用已重启，投递结果未知。请先核对执行现场。",
      });
  function allowed(w, a) {
    if (!w.allowed.includes(a) || !settings().agents.includes(a))
      throw Error("缺少处理许可");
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
      }
      const step = w.steps[w.step],
        agent = w.override || step.agent;
      allowed(w, agent);
      if (!live(w) || closing) return;
      const bridge =
        agent === "Antigravity" && !!w.copy && w.pendingText == null;
      const materials = bridge ? await patchInput(w.copy) : undefined;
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
        phase: "running",
        messages,
        pendingText: null,
        warning: note,
      });
      if (closing || !live(w)) return;
      const result = await ctx.request({
        agent,
        prompt: text,
        id: w.id,
        cwd: agent === "Codex" ? w.copy?.cwd : undefined,
        write: agent === "Codex" && !!w.targets.length,
        folders:
          agent === "Codex" && w.copy
            ? w.targets.map((path) => basename(path))
            : undefined,
        model,
        checkpoint: w.checkpoint ?? undefined,
        schema: w.checkpoint
          ? {
              type: "object",
              additionalProperties: false,
              properties: {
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
              required: ["status", "result", "question"],
            }
          : undefined,
      });
      if (!live(w) || closing) return;
      const output = parsed(result);
      const patch = {
        model: result.model,
        session: result.session,
        generation: w.generation + 1,
        messages: [...messages, msg(agent, result.text, "PAtrick")],
      };
      if (output.status === "needs_input") {
        const q = question(output);
        const current = await store(w, {
          ...patch,
          question: q,
          phase: "reply",
          status: "waiting",
          checkpoint: { task: step.task, question: q.title },
        });
        await emit(current);
        return;
      }
      if (
        output.status !== "completed" ||
        typeof output.result !== "string" ||
        !output.result.trim()
      ) {
        await store(w, {
          ...patch,
          status: "paused",
          warning: "缺少可核对的结构化终态，已保留原文。",
          uncertain: true,
        });
        return;
      }
      if (output.patches?.length) {
        if (!bridge || !w.targets.length)
          throw Error("不在本步允许的文本变更范围");
        allowed(w, agent);
        await verify(ctx, w);
        if (!live(w) || closing) return;
        await applyPatches(w.copy, output.patches);
        if (!live(w) || closing) return;
      }
      const done = w.step + 1 === w.steps.length;
      w = await store(w, {
        ...patch,
        checkpoint: null,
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
  api.reply = async ({
    id,
    generation,
    questionId,
    revision,
    optionId,
    text,
    channel,
  }) => {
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
    const option = q.options.find((o) => o.id === optionId);
    const raw = optionId ? option?.instruction : text;
    if (typeof raw !== "string" || !raw.trim() || raw.length > 65536)
      throw Error("答复无效");
    const holdout = ctx.freeze?.(w, q, option?.id);
    const answered = {
      ...q,
      answer: option?.title || raw,
      ...(option ? { choiceIndex: q.options.indexOf(option) } : {}),
      channel: channel || "desktop",
    };
    const row = await store(
      w,
      {
        question: null,
        ...(holdout ? { holdout } : {}),
        decisions: [...(w.decisions || []), answered],
        answers: [...(w.answers || []), raw],
        messages: [...w.messages, msg(option ? "PAtrick" : "你", raw, w.agent)],
        pendingText: raw,
        generation: generation + 1,
        status: "active",
        phase: "execute",
      },
      "answer:" + id + ":" + q.id + ":" + q.revision,
    );
    ctx.execute(row);
    launch(async () => {
      if (w.blindGroup == null)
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
  };
  api.control = async ({ id, action, rev }) => {
    const w = get(id);
    if (!w || !["waiting", "active", "paused"].includes(w.status))
      throw Error("工作已结束");
    if (action === "redraft") {
      if (
        w.status !== "paused" ||
        !w.uncertain ||
        active.has(id) ||
        rev !== w.rev
      )
        throw Error("请先停止并核对现场");
      const restored = await save(
        "work:" + id,
        {
          id,
          projectId: w.projectId,
          projectRev: w.projectRev,
          goal: w.goal,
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
        status: start ? "active" : "waiting",
        warning: "",
      });
      if (start) ctx.execute(row);
      return;
    }
    if (!["stop", "pause"].includes(action)) throw Error("操作不可用");
    const inFlight =
      active.has(id) || w.phase === "running" || w.phase === "plan";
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
