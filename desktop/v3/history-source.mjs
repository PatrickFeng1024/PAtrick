// This client has no write, load or resume path. Only the host supplies the
// grant, checkpoints and native locators. Never forward RPC errors or stderr.
import { choiceLabel, resolveChoice, pairRisk } from "./decisions.mjs";
import { analysisPrompt } from "./transcript.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { delimiter, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import * as zlib from "node:zlib";

const hashJSON = (value, replacer) =>
  createHash("sha256").update(JSON.stringify(value, replacer)).digest("hex");
const digest = (...parts) => hashJSON(parts);
const validId = (s) => typeof s === "string" && /^[\w.:-]{1,512}$/.test(s);
const opaque = (s) => typeof s === "string" && s.length > 0 && s.length <= 4096;
const methods = new Set([
  "initialize",
  "account/read",
  "thread/list",
  "thread/turns/list",
  "thread/items/list",
]);

// Can also replace learning.mjs's local Limit so that failure() only exposes
// messages constructed by the host.
export class Limit extends Error {}
export class HistoryError extends Limit {
  constructor(stage, code, message) {
    super(message);
    this.stage = stage;
    this.code = code;
  }
}
function failure(stage, error) {
  if (error instanceof HistoryError) return error;
  const code = error?.code,
    info = error?.data?.codexErrorInfo ?? error?.codexErrorInfo;
  const why = (kind, message) => new HistoryError(stage, kind, message);
  if (code === "ENOENT") return why("MISSING", "未找到 Codex，请检查安装路径");
  if (code === -32601)
    return why(
      "UNSUPPORTED",
      "当前 Codex 不支持所需只读接口，请检查版本或导入导出文件",
    );
  if (code === -32602)
    return why("PARAMS", "Codex 不接受本次请求参数，请核对版本");
  if (code === "ETIMEDOUT" || error?.name === "TimeoutError" || code === 408)
    return why("TIMEOUT", "Codex 响应超时，请稍后重试");
  if (code === "EACCES" || code === "EPERM" || code === 403)
    return why("PERMISSION", "没有权限读取 Codex，请检查本机权限");
  if (
    code === 401 ||
    info === "unauthorized" ||
    /\b(not logged in|unauthenticated|login required|token expired)\b/i.test(
      error?.message,
    )
  )
    return why("LOGIN", "Codex 登录已失效，请重新登录");
  if (code === 429 || info === "rateLimitExceeded")
    return why("RATE_LIMIT", "Codex 暂时限流，请稍后重试");
  if (["EPIPE", "ECONNRESET", "ECONNREFUSED", "ENOTCONN"].includes(code))
    return why("CONNECTION", "Codex 连接已断开，请重试");
  return why(
    "UNKNOWN",
    stage === "account/read"
      ? "暂时无法核实 Codex 账号，请重试"
      : stage === "initialize"
        ? "暂时无法初始化 Codex，请重试"
        : "暂时无法读取 Codex 会话，请重试",
  );
}
function protocol(stage) {
  return new HistoryError(stage, "PROTOCOL", "Codex 返回的数据不完整，请重试");
}

export function codex(dir) {
  const env = {};
  for (const name of [
    "HOME",
    "USERPROFILE",
    "CODEX_HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "SystemRoot",
    "LOCALAPPDATA",
    "APPDATA",
  ])
    if (process.env[name]) env[name] = process.env[name];
  const paths = (process.env.PATH || "").split(delimiter).filter(isAbsolute);
  if (process.platform === "darwin")
    paths.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");
  env.PATH = [...new Set(paths)].join(delimiter);
  const child = spawn(
    process.env.PATRICK_CODEX_PATH || "codex",
    [
      "app-server",
      "--listen",
      "stdio://",
      "--forced-login-method",
      "chatgpt",
      "-c",
      "check_for_update_on_startup=false",
      "-c",
      "analytics.enabled=false",
      "--disable",
      "hooks",
      "--disable",
      "plugins",
      "--disable",
      "daemon_updates",
    ],
    { cwd: dir, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  let seq = 0,
    pending,
    closed,
    chunks = [],
    bytes = 0;
  function close(error) {
    if (closed) return;
    closed = failure(
      pending?.method ?? "initialize",
      error ?? { code: "EPIPE" },
    );
    pending?.reject(closed);
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill();
  }
  child.once("error", close).once("close", () => close());
  child.stdin.on("error", close);
  // One request at a time. Drain a huge response to the next JSONL
  // boundary without retaining it or losing the authenticated connection.
  const limit = 16 * 1024 * 1024;
  child.stdout.on("error", close).on("data", (chunk) => {
    for (let start = 0; start < chunk.length; ) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      bytes += part.length;
      if (bytes <= limit) chunks.push(part);
      else chunks.length = 0;
      if (end < 0) return;
      start = end + 1;
      const line =
        bytes <= limit ? Buffer.concat(chunks, bytes).toString("utf8") : null;
      chunks.length = 0;
      bytes = 0;
      if (line === null) {
        pending?.reject(
          new HistoryError(
            pending.method,
            "LIMIT",
            "Codex 单页超过读取上限，已跳过超大内容",
          ),
        );
        continue;
      }
      try {
        const packet = JSON.parse(line);
        if (packet.method && packet.id != null)
          return close(protocol(pending?.method));
        if (!pending || packet.id !== seq) continue;
        if (packet.error) pending.reject(failure(pending.method, packet.error));
        else if (!Object.hasOwn(packet, "result"))
          pending.reject(protocol(pending.method));
        else pending.resolve(packet.result);
      } catch {
        return close(protocol(pending?.method));
      }
    }
  });
  const send = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  async function request(method, params) {
    if (closed) throw closed;
    if (pending || !methods.has(method)) throw protocol("request");
    const timer = setTimeout(() => close({ code: "ETIMEDOUT" }), 20000);
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject, method };
        send({ id: ++seq, method, params });
      });
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }
  return {
    close,
    request,
    async initialize() {
      await request("initialize", {
        clientInfo: {
          name: "patrick_history",
          title: "PAtrick",
          version: "3.1.0",
        },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      send({ method: "initialized" });
    },
  };
}

async function rpc(client, signal, method, params) {
  signal?.throwIfAborted();
  try {
    return await client.request(method, params);
  } catch (e) {
    throw failure(method, e);
  } finally {
    signal?.throwIfAborted();
  }
}

async function accountInfo(client, signal) {
  const response = await rpc(client, signal, "account/read", {
    refreshToken: false,
  });
  const { account, userId, workspaceRouting } = response ?? {};
  if (!response || !Object.hasOwn(response, "account"))
    throw protocol("account/read");
  if (account?.type !== "chatgpt")
    throw new HistoryError(
      "account/read",
      "LOGIN",
      "请先用 ChatGPT 登录 Codex",
    );
  const workspace =
    workspaceRouting?.chatgptAccountId ?? account.workspaceName ?? null;
  if (
    (workspace !== null && !opaque(workspace)) ||
    (userId != null
      ? !validId(userId)
      : !opaque(account.email) || !account.email.trim())
  )
    throw new HistoryError(
      "account/read",
      "IDENTITY",
      "暂时无法核实 Codex 账号，请重试",
    );
  // v2 email is nullable. Prefer the same user/workspace key as codex.mjs.
  // Keep the old digest for peers that only report an email and a display name.
  return {
    key: userId
      ? digest("patrick-codex-v1", userId, workspace)
      : digest("Codex", account.email, workspace),
    userId,
    accountId: workspaceRouting?.chatgptAccountId,
  };
}
export async function identity(client) {
  return (await accountInfo(client)).key;
}

const sourceKinds = ["cli", "vscode", "appServer"];
// Both native adapters use local absolute paths only. Do not normalize an
// ambiguous hint into a different project or forward it to durable storage.
export function nativeDirectory(path) {
  if (
    typeof path !== "string" ||
    !path.isWellFormed() ||
    Buffer.byteLength(path) > 4096 ||
    !isAbsolute(path) ||
    path === "/" ||
    path.includes("//") ||
    /[\\\p{Cc}]|\/\.{1,2}(?:\/|$)/u.test(path)
  )
    return;
  return path.replace(/\/$/, "");
}

function interactive(t) {
  return (
    sourceKinds.includes(t.source) &&
    !t.parentThreadId &&
    !t.forkedFromId &&
    !t.attachedToThreadId &&
    !t.ephemeral &&
    !t.agentRole &&
    !t.agentNickname &&
    !/patrick|review|subagent|automation/i.test(t.originator || "")
  );
}
function belongs(value, owner) {
  return (
    (value.userId == null || value.userId === owner.userId) &&
    (value.accountId == null || value.accountId === owner.accountId) &&
    (value.ownerId == null || value.ownerId === owner.userId) &&
    (value.chatgptAccountId == null ||
      value.chatgptAccountId === owner.accountId) &&
    [value.role, value.author].every(
      (a) => a == null || ["user", "human", "owner"].includes(a),
    ) &&
    !value.automatic &&
    !value.injected &&
    !value.forwarded &&
    !value.quoted &&
    !value.truncated &&
    !value.delegated &&
    !value.replay &&
    value.ownerVerified !== false &&
    value.isOwner !== false
  );
}
function pageData(page, stage, cursor, limit) {
  if (
    !Array.isArray(page?.data) ||
    page.data.length > limit ||
    !(
      page.nextCursor === null ||
      (opaque(page.nextCursor) && page.nextCursor !== cursor)
    )
  )
    throw protocol(stage);
  return page.data;
}
function changed(freeze = false) {
  const error = new HistoryError(
    "thread/turns/list",
    "CHANGED",
    "Codex 会话有更新，暂时无法核实",
  );
  error.freeze = freeze;
  return error;
}
function missing() {
  return new HistoryError(
    "thread/turns/list",
    "REVISION",
    "Codex 会话缺少可复核的修订或完整内容",
  );
}
function itemLimit() {
  return new HistoryError(
    "thread/items/list",
    "LIMIT",
    "Codex 轮次超过读取上限，未收录该轮次",
  );
}
function localError(error) {
  if (
    !(error instanceof HistoryError) ||
    !["PROTOCOL", "UNKNOWN", "PARAMS", "CHANGED", "REVISION", "LIMIT"].includes(
      error.code,
    )
  )
    throw error;
  return error;
}
function status(turn, cutoff) {
  if (!validId(turn?.id)) return "gap";
  if (["interrupted", "failed", "inProgress"].includes(turn.status))
    return "skip";
  if (turn.status === "completed" && turn.completedAt == null) return "undated";
  if (
    turn.status !== "completed" ||
    !Number.isSafeInteger(turn.completedAt) ||
    turn.completedAt <= 0 ||
    (turn.startedAt != null &&
      (!Number.isSafeInteger(turn.startedAt) ||
        turn.startedAt > turn.completedAt))
  )
    return "gap";
  // The provider only promises whole seconds. Never admit the cutoff second.
  return turn.completedAt < Math.floor(cutoff / 1000) ? "read" : "skip";
}
const headers = (data) =>
  data.map((t) => [t?.id, t?.status, t?.startedAt, t?.completedAt]);

// Codex serializes maps such as collabAgentToolCall.agentsStates in
// arbitrary key order. Preserve all values, array order and exact strings.
function orderedKeys(_, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, value[k]]),
  );
}

// No mixed revision pages. For an absent revision, discard any item cache
// and compare two independent full snapshots (including the item bytes).
async function fullSnapshot(request, params, first, expected) {
  const full = { ...params, limit: first.data.length, itemsView: "full" };
  const a = await request("thread/turns/list", full);
  const data = pageData(a, "thread/turns/list", params.cursor, full.limit);
  if (data.some((t) => t?.itemsView !== "full" || !Array.isArray(t.items)))
    throw missing();
  if (
    digest(headers(first.data), first.nextCursor) !==
    digest(headers(data), a.nextCursor)
  )
    throw changed();
  const b = await request("thread/turns/list", full);
  pageData(b, "thread/turns/list", params.cursor, full.limit);
  const fingerprint = hashJSON([data, a.nextCursor], orderedKeys);
  if (
    fingerprint !== hashJSON([b.data, b.nextCursor], orderedKeys) ||
    a.itemsRevision !== b.itemsRevision
  )
    throw changed();
  // A Preview 10 locator may still match the original serialization.
  if (
    expected &&
    expected !== fingerprint &&
    expected !== digest(data, a.nextCursor) &&
    expected !== digest(b.data, b.nextCursor)
  )
    throw changed();
  return { data, fingerprint };
}

const itemPageSize = 40;
const maxItemPages = 64;
function beforeCutoff(value, cutoff) {
  return [value.startedAtMs, value.completedAtMs].every(
    (at) => at == null || (Number.isSafeInteger(at) && at > 0 && at < cutoff),
  );
}
function userText(content, owner, cutoff) {
  if (!Array.isArray(content) || !content.length) return;
  let bytes = 0,
    text = "";
  for (const part of content) {
    if (
      part?.type !== "text" ||
      !belongs(part, owner) ||
      part.outputDeferred ||
      !beforeCutoff(part, cutoff) ||
      [part.text_elements, part.textElements].some(
        (v) => v != null && (!Array.isArray(v) || v.length),
      ) ||
      typeof part.text !== "string" ||
      !part.text.isWellFormed()
    )
      return;
    bytes += Buffer.byteLength(part.text);
    if (bytes > 8192) return;
    text += part.text;
  }
  return text;
}

async function readItems(
  request,
  threadId,
  turn,
  owner,
  cutoff,
  embedded,
  trace,
) {
  const messages = new Map(),
    cursors = new Set();
  let skipped = 0,
    duplicates = 0;
  const accept = (entry) => {
    const { turnId, item } = entry ?? {};
    if (turnId !== turn.id || !item || typeof item.type !== "string")
      throw protocol("thread/items/list");
    if (trace && item.type === "agentMessage") {
      if (item.phase === "commentary") return;
      const { role, author, ...rest } = item;
      const valid =
        [role, author].every(
          (x) => x == null || x === "assistant" || x === "agent",
        ) &&
        (item.phase == null || item.phase === "final_answer") &&
        validId(item.id) &&
        belongs(entry, owner) &&
        belongs(rest, owner) &&
        !entry.outputDeferred &&
        !item.outputDeferred &&
        beforeCutoff(entry, cutoff) &&
        beforeCutoff(item, cutoff) &&
        typeof item.text === "string" &&
        item.text.isWellFormed() &&
        Buffer.byteLength(item.text) <= 65536;
      trace.push(valid ? { id: item.id, turnId, text: item.text } : null);
      return;
    }
    if (item.type !== "userMessage") return;
    const text = userText(item.content, owner, cutoff);
    if (
      !validId(item.id) ||
      !belongs(entry, owner) ||
      !belongs(item, owner) ||
      entry.outputDeferred ||
      item.outputDeferred ||
      !beforeCutoff(entry, cutoff) ||
      !beforeCutoff(item, cutoff) ||
      text == null
    ) {
      trace?.push(null);
      skipped++;
      return;
    }
    if (messages.has(item.id)) {
      if (messages.get(item.id).text !== text) throw changed();
      duplicates++;
      return;
    }
    if (messages.size >= 120) throw itemLimit();
    trace?.push({ user: item.id, turnId });
    messages.set(item.id, {
      threadId,
      turnId,
      itemId: item.id,
      text,
      at: turn.completedAt * 1000,
    });
  };
  if (embedded) {
    if (turn.items.length > maxItemPages * itemPageSize) throw itemLimit();
    for (const item of turn.items) accept({ item, turnId: turn.id });
  } else {
    let cursor = null,
      limit = itemPageSize;
    do {
      if (cursors.has(cursor)) throw protocol("thread/items/list");
      if (cursors.size >= maxItemPages) throw itemLimit();
      let page;
      for (;;) {
        try {
          page = await request("thread/items/list", {
            threadId,
            turnId: turn.id,
            limit,
            cursor,
            deferImages: true,
          });
          break;
        } catch (e) {
          if (e.code !== "LIMIT" || limit === 1) throw e;
          limit = Math.floor(limit / 2);
        }
      }
      cursors.add(cursor);
      for (const entry of pageData(page, "thread/items/list", cursor, limit))
        accept(entry);
      cursor = page.nextCursor;
    } while (cursor);
  }
  return { rows: [...messages.values()], skipped, duplicates };
}

function gap(error, binding, threadId, turnId) {
  const locator = threadId
    ? { binding, threads: [threadId], retry: true }
    : undefined;
  return {
    code: error.code,
    stage: error.stage,
    reason: error.message,
    threadId,
    turnId,
    locator,
  };
}
function seenKey(id) {
  return digest(id).slice(0, 32);
}

function revisionOf(page) {
  if (page.itemsRevision != null && !opaque(page.itemsRevision))
    throw missing();
  return page.itemsRevision ?? null;
}

async function readTurns(request, job, owner, state, checkpoint) {
  const { threads, binding } = state,
    threadId = threads[0];
  const cursor = checkpoint.turn ?? null;
  const params = {
    threadId,
    cursor,
    limit: [1, 2, 3, 4, 5].includes(checkpoint.pageSize)
      ? checkpoint.pageSize
      : 6,
    itemsView: "notLoaded",
    sortDirection: "asc",
    deferImages: true,
  };
  const load = () => request("thread/turns/list", params);
  let page = await load();
  let data = pageData(page, "thread/turns/list", cursor, params.limit);
  const tail = (t) =>
    status(t, job.cutoff) === "skip" &&
    (t.status === "inProgress" || t.status === "completed");
  const eligible = (t) => status(t, job.cutoff) === "read" && belongs(t, owner);
  // A thread revision covers the live suffix too. On the existing bounded
  // restart use independent full reads for each finished run. Its locator
  // is pinned to the run's bytes, never to a moving global revision.
  const frozen = checkpoint.frozen === true;
  const listedRevision = revisionOf(page);
  const revision = frozen ? null : listedRevision;
  if (Object.hasOwn(checkpoint, "revision") && checkpoint.revision !== revision)
    throw changed(data.some(tail) || !!page.nextCursor);

  let fingerprint, oversize;
  if (!revision && data.some((t) => status(t, job.cutoff) === "read")) {
    // Do not hydrate a whole mixed page to recover a single eligible turn.
    // Re-page the leading run and use its own continuation.
    const start = eligible(data[0]);
    const split = data.findIndex((t) => eligible(t) !== start);
    if (split > 0) {
      params.limit = split;
      page = await load();
      const prefix = pageData(page, "thread/turns/list", cursor, split);
      if (
        !page.nextCursor ||
        (revisionOf(page) !== null && !frozen) ||
        prefix.some((t) => eligible(t) !== start) ||
        digest(headers(prefix)) !== digest(headers(data.slice(0, split)))
      )
        throw changed();
      data = page.data;
    }
    if (start) {
      try {
        const snapshot = await fullSnapshot(
          request,
          params,
          page,
          checkpoint.fingerprint,
        );
        data = snapshot.data;
        fingerprint = snapshot.fingerprint;
      } catch (e) {
        if (e.code !== "LIMIT" || checkpoint.fingerprint) throw e;
        // Keep strict locators pinned to their original page boundary.
        if (data.length > 1)
          return readTurns(request, job, owner, state, {
            ...checkpoint,
            pageSize: Math.floor(data.length / 2),
          });
        oversize = e;
      }
    }
  }
  if (checkpoint.fingerprint && !fingerprint) throw changed();
  const visited = checkpoint.turnCursors ?? [];
  if (
    page.nextCursor &&
    (visited.includes(seenKey(page.nextCursor)) || visited.length >= 512)
  )
    throw protocol("thread/turns/list");

  const rows = [],
    gaps = [];
  let skipped = 0,
    duplicates = 0;
  const trace = job.context === true ? [] : null;
  const covered = new Map(checkpoint.covered ?? []);
  const unmatched = new Set(checkpoint.unmatched ?? []);
  for (const turn of data) {
    const disposition = status(turn, job.cutoff);
    if (!eligible(turn)) trace?.push(null);
    if (disposition === "undated") {
      // A start time or a later turn cannot attest to completion before
      // the grant cutoff. Never hydrate undated turns to guess the time.
      gaps.push(
        gap(
          new HistoryError(
            "thread/turns/list",
            "MISSING_TIME",
            "Codex 未记录轮次完成时间，无法核实是否在授权范围内",
          ),
          binding,
          threadId,
        ),
      );
      continue;
    }
    if (disposition === "gap") {
      gaps.push(gap(protocol("thread/turns/list"), binding, threadId));
      continue;
    }
    if (disposition === "skip" || !belongs(turn, owner)) {
      skipped++;
      continue;
    }
    try {
      if (oversize) throw oversize;
      if (!revision && !fingerprint) throw missing();
      const events = trace ? [] : null;
      const items = await readItems(
        request,
        threadId,
        turn,
        owner,
        job.cutoff,
        !!fingerprint,
        events,
      );
      const id = seenKey(turn.id),
        content = digest(items.rows);
      if (covered.has(id)) {
        trace?.push(null);
        if (covered.get(id) !== content) throw changed();
        unmatched.delete(id);
        duplicates += items.rows.length;
        continue;
      }
      if (rows.length + items.rows.length > 120) throw itemLimit();
      if (trace) {
        if (events.length) trace.push(...events);
        else trace.push(null);
      }
      covered.set(id, content);
      skipped += items.skipped;
      duplicates += items.duplicates;
      const locator = {
        binding,
        threadId,
        turn: cursor,
        revision,
        fingerprint,
        ...(params.limit < 6 && { pageSize: params.limit }),
        ...(frozen && { frozen }),
      };
      for (const row of items.rows) rows.push({ ...row, locator });
    } catch (error) {
      if (error.code === "CHANGED") throw error;
      trace?.push(null);
      gaps.push(gap(localError(error), binding, threadId, turn.id));
    }
  }
  if (revision || !fingerprint) {
    const verify = await load();
    const checked = pageData(verify, "thread/turns/list", cursor, params.limit);
    const checkedRevision = revisionOf(verify);
    // Frozen pages reach this check only for excluded runs. Confirm the
    // same turn IDs, boundary and exclusion on both header reads. A live
    // tail may finish outside the cutoff while we walk the prefix.
    const onlyTail =
      frozen &&
      !page.nextCursor &&
      !verify.nextCursor &&
      data.length &&
      checked.length === data.length &&
      data.every(
        (t, i) => tail(t) && tail(checked[i]) && t.id === checked[i].id,
      );
    if (
      !onlyTail &&
      ((frozen
        ? !oversize && checked.some(eligible)
        : checkedRevision !== revisionOf(page)) ||
        verify.nextCursor !== page.nextCursor ||
        digest(headers(checked)) !== digest(headers(data)))
    )
      throw changed(data.some(tail) || checked.some(tail) || !!page.nextCursor);
  }
  if (!page.nextCursor && unmatched.size)
    gaps.push(gap(changed(), binding, threadId));
  // Page cursors contain no assistant text. Verify the preceding page and
  // adjacency afresh when a short answer spans the page boundary.
  let open;
  if (trace) {
    const key = (t, id) => JSON.stringify([t, id]);
    const byId = new Map(rows.map((row) => [key(row.turnId, row.itemId), row]));
    const prior = checkpoint.prior;
    if (
      prior &&
      trace[0]?.user &&
      choiceLabel(byId.get(key(trace[0].turnId, trace[0].user))?.text || "")
    ) {
      const previous = await readTurns(request, job, owner, state, prior.page);
      if (
        previous.next?.turn !== cursor ||
        previous.next?.prior?.anchor !== prior.anchor
      )
        throw changed();
      open = previous.open;
    }
    let ambiguous = !!prior && trace[0]?.text != null;
    for (const event of trace) {
      if (!event) {
        open = null;
        ambiguous = false;
        continue;
      }
      if (!event.user) {
        ambiguous = ambiguous || !!open;
        open = event;
        continue;
      }
      const row = byId.get(key(event.turnId, event.user));
      const label = row && choiceLabel(row.text);
      if (open && !ambiguous && label) {
        const parsed = resolveChoice(open.text, label);
        if (!parsed.gap) {
          if (prior && event === trace[0])
            row.locator = { ...row.locator, prior };
          Object.defineProperty(row, "pair", {
            value: {
              question: open.text,
              selected: parsed.selected.body,
              answer: label,
              hash: digest(open.text),
              anchor: digest(threadId, open.turnId, open.id, open.text),
              risk: pairRisk(open.text),
            },
          });
        }
      }
      open = null;
      ambiguous = false;
    }
    if (ambiguous) open = null;
  }
  const next = page.nextCursor
    ? {
        ...state,
        turn: page.nextCursor,
        ...(open && {
          prior: {
            anchor: digest(threadId, open.turnId, open.id, open.text),
            page: {
              turn: cursor,
              revision,
              fingerprint,
              pageSize: params.limit,
              frozen,
            },
          },
        }),
        revision,
        turnCursors: [...visited, seenKey(page.nextCursor)],
        covered: [...covered],
        rechecked: checkpoint.rechecked,
        ...(checkpoint.pageSize && { pageSize: params.limit }),
        ...(frozen && { frozen }),
        unmatched: unmatched.size ? [...unmatched] : undefined,
      }
    : null;
  return {
    rows,
    skipped,
    duplicates,
    gaps,
    next,
    open,
    snapshotRef: digest(
      binding,
      threadId,
      cursor,
      revision ?? fingerprint,
      headers(data),
    ),
  };
}

async function readPage(request, job, owner, binding) {
  const pos = job.cursor ?? {};
  const visited = pos.listCursors ?? [];
  const seen = new Set(pos.seen ?? []);
  const result = { rows: [], skipped: 0, duplicates: 0, gaps: [], next: null };
  let threads = pos.threads,
    after = pos.after;
  const list = async (cursor, ids) => {
    const page = await request("thread/list", {
      archived: job.partition === "archive",
      sourceKinds,
      modelProviders: [],
      currentAccountOnly: true,
      useStateDbOnly: true,
      limit: 20,
      cursor,
      ...(ids ? { includedThreadIds: ids } : {}),
    });
    pageData(page, "thread/list", cursor, 20);
    return page;
  };
  let selected;
  const eligible = (t) =>
    interactive(t) &&
    belongs(t, owner) &&
    (t.archived == null || t.archived === (job.partition === "archive"));
  if (!threads?.length) {
    let page;
    try {
      page = await list(pos.list ?? null);
    } catch (error) {
      if (!pos.list) throw error;
      result.gaps.push({ ...gap(localError(error), binding), locator: pos });
      return result;
    }
    threads = [];
    for (const t of page.data) {
      if (!validId(t?.id))
        result.gaps.push(gap(protocol("thread/list"), binding));
      else if (!eligible(t)) result.skipped++;
      else if (seen.has(seenKey(t.id))) result.duplicates++;
      else {
        selected ??= t;
        seen.add(seenKey(t.id));
        threads.push(t.id);
      }
    }
    after = page.nextCursor;
    if (
      after &&
      (visited.includes(seenKey(after)) ||
        visited.length >= 512 ||
        seen.size >= 4096)
    ) {
      result.gaps.push(gap(protocol("thread/list"), binding));
      after = null;
    }
  }
  const threadId = threads[0];
  const listing = {
    binding,
    seen: [...seen],
    listCursors: !pos.threads && after ? [...visited, seenKey(after)] : visited,
  };
  const state = { ...listing, threads, after };
  result.next =
    threads.length > 1
      ? { ...state, threads: threads.slice(1) }
      : after
        ? { ...listing, list: after }
        : null;
  if (!threadId) return result;
  // A saved locator is a strict re-read, not permission to follow a new
  // revision. Also recheck current-account membership after a restart/move.
  const lookup =
    !!pos.threadId ||
    (pos.threads && !Object.hasOwn(pos, "after") && !pos.retry);
  if (pos.threads) {
    try {
      const page = await list(null, [threadId]);
      selected = page.data.find((t) => t?.id === threadId && eligible(t));
    } catch (error) {
      result.gaps.push(gap(localError(error), binding, threadId));
      return result;
    }
    if (!selected) {
      result.gaps.push(
        gap(
          new HistoryError(
            "thread/list",
            "MOVED",
            "Codex 会话已移动或暂时不可见",
          ),
          binding,
          threadId,
        ),
      );
      return result;
    }
  }
  let checkpoint = pos;
  for (;;) {
    try {
      const current = await readTurns(request, job, owner, state, checkpoint);
      // Visibility alone is insufficient for generated app-server input or
      // legacy imports. Keep these local until the host binds their author.
      const cwd = nativeDirectory(selected.cwd);
      if (current.rows.some((row) => analysisPrompt(row.text))) {
        result.skipped += current.rows.length;
        return result;
      }
      for (const row of current.rows) {
        if (
          selected.source === "appServer" ||
          selected.historyMode === "legacy"
        )
          row.ownerVerified = false;
        // Only the account-filtered listing can supply this host hint. Keep
        // it out of spreads, serialization, evidence and saved checkpoints.
        if (cwd) Object.defineProperty(row, "cwd", { value: cwd });
      }
      // A gap repair may encounter the same message again. Skip only the
      // committed bytes for this source/account. A changed text must reach
      // the host so it can invalidate the old evidence. Strict re-reads must
      // always return the original row for independent verification.
      const committed = new Map();
      if (!lookup && job.candidates?.length) {
        for (const c of job.candidates)
          committed.set(c.origin, c.messageHash ?? c.hash);
      }
      result.rows = current.rows.filter((row) => {
        const key = digest(
          "Codex",
          row.sourceRef ?? job.account,
          row.threadId,
          row.turnId,
          row.itemId,
        );
        return !committed.has(key) || committed.get(key) !== digest(row.text);
      });
      result.duplicates += current.rows.length - result.rows.length;
      result.skipped += current.skipped;
      result.duplicates += current.duplicates;
      result.gaps.push(...current.gaps);
      result.next = current.next ?? result.next;
      result.snapshotRef = current.snapshotRef;
      return result;
    } catch (error) {
      localError(error);
      if (error.code === "CHANGED" && !lookup && !checkpoint.rechecked) {
        // Discard the unverified slice. Walk from the head, comparing
        // previously committed turns by native ID and byte digest.
        checkpoint = {
          rechecked: true,
          frozen: error.freeze,
          covered: pos.covered,
          unmatched: pos.covered?.map(([id]) => id),
        };
        continue;
      }
      // A peer that cannot even honor the first page contract left no
      // safe checkpoint. A revision gap alone never fails the partition.
      if (error.code === "PROTOCOL" && !job.cursor && !result.next && !job.read)
        throw error;
      result.gaps.push(gap(error, binding, threadId));
      return result;
    }
  }
}

export async function threadPage(client, job, signal) {
  const { account, cutoff, partition, grantRev, batch, id, agent } = job;
  const binding = digest(
    "Codex",
    account,
    cutoff,
    partition,
    job.id,
    batch,
    job.agent,
  );
  const pos = job.cursor;
  const check = () => {
    signal?.throwIfAborted();
    if (
      job.status === "revoked" ||
      job.status === "cancelled" ||
      (job.source != null && job.source !== "Codex") ||
      !["active", "archive"].includes(partition) ||
      !Number.isSafeInteger(cutoff) ||
      cutoff <= 0 ||
      !/^[a-f0-9]{64}$/.test(account) ||
      account !== job.account ||
      cutoff !== job.cutoff ||
      partition !== job.partition ||
      id !== job.id ||
      agent !== job.agent ||
      grantRev !== job.grantRev ||
      batch !== job.batch ||
      (pos?.binding && pos.binding !== binding) ||
      (pos?.threads &&
        (!Array.isArray(pos.threads) ||
          !pos.threads.length ||
          !pos.threads.every(validId))) ||
      (pos?.threadId && pos.threads?.[0] !== pos.threadId)
    )
      throw new HistoryError(
        "grant",
        "AUTHORIZATION",
        "无法核实 Codex 来源和授权范围，请重新授权",
      );
  };
  const verify = async () => {
    check();
    const info = await accountInfo(client, signal);
    check();
    if (info.key !== account)
      throw new HistoryError(
        "account/read",
        "ACCOUNT_CHANGED",
        "Codex 账号已更换，请重新授权",
      );
    return info;
  };
  const request = async (method, params) => {
    check();
    const result = await rpc(client, signal, method, params);
    check();
    return result;
  };
  const owner = await verify();
  const page = await readPage(request, job, owner, binding);
  await verify();
  const partial = page.gaps[0]?.reason;
  for (const gap of page.gaps) gap.partition = partition;
  return { partition, ...page, partial, totalKnown: false };
}

// Local V3.2 catalog. The owner grants the local library, not all files
// reachable from a provider-supplied path. Do not open a rollout, parse
// session_index.jsonl (titles), or use thread/list (previews) for statistics.
const localStamp = (s) =>
  digest(
    ...[s.dev, s.ino, s.birthtimeNs, s.size, s.mtimeNs, s.ctimeNs].map(String),
  );
function safeNode(s, directory = false) {
  return (
    (directory ? s.isDirectory() : s.isFile() && s.nlink === 1n) &&
    (process.getuid == null ||
      (s.uid === BigInt(process.getuid()) && !(s.mode & 0o022n)))
  );
}
async function nodeStat(path, directory = false) {
  try {
    const s = await lstat(path, { bigint: true });
    if (safeNode(s, directory)) return s;
    throw new HistoryError("source", "UNSAFE", "无法核实 Codex 本机文件归属");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
function localAccount(s) {
  return digest("Codex-library", ...[s.dev, s.ino, s.birthtimeNs].map(String));
}
function ms(value) {
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  const time = value < 1e11 ? value * 1000 : value;
  return time <= 8640000000000000 ? time : null;
}

async function stateMetadata(root, lookup) {
  const file = join(root, "state_5.sqlite");
  const stat = await nodeStat(file);
  if (!stat) return;
  const check = async () => {
    for (const side of ["-wal", "-journal", "-shm"]) {
      const s = await nodeStat(file + side);
      if (s?.size && side === "-journal") throw changed();
    }
    const now = await nodeStat(file);
    // Check identity, not mtime. A checkpoint may update the main file
    // without replacing the database under our read transaction.
    if (
      !now ||
      now.dev !== stat.dev ||
      now.ino !== stat.ino ||
      now.birthtimeNs !== stat.birthtimeNs
    )
      throw changed();
  };
  await check();
  const url = pathToFileURL(file);
  // immutable=1 ignores committed WAL frames. Let SQLite pin a snapshot.
  url.search = "?mode=ro";
  const db = new DatabaseSync(url.href, {
    readOnly: true,
    allowExtension: false,
  });
  const threads = new Map();
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;BEGIN",
    );
    const sql = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name='threads'",
      )
      .get()?.sql;
    if (!/^create table /i.test(sql)) throw protocol("state");
    const cols = new Set(
      db
        .prepare("PRAGMA table_info(threads)")
        .all()
        .map((c) => c.name),
    );
    const field = (name) => (cols.has(name) ? name : "NULL");
    // updated_at is the native thread clock. Do not rank by file times or
    // an archive operation that also touched this clock.
    const query = db.prepare(`SELECT id, archived, source,
      ${field("agent_role")} agentRole, ${field("originator")} originator,
      ${field("agent_nickname")} agentNickname, ${field("parent_thread_id")} parentThreadId,
      ${field("forked_from_id")} forkedFromId, ${field("attached_to_thread_id")} attachedToThreadId,
      ${field("ephemeral")} ephemeral,
      ${field("archived_at")} archivedAt,
      coalesce(${field("last_activity_at")},${field("updated_at_ms")},${field("updated_at")}) activity
      FROM threads${lookup ? " WHERE id=?" : ""}`);
    for (const r of query.iterate(...(lookup ? [lookup] : []))) {
      if (!validId(r.id) || ![0, 1].includes(r.archived) || threads.has(r.id))
        throw protocol("state");
      const at = ms(r.activity);
      threads.set(r.id, {
        excluded: !interactive(r),
        nativeSource: r.source,
        archived: !!r.archived,
        at:
          r.archivedAt &&
          Math.floor(ms(r.archivedAt) / 1000) === Math.floor(at / 1000)
            ? null
            : at,
      });
    }
  } finally {
    db.close();
  }
  await check();
  return { threads, check };
}

const filename =
  /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-([\w-]{1,128})\.jsonl(\.zst)?$/;
async function catalog(root, signal, isInternal) {
  const sessions = [],
    gaps = [],
    paths = new Map();
  const base = await nodeStat(root, true);
  if (!base) return { sessions, gaps: [{ code: "MISSING" }], paths };
  const accountRef = localAccount(base);
  let state;
  try {
    state = await stateMetadata(root);
  } catch (e) {
    return {
      sessions,
      paths,
      gaps: [{ code: e.code === "CHANGED" ? "CHANGED" : "SCHEMA" }],
      unstable: e.code === "CHANGED",
    };
  }
  const seen = new Set();
  let unstable = false,
    partitions = 0;
  async function walk(dir, archived, depth) {
    signal?.throwIfAborted();
    const before = await nodeStat(dir, true);
    if (!before) return;
    if (!depth) partitions++;
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items) {
      signal?.throwIfAborted();
      const path = join(dir, item.name);
      try {
        if (
          item.isDirectory() &&
          depth < 3 &&
          (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(item.name)
        ) {
          await walk(path, archived, depth + 1);
          continue;
        }
        if (!/\.jsonl(?:\.zst)?$/.test(item.name)) continue;
        const match = filename.exec(item.name);
        if (!match) {
          gaps.push({ code: "IDENTITY", archived });
          continue;
        }
        const id = match[2];
        const meta = state?.threads.get(id);
        if (isInternal?.(id) || meta?.excluded) continue;
        if (state && !meta) {
          gaps.push({ code: "INDEX_LAG", archived });
          continue;
        }
        const file = await nodeStat(path);
        if (
          !file ||
          !file.size ||
          file.size > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          gaps.push({ code: "REVISION", archived });
          continue;
        }
        const entry = {
          id,
          accountRef,
          archived,
          at: meta?.at ?? null,
          nativeSource: meta?.nativeSource,
          sourceRev: localStamp(file),
          end: Number(file.size),
          compressed: !!match[3],
        };
        sessions.push(entry);
        seen.add(id);
        paths.set(entry.sourceRev, path);
      } catch (e) {
        signal?.throwIfAborted();
        gaps.push({ code: e.code === "UNSAFE" ? "UNSAFE" : "READ", archived });
      }
    }
    const after = await nodeStat(dir, true);
    if (!after || localStamp(before) !== localStamp(after)) unstable = true;
  }
  for (const [name, archived] of [
    ["sessions", false],
    ["archived_sessions", true],
  ]) {
    try {
      await walk(join(root, name), archived, 0);
    } catch {
      signal?.throwIfAborted();
      gaps.push({ code: "UNSAFE", archived });
    }
  }
  if (!partitions) gaps.push({ code: "MISSING" });
  if (state) {
    for (const [id, r] of state.threads)
      if (!r.excluded && !seen.has(id) && !isInternal?.(id))
        gaps.push({ code: "INDEX_LAG", archived: r.archived });
    await state.check().catch(() => {
      unstable = true;
    });
  }
  return {
    sessions,
    gaps,
    paths,
    unstable,
    stamp: digest(accountRef, sessions),
  };
}

async function* blocks(handle, start, end, signal) {
  for (let offset = start; offset < end; ) {
    signal?.throwIfAborted();
    const length = Math.min(65536, end - offset);
    const data = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(data, 0, length, offset);
    if (!bytesRead) throw changed();
    offset += bytesRead;
    yield data.subarray(0, bytesRead);
  }
}
async function prefixHash(handle, end, signal) {
  const hash = createHash("sha256");
  for await (const data of blocks(handle, 0, end, signal)) hash.update(data);
  return hash.digest("hex");
}

export function codexHistorySource({
  home,
  root = home
    ? join(home, ".codex")
    : process.env.CODEX_HOME || join(homedir(), ".codex"),
  isInternal,
} = {}) {
  let paths = new Map();
  const list = async ({ signal } = {}) => {
    if (!isAbsolute(root)) throw protocol("source");
    const { paths: files, ...result } = await catalog(root, signal, isInternal);
    paths = files;
    return result;
  };
  return {
    list,
    async readRange(entry, options) {
      const { cursor, signal, scanJsonl, proof } = options;
      const source = await nodeStat(root, true);
      if (
        !source ||
        localAccount(source) !== entry.accountRef ||
        isInternal?.(entry.id)
      )
        throw new HistoryError(
          "grant",
          "ACCOUNT_CHANGED",
          "Codex 资料库已变化",
        );
      let path = paths.get(entry.sourceRev);
      if (entry.nativeSource) {
        // The rollout inode alone cannot vouch for the current source after
        // an index change (e.g. reclassified as a fork or internal session).
        const state = await stateMetadata(root, entry.id);
        const meta = state?.threads.get(entry.id);
        if (!meta || meta.excluded || meta.nativeSource !== entry.nativeSource)
          throw changed();
      }
      const current = path && (await nodeStat(path));
      if (!current || localStamp(current) !== entry.sourceRev) {
        const page = await list({ signal });
        const matches = page.sessions.filter(
          (r) => r.id === entry.id && r.accountRef === entry.accountRef,
        );
        const match =
          matches.find((r) => r.sourceRev === entry.sourceRev) ??
          (matches.length === 1 && proof ? matches[0] : null);
        if (!match || page.unstable || match.compressed !== entry.compressed)
          throw changed();
        path = paths.get(match.sourceRev);
      }
      // Recheck every path component before opening. No symlinks, devices,
      // hard links or alternate paths from metadata are permitted.
      const parts = path.slice(root.length + 1).split(/[\\/]/);
      let parent = root;
      for (const part of parts.slice(0, -1)) {
        parent = join(parent, part);
        if (!(await nodeStat(parent, true))) throw changed();
      }
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat({ bigint: true });
        if (!safeNode(stat) || stat.size < BigInt(entry.end)) throw changed();
        const moved = localStamp(stat) !== entry.sourceRev;
        if (moved && (!proof || proof.end !== entry.end)) throw changed();
        if (
          proof &&
          (proof.end > entry.end ||
            (await prefixHash(handle, proof.end, signal)) !== proof.digest)
        )
          throw changed();
        const start = entry.compressed ? 0 : (cursor?.offset ?? 0);
        const input = blocks(handle, start, entry.end, signal);
        const scan = (stream) =>
          scanJsonl(stream, {
            // Avoid repeatedly decoding or hashing a large native session.
            // Keep the row cap and original page layout for legacy pins.
            ...((entry.compressed || !entry.archived) && entry.nativeSource
              ? { maxBytes: 12 * 1024 * 1024 }
              : {}),
            ...options,
            start,
            // A seek skips the session header. Supply a separate bounded
            // prefix from the same checked descriptor for this read only.
            header:
              start && entry.nativeSource
                ? blocks(handle, 0, start, signal)
                : null,
            expectedId: entry.id,
            expectedSource: entry.nativeSource,
            compressed: entry.compressed,
          });
        let result;
        if (entry.compressed) {
          if (!zlib.createZstdDecompress) throw missing();
          const decoder = zlib.createZstdDecompress();
          // A page may end long before the frame. Join the producer before
          // closing its file descriptor, even on abort or early return.
          const producer = pipeline(input, decoder, { signal }).catch(
            (error) => error,
          );
          let producerError;
          try {
            result = await scan(decoder.iterator({ destroyOnReturn: false }));
          } finally {
            decoder.destroy();
            producerError = await producer;
          }
          if (producerError && !result.next && !result.internal)
            throw producerError;
        } else result = await scan(input);
        // A live JSONL can grow while other sessions take their turn.
        // Pin the authorized byte range on the first successful read;
        // only a revalidated prefix may be reopened after an append.
        if (
          result.gaps.every((g) => g.code === "TAIL") &&
          (!result.next || (!entry.archived && !entry.compressed))
        )
          result.proof =
            proof?.end === entry.end
              ? proof
              : {
                  end: entry.end,
                  digest: await prefixHash(handle, entry.end, signal),
                };
        const after = await nodeStat(path);
        if (!after) throw changed();
        if (localStamp(after) !== localStamp(stat)) {
          // An active client can append during the read itself. Accept only
          // growth of this exact file, with a previously pinned prefix.
          if (
            entry.archived ||
            entry.compressed ||
            proof?.end !== entry.end ||
            stat.ino !== after.ino ||
            stat.dev !== after.dev ||
            after.size <= stat.size ||
            (await prefixHash(handle, entry.end, signal)) !== proof.digest
          )
            throw changed();
          const stable = await nodeStat(path);
          if (!stable || localStamp(stable) !== localStamp(after))
            throw changed();
        }
        if (
          localStamp(await handle.stat({ bigint: true })) !== localStamp(after)
        )
          throw changed();
        return result;
      } finally {
        await handle.close();
      }
    },
  };
}
