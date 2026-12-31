import { createHash, randomUUID } from "node:crypto";
import { codexHistorySource, nativeDirectory } from "./history-source.mjs";
import { agyHistorySource } from "./agy-history.mjs";
import {
  matchesProtocol,
  promptVersion,
  requireThat,
} from "./learning-access.mjs";
import { checkReadOnlyGaps, durableLocator } from "./learning-scanner.mjs";
import {
  historyProgress,
  historyRanges,
  directoryClaim,
} from "./history-study.mjs";
import {
  analysisPrompt,
  nativeInputOrigin,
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
const metadataFrames = new Set([
  "world_state",
  "token_usage_record",
  "inter_agent_communication_metadata",
]);
const auxiliaryItems = new Set([
  "magpie_reasoning",
  "tool_search_call",
  "tool_search_output",
  "configuration_update",
  "agent_message",
]);
const lifecycle = new Set([
  "thread_settings_applied",
  "thread_goal_updated",
  "raw_response_completed",
]);
const completions = new Set([
  "AgentMessage",
  "CommandExecution",
  "WebSearch",
  "Reasoning",
  "FileChange",
  "ImageView",
  "ContextCompaction",
  "McpToolCall",
  "CollabAgentToolCall",
  "Extension",
  "SubAgentActivity",
]);
// Only the native adapter can bind both envelopes to an indexed library.
// Carry a digest across a page boundary, never a prompt or a client ID.
function clientProof(frame) {
  const p = frame.payload;
  const u = p.item;
  if (
    !time(frame.timestamp) ||
    !token(p.turn_id) ||
    !token(u?.id) ||
    !token(u.client_id) ||
    !Array.isArray(u.content) ||
    u.content.length !== 1
  )
    return;
  const part = u.content[0];
  if (
    part?.type !== "text" ||
    typeof part.text !== "string" ||
    nativeInputOrigin(part.text, frame, p, u, part) !== "unverified"
  )
    return;
  return hash(p.turn_id, part.text);
}
const MAX_LINE = 4 * 1024 * 1024;
const nativeSources = new Set(["cli", "vscode", "appServer"]);
const internal = (p) =>
  p?.internal === true ||
  p?.origin === "patrick_internal" ||
  p?.source === "patrick_internal" ||
  !!p?.source?.subagent ||
  !!p?.parent_thread_id ||
  !!p?.parentThreadId ||
  /patrick|subagent|automation|review/i.test(p?.originator ?? "");

// Byte positions always refer to the uncompressed stream. Resume a zstd
// stream by discarding decoded bytes up to the last committed LF. Never
// carry text (including an incomplete UTF-8 suffix) in a durable cursor.
export async function scanJsonl(
  input,
  {
    start = 0,
    cursor,
    header,
    signal,
    expectedId,
    expectedSource,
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
  const state = { offset: base, sequence: 0, ...durableLocator(cursor) };
  const utf = new TextDecoder("utf-8", { fatal: true });
  let offset = start,
    parts = [],
    length = 0,
    cwd,
    clientTarget,
    analysis = false,
    excluded = false;
  function identify(frame) {
    const p = frame?.payload;
    if (
      frame?.type !== "session_meta" ||
      !token(p?.id) ||
      internal(frame) ||
      internal(p) ||
      (expectedId && p.id !== expectedId)
    ) {
      excluded = true;
      return;
    }
    state.identified = true;
    state.native =
      !!expectedId &&
      p.source === expectedSource &&
      nativeSources.has(expectedSource) &&
      !p.forked_from_id &&
      !p.forkedFromId &&
      !p.attached_to_thread_id &&
      !p.agent_role &&
      !p.agent_nickname &&
      !p.ephemeral &&
      !p.imported &&
      !p.copied &&
      !p.shared &&
      !p.replay;
    if (token(p.forked_from_id)) state.parent = hash(p.forked_from_id);
    if (state.native) cwd = nativeDirectory(p.cwd);
  }
  // Revalidate the first physical line on resume, including an incremental
  // append. A seek supplies a separate prefix, zstd already passes byte zero.
  // Never trust a cursor to carry a path or confer native authorship.
  let needHead = !!(base && expectedId && expectedSource);
  if (base) state.native = false;
  else requireValue(!state.native && !state.identified);
  function restoreHead(chunk) {
    const lf = chunk.indexOf(10);
    const part = lf < 0 ? chunk : chunk.subarray(0, lf);
    length += part.length;
    if (length > maxLine || length >= base) {
      excluded = true;
      return;
    }
    parts.push(part);
    if (lf < 0) return;
    try {
      identify(JSON.parse(utf.decode(Buffer.concat(parts, length))));
    } catch {
      excluded = true;
    }
    parts = [];
    length = 0;
    needHead = false;
  }
  const invalid = (end) => ({
    rows: [],
    gaps: [gap("IDENTITY", 0, end)],
    next: null,
  });
  if (needHead && start) {
    if (!header) return invalid(base);
    for await (const chunk of header) {
      signal?.throwIfAborted();
      restoreHead(chunk);
      if (excluded || !needHead) break;
    }
    if (needHead || excluded) return invalid(base);
  }
  function page(next) {
    const result = { rows, gaps, next, ...(!next && { resume: state }) };
    if (cwd) Object.defineProperty(result, "cwd", { value: cwd });
    return result;
  }
  function parseLine(bytes, begin, end, lookahead) {
    if (!bytes) {
      if (lookahead) return false;
      gaps.push(gap("LIMIT", begin, end));
      return;
    }
    let frame;
    try {
      frame = JSON.parse(utf.decode(bytes));
      if (!frame || typeof frame !== "object" || Array.isArray(frame))
        throw Error();
    } catch {
      if (lookahead) return false;
      gaps.push(gap("MALFORMED", begin, end));
      return;
    }
    const p = frame.payload ?? frame;
    if (lookahead) {
      // Only consume a corroborating envelope or a mirror. Any other line
      // belongs to the next page and must not mutate this checkpoint.
      const prior = rows.at(-1);
      const completion =
        frame.type === "event_msg" &&
        p.type === "item_completed" &&
        p.item?.type === "UserMessage" &&
        prior.envelope === "response_item" &&
        p.turn_id === prior.turnId;
      if (!completion) {
        const mirror = transcriptMessage(frame);
        if (
          bytes.length > maxLine ||
          !prior.turnId ||
          !["event_msg", "response_item"].includes(frame.type) ||
          prior.envelope === frame.type ||
          mirror?.actor !== "user" ||
          mirror.text !== prior.text ||
          (mirror.turnId ?? prior.turnId) !== prior.turnId ||
          (prior.itemId && mirror.itemId && mirror.itemId !== prior.itemId)
        )
          return false;
      }
    }
    if (frame.type === "session_meta") {
      if (begin || state.identified || bytes.length > maxLine) excluded = true;
      else identify(frame);
      return;
    }
    if (expectedId && !state.identified) {
      excluded = true;
      return;
    }
    const preceding = state.clientProof;
    delete state.clientProof;
    // Structured tool output is not a user or assistant utterance. Never
    // promote its embedded text, including a nested user-role envelope.
    if (
      frame.type === "response_item" &&
      ["custom_tool_call_output", "function_call_output"].includes(p.type) &&
      (Array.isArray(p.output) ||
        (p.output && typeof p.output === "object") ||
        (bytes.length > maxLine && typeof p.output === "string"))
    ) {
      delete state.previous;
      return;
    }
    if (bytes.length > maxLine) {
      gaps.push(gap("LIMIT", begin, end));
      delete state.previous;
      return;
    }
    if (internal(frame) || internal(p)) return;
    const turn = p.turn_id ?? p.turnId ?? frame.turn_id;
    if (token(turn) && turn !== state.turnId) {
      state.turnId = turn;
      state.sequence = 0;
      delete state.previous;
    }
    if (frame.type === "event_msg" && p.type === "item_completed") {
      if (p.item?.type === "UserMessage") {
        if (
          Array.isArray(p.item.content) &&
          p.item.content.some((part) => analysisPrompt(part?.text))
        ) {
          analysis = true;
          return;
        }
        const proof = state.native && clientProof(frame);
        if (
          proof &&
          clientTarget?.end === begin &&
          clientTarget.turnId === p.turn_id &&
          proof === hash(clientTarget.turnId, clientTarget.text)
        ) {
          if (clientTarget.origin === "unverified")
            clientTarget.origin = "owner";
        } else if (proof) state.clientProof = { digest: proof, end };
      } else if (!completions.has(p.item?.type)) {
        gaps.push(gap("UNSUPPORTED", begin, end));
      }
      delete state.previous;
      return;
    }
    if (
      metadataFrames.has(frame.type) ||
      (frame.type === "response_item" && auxiliaryItems.has(p.type)) ||
      (frame.type === "event_msg" && lifecycle.has(p.type))
    ) {
      delete state.previous;
      return;
    }
    // Preserve the readable text of a multimodal turn for local
    // evidence, never infer a stance from text missing its attachments.
    const mixed =
      frame.type === "response_item" &&
      p.type === "message" &&
      p.role === "user" &&
      Array.isArray(p.content) &&
      p.content.some((part) => part?.type === "input_image") &&
      p.content.every(
        (part) =>
          part?.type === "input_image" ||
          (part?.type === "input_text" && typeof part.text === "string"),
      );
    const item = mixed
      ? transcriptMessage({
          ...frame,
          payload: {
            ...p,
            content: p.content.filter((part) => part.type === "input_text"),
          },
        })
      : transcriptMessage(frame);
    if (mixed && item) item.origin = "attachment";
    if (item?.actor === "user" && analysisPrompt(item.text)) {
      analysis = true;
      return;
    }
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
    // Only interactive, indexed native user events attest direct input.
    // An app-server can synthesize user events, so require the client pair.
    if (
      state.native &&
      expectedSource !== "appServer" &&
      envelope === "event_msg" &&
      p.type === "user_message" &&
      p.message === text &&
      p.content == null &&
      p.text == null &&
      item.origin === "unverified" &&
      time(frame.timestamp) &&
      token(state.turnId) &&
      (turn == null || turn === state.turnId)
    )
      item.origin = "owner";
    const clientMessage =
      state.native &&
      envelope === "response_item" &&
      p.type === "message" &&
      p.role === "user" &&
      p.content?.length === 1 &&
      p.content[0]?.type === "input_text" &&
      p.text == null &&
      p.message == null &&
      token(item.itemId) &&
      time(frame.timestamp) &&
      (turn == null || turn === state.turnId);
    if (
      preceding?.end === begin &&
      clientMessage &&
      item.origin === "unverified" &&
      preceding.digest === hash(state.turnId, text)
    )
      item.origin = "owner";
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
        if (item.origin === "owner" && last.origin === "unverified") {
          last.origin = item.origin;
          last.at = item.at;
        }
        if (
          ["automatic", "quoted", "pasted", "attachment"].includes(item.origin)
        )
          last.origin = item.origin;
      }
      delete state.previous;
      return;
    }
    const id = token(item.itemId) ? item.itemId : undefined;
    state.previous = {
      key,
      end,
      envelope: ["response_item", "event_msg"].includes(envelope)
        ? envelope
        : undefined,
      id,
    };
    rows.push({
      ...item,
      itemId: id,
      turnId: state.turnId,
      index: state.sequence++,
      start: begin,
      end,
      lineageId: state.parent,
    });
    clientTarget = clientMessage ? rows.at(-1) : null;
  }
  // Bound decoding of large native tool envelopes separately. User
  // messages and unrelated records retain the original per-line limit.
  const envelopeLimit = maxLine === MAX_LINE ? 8 * MAX_LINE : maxLine;
  for await (const chunk of input) {
    signal?.throwIfAborted();
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (needHead) {
      restoreHead(bytes);
      if (excluded) return invalid(base);
      if (needHead) {
        offset += bytes.length;
        continue;
      }
    }
    let i = Math.max(0, base - offset);
    while (i < bytes.length) {
      const lookahead =
        rows.length >= maxEvents || state.offset - base >= maxBytes;
      if (
        gaps.length >= 128 ||
        (lookahead &&
          !(
            state.native &&
            rows.at(-1)?.actor === "user" &&
            rows.at(-1).end === state.offset &&
            ["response_item", "event_msg"].includes(rows.at(-1).envelope)
          ))
      )
        return page(state);
      const lf = bytes.indexOf(10, i);
      const stop = lf < 0 ? bytes.length : lf;
      length += stop - i;
      if (lookahead && length > maxLine) return page(state);
      if (length <= envelopeLimit) parts.push(bytes.subarray(i, stop));
      if (lf < 0) break;
      const end = offset + lf + 1;
      const consumed = parseLine(
        length <= envelopeLimit ? Buffer.concat(parts, length) : null,
        state.offset,
        end,
        lookahead,
      );
      if (consumed === false) return page(state);
      if (analysis) return { rows: [], gaps: [], next: null, internal: true };
      if (excluded) return invalid(end);
      state.offset = end;
      parts = [];
      length = 0;
      i = lf + 1;
    }
    offset += bytes.length;
  }
  signal?.throwIfAborted();
  if (needHead || offset < base || (expectedId && !state.identified))
    gaps.push(gap("IDENTITY", 0, offset));
  if (length) gaps.push(gap("TAIL", state.offset, offset));
  if (!offset && !compressed) gaps.push(gap("EMPTY", 0, 0));
  return page(null);
}

const isDigest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

// Only the host adapter's session metadata can attest a work and its root.
// Neither native format currently carries both. Never take these from the
// payload, a turn ID, the session ID or a guessed directory relationship.
function workProof(entry) {
  const { verifiedWorkId, verifiedLineageId } = entry;
  if (
    !isDigest(verifiedWorkId) ||
    !isDigest(verifiedLineageId) ||
    entry.imported ||
    entry.copied ||
    entry.shared ||
    entry.forkedFromId ||
    entry.parentThreadId ||
    entry.replay ||
    entry.holdout ||
    entry.blindGroup != null ||
    [verifiedWorkId, verifiedLineageId].some(
      (id) => id === entry.id || id === entry.sourceRef,
    )
  )
    return;
  return { verifiedWorkId, verifiedLineageId };
}

function eventFor(entry, row, locator, recordedAt, directory) {
  requireValue(typeof row.text === "string" && row.text.isWellFormed());
  const actor = row.actor ?? "user";
  requireValue(["user", "assistant", "tool", "patrick"].includes(actor));
  const provenance = workProof(entry);
  const occurredAt = time(row.at);
  const classified = transcriptOrigin(row, actor);
  let origin = row.origin ?? classified;
  if (origin === "owner") {
    if (classified !== "unverified") origin = classified;
    if (!occurredAt && !locator.workId) origin = "unverified";
  }
  const { source, sourceRef, sourceRev, accountRef } = entry;
  const turnKey = hash(sourceRef, row.turnId ?? "unknown");
  const body = digest(row.text);
  const eventId = token(row.itemId)
    ? hash(sourceRef, row.itemId)
    : hash(turnKey, actor, row.index, body);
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
    ...provenance,
    ...(directory && { directory }),
    // Legacy alias grouping only. A source reference never attests a work.
    lineageId: row.lineageId ?? sourceRef,
    possibleDuplicate: !row.itemId && !row.turnId,
    occurredAt,
    recordedAt,
    digest: body,
    text: row.text,
    locator: durableLocator({
      ...locator,
      ...((directory || provenance) && {
        scopeDigest: hash(directory, provenance),
      }),
      source,
      sourceRef,
      sourceRev,
      eventId,
      digest: body,
      actor,
      origin,
      start: row.start ?? row.index,
      end: row.end ?? row.index + 1,
    }),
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
    ...(token(work.id) &&
      token(work.lineage) &&
      !work.holdout &&
      work.blindGroup == null &&
      !work.independent &&
      !work.imported &&
      !work.copied &&
      !work.shared &&
      !work.forkedFromId &&
      !work.parentThreadId &&
      !work.replay &&
      work.id !== work.sessionId &&
      work.lineage !== work.sessionId && {
        verifiedWorkId: hash("patrick-work", work.id),
        verifiedLineageId: hash("patrick-lineage", work.lineage),
      }),
  };
  return liveTranscriptRows(work, start, end).map((row) =>
    eventFor(entry, row, { workId: work.id }, recordedAt),
  );
}

function processor(value) {
  if (value == null) return null;
  const { agent, accountRef, expiry } = value;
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
      (expiry == null || time(expiry)),
    "请核实处理账号",
  );
  return {
    agent,
    accountRef,
    extract: stage("extract"),
    verify: stage("verify"),
    allowPrevious: value.allowPrevious === true,
    ...(expiry && { expiry }),
    // Only a new preview/confirmation can pin the current host protocol.
    contractVersion: promptVersion,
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
          ...workProof(row),
          ...(source === "Codex" &&
            nativeSources.has(row.nativeSource) && {
              nativeSource: row.nativeSource,
            }),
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
          if (
            prev.sourceRev !== row.sourceRev ||
            prev.end !== row.end ||
            hash(workProof(prev), prev.nativeSource) !==
              hash(workProof(row), row.nativeSource)
          ) {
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
  b && !["paused", "pending", "revoked", "cancelled"].includes(b.state);
const complete = (p) =>
  ["written", "no_content", "processed"].includes(p?.state);
const outdated = (b) =>
  b.processorPlan &&
  !matchesProtocol(b.processorPlan, promptVersion, "contractVersion");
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
  const grantPage = (id, ordinal) =>
    db.get("rangeGrant:" + id + ":" + Math.floor(ordinal / PAGE_SIZE));
  function entryAt(id, ordinal) {
    requireValue(token(id) && Number.isSafeInteger(ordinal) && ordinal >= 0);
    const page = grantPage(id, ordinal);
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
  const deliveryBlocked = (sourceRef) =>
    ctx.episodeLearning?.deliveryBlocked?.(sourceRef) === true;
  function withdrawals(history) {
    // Journal order is last write, not grant order. A late checkpoint on
    // a previous relearn batch cannot acknowledge a subsequent withdrawal.
    const revoked = new Map();
    for (const b of history)
      if (b.state === "revoked")
        for (const ref of b.grantRefs)
          if (!revoked.has(ref)) revoked.set(ref, b.batchId);
    return (ref) => {
      // The pipeline may have durably withdrawn before the range update.
      const marker = db.get("episodeWithdrawn:" + hash(ref));
      if (marker || revoked.has(ref))
        return hash(revoked.get(ref), marker?.rev);
    };
  }
  function priorFor(snapshot, plan, relearn) {
    const prior = new Map();
    const history = batches();
    const withdrawn = withdrawals(history);
    const selected = new Map();
    const at = now();
    for (const entry of snapshot.entries) {
      const ref = entry.sourceRef;
      const withdrawal = withdrawn(ref);
      if (deliveryBlocked(ref)) {
        prior.set(ref, { unknown: true, blocked: true, withdrawal });
        continue;
      }
      if (withdrawal) prior.set(ref, { withdrawal, blocked: !relearn });
      selected.set(ref, entry);
    }
    for (const b of history) {
      if (b.state === "revoked") continue;
      const sameProtocol = b.processorPlan && !outdated(b);
      const inProgress =
        ["queued", "running", "paused", "partial"].includes(b.state) &&
        (!b.expiry || b.expiry > at);
      for (const e of members(b)) {
        const row = selected.get(e.sourceRef);
        const prev = prior.get(e.sourceRef);
        if (!row || e.reused || e.blocked || prev?.reuse) continue;
        if (
          prev?.withdrawal &&
          (!b.relearn || prev.withdrawal !== e.withdrawal)
        )
          continue;
        const p = point(b.batchId, e.ordinal);
        const processed = complete(p);
        const changed = e.sourceRev !== row.sourceRev || e.end !== row.end;
        // A different processor or a fresher snapshot does not create a
        // second vote. A cancelled, unfinished session can be authorized anew.
        const reuse =
          !changed &&
          (plan
            ? sameProtocol && (processed || inProgress)
            : !b.processorPlan &&
              b.state !== "cancelled" &&
              (p?.located || b.snapshotId === snapshot.snapshotId));
        const reanalyze = !!(
          plan &&
          !changed &&
          outdated(b) &&
          (processed || p?.analyzed)
        );
        // An amended grant covers only its own evidence. Prefer a matching
        // result over later progress writes or an intervening local-only scan.
        if (prev?.withdrawal && !reuse) continue;
        if (prev?.batchId && !reuse && (!reanalyze || prev.reanalyze)) continue;
        prior.set(e.sourceRef, {
          batchId: b.batchId,
          ordinal: e.ordinal,
          contractVersion: b.processorPlan?.contractVersion,
          withdrawal: prev?.withdrawal,
          processed,
          changed,
          reanalyze,
          reuse,
        });
      }
    }
    return prior;
  }
  function describe(snapshot, plan, relearn) {
    const { entries, ...view } = snapshot;
    const prior = priorFor(snapshot, plan, relearn);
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
        else if (p?.reuse)
          entry.reused = { batchId: p.batchId, ordinal: p.ordinal };
        else if (p?.withdrawal) entry.withdrawal = p.withdrawal;
        else if (p?.changed)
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
      ...(!granted.length && range.unknown && { reasonCode: "unknown" }),
      state: granted.length
        ? "queued"
        : range.unavailable || range.unknown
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
    const reasonCode = !["completed", "revoked", "cancelled"].includes(state)
      ? outdated(b)
        ? "protocol"
        : b.reasonCode
      : undefined;
    let last = updatedAt;
    let localFinished = 0;
    const progress = historyProgress(
      members(b).map((e) => {
        if (e.blocked) return { state: "skipped" };
        const owner = e.reused ? batch(e.reused.batchId) : b;
        const p = point(owner.batchId, e.reused?.ordinal ?? e.ordinal);
        if (
          owner.state === "revoked" ||
          (owner.state === "cancelled" && !complete(p))
        )
          return { state: "skipped" };
        if (p) last = Math.max(last, p.updatedAt);
        if (owner.state === "pending" && !complete(p))
          return { ...p, state: "pending" };
        if (!processorPlan && p?.state === "located") localFinished++;
        return p ?? { state: "queued" };
      }),
    );
    // Local-only location has no downstream model task to wait for.
    progress.running -= localFinished;
    return {
      batchId,
      snapshotId,
      cutoff,
      sources,
      rangeKind,
      selectedCount,
      epoch,
      ...(reasonCode && { reasonCode }),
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
  function allowed(b, e, signal, readOnly = false) {
    signal?.throwIfAborted();
    stop.signal.throwIfAborted();
    const live = batch(b.batchId);
    const permitted =
      active(live) &&
      b.epoch === live.epoch &&
      !e.reused &&
      !e.blocked &&
      !excluded(e.source, e.id) &&
      (!b.expiry || b.expiry > now());
    if (readOnly)
      requireThat(permitted && !db.error && b.rev === live.rev, "grant");
    else requireValue(permitted, "读取已暂停或授权已变化");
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
  // Check the original range independently of the learning queue. This also
  // runs after other jobs on the same page have finished, without opening
  // the transcript again or creating a checkpoint.
  function readOnlyVersion(job, owner, signal) {
    const { batchId, ordinal } = job;
    const b = batch(batchId);
    const entry = entryAt(batchId, ordinal);
    requireThat(
      b &&
        ["running", "partial", "completed"].includes(b.state) &&
        b.expiry > now(),
      "grant",
    );
    allowed(b, entry, signal, true);
    requireThat(
      entry.accountRef === job.accountRef &&
        b.sourceRefs.includes(job.accountRef) &&
        b.processorPlan?.accountRef === owner.processorPlan?.accountRef,
      "ACCOUNT_CHANGED",
    );
    const version = b.processorPlan?.contractVersion;
    requireThat(
      b.batchId === owner.batchId &&
        b.epoch === owner.epoch &&
        b.snapshotId === owner.snapshotId &&
        b.selectionDigest === owner.selectionDigest &&
        b.cutoff === owner.cutoff &&
        b.processorPlan?.agent === owner.processorPlan?.agent &&
        (version === job.extractorVersion ||
          (version == null && job.extractorVersion === "episode-3.3.0")) &&
        ordinal < b.selectedCount &&
        b.sources.includes(entry.source) &&
        b.grantRefs.includes(job.sourceRef) &&
        hash(entry.source, entry.accountRef, entry.id) === job.sourceRef &&
        entry.source === job.source &&
        entry.sourceRef === job.sourceRef &&
        entry.sourceRev === job.sourceRev &&
        entry.end === job.range.end &&
        ordinal === job.range.ordinal,
      "grant",
    );
    return hash(
      b.rev,
      b.state,
      b.expiry,
      grantPage(batchId, ordinal).rev,
      entry,
      point(batchId, ordinal)?.rev,
    );
  }
  async function readRange(
    { batchId, source, ordinal, cursor = null, signal },
    readOnly = false,
  ) {
    const b = batch(batchId),
      entry = entryAt(batchId, ordinal);
    requireValue(b && source === entry.source);
    const grantRev = readOnly && grantPage(batchId, ordinal).rev;
    const check = () => {
      allowed(b, entry, signal, readOnly);
      if (readOnly)
        requireThat(grantPage(batchId, ordinal)?.rev === grantRev, "grant");
    };
    check();
    const binding = hash(batchId, ordinal, entry.sourceRev, entry.end);
    if (cursor) {
      cursor = durableLocator(cursor);
      requireValue(
        cursor.binding === binding &&
          hash(cursor.value, binding) === cursor.check,
      );
    }
    return read(source + ":" + entry.accountRef, async () => {
      check();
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
      if (!readOnly && old && !incremental && !current)
        await invalidate(old, "CHANGED");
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
        check();
        result = await load(
          cursor?.value ?? (incremental ? previous.resume : null),
          proof,
        );
      } catch (error) {
        check();
        // Never retire evidence, invalidate a prior revision or retry from
        // the beginning while inspecting a pinned page.
        if (
          !readOnly &&
          incremental &&
          !cursor &&
          !current &&
          error.code === "CHANGED"
        ) {
          appended = false;
          await invalidate(old, "CHANGED");
          check();
          result = await load(null, null);
        } else {
          const code = safeGap(error, source).code;
          if (!readOnly && code !== "ACCOUNT_CHANGED")
            await invalidate(entry, code);
          result = { rows: [], gaps: [{ code }] };
        }
      }
      check();
      const gaps = (result.gaps ?? []).map((g) => safeGap(g, source));
      if (readOnly) checkReadOnlyGaps(gaps);
      else if (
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
      const cwd = nativeDirectory(result.cwd);
      const directory = cwd && (await directoryClaim(cwd));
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
          directory,
        );
        if (ids.has(event.eventId)) {
          if (ids.get(event.eventId) !== event.digest)
            gaps.push({ source, code: "CONFLICT" });
          continue;
        }
        ids.set(event.eventId, event.digest);
        events.push(event);
      }
      const value = durableLocator(result.next);
      if (value != null)
        requireValue(hash(value) !== hash(cursor?.value), "读取位置未前移");
      const next =
        value == null ? null : { value, binding, check: hash(value, binding) };
      const page = { events, gaps, next, done: !next && !gaps.length };
      check();
      if (readOnly) return page;
      pending.set(page, {
        batchId,
        ordinal,
        epoch: b.epoch,
        cursor,
        next,
        gaps,
        proof: durableLocator(result.proof),
        resume: durableLocator(result.resume),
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
          !missing || (missing === 1 && gaps[0]?.code === "TAIL")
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
      complete({ state }) || ["failed", "pending", "skipped"].includes(state),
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
    const hold = (reasonCode) =>
      serial(
        () =>
          batch(id).epoch === b.epoch &&
          update(id, { state: "pending", reasonCode }),
      );
    const run = async () => {
      // A range can have committed without reaching the learning queue.
      // Never normalize its persisted plan through processor() on restart.
      if (outdated(b)) return hold("protocol");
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
      if (b.processorPlan) {
        if (ctx.episodeLearning?.has?.(id)) return;
        // A dispatch or withdrawal may have landed during the range writes.
        const withdrawn = withdrawals(batches());
        for (const e of members(b)) {
          if (e.reused || e.blocked) continue;
          if (deliveryBlocked(e.sourceRef)) return hold("unknown");
          const marker = withdrawn(e.sourceRef);
          if (marker && (!b.relearn || marker !== e.withdrawal))
            return hold("withdrawn");
        }
        await ctx.onHistoryBatch({
          ...b,
          feeds: feeds(id),
          selectedCount: b.grantRefs.length,
        });
      } else await locate(b, controller.signal);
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
    if (d.action === "resume")
      requireValue(!outdated(b), "学习规则已更新，请重新选择范围并授权");
    const state = new Map([
      ["pause", "paused"],
      ["resume", "queued"],
      ["cancel", "cancelled"],
      ["revoke", "revoked"],
    ]).get(d.action);
    requireValue(
      state &&
        b.state !== "revoked" &&
        (b.state !== "pending" || ["cancelled", "revoked"].includes(state)) &&
        (b.state !== "cancelled" || state === "revoked") &&
        (state !== "queued" ||
          (b.grantRefs.length &&
            ["paused", "waiting", "partial"].includes(b.state))),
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
    readRange: (input) => readRange(input),
    readOnlyRange: (input) => readRange(input, true),
    readOnlyVersion,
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

const INJECTION_WRAPPER_RE =
  /<(?:system-reminder|developer_instructions|environment_context|user_info|turn_context|world_state)>[\s\S]*?<\/(?:system-reminder|developer_instructions|environment_context|user_info|turn_context|world_state)>/gi;

// V3.4 L0/L1 helpers: Orca top-level transcript_full.jsonl discovery, backend_kind
// fail-closed routing, cross-source canonical_key dedup with bidirectional pause,
// multi-frame owner pairing, injection stripping, and quote/paste/attachment isolation.
export function classifyOrcaBackend(entry) {
  const raw = String(entry?.backend_kind ?? entry?.backendKind ?? entry?.provider ?? "").toLowerCase();
  if (raw === "codex" || raw === "openai-codex") return "codex";
  if (raw === "agy" || raw === "antigravity") return "agy";
  return "unknown"; // Fail-closed when missing or unrecognized.
}

export function stripInjectionWrappers(text) {
  return String(text ?? "")
    .replace(INJECTION_WRAPPER_RE, "")
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
    .trim();
}

export function normalizeV34TranscriptTurns(frames = []) {
  const turns = [];
  let pendingContext = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || typeof f !== "object") continue;
    const fType = String(f.type || f.role || "").toLowerCase();
    // Skip metadata frames while keeping pairing intact across them.
    if (["developer", "world_state", "turn_context", "token_usage_record"].includes(fType)) {
      if (f.cwd) pendingContext.push(f.cwd);
      continue;
    }
    const isExternal =
      f.quoted === true ||
      f.pasted === true ||
      f.attachment === true ||
      ["quoted", "pasted", "attachment", "tool", "mcp", "web", "external"].includes(
        String(f.sourceClass || f.origin || "").toLowerCase(),
      );
    const role = isExternal
      ? "external_quote"
      : fType === "user" || fType === "owner"
        ? "owner"
        : fType === "assistant"
          ? "assistant"
          : "other";
    const cleaned = stripInjectionWrappers(f.text ?? f.content ?? "");
    if (!cleaned) continue;
    turns.push({
      turnId: String(f.turnId || f.id || `T${i}`),
      role,
      isExternalQuote: isExternal,
      text: cleaned,
      timestamp: Number(f.timestamp || 0) || null,
      cwd: f.cwd || pendingContext.at(-1) || null,
    });
  }
  return turns;
}

export function dedupOrcaSessions(entries = [], pausedCanonicalKeys = new Set()) {
  const byKey = new Map();
  const paused = new Set(pausedCanonicalKeys);
  const tmpRe = /^(?:\/private)?\/(?:tmp|var\/folders)\//i;
  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    if (e.isSubagent === true || e.parentSessionId || tmpRe.test(String(e.cwd || ""))) continue;
    const file = String(e.transcriptPath || e.path || "");
    const source = String(e.source || (file.endsWith("transcript_full.jsonl") ? "orca" : "unknown"));
    const backendKind = source === "orca" ? classifyOrcaBackend(e) : e.backendKind || source;
    const canonicalKey = String(e.canonicalKey || `${backendKind}:${e.nativeSessionId || e.sessionId || file}`);
    if (e.status === "paused_by_user_phrase") paused.add(canonicalKey);
    const prev = byKey.get(canonicalKey);
    // Prefer top-level Orca transcript_full.jsonl only when richer, keeping both linked.
    if (!prev || (source === "orca" && file.endsWith("transcript_full.jsonl") && prev.source !== "orca")) {
      byKey.set(canonicalKey, {
        ...e,
        source,
        backendKind,
        canonicalKey,
        linkedSources: [...new Set([...(prev?.linkedSources || []), source])],
      });
    } else {
      prev.linkedSources = [...new Set([...(prev.linkedSources || [prev.source]), source])];
    }
  }
  // Propagate pause bidirectionally across linked sources sharing canonicalKey.
  const result = [];
  for (const item of byKey.values()) {
    result.push({
      ...item,
      status: paused.has(item.canonicalKey) ? "paused_by_user_phrase" : item.status || "active",
    });
  }
  return result;
}
