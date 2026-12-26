import { Worker } from "node:worker_threads";
import { randomUUID, createHash } from "node:crypto";
export const hash = (s) => createHash("sha256").update(s).digest("hex");
export async function openJournal(dir, onPreview) {
  const w = new Worker(new URL("./writer.mjs", import.meta.url), {
    workerData: dir,
  });
  const pending = new Map();
  function call(type, data) {
    return new Promise((resolve, reject) => {
      let id = randomUUID();
      pending.set(id, { resolve, reject });
      w.postMessage({ id, type, data });
    });
  }
  w.on("message", ({ id, error, value, preview }) => {
    if (preview) return onPreview?.(preview);
    const p = pending.get(id);
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(value);
  });
  w.on("error", (err) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  });
  const records = new Map();
  let state;
  try {
    state = await call("load");
  } catch (e) {
    await w.terminate();
    throw e;
  }
  for (const r of state.rows) records.set(r.key, r);
  let q = Promise.resolve();
  const db = {
    records,
    error: state.error,
    seq: state.seq,
    get: (key) => records.get(key)?.value,
    all: (prefix) =>
      Array.from(records.values())
        .filter((r) => r.key.startsWith(prefix))
        .sort((a, b) => b.seq - a.seq)
        .map((r) => r.value),
    save(key, value, expected = 0, op = randomUUID(), kind = "save") {
      const job = q.then(async () => {
        if (db.error) throw Error(db.error);
        const { row, repeat } = await call("put", {
          key,
          value,
          expected,
          op,
          kind,
        });
        if (!repeat) {
          db.seq = row.seq;
          records.set(key, row);
        }
        return row.value;
      });
      q = job.catch(() => {});
      return job;
    },
    async close() {
      await q;
      await call("close");
      await w.terminate();
    },
  };
  return db;
}
