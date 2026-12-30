// Host-only. Persist the snapshot in the trusted journal. Never accept a snapshot,
// grant or evidence from an agent/renderer. Only expose cwd to the sandbox.
// The host owns revocation, single-writer exclusion and stopping the process tree.
// The seal detects accidental changes, not forgery. Path checks do not replace
// OS isolation. Stop writers before inspection and before authorizing delivery.
import * as fs from "node:fs/promises";
import { constants as flags } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { acceptanceCriteria, ownerInput } from "./experience.mjs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const fingerprint = (value) => hash(JSON.stringify(value));
const validDigest = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const nonempty = (s) => typeof s === "string" && !!s.trim();
function check(ok, code) {
  if (!ok) throw Object.assign(new Error(code), { code });
}

export const COPY_LIMITS = Object.freeze({
  maxFiles: 5000,
  maxEntries: 10000,
  maxBytes: 64 * 1024 ** 2,
  maxFileBytes: 8 * 1024 ** 2,
  maxDepth: 32,
});

function budget(limits = {}) {
  check(
    limits && typeof limits === "object" && !Array.isArray(limits),
    "INVALID_BUDGET",
  );
  const result = { ...COPY_LIMITS };
  for (const [k, v] of Object.entries(limits)) {
    check(
      Object.hasOwn(COPY_LIMITS, k) && Number.isSafeInteger(v) && v >= 0,
      "INVALID_BUDGET",
    );
    result[k] = Math.min(v, COPY_LIMITS[k]);
  }
  return result;
}

const excluded = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".patrick",
  ".patrick-v3",
  ".codex",
  ".chatgpt",
  ".claude.json",
  ".gemini-cli",
  ".password-store",
  ".vault",
  ".authinfo",
  ".kaggle",
  ".terraform.d",
  ".sops",
  ".bash_sessions",
  ".zsh_sessions",
  ".antigravity",
  ".gemini",
  ".claude",
  ".cursor",
  ".config",
  ".local",
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".gcloud",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".yarnrc.yml",
  ".npm",
  ".cargo",
  ".dockerconfigjson",
  ".gitconfig",
  ".zsh_history",
  ".envrc",
  ".bashrc",
  ".zshrc",
  ".bash_history",
  ".secrets",
  "secrets",
  "credentials",
  "credentials.json",
  "auth.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "keychains",
  ".ds_store",
]);
const fold = (s) => s.normalize("NFC").toLowerCase();
function privateName(name) {
  const n = fold(name);
  return (
    excluded.has(n) ||
    /^\.env(?:$|[._-])|^\.patrick-delivery-|^events\.db(?:$|-)|\.(?:key|pem|p12|pfx|keychain|keychain-db)$/.test(
      n,
    )
  );
}
function safeName(name) {
  check(
    nonempty(name) &&
      name !== "." &&
      name !== ".." &&
      name.isWellFormed() &&
      ![...name].some((c) => c.charCodeAt(0) < 32) &&
      !/[\\/:\u007f\ufffd]|[. ]$/.test(name) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name),
    "UNSAFE_PATH",
  );
}

// Canonicalize the two system aliases used for temporary paths on macOS.
// Reject arbitrary symlink components even if they currently point inside a grant.
function absolute(input) {
  check(
    nonempty(input) && isAbsolute(input) && !input.split(sep).includes(".."),
    "INVALID_PATH",
  );
  let path = resolve(input);
  if (process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(path))
    path = "/private" + path;
  check(path !== parse(path).root, "UNSAFE_ROOT");
  return path;
}
function contains(parent, child) {
  const rel = relative(fold(parent), fold(child));
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
const overlaps = (a, b) => contains(a, b) || contains(b, a);
const stat = (path) => fs.lstat(path, { bigint: true });
async function optionalStat(path) {
  try {
    return await stat(path);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
const identity = (s) => [s.dev, s.ino, s.birthtimeNs].join(":");
const mode = (s) => Number(s.mode & 0o777n);
const stamp = (s) =>
  [identity(s), s.mode, s.size, s.mtimeNs, s.ctimeNs, s.nlink].join(":");

async function directory(path, expected) {
  const s = await stat(path);
  check(s.isDirectory(), "UNSAFE_DIRECTORY");
  if (expected) check(identity(s) === expected, "DIRECTORY_CHANGED");
  return s;
}
async function validatePath(path, { create = false, project = false } = {}) {
  const root = parse(path).root;
  let p = root,
    s;
  for (const part of path.slice(root.length).split(sep)) {
    if (project) {
      safeName(part);
      check(!privateName(part), "PRIVATE_ROOT");
    }
    p = join(p, part);
    if (create && !(await optionalStat(p))) await fs.mkdir(p, { mode: 0o700 });
    s = await directory(p);
  }
  check(fold(await fs.realpath(path)) === fold(path), "UNSAFE_DIRECTORY");
  if (project) {
    check(
      !contains(path, homedir()) && !contains(join(homedir(), "Library"), path),
      "PRIVATE_ROOT",
    );
    check((s.mode & 0o222n) !== 0n, "READ_ONLY_ROOT");
    await fs.access(path, flags.R_OK | flags.W_OK | flags.X_OK);
  }
  return identity(s);
}
async function bind(privateRoots, work) {
  check(
    nonempty(work?.id) &&
      typeof work.goal === "string" &&
      Array.isArray(work.roots) &&
      Array.isArray(work.targets),
    "INVALID_WORK",
  );
  check(
    work.roots.length <= COPY_LIMITS.maxEntries &&
      work.targets.length <= COPY_LIMITS.maxEntries,
    "INVALID_SCOPE",
  );
  const paths = new Set(work.roots.map(absolute));
  const targets = new Set(work.targets.map(absolute));
  for (const path of targets) check(paths.has(path), "INVALID_TARGET");
  const roots = [],
    ids = new Map(),
    names = new Set();
  for (const path of paths) {
    check(!privateRoots.some((dir) => overlaps(dir, path)), "PRIVATE_ROOT");
    const id = await validatePath(path, { project: true });
    const old = ids.get(id);
    if (old) {
      old.target ||= targets.has(path);
      continue;
    }
    check(!roots.some((r) => overlaps(r.path, path)), "OVERLAPPING_ROOTS");
    const alias = basename(path);
    check(!names.has(fold(alias)), "DUPLICATE_BASENAME");
    names.add(fold(alias));
    const root = {
      path,
      alias,
      id,
      rootId: hash(id),
      target: targets.has(path),
    };
    roots.push(root);
    ids.set(id, root);
  }
  return roots.sort((a, b) => compare(a.alias, b.alias));
}
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function regular(s) {
  check(s.isFile() && s.nlink === 1n && !(s.mode & 0o7000n), "UNSAFE_FILE");
}
async function readStable(path, s, maxBytes) {
  regular(s);
  check(s.size <= BigInt(maxBytes), "COPY_BUDGET");
  const file = await fs.open(
    path,
    flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK,
  );
  try {
    check(
      stamp(await file.stat({ bigint: true })) === stamp(s),
      "FILE_CHANGED",
    );
    // An extra byte detects growth without ever allocating an unbounded read.
    const size = Number(s.size);
    const buf = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await file.read(
        buf,
        offset,
        buf.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(
      offset === size &&
        stamp(await file.stat({ bigint: true })) === stamp(s) &&
        stamp(await stat(path)) === stamp(s),
      "FILE_CHANGED",
    );
    return buf.subarray(0, size);
  } finally {
    await file.close();
  }
}

async function namesIn(path, consume) {
  const names = [],
    seen = new Set();
  for await (const entry of await fs.opendir(path)) {
    consume();
    safeName(entry.name);
    const key = fold(entry.name);
    check(!seen.has(key), "AMBIGUOUS_PATH");
    names.push(entry.name);
    seen.add(key);
  }
  return names.sort();
}

// The same walk enforces aggregate limits on inputs, generated files and rechecks.
// No directory entries from the agent are ever used as absolute paths.
async function scan({ roots, cwd, limits, cwdId }, copy, visit) {
  const files = [],
    dirs = [];
  const usage = { entries: 0, files: 0, bytes: 0, excluded: 0 };
  const consume = () =>
    check(++usage.entries <= limits.maxEntries, "COPY_BUDGET");
  if (copy) {
    await directory(cwd, cwdId);
    const top = await namesIn(cwd, consume);
    check(
      top.length === roots.length && roots.every((r, i) => r.alias === top[i]),
      "OUT_OF_SCOPE",
    );
  }
  async function walk(root, base, rel, depth) {
    check(depth <= limits.maxDepth, "COPY_BUDGET");
    const path = join(base, rel);
    const s = await directory(
      path,
      rel ? undefined : copy ? root.copyId : root.id,
    );
    const record = {
      path: rel ? root.alias + "/" + rel : root.alias,
      rootId: root.rootId,
      relativePath: rel,
      id: identity(s),
      mode: mode(s),
    };
    dirs.push(record);
    await visit?.(root, record);
    const names = await namesIn(path, consume);
    check(identity(await directory(path)) === record.id, "DIRECTORY_CHANGED");
    for (const name of names) {
      if (privateName(name)) {
        check(!copy, "PRIVATE_PATH");
        usage.excluded++;
        continue;
      }
      const child = rel ? rel + "/" + name : name;
      const full = join(base, child);
      const info = await stat(full);
      check(info.dev === s.dev, "MOUNT_BOUNDARY");
      if (info.isDirectory()) {
        await walk(root, base, child, depth + 1);
        continue;
      }
      check(++usage.files <= limits.maxFiles, "COPY_BUDGET");
      const bytes = await readStable(
        full,
        info,
        Math.min(limits.maxFileBytes, limits.maxBytes - usage.bytes),
      );
      usage.bytes += bytes.length;
      const file = {
        path: root.alias + "/" + child,
        rootId: root.rootId,
        relativePath: child,
        id: identity(info),
        mode: mode(info),
        bytes: bytes.length,
        hash: hash(bytes),
      };
      files.push(file);
      await visit?.(root, file, bytes);
    }
    check(stamp(await directory(path)) === stamp(s), "DIRECTORY_CHANGED");
  }
  for (const root of roots) {
    if (!copy) consume();
    await walk(root, copy ? join(cwd, root.alias) : root.path, "", 0);
  }
  return { files, dirs, usage };
}

/**
 * After confirmation only. work.copyBudget and limits lower COPY_LIMITS.
 * Pass additional canonical private directories (e.g. an external personal
 * library) in privateRoots. Excluded entries are counted, never materialized.
 * Paths in the manifest and report use "basename/relative/path" on every OS.
 */
export async function prepare({ dir, work, limits, privateRoots = [] }) {
  work = structuredClone(work);
  const bounds = budget(work?.copyBudget);
  const available = budget(limits);
  for (const k of Object.keys(bounds))
    bounds[k] = Math.min(bounds[k], available[k]);
  const home = absolute(dir);
  const roots = await bind([home, ...privateRoots.map(absolute)], work);
  const homeId = await validatePath(home, { create: true });
  const cwd = await fs.mkdtemp(join(home, "attempt-"));
  const readonly = [];
  try {
    const snapshot = {
      version: 1,
      workId: work.id,
      goalDigest: hash(work.goal),
      cwd,
      homeId,
      cwdId: identity(await directory(cwd)),
      roots,
      limits: bounds,
    };
    const { files, dirs, usage } = await scan(
      snapshot,
      false,
      async (root, entry, bytes) => {
        const dest = join(cwd, entry.path);
        if (bytes === undefined) {
          await fs.mkdir(dest, { mode: 0o700 });
          if (!entry.relativePath)
            root.copyId = identity(await directory(dest));
          if (!root.target) readonly.push(dest);
        } else {
          const execute = entry.mode & 0o100;
          await fs.writeFile(dest, bytes, {
            flag: "wx",
            mode: (root.target ? 0o600 : 0o400) | execute,
          });
        }
      },
    );
    for (const path of readonly.reverse()) await fs.chmod(path, 0o500);
    Object.assign(snapshot, { manifest: files, directories: dirs, usage });
    return { ...snapshot, seal: fingerprint(snapshot) };
  } catch (e) {
    for (const path of readonly) await fs.chmod(path, 0o700).catch(() => {});
    await fs.rm(cwd, { recursive: true, force: true });
    throw e;
  }
}

function unpack(input) {
  const { seal, ...s } = structuredClone(input);
  // journal.save attaches a revision when the snapshot is the top-level value.
  delete s.rev;
  check(
    s.version === 1 && validDigest(seal) && fingerprint(s) === seal,
    "INVALID_SNAPSHOT",
  );
  return { ...s, seal };
}
// The plan grants write access to specific roots. Copy existence alone says
// nothing about that grant. Keep snapshot rendering free of filesystem I/O.
export function matchesGrant(w) {
  if (!Array.isArray(w.roots) || !Array.isArray(w.targets)) return false;
  if (!w.targets.length)
    return !w.copy || w.copy.roots?.every((r) => r.target === false);
  const s = w.copy;
  const roots = new Set(w.roots),
    targets = new Set(w.targets);
  return (
    s?.workId === w.id &&
    s.goalDigest === hash(w.goal) &&
    validDigest(s.seal) &&
    Array.isArray(s.roots) &&
    s.roots.length === roots.size &&
    targets.size === w.targets.length &&
    w.targets.every((path) => roots.has(path)) &&
    s.roots.every(
      (r) =>
        roots.delete(r.path) &&
        isAbsolute(r.path) &&
        r.alias === basename(r.path) &&
        r.target === targets.has(r.path) &&
        nonempty(r.copyId) &&
        nonempty(w.ids?.[r.path]) &&
        r.id.startsWith(w.ids[r.path] + ":"),
    )
  );
}

// Recheck the sealed attempt and directory identities at the asynchronous
// dispatch boundary. This deliberately does not require any edits yet.
export async function verifyCopy(w, dir) {
  check(matchesGrant(w), "INVALID_TARGET");
  const s = unpack(w.copy);
  check(
    dirname(s.cwd) === (await fs.realpath(dir)) &&
      basename(s.cwd).startsWith("attempt-"),
    "INVALID_SNAPSHOT",
  );
  await directory(dirname(s.cwd), s.homeId);
  await directory(s.cwd, s.cwdId);
  for (const root of s.roots)
    await directory(join(s.cwd, root.alias), root.copyId);
}

const byPath = (entries) => new Map(entries.map((e) => [e.path, e]));
async function checkOrigins(s) {
  for (const root of s.roots) {
    check(
      (await validatePath(root.path, { project: true })) === root.id,
      "DIRECTORY_CHANGED",
    );
  }
}

function textPreview(bytes) {
  if (!bytes) return "";
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

async function review(s) {
  check((await validatePath(dirname(s.cwd))) === s.homeId, "DIRECTORY_CHANGED");
  const roots = new Map(s.roots.map((r) => [r.rootId, r]));
  const before = byPath(s.manifest),
    dirs = byPath(s.directories);
  const data = new Map();
  const copy = await scan(s, true, (root, file, bytes) => {
    if (bytes && before.get(file.path)?.hash !== file.hash) {
      check(root.target, "OUT_OF_SCOPE");
      data.set(file.path, bytes);
    }
    if (!root.target && process.platform !== "win32") {
      const original = before.get(file.path);
      const expected = bytes ? 0o400 | (original?.mode & 0o100) : 0o500;
      check(file.mode === expected, "OUT_OF_SCOPE");
    }
  });
  const after = byPath(copy.files),
    copyDirs = byPath(copy.dirs);
  // A case-only rename can alias the old name on the destination volume.
  // Do not interpret it as two independent, order-sensitive operations.
  const physicalNames = new Map();
  for (const items of [before, dirs, after, copyDirs]) {
    for (const path of items.keys()) {
      const key = fold(path);
      check(
        !physicalNames.has(key) || physicalNames.get(key) === path,
        "AMBIGUOUS_PATH",
      );
      physicalNames.set(key, path);
    }
  }
  const addedDirs = [];
  for (const dir of dirs.values())
    check(copyDirs.has(dir.path), "DIRECTORY_REMOVAL");
  for (const dir of copy.dirs) {
    if (dirs.has(dir.path)) continue;
    check(roots.get(dir.rootId).target, "OUT_OF_SCOPE");
    check(!before.has(dir.path), "TYPE_CHANGE");
    addedDirs.push(dir.path);
  }
  const files = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(path),
      b = after.get(path);
    if (a?.hash === b?.hash) continue;
    const { rootId, relativePath } = a ?? b;
    check(roots.get(rootId).target, "OUT_OF_SCOPE");
    files.push({
      path,
      rootId,
      relativePath,
      change: !a ? "added" : !b ? "deleted" : "modified",
      before: a?.hash ?? null,
      after: b?.hash ?? null,
      beforeBytes: a?.bytes ?? 0,
      afterBytes: b?.bytes ?? 0,
    });
  }

  // Re-read real bytes, including unchanged inputs. Never use timestamps as proof.
  await checkOrigins(s);
  const previews = new Map();
  let remaining = 128 * 1024;
  const original = await scan(s, false, (_, entry, bytes) => {
    if (
      bytes &&
      entry.hash !== after.get(entry.path)?.hash &&
      bytes.length <= Math.min(remaining, 16384)
    ) {
      previews.set(entry.path, bytes);
      remaining -= bytes.length;
    }
  });
  check(
    fingerprint(original.files) === fingerprint(s.manifest) &&
      fingerprint(original.dirs) === fingerprint(s.directories),
    "VERSION_CONFLICT",
  );
  const digest = fingerprint([s.seal, addedDirs, files]);
  const summary = s.roots.map(({ rootId, alias, target }) => ({
    rootId,
    alias,
    target,
    changes: 0,
  }));
  const counts = new Map(summary.map((r) => [r.rootId, r]));
  for (const path of addedDirs) counts.get(copyDirs.get(path).rootId).changes++;
  for (const file of files) {
    counts.get(file.rootId).changes++;
    file.diff = null;
    if (
      (file.before && !previews.has(file.path)) ||
      file.afterBytes > Math.min(remaining, 16384)
    )
      continue;
    remaining -= file.afterBytes;
    const a = textPreview(previews.get(file.path)),
      b = textPreview(data.get(file.path));
    if (a !== null && b !== null) file.diff = { before: a, after: b };
  }
  return {
    report: { digest, files, addedDirs, roots: summary, usage: copy.usage },
    data,
  };
}

/** Local review only. diff is null for binary or oversized previews. */
export async function inspect(snapshot) {
  return (await review(unpack(snapshot))).report;
}

async function verifyFile(path, expected) {
  const s = await optionalStat(path);
  if (!expected) {
    check(!s, "VERSION_CONFLICT");
    return;
  }
  check(
    s && identity(s) === expected.id && mode(s) === expected.mode,
    "VERSION_CONFLICT",
  );
  const bytes = await readStable(path, s, expected.bytes);
  check(hash(bytes) === expected.hash, "VERSION_CONFLICT");
}

// Walk known directory identities again before each publication. No recursive
// mkdir, no implicit parent creation and no following a replacement symlink.
async function parentFor(root, rel, dirs) {
  check(
    (await validatePath(root.path, { project: true })) === root.id,
    "DIRECTORY_CHANGED",
  );
  let path = root.path,
    key = root.alias;
  for (const part of rel.split("/").slice(0, -1)) {
    path = join(path, part);
    key += "/" + part;
    const expected = dirs.get(key);
    check(expected, "UNSAFE_DIRECTORY");
    const s = await directory(path, expected.id);
    check(mode(s) === expected.mode, "DIRECTORY_CHANGED");
  }
  return path;
}

// Node has no portable rename-exchange. Move the old inode into a private
// sibling, recheck it there, then publish with a no-clobber hard link. Never
// rename over a concurrent save. A crash may leave the sibling for recovery.
async function publish(root, file, prior, bytes, dirs, receipt) {
  const recheck = () => parentFor(root, file.relativePath, dirs);
  const parent = await recheck();
  const path = join(parent, basename(file.relativePath));
  await verifyFile(path, prior);
  const stage = await fs.mkdtemp(join(parent, ".patrick-delivery-"));
  const stageId = identity(await directory(stage));
  const old = join(stage, "before"),
    next = join(stage, "after");
  const guard = async () => {
    await recheck();
    await directory(stage, stageId);
  };
  let moved = false,
    published = false,
    staged = false;
  let expected,
    removed = false;
  receipt.recovery = stage;
  try {
    if (bytes) {
      const permissions = prior?.mode ?? 0o600;
      const fd = await fs.open(next, "wx", 0o600);
      staged = true;
      try {
        await fd.writeFile(bytes);
        await fd.chmod(permissions);
        await fd.sync();
        expected = {
          id: identity(await fd.stat({ bigint: true })),
          mode: permissions,
          hash: file.after,
          bytes: bytes.length,
        };
      } finally {
        await fd.close();
      }
      await verifyFile(next, expected);
      // Detect volumes without hard links before displacing an original.
      if (prior) {
        const probe = join(stage, "probe");
        await fs.link(next, probe);
        await fs.unlink(probe);
      }
    }
    await guard();
    await verifyFile(path, prior);
    if (prior) {
      check((prior.mode & 0o222) !== 0, "READ_ONLY_FILE");
      await fs.access(path, flags.W_OK);
      await fs.rename(path, old);
      moved = true;
      await guard();
      await verifyFile(old, prior);
    }
    if (bytes) {
      await guard();
      await fs.link(next, path);
      published = true;
      await fs.unlink(next);
      staged = false;
    }
    await guard();
    await verifyFile(path, expected);
    if (moved) {
      await verifyFile(old, prior);
      await fs.unlink(old);
      removed = true;
      moved = false;
    }
    await fs.rmdir(stage);
    delete receipt.recovery;
    return expected;
  } catch (error) {
    // If another writer won, keep its file AND the displaced original. Never
    // recursively remove a staging directory or overwrite an unknown version.
    try {
      await guard();
      if (moved && !published) {
        // A concurrent edit may have changed the bytes just before the move.
        // Restore that inode without clobbering any newly created destination.
        const displaced = await stat(old);
        regular(displaced);
        check(identity(displaced) === prior.id, "VERSION_CONFLICT");
        await fs.link(old, path);
        await fs.unlink(old);
        moved = false;
      }
      if (staged) await fs.unlink(next);
      if (!moved) {
        await fs.rmdir(stage);
        delete receipt.recovery;
      }
    } catch {
      /* receipt.recovery locates the preserved side of a conflict */
    }
    if (moved || published || removed) receipt.uncertain.push(file.path);
    throw error;
  }
}

let writing = false;
/**
 * Call only with the owner's separate approval for this exact inspected digest.
 * Success returns a per-path receipt. On failure error.receipt distinguishes
 * written, uncertain, and pending items. Do not automatically retry a batch.
 */
export async function deliver(snapshot, approvedDigest) {
  check(validDigest(approvedDigest), "APPROVAL_REQUIRED");
  check(!writing, "DELIVERY_BUSY");
  const s = unpack(snapshot);
  writing = true;
  const receipt = {
    digest: approvedDigest,
    written: [],
    pending: [],
    uncertain: [],
  };
  try {
    const { report, data } = await review(s);
    check(approvedDigest === report.digest, "STALE_APPROVAL");
    const roots = new Map(s.roots.map((r) => [r.alias, r]));
    const dirs = byPath(s.directories),
      originals = byPath(s.manifest);
    const verified = [];
    receipt.pending = [...report.addedDirs, ...report.files.map((f) => f.path)];
    // Catch a known read-only destination before publishing any earlier changes.
    for (const file of report.files) {
      const prior = originals.get(file.path);
      if (!prior) continue;
      check((prior.mode & 0o222) !== 0, "READ_ONLY_FILE");
      const root = roots.get(file.path.split("/")[0]);
      await parentFor(root, file.relativePath, dirs);
      await fs.access(join(root.path, file.relativePath), flags.W_OK);
    }
    for (const path of report.addedDirs) {
      const [alias, ...parts] = path.split("/");
      const root = roots.get(alias),
        rel = parts.join("/");
      const parent = await parentFor(root, rel, dirs);
      const target = join(parent, basename(rel));
      await fs.mkdir(target, { mode: 0o700 });
      try {
        const info = await directory(target);
        dirs.set(path, { id: identity(info), mode: mode(info) });
      } catch (error) {
        receipt.uncertain.push(path);
        throw error;
      }
      receipt.written.push(path);
      receipt.pending.shift();
    }
    for (const file of report.files) {
      const root = roots.get(file.path.split("/")[0]);
      const expected = await publish(
        root,
        file,
        originals.get(file.path),
        data.get(file.path),
        dirs,
        receipt,
      );
      verified.push({ root, file, expected });
      receipt.written.push(file.path);
      receipt.pending.shift();
    }
    // An early output might have changed while later files were being published.
    for (const path of report.addedDirs) {
      const [alias, ...parts] = path.split("/");
      try {
        await parentFor(roots.get(alias), [...parts, ""].join("/"), dirs);
      } catch (error) {
        receipt.uncertain.push(path);
        throw error;
      }
    }
    for (const { root, file, expected } of verified) {
      try {
        await parentFor(root, file.relativePath, dirs);
        await verifyFile(join(root.path, file.relativePath), expected);
      } catch (error) {
        receipt.uncertain.push(file.path);
        throw error;
      }
    }
    return receipt;
  } catch (error) {
    receipt.pending = receipt.pending.filter(
      (path) => !receipt.uncertain.includes(path),
    );
    receipt.written = receipt.written.filter(
      (path) => !receipt.uncertain.includes(path),
    );
    throw Object.assign(error, { receipt });
  } finally {
    writing = false;
  }
}

// A native answer may have been learned before its delivery existed. Keep the
// binding on the committed decision, separate from the immutable answer event.
function decisionSeal(w, d, delivery, proof) {
  return fingerprint([
    w.id,
    d.id,
    d.revision,
    d.title,
    d.answerId,
    d.answeredAt,
    d.selectedOptionId,
    d.answer,
    delivery.generation,
    delivery.messageId,
    delivery.artifactDigest,
    proof,
  ]);
}

function deliveredChoice(w, d) {
  if (
    !w.native ||
    w.uncertain ||
    w.revoked ||
    w.authorized === false ||
    w.dispatch !== "settled" ||
    d.dispatch !== "settled" ||
    d.kind !== "question" ||
    d.requiresApproval ||
    d.private ||
    d.complex ||
    !ownerInput(d) ||
    !["desktop", "feishu"].includes(d.channel) ||
    !nonempty(d.id) ||
    !Number.isSafeInteger(d.revision) ||
    d.revision < 1 ||
    !nonempty(d.answerId) ||
    !nonempty(d.selectedOptionId) ||
    w.decisions.filter((x) => x.id === d.id).length !== 1
  )
    return false;
  const option = d.options?.[d.choiceIndex];
  if (
    option?.id !== d.selectedOptionId ||
    (option.title ?? option.label) !== d.answer ||
    option.disabled ||
    option.available === false ||
    option.feasible === false
  )
    return false;
  const answer = w.messages.find((m) => m.id === d.answerId);
  if (
    answer?.questionId !== d.id ||
    answer.channel !== d.channel ||
    answer.automatic ||
    answer.text !== (option.instruction ?? option.label ?? option.title)
  )
    return false;
  if (d.returnMode === "followUp")
    return d.generation + 1 === w.generation && w.messages.at(-2) === answer;
  return (
    d.returnMode === "rpc" &&
    d.generation === w.generation &&
    w.requestReceipts?.some(
      (r) =>
        r.id === d.id &&
        r.revision === d.revision &&
        r.generation === d.generation &&
        r.dispatch === "settled" &&
        r.channel === d.channel &&
        r.optionId === option.id &&
        !r.cancelled,
    )
  );
}

// Only the owner's explicit checklist already present at answer time is
// comparable work context. Its presence alone never associates a receipt.
export function decisionCriteria(w, d) {
  const end = w.messages?.findIndex((m) => m.id === d.answerId) ?? -1;
  if (end < 1) return [];
  const prior = w.messages.slice(0, end);
  const criteria = acceptanceCriteria(prior);
  return criteria.every((c) => {
    const m = prior.find((m) => m.id === c.messageId);
    return (
      nonempty(m?.id) &&
      ownerInput(m) &&
      !m.internal &&
      m.origin !== "patrick_internal" &&
      !m.pasted &&
      !m.textElements?.length
    );
  })
    ? criteria
    : [];
}

// Rebuild from the same accepted result at commit and replay. A question or
// message cannot supply a criterion, verification flag, or receipt handle.
function checkedCriterion(w, d, delivery, criterionId) {
  if (delivery.acceptedBy === "owner")
    return {
      criterionId,
      proofRef: delivery.messageId,
      verifiedAt: delivery.acceptedAt,
      result: "passed",
    };
  const proof = delivery.outcomes.find((o) => o.criterionId === criterionId);
  if (
    proof?.source !== "tool" ||
    !nonempty(proof.proofRef) ||
    proof.proofRef.startsWith("literal:")
  )
    return;
  const saved = delivery.criteria.find((c) => c.id === criterionId);
  if (
    decisionCriteria(w, d).some(
      (c) =>
        c.id === criterionId &&
        c.text === proof.criterion &&
        c.text === saved?.text &&
        c.messageId === saved.messageId,
    )
  )
    return proof;
}

// Owner bindings come only from a built-in card check. Tool bindings must
// identify the very receipt used by deliveryEvidence, without conflicting
// claims on the same condition or run.
export function bindDecisionDelivery(w, delivery, receipts) {
  const owner = delivery.acceptedBy === "owner";
  const claims = owner
    ? receipts
    : receipts.filter(
        (r) =>
          r?.source === "tool" &&
          r.verified === true &&
          r.artifactDigest === delivery.artifactDigest,
      );
  return w.decisions?.map((d) => {
    const matches = claims.filter(
      (r) => r.decisionId === d.id && r.decisionRev === d.revision,
    );
    if (matches.length !== 1 || !deliveredChoice(w, d)) return d;
    const [r] = matches;
    const proof = checkedCriterion(w, d, delivery, r.criterionId);
    if (
      !proof ||
      !Number.isFinite(proof.verifiedAt) ||
      !(proof.verifiedAt >= d.answeredAt)
    )
      return d;
    if (
      !owner &&
      (r.proofRef !== proof.proofRef ||
        r.verifiedAt !== proof.verifiedAt ||
        r.passed !== (proof.result === "passed") ||
        claims.some(
          (other) =>
            other !== r &&
            (other.criterionId === r.criterionId ||
              other.proofRef === r.proofRef),
        ))
    )
      return d;
    return {
      ...d,
      artifactDigest: delivery.artifactDigest,
      deliveryBinding: {
        criterionId: r.criterionId,
        seal: decisionSeal(w, d, delivery, proof),
      },
    };
  });
}

// Called only after outcome(work) has checked the current artifact and verdict.
export function decisionReceipt(w, d) {
  const { deliveryBinding: binding } = d;
  if (
    !binding ||
    d.artifactDigest !== w.delivery.artifactDigest ||
    !deliveredChoice(w, d)
  )
    return;
  const proof = checkedCriterion(w, d, w.delivery, binding.criterionId);
  if (proof && decisionSeal(w, d, w.delivery, proof) === binding.seal)
    return proof;
}

// Pure T07 decisions. The host freezes criteria, calls evidenceChecklist once,
// and records verified observations with the returned criterionDigest and digest.
// An evidence ref points at an immutable run, owner decision or review receipt.
// Do not deserialize these trusted fields directly from model output.
//
// Criteria: {id, expected, kind:"file", path, change?} uses inspection directly.
// A "test" requires a host run. A "review" needs the owner or an independent
// reviewer matching the criterion's preapproved rubric ID.
// Evidence: {criterionId, criterionDigest, digest, verified:true, passed:boolean,
//   ref, source:"host"|"owner"|"review", rubric?, independent?, sameSource?}.
// For conversation-only work the host supplies the digest of its frozen result.
export function evidenceChecklist({
  digest,
  criteria = [],
  evidence = [],
  inspection,
}) {
  check(
    validDigest(digest) && Array.isArray(criteria) && Array.isArray(evidence),
    "INVALID_EVIDENCE",
  );
  const seen = new Set();
  return Array.from(criteria, (c) => {
    check(
      nonempty(c?.id) &&
        !seen.has(c.id) &&
        nonempty(c.expected) &&
        ["file", "test", "review"].includes(c.kind),
      "INVALID_CRITERION",
    );
    seen.add(c.id);
    const { id, kind, expected, path, change, rubric } = c;
    const criterionDigest = fingerprint([
      id,
      kind,
      expected,
      path,
      change,
      rubric,
    ]);
    const row = {
      id,
      kind,
      expected,
      digest,
      criterionDigest,
      status: "missing",
      ref: null,
    };
    if (kind === "file") {
      check(
        nonempty(path) &&
          (change === undefined ||
            ["added", "modified", "deleted"].includes(change)),
        "INVALID_CRITERION",
      );
      if (inspection?.digest !== digest) return row;
      if (!Array.isArray(inspection.files)) return row;
      const file = inspection.files.find((f) => f?.path === path);
      if (
        !file ||
        !["added", "modified", "deleted"].includes(file.change) ||
        (file.change === "added"
          ? file.before !== null
          : !validDigest(file.before)) ||
        (file.change === "deleted"
          ? file.after !== null
          : !validDigest(file.after)) ||
        file.before === file.after
      )
        return row;
      const passed =
        change === undefined
          ? file.change !== "deleted"
          : file.change === change;
      return {
        ...row,
        status: passed ? "passed" : "failed",
        ref: file.path,
        observed: file.change,
        hash: file.after ?? file.before,
      };
    }
    if (kind === "review" && rubric !== undefined)
      check(nonempty(rubric), "INVALID_CRITERION");
    const matches = evidence.filter((e) => {
      if (
        e?.criterionId !== id ||
        e.digest !== digest ||
        e.criterionDigest !== criterionDigest ||
        e.verified !== true ||
        !nonempty(e.ref) ||
        typeof e.passed !== "boolean"
      )
        return false;
      if (kind === "test") return e.source === "host";
      return (
        e.source === "owner" ||
        (e.source === "review" &&
          nonempty(rubric) &&
          e.rubric === rubric &&
          e.independent === true &&
          typeof e.sameSource === "boolean")
      );
    });
    // Contradictory reports cannot be resolved by reordering the receipts.
    const proof = matches.find((e) => !e.passed) ?? matches[0];
    if (!proof) return row;
    return {
      ...row,
      status: proof.passed ? "passed" : "failed",
      ref: proof.ref,
      source: proof.source,
      ...(proof.source === "review" ? { sameSource: proof.sameSource } : {}),
    };
  });
}

/** revisions counts attempted automatic revisions, excluding the first pass.
 * deadline and now are epoch milliseconds supplied by the caller for replay. */
export function revisionCap({
  revisions = 0,
  limit = 2,
  deadline,
  now,
  budgetExhausted = false,
  noProgress = false,
} = {}) {
  check(
    Number.isSafeInteger(revisions) &&
      revisions >= 0 &&
      Number.isSafeInteger(limit) &&
      limit >= 0 &&
      typeof budgetExhausted === "boolean" &&
      typeof noProgress === "boolean" &&
      (deadline === undefined ||
        (Number.isFinite(deadline) && Number.isFinite(now))),
    "INVALID_REVISION_STATE",
  );
  let reason = null;
  if (deadline !== undefined && now >= deadline) reason = "DEADLINE";
  else if (budgetExhausted) reason = "BUDGET";
  else if (noProgress) reason = "NO_PROGRESS";
  else if (revisions >= limit) reason = "REVISION_LIMIT";
  return {
    allowed: !reason,
    remaining: Math.max(0, limit - revisions),
    reason,
  };
}

/** Local acceptance is never permission to write back. Keep prior receipts
 * under their original digests, and issue a new receipt after any change. */
export function acceptance(input) {
  const checklist = evidenceChecklist(input);
  const counts = { passed: 0, failed: 0, missing: 0 };
  for (const item of checklist) counts[item.status]++;
  const cap = revisionCap(input);
  const current = !input.inspection || input.inspection.digest === input.digest;
  const passed =
    current && checklist.length > 0 && counts.passed === checklist.length;
  let action,
    reason = null;
  if (passed) action = "archive";
  else if (input.stopConfirmed === true) action = "unmet";
  else if (!cap.allowed) {
    action = "pause";
    reason = cap.reason;
  } else if (!current || !checklist.length || counts.missing) {
    action = "collect";
    reason = !current ? "STALE_EVIDENCE" : "MISSING_EVIDENCE";
  } else action = "revise";
  return {
    digest: input.digest,
    passed,
    archive: passed,
    action,
    reason,
    checklist,
    counts,
    revise:
      action === "revise"
        ? checklist.filter((c) => c.status === "failed").map((c) => c.id)
        : [],
  };
}
