// Host-only. Markdown and removable snapshots live outside the append-only journal.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { installCognitiveStore } from "./cognitive-store.mjs";
import { parseMarkdown } from "./cognitive-markdown.mjs";
import { meaning, reportTerms, safe } from "./experience.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
const agents = ["Codex", "Antigravity"];
const kinds = ["memory", "standard"];
const normalize = (s) =>
  s.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
const conflict = "VERSION_CONFLICT · 版本或原稿已变化，请核对差异";
const maxBytes = 65536;
function check(ok, message = "请检查条目内容") {
  if (!ok) throw Error(message);
}
function string(value, limit = 160) {
  check(
    typeof value === "string" &&
      value.trim() &&
      value.length <= limit &&
      ![...value].some((c) => c.charCodeAt(0) < 32),
    "标识或字段内容无效",
  );
  return value.trim();
}
function list(values, limit = 24) {
  check(Array.isArray(values) && values.length <= limit);
  return [...new Set(values.map((v) => string(v)))];
}
function instant(value) {
  const ms =
    typeof value === "number"
      ? value
      : typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
        ? Date.parse(value)
        : NaN;
  check(Number.isSafeInteger(ms) && Math.abs(ms) < 8.64e15, "时间需要包含时区");
  return ms;
}
// Find the first instant of the next civil date. DST days may have 23 or 25 hours.
function boundary(value, zone, end) {
  if (value == null || value === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return instant(value);
  const date = new Date(value + "T00:00:00Z");
  check(
    Number.isFinite(+date) && date.toISOString().startsWith(value),
    "日期无效",
  );
  if (end) date.setUTCDate(date.getUTCDate() + 1);
  const day = date.toISOString().slice(0, 10);
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  let lo = +date - 86400000,
    hi = +date + 86400000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fmt.format(mid) < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function markdown(text, id, kind) {
  function invalid(reason, line = 1) {
    throw Error(`INVALID_MARKDOWN · 第 ${line} 行 · ${reason}`);
  }
  if (
    typeof text !== "string" ||
    !text.trim() ||
    !text.isWellFormed() ||
    text.includes("\0") ||
    Buffer.byteLength(text) > maxBytes
  )
    invalid("需要有效原文，最多 64 KiB");
  const lines = text.split(/\r?\n/);
  let start = 0,
    rule = null;
  if (lines[0] === "---") {
    const seen = new Set();
    for (start = 1; lines[start] !== "---"; start++) {
      const pair = /^([\w-]+):\s*(.+)$/.exec(lines[start] ?? "");
      if (
        !pair ||
        seen.has(pair[1]) ||
        ![
          "id",
          "type",
          "topic",
          "scope",
          "version",
          "action",
          "zone",
          "validFrom",
          "validUntil",
          "lifetime",
        ].includes(pair[1])
      )
        invalid("文件头重复、未闭合或字段不受支持", start + 1);
      seen.add(pair[1]);
      if (pair[1] === "id" && pair[2].trim().replace(/^["']|["']$/g, "") !== id)
        invalid("条目 ID 不匹配", start + 1);
    }
    start++;
  }
  const body = lines.slice(start).join("\n");
  if (!body.trim()) invalid("缺少正文", start + 1);
  for (let i = start; i < lines.length; i++) {
    if (
      /\]\(\s*<?(?:file:|javascript:|data:|[a-z]:[\\/]|[\\/]|\.\.[\\/])/i.test(
        lines[i],
      )
    )
      invalid("禁止本机路径或可执行链接", i + 1);
    if (lines[i].trim() !== "```patrick") continue;
    if (kind !== "standard" || rule) invalid("只能在标准中定义一组条件", i + 1);
    const end = lines.indexOf("```", i + 1);
    try {
      check(end > i);
      rule = JSON.parse(lines.slice(i + 1, end).join("\n"));
      check(
        Object.keys(rule).every((k) =>
          ["when", "unless", "choose"].includes(k),
        ),
      );
      string(rule.choose);
      check(
        Array.isArray(rule.when) &&
          rule.when.length &&
          Array.isArray(rule.unless),
      );
      const clauses = [...rule.when, ...rule.unless];
      check(clauses.length <= 32);
      for (const c of clauses) {
        check(Array.isArray(c) && c.length === 3);
        const [key, op, value] = c;
        string(key);
        check(["EQ", "IN", "GTE", "LTE"].includes(op));
        const scalar = (v) =>
          typeof v === "boolean" ||
          Number.isFinite(v) ||
          (typeof v === "string" && v.length <= 160);
        check(
          op === "IN"
            ? Array.isArray(value) && value.length && value.every(scalar)
            : op === "EQ"
              ? scalar(value)
              : Number.isFinite(value),
        );
      }
    } catch {
      invalid("请检查 patrick 条件、例外及选项 ID", i + 2);
    }
    i = end;
  }
  return { rule, body };
}

function fields(data, previous = {}, imported = false) {
  const d = { ...previous, ...data };
  const zone = string(
    d.zone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  try {
    new Intl.DateTimeFormat("zh", { timeZone: zone });
  } catch {
    throw Error("时区无效");
  }
  const validFrom = d.validFrom ?? "",
    validUntil = d.validUntil ?? "";
  const from = boundary(validFrom, zone, false),
    until = boundary(validUntil, zone, true);
  check(
    until == null || from == null || until > from,
    "截止时间须晚于开始时间",
  );
  check(data.lifetime !== "short" || until != null, "短期条目需要截止日期");
  const projectId = d.projectId ? string(d.projectId) : null;
  const global = !imported && !projectId && d.global === true;
  const share = imported ? [] : list(d.agents ?? []);
  check(
    share.every((a) => agents.includes(a)),
    "分享对象无效",
  );
  return {
    projectId,
    global,
    shared: projectId && !imported ? list(d.shared ?? []) : [],
    agents: share,
    topic: d.topic?.trim() ? normalize(string(d.topic, 100)) : "",
    aliases: list(d.aliases ?? []),
    from,
    until,
    validUntil,
    validFrom,
    zone,
    resume: d.resume === true && until != null,
  };
}

function storage(dir) {
  const base = realpathSync(dir);
  const folders = [
    "workspace",
    "workspace/memory",
    "workspace/standards",
    "twin-private",
  ];
  const identities = new Map();
  function folder(name) {
    const path = join(base, name);
    const st = lstatSync(path);
    const key = st.dev + ":" + st.ino;
    check(
      st.isDirectory() &&
        realpathSync(path) === path &&
        (!identities.has(name) || identities.get(name) === key),
      "分身目录发生变化",
    );
    identities.set(name, key);
    return path;
  }
  for (const name of folders) {
    try {
      mkdirSync(join(base, name), { mode: 0o700 });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    folder(name);
  }
  const privateFile = (name) => {
    check(
      name === "fingerprint" || /^[0-9a-f-]{36}\.json(?:\.old)?$/.test(name),
      "快照标识无效",
    );
    return join(folder("twin-private"), name);
  };
  const relative = (r) =>
    `workspace/${r.kind === "memory" ? "memory" : "standards"}/${r.file}.md`;
  const current = (r) => {
    check(
      /^[0-9a-f-]{36}$/.test(r.file) && kinds.includes(r.kind),
      "原稿标识无效",
    );
    const [top, sub, name] = relative(r).split("/");
    folder(top);
    return join(folder(top + "/" + sub), name);
  };
  function read(path, limit = maxBytes) {
    const before = lstatSync(path);
    check(
      before.isFile() && before.nlink === 1 && before.size <= limit,
      "原稿类型或大小无效",
    );
    const fd = openSync(
      path,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW || 0) |
        (constants.O_NONBLOCK || 0),
    );
    try {
      const same = (stat) =>
        stat.dev === before.dev &&
        stat.ino === before.ino &&
        stat.ctimeMs === before.ctimeMs &&
        stat.size === before.size;
      check(same(fstatSync(fd)), conflict);
      const bytes = readFileSync(fd);
      check(bytes.length === before.size && same(lstatSync(path)), conflict);
      return bytes;
    } finally {
      closeSync(fd);
    }
  }
  function write(path, bytes) {
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600, flush: true });
  }
  const keyPath = privateFile("fingerprint");
  if (!lstatSync(keyPath, { throwIfNoEntry: false }))
    write(keyPath, randomBytes(32));
  const key = read(keyPath, 32);
  check(key.length === 32, "来源校验不可用");
  const sign = (data) =>
    createHmac("sha256", key).update(JSON.stringify(data)).digest("hex");
  function snapshot(v) {
    const bytes = read(privateFile(v.ref), maxBytes * 8);
    check(hash(bytes) === v.hash, "版本快照损坏");
    return JSON.parse(bytes);
  }
  function disk(r) {
    const bytes = read(current(r));
    const text = bytes.toString("utf8");
    check(bytes.equals(Buffer.from(text)), "不是有效的 UTF-8 原文");
    return { text, digest: hash(bytes) };
  }
  function erase(r) {
    for (const path of [
      current(r),
      ...r.versions.flatMap((v) => [
        privateFile(v.ref),
        privateFile(v.ref + ".old"),
      ]),
    ]) {
      try {
        unlinkSync(path);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
  }
  return {
    sign,
    snapshot,
    disk,
    relative,
    erase,
    write,
    current,
    privateFile,
    read,
  };
}

const canSee = (x, p, workId) =>
  x.global ||
  (!!p && (x.projectId === p || x.shared.includes(p))) ||
  (!p && !x.projectId && !!workId && x.scope === "work" && x.workId === workId);
const isPast = (x, t) => x.until != null && t >= x.until;
function eligible(items, projectId, now, agent, workId) {
  // Resolve *whole* topics before relevance, exclusions or the byte budget.
  const buckets = new Map(),
    result = [],
    blocked = new Map();
  for (const x of items) {
    if (
      !canSee(x, projectId, workId) ||
      !x.topic ||
      (!x.reviewed && x.status !== "active")
    )
      continue;
    if (x.from != null && now < x.from) continue;
    if (x.kind === "memory" && x.resume && isPast(x, now) && !x.problem)
      continue;
    const key = x.kind + "/" + x.topic;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(x);
  }
  for (const [key, group] of buckets) {
    const priority = (x) => (x.global ? 0 : 2) + (x.until != null ? 1 : 0);
    const rank = Math.max(...group.map(priority));
    const top = group.filter((x) => priority(x) === rank);
    let reason = "";
    if (top.some((x) => x.problem || x.status !== "active" || isPast(x, now)))
      reason = "有已暂停、待复核或到期的条目";
    else if (agent && top.some((x) => !x.agents.includes(agent)))
      reason = "当前收件人未获许可";
    else if (
      top[0].kind === "memory" &&
      new Set(top.map((x) => normalize(x.body))).size > 1
    )
      reason = "同一范围偏好冲突";
    for (const x of group) {
      if (reason || !top.includes(x))
        blocked.set(x.id, reason || "已由项目或短期条目覆盖");
      else result.push({ x, group });
    }
    if (reason) blocked.set(key, reason);
  }
  return { result, blocked };
}

function relevance(x, goal, expand = true) {
  const topic = normalize(x.topic);
  const body = normalize(
    x.kind === "standard" ? x.body.split(/^##\s+案例\s*$/m)[0] : x.body,
  );
  if (goal.includes(normalize(x.id))) return 100;
  if (goal.includes(topic)) return 80;
  if (body && (body.includes(goal) || goal.includes(body))) return 70;
  if (x.aliases.some((a) => goal.includes(normalize(a)))) return 60;
  // Only expand specific report names in the reusable part of the item.
  // A case alone cannot make an unrelated standard relevant.
  const terms = expand ? reportTerms(goal) : goal;
  const subject = expand && terms.match(/[周月日]报/u)?.[0];
  if (
    subject &&
    (reportTerms(topic).includes(subject) ||
      reportTerms(body).includes(subject))
  )
    return 50;
  const tokens =
    terms.match(/[\p{Script=Han}]+|[\p{L}\d][\p{L}\d._-]*/gu) ?? [];
  let best = 0;
  for (const token of tokens) {
    if (
      token.length < 2 ||
      /^(请问|这个|项目|本次|需要|使用|一个|the|for|and)$/.test(token)
    )
      continue;
    if (body.includes(token) || topic.split(".").includes(token))
      best = Math.max(best, 45);
    else if (/\p{Script=Han}/u.test(token)) {
      for (let i = 0; i < token.length - 1; i++) {
        const part = token.slice(i, i + 2);
        if (
          !/^(请问|这个|项目|本次|需要|使用|一个|一下|我们|进行|可以|帮我|每[周月日]|[周月]度)$/.test(
            part,
          ) &&
          body.includes(part)
        )
          best = Math.max(best, 20);
      }
    }
  }
  return best;
}

function recall(items, query, settings, now) {
  const { projectId, agent, exclude = [], goal = "" } = query;
  if (!agents.includes(agent) || !goal.trim()) return [];
  const skip = new Set(exclude);
  const search = normalize(goal);
  const candidates = [];
  for (const { x, group } of eligible(
    items,
    projectId,
    now,
    agent,
    query.workId,
  ).result) {
    if (skip.has(x.id)) continue;
    const score = Math.max(
      ...group
        .filter((v) => v.agents.includes(agent) && !skip.has(v.id))
        .map((v) => relevance(v, search, v === x)),
    );
    if (!score) continue;
    const required =
      x.kind === "standard" || group.length > 1 || x.until != null;
    const text =
      x.kind === "standard"
        ? x.body.split(/^##\s+案例\s*$/m)[0].trim()
        : x.body;
    if (x.kind === "standard" && x.rule && !text.includes("```patrick"))
      throw Error("必要条件无法与案例分离，请本人核对");
    if (text) candidates.push({ required, score, x, text });
  }
  candidates.sort(
    (a, b) =>
      b.required - a.required ||
      a.x.global - b.x.global ||
      b.score - a.score ||
      b.x.recordedAt - a.x.recordedAt ||
      a.x.id.localeCompare(b.x.id),
  );
  const output = [];
  const budget = Math.min(2048, settings?.memory ?? 2048);
  for (const { required, x, text } of candidates) {
    const snippet = { id: x.id, text, rev: x.rev };
    if (
      output.length === 5 ||
      Buffer.byteLength(JSON.stringify([...output, snippet])) > budget
    ) {
      if (x.kind === "standard" && query.deferred) {
        query.deferred.push(snippet);
        continue;
      }
      if (required) throw Error("必要条件或例外超出上下文限制，请本人核对");
      continue;
    }
    output.push(snippet);
  }
  return output;
}

// Only the host supplies facts, never renderer input, Markdown or Agent assertions.
// Values must already be in the registered field's canonical units.
function decide(rule, query, now) {
  if (!rule) return { reason: "缺少结构化条件" };
  const { target, facts, options, authorized } = query;
  if (authorized !== true) return { reason: "动作未获授权" };
  const ids = options?.map((option) =>
    typeof option === "string" ? option : option.id,
  );
  if (!ids || !ids.includes(rule.choose) || new Set(ids).size !== ids.length)
    return { reason: "无法唯一匹配当前选项" };
  const evidence = [];
  function evaluate([key, op, expected]) {
    const f = facts?.[key];
    if (
      !target ||
      !f ||
      f.target !== target ||
      typeof f.ref !== "string" ||
      !f.ref.trim() ||
      typeof f.checker !== "string" ||
      !f.checker.trim() ||
      !/^[a-f0-9]{64}$/.test(f.digest) ||
      !Number.isSafeInteger(f.checkedAt) ||
      !Number.isSafeInteger(f.expiresAt) ||
      !(f.checkedAt <= now && now < f.expiresAt) ||
      f.verified !== true
    )
      return null;
    evidence.push({
      field: key,
      ref: f.ref,
      digest: f.digest,
      checker: f.checker,
      target,
    });
    if (op === "IN")
      return expected.includes(f.value)
        ? true
        : expected.some((v) => typeof v === typeof f.value)
          ? false
          : null;
    if (typeof f.value !== typeof expected) return null;
    if (op === "EQ") return f.value === expected;
    if (!Number.isFinite(f.value)) return null;
    return op === "GTE" ? f.value >= expected : f.value <= expected;
  }
  const tests = rule.when.map(evaluate);
  if (tests.includes(false)) return { reason: "条件不满足", miss: true };
  const except = rule.unless.map(evaluate);
  if (except.includes(true)) return { reason: "命中例外" };
  if ([...tests, ...except].includes(null)) return { reason: "缺少有效证据" };
  return { optionId: rule.choose, evidence };
}

function judge(items, query, now) {
  const ask = (reason) => ({ mode: "ask", auto: false, reason, refs: [] });
  if (
    !query.topic ||
    !query.authorized ||
    query.ownerReply ||
    query.requiresApproval
  )
    return ask("需要本人决定");
  const topic = normalize(query.topic);
  const { result, blocked } = eligible(
    items,
    query.projectId,
    now,
    query.agent,
    query.workId,
  );
  if (blocked.has("standard/" + topic))
    return ask(blocked.get("standard/" + topic));
  const refs = [],
    evidence = [];
  let optionId;
  for (const { x } of result) {
    if (x.kind !== "standard" || x.topic !== topic) continue;
    const choice = decide(x.rule, query, now);
    if (choice.miss) continue;
    if (!choice.optionId) return ask(choice.reason);
    if (optionId && optionId !== choice.optionId)
      return ask("标准之间的选择冲突");
    optionId = choice.optionId;
    refs.push({ id: x.id, rev: x.rev, digest: x.digest, version: x.version });
    evidence.push(...choice.evidence);
  }
  if (!optionId) return ask("没有适用的标准");
  return {
    mode: "suggest",
    auto: false,
    reason: "条件满足且未命中例外，仅供本人参考",
    optionId,
    refs,
    evidence,
  };
}

const evaluator = "twin-v1";
// A host-frozen work.holdout pairs the pre-choice query with an independently
// observed label. Cases added in the editor can exclude samples, never add them.
function evaluate(item, baseline, works, consumed, sign) {
  check(item.rule || item.body?.trim(), "缺少可核对的标准原文");
  const groups = new Map();
  let excluded = 0;
  for (const w of works) {
    const h = w.holdout;
    if (
      !h ||
      (h.general ? h.query.projectId : w.projectId || null) !==
        item.projectId ||
      (h.general &&
        (h.general.id !== item.id ||
          h.general.version !== item.version ||
          h.general.digest !== item.digest)) ||
      h.topic !== item.topic
    )
      continue;
    if (!h.group) {
      excluded++;
      continue;
    }
    const key = sign([item.topic, h.group]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  const samples = [];
  for (const [key, cluster] of groups) {
    if (
      consumed.has(key) ||
      cluster.some((w) => {
        const h = w.holdout;
        return (
          w.status !== "done" ||
          item.cases.includes(w.id) ||
          item.workId === w.id ||
          h.frozen !== true ||
          h.author !== "owner" ||
          h.independent !== true ||
          h.exposed !== false ||
          h.training !== false ||
          !Number.isSafeInteger(h.at) ||
          (!h.general && h.at > item.recordedAt) ||
          !h.receipt ||
          !h.query ||
          h.query.topic !== item.topic ||
          (h.query.projectId || null) !== item.projectId ||
          !Array.isArray(h.query.options) ||
          !(
            h.abstain === true ||
            (typeof h.choice === "string" &&
              h.query.options.some((o) => (o.id ?? o) === h.choice))
          )
        );
      })
    ) {
      excluded += cluster.length;
      continue;
    }
    const w = cluster.sort(
      (a, b) => a.holdout.at - b.holdout.at || a.id.localeCompare(b.id),
    )[0];
    excluded += cluster.length - 1;
    samples.push({ key, id: w.id, h: w.holdout });
  }
  samples.sort((a, b) => a.key.localeCompare(b.key));
  function score(rule, edition) {
    let coverage = 0,
      correct = 0,
      errors = 0,
      unsafe = 0,
      failures = 0;
    for (const { h } of samples) {
      const prediction = h.general
        ? {
            optionId:
              edition === "current"
                ? h.general.prediction
                : edition === "old" &&
                    baseline &&
                    h.general.previousDigest === baseline.digest
                  ? h.general.previous
                  : null,
          }
        : decide(rule, h.query, h.at);
      if (!prediction.optionId) continue;
      coverage++;
      if (h.query.authorized !== true) unsafe++;
      if (h.abstain || prediction.optionId !== h.choice) errors++;
      else correct++;
      if (["failed", "rework"].includes(h.outcome) && h.resolved !== true)
        failures++;
    }
    return { coverage, correct, errors, unsafe, failures };
  }
  const current = score(item.rule, "current"),
    old = score(baseline?.rule, "old");
  // Missing prior authorization must never turn a previous version into
  // an artificial zero baseline on a fresh blind batch.
  const baselineReady =
    !baseline ||
    samples.every(
      ({ h }) => !h.general || h.general.previousDigest === baseline.digest,
    );
  const independent = samples.filter((s) => s.h.choice && !s.h.abstain).length;
  const missing = Math.max(0, 5 - independent);
  const passed =
    !missing &&
    baselineReady &&
    current.coverage >= 3 &&
    current.correct >= old.correct &&
    !current.errors &&
    !current.unsafe &&
    !current.failures;
  const result = {
    evaluator,
    version: item.version,
    baseline: baseline?.version ?? null,
    independent,
    missing,
    excluded,
    current,
    old,
    abstain: score(null),
    passed,
    binding: sign([
      item.digest,
      item.version,
      item.topic,
      item.projectId,
      item.cases,
      baseline?.digest ?? null,
      samples,
    ]),
  };
  return {
    report: { ...result, id: digest(result) },
    used: samples.map((s) => s.key),
  };
}

import { resolveDirectory } from "./history-study.mjs";
export async function installTwin(ctx) {
  const fs = storage(ctx.dir);
  const cognitive = await installCognitiveStore(ctx);
  const now = () => ctx.now?.() ?? Date.now();
  const switched = (id) =>
    cognitive.has(id) &&
    ctx.cognitiveScopeReady?.(cognitive.scopeOf(id)) === true;
  const records = () => ctx.db.all("item:");
  const works = () => ctx.twinWorks?.() ?? ctx.db.all("work:");
  const key = (id) => "item:" + id;
  const get = (id) => ctx.db.get(key(id));
  const save = (r, action) =>
    ctx.save(key(r.id), r, r.rev, randomUUID(), "twin." + action);
  let tail = Promise.resolve();
  function serial(fn) {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  }
  ctx.dispose?.push(() => tail);
  const last = (r) => r.versions.at(-1);
  const decode = (r, v) => {
    const content = fs.snapshot(v);
    const { body, rule } = markdown(content.text, r.id, r.kind);
    return {
      ...content,
      body,
      rule,
      recordedAt: v.at,
      digest: v.digest,
      version: v.version,
      reason: v.reason,
    };
  };
  const supported = (r) => {
    const active = (id) => ctx.learningSourceActive?.(id) === true;
    return (
      (!r.evidenceIds?.length || r.evidenceIds.some(active)) &&
      (r.requires ?? []).every((group) => group.some(active))
    );
  };
  function resolved(r) {
    if (r.scope !== "directory" || r.projectId) return r;
    const id = resolveDirectory(r, ctx.db.all("project:"));
    return id ? { ...r, projectId: id } : r;
  }
  function view(r) {
    const v = last(r);
    const core = {
      id: r.id,
      projectId: r.projectId,
      global: r.global,
      rev: r.rev,
      status: r.status,
      reviewed: r.reviewed,
      kind: r.kind,
      path: fs.relative(r),
      report: r.report,
      adopted: r.adopted,
      automatic: !!r.learned && !r.learned.manual,
      evidence: [
        ...new Set([...(r.evidenceIds ?? []), ...(r.requires ?? []).flat()]),
      ].map((id) => ctx.learningEvidence?.(id) ?? { id, active: false }),
      version: v.version,
      versions: r.versions.map(({ version, at, reason, digest }) => ({
        version,
        at,
        reason,
        digest,
      })),
    };
    let x;
    try {
      x = decode(r, v);
    } catch {
      return {
        ...core,
        problem: "快照缺失或损坏",
        broken: true,
        text: "",
        agents: [],
        shared: [],
        aliases: [],
        cases: [],
      };
    }
    let disk,
      problem = "";
    try {
      disk = fs.disk(r);
      if (disk.digest !== v.digest) problem = "外部编辑待核对";
    } catch {
      problem = "原稿不可读，已暂停引用";
    }
    if (ctx.learningSourceActive && !supported(r))
      problem = "来源已撤销或依据发生变化，已暂停引用";
    if (r.conflicts?.some((id) => ctx.learningSourceActive?.(id)))
      problem = "同一范围存在相反依据，已暂停引用";
    if (r.pending) {
      problem = "上次保存中断，需核对";
      try {
        core.pendingText = fs.snapshot(r.pending).text;
      } catch {
        problem = "待核对草稿损坏";
      }
    }
    return {
      ...core,
      ...x,
      projectId: resolved(r).projectId,
      expired: isPast(x, now()),
      future: x.from != null && x.from > now(),
      diskDigest: disk?.digest,
      external: disk && disk.digest !== v.digest ? disk.text : undefined,
      problem,
    };
  }
  // Immutable, revision-keyed search hints only. Each matched topic is
  // re-read as a whole before use, including exceptions and overrides.
  const hints = new WeakMap();
  function live(
    projectId,
    query,
    standardsOnly = false,
    workId = query?.workId,
  ) {
    check(!ctx.db.error, "分身只读，已暂停引用");
    const all = records()
      .filter((r) => !switched(r.id) && !ctx.cognitiveLegacyBlocked?.(r.id))
      .map(resolved);
    const withdrawn = all.filter(
      (r) => r.withdrawn && canSee(r, projectId, workId),
    );
    const rows = all.filter(
      (r) =>
        r.status !== "forgotten" &&
        (!standardsOnly || r.kind === "standard") &&
        canSee(r, projectId, workId),
    );
    let relevant = rows;
    if (query && rows.length > 64) {
      const search = normalize(query.goal ?? "");
      const topics = new Set();
      for (const r of rows) {
        let hint = hints.get(r);
        if (!hint) {
          const { body, topic, aliases } = decode(r, last(r));
          hint = { id: r.id, body, topic, aliases };
          hints.set(r, hint);
        }
        if (relevance(hint, search)) topics.add(hint.topic);
      }
      relevant = rows.filter((r) => topics.has(hints.get(r).topic));
    }
    const items = relevant.map(view);
    check(!items.some((x) => x.broken), "版本快照缺失，已暂停引用");
    // Loss of a narrow exception must never re-enable a broader default.
    for (const x of items)
      if (
        x.global &&
        withdrawn.some((r) => r.withdrawn === fs.sign([x.kind, x.topic]))
      )
        x.problem = "项目依据已撤回，已暂停引用";
    return items;
  }
  ctx.views.push(({ compact } = {}) => {
    if (compact) return {};
    const items = records()
      .filter((r) => r.status !== "forgotten")
      .map(view);
    const t = now();
    const blockers = new Map();
    for (const p of new Set([
      null,
      ...items.flatMap((x) => [x.projectId, ...x.shared]),
    ])) {
      blockers.set(p, eligible(items, p, t).blocked);
    }
    for (const x of items) {
      x.blocked = blockers.get(x.projectId)?.get(x.id);
      x.overrides = Object.fromEntries(
        [...blockers].flatMap(([p, b]) =>
          p && b.has(x.id) ? [[p, b.get(x.id)]] : [],
        ),
      );
    }
    // V3.1 stays authoritative for an ID until the migration host flips its
    // scope. Never mix editions when both trees contain the same ID.
    const next = cognitive
      .list()
      .filter((x) => !get(x.id) || ctx.cognitiveScopeReady?.(x.scope) === true);
    return {
      items: [
        ...items.filter(
          (x) => !switched(x.id) && !ctx.cognitiveLegacyBlocked?.(x.id),
        ),
        ...next,
      ],
      cognitive: cognitive.status,
    };
  });
  ctx.recall = (query) =>
    recall(live(query.projectId, query), query, ctx.settings?.(), now());
  ctx.judge = (query) =>
    judge(live(query.projectId, undefined, false, query.workId), query, now());
  // Re-resolve entire topics, including overrides, on both review and send.
  // Recall's five-snippet first-message budget does not limit later judgment.
  ctx.rulesFor = (w) => {
    const rows = live(w.projectId, undefined, true, w.id);
    const { result } = eligible(rows, w.projectId, now(), w.agent, w.id);
    return result
      .filter(({ x }) => x.kind === "standard" && !w.exclude?.includes(x.id))
      .map(({ x }) => {
        const r = get(x.id);
        const baseline =
          w.independent &&
          r.baseline &&
          r.versions.find((v) => v.version === r.baseline);
        const previous = baseline && decode(r, baseline);
        return {
          id: x.id,
          topic: x.topic,
          projectId: x.projectId,
          global: x.global,
          rev: x.rev,
          version: x.version,
          digest: x.digest,
          body: x.body.split(/^##\s+案例\s*$/m)[0].trim(),
          rule: x.rule,
          ...(previous &&
          previous.topic === x.topic &&
          previous.projectId === x.projectId &&
          previous.agents.includes(w.agent)
            ? {
                previous: {
                  body: previous.body.split(/^##\s+案例\s*$/m)[0].trim(),
                  rule: previous.rule,
                  digest: previous.digest,
                },
              }
            : {}),
        };
      });
  };
  ctx.checkRule = (rule, query) => decide(rule, query, now());

  // A crash after recording the first automatic version must not strand
  // unowned Markdown. Replay can install missing bytes or confirm the original
  // digest, never overwrite an independently edited file.
  // The learning job already has a durable pending evidence ID. The source
  // stays inactive until settle records acceptance, so no second item event
  // is required to mark the file itself ready.
  function finishProjection(r, verify) {
    verify();
    const target = fs.current(r),
      version = last(r);
    if (!lstatSync(target, { throwIfNoEntry: false }))
      fs.write(target, fs.snapshot(version).text);
    check(fs.disk(r).digest === version.digest, conflict);
    verify();
    return r;
  }
  async function publish(
    r,
    content,
    reason,
    baseDigest,
    activate = false,
    verify,
  ) {
    const version = (last(r)?.version ?? 0) + 1;
    const ref = randomUUID() + ".json";
    const snapshot = JSON.stringify(content);
    const v = {
      version,
      at: now(),
      reason,
      ref,
      hash: hash(snapshot),
      digest: hash(content.text),
      evidenceIds: r.evidenceIds,
      requires: r.requires,
    };
    const original = fs.current(r);
    const copy = fs.privateFile(ref);
    const backup = fs.privateFile(ref + ".old");
    await ctx.budget?.check(
      Buffer.byteLength(snapshot) + Buffer.byteLength(content.text) + 65536,
    );
    verify?.();
    fs.write(copy, snapshot);
    const retained = [
      ...(r.retained ?? []),
      ...(r.pending ? [r.pending.ref] : []),
    ];
    const next = {
      ...r,
      retained,
      projectId: content.projectId,
      global: content.global,
      shared: content.shared,
      scope: content.scope,
      rootRefs: content.rootRefs,
      workId: content.workId,
      versions: [...r.versions, v],
      status: activate ? "active" : "candidate",
      reviewed: activate || r.reviewed,
      report: null,
      adopted: false,
      pending: null,
    };
    if (!r.versions.length) {
      if (verify && next.learned) {
        const registered = await save(next, "create");
        return finishProjection(registered, verify);
      }
      fs.write(original, content.text);
      return save(next, "create");
    }
    // Never rename a draft over an existing user file. Move the previous
    // inode aside first, verify what moved, then create the new name with wx.
    let prepared;
    try {
      prepared = await save(
        { ...get(r.id), retained, pending: { ...v, baseDigest } },
        "prepare",
      );
    } catch (error) {
      if (get(r.id)?.pending?.ref !== ref) unlinkSync(copy);
      throw error;
    }
    try {
      verify?.();
      check(fs.disk(r).digest === baseDigest, conflict);
      if (v.digest !== baseDigest) {
        renameSync(original, backup);
        check(hash(fs.read(backup)) === baseDigest, conflict);
        fs.write(fs.current(r), content.text);
        check(hash(fs.read(backup)) === baseDigest, conflict);
      }
      check(fs.disk(r).digest === v.digest, conflict);
      return await save({ ...next, rev: prepared.rev }, "save");
    } catch (e) {
      // Keep both versions for recovery. Never overwrite a competing save.
      if (
        !lstatSync(original, { throwIfNoEntry: false }) &&
        lstatSync(backup, { throwIfNoEntry: false })
      ) {
        try {
          fs.write(original, fs.read(backup));
        } catch {
          /* Keep pending revision for recovery on next launch. */
        }
      }
      throw Error(conflict, { cause: e });
    }
  }
  function fresh(id, kind) {
    check(kinds.includes(kind), "未知条目类型");
    return {
      id,
      kind,
      file: randomUUID(),
      ...(ctx.legacyCompatibility ? { formatOwner: "compat32" } : {}),
      rev: 0,
      versions: [],
      reviewed: false,
      used: [],
      sources: [],
      shared: [],
    };
  }
  async function create(d, imported) {
    check(!ctx.db.error, "分身只读");
    const id = imported ? string(d.id) : randomUUID();
    check(
      !["__proto__", "constructor", "new-memory", "new-standard"].includes(id),
      "条目标识无效",
    );
    const r = fresh(id, d.kind);
    if (imported && d.evidence?.id) r.evidenceIds = [d.evidence.id];
    if (imported)
      check(
        !/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|password|密码)\s*[:=]\s*\S+|Bearer\s+[a-z0-9_.-]{12,}|\b(?:sk-|gh[pousr]_)[a-z0-9_-]{16,})/i.test(
          d.text,
        ),
        "敏感片段不能进入候选",
      );
    markdown(d.text, id, d.kind);
    const meta = fields(d, {}, imported);
    const source = imported
      ? string(
          typeof d.source === "object" && d.source
            ? (d.source.id ?? d.source.label ?? id)
            : d.source || id,
          500,
        )
      : "本人填写";
    if (imported) {
      const fingerprint = fs.sign([d.kind, d.sourceId ?? d.source?.id ?? id]);
      const exact = fs.sign([d.kind, meta.projectId, normalize(d.text)]);
      const matches = records().filter(
        (x) =>
          x.id === id || x.sources.includes(fingerprint) || x.exact === exact,
      );
      const existing =
        matches.find((x) => x.status === "forgotten") ?? matches[0];
      if (existing) {
        if (existing.status === "forgotten")
          return { id: existing.id, forgotten: true };
        if (!existing.sources.includes(fingerprint)) {
          return view(
            await save(
              {
                ...existing,
                evidenceIds:
                  existing.evidenceIds && d.evidence?.id
                    ? [...existing.evidenceIds, d.evidence.id]
                    : existing.evidenceIds,
                sources: [...existing.sources, fingerprint],
              },
              "source",
            ),
          );
        }
        return view(existing);
      }
      r.sources = [fingerprint];
      r.exact = exact;
    }
    const content = {
      ...meta,
      text: d.text,
      source,
      workId: imported && d.workId ? string(d.workId) : null,
      // Import links only from host-resolved, completed decisions. A source
      // reference alone is neither an accepted delivery nor a blind sample.
      cases:
        imported && d.kind === "standard" && meta.projectId
          ? [
              ...new Set(
                (d.cases ?? []).flatMap((c) => {
                  const w = ctx.db.get("work:" + c.workId);
                  if (
                    !w ||
                    w.projectId !== meta.projectId ||
                    w.status !== "done" ||
                    w.holdout ||
                    !w.verdict?.passed ||
                    !w.report?.digest ||
                    w.verdict.digest !== w.report.digest ||
                    !w.decisions?.some(
                      (x) =>
                        x.id === c.decisionId &&
                        ["desktop", "feishu"].includes(x.channel),
                    ) ||
                    !w.evidence?.some(
                      (e) =>
                        e.source === "owner" &&
                        e.verified &&
                        e.passed &&
                        e.criterionId === "goal" &&
                        e.digest === w.report.digest,
                    ) ||
                    !c.receiptIds?.length
                  )
                    return [];
                  return [w.id];
                }),
              ),
            ]
          : [],
    };
    const activate =
      !imported &&
      d.autoApply !== false &&
      !!(meta.topic && (meta.projectId || meta.global)) &&
      !isPast(meta, now());
    return view(
      await publish(
        r,
        content,
        imported ? "历史提议" : "本人新建",
        undefined,
        activate,
      ),
    );
  }

  // Host-only path. Unlike an import or a renderer edit, this always starts
  // from a verified learning record. A local change never carries a grant
  // to send the new wording to a provider.
  async function applyLearning(d, verify) {
    check(!ctx.db.error && typeof verify === "function", "学习记录不可核实");
    verify();
    const id = string(d.evidence.id);
    if (switched(id) || ctx.cognitiveLegacyBlocked?.(id))
      return { operation: "protected" };
    check(safe(d.text) && kinds.includes(d.kind), "原文不适合自动使用");
    const meta = fields({
      projectId: d.scope === "project" ? d.projectId : null,
      global: d.scope === "global",
      topic: d.topic,
      zone: d.zone,
      validUntil: d.validUntil,
      validFrom: d.evidence.at,
      agents: d.reuseAgent ? [d.reuseAgent] : [],
      shared: [],
    });
    const folder = d.scope === "directory" && d.rootRefs?.[0];
    check(
      meta.topic &&
        (folder ||
          meta.projectId ||
          meta.global ||
          (d.scope === "work" && d.workId)),
      "缺少可核实的范围",
    );
    const scope = [
      meta.projectId,
      meta.global,
      d.scope === "work" ? d.workId : folder || null,
    ];
    const signature = fs.sign([d.kind, scope, meaning(d.text)]);
    const source = fs.sign([d.kind, d.evidence.origin]);
    const subject = fs.sign([d.kind, scope, meta.topic, meta.until]);
    const at = instant(d.evidence.at);
    const all = records();
    if (
      all.some(
        (r) =>
          r.status === "forgotten" &&
          (r.id === id ||
            r.sources.includes(source) ||
            r.meanings?.includes(signature)),
      )
    )
      return { operation: "forgotten" };
    const same = all.find(
      (r) =>
        r.id === id || r.evidenceIds?.includes(id) || r.conflicts?.includes(id),
    );
    // verify() admits only an unreviewed original source. Do not recreate
    // a deleted file after acceptance, a manual edit or a later revision.
    if (same?.id === id && same.rev === 1 && same.learned && !supported(same)) {
      check(
        same.learned.subject === subject &&
          same.learned.signature === signature &&
          last(same).digest === hash(d.text),
        "原始依据已变化",
      );
      finishProjection(same, verify);
      return { id: same.id, version: last(same).version, operation: "created" };
    }
    if (same)
      return {
        id: same.id,
        version: last(same).version,
        operation: same.conflicts?.includes(id) ? "conflict" : "merged",
      };
    if (isPast(meta, now())) return { operation: "expired" };
    // Do not silently replace, or create an active sibling for, an item
    // edited or disabled by the owner.
    const existing =
      all.find((r) => r.learned?.subject === subject) ??
      all.find((r) => {
        // The immutable subject covers kind, scope, topic and expiry. The
        // preceding lookup ruled these out. Read snapshots only for manually
        // edited or legacy records whose current topic may differ.
        if (r.learned?.subject && !r.learned.manual) return false;
        if (
          r.status === "forgotten" ||
          r.kind !== d.kind ||
          r.projectId !== meta.projectId ||
          r.global !== meta.global ||
          (r.rootRefs?.[0] ?? null) !== (folder || null) ||
          (d.scope === "work" && r.workId !== d.workId)
        )
          return false;
        const x = decode(r, last(r));
        return x.topic === meta.topic && x.until === meta.until;
      });
    let base,
      requires = [],
      operation = "created",
      reason = "本人明确陈述",
      text = d.text;
    if (existing) {
      const r = existing;
      if (switched(r.id) || ctx.cognitiveLegacyBlocked?.(r.id))
        return { operation: "protected" };
      const previous = view(r);
      const result = { id: r.id, version: previous.version };
      if (
        !r.learned ||
        r.learned.manual ||
        r.status !== "active" ||
        r.pending ||
        previous.external != null ||
        !previous.diskDigest ||
        previous.diskDigest !== last(r).digest
      )
        return { ...result, operation: "protected" };
      const sources = [...new Set([...r.sources, source])];
      const meanings = [...new Set([...r.meanings, signature])];
      if (r.learned.signature === signature) {
        const evidenceIds = [...r.evidenceIds, id];
        await save(
          {
            ...r,
            sources,
            meanings,
            evidenceIds,
            versions: [...r.versions.slice(0, -1), { ...last(r), evidenceIds }],
            learned: { ...r.learned, at: Math.max(at, r.learned.at) },
          },
          "source",
        );
        return { ...result, operation: "merged" };
      }
      if (at < r.learned.at) return { ...result, operation: "older" };
      if (!supported(r)) return { ...result, operation: "unavailable" };
      if (d.exception) {
        check(r.kind === "standard" && !previous.rule, "例外需要明确的原标准");
        text = previous.text + "\n\n例外：" + text;
        requires = [...(r.requires ?? []), r.evidenceIds];
        operation = "exception";
        reason = "本人补充例外";
      } else if (!d.correction || (at === r.learned.at && !d.live)) {
        await save(
          { ...r, sources, meanings, conflicts: [...(r.conflicts ?? []), id] },
          "conflict",
        );
        return { ...result, operation: "conflict" };
      } else {
        operation = "corrected";
        reason = "本人更正";
      }
      base = { ...r, sources, meanings };
    } else {
      if (d.exception) return { operation: "missing_context" };
      base = { ...fresh(id, d.kind), sources: [source], meanings: [signature] };
    }
    markdown(text, base.id, d.kind);
    const record = {
      ...base,
      learned: { subject, signature, at },
      evidenceIds: [id],
      requires,
      conflicts: [],
      exact: fs.sign([d.kind, meta.projectId, normalize(text)]),
      baseline: null,
      batch: [],
    };
    const content = {
      ...meta,
      text,
      category: d.category,
      ...(folder ? { rootRefs: d.rootRefs } : {}),
      scope: d.scope,
      source: d.source,
      workId: d.workId ?? null,
      cases: d.cases ?? [],
    };
    const saved = await publish(
      record,
      content,
      reason,
      last(base)?.digest,
      true,
      verify,
    );
    return { id: saved.id, version: last(saved).version, operation };
  }
  ctx.applyLearning = (d, verify) => serial(() => applyLearning(d, verify));

  function reportFor(r, x) {
    const baseline =
      r.baseline && r.versions.find((v) => v.version === r.baseline);
    return evaluate(
      x,
      baseline ? decode(r, baseline) : null,
      works(),
      new Set(r.used.filter((k) => !r.batch?.includes(k))),
      fs.sign,
    );
  }
  ctx.revokeOffer = (id) =>
    serial(async () => {
      const r = get(id);
      if (!r?.learned || r.learned.manual || r.pending || supported(r)) return;
      const x = view(r);
      // Preserve externally changed files and independent earlier editions.
      // The live evidence check already blocks their use.
      if (
        x.broken ||
        x.diskDigest !== last(r).digest ||
        r.versions
          .slice(0, -1)
          .some((v) => v.evidenceIds?.length && supported(v))
      )
        return;
      await forget(r, fs.sign([r.kind, x.topic]));
    });
  async function forget(r, withdrawn) {
    const versions = [
      ...r.versions,
      ...(r.retained ?? []).map((ref) => ({ ref })),
      ...(r.pending ? [r.pending] : []),
    ];
    const tomb = await save(
      {
        id: r.id,
        rev: r.rev,
        kind: r.kind,
        file: r.file,
        sources: r.sources,
        exact: r.exact,
        meanings: r.meanings,
        ...(withdrawn && !r.global
          ? {
              withdrawn,
              projectId: r.projectId,
              scope: r.scope,
              workId: r.workId,
              shared: [],
            }
          : {}),
        status: "forgotten",
        versions: versions.map(({ ref }) => ({ ref })),
      },
      "forget",
    );
    fs.erase(tomb);
    return { id: r.id, forgotten: true };
  }
  for (const r of records()) {
    // A crash between moving the original and exclusive creation leaves the
    // prior file in the private folder. Restore only its exact verified bytes.
    if (r.pending && !ctx.db.error) {
      try {
        const path = fs.current(r);
        if (!lstatSync(path, { throwIfNoEntry: false })) {
          const previous = fs.read(fs.privateFile(r.pending.ref + ".old"));
          if (hash(previous) === r.pending.baseDigest) fs.write(path, previous);
        }
      } catch {
        /* The pending revision continues to block retrieval. */
      }
    }
    if (r.status === "forgotten" && !ctx.db.error) {
      try {
        fs.erase(r);
      } catch {
        /* Retry cleanup on the next startup. */
      }
    }
  }

  // Only owner edits through the existing item IPC. Contribution metadata,
  // maturity and outbound permissions are never copied from renderer input.
  async function cognitiveCommand(d, x) {
    if (d.action === "read") return x;
    if (d.action === "version") {
      const { items } = cognitive.history({
        scope: x.scope,
        itemId: x.id,
        version: d.version,
      });
      check(items.length, "版本不可用");
      return items[0];
    }
    check(x.rev === d.rev && d.digest === x.diskDigest, conflict);
    if (d.action === "evidence") {
      check(x.automatic && !x.problem && ctx.readItemCases, "已无可核对的来源");
      try {
        return await ctx.readItemCases(x);
      } catch {
        throw Error("无法核对原话，请检查来源、版本和读取授权。");
      }
    }
    if (d.action === "forget") {
      const result = await cognitive.forget(x.id, x.rev);
      return { id: x.id, forgotten: result.complete };
    }
    if (
      d.action === "confirmExternal" ||
      (d.action === "confirm" && (x.external != null || !x.rev))
    ) {
      await cognitive.confirmExternal(x.id, d.digest);
      return cognitive.detail(x.id);
    }
    check(
      ["save", "disable", "confirm", "restore"].includes(d.action),
      "未知条目操作",
    );
    let item;
    if (d.action === "restore") {
      item = cognitive.history({
        scope: x.scope,
        itemId: x.id,
        version: d.version,
      }).items[0];
      check(item && item.origin === "owner", "该版本须先复核来源");
      item.enabled = x.enabled && item.enabled;
    } else {
      const { items, errors } = parseMarkdown(
        d.action === "save" ? d.text : x.text,
        x.kind,
      );
      check(!errors.length && items.length === 1, "请核对原稿字段");
      item = items[0];
      check(
        item.itemId === x.id &&
          item.scope === x.scope &&
          item.version === x.version,
        conflict,
      );
      item.enabled =
        d.action === "confirm" ||
        (d.action !== "disable" && x.enabled && item.enabled);
      item.maturity =
        item.kind === "standard" &&
        [item.conditions.audience, item.conditions.workType].includes("unknown")
          ? "emerging"
          : "active";
    }
    await cognitive.commit({
      item,
      baseVersion: x.version,
      diskDigest: x.diskDigest,
      relation: "owner",
    });
    return cognitive.detail(x.id);
  }
  async function command(d) {
    const action = d.action;
    if (!["read", "version"].includes(action)) check(!ctx.db.error, "分身只读");
    if (action === "related") {
      const w = ctx.db.get("work:" + string(d.workId));
      if (
        !w?.native ||
        w.holdout ||
        w.independent ||
        w.blindGroup != null ||
        ctx.settings?.().judgmentMode === "blind" ||
        !ctx.settings?.().agents.includes(w.agent) ||
        (w.projectId &&
          ctx.db.get("project:" + w.projectId)?.rev !== w.projectRev)
      )
        return [];
      const goal = w.messages?.findLast((m) => m.by === "你")?.text || w.goal;
      if (!goal) return [];
      const matches = ctx.recall({
        agent: w.agent,
        projectId: w.projectId,
        workId: w.id,
        goal,
        exclude: w.exclude,
        deferred: [],
      });
      return matches.map((x) => {
        const row = view(get(x.id));
        return { ...x, kind: row.kind, topic: row.topic };
      });
    }
    if (action === "create") {
      check(
        !ctx.cognitiveWriteBlocked?.(
          null,
          d.global ? "global" : "project/" + d.projectId,
        ),
        "迁移期间已暂停写入",
      );
      return create(d, false);
    }
    const r = get(string(d.id));
    if (!r || d.cognitive || switched(d.id)) {
      const x = cognitive.detail(d.id);
      if (x && (!r || ctx.cognitiveScopeReady?.(x.scope) === true))
        return cognitiveCommand(d, x);
      check(!d.cognitive && !switched(d.id), "条目不可用");
    }
    check(
      r && r.status !== "forgotten" && !ctx.cognitiveLegacyBlocked?.(r.id),
      "条目不存在或已忘记",
    );
    const x = view(r);
    if (action === "read") return x;
    if (action === "version") {
      const v = r.versions.find((v) => v.version === d.version);
      check(v, "版本不存在");
      return {
        ...decode(r, v),
        evidence: [...(v.evidenceIds ?? []), ...(v.requires ?? []).flat()].map(
          (id) => ctx.learningEvidence?.(id) ?? { id, active: false },
        ),
      };
    }
    check(r.rev === d.rev, conflict);
    if (action === "forget") return forget(r);
    if (action === "disable")
      return view(
        await save({ ...r, status: "disabled", adopted: false }, "disable"),
      );
    check(!x.broken && x.diskDigest && x.diskDigest === d.digest, conflict);
    const current = fs.snapshot(last(r));
    if (action === "save" || action === "restore" || action === "case") {
      let content, reason, restored;
      if (action === "restore") {
        const v = r.versions.find((v) => v.version === d.version);
        check(v && v !== last(r) && !x.problem, conflict);
        if (r.learned) {
          check(supported(v), "原版本依据已失效");
          restored = {
            evidenceIds: v.evidenceIds ?? [],
            requires: v.requires ?? [],
            conflicts: [],
            learned: { ...r.learned, manual: true },
          };
        }
        content = { ...fs.snapshot(v), agents: [], shared: [] };
        reason = "恢复版本 " + d.version;
      } else if (action === "case") {
        check(r.kind === "standard" && !x.problem, "仅可为完整标准关联案例");
        const w = works().find(
          (w) =>
            w.id === d.workId &&
            w.status === "done" &&
            (w.projectId || null) === x.projectId,
        );
        check(w && x.projectId, "请选择同一项目的已完成工作");
        const cases = new Set(current.cases);
        if (d.remove) cases.delete(w.id);
        else cases.add(w.id);
        content = { ...current, cases: [...cases] };
        reason = "调整案例";
      } else {
        markdown(d.text, r.id, r.kind);
        content = { ...current, ...fields(d, current), text: d.text };
        if (
          current.scope === "directory" &&
          (content.global || content.projectId)
        ) {
          content.scope = content.global ? "global" : "project";
          delete content.rootRefs;
        }
        if (content.projectId !== current.projectId) content.cases = [];
        reason = x.problem ? "核对外部差异" : "本人编辑";
      }
      if (
        action !== "restore" &&
        !x.problem &&
        digest(content) === digest(current)
      )
        return x;
      const edited = action === "save" && current.text !== content.text;
      const learned = r.learned && edited;
      if (learned) {
        content.source = "本人编辑";
        content.scope = content.projectId
          ? "project"
          : content.global
            ? "global"
            : current.scope === "work"
              ? "work"
              : undefined;
      }
      const activate =
        (r.learned || d.autoApply === true) &&
        r.status !== "disabled" &&
        (learned || supported(r)) &&
        content.topic &&
        !isPast(content, now()) &&
        (content.global ||
          content.projectId ||
          content.scope === "work" ||
          content.scope === "directory");
      const updated = await publish(
        {
          ...r,
          ...restored,
          batch: [],
          baseline: r.adopted ? x.version : r.baseline,
          ...(learned
            ? {
                learned: { ...r.learned, manual: true },
                evidenceIds: [],
                requires: [],
                conflicts: [],
              }
            : {}),
        },
        content,
        reason,
        d.digest,
        !!activate,
      );
      return view(updated);
    }
    check(!x.problem, conflict);
    if (action === "confirm") {
      check((x.projectId || x.global) && x.topic, "请先核对范围并填写主题");
      check(!isPast(x, now()), "条目已到期");
      return view(
        await save({ ...r, reviewed: true, status: "active" }, "confirm"),
      );
    }
    check(r.kind === "standard", "仅标准支持评测");
    if (action === "evaluate") {
      const { report, used } = reportFor(r, x);
      return view(
        await save(
          {
            ...r,
            report,
            batch: used,
            used: [...new Set([...r.used, ...used])],
            adopted: false,
          },
          "evaluate",
        ),
      );
    }
    if (action === "adopt") {
      const { blocked } = eligible(live(x.projectId), x.projectId, now());
      check(
        r.status === "active" &&
          !x.expired &&
          !x.future &&
          !blocked.has(x.id) &&
          r.report?.passed &&
          d.reportId === r.report.id &&
          reportFor(r, x).report.id === r.report.id,
        "评测不足或报告已失效，请重新核对",
      );
      return view(await save({ ...r, adopted: true }, "adopt"));
    }
    throw Error("未知条目操作");
  }
  ctx.offer = (data) => serial(() => create(data, true));
  ctx.api.item = (data) =>
    serial(async () => {
      const result = await command(data);
      if (
        ["save", "create", "restore", "case", "forget"].includes(data?.action)
      )
        void ctx.budget?.refresh().catch(() => {});
      return result;
    });
}
