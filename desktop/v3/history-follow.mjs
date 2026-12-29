import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { hash } from "./journal.mjs";
import { list, scanJsonl } from "./transcript-scanner.mjs";
import { codexHistorySource } from "./history-source.mjs";
import { agyHistorySource, agyGrants } from "./agy-history.mjs";

const KEY = "historyFollow";
const agents = ["Codex", "Antigravity"];
const interval = 300000;
const messages = {
  ACCOUNT: "账号或资料库已变化。已暂停，请停止后重新选择来源。",
  METADATA: "会话统计不完整，本次未读取该来源。请稍后再试。",
  BOUNDARY: "缺少可核验的创建时间或增量边界，已跳过，未读取旧内容。",
  REVISION: "修订或来源不一致，已跳过，不会从头重读。",
  REVOKED: "该会话已撤回或基准授权已停止，未继续读取。",
  GAP: "新增片段不完整，未推进读取位置。",
  CLOCK: "系统时间早于上次检查，已暂停，请核对本机时间。",
  STORAGE: "本机进度保存失败，已暂停，请检查可用空间。",
};
const digest = (value) => hash(JSON.stringify(value));
const validTime = (n) =>
  Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000;
const identity = (e) =>
  digest([e.source, e.accountRef, e.id, e.sourceRev, e.end]);
const same = (a, b) => digest(a) === digest(b);
const check = (v, message = "持续读取范围已变化，请重新预览") => {
  if (!v) throw Error(message);
};
function selected(sources) {
  check(
    Array.isArray(sources) &&
      sources.length &&
      sources.every((s) => agents.includes(s)) &&
      sources.length === new Set(sources).size,
    "请选择需要持续读取的来源",
  );
  return agents.filter((s) => sources.includes(s));
}
function mask(accounts) {
  return accounts.map(({ source, ref, count }) => ({
    source,
    count,
    account: hash(ref).slice(0, 8) + "…",
  }));
}
function bindings(entries) {
  const map = new Map();
  for (const { source, accountRef: ref } of entries) {
    const key = source + "|" + ref;
    if (!map.has(key)) map.set(key, { source, ref, count: 0 });
    map.get(key).count++;
  }
  return [...map.values()].sort(
    (a, b) => a.source.localeCompare(b.source) || a.ref.localeCompare(b.ref),
  );
}
const keys = (accounts) => accounts.map((a) => [a.source, a.ref]);

// Stock scanner rows contain the last activity time. A new entry in a list
// could be an old archive, a delayed index update, or a restored conversation.
// Consult only the native creation column, never the title/preview or rollout.
async function stamp(file) {
  const s = await lstat(file, { bigint: true });
  check(
    s.isFile() &&
      s.nlink === 1n &&
      !(s.mode & 0o022n) &&
      (!process.getuid || s.uid === BigInt(process.getuid())),
  );
  for (const suffix of ["-wal", "-journal"]) {
    const side = await lstat(file + suffix).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    check(!side || (side.isFile() && side.size === 0));
  }
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("|");
}
async function creationDates(file, source, entries) {
  const result = new Map();
  if (!entries.length) return result;
  const before = await stamp(file);
  const url = pathToFileURL(file);
  url.search = "?immutable=1&mode=ro";
  const db = new DatabaseSync(url.href, {
    readOnly: true,
    allowExtension: false,
  });
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN",
    );
    const codex = source === "Codex";
    const table = codex ? "threads" : "conversation_summaries";
    const id = codex ? "id" : "conversation_id";
    const sql = db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
      .get(table)?.sql;
    check(/^create table /i.test(sql));
    const cols = new Set(
      db
        .prepare("PRAGMA table_info(" + table + ")")
        .all()
        .map((c) => c.name),
    );
    const date = (
      codex
        ? ["created_at_ms", "created_at"]
        : ["creation_time", "created_time"]
    ).find((k) => cols.has(k));
    if (!date) return result;
    const flags = [
      "forked_from_id",
      "parent_thread_id",
      "is_imported",
      "is_shared",
      "is_foreign",
      "ephemeral",
    ].filter((k) => cols.has(k));
    const where = flags
      .map((k) => " AND coalesce(" + k + ",0) IN (0,'')")
      .join("");
    const query = db.prepare(
      "SELECT " +
        date +
        " AS created FROM " +
        table +
        " WHERE " +
        id +
        "=?" +
        where +
        " LIMIT 2",
    );
    for (const e of entries) {
      const rows = query.all(e.id);
      if (rows.length !== 1) continue;
      const v = rows[0].created;
      const at = codex
        ? Number.isSafeInteger(v)
          ? v * (date === "created_at" && v < 1e11 ? 1000 : 1)
          : null
        : typeof v === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(v)
          ? Date.parse(v)
          : null;
      if (validTime(at)) result.set(identity(e), at);
    }
  } finally {
    db.close();
  }
  check(before === (await stamp(file)));
  return result;
}

function localAdapters(ctx) {
  const home = ctx.historyHome ?? homedir();
  const root = ctx.historyHome
    ? join(home, ".codex")
    : process.env.CODEX_HOME || join(home, ".codex");
  return {
    Codex: codexHistorySource({
      root,
      isInternal: (id) => ctx.isInternalSession?.("Codex", id),
    }),
    Antigravity: agyHistorySource(home),
  };
}

async function nativeDates(ctx, source, entries) {
  if (!entries.length) return new Map();
  const home = ctx.historyHome ?? homedir();
  if (source === "Codex") {
    const root = ctx.historyHome
      ? join(home, ".codex")
      : process.env.CODEX_HOME || join(home, ".codex");
    check(isAbsolute(root));
    const stat = await lstat(root, { bigint: true });
    const ref = digest([
      "Codex-library",
      ...[stat.dev, stat.ino, stat.birthtimeNs].map(String),
    ]);
    check(stat.isDirectory() && entries.every((e) => e.accountRef === ref));
    return creationDates(join(root, "state_5.sqlite"), source, entries);
  }
  const dates = new Map();
  const grants = await agyGrants(home);
  for (const g of grants) {
    if (g.error) continue;
    const rows = entries.filter(
      (e) =>
        e.index === g.name &&
        e.accountRef === g.sourceRef &&
        e.stamp === g.stamp,
    );
    const found = await creationDates(
      join(home, ".gemini", g.name, "conversation_summaries.db"),
      source,
      rows,
    );
    for (const [k, v] of found) dates.set(k, v);
  }
  check(same(grants, await agyGrants(home)));
  return dates;
}

// Capture only boundary attestations supplied by the host adapter. Feed all
// session identity, revision, pagination, alias and exclusion checks through T6.
async function catalog(ctx, adapters, sources, cutoff, signal) {
  const boundaries = new Map(),
    wrapped = {};
  for (const source of sources)
    wrapped[source] = {
      async list(input) {
        const page = await adapters[source].list(input);
        for (const row of page.sessions) {
          const k = identity({ ...row, source });
          const createdAt = row.createdAt;
          const boundary = {
            createdAt: validTime(createdAt) ? createdAt : null,
            copied: !!(
              row.imported ||
              row.copied ||
              row.forkedFromId ||
              row.parentThreadId ||
              row.shared
            ),
            previousRev: row.appendedFrom?.sourceRev,
            start: row.appendedFrom?.end,
          };
          if (boundaries.has(k) && !same(boundaries.get(k), boundary))
            boundary.copied = true;
          boundaries.set(k, boundary);
        }
        return page;
      },
    };
  const result = await list({
    sources,
    adapters: wrapped,
    cutoff,
    signal,
    exclude: (s, id) => ctx.isInternalSession?.(s, id),
  });
  signal.throwIfAborted();
  return { ...result, boundaries, accounts: bindings(result.entries) };
}

function issueCollector() {
  const groups = new Map();
  return {
    add(source, code, count = 1) {
      const k = source + "|" + code;
      if (!groups.has(k))
        groups.set(k, { source, code, count: 0, reason: messages[code] });
      groups.get(k).count += count;
    },
    rows: () => [...groups.values()],
  };
}

function isWithdrawn(ctx, e) {
  if (ctx.db.get("episodeWithdrawn:" + digest([e.sourceRef]))) return true;
  for (const batch of ctx.db.all("rangeBatch:")) {
    if (batch.state === "revoked" && batch.grantRefs?.includes(e.sourceRef))
      return true;
  }
  return !!ctx.cognitive?.sourceInvalid?.(e.sourceRef, e.sourceRev);
}

const pointKey = (enrollmentId, sourceRef) =>
  "followPoint:" + enrollmentId + ":" + sourceRef;
const evidenceKey = (enrollmentId, key) =>
  "followEvidence:" + enrollmentId + ":" + key;
const baselineKey = (id, page) => "followBaseline:" + id + ":" + page;
const pageSize = 100;
const baselineEntry = (e) => ({
  sourceRef: e.sourceRef,
  sourceRev: e.sourceRev,
  end: e.end,
});

export async function installHistoryFollow(ctx) {
  if (ctx.historyFollow) return ctx.historyFollow;
  check(ctx.transcriptScanner && ctx.api?.historyRange, "请先安装历史扫描器");
  const now = ctx.historyNow ?? ctx.now ?? Date.now;
  const adapters = ctx.historyAdapters ?? localAdapters(ctx);
  const { db } = ctx;
  let row = db.get(KEY) ?? { state: "off", sources: [], accounts: [] };
  let draft,
    timer,
    running,
    closed = false,
    fault = "",
    epoch = 0;
  let tail = Promise.resolve(),
    writes = Promise.resolve();
  const notify = () => ctx.changed?.();
  function serialize(run) {
    const task = tail.then(run);
    tail = task.catch(() => {});
    return task;
  }
  async function put(key, value) {
    const rev = db.get(key)?.rev ?? 0;
    return ctx.save
      ? ctx.save(key, value, rev, undefined, "historyFollow")
      : db.save(key, value, rev);
  }
  function persist(next) {
    // Control writes must follow any checkpoint already handed to the journal.
    // A stale adapter that ignores abort must never delay a pause or stop.
    const request = writes.then(async () => {
      row = await put(KEY, typeof next === "function" ? next(row) : next);
      notify();
    });
    writes = request.catch(() => {
      fault = messages.STORAGE;
      notify();
    });
    return request;
  }
  function status() {
    const issues = structuredClone(row.issues ?? []);
    return {
      state: fault ? "paused" : row.state,
      sources: [...row.sources],
      accounts: mask(row.accounts),
      baselineAt: row.baselineAt ?? null,
      baselineCount: row.baselineCount ?? 0,
      checking: !!running,
      lastCheckedAt: row.lastCheckedAt ?? null,
      located: row.located ?? 0,
      events: row.events ?? 0,
      skipped: issues.reduce((n, g) => n + g.count, 0),
      issues,
      reason: fault || issues[0]?.reason || "",
      localOnly: true,
    };
  }
  async function pinned(batchId, sources) {
    if (!batchId) return;
    check(typeof batchId === "string");
    const b = await ctx.api.historyRange({ action: "status", batchId });
    check(
      !["revoked", "cancelled", "paused"].includes(b.state) &&
        sources.every((s) => b.sources.includes(s)),
      "起点批次已停用或来源不符",
    );
    const feeds = ctx.transcriptScanner.feeds(batchId);
    const entries = sources.flatMap((source) =>
      (feeds[source] ?? []).map((e) => ({ ...e, source })),
    );
    check(
      sources.every((s) => entries.some((e) => e.source === s)),
      "起点批次没有可核对的账号",
    );
    return { keys: keys(bindings(entries)), entries };
  }
  async function preview(d) {
    check(["off", "stopped"].includes(row.state), "请先停止原有持续读取");
    draft = null;
    const sources = selected(d.sources);
    // T6 remains the only ordinary range preview exposed to the UI. It
    // intentionally strips the identifiers. Bind its cutoff to a host-only
    // metadata pass for the exclusion set. Never confirm the old range.
    const preview = await ctx.api.historyRange({ action: "preview", sources });
    const baselineAt = preview.cutoff;
    const bound = await pinned(d.baselineBatchId, sources);
    const signal = new AbortController().signal;
    const meta = await catalog(ctx, adapters, sources, baselineAt, signal);
    const reason =
      meta.gaps.length ||
      preview.gaps.length ||
      meta.entries.length !== preview.total
        ? messages.METADATA
        : sources.some((s) => !meta.accounts.some((a) => a.source === s)) ||
            (bound && !same(bound.keys, keys(meta.accounts)))
          ? "无法核实所选来源的账号，请选择有完整记录的资料库。"
          : "";
    const result = {
      sources,
      baselineAt,
      baselineCount: meta.entries.length,
      accounts: mask(meta.accounts),
      previewId: randomUUID(),
      canEnroll: !reason,
      reason,
      localOnly: true,
    };
    if (!reason)
      draft = {
        ...result,
        accounts: meta.accounts,
        entries: meta.entries,
        baselineBatchId: d.baselineBatchId,
        bound,
      };
    return structuredClone(result);
  }
  async function enroll(d) {
    const p = draft;
    const age = now() - (p?.baselineAt ?? 0);
    check(
      p &&
        d.confirm === true &&
        p.previewId === d.previewId &&
        p.baselineAt === d.baselineAt &&
        same(p.sources, selected(d.sources)) &&
        age >= 0 &&
        age < interval &&
        (d.baselineBatchId == null || d.baselineBatchId === p.baselineBatchId),
    );
    draft = null;
    const selectedRefs = p.bound
      ? new Set(p.bound.entries.map((e) => e.sourceRef))
      : null;
    const meta = await catalog(
      ctx,
      adapters,
      p.sources,
      now(),
      new AbortController().signal,
    );
    check(
      !meta.gaps.length && same(keys(p.accounts), keys(meta.accounts)),
      messages.ACCOUNT,
    );
    if (p.bound)
      check(same(p.bound, await pinned(p.baselineBatchId, p.sources)));
    const id = randomUUID();
    for (let i = 0; i < p.entries.length; i += pageSize) {
      await put(baselineKey(id, i / pageSize), {
        entries: p.entries.slice(i, i + pageSize).map((e) => ({
          ...baselineEntry(e),
          selected: !selectedRefs || selectedRefs.has(e.sourceRef),
        })),
      });
    }
    await persist({
      id,
      state: "active",
      sources: p.sources,
      accounts: p.accounts,
      baselineAt: p.baselineAt,
      baselineCount: p.baselineCount,
      baselineBatchId: p.baselineBatchId,
      located: 0,
      events: 0,
      issues: [],
    });
    schedule();
    return status();
  }
  function baseline() {
    const map = new Map();
    for (let i = 0; i < row.baselineCount; i += pageSize) {
      const page = db.get(baselineKey(row.id, i / pageSize));
      check(page?.entries.length === Math.min(pageSize, row.baselineCount - i));
      for (const e of page.entries) map.set(e.sourceRef, e);
    }
    check(map.size === row.baselineCount);
    return map;
  }
  function active(token) {
    return (
      !closed &&
      epoch === token &&
      !fault &&
      row.state === "active" &&
      !db.error
    );
  }
  function guard(token, signal, entry) {
    signal.throwIfAborted();
    check(active(token));
    if (entry && row.baselineBatchId) {
      const b = ctx.transcriptScanner.status(row.baselineBatchId);
      check(!["paused", "cancelled", "revoked"].includes(b.state));
    }
    if (entry)
      check(
        !ctx.isInternalSession?.(entry.source, entry.id) &&
          !isWithdrawn(ctx, entry),
      );
  }

  // A plain readRange(cursor) is insufficient for an existing conversation:
  // the adapter may ignore the cursor or fall back to a full scan. A custom
  // adapter must attest the exact previous boundary and expose readIncrement.
  // The native Codex cursor is usable only after a NEW conversation has
  // itself been located by this grant, never for a pre-enrollment session.
  function reader(entry, previous, boundary, createdAt, base) {
    const adapter = adapters[entry.source];
    if (!previous) {
      if (
        boundary?.copied ||
        !validTime(createdAt) ||
        createdAt <= row.baselineAt ||
        createdAt > entry.at ||
        !validTime(entry.at)
      )
        return;
      return {
        read: (options) => adapter.readRange(entry, options),
        start: 0,
        createdAt,
      };
    }
    if (
      previous.selected === false ||
      previous.end >= entry.end ||
      previous.sourceRev === entry.sourceRev ||
      (base && previous === base && !row.baselineBatchId)
    )
      return;
    if (
      boundary?.previousRev === previous.sourceRev &&
      boundary.start === previous.end &&
      typeof adapter.readIncrement === "function" &&
      !boundary.copied
    ) {
      return {
        start: previous.end,
        read: (options) =>
          adapter.readIncrement(entry, {
            ...options,
            start: previous.end,
            previousRev: previous.sourceRev,
            baselineAt: row.baselineAt,
          }),
      };
    }
    if (
      !ctx.historyAdapters &&
      !base &&
      entry.source === "Codex" &&
      !entry.compressed &&
      previous.proof?.end === previous.end &&
      previous.resume?.offset === previous.end &&
      previous.createdAt === createdAt &&
      createdAt > row.baselineAt
    ) {
      return {
        start: previous.end,
        createdAt,
        read: (options) =>
          adapter.readRange(entry, {
            ...options,
            cursor: options.cursor ?? previous.resume,
            proof: previous.proof,
          }),
      };
    }
  }

  async function locate(e, from, prev, token, cutoff, signal) {
    const seen = new Set();
    const key = pointKey(row.id, e.sourceRef);
    let cursor,
      count = 0,
      page = 0,
      last;
    do {
      guard(token, signal, e);
      const data = await from.read({ cursor, signal, cutoff, scanJsonl });
      guard(token, signal, e);
      check(
        Array.isArray(data.rows) &&
          !data.gaps?.length &&
          (data.accountRef == null || data.accountRef === e.accountRef) &&
          (data.sourceRev == null || data.sourceRev === e.sourceRev),
      );
      const locators = [];
      for (const r of data.rows) {
        const start = r.start ?? r.index,
          end = r.end ?? start + 1;
        check(
          Number.isSafeInteger(start) &&
            Number.isSafeInteger(end) &&
            start >= from.start &&
            end > start &&
            (e.compressed || end <= e.end) &&
            typeof r.text === "string" &&
            r.text.isWellFormed(),
        );
        if (
          r.internal ||
          r.origin === "patrick_internal" ||
          r.source === "patrick_internal"
        )
          continue;
        if (r.at != null) {
          const at = typeof r.at === "string" ? Date.parse(r.at) : r.at;
          check(validTime(at) && at > row.baselineAt && at < cutoff);
        }
        const eventId = digest([
          e.sourceRef,
          r.itemId ?? [r.turnId, r.actor, start],
        ]);
        if (seen.has(eventId)) continue;
        seen.add(eventId);
        locators.push({ eventId, start, end, digest: hash(r.text) });
      }
      // Write opaque references first. No raw account names, model data,
      // private text or adapter cursor can enter the journal through a row.
      const id = evidenceKey(
        row.id,
        digest([e.sourceRef, e.sourceRev, from.start, page]),
      );
      const stored = db.get(id);
      if (stored) check(same(stored.locators, locators));
      else
        await put(id, {
          sourceRef: e.sourceRef,
          sourceRev: e.sourceRev,
          locators,
        });
      guard(token, signal, e);
      count += locators.length;
      page++;
      const next = data.next;
      if (next != null) {
        const fingerprint = digest(next);
        check(page < 10000 && !seen.has(fingerprint));
        seen.add(fingerprint);
      }
      last = data;
      cursor = next;
    } while (cursor != null);
    guard(token, signal, e);
    const point = {
      ...baselineEntry(e),
      start: from.start,
      pages: page,
      createdAt: from.createdAt,
      located: (prev?.located ?? 0) + 1,
      events: (prev?.events ?? 0) + count,
    };
    if (
      !ctx.historyAdapters &&
      e.source === "Codex" &&
      !e.compressed &&
      last.resume?.offset === e.end &&
      last.proof?.end === e.end &&
      last.resume.identified === true
    ) {
      // T6 scanJsonl's native resume state contains offsets, bounded native
      // IDs and hashes only. Never persist a cursor from an injected adapter.
      point.resume = last.resume;
      point.proof = last.proof;
    }
    await put(key, point);
  }

  async function poll(token, signal) {
    const cutoff = now();
    const issues = issueCollector();
    let pause = false;
    guard(token, signal);
    if (cutoff < (row.lastCheckedAt ?? row.baselineAt)) {
      issues.add(row.sources[0], "CLOCK");
      pause = true;
    }
    if (row.baselineBatchId && !pause) {
      try {
        const bound = await pinned(row.baselineBatchId, row.sources);
        check(same(keys(row.accounts), bound.keys));
      } catch {
        issues.add(row.sources[0], "REVOKED");
        pause = true;
      }
    }
    const frozen = baseline();
    const work = [];
    for (const source of row.sources) {
      if (pause) break;
      const metadata = await catalog(ctx, adapters, [source], cutoff, signal);
      guard(token, signal);
      const allowed = keys(row.accounts.filter((a) => a.source === source));
      if (metadata.gaps.length) {
        issues.add(source, "METADATA", metadata.gaps.length);
        continue;
      }
      if (!same(keys(metadata.accounts), allowed)) {
        issues.add(source, "ACCOUNT");
        pause = true;
        break;
      }
      const changes = metadata.entries.filter((e) => {
        const p =
          db.get(pointKey(row.id, e.sourceRef)) ?? frozen.get(e.sourceRef);
        return (
          p?.selected !== false &&
          (!p || p.end !== e.end || p.sourceRev !== e.sourceRev)
        );
      });
      const dates = ctx.historyAdapters
        ? null
        : await nativeDates(ctx, source, changes).catch(() => new Map());
      for (const e of changes) {
        const base = frozen.get(e.sourceRef);
        const prev = db.get(pointKey(row.id, e.sourceRef)) ?? base;
        const boundary = metadata.boundaries.get(identity(e));
        if (isWithdrawn(ctx, e)) {
          issues.add(source, "REVOKED");
          continue;
        }
        const at = dates ? dates.get(identity(e)) : boundary?.createdAt;
        const from = reader(e, prev, boundary, at, base);
        if (!from)
          issues.add(
            source,
            prev && e.end <= prev.end ? "REVISION" : "BOUNDARY",
          );
        else work.push({ e, from, prev });
      }
    }
    if (!pause)
      for (const { e, from, prev } of work) {
        guard(token, signal);
        try {
          await locate(e, from, prev, token, cutoff, signal);
        } catch (err) {
          guard(token, signal);
          if (err.code === "ACCOUNT_CHANGED") {
            issues.add(e.source, "ACCOUNT");
            pause = true;
            break;
          }
          if (err.code === "ENOSPC" || err.code === "CAPACITY_FULL") throw err;
          issues.add(e.source, err.code === "CHANGED" ? "REVISION" : "GAP");
        }
      }
    guard(token, signal);
    const points = db.all("followPoint:" + row.id + ":");
    await persist({
      ...row,
      state: pause ? "paused" : "active",
      lastCheckedAt: cutoff,
      issues: issues.rows(),
      located: points.reduce((n, p) => n + p.located, 0),
      events: points.reduce((n, p) => n + p.events, 0),
    });
  }
  function schedule() {
    clearTimeout(timer);
    if (closed || fault || row.state !== "active" || db.error) return;
    timer = setTimeout(() => void start(), interval);
    timer.unref();
  }
  function start() {
    if (running) return running.done;
    if (!active(epoch)) return Promise.resolve(status());
    clearTimeout(timer);
    const controller = new AbortController(),
      token = epoch;
    const done = Promise.resolve()
      .then(() => poll(token, controller.signal))
      .catch(() => {
        if (active(token)) fault = messages.STORAGE;
      })
      .finally(() => {
        if (running?.controller === controller) {
          running = null;
          notify();
          schedule();
        }
      })
      .then(status);
    running = { controller, done };
    notify();
    return done;
  }
  function interrupt() {
    epoch++;
    clearTimeout(timer);
    running?.controller.abort();
  }
  async function control(d) {
    check(!closed && !db.error, "资料库当前只读");
    if (d.action === "preview") return preview(d);
    if (d.action === "enroll") return enroll(d);
    check(
      ["pause", "resume", "stop"].includes(d.action) &&
        ["active", "paused"].includes(row.state),
      "请先明确开启持续读取",
    );
    if (d.action === "resume")
      check(row.state === "paused" || fault, "当前没有暂停的任务");
    interrupt();
    running = null;
    if (d.action === "stop") {
      draft = null;
      await persist((last) => ({
        state: "stopped",
        sources: [],
        accounts: [],
        located: last.located,
        events: last.events,
        lastCheckedAt: last.lastCheckedAt,
        issues: [],
      }));
    } else if (d.action === "pause") {
      await persist((last) => ({ ...last, state: "paused" }));
    } else {
      await persist((last) => ({ ...last, state: "active" }));
    }
    fault = "";
    if (d.action === "resume") void start();
    return status();
  }
  async function historyFollow(d = {}) {
    check(
      d &&
        typeof d === "object" &&
        !d.processorPlan &&
        !d.allowOnline &&
        !d.online,
      "持续读取仅支持本机定位，不会沿用在线处理权限",
    );
    if (d.action === "status") return status();
    if (d.action === "check") {
      await tail;
      check(active(epoch), "持续读取未开启或已暂停");
      return start();
    }
    if (d.action === "stop" || d.action === "pause") interrupt();
    return serialize(() => control(d));
  }
  async function close() {
    closed = true;
    draft = null;
    interrupt();
    await tail;
    await writes;
  }
  ctx.api.historyFollow = historyFollow;
  ctx.views.push(() => ({ historyFollow: status() }));
  ctx.dispose.push(close);
  ctx.historyFollow = {
    status,
    check: () => historyFollow({ action: "check" }),
    close,
  };
  schedule();
  return ctx.historyFollow;
}
