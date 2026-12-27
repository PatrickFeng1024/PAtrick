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

export function composerMode(w, draft, sending, stopping) {
  if (stopping || (w.native === true && unconfirmed(w))) return "disabled";
  if (sending) return "stop";
  // Legacy clients omit the second argument until their preview is ready.
  // The desktop editor supplies the current draft on every render.
  if (w.status === "draft") return draft ? "send" : "preview";
  const hasDraft = !!(draft?.text?.trim() || draft?.attachments?.length);
  if (w.status === "active")
    return w.native === true && hasDraft ? "queue" : "stop";
  if (w.status === "waiting" && w.phase === "reply" && w.question)
    return w.question.researching && !hasDraft ? "stop" : "send";
  if (w.native !== true) return "disabled";
  if (w.status === "paused") {
    if (w.dispatch === "prepared") return "disabled";
    return w.queueHeld || w.queue?.length ? "queue" : "send";
  }
  if (w.status !== "waiting") return "disabled";
  if (w.phase === "chat") return w.queue?.length ? "queue" : "send";
  if (
    w.phase === "request" &&
    w.request?.kind === "question" &&
    w.request.allowText === true &&
    !draft?.attachments?.length
  )
    return "answer";
  return "disabled";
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

function replyTarget(w) {
  return {
    id: w.id,
    generation: w.generation,
    questionId: w.question.id,
    revision: w.question.revision,
  };
}

function requestAnswer(w, answer) {
  const request = w.request;
  if (w.phase !== "request" || w.status !== "waiting" || request?.id == null)
    return;
  const target = { action: "answer", id: w.id, requestId: request.id };
  if (answer.cancelled === true) return { ...target, cancelled: true };
  if (
    answer.optionId != null &&
    request.options?.some((option) => option.id === answer.optionId)
  )
    return { ...target, optionId: answer.optionId };
  if (
    request.kind === "question" &&
    request.allowText === true &&
    answer.text?.trim()
  )
    return { ...target, text: answer.text };
}

// One editor per work, retained while the user visits other tabs. The same
// operation latch protects the keyboard, pointer and re-mounted components.
export function createChatEditor(
  work,
  call,
  saves = draftQueue((data) => call("draft", data)),
) {
  const { id, projectId } = work;
  const listeners = new Set();
  let value = {
    text: work.status === "draft" ? (work.goal ?? "") : "",
    paths: work.roots ?? [],
    choice: { manual: "auto", permission: "confirm", attachments: [] },
    busy: false,
    stopping: false,
  };
  let revision = 0,
    pending,
    stopGeneration,
    saveFailed = false;
  function update(patch) {
    value = { ...value, ...patch };
    for (const listener of listeners) listener();
  }
  function saveDraft() {
    saves.put({
      id,
      projectId,
      text: value.text,
      roots: value.paths,
      ...(!value.text && value.choice.attachments.length
        ? { keepEmpty: true }
        : {}),
    });
  }
  function draft(w, text, paths = value.paths) {
    revision++;
    update({ text, paths });
    // A later keystroke belongs to the follow-up once the initial send starts.
    if (w.status === "draft" && !pending) saveDraft();
  }
  function choose(patch) {
    update({ choice: { ...value.choice, ...patch } });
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
      // A successful interrupt request is not a terminal event.
    } catch (error) {
      update({ stopping: false });
      throw error;
    }
  }
  async function interrupt(w) {
    if (value.stopping) return;
    if (pending) {
      pending.cancelled = true;
      update({ stopping: true });
    } else if (
      w.status === "active" ||
      (w.status === "waiting" && w.phase === "reply" && w.question?.researching)
    ) {
      await stop(w.native === true, w.generation);
    }
  }
  function observe(w) {
    if (
      value.stopping &&
      !pending &&
      (w.generation > stopGeneration ||
        (w.generation === stopGeneration &&
          w.status !== "active" &&
          !w.question?.researching))
    )
      update({ stopping: false });
  }

  async function send(w, independent) {
    if (value.busy || value.stopping) return;
    const { text, choice } = value;
    const { attachments } = choice;
    const mode = composerMode(w, { text, attachments });
    if (!["send", "queue", "answer"].includes(mode)) return;
    const first = w.status === "draft";
    const decision =
      w.status === "waiting" && w.phase === "reply" && w.question;
    if (!text.trim() && (!attachments.length || decision || mode === "answer"))
      return;
    const ticket = { revision, cancelled: false };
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
      if (decision) {
        result = await call("reply", {
          ...replyTarget(w),
          text,
          independent,
          attachments,
        });
      } else if (mode === "answer") {
        const answer = requestAnswer(w, { text });
        if (!answer) return;
        result = await call("chat", answer);
      } else {
        result = await call("chat", {
          action: "send",
          id,
          text,
          manual: first ? choice.manual : w.agent,
          permission: first ? choice.permission : w.permission,
          model: (first ? choice.model : w.model) || undefined,
          attachments,
          requestId: crypto.randomUUID(),
        });
      }
      if (ticket.revision === revision) update({ text: "" });
      if (value.choice.attachments === attachments) choose({ attachments: [] });
    } catch (error) {
      if (first && revision !== ticket.revision) saveDraft();
      update({ stopping: false });
      throw error;
    } finally {
      pending = null;
      update({ busy: false });
    }
    if (ticket.cancelled) {
      const native = first || w.native === true;
      const generation =
        result?.generation ?? (decision ? w.generation + 1 : w.generation);
      if (generation != null) await stop(native, generation);
      else update({ stopping: false });
    }
  }

  async function act(w, action, data = {}) {
    if (value.busy || value.stopping) return false;
    let command;
    if (unconfirmed(w)) {
      if (
        w.native !== true ||
        w.status !== "paused" ||
        !w.uncertain ||
        action !== "abandon"
      )
        return false;
      command = { action, id };
    } else if (action === "reply") {
      if (w.status !== "waiting" || w.phase !== "reply" || !w.question)
        return false;
      command = { ...replyTarget(w), ...data };
    } else if (
      w.native !== true ||
      !["waiting", "active", "paused"].includes(w.status)
    )
      return false;
    else if (action === "answer") command = requestAnswer(w, data);
    else if (action === "resume" && canResume(w)) command = { action, id };
    else if (
      action === "review" &&
      w.status === "waiting" &&
      w.phase === "chat" &&
      w.dispatch === "settled" &&
      !w.queue?.length
    )
      command = { action, id };
    else if (action === "edit" || action === "remove") {
      const item = w.queue?.find((q) => q.id === data.queueId);
      if (!item || (action === "edit" && !data.text?.trim())) return false;
      command = {
        action,
        id,
        queueId: item.id,
        text: action === "edit" ? data.text : item.text,
      };
    }
    if (!command) return false;
    update({ busy: true });
    try {
      await call(action === "reply" ? "reply" : "chat", command);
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
    draft,
    choose,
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
