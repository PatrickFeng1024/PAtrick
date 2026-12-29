// Host-generated, workspace-relative names only. Never persist absolute paths.
import {
  constants,
  openSync,
  closeSync,
  lstatSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  readdirSync,
  fsyncSync,
} from "node:fs";
import { isUtf8 } from "node:buffer";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { hash } from "./journal.mjs";
import { validScope } from "./cognitive-markdown.mjs";

const cap = 8 * 1024 * 1024;
const stat = (p) => lstatSync(p, { throwIfNoEntry: false, bigint: true });
const identity = (s) => [s.dev, s.ino, s.birthtimeNs].join(":");
const stamp = (s) => s && [identity(s), s.ctimeNs, s.size, s.nlink].join(":");
function check(ok) {
  if (!ok) throw Error("COGNITIVE_FILE_CHANGED · 目录、文件类型或原稿已变化");
}
export function scopeDirectory(scope) {
  check(validScope(scope));
  return (
    "workspace/cognitive/" +
    (scope === "global"
      ? "global"
      : scope.split("/")[0] + "-" + hash(scope).slice(0, 24))
  );
}
export function topicPath({ scope, kind, topic }) {
  const name =
    Array.from(
      topic
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_-]+/gu, "-"),
    )
      .slice(0, 38)
      .join("") || "item";
  return (
    scopeDirectory(scope) +
    "/" +
    (kind === "memory" ? "memory" : "judgments") +
    "/" +
    name +
    "-" +
    hash(topic).slice(0, 16) +
    ".md"
  );
}
export function cognitiveFiles(ctx) {
  const canonical =
    process.platform === "win32" ? realpathSync : realpathSync.native;
  const base = canonical(ctx.dir);
  check(stat(ctx.dir)?.isDirectory());
  const ids = new Map([["", identity(stat(base))]]);
  function directory(rel, create = false) {
    const root = stat(ctx.dir);
    check(
      root?.isDirectory() &&
        identity(root) === ids.get("") &&
        (ctx.dir === base || canonical(ctx.dir) === base),
    );
    let path = base,
      prefix = "";
    for (const part of rel.split("/")) {
      check(part && part !== "." && part !== ".." && !/[\\:\0]/.test(part));
      path = join(path, part);
      prefix = prefix ? prefix + "/" + part : part;
      let s = stat(path);
      if (!s && !create && !ids.has(prefix)) return null;
      if (!s && create && !ids.has(prefix)) {
        check(canonical(dirname(path)) === dirname(path));
        mkdirSync(path, { mode: 0o700 });
        s = stat(path);
      }
      check(
        s?.isDirectory() &&
          (!ids.has(prefix) || identity(s) === ids.get(prefix)),
      );
      if (!ids.has(prefix)) ids.set(prefix, identity(s));
    }
    // Each ancestor was pinned by lstat. Resolve the whole chain once before
    // returning it, and before any creation in the loop above.
    check(canonical(path) === path);
    return path;
  }
  function target(rel, create = false) {
    const parts = rel.split("/"),
      name = parts.pop();
    check(
      ["workspace", "twin-private"].includes(parts[0]) &&
        name &&
        name !== ".." &&
        name !== "." &&
        !/[\\:\0]/.test(name),
    );
    const dir = directory(parts.join("/"), create);
    return dir ? join(dir, name) : null;
  }
  function read(rel) {
    const path = target(rel);
    const before = path && stat(path);
    if (!before) return { text: "", digest: null };
    check(before.isFile() && before.nlink === 1n && before.size <= cap);
    const fd = openSync(
      path,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW || 0) |
        (constants.O_NONBLOCK || 0),
    );
    try {
      check(stamp(before) === stamp(fstatSync(fd, { bigint: true })));
      const bytes = readFileSync(fd);
      check(
        isUtf8(bytes) &&
          BigInt(bytes.length) === before.size &&
          stamp(stat(target(rel))) === stamp(before),
      );
      return { text: bytes.toString("utf8"), digest: hash(bytes) };
    } finally {
      closeSync(fd);
    }
  }
  function list(rel) {
    const dir = directory(rel);
    if (!dir) return [];
    const names = readdirSync(dir);
    directory(rel);
    return names
      .filter((x) => /\.md$/i.test(x))
      .map((name) => rel + "/" + name);
  }
  function write(paths, size, fn, essential = false) {
    if (ctx.db.error) throw Error("资料库只读");
    if (!ctx.budget) return fn();
    return ctx.budget.files(paths, size, fn, { essential });
  }
  async function remove(rel, expected) {
    const path = target(rel);
    if (!path || !stat(path)) return;
    return write(
      [path],
      0,
      () => {
        check(read(rel).digest === expected);
        unlinkSync(target(rel));
      },
      true,
    );
  }
  // Reserve before journaling an intent. Re-open and compare the destination
  // inside the reservation, immediately before rename, without yielding.
  async function replace(
    rel,
    text,
    expected,
    { intent, verify, snapshot, essential = false, tempId = randomUUID() } = {},
  ) {
    const path = target(rel, true);
    const temp =
      rel.slice(0, rel.lastIndexOf("/") + 1) + "." + hash(tempId) + ".tmp";
    const tmp = target(temp),
      paths = [path, tmp];
    let bytes = Buffer.byteLength(text);
    check(bytes <= cap);
    if (snapshot) {
      paths.push(target(snapshot.path, true));
      bytes += Buffer.byteLength(snapshot.text);
    }
    return write(
      paths,
      bytes,
      async () => {
        check(read(rel).digest === expected);
        await intent?.();
        if (snapshot) {
          writeFileSync(target(snapshot.path), snapshot.text, {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          check(read(snapshot.path).digest === hash(snapshot.text));
        }
        writeFileSync(target(temp), text, {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
        try {
          await verify?.();
          check(
            read(temp).digest === hash(text) && read(rel).digest === expected,
          );
          renameSync(target(temp), target(rel));
          if (process.platform !== "win32") {
            const fd = openSync(
              directory(rel.slice(0, rel.lastIndexOf("/"))),
              constants.O_RDONLY |
                (constants.O_DIRECTORY || 0) |
                (constants.O_NOFOLLOW || 0),
            );
            try {
              fsyncSync(fd);
            } finally {
              closeSync(fd);
            }
          }
          check(read(rel).digest === hash(text));
        } finally {
          if (stat(tmp) && read(temp).digest === hash(text))
            unlinkSync(target(temp));
        }
      },
      essential,
    );
  }
  return { read, list, replace, remove };
}
