// One stdio peer per session. Only the adapter interprets provider events.
import { StringDecoder } from "node:string_decoder";

export function createRPC(child, { onEvent, onRequest, onClose } = {}) {
  const pending = new Map(),
    serving = new Set(),
    decoder = new StringDecoder("utf8");
  let state = "",
    seq = 0,
    closed = false;
  const disconnected = () => new Error("智能体连接已关闭");
  const finish = (reason) => {
    if (closed) return;
    closed = true;
    const error = reason instanceof Error ? reason : disconnected();
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    child.stdin.destroy();
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
      const reaper = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null)
          child.kill("SIGKILL");
      }, 1500);
      reaper.unref();
      child.once("exit", () => clearTimeout(reaper));
    }
    onClose?.(error);
  };
  const write = (packet) => {
    if (closed || !child.stdin.writable) throw disconnected();
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n",
      (error) => {
        if (error) finish(error);
      },
    );
  };
  const read = (packet) => {
    if (!packet || Array.isArray(packet) || typeof packet !== "object")
      throw new Error("智能体返回无效事件");
    const { method, params, id } = packet;
    if (typeof method === "string") {
      if (id == null) {
        onEvent?.(method, params);
        return;
      }
      if (serving.has(id)) throw new Error("智能体重复发出了同一请求");
      serving.add(id);
      Promise.resolve()
        .then(() => {
          if (!onRequest) throw Error("unsupported");
          return onRequest(method, params, id);
        })
        .then(
          (result) => {
            if (!closed) write({ id, result: result ?? null });
          },
          () => {
            if (!closed)
              write({
                id,
                error: {
                  code: -32601,
                  message: "Request declined or not supported",
                },
              });
          },
        )
        .catch(finish)
        .finally(() => serving.delete(id));
      return;
    }
    const task = pending.get(id);
    if (!task) return;
    if (packet.error)
      task.reject(
        Object.assign(
          new Error(
            String(packet.error.message || "智能体请求未完成").slice(0, 512),
          ),
          { code: packet.error.code, data: packet.error.data },
        ),
      );
    else if (Object.hasOwn(packet, "result")) task.resolve(packet.result);
    else task.reject(Error("智能体回执无效"));
  };
  child.stdout.on("data", (chunk) => {
    if (closed) return;
    try {
      state += decoder.write(chunk);
      let offset = 0;
      while (!closed) {
        const end = state.indexOf("\n", offset);
        if (end < 0) break;
        if (end - offset > 16 * 1024 * 1024) throw Error("智能体单帧过大");
        const line = state.slice(offset, end);
        offset = end + 1;
        if (line.trim()) read(JSON.parse(line));
      }
      state = state.slice(offset);
      if (state.length > 16 * 1024 * 1024) throw Error("智能体单帧过大");
    } catch {
      finish(Error("智能体协议流不完整"));
    }
  });
  child.stdin.on("error", finish);
  child.stdout.on("error", finish).once("end", () => finish(disconnected()));
  child.stderr?.resume();
  child.once("error", finish).once("close", () => finish(disconnected()));
  return {
    notify(method, params) {
      write({ method, params });
    },
    request(method, params, { signal, timeout = 60000 } = {}) {
      return new Promise((resolve, reject) => {
        if (closed) throw disconnected();
        signal?.throwIfAborted();
        const id = ++seq;
        let timer;
        const settle = (fn) => (v) => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          fn(v);
        };
        const entry = { resolve: settle(resolve), reject: settle(reject) };
        const cancel = () => entry.reject(signal.reason ?? new Error("已取消"));
        pending.set(id, entry);
        if (timeout > 0)
          timer = setTimeout(
            () =>
              entry.reject(
                Object.assign(Error("智能体响应超时"), { code: "ETIMEDOUT" }),
              ),
            timeout,
          );
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          write({ id, method, params });
        } catch (e) {
          entry.reject(e);
        }
      });
    },
    close: () => finish(disconnected()),
  };
}
