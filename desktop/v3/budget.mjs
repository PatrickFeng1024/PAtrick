// One host instance per desktop journal. Logical bytes, not free disk blocks.
// This module never creates, removes, renames or opens a file for writing.
import { createHash } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";

const MB = 1024 ** 2;
const database = /^events\.db(?:-journal|-wal|-shm)?$/;
const generated = /^(?:attempt|isolated|study)-[a-zA-Z0-9]{6}$/;
const folders = new Set([
  "objects",
  "workspace",
  "twin-private",
  "learning-previews",
]);
const managed = (name) => folders.has(name) || generated.test(name);
const error = (code, message) => Object.assign(new Error(message), { code });
const unavailable = () =>
  error("CAPACITY_UNKNOWN", "无法核对本机资料占用，请检查目录后重新统计");
function bytes(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new RangeError("无效的资料字节数");
  return n;
}
function limit(mb) {
  if (!Number.isFinite(mb) || mb <= 0) throw unavailable();
  return bytes(Math.floor(mb * MB));
}
async function stat(path) {
  try {
    return await lstat(path);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
}

// Ignore Electron's locks, caches, session data and unrelated folders before
// statting them. Never use project paths or renderer-provided file names here.
async function measure(path, root = false) {
  const before = await lstat(path);
  if (!before.isDirectory()) throw unavailable();
  let total = 0;
  const children = [];
  async function drain() {
    const names = children.splice(0);
    const sizes = await Promise.all(
      names.map(async (name) => {
        const child = join(path, name),
          s = await stat(child);
        if (!s) return 0;
        if (root && (database.test(name) ? !s.isFile() : !s.isDirectory()))
          throw unavailable();
        if (s.isDirectory()) return null;
        if (s.isFile()) return bytes(s.size);
        // Never follow a link. A managed entry we cannot measure fails closed.
        throw unavailable();
      }),
    );

    for (let i = 0; i < names.length; i++) {
      const child = join(path, names[i]);
      const size = sizes[i] ?? (await measure(child));
      total = bytes(total + size);
    }
  }
  for await (const entry of await opendir(path)) {
    if (root && !database.test(entry.name) && !managed(entry.name)) continue;
    children.push(entry.name);
    if (children.length === 32) {
      await drain();
      await yieldTurn();
    }
  }
  if (children.length) await drain();
  const after = await lstat(path);
  if (
    !after.isDirectory() ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  )
    throw unavailable();
  return total;
}

// Start only a read-only walk during journal verification. Its result is
// eligible for the first refresh only, before any host-controlled writes.
export async function scanBudget(dir) {
  try {
    const before = await lstat(dir);
    if (!before.isDirectory()) return null;
    const root = await realpath(dir);
    return {
      root,
      identity: before.dev + ":" + before.ino,
      size: await measure(root, true),
    };
  } catch {
    return null;
  }
}

// Growth is admitted only at the start of a new operation. Completion records,
// safety controls and settings changes are charged but cannot be vetoed here.
function guardedSave(key, value, old) {
  if (key.startsWith("work:"))
    return value.status === "draft" && (!old || old.status === "draft");
  if (key.startsWith("project:")) return !old;
  if (!key.startsWith("learning:")) return false;
  if (
    ["revoked", "paused", "cancelled", "failed"].includes(value.status) ||
    value.type === "receipt"
  )
    return false;
  return !old || value.status === "queued" || value.pages > old.pages;
}

export function createBudget({
  dir,
  capacity,
  changed,
  readOnly = () => false,
  initialScan,
}) {
  if (!isAbsolute(dir)) throw new TypeError("需要绝对资料目录");
  const base = resolve(dir);
  const ceiling = () =>
    limit(typeof capacity === "function" ? capacity() : capacity);
  let root,
    identity,
    used = null,
    reserved = 0,
    active = 0,
    epoch = 0,
    scanning,
    failed = false;
  let journal = Promise.resolve();
  function status() {
    let max = null;
    try {
      max = ceiling();
    } catch {
      /* Settings recovery must still work. */
    }
    const known = used !== null && !failed && max !== null;
    return {
      usedBytes: known ? used : null,
      limitBytes: max,
      reservedBytes: reserved,
      remainingBytes: known ? Math.max(0, max - used - reserved) : 0,
      overLimit: known && used > max,
      state:
        failed || max === null
          ? "unknown"
          : scanning
            ? "scanning"
            : !known
              ? "pending"
              : used > max
                ? "over"
                : "ready",
    };
  }
  async function verifyRoot() {
    const s = await lstat(base);
    if (!s.isDirectory()) throw unavailable();
    const id = s.dev + ":" + s.ino;
    if (identity && identity !== id) throw unavailable();
    root ??= await realpath(base);
    identity = id;
  }
  // Do not publish a baseline taken across any controlled mutation. Controls
  // bypass a cold scan and invalidate it rather than waiting behind 100k files.
  function refresh() {
    if (scanning) return scanning;
    if (active)
      return Promise.reject(
        error("CAPACITY_BUSY", "正在写入资料，请稍后重新统计"),
      );
    const start = epoch;
    scanning = (async () => {
      await verifyRoot();
      const initial = await initialScan;
      initialScan = undefined;
      const size =
        initial?.root === root && initial.identity === identity
          ? initial.size
          : await measure(root, true);
      await verifyRoot();
      if (epoch !== start || active)
        throw error("CAPACITY_BUSY", "统计期间资料有变化，请重新统计");
      used = size;
      failed = false;
    })()
      .catch((e) => {
        if (e.code === "CAPACITY_BUSY") throw e;
        failed = true;
        throw unavailable();
      })
      .finally(() => {
        scanning = undefined;
        changed?.();
      });
    return scanning;
  }
  async function ready() {
    if (readOnly()) throw error("READ_ONLY", "资料当前只读");
    if (scanning || used === null || failed) {
      try {
        await refresh();
      } catch (e) {
        // Preferences and safety controls can finish during a cold scan.
        // Discard that scan and measure again exactly once before admission.
        if (e.code !== "CAPACITY_BUSY" || active || readOnly()) throw e;
        await refresh();
      }
    }
    try {
      await verifyRoot();
    } catch {
      failed = true;
      throw unavailable();
    }
  }
  function admit(request, partial = false) {
    // No await between checking outstanding reservations and taking this one.
    if (scanning || failed || used === null) throw unavailable();
    const free = Math.max(0, ceiling() - used - reserved);
    if (free === 0 || (!partial && request > free))
      throw error(
        "CAPACITY",
        "本机资料已达到或将超过最大占用空间，请在设置中调高容量后重试",
      );
    return partial ? Math.min(free, request) : request;
  }
  function begin(amount) {
    active++;
    epoch++;
    reserved += amount;
    return (delta) => {
      active--;
      epoch++;
      reserved -= amount;
      if (delta === null) failed = true;
      else if (used !== null) {
        const next = used + delta;
        if (!Number.isSafeInteger(next) || next < 0) failed = true;
        else used = next;
      }
    };
  }
  // Only accept host-derived paths. Resolve each ancestor without following
  // links, including where /tmp itself is an alias for /private/tmp on macOS.
  async function fileSize(path) {
    if (!isAbsolute(path)) throw unavailable();
    let rel = relative(root, path);
    if (rel.startsWith(".." + sep) || isAbsolute(rel))
      rel = relative(base, path);
    const parts = rel.split(sep);
    if (!(parts.length === 1 ? database.test(parts[0]) : folders.has(parts[0])))
      throw unavailable();
    let current = root;
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      const s = await stat(current);
      if (!s) return 0;
      if (!s.isDirectory()) throw unavailable();
    }
    const s = await stat(join(root, rel));
    if (s && !s.isFile()) throw unavailable();
    return s ? bytes(s.size) : 0;
  }
  const sum = async (paths) =>
    (await Promise.all(paths.map(fileSize))).reduce((a, b) => bytes(a + b), 0);

  const pendingPaths = new Set();
  // Wrap the actual writer, including its cleanup. Charge bytes left behind
  // even on error. A failed post-commit stat must never turn success into a
  // retry of an already-committed operation.
  async function files(paths, maximum, write, { essential = false } = {}) {
    bytes(maximum);
    if (readOnly()) throw error("READ_ONLY", "资料当前只读");
    if (!essential) await ready();
    const targets = [...new Set(paths)];
    if (!targets.length) throw new TypeError("缺少写入目标");
    let before;
    try {
      if (essential) await verifyRoot();
      before = await sum(targets);
    } catch {
      failed = true;
      throw unavailable();
    }
    const amount = essential ? maximum : admit(maximum);
    if (targets.some((path) => pendingPaths.has(path)))
      throw error("CAPACITY_BUSY", "资料正在写入，请稍后重试");
    for (const path of targets) pendingPaths.add(path);
    const finish = begin(amount);
    try {
      return await write();
    } finally {
      let delta = null;
      try {
        if (before !== undefined) delta = (await sum(targets)) - before;
      } catch {
        /* remeasure on next admission */
      }
      for (const path of targets) pendingPaths.delete(path);
      finish(delta);
    }
  }
  // Keep the host-side probes in journal order. Only the touched object and
  // events.db are statted. CAS, idempotency and transactions stay in writer.mjs.
  function save(original, lookup, args) {
    const [key, value, , op, kind] = args;
    const run = async () => {
      const guarded = guardedSave(key, value, lookup(key));
      const text = JSON.stringify(value);
      const id = createHash("sha256").update(text).digest("hex");
      const blob = join(base, "objects", id);
      // SQLite allocates whole pages including indexes. Reserve headroom and
      // settle against the actual DB size, not an estimate of historical rows.
      const slack =
        64 * 1024 + 2 * Buffer.byteLength(JSON.stringify([key, op, kind]));
      let cost = Buffer.byteLength(text) + slack;
      if (guarded) {
        await ready();
        if (await fileSize(blob)) cost = slack;
      }
      return files(
        [
          blob,
          ...["", "-journal", "-wal", "-shm"].map((suffix) =>
            join(base, "events.db" + suffix),
          ),
        ],
        cost,
        () => original(...args),
        { essential: !guarded },
      );
    };
    const result = journal.then(run);
    journal = result.catch(() => {});
    return result;
  }
  // delivery.prepare already enforces limits.maxBytes in its one source walk.
  // Reserve at most that cap, then return unused space without a second walk.
  async function prepare(input, copy, maxBytes) {
    bytes(maxBytes);
    await ready();
    if ((await realpath(input.dir)) !== root) throw unavailable();
    const requested = Math.min(
      maxBytes,
      bytes(input.limits?.maxBytes ?? maxBytes),
      bytes(input.work?.copyBudget?.maxBytes ?? maxBytes),
    );
    const amount = admit(requested, true);
    const finish = begin(amount);
    let actual = null;
    try {
      const result = await copy({
        ...input,
        dir: root,
        limits: { ...input.limits, maxBytes: amount },
      });
      const n = bytes(result.usage.bytes);
      if (
        n > amount ||
        dirname(result.cwd) !== root ||
        !generated.test(basename(result.cwd))
      )
        throw unavailable();
      actual = n;
      return result;
    } catch (e) {
      // delivery.prepare removes the failed attempt before propagating this error.
      if (e.code === "COPY_BUDGET") actual = 0;
      if (e.code === "COPY_BUDGET" && amount < requested)
        throw error(
          "CAPACITY",
          "副本超过可用空间，请缩小范围或在设置中调高容量",
        );
      throw e;
    } finally {
      // Failed copy cleanup belongs to delivery. Never remove files here.
      finish(actual);
    }
  }
  return {
    status,
    refresh,
    files,
    prepare,
    save,
    async check(required = 1) {
      await ready();
      admit(bytes(required));
      return status();
    },
    async flush() {
      await journal;
      await scanning?.catch(() => {});
    },
  };
}

// Install synchronously immediately after ctx.settings, before modules capture
// ctx.save. A cold baseline runs asynchronously; snapshots never walk the disk.
export function installBudget(ctx, initialScan) {
  const budget = createBudget({
    dir: ctx.dir,
    initialScan: ctx.db.cleaned ? undefined : initialScan,
    capacity: () => ctx.settings().capacity,
    changed: ctx.changed,
    readOnly: () => !!ctx.db.error,
  });
  const save = ctx.save.bind(ctx);
  ctx.save = (...args) => budget.save(save, (key) => ctx.db.get(key), args);
  ctx.budget = budget;
  ctx.views.push(() => ({ budget: budget.status() }));
  ctx.dispose.push(() => budget.flush());
  budget.refresh().catch(() => {});
  return budget;
}
