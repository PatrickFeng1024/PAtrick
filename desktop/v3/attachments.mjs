// Host only. Never open renderer-supplied paths. Drops and paste carry bytes.
// The unscoped V3.1 picker remains all-or-nothing for legacy work copies.
import { randomUUID } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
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

function checkName(path, images = false) {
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
    (images && /\.(?:png|jpe?g)$/i.test(name)) ||
      !name.includes(".") ||
      extensions.has(name.split(".").at(-1).toLowerCase()),
  );
  return name;
}
const stamp = (s) =>
  [s.dev, s.ino, s.nlink, s.size, s.ctimeNs, s.mtimeNs].join(":");
async function readSelected(input, remaining, images = false) {
  check(isAbsolute(input) && !input.split(sep).includes(".."));
  let path = resolve(input);
  // macOS system aliases. Do not resolve user-chosen links into a grant.
  if (process.platform === "darwin" && /^\/(tmp|var)\//.test(path))
    path = "/private" + path;
  const name = checkName(path, images);
  check((await realpath(path)).normalize() === path.normalize());
  const before = await lstat(path, { bigint: true });
  check(before.isFile() && before.nlink === 1n);
  if (images && imageType(name)) check(before.size <= imageLimit, imageBudget);
  else check(before.size <= remaining, budget);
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
    return material(name, bytes, input);
  } finally {
    await file.close();
  }
}

function material(name, bytes, input) {
  const mimeType = imageType(name);
  if (mimeType) {
    check(bytes.length <= imageLimit, imageBudget);
    check(
      validImage(mimeType, bytes),
      "图片内容或格式无效，请重新选择 PNG 或 JPEG",
    );
    return { name, mimeType, data: bytes.toString("base64") };
  }
  check(bytes.length <= maxBytes, budget);
  check(isUtf8(bytes));
  const text = bytes.toString("utf8");
  check(
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/[\t\n\r]/g, "")),
  );
  check(
    !/-----BEGIN [^-]*(?:PRIVATE KEY|OPENSSH|PGP)|\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_|AKIA[A-Z0-9]{12}|xox[baprs]-|AIza[\w-]{20}|eyJ[\w-]+\.[\w-]+\.[\w-]+|(?:bearer|basic)\s+[\w+./=-]{5,})|(?:password|passwd|passphrase|token|(?:api|secret|private|access)[ _-]?key|secret|authorization|cookie|database[ _-]?url|密钥|密码|私钥|口令|令牌)["']?\s*[:：=]|\/(?:Users|home|private|tmp|var\/folders)\/|[a-z]:[\\/]Users[\\/]|file:\/\//iu.test(
      text,
    ) &&
      (!input || !text.includes(input)),
    sensitive,
  );
  return { name, text };
}
const key = ({ name, text }) => hash(JSON.stringify([name, text]));
export async function pickAttachments(ctx, request) {
  if (request?.action) return scopedSelection(ctx, request);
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

export function checkedAttachments(ctx, input = [], scope) {
  if (Array.isArray(input) && input.some((item) => item?.ref))
    return resolveSelection(ctx, input, scope);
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
  const scoped = reservations.get(files);
  if (scoped) {
    check(
      scoped.every(
        ([ref, grant]) =>
          ctx.attachmentGrants?.get(ref) === grant &&
          grant.expires > Date.now(),
      ),
      stale,
    );
    for (const [ref] of scoped) ctx.attachmentGrants.delete(ref);
    try {
      return await save(...args);
    } catch (error) {
      for (const [ref, grant] of scoped) ctx.attachmentGrants.set(ref, grant);
      throw error;
    }
  }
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

const imageLimit = 4 * 1024 * 1024;
const imageBudget = "图片合计不超过 4 MiB";
const imageType = (name) =>
  /\.png$/i.test(name)
    ? "image/png"
    : /\.jpe?g$/i.test(name)
      ? "image/jpeg"
      : null;
const dimensions = (width, height) =>
  width > 0 && height > 0 && width * height <= 16_000_000;
const reservations = new WeakMap();

// Bound decoded size as well as the compressed input. Reject mismatched
// extensions, truncated frames, animated PNGs and appended payloads.
function validImage(type, bytes) {
  if (type === "image/png") {
    if (
      bytes.length < 57 ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
    )
      return false;
    const chunks = [];
    for (let offset = 8; offset + 12 <= bytes.length; ) {
      const size = bytes.readUInt32BE(offset);
      const tag = bytes.toString("latin1", offset + 4, offset + 8);
      const end = offset + 8 + size;
      if (
        end + 4 > bytes.length ||
        crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
      )
        return false;
      if (
        offset === 8 &&
        (tag !== "IHDR" ||
          size !== 13 ||
          !dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20)))
      )
        return false;
      if (tag === "acTL") return false;
      if (tag === "IDAT") chunks.push(bytes.subarray(offset + 8, end));
      if (tag === "IEND") {
        if (size || end + 4 !== bytes.length || !chunks.length) return false;
        try {
          const decoded = inflateSync(Buffer.concat(chunks), {
            maxOutputLength: 64 * 1024 * 1024,
          });
          return decoded.length > 0;
        } catch {
          return false;
        }
      }
      offset = end + 4;
    }
    return false;
  }
  if (
    bytes.length < 16 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false;
  let frame = false;
  for (let i = 2; i + 4 < bytes.length; ) {
    if (bytes[i++] !== 0xff) return false;
    while (bytes[i] === 0xff) i++;
    if (i + 3 >= bytes.length) return false;
    const marker = bytes[i++];
    const length = bytes.readUInt16BE(i);
    if (length < 2 || i + length > bytes.length - 2) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (
        length < 8 ||
        !dimensions(bytes.readUInt16BE(i + 3), bytes.readUInt16BE(i + 5))
      )
        return false;
      frame = true;
    }
    if (marker === 0xda)
      return frame && length >= 6 && i + length < bytes.length - 2;
    i += length;
  }
  return false;
}

const validScope = (s) =>
  [s?.workId, s?.draftId].every(
    (id) => typeof id === "string" && id.length && id.length <= 256,
  );
const sameScope = (grant, scope) =>
  grant?.workId === scope.workId && grant?.draftId === scope.draftId;
const fingerprint = (f) =>
  hash(JSON.stringify([f.name, f.mimeType ?? "text/plain", f.text ?? f.data]));
function account(file, totals) {
  if (file.mimeType) {
    totals.image += Buffer.byteLength(file.data, "base64");
    check(totals.image <= imageLimit, imageBudget);
  } else {
    totals.text += Buffer.byteLength(file.text);
    check(totals.text <= maxBytes, budget);
  }
}

async function scopedSelection(ctx, request) {
  const { action, workId, draftId, draftRev } = request;
  check(validScope(request), stale);
  const grants = (ctx.attachmentGrants ??= new Map());
  for (const [ref, grant] of grants)
    if (grant.expires <= Date.now()) grants.delete(ref);
  if (action === "release") {
    for (const ref of request.refs ?? [])
      if (sameScope(grants.get(ref), request)) grants.delete(ref);
    return [];
  }
  check(
    ["pick", "import"].includes(action) &&
      Number.isSafeInteger(draftRev) &&
      draftRev >= 0,
    stale,
  );
  const entries = action === "pick" ? await ctx.pick(true) : request.files;
  check(Array.isArray(entries) && entries.length <= 32, budget);
  const totals = { image: 0, text: 0 };
  const results = [],
    seen = new Set();
  for (const entry of entries) {
    let name = "附件";
    try {
      const raw = action === "pick" ? basename(entry) : entry?.name;
      check(typeof raw === "string" && raw === basename(raw));
      name = checkName(raw, true);
      check(results.length < maxFiles, budget);
      let file;
      if (action === "pick") file = await readSelected(entry, maxBytes, true);
      else {
        check(entry.bytes instanceof Uint8Array);
        const mime = imageType(name);
        if (mime) check(!entry.type || entry.type === mime);
        check(
          entry.bytes.length <= (mime ? imageLimit : maxBytes),
          mime ? imageBudget : budget,
        );
        file = material(name, Buffer.from(entry.bytes));
      }
      if (
        file.mimeType &&
        process.versions.electron &&
        process.type === "browser"
      ) {
        const { nativeImage } = await import("electron");
        check(
          !nativeImage
            .createFromBuffer(Buffer.from(file.data, "base64"))
            .isEmpty(),
          "无法解码图片",
        );
      }
      const digest = fingerprint(file);
      check(!seen.has(digest), "请选择不同的附件");
      check(grants.size < 256, "临时附件过多，请移除不用的材料");
      const next = { ...totals };
      account(file, next);
      Object.assign(totals, next);
      seen.add(digest);
      const ref = randomUUID();
      grants.set(ref, {
        workId,
        draftId,
        draftRev,
        digest,
        expires: Date.now() + 3600000,
      });
      results.push({ ...file, ref, digest });
    } catch (error) {
      results.push({
        name,
        status: "failed",
        error:
          error instanceof AttachmentError
            ? error.message
            : "无法读取附件，请重新选择普通文件",
      });
    }
  }
  return results;
}

function resolveSelection(ctx, input, scope) {
  check(validScope(scope), stale);
  check(input.length <= maxFiles, budget);
  const tokens = [],
    files = [],
    seen = new Set(),
    totals = { image: 0, text: 0 };
  const caps = scope.capabilities;
  for (const item of input) {
    const grant = ctx.attachmentGrants?.get(item?.ref);
    check(
      grant &&
        sameScope(grant, scope) &&
        grant.expires > Date.now() &&
        (scope.draftRev == null || scope.draftRev >= grant.draftRev),
      stale,
    );
    const { name, text, mimeType, data } = item;
    const file = mimeType ? { name, mimeType, data } : { name, text };
    check(
      !seen.has(grant.digest) &&
        fingerprint(file) === grant.digest &&
        item.digest === grant.digest,
      stale,
    );
    const supported = mimeType
      ? (caps?.attachments === true && caps?.images !== false) ||
        caps?.images === true ||
        caps?.image === true ||
        caps?.attachments?.image === true
      : (scope.agent !== "Codex" &&
          caps?.attachments === true &&
          caps?.embeddedContext !== false) ||
        caps?.attachments?.text === true ||
        caps?.embeddedContext === true;
    check(supported, "当前端无法独立发送此附件，请移除或改选支持的智能体");
    seen.add(grant.digest);
    account(file, totals);
    files.push(file);
    tokens.push([item.ref, grant]);
  }
  reservations.set(files, tokens);
  return files;
}
