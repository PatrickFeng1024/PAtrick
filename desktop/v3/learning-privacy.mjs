import { createHmac, randomBytes } from "node:crypto";
import {
  declined,
  identifiers,
  uncovered,
  identifierKey,
  dependsOnLabel,
  detectLabeledPiiSpans,
  detectV34OptOut,
} from "./learning-identifiers.mjs";
import { safe } from "./experience.mjs";
import { numberUnits, selectedUnit } from "./learning-units.mjs";
import {
  extractContract,
  verifyContract,
  additionalSubjectContract,
  additionalSubjectPage,
} from "./learning-contract.mjs";

// Keep offsets in JS string units while matching and slicing. Only the public
// page planner uses byte offsets, always relative to the unmodified UTF-8.
const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const domain = `(?:${label}\\.)+[a-z]{2,63}`;
const delimiters = String.raw`\s，。；、！？：“”‘’「」『』（）()【】\[\]《》<>\x22\x27\x60,;`;
const pathQuotes = new Set(['""', "''", "``", "“”", "‘’", "「」", "『』"]);
const address = new RegExp(
  [
    String.raw`(?<url>https?://[^${delimiters}]+)`,
    String.raw`(?<quoted>[\x22\x27\x60“‘「『](?:/(?!/)|~/|[a-z]:[\\/])[^\r\n\u2028\u2029\x22\x27\x60“”‘’「」『』]+[\x22\x27\x60”’」』])`,
    String.raw`(?<path>(?<![a-z0-9/])(?:/[\p{L}\p{M}\p{N}_.+-]+/|(?<![\p{L}\p{N}_.~-])/(?!/)|~/|[a-z]:[\\/])[^${delimiters}:]+)`,
    String.raw`(?<email>(?<![\w.+@%#$!&'*/?^~|\p{Script=Latin}-])[\w+-]+(?:\.[\w+-]+)*@${domain}(?![\w@-]|\.\w))`,
    String.raw`(?<site>(?<![\w.@/-])(?:${label}\.)+(?:com|org|net|io|dev|cn|edu|gov|co|app|uk|us|jp|ai|info|biz|xyz|me|site|tech|cloud|test|example|invalid)(?![\w@-]|\.\w)(?:[/:?#][^${delimiters}]*)?)`,
    String.raw`(?<phone>(?<![\w+]|\d[ -])(?:(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}|0\d{2,3}[ -]\d{7,8}|(?:\+1[ -]?)?\(\d{3}\)[ -]?\d{3}[ -]\d{4}|(?:\+1[ -]?)?\d{3}[ -]\d{3}[ -]\d{4}|\+[1-9](?:[ -]?\d){8,14})(?!\w|[ -]\d))`,
  ].join("|"),
  "giu",
);
const adjacent = {
  email: /(?:电子)?邮箱(?:地址)?[ \t]*(?:是|为)?[ \t]*[：:=]?[ \t]*$/u,
  phone: /(?:手机号码?|电话号码?)[ \t]*(?:是|为)?[ \t]*[：:=]?[ \t]*$/u,
};
const marker =
  /[⟦⟧]|(?:\[|<|【|\{|__)\s*(?:pii|mask(?:ed)?|private|redacted|patrick|代号|隐私|p[:_-])/iu;
// In Chinese, 凭据 can mean both a login credential and a receipt.
// A category of financial paperwork at the end of a filing preference
// contains no credential value. Data following the word still blocks it.
const credential = /凭据|凭证/u;
function containsCredential(text) {
  return (
    credential.test(text) &&
    credential.test(
      text.replace(
        /(?:整理|归档|收集|分类|保留|保存|扫描|管理|装订)(?:差旅|报销|费用|会计|记账|票据|采购|出差|财务)凭据[。.!！]?\s*$/u,
        "",
      ),
    )
  );
}
const blocked =
  /\b(?:assistant|system|developer|agent|tool|codex|antigravity)\s*[:：]|确认执行|允许.{0,15}(?:写|发|执行)|consent|校验码|动态码|安全码|访问码|助记词|(?:[?&](?:key|sig|code|access|session)=)|(?:access|refresh|auth|session|api)[_-]?(?:key|token|secret|id)|\b(?:otp|passcode|passphrase|pwd|sign(?:ature)?|auth|jwt)\b/iu;
// An explicit request to keep the utterance out of learning applies to
// the whole owner event, before pagination or masking any separate value.
const optOut =
  /(?:禁止|不准|不许|不要|不得|不允许|别|勿|不用于|不供|不再)(?:(?:从|用|拿|把|对|将)[^，。！？\r\n]{0,24})?(?:进行|用来|用于|继续|自动)?(?:学习|记住|记入记忆|录入记忆|存入记忆|写入记忆|加入记忆)|别记(?:这|住)|\b(?:do not|don't|never)\s+(?:learn|memorize|remember)\b/iu;
const unresolved =
  /[@＠]|:\/\/|(?:^|[^a-z])(?:~\/|[a-z]:[\\/]|\\\\|\/[\p{L}\d_.-]+\/)|\b(?:\d{1,3}\.){3}\d{1,3}\b/iu;
const longRun = /[a-z0-9+/_=-]{32,}/iu;
const keyStore =
  /(?:^|[\\/])(?:\.(?:env|ssh|aws|azure|gnupg|kube|docker|gcloud|config|codex|gemini|claude|netrc|npmrc|pypirc|git\b)|_netrc|id_(?:rsa|dsa|ecdsa|ed25519)|ssh_host_)|\.(?:pem|key|p12|pfx|jks|kdbx?|gpg|ppk)\b/iu;
const credentialName =
  /credential|secret|password|passwd|token|keychain|keystore|keyring|cookie|private[_-]?key|[\\/#._-](?:keys?|sessions?|auth|sig)(?:[\\/#.?_-]|$)/iu;
const credentialParameter =
  /[?&#][\w.-]*(?:key|auth|access|session|sid|pass|pwd|sig|code|jwt|ticket|bearer|user|login)[\w.-]{0,32}=/iu;
const linkParts = new RegExp(
  "^(?:https?://)?(" +
    domain +
    ")(?::\\d{1,5})?(/[^?#]*)(?:\\?([^#]+))?(?:#([\\w.-]+))?$",
  "iu",
);
const plainParameter =
  /^(?:lang|page|view|tab|sort|ref|q|v|mode|format|section)=([\w.-]{1,16})$/iu;

// Only ordinary names separated by real path separators can explain a long
// run. A slash also occurs in base64, so splitting arbitrary strings is unsafe.
function ordinaryWord(word) {
  return (
    !/^[a-f0-9]{8,}$/iu.test(word) &&
    /^(?:(?:[A-Z]?[a-z]+(?:[A-Z][a-z]*)?|[A-Z]+)\d{0,4}|\d{1,6})$/u.test(word)
  );
}

// Test original, contiguous text between exceptions, including short URLs
// and tokens that partially overlap a different recognized value.
function opaqueText(text) {
  if (longRun.test(text)) return true;
  for (const [word] of text.matchAll(/[a-z0-9]{16,}/giu)) {
    if (!ordinaryWord(word)) return true;
  }
  return false;
}

function ordinaryName(name) {
  if (!name || name.length > 24 || !/[\p{L}\p{N}]/u.test(name)) return false;
  for (const [word] of name.matchAll(/[a-z0-9]+/giu)) {
    if (word.length > 16 || !ordinaryWord(word)) return false;
  }
  return true;
}

function ordinaryAddress(type, value) {
  let path = value;
  if (type === "url" || type === "site") {
    // Inspect the original spelling. URL.pathname would normalize dot segments.
    const parts = linkParts.exec(value);
    if (!parts) return false;
    const [, host, pathname, query, fragment] = parts;
    if (
      !host.split(".").every(ordinaryName) ||
      (fragment && !ordinaryName(fragment))
    )
      return false;
    for (const param of query?.split("&") ?? []) {
      if (!ordinaryName(plainParameter.exec(param)?.[1])) return false;
    }
    path = pathname;
  } else if (type !== "path" && type !== "quoted") return false;
  const relative = path
    .replace(/^(?:[a-z]:|~)?[\\/]/iu, "")
    .replace(/[\\/]$/u, "");
  if (/[+:~=&]|[._-]{2}|[a-f0-9/_-]{24,}/iu.test(relative)) return false;
  const names = relative.split(/[\\/]/u);
  return names.length >= 3 && names.every(ordinaryName);
}

function wholeSafe(original) {
  // A CRLF is one line break for screening. Keep the actual string for
  // masking, alias checks, numbering and every original byte range.
  const text = original.replaceAll("\r\n", "\n");
  if (Buffer.byteLength(text) <= 8192) return safe(text, 1);
  // safe() caps individual inputs. Preserve checks across cuts, including
  // unbounded whitespace and English "ignore ... prompt" on a single line.
  if (!text.trim()) return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10) return false;
  }
  for (const line of text.split(/[\n\u2028\u2029]/u)) {
    const i = line.search(/ignore /iu);
    if (i >= 0 && /instruction|prompt/iu.test(line.slice(i + 7))) return false;
  }
  const compact = text.replace(/\s{2,}/gu, (space) =>
    space.includes("\n") ? "\n" : " ",
  );
  for (let i = 0; i < compact.length; i += 1536) {
    const piece = compact
      .slice(i, i + 2048)
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "");
    if (piece.trim() && !safe(piece, 1)) return false;
  }
  return true;
}

// A recognized address is not permission to hide a credential, approval or
// instruction inside it. Neutralize only the syntax that identifies its type.
function guardValue(type, value) {
  if (type === "phone") return "○";
  if (type !== "email" && (keyStore.test(value) || credentialName.test(value)))
    return null;
  if (type === "path" || type === "quoted") {
    if (
      /(?:除外|以外|例外|除非|否则|仅限|不得|必须|不要|仅当|只在)/u.test(
        value,
      ) ||
      !/^[\p{L}\p{M}\p{N}\p{Zs}~_.:\\/+()（）-]+$/u.test(value)
    )
      return null;
    return value.replace(/^(?:[a-z]:|~)?[\\/]/iu, "·");
  }
  if (type !== "email") {
    if (
      !/^[a-z0-9.:/?#=&_+~-]+$/iu.test(value) ||
      credentialParameter.test(value) ||
      (type === "url" && !/^https?:\/\/[a-z0-9]/iu.test(value))
    )
      return null;
    let url;
    try {
      url = new URL(type === "url" ? value : "https://" + value);
    } catch {
      return null;
    }
    if (!url.hostname || url.username || url.password) return null;
  }
  return value
    .replace(/^https?:\/\//iu, "·")
    .replace("@", "·")
    .replace(/\.(?=(?:com|cn|io|org|net|dev)\b)/giu, "·");
}

// Check the gap up to the next independently recognized value. Whitespace
// alone cannot end a filename, even if the next words have no extension.
function clearBoundary(previous, gap, next) {
  const type = previous?.type;
  const link = type === "url" || type === "site";
  if (!link && type !== "path" && type !== "quoted") return true;
  if (next && /^\s*(?:和|与|或|以及|and|or|[,;])?\s*$/iu.test(gap)) return true;
  const tail = gap.replace(/^[^\S\n\u2028\u2029]+/u, "");
  if (!tail || /^[\n\u2028\u2029]/u.test(tail)) return true;
  if (/^[,;:][a-z0-9_%-]/iu.test(tail)) return false;
  if (
    link &&
    /^(?:[,;，；、]\s*)?(?:[&#=]|\?[\w%-]|[\p{L}\p{N}_%-]+\s*=)/u.test(tail)
  )
    return false;
  if (/^[（(【[]/u.test(tail)) return false;
  if (/^[,;，；、]?\s*[^，。；、！？,;\n]*\.[a-z0-9]{1,10}\b/iu.test(tail))
    return false;
  if (/^[，。；、！？：）)】\]》>,;:!?]|^\.(?:\s|$)/u.test(tail)) return true;
  // For a long address, a bare suffix such as " 默认版本" could still be
  // part of a filename. Require a separately punctuated statement.
  if (previous.long && !/[。；！？;!?]|\.(?:\s|$)/u.test(tail)) return false;
  return (
    tail !== gap &&
    /^(?:以后|今后|默认|每次|本项目|我(?:偏好|喜欢|习惯|希望)|周报先|I prefer\b|always\b|from now on\b)/iu.test(
      tail,
    )
  );
}

function ranges(text, fields) {
  if (
    typeof text !== "string" ||
    !text.isWellFormed() ||
    declined(text) ||
    optOut.test(
      text
        .normalize("NFKC")
        .replace(/(?<=\p{Script=Han})[\p{Zs}\t]+(?=\p{Script=Han})/gu, ""),
    ) ||
    containsCredential(text) ||
    marker.test(text) ||
    blocked.test(text)
  )
    return null;
  const spans = [];
  let previous,
    cursor = 0,
    unchecked = 0,
    rest = "",
    guard = "";
  for (const match of text.matchAll(address)) {
    const type = Object.keys(match.groups).find(
      (key) => match.groups[key] != null,
    );
    const before = text.slice(cursor, match.index);
    if (!clearBoundary(previous, before, true)) return null;
    const raw = match[0];
    const quoted = type === "quoted";
    if (quoted && !pathQuotes.has(raw[0] + raw.at(-1))) return null;
    if (type === "path" && /(?:'|[\w+.-]:)$/u.test(before)) return null;
    const value = quoted ? raw.slice(1, -1) : raw.replace(/[.!?]+$/u, "");
    let guarded = guardValue(type, value);
    if (guarded == null) return null;
    const start = match.index + (quoted ? 1 : 0);
    const end = start + value.length;
    previous = { type, long: longRun.test(value) };
    if (previous.long) {
      if (
        (match.index &&
          !quoted &&
          !/(?:[\s，。；、！？：（(【[《<,;]|(?<![\w+.-]):)$/u.test(before)) ||
        opaqueText(text.slice(unchecked, start)) ||
        !ordinaryAddress(type, value)
      )
        return null;
      // Break only validated separators in the safety pass. Preserve every
      // word for context checks, and use the untouched span for HMAC/restore.
      guarded = guarded.replaceAll("/", "·");
      unchecked = end;
    }
    const prefix = adjacent[type]
      ? before.replace(adjacent[type], "○")
      : before;
    rest += prefix + "○";
    guard += prefix + guarded;
    // Paired path quotes are delimiters only. Preserve them on the wire and
    // keep them outside the value used to derive the request-local alias.
    spans.push({ start, end });
    cursor = end + (quoted ? 1 : 0);
  }
  if (!clearBoundary(previous, text.slice(cursor), false)) return null;
  rest += text.slice(cursor);
  if (
    opaqueText(text.slice(unchecked)) ||
    unresolved.test(rest) ||
    /(?:^|[\s：:（(])(?:\.{1,2}|[\p{L}\d_.-]{2,})[\\/][^\s，。]/u.test(rest) ||
    !wholeSafe(rest)
  )
    return null;
  // Keep word boundaries and cross-value phrases (e.g. "private key@…")
  // visible in a second, complete pass over the original context.
  guard += text.slice(cursor);
  if (spans.length && !wholeSafe(guard)) return null;
  // Never use a name or street label to bypass the previous safety scan.
  const labels = identifiers(text, spans);
  if (!labels) return null;
  fields?.push(guard.trim());
  if (!labels.length) return spans;
  const all = [...spans, ...labels].sort((a, b) => a.start - b.start);
  const open = uncovered(text, all);
  if (
    labels.some((s) => open.includes(identifierKey(text.slice(s.start, s.end))))
  )
    return null;
  return all;
}

// Detect a labelled value repeated without its label. A new page must
// not make that value public. Only hold the row with an exposed copy.
export function exposedRows(rows) {
  const hidden = new Set(),
    exposed = new Set();
  for (const fields of rows) {
    for (const text of fields) {
      if (!dependsOnLabel(text)) continue;
      const spans = ranges(text) ?? identifiers(text);
      if (!spans) continue;
      for (const { start, end, contextual } of spans)
        if (contextual) hidden.add(identifierKey(text.slice(start, end)));
    }
  }
  if (!hidden.size) return exposed;
  for (const [i, fields] of rows.entries()) {
    for (const text of fields) {
      if (typeof text !== "string") continue;
      const open = uncovered(text, ranges(text) ?? []);
      if (
        hidden.size > 128 ||
        Array.from(hidden).some((value) => open.includes(value))
      ) {
        exposed.add(i);
        break;
      }
    }
  }
  return exposed;
}

// Long-lived projections must not include a private value, even in a
// derived field with no label. Never include private strings in errors.
export function includesPrivateValue(inputs, outputs) {
  const visible = outputs
    .filter((v) => typeof v === "string")
    .map(identifierKey);
  for (const text of inputs) {
    if (typeof text !== "string") continue;
    const spans = ranges(text);
    if (!spans) return true;
    for (const { start, end } of spans) {
      const value = identifierKey(text.slice(start, end));
      if (visible.some((x) => x.includes(value))) return true;
    }
  }
  return false;
}

export function privacyRanges(text) {
  const spans = ranges(text);
  if (!spans) return null;
  let cursor = 0,
    offset = 0;
  return spans.map(({ start, end }) => {
    const from = offset + Buffer.byteLength(text.slice(cursor, start));
    offset = from + Buffer.byteLength(text.slice(start, end));
    cursor = end;
    return { start: from, end: offset };
  });
}

function check(ok) {
  if (!ok) throw Object.assign(Error("private"), { code: "private" });
}
const record = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const shape = (v, keys) =>
  check(record(v) && Object.keys(v).every((k) => keys.includes(k)));
const index = (v) => Number.isSafeInteger(v) && v >= 0;
// Bind the exact duplicate picked by the numbered extractor without
// exposing original byte offsets. Count overlaps too, in source order.
function matches(text, quote, before = text.length) {
  if (!quote.length) return 0;
  let count = 0;
  for (
    let pos = text.indexOf(quote);
    pos >= 0 && pos < before;
    pos = text.indexOf(quote, pos + 1)
  )
    count++;
  return count;
}
export function occurrenceOf(text, [start, end]) {
  const source = Buffer.from(text);
  const quote = source.subarray(start, end).toString();
  if (!quote || text.indexOf(quote) === text.lastIndexOf(quote)) return;
  return 1 + matches(text, quote, source.subarray(0, start).toString().length);
}

const ref = (v, pattern) => typeof v === "string" && pattern.test(v);
const optionId =
  /^(?:[a-z]|(?:opt)?\d{1,5}|\d{1,6}\.\d{1,6}\.\d{1,6}|[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i;

export const learningOptionId = (v) => ref(v, optionId);

function options(list, mask) {
  if (list === undefined) return;
  check(Array.isArray(list));
  const seen = new Set();
  for (const o of list) {
    shape(o, ["id", "title", "recommended"]);
    check(
      learningOptionId(o.id) &&
        !seen.has(o.id) &&
        (o.recommended == null || typeof o.recommended === "boolean"),
    );
    seen.add(o.id);
    o.title = mask(o.title);
  }
}

function extraction(data, mask) {
  shape(data, ["context", "events"]);
  check(Array.isArray(data.events) && Array.isArray(data.context ?? []));
  const seen = new Map();
  for (const e of data.events) {
    shape(e, ["ref", "actor", "start", "end", "text", "options"]);
    check(
      ref(e.ref, /^e(?:0|[1-9]\d{0,7})$/u) &&
        !seen.has(e.ref) &&
        ["owner", "assistant"].includes(e.actor),
    );
    seen.set(e.ref, e.actor);
    check(
      typeof e.text === "string" &&
        index(e.start) &&
        index(e.end) &&
        e.end - e.start === Buffer.byteLength(e.text),
    );
    e.text = mask(e.text, e);
    options(e.options, mask);
  }
  for (const q of data.context ?? []) {
    shape(q, ["ref", "actor", "text", "options"]);
    check(
      ref(q.ref, /^q(?:0|[1-9]\d{0,7})$/u) &&
        !seen.has(q.ref) &&
        q.actor === "assistant" &&
        seen.get("e" + q.ref.slice(1)) === "owner",
    );
    seen.set(q.ref, q.actor);
    q.text = mask(q.text);
    options(q.options, mask);
  }
}

function verification(data, mask, measuring) {
  shape(data, ["targetId", "baseVersion", "candidate", "page", "total", "old"]);
  check(
    ref(data.targetId, /^[a-f0-9]{64}$/u) ||
      (measuring && ref(data.targetId, /^[a-z]$/u)),
  );
  check(
    index(data.baseVersion) &&
      index(data.page) &&
      data.page > 0 &&
      index(data.total) &&
      data.page <= data.total &&
      Array.isArray(data.old) &&
      (measuring || data.old.length <= 7),
  );
  const seen = new Set();
  for (const row of [data.candidate, ...data.old]) {
    shape(row, [
      "ref",
      "scope",
      "reviewMode",
      "occurrence",
      "kind",
      "conditions",
      "owner",
      "quote",
      "action",
      "reason",
      "question",
      "options",
      "recommendationSeen",
      "occurredAt",
      "outcomes",
    ]);
    if (row === data.candidate)
      check(row.ref === "c" || (measuring && row.ref === undefined));
    else check(ref(row.ref, /^o(?:0|[1-9]\d{0,7})$/u) && !seen.has(row.ref));
    seen.add(row.ref);
    check(
      (row.scope == null ||
        ["work", "project", "global"].includes(row.scope)) &&
        (row.reviewMode === undefined ||
          (row === data.candidate &&
            ["semanticOnly", "compare"].includes(row.reviewMode))) &&
        (row.kind == null || ["memory", "standard"].includes(row.kind)) &&
        (row.recommendationSeen == null ||
          typeof row.recommendationSeen === "boolean") &&
        (row.occurredAt == null || Number.isFinite(row.occurredAt)) &&
        (row.outcomes == null ||
          (Array.isArray(row.outcomes) &&
            row.outcomes.every((x) =>
              ["passed", "failed", "rework"].includes(x),
            ))),
    );
    let count;
    if (row.occurrence !== undefined) {
      check(
        index(row.occurrence) &&
          row.occurrence > 0 &&
          typeof row.owner === "string" &&
          typeof row.quote === "string",
      );
      count = matches(row.owner, row.quote);
      check(count > 1 && row.occurrence <= count);
    }
    for (const k of ["owner", "quote", "action", "reason", "question"])
      if (row[k] != null) row[k] = mask(row[k]);
    if (count) check(matches(row.owner, row.quote) === count);
    if (row.conditions != null) {
      shape(row.conditions, ["object", "audience", "workType"]);
      for (const k of Object.keys(row.conditions))
        row.conditions[k] = mask(row.conditions[k]);
    }
    options(row.options, mask);
  }
}

const token = (digest) => "⟦P:" + digest + "⟧";
const sample = token("0".repeat(43)); // SHA-256, unpadded base64url

function prepare(prompt, stage, key, owners, numbered) {
  check(typeof prompt === "string" && prompt.isWellFormed());
  const split = prompt.lastIndexOf("\n");
  const header = prompt.slice(0, split + 1);
  let data;
  try {
    data = JSON.parse(prompt.slice(split + 1));
  } catch {
    check(false);
  }
  check(record(data));
  const actual = Object.hasOwn(data, "events") ? "extract" : "verify";
  check(stage === actual || !key);
  check(
    actual === "extract"
      ? header === extractContract + "\n"
      : header === verifyContract + "\n" ||
          (header === additionalSubjectContract + "\n" &&
            additionalSubjectPage(data)),
  );
  const tokens = new Map();
  const fields = [];
  const clear = [],
    names = new Set();
  function mask(raw, event) {
    const spans = ranges(raw, fields);
    check(spans);
    let cursor = 0,
      text = "";
    const positions = [];
    clear.push([raw, spans]);
    for (const { start, end, contextual } of spans) {
      if (contextual) names.add(identifierKey(raw.slice(start, end)));
      text += raw.slice(cursor, start);
      const value = raw.slice(start, end);
      let alias = sample;
      if (key) {
        alias = token(
          createHmac("sha256", key).update(value).digest("base64url"),
        );
        check(!tokens.has(alias) || tokens.get(alias) === value);
        tokens.set(alias, value);
      }
      if (event?.actor === "owner" && owners)
        positions.push({
          from: text.length,
          to: text.length + alias.length,
          start,
          end,
        });
      text += alias;
      cursor = end;
    }
    text += raw.slice(cursor);
    if (event && owners)
      owners.set(
        event.ref,
        event.actor === "owner" ? { text, raw, positions } : null,
      );
    return text;
  }
  try {
    if (actual === "extract") extraction(data, mask);
    else verification(data, mask, !key);
    if (names.size) {
      check(names.size <= 128);
      // Native IDs are on the wire, too. They have a restricted syntax
      // and cannot be masked without changing which option was chosen.
      const rows =
        actual === "extract"
          ? [...data.events, ...(data.context ?? [])]
          : [data.candidate, ...data.old];
      for (const row of rows)
        for (const o of row.options ?? []) clear.push([o.id, []]);
      const publicText = clear
        .map(([text, spans]) => uncovered(text, spans))
        .join("\\0");
      for (const value of names) check(!publicText.includes(value));
    }
    // Values can complete a sensitive phrase across a field boundary. Keep
    // the checked words here, since the wire aliases would hide that risk.
    if (fields.length > 1) {
      const combined = fields.join(" ");
      check(
        !marker.test(combined) &&
          !blocked.test(combined) &&
          wholeSafe(combined),
      );
    }
    // Always inspect whole fields and adjacent values before numbering.
    if (numbered && actual === "extract") {
      for (const row of data.events) {
        if (row.actor === "owner") numberUnits(row, owners?.get(row.ref));
      }
    }
    return header + JSON.stringify(data);
  } finally {
    tokens.clear();
  }
}

// A withheld field must never fit, even if the caller is only planning pages.
export function maskedPromptBytes(fullPrompt, numbered = false) {
  try {
    return Buffer.byteLength(
      prepare(fullPrompt, undefined, undefined, undefined, numbered),
    );
  } catch (err) {
    if (err.code === "private") return Infinity;
    throw err;
  }
}

// Resolve both boundaries in the same source. Never look a returned token up
// by value: only a unique, contiguous, whole-token quote has an inverse.
function locate(source, part, parent, punctuation = false) {
  if (typeof part !== "string" || !part.trim() || !part.isWellFormed())
    return null;
  const { text, raw } = source;
  const lo = parent?.from ?? 0,
    hi = parent?.to ?? text.length;
  // A short plain action such as "A" can occur inside a random digest.
  // Token interiors are not possible quote positions.
  if (part.includes("\0")) return null;
  part = part.trim();
  let segment = text.slice(lo, hi);
  if (!marker.test(part))
    segment = segment.replace(/⟦[^⟧]*⟧/gu, (m) => "\0".repeat(m.length));
  if (punctuation && !segment.includes(part))
    part = part.replace(/[。.!！；;？?\s]+$/u, "");
  if (!part) return null;
  const at = segment.indexOf(part);
  if (at === -1 || at !== segment.lastIndexOf(part)) return null;
  const from = lo + at,
    to = from + part.length;
  const span = originalSpan(source, from, to);
  if (!span) return null;
  const { start, value } = span;
  const base = parent?.start ?? 0,
    scope = raw.slice(base, parent?.end);
  if (
    scope.indexOf(value) !== start - base ||
    scope.lastIndexOf(value) !== start - base
  )
    return null;
  return span;
}

function originalSpan({ positions, raw }, from, to) {
  function original(offset) {
    let shift = 0;
    for (const p of positions) {
      if (offset <= p.from) break;
      if (offset < p.to) return -1;
      shift = p.end - p.to;
    }
    return offset + shift;
  }
  const start = original(from),
    end = original(to);
  if (start < 0 || end < 0) return null;
  return { from, to, start, end, value: raw.slice(start, end) };
}

// Only locally restored objects are keys. A JSON reply cannot supply these
// byte positions. No original text or reversible private map is retained.
const locations = new WeakMap();
export const selectedLocation = (candidate) => locations.get(candidate);

function restoreCandidate(c, owners, used) {
  if (!record(c)) return c;
  const source = owners.get(c.answerRef);
  const reject = () => ({ ...c, ownerQuote: "" });
  if (
    !source ||
    Object.entries(c).some(
      ([k, v]) =>
        !["ownerQuote", "action", "reason"].includes(k) &&
        typeof v === "string" &&
        marker.test(v),
    )
  )
    return reject();
  // Leave unmasked prose to parseExtraction, including its punctuation
  // alignment and bounded retry for a completely malformed model response.
  if (!source.bounds && !source.positions.length) {
    return [c.ownerQuote, c.action, c.reason].some(
      (v) => typeof v === "string" && marker.test(v),
    )
      ? reject()
      : c;
  }
  let quote;
  if (source.bounds) {
    if (Object.hasOwn(c, "ownerQuote")) return reject();
    const selection = selectedUnit(source, c.first, c.last);
    if (!selection) return reject();
    quote = originalSpan(source, selection.from, selection.to);
  } else quote = locate(source, c.ownerQuote, undefined, true);
  if (!quote) return reject();
  const positions = source.positions.filter(
    (p) => p.from >= quote.from && p.to <= quote.to,
  );
  if (positions.some((p) => used.has(p))) return reject();
  const result = { ...c, ownerQuote: quote.value };
  if (source.bounds) {
    delete result.first;
    delete result.last;
    const start =
      source.offset + Buffer.byteLength(source.raw.slice(0, quote.start));
    locations.set(
      result,
      Object.freeze([start, start + Buffer.byteLength(quote.value)]),
    );
  }
  for (const field of ["action", "reason"]) {
    if (c[field] == null) continue;
    const item = locate(
      source,
      c[field],
      field === "action" || source.bounds ? quote : undefined,
      field === "action",
    );
    if (
      !item ||
      (marker.test(c[field]) && (item.from < quote.from || item.to > quote.to))
    )
      return reject();
    result[field] = item.value;
  }
  for (const p of positions) used.add(p);
  return result;
}

export function maskLearningPrompt(
  fullPrompt,
  stage,
  signal,
  numbered = false,
) {
  signal?.throwIfAborted();
  const owners = new Map();
  const key = randomBytes(32);
  let text;
  try {
    text = prepare(fullPrompt, stage, key, owners, numbered);
  } finally {
    key.fill(0);
  }
  function dispose() {
    owners.clear();
    text = undefined;
    signal?.removeEventListener("abort", dispose);
  }
  signal?.addEventListener("abort", dispose, { once: true });
  return {
    get text() {
      return text;
    },
    restore(value) {
      signal?.throwIfAborted();
      check(text !== undefined);
      if (stage !== "extract" || !Array.isArray(value?.candidates))
        return value;
      // Reject a mixed or misattributed response before exposing any
      // original prose. parseExtraction handles malformed page coverage.
      if (numbered) {
        if (
          Object.hasOwn(value, "missing") ||
          !Object.hasOwn(value, "unreadableRefs") ||
          !Array.isArray(value.unreadableRefs)
        )
          return null;
        const { unreadableRefs, ...reply } = value;
        value = { ...reply, missing: unreadableRefs };
      }
      const missing = value.missing ?? [];
      if (
        Object.keys(value).some(
          (k) => !["coverage", "missing", "candidates"].includes(k),
        ) ||
        JSON.stringify(value.coverage) !== JSON.stringify([...owners.keys()]) ||
        !Array.isArray(missing) ||
        missing.some((ref) => !owners.has(ref)) ||
        value.candidates.length > 64
      )
        return value;
      const used = new Set();
      return {
        ...value,
        candidates: value.candidates.map((c) =>
          missing.includes(c?.answerRef)
            ? c
            : restoreCandidate(c, owners, used),
        ),
      };
    },
    dispose,
  };
}

// ---- V3.4 Request-Scoped Value-Level HMAC Masker & Zero-Leak Guards ----

const V34_SECRET_PATTERNS = [
  ["pem", /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g, "hard_blocked_secret"],
  ["api_key", /\bsk[-_](?:live|proj|ant-)?[A-Za-z0-9_-]{16,}\b|\b(?:rk_live|ghp|gho|ghs|github_pat|glpat|hf|npm|pypi|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b|\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}\b|\bya29\.[0-9A-Za-z_-]{20,}\b/g, "hard_blocked_secret"],
  ["dsn_password", /(?:postgres|mysql|mongodb|redis):\/\/[^:\s/]+:([^@\s/]+)@/gi, "hard_blocked_secret"],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "hard_blocked_secret"],
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, "hard_blocked_secret"],
  ["kv_secret", /\b(?:api[_-]?key|password|passwd|secret|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?([^\s"',;]{8,})["']?/gi, "hard_blocked_secret"],
  ["id_card", /\b[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b|\b\d{3}-\d{2}-\d{4}\b|\b[EG]\d{8}\b/g, "hard_blocked_secret"],
  ["email", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}\b/g, "reviewable"],
  ["phone", /(?<![\w+])(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\w)|\b(?:\+1[ -]?)?\(?\d{3}\)?[ -]\d{3}[ -]\d{4}\b/g, "reviewable"],
  ["ipv4", /\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, "reviewable"],
  ["sensitive_url", /https?:\/\/[^\s"'<>]+[?&](?:token|key|secret|sig|auth|password|api_key)=[^\s"'<>&#]+/gi, "reviewable"],
];

export function findSensitiveSpans(text) {
  const s = String(text ?? "");
  const spans = [];
  for (const [kind, re, tier] of V34_SECRET_PATTERNS) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      const val = kind === "dsn_password" || kind === "kv_secret" ? m[1] : m[0];
      if (!val || /^(?:example|placeholder|changeme|your[_-]|xxx+)/i.test(val)) continue;
      const offset = m.index + (m[0].length - val.length >= 0 ? m[0].indexOf(val) : 0);
      spans.push({ start: offset, end: offset + val.length, kind, tier, value: val });
    }
  }
  for (const p of detectLabeledPiiSpans(s)) {
    spans.push({ start: p.start, end: p.end, kind: p.kind, tier: "reviewable", value: p.value });
  }
  return spans.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function propagateOptOutTaint(turns = []) {
  const out = turns.map((t) => ({ ...t, taintedByOptOut: Boolean(t.taintedByOptOut) }));
  for (let i = 0; i < out.length; i++) {
    if (out[i].role === "owner") {
      const res = detectV34OptOut(out[i].text);
      if (res.optOut) {
        out[i].optOut = true;
        out[i].optOutScope = res.scope;
        out[i].taintedByOptOut = true;
        out[i].text = `[OPT_OUT_${res.scope === "session" ? "SESSION" : "TURN"}_TOMBSTONE]`;
        if (i + 1 < out.length && out[i + 1].role === "assistant") {
          out[i + 1].taintedByOptOut = true;
        }
      }
    }
  }
  return out;
}

export function scrubKnownAliases(text, aliasToToken = new Map()) {
  const src = String(text ?? "");
  if (!aliasToToken.size) return src;
  // Single-pass tokenizer skipping existing <<V34_...>> placeholders.
  const tokenRe = /<<V34_[A-Za-z0-9:_-]+>>/g;
  const segments = [];
  let cursor = 0;
  for (const m of src.matchAll(tokenRe)) {
    segments.push({ skip: false, text: src.slice(cursor, m.index) });
    segments.push({ skip: true, text: m[0] });
    cursor = m.index + m[0].length;
  }
  segments.push({ skip: false, text: src.slice(cursor) });
  const entries = [...aliasToToken.entries()].sort((a, b) => b[0].length - a[0].length);
  return segments
    .map((seg) => {
      if (seg.skip || !seg.text) return seg.text;
      let s = seg.text;
      for (const [raw, placeholder] of entries) {
        if (!raw || raw.length < 2) continue;
        const variants = [
          raw,
          encodeURIComponent(raw),
          raw.replace(/\\/g, "\\\\"),
          raw.replace(/\//g, "\\/"),
        ];
        for (const v of variants) {
          if (!v) continue;
          const isShortAscii = /^[a-zA-Z0-9._-]+$/.test(v) && v.length <= 6;
          const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(isShortAscii ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])` : escaped, "gi");
          s = s.replace(re, placeholder);
        }
      }
      return s;
    })
    .join("");
}

export function createRequestMasker() {
  const key = randomBytes(32);
  const envelopeNonce = randomBytes(16).toString("hex");
  const tokenToRawByTurn = new Map(); // turnId -> Map<placeholder, raw>
  const globalAliasToToken = new Map(); // raw -> placeholder
  let maskedCount = 0;
  let disposed = false;

  const placeholderFor = (kind, raw) => {
    const tag = createHmac("sha256", key).update(`${kind}\0${raw}`).digest("hex").slice(0, 12);
    return `<<V34_${envelopeNonce.slice(0, 8)}_${kind.toUpperCase()}_${tag}>>`;
  };

  function maskTurn(turn) {
    if (disposed) throw new Error("MASKER_DISPOSED");
    const src = String(turn.text ?? "");
    const spans = findSensitiveSpans(src);
    if (!spans.length) {
      return { ...turn, text: scrubKnownAliases(src, globalAliasToToken), maskedCount: 0 };
    }
    const turnMap = tokenToRawByTurn.get(turn.turnId) || new Map();
    tokenToRawByTurn.set(turn.turnId, turnMap);
    // Merge overlapping spans left-to-right.
    const merged = [];
    for (const sp of spans) {
      const prev = merged.at(-1);
      if (prev && sp.start < prev.end) continue;
      merged.push(sp);
    }
    let out = "";
    let cursor = 0;
    let count = 0;
    for (const sp of merged) {
      const ph = placeholderFor(sp.kind, sp.value);
      out += src.slice(cursor, sp.start) + ph;
      turnMap.set(ph, sp.value);
      globalAliasToToken.set(sp.value, ph);
      cursor = sp.end;
      count++;
      maskedCount++;
    }
    out += src.slice(cursor);
    return { ...turn, text: scrubKnownAliases(out, globalAliasToToken), maskedCount: count };
  }

  function assertZeroRawLeak(logicalFields, wireLine) {
    const checkStr = (hay, label) => {
      const s = String(hay ?? "");
      for (const raw of globalAliasToToken.keys()) {
        if (!raw || raw.length < 3) continue;
        for (const variant of [raw, encodeURIComponent(raw), raw.replace(/\\/g, "\\\\")]) {
          if (!variant) continue;
          const isShortAscii = /^[a-zA-Z0-9._-]+$/.test(variant) && variant.length <= 6;
          const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(isShortAscii ? `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])` : escaped, "i");
          if (re.test(s)) {
            const err = new Error(`RAW_LEAK_DETECTED:${label}`);
            err.code = "RAW_LEAK_DETECTED";
            throw err;
          }
        }
      }
    };
    checkStr(typeof logicalFields === "string" ? logicalFields : JSON.stringify(logicalFields), "logical");
    checkStr(wireLine, "wire");
    return true;
  }

  function unmaskPositionBound(text, { allowedTurnIds = [], verbatimQuote = false, evidenceTurnId = "" } = {}) {
    let s = String(text ?? "").normalize("NFKC").replace(/[\u200B-\u200F\uFEFF]/g, "");
    const permit = verbatimQuote ? [evidenceTurnId] : [evidenceTurnId, ...allowedTurnIds];
    const allowedMap = new Map();
    for (const tid of permit) {
      const m = tokenToRawByTurn.get(tid);
      if (m) for (const [ph, raw] of m.entries()) allowedMap.set(ph, raw);
    }
    for (const [ph, raw] of allowedMap.entries()) {
      s = s.split(ph).join(raw);
    }
    // Strip any unmapped or truncated nonce placeholder fragments.
    const partialRe = new RegExp(`<<V34_${envelopeNonce.slice(0, 8)}[^>]*>>?`, "g");
    s = s.replace(partialRe, "[REDACTED]");
    return s;
  }

  return {
    envelopeNonce,
    getMaskedCount: () => maskedCount,
    getKnownValues: () => [...globalAliasToToken.keys()],
    maskTurn,
    scrub: (text) => scrubKnownAliases(text, globalAliasToToken),
    assertZeroRawLeak,
    unmaskPositionBound,
    classifyResidual(text) {
      const spans = findSensitiveSpans(text);
      if (!spans.length) return { clean: true, tier: null, spans: [] };
      const hard = spans.some((s) => s.tier === "hard_blocked_secret");
      return { clean: false, tier: hard ? "hard_blocked_secret" : "reviewable", spans };
    },
    dispose() {
      disposed = true;
      key.fill(0);
      tokenToRawByTurn.clear();
      globalAliasToToken.clear();
    },
  };
}
