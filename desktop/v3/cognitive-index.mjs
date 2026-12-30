// The index is a disposable accelerator. Eligibility always comes from the
// current scope, journal and a fresh file digest, even for cached matches.
import { DatabaseSync } from "node:sqlite";
import { hash } from "./journal.mjs";
import { safe } from "./experience.mjs";

const normalized = (x) => x.normalize("NFKC").toLowerCase();
function words(text) {
  const out = new Set();
  for (const [word] of normalized(text).matchAll(
    /[\p{Script=Han}]+|[[\p{L}\p{N}]&&[^\p{Script=Han}]]+/gv,
  )) {
    if (!/\p{Script=Han}/u.test(word)) {
      out.add(word);
      continue;
    }
    const chars = Array.from(word);
    for (let i = 0; i < chars.length; i++) {
      out.add(chars[i]);
      if (i) out.add(chars[i - 1] + chars[i]);
    }
  }
  return [...out];
}
const searchable = (x) =>
  [
    x.topic,
    x.body,
    x.reason,
    x.conditions?.object,
    x.exception,
    x.purpose,
    x.cases,
  ]
    .filter(Boolean)
    .join(" ");
const inTime = (x, t) =>
  (!x.validFrom || Date.parse(x.validFrom) <= t) &&
  (!x.validUntil || t < Date.parse(x.validUntil));
export const scopeSet = (q) =>
  new Set([
    "global",
    ...(q.projectId ? ["project/" + q.projectId] : []),
    ...(q.workId ? ["work/" + q.workId] : []),
  ]);
export const scoped = (x, q) => scopeSet(q).has(x.scope);
export const relevantTime = inTime;

function tags(x) {
  return [
    x.scope,
    "audience:" + x.conditions?.audience,
    "workType:" + x.conditions?.workType,
    ...(x.exceptions?.length || (x.exception && x.exception !== "无")
      ? ["exception"]
      : []),
    ...(x.counterRefs?.length ? ["counter"] : []),
  ];
}
export function createIndex({ fts = true } = {}) {
  let db, insert, erase, query;
  const rowIds = new Map();
  const byTag = new Map(),
    entries = new Map();
  function degrade() {
    db?.close();
    db = null;
  }
  if (fts)
    try {
      db = new DatabaseSync(":memory:", { allowExtension: false });
      db.exec(
        "PRAGMA temp_store=MEMORY;CREATE VIRTUAL TABLE terms USING fts5(id UNINDEXED, text)",
      );
      insert = db.prepare("INSERT INTO terms(id,text) VALUES (?,?)");
      erase = db.prepare("DELETE FROM terms WHERE rowid=?");
      query = db.prepare(
        "SELECT id,bm25(terms) AS score FROM terms WHERE terms MATCH ?",
      );
    } catch {
      degrade();
    }
  function drop(id) {
    const old = entries.get(id);
    if (!old) return;
    entries.delete(id);
    for (const t of tags(old)) {
      const members = byTag.get(t);
      members.delete(id);
      if (!members.size) byTag.delete(t);
    }
    const rowId = rowIds.get(id);
    rowIds.delete(id);
    if (db)
      try {
        if (rowId != null) erase.run(rowId);
      } catch {
        degrade();
      }
  }
  function upsert(x) {
    const last = entries.get(x.itemId);
    if (
      last?.digest === x.digest &&
      last.opId === x.opId &&
      last.referenceOnly === x.referenceOnly
    )
      return;
    drop(x.itemId);
    entries.set(x.itemId, x);
    for (const t of tags(x)) {
      if (!byTag.has(t)) byTag.set(t, new Set());
      byTag.get(t).add(x.itemId);
    }
    if (db)
      try {
        const result = insert.run(x.itemId, words(searchable(x)).join(" "));
        rowIds.set(x.itemId, result.lastInsertRowid);
      } catch {
        degrade();
      }
  }
  function rank(rows, q) {
    const search = [
      q.query ?? q.goal ?? q.text ?? "",
      ...(q.aliases ?? []),
      ...(q.synonyms ?? []),
    ].join(" ");
    const tokens = words(search).slice(0, 128);
    const scores = new Map();
    if (db && tokens.length && Array.from(search.trim()).length > 1)
      try {
        for (const r of query.all(
          tokens.map((x) => '"' + x + '"').join(" OR "),
        ))
          scores.set(r.id, r.score);
      } catch {
        degrade();
        scores.clear();
      }
    if (!scores.size || !db) {
      for (const x of rows) {
        const text = normalized(searchable(x));
        if (tokens.some((t) => text.includes(t))) scores.set(x.itemId, -1);
      }
    }
    const specificity = (x) =>
      x.scope === "global" ? 0 : x.scope.startsWith("work/") ? 2 : 1;
    return rows
      .map((x) => ({
        ...x,
        matched: scores.has(x.itemId),
        score: scores.get(x.itemId) ?? 0,
      }))
      .sort(
        (a, b) =>
          a.score - b.score ||
          specificity(b) - specificity(a) ||
          Date.parse(b.recordedAt) - Date.parse(a.recordedAt) ||
          b.seq - a.seq,
      );
  }
  function get(q) {
    const items = [];
    for (const scope of scopeSet(q))
      for (const id of byTag.get(scope) ?? []) items.push(entries.get(id));
    return items;
  }
  return {
    rank,
    dropScope(scope) {
      for (const id of byTag.get(scope) ?? []) drop(id);
    },
    get,
    drop,
    upsert,
    close: degrade,
    has: (tag, id) => byTag.get(tag)?.has(id),
    get degraded() {
      return !db;
    },
  };
}

const known = (v) => !!v && !["unknown", "any"].includes(v);
const axes = ["audience", "workType"];
// "Document" and "report" are separate targets. Free-form objects require
// literal evidence in the question and cannot be inferred from the audience.
export function writingObject(text) {
  const document = /文档|\bdocuments?\b/iu.test(text);
  const report = /报告|周报|月报|日报|汇报|\breports?\b/iu.test(text);
  return document === report ? "unknown" : document ? "document" : "report";
}
function compare(rule = {}, task = {}) {
  let unknown = false;
  if (known(rule.object)) {
    const object = task.object ?? writingObject(task.query ?? "");
    if (["report", "document"].includes(rule.object)) {
      if (!known(object)) unknown = true;
      else if (rule.object !== object) return "excluded";
    } else if (rule.object !== object && !task.query?.includes(rule.object))
      unknown = true;
  }
  for (const k of axes) {
    if (rule[k] === "any") continue;
    if (!known(rule[k]) || !known(task[k])) unknown = true;
    else if (rule[k] !== task[k]) return "excluded";
  }
  return unknown ? "unknown" : "match";
}
export function policyCandidates(index, rows, q, t, complete) {
  const task = { ...q, ...q.conditions };
  const excluded = [],
    possible = [],
    priority = new Set();
  for (const row of index.rank(
    rows.filter((x) => x.kind === "standard"),
    q,
  )) {
    const match = compare(row.conditions, task);
    if (match === "excluded") {
      excluded.push(row.itemId);
      continue;
    }
    const exceptions = row.exceptions
      .map((c) => ({ ...row.conditions, ...c }))
      .filter((c) => inTime(c, t) && compare(c, task) !== "excluded");
    const unknown =
      match === "unknown" ||
      exceptions.some((c) => compare(c, task) === "unknown") ||
      (row.exception !== "无" && !row.exceptions.length);
    const item = { ...row, unknown, applicableExceptions: exceptions };
    possible.push(item);
    if (
      row.referenceOnly ||
      unknown ||
      exceptions.length ||
      index.has("exception", row.itemId) ||
      index.has("counter", row.itemId) ||
      row.conflict
    )
      priority.add(row.itemId);
  }
  // Bind checks to actual eligible versions, conditions and the task. An
  // expired exception also changes the binding without an index mutation.
  const revision = hash(
    JSON.stringify([
      q.projectId,
      q.workId,
      q.query,
      q.goal,
      q.conditions,
      q.audience,
      q.workType,
      q.object,
      complete,
      excluded,
      possible.map((x) => [
        x.opId,
        x.digest,
        x.applicableExceptions,
        x.unknown,
        x.conflict,
        ...(x.referenceOnly ? [true] : []),
      ]),
    ]),
  );
  const candidates = possible.filter((x, i) => i < 8 || priority.has(x.itemId));
  return {
    revision,
    possible,
    candidates,
    excluded,
    complete,
    degraded: index.degraded,
  };
}

// The host supplies verified per-item results. An omitted candidate stays
// pending, even if the top eight all agree.
export function resolvePolicy(snapshot, q, canShare) {
  const { revision, possible, complete } = snapshot;
  const pending = [],
    checked = [],
    excluded = [...snapshot.excluded],
    matches = [],
    counters = [];
  let conflict = false;
  for (const row of possible) {
    const proof =
      q.revision === revision
        ? q.checks?.find(
            (c) => c.itemId === row.itemId && c.version === row.version,
          )
        : null;
    if (proof?.result === "excluded") {
      excluded.push(row.itemId);
      continue;
    }
    if (row.conflict || proof?.result === "conflict") conflict = true;
    if (row.counterRefs?.length || row.applicableExceptions.length)
      counters.push(row.itemId);
    if (
      row.referenceOnly ||
      !proof ||
      !["apply", "exception"].includes(proof.result) ||
      row.unknown ||
      (row.applicableExceptions.length && proof.result !== "exception") ||
      (proof.result === "exception" &&
        (!row.applicableExceptions.length || row.exception === "无"))
    ) {
      pending.push(row.itemId);
      continue;
    }
    checked.push(row.itemId);
    matches.push({
      row,
      action: proof.result === "exception" ? row.exception : row.action,
      rank:
        (proof.result === "exception" ? 4 : 0) +
        (row.scope === "global" ? 0 : row.scope.startsWith("work/") ? 2 : 1),
    });
  }
  const top = matches.filter(
    (x) => x.rank === Math.max(...matches.map((y) => y.rank)),
  );
  if (new Set(top.map((x) => x.action)).size > 1) conflict = true;
  const refs = top.map(({ row: x }) => ({
    itemId: x.itemId,
    version: x.version,
    digest: x.digest,
    evidenceRefs: x.evidenceRefs,
    caseIds: x.caseIds,
  }));
  const allowed =
    complete &&
    top.length &&
    pending.length === 0 &&
    !conflict &&
    !q.ownerInstruction &&
    q.auto !== false &&
    top.every(({ row }) => row.maturity === "active" && canShare(row));
  const status = conflict
    ? "conflict"
    : allowed
      ? "apply"
      : possible.length !== excluded.length - snapshot.excluded.length
        ? "suggest"
        : "none";
  return {
    status,
    revision,
    refs,
    pending,
    checked,
    excluded,
    counters,
    complete,
    ...(allowed ? { answer: top[0].action } : {}),
    candidates: snapshot.candidates,
    degraded: snapshot.degraded,
  };
}

export function compileFacts(index, rows, q, grantFor) {
  const versions = [],
    facts = [];
  let global = 0,
    local = 0;
  const budget = Math.max(0, Math.min(q.byteBudget ?? q.budget ?? 2048, 65536));
  const eligible = rows.filter(
    (x) =>
      x.kind === "memory" &&
      x.category === "fact" &&
      x.maturity === "active" &&
      !x.conflict &&
      !x.counterRefs?.length &&
      safe(x.body, 1) &&
      grantFor(x),
  );
  for (const x of index.rank(eligible, q)) {
    const isGlobal = x.scope === "global";
    if (!x.matched || (isGlobal ? global >= 2 : local >= 6)) continue;
    const next = [...facts, x.body];
    if (Buffer.byteLength(JSON.stringify(next)) > budget) continue;
    facts.push(x.body);
    if (isGlobal) global++;
    else local++;
    versions.push({
      itemId: x.itemId,
      version: x.version,
      digest: x.digest,
      grantRev: grantFor(x).grantRev,
    });
  }
  return {
    instructions: facts.length ? JSON.stringify(facts) : "",
    versions,
    degraded: index.degraded,
  };
}
