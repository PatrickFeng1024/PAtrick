import { createHash, randomUUID } from "node:crypto";
import { codexHistorySource } from "./history-source.mjs";
import { agyHistorySource } from "./agy-history.mjs";
import {
  historyProgress,
  historyRanges,
  directoryClaim,
} from "./history-study.mjs";
import {
  transcriptMessage,
  transcriptOrigin,
  liveTranscriptRows,
} from "./transcript.mjs";

const agents = ["Codex", "Antigravity"];
const hash = (...data) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const token = (s) => typeof s === "string" && /^[\w.:-]{1,512}$/.test(s);
const requireValue = (value, message = "范围或授权已变化，请重新预览") => {
  if (!value) throw Error(message);
};
const time = (value) => {
  const at =
    typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(value)
      ? Date.parse(value)
      : value;
  return Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000
    ? at
    : null;
};
const gap = (code, start, end) => ({ code, start, end });
const MAX_LINE = 4 * 1024 * 1024;
const internal = (p) =>
  p?.origin === "patrick_internal" ||
  p?.source === "patrick_internal" ||
  !!p?.source?.subagent ||
  !!p?.parent_thread_id ||
  /patrick|subagent|automation/i.test(p?.originator ?? "");

// Byte positions always refer to the uncompressed stream. Resume a zstd
// stream by discarding decoded bytes up to the last committed LF. Never
// carry text (including an incomplete UTF-8 suffix) in a durable cursor.
export async function scanJsonl(
  input,
  {
    start = 0,
    cursor,
    signal,
    expectedId,
    maxBytes = 2 * 1024 * 1024,
    maxEvents = 256,
    maxLine = MAX_LINE,
    compressed = false,
  } = {},
) {
  const rows = [],
    gaps = [];
  const base = cursor?.offset ?? 0;
  requireValue(Number.isSafeInteger(base) && start >= 0 && start <= base);
  const state = { offset: base, sequence: 0, ...cursor };
  const utf = new TextDecoder("utf-8", { fatal: true });
  let offset = start,
    parts = [],
    length = 0,
    excluded = false;
  function parseLine(bytes, begin, end) {
    if (!bytes) {
      gaps.push(gap("LIMIT", begin, end));
      return;
    }
    let frame;
    try {
      frame = JSON.parse(utf.decode(bytes));
      if (!frame || typeof frame !== "object" || Array.isArray(frame))
        throw Error();
    } catch {
      gaps.push(gap("MALFORMED", begin, end));
      return;
    }
    const p = frame.payload ?? frame;
    if (frame.type === "session_meta") {
      if (
        internal(p) ||
        (expectedId && p.id !== expectedId) ||
        state.identified
      ) {
        excluded = true;
        return;
      }
      state.identified = true;
      if (token(p.forked_from_id)) state.parent = hash(p.forked_from_id);
      return;
    }
    if (expectedId && !state.identified) {
      excluded = true;
      return;
    }
    if (internal(p)) return;
    const turn = p.turn_id ?? p.turnId ?? frame.turn_id;
    if (token(turn) && turn !== state.turnId) {
      state.turnId = turn;
      state.sequence = 0;
      delete state.previous;
    }
    const item = transcriptMessage(frame);
    if (!item) {
      if (
        !["turn_context", "compacted"].includes(frame.type) &&
        !(
          ["response_item", "event_msg"].includes(frame.type) &&
          typeof p.type === "string" &&
          (["system", "developer"].includes(p.role) ||
            /^(?:task_started|task_complete|turn_aborted|token_count|agent_reasoning|reasoning|function_call|custom_tool_call|web_search_call|context_compacted|exec_command_(?:begin|end)|patch_apply_(?:begin|end))$/.test(
              p.type,
            ))
        )
      )
        gaps.push(gap("UNSUPPORTED", begin, end));
      delete state.previous;
      return;
    }
    const { actor, text, envelope } = item;
    const key = hash(state.turnId, actor, text);
    const previous = state.previous;
    // Pair only adjacent representations, in the same explicit turn.
    // Consume both positions so a repeated genuine answer survives.
    if (
      state.turnId &&
      previous?.key === key &&
      previous.end === begin &&
      previous.envelope !== envelope &&
      ["event_msg", "response_item"].includes(envelope) &&
      ["event_msg", "response_item"].includes(previous.envelope) &&
      !(previous.id && item.itemId && previous.id !== item.itemId)
    ) {
      const last = rows.at(-1);
      if (last) {
        last.aliases = [hash(begin, end)];
        if (["automatic", "quoted", "pasted"].includes(item.origin))
          last.origin = item.origin;
      }
      delete state.previous;
      return;
    }
    const id = token(item.itemId) ? item.itemId : undefined;
    state.previous = { key, end, envelope, id };
    rows.push({
      ...item,
      itemId: id,
      turnId: state.turnId,
      index: state.sequence++,
      start: begin,
      end,
      lineageId: state.parent,
    });
  }
  for await (const chunk of input) {
    signal?.throwIfAborted();
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let i = Math.max(0, base - offset);
    while (i < bytes.length) {
      if (
        rows.length >= maxEvents ||
        state.offset - base >= maxBytes ||
        gaps.length >= 128
      )
        return { rows, gaps, next: state };
      const lf = bytes.indexOf(10, i);
      const stop = lf < 0 ? bytes.length : lf;
      length += stop - i;
      if (length <= maxLine) parts.push(bytes.subarray(i, stop));
      if (lf < 0) break;
      const end = offset + lf + 1;
      parseLine(
        length <= maxLine ? Buffer.concat(parts, length) : null,
        state.offset,
        end,
      );
      if (excluded)
        return { rows: [], gaps: [gap("IDENTITY", 0, end)], next: null };
      state.offset = end;
      parts = [];
      length = 0;
      i = lf + 1;
    }
    offset += bytes.length;
  }
  signal?.throwIfAborted();
  if (offset < base || (expectedId && !state.identified))
    gaps.push(gap("IDENTITY", 0, offset));
  if (length) gaps.push(gap("TAIL", state.offset, offset));
  if (!offset && !compressed) gaps.push(gap("EMPTY", 0, 0));
  return { rows, gaps, next: null, resume: state };
}

function eventFor(entry, row, locator, recordedAt) {
  requireValue(typeof row.text === "string" && row.text.isWellFormed());
  const actor = row.actor ?? "user";
  requireValue(["user", "assistant", "tool", "patrick"].includes(actor));
  const origin = row.origin ?? transcriptOrigin(row, actor);
  const { source, sourceRef, sourceRev, accountRef } = entry;
  const turnKey = hash(sourceRef, row.turnId ?? "unknown");
  const body = digest(row.text);
  const eventId = token(row.itemId)
    ? hash(sourceRef, row.itemId)
    : hash(turnKey, actor, row.index, body);
  const occurredAt = time(row.at);
  return {
    source,
    sourceRef,
    sourceRev,
    accountRef,
    eventId,
    turnKey,
    actor,
    origin,
    aliases: row.aliases ?? [],
    lineageId: row.lineageId ?? sourceRef,
    possibleDuplicate: !row.itemId && !row.turnId,
    occurredAt,
    recordedAt,
    digest: body,
    text: row.text,
    locator: {
      ...locator,
      source,
      sourceRef,
      sourceRev,
      eventId,
      digest: body,
      actor,
      origin,
      start: row.start ?? row.index,
      end: row.end ?? row.index + 1,
    },
  };
}

export function liveTranscriptEvents(
  work,
  { start = 0, end, recordedAt = Date.now() } = {},
) {
  const sourceRef = "work:" + work.id;
  const entry = {
    source: work.agent,
    sourceRef,
    sourceRev: String(work.rev),
    accountRef: work.accountRef,
  };
  return liveTranscriptRows(work, start, end).map((row) =>
    eventFor(entry, row, { workId: work.id }, recordedAt),
  );
}

function processor(value) {
  if (value == null) return null;
  const { agent, accountRef, expiry, contractVersion } = value;
  const stage = (kind) => {
    const model = value[kind]?.model ?? value[kind + "Model"];
    const effort = value[kind]?.effort ?? value.effort?.[kind];
    requireValue(
      token(model) &&
        (token(effort) || (agent === "Antigravity" && effort == null)),
      "请核实学习模型和强度",
    );
    return { model, ...(effort && { effort }) };
  };
  requireValue(
    agents.includes(agent) &&
      token(accountRef) &&
      (expiry == null || time(expiry)) &&
      (contractVersion == null || token(contractVersion)),
    "请核实处理账号",
  );
  return {
    agent,
    accountRef,
    extract: stage("extract"),
    verify: stage("verify"),
    allowPrevious: value.allowPrevious === true,
    ...(expiry && { expiry }),
    ...(contractVersion && { contractVersion }),
  };
}

function safeGap(g, source) {
  return {
    source,
    code: /^[A-Z_]{1,40}$/.test(g?.code) ? g.code : "READ",
    ...(typeof g?.archived === "boolean" && { archived: g.archived }),
    ...(Number.isSafeInteger(g?.start) && { start: g.start }),
    ...(Number.isSafeInteger(g?.end) && { end: g.end }),
  };
}

async function enumerate(adapter, source, cutoff, signal, exclude) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const entries = [],
      gaps = [],
      cursors = new Set();
    let cursor,
      stamp,
      drift = false;
    do {
      signal?.throwIfAborted();
      const page = await adapter.list({ cutoff, signal, cursor });
      signal?.throwIfAborted();
      const sessions = page.sessions;
      requireValue(Array.isArray(sessions));
      if (
        page.unstable ||
        (cursor != null && (!stamp || stamp !== page.stamp))
      ) {
        drift = true;
        break;
      }
      stamp = page.stamp;
      for (const g of page.gaps ?? []) gaps.push(safeGap(g, source));
      for (const row of sessions) {
        if (internal(row) || exclude?.(source, row.id)) continue;
        const { id, accountRef, sourceRev, archived, end } = row;
        if (
          !token(id) ||
          !token(accountRef) ||
          !token(sourceRev) ||
          !Number.isSafeInteger(end) ||
          end <= 0 ||
          typeof archived !== "boolean"
        ) {
          gaps.push({ source, code: "REVISION" });
          continue;
        }
        const at = time(row.at);
        if (at >= cutoff) continue;
        entries.push({
          source,
          id,
          accountRef,
          sourceRef: hash(source, accountRef, id),
          sourceRev,
          archived,
          end,
          at,
          compressed: !!row.compressed,
          ...(token(row.index) &&
            token(row.stamp) && { index: row.index, stamp: row.stamp }),
        });
      }
      cursor = page.next;
      if (cursor != null) {
        const key = hash(cursor);
        if (cursors.has(key) || cursors.size > 10000) {
          drift = true;
          break;
        }
        cursors.add(key);
      }
    } while (cursor != null);
    if (!drift) return { entries, gaps };
  }
  return { entries: [], gaps: [{ source, code: "CHANGED" }] };
}

// List is a host-only function. The public preview below exposes aggregates
// and digests only. No adapter has a chance to contribute extra fields.
export async function list({
  sources,
  adapters,
  cutoff = Date.now(),
  signal,
  exclude,
}) {
  requireValue(
    Array.isArray(sources) &&
      sources.length &&
      sources.every((s) => agents.includes(s)),
    "请选择历史来源",
  );
  const keys = new Map(),
    gaps = [];
  let duplicates = 0;
  for (const source of new Set(sources)) {
    try {
      const result = await enumerate(
        adapters[source],
        source,
        cutoff,
        signal,
        exclude,
      );
      gaps.push(...result.gaps);
      for (const row of result.entries) {
        const prev = keys.get(row.sourceRef);
        if (prev) {
          duplicates++;
          if (prev.sourceRev !== row.sourceRev || prev.end !== row.end) {
            gaps.push({ source, code: "AMBIGUOUS" });
            keys.set(row.sourceRef, { ...prev, ambiguous: true });
            continue;
          }
          if (prev.ambiguous || !prev.archived || row.archived) continue;
        }
        keys.set(row.sourceRef, row);
      }
    } catch {
      signal?.throwIfAborted();
      gaps.push({ source, code: "READ" });
    }
  }
  const entries = [...keys.values()]
    .filter((r) => !r.ambiguous)
    .sort(
      (a, b) =>
        (b.at ?? 0) - (a.at ?? 0) || (a.sourceRef < b.sourceRef ? -1 : 1),
    );
  return { entries, gaps, duplicates, cutoff, sources: [...new Set(sources)] };
}

const PAGE_SIZE = 100;
const batchKey = (id) => "rangeBatch:" + id;
const pointKey = (id, ordinal) => "rangePoint:" + id + ":" + ordinal;
const snapshotKey = (id) => "rangeSnapshot:" + id;
const active = (b) =>
  b && !["paused", "revoked", "cancelled"].includes(b.state);
const complete = (p) =>
  ["written", "no_content", "processed"].includes(p?.state);
const usableProof = (p, entry) =>
  p?.proof && p.sourceRev === entry.sourceRev ? p.proof : null;

// One page in flight per source account. A long thread yields to other
// threads when its page has been committed. Never prefetch another body.
function readerPool() {
  const busy = new Set(),
    waiting = [];
  function wake() {
    for (let i = 0; i < waiting.length && busy.size < 2; ) {
      const task = waiting[i];
      if (busy.has(task.key)) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      busy.add(task.key);
      task.start();
    }
  }
  return async (key, fn) => {
    await new Promise((start) => {
      waiting.push({ key, start });
      wake();
    });
    try {
      return await fn();
    } finally {
      busy.delete(key);
      wake();
    }
  };
}

export function createTranscriptScanner(ctx) {
  const { db } = ctx,
    now = ctx.historyNow ?? ctx.now ?? Date.now;
  const put = (key, value, rev = 0) =>
    ctx.save
      ? ctx.save(key, value, rev, undefined, "historyRange")
      : db.save(key, value, rev);
  const batch = (id) => db.get(batchKey(id));
  const batches = () => db.all("rangeBatch:");
  const point = (id, ordinal) => db.get(pointKey(id, ordinal));
  const excluded = (source, id) => ctx.isInternalSession?.(source, id) === true;
  const adapters = ctx.historyAdapters ?? {
    Codex: codexHistorySource({
      home: ctx.historyHome,
      isInternal: (id) => excluded("Codex", id),
    }),
    Antigravity: agyHistorySource(ctx.historyHome),
  };
  const read = readerPool(),
    pending = new WeakMap(),
    drafts = new Map();
  const workers = new Map(),
    stop = new AbortController();
  const invalidations = new Map();
  let tail = Promise.resolve();
  const serial = (fn) => {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
  function entryAt(id, ordinal) {
    requireValue(token(id) && Number.isSafeInteger(ordinal) && ordinal >= 0);
    const page = db.get(
      "rangeGrant:" + id + ":" + Math.floor(ordinal / PAGE_SIZE),
    );
    const entry = page?.entries[ordinal % PAGE_SIZE];
    requireValue(entry && entry.ordinal === ordinal);
    return entry;
  }
  function members(b) {
    return Array.from({ length: b.selectedCount }, (_, i) =>
      entryAt(b.batchId, i),
    );
  }
  async function writePages(prefix, entries) {
    for (let i = 0; i < entries.length; i += PAGE_SIZE)
      await put(prefix + ":" + i / PAGE_SIZE, {
        entries: entries.slice(i, i + PAGE_SIZE),
      });
  }
  function feeds(id) {
    const b = batch(id);
    requireValue(active(b));
    const result = Object.fromEntries(b.sources.map((source) => [source, []]));
    for (const e of members(b)) {
      if (e.reused || e.blocked) continue;
      const { ordinal, accountRef, sourceRef, sourceRev, archived, end } = e;
      result[e.source].push({
        ordinal,
        accountRef,
        sourceRef,
        sourceRev,
        archived,
        end,
      });
    }
    return result;
  }
  function priorFor(snapshotId, plan) {
    const prior = new Map();
    // A newer progress update to a different batch must not erase a
    // withdrawal. Only an explicit re-learning grant can lift the block.
    const decisions = new Map();
    const history = batches();
    for (const b of history) {
      if (b.state === "revoked" || b.relearn)
        for (const ref of b.grantRefs)
          if (!decisions.has(ref)) decisions.set(ref, b.state === "revoked");
    }
    for (const b of history) {
      for (const e of members(b)) {
        if (e.reused || e.blocked || prior.has(e.sourceRef)) continue;
        const p = point(b.batchId, e.ordinal);
        const processed = complete(p);
        const blocked = decisions.get(e.sourceRef) === true;
        const reuse =
          !blocked &&
          b.state !== "cancelled" &&
          hash(plan) === hash(b.processorPlan) &&
          (processed || (!plan && p?.located) || b.snapshotId === snapshotId);
        prior.set(e.sourceRef, {
          batchId: b.batchId,
          ordinal: e.ordinal,
          sourceRev: e.sourceRev,
          processed,
          blocked,
          reuse,
        });
      }
    }
    return prior;
  }
  function describe(snapshot, plan, relearn) {
    const { entries, ...view } = snapshot;
    const prior = priorFor(snapshot.snapshotId, plan);
    if (relearn) for (const [ref, p] of prior) if (p.blocked) prior.delete(ref);
    const stats = historyRanges(
      entries,
      view.sources,
      [view.snapshotId, view.cutoff, plan, relearn],
      prior,
    );
    return { prior, view: { ...view, ...stats, partial: !!view.gaps.length } };
  }
  function storedSnapshot(id) {
    const header = db.get(snapshotKey(id));
    requireValue(header && !header.cleared, "名单已清除，请重新统计");
    const { size, ...snapshot } = header;
    delete snapshot.rev;
    const entries = [];
    for (let i = 0; i < size; i += PAGE_SIZE)
      entries.push(...db.get("rangeList:" + id + ":" + i / PAGE_SIZE).entries);
    requireValue(entries.length === size);
    return { ...snapshot, entries };
  }
  async function preview(d) {
    const plan = processor(d.processorPlan);
    let snapshot;
    if (d.snapshotId) {
      snapshot =
        drafts.get(d.snapshotId)?.snapshot ?? storedSnapshot(d.snapshotId);
      requireValue(!d.sources || hash(d.sources) === hash(snapshot.sources));
    } else {
      snapshot = {
        ...(await list({
          sources: d.sources,
          adapters,
          cutoff: now(),
          signal: stop.signal,
          exclude: excluded,
        })),
        snapshotId: randomUUID(),
      };
    }
    const relearn = d.relearn === true;
    const { view } = describe(snapshot, plan, relearn);
    if (drafts.size >= 8) drafts.delete(drafts.keys().next().value);
    drafts.set(snapshot.snapshotId, { snapshot, plan, relearn });
    return view;
  }
  async function saveSnapshot(snapshot) {
    const { entries, ...header } = snapshot;
    if (db.get(snapshotKey(header.snapshotId))) return;
    await writePages("rangeList:" + header.snapshotId, entries);
    await put(snapshotKey(header.snapshotId), {
      ...header,
      size: entries.length,
    });
  }
  async function confirm(d) {
    const { snapshotId, rangeKind, selectionDigest } = d;
    const draft = drafts.get(snapshotId);
    requireValue(draft);
    const { snapshot, plan, relearn } = draft;
    requireValue(
      hash(plan) === hash(processor(d.processorPlan)) &&
        !!plan === (d.allowOnline === true) &&
        relearn === (d.relearn === true) &&
        (!d.sources || hash(d.sources) === hash(snapshot.sources)),
    );
    if (plan?.expiry) requireValue(plan.expiry > now(), "处理授权已过期");
    const { prior, view } = describe(snapshot, plan, relearn);
    const range = view.ranges.find((r) => r.rangeKind === rangeKind);
    requireValue(
      range && range.count && range.selectionDigest === selectionDigest,
    );
    const batchId = randomUUID();
    const entries = snapshot.entries
      .slice(0, range.count)
      .map((row, ordinal) => {
        const p = prior.get(row.sourceRef);
        const entry = { ...row, ordinal };
        if (p?.blocked) entry.blocked = true;
        else if (p?.reuse && p.sourceRev === row.sourceRev)
          entry.reused = { batchId: p.batchId, ordinal: p.ordinal };
        else if (p && p.sourceRev !== row.sourceRev)
          entry.previous = { batchId: p.batchId, ordinal: p.ordinal };
        return entry;
      });
    const granted = entries.filter((e) => !e.blocked && !e.reused);
    await saveSnapshot(snapshot);
    await writePages("rangeGrant:" + batchId, entries);
    const b = {
      batchId,
      snapshotId,
      sources: snapshot.sources,
      cutoff: snapshot.cutoff,
      sourceRefs: [...new Set(entries.map((e) => e.accountRef))],
      grantRefs: granted.map((e) => e.sourceRef),
      rangeKind,
      selectionDigest,
      selectedCount: entries.length,
      processorPlan: plan,
      expiry: plan ? (plan.expiry ?? now() + 86400000) : null,
      state: granted.length
        ? "queued"
        : range.unavailable
          ? "partial"
          : plan
            ? "completed"
            : "located",
      epoch: 1,
      updatedAt: now(),
      relearn,
    };
    await put(batchKey(batchId), b);
    drafts.delete(snapshotId);
    const grouped = feeds(batchId);
    return {
      batchId,
      snapshotId,
      feeds: grouped,
      selectedCount: entries.length,
    };
  }
  function status(id) {
    const b = batch(id);
    requireValue(b);
    const {
      batchId,
      snapshotId,
      cutoff,
      sources,
      rangeKind,
      selectedCount,
      epoch,
      processorPlan,
      state,
      updatedAt,
    } = b;
    let last = updatedAt;
    const progress = historyProgress(
      members(b).map((e) => {
        if (e.blocked) return { state: "skipped" };
        const owner = e.reused ? batch(e.reused.batchId) : b;
        if (["revoked", "cancelled"].includes(owner.state))
          return { state: "skipped" };
        const p = point(owner.batchId, e.reused?.ordinal ?? e.ordinal);
        if (p) last = Math.max(last, p.updatedAt);
        return p ?? { state: "queued" };
      }),
    );
    return {
      batchId,
      snapshotId,
      cutoff,
      sources,
      rangeKind,
      selectedCount,
      epoch,
      state:
        state === "located" && progress.located !== selectedCount
          ? "partial"
          : state === "completed" && progress.processed !== selectedCount
            ? "partial"
            : state,
      updatedAt: last,
      progress,
      processorPlan: processorPlan && {
        ...processorPlan,
        accountRef: processorPlan.accountRef.slice(0, 6) + "…",
      },
    };
  }
  async function update(id, patch) {
    const b = batch(id);
    return put(batchKey(id), { ...b, ...patch, updatedAt: now() }, b.rev);
  }
  function allowed(b, e, signal) {
    signal?.throwIfAborted();
    stop.signal.throwIfAborted();
    const live = batch(b.batchId);
    requireValue(
      active(live) &&
        b.epoch === live.epoch &&
        !e.reused &&
        !e.blocked &&
        !excluded(e.source, e.id) &&
        (!b.expiry || b.expiry > now()),
      "读取已暂停或授权已变化",
    );
  }
  async function invalidate(e, reason) {
    // T7 wraps T5 on the host. Calling both would retire the same evidence
    // twice (or invalidate a newly recomputed contribution).
    const key = hash(e.sourceRef, e.sourceRev);
    if (!invalidations.has(key)) {
      const fn =
        ctx.invalidateSource ??
        ctx.episodeLearning?.invalidateSource ??
        ctx.cognitive?.invalidateSource;
      const request = Promise.resolve().then(() =>
        fn?.(e.sourceRef, e.sourceRev, reason),
      );
      invalidations.set(key, request);
      request.catch(() => invalidations.delete(key));
    }
    await invalidations.get(key);
  }
  async function readRange({
    batchId,
    source,
    ordinal,
    cursor = null,
    signal,
  }) {
    const b = batch(batchId),
      entry = entryAt(batchId, ordinal);
    requireValue(b && source === entry.source);
    allowed(b, entry, signal);
    const binding = hash(batchId, ordinal, entry.sourceRev, entry.end);
    if (cursor)
      requireValue(
        cursor.binding === binding &&
          hash(cursor.value, binding) === cursor.check,
      );
    return read(source + ":" + entry.accountRef, async () => {
      allowed(b, entry, signal);
      const current = point(batchId, ordinal);
      const prior = entry.previous;
      const old = prior && entryAt(prior.batchId, prior.ordinal);
      const previous = old && point(prior.batchId, prior.ordinal);
      // A proof can only come from a completely located prior revision.
      const incremental = !!(
        old &&
        (previous?.located || previous?.tailOnly) &&
        previous.proof &&
        !entry.compressed &&
        previous.resume &&
        entry.end > old.end &&
        active(batch(prior.batchId)) &&
        current?.incremental !== false &&
        hash(batch(prior.batchId).processorPlan) === hash(b.processorPlan)
      );
      let appended = incremental;
      const proof =
        usableProof(current, entry) || (incremental && previous.proof);
      if (old && !incremental && !current) await invalidate(old, "CHANGED");
      const readSignal = signal
        ? AbortSignal.any([signal, stop.signal])
        : stop.signal;
      const load = (position, pin) =>
        adapters[source].readRange(entry, {
          cursor: position,
          signal: readSignal,
          cutoff: b.cutoff,
          scanJsonl,
          proof: pin,
        });
      let result;
      try {
        allowed(b, entry, signal);
        result = await load(
          cursor?.value ?? (incremental ? previous.resume : null),
          proof,
        );
      } catch (error) {
        allowed(b, entry, signal);
        if (incremental && !cursor && !current && error.code === "CHANGED") {
          appended = false;
          await invalidate(old, "CHANGED");
          allowed(b, entry, signal);
          result = await load(null, null);
        } else {
          const code = safeGap(error, source).code;
          if (code !== "ACCOUNT_CHANGED") await invalidate(entry, code);
          result = { rows: [], gaps: [{ code }] };
        }
      }
      allowed(b, entry, signal);
      const gaps = (result.gaps ?? []).map((g) => safeGap(g, source));
      if (
        gaps.some((g) =>
          ["MOVED", "SOURCE", "CHANGED", "IDENTITY", "UNSAFE", "READ"].includes(
            g.code,
          ),
        )
      )
        await invalidate(entry, gaps[0].code);
      const recordedAt = now(),
        events = [],
        ids = new Map();
      const directory = result.cwd && (await directoryClaim(result.cwd));
      for (const row of result.rows) {
        if (internal(row)) continue;
        if (time(row.at) >= b.cutoff) {
          gaps.push({ source, code: "CUTOFF" });
          continue;
        }
        const event = eventFor(
          entry,
          row,
          { batchId, ordinal, cursor },
          recordedAt,
        );
        if (directory) event.directory = directory;
        if (ids.has(event.eventId)) {
          if (ids.get(event.eventId) !== event.digest)
            gaps.push({ source, code: "CONFLICT" });
          continue;
        }
        ids.set(event.eventId, event.digest);
        events.push(event);
      }
      const value = result.next;
      if (value != null)
        requireValue(hash(value) !== hash(cursor?.value), "读取位置未前移");
      const next =
        value == null ? null : { value, binding, check: hash(value, binding) };
      const page = { events, gaps, next, done: !next && !gaps.length };
      allowed(b, entry, signal);
      pending.set(page, {
        batchId,
        ordinal,
        epoch: b.epoch,
        cursor,
        next,
        gaps,
        proof: result.proof,
        resume: result.resume,
        incremental: appended,
        locators: events.map((e) => e.locator),
      });
      return page;
    });
  }
  async function reread({ batchId, locator, signal }) {
    requireValue(batchId === locator?.batchId);
    const { source, ordinal, cursor } = locator;
    const page = await readRange({ batchId, source, ordinal, cursor, signal });
    const event = page.events.find((e) => e.eventId === locator.eventId);
    if (!event || hash(event.locator) !== hash(locator)) {
      if (!page.gaps.some((g) => g.code === "ACCOUNT_CHANGED"))
        await invalidate(entryAt(batchId, ordinal), "REREAD");
      throw Error("原文或授权已变化");
    }
    return event;
  }

  async function checkpoint({ batchId, ordinal, source, page }) {
    const entry = entryAt(batchId, ordinal);
    const b = batch(batchId);
    requireValue(b && entry.source === source);
    allowed(b, entry);
    const old = point(batchId, ordinal);
    if (!page) return old;
    const record = pending.get(page);
    requireValue(
      record &&
        record.batchId === batchId &&
        record.ordinal === ordinal &&
        record.epoch === b.epoch,
    );
    const { cursor, next, gaps, locators, resume, proof, incremental } = record;
    const key = "rangeLocations:" + hash(batchId, ordinal, cursor);
    const saved = db.get(key);
    if (saved) {
      requireValue(hash(saved.locators) === hash(locators));
      if (old?.last === key) return old;
    }
    requireValue(hash(old?.next ?? null) === hash(cursor) && !old?.located);
    // Commit evidence coordinates before advancing the scan. A replay after
    // either write can only visit the same session and page.
    if (!saved) await put(key, { locators, gaps });
    allowed(b, entry);
    const missing = (old?.missing ?? 0) + gaps.length;
    const located = !missing && !next;
    return put(
      pointKey(batchId, ordinal),
      {
        batchId,
        ordinal,
        sourceRev: entry.sourceRev,
        next,
        last: key,
        missing,
        state: missing ? "pending" : located ? "located" : "running",
        located,
        resume,
        incremental,
        tailOnly: missing === 1 && gaps[0]?.code === "TAIL",
        proof:
          located || (missing === 1 && gaps[0]?.code === "TAIL")
            ? proof
            : undefined,
        updatedAt: now(),
      },
      old?.rev ?? 0,
    );
  }
  async function settle({
    batchId,
    source,
    ordinal,
    epoch,
    state,
    analyzed,
    checked,
  }) {
    const b = batch(batchId),
      e = entryAt(batchId, ordinal);
    requireValue(
      b && e.source === source && b.epoch === epoch && b.processorPlan,
    );
    allowed(b, e);
    const old = point(batchId, ordinal);
    requireValue(
      ["written", "no_content", "failed", "pending", "skipped"].includes(state),
    );
    requireValue(!complete({ state }) || old?.located);
    await put(
      pointKey(batchId, ordinal),
      {
        ...old,
        batchId,
        ordinal,
        state,
        analyzed: !!analyzed,
        checked: !!checked,
        updatedAt: now(),
      },
      old?.rev ?? 0,
    );
    const { progress } = status(batchId);
    if (!progress.running)
      await update(batchId, {
        state: progress.processed === progress.total ? "completed" : "partial",
      });
  }
  async function locate(b, signal) {
    const queue = members(b).filter(
      (e) => !e.reused && !e.blocked && !point(b.batchId, e.ordinal)?.located,
    );
    while (queue.length) {
      const entry = queue.shift();
      allowed(b, entry, signal);
      const { ordinal, source } = entry;
      const input = { batchId: b.batchId, source, ordinal };
      const prior = point(b.batchId, ordinal);
      if (prior?.missing && !prior.next) continue;
      const page = await readRange({ ...input, cursor: prior?.next, signal });
      await serial(() => checkpoint({ ...input, page }));
      if (page.next) queue.push(entry);
    }
    await serial(async () => {
      const current = batch(b.batchId);
      if (current.epoch !== b.epoch || !active(current)) return;
      const { progress } = status(b.batchId);
      await update(b.batchId, {
        state: progress.located === progress.total ? "located" : "partial",
      });
    });
  }
  function start(id) {
    const b = batch(id);
    if (
      !active(b) ||
      !["queued", "running"].includes(b.state) ||
      stop.signal.aborted
    )
      return;
    const controller = new AbortController();
    const run = async () => {
      if (b.processorPlan && (!ctx.onHistoryBatch || b.expiry <= now())) {
        await serial(
          () => batch(id).epoch === b.epoch && update(id, { state: "waiting" }),
        );
        return;
      }
      await serial(async () => {
        if (batch(id).epoch === b.epoch) await update(id, { state: "running" });
      });
      if (
        controller.signal.aborted ||
        stop.signal.aborted ||
        b.epoch !== batch(id).epoch
      )
        return;
      if (b.processorPlan)
        await ctx.onHistoryBatch({
          ...b,
          feeds: feeds(id),
          selectedCount: b.grantRefs.length,
        });
      else await locate(b, controller.signal);
    };
    const promise = run()
      .catch(async () => {
        if (!controller.signal.aborted && !stop.signal.aborted && !db.error)
          await serial(async () => {
            if (b.epoch === batch(id).epoch)
              await update(id, { state: "partial" });
          });
      })
      .finally(() => {
        if (workers.get(id)?.controller === controller) workers.delete(id);
      });
    workers.set(id, { controller, promise });
  }
  async function control(d) {
    if (d.action === "clear") {
      const id = d.snapshotId;
      drafts.delete(id);
      const header = db.get(snapshotKey(id));
      if (header && !header.cleared) {
        await put(snapshotKey(id), { cleared: true }, header.rev);
        for (let i = 0; i < header.size; i += PAGE_SIZE) {
          const key = "rangeList:" + id + ":" + i / PAGE_SIZE;
          await put(key, { entries: [] }, db.get(key).rev);
        }
      }
      return { cleared: true };
    }
    const b = batch(d.batchId);
    requireValue(b);
    if (d.action === "status") return status(d.batchId);
    const state = new Map([
      ["pause", "paused"],
      ["resume", "queued"],
      ["cancel", "cancelled"],
      ["revoke", "revoked"],
    ]).get(d.action);
    requireValue(
      state &&
        b.state !== "revoked" &&
        (b.state !== "cancelled" || state === "revoked") &&
        (state !== "queued" ||
          ["paused", "waiting", "partial"].includes(b.state)),
    );
    workers.get(b.batchId)?.controller.abort();
    await update(b.batchId, { state, epoch: b.epoch + 1 });
    if (state === "revoked") {
      for (const e of members(b)) {
        if (e.reused || e.blocked || ctx.episodeLearning?.has?.(b.batchId))
          continue;
        await invalidate(e, "REVOKED");
      }
    }
    return status(b.batchId);
  }
  async function historyRange(d = {}) {
    requireValue(!db.error && !stop.signal.aborted, "学习记录当前只读");
    if (d.action === "preview") return preview(d);
    const result = await serial(() =>
      d.action === "confirm" ? confirm(d) : control(d),
    );
    if (["confirm", "resume"].includes(d.action)) start(result.batchId);
    return result;
  }
  return {
    list: preview,
    historyRange,
    feeds,
    readRange,
    reread,
    status,
    checkpoint: (input) => serial(() => checkpoint(input)),
    settle: (input) => serial(() => settle(input)),
    batches: () => batches().map((b) => status(b.batchId)),
    recover() {
      for (const b of batches()) {
        if (!b.processorPlan || !ctx.episodeLearning?.has?.(b.batchId))
          start(b.batchId);
      }
    },
    async close() {
      stop.abort();
      drafts.clear();
      await Promise.allSettled([...workers.values()].map((w) => w.promise));
      await tail;
    },
  };
}

export async function installTranscriptScanner(ctx) {
  const scanner = createTranscriptScanner(ctx);
  ctx.transcriptScanner = scanner;
  ctx.api.historyRange = scanner.historyRange;
  ctx.views.push(() => ({ historyBatches: scanner.batches() }));
  ctx.dispose.push(() => scanner.close());
  scanner.recover();
  return scanner;
}
