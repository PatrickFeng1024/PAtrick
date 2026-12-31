// Host only. Stop all writers, flush drafts and close the runtime first. The
// host owns directory selection, consent, settings revision and pointer commit.
// Never open the normal journal during migration: replay can delete orphans.
import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isUtf8 } from "node:buffer";
import { isAbsolute, join, parse, resolve, relative, sep } from "node:path";
import { homedir } from "node:os";
import { parseMarkdown } from "./cognitive-markdown.mjs";
import { ledger, fingerprint } from "./cognitive-ledger.mjs";
import { scopeDirectory } from "./cognitive-files.mjs";

const managed = new Set(["events.db", "objects", "workspace", "twin-private"]);
// userData may also be a live Chromium profile. Never traverse its caches,
// cookies, lock symlinks or profile files. Unknown top-level data needs review.
const ignored = new Set([
  "patrick-workspace.json",
  "Extension State",
  "GPUPersistentCache",
  "declarative_performance_observer.db",
  "declarative_performance_observer.db-journal",
  "cache",
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "ShaderCache",
  "GrShaderCache",
  "GraphiteDawnCache",
  "Crashpad",
  "Crash Reports",
  "logs",
  "Logs",
  "Local State",
  "Preferences",
  "Secure Preferences",
  "Local Storage",
  "Session Storage",
  "IndexedDB",
  "Sessions",
  "Session",
  "Storage",
  "WebStorage",
  "WebGPUCache",
  "Web Data",
  "Web Data-journal",
  "Network",
  "Network Persistent State",
  "Network Action Predictor",
  "TransportSecurity",
  "Cookies",
  "Cookies-journal",
  "Shared Dictionary",
  "SharedStorage",
  "SharedStorage-wal",
  "SharedStorage-shm",
  "Trust Tokens",
  "Trust Tokens-journal",
  "Service Worker",
  "blob_storage",
  "Partitions",
  "File System",
  "Databases",
  "databases",
  "VideoDecodeStats",
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "DevToolsActivePort",
  "BrowserMetrics",
  "DIPS",
  "DIPS-wal",
  "DIPS-shm",
  "DIPS-journal",
  "Dictionaries",
  "CrashpadMetrics-active.pma",
  "SharedStorage-journal",
  "Network Persistent State-journal",
  "Reporting and NEL",
  "Reporting and NEL-journal",
  "QuotaManager",
  "QuotaManager-journal",
  "WebTransport",
  "SCT Auditing Pending Reports",
  "TransportSecurity-journal",
  "Last Version",
  ".DS_Store",
  "learning-previews",
]);
const maxEntries = 50000;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;
const fold = (s) => s.normalize("NFC").toLowerCase();
const identity = (st) => [st.dev, st.ino, st.birthtimeNs].join(":");
const stamp = (st) =>
  [identity(st), st.size, st.ctimeNs, st.mtimeNs, st.mode, st.nlink].join(":");
const stat = (path) => fs.lstat(path, { bigint: true });
function check(ok, code) {
  if (!ok) throw Object.assign(Error(code), { code });
}
function absolute(path) {
  check(
    typeof path === "string" &&
      isAbsolute(path) &&
      !path.split(sep).includes(".."),
    "INVALID_DIRECTORY",
  );
  let p = resolve(path);
  if (process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(p))
    p = "/private" + p;
  return p;
}
function contains(parent, child) {
  const rel = relative(fold(parent), fold(child));
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
const overlap = (a, b) => contains(a, b) || contains(b, a);

async function directory(path, expected) {
  const st = await stat(path);
  check(
    st.isDirectory() && (!expected || identity(st) === expected),
    "DIRECTORY_CHANGED",
  );
  return st;
}
async function root(path, expected) {
  const top = parse(path).root;
  check(path !== top && !contains(path, homedir()), "INVALID_DIRECTORY");
  let part = top;
  for (const segment of path.slice(top.length).split(sep)) {
    part = join(part, segment);
    await directory(part);
  }
  check(fold(await fs.realpath(path)) === fold(path), "UNSAFE_DIRECTORY");
  const st = await directory(path, expected);
  check(
    !(st.mode & 0o022n) &&
      (process.getuid === undefined || st.uid === BigInt(process.getuid())),
    "UNSAFE_PERMISSIONS",
  );
  return identity(st);
}

async function names(path, limit) {
  const list = [];
  for await (const item of await fs.opendir(path)) {
    check(list.length < limit, "WORKSPACE_LIMIT");
    list.push(item.name);
  }
  return list.sort();
}

async function parents(base, key, ids) {
  await root(base, ids.get(""));
  let part = "";
  for (const name of key.split("/").slice(0, -1)) {
    part = part ? part + "/" + name : name;
    check(ids.has(part), "DIRECTORY_CHANGED");
    await directory(join(base, part), ids.get(part));
  }
}

// Read from a checked descriptor, in bounded chunks. On copy use exclusive
// creation and flush before verification. Never open an existing file to write.
async function transfer(path, st, output, collect = false) {
  check(st.isFile() && st.nlink === 1n, "UNSAFE_FILE");
  check(!collect || st.size <= 32 * 1024 * 1024, "WORKSPACE_LIMIT");
  const file = await fs.open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const signature = stamp(st);
    check(
      stamp(await file.stat({ bigint: true })) === signature,
      "SOURCE_CHANGED",
    );
    const hash = createHash("sha256");
    const length = Number(st.size);
    const buffer = Buffer.alloc(Math.min(length + 1, 1024 * 1024));
    const data = collect ? Buffer.alloc(length) : null;
    let offset = 0;
    while (offset <= length) {
      const { bytesRead: n } = await file.read(
        buffer,
        0,
        Math.min(length + 1 - offset, buffer.length),
        offset,
      );
      if (!n) break;
      check(offset + n <= length, "SOURCE_CHANGED");
      const chunk = buffer.subarray(0, n);
      hash.update(chunk);
      if (data) chunk.copy(data, offset);
      if (output) await output.writeFile(chunk);
      offset += n;
    }
    check(
      offset === length &&
        stamp(await file.stat({ bigint: true })) === signature &&
        stamp(await stat(path)) === signature,
      "SOURCE_CHANGED",
    );
    if (output) await output.sync();
    return { hash: hash.digest("hex"), data };
  } finally {
    await file.close();
  }
}

function json(bytes) {
  check(isUtf8(bytes), "INVALID_DOCUMENT");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    check(false, "INVALID_DOCUMENT");
  }
}

function compatible(path, data, ctx) {
  if (path === "twin-private/fingerprint") {
    check(data.length === 32, "INVALID_FINGERPRINT");
    return;
  }
  check(isUtf8(data), "INVALID_DOCUMENT");
  // Also check decoded JSON and keys (escaped path separators and Unicode).
  const referencesOld = (text) =>
    ctx.aliases.some((alias) => fold(text).includes(alias));
  check(!referencesOld(data.toString("utf8")), "PATH_DEPENDENCY");
  if (!path.startsWith("objects/") && !path.endsWith(".json")) return;
  const value = json(data);
  function visit(x, depth) {
    check(depth <= 64, "INVALID_DOCUMENT");
    if (typeof x === "string") {
      check(!referencesOld(x), "PATH_DEPENDENCY");
      return;
    }
    if (!x || typeof x !== "object") return;
    for (const [k, v] of Object.entries(x)) {
      check(!referencesOld(k), "PATH_DEPENDENCY");
      if (v != null && ["copy", "cwd", "recovery"].includes(k))
        check(false, "PATH_DEPENDENCY");
      if (["roots", "targets", "mainRepoRoot"].includes(k)) {
        const list = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
        for (const item of list)
          if (typeof item === "string" && isAbsolute(item)) {
            check(!overlap(absolute(item), ctx.to), "PROJECT_OVERLAP");
          }
      }
      if (
        typeof v === "string" &&
        /^(?:path|directory|dir|workspace|workspaceDir|workspacePath|file|filePath|receipt|location)$/i.test(
          k,
        )
      )
        check(!isAbsolute(v), "PATH_DEPENDENCY");
      visit(v, depth + 1);
    }
  }
  visit(value, 0);
}

async function scan(base, baseId, ctx, source) {
  await root(base, baseId);
  const manifest = [],
    ids = new Map([["", baseId]]),
    stamps = new Map();
  const seen = new Set();
  let bytes = 0;
  async function walk(prefix, depth) {
    check(depth <= 32, "WORKSPACE_LIMIT");
    const parent = join(base, prefix);
    const before = await directory(parent, ids.get(prefix));
    const entries = await names(parent, maxEntries);
    for (const name of entries) {
      if (!prefix && source && ignored.has(name)) continue;
      if (!prefix) {
        check(
          !/^(?:attempt-|study-|isolated-|\.patrick-)/.test(name),
          "OUTSTANDING_COPY",
        );
        check(!/^events\.db-/.test(name), "JOURNAL_BUSY");
        check(managed.has(name), "UNKNOWN_WORKSPACE_DATA");
      }
      const path = prefix ? prefix + "/" + name : name;
      check(!/[\\/:\ufffd]/.test(name) && !seen.has(fold(path)), "UNSAFE_NAME");
      seen.add(fold(path));
      check(seen.size <= maxEntries, "WORKSPACE_LIMIT");
      const full = join(base, path);
      const st = await stat(full);
      check(st.dev === before.dev, "MOUNT_BOUNDARY");
      if (!prefix)
        check(st.isDirectory() === (name !== "events.db"), "INVALID_LAYOUT");
      if (st.isDirectory()) {
        check(
          prefix !== "objects" && prefix !== "twin-private",
          "INVALID_LAYOUT",
        );
        ids.set(path, identity(st));
        manifest.push({ path, type: "directory" });
        await walk(path, depth + 1);
      } else {
        check(st.isFile() && st.nlink === 1n, "UNSAFE_FILE");
        bytes += Number(st.size);
        check(bytes <= ctx.maxBytes, "WORKSPACE_LIMIT");
        const result = await transfer(
          full,
          st,
          null,
          source && path !== "events.db",
        );
        if (prefix === "objects")
          check(
            hashPattern.test(name) && name === result.hash,
            "OBJECT_MISMATCH",
          );
        if (result.data) compatible(path, result.data, ctx);
        manifest.push({
          path,
          type: "file",
          bytes: Number(st.size),
          sha256: result.hash,
        });
        stamps.set(path, stamp(st));
      }
    }
    const after = await directory(parent, ids.get(prefix));
    // Ignore live Chromium profile churn only at the source root.
    if (prefix || !source)
      check(stamp(after) === stamp(before), "DIRECTORY_CHANGED");
    else {
      const relevant = (list) => list.filter((name) => !ignored.has(name));
      check(
        JSON.stringify(relevant(entries)) ===
          JSON.stringify(relevant(await names(parent, maxEntries))),
        "SOURCE_CHANGED",
      );
    }
  }
  await walk("", 0);
  check(ids.has("objects") && stamps.has("events.db"), "INVALID_LAYOUT");
  if (ids.has("twin-private"))
    check(stamps.has("twin-private/fingerprint"), "INVALID_FINGERPRINT");
  return {
    manifest,
    ids,
    stamps,
    bytes,
    digest: digest(JSON.stringify(manifest)),
  };
}

// Inspect the closed, copied database only. Validate the complete reference
// chain and the current per-stream states without replaying cleanup or jobs.
// Resolve the live head per section. Two items can share a topic file, so
// comparing each historic whole-file digest would reject valid sibling edits.
async function verifyContributions(base, files, rows) {
  if (!rows.length) return;
  rows.sort((a, b) => b.seq - a.seq);
  const db = {
    all: (prefix) =>
      rows.filter((r) => r.key.startsWith(prefix)).map((r) => r.value),
  };
  const log = ledger({ db }, Date.now);
  check(!log.pending.size, "ITEM_CONFLICT");
  const checked = new Map();
  for (const op of log.ops.values()) {
    if (op.state !== "confirmed") continue;
    check(
      op.parentOps.every((id) => log.ops.has(id)),
      "INVALID_REFERENCE",
    );
    if (log.invalid(op)) continue; // withdrawal deliberately removes its snapshot
    check(
      /^twin-private\/[a-f0-9-]{36}\.md$/.test(op.snapshot) &&
        hashPattern.test(op.snapshotDigest) &&
        files.get(op.snapshot) === op.snapshotDigest,
      "ITEM_CONFLICT",
    );
    if (log.heads.get(op.itemId) !== op) continue;
    const prefix =
      scopeDirectory(op.scope) +
      "/" +
      (op.kind === "memory" ? "memory" : "judgments") +
      "/";
    check(
      op.path.startsWith(prefix) &&
        files.has(op.path) &&
        op.path.endsWith(".md"),
      "INVALID_ITEM",
    );
    if (!checked.has(op.path)) {
      const path = join(base, op.path);
      const { data, hash } = await transfer(path, await stat(path), null, true);
      check(hash === files.get(op.path), "ITEM_CONFLICT");
      const parsed = parseMarkdown(data.toString("utf8"), op.kind);
      check(!parsed.errors.length, "ITEM_CONFLICT");
      checked.set(
        op.path,
        new Map(parsed.items.map((x) => [x.itemId, fingerprint(x)])),
      );
    }
    check(checked.get(op.path).get(op.itemId) === op.digest, "ITEM_CONFLICT");
  }
}

async function journal(base, tree, expectedSettingsRev) {
  const files = new Map(
    tree.manifest
      .filter((f) => f.type === "file")
      .map((f) => [f.path, f.sha256]),
  );
  const current = new Map(),
    refs = new Set();
  let seq = 0;
  const db = new DatabaseSync(join(base, "events.db"), {
    readOnly: true,
    allowExtension: false,
  });
  try {
    db.exec(
      "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY",
    );
    check(
      db.prepare("PRAGMA journal_mode").get().journal_mode === "delete" &&
        db.prepare("PRAGMA quick_check(1)").get().quick_check === "ok",
      "INVALID_JOURNAL",
    );
    for (const row of db
      .prepare(
        "SELECT seq,owner,scope,stream,rev,payload FROM events ORDER BY seq",
      )
      .iterate()) {
      const { v, ref } = JSON.parse(row.payload);
      check(
        row.owner === "local" &&
          row.scope === "local" &&
          row.seq > seq &&
          row.rev === (current.get(row.stream)?.rev ?? 0) + 1 &&
          v === 1 &&
          typeof ref === "string" &&
          files.get("objects/" + ref) === ref,
        "INVALID_REFERENCE",
      );
      current.set(row.stream, { ref, rev: row.rev, seq: row.seq });
      refs.add(ref);
      seq = row.seq;
    }
  } finally {
    db.close();
  }
  for (const path of files.keys())
    if (path.startsWith("objects/"))
      check(refs.has(path.slice(8)), "ORPHAN_OBJECT");
  const rows = [];
  for (const [key, { ref, seq }] of current) {
    if (
      !/^(?:work|learning|item|cognitive|cognitiveUpgrade|rangeBatch|episodeBatch):/.test(
        key,
      )
    )
      continue;
    const path = join(base, "objects", ref);
    const { data, hash } = await transfer(path, await stat(path), null, true);
    check(hash === ref, "OBJECT_MISMATCH");
    const value = json(data);
    if (key.startsWith("cognitiveUpgrade:"))
      check(value.state !== "preparing", "ITEM_CONFLICT");
    if (key.startsWith("cognitive:")) rows.push({ key, value, seq });
    if (/^(?:episodeBatch|rangeBatch):/.test(key))
      check(
        !["queued", "running", "revoking", "pausing"].includes(value.state),
        "LEARNING_BUSY",
      );
    if (key.startsWith("work:"))
      check(
        value.status !== "active" &&
          !["pending", "unknown"].includes(value.writeback),
        "WORK_BUSY",
      );
    if (key.startsWith("learning:"))
      check(
        !["queued", "running", "active"].includes(value.status),
        "LEARNING_BUSY",
      );
    if (key.startsWith("item:") && value.status !== "forgotten") {
      check(
        !value.pending &&
          ["memory", "standard"].includes(value.kind) &&
          /^[a-f0-9-]{36}$/.test(value.file) &&
          value.versions?.length &&
          files.has("twin-private/fingerprint"),
        "INVALID_ITEM",
      );
      const folder = value.kind === "memory" ? "memory" : "standards";
      const last = value.versions.at(-1);
      check(
        hashPattern.test(last.digest) &&
          files.get("workspace/" + folder + "/" + value.file + ".md") ===
            last.digest,
        "ITEM_CONFLICT",
      );
      for (const version of value.versions)
        check(
          hashPattern.test(version.hash) &&
            files.get("twin-private/" + version.ref) === version.hash,
          "ITEM_CONFLICT",
        );
    }
  }
  await verifyContributions(base, files, rows);
  const settingsRev = current.get("settings")?.rev ?? 0;
  check(
    expectedSettingsRev === undefined || settingsRev === expectedSettingsRev,
    "STALE_SETTINGS",
  );
  return { seq, settingsRev };
}

let migrating = false;
/**
 * Copy the current V3 store to an existing, explicitly selected empty folder.
 * Success is a verified candidate only. Keep the old binding on every error.
 */
export async function migrateWorkspace({
  from,
  to,
  expectedSettingsRev,
  maxBytes = 1024 ** 3,
}) {
  check(!migrating, "MIGRATION_BUSY");
  check(Number.isSafeInteger(maxBytes) && maxBytes > 0, "WORKSPACE_LIMIT");
  const source = absolute(from),
    dir = absolute(to);
  check(!overlap(source, dir), "OVERLAPPING_WORKSPACES");
  const aliases = new Set([fold(source), fold(resolve(from))]);
  if (process.platform === "darwin" && /^\/private\/(tmp|var)\//.test(source))
    aliases.add(fold(source.slice(8)));
  const ctx = { aliases: [...aliases], to: dir, maxBytes };
  const created = [],
    ids = new Map();
  migrating = true;
  try {
    const oldId = await root(source),
      id = await root(dir);
    check(oldId !== id, "OVERLAPPING_WORKSPACES");
    ids.set("", id);
    check((await fs.readdir(dir)).length === 0, "DESTINATION_NOT_EMPTY");
    const tree = await scan(source, oldId, ctx, true);
    const space = await fs.statfs(dir, { bigint: true });
    check(
      space.bavail * space.bsize >= BigInt(tree.bytes),
      "INSUFFICIENT_SPACE",
    );
    await root(dir, id);
    check((await fs.readdir(dir)).length === 0, "DESTINATION_NOT_EMPTY");
    for (const entry of tree.manifest) {
      const { path } = entry;
      await parents(source, path, tree.ids);
      await parents(dir, path, ids);
      const dest = join(dir, path);
      if (entry.type === "directory") {
        await fs.mkdir(dest, { mode: 0o700 });
        const key = identity(await directory(dest));
        ids.set(path, key);
        created.push({ path, id: key, dir: true });
      } else {
        const old = join(source, path);
        const st = await stat(old);
        check(stamp(st) === tree.stamps.get(path), "SOURCE_CHANGED");
        const out = await fs.open(dest, "wx", 0o600);
        try {
          const record = {
            path,
            id: identity(await out.stat({ bigint: true })),
          };
          created.push(record);
          const { hash } = await transfer(old, st, out);
          record.stamp = stamp(await out.stat({ bigint: true }));
          check(hash === entry.sha256, "SOURCE_CHANGED");
        } finally {
          await out.close();
        }
      }
    }
    const target = await scan(dir, id, ctx, false);
    check(
      target.digest === tree.digest &&
        created.every((item) =>
          item.dir
            ? target.ids.get(item.path) === item.id
            : target.stamps.get(item.path) === item.stamp,
        ),
      "MANIFEST_MISMATCH",
    );
    const state = await journal(dir, target, expectedSettingsRev);
    const again = await scan(source, oldId, ctx, true);
    check(
      again.digest === tree.digest &&
        [...tree.ids].every(([p, v]) => again.ids.get(p) === v) &&
        [...tree.stamps].every(([p, v]) => again.stamps.get(p) === v),
      "SOURCE_CHANGED",
    );
    const receipt = {
      dir,
      id,
      ...state,
      bytes: tree.bytes,
      digest: tree.digest,
      manifest: tree.manifest,
    };
    await verifyWorkspace(receipt);
    return receipt;
  } catch (error) {
    // Never remove the chosen directory or recursively delete any path.
    let cleanupRequired = false;
    for (const item of created.reverse()) {
      try {
        await parents(dir, item.path, ids);
        const path = join(dir, item.path),
          st = await stat(path);
        check(
          identity(st) === item.id && (item.dir || stamp(st) === item.stamp),
          "DIRECTORY_CHANGED",
        );
        if (item.dir) await fs.rmdir(path);
        else await fs.unlink(path);
      } catch {
        cleanupRequired = true;
      }
    }
    if (cleanupRequired) error.cleanupRequired = true;
    throw error;
  } finally {
    migrating = false;
  }
}

/** Recheck in the closed interval before committing the pointer, never after
 * normal startup has resumed writes. A receipt belongs to the trusted host. */
export async function verifyWorkspace({
  dir,
  id,
  bytes,
  digest: expected,
  manifest,
}) {
  check(
    absolute(dir) === dir &&
      id &&
      hashPattern.test(expected) &&
      (!manifest || digest(JSON.stringify(manifest)) === expected) &&
      Number.isSafeInteger(bytes),
    "INVALID_RECEIPT",
  );
  const result = await scan(dir, id, { maxBytes: bytes }, false);
  check(
    result.bytes === bytes && result.digest === expected,
    "MANIFEST_MISMATCH",
  );
  return true;
}
