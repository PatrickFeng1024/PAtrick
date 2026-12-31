// Foreground Codex v2. Keep the native thread, never a shell or a second
// copy of the dialogue. The caller owns the lease on the authorized copy.
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { constants, promises as fs, unlinkSync } from "node:fs";
import os from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  resolve,
  sep,
} from "node:path";
import { createRPC } from "./chat-rpc.mjs";
import { codexInput, codexDispatches } from "./codex-session.mjs";
import {
  pinSessionPaths,
  sameDirectories,
  versionAtLeast,
  containsPath,
} from "./chat-pool.mjs";
import { windowUsage } from "./chat-flow.mjs";

class ChatError extends Error {}
const error = (code, message) =>
  Object.assign(new ChatError(message), { code });
const isolation = () => error("ISOLATION", "无法核实 Codex 工作目录或隔离权限");
const protocol = () => error("PROTOCOL", "Codex 会话回执无法核实");
const offline = () => error("OFFLINE", "Codex 连接已关闭，请核对原会话");
const wrongModel = () => error("MODEL", "Codex 未确认所选模型或服务等级");
const cancelled = () =>
  Object.assign(error("ABORT_ERR", "Codex 本轮已停止"), {
    name: "AbortError",
    cancelled: true,
  });
const id = (s) => typeof s === "string" && /^[\w.:-]{1,160}$/.test(s);
const valid = (s) =>
  typeof s === "string" && s.isWellFormed() && s.trim() && !s.includes("\0");
const hash = (...v) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const empty = (v) => Array.isArray(v) && v.length === 0;

function remote(e) {
  if (e instanceof ChatError) return e;
  const info = e?.codexErrorInfo ?? e?.data?.codexErrorInfo;
  if (
    [
      "usageLimitExceeded",
      "apiKeySpendLimitExceeded",
      "projectSpendLimitExceeded",
      "organizationSpendLimitExceeded",
      "gatewaySpendLimitExceeded",
    ].includes(info)
  )
    return error("QUOTA", "Codex 可用额度已耗尽");
  if (info === "rateLimitExceeded")
    return error("RATE_LIMIT", "Codex 暂时限流");
  if (info === "unauthorized") return error("LOGIN", "请重新登录 Codex");
  if (e?.code === "ETIMEDOUT") return error("TIMEOUT", "Codex 会话回执超时");
  return error("CODEX", "Codex 未完成本轮，请核对原会话");
}

// The server can persist only its own private state. Native shells, project
// configuration, personal profiles, plugins and extra working roots stay out.
// The only exception for the installed CLI is read-only file authentication.
const profile = String.raw`(version 1)
(allow default)
(deny file-write* file-read-data process-exec appleevent-send)
(allow file-read-data
 (regex #"^/(opt/homebrew|usr/local)/Cellar/[^/]+/[^/]+/lib/[^/]+[.]dylib$")
 (literal "/") (literal "/dev/random") (literal "/dev/urandom")
 (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")
 (subpath "/Library/Apple") (subpath "/private/etc/ssl")
 (literal "/private/etc/localtime") (literal "/private/etc/hosts")
 (literal "/private/etc/resolv.conf") (subpath "/private/var/db/timezone")
 (subpath "/private/var/run") (literal (param "AUTH")) (literal (param "ENTRY")))
(allow file-read-data file-write* (subpath (param "STATE")) (literal "/dev/null"))
(allow file-read-data process-exec (literal (param "BIN")) (literal (param "HELPER")))`;
const disabled = [
  "apps",
  "plugins",
  "hooks",
  "memories",
  "shell_tool",
  "unified_exec",
  "shell_snapshot",
  "multi_agent",
  "multi_agent_v2",
  "computer_use",
  "browser_use",
  "view_image",
  "image_generation",
  "in_app_browser",
  "daemon_updates",
  "goals",
  "mcp_connection_sharing",
  "skill_mcp_dependency_install",
  "prefer_search_mcp",
  "statsig_gates",
  "unbounded_connection_retries",
];

async function executable(command, cwd) {
  const paths = command
    ? [command]
    : [
        ...(process.env.PATH ?? "").split(delimiter),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ]
        .filter(isAbsolute)
        .map((dir) => join(dir, "codex"));
  for (const path of paths) {
    if (!isAbsolute(path)) continue;
    let file = await fs.realpath(path).catch(() => null);
    if (!file || file.startsWith(cwd + sep)) continue;
    // Resolve the native npm distribution without enabling node or a shell.
    if (file.endsWith("/@openai/codex/bin/codex.js")) {
      const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
      file = await fs.realpath(
        join(
          dirname(file),
          "..",
          "node_modules",
          "@openai",
          "codex-darwin-" + process.arch,
          "vendor",
          arch + "-apple-darwin",
          "bin",
          "codex",
        ),
      );
    }
    if (
      !file.startsWith(cwd + sep) &&
      (await fs.access(file, constants.X_OK).then(
        () => true,
        () => false,
      ))
    )
      return file;
  }
  throw error("UNAVAILABLE", "未找到可用的 Codex CLI");
}

async function directory(path) {
  const s = await fs.lstat(path);
  if (
    !s.isDirectory() ||
    (await fs.realpath(path)).normalize() !== path.normalize()
  )
    throw isolation();
  return [s.dev, s.ino, s.birthtimeMs].join(":");
}

async function launch(cwd, account, readOnly, command, signal, extra, workId) {
  if (os.platform() !== "darwin") throw isolation();
  const temp = await fs.realpath(os.tmpdir());
  const source = resolve(
    process.env.CODEX_HOME || join(os.homedir(), ".codex"),
  );
  if (
    [dirname(cwd), os.homedir(), process.cwd(), temp, source].includes(cwd) ||
    [temp, source].some((s) => s.startsWith(cwd + sep)) ||
    cwd.startsWith(source + sep)
  )
    throw isolation();
  const stamp = await directory(cwd);

  const [program, ...args] = Array.isArray(command) ? command : [command];
  if (
    command != null &&
    (!valid(program) || args.some((a) => typeof a !== "string"))
  )
    throw isolation();
  const entry = await executable(
    program ?? process.env.PATRICK_CODEX_PATH,
    cwd,
  );
  // A standalone Node stdio provider may ship with its own runtime. Only
  // that entry point is readable, not its containing directory or a login.
  const script = entry.endsWith(".mjs");
  const bin = script
    ? await executable(join(dirname(entry), "node"), cwd)
    : entry;
  if (script) args.unshift(entry);
  if (
    !Array.isArray(extra) ||
    extra.some(
      (p) =>
        typeof p !== "string" ||
        containsPath(p, source) ||
        containsPath(source, p) ||
        containsPath(p, temp),
    )
  )
    throw isolation();
  const { verify, identities } = await pinSessionPaths(
    cwd,
    extra,
    [entry, bin],
    isolation,
  );
  // Keep CLI rollouts separate from both the materialized copy and ~/.codex.
  // Losing this private directory means resume must fail, never start over.
  const root = join(
    temp,
    "patrick-codex-chat-" +
      hash(
        cwd,
        stamp,
        account,
        readOnly,
        entry,
        !!command,
        ...(extra.length ? [extra, identities] : []),
        ...(workId ? [workId] : []),
      ),
  );
  const home = join(root, "state");
  for (const dir of [root, home]) {
    await fs.mkdir(dir, { mode: 0o700 }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    const st = await fs.lstat(dir);
    if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077)
      throw isolation();
  }
  let auth = "/dev/null";
  const link = join(home, "auth.json");
  if (!command && !script) {
    auth = join(
      await fs.realpath(source).catch(() => {
        throw error("LOGIN", "请先登录 Codex");
      }),
      "auth.json",
    );
    await fs.symlink(auth, link).catch(async (e) => {
      if (e.code !== "EEXIST" || (await fs.readlink(link)) !== auth)
        throw isolation();
    });
  }
  const params = {
    BIN: bin,
    ENTRY: entry,
    HELPER: script ? bin : join(dirname(bin), "codex-code-mode-host"),
    STATE: home,
    AUTH: auth,
  };
  const dispose = () => {
    if (auth !== "/dev/null")
      try {
        unlinkSync(link);
      } catch {
        /* The private link may already be gone. */
      }
  };
  try {
    signal?.throwIfAborted();
    const child = childProcess.spawn(
      "/usr/bin/sandbox-exec",
      [
        ...Object.entries(params).flatMap(([k, v]) => ["-D", k + "=" + v]),
        "-p",
        profile,
        bin,
        ...args,
        "app-server",
        "--stdio",
        "--strict-config",
        "--forced-login-method",
        "chatgpt",
        "-c",
        "check_for_update_on_startup=false",
        "-c",
        'web_search="disabled"',
        "-c",
        "project_doc_max_bytes=0",
        "--enable",
        "default_mode_request_user_input",
        ...disabled.flatMap((f) => ["--disable", f]),
      ],
      {
        cwd: home,
        env: {
          HOME: home,
          CODEX_HOME: home,
          TMPDIR: home,
          PATH: "/usr/bin:/bin",
          ...(script ? { OPENSSL_CONF: "/dev/null" } : {}),
        },
        stdio: "pipe",
        shell: false,
      },
    );
    return { child, home, root, verify, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

async function discover(request, account, model) {
  const r = await request("account/read", { refreshToken: false });
  if (r?.account?.type !== "chatgpt" || !valid(r.userId))
    throw error("LOGIN", "请先登录 Codex");
  // Same non-identifying account key as the existing quota probe.
  const key = hash(
    "patrick-codex-v1",
    r.userId,
    r.workspaceRouting?.chatgptAccountId ?? r.account.workspaceName,
  );
  if (account != null && key !== account)
    throw error("LOGIN", "Codex 账号已改变，请核对原会话");
  const cursors = new Set();
  let cursor;
  do {
    const page = await request("model/list", {
      includeHidden: false,
      modelProvider: "openai",
      cursor,
    });
    if (!Array.isArray(page?.data)) throw protocol();
    for (const entry of page.data) {
      if (
        id(entry?.model) &&
        !entry.hidden &&
        (entry.inputModalities == null ||
          (Array.isArray(entry.inputModalities) &&
            entry.inputModalities.includes("text"))) &&
        (model == null ? entry.isDefault === true : entry.model === model)
      )
        return {
          key,
          model: entry.model,
          images: entry.inputModalities?.includes("image") === true,
          efforts:
            entry.supportedReasoningEfforts
              ?.map((e) => e.reasoningEffort)
              .filter(id) ?? [],
        };
    }
    cursor = page.nextCursor;
    if (
      cursor != null &&
      (!valid(cursor) || cursors.has(cursor) || cursors.size >= 32)
    )
      throw protocol();
    cursors.add(cursor);
  } while (cursor != null);
  throw wrongModel();
}

function validateThread(r, { cwd, model, sessionId, home, roots, effort }) {
  const t = r?.thread;
  if (
    r?.model !== model ||
    (effort != null && r.reasoningEffort !== effort) ||
    r.modelProvider !== "openai" ||
    (r.serviceTier != null && r.serviceTier !== "default")
  )
    throw wrongModel();
  // 0.180.0 reintroduces a local environment on resume. It must point to
  // this exact copy with no roots. Every turn explicitly clears it again.
  if (
    !id(t?.id) ||
    (sessionId && sessionId !== t.id) ||
    t.ephemeral !== false ||
    t.cwd !== cwd ||
    r.cwd !== cwd ||
    !sameDirectories(r.runtimeWorkspaceRoots, roots) ||
    !empty(r.instructionSources) ||
    !Array.isArray(t.environments) ||
    t.environments.some(
      (e) =>
        e?.environmentId !== "local" ||
        e.cwd !== cwd ||
        !sameDirectories(e.runtimeWorkspaceRoots, roots),
    ) ||
    (t.path != null &&
      !resolve(t.path).startsWith(join(home, "sessions") + sep)) ||
    r.approvalPolicy !== "on-request" ||
    r.approvalsReviewer !== "user" ||
    r.sandbox?.type !== "readOnly" ||
    r.sandbox.networkAccess !== false ||
    (t.status && t.status.type !== "idle") ||
    t.canAcceptDirectInput === false ||
    !Array.isArray(t.turns) ||
    t.turns.some(
      (t) =>
        !id(t?.id) ||
        !["completed", "interrupted", "failed"].includes(t.status),
    )
  )
    throw isolation();
  return t;
}

// Only these App Server dynamic tools can touch the copy. No process has
// both access to a shell and access to the CLI's login or session store.
const fileTools = [
  ["list_files", "List an authorized directory (. for the root)."],
  [
    "read_text",
    "Read a UTF-8 file in the authorized directory using a relative path.",
  ],
  [
    "write_text",
    "Request permission to create or replace a UTF-8 file in the authorized directory.",
  ],
].map(([name, description]) => {
  const properties = { path: { type: "string" } };
  if (name === "write_text") properties.text = { type: "string" };
  return {
    type: "function",
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
});
const toolResult = (text) => ({
  success: text != null,
  contentItems: [{ type: "inputText", text: text ?? "Access denied" }],
});
const nameOK = (s) =>
  valid(s) &&
  !s.startsWith(".") &&
  !/[\\:\p{Cc}\p{Cf}]/u.test(s) &&
  !/^(auth\.json|credentials|node_modules)$/i.test(s);
const decline = { id: "decline", label: "拒绝" };
const maxFile = 512 * 1024;
async function copyCall({ tool, arguments: a, namespace }, scope, ask, live) {
  const list = tool === "list_files",
    write = tool === "write_text";
  if (
    namespace != null ||
    !scope.tools.some((t) => t.name === tool) ||
    !valid(a?.path) ||
    (!(list && a.path === ".") && !a.path.split("/").every(nameOK))
  )
    return toolResult();
  if (
    (scope.roots.length > 1 || a.root != null) &&
    !scope.roots.includes(a.root)
  )
    return toolResult();
  if (write) {
    if (
      typeof a.text !== "string" ||
      !a.text.isWellFormed() ||
      a.text.includes("\0") ||
      Buffer.byteLength(a.text) > maxFile
    )
      return toolResult();
    const answer = await ask({
      kind: "permission",
      title: "修改已授权目录",
      detail:
        "创建或替换 " +
        join(basename(a.root ?? scope.cwd), a.path) +
        "，仅本次生效。",
      allowText: false,
      options: [{ id: "accept", label: "允许这一次" }, decline],
    });
    if (
      answer?.optionId !== "accept" ||
      answer.cancelled ||
      answer.text != null
    )
      return toolResult();
  }
  await scope.verify();
  if (!live()) return toolResult();
  const root = a.root ?? scope.cwd;
  if (!scope.roots.includes(root)) return toolResult();
  const path = join(root, a.path);
  // Darwin O_NOFOLLOW_ANY covers intermediate components too. Check the
  // opened descriptor before reading or truncating, including hard links.
  const flags =
    0x20000000 | constants.O_NONBLOCK | (list ? constants.O_DIRECTORY : 0);
  const handle = await fs.open(
    path,
    flags | (write ? constants.O_RDWR | constants.O_CREAT : constants.O_RDONLY),
    0o600,
  );
  try {
    const stat = await handle.stat();
    if (list) {
      const entries = await fs.readdir(path, { withFileTypes: true });
      const after = await fs.lstat(path);
      if (
        !after.isDirectory() ||
        stat.dev !== after.dev ||
        stat.ino !== after.ino ||
        entries.length > 2000
      )
        return toolResult();
      return toolResult(
        JSON.stringify(
          entries
            .filter((e) => nameOK(e.name) && (e.isFile() || e.isDirectory()))
            .map((e) => e.name + (e.isDirectory() ? "/" : ""))
            .sort(),
        ),
      );
    }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFile)
      return toolResult();
    const bytes = Buffer.alloc(stat.size + 1);
    if (
      (await handle.read(bytes)).bytesRead !== stat.size ||
      !isUtf8(bytes) ||
      bytes.subarray(0, stat.size).includes(0)
    )
      return toolResult();
    if (!write) return toolResult(bytes.toString("utf8", 0, stat.size));
    await scope.verify();
    if (!live()) return toolResult();
    const data = Buffer.from(a.text);
    if (
      (await handle.write(data, 0, data.length, 0)).bytesWritten !== data.length
    )
      throw isolation();
    await handle.truncate(data.length);
    return toolResult("OK");
  } finally {
    await handle.close();
  }
}

const question = "item/tool/requestUserInput";
const commandApproval = "item/commandExecution/requestApproval";
const patchApproval = "item/fileChange/requestApproval";
const extraApproval = "item/permissions/requestApproval";
function deny(method) {
  if (method === question) return { answers: {} };
  if (method === extraApproval) return { permissions: {}, scope: "turn" };
  if (method === commandApproval || method === patchApproval)
    return { decision: "decline" };
  if (method === "item/tool/call") return toolResult();
  if (method === "mcpServer/elicitation/request")
    return { action: "decline", content: null, _meta: null };
  if (method === "execCommandApproval" || method === "applyPatchApproval")
    return { decision: "abort" };
  throw protocol(); // createRPC replies with method-not-supported.
}

async function questions(params, ask) {
  const fields = params.questions;
  const rejected = deny(question);
  if (!Array.isArray(fields) || !fields.length || fields.length > 16)
    return rejected;
  if (
    new Set(fields.map((q) => q?.id)).size !== fields.length ||
    fields.some((q) => !id(q?.id) || q.isSecret)
  )
    return rejected;
  const answers = new Map();
  for (const q of fields) {
    if (
      !id(q?.id) ||
      answers.has(q.id) ||
      q.isSecret ||
      !valid(q.question) ||
      (q.options != null &&
        (!Array.isArray(q.options) || q.options.some((o) => !valid(o?.label))))
    )
      return rejected;
    const options = (q.options ?? []).map((o, i) => ({
      id: String(i),
      label: o.label,
      ...(valid(o.description) ? { description: o.description } : {}),
    }));
    if (new Set(options.map((o) => o.label)).size !== options.length)
      return rejected;
    const allowText = !options.length || q.isOther === true;
    const answer = await ask({
      id: q.id,
      ...(fields.length > 1 ? { compound: true } : {}),
      kind: "question",
      title: valid(q.header) ? q.header : "Codex 提问",
      detail: q.question,
      options,
      allowText,
    });
    if (!answer || answer.cancelled) return rejected;
    const option = options.find((o) => o.id === answer.optionId);
    const text =
      answer.optionId == null && allowText
        ? answer.text
        : answer.text == null
          ? option?.label
          : undefined;
    if (!valid(text)) return rejected;
    answers.set(q.id, { answers: [text] });
  }
  return { answers: Object.fromEntries(answers) };
}

const titles = new Map([
  ["commandExecution", "执行命令"],
  ["fileChange", "文件变更"],
  ["mcpToolCall", "调用工具"],
  ["dynamicToolCall", "工作副本"],
  ["webSearch", "检索"],
  ["collabAgentToolCall", "协作"],
  ["imageView", "查看图片"],
  ["imageGeneration", "生成图片"],
  ["contextCompaction", "压缩上下文"],
]);
const hidden = (item) =>
  item?.moderation?.moderated ||
  ["hide", "block"].includes(item?.moderation?.display?.mode);

// Separate append-only UI deltas from the authoritative per-item snapshots.
// The wire has no sequence number for ordinary deltas. Equal adjacent strings
// are meaningful. Only a completed item or a known sequence is a replay fence.
function output(hooks) {
  const messages = new Map(),
    tools = new Map(),
    running = new Set(),
    ignored = new Set();
  function message(itemId, text, final, seq) {
    if (!id(itemId) || typeof text !== "string") throw protocol();
    if (ignored.has(itemId)) return;
    const prev = messages.get(itemId);
    if (
      !final &&
      (prev?.final || (seq != null && prev?.seq != null && prev.seq >= seq))
    )
      return;
    const prefix = prev?.text ?? "";
    const delta = final
      ? text.startsWith(prefix)
        ? text.slice(prefix.length)
        : ""
      : text;
    messages.set(itemId, { text: final ? text : prefix + delta, final, seq });
    if (delta) hooks.onText?.(delta);
  }
  function item(i, final) {
    if (i?.type === "agentMessage") {
      if (hidden(i)) {
        ignored.add(i.id);
        messages.delete(i.id);
      } else if (final) message(i.id, i.text, true);
    } else if (titles.has(i?.type) && id(i.id)) {
      const status =
        final && i.status !== "inProgress"
          ? i.success === false ||
            ["failed", "declined", "interrupted"].includes(i.status)
            ? "failed"
            : "completed"
          : "inProgress";
      if (tools.has(i.id) && (tools.get(i.id) !== "inProgress" || !final))
        return;
      tools.set(i.id, status);
      if (status === "inProgress") running.add(i.id);
      else running.delete(i.id);
      const tool = { id: i.id, title: titles.get(i.type), status };
      Object.defineProperties(tool, {
        toolKind: { value: i.type, enumerable: false },
        sourceClass: {
          value: /web|search|mcp|command|image|collab|fetch|file/i.test(String(i.type))
            ? "external"
            : "local",
          enumerable: false,
        },
      });
      hooks.onTool?.(tool);
    }
  }
  return {
    item,
    running,
    text: () => Array.from(messages.values(), (m) => m.text).join(""),
    event(method, p) {
      if (method === "item/agentMessage/delta" && !hidden(p))
        message(
          p.itemId,
          p.delta,
          false,
          Number.isSafeInteger(p.seq) ? p.seq : null,
        );
      if (method === "item/started" || method === "item/completed")
        item(p.item, method === "item/completed");
      if (method === "thread/tokenUsage/updated") {
        const usage = windowUsage(p.tokenUsage);
        if (usage) hooks.onUsage?.(usage);
      }
    },
  };
}

// One pending turn per thread. Receipt or a matching client echo establishes
// ownership. A bare turn/started (including a replay) never authorizes a tool.
function startTurn(session, input, hooks) {
  const { rpc, sessionId: threadId, seen, scope, model } = session;
  const dispatch = session.dispatches.register(hooks.clientMessageId);
  const clientUserMessageId = dispatch.clientId;
  const done = Promise.withResolvers(),
    ready = Promise.withResolvers();
  const stream = output(hooks),
    early = [],
    requests = new Map(),
    calls = new Set();
  let turnId,
    terminal,
    failure,
    stopping = false,
    finished = false,
    acknowledged = false,
    delivering = false,
    pending = 0,
    timer,
    interruptSent = false,
    earlyBytes = 0;

  function finish(err) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    ready.resolve(false);
    invalidate();
    if (turnId) seen.add(turnId);
    const result = { text: stream.text(), sessionId: threadId, turnId };
    if (err) done.reject(Object.assign(err, result));
    else done.resolve(result);
  }
  function unknown(err) {
    finish(remote(err));
    rpc.close();
  }
  function barrier() {
    timer ??= setTimeout(
      () =>
        unknown(error("TIMEOUT", "未能确认 Codex 工具已停止，请核对原会话")),
      5000,
    );
  }
  function settle() {
    if (
      finished ||
      !terminal ||
      (!acknowledged && !dispatch.echoed) ||
      delivering
    )
      return;
    if (stream.running.size || pending) {
      barrier();
      return;
    }
    if (terminal.status === "interrupted" || stopping) finish(cancelled());
    else if (failure || terminal.status !== "completed" || terminal.error)
      finish(failure ?? remote(terminal.error));
    else if (!stream.text().trim())
      finish(error("EMPTY", "Codex 会话未返回可见答复"));
    else finish();
  }
  function invalidate() {
    for (const r of requests.values()) r.resolve();
  }
  function interrupt() {
    if (!turnId || terminal || interruptSent || finished) return;
    // A terminal event may still be buffered behind the acceptance callback.
    if (early.some(([m, p]) => m === "turn/completed" && p.turn?.id === turnId))
      return;
    const beforeEcho = !dispatch.echoed;
    interruptSent = true;
    rpc
      .request("turn/interrupt", { threadId, turnId }, { timeout: 5000 })
      .catch((e) => {
        // 0.180.0 can ACK turn/start before the turn is interruptible. Only
        // this explicit rejection permits one retry, after our own echo. The
        // echo can race the rejection. Neither reply proves the turn stopped.
        if (
          beforeEcho &&
          e.code === -32600 &&
          /\bno active turn to interrupt\b/i.test(e.message)
        ) {
          interruptSent = false;
          if (dispatch.echoed) interrupt();
        }
      });
  }
  function cancel() {
    if (finished || stopping) return;
    stopping = true;
    invalidate();
    barrier();
    interrupt();
  }
  function deliver(method, p) {
    if (finished || (p.turnId ?? p.turn?.id) !== turnId) return;
    if (
      terminal &&
      (method !== "item/completed" || !stream.running.has(p.item?.id))
    )
      return;
    if (method === "model/rerouted") return unknown(wrongModel());
    if (method === "error" && p.willRetry === false) {
      failure = remote(p.error);
      barrier();
    }
    if (method === "turn/completed") {
      if (
        p.turn?.id !== turnId ||
        !["completed", "interrupted", "failed"].includes(p.turn.status)
      )
        return unknown(protocol());
      for (const i of p.turn.items ?? []) stream.item(i, true);
      terminal = p.turn;
      invalidate();
    } else stream.event(method, p);
    settle();
  }
  function bind(value) {
    if (!id(value) || seen.has(value) || (turnId && turnId !== value))
      throw protocol();
    if (turnId) return;
    turnId = value;
    dispatch.turnId = value;
    if (stopping) interrupt();
    delivering = true;
    // Preserve the host's durable acceptance before serving any question.
    const accepted = stopping
      ? null
      : hooks.onAccepted?.({ sessionId: threadId, turnId });
    Promise.resolve(accepted)
      .then(() => {
        if (finished) return;
        delivering = false;
        ready.resolve(true);
        for (const [m, p] of early) deliver(m, p);
        early.length = 0;
        settle();
      })
      .catch(() => unknown(protocol()));
  }
  function event(method, p) {
    if (finished || p?.threadId !== threadId) return;
    if (method === "serverRequest/resolved") {
      if (!requests.has(p.requestId))
        requests.set(p.requestId, Promise.withResolvers());
      requests.get(p.requestId).resolve();
      return;
    }
    const tid = p.turnId ?? p.turn?.id;
    if (!id(tid) || seen.has(tid) || (turnId && tid !== turnId)) return;
    if (
      ["item/started", "item/completed"].includes(method) &&
      session.dispatches.echo(p.item, tid) === dispatch
    ) {
      if (!turnId) bind(tid);
      else if (stopping) interrupt();
    }
    if (!turnId || delivering) {
      // Limit buffering to events relevant to this pending dispatch.
      if (
        ![
          "item/started",
          "item/completed",
          "item/agentMessage/delta",
          "thread/tokenUsage/updated",
          "error",
          "model/rerouted",
          "turn/completed",
        ].includes(method) ||
        p.item?.type === "reasoning"
      )
        return;
      earlyBytes += JSON.stringify(p).length;
      if (early.length >= 4096 || earlyBytes > 8 * 1024 * 1024)
        throw protocol();
      early.push([method, p]);
    } else deliver(method, p);
  }
  async function request(method, p, rpcId) {
    if (
      finished ||
      stopping ||
      terminal ||
      p?.threadId !== threadId ||
      !id(p.turnId) ||
      seen.has(p.turnId) ||
      requests.has(rpcId)
    )
      return deny(method);
    const invalid = Promise.withResolvers();
    requests.set(rpcId, invalid);
    let resolved = false;
    invalid.promise.then(() => {
      resolved = true;
    });
    const live = () =>
      !resolved && !finished && !stopping && !terminal && p.turnId === turnId;
    const ask = async (q) => {
      if (!live() || !hooks.onRequest) return;
      const reply = await Promise.race([
        hooks.onRequest(structuredClone({ id: String(rpcId), ...q }), {
          rpcId,
          turnId,
          method,
          sessionId: threadId,
        }),
        invalid.promise,
      ]);
      if (live()) return reply;
    };
    if (!(await ready.promise) || !live()) return deny(method);
    pending++;
    try {
      if (method === "item/tool/call") {
        if (!id(p.callId) || calls.has(p.callId)) return deny(method);
        calls.add(p.callId);
        return await copyCall(p, scope, ask, live);
      }
      if (
        hooks.onNativeQuestion &&
        (method === question || method === "mcpServer/elicitation/request")
      ) {
        if (method === question && !id(p.itemId)) return deny(method);
        const result = await Promise.race([
          hooks.onNativeQuestion(method, p, {
            rpcId,
            turnId,
            method,
            sessionId: threadId,
          }),
          invalid.promise,
        ]);
        if (!live() || !result) return deny(method);
        if (method === question && !Object.keys(result.answers ?? {}).length)
          cancel();
        return result;
      }
      if (!id(p.itemId)) return deny(method);
      if (method === question) return await questions(p, ask);
      // Accepting any of these would authorize an operation *outside* the
      // managed copy tools. Show the restriction, never grant an escalation.
      const title =
        method === commandApproval
          ? "执行宿主命令"
          : method === patchApproval
            ? "直接修改本机文件"
            : method === extraApproval
              ? "申请额外权限"
              : null;
      if (title)
        await ask({
          kind: "permission",
          title,
          detail: "超出工作副本授权，无法批准。",
          options: [decline],
          allowText: false,
        });
      return deny(method);
    } catch {
      return deny(method);
    } finally {
      pending--;
      settle();
    }
  }

  const turn = {
    event,
    request,
    cancel,
    unknown,
    promise: done.promise,
    current: () =>
      !finished &&
      !stopping &&
      !terminal &&
      !delivering &&
      acknowledged &&
      !pending &&
      turnId,
  };
  session.active = turn;
  rpc
    .request("turn/start", {
      threadId,
      clientUserMessageId,
      input,
      model,
      ...(session.effort ? { effort: session.effort } : {}),
      ...(scope.roots.length > 1 ? { runtimeWorkspaceRoots: scope.roots } : {}),
      environments: [],
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      serviceTierForTurn: "default",
    })
    .then(({ turn: r }) => {
      if (finished) return;
      bind(r?.id);
      acknowledged = true;
      if (r.status === "inProgress") {
        for (const item of r.items ?? [])
          event(
            item?.status === "completed" ? "item/completed" : "item/started",
            { threadId, turnId, item },
          );
      } else event("turn/completed", { threadId, turn: r });
      settle();
    })
    .catch((e) => {
      if (!turnId && session.dispatches.reject(dispatch, e))
        finish(Object.assign(remote(e), { sent: false }));
      else unknown(e);
    });
  return turn;
}

function client({ child, verify, dispose }, scope) {
  let closed = false;
  const state = { scope, seen: new Set(), dispatches: codexDispatches() };
  const rpc = createRPC(child, {
    onEvent(method, p) {
      try {
        if (
          method === "account/updated" &&
          p?.reason !== "workspaceRoutingReady"
        ) {
          closed = true;
          state.active?.unknown?.(error("LOGIN", "Codex 账号已改变"));
          state.rpc.close();
          return;
        }
        state.active?.event?.(method, p);
      } catch {
        state.active?.unknown?.(protocol());
      }
    },
    onRequest(method, p, rpcId) {
      return state.active?.request?.(method, p, rpcId) ?? deny(method);
    },
    onClose() {
      closed = true;
      dispose();
      state.active?.unknown?.(offline());
    },
  });
  state.rpc = rpc;
  function check(signal) {
    signal?.throwIfAborted();
    if (closed) throw offline();
  }
  async function send({ text, attachments = [], signal, onWriting, ...hooks }) {
    const input = codexInput(text, attachments, state.images);
    check(signal);
    if (state.active) throw error("BUSY", "Codex 上一轮尚未结束");
    state.active = {};
    let turn;
    try {
      await verify();
      check(signal);
      await onWriting?.();
      check(signal);
      turn = startTurn(state, input, hooks);
      signal?.addEventListener("abort", turn.cancel, { once: true });
      if (signal?.aborted) turn.cancel();
      return await turn.promise;
    } finally {
      if (turn) signal?.removeEventListener("abort", turn.cancel);
      state.active = null;
    }
  }
  async function steer({
    text,
    attachments = [],
    expectedTurnId,
    clientMessageId,
    signal,
    onWriting,
    onAccepted,
  }) {
    const input = codexInput(text, attachments, state.images);
    const active = state.active,
      turnId = active?.current?.();
    const guard = () => {
      check(signal);
      if (
        !turnId ||
        (expectedTurnId != null && expectedTurnId !== turnId) ||
        state.active !== active ||
        active.current() !== turnId
      )
        throw Object.assign(error("STALE", "Codex 当前轮已改变"), {
          sent: false,
        });
    };
    guard();
    await verify();
    guard();
    await onWriting?.();
    guard();
    const dispatch = state.dispatches.register(clientMessageId, turnId);
    try {
      const reply = await rpc.request(
        "turn/steer",
        {
          threadId: state.sessionId,
          expectedTurnId: turnId,
          clientUserMessageId: dispatch.clientId,
          input,
        },
        { signal },
      );
      if (reply?.turnId !== turnId) throw protocol();
    } catch (e) {
      if (state.dispatches.reject(dispatch, e))
        throw Object.assign(remote(e), { sent: false });
      if (!dispatch.echoed) throw remote(e);
    }
    const accepted = { sessionId: state.sessionId, turnId };
    await onAccepted?.(accepted);
    return accepted;
  }
  return {
    state,
    send,
    steer,
    close: () => {
      closed = true;
      return rpc.close();
    },
    check,
  };
}

export async function openSession({
  cwd,
  model,
  readOnly = true,
  sessionId,
  signal,
  account,
  command,
  workId,
  effort,
  developerInstructions,
  additionalDirectories = [],
}) {
  if (
    typeof cwd !== "string" ||
    !isAbsolute(cwd) ||
    typeof readOnly !== "boolean" ||
    (sessionId != null && !id(sessionId))
  )
    throw isolation();
  signal?.throwIfAborted();
  cwd = resolve(cwd);
  if (os.platform() === "darwin" && /^\/(tmp|var)\//.test(cwd))
    cwd = "/private" + cwd;
  let connection;
  try {
    const launchInfo = await launch(
      cwd,
      account,
      readOnly,
      command,
      signal,
      additionalDirectories,
      workId,
    );
    const roots = [cwd, ...additionalDirectories];
    const wireRoots = additionalDirectories.length ? roots : [];
    const { home, root, verify } = launchInfo;
    const tools = [];
    connection = client(launchInfo, { cwd, verify, tools, roots });
    const { state, send, steer, close, check } = connection;
    const request = (m, p) => state.rpc.request(m, p, { signal });
    const init = await request("initialize", {
      clientInfo: { name: "patrick", title: "PAtrick", version: "3.3.3" },
      capabilities: { experimentalApi: true },
    });
    const version = /^patrick\/(\d+\.\d+\.\d+)\s/.exec(init?.userAgent)?.[1];
    if (!versionAtLeast(version, "0.110.0"))
      throw error("VERSION", "Codex 版本过低或无法核对");
    if (init?.codexHome !== home) throw isolation();
    state.rpc.notify("initialized");
    const selected = await discover(request, account, model);
    model = selected.model;
    if (effort != null && !selected.efforts.includes(effort))
      throw wrongModel();
    state.effort = effort;
    state.images = selected.images;
    // Verify the binding before resume. Never look up an arbitrary personal
    // thread, never fall back to starting a fresh conversation on failure.
    const binding = (tid) => join(root, hash(selected.key, tid));
    if (
      sessionId &&
      !(await fs.lstat(binding(sessionId)).then(
        (s) => s.isFile() && s.nlink === 1,
        () => false,
      ))
    )
      throw error("RESUME", "无法核对原会话的账号或工作目录");
    await verify();
    if (
      workId ||
      additionalDirectories.length ||
      (await fs.readdir(cwd)).length
    ) {
      const offered = structuredClone(
        readOnly ? fileTools.slice(0, 2) : fileTools,
      );
      if (additionalDirectories.length)
        for (const tool of offered) {
          tool.inputSchema.properties.root = { type: "string", enum: roots };
          tool.inputSchema.required.push("root");
        }
      tools.push(...offered);
    }
    const config = {
      cwd,
      model,
      modelProvider: "openai",
      useSearchMcp: false,
      serviceTier: null,
      runtimeWorkspaceRoots: wireRoots,
      ...(effort ? { config: { model_reasoning_effort: effort } } : {}),
      ...(!sessionId && valid(developerInstructions)
        ? { developerInstructions }
        : {}),
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: "read-only",
    };
    const response = sessionId
      ? await request("thread/resume", {
          ...config,
          threadId: sessionId,
          excludeTurns: true,
        })
      : await request("thread/start", {
          ...config,
          allowProviderModelFallback: false,
          ephemeral: false,
          environments: [],
          dynamicTools: tools,
        });
    const thread = validateThread(response, {
      cwd,
      model,
      sessionId,
      home,
      roots: wireRoots,
      effort,
    });
    await verify();
    if (!sessionId)
      await fs.writeFile(binding(thread.id), "", { flag: "wx", mode: 0o600 });
    check(signal);
    state.sessionId = thread.id;
    state.model = model;
    for (const t of thread.turns) state.seen.add(t.id);
    const canSteer =
      version === "0.180.0" || init.capabilities?.turnSteer === true;
    const canResume =
      !!sessionId ||
      version === "0.180.0" ||
      init.capabilities?.threadResume === true;
    return {
      sessionId: thread.id,
      account: selected.key,
      canResume,
      attachmentTypes: { images: selected.images, embeddedContext: false },
      send,
      ...(canSteer ? { steer } : {}),
      close,
      capabilities: Object.freeze({
        resume: canResume,
        model: true,
        effort: selected.efforts.length > 0,
        attachments: selected.images,
        directories: wireRoots.length > 0,
        permission: true,
        steer: canSteer,
        backgroundIsolation: false,
      }),
    };
  } catch (e) {
    connection?.close();
    signal?.throwIfAborted();
    throw remote(e);
  }
}
