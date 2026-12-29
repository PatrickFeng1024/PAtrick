// A session owns its cancellation scope. The provider retains its turn IDs,
// transport IDs and the original callbacks for reverse RPCs.
const features = [
  "resume",
  "model",
  "effort",
  "attachments",
  "directories",
  "permission",
  "backgroundIsolation",
  "steer",
];
export function capabilitySnapshot(raw = {}) {
  return Object.freeze(
    Object.fromEntries(features.map((k) => [k, raw?.[k] === true])),
  );
}
export function createACPRuntime(openSession, probe) {
  const sessions = new WeakSet();
  const requireLive = (s) => {
    if (!sessions.has(s)) throw Error("智能体连接已关闭");
    return s;
  };
  return {
    async probe(options) {
      return capabilitySnapshot(await probe?.(options));
    },
    async open(options) {
      options.signal?.throwIfAborted();
      const peer = await openSession(options);
      if (!peer?.sessionId || !peer.send || options.signal?.aborted) {
        await peer?.close?.();
        options.signal?.throwIfAborted();
        throw Error("无法核对会话身份");
      }
      let active = null,
        closing;
      const capabilities = capabilitySnapshot({
        ...peer.capabilities,
        resume: peer.canResume ?? peer.capabilities?.resume,
        steer:
          typeof peer.steer === "function" &&
          peer.capabilities?.steer !== false,
      });
      const session = {
        ...peer,
        capabilities,
        canResume: capabilities.resume,
        async send(input) {
          requireLive(session);
          if (active) throw Error("上一轮尚未结束");
          const ctrl = new AbortController();
          active = ctrl;
          try {
            const signal = input.signal
              ? AbortSignal.any([input.signal, ctrl.signal])
              : ctrl.signal;
            signal.throwIfAborted();
            return await peer.send({ ...input, signal });
          } finally {
            active = null;
          }
        },
        async answer(...args) {
          requireLive(session);
          if (!peer.answer) throw Error("当前会话未提供独立答复入口");
          return peer.answer(...args);
        },
        cancel() {
          active?.abort();
        },
        close() {
          if (sessions.delete(session)) {
            session.cancel();
            closing = Promise.resolve().then(() => peer.close?.());
          }
          return closing;
        },
      };
      if (!capabilities.steer) delete session.steer;
      else
        session.steer = (...args) =>
          requireLive(session) && peer.steer(...args);
      sessions.add(session);
      return session;
    },
    async send(s, input) {
      return requireLive(s).send(input);
    },
    async answer(s, ...args) {
      return requireLive(s).answer(...args);
    },
    cancel(s) {
      requireLive(s).cancel();
    },
    close(s) {
      if (sessions.has(s)) return s.close();
    },
  };
}
