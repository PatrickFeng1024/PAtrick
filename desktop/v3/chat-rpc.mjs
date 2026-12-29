import { createFramer, FRAME_LIMIT } from "./jsonl-framer.mjs";

const disconnected = () => Error("智能体连接已关闭");
const malformed = () => Error("智能体协议流不完整");
const overflow = () =>
  Object.assign(Error("智能体写入队列已满"), {
    code: "QUEUE_FULL",
    sent: false,
  });

// One exclusive child per connection. Reading never waits for the writer.
export function createRPC(
  child,
  {
    onEvent,
    onRequest,
    onClose,
    queueBytes = FRAME_LIMIT,
    closeTimeout = 500,
  } = {},
) {
  const { stdin, stdout, stderr } = child;
  const pending = new Map(),
    serving = new Map(),
    queue = new Set();
  let seq = 0,
    bytes = 0,
    blocked = false,
    closing = false,
    ending = false,
    closed = false,
    deadline;
  let resolveDone;
  const done = new Promise((r) => {
    resolveDone = r;
  });
  function reportClose(error) {
    const callback = onClose;
    onClose = undefined;
    callback?.(error);
  }
  function finish(reason) {
    if (closed) return;
    closing = closed = true;
    clearTimeout(deadline);
    const error = reason instanceof Error ? reason : disconnected();
    for (const entry of pending.values()) entry.reject(error);
    for (const ctrl of serving.values()) ctrl.abort(error);
    serving.clear();
    queue.clear();
    stdin.off("drain", drain);
    stdout.off("data", receive).off("end", end);
    child.off("close", finish).off("error", finish);
    stdin.off("error", finish);
    stdout.off("error", finish);
    stderr?.off("error", finish);
    // Half-closed pipes can race SIGTERM. Keep their I/O errors local until close.
    for (const pipe of [stdin, stdout, stderr]) {
      if (!pipe || pipe.destroyed) continue;
      if (child.exitCode == null && child.signalCode == null) {
        const ignore = () => {};
        pipe.on("error", ignore).once("close", () => pipe.off("error", ignore));
      }
      pipe.destroy();
    }
    if (child.exitCode == null && child.signalCode == null && child.kill) {
      const reap = () => {
        if (child.exitCode == null && child.signalCode == null)
          child.kill("SIGKILL");
      };
      const timer = setTimeout(reap, 1500);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
      child.kill("SIGTERM");
    }
    resolveDone();
    reportClose(error);
  }
  function drain() {
    blocked = false;
    pump();
  }
  function pump() {
    while (!closed && !blocked && queue.size) {
      const slot = queue.values().next().value;
      queue.delete(slot);
      try {
        if (
          !stdin.write(slot.data, (error) => {
            bytes -= slot.data.length;
            if (error) finish(error);
          })
        ) {
          blocked = true;
          stdin.once("drain", drain);
        }
      } catch (err) {
        finish(err);
        return;
      }
    }
    if (closing && !closed && !blocked && !ending && !queue.size) {
      ending = true;
      stdin.end(() => {
        if (child.exitCode != null || !child.pid) finish();
      });
    }
  }
  function write(packet, entry) {
    if (closed || !stdin.writable) throw disconnected();
    const data = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n",
    );
    if (bytes + data.length > queueBytes) throw overflow();
    const slot = { data };
    if (entry) entry.slot = slot;
    bytes += data.length;
    queue.add(slot);
    pump();
  }
  function read(packet) {
    if (closing) return;
    if (!packet || Array.isArray(packet) || typeof packet !== "object")
      throw malformed();
    const { method, params, id } = packet;
    if (id != null && typeof id !== "string" && !Number.isSafeInteger(id))
      throw malformed();
    if (typeof method === "string") {
      if (id == null) {
        onEvent?.(method, params);
        return;
      }
      if (serving.has(id) || serving.size >= 1024) throw malformed();
      const ctrl = new AbortController();
      serving.set(id, ctrl);
      const reply = (payload) => {
        if (!serving.delete(id) || closing) return;
        write({ id, ...payload });
      };
      Promise.resolve()
        .then(() => {
          ctrl.signal.throwIfAborted();
          if (!onRequest) throw Error("unsupported");
          return onRequest(method, params, id, ctrl.signal);
        })
        .then(
          (result) => reply({ result: result ?? null }),
          () =>
            reply({
              error: {
                code: -32601,
                message: "Request declined or not supported",
              },
            }),
        )
        .catch(finish);
      return;
    }
    const task = pending.get(id);
    if (!task) return;
    if (packet.error)
      task.reject(
        Object.assign(
          Error(
            String(packet.error.message || "智能体请求未完成").slice(0, 512),
          ),
          { code: packet.error.code, data: packet.error.data },
        ),
      );
    else if (Object.hasOwn(packet, "result")) task.resolve(packet.result);
    else task.reject(Error("智能体回执无效"));
  }
  const framer = createFramer((line) => read(JSON.parse(line)));
  function receive(chunk) {
    try {
      if (!closing) framer.push(chunk);
    } catch {
      finish(malformed());
    }
  }
  function end() {
    try {
      framer.end();
    } catch {
      return finish(malformed());
    }
    finish();
  }
  stdin.on("error", finish);
  stdout.on("data", receive).on("error", finish).once("end", end);
  stderr?.on("error", finish).resume();
  child.once("error", finish).once("close", finish);
  return {
    notify(method, params) {
      if (closing) throw disconnected();
      write({ method, params });
    },
    request(method, params, { signal, timeout = 60000 } = {}) {
      return new Promise((resolve, reject) => {
        if (closing) throw disconnected();
        signal?.throwIfAborted();
        const id = ++seq;
        let timer;
        const settle = (fn) => (v) => {
          if (!pending.delete(id)) return;
          if (queue.delete(entry.slot)) bytes -= entry.slot.data.length;
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          fn(v);
        };
        const entry = { resolve: settle(resolve), reject: settle(reject) };
        const cancel = () => entry.reject(signal.reason ?? Error("已取消"));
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
          write({ id, method, params }, entry);
        } catch (err) {
          entry.reject(err);
        }
      });
    },
    close() {
      if (closing) return done;
      closing = true;
      deadline = setTimeout(finish, closeTimeout);
      reportClose(disconnected());
      for (const entry of pending.values()) entry.reject(disconnected());
      try {
        // Queue every cancellation before half-closing stdin.
        ending = true;
        for (const [id, ctrl] of serving) {
          ctrl.abort();
          write({ id, error: { code: -32800, message: "Cancelled" } });
        }
        serving.clear();
        ending = false;
        pump();
      } catch (err) {
        finish(err);
      }
      return done;
    },
  };
}
