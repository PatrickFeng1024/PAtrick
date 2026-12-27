// Frontend ACP only. One process, one authorised copy and one outstanding
// prompt. No history discovery, host prompts or fallback to the task runner.
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createRPC } from "./chat-rpc.mjs";

class ChatError extends Error {}
const failure = (code, message) =>
  Object.assign(new ChatError(message), { code });
const disconnected = () =>
  failure("DISCONNECTED", "Antigravity 连接中断，请核对本轮结果");
const isolation = () =>
  failure("ISOLATION", "无法核实 Antigravity 隔离目录或权限");
const modelError = () =>
  failure("MODEL", "Antigravity 模型目录为空或无法核实所选模型");
const noResume = () =>
  failure("RESUME", "无法恢复原 Antigravity 会话，请核对账号、工作副本和版本");
const cancelled = () =>
  Object.assign(failure("ABORT_ERR", "已停止 Antigravity 本轮对话"), {
    name: "AbortError",
    cancelled: true,
  });
const valid = (s) => typeof s === "string" && s.isWellFormed() && !!s.trim();
const idOK = (id) =>
  typeof id === "string" && /^[a-zA-Z0-9._:-]{1,200}$/.test(id);
const digest = (s) => createHash("sha256").update(s).digest("hex");
const contained = (cwd, path) => {
  const rel = relative(cwd, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
};

// agy 1.6.4 needs the system login helper. Never give it the user's Gemini
// folder, another workspace, an inherited API key, a shell or a shared server.
const sandbox = "/usr/bin/sandbox-exec";
const profile = `(version 1)
(allow default)
(deny file-read-data file-write* process-exec appleevent-send)
(allow file-read-data
 (literal "/") (literal "/dev/random") (literal "/dev/urandom")
 (literal "/usr/bin") (literal "/usr/bin/security") (literal (param "LOGIN"))
 (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/libexec")
 (subpath "/Library/Apple") (subpath "/Library/Preferences") (subpath "/private/var/run")
 (subpath "/private/var/db/timezone") (subpath "/private/etc/ssl")
 (literal "/private/etc") (literal "/private/etc/localtime")
 (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf")
 (literal (param "BIN")) (subpath (param "WORK")))
(allow process-exec (literal (param "BIN")) (literal "/usr/bin/security"))
(allow file-read-data file-write* (subpath (param "PRIVATE")) (literal "/dev/null"))`;

function launch(bin, cwd, dir, readOnly) {
  const home = os.homedir();
  const policy = readOnly
    ? profile
    : profile + '\n(allow file-write* (subpath (param "WORK")))';
  return {
    args: [
      "-p",
      policy,
      "-D",
      "WORK=" + cwd,
      "-D",
      "BIN=" + bin,
      "-D",
      "LOGIN=" + join(home, "Library/Keychains/login.keychain-db"),
      "-D",
      "PRIVATE=" + dir,
      bin,
    ],
    env: {
      HOME: home,
      TMPDIR: dir,
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      AGY_CLI_DISABLE_AUTO_UPDATE: "1",
    },
  };
}

async function identity(bin, tmp, signal) {
  const dir = await fs.mkdtemp(join(tmp, "patrick-acp-check-"));
  try {
    const { args, env } = launch(bin, dir, dir, true);
    const stdout = await new Promise((resolve, reject) =>
      childProcess.execFile(
        sandbox,
        [
          ...args,
          "--no-server",
          "--log-file",
          "/dev/null",
          "login",
          "--status",
        ],
        { cwd: dir, env, signal, timeout: 15000, maxBuffer: 16384 },
        (e, out) => (e ? reject(e) : resolve(out)),
      ),
    );
    const login = /^Signed in as (\S+) \(Google OAuth\)\.$/.exec(stdout.trim());
    if (login) return digest("agy\0" + login[1]);
  } catch {
    if (signal?.aborted) throw cancelled();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  throw failure("LOGIN", "请使用 agy login 核对 Antigravity 登录");
}

async function start({ cwd, account, command, sessionId, readOnly, signal }) {
  if (os.platform() !== "darwin") throw isolation();
  const bin = command ?? join(os.homedir(), ".local/bin/agy");
  const info = await fs.lstat(cwd, { bigint: true });
  async function verify() {
    const now = await fs.lstat(cwd, { bigint: true }).catch(() => null);
    if (
      !now?.isDirectory() ||
      now.dev !== info.dev ||
      now.ino !== info.ino ||
      now.birthtimeNs !== info.birthtimeNs ||
      (await fs.realpath(cwd).catch(() => null)) !== cwd
    )
      throw isolation();
  }
  const tmp = await fs.realpath(os.tmpdir());
  if (
    !info.isDirectory() ||
    cwd === process.cwd() ||
    contained(cwd, join(os.homedir(), ".gemini")) ||
    contained(join(os.homedir(), ".gemini"), cwd) ||
    contained(cwd, tmp) ||
    contained(cwd, os.homedir()) ||
    !isAbsolute(bin) ||
    contained(cwd, bin) ||
    !(await fs.lstat(bin)).isFile() ||
    (await fs.realpath(bin)) !== bin
  )
    throw isolation();
  const current = await identity(bin, tmp, signal);
  if (account && account !== current)
    throw failure("ACCOUNT", "Antigravity 登录账号已改变，请核对后再发送");

  // A dedicated per-copy native store survives idle eviction. The OS can
  // purge temporary data. A missing store must never cause a new prompt.
  const scope = digest(
    [current, bin, cwd, info.dev, info.ino, info.birthtimeNs, readOnly].join(
      "\0",
    ),
  );
  const dir = join(tmp, "patrick-acp-" + scope);
  const gemini = join(dir, "gemini"),
    data = join(gemini, "antigravity-cli");
  for (const path of [dir, gemini, data]) {
    if (!sessionId)
      await fs.mkdir(path, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    const stat = await fs.lstat(path).catch(() => null);
    if (!stat && sessionId) throw noResume();
    if (
      !stat?.isDirectory() ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077
    )
      throw isolation();
  }
  const settings = JSON.stringify({
    allowNonWorkspaceAccess: false,
    useG1Credits: false,
    toolPermission: "strict",
    permissions: {
      deny: [
        "command(*)",
        "mcp(*)",
        "read_url(*)",
        "execute_url(*)",
        ...(readOnly ? ["write_file(*)"] : []),
      ],
    },
  });
  const path = join(data, "settings.json");
  if (!sessionId)
    await fs
      .writeFile(path, settings, { flag: "wx", mode: 0o600 })
      .catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
  const file = await fs.lstat(path);
  if (
    !file.isFile() ||
    file.nlink !== 1 ||
    file.size !== Buffer.byteLength(settings) ||
    (await fs.readFile(path, "utf8")) !== settings
  )
    throw isolation();

  await verify();
  signal?.throwIfAborted();
  const { args, env } = launch(bin, cwd, dir, readOnly);
  const child = childProcess.spawn(
    sandbox,
    [
      ...args,
      "acp",
      "--gemini-dir",
      gemini,
      "--sandbox",
      "--disable-telemetry",
      "--include-default-customizations=false",
      "--log-file",
      "/dev/null",
    ],
    { cwd, env, shell: false, stdio: ["pipe", "pipe", "pipe"] },
  );
  return { child, verify };
}

function blocks(text, attachments, embedded) {
  if (typeof text !== "string" || !text.isWellFormed() || text.includes("\0"))
    throw failure("INPUT", "Antigravity 无法无损传输这条消息");
  const unsupported = () =>
    failure(
      "ATTACHMENT",
      "此会话无法独立发送该附件，请移除或改选支持的文本文件",
    );
  if (
    !Array.isArray(attachments) ||
    attachments.length > 4 ||
    (attachments.length && !embedded)
  )
    throw unsupported();
  const prompt = [{ type: "text", text }];
  let bytes = 0;
  for (const item of attachments) {
    const { name, text: body } = item ?? {};
    if (
      !valid(name) ||
      name.length > 255 ||
      /^[.]|[\\/:?#\p{Cc}\p{Cf}]/u.test(name) ||
      typeof body !== "string" ||
      !body.isWellFormed() ||
      body.includes("\0") ||
      Object.keys(item).length !== 2 ||
      (bytes += Buffer.byteLength(body)) > 32768
    )
      throw unsupported();
    prompt.push({
      type: "resource",
      resource: {
        uri: "attachment:///" + prompt.length + "/" + encodeURIComponent(name),
        mimeType: "text/plain",
        text: body,
      },
    });
  }
  if (!text.trim() && !attachments.length)
    throw failure("INPUT", "请输入对话内容");
  return prompt;
}

// 1.6.4 lists gemini-4-carbon-low in models, but represents it as
// model=gemini-4-carbon and thought_level=low in configOptions.
const option = (list, key) =>
  list?.find((c) => c.category === key || c.id === key);
const values = (c) =>
  c?.options?.flatMap((o) => o.options?.map((v) => v.value) ?? [o.value]) ?? [];
async function configure(call, sessionId, opened, model) {
  let config = opened.configOptions;
  async function set(key, value) {
    const c = option(config, key);
    if (!idOK(c?.id) || !values(c).includes(value)) throw modelError();
    if (c.currentValue !== value) {
      const result = await call("session/set_config_option", {
        sessionId,
        configId: c.id,
        value,
      });
      config = result?.configOptions;
      if (option(config, key)?.currentValue !== value) throw modelError();
    }
  }
  const mode = option(config, "mode");
  if (mode && mode.currentValue !== "default") await set("mode", "default");
  else if (opened.modes && opened.modes.currentModeId !== "default") {
    if (!opened.modes.availableModes?.some((m) => m.id === "default"))
      throw isolation();
    const r = await call("session/set_mode", { sessionId, modeId: "default" });
    if ((r?.modes?.currentModeId ?? r?.currentModeId) !== "default")
      throw isolation();
  }

  const catalog = opened.models,
    selector = option(config, "model");
  const wanted = model || catalog?.currentModelId || selector?.currentValue;
  if (
    !idOK(wanted) ||
    wanted.includes("orchestrator") ||
    (catalog && !catalog.availableModels?.some((m) => m.modelId === wanted))
  )
    throw modelError();
  if (selector) {
    const families = values(selector);
    let family = wanted;
    if (!families.includes(wanted)) {
      family = families.find(
        (v) =>
          wanted.startsWith(v + "-") &&
          /^(low|medium|high|xhigh|max)$/.test(wanted.slice(v.length + 1)),
      );
      if (!family || !catalog) throw modelError();
    }
    await set("model", family);
    if (family !== wanted)
      await set("thought_level", wanted.slice(family.length + 1));
    if (option(config, "model")?.currentValue !== family) throw modelError();
  } else if (catalog?.currentModelId !== wanted) {
    if (!catalog) throw modelError();
    const result = await call("session/set_model", {
      sessionId,
      modelId: wanted,
    });
    if ((result?.models?.currentModelId ?? result?.currentModelId) !== wanted)
      throw modelError();
  }
  if (mode && option(config, "mode")?.currentValue !== "default")
    throw isolation();
  return config;
}

const deny = { outcome: { outcome: "cancelled" } };
const decline = { action: "cancel" };

function choices(options) {
  return (
    Array.isArray(options) &&
    options.length > 0 &&
    options.every((o) => valid(o?.id) && valid(o.label)) &&
    new Set(options.map((o) => o.id)).size === options.length
  );
}

// Only single fields we can represent and answer without dropping anything.
// An optional q1_other is the native companion text field for a choice.
async function question(params, ask) {
  const { mode, message, requestedSchema: schema } = params;
  const fields = schema?.properties;
  if (
    mode !== "form" ||
    !/^The agent has (?:a question|1 questions?)\.$/.test(message) ||
    schema?.type !== "object" ||
    !fields ||
    Array.isArray(fields)
  )
    return decline;
  const keys = Object.keys(fields),
    key = keys.find((k) => !k.endsWith("_other"));
  if (
    !idOK(key) ||
    ["__proto__", "constructor", "prototype"].includes(key) ||
    keys.some((k) => k !== key && k !== key + "_other")
  )
    return decline;
  const field = fields[key],
    other = fields[key + "_other"];
  if (
    !valid(field?.title) ||
    field.type !== "string" ||
    field.format ||
    (schema.required &&
      (!Array.isArray(schema.required) ||
        schema.required.some((k) => k !== key))) ||
    (other &&
      (other.type !== "string" || other.enum || other.oneOf || other.format))
  )
    return decline;
  const options =
    field.oneOf?.map((o) => ({
      id: o.const,
      label: o.title,
      ...(valid(o.description) ? { description: o.description } : {}),
    })) ??
    field.enum?.map((id, i) => ({ id, label: field.enumNames?.[i] ?? id })) ??
    [];
  if ((field.oneOf || field.enum || other) && !choices(options)) return decline;
  const allowText =
    !options.length || (!!other && !schema.required?.includes(key));
  const answer = await ask({
    kind: "question",
    title: field.title,
    detail: field.description ?? "",
    options,
    allowText,
  });
  if (!answer || answer.cancelled) return decline;
  if (!answer.text && options.some((o) => o.id === answer.optionId))
    return { action: "accept", content: { [key]: answer.optionId } };
  if (allowText && !answer.optionId && valid(answer.text))
    return {
      action: "accept",
      content: { [other ? key + "_other" : key]: answer.text },
    };
  return decline;
}

// A choice is not permission to extend the sandbox. No persistent grants,
// commands, network, MCP, or access outside the approved copy.
async function permission({ toolCall: tool, options }, ask, cwd, readOnly) {
  if (!idOK(tool?.toolCallId) || !valid(tool.title) || !Array.isArray(options))
    return deny;
  const interaction = tool.toolCallId.startsWith("interaction_");
  if (
    interaction &&
    ((tool.kind && tool.kind !== "other") ||
      tool.rawInput ||
      tool.locations?.length)
  )
    return deny;
  const locations = tool.locations;
  const within =
    (tool.kind === "read" || (!readOnly && tool.kind === "edit")) &&
    Array.isArray(locations) &&
    locations.length > 0 &&
    locations.every(
      (l) => valid(l?.path) && contained(cwd, resolve(cwd, l.path)),
    );
  const offered = options.map((o) => ({
    id: o.optionId,
    label: o.name,
    kind: o.kind,
  }));
  if (!choices(offered)) return deny;
  const allowed = offered.filter(
    (o) =>
      o.kind === "reject_once" ||
      ((interaction || within) && o.kind === "allow_once"),
  );
  if (!allowed.length) return deny;
  const answer = await ask({
    kind: interaction ? "question" : "permission",
    title: tool.title,
    detail: interaction
      ? ""
      : within
        ? locations.map((l) => relative(cwd, resolve(cwd, l.path))).join("\n")
        : "此请求超出本轮已核实的授权范围",
    options: allowed.map(({ id, label }) => ({ id, label })),
    allowText: false,
  });
  if (
    !answer ||
    answer.cancelled ||
    answer.text ||
    !allowed.some((o) => o.id === answer.optionId)
  )
    return deny;
  return { outcome: { outcome: "selected", optionId: answer.optionId } };
}

// agy may emit a progress/error frame as an entire assistant chunk, then
// report end_turn. Never parse arbitrary user or assistant text as a command.
function notice(text) {
  const line = text.trim();
  if (line === "⚠ Model produced invalid output.") return "retry";
  if (
    /^⚠ (?:Individual quota reached|Weekly quota reached|Third-party quota reached|(?:5-hour|Weekly|Usage|Quota) (?:third-party )?(?:usage |quota )?limit reached|You have exhausted your (?:quota|capacity)|Your usage limit has been reached)\b/.test(
      line,
    )
  )
    return "quota";
  if (
    /^⚠ (?:agent executor error:|failed to construct executor:|request failed |There was a network issue connecting to the server|[A-Z_]+ \(code \d+\)|.*\bverify your account\b)/i.test(
      line,
    ) ||
    /^Agent connection was lost and could not be re-established:/.test(line)
  )
    return "error";
}

function remote(e) {
  if (e instanceof ChatError) return e;
  if (e?.code === -32000) return failure("LOGIN", "请核对 Antigravity 登录");
  if (e?.code === -32002) return noResume();
  if (e?.code === "ETIMEDOUT")
    return failure("TIMEOUT", "Antigravity 回执超时，请核对本轮结果");
  return failure(
    "PROTOCOL",
    "Antigravity 未返回可核实的结果，请检查连接和版本",
  );
}

const idleStatus = (status) =>
  status === "completed" || status === "failed" || status === "cancelled";
function makeTurn(sessionId, hooks, previous) {
  const tools = new Map(),
    frames = new Set(),
    items = new Set();
  const drained = Promise.withResolvers(),
    finished = Promise.withResolvers();
  let turnId,
    accepted,
    text = "",
    problem,
    terminal = false,
    stopping = false;
  const receipt = () => (turnId ? { sessionId, turnId } : { sessionId });
  function accept() {
    if (accepted) return accepted;
    accepted = Promise.resolve(hooks.onAccepted?.(receipt()));
    accepted.catch(() => {}); // also awaited before delivery and question handling
    return accepted;
  }
  function belongs(p, u) {
    const turn = p.turnId ?? u?.turnId;
    if (
      turn != null &&
      (!idOK(turn) ||
        (turnId && turn !== turnId) ||
        previous.has("turn:" + turn))
    )
      return false;
    if (turn) turnId = turn;
    return true;
  }
  function settled() {
    if (terminal && [...tools.values()].every((t) => idleStatus(t.status)))
      drained.resolve();
  }
  function event(p) {
    const u = p.update,
      type = u?.sessionUpdate;
    if (!u || (terminal && type !== "tool_call_update" && type !== "tool_call"))
      return;
    const item = u.toolCallId
      ? "tool:" + u.toolCallId
      : u.messageId
        ? "msg:" + u.messageId
        : "";
    if ((item && previous.has(item)) || !belongs(p, u)) return;
    // messageId identifies the whole message, not a delta. Equal adjacent
    // strings are legitimate. Deduplicate only by explicit frame identity.
    const seq = u.sequence ?? u.seq ?? p.sequence ?? p.seq;
    const key =
      u.eventId ??
      p.eventId ??
      (seq != null ? JSON.stringify([item, type, seq]) : null);
    if (key != null) {
      if (frames.has(key)) return;
      frames.add(key);
    }
    if (item) items.add(item);
    if (type === "usage_update") {
      if (
        Number.isSafeInteger(u.used) &&
        u.used >= 0 &&
        Number.isSafeInteger(u.size) &&
        u.size > 0
      )
        hooks.onUsage?.({ used: u.used, limit: u.size });
    } else if (type === "user_message_chunk") {
      accept();
    } else if (type === "agent_message_chunk") {
      const block = u.content;
      if (
        block?.type !== "text" ||
        typeof block.text !== "string" ||
        !block.text ||
        (block.annotations?.audience &&
          !block.annotations.audience.includes("user"))
      )
        return;
      accept();
      const warning = notice(block.text);
      if (warning === "retry") return;
      if (warning) {
        problem =
          warning === "quota"
            ? failure("QUOTA", "Antigravity 当前额度不足")
            : failure("AGY", "Antigravity 执行失败，请核对登录和连接");
        return;
      }
      text += block.text;
      hooks.onText?.(block.text);
    } else if (type === "tool_call" || type === "tool_call_update") {
      const id = u.toolCallId;
      if (!idOK(id)) throw isolation();
      const last = tools.get(id);
      const status = u.status ?? last?.status ?? "pending";
      if (!["pending", "in_progress"].includes(status) && !idleStatus(status))
        throw isolation();
      accept();
      const kind = u.kind ?? last?.kind;
      const title =
        kind === "think"
          ? "处理请求"
          : kind === "execute"
            ? "执行命令"
            : valid(u.title)
              ? u.title
              : (last?.title ?? "Antigravity 工具");
      if (last?.status === status && last.title === title) return;
      const tool = { id, title, status };
      tools.set(id, { ...tool, kind });
      if (kind !== "think") hooks.onTool?.(tool);
      settled();
    }
  }
  async function request(method, p, id, cwd, readOnly) {
    const form = method === "elicitation/create";
    const reject = form ? decline : deny;
    if (
      terminal ||
      stopping ||
      !belongs(p) ||
      previous.has("tool:" + (p.toolCallId ?? p.toolCall?.toolCallId))
    )
      return reject;
    const ask = async (body) => {
      await accept();
      if (terminal || stopping || !hooks.onRequest) return;
      const answer = await Promise.race([
        hooks.onRequest({ id: String(id), ...body }),
        finished.promise,
      ]);
      if (!terminal && !stopping) return answer;
    };
    try {
      return form
        ? await question(p, ask)
        : await permission(p, ask, cwd, readOnly);
    } catch {
      return reject;
    }
  }
  function stop() {
    stopping = true;
    finished.resolve();
  }
  function dispose() {
    stop();
    drained.resolve();
    if (turnId) previous.add("turn:" + turnId);
    for (const item of items) previous.add(item);
  }
  async function result(r, disconnect, closed) {
    if (
      !r ||
      (r.sessionId != null && r.sessionId !== sessionId) ||
      !belongs(r) ||
      ![
        "cancelled",
        "end_turn",
        "max_tokens",
        "max_turn_requests",
        "refusal",
      ].includes(r.stopReason)
    )
      throw remote();
    terminal = true;
    finished.resolve();
    accept();
    settled();
    // Neither session/cancel nor a successful prompt receipt alone is a
    // barrier for background tools. A timeout is an unknown outcome.
    const timeout = setTimeout(disconnect, 30000);
    try {
      await drained.promise;
      if (closed()) throw disconnected();
    } finally {
      clearTimeout(timeout);
    }
    if (
      r.stopReason === "cancelled" ||
      (stopping && r.stopReason === "end_turn")
    )
      throw cancelled();
    await accepted;
    if (problem) throw problem;
    if (r.stopReason !== "end_turn")
      throw failure("INCOMPLETE", "Antigravity 本轮未完成，已保留收到的内容");
    if (!text.trim())
      throw failure("EMPTY_REPLY", "Antigravity 未返回可见答复，请核对后再试");
    return { ...receipt(), text };
  }
  return { event, request, stop, dispose, result };
}

export async function openSession({
  cwd,
  model,
  readOnly = true,
  sessionId,
  signal,
  account,
  command,
}) {
  if (signal?.aborted) throw cancelled();
  if (
    !isAbsolute(cwd) ||
    typeof readOnly !== "boolean" ||
    (sessionId && !idOK(sessionId))
  )
    throw isolation();
  let child, verify;
  try {
    const path = await fs.realpath(cwd);
    if (
      path.normalize() !==
      resolve(cwd)
        .normalize()
        .replace(/^\/(var|tmp)\//, "/private/$1/")
    )
      throw isolation();
    cwd = path;
    ({ child, verify } = await start({
      cwd,
      account,
      command,
      sessionId,
      readOnly,
      signal,
    }));
  } catch (e) {
    if (signal?.aborted) throw cancelled();
    throw e instanceof ChatError ? e : isolation();
  }
  const previous = new Set();
  let closed = false,
    busy = false,
    active,
    config,
    ready = false,
    caps;
  const matches = (p) =>
    !!sessionId &&
    p?.sessionId === sessionId &&
    !p.replay &&
    !p.update?.replay &&
    !p._meta?.replay &&
    !p.update?._meta?.replay;
  const rpc = createRPC(child, {
    onEvent(method, p) {
      if (method !== "session/update" || !matches(p)) return;
      const u = p.update;
      if (
        ready &&
        u?.sessionUpdate === "current_mode_update" &&
        u.currentModeId !== "default"
      )
        throw isolation();
      if (ready && u?.sessionUpdate === "config_option_update") {
        for (const key of ["mode", "model", "thought_level"]) {
          const changed = option(u.configOptions, key);
          if (
            changed &&
            changed.currentValue !== option(config, key)?.currentValue
          )
            throw isolation();
        }
      }
      if (active) active.event(p);
      else {
        // session/load replays messages and tools before returning.
        if (u?.messageId) previous.add("msg:" + u.messageId);
        if (u?.toolCallId) previous.add("tool:" + u.toolCallId);
      }
    },
    async onRequest(method, p, id) {
      if (
        method !== "session/request_permission" &&
        method !== "elicitation/create"
      )
        throw isolation();
      if (!active || !matches(p))
        return method === "elicitation/create" ? decline : deny;
      return active.request(method, p, id, cwd, readOnly);
    },
    onClose() {
      closed = true;
      active?.dispose();
    },
  });
  const call = (method, params) => rpc.request(method, params, { signal });
  let resume;
  try {
    const init = await call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { elicitation: { form: {} } },
      clientInfo: { name: "PAtrick", version: "3.1.0" },
    });
    if (init?.protocolVersion !== 1 || init.agentInfo?.version !== "1.6.4")
      throw failure("VERSION", "Antigravity ACP 版本尚未验证");
    caps = init.agentCapabilities;
    resume = caps?.sessionCapabilities?.resume
      ? "session/resume"
      : caps?.loadSession === true || caps?.sessionCapabilities?.load
        ? "session/load"
        : undefined;
    if (sessionId && !resume) throw noResume();
    const opened = await call(sessionId ? resume : "session/new", {
      cwd,
      mcpServers: [],
      ...(sessionId ? { sessionId } : {}),
    });
    if (
      !opened ||
      (sessionId &&
        opened.sessionId != null &&
        opened.sessionId !== sessionId) ||
      (opened.cwd != null && opened.cwd !== cwd)
    )
      throw noResume();
    sessionId = sessionId || opened.sessionId;
    if (!idOK(sessionId)) throw noResume();
    config = await configure(call, sessionId, opened, model);
    signal?.throwIfAborted();
    if (closed) throw disconnected();
    ready = true;
  } catch (e) {
    rpc.close();
    throw signal?.aborted ? cancelled() : remote(e);
  }

  async function send({ text, attachments = [], signal, onWriting, ...hooks }) {
    if (closed) throw disconnected();
    if (busy) throw failure("BUSY", "Antigravity 上一轮尚未结束");
    if (signal?.aborted) throw cancelled();
    const prompt = blocks(
      text,
      attachments,
      caps?.promptCapabilities?.embeddedContext === true,
    );
    busy = true;
    let timer;
    function cancel() {
      active.stop();
      try {
        rpc.notify("session/cancel", { sessionId });
        timer = setTimeout(rpc.close, 10000);
      } catch {
        rpc.close();
      }
    }
    try {
      await verify();
      if (closed) throw disconnected();
      if (signal?.aborted) throw cancelled();
      await onWriting?.();
      if (closed) throw disconnected();
      if (signal?.aborted) throw cancelled();
      active = makeTurn(sessionId, hooks, previous);
      signal?.addEventListener("abort", cancel, { once: true });
      // Keep the prompt RPC registered through cancellation. Human answers
      // and long tools are not limited by the setup request timeout.
      const result = await rpc.request(
        "session/prompt",
        { sessionId, prompt },
        { timeout: 0 },
      );
      return await active.result(result, rpc.close, () => closed);
    } catch (e) {
      if (!active) throw e;
      if (closed) throw disconnected();
      if (!(e instanceof ChatError)) rpc.close();
      throw remote(e);
    } finally {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
      active?.dispose();
      active = undefined;
      busy = false;
    }
  }
  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (active) rpc.notify("session/cancel", { sessionId });
      else if (caps?.sessionCapabilities?.close)
        await rpc.request("session/close", { sessionId }, { timeout: 1500 });
    } catch {
      // A disconnected peer cannot acknowledge session/close.
    } finally {
      rpc.close();
    }
  }
  return { sessionId, canResume: !!resume, send, close };
}
