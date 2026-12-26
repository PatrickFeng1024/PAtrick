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

export function composerMode(w, preview, sending, stopping) {
  if (stopping) return "disabled";
  if (
    sending ||
    w.status === "active" ||
    (w.status === "waiting" && w.question?.researching)
  )
    return "stop";
  if (w.status === "draft") return preview ? "send" : "preview";
  if (w.status === "waiting" && w.phase === "reply" && w.question)
    return "send";
  return "disabled";
}

export function shortcut(e) {
  return (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.repeat &&
    !e.isComposing &&
    e.keyCode !== 229
  );
}
