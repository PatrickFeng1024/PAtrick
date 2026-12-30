import { activeQuestion as openQuestion } from "./chat-flow.mjs";
// Keep the first write in flight and only the newest replacement. An edit
// arriving during a write is durable before flush() resolves.
export function draftQueue(save) {
  let running, pending, failure;
  async function drain() {
    while (pending) {
      const data = pending;
      pending = null;
      try {
        await save(data);
        failure = null;
      } catch (error) {
        failure = error;
      }
    }
    running = null;
  }
  return {
    put(data) {
      pending = data;
      if (!running) running = drain();
    },
    async flush() {
      while (running) await running;
      if (failure) throw failure;
    },
  };
}

export function unconfirmed(w) {
  return !!w.uncertain || w.dispatch === "unknown";
}

// RPCs can arrive while the turn is still running. A tool request always
// outranks any business suggestion, even if the host supplies both snapshots.
export function activeQuestion(w) {
  if (!["waiting", "active"].includes(w.status)) return;
  const request = w.request;
  const q =
    openQuestion(w) ??
    (w.revoked || w.uncertain || w.stopping ? null : w.activeQuestion);
  if (!q || q.answer != null || q.closed || q.cancelled) return;
  const rpc = q.returnMode === "rpc" || !!request;
  const permission = [
    "permission",
    "approval",
    "tool",
    "tool_approval",
  ].includes(q.kind);
  const id = q.questionId ?? q.id;
  const form =
    q.complex ??
    !!(q.fields?.length || q.schema?.properties || q.questions?.length);
  const key = [w.id, w.generation, id, q.revision, q.step];
  if (q.manualOnly)
    key.push(
      w.rev,
      q.sourceSession,
      q.grantRev,
      w.sessionId,
      w.activeSession?.sessionId,
      w.account,
      w.cwd,
      w.roots,
      currentConfig(w),
    );
  return {
    q,
    id,
    rpc,
    permission,
    form,
    allowText:
      !permission &&
      !form &&
      (rpc ? q.allowText === true : q.allowText !== false),
    key: JSON.stringify(key),
    locked: ["prepared", "writing", "accepted", "unknown", "settled"].includes(
      q.dispatch,
    ),
  };
}

export function canLinkReply(w, question, flags) {
  if (!question?.q.manualOnly || question.rpc || !question.allowText)
    return false;
  const { sourceSession: source, grantRev } = question.q;
  return (
    w.native === true &&
    w.status === "waiting" &&
    w.phase === "chat" &&
    (!w.dispatch || w.dispatch === "settled") &&
    !w.pendingChoice &&
    !flags.switching &&
    !flags.invalidConfig &&
    !w.queue?.length &&
    w.authorized !== false &&
    (grantRev == null ||
      flags.grantRev == null ||
      grantRev === flags.grantRev) &&
    !!source?.sessionId &&
    source.sessionId === (w.sessionId ?? w.activeSession?.sessionId) &&
    (!w.activeSession || source.sessionId === w.activeSession.sessionId) &&
    (!source.agent || source.agent === w.agent) &&
    (!source.accountRef ||
      source.accountRef === (w.account ?? w.activeSession?.accountRef)) &&
    (!source.turnId || source.turnId === w.turnId)
  );
}

function dispatchLine(w) {
  const id = w.pendingId ?? w.clientMessageId;
  return w.messages?.findLast((m) =>
    id == null ? m.by === "你" : m.id === id,
  );
}

export function pendingReply(w) {
  return (
    ["prepared", "writing"].includes(w.dispatch) &&
    !!(w.dispatchConfig?.replySessionId || dispatchLine(w)?.questionId)
  );
}

export function canDiscardReply(w) {
  return (
    w.status === "paused" &&
    w.dispatch === "prepared" &&
    !!w.dispatchConfig?.replySessionId &&
    !unconfirmed(w)
  );
}

export function currentConfig(w) {
  const config = w.activeSession?.effectiveConfig ?? w.effectiveConfig ?? {};
  return {
    manual: config.agent ?? w.activeSession?.agent ?? w.agent ?? "auto",
    model: config.model ?? w.model ?? "",
    permission: config.permission ?? w.permission ?? "confirm",
    effort: config.effort ?? w.effort,
    speed: config.speed ?? w.speed,
    mode: config.mode,
  };
}

// Used by pointer and keyboard dispatch, and safe to import in the host.
// A disabled action retains its identity for feedback, never for dispatch.
export function composerAction(w, draft = {}, flags = {}) {
  const current = activeQuestion(w);
  const linked = flags.replyKey !== undefined;
  const question = current?.q.manualOnly && !linked ? undefined : current;
  const running = w.status === "active" || !!question?.q.researching;
  const canStop = running || !!question?.rpc;
  const files = draft.attachments ?? [];
  const text = !!draft.text?.trim();
  const content = text || !!files.length;
  const result = (mode, disabled = false, reason, alternate) => ({
    mode,
    disabled,
    reason,
    canStop,
    alternate,
  });
  if (
    flags.stopping ||
    w.stopping ||
    w.revoked ||
    unconfirmed(w) ||
    (linked &&
      (flags.replyKey !== current?.key || !canLinkReply(w, current, flags))) ||
    pendingReply(w) ||
    question?.locked ||
    w.request?.dispatch ||
    w.question?.dispatch ||
    flags.busy
  )
    return {
      ...result("disabled", true, unconfirmed(w) ? "unknown" : "waiting"),
      canStop: false,
    };
  if (question && !question.allowText)
    return result(
      "disabled",
      true,
      question.permission ? "permission" : "options",
    );
  if (
    flags.transcribing ||
    flags.picking ||
    files.some((f) => f.status === "pending")
  )
    return result("disabled", true, "processing");
  if (
    files.some((f) => f.error || f.status === "failed") ||
    (files.length && (question?.rpc || flags.unsupported))
  )
    return result("disabled", true, "attachments");
  if (question)
    return !text && !files.length && canStop
      ? result("stop")
      : result("answer", !text);
  if (flags.invalidConfig) return result("disabled", true, "config");
  if (w.status === "draft") return result("send", !content);
  if (running) {
    if (!content || !w.native) return result("stop");
    const steer =
      !flags.switching &&
      (w.capabilities?.steer === true ||
        w.activeSession?.capabilities?.steer === true);
    const prefer = steer && flags.preferSteer;
    return result(
      prefer ? "steer" : "queue",
      false,
      undefined,
      steer ? (prefer ? "queue" : "steer") : undefined,
    );
  }
  if (
    w.native &&
    ((w.status === "waiting" && w.phase === "chat") ||
      (w.status === "paused" && w.dispatch !== "prepared"))
  )
    return result(w.queueHeld || w.queue?.length ? "queue" : "send", !content);
  return result("disabled", true);
}

// Compatibility for V3.0/3.1 including pre-preview clients.
export function composerMode(w, draft, sending, stopping) {
  if (stopping || (w.native && unconfirmed(w))) return "disabled";
  if (sending) return "stop";
  if (w.status === "draft" && !draft) return "preview";
  const { mode } = composerAction(w, draft ?? {});
  return mode === "answer" && w.phase === "reply" ? "send" : mode;
}

export function shortcut(e, preference = "enter") {
  if (
    e.key !== "Enter" ||
    e.altKey ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229
  )
    return false;
  const mod = !!(e.ctrlKey || e.metaKey);
  if (preference === "shift-enter") return e.shiftKey && !mod;
  return !e.shiftKey && (preference === "mod-enter" ? mod : !mod);
}

export function canResume(w) {
  return w.native === true && !unconfirmed(w) && w.status === "paused";
}

function answerCommand(w, data) {
  const target = activeQuestion(w);
  if (!target || target.locked || target.id == null) return;
  const { q, id, rpc, allowText, form, permission } = target;
  const binding = {
    id: w.id,
    generation: w.generation,
    questionId: id,
    revision: q.revision,
    ...(q.step != null && { step: q.step }),
  };
  const command = rpc
    ? {
        action: "answer",
        id: w.id,
        requestId: q.requestId ?? q.id ?? id,
        ...(q.revision != null && {
          ...binding,
          rev: w.rev,
          expectedRev: w.rev,
        }),
      }
    : binding;
  if (data.cancelled) return { ...command, cancelled: true };
  if (
    data.optionId != null &&
    ((!rpc && !q.options) ||
      q.options?.filter((o) => o.id === data.optionId).length === 1)
  )
    return { ...command, optionId: data.optionId };
  if (permission) return;
  if (form && data.values) return { ...command, values: data.values };
  if (!rpc && data.useAdvice) return { ...command, useAdvice: true };
  if (allowText && data.text?.trim())
    return {
      ...command,
      text: data.text,
      ...(!rpc && {
        independent: data.independent,
        attachments: data.attachments ?? [],
      }),
    };
}

const newDraft = (text = "") => ({
  draftId: crypto.randomUUID(),
  draftRev: 0,
  text,
  attachments: [],
  selection: { start: text.length, end: text.length, top: 0 },
});

// Persist the ordinary draft independently of blocking questions. The editor
// instance also outlives navigation away from this work.
export function createChatEditor(
  work,
  call,
  saves = draftQueue((data) => call("draft", data)),
) {
  const { id, projectId } = work;
  const listeners = new Set();
  const ordinary = newDraft(work.status === "draft" ? (work.goal ?? "") : "");
  const slots = new Map([["", ordinary]]);
  let slot = ordinary;
  let config = work.pendingChoice;
  let pending,
    retry,
    submittedRev,
    stopGeneration,
    saveFailed = false;
  let value = {
    paths: work.roots ?? [],
    busy: false,
    stopping: false,
    queueEdit: null,
  };
  function update(patch = {}) {
    value = {
      ...value,
      ...patch,
      text: slot.text,
      draftId: slot.draftId,
      draftRev: slot.draftRev,
      choice: {
        ...currentConfig(work),
        ...config,
        attachments: slot.attachments,
      },
      pendingChoice: config,
    };
    for (const listener of listeners) listener();
  }
  function saveDraft() {
    saves.put({
      id,
      projectId,
      text: ordinary.text,
      roots: value.paths,
      ...(!ordinary.text && ordinary.attachments.length && { keepEmpty: true }),
    });
  }
  function draft(w, text, paths = value.paths) {
    slot.draftRev++;
    slot.text = text;
    update({ paths, ...(!text && { reattach: false }) });
    if (w.status === "draft" && !pending && slot === ordinary) saveDraft();
  }
  function choose({ attachments, ...patch }) {
    if (attachments) {
      slot.attachments = attachments;
      slot.draftRev++;
    }
    if (Object.keys(patch).length) config = { ...config, ...patch };
    update(attachments?.length ? { reattach: false } : {});
  }
  function cancelChoice() {
    config = undefined;
    update();
  }
  async function stop(native, generation) {
    stopGeneration = generation;
    update({ stopping: true });
    try {
      await call(native ? "chat" : "control", {
        action: native ? "stop" : "interrupt",
        id,
        generation,
      });
    } catch (error) {
      update({ stopping: false });
      throw error;
    }
  }
  async function interrupt(w) {
    if (value.stopping || unconfirmed(w)) return;
    if (pending) {
      pending.cancelled = true;
      update({ stopping: true });
    } else if (
      !value.busy &&
      w.native &&
      w.question?.returnMode &&
      w.question.researching
    ) {
      await act(w, "reply", { cancelled: true });
    } else if (
      !value.busy &&
      (w.status === "active" ||
        w.question?.researching ||
        (w.nativeVersion >= 2 && w.request))
    )
      await stop(w.native === true, w.generation);
  }
  function removeUsed(slot, files) {
    if (!files?.length) return false;
    const keep = slot.attachments.filter(
      (file) =>
        !files.some(
          (sent) => sent === file || (sent.ref && sent.ref === file.ref),
        ),
    );
    if (keep.length === slot.attachments.length) return false;
    slot.attachments = keep;
    return true;
  }
  function consume(ticket) {
    const { slot, revision, attachments } = ticket;
    if (slot.draftRev === revision) {
      slot.text = "";
      slot.attachments = [];
      slot.draftRev++;
      slot.selection = { start: 0, end: 0, top: 0 };
    } else if (removeUsed(slot, attachments)) slot.draftRev++;
  }
  function restoreReply(w) {
    const line = dispatchLine(w);
    const removed =
      retry?.questionId === line?.questionId &&
      removeUsed(ordinary, retry?.attachments);
    const fill = !ordinary.text && line?.text;
    if (fill) {
      ordinary.text = fill;
      ordinary.selection = { start: fill.length, end: fill.length, top: 0 };
    }
    if (removed || fill) ordinary.draftRev++;
    retry = undefined;
    update({ reattach: removed || !!line?.attachments?.length });
  }
  function observe(w) {
    // Resume schedules another attempt. Only the original message's native
    // receipt can consume the retained draft, even if we missed "accepted".
    if (
      retry &&
      !unconfirmed(w) &&
      ["accepted", "settled"].includes(w.dispatch)
    ) {
      const same =
        retry.questionId != null
          ? dispatchLine(w)?.questionId === retry.questionId
          : (w.pendingId ?? w.clientMessageId) === retry.messageId;
      if (same && w.id === id) {
        consume(retry);
        retry = undefined;
      }
    }
    const question = activeQuestion(w);
    const key =
      question?.allowText && !question.q.manualOnly ? question.key : "";
    const changed = work !== w || !value.choice;
    work = w;
    if (!slots.has(key)) slots.set(key, newDraft());
    slot = slots.get(key);
    // Keep only drafts belonging to the currently open question.
    for (const [k, discarded] of slots)
      if (k && k !== key) {
        const refs = discarded.attachments.map((f) => f.ref).filter(Boolean);
        if (refs.length)
          void call("attachments", {
            action: "release",
            workId: id,
            draftId: discarded.draftId,
            refs,
          }).catch(() => {});
        slots.delete(k);
      }
    const finished =
      value.stopping &&
      !pending &&
      (w.generation > stopGeneration ||
        (w.generation === stopGeneration &&
          w.status !== "active" &&
          !w.question?.researching));
    const editGone =
      value.queueEdit && !w.queue?.some((m) => m.id === value.queueEdit.id);
    if (changed || finished || editGone || value.draftId !== slot.draftId)
      update({
        ...(finished && { stopping: false }),
        ...(editGone && { queueEdit: null }),
      });
  }
  observe(work);

  async function send(w, independent, options = {}) {
    const linked = options.replyKey !== undefined;
    const manualPrompt = w.question?.manualOnly && !w.request;
    if (
      w.id !== id ||
      (manualPrompt && submittedRev != null && w.rev === submittedRev) ||
      (linked &&
        (!Number.isSafeInteger(options.grantRev) ||
          !Number.isSafeInteger(w.rev)))
    )
      return;
    if (manualPrompt && work !== w) {
      const latest = activeQuestion(work);
      if (
        activeQuestion(w)?.key !== latest?.key ||
        (linked && !canLinkReply(work, latest, options))
      )
        return;
    }
    const { text, choice, busy, stopping } = value;
    const { attachments, ...requested } = choice;
    const action = composerAction(
      w,
      { text, attachments },
      {
        ...options,
        busy,
        stopping,
        switching: options.switching || (!!config && w.status !== "draft"),
      },
    );
    if (
      action.disabled ||
      !["send", "queue", "answer", "steer"].includes(action.mode)
    )
      return;
    const mode = options.alternate ? action.alternate : action.mode;
    if (!mode) return;
    const first = w.status === "draft";
    const question = mode === "answer" ? activeQuestion(w) : undefined;
    const ticket = {
      slot,
      revision: slot.draftRev,
      attachments,
      config,
      cancelled: false,
    };
    pending = ticket;
    update({ busy: true });
    let result;
    try {
      if (first) {
        if (saveFailed || !text) saveDraft();
        saveFailed = true;
        await saves.flush();
        saveFailed = false;
      }
      const detail = {
        draftId: ticket.slot.draftId,
        draftRev: ticket.revision,
      };
      if (question) {
        const answer = answerCommand(w, { text, independent, attachments });
        if (!answer) return;
        if (linked) ticket.questionId = question.id;
        result = await call(question.rpc ? "chat" : "reply", {
          ...answer,
          ...((linked || options.versioned) && !question.rpc && detail),
          ...(linked && { expectedRev: w.rev, grantRev: options.grantRev }),
        });
      } else {
        const requestId = crypto.randomUUID();
        ticket.messageId = requestId;
        const { manual, model, permission, ...settings } = requested;
        result = await call("chat", {
          action: mode === "steer" ? "steer" : "send",
          id,
          text,
          manual,
          permission,
          model: model || undefined,
          attachments,
          requestId,
          ...(manualPrompt && { expectedRev: w.rev }),
          ...((manualPrompt || options.versioned) && {
            ...detail,
            clientMessageId: requestId,
            generation: w.generation,
            grantRev: options.grantRev,
            requestedConfig: {
              agent: manual,
              model: model || undefined,
              permission,
              ...settings,
            },
            ...settings,
          }),
        });
      }
      const prepared = ["prepared", "writing"].includes(result?.dispatch);
      const unknown = result?.dispatch === "unknown";
      const accepted =
        result?.accepted ?? ["accepted", "settled"].includes(result?.dispatch);
      // A second click can arrive before the refreshed work reaches React.
      if (manualPrompt && (prepared || unknown || accepted))
        submittedRev = w.rev;
      if (
        prepared ||
        unknown ||
        result?.accepted === false ||
        (manualPrompt && !accepted)
      ) {
        if (prepared || (linked && !unknown)) retry = ticket;
        if (ticket.cancelled) update({ stopping: false });
        return false;
      }
      consume(ticket);
      if (value.reattach) update({ reattach: false });
      if (!question && ticket.config === config) config = undefined;
    } catch (error) {
      if (first && ticket.revision !== ordinary.draftRev) saveDraft();
      if (!first && !question && ticket.config === config) config = undefined;
      update({ stopping: false });
      throw error;
    } finally {
      pending = null;
      update({ busy: false });
    }
    if (ticket.cancelled) {
      const generation =
        result?.generation ??
        (question && !question.rpc ? w.generation + 1 : w.generation);
      if (generation != null)
        await stop(first || w.native === true, generation);
      else update({ stopping: false });
    }
    return true;
  }

  async function act(w, action, data = {}) {
    if (w.id !== id || value.busy || value.stopping) return false;
    let command,
      method = "chat";
    const question = activeQuestion(w);
    if (unconfirmed(w)) {
      if (
        !w.native ||
        w.status !== "paused" ||
        !w.uncertain ||
        action !== "abandon"
      )
        return false;
      command = { action, id };
    } else if (action === "reply" || action === "answer") {
      if (
        !question ||
        question.q.manualOnly ||
        (action === "reply") === question.rpc
      )
        return false;
      command = answerCommand(w, data);
      if (!question.rpc) method = "reply";
    } else if (!w.native || !["waiting", "active", "paused"].includes(w.status))
      return false;
    else if (action === "resume" && canResume(w))
      command = {
        action,
        id,
        ...(pendingReply(w) && {
          generation: w.generation,
          expectedRev: w.rev,
        }),
      };
    else if (action === "discardReply" && canDiscardReply(w))
      command = { action, id, generation: w.generation, expectedRev: w.rev };
    else if (
      ["review", "complete"].includes(action) &&
      !w.question?.manualOnly &&
      w.status === "waiting" &&
      w.phase === "chat" &&
      w.dispatch === "settled" &&
      !w.queue?.length
    ) {
      if (action === "complete") {
        method = "markComplete";
        command = {
          id,
          rev: w.rev,
          generation: w.generation,
          messageId: w.delivery?.messageId ?? w.messages?.at(-1)?.id,
        };
      } else command = { action, id };
    } else if (
      action === "newSession" &&
      !pendingReply(w) &&
      w.status === "paused" &&
      w.dispatch === "prepared"
    ) {
      const { manual, model, permission, effort } = value.choice;
      command = {
        action,
        id,
        manual,
        model,
        permission,
        effort,
        rev: w.rev,
        generation: w.generation,
      };
    } else if (["edit", "remove", "retry", "sendNow"].includes(action)) {
      const item = w.queue?.find((q) => q.id === data.queueId);
      if (
        !item ||
        (action === "edit" && !data.text?.trim()) ||
        (["retry", "sendNow"].includes(action) &&
          (question || item.dispatch === "unknown"))
      )
        return false;
      command = {
        action,
        id,
        queueId: item.id,
        text: action === "edit" ? data.text : item.text,
        ...(item.rev != null && { queueRev: item.rev }),
        ...(action === "sendNow" && {
          generation: w.generation,
          interrupt: w.status === "active",
        }),
      };
    }
    if (!command) return false;
    update({ busy: true });
    try {
      const result = await call(method, command);
      if (result === false || result?.accepted === false) return false;
      if (action === "discardReply") restoreReply(w);
      if (action === "newSession") cancelChoice();
      return true;
    } finally {
      update({ busy: false });
    }
  }
  return {
    reconciledRevision: work.reconciledRevision,
    snapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    selection: () => slot.selection,
    select(selection) {
      slot.selection = selection;
    },
    editQueue(queueEdit) {
      update({ queueEdit });
    },
    draft,
    choose,
    cancelChoice,
    send,
    act,
    interrupt,
    observe,
  };
}

// Only continue an explicit list at the end of a line, never rewrite pasted
// content or a selection. A blank item exits the list.
export function continueList(text, start, end) {
  if (start !== end || (end < text.length && text[end] !== "\n")) return;
  const offset = text.lastIndexOf("\n", start - 1) + 1;
  const line = text.slice(offset, start);
  const match =
    /^([ \t]*)([-*+]|(\d{1,9})[.)])([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/.exec(line);
  if (!match) return;
  const [, indent, mark, number, space, box, body] = match;
  if (!body.trim()) return { start: offset, text: "" };
  const marker = number ? String(Number(number) + 1) + mark.at(-1) : mark;
  return { start, text: "\n" + indent + marker + space + (box ? "[ ] " : "") };
}
