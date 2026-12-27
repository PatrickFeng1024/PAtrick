// Keep at most four work-bound connections. An idle eviction may only
// resume that work's original session; never transplant a process.
export function sessionPool(open, limit = 4) {
  const byId = new Map();
  function discard(id) {
    const entry = byId.get(id);
    if (!entry) return;
    byId.delete(id);
    entry.session?.close();
  }
  async function take(work, signal) {
    const { id, agent, sessionId, model, account, permission, copy } = work;
    const binding = JSON.stringify([
      agent,
      model,
      account,
      permission,
      copy.cwd,
      copy.cwdId,
    ]);
    let previous = byId.get(id);
    if (previous?.busy) throw Error("上一轮尚未结束");
    if (
      previous &&
      (previous.binding !== binding ||
        previous.session?.sessionId !== sessionId)
    ) {
      discard(id);
      previous = null;
    }
    if (!previous && byId.size >= limit) {
      const idle = [...byId].find(
        ([, e]) =>
          !e.busy && e.session?.sessionId && e.session.canResume !== false,
      );
      if (!idle) throw Error("四个会话都在使用，请在其他工作结束后再试");
      discard(idle[0]);
    }
    const e = previous ?? { binding };
    byId.delete(id);
    byId.set(id, e);
    e.busy = true;
    try {
      if (!e.session)
        e.session = await open(agent, {
          cwd: copy.cwd,
          model,
          account,
          readOnly: permission === "readOnly",
          sessionId,
          signal,
        });
      if (
        !e.session?.sessionId ||
        (sessionId && e.session.sessionId !== sessionId)
      )
        throw Error("无法核对会话身份，请保留原对话重新连接");
      if (byId.get(id) !== e) {
        e.session.close();
        throw Error("连接已过期");
      }
      signal.throwIfAborted();
      return e.session;
    } catch (err) {
      if (byId.get(id) === e) discard(id);
      throw err;
    }
  }
  function release(id, session) {
    const slot = byId.get(id);
    if (slot && slot.session === session) slot.busy = false;
  }
  return {
    take,
    release,
    discard,
    close() {
      for (const id of byId.keys()) discard(id);
    },
  };
}
