// Host only. The renderer can return selected text, never a path to open.
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { hash } from "./journal.mjs";

const maxFiles = 4,
  maxBytes = 32 * 1024;
const extensions = new Set(
  "txt md markdown mdx rst adoc csv tsv log json jsonc jsonl ndjson xml yaml yml toml html htm css scss less js jsx cjs mjs ts tsx mts cts py go rs java kt swift c h cpp hpp cs rb php sql vue svelte sh bash zsh lua dart ex exs scala r tex".split(
    " ",
  ),
);
const budget = "一次最多选择 4 个文本附件，合计不超过 32 KiB";
const invalid = "仅支持普通 UTF-8 文本附件，请检查文件类型或内容";
const sensitive = "附件可能包含敏感资料，请移除或脱敏后再选";
const stale = "附件已变化或已发送，请重新选择";
class AttachmentError extends Error {}
function check(ok, message = invalid) {
  if (!ok) throw new AttachmentError(message);
}

function checkName(path) {
  const name = basename(path);
  check(
    name &&
      name.length <= 255 &&
      name === name.trim() &&
      !/[\\/:*?"<>|\p{Cc}\p{Cf}\ufffd]/u.test(name),
  );
  check(
    !name.startsWith(".") &&
      !/(?:credential|secret|password|passwd|passphrase|token|api[-_]?key|keychain|cookie|session|history|^_netrc$|^id_(rsa|ed25519|dsa|ecdsa)|(?:^|[._-])(?:auth|keys?|private|config|settings|pem|p12|pfx)(?:[._-]|$)|密钥|私钥|密码|隐私)/i.test(
        name,
      ) &&
      !path
        .split(sep)
        .some((p) =>
          /^(?:\.ssh|\.aws|\.gnupg|\.git|\.codex|\.gemini|\.config|\.kube|\.env|\.azure|\.antigravity|\.claude|\.docker|credentials|secrets|keychains)$/i.test(
            p,
          ),
        ),
    sensitive,
  );
  check(
    !name.includes(".") || extensions.has(name.split(".").at(-1).toLowerCase()),
  );
  return name;
}
const stamp = (s) =>
  [s.dev, s.ino, s.nlink, s.size, s.ctimeNs, s.mtimeNs].join(":");
async function readSelected(input, remaining) {
  check(isAbsolute(input) && !input.split(sep).includes(".."));
  let path = resolve(input);
  // macOS system aliases. Do not resolve user-chosen links into a grant.
  if (process.platform === "darwin" && /^\/(tmp|var)\//.test(path))
    path = "/private" + path;
  const name = checkName(path);
  check((await realpath(path)).normalize() === path.normalize());
  const before = await lstat(path, { bigint: true });
  check(before.isFile() && before.nlink === 1n);
  check(before.size <= remaining, budget);
  const noLinks =
    process.platform === "darwin"
      ? 0x20000000 /* O_NOFOLLOW_ANY */
      : constants.O_NOFOLLOW;
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | noLinks,
  );
  try {
    const expected = stamp(before);
    check(stamp(await file.stat({ bigint: true })) === expected, stale);
    const buffer = Buffer.alloc(Number(before.size) + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    check(
      bytesRead === buffer.length - 1 &&
        stamp(await file.stat({ bigint: true })) === expected &&
        stamp(await lstat(path, { bigint: true })) === expected,
      stale,
    );
    const bytes = buffer.subarray(0, bytesRead);
    check(isUtf8(bytes));
    const text = bytes.toString("utf8");
    check(
      !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(
        text.replace(/[\t\n\r]/g, ""),
      ),
    );
    check(
      !/-----BEGIN [^-]*(?:PRIVATE KEY|OPENSSH|PGP)|\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_|AKIA[A-Z0-9]{12}|xox[baprs]-|AIza[\w-]{20}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:bearer|basic)\s+[\w+./=-]{5,})|(?:password|passwd|passphrase|token|(?:api|secret|private|access)[ _-]?key|secret|authorization|cookie|database[ _-]?url|密钥|密码|私钥|口令|令牌)["']?\s*[:：=]|\/(?:Users|home|private|tmp|var\/folders)\/|[a-z]:[\\/]Users[\\/]|file:\/\//iu.test(
        text,
      ) && !text.includes(input),
      sensitive,
    );
    return { name, text };
  } finally {
    await file.close();
  }
}

const key = ({ name, text }) => hash(JSON.stringify([name, text]));
export async function pickAttachments(ctx) {
  try {
    const paths = await ctx.pick(true);
    check(Array.isArray(paths) && paths.length <= maxFiles, budget);
    const files = [];
    let remaining = maxBytes;
    for (const path of paths) {
      const file = await readSelected(path, remaining);
      remaining -= Buffer.byteLength(file.text);
      files.push(file);
    }
    // Only fingerprints survive the picker. No paths or unsent bodies in the journal.
    const keys = new Set(files.map(key));
    check(keys.size === files.length, "请选择不同的附件");
    ctx.attachmentKeys ??= new Set();
    for (const id of keys) ctx.attachmentKeys.add(id);
    return files;
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    // File-system errors include private paths. Never expose them to IPC.
  }
  throw new Error("无法读取附件，请重新选择普通文本文件");
}

export function checkedAttachments(ctx, input = []) {
  check(Array.isArray(input) && input.length <= maxFiles, budget);
  let remaining = maxBytes;
  const files = [],
    seen = new Set();
  for (const item of input) {
    check(
      typeof item?.name === "string" &&
        item.name.length <= 255 &&
        typeof item.text === "string" &&
        Object.keys(item).length === 2,
      stale,
    );
    const file = { name: item.name, text: item.text };
    remaining -= Buffer.byteLength(file.text);
    check(remaining >= 0, budget);
    const id = key(file);
    check(!seen.has(id) && ctx.attachmentKeys?.has(id), stale);
    seen.add(id);
    files.push(file);
  }
  return files;
}

// Reserve before the first await so racing sends cannot reuse the same selection.
// Failed conditional writes leave the draft eligible for a retry.
export async function saveWithAttachments(ctx, files, save, ...args) {
  const keys = files.map(key);
  check(
    keys.every((id) => ctx.attachmentKeys?.has(id)),
    stale,
  );
  for (const id of keys) ctx.attachmentKeys.delete(id);
  try {
    return await save(...args);
  } catch (error) {
    for (const id of keys) ctx.attachmentKeys.add(id);
    throw error;
  }
}
