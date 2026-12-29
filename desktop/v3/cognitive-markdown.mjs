// This is a line-oriented interchange format. Keep offsets into the original
// string so an update never has to serialize the rest of a user's document.
const common = [
  "条目 ID",
  "版本",
  "范围",
  "启用",
  "成熟度",
  "生效时间",
  "失效时间",
];
const standard = [
  "对象",
  "受众",
  "工作类型",
  "例外条件",
  "关联依据",
  "触发",
  "做法",
  "理由",
  "例外",
  "案例",
];
const memory = ["类别", "期限", "事实", "用途"];
const keys = new Set([...common, ...standard, ...memory]);
export const isRef = (x) =>
  typeof x === "string" &&
  /^[\p{L}\p{N}_.:@~-]{1,256}$/u.test(x) &&
  x !== "." &&
  x !== "..";
export const validScope = (x) =>
  x === "global" ||
  (typeof x === "string" &&
    /^(project|work)\/[^/]+$/.test(x) &&
    isRef(x.split("/")[1]));
export function utc(value) {
  if (typeof value === "string") {
    const date =
      /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(
        value,
      );
    if (
      !date ||
      !Number.isFinite(Date.parse(value)) ||
      !new Date(date[1]).toISOString().startsWith(date[1])
    )
      throw Error("时间无效");
    value = Date.parse(value);
  }
  if (!Number.isSafeInteger(value)) throw Error("时间无效");
  return new Date(value).toISOString();
}
const audiences = ["internal", "external", "self", "any", "unknown"];
const works = ["writing", "coding", "research", "operations", "any", "unknown"];
const exceptionKeys = [
  "object",
  "audience",
  "workType",
  "validFrom",
  "validUntil",
];
function parseExceptions(text) {
  if (text === "无") return [];
  if (!text.startsWith("[")) {
    const [key, value] = text.split(":");
    if (!["audience", "workType"].includes(key) || text !== key + ":" + value)
      throw Error("例外条件无效");
    text = JSON.stringify([{ [key]: value }]);
  }
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw Error("例外条件无效");
  for (const row of rows) {
    if (
      !row ||
      !Object.keys(row).length ||
      Object.keys(row).some((k) => !exceptionKeys.includes(k)) ||
      ("audience" in row && !audiences.includes(row.audience)) ||
      ("workType" in row && !works.includes(row.workType)) ||
      ("object" in row && typeof row.object !== "string")
    )
      throw Error("例外条件无效");
    for (const key of ["validFrom", "validUntil"])
      if (row[key] != null) row[key] = utc(row[key]);
    if (row.validFrom && row.validUntil && row.validUntil <= row.validFrom)
      throw Error("例外时间无效");
  }
  return rows;
}

function decode(s, kind) {
  const fields = s.fields;
  let at = s.line;
  function requireValue(ok, reason) {
    if (!ok) throw Object.assign(Error(reason), { line: at });
  }
  function field(k, validate) {
    const f = fields.get(k);
    at = f?.line ?? s.line;
    requireValue(
      f?.value && (!validate || validate(f.value)),
      k + " 缺失或无效",
    );
    return f.value;
  }
  function time(k) {
    const value = field(k);
    try {
      return k === "失效时间" && value === "无" ? null : utc(value);
    } catch {
      requireValue(false, k + " 无效");
    }
  }
  const actual = fields.has("事实") ? "memory" : "standard";
  requireValue(!kind || actual === kind, "类型不匹配");
  requireValue(
    !(actual === "memory" ? standard : memory).some((k) => fields.has(k)),
    "字段类型不匹配",
  );
  const item = {
    kind: actual,
    topic: s.title,
    itemId: field("条目 ID", isRef),
    version: Number(
      field("版本", (x) => /^[1-9]\d*$/.test(x) && Number.isSafeInteger(+x)),
    ),
    scope: field("范围", validScope),
    enabled: field("启用", (x) => ["true", "false"].includes(x)) === "true",
    maturity: field("成熟度", (x) => ["active", "emerging"].includes(x)),
    validFrom: time("生效时间"),
    validUntil: time("失效时间"),
  };
  requireValue(
    !item.validUntil || item.validFrom < item.validUntil,
    "失效时间必须晚于生效时间",
  );
  if (actual === "memory") {
    item.category = field("类别", (x) =>
      ["fact", "preference", "choice", "conditional"].includes(x),
    );
    item.duration = field("期限", (x) => ["short", "long"].includes(x));
    requireValue(
      item.duration !== "short" ||
        item.validUntil ||
        item.scope.startsWith("work/"),
      "短期记忆缺少截止时间",
    );
    item.body = field("事实");
    item.purpose = field("用途");
  } else {
    item.conditions = {
      object: field("对象"),
      audience: field("受众", (x) => audiences.includes(x)),
      workType: field("工作类型", (x) => works.includes(x)),
    };
    try {
      item.exceptions = parseExceptions(field("例外条件"));
    } catch {
      requireValue(false, "例外条件无效");
    }
    const ids = field("关联依据");
    item.caseIds = ids === "无" ? [] : ids.split(/\s*[,，、]\s*/);
    requireValue(
      item.caseIds.every(isRef) &&
        new Set(item.caseIds).size === item.caseIds.length,
      "关联依据无效",
    );
    item.trigger = field("触发");
    item.action = field("做法");
    item.reason = field("理由");
    item.exception = field("例外");
    item.cases = field("案例");
    item.body = item.trigger + "\n" + item.action;
  }
  return item;
}

export function parseMarkdown(text, kind) {
  const sections = [],
    items = [],
    errors = [];
  let s,
    fence,
    comment = false,
    notes = false,
    previous,
    line = 0;
  if (
    typeof text !== "string" ||
    !text.isWellFormed() ||
    text.includes("\0") ||
    /\r(?!\n)/.test(text)
  )
    throw Error("INVALID_MARKDOWN · 无效原文");
  const issue = (reason, n = line, section = s) => {
    if (section) section.invalid = true;
    errors.push({
      line: n,
      reason,
      itemId: section?.fields.get("条目 ID")?.value,
    });
  };
  for (const m of text.matchAll(/([^\r\n]*)(\r?\n|$)/g)) {
    const [, raw] = m;
    line++;
    if (previous && raw.startsWith("    ")) {
      previous.value += "\n" + raw.slice(4);
      previous.end = m.index + raw.length;
      continue;
    }
    previous = null;
    if (fence) {
      const end = /^ {0,3}(`+|~+)\s*$/.exec(raw)?.[1];
      if (end?.[0] === fence[0] && end.length >= fence.length) fence = null;
      continue;
    }
    if (comment || /^\s*<!--/.test(raw)) {
      comment = !raw.includes("-->");
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) continue;
    const title = /^##[ \t]+(.+)$/.exec(raw)?.[1]?.trim();
    if (title) {
      if (s) s.end = m.index;
      s = {
        title,
        line,
        start: m.index,
        end: text.length,
        titleEnd: m.index + raw.length,
        fields: new Map(),
      };
      sections.push(s);
      notes = false;
      continue;
    }
    if (/^#{3,}[ \t]/.test(raw)) notes = true;
    if (!s || notes) continue;
    const pair = /^-[ \t]+(.+?)[ \t]*=[ \t]*(.*)$/.exec(raw);
    if (!pair || !keys.has(pair[1])) continue;
    const [, k, value] = pair;
    if (s.fields.has(k)) {
      issue("重复字段 " + k);
      continue;
    }
    previous = {
      value: value.trim(),
      line,
      start: m.index,
      end: m.index + raw.length,
    };
    s.fields.set(k, previous);
  }
  if (fence || comment) issue("围栏或注释未闭合");
  const seen = new Map();
  for (const section of sections) {
    const id = section.fields.get("条目 ID")?.value;
    if (id && seen.has(id)) {
      issue("条目 ID 重复", section.line, section);
      issue("条目 ID 重复", seen.get(id).line, seen.get(id));
    } else if (id) seen.set(id, section);
    try {
      section.item = decode(section, kind);
    } catch (e) {
      issue(e.message, e.line ?? section.line, section);
    }
  }
  for (const section of sections)
    if (!section.invalid) items.push(section.item);
  return { items, sections, errors };
}

function values(x) {
  const a = [
    x.itemId,
    x.version,
    x.scope,
    x.enabled,
    x.maturity,
    utc(x.validFrom),
    x.validUntil == null ? "无" : utc(x.validUntil),
  ];
  if (x.kind === "memory")
    return new Map(
      [...common, ...memory].map((k, i) => [
        k,
        [...a, x.category, x.duration, x.body, x.purpose][i],
      ]),
    );
  if (x.kind !== "standard") throw Error("条目类型无效");
  const c = x.conditions ?? {};
  const ext = x.exceptions ?? [];
  const fields = [
    ...a,
    c.object ?? "unknown",
    c.audience ?? "unknown",
    c.workType ?? "unknown",
    ext.length ? JSON.stringify(ext) : "无",
    x.caseIds?.join(", ") || "无",
    x.trigger,
    x.action,
    x.reason ?? "无",
    x.exception ?? "无",
    x.cases ?? "无",
  ];
  return new Map([...common, ...standard].map((k, i) => [k, fields[i]]));
}
const heading = (x) => {
  if (
    typeof x.topic !== "string" ||
    !x.topic.trim() ||
    /[\r\n\0]/.test(x.topic) ||
    x.topic.length > 240
  )
    throw Error("主题无效");
  return "## " + x.topic.trim();
};
function encode(k, v, eol) {
  if (v == null || !["string", "number", "boolean"].includes(typeof v))
    throw Error("缺少字段 " + k);
  return "- " + k + " = " + String(v).replace(/\r?\n/g, eol + "    ");
}
export function renderItem(item, eol = "\n") {
  const raw =
    [
      heading(item),
      ...Array.from(values(item), ([k, v]) => encode(k, v, eol)),
    ].join(eol) + eol;
  const { items, errors } = parseMarkdown(raw, item.kind);
  if (errors.length || items.length !== 1 || typeof item.enabled !== "boolean")
    throw Error("INVALID_MARKDOWN · " + (errors[0]?.reason ?? "启用值无效"));
  return raw;
}

export function replaceSection(text, item, id = item?.itemId) {
  const { sections } = parseMarkdown(text);
  const hits = sections.filter((s) => s.fields.get("条目 ID")?.value === id);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  if (hits.length > 1 || hits[0]?.invalid)
    throw Error("INVALID_MARKDOWN · 条目 ID 重复或原文损坏");
  const s = hits[0];
  if (!s)
    return item == null
      ? text
      : text +
          (text && !text.endsWith("\n") ? eol : "") +
          renderItem(item, eol);
  if (item == null) return text.slice(0, s.start) + text.slice(s.end);
  if (item.kind !== s.item.kind || item.itemId !== s.item.itemId)
    throw Error("条目标识冲突");
  const original = values(s.item);
  const edits = [];
  if (item.topic !== s.title) edits.push([s.start, s.titleEnd, heading(item)]);
  for (const [k, v] of values(item)) {
    if (original.get(k) === v) continue;
    const f = s.fields.get(k);
    edits.push([f.start, f.end, encode(k, v, eol)]);
  }
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0]))
    text = text.slice(0, start) + value + text.slice(end);
  if (!parseMarkdown(text).items.some((x) => x.itemId === id))
    throw Error("INVALID_MARKDOWN · 修改后字段无效");
  return text;
}
