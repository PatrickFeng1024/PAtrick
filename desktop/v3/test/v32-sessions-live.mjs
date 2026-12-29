// macOS only. PATRICK_LIVE=1 node test/v32-sessions-live.mjs
// Offline, anonymous G2 diagnostics. Exit 2 = foreground coverage incomplete.
// Never substitute a successful transport check for a signed-in conversation.
import cp from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { homedir, release, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createACPRuntime, capabilitySnapshot } from "../acp-runtime.mjs";
import { openSession as openAgy } from "../agy-chat.mjs";
import { createRPC } from "../chat-rpc.mjs";
import { openSession as openCodex } from "../codex-chat.mjs";
import { codexInput, openCodexSession } from "../codex-session.mjs";

const sandbox = "/usr/bin/sandbox-exec";
const offline = String.raw`
(deny network*)
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))`;
// ACP launches its own language server on an ephemeral loopback port.
// Keep all other destinations blocked, including DNS and external APIs.
const loopback = `
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`;
const token = randomUUID().slice(0, 8);
const first =
  "  G2  e\u0301 中文🙂\r\n\tUse no tools. Reply only with " + token + ".  \n";
const follow = "Use no tools. Repeat only the previous eight-character token.";
const stop = "Use no tools. Count from one to a hundred in words.";
const exact = (blocks, text) =>
  blocks?.length === 1 && blocks[0]?.type === "text" && blocks[0].text === text;
const safeError = (e) => {
  if (Number.isSafeInteger(e?.code)) return "RPC " + e.code;
  if (e?.name === "TimeoutError") return "TIMEOUT";
  return [
    "LOGIN",
    "UNAVAILABLE",
    "ISOLATION",
    "VERSION",
    "MODEL",
    "PROTOCOL",
    "TIMEOUT",
    "OFFLINE",
    "ETIMEDOUT",
    "DISCONNECTED",
    "ABORT_ERR",
    "QUOTA",
  ].includes(e?.code)
    ? e.code
    : "OTHER";
};
const version = (s) => /\b\d+\.\d+\.\d+\b/.exec(s)?.[0] ?? "unknown";
const start = cp.spawn;
const execute = cp.execFile;

async function installed(name) {
  const dirs =
    name === "agy"
      ? [join(homedir(), ".local/bin")]
      : process.env.PATH.split(delimiter);
  for (const dir of dirs.filter(isAbsolute)) {
    const path = await realpath(join(dir, name)).catch(() => null);
    if (path) return path;
  }
  return null;
}

// The foreground factories own the sandbox profiles. Add restrictions in this
// standalone process only, retaining their real binaries, flags and RPC traffic.
function guard(root, evidence) {
  const children = new Set();
  for (const [key, launch] of [
    ["spawn", start],
    ["execFile", execute],
  ]) {
    cp[key] = (file, args, options, ...rest) => {
      const p = args.indexOf("-p");
      if (
        file !== sandbox ||
        p < 0 ||
        options.shell ||
        ![options.cwd, options.env.HOME, options.env.TMPDIR].every((d) =>
          d.startsWith(root + sep),
        )
      )
        throw Error();
      const guarded = args.slice();
      guarded[p + 1] += offline;
      const bin = guarded.find((s) => s.startsWith("BIN="))?.slice(4);
      if (
        !bin ||
        !guarded.includes(bin) ||
        guarded.some(
          (arg) => arg.startsWith("AUTH=") && arg !== "AUTH=/dev/null",
        )
      )
        throw Error();
      evidence.launch = { bin, args: guarded, options };
      const child = launch(file, guarded, options, ...rest);
      children.add(child);
      child.once("close", () => children.delete(child));
      if (key === "spawn") {
        const write = child.stdin.write.bind(child.stdin);
        child.stdin.write = (data, ...other) => {
          const { method, params } = JSON.parse(data.toString());
          if (method === "turn/start" || method === "session/prompt") {
            const expected = [first, follow, stop][evidence.prompts.length];
            evidence.prompts.push(
              exact(params.input ?? params.prompt, expected),
            );
          }
          if (method === "turn/interrupt" || method === "session/cancel")
            evidence.cancel = true;
          return write(data, ...other);
        };
      }
      return child;
    };
  }
  return async () => {
    cp.spawn = start;
    cp.execFile = execute;
    for (const child of children) {
      if (child.exitCode == null && child.signalCode == null)
        child.kill("SIGKILL");
    }
    await Promise.all(
      [...children].map(
        (child) => new Promise((resolve) => child.once("close", resolve)),
      ),
    );
  };
}

async function foreground(codex, options, evidence, result) {
  const session = codex
    ? await openCodexSession(openCodex, options)
    : await createACPRuntime(openAgy).open(options);
  try {
    result.capabilities = capabilitySnapshot(session.capabilities);
    const send = async (text, cancel = false) => {
      const stopTurn = new AbortController();
      let accepted = false,
        stream = "";
      try {
        const reply = await session.send({
          text,
          clientMessageId: randomUUID(),
          attachments: [],
          signal: AbortSignal.any([
            stopTurn.signal,
            AbortSignal.timeout(30000),
          ]),
          onRequest: () => ({ cancelled: true }),
          onAccepted(receipt) {
            accepted = receipt.sessionId === session.sessionId;
            if (cancel) stopTurn.abort();
          },
          onText(chunk) {
            stream += chunk;
          },
        });
        return (
          !cancel &&
          accepted &&
          reply.sessionId === session.sessionId &&
          stream === reply.text &&
          reply.text.trim() === token
        );
      } catch (e) {
        if (
          cancel &&
          accepted &&
          stopTurn.signal.aborted &&
          evidence.cancel &&
          e.cancelled
        )
          return true;
        throw e;
      }
    };
    result.streamAndReply = await send(first);
    result.followUp = await send(follow);
    result.cancel = await send(stop, true);
  } finally {
    await session.close();
  }
}

// Login can stop the native factory before initialize (agy) or thread/start
// (Codex). Diagnose the installed peer separately through PAtrick's real RPC.
// No account emulation, artificial replies, tool handlers or permissions.
async function transport(codex, launch, cwd, result) {
  const { args, bin, options } = launch;
  const prefix = args.slice(0, args.indexOf(bin) + 1);
  const state = options.env.TMPDIR;
  if (!codex) {
    // The adapter has already disposed its login-check directory.
    await mkdir(state, { mode: 0o700 });
    prefix[prefix.findIndex((arg) => arg.startsWith("WORK="))] = "WORK=" + cwd;
    prefix[prefix.indexOf("-p") + 1] += loopback;
  }
  const opts = {
    cwd: codex ? state : cwd,
    env: { ...options.env, HOME: state },
    stdio: "pipe",
    shell: false,
  };
  const command = codex
    ? args
    : [
        ...prefix,
        "acp",
        "--gemini-dir",
        "gemini",
        "--sandbox",
        "--disable-telemetry",
        "--include-default-customizations=false",
        "--log-file",
        "/dev/null",
      ];
  const v = cp.spawnSync(sandbox, [...prefix, "--version"], {
    ...opts,
    timeout: 5000,
    encoding: "utf8",
  });
  result.version = version(v.stdout);
  const run = (probe) => withPeer(command, opts, result, probe);
  if (!codex) return run(({ call, rpc }) => probeAgy(call, rpc, cwd, result));
  const resume = await run((peer) => probeCodex(peer, cwd, state, result));
  if (resume) await run(resume);
}

async function withPeer(command, opts, result, probe) {
  const child = start(sandbox, command, opts);
  const closed = new Promise((resolve) => child.once("close", resolve));

  const watcher = {};
  const rpc = createRPC(child, {
    onEvent: (method, params) => watcher.receive?.(method, params),
  });
  const call = (method, params) => {
    result.stage = method;
    return rpc.request(method, params, { timeout: 8000 });
  };
  try {
    return await probe({ call, rpc, watcher });
  } finally {
    await rpc.close();
    await closed;
  }
}

async function probeAgy(call, rpc, cwd, result) {
  const init = await call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { elicitation: { form: {} } },
    clientInfo: { name: "PAtrick", version: "3.2.0" },
  });
  const caps = init.agentCapabilities;
  result.acpV1 = init.protocolVersion === 1;
  result.advertised = {
    image: caps?.promptCapabilities?.image === true,
    embeddedContext: caps?.promptCapabilities?.embeddedContext === true,
    resume: !!(
      caps?.sessionCapabilities?.resume ||
      caps?.sessionCapabilities?.load ||
      caps?.loadSession
    ),
    close: !!caps?.sessionCapabilities?.close,
  };
  if (!result.acpV1) return;
  const { sessionId } = await call("session/new", { cwd, mcpServers: [] });
  if (!sessionId) return;
  const prompt = call("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: first }],
  });
  rpc.notify("session/cancel", { sessionId });
  result.cancelConfirmed = (await prompt).stopReason === "cancelled";
}

async function initializeCodex({ call, rpc }, state) {
  const init = await call("initialize", {
    clientInfo: { name: "patrick", title: "PAtrick", version: "3.2.0" },
    capabilities: { experimentalApi: true },
  });
  if (init.codexHome !== state) return false;
  rpc.notify("initialized");
  return true;
}

async function probeCodex(peer, cwd, state, result) {
  const { call, watcher } = peer;
  result.privateHome = await initializeCodex(peer, state);
  if (!result.privateHome) return;
  const models = await call("model/list", {
    includeHidden: false,
    modelProvider: "openai",
  });
  const model = models.data.find((m) => m.isDefault && !m.hidden);
  if (!model) return;
  result.defaultModel = /^gpt-[a-z0-9.-]{1,40}$/.test(model.model)
    ? model.model
    : "other";
  result.advertised = {
    image: model.inputModalities?.includes("image") === true,
    effort: !!model.supportedReasoningEfforts?.length,
  };
  const config = {
    cwd,
    model: model.model,
    modelProvider: "openai",
    serviceTier: null,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "read-only",
    runtimeWorkspaceRoots: [],
    useSearchMcp: false,
  };
  const opened = await call("thread/start", {
    ...config,
    ephemeral: false,
    environments: [],
    dynamicTools: [],
    allowProviderModelFallback: false,
  });
  const { thread } = opened;
  result.isolated =
    !!thread?.id &&
    thread.cwd === cwd &&
    opened.cwd === cwd &&
    opened.approvalPolicy === "on-request" &&
    opened.approvalsReviewer === "user" &&
    opened.sandbox?.type === "readOnly" &&
    opened.sandbox.networkAccess === false &&
    opened.instructionSources?.length === 0 &&
    opened.runtimeWorkspaceRoots?.length === 0 &&
    (!thread.path || thread.path.startsWith(join(state, "sessions") + sep));
  if (!result.isolated) return;

  await probeTurns(call, thread.id, model.model, result, watcher);
  if (
    result.turns.length !== 2 ||
    !result.turns.every((row) => row.cancelConfirmed)
  )
    return;
  // Reconnect a fresh app-server to this disposable thread only.
  return async (next) => {
    result.resumeAfterRestart = false;
    if (!(await initializeCodex(next, state))) return;
    const resumed = await next.call("thread/resume", {
      ...config,
      threadId: thread.id,
      excludeTurns: true,
    });
    result.resumeAfterRestart =
      resumed.thread?.id === thread.id &&
      resumed.thread.cwd === cwd &&
      resumed.model === config.model &&
      resumed.sandbox?.type === "readOnly" &&
      resumed.sandbox.networkAccess === false &&
      resumed.instructionSources?.length === 0 &&
      resumed.runtimeWorkspaceRoots?.length === 0;
  };
}

async function probeTurns(call, threadId, model, result, watcher) {
  result.turns = [];
  for (const text of [first, follow]) {
    const row = {};
    result.turns.push(row);
    const id = randomUUID(),
      done = Promise.withResolvers(),
      echo = Promise.withResolvers();

    let current;
    watcher.receive = (method, p) => {
      if (p?.threadId !== threadId) return;
      if (
        method === "item/started" &&
        p.item?.type === "userMessage" &&
        p.item.clientId === id
      ) {
        echo.resolve({ turnId: p.turnId, exact: exact(p.item.content, text) });
      }
      if (method === "turn/completed" && p.turn?.id === current)
        done.resolve(p.turn);
    };
    const input = codexInput(text, [], false);
    row.inputExact = exact(input, text);
    const { turn } = await call("turn/start", {
      threadId,
      clientUserMessageId: id,
      input,
      model,
      environments: [],
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      serviceTierForTurn: "default",
    });
    row.accepted = !!turn?.id && turn.status === "inProgress";
    if (!row.accepted) return;
    current = turn.id;
    const interrupt = () =>
      call("turn/interrupt", { threadId, turnId: turn.id });
    // Persistent 0.180.0 threads can ACK turn/start before the new turn is
    // interruptible. Preserve the first rejection even if recovery succeeds.
    let interrupted = false;
    if (text === first) {
      try {
        await interrupt();
        interrupted = true;
        row.immediateInterrupt = "ack";
      } catch (e) {
        if (
          e.code !== -32600 ||
          !/no active turn to interrupt/i.test(e.message)
        )
          throw e;
        row.immediateInterrupt = "RPC -32600 no active turn";
      }
    }
    const echoed = await Promise.race([
      echo.promise,
      done.promise.then(() => null),
      delay(5000, null, { ref: false }),
    ]);
    row.echoExact = echoed?.turnId === turn.id && echoed.exact;
    if (!interrupted && echoed?.turnId !== turn.id) return;
    if (text === follow) {
      try {
        const steered = await call("turn/steer", {
          threadId,
          expectedTurnId: turn.id,
          clientUserMessageId: randomUUID(),
          input: codexInput(stop, [], false),
        });
        result.steerAccepted = steered.turnId === turn.id;
      } catch (e) {
        result.steerError = safeError(e);
      }
    }
    if (!interrupted) await interrupt();
    const end = await Promise.race([
      done.promise,
      delay(5000, null, { ref: false }),
    ]);
    row.cancelConfirmed = end?.id === turn.id && end.status === "interrupted";
    if (!row.cancelConfirmed) return;
  }

  watcher.receive = undefined;
}

async function check(name, command, root) {
  const codex = name === "codex";
  const cwd = join(root, name);
  await mkdir(cwd, { mode: 0o700 });
  const evidence = { prompts: [] },
    result = { adapter: {}, transport: {} };
  const restore = guard(root, evidence);
  try {
    if (!command) throw Object.assign(Error(), { code: "UNAVAILABLE" });
    await foreground(
      codex,
      {
        cwd,
        command,
        workId: randomUUID(),
        readOnly: true,
        signal: AbortSignal.timeout(15000),
      },
      evidence,
      result.adapter,
    );
  } catch (e) {
    result.adapter.blocked = safeError(e);
  } finally {
    await restore();
  }
  result.adapter.promptChecks = evidence.prompts;
  if (
    result.adapter.blocked === "LOGIN" &&
    evidence.launch &&
    !evidence.prompts.length
  ) {
    try {
      await transport(codex, evidence.launch, cwd, result.transport);
    } catch (e) {
      result.transport.blocked = safeError(e);
      if (!codex && e.code === -32000) result.transport.reason = "LOGIN";
    }
  }
  result.emptyAfter = (await readdir(cwd)).length === 0;
  return result;
}

async function main() {
  if (process.env.PATRICK_LIVE !== "1" || process.platform !== "darwin")
    throw Error();
  const names = ["codex", "agy"];
  const commands = await Promise.all(names.map(installed));
  const root = await mkdtemp(join(await realpath(tmpdir()), "patrick-g2-"));
  const { HOME, CODEX_HOME, TMPDIR } = process.env;
  const report = {
    system: "Darwin " + release() + " " + process.arch,
    mode: "offline / anonymous / read-only",
    agents: {},
  };
  try {
    const home = join(root, "home");
    await mkdir(home, { mode: 0o700 });
    Object.assign(process.env, { HOME: home, CODEX_HOME: home, TMPDIR: root });
    if (homedir() !== home || tmpdir() !== root) throw Error();
    for (const [index, name] of names.entries()) {
      report.agents[name] = await check(name, commands[index], root);
    }
  } finally {
    for (const [name, value] of Object.entries({ HOME, CODEX_HOME, TMPDIR })) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
    report.disposed = true;
  }
  const complete = Object.values(report.agents).every(
    ({ adapter: a, emptyAfter }) =>
      emptyAfter &&
      a.streamAndReply &&
      a.followUp &&
      a.cancel &&
      a.promptChecks.length === 3 &&
      a.promptChecks.every(Boolean),
  );
  report.foreground = complete ? "passed" : "incomplete";
  if (!complete) process.exitCode = 2;
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main)
  await main().catch((e) => {
    process.exitCode = 1;
    console.error("G2 setup or cleanup failed", safeError(e));
  });
