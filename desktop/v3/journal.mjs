import { Worker } from "node:worker_threads";
import { randomUUID, createHash } from "node:crypto";
export const hash = (s) => createHash("sha256").update(s).digest("hex");
export async function openJournal(dir, onPreview) {
  const w = new Worker(new URL("./writer.mjs", import.meta.url), {
    workerData: dir,
    // Verification is a streaming pass. Keep its short-lived batches out of
    // a large retained nursery without capping the size of the journal.
    resourceLimits: { maxYoungGenerationSizeMb: 8 },
  });
  const pending = new Map();
  function call(type, data) {
    return new Promise((resolve, reject) => {
      let id = randomUUID();
      pending.set(id, { resolve, reject });
      w.postMessage({ id, type, data });
    });
  }
  // Batches remain private until the final verification result arrives.
  const records = new Map();
  // Memoize only the fixed record families. Do not grow with user-supplied keys.
  const groups = new Map();
  const cacheable = new Set(["work:", "project:", "item:", "learning:"]);
  const freeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const v of Object.values(value)) freeze(v);
    }
    return value;
  };
  const remember = (row) => {
    const group = row.key.slice(0, row.key.indexOf(":") + 1);
    if (cacheable.has(group)) {
      freeze(row.value);
      groups.delete(group);
    }
    records.set(row.key, row);
  };
  w.on("message", ({ id, error, value, preview, receipt, batch }) => {
    if (batch) {
      for (const r of batch) remember(r);
      return;
    }
    if (preview) {
      // Do not pass host exceptions or private data back through the channel.
      void Promise.resolve()
        .then(() => onPreview(preview))
        .then(
          () => receipt.postMessage(true),
          () => receipt.postMessage(false),
        )
        .finally(() => receipt.close());
      return;
    }
    const p = pending.get(id);
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(value);
  });
  w.on("error", (err) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  });
  let state;
  try {
    state = await call("load", { preview: !!onPreview });
  } catch (e) {
    await w.terminate();
    throw e;
  }
  let q = Promise.resolve();
  const db = {
    records,
    error: state.error,
    cleaned: state.cleaned,
    seq: state.seq,
    get: (key) => records.get(key)?.value,
    all(prefix) {
      if (groups.has(prefix)) return groups.get(prefix).slice();
      const values = Array.from(records.values())
        .filter((r) => r.key.startsWith(prefix))
        .sort((a, b) => b.seq - a.seq)
        .map((r) => r.value);
      if (cacheable.has(prefix)) groups.set(prefix, values.slice());
      return values;
    },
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
          remember(row);
        }
        return row.value;
      });
      q = job.catch(() => {});
      return job;
    },
    v34(op, payload = {}) {
      const job = q.then(async () => {
        if (db.error) throw Error(db.error);
        const res = await call("v34", { op, payload });
        if (res?.row) {
          db.seq = res.row.seq;
          remember(res.row);
        }
        return res;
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
