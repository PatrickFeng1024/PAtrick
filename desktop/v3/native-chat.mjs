import { createACPRuntime, capabilitySnapshot } from "./acp-runtime.mjs";
import { openCodexSession } from "./codex-session.mjs";
import { hash } from "./journal.mjs";
import * as decisions from "./decisions.mjs";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifyCopy } from "./delivery.mjs";
import { checkedAttachments, saveWithAttachments } from "./attachments.mjs";
import { msg, route, verify } from "./routing.mjs";
import { sessionPool, versionAtLeast } from "./chat-pool.mjs";
import { nativeObservation } from "./chat-observe.mjs";
import { settledDecisions } from "./question-router.mjs";

const requireThat = (v, reason = "工作已变化，请在当前对话中重试") => {
  if (!v) throw Error(reason);
};
const valid = (s) =>
  typeof s === "string" && s.length <= 160 && !!s.trim() && !/[\r\n\0]/.test(s);
const textOK = (t) => typeof t === "string" && t.length <= 65536 && !!t.trim();
const reply = (by, text, to, files, id) => ({
  ...msg(by, text, to, files),
  native: true,
  id,
});
const currentConfig = (w) => ({
  agent: w.agent,
  account: w.account,
  model: w.model,
  effort: w.effort,
  permission: w.permission,
  cwd: w.cwd,
});
const fingerprint = (line) =>
  hash(JSON.stringify([line.text, line.attachments ?? []]));
const updateTurn = (w, line) => ({
  clientMessageId: line.id,
  messageDigest: fingerprint(line),
  dispatchConfig: line.requestedConfig ?? currentConfig(w),
  pendingChoice: null,
  writingSessionId: null,
  stopping: false,
  messages: [
    ...w.messages,
    {
      ...reply(
        line.by,
        line.text,
        line.requestedConfig?.agent ?? w.agent,
        line.attachments,
        line.id,
      ),
      requestedConfig: line.requestedConfig,
    },
  ],
  pendingId: line.id,
  dispatch: "prepared",
  status: "active",
  phase: "chat",
  generation: (w.generation ?? 0) + 1,
  warning: "",
  uncertain: false,
  request: null,
  question: null,
  turnId: null,
  usage: null,
  tools: [],
  queueHeld: false,
});
export async function installChat(ctx) {
  const { api, db, settings, active } = ctx;
  const work = (id) => db.get("work:" + id);
  const store = async (w, fields, op) => {
    const row = await ctx.save("work:" + w.id, { ...w, ...fields }, w.rev, op);
    // Sending a mobile notification must never hold the commit queue.
    if (
      row.status !== w.status ||
      row.phase !== w.phase ||
      row.generation !== w.generation
    ) {
      void Promise.resolve()
        .then(() => ctx.onWork?.(row))
        .catch(() => {});
    }
    return row;
  };
  const agy = createACPRuntime((options) =>
    ctx.providers.Antigravity.openSession(options),
  );
  const pool = sessionPool((agent, options) => {
    if (agent === "Codex")
      return openCodexSession(
        (o) => ctx.providers.Codex.openSession(o),
        options,
      );
    if (agent === "Antigravity") return agy.open(options);
    throw Error("不支持该智能体");
  });
  const tasks = new Set(),
    requests = new Map();
  let closing = false,
    lock = Promise.resolve();
  const locked = (fn) => {
    const p = lock.then(fn);
    lock = p.catch(() => {});
    return p;
  };
  const run = (fn) => {
    const p = Promise.resolve()
      .then(fn)
      .catch(() => {})
      .finally(() => tasks.delete(p));
    tasks.add(p);
  };
  const learn = (w, text, id) => {
    if (!w.independent && w.blindGroup == null && text?.trim())
      run(() =>
        ctx.learn?.({
          id,
          kind: "owner",
          source: w.id,
          workId: w.id,
          projectId: w.projectId,
          text,
        }),
      );
  };
  const stale = (w) =>
    w?.projectId && db.get("project:" + w.projectId)?.rev !== w.projectRev;
  const authorized = (w) =>
    !w.revoked &&
    w.authorized !== false &&
    settings().agents.includes(w.agent) &&
    !stale(w) &&
    (!w.account || ctx.quota[w.agent]?.account === w.account);
  async function check(w) {
    requireThat(
      !closing && authorized(w),
      "项目、账号或处理许可已改变，请核实后再继续",
    );
    await verify(ctx, w);
    if (w.copy && !w.targets.length) await verifyCopy(w, ctx.dir);
  }
  // An explicitly linked answer can only resume the exact original session.
  // Compare against the committed work, not a projection with config applied.
  function checkReply(w, config, sessionId = w.sessionId) {
    if (!config?.replySessionId) return;
    requireThat(
      !config.newSession &&
        !w.pendingChoice &&
        w.sessionId === config.replySessionId &&
        w.activeSession?.sessionId === config.replySessionId &&
        sessionId === config.replySessionId &&
        config.grantRev === settings().rev &&
        Object.keys(currentConfig(w)).every((k) => w[k] === config[k]),
      "原会话、配置或授权已变化，答复未发出",
    );
  }
  // No in-memory callbacks survive a restart. A lost permission may never be approved.
  for (const w of db.all("work:")) {
    if (!w.native || w.status === "done") continue;
    if (w.status === "stopped") continue;
    if (w.request || w.status === "active" || w.uncertain) {
      const unknown = w.dispatch !== "prepared" || !!w.request;
      await store(w, {
        request: null,
        stopping: false,
        ...(w.requestReceipts
          ? {
              requestReceipts: w.requestReceipts.map((r) =>
                r.dispatch === "writing" ? { ...r, dispatch: "unknown" } : r,
              ),
            }
          : {}),
        ...(w.supplements
          ? {
              supplements: w.supplements.map((r) =>
                r.dispatch === "writing" ? { ...r, dispatch: "unknown" } : r,
              ),
            }
          : {}),
        phase: "chat",
        status: "paused",
        uncertain: unknown,
        queueHeld: true,
        dispatch: unknown ? "unknown" : "prepared",
        warning: unknown
          ? "上次收发中断，送达情况未知。请核对原会话。"
          : "发送前已暂停，可继续。",
      });
    }
  }
  const cancelPending = (id) => {
    const p = requests.get(id);
    if (p) {
      requests.delete(id);
      p.resolve({ cancelled: true });
    }
  };
  ctx.dispose.unshift(async () => {
    closing = true;
    for (const [id, c] of active)
      if (c.native || c.reviewer || c.searching) {
        cancelPending(id);
        c.abort();
      }
    await pool.close();
    await Promise.allSettled([...tasks]);
    await lock;
  });
  ctx.cancelNative = (id) => {
    ctx.cancelQuestion?.(id);
    const c = active.get(id);
    if (c?.native) {
      cancelPending(id);
      c.abort();
    } else {
      if (c?.reviewer || c?.searching) c.abort();
      pool.discard(id);
    }
  };
  const start = (w, receipt) =>
    run(async () => {
      try {
        await execute(w, receipt);
      } finally {
        // A fallback transfers the same promise to its replacement attempt.
        const latest = work(w.id);
        if (
          !latest?.fallback ||
          w.fallback ||
          latest.generation === w.generation ||
          latest.pendingId !== w.pendingId
        )
          receipt?.resolve({
            generation: w.generation,
            accepted: false,
            dispatch: latest?.dispatch,
          });
      }
    });
  function dispatch(row, d) {
    // Legacy callers expect immediate scheduling. A versioned editor keeps
    // the draft until acceptance. Never wait for RPC inside the work lock.
    const receipt = d.draftId ? Promise.withResolvers() : null;
    start(row, receipt);
    return receipt
      ? { receipt: receipt.promise }
      : { generation: row.generation };
  }
  ctx.continueNative = start;
  const next = (w) => {
    requireThat(
      w.queue?.length &&
        w.native &&
        !w.uncertain &&
        !w.request &&
        !w.question &&
        !active.has(w.id),
    );
    const [line, ...queue] = w.queue;
    return store(w, {
      ...updateTurn(w, line),
      queue,
      queuedLine: line,
      pendingChoice: w.pendingChoice,
    });
  };
  const lastAuto = () =>
    db
      .all("work:")
      .filter((w) => w.autoAt)
      .sort((a, b) => b.autoAt - a.autoAt)[0]?.initial;
  function selection(w, d, first = false) {
    const s = settings(),
      input = d.requestedConfig ?? d;
    const selected = input.manual ?? input.agent ?? (first ? "auto" : w.agent);
    const manual =
      !first && selected === "auto" && !d.newSession ? w.agent : selected;
    const { agent, reason } = route(ctx.quota, s.agents, manual, lastAuto());
    const q = ctx.quota[agent];
    const same = !first && agent === w.agent;
    const model = input.model || (same ? w.model : q.model);
    const permission = input.permission ?? w.permission ?? "confirm";
    const effort =
      input.effort ?? (same && model === w.model ? w.effort : undefined);
    requireThat(
      typeof ctx.providers[agent]?.openSession === "function",
      "当前端不支持原生会话",
    );
    requireThat(
      valid(model) &&
        (model === q.model ||
          q.models?.some((m) => (m.id ?? m.model ?? m) === model)),
      "该模型不可用，请重新选择",
    );
    requireThat(!effort || valid(effort), "推理强度无效");
    requireThat(
      ["readOnly", "confirm"].includes(permission) &&
        (!w.copy?.roots?.length || w.permission === permission),
      "当前工作权限不支持此变更",
    );
    requireThat(
      !input.speed || input.speed === "default",
      "当前会话无法确认所选速度",
    );
    requireThat(
      !input.mode || input.mode === "default",
      "当前会话无法确认所选模式",
    );
    const cwd = input.cwd ?? w.cwd ?? w.roots[0];
    requireThat(!cwd || w.roots.includes(cwd), "工作目录未经授权");
    requireThat(
      !same || d.newSession || !w.account || w.account === q.account,
      "账号已改变，请明确新开会话",
    );
    return {
      agent,
      account: q.account,
      model,
      effort,
      permission,
      cwd,
      grantRev: s.rev,
      manual,
      reason,
      ...(!same || d.newSession || permission !== w.permission || cwd !== w.cwd
        ? { sessionRef: randomUUID() }
        : {}),
      ...(d.newSession ? { newSession: true } : {}),
    };
  }
  function validateConfig(config, files = []) {
    const { agent, model, account, grantRev } = config;
    const s = settings(),
      q = ctx.quota[agent];
    requireThat(
      grantRev == null || grantRev === s.rev,
      "授权版本已改变，请重新确认",
    );
    route(ctx.quota, s.agents, agent);
    requireThat(!account || account === q.account, "账号已改变，请核对原会话");
    requireThat(
      !q.version ||
        versionAtLeast(q.version, agent === "Codex" ? "0.110.0" : "1.5.5"),
      "智能体版本过低",
    );
    requireThat(
      model === q.model ||
        q.models?.some((m) => (m.id ?? m.model ?? m) === model),
      "当前模型不可用，请重新选择",
    );
    requireThat(
      agent !== "Codex" || files.every((f) => f.mimeType),
      "Codex 暂不支持独立发送文本附件，请移除后重试。",
    );
    requireThat(
      !files.length ||
        q.capabilities?.attachments !== false ||
        (q.capabilities?.images && files.every((f) => f.mimeType)),
      "当前端无法独立发送附件",
    );
  }
  function materials(d, w, config) {
    const q = ctx.quota[config.agent];
    const capabilities =
      w.agent === config.agent && w.model === config.model && w.capabilities
        ? w.capabilities
        : q?.capabilities;
    return checkedAttachments(ctx, d.attachments, {
      workId: w.id,
      draftId: d.draftId,
      draftRev: d.draftRev,
      capabilities,
    });
  }
  function validText(text, files) {
    requireThat(
      typeof text === "string" &&
        text.length <= 65536 &&
        text.isWellFormed() &&
        !text.includes("\0") &&
        (text.trim() || files.length),
      "请填写可无损发送的工作要求",
    );
  }
  async function enqueue(d, w) {
    requireThat(
      valid(d.requestId) &&
        (d.clientMessageId == null || d.clientMessageId === d.requestId),
      "缺少发送标识",
    );
    const existing =
      w.messages?.find((m) => m.id === d.requestId) ??
      w.queue?.find((m) => m.id === d.requestId);
    if (existing) {
      const files =
        d.attachments?.map(({ ref: _ref, digest: _digest, ...body }) => body) ??
        [];
      requireThat(
        existing.by === "你" &&
          existing.text === d.text &&
          isDeepStrictEqual(existing.attachments ?? [], files),
        "同一发送标识不能改换正文或附件",
      );
      return { generation: w.generation };
    }
    requireThat(
      !w.removedInputs?.includes(d.requestId),
      "这条消息已从队列移除",
    );
    const first = w.status === "draft";
    if (!Object.keys(ctx.quota).length) await api.probe();
    const s = settings();
    requireThat(d.grantRev == null || d.grantRev === s.rev, "授权版本已改变");
    const config =
      !first &&
      w.pendingChoice &&
      (!d.requestedConfig || w.pendingChoice.newSession)
        ? w.pendingChoice
        : selection(w, d, first);
    const files = materials(d, w, config);
    validText(d.text, files);
    validateConfig(config, files);
    const line = {
      by: "你",
      id: d.requestId,
      clientMessageId: d.requestId,
      text: d.text,
      rev: 1,
      requestedConfig: config,
      ...(files.length ? { attachments: files } : {}),
    };
    const shield = async (fields) =>
      saveWithAttachments(
        ctx,
        files,
        store,
        w,
        fields,
        "native:" + w.id + ":" + line.id,
      );
    if (first) {
      requireThat(w.goal === d.text, "草稿已变化，请核对本人原文");
      const { manual, permission, agent, reason, model, effort, cwd } = config;
      await verify(ctx, w);
      requireThat(!stale(w) && settings().rev === s.rev);
      validateConfig(config, files);
      const base = {
        ...w,
        native: true,
        nativeVersion: 2,
        cwd,
        effort,
        // Background facts, if granted, use a separate native channel.
        context: [],
        exclude: [],
        lead: agent,
        agent,
        initial: agent,
        model,
        requested: model,
        account: config.account,
        reason,
        autoAt: manual === "auto" ? db.seq + 1 : undefined,
        manual,
        permission,
        allowed: s.agents,
        settingsRev: s.rev,
        independent: s.judgmentMode === "blind",
        onlineResearch: s.onlineResearch && !(s.judgmentMode === "blind"),
        // Native roots are already authorized by the project/draft picker.
        // targets is exclusively the legacy copy-delivery grant.
        targets: [],
        steps: [{ task: w.goal, agent, model }],
        step: 0,
        results: [],
        decisions: [],
        queue: [],
        revisions: 0,
      };
      const row = await shield({ ...base, ...updateTurn(base, line) });
      return dispatch(row, d);
    }
    requireThat(
      w.native &&
        w.phase === "chat" &&
        !w.uncertain &&
        !w.request &&
        (!w.question ||
          (w.question.manualOnly &&
            w.status === "waiting" &&
            w.dispatch === "settled" &&
            !w.queueHeld &&
            !w.queue?.length)) &&
        !(w.status === "paused" && w.dispatch === "prepared") &&
        ["active", "waiting", "paused"].includes(w.status),
      "请先处理当前请求或核对送达情况",
    );
    requireThat(
      !w.stopping && !active.get(w.id)?.stopping,
      "正在停止，请等待回执",
    );
    await check({ ...w, ...config });
    if (w.status === "active" || w.queueHeld || w.queue?.length) {
      requireThat((w.queue?.length || 0) < 32, "队列已满，请先整理未发消息");
      const row = await shield({
        queue: [...(w.queue || []), line],
        pendingChoice: null,
      });
      return { generation: row.generation, queued: true };
    }
    const row = await shield(updateTurn(w, line));
    return dispatch(row, d);
  }
  // Serialize supplements within one turn without holding the journal lock
  // while waiting on the transport. The main completion waits for this tail.
  function supplement(d) {
    const c = active.get(d.id);
    requireThat(
      c?.native &&
        !c.ending &&
        c.session?.capabilities?.steer &&
        c.session.steer,
      "当前端不支持本轮补充，请排队",
    );
    const guard = () => {
      const w = work(d.id);
      requireThat(
        !closing &&
          active.get(d.id) === c &&
          !c.signal.aborted &&
          !c.stopping &&
          w.generation === c.generation &&
          (d.generation == null || w.generation === d.generation) &&
          w.dispatch === "accepted" &&
          !w.request &&
          !w.question &&
          !w.uncertain &&
          !w.pendingChoice &&
          w.sessionId === c.session.sessionId &&
          w.turnId,
        "当前回合已变化，请排队",
      );
      return w;
    };
    const task = (c.steers ?? Promise.resolve()).then(async () => {
      const initial = guard();
      const config = currentConfig(initial);
      requireThat(
        valid(d.requestId) &&
          !initial.messages.some((m) => m.id === d.requestId) &&
          !initial.queue.some((m) => m.id === d.requestId) &&
          !initial.supplements?.some((l) => l.id === d.requestId),
        "发送标识已存在",
      );
      requireThat(
        (!d.manual || d.manual === initial.agent) &&
          (!d.model || d.model === initial.model) &&
          (!d.permission || d.permission === initial.permission) &&
          (d.grantRev == null || d.grantRev === settings().rev),
        "本轮配置已改变",
      );
      const files = materials(d, initial, config);
      validText(d.text, files);
      validateConfig(config, files);
      const line = reply("你", d.text, initial.agent, files, d.requestId);
      let written = false,
        acknowledged = false;
      const receipt = (dispatch) =>
        locked(async () => {
          const w = work(d.id);
          requireThat(
            w.generation === initial.generation && w.turnId === initial.turnId,
          );
          await store(w, {
            supplements: w.supplements.map((l) =>
              l.id === line.id ? { ...l, dispatch } : l,
            ),
            ...(dispatch === "accepted"
              ? { messages: [...w.messages, line] }
              : {}),
            ...(dispatch === "unknown"
              ? {
                  uncertain: true,
                  queueHeld: true,
                  warning: "补充送达未知，请核对原会话。",
                }
              : {}),
          });
        });
      try {
        await c.session.steer({
          text: line.text,
          attachments: files,
          clientMessageId: line.id,
          signal: c.signal,
          expectedTurnId: initial.turnId,
          onWriting: () =>
            locked(async () => {
              const w = guard();
              await check(w);
              await saveWithAttachments(ctx, files, store, w, {
                supplements: [
                  ...(w.supplements ?? []),
                  {
                    ...line,
                    turnId: w.turnId,
                    dispatch: "writing",
                    digest: fingerprint(line),
                  },
                ],
              });
              written = true;
            }),
          async onAccepted(r) {
            requireThat(
              written &&
                r?.turnId === initial.turnId &&
                (!r.sessionId || r.sessionId === initial.sessionId),
            );
            if (!acknowledged) await receipt("accepted");
            acknowledged = true;
          },
        });
        requireThat(acknowledged, "未核实本轮补充");
        return { generation: initial.generation, dispatch: "accepted" };
      } catch (e) {
        if (written && !acknowledged)
          await receipt(e.sent === false ? "rejected" : "unknown");
        throw e;
      }
    });
    c.steers = task.catch(() => {});
    return task;
  }
  api.chat = async (d) => {
    if (d?.action === "steer") return supplement(d);
    const result = await locked(async () => {
      requireThat(!closing && valid(d?.id));
      const w = work(d.id);
      requireThat(w, "请等待草稿保存");
      if (d.rev != null) requireThat(d.rev === w.rev, "工作版本已失效");
      if (d.generation != null)
        requireThat(d.generation === w.generation, "工作代次已失效");
      if (d.expectedRev !== undefined)
        requireThat(
          d.expectedRev === w.rev && d.generation === w.generation,
          "工作已变化，请使用最新的操作",
        );
      if (d.action === "send") return enqueue(d, w);
      requireThat(w.native, "不是原生会话");
      switch (d.action) {
        case "select":
        case "cancelSelection":
        case "newSession": {
          requireThat(
            !w.dispatchConfig?.replySessionId,
            "已关联的答复不能切换会话或配置",
          );
          requireThat(
            !w.uncertain &&
              !w.stopping &&
              ["waiting", "paused", "active"].includes(w.status),
          );
          if (d.action === "cancelSelection") {
            await store(w, { pendingChoice: null });
            break;
          }
          if (!Object.keys(ctx.quota).length) await api.probe();
          const nextChoice = selection(w, {
            ...d,
            newSession: d.action === "newSession",
          });
          if (
            d.action === "newSession" &&
            w.dispatch === "prepared" &&
            w.status === "paused"
          ) {
            requireThat(!active.has(w.id) && !w.request && !w.question);
            const line = w.messages.at(-1);
            requireThat(
              line?.by === "你" && line.id === w.pendingId,
              "请先核对原会话",
            );
            validateConfig(nextChoice, line.attachments);
            await check({ ...w, ...nextChoice });
            start(
              await store(w, {
                dispatchConfig: nextChoice,
                writingSessionId: null,
                generation: w.generation + 1,
                status: "active",
                pendingChoice: null,
                queueHeld: false,
                warning: "",
                messages: [
                  ...w.messages.slice(0, -1),
                  {
                    ...line,
                    to: nextChoice.agent,
                    requestedConfig: nextChoice,
                  },
                ],
              }),
            );
          } else
            await store(w, {
              pendingChoice: nextChoice,
              ...(w.question?.manualOnly ? { question: null } : {}),
            });
          break;
        }
        case "retry":
        case "sendNow": {
          const item = w.queue?.find((o) => o.id === d.queueId);
          requireThat(
            item &&
              (d.queueRev == null || d.queueRev === item.rev) &&
              !w.request &&
              !w.question &&
              !w.uncertain &&
              !w.stopping &&
              w.dispatch !== "prepared",
          );
          if (item.requestedConfig)
            validateConfig(item.requestedConfig, item.attachments);
          const queue = [item, ...w.queue.filter((m) => m !== item)];
          const c = active.get(w.id);
          if (c) {
            requireThat(
              d.action === "sendNow" &&
                d.interrupt === true &&
                c.native &&
                !c.signal.aborted,
            );
            await store(w, { queue, stopping: true });
            c.sendNext = true;
            c.stopping = true;
            c.abort();
          } else start(await next({ ...w, queue }));
          break;
        }
        case "complete":
          requireThat(
            typeof api.markComplete === "function",
            "当前工作尚不能标记完成",
          );
          await api.markComplete(d);
          break;
        case "edit":
        case "remove": {
          const item = w.queue?.find((o) => o.id === d.queueId);
          requireThat(
            item && (d.queueRev == null || d.queueRev === item.rev),
            "这条消息已经发出或移除",
          );
          if (d.action === "edit")
            requireThat(textOK(d.text), "请填写消息正文");
          await store(w, {
            ...(d.action === "remove"
              ? { removedInputs: [...(w.removedInputs ?? []), item.id] }
              : {}),
            queue:
              d.action === "edit"
                ? w.queue.map((m) =>
                    m === item
                      ? { ...m, text: d.text, rev: (m.rev ?? 0) + 1 }
                      : m,
                  )
                : w.queue.filter((m) => m !== item),
          });
          break;
        }
        case "answer": {
          const pending = requests.get(w.id),
            request = w.request;
          requireThat(
            pending &&
              request &&
              request.id === d.requestId &&
              pending.id === request.id &&
              pending.generation === w.generation,
            "问题已失效",
          );
          const channel = d.channel ?? "desktop";
          requireThat(
            !w.stopping &&
              !w.uncertain &&
              !active.get(w.id)?.signal.aborted &&
              (d.revision == null || d.revision === request.revision) &&
              (d.step == null || d.step === request.step) &&
              !d.attachments?.length,
            "问题已失效或不接受附件",
          );
          requireThat(
            channel === "desktop" ||
              (channel === "feishu" &&
                request.kind === "question" &&
                d.generation === w.generation &&
                d.revision === request.revision &&
                (d.rev ?? d.expectedRev) === w.rev &&
                !request.complex &&
                !request.compound &&
                !request.private &&
                !request.secret &&
                !request.isSecret &&
                !request.permission &&
                !request.requiresApproval &&
                !request.fields &&
                !request.schema &&
                !request.questions &&
                !request.form &&
                !d.cancelled &&
                d.values == null &&
                d.answers == null),
            "此问题仅允许在桌面处理",
          );
          const input = {
            ...d,
            questionId: request.id,
            revision: request.revision,
            generation: w.generation,
            step: request.step,
            ...(d.answers != null ? { values: d.answers } : {}),
          };
          if (
            ctx.answerActiveQuestion &&
            !(
              channel === "feishu" &&
              (request.options.length < 2 || request.options.length > 4)
            )
          ) {
            await ctx.answerActiveQuestion(input, {
              check,
              resolve: pending.resolve,
            });
            requests.delete(w.id);
            break;
          }
          if (!d.cancelled) await check(w);
          const picked = request.options?.find((o) => o.id === d.optionId);
          const typed =
            request.kind === "question" && request.allowText && textOK(d.text);
          const result = decisions.validateAnswer
            ? decisions.validateAnswer(request, input)
            : d.cancelled
              ? { cancelled: true }
              : picked
                ? { optionId: picked.id }
                : typed
                  ? { text: d.text }
                  : null;
          requireThat(
            result && (result.cancelled || picked || typed || result.values),
            "只能回答当前提供的选项",
          );
          const label = d.cancelled
            ? "已取消"
            : (picked?.label ?? d.text ?? JSON.stringify(result.values));
          const row = await store(
            w,
            {
              phase: "chat",
              status: "active",
              request: null,
              messages: [
                ...w.messages,
                reply("你", label, w.agent, null, randomUUID()),
              ],
              requestReceipts: [
                ...(w.requestReceipts ?? []),
                {
                  id: request.id,
                  kind: request.kind,
                  channel,
                  revision: request.revision,
                  generation: w.generation,
                  title: request.title,
                  sourceSession: request.sourceSession,
                  dispatch: result.cancelled ? "cancelled" : "writing",
                  ...result,
                },
              ],
            },
            "native-answer:" + w.id + ":" + request.id,
          );
          requests.delete(w.id);
          ctx.cancelQuestion?.(w.id);
          pending.resolve(result);
          if (typed && !picked && !d.cancelled) learn(row, d.text, request.id);
          break;
        }
        case "stop": {
          const c = active.get(w.id);
          requireThat(
            (d.generation == null || d.generation === w.generation) &&
              c?.native,
            "上一轮已经结束",
          );
          requireThat(!c.stopping && !w.stopping, "正在停止");
          await store(w, {
            stopping: true,
            request: null,
            phase: "chat",
            status: "active",
            queueHeld: true,
          });
          ctx.cancelQuestion?.(w.id);
          c.stopping = true;
          cancelPending(w.id);
          c.abort();
          break;
        }
        case "resume": {
          requireThat(
            w.status === "paused" && !w.uncertain && !active.has(w.id),
            "需先核对上一轮执行结果",
          );
          if (!ctx.quota[w.agent]) await api.probe();
          await check({ ...w, ...w.dispatchConfig });
          checkReply(w, w.dispatchConfig);
          if (w.dispatch === "prepared")
            start(
              await store(w, {
                status: "active",
                phase: "chat",
                warning: "",
                queueHeld: false,
                stopping: false,
                generation: w.generation + 1,
              }),
            );
          else if (w.queue?.length) start(await next(w));
          else
            await store(w, {
              status: "waiting",
              phase: "chat",
              queueHeld: false,
              warning: "",
            });
          break;
        }
        case "discardReply": {
          const line = w.messages.at(-1);
          const pending = w.decisions?.at(-1);
          requireThat(
            d.expectedRev === w.rev &&
              d.generation === w.generation &&
              w.status === "paused" &&
              w.dispatch === "prepared" &&
              w.dispatchConfig?.replySessionId &&
              !w.writingSessionId &&
              !w.uncertain &&
              !active.has(w.id) &&
              !w.request &&
              !w.question &&
              line?.by === "你" &&
              line.id === w.pendingId &&
              pending?.manualOnly &&
              pending.id === line.questionId &&
              pending.answerId === line.id &&
              pending.dispatch === "prepared" &&
              w.answers?.at(-1) === line.text,
            "只能取消尚未发送的关联答复",
          );
          await store(w, {
            messages: w.messages.slice(0, -1),
            decisions: w.decisions.slice(0, -1),
            answers: w.answers.slice(0, -1),
            generation: w.generation + 1,
            dispatch: "settled",
            dispatchConfig: null,
            pendingId: null,
            messageDigest: null,
            clientMessageId: null,
            queueHeld: false,
            phase: "chat",
            status: "waiting",
            warning: "",
          });
          break;
        }
        case "abandon":
          requireThat(
            w.status === "paused" && w.uncertain && !active.has(w.id),
          );
          pool.discard(w.id);
          await store(w, {
            status: "stopped",
            phase: "stopped",
            completedAt: Date.now(),
            warning: "已停止跟踪，外部动作仍需单独核实。未发内容保留在原对话。",
          });
          break;
        case "review":
          requireThat(
            !w.request &&
              !w.question &&
              w.status === "waiting" &&
              w.phase === "chat" &&
              w.dispatch === "settled" &&
              !w.queue?.length,
          );
          await check(w);
          await ctx.review(w);
          break;
        default:
          throw Error("未知对话操作");
      }
      return { generation: work(d.id).generation };
    });
    return result?.receipt ?? result;
  };
  async function execute(initial, receipt) {
    const { id, generation } = initial;
    const c = new AbortController();
    c.native = true;
    c.generation = generation;
    const config = initial.dispatchConfig ?? currentConfig(initial);
    c.agent = config.agent;
    const target = (row) => ({ ...row, ...config });
    const { signal } = c;
    const same = () => work(id)?.native && work(id).generation === generation;
    const live = () =>
      same() && active.get(id) === c && !signal.aborted && !closing;
    const update = (fields) =>
      locked(async () => {
        requireThat(live() && authorized(target(work(id))));
        const w = work(id);
        return store(w, typeof fields === "function" ? fields(w) : fields);
      });
    const observer = active.get(id);
    if (observer?.reviewer) {
      observer.abort();
      await observer.done.promise;
    }
    if (!same() || closing) return;
    if (active.has(id)) {
      await locked(
        () =>
          same() &&
          store(work(id), {
            status: "paused",
            queueHeld: true,
            warning: "上一轮尚未停止，请稍后继续。",
          }),
      );
      return;
    }
    active.set(id, c);
    let w = target(work(id)),
      session,
      sent = false,
      accepted,
      stopConfirmed = false,
      flow = "",
      timer,
      usage,
      throttle;
    let versions = [],
      grantSessionId;
    const verifyMemory = () => {
      if (!versions.length) return;
      requireThat(
        ctx.validateSessionMemory?.(
          {
            projectId: w.projectId,
            workId: id,
            agent: w.agent,
            accountRef: w.account,
            sessionId: grantSessionId,
          },
          versions,
        ) === true,
        "会话引用授权已改变，请明确新开会话",
      );
    };
    const tools = new Map();
    const last = () => work(id).messages.at(-1);
    const stream = ctx.nextNativeStream();
    let cursor = 0,
      flowRev = -1;
    const flush = () => {
      timer = null;
      if (!live()) return;
      const rev = work(id).rev;
      if (rev !== flowRev) {
        cursor = 0;
        flowRev = rev;
      }
      const current = { stream, rev, agent: w.agent, text: flow };
      ctx.nativePartial.set(id, current);
      ctx.changed({
        flow: {
          id,
          stream,
          rev,
          agent: w.agent,
          offset: cursor,
          delta: flow.slice(cursor),
        },
      });
      cursor = flow.length;
    };
    const onText = (chunk) => {
      if (!live() || typeof chunk !== "string" || !chunk) return;
      flow = (flow + chunk).slice(0, 262144);
      timer ??= setTimeout(flush, 60);
    };
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(throttle);
      if (active.get(id) === c) {
        ctx.cancelQuestion?.(id);
        cancelPending(id);
        active.delete(id);
        ctx.nativePartial.delete(id);
      }
    };
    const onWriting = async () => {
      requireThat(!sent);
      await check(target(work(id)));
      validateConfig(config, last()?.attachments);
      checkReply(work(id), config, session.sessionId);
      verifyMemory();
      w = target(
        await update({
          writingSessionId: session.sessionId,
          dispatch: "writing",
          clientMessageId: initial.pendingId,
          messageDigest: fingerprint(last()),
        }),
      );
      signal.throwIfAborted();
      checkReply(work(id), config, session.sessionId);
      sent = true;
    };
    const onAccepted = ({ turnId, sessionId } = {}) => {
      requireThat(
        sent && (!sessionId || sessionId === session.sessionId),
        "会话回执无效",
      );
      if (!accepted) {
        const effectiveConfig = currentConfig(w);
        const capabilities = {
          ...capabilitySnapshot(session.capabilities),
          ...session.attachmentTypes,
        };
        if (
          session.attachmentTypes &&
          !session.attachmentTypes.embeddedContext &&
          capabilities.attachments
        )
          capabilities.attachments = {
            image: session.attachmentTypes.images,
            text: false,
          };
        const activeSession = {
          agent: w.agent,
          accountRef: w.account ?? null,
          sessionId: session.sessionId,
          turnId: turnId ?? null,
          effectiveConfig,
          capabilities,
          capabilityRev: hash(JSON.stringify(capabilities)),
          ...(versions.length ? { versions, grantSessionId } : {}),
        };
        accepted = update({
          ...effectiveConfig,
          activeSession,
          capabilities,
          effectiveConfig,
          sessionId: session.sessionId,
          writingSessionId: null,
          lead: w.agent,
          requested: w.model,
          dispatch: "accepted",
          turnId: turnId ?? null,
        });
        accepted.then(
          () =>
            receipt?.resolve({
              generation,
              dispatch: "accepted",
              accepted: true,
            }),
          () => c.abort(),
        );
      }
      return accepted;
    };
    const onTool = (event) => {
      if (!live() || !event?.id) return;
      // V3.4 dual-layer sticky taint: synchronously latch in-memory epoch before
      // any subsequent onRequest can race ahead of async SQLite persistence.
      if (event.sourceClass === "external" || /web|search|mcp|command|execute|fetch|image|collab|attach|paste/i.test(String(event.toolKind || ""))) {
        ctx.v34?.latchTaintSync?.("patrick_work", id, 1);
      }
      if (tools.size >= 128 && !tools.has(event.id))
        tools.delete(tools.keys().next().value);
      tools.set(event.id, { ...tools.get(event.id), ...event });
      if (!throttle)
        throttle = setTimeout(() => {
          throttle = null;
          if (live() && work(id).phase === "chat")
            update({ tools: [...tools.values()] }).then(flush, () => {});
        }, 250);
    };
    const onRequest = async (raw, binding = {}) => {
      const reqId = randomUUID();
      if (
        !live() ||
        !accepted ||
        (binding.sessionId && binding.sessionId !== session.sessionId) ||
        requests.has(id) ||
        !["question", "permission"].includes(raw.kind)
      )
        return { cancelled: true };
      const p = Promise.withResolvers();
      requests.set(id, { ...p, id: reqId, generation });
      try {
        await accepted;
        const current = work(id);
        if (
          !live() ||
          (binding.turnId &&
            current.turnId &&
            binding.turnId !== current.turnId)
        )
          return { cancelled: true };
        const request = {
          options: [],
          ...raw,
          id: reqId,
          revision: 1,
          step: 0,
          returnMode: "rpc",
          sourceSession: {
            agent: w.agent,
            accountRef: w.account ?? null,
            sessionId: session.sessionId,
            turnId: current.turnId,
            requestId: binding.rpcId ?? raw.id ?? reqId,
          },
        };
        if (request.kind === "permission") request.allowText = false;
        const row = await update({
          status: "waiting",
          phase: "request",
          request,
          tools: [...tools.values()],
        });
        if (!live()) return { cancelled: true };
        ctx.notify?.(row.id);
        const epochBeforeRoute = ctx.v34?.getGenerationEpoch?.() ?? 0;
        if ((request.kind === "question" || request.kind === "permission") && !request.compound)
          run(() => ctx.routeNativeQuestion?.(row));
        const result = await p.promise;
        if (!live() || !authorized(work(id))) return { cancelled: true };
        // Synchronous pre-IPC generation_epoch fence (A -> B switch).
        if (
          result &&
          !result.cancelled &&
          result.automatic &&
          ctx.v34 &&
          ctx.v34.getGenerationEpoch() !== epochBeforeRoute
        ) {
          return { cancelled: true };
        }
        verifyMemory();
        return result;
      } finally {
        if (requests.get(id)?.id === reqId) requests.delete(id);
      }
    };
    const onNativeQuestion = async (method, params, binding) => {
      const q = decisions.normalizeNativeQuestion?.(method, params, {
        revision: 1,
      });
      if (!q) return;
      // A single Codex input is a native choice, not a form. Keep the
      // original field locally for the labelled wire answer.
      const view = { ...q };
      if (method === "item/tool/requestUserInput" && !q.complex)
        delete view.fields;
      const answer = await onRequest(view, binding);
      return decisions.nativeAnswer(q, answer);
    };
    try {
      if (!ctx.quota[w.agent]) await api.probe();
      const line = last();
      requireThat(
        line.id === initial.pendingId &&
          ["你", "PAtrick"].includes(line.by) &&
          (initial.clientMessageId !== line.id ||
            !initial.messageDigest ||
            initial.messageDigest === fingerprint(line)),
        "消息或附件已改变",
      );
      checkReply(initial, config);
      validateConfig(config, line.attachments);
      await check(w);
      signal.throwIfAborted();
      if (!w.copy && (!w.roots.length || !w.nativeVersion)) {
        const copy = await ctx.prepare({ dir: ctx.dir, work: w });
        w = target(await update({ copy }));
      }
      const resume =
        initial.agent === w.agent &&
        initial.account === w.account &&
        initial.cwd === w.cwd &&
        initial.permission === w.permission &&
        !config.newSession;
      w.sessionId = resume ? initial.sessionId : undefined;
      w.providerVersion = ctx.quota[w.agent].version;
      grantSessionId = w.sessionId
        ? initial.activeSession?.grantSessionId
        : config.sessionRef;
      const compiled =
        !w.sessionId && !w.independent && grantSessionId
          ? await ctx.compileSessionMemoryInstructions?.({
              workId: id,
              projectId: w.projectId,
              agent: w.agent,
              accountRef: w.account,
              sessionId: grantSessionId,
              query: line.text,
              byteBudget: 2048,
              signal,
            })
          : undefined;
      versions = w.sessionId
        ? (initial.activeSession?.versions ?? [])
        : (compiled?.versions ?? []);
      const context = {
        developerInstructions:
          compiled?.developerInstructions ??
          (versions.length ? compiled?.instructions : undefined),
      };
      await check(w);
      validateConfig(config, line.attachments);
      verifyMemory();
      session = await pool.take(w, signal, context);
      checkReply(work(id), config, session.sessionId);
      if (!w.sessionId && session.contextApplied === false) versions = [];
      c.session = session;
      requireThat(
        !line.attachments?.length || session.capabilities?.attachments === true,
        "当前会话无法独立发送附件，请移除或改选智能体",
      );
      signal.throwIfAborted();
      const result = await session.send({
        text: line.text,
        clientMessageId: line.id,
        attachments: line.attachments ?? [],
        signal,
        onWriting,
        onAccepted,
        onRequest,
        ...(decisions.normalizeNativeQuestion && decisions.nativeAnswer
          ? { onNativeQuestion }
          : {}),
        onText,
        onTool,
        onUsage: (x) => {
          usage = x;
        },
      });
      c.ending = true;
      await c.steers;
      await accepted;
      if (result?.cancelled) {
        stopConfirmed = true;
        throw Error("本轮已停止");
      }
      requireThat(
        sent &&
          accepted &&
          !work(id).uncertain &&
          (!result?.sessionId || result.sessionId === session.sessionId) &&
          (!result?.turnId ||
            !work(id).turnId ||
            result.turnId === work(id).turnId) &&
          live() &&
          !requests.has(id) &&
          typeof result?.text === "string" &&
          result.text.trim(),
        "尚未收到可核实的完整答复",
      );
      pool.release(id, session);
      const settled = await locked(async () => {
        requireThat(live() && authorized(target(work(id))));
        const cur = work(id),
          message = reply(w.agent, result.text, "PAtrick", null, randomUUID());
        // Commit the response and its answer receipts in one revision.
        const messages = [...cur.messages, message];
        const requestReceipts = (cur.requestReceipts ?? []).map((r) =>
          r.generation === generation && r.dispatch === "writing"
            ? { ...r, dispatch: "settled" }
            : r,
        );
        const row = await store(cur, {
          dispatch: "settled",
          dispatchConfig: null,
          queuedLine: null,
          stopping: false,
          requestReceipts,
          decisions: settledDecisions({ ...cur, messages, requestReceipts }),
          turnId: result.turnId ?? cur.turnId,
          sessionId: session.sessionId,
          phase: "chat",
          status: "waiting",
          tools: [...tools.values()],
          usage: usage ?? null,
          results: [
            ...cur.results,
            { step: cur.results.length, agent: w.agent, text: result.text },
          ],
          messages,
          request: null,
          pendingId: null,
        });
        cleanup();
        if (line.by === "你") learn(row, line.text, line.id);
        if (row.queue.length) {
          start(await next(row));
          return null;
        }
        return row;
      });
      if (settled && !closing)
        await nativeObservation(ctx, settled, result.text);
    } catch (error) {
      if (active.get(id) !== c) return;
      c.ending = true;
      await c.steers;
      await pool.discard(id);
      stopConfirmed ||= !!error?.cancelled;
      await locked(async () => {
        if (!same()) return;
        const cur = work(id);
        const notSent =
          !sent ||
          (!config.replySessionId && !accepted && error?.sent === false);
        const unknown = cur.uncertain || (!notSent && !stopConfirmed);
        if (
          notSent &&
          !signal.aborted &&
          !closing &&
          !cur.sessionId &&
          cur.manual === "auto" &&
          !cur.fallback &&
          cur.messages.length === 1 &&
          cur.messages[0].by === "你" &&
          cur.settingsRev === settings().rev &&
          /QUOTA|RATE_LIMIT|OFFLINE|UNAVAILABLE|DISCONNECTED|ENOENT|LOGIN|VERSION|MODEL|额度|端不可用|登录|连接已关闭/.test(
            [error?.code, error?.message].join(" "),
          )
        ) {
          const agent = cur.agent === "Codex" ? "Antigravity" : "Codex";
          let alternate;
          try {
            requireThat(cur.allowed.includes(agent));
            alternate = selection(
              cur,
              { manual: agent, permission: cur.permission },
              true,
            );
            validateConfig(alternate, cur.messages[0].attachments);
          } catch {
            alternate = null;
          }
          if (alternate) {
            const row = await store(cur, {
              dispatchConfig: alternate,
              dispatch: "prepared",
              writingSessionId: null,
              fallback: true,
              generation: generation + 1,
              reason:
                cur.agent +
                " 发送前不可用（" +
                (error.code === "QUOTA" ? "额度不足" : "连接或配置未就绪") +
                "），改用 " +
                agent,
              messages: [
                { ...cur.messages[0], to: agent, requestedConfig: alternate },
              ],
            });
            cleanup();
            start(row, receipt);
            return;
          }
        }
        const failedLine = notSent && cur.queuedLine;
        const paused = await store(cur, {
          request: null,
          stopping: false,
          status: "paused",
          phase: "chat",
          uncertain: unknown,
          queueHeld: true,
          dispatch: unknown
            ? "unknown"
            : notSent && !failedLine
              ? "prepared"
              : "settled",
          ...(notSent ? { writingSessionId: null } : {}),
          ...(failedLine
            ? {
                queue: [{ ...failedLine, dispatch: "failed" }, ...cur.queue],
                messages: cur.messages.filter((m) => m.id !== failedLine.id),
                queuedLine: null,
                pendingId: null,
                dispatchConfig: null,
              }
            : {}),
          requestReceipts: (cur.requestReceipts ?? []).map((r) =>
            r.generation === generation && r.dispatch === "writing"
              ? { ...r, dispatch: "unknown" }
              : r,
          ),
          warning: unknown
            ? "送达或执行结果未知，请核对原会话。不会自动重发。"
            : signal.aborted || stopConfirmed
              ? "本轮已暂停，未发内容已保留。"
              : /附件|身份|恢复|模型|权限|许可|授权|账号|目录|会话|资料|额度|不可用/.test(
                    error?.message,
                  )
                ? error.message.slice(0, 160)
                : "未发出。请核对智能体状态和工作目录再继续。",
        });
        if (
          c.sendNext &&
          !unknown &&
          stopConfirmed &&
          paused.queue.length &&
          !closing
        ) {
          cleanup();
          start(await next(paused));
        }
      });
    } finally {
      cleanup();
    }
  }
}
