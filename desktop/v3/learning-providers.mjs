import { horizons, relations } from "./learning-contract.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  fingerprint,
  recommendLearningPlan,
  promptVersion,
} from "./learning-access.mjs";

// Shape the native structured response, then validate coverage, spans,
// source identity and semantics independently in the host.
const string = { type: "string" };
const nullable = { type: ["string", "null"] };
const refs = { type: "array", items: string };
const object = (properties) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const enumeration = (...values) => ({ type: "string", enum: values });
const schemas = {
  extract: object({
    coverage: refs,
    candidates: {
      type: "array",
      items: object({
        answerRef: string,
        first: string,
        last: string,
        kind: enumeration(
          "fact",
          "projectFact",
          "projectRule",
          "preference",
          "standard",
          "choice",
          "correction",
          "exception",
          "rejection",
        ),
        stance: enumeration("affirm", "reject", "uncertain"),
        duration: enumeration("once", "long", "unknown", "limited"),
        scope: enumeration("project", "global", "work"),
        action: nullable,
        questionRef: nullable,
        optionId: nullable,
        reason: nullable,
        recommendationSeen: { type: "boolean" },
      }),
    },
    unreadableRefs: {
      type: "array",
      items: { type: "string", pattern: "^e[0-9]{1,8}$" },
    },
  }),
  verify: object({
    targetId: string,
    baseVersion: { type: "integer" },
    page: { type: "integer" },
    operation: enumeration(
      "create",
      "support",
      "limit",
      "replace",
      "conflict",
      "reject",
      "unchanged",
    ),
    support: refs,
    oppose: refs,
    unrelated: refs,
    agrees: { type: "boolean" },
    complete: { type: "boolean" },
    basis: enumeration("projectFact", "projectRule", "other"),
    relation: enumeration(...relations),
    horizon: enumeration(...horizons),
    subject: nullable,
    predicate: nullable,
    difference: nullable,
  }),
};

const agents = ["Codex", "Antigravity"];
const valid = (s) => typeof s === "string" && /^[a-z0-9._-]{1,180}$/i.test(s);
const internal = (agent, id) => "analysis-session:" + fingerprint(agent, id);

// Probing is explicit. Opening the application or changing the source draft
// does not authenticate a provider or expose any historical material.
export function installLearningProviders(ctx) {
  const choices = new Map();
  const previous = ctx.isInternalSession;
  ctx.isInternalSession = (agent, id) =>
    !!(previous?.(agent, id) || ctx.db?.get(internal(agent, id)));
  async function check(agent) {
    const peer = ctx.providers[agent];
    if (!peer?.run || !peer.probe) return null;
    const p = await peer.probe({ learning: true });
    if (p?.blocked) throw Error(agent + " 额度不足，暂时无法学习");
    if (!p?.available || !valid(p.account)) {
      if (/登录/.test(p?.reason))
        throw Error(agent + " 登录状态暂时无法核实，请检查连接后重试");
      if (/超时/.test(p?.reason)) throw Error(agent + " 检查超时，请稍后重试");
      throw Error(agent + " 暂时不可用，请检查连接及登录状态");
    }
    const models =
      (agent === "Codex"
        ? p.learningModels
        : p.models?.map((model) => ({ model }))
      )?.filter((m) => valid(m.model)) ?? [];
    const recommended = recommendLearningPlan({
      agent,
      accountRef: p.account,
      models,
      isolated: true,
    });
    if (!recommended) return null;
    const { extract, verify } = recommended;
    const plan = {
      agent,
      accountRef: p.account,
      extractModel: extract.model,
      verifyModel: verify.model,
      effort: { extract: extract.effort, verify: verify.effort },
    };
    return { agent, models, plan };
  }
  ctx.api.learningProviders = async () => {
    const rows = await Promise.all(
      agents.map((a) => check(a).catch(() => null)),
    );
    choices.clear();
    for (const item of rows.filter(Boolean)) choices.set(item.agent, item);
    return [...choices.values()].map((row) => structuredClone(row));
  };
  function validate(item, plan) {
    if (
      !item ||
      plan.accountRef !== item.plan.accountRef ||
      !["extract", "verify"].every((stage) => {
        const model = item.models.find(
          (m) => m.model === plan[stage + "Model"],
        );
        const effort = plan.effort?.[stage];
        return (
          model &&
          (model.efforts?.length
            ? model.efforts.includes(effort)
            : effort == null)
        );
      })
    )
      throw Error("处理账号、模型或强度已变化，请重新选择");
    return {
      agent: item.agent,
      accountRef: item.plan.accountRef,
      contractVersion: promptVersion,
      extractModel: plan.extractModel,
      verifyModel: plan.verifyModel,
      effort: { extract: plan.effort?.extract, verify: plan.effort?.verify },
      allowPrevious: plan.allowPrevious === true,
    };
  }
  const bindHistory = () => {
    const history = ctx.api.historyRange;
    if (history)
      ctx.api.historyRange = async (data) => {
        if (!data?.processorPlan) return history(data);
        const plan = validate(
          choices.get(data.processorPlan.agent),
          data.processorPlan,
        );
        if (data.action === "confirm") {
          if (data.allowOnline !== true) throw Error("需要本批在线分析许可");
          validate(await check(plan.agent), plan);
        }
        return history({ ...data, processorPlan: plan });
      };
  };
  if (ctx.api.historyRange) bindHistory();
  const liveKey = (id) => "workStudy:" + id;
  const eligible = (w) =>
    w &&
    !w.holdout &&
    !w.independent &&
    w.blindGroup == null &&
    !w.requiresApproval;
  ctx.learningGrantForWork ??= (w) => {
    if (!eligible(w)) return;
    const v = ctx.db.get(liveKey(w.id));
    if (
      v?.processorPlan?.contractVersion !== promptVersion ||
      v.expiry <= Date.now() ||
      (w.projectId ?? null) !== v.projectId
    )
      return;
    const { agent, accountRef } = v.processorPlan;
    const refs = ["work:" + w.id];
    return {
      processorPlan: v.processorPlan,
      grant: {
        grantRev: v.rev,
        expiry: v.expiry,
        readRange: refs,
        processors: ["extract", "verify"].map((purpose) => ({
          purpose,
          agent,
          accountRef,
          allowedRefs: refs,
          expiry: v.expiry,
        })),
      },
    };
  };
  ctx.views?.push(() => ({
    workStudies: ctx.db
      .all("workStudy:")
      .filter(
        (x) =>
          x.processorPlan?.contractVersion === promptVersion &&
          x.expiry > Date.now(),
      )
      .map((x) => ({
        workId: x.workId,
        agent: x.processorPlan.agent,
        expiry: x.expiry,
        rev: x.rev,
      })),
  }));
  ctx.api.workStudy = async (d) => {
    const key = liveKey(d.workId);
    const old = ctx.db.get(key);
    if (d.action === "stop" && old) {
      await ctx.save(key, { workId: d.workId, expiry: 0 }, d.rev);
      return true;
    }
    const work = ctx.db.get("work:" + d.workId);
    if (
      d.action !== "enroll" ||
      !eligible(work) ||
      work.rev !== d.rev ||
      !d.processorPlan ||
      d.confirm !== true ||
      (old?.expiry > Date.now() &&
        old.processorPlan?.contractVersion === promptVersion)
    )
      throw Error("工作内容或许可已变化，请刷新后核对");
    const plan = validate(choices.get(d.processorPlan.agent), d.processorPlan);
    validate(await check(plan.agent), plan);
    if (ctx.db.get("work:" + d.workId)?.rev !== d.rev)
      throw Error("工作内容已变化，请重新确认");
    const until = Date.now() + 86400000;
    await ctx.save(
      key,
      {
        workId: work.id,
        projectId: work.projectId ?? null,
        expiry: until,
        processorPlan: plan,
      },
      old?.rev ?? 0,
    );
    await ctx.episodeLearning.observeWork(work);
    return true;
  };
  if (ctx.analyzeLearning) return bindHistory;
  ctx.analyzeLearning = async ({
    stage,
    agent,
    accountRef,
    model,
    effort,
    signal,
    openInput,
  }) => {
    signal.throwIfAborted();
    if (
      !agents.includes(agent) ||
      !valid(accountRef) ||
      !valid(model) ||
      typeof openInput !== "function"
    )
      throw Error("未核对学习配置");
    const cwd = await mkdtemp(join(ctx.dir, "study-"));
    try {
      const response = await ctx.providers[agent].run({
        cwd,
        agent,
        model,
        accountRef,
        effort,
        signal,
        write: false,
        schema: schemas[stage],
        async openInput(init) {
          if (!init?.sessionId || ctx.isInternalSession(agent, init.sessionId))
            throw Error("学习会话无法隔离");
          if (ctx.save)
            await ctx.save(
              internal(agent, init.sessionId),
              { internal: true },
              0,
            );
          signal.throwIfAborted();
          return openInput(init);
        },
      });
      // Codex's thread model is an initialization acknowledgement only.
      return {
        text: response.text,
        sessionId: response.session,
        model: agent === "Antigravity" ? response.model : undefined,
      };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
  // The trusted adapter selects the wire format, never a model response.
  ctx.analyzeLearning.numbered = true;
  return bindHistory;
}
