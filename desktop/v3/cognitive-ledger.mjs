// Only opaque relations, checksums and host decisions go in events.db. Never
// put a quote or a generated paragraph in an immutable journal object.
import { randomUUID } from "node:crypto";
import { hash } from "./journal.mjs";
import { isRef, utc } from "./cognitive-markdown.mjs";

export const fingerprint = (...v) => hash(JSON.stringify(v));
export function check(ok, message = "认知资料无效") {
  if (!ok) throw Error(message);
}
export const opaque = (v) =>
  typeof v === "string" &&
  v.length <= 512 &&
  v.trim() &&
  !/[\p{Cc}\\]|(?:^|:)\/|(?:sk-|github_pat_|xox[baprs]-)[\w-]{8,}/iu.test(v);
export function references(values = []) {
  check(Array.isArray(values) && values.every(opaque), "依据标识无效");
  return [...new Set(values)];
}
export function dependencies(d, prior) {
  const input = [
    ...(d.sources ?? []),
    ...(d.sourceRefs ?? []),
    ...(d.sourceRef ? [d] : []),
  ];
  const sources = input.map((x) => {
    const sourceRef = typeof x === "string" ? x : x.sourceRef;
    const sourceRev = x.sourceRev ?? d.sourceRev;
    check(
      opaque(sourceRef) && sourceRev != null && opaque(String(sourceRev)),
      "来源版本缺失",
    );
    return { sourceRef, sourceRev };
  });
  const batchIds = references(d.batchIds ?? []);
  if (d.batchId) batchIds.push(d.batchId);
  const evidenceRefs = references(d.evidenceRefs),
    caseIds = references(d.caseIds ?? d.item?.caseIds);
  const counterRefs = references(d.counterRefs);
  const automatic = !!(
    sources.length ||
    batchIds.length ||
    evidenceRefs.length ||
    d.item?.origin === "automatic"
  );
  if (automatic)
    check(
      sources.length &&
        batchIds.length &&
        batchIds.every(opaque) &&
        evidenceRefs.length &&
        d.grantRev != null &&
        opaque(String(d.grantRev)),
      "缺少贡献、来源、权限或证据",
    );
  const parentOps = references(d.parentOps);
  if (
    !d.recompute &&
    automatic &&
    prior &&
    ["support", "qualify", "oppose", "exception", "merge", "conflict"].includes(
      d.relation,
    )
  )
    parentOps.push(prior.opId);
  return {
    automatic,
    sources,
    batchIds: [...new Set(batchIds)],
    evidenceRefs,
    caseIds,
    counterRefs,
    grantRev: d.grantRev ?? null,
    parentOps: [...new Set(parentOps)],
  };
}
const add = (map, key, value) => {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
};
const versionKey = (v) => (v == null ? null : String(v));
const markerKey = (kind, ref, rev) => fingerprint(kind, ref, versionKey(rev));
const opKey = (id) => "cognitive:op:" + hash(id);
const grantKey = (x) =>
  "cognitive:grant:" +
  fingerprint(
    x.agent,
    x.accountRef,
    x.sessionId,
    x.workId ?? null,
    x.purpose,
    x.questionId ?? null,
  );
export function ledger(ctx, now) {
  const { db } = ctx;
  const ops = new Map(),
    versions = new Map(),
    heads = new Map(),
    pending = new Map(),
    bySource = new Map(),
    byBatch = new Map(),
    dependents = new Map();
  const blocked = new Set(),
    markers = new Map(),
    denied = new Set(),
    dirty = new Set();
  const warnings = new Set();
  const save = (key, value, kind) =>
    ctx.save(
      key,
      value,
      db.get(key)?.rev ?? 0,
      randomUUID(),
      "cognitive." + kind,
    );
  function warn(reason) {
    if (!warnings.has(reason)) {
      warnings.add(reason);
      ctx.changed?.();
    }
  }
  function pause(ids, reason) {
    if (!ids.length) return;
    try {
      ctx.onCognitiveInvalidation?.({ itemIds: [...new Set(ids)], reason });
    } catch {
      warn("受影响会话需手动重新打开");
    }
  }
  function remember(row) {
    const seq = db.records?.get(opKey(row.opId))?.seq ?? db.seq ?? 0;
    const op = { ...row, seq };
    ops.set(row.opId, op);
    if (row.state === "confirmed") {
      pending.delete(row.itemId);
      if (!versions.has(row.itemId)) versions.set(row.itemId, []);
      versions.get(row.itemId).push(op);
      heads.set(row.itemId, op);
      for (const { sourceRef } of row.sources)
        add(bySource, sourceRef, row.opId);
      for (const id of row.batchIds) add(byBatch, id, row.opId);
      for (const id of row.parentOps) add(dependents, id, row.opId);
    } else if (["intent", "quarantined"].includes(row.state))
      pending.set(row.itemId, op);
    else if (pending.get(row.itemId)?.opId === row.opId)
      pending.delete(row.itemId);
    return op;
  }
  for (const x of db.all("cognitive:invalid:")) markers.set(x.key, x);
  for (const x of db.all("cognitive:external:"))
    if (x.removed) dirty.add(x.itemId);
  for (const row of db.all("cognitive:op:").reverse()) remember(row);
  function invalidSource(sourceRef, sourceRev) {
    return (
      markers.has(markerKey("source", sourceRef, sourceRev)) ||
      markers.has(markerKey("source", sourceRef, null))
    );
  }
  function invalid(op, seen = new Set()) {
    if (!op || seen.has(op.opId) || blocked.has(op.opId)) return true;
    if (markers.has(markerKey("item", op.itemId))) return true;
    if (
      op.sources.some((s) => invalidSource(s.sourceRef, s.sourceRev)) ||
      op.batchIds.some((b) => markers.has(markerKey("batch", b)))
    )
      return true;
    seen.add(op.opId);
    const bad = op.parentOps.some((id) => invalid(ops.get(id), seen));
    seen.delete(op.opId);
    return bad;
  }
  function affected(kind, ref, rev) {
    const ids = new Set(
      kind === "item" ? (versions.get(ref) ?? []).map((x) => x.opId) : [],
    );
    if (kind !== "item")
      for (const id of (kind === "source" ? bySource : byBatch).get(ref) ??
        []) {
        const op = ops.get(id);
        if (
          kind === "batch" ||
          rev == null ||
          op.sources.some(
            (s) => s.sourceRef === ref && String(s.sourceRev) === String(rev),
          )
        )
          ids.add(id);
      }
    for (const id of ids)
      for (const child of dependents.get(id) ?? []) ids.add(child);
    return Array.from(ids, (id) => ops.get(id));
  }
  function summary(op) {
    return {
      itemId: op.itemId,
      version: op.version,
      opId: op.opId,
      batchId: op.batchId,
      baseVersion: op.baseVersion,
      evidenceRefs: [...op.evidenceRefs],
      caseIds: [...op.caseIds],
      state: op.state,
    };
  }
  function invalidate(kind, ref, rev, reason) {
    check(opaque(ref), "来源标识无效");
    const rows = affected(kind, ref, rev);
    const key = markerKey(kind, ref, rev);
    const mark = {
      key,
      kind,
      recordedAt: utc(now()),
      reason: hash(String(reason ?? kind)),
    };
    // Block before the first await, including commits currently inside verify().
    markers.set(key, mark);
    const ids = rows.map((op) => op.itemId);
    for (const op of rows) blocked.add(op.opId);
    pause(ids, kind);
    return save("cognitive:invalid:" + key, mark, "invalidate")
      .then(() => rows)
      .catch((error) => {
        warn("失效标记写入失败，已暂停相关引用，请检查磁盘并重试");
        throw error;
      });
  }
  function grantFor(x, q, purpose = "share") {
    if (
      !q.agent ||
      !q.accountRef ||
      !q.sessionId ||
      !x.enabled ||
      x.maturity !== "active"
    )
      return;
    const request = { ...q, purpose };
    for (const questionId of [q.questionId ?? null, null]) {
      const key = grantKey({ ...request, questionId });
      const g = db.get(key);
      if (
        g &&
        !denied.has(key) &&
        !g.revoked &&
        g.expiry > now() &&
        (q.grantRev == null || q.grantRev === g.grantRev) &&
        g.allowedRefs.some(
          (r) =>
            r.itemId === x.itemId &&
            r.version === x.version &&
            r.digest === x.digest,
        )
      )
        return g;
    }
  }
  async function grant(g, rows) {
    const {
      agent,
      accountRef,
      sessionId,
      workId = null,
      purpose = "share",
      questionId = null,
    } = g;
    check(
      ["share", "judge", "background"].includes(purpose) &&
        [agent, accountRef, sessionId].every(opaque) &&
        (!workId || isRef(workId)) &&
        (!questionId || isRef(questionId)),
      "授权目标不完整",
    );
    const expiry = Date.parse(utc(g.expiry));
    const allowedRefs = g.allowedRefs?.map((ref) => {
      const row = rows.find(
        (x) =>
          x.itemId === ref.itemId &&
          x.version === ref.version &&
          x.enabled &&
          x.maturity === "active",
      );
      check(
        row && (!ref.digest || ref.digest === row.digest),
        "授权版本已变化",
      );
      return { itemId: ref.itemId, version: ref.version, digest: row.digest };
    });
    check(expiry > now() && allowedRefs?.length, "请核对授权范围或期限");
    const value = {
      agent,
      accountRef,
      sessionId,
      workId,
      questionId,
      purpose,
      expiry,
      allowedRefs,
    };
    const key = grantKey(value),
      current = db.get(key);
    const grantRev = (current?.grantRev ?? 0) + 1;
    check(g.grantRev == null || g.grantRev === grantRev, "授权版本已变化");
    const result = await save(key, { ...value, grantRev }, "grant");
    denied.delete(key);
    if (current)
      pause(
        current.allowedRefs.map((x) => x.itemId),
        "grant",
      );
    return structuredClone(result);
  }
  async function revoke(g) {
    const key = grantKey({ ...g, purpose: g.purpose ?? "share" }),
      old = db.get(key);
    if (!old) return;
    denied.add(key);
    pause(
      old.allowedRefs.map((x) => x.itemId),
      "revoke",
    );
    return save(
      key,
      { grantRev: old.grantRev + 1, revoked: true, allowedRefs: [] },
      "revoke",
    );
  }
  async function put(op, state) {
    const value = { ...op };
    delete value.seq;
    delete value.rev;
    const row = await save(opKey(op.opId), { ...value, state }, state);
    return remember(row);
  }
  return {
    save,
    put,
    ops,
    versions,
    heads,
    pending,
    dirty,
    invalid,
    invalidSource,
    affected,
    summary,
    invalidate,
    grantFor,
    grant,
    revoke,
    pause,
    warn,
    warnings,
  };
}
