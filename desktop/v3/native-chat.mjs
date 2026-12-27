import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifyCopy } from "./delivery.mjs";
import { checkedAttachments, saveWithAttachments } from "./attachments.mjs";
import { msg, route, verify } from "./routing.mjs";
import { sessionPool } from "./chat-pool.mjs";
import { nativeObservation } from "./chat-observe.mjs";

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
const updateTurn = (w, line) => ({
  messages: [
    ...w.messages,
    reply(line.by, line.text, w.agent, line.attachments, line.id),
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
  const pool = sessionPool((agent, options) =>
    ctx.providers[agent].openSession(options),
  );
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
  // No in-memory callbacks survive a restart. A lost permission may never be approved.
  for (const w of db.all("work:")) {
    if (!w.native || w.status === "done") continue;
    if (w.request || w.status === "active" || w.uncertain) {
      const unknown = w.dispatch !== "prepared" || !!w.request;
      await store(w, {
        request: null,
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
    pool.close();
    await Promise.allSettled([...tasks]);
    await lock;
  });
  ctx.cancelNative = (id) => {
    const c = active.get(id);
    if (c?.native) {
      cancelPending(id);
      c.abort();
    } else {
      if (c?.reviewer || c?.searching) c.abort();
      pool.discard(id);
    }
  };
  const start = (w) => run(() => execute(w));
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
    return store(w, { ...updateTurn(w, line), queue });
  };
  async function enqueue(d, w) {
    requireThat(valid(d.requestId), "缺少发送标识");
    const existing =
      w.messages?.find((m) => m.id === d.requestId) ??
      w.queue?.find((m) => m.id === d.requestId);
    if (existing) {
      requireThat(
        existing.by === "你" &&
          existing.text === d.text &&
          isDeepStrictEqual(existing.attachments ?? [], d.attachments ?? []),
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
    const files = checkedAttachments(ctx, d.attachments);
    requireThat(
      textOK(d.text) ||
        (files.length && typeof d.text === "string" && d.text.length <= 65536),
      "请填写工作要求",
    );
    const line = {
      by: "你",
      id: d.requestId,
      text: d.text,
      ...(files.length ? { attachments: files } : {}),
    };
    const s = settings();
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
      const manual = d.manual ?? "auto",
        permission = d.permission ?? "confirm";
      requireThat(["readOnly", "confirm"].includes(permission), "工作权限无效");
      const last = db
        .all("work:")
        .filter((x) => x.autoAt)
        .sort((a, b) => b.autoAt - a.autoAt)[0]?.initial;
      const { agent, reason } = route(ctx.quota, s.agents, manual, last);
      const q = ctx.quota[agent],
        model = d.model || q.model;
      requireThat(
        !d.model || (agent === manual && q.models?.includes(model)),
        "该模型不可用，请重新选择",
      );
      requireThat(
        typeof ctx.providers[agent]?.openSession === "function",
        "当前端不支持原生会话",
      );
      await verify(ctx, w);
      requireThat(
        !stale(w) && settings().rev === s.rev && ctx.quota[agent] === q,
      );
      requireThat(
        agent !== "Codex" || !files.length,
        "Codex 暂不支持独立发送文本附件。请移除附件或改选支持的智能体。",
      );
      const base = {
        ...w,
        native: true,
        // Original-only turns do not carry an assembled memory context.
        context: [],
        exclude: [],
        lead: agent,
        agent,
        initial: agent,
        model,
        requested: model,
        account: q.account,
        reason,
        autoAt: manual === "auto" ? db.seq + 1 : undefined,
        manual,
        permission,
        allowed: s.agents,
        settingsRev: s.rev,
        independent: s.judgmentMode === "blind",
        onlineResearch: s.onlineResearch && !(s.judgmentMode === "blind"),
        targets: permission === "readOnly" ? [] : w.roots,
        steps: [{ task: w.goal, agent, model }],
        step: 0,
        results: [],
        decisions: [],
        queue: [],
        revisions: 0,
      };
      const row = await shield({ ...base, ...updateTurn(base, line) });
      start(row);
      return { generation: row.generation };
    }
    requireThat(
      w.native &&
        w.phase === "chat" &&
        !w.uncertain &&
        !w.request &&
        !w.question &&
        ["active", "waiting", "paused"].includes(w.status),
      "请先处理当前请求或核对送达情况",
    );
    requireThat(
      w.agent !== "Codex" || !files.length,
      "Codex 暂不支持独立发送文本附件，请移除后重试。",
    );
    requireThat(!d.model || w.model === d.model, "当前会话的模型已改变");
    await check(w);
    if (w.status === "active" || w.queueHeld || w.queue?.length) {
      requireThat((w.queue?.length || 0) < 32, "队列已满，请先整理未发消息");
      const row = await shield({ queue: [...(w.queue || []), line] });
      return { generation: row.generation, queued: true };
    }
    const row = await shield(updateTurn(w, line));
    start(row);
    return { generation: row.generation };
  }
  api.chat = (d) =>
    locked(async () => {
      requireThat(!closing && valid(d?.id));
      const w = work(d.id);
      requireThat(w, "请等待草稿保存");
      if (d.expectedRev !== undefined)
        requireThat(
          d.expectedRev === w.rev && d.generation === w.generation,
          "工作已变化，请使用最新的操作",
        );
      if (d.action === "send") return enqueue(d, w);
      requireThat(w.native, "不是原生会话");
      switch (d.action) {
        case "edit":
        case "remove": {
          const item = w.queue?.find((o) => o.id === d.queueId);
          requireThat(item, "这条消息已经发出或移除");
          if (d.action === "edit")
            requireThat(textOK(d.text), "请填写消息正文");
          await store(w, {
            ...(d.action === "remove"
              ? { removedInputs: [...(w.removedInputs ?? []), item.id] }
              : {}),
            queue:
              d.action === "edit"
                ? w.queue.map((m) => (m === item ? { ...m, text: d.text } : m))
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
          if (!d.cancelled) await check(w);
          const picked = request.options?.find((o) => o.id === d.optionId);
          const typed =
            request.kind === "question" && request.allowText && textOK(d.text);
          requireThat(d.cancelled || picked || typed, "只能回答当前提供的选项");
          const result = d.cancelled
            ? { cancelled: true }
            : picked
              ? { optionId: picked.id }
              : { text: d.text };
          const label = d.cancelled ? "已取消" : (picked?.label ?? d.text);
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
                { id: request.id, kind: request.kind, ...result },
              ],
            },
            "native-answer:" + w.id + ":" + request.id,
          );
          requests.delete(w.id);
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
          await check(w);
          if (w.dispatch === "prepared")
            start(
              await store(w, {
                status: "active",
                phase: "chat",
                warning: "",
                queueHeld: false,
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
  async function execute(initial) {
    const { id, generation } = initial;
    const c = new AbortController();
    c.native = true;
    const { signal } = c;
    const same = () => work(id)?.native && work(id).generation === generation;
    const live = () =>
      same() && active.get(id) === c && !signal.aborted && !closing;
    const update = (fields) =>
      locked(async () => {
        requireThat(live() && authorized(work(id)));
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
    let w = work(id),
      session,
      sent = false,
      accepted,
      stopConfirmed = false,
      flow = "",
      timer,
      usage,
      throttle;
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
        cancelPending(id);
        active.delete(id);
        ctx.nativePartial.delete(id);
      }
    };
    const onWriting = async () => {
      requireThat(!sent);
      await check(work(id));
      w = await update({ sessionId: session.sessionId, dispatch: "writing" });
      signal.throwIfAborted();
      sent = true;
    };
    const onAccepted = ({ turnId } = {}) => {
      if (!accepted) {
        accepted = update({ dispatch: "accepted", turnId: turnId ?? null });
        accepted.catch(() => c.abort());
      }
      return accepted;
    };
    const onTool = (event) => {
      if (!live() || !event?.id) return;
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
    const onRequest = async (raw) => {
      const reqId = randomUUID();
      if (
        !live() ||
        requests.has(id) ||
        !["question", "permission"].includes(raw.kind)
      )
        return { cancelled: true };
      const p = Promise.withResolvers();
      requests.set(id, { ...p, id: reqId, generation });
      try {
        const request = { ...raw, id: reqId };
        if (request.kind === "permission") request.allowText = false;
        const row = await update({
          status: "waiting",
          phase: "request",
          request,
          tools: [...tools.values()],
        });
        if (!live()) return { cancelled: true };
        ctx.notify?.(row.id);
        const result = await p.promise;
        return live() && authorized(work(id)) ? result : { cancelled: true };
      } finally {
        if (requests.get(id)?.id === reqId) requests.delete(id);
      }
    };
    try {
      if (!ctx.quota[w.agent]) await api.probe();
      await check(w);
      signal.throwIfAborted();
      if (!w.copy) {
        const copy = await ctx.prepare({ dir: ctx.dir, work: w });
        w = await update({ copy });
      }
      await check(w);
      session = await pool.take(w, signal);
      const line = last();
      requireThat(
        line.id === w.pendingId && ["你", "PAtrick"].includes(line.by),
      );
      signal.throwIfAborted();
      const result = await session.send({
        text: line.text,
        attachments: line.attachments ?? [],
        signal,
        onWriting,
        onAccepted,
        onRequest,
        onText,
        onTool,
        onUsage: (x) => {
          usage = x;
        },
      });
      await accepted;
      if (result?.cancelled) {
        stopConfirmed = true;
        throw Error("本轮已停止");
      }
      requireThat(
        sent &&
          live() &&
          !requests.has(id) &&
          typeof result?.text === "string" &&
          result.text.trim(),
        "尚未收到可核实的完整答复",
      );
      pool.release(id, session);
      const settled = await locked(async () => {
        requireThat(live() && authorized(work(id)));
        const cur = work(id),
          message = reply(w.agent, result.text, "PAtrick", null, randomUUID());
        const row = await store(cur, {
          dispatch: "settled",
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
          messages: [...cur.messages, message],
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
      pool.discard(id);
      stopConfirmed ||= !!error?.cancelled;
      await locked(async () => {
        if (!same()) return;
        const cur = work(id);
        const unknown = sent && !stopConfirmed;
        // Only a provable pre-write failure may move the first turn to another agent.
        if (
          !sent &&
          !signal.aborted &&
          !closing &&
          !cur.sessionId &&
          cur.manual === "auto" &&
          !cur.fallback &&
          !cur.messages.at(-1)?.attachments?.length &&
          cur.messages.length === 1 &&
          /QUOTA|RATE_LIMIT|OFFLINE|UNAVAILABLE|ENOENT|额度|端不可用|登录|连接已关闭/i.test(
            [error?.code, error?.message].join(" "),
          )
        ) {
          const agent = cur.agent === "Codex" ? "Antigravity" : "Codex",
            alt = ctx.quota[agent];
          if (
            alt?.available &&
            !alt.blocked &&
            settings().agents.includes(agent) &&
            cur.allowed.includes(agent) &&
            ctx.providers[agent]?.openSession
          ) {
            const row = await store(cur, {
              agent,
              lead: agent,
              model: alt.model,
              account: alt.account,
              steps: [{ task: cur.goal, agent, model: alt.model }],
              fallback: true,
              generation: generation + 1,
              reason: cur.agent + " 发送前不可用，已由 " + agent + " 接手",
              messages: [{ ...cur.messages[0], to: agent }],
            });
            cleanup();
            start(row);
            return;
          }
        }
        await store(cur, {
          request: null,
          status: "paused",
          phase: "chat",
          uncertain: unknown,
          queueHeld: true,
          dispatch: unknown ? "unknown" : sent ? "settled" : "prepared",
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
      });
    } finally {
      cleanup();
    }
  }
}
