// V3.4 ternary-budget sliding window, final wire-line byte metering, head/mid/tail
// CSPRNG anti-truncation sentinels, Stage 2 batch shrinking, and cohesive
// AIMD + OAuth singleflight + quota-guarded concurrency scheduler.
// Zero `electron` imports.
import { randomBytes } from "node:crypto";
import { parseStrictJson } from "./v34-clean-slate.mjs";

export const ARCH_CAP_TOKENS = 400_000;
export const DEFAULT_RESERVE_TOKENS = 28_000;
export const AGY_MAX_PAYLOAD_BYTES = 175_000;
export const MIN_PAYLOAD_BYTES = 32_768;
export const MAX_HALVINGS = 3;
export const ASSISTANT_EXPAND_CHARS = 48_000;
export const ASSISTANT_CODE_CHARS = 10_000;
export const AGY_ASSISTANT_BYTE_SHARE = 0.25;
export const DEFAULT_CONTEXT_OVERLAP_TOKENS = 50_000;
export const STAGE2_MAX_BATCH = 15;
export const STAGE2_CODEX_MAX_TOKENS = 120_000;
export const AGY_SUPPLEMENT_GLOBAL_CAP = 8;
export const HARD_BATCH_CALL_CAP = 500;
export const DEFAULT_QUOTA_5H_PCT = 20;
export const DEFAULT_QUOTA_WEEKLY_PCT = 5;
export const WALL_CLOCK_JUMP_MS = 30_000;

const BASE32_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // unambiguous 32 chars

export function estimateTokens(text) {
  const s = String(text ?? "");
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 0x2e80) cjk++;
  }
  return Math.ceil(cjk * 0.75 + (s.length - cjk) / 3.6);
}

export function computeWindowBudget({
  modelContextWindow = 258_400,
  reserveTokens = DEFAULT_RESERVE_TOKENS,
  providerTransportBytesCap = null,
} = {}) {
  const effectiveCap = Math.min(ARCH_CAP_TOKENS, Math.max(reserveTokens + 1024, modelContextWindow));
  return {
    effectiveCapTokens: effectiveCap,
    usableTokens: effectiveCap - reserveTokens,
    reserveTokens,
    maxPayloadBytes: providerTransportBytesCap,
  };
}

// Measures the exact UTF-8 wire line sent via stdin.write (including stream-json
// wrapper and double JSON.stringify escaping).
export function measureWireBytes(wireFrame) {
  return Buffer.byteLength(JSON.stringify(wireFrame) + "\n", "utf8");
}

function makeSentinel(bytes = 13) {
  // 13 bytes = 104 bits -> 20 base32 chars grouped XXXX-XXXX-XXXX-XXXX-XXXX
  const buf = randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < buf.length && out.length < 20; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5 && out.length < 20) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{1,4}/g).join("-");
}

export function generateTriSentinels(historyText = "") {
  const hay = String(historyText || "");
  const chosen = new Set();
  const next = () => {
    for (let attempt = 0; attempt < 32; attempt++) {
      const s = makeSentinel();
      if (!chosen.has(s) && !hay.includes(s)) {
        chosen.add(s);
        return s;
      }
    }
    throw new Error("SENTINEL_GENERATION_FAILED");
  };
  return { head: next(), mid: next(), tail: next() };
}

function editDistance(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  if (Math.abs(sa.length - sb.length) > 3) return 99;
  const dp = Array.from({ length: sa.length + 1 }, () => new Uint8Array(sb.length + 1));
  for (let i = 0; i <= sa.length; i++) dp[i][0] = i;
  for (let j = 0; j <= sb.length; j++) dp[0][j] = j;
  for (let i = 1; i <= sa.length; i++) {
    for (let j = 1; j <= sb.length; j++) {
      const cost = sa[i - 1] === sb[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[sa.length][sb.length];
}

export function verifyTriSentinels({ expected, response, evalTurnCount, lastTurnId }) {
  if (!response || typeof response !== "object") return { status: "truncated", reason: "invalid_response" };
  if (Number(response.evalTurnCount) !== Number(evalTurnCount) || String(response.lastTurnId ?? "") !== String(lastTurnId ?? "")) {
    return { status: "truncated", reason: "turn_count_or_last_id_mismatch" };
  }
  const pairs = [
    ["head", expected.head, response.echoedHeadSentinel],
    ["mid", expected.mid, response.echoedMidSentinel],
    ["tail", expected.tail, response.echoedTailSentinel],
  ];
  const mismatches = [];
  for (const [pos, exp, got] of pairs) {
    if (String(got ?? "") !== exp) mismatches.push({ pos, dist: editDistance(exp, got) });
  }
  if (mismatches.length === 0) return { status: "ok", reason: "exact" };
  if (mismatches.length === 1 && mismatches[0].dist <= 2)
    return { status: "typo_retry", reason: `single_sentinel_typo:${mismatches[0].pos}` };
  return { status: "truncated", reason: `sentinel_mismatch:${mismatches.map((m) => m.pos).join(",")}` };
}

export function halvePayloadCap(currentBytes, halvingCount = 0) {
  if (halvingCount >= MAX_HALVINGS) return null;
  const cur = currentBytes ?? AGY_MAX_PAYLOAD_BYTES;
  if (cur <= MIN_PAYLOAD_BYTES) return null;
  return Math.max(MIN_PAYLOAD_BYTES, Math.floor(cur / 2));
}

export function expandAssistantTurn(
  text,
  { maxChars = ASSISTANT_EXPAND_CHARS, maxCodeChars = ASSISTANT_CODE_CHARS, maxBytes = null } = {},
) {
  let out = String(text ?? "").replace(/```([\s\S]*?)```/g, (match, body) => {
    if (body.length <= maxCodeChars) return match;
    const head = Math.floor(maxCodeChars * 0.65);
    const tail = Math.floor(maxCodeChars * 0.25);
    return "```" + body.slice(0, head) + "\n...[代码已折叠]...\n" + body.slice(-tail) + "```";
  });
  if (out.length > maxChars) {
    // Prioritize lines containing questions, option tables, comparisons, or recommendations.
    const lines = out.split("\n");
    const priority = [];
    const regular = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/[？?]|^\s*(?:[-*+]|\d+[.)、])\s+|推荐|对比|选项|结论|方案|建议|\|.*\|/.test(line)) {
        priority.push([i, line]);
      } else {
        regular.push([i, line]);
      }
    }
    const kept = new Map();
    let used = 0;
    for (const [i, line] of priority) {
      if (used + line.length + 1 > maxChars) continue;
      kept.set(i, line);
      used += line.length + 1;
    }
    for (const [i, line] of regular) {
      if (used + line.length + 1 > maxChars) continue;
      kept.set(i, line);
      used += line.length + 1;
    }
    out = [...kept.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, line]) => line)
      .join("\n");
  }
  if (maxBytes && Buffer.byteLength(out, "utf8") > maxBytes) {
    out = truncateUtf8Safe(out, maxBytes);
  }
  return out;
}

export function truncateUtf8Safe(str, maxBytes) {
  const s = String(str ?? "");
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let end = 0;
  for (const cp of s) {
    const b = Buffer.byteLength(cp, "utf8");
    if (bytes + b > maxBytes) break;
    bytes += b;
    end += cp.length;
  }
  return s.slice(0, end);
}

// Slices an already-masked turn at newline/paragraph or UTF-8 codepoint boundaries
// so secrets/placeholders are never cut mid-token.
export function splitOversizedTurn(maskedTurn, { maxBytes = 64_000, overlapBytes = 1024 } = {}) {
  const text = String(maskedTurn.text ?? "");
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) return [{ ...maskedTurn, sliceIndex: 0, sliceUtf8Base: 0, oversizedSplit: false }];
  const slices = [];
  let pos = 0;
  let byteBase = 0;
  let sliceIndex = 0;
  const safeMax = Math.max(1024, maxBytes);
  const safeOverlap = Math.min(overlapBytes, Math.floor(safeMax / 4));
  while (pos < text.length) {
    let chunk = truncateUtf8Safe(text.slice(pos), safeMax);
    if (!chunk.length) break;
    if (pos + chunk.length < text.length) {
      const nl = chunk.lastIndexOf("\n");
      if (nl > chunk.length * 0.4) chunk = chunk.slice(0, nl + 1);
    }
    slices.push({
      ...maskedTurn,
      text: chunk,
      sliceIndex: sliceIndex++,
      sliceUtf8Base: byteBase,
      oversizedSplit: true,
      statusCap: "reference_only",
      taintedByOptOut: Boolean(maskedTurn.taintedByOptOut || maskedTurn.optOut),
    });
    if (pos + chunk.length >= text.length) break;
    const chunkBytes = Buffer.byteLength(chunk, "utf8");
    let stepBackChars = 0;
    let stepBackBytes = 0;
    if (safeOverlap > 0) {
      const cps = [...chunk];
      for (let i = cps.length - 1; i >= 0; i--) {
        const b = Buffer.byteLength(cps[i], "utf8");
        if (stepBackBytes + b > safeOverlap) break;
        stepBackBytes += b;
        stepBackChars += cps[i].length;
      }
    }
    const advance = Math.max(1, chunk.length - stepBackChars);
    byteBase += chunkBytes - stepBackBytes;
    pos += advance;
  }
  // Propagate optOut taint across every slice of the same turn.
  const anyOptOut = slices.some((s) => s.optOut || s.taintedByOptOut);
  if (anyOptOut) for (const s of slices) s.taintedByOptOut = true;
  return slices;
}

export function buildPriorCommitments(stagedItems = [], { nonce = "", knownValues = [], scrub = null } = {}) {
  const out = [];
  const nonceRe = nonce ? new RegExp(nonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  for (const item of stagedItems) {
    // Only ever read masked summaries, never raw restored quotes.
    const summary = String(item.statementMasked ?? item.statement ?? "").trim();
    if (!summary) continue;
    let clean = summary;
    if (typeof scrub === "function") clean = scrub(clean);
    if (nonceRe && nonceRe.test(clean)) continue;
    if (/<<[A-Za-z0-9_:-]{6,}>>/.test(clean)) continue;
    let leaked = false;
    for (const val of knownValues) {
      if (val && val.length >= 2 && clean.toLowerCase().includes(String(val).toLowerCase())) {
        leaked = true;
        break;
      }
    }
    if (!leaked) out.push({ id: item.id ?? null, topic: item.topic ?? "", summary: clean });
  }
  return out;
}

export function embedTriSentinels(turns, sentinels) {
  const midIdx = Math.floor(turns.length / 2);
  const out = [{ role: "sentinel", position: "head", token: sentinels.head }];
  for (let i = 0; i < turns.length; i++) {
    out.push(turns[i]);
    if (i === midIdx - 1 || (turns.length === 1 && i === 0)) {
      out.push({ role: "sentinel", position: "mid", token: sentinels.mid });
    }
  }
  if (!out.some((x) => x.role === "sentinel" && x.position === "mid"))
    out.push({ role: "sentinel", position: "mid", token: sentinels.mid });
  out.push({ role: "sentinel", position: "tail", token: sentinels.tail });
  return out;
}

export function planWindows({
  turns = [],
  provider = "codex",
  modelContextWindow = 258_400,
  reserveTokens = DEFAULT_RESERVE_TOKENS,
  maxPayloadBytes = provider === "agy" ? AGY_MAX_PAYLOAD_BYTES : null,
  maskTurn = (t) => t,
  systemPrompt = "",
  oldItems = [],
  priorCommitments = [],
  buildWireFrame = (payload) => ({ type: "user", message: { role: "user", content: JSON.stringify(payload) } }),
} = {}) {
  const budget = computeWindowBudget({ modelContextWindow, reserveTokens, providerTransportBytesCap: maxPayloadBytes });
  const assistantByteCap = maxPayloadBytes ? Math.floor(maxPayloadBytes * AGY_ASSISTANT_BYTE_SHARE) : null;
  // Mask-before-slice law: mask every complete turn first.
  const prepared = [];
  for (const rawTurn of turns) {
    const masked = maskTurn(
      rawTurn.role === "assistant"
        ? { ...rawTurn, text: expandAssistantTurn(rawTurn.text, { maxBytes: assistantByteCap }) }
        : rawTurn,
    );
    const turnByteCap = maxPayloadBytes ? Math.max(8_192, Math.floor(maxPayloadBytes * 0.55)) : 2_000_000;
    for (const slice of splitOversizedTurn(masked, { maxBytes: turnByteCap })) {
      prepared.push(slice);
    }
  }
  const windows = [];
  let cursor = 0;
  let windowIdx = 0;
  while (cursor < prepared.length) {
    let chunk = [];
    let tokenSum = estimateTokens(systemPrompt) + estimateTokens(JSON.stringify(oldItems)) + estimateTokens(JSON.stringify(priorCommitments));
    const historyJoin = prepared.map((t) => t.text || "").join("\n");
    const sentinels = generateTriSentinels(historyJoin);
    let end = cursor;
    while (end < prepared.length) {
      const candidate = prepared[end];
      const nextChunk = [...chunk, candidate];
      const nextTokens = tokenSum + estimateTokens(candidate.text || "");
      const envelope = embedTriSentinels(nextChunk, sentinels);
      const wire = buildWireFrame({ systemPrompt, turns: envelope, old: oldItems, priorCommitments });
      const fitsBytes = !maxPayloadBytes || measureWireBytes(wire) <= maxPayloadBytes;
      if (chunk.length > 0 && (nextTokens > budget.usableTokens || !fitsBytes)) break;
      chunk = nextChunk;
      tokenSum = nextTokens;
      end++;
    }
    const lastTurn = chunk[chunk.length - 1];
    windows.push({
      windowIdx: windowIdx++,
      turns: chunk,
      envelope: embedTriSentinels(chunk, sentinels),
      sentinels,
      evalTurnCount: chunk.length,
      lastTurnId: lastTurn?.turnId ?? lastTurn?.id ?? String(end - 1),
      oversizedSplit: chunk.some((t) => t.oversizedSplit),
      maxPayloadBytes,
      usableTokens: budget.usableTokens,
    });
    if (end >= prepared.length) break;
    // Shrink overlap to 0 for oversized single-turn splits.
    const nextOverlapTokens = chunk.some((t) => t.oversizedSplit) ? 0 : DEFAULT_CONTEXT_OVERLAP_TOKENS;
    let back = end;
    let overlapAcc = 0;
    while (back > cursor + 1 && overlapAcc < nextOverlapTokens) {
      const t = prepared[back - 1];
      const tok = estimateTokens(t.text || "");
      if (overlapAcc + tok > nextOverlapTokens) break;
      overlapAcc += tok;
      back--;
    }
    cursor = Math.max(cursor + 1, back);
  }
  return windows;
}

export function shrinkStage2Batch({
  candidates = [],
  oldItems = [],
  systemPrompt = "",
  evidenceTurns = [],
  maxPayloadBytes = AGY_MAX_PAYLOAD_BYTES,
  buildWireFrame = (payload) => ({ type: "user", message: { role: "user", content: JSON.stringify(payload) } }),
  tokenCap = STAGE2_CODEX_MAX_TOKENS,
} = {}) {
  const sizes = [STAGE2_MAX_BATCH, 8, 4, 1].filter((s) => s <= Math.max(1, candidates.length));
  const checkFits = (cands, olds) => {
    const wire = buildWireFrame({ systemPrompt, evidenceTurns, candidates: cands, old: olds });
    const fitsBytes = !maxPayloadBytes || measureWireBytes(wire) <= maxPayloadBytes;
    const fitsTokens = estimateTokens(JSON.stringify(wire)) <= tokenCap;
    return fitsBytes && fitsTokens;
  };
  for (const size of sizes) {
    const cands = candidates.slice(0, size);
    if (checkFits(cands, oldItems)) {
      return { candidates: cands, oldItems, oldTruncated: false, sliceSize: size };
    }
  }
  // Shrink old[] only after candidates hit 1, and ALWAYS flag oldTruncated=true.
  const cands = candidates.slice(0, 1);
  let keptOld = oldItems.slice();
  let oldTruncated = false;
  while (keptOld.length > 0 && !checkFits(cands, keptOld)) {
    keptOld = keptOld.slice(0, Math.floor(keptOld.length * 0.75));
    oldTruncated = true;
  }
  return { candidates: cands, oldItems: keptOld, oldTruncated, sliceSize: cands.length };
}

export function computeBatchMaxCalls(baseS1, baseS2 = baseS1) {
  return Math.min(HARD_BATCH_CALL_CAP, Math.max(1, baseS1) * 4 + Math.max(0, baseS2) * 3 + 24);
}

export function parseAgyPlainJson(raw) {
  return parseStrictJson(raw, { allowJsonFence: true });
}

export function createLearningScheduler({
  tier = "economy",
  quota5hPausePct = DEFAULT_QUOTA_5H_PCT,
  quotaWeeklyPausePct = DEFAULT_QUOTA_WEEKLY_PCT,
  getQuota = async () => ({ windows: [] }),
  refreshOAuth = async () => ({ generation: 1 }),
  isForegroundActive = () => false,
  onMarkSending = async () => {},
  onDeliveryUnknown = async () => {},
  onStatus = () => {},
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  random = Math.random,
} = {}) {
  const maxCap = tier === "fast" ? 3 : 1;
  let currentLimit = maxCap;
  let cooldownUntil = 0;
  let successStreak = 0;
  let suspended = false;
  let pauseReason = "";
  let lastTick = now();
  let tokenGeneration = 0;
  let refreshPromise = null;
  let refreshAbort = null;
  const inflight = new Set();

  function evaluateQuota(snapshot) {
    const windows = snapshot?.windows;
    if (!Array.isArray(windows) || windows.length === 0)
      return { ok: false, status: "paused_quota_unknown", reason: "配额查询为空或解析失败，已保守暂停" };
    for (const w of windows) {
      const pct = Number(w?.remainingPct ?? w?.percentRemaining);
      if (!Number.isFinite(pct))
        return { ok: false, status: "paused_quota_unknown", reason: "配额字段无效，已保守暂停" };
      const label = String(w?.kind ?? w?.name ?? "").toLowerCase();
      if ((label.includes("5") || label.includes("short") || label.includes("hour")) && pct < quota5hPausePct)
        return { ok: false, status: "paused_quota", reason: `5 小时额度剩余 ${pct}% 低于 ${quota5hPausePct}%` };
      if (label.includes("week") && pct < quotaWeeklyPausePct)
        return { ok: false, status: "paused_quota", reason: `周额度剩余 ${pct}% 低于 ${quotaWeeklyPausePct}%` };
    }
    return { ok: true };
  }

  function refreshOAuthDetached(failedTokenGeneration) {
    if (failedTokenGeneration !== undefined && failedTokenGeneration < tokenGeneration)
      return Promise.resolve({ generation: tokenGeneration, reused: true });
    if (refreshPromise) return refreshPromise;
    refreshAbort = new AbortController();
    const timer = setTimeout(() => refreshAbort?.abort(new Error("OAUTH_REFRESH_TIMEOUT")), 30_000);
    refreshPromise = Promise.resolve()
      .then(() => refreshOAuth({ signal: refreshAbort.signal, failedTokenGeneration }))
      .then((res) => {
        tokenGeneration++;
        return { ...res, generation: tokenGeneration };
      })
      .finally(() => {
        clearTimeout(timer);
        refreshPromise = null;
        refreshAbort = null;
      });
    return refreshPromise;
  }

  function onRateLimit() {
    const t = now();
    if (t < cooldownUntil) return; // Provider-level dedup: drop once per burst.
    currentLimit = Math.max(1, Math.floor(currentLimit / 2));
    successStreak = 0;
    cooldownUntil = t + 10_000;
    onStatus({ currentLimit, cooldownUntil, paused: suspended, pauseReason });
  }

  function onSuccess(startedAt, completedAt) {
    if (startedAt >= cooldownUntil && completedAt >= cooldownUntil) {
      successStreak++;
      if (successStreak >= 4 && currentLimit < maxCap) {
        currentLimit++;
        successStreak = 0;
      }
    }
    onStatus({ currentLimit, cooldownUntil, paused: suspended, pauseReason });
  }

  async function onPowerResume() {
    suspended = true;
    pauseReason = "sleep_resume_manual";
    lastTick = now();
    const ids = [...inflight];
    inflight.clear();
    for (const id of ids) await onDeliveryUnknown(id, "sleep_resume");
    onStatus({ paused: true, pauseReason, interruptedWindows: ids });
    return { paused: true, pauseReason, interruptedWindows: ids };
  }

  async function checkWallClockJump() {
    const t = now();
    const jumped = t - lastTick > WALL_CLOCK_JUMP_MS;
    lastTick = t;
    if (jumped) await onPowerResume();
    return jumped;
  }

  async function runQueue(tasks, workerFn) {
    let idx = 0;
    const results = new Array(tasks.length);
    const runOne = async () => {
      while (idx < tasks.length) {
        if (suspended) break;
        if (await checkWallClockJump()) break;
        while (isForegroundActive() && !suspended) await sleep(200);
        if (suspended) break;
        const q = evaluateQuota(await getQuota());
        if (!q.ok) {
          suspended = true;
          pauseReason = q.status;
          onStatus({ paused: true, pauseReason: q.status, detail: q.reason });
          break;
        }
        const myIdx = idx++;
        const task = tasks[myIdx];
        if (!task) break;
        let retries = 0;
        let done = false;
        while (!done && !suspended) {
          const startedAt = now();
          inflight.add(task.windowId);
          try {
            const res = await workerFn(task, {
              markSending: () => onMarkSending(task.windowId),
              refreshOAuth: () => refreshOAuthDetached(tokenGeneration),
              tokenGeneration,
            });
            inflight.delete(task.windowId);
            onSuccess(startedAt, now());
            results[myIdx] = { ok: true, value: res };
            done = true;
          } catch (e) {
            inflight.delete(task.windowId);
            if (e?.code === "RATE_LIMIT" && retries < 3) {
              onRateLimit();
              retries++;
              const base = Math.min(60_000, 2_000 * 2 ** (retries - 1));
              const jitter = base * (0.75 + random() * 0.5);
              await sleep(Math.round(jitter));
            } else {
              results[myIdx] = { ok: false, error: e };
              done = true;
            }
          }
        }
      }
    };
    const pool = [];
    for (let i = 0; i < maxCap; i++) pool.push(runOne());
    await Promise.all(pool);
    return { results, paused: suspended, pauseReason, currentLimit };
  }

  return {
    getState: () => ({ maxCap, currentLimit, cooldownUntil, successStreak, suspended, pauseReason, tokenGeneration }),
    evaluateQuota,
    refreshOAuthDetached,
    onRateLimit,
    onSuccess,
    onPowerResume,
    checkWallClockJump,
    pause: (reason = "manual") => { suspended = true; pauseReason = reason; },
    resume: () => { suspended = false; pauseReason = ""; lastTick = now(); },
    abortRefresh: () => { refreshAbort?.abort(new Error("SHUTDOWN")); },
    runQueue,
  };
}
