// Only the local, opt-in v3 search index. Never open a trajectory or load a session.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

const sources = ["antigravity-cli", "antigravity"];
const reasons = {
  MISSING: "未找到 Antigravity 本机索引，无法核实会话数量",
  SCHEMA: "当前 Antigravity 索引版本或结构不受支持",
  PERMISSION: "没有权限读取 Antigravity 本机索引",
  UNSAFE: "无法核实 Antigravity 索引文件的归属或类型",
  JOURNAL: "Antigravity 索引正在写入，等待同步后补读",
  CHANGED: "Antigravity 索引已更新，需要重新核对",
  SOURCE: "Antigravity 资料库或授权已更换，请重新授权",
  METADATA: "部分会话尚无可核实的归档标记，等待索引更新",
  SUMMARY: "部分索引没有对应的会话摘要",
  INDEX_LAG: "部分会话的索引尚未同步，等待补读",
  MALFORMED: "部分会话的索引格式或原文位置无法核实",
  MOVED: "会话已移动或暂时不可见",
  LIMIT: "部分会话超出单次读取上限",
  TIMEOUT: "读取 Antigravity 索引超时，请重试",
  READ: "暂时无法读取 Antigravity 本机索引，请重试",
};
const pathOf = (home, name) =>
  join(home, ".gemini", name, "conversation_summaries.db");
const hash = (s) => createHash("sha256").update(s).digest("hex");
const validId = (v) => typeof v === "string" && /^[\w-]{1,128}$/.test(v);
function verify(value, code = "MALFORMED") {
  if (!value) throw Object.assign(Error(reasons[code]), { code });
}
function reason(error) {
  if (Object.hasOwn(reasons, error?.code)) return error.code;
  if (["EPERM", "EACCES"].includes(error?.code)) return "PERMISSION";
  if ([5, 6].includes(error?.errcode)) return "JOURNAL";
  return "READ";
}
function failure(code) {
  return {
    rows: [],
    skipped: 0,
    gaps: [{ code, reason: reasons[code] }],
    partial: reasons[code],
  };
}
async function stat(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
// The library identity survives an in-place indexing pass. An ordinary page
// still requires the exact authorized generation, even after a restart.
async function generation(home, name) {
  verify(sources.includes(name), "SOURCE");
  const file = pathOf(home, name);
  for (const dir of [join(home, ".gemini"), join(home, ".gemini", name)]) {
    const s = await stat(dir);
    if (!s) return null;
    verify(s.isDirectory(), "UNSAFE");
  }
  const s = await stat(file);
  if (!s) return null;
  verify(
    s.isFile() &&
      s.nlink === 1n &&
      s.size > 0n &&
      s.size <= 256n * 1024n * 1024n &&
      (process.getuid == null || s.uid === BigInt(process.getuid())),
    "UNSAFE",
  );
  for (const suffix of ["-wal", "-journal", "-shm"]) {
    const side = await stat(file + suffix);
    verify(!side || (side.isFile() && !side.size), "JOURNAL");
  }
  return {
    stamp: hash([file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("|")),
    sourceRef: hash([name, s.dev, s.ino, s.birthtimeNs].join("|")),
  };
}
export async function agyGrants(home = homedir()) {
  const grants = [];
  for (const name of sources) {
    const info = await generation(home, name).catch((e) => ({
      stamp: "unavailable",
      error: reason(e),
    }));
    if (info) grants.push({ name, ...info });
  }
  return grants;
}
function sliceTurns(row) {
  verify(
    row.body instanceof Uint8Array && row.body.length > 0 && row.positions,
  );
  const utf = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const positions = JSON.parse(
    typeof row.positions === "string"
      ? row.positions
      : utf.decode(row.positions),
  );
  verify(
    Array.isArray(positions) &&
      positions.length &&
      positions[0][1] === 0 &&
      positions.length <= 1024,
  );
  let last = -1,
    offset = -1;
  return positions.map((pair, i) => {
    verify(Array.isArray(pair) && pair.length === 2);
    const [step, start] = pair,
      end = positions[i + 1]?.[1] ?? row.body.length;
    verify(
      Number.isSafeInteger(step) &&
        step > last &&
        step >= row.firstStep &&
        step <= row.lastStep &&
        Number.isSafeInteger(start) &&
        start > offset &&
        end > start &&
        end <= row.body.length,
    );
    last = step;
    offset = start;
    const text = utf.decode(row.body.subarray(start, end));
    return { turnId: String(step), itemId: "user:" + step, text };
  });
}
function schema(db) {
  for (const table of [
    "conversation_summaries",
    "search_schema_version",
    "conversations_fts",
  ]) {
    const sql = db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?")
      .get(table)?.sql;
    verify(
      table === "conversations_fts"
        ? /^\s*create virtual table conversations_fts using fts5\s*\(/i.test(
            sql,
          )
        : /^\s*create table /i.test(sql),
      "SCHEMA",
    );
  }
  const v = db
    .prepare("SELECT version FROM search_schema_version LIMIT 2")
    .all();
  verify(v.length === 1 && v[0].version === 3, "SCHEMA");
  const cols = new Set(
    db
      .prepare("PRAGMA table_info(conversation_summaries)")
      .all()
      .map((r) => r.name),
  );
  const flag = (col) =>
    cols.has(col) ? `coalesce(s.${col},0) NOT IN (0,'')` : "0";
  const owner = [
    "user_id",
    "account_id",
    "owner_id",
    "owner_email",
    "user_email",
  ]
    .map(flag)
    .join(" OR ");
  return `s.source, s.step_count summarySteps,s.last_modified_time at,
    (s.nesting_depth<>0 OR s.parent_conversation_id<>'' OR ${flag("non_top_level")} OR ${flag("spawner_conversation_id")}) child,
    (s.killed<>0 OR s.not_fully_idle<>0 OR s.status<>'CASCADE_RUN_STATUS_IDLE' OR ${flag("has_waiting_steps")}) busy,
    (${owner}) foreignOwner`;
}

function summaries(db, { archive, after, lookup }) {
  // Only chunk -1 carries the archive flag. Multiple metadata rows are
  // ambiguous even when one happens to match the requested partition.
  // Count unassigned summaries once at source level on the active pass.
  const columns = schema(db);
  return db
    .prepare(
      `WITH meta AS (
      SELECT conversation_id, min(rowid) pos, count(*) count,
        min(archived) archived, min(step_count) steps,cast(min(last_modified_time) AS TEXT) changed
      FROM conversations_fts WHERE chunk_index=-1 AND (? IS NULL OR conversation_id=?)
      GROUP BY conversation_id
    ), list AS (
      SELECT coalesce(m.pos,-s.rowid) pos, coalesce(m.conversation_id,s.conversation_id) id,
        s.conversation_id summary, m.steps,m.changed,
        CASE WHEN m.count=1 AND m.archived IN (0,1) THEN m.archived END part,
        ${columns}
      FROM meta m FULL OUTER JOIN conversation_summaries s USING(conversation_id)
    )
    SELECT * FROM list WHERE (? IS NULL OR id=?) AND (? IS NULL OR pos>?)
      AND (part=? OR (part IS NULL AND ?=0) OR ? IS NOT NULL)
      ORDER BY pos LIMIT 13`,
    )
    .all(
      lookup,
      lookup,
      lookup,
      lookup,
      after,
      after,
      +archive,
      +archive,
      lookup,
    );
}

function chunkQuery(db) {
  return db.prepare(`SELECT chunk_index idx,chunk_first_step firstStep,chunk_last_step lastStep,
    length(cast(user_body AS blob)) bytes,
    CASE WHEN length(user_step_byte_offsets)<=65536 THEN user_step_byte_offsets END positions,
    CASE WHEN length(cast(user_body AS blob))<=1048576 THEN cast(user_body AS blob) END body
    FROM conversations_fts WHERE conversation_id=? AND chunk_index>=0 ORDER BY chunk_index LIMIT 129`);
}

function messages(chunks, r) {
  const turns = [];
  let count = 0,
    end = -1,
    problem;
  for (const row of chunks.iterate(r.id)) {
    verify(++count <= 128, "LIMIT");
    verify(
      Number.isSafeInteger(row.idx) &&
        row.idx >= 0 &&
        Number.isSafeInteger(row.firstStep) &&
        Number.isSafeInteger(row.lastStep) &&
        row.firstStep > end &&
        row.lastStep >= row.firstStep &&
        row.lastStep < r.steps,
    );
    if (row.idx !== count - 1 || row.firstStep !== end + 1)
      problem = "INDEX_LAG";
    end = row.lastStep;
    if (!row.bytes && !row.positions) continue;
    try {
      verify(row.bytes <= 1048576, "LIMIT");
      // A broken UTF-8 boundary invalidates its whole chunk, not its siblings.
      turns.push(...sliceTurns(row));
      verify(turns.length <= 1000, "LIMIT");
    } catch (e) {
      if (e.code === "LIMIT") throw e;
      problem = "MALFORMED";
    }
  }
  if (!count || end !== r.steps - 1) problem = "INDEX_LAG";
  return { turns, problem };
}
function scan(db, data) {
  const {
    name,
    sourceRef,
    archive,
    cutoff,
    lookup,
    binding,
    summaryRef,
    snapshotRef,
  } = data;
  const batch = summaries(db, data),
    chunks = chunkQuery(db);
  const rows = [],
    gaps = [],
    excluded = {};
  let skipped = 0,
    duplicates = 0,
    pageBytes = 0;
  function skip(key) {
    skipped++;
    excluded[key] = (excluded[key] ?? 0) + 1;
  }
  if (lookup && !batch.length) return failure("MOVED");
  for (const r of batch.slice(0, 12)) {
    const ref = hash(JSON.stringify([r.id, r.at, r.summarySteps]));
    const covered = new Map(data.covered ?? []);
    const locator = {
      name,
      threadId: r.id,
      sourceRef,
      binding,
      summaryRef: ref,
      snapshotRef,
    };
    const gap = (code) =>
      gaps.push({
        code,
        threadId: validId(r.id) ? r.id : undefined,
        reason: reasons[code],
        partition: r.part == null ? null : r.part ? "archive" : "active",
        locator: validId(r.id)
          ? {
              ...locator,
              summaryRef: summaryRef ?? ref,
              covered: [...covered],
              retry: true,
            }
          : undefined,
      });
    try {
      verify(validId(r.id));
      verify(r.summary, "SUMMARY");
      if (r.source !== "" || r.foreignOwner) {
        skip("foreign");
        continue;
      }
      if (r.child) {
        skip("child");
        continue;
      }
      if (r.busy) {
        skip("unfinished");
        continue;
      }
      verify(r.child === 0 && r.busy === 0);
      const at = Date.parse(r.at);
      verify(
        /(?:Z|[+-]\d\d:\d\d)$/i.test(r.at) &&
          Number.isSafeInteger(at) &&
          at > 0,
      );
      verify(!summaryRef || ref === summaryRef, "CHANGED");
      if (at >= cutoff) {
        skip("cutoff");
        continue;
      }
      verify(r.part != null, "METADATA");
      verify(r.part === +archive, "MOVED");
      verify(
        Number.isSafeInteger(r.steps) &&
          r.steps > 0 &&
          r.steps === r.summarySteps,
        "INDEX_LAG",
      );
      verify(
        /^\d{19}$/.test(r.changed) && Number(r.changed.slice(0, 13)) === at,
        "INDEX_LAG",
      );
      const { turns, problem } = messages(chunks, r);
      if (covered.size) {
        const remaining = new Map(covered);
        for (const turn of turns)
          if (remaining.get(turn.turnId) === hash(turn.text))
            remaining.delete(turn.turnId);
        verify(!remaining.size, "CHANGED");
      }
      if (!turns.length && !problem) skip("noUserInput");
      for (const turn of turns) {
        if (covered.has(turn.turnId)) {
          duplicates++;
          continue;
        }
        const bytes = Buffer.byteLength(turn.text);
        if (bytes > 8192) {
          skip("oversize");
          continue;
        }
        verify(
          pageBytes + bytes <= 4 * 1024 * 1024 && rows.length < 1000,
          "LIMIT",
        );
        pageBytes += bytes;
        covered.set(turn.turnId, hash(turn.text));
        // v3 indexes distinguish user steps, not the author of a shared
        // machine's history. A host must verify ownership before auto-use.
        rows.push({
          ...turn,
          threadId: r.id,
          at,
          sourceRef,
          ownerVerified: false,
          locator,
        });
      }
      if (problem) gap(problem);
    } catch (e) {
      if (!Object.hasOwn(reasons, e.code)) throw e;
      gap(e.code);
    }
  }
  return {
    rows,
    gaps,
    skipped,
    excluded,
    duplicates,
    partial: gaps[0]?.reason,
    after: batch.length > 12 ? batch[11].pos : null,
  };
}

async function read(data) {
  const { home, name, stamp, sourceRef, retry, summaryRef } = data;
  const current = await generation(home, name);
  verify(current && (!sourceRef || current.sourceRef === sourceRef), "SOURCE");
  const repair =
    sourceRef &&
    summaryRef &&
    data.lookup &&
    (retry || data.snapshotRef === current.stamp);
  verify(current.stamp === stamp || repair, "CHANGED");
  const file = pathOf(home, name);
  // Normal SQLite read transaction for rollback mode. A cold WAL database
  // opened with mode=ro can create -shm/-wal files. Never do that in a
  // personal library. Only read it when detached and unchanged on both checks.
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let coldWal;
  try {
    const header = Buffer.alloc(20);
    verify((await handle.read(header, 0, 20, 0)).bytesRead === 20, "SCHEMA");
    coldWal = header[18] === 2 || header[19] === 2;
  } finally {
    await handle.close();
  }
  const uri =
    pathToFileURL(file).href + "?mode=ro" + (coldWal ? "&immutable=1" : "");
  const db = new DatabaseSync(uri, { readOnly: true, allowExtension: false });
  let result;
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;BEGIN",
    );
    result = scan(db, {
      ...data,
      sourceRef: current.sourceRef,
      snapshotRef: current.stamp,
    });
  } finally {
    db.close();
  }
  verify((await generation(home, name))?.stamp === current.stamp, "CHANGED");
  return { ...result, snapshotRef: current.stamp };
}

if (parentPort && workerData?.kind === "agy-index") {
  read(workerData).then(
    (r) => parentPort.postMessage(r),
    (e) => parentPort.postMessage(failure(reason(e))),
  );
}
function offThread(data, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./agy-history.mjs", import.meta.url), {
      workerData: { kind: "agy-index", ...data },
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    });
    const end = () => void worker.terminate();
    const timer = setTimeout(() => {
      resolve(failure("TIMEOUT"));
      end();
    }, 15000);
    signal?.addEventListener("abort", end, { once: true });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      reject(Error("Index reader stopped"));
    });
  });
}

export async function agyPage(job, signal, home = homedir(), locator) {
  signal?.throwIfAborted();
  const grants = job.indexes ?? [],
    { partition, cutoff, account, grantRev, batch, id } = job;
  const index = locator
    ? grants.findIndex((g) => g.name === locator.name)
    : (job.cursor?.index ?? 0);
  const grant = grants[index],
    after = locator ? null : (job.cursor?.after ?? null);
  // Pausing rotates grantRev. Resuming the same batch keeps its verified
  // position, but in-flight replies must match the captured revision.
  const binding = hash(
    JSON.stringify([
      "Antigravity",
      account,
      partition,
      cutoff,
      job.id,
      batch,
      grants,
    ]),
  );
  const denied = () => ({ ...failure("SOURCE"), partition, next: null });
  const authorized = () =>
    (!job.source || job.source === "Antigravity") &&
    job.status !== "revoked" &&
    job.status !== "cancelled" &&
    job.account === account &&
    job.cutoff === cutoff &&
    job.partition === partition &&
    job.grantRev === grantRev &&
    job.id === id &&
    job.batch === batch &&
    job.indexes?.[index] === grant;
  if (
    !authorized() ||
    !["active", "archive"].includes(partition) ||
    !Number.isSafeInteger(cutoff) ||
    cutoff <= 0 ||
    (account != null && account !== "local" && account !== grant?.sourceRef) ||
    (locator &&
      (!validId(locator.threadId) ||
        (locator.sourceRef &&
          grant?.sourceRef &&
          locator.sourceRef !== grant.sourceRef))) ||
    ((locator ?? job.cursor)?.binding &&
      (locator ?? job.cursor).binding !== binding) ||
    !Number.isSafeInteger(index) ||
    (after != null && !Number.isSafeInteger(after))
  )
    return denied();
  if (!grant) return { ...failure("MISSING"), partition, next: null };
  const result =
    grant.stamp === "unavailable"
      ? failure(grant.error ?? "READ")
      : await offThread(
          {
            name: grant.name,
            stamp: grant.stamp,
            sourceRef: grant.sourceRef,
            home,
            cutoff,
            archive: partition === "archive",
            after,
            binding,
            lookup: locator?.threadId ?? null,
            summaryRef: locator?.summaryRef,
            retry: locator?.retry,
            snapshotRef: locator?.snapshotRef,
            covered: locator?.retry ? locator.covered : undefined,
          },
          signal,
        ).catch((e) => failure(reason(e)));
  signal?.throwIfAborted();
  if (!authorized()) return denied();
  const next = locator
    ? null
    : result.after != null
      ? { index, after: result.after, binding }
      : index + 1 < grants.length
        ? { index: index + 1, binding }
        : null;
  return { ...result, partition, next, totalKnown: false };
}
