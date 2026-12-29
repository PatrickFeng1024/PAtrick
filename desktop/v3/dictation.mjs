import { spawn } from "node:child_process";
import { join } from "node:path";
import { isUtf8 } from "node:buffer";

const messages = {
  invalid: ["听写请求无效。", "Invalid dictation request."],
  busy: ["听写正在进行中。", "Dictation is already active."],
  host: [
    "请使用打包后的 Apple 芯片 Mac 版 PAtrick，并检查系统隐私权限。",
    "Use the packaged Apple silicon Mac app and check its privacy permissions.",
  ],
  microphone: [
    "请在系统设置的隐私与安全性中允许 PAtrick 使用麦克风。",
    "Allow PAtrick to use the microphone in System Settings → Privacy & Security.",
  ],
  speech: [
    "请在系统设置的隐私与安全性中允许 PAtrick 使用语音识别。",
    "Allow Speech Recognition for PAtrick in System Settings → Privacy & Security.",
  ],
  local: [
    "本机暂不支持该语言，请检查听写语言是否已安装。",
    "On-device recognition is unavailable. Check that the dictation language is installed.",
  ],
  device: [
    "麦克风不可用，请检查声音输入设备。",
    "Microphone unavailable. Check your sound input device.",
  ],
  timeout: ["听写超时，请重试。", "Dictation timed out. Please try again."],
  empty: ["没有听清，请重试。", "No speech detected. Please try again."],
  recognition: [
    "本机听写失败，请检查听写语言和权限，或继续打字。",
    "On-device dictation failed. Check the language and permissions or continue typing.",
  ],
};

function launchHelper(language) {
  if (
    process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    process.type !== "browser" ||
    process.defaultApp ||
    !process.resourcesPath
  )
    throw Error();
  // Keep the signed Electron main process as the direct parent for macOS TCC.
  return spawn(
    join(process.resourcesPath, "..", "Helpers", "PAtrickDictation"),
    ["start", language],
    {
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
}

export function createDictation({ launch = launchHelper } = {}) {
  let active;
  return async function run(input) {
    const { action, language, recordingId, workId, draftId, draftRev } =
      input ?? {};
    const scoped = [recordingId, workId, draftId, draftRev].some(
      (v) => v != null,
    );
    const failure = (key) =>
      Error(
        messages[Object.hasOwn(messages, key) ? key : "recognition"][
          language === "en" ? 1 : 0
        ],
      );
    if (
      !["start", "finish", "cancel"].includes(action) ||
      ((action === "start" || language !== undefined) &&
        !["zh", "en"].includes(language)) ||
      Object.keys(input).some(
        (k) =>
          ![
            "action",
            "language",
            "recordingId",
            "workId",
            "draftId",
            "draftRev",
          ].includes(k),
      ) ||
      (scoped &&
        (![recordingId, workId, draftId].every(
          (v) => typeof v === "string" && v.length > 0 && v.length <= 256,
        ) ||
          !Number.isSafeInteger(draftRev) ||
          draftRev < 0))
    )
      throw failure("invalid");
    // An unscoped cancel is used by the main process on window close.
    const key = scoped
      ? JSON.stringify([recordingId, workId, draftId, draftRev])
      : null;
    if (action !== "start") {
      if (active && active.key !== key && !(action === "cancel" && !scoped))
        return;
      return active?.[action]();
    }
    if (active) throw failure("busy");

    let child;
    try {
      child = launch(language);
    } catch {
      throw failure("host");
    }
    // Only the originating start receives text. Keep the slot until the pipes close.
    const result = Promise.withResolvers();
    let timer,
      fault,
      finishing = false,
      cancelled = false;
    const chunks = [];
    let size = 0;
    function stop(reason) {
      fault ??= reason;
      clearTimeout(timer);
      child.kill("SIGKILL");
    }
    function deadline(ms) {
      clearTimeout(timer);
      timer = setTimeout(() => stop("timeout"), ms);
    }
    active = {
      key,
      finish() {
        if (finishing || cancelled || fault) return;
        finishing = true;
        deadline(10_000);
        child.stdin.write("finish\n");
      },
      async cancel() {
        if (!cancelled) {
          cancelled = true;
          deadline(500);
          child.stdin.end("cancel\n");
        }
        await result.promise;
      },
    };
    deadline(75_000);
    child.on("error", () => {
      fault ??= "host";
    });
    child.stdin.on("error", () => {
      // A final reply can cross a finish command in transit.
      if (
        child.exitCode === null &&
        child.signalCode === null &&
        !finishing &&
        !cancelled
      )
        stop("host");
    });
    child.stdout.on("error", () => stop("recognition"));
    child.stdout.on("data", (chunk) => {
      if (cancelled || fault) return;
      size += chunk.length;
      if (size > 64 * 1024) return stop("recognition");
      chunks.push(chunk);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      active = undefined;
      if (cancelled) return result.resolve("");
      if (fault || code === null)
        return result.reject(failure(fault ?? "host"));
      // Accept one complete reply after exit, never partial or trailing frames.
      const bytes = Buffer.concat(chunks);
      let reply;
      try {
        if (isUtf8(bytes)) reply = JSON.parse(bytes.toString());
      } catch {
        return result.reject(failure("recognition"));
      }
      if (reply && Object.keys(reply).length === 1) {
        if (code === 0 && typeof reply.text === "string" && reply.text.trim())
          return result.resolve(reply.text.trim());
        if (typeof reply.error === "string")
          return result.reject(failure(reply.error));
      }
      result.reject(failure("recognition"));
    });
    return result.promise;
  };
}
