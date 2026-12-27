// This client has no write, load or resume path. Only the host supplies the
// grant, checkpoints and native locators. Never forward RPC errors or stderr.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { delimiter, isAbsolute } from "node:path";

const digest = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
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
    buffer = "";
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
  child.stdout
    .on("error", close)
    .setEncoding("utf8")
    .on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > 16 * 1024 * 1024)
        return close(protocol(pending?.method));
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        try {
          const packet = JSON.parse(line);
          if (packet.method && packet.id != null)
            return close(protocol(pending?.method));
          if (!pending || packet.id !== seq) continue;
          if (packet.error)
            pending.reject(failure(pending.method, packet.error));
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
          version: "3.0.0",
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
function changed() {
  return new HistoryError(
    "thread/turns/list",
    "CHANGED",
    "Codex 会话有更新，暂时无法核实",
  );
}
function missing() {
  return new HistoryError(
    "thread/turns/list",
    "REVISION",
    "Codex 会话缺少可复核的修订或完整内容",
  );
}
function localError(error) {
  if (
    !(error instanceof HistoryError) ||
    !["PROTOCOL", "UNKNOWN", "PARAMS", "CHANGED", "REVISION"].includes(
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

// No mixed revision pages. For an absent revision, discard any item cache
// and compare two independent full snapshots (including the item bytes).
async function fullSnapshot(request, params, first) {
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
  const fingerprint = digest(data, a.nextCursor);
  if (
    fingerprint !== digest(b.data, b.nextCursor) ||
    a.itemsRevision !== b.itemsRevision
  )
    throw changed();
  return { data, fingerprint };
}

async function readItems(request, threadId, turn, owner, cutoff, embedded) {
  const messages = new Map(),
    cursors = new Set();
  let skipped = 0,
    duplicates = 0;
  const accept = (entry) => {
    const { turnId, item } = entry ?? {};
    if (turnId !== turn.id || !item || typeof item.type !== "string")
      throw protocol("thread/items/list");
    if (item.type !== "userMessage") return;
    const input = item.content?.[0];
    if (
      !validId(item.id) ||
      !belongs(entry, owner) ||
      !belongs(item, owner) ||
      entry.outputDeferred ||
      !Array.isArray(item.content) ||
      item.content.length !== 1 ||
      input?.type !== "text" ||
      !belongs(input, owner) ||
      [input.text_elements, input.textElements].some(
        (v) => v != null && (!Array.isArray(v) || v.length),
      ) ||
      typeof input.text !== "string" ||
      !input.text.isWellFormed() ||
      Buffer.byteLength(input.text) > 8192 ||
      [
        entry.startedAtMs,
        entry.completedAtMs,
        item.startedAtMs,
        item.completedAtMs,
      ].some(
        (at) =>
          at != null && (!Number.isSafeInteger(at) || at <= 0 || at >= cutoff),
      )
    ) {
      skipped++;
      return;
    }
    if (messages.has(item.id)) {
      if (messages.get(item.id).text !== input.text) throw changed();
      duplicates++;
      return;
    }
    if (messages.size >= 120) throw protocol("thread/items/list");
    messages.set(item.id, {
      threadId,
      turnId,
      itemId: item.id,
      text: input.text,
      at: turn.completedAt * 1000,
    });
  };
  if (embedded) {
    for (const item of turn.items) accept({ item, turnId: turn.id });
  } else {
    let cursor = null;
    do {
      if (cursors.has(cursor) || cursors.size >= 64)
        throw protocol("thread/items/list");
      cursors.add(cursor);
      const page = await request("thread/items/list", {
        threadId,
        turnId: turn.id,
        limit: 40,
        cursor,
        deferImages: true,
      });
      for (const entry of pageData(page, "thread/items/list", cursor, 40))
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

async function readTurns(request, job, owner, state, checkpoint) {
  const { threads, binding } = state,
    threadId = threads[0];
  const cursor = checkpoint.turn ?? null;
  const params = {
    threadId,
    cursor,
    limit: 6,
    itemsView: "notLoaded",
    sortDirection: "asc",
    deferImages: true,
  };
  const load = () => request("thread/turns/list", params);
  let page = await load();
  let data = pageData(page, "thread/turns/list", cursor, params.limit);
  const revision = page.itemsRevision ?? null;
  if (revision !== null && !opaque(revision)) throw missing();
  if (Object.hasOwn(checkpoint, "revision") && checkpoint.revision !== revision)
    throw changed();

  let fingerprint;
  if (!revision && data.some((t) => status(t, job.cutoff) === "read")) {
    // Do not hydrate a whole mixed page to recover a single eligible turn.
    // Re-page the leading run and use its own continuation.
    const eligible = (t) =>
      status(t, job.cutoff) === "read" && belongs(t, owner);
    const start = eligible(data[0]);
    const split = data.findIndex((t) => eligible(t) !== start);
    if (split > 0) {
      params.limit = split;
      page = await load();
      const prefix = pageData(page, "thread/turns/list", cursor, split);
      if (
        !page.nextCursor ||
        page.itemsRevision != null ||
        digest(headers(prefix)) !== digest(headers(data.slice(0, split)))
      )
        throw changed();
      data = page.data;
    }
    if (start) {
      const snapshot = await fullSnapshot(request, params, page);
      data = snapshot.data;
      fingerprint = snapshot.fingerprint;
      if (checkpoint.fingerprint && checkpoint.fingerprint !== fingerprint)
        throw changed();
    }
  }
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
  const covered = new Map(checkpoint.covered ?? []);
  const unmatched = new Set(checkpoint.unmatched ?? []);
  for (const turn of data) {
    const disposition = status(turn, job.cutoff);
    if (disposition === "gap") {
      gaps.push(gap(protocol("thread/turns/list"), binding, threadId));
      continue;
    }
    if (disposition === "skip" || !belongs(turn, owner)) {
      skipped++;
      continue;
    }
    try {
      if (!revision && !fingerprint) throw missing();
      const items = await readItems(
        request,
        threadId,
        turn,
        owner,
        job.cutoff,
        !!fingerprint,
      );
      const id = seenKey(turn.id),
        content = digest(items.rows);
      if (covered.has(id)) {
        if (covered.get(id) !== content) throw changed();
        unmatched.delete(id);
        duplicates += items.rows.length;
        continue;
      }
      if (rows.length + items.rows.length > 120)
        throw protocol("thread/items/list");
      covered.set(id, content);
      skipped += items.skipped;
      duplicates += items.duplicates;
      const locator = {
        binding,
        threadId,
        turn: cursor,
        revision,
        fingerprint,
      };
      for (const row of items.rows) rows.push({ ...row, locator });
    } catch (error) {
      if (error.code === "CHANGED") throw error;
      gaps.push(gap(localError(error), binding, threadId, turn.id));
    }
  }
  if (revision || !fingerprint) {
    const verify = await load();
    if (
      (verify.itemsRevision ?? null) !== revision ||
      verify.nextCursor !== page.nextCursor ||
      digest(
        headers(pageData(verify, "thread/turns/list", cursor, params.limit)),
      ) !== digest(headers(data))
    )
      throw changed();
  }
  if (!page.nextCursor && unmatched.size)
    gaps.push(gap(changed(), binding, threadId));
  const next = page.nextCursor
    ? {
        ...state,
        turn: page.nextCursor,
        revision,
        turnCursors: [...visited, seenKey(page.nextCursor)],
        covered: [...covered],
        rechecked: checkpoint.rechecked,
        unmatched: unmatched.size ? [...unmatched] : undefined,
      }
    : null;
  return {
    rows,
    skipped,
    duplicates,
    gaps,
    next,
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
      if (selected.source === "appServer" || selected.historyMode === "legacy")
        for (const row of current.rows) row.ownerVerified = false;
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
