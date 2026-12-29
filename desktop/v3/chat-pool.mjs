import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

// Verify the negotiated roots as a set, never by count or by basename.
export function sameDirectories(received, expected) {
  return (
    Array.isArray(received) &&
    received.length === expected.length &&
    new Set(received).size === expected.length &&
    expected.every((path) => received.includes(path))
  );
}

export const containsPath = (base, path) => {
  const r = relative(base, path);
  return !isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep);
};

// Pin every root and the executable before starting the child. Recheck the
// identities after handshake, before a write and before handling a tool.
export async function pinSessionPaths(cwd, extra, binaries, isolation) {
  if (!Array.isArray(extra)) throw isolation();
  const paths = [cwd, ...extra];
  try {
    const pins = [];
    for (const [i, path] of [...paths, ...binaries].entries()) {
      const directory = i < paths.length;
      if (
        !isAbsolute(path) ||
        resolve(path) !== path ||
        (await realpath(path)).normalize() !== path.normalize() ||
        (directory &&
          (containsPath(path, homedir()) ||
            paths
              .slice(0, i)
              .some((p) => containsPath(p, path) || containsPath(path, p)))) ||
        (!directory && paths.some((p) => containsPath(p, path)))
      )
        throw isolation();
      const fingerprint = async () => {
        const s = await lstat(path, { bigint: true });
        if (
          !(directory ? s.isDirectory() : s.isFile()) ||
          (await realpath(path)).normalize() !== path.normalize()
        )
          throw isolation();
        return [
          s.dev,
          s.ino,
          s.birthtimeNs,
          ...(directory ? [] : [s.ctimeNs, s.size]),
        ].join(":");
      };
      pins.push({ fingerprint, identity: await fingerprint() });
    }
    return {
      identities: pins.slice(0, paths.length).map((p) => p.identity),
      async verify() {
        for (const p of pins)
          if ((await p.fingerprint().catch(() => null)) !== p.identity)
            throw isolation();
      },
    };
  } catch {
    throw isolation();
  }
}

export function versionAtLeast(value, minimum) {
  if (typeof value !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value))
    return false;
  const parts = value.split(".").map(Number);
  for (const [index, part] of minimum.split(".").entries()) {
    if (parts[index] !== Number(part)) return parts[index] > Number(part);
  }
  return true;
}

// Image bytes only. Native adapters never accept a path, URL or file handle
// from the renderer. The picker separately authenticates the selection.
export function nativeImage(file) {
  const { name, mimeType, data } = file ?? {};
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 255 ||
    /^[.]|[\\/:?#\p{Cc}\p{Cf}]/u.test(name) ||
    Object.keys(file).some(
      (k) => !["name", "mimeType", "data", "type"].includes(k),
    ) ||
    (file.type != null && file.type !== "image") ||
    typeof data !== "string" ||
    !data.length ||
    data.length > 8 * 1024 * 1024 ||
    !/^[a-z0-9+/]+={0,2}$/i.test(data)
  )
    return;
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) return;
  const head = bytes.subarray(0, 12).toString("hex");
  if (
    (mimeType === "image/png" && head.startsWith("89504e470d0a1a0a")) ||
    (mimeType === "image/jpeg" && head.startsWith("ffd8ff")) ||
    (mimeType === "image/webp" && /^52494646.{8}57454250$/.test(head))
  )
    return { type: "image", mimeType, data };
}

// Keep at most four work-bound connections. An idle eviction may only
// resume that work's original session; never transplant a process.
export function sessionPool(open, limit = 4) {
  const byId = new Map();
  const retiring = new Set();
  function discard(id) {
    const entry = byId.get(id);
    if (!entry) return;
    byId.delete(id);
    const result = entry.session?.close();
    if (!result?.then) return;
    const closed = Promise.resolve(result).finally(() =>
      retiring.delete(closed),
    );
    retiring.add(closed);
    closed.catch(() => {});
    return closed;
  }
  async function take(work, signal, context = {}) {
    const { id, agent, sessionId, model, effort, account, permission, copy } =
      work;
    const cwd = copy?.cwd ?? work.cwd ?? work.roots?.[0];
    const additionalDirectories = copy
      ? []
      : (work.roots ?? []).filter((p) => p !== cwd);
    if (!cwd || (!copy && !work.roots.includes(cwd)))
      throw Error("工作目录未经授权");
    const binding = JSON.stringify([
      agent,
      model,
      effort,
      account,
      permission,
      cwd,
      copy?.cwdId,
      additionalDirectories,
      work.ids,
      work.projectRev,
      work.contextRev,
    ]);
    let previous = byId.get(id),
      retiringSlot;
    if (previous?.busy) throw Error("上一轮尚未结束");
    if (
      previous &&
      (previous.binding !== binding ||
        previous.session?.sessionId !== sessionId)
    ) {
      retiringSlot = discard(id);
      previous = null;
    }
    if (!previous && byId.size >= limit) {
      const idle = [...byId].find(
        ([, e]) =>
          !e.busy && e.session?.sessionId && e.session.canResume !== false,
      );
      if (!idle) throw Error("四个会话都在使用，请在其他工作结束后再试");
      retiringSlot = discard(idle[0]);
    }
    const e = previous ?? { binding };
    byId.delete(id);
    byId.set(id, e);
    e.busy = true;
    try {
      if (retiringSlot) await retiringSlot;
      signal.throwIfAborted();
      if (byId.get(id) !== e) throw Error("连接已过期");
      if (!e.session)
        e.session = await open(agent, {
          cwd,
          additionalDirectories,
          model,
          effort,
          account,
          workId: work.nativeVersion === 2 ? id : undefined,
          version: work.providerVersion,
          readOnly: permission === "readOnly",
          sessionId,
          signal,
          ...(!sessionId && context.developerInstructions
            ? { developerInstructions: context.developerInstructions }
            : {}),
        });
      if (
        !e.session?.sessionId ||
        (sessionId && e.session.sessionId !== sessionId)
      )
        throw Error("无法核对会话身份，请保留原对话重新连接");
      if (byId.get(id) !== e) {
        await e.session.close();
        throw Error("连接已过期");
      }
      if (
        additionalDirectories.length &&
        e.session.capabilities &&
        e.session.capabilities.directories !== true
      )
        throw Error("此端无法核对全部项目目录，已阻止发送");
      signal.throwIfAborted();
      return e.session;
    } catch (err) {
      if (byId.get(id) === e) await discard(id);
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
    async close() {
      for (const id of byId.keys()) discard(id);
      await Promise.allSettled([...retiring]);
    },
  };
}
