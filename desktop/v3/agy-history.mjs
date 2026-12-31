// Only the local, opt-in v3 search index. Never open a trajectory or load a session.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { nativeDirectory } from "./history-source.mjs";
import { analysisPrompt, transcriptOrigin } from "./transcript.mjs";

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
  UNDATED: "部分会话尚无可核实的时间，索引更新后请重新授权",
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
const validRef = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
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
const owned = (s) =>
  process.getuid != null &&
  s.uid === BigInt(process.getuid()) &&
  !(s.mode & 0o022n);
const regular = (s) => s.isFile() && s.nlink === 1n && owned(s);
const stampOf = (file, s) =>
  hash([file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("|"));
// The library identity survives an in-place indexing pass. An ordinary page
// still requires the exact authorized generation, even after a restart.
async function generation(home, name) {
  verify(sources.includes(name) && isAbsolute(home), "SOURCE");
  const file = pathOf(home, name);
  for (const dir of [
    home,
    join(home, ".gemini"),
    join(home, ".gemini", name),
  ]) {
    const s = await stat(dir);
    if (!s) return null;
    verify(s.isDirectory() && owned(s), "UNSAFE");
  }
  const s = await stat(file);
  if (!s) return null;
  verify(regular(s) && s.size > 0n && s.size <= 256n * 1024n * 1024n, "UNSAFE");
  const sides = [];
  let shared = false;
  for (const suffix of ["-wal", "-journal", "-shm"]) {
    const side = await stat(file + suffix);
    if (!side) continue;
    verify(regular(side), "UNSAFE");
    // The first WAL index region can outlive a TRUNCATE checkpoint. It
    // contains no database pages. Never ignore a non-empty WAL or journal.
    if (suffix === "-shm" && side.size === 32768n) shared = true;
    else verify(!side.size, "JOURNAL");
    sides.push(stampOf(suffix, side));
  }
  return {
    stamp: stampOf(file, s),
    sourceRef: hash([name, s.dev, s.ino, s.birthtimeNs].join("|")),
    size: Number(s.size),
    shared,
    // Check sidecars across the read. Idle readers opening and closing
    // between pages do not rotate a grant for the unchanged main file.
    guard: sides.join("|"),
  };
}
export async function agyGrants(home = homedir()) {
  const grants = [];
  for (const name of sources) {
    const info = await generation(home, name).catch((e) => ({
      stamp: "unavailable",
      error: reason(e),
    }));
    if (info) {
      const { stamp, sourceRef, error } = info;
      grants.push(error ? { name, stamp, error } : { name, stamp, sourceRef });
    }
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
function schema(db, metadataOnly = false, range = false) {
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
  if (!range)
    verify(
      db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok",
      "MALFORMED",
    );
  const cols = new Set(
    db
      .prepare("PRAGMA table_info(conversation_summaries)")
      .all()
      .map((r) => r.name.toLowerCase()),
  );
  const parents = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='conversation_parents' COLLATE NOCASE",
    )
    .get();
  verify(!parents || /^\s*create table /i.test(parents.sql), "SCHEMA");
  const linked = parents
    ? "EXISTS (SELECT 1 FROM conversation_parents p WHERE p.conversation_id=s.conversation_id)"
    : "0";
  const flag = (col) =>
    cols.has(col) ? `coalesce(s.${col},0) NOT IN (0,'')` : "0";
  const owner = [
    "user_id",
    "account_id",
    "owner_id",
    "owner_email",
    "user_email",
    "author_id",
    "author_email",
    "is_shared",
    "is_imported",
    "is_foreign",
    "is_copied",
    "is_internal",
    "is_automation",
  ]
    .map(flag)
    .join(" OR ");
  const optional = (col) => (cols.has(col) ? `s.${col}` : "NULL");
  const patrick = ["originator", "agent_name", "client_name"]
    .filter((col) => cols.has(col))
    .map((col) => `instr(lower(coalesce(s.${col},'')), 'patrick')>0`);
  const folder = (col) =>
    !metadataOnly && cols.has(col)
      ? `CASE WHEN s.${col} IS NULL THEN NULL WHEN typeof(s.${col})='text' AND length(cast(s.${col} AS blob))<=8192 AND instr(cast(s.${col} AS blob),x'00')=0 THEN s.${col} ELSE 0 END`
      : "NULL";
  return `s.source, s.step_count summarySteps,s.last_modified_time at,
    ${optional("last_user_input_time")} userTime,
    ${optional("last_user_input_step_index")} userStep,
    ${folder("workspace_uris")} workspaceUris, ${folder("cwd")} cwd,
    ${folder("workspace_path")} workspacePath,
    (s.nesting_depth<>0 OR s.parent_conversation_id<>'' OR ${linked} OR ${flag("non_top_level")} OR ${flag("spawner_conversation_id")}) child,
    (s.killed<>0 OR s.not_fully_idle<>0 OR s.status<>'CASCADE_RUN_STATUS_IDLE' OR ${flag("has_waiting_steps")}) busy,
    (${[owner, ...patrick].join(" OR ")}) foreignOwner`;
}

function summaries(db, { archive, after, lookup, metadataOnly, range }) {
  // Only chunk -1 carries the archive flag. Multiple metadata rows are
  // ambiguous even when one happens to match the requested partition.
  // Count unassigned summaries once at source level on the active pass.
  const columns = schema(db, metadataOnly, range);
  return db
    .prepare(
      `WITH meta AS (
      SELECT conversation_id, min(rowid) pos, count(*) count,
        min(archived) archived, min(step_count) steps,cast(min(last_modified_time) AS TEXT) changed,
        cast(min(last_step_created_at) AS TEXT) lastStepTime
      FROM conversations_fts WHERE chunk_index=-1 AND (? IS NULL OR conversation_id=?)
      GROUP BY conversation_id
    ), list AS (
      SELECT coalesce(m.pos,-s.rowid) pos, coalesce(m.conversation_id,s.conversation_id) id,
        s.conversation_id summary, m.steps,m.changed,m.lastStepTime,
        CASE WHEN m.count=1 AND m.archived IN (0,1) THEN m.archived END part,
        ${columns}
      FROM meta m FULL OUTER JOIN conversation_summaries s USING(conversation_id)
    )
    SELECT * FROM list WHERE (? IS NULL OR id=?) AND (? IS NULL OR pos>?)
      AND (part=? OR (part IS NULL AND ?=0) OR ? IS NOT NULL)
      ORDER BY pos LIMIT ?`,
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
      range && metadataOnly ? 100001 : 13,
    );
}

function chunkQuery(db) {
  return db.prepare(`SELECT chunk_index idx,chunk_first_step firstStep,chunk_last_step lastStep,
    length(cast(user_body AS blob)) bytes,
    CASE WHEN length(user_step_byte_offsets)<=65536 THEN user_step_byte_offsets END positions,
    CASE WHEN length(cast(user_body AS blob))<=1048576 THEN cast(user_body AS blob) END body
    FROM conversations_fts WHERE conversation_id=? AND chunk_index>=0 ORDER BY chunk_index LIMIT 129`);
}

// Only native summary metadata can suggest a project. FTS workspace and
// project are search labels. Never probe paths or guess among multiple roots.
const internalFolder = (cwd) =>
  !!cwd && /\/\.patrick-agy-[\w-]+\/work$/i.test(cwd);
function projectFolder(r) {
  try {
    if ([r.cwd, r.workspacePath, r.workspaceUris].includes(0)) return;
    const paths = [r.cwd, r.workspacePath].filter(Boolean);
    if (r.workspaceUris) {
      const list = JSON.parse(r.workspaceUris);
      if (!Array.isArray(list) || list.length !== 1) return;
      paths.push(list[0]);
    }
    let folder;
    for (let path of paths) {
      if (typeof path !== "string") return;
      if (path.startsWith("file:///")) {
        const decoded = fileURLToPath(path);
        if (/[?#]/.test(path) || decoded !== decodeURIComponent(path.slice(7)))
          return;
        path = decoded;
      }
      path = nativeDirectory(path);
      if (!path) return;
      if (folder && folder !== path) return;
      folder = path;
    }
    return folder;
  } catch {
    return undefined;
  }
}

// The v3 summaries use zoned SQL timestamps, the FTS metadata uses Unix
// nanoseconds. Preserve sub-millisecond ordering until all checks pass.
function timeNs(value) {
  const match =
    /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/i.exec(
      value,
    );
  if (!match) return;
  const [, date, time, fraction = "", zone] = match;
  const ms = Date.parse(date + "T" + time + zone);
  if (
    !Number.isSafeInteger(ms) ||
    ms <= 0 ||
    time >= "24" ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return;
  return BigInt(ms) * 1000000n + BigInt(fraction.padEnd(9, "0"));
}

function indexedTime(r, summary) {
  const indexed = /^\d{19}$/.test(r.changed) && BigInt(r.changed);
  const last = /^\d{19}$/.test(r.lastStepTime) && BigInt(r.lastStepTime);
  const user = timeNs(r.userTime);
  verify(
    Number.isSafeInteger(r.steps) &&
      r.steps > 0 &&
      Number.isSafeInteger(r.summarySteps) &&
      r.steps <= r.summarySteps &&
      indexed &&
      indexed <= summary &&
      (!r.userTime || user) &&
      (!user || user <= indexed) &&
      (r.lastStepTime == null ||
        r.lastStepTime === "0" ||
        (last && last <= indexed && (!user || user <= last))) &&
      (r.userStep == null ||
        (Number.isSafeInteger(r.userStep) &&
          r.userStep >= -1 &&
          r.userStep < r.steps)),
    "INDEX_LAG",
  );
  // A later idle summary can include a metadata update or trailing steps.
  // Require independent clocks bracketing the last user input before the
  // checkpoint. A newer index, a missing clock or a later input is unsafe.
  if (r.steps !== r.summarySteps || indexed !== summary)
    verify(indexed < summary && last && user, "INDEX_LAG");
  // This is the index revision time, never a synthesized per-turn timestamp.
  return Number(indexed / 1000000n);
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
  if (r.userStep != null && r.userStep >= 0)
    verify(turns.at(-1)?.turnId === String(r.userStep), "INDEX_LAG");
  if (!count || end !== r.steps - 1 || r.steps < r.summarySteps)
    problem ??= "INDEX_LAG";
  return { turns, problem };
}

// A row recheck can only revisit its own snapshot. Only a recorded gap
// carries a repair cursor, including every already covered user step.
function locatorBinding(binding, stamp, locator) {
  if (locator.retry !== true && locator.snapshotRef === stamp) return binding;
  return hash(
    JSON.stringify([
      binding,
      locator.sourceRef,
      locator.threadId,
      locator.summaryRef,
      locator.snapshotRef,
      locator.retry === true ? locator.covered : null,
    ]),
  );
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
    const cwd = projectFolder(r);
    const identity = [r.id, r.at, r.summarySteps];
    const ref = hash(
      JSON.stringify([...identity, r.userTime, r.userStep, cwd]),
    );
    const covered = new Map(data.covered ?? []);
    const locator = {
      name,
      threadId: r.id,
      sourceRef,
      summaryRef: ref,
      snapshotRef,
    };
    locator.binding = locatorBinding(binding, data.stamp, locator);
    const gap = (code) => {
      const retry = {
        ...locator,
        summaryRef: summaryRef ?? ref,
        covered: [...covered],
        retry: true,
      };
      retry.binding = locatorBinding(binding, data.stamp, retry);
      gaps.push({
        code,
        threadId: validId(r.id) ? r.id : undefined,
        reason: reasons[code],
        partition: r.part == null ? null : r.part ? "archive" : "active",
        locator: validId(r.id) && code !== "UNDATED" ? retry : undefined,
      });
    };
    try {
      verify(validId(r.id));
      verify(r.summary === r.id, "SUMMARY");
      if (internalFolder(cwd)) {
        skip("internal");
        continue;
      }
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
      // Preview 10 pinned fewer fields. Its evidence can only be checked
      // against the identical snapshot, never repaired across revisions.
      if (summaryRef && ref !== summaryRef)
        verify(
          !data.retry && hash(JSON.stringify(identity)) === summaryRef,
          "CHANGED",
        );
      // CLI placeholders have no usable revision or cutoff. Even when an
      // FTS row remains, a repair cannot be pinned to a dated summary.
      if (r.summarySteps === 0 && /^0001-01-01[T ]00:00:00/.test(r.at)) {
        gap("UNDATED");
        continue;
      }
      const summary = timeNs(r.at);
      verify(summary);
      if (summary >= BigInt(cutoff) * 1000000n) {
        skip("cutoff");
        continue;
      }
      verify(r.part != null, "METADATA");
      verify(r.part === +archive, "MOVED");
      const at = indexedTime(r, summary);
      const { turns, problem } = messages(chunks, r);
      if (turns.some((turn) => analysisPrompt(turn.text))) {
        skip("internal");
        continue;
      }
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
          localOwnerEligible: true,
          ...(cwd && { cwd }),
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

// Never pass a personal path to SQLite. Even a read-only WAL connection
// can create sidecars. Bound the copy to the checked inode and size.
async function snapshot(file, current) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const check = async () => {
    const s = await handle.stat({ bigint: true });
    verify(regular(s) && stampOf(file, s) === current.stamp, "CHANGED");
  };
  try {
    await check();
    const bytes = Buffer.allocUnsafe(current.size);
    for (let offset = 0; offset < bytes.length; ) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      verify(bytesRead, "CHANGED");
      offset += bytesRead;
    }
    await check();
    verify(
      bytes.length >= 100 &&
        bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")) &&
        [1, 2].includes(bytes[18]) &&
        bytes[18] === bytes[19],
      "SCHEMA",
    );
    verify(!current.shared || bytes[18] === 2, "JOURNAL");
    // sqlite3_deserialize cannot open WAL mode in memory. Only the
    // detached, checkpointed image uses the rollback read/write versions.
    bytes[18] = bytes[19] = 1;
    return bytes;
  } finally {
    await handle.close();
  }
}

async function read(data) {
  const { home, name, stamp, sourceRef, retry, summaryRef } = data;
  const current = await generation(home, name);
  verify(current && current.sourceRef === sourceRef, "SOURCE");
  const repair =
    summaryRef && data.lookup && retry === true && Array.isArray(data.covered);
  const expected = data.lookup && !data.range ? data.snapshotRef : stamp;
  verify(current.stamp === expected || repair, "CHANGED");
  const stable = async () => {
    const now = await generation(home, name);
    verify(
      now?.stamp === current.stamp &&
        now.sourceRef === sourceRef &&
        now.guard === current.guard,
      "CHANGED",
    );
  };
  if (data.range) {
    // The statistics grant cannot be used to copy the database or run a
    // whole-file quick_check. Project metadata only. immutable also prevents
    // SQLite from creating sidecars; generation rejects uncheckpointed WALs.
    const url = pathToFileURL(pathOf(home, name));
    url.search = "?mode=ro&immutable=1";
    const index = new DatabaseSync(url.href, {
      readOnly: true,
      allowExtension: false,
    });
    let result;
    try {
      index.exec(
        "PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;BEGIN",
      );
      result = rangeScan(index, data);
    } finally {
      index.close();
    }
    await stable();
    return result;
  }
  const bytes = await snapshot(pathOf(home, name), current);
  await stable();
  const db = new DatabaseSync(":memory:", {
    readOnly: true,
    allowExtension: false,
  });
  let result;
  try {
    verify(typeof db.deserialize === "function", "SCHEMA");
    db.deserialize(bytes);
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
  await stable();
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
  const bind = () =>
    hash(
      JSON.stringify([
        "Antigravity",
        account,
        partition,
        cutoff,
        job.id,
        batch,
        job.indexes,
        ...(job.localOwner === true ? [true] : []),
      ]),
    );
  const binding = bind();
  const target = locator ?? job.cursor;
  const expectedBinding = locator
    ? locatorBinding(binding, grant?.stamp, locator)
    : binding;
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
    job.indexes?.[index] === grant &&
    bind() === binding;
  if (
    !authorized() ||
    !["active", "archive"].includes(partition) ||
    !Number.isSafeInteger(cutoff) ||
    cutoff <= 0 ||
    (account != null && account !== "local" && account !== grant?.sourceRef) ||
    (grant &&
      grant.stamp !== "unavailable" &&
      (!validRef(grant.stamp) || !validRef(grant.sourceRef))) ||
    (locator &&
      (!validId(locator.threadId) ||
        locator.sourceRef !== grant?.sourceRef ||
        (locator.retry != null &&
          (locator.retry !== true || !Array.isArray(locator.covered))) ||
        !validRef(locator.summaryRef) ||
        !validRef(locator.snapshotRef))) ||
    (target && target.binding !== expectedBinding) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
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
  for (const row of result.rows) {
    if (row.cwd) Object.defineProperty(row, "cwd", { enumerable: false });
  }
  return { ...result, partition, next, totalKnown: false };
}

// V3.2 keeps the catalog separate from the older user-only study reader.
// The only handle shared between the two queries is the native ID, pinned
// to the checked library, index generation, partition and step boundary.
function rangeMetadata(r, data) {
  verify(validId(r.id));
  verify(r.summary === r.id, "SUMMARY");
  if (r.source !== "" || r.foreignOwner || r.child || r.busy) return;
  verify(r.child === 0 && r.busy === 0);
  verify(r.part != null, "METADATA");
  verify(r.part === +data.archive, "MOVED");
  const summary = timeNs(r.at);
  verify(summary, "UNDATED");
  if (summary >= BigInt(data.cutoff) * 1000000n) return;
  indexedTime(r, summary);
  verify(r.steps === r.summarySteps, "INDEX_LAG");
  // Neither the summary mtime nor the database mtime is activity.
  const last =
    r.lastStepTime && r.lastStepTime !== "0"
      ? BigInt(r.lastStepTime)
      : timeNs(r.userTime);
  return {
    id: r.id,
    accountRef: data.sourceRef,
    archived: !!r.part,
    at: last ? Number(last / 1000000n) : null,
    sourceRev: hash(JSON.stringify([data.stamp, r.id, r.steps, r.changed])),
    end: r.steps,
    index: data.name,
    stamp: data.stamp,
  };
}

// If only assistant chunks follow a page boundary, the attested final user
// input is on this page. Verify continuous coverage and absence of any later
// user bytes without loading assistant content into the current page.
function emptyUserTail(db, r, step, chunk) {
  const tail = db.prepare(`SELECT chunk_index idx,chunk_first_step firstStep,
    chunk_last_step lastStep,length(cast(user_body AS blob)) bytes,
    length(user_step_byte_offsets) positions FROM conversations_fts
    WHERE conversation_id=? AND chunk_index>=? ORDER BY chunk_index LIMIT 4096`);
  for (const row of tail.iterate(r.id, chunk)) {
    if (
      row.idx !== chunk++ ||
      row.firstStep !== step ||
      !Number.isSafeInteger(row.lastStep) ||
      row.lastStep < step ||
      row.bytes ||
      row.positions
    )
      return false;
    step = row.lastStep + 1;
  }
  return step === r.steps;
}

function rangeTurns(db, r, start, firstChunk) {
  const rows = [],
    gaps = [];
  let last = -1,
    n = 0,
    bytes = 0,
    lastUser = -1,
    next = null;
  const columns = (who) => `
    length(cast(${who}_body AS blob)) ${who}Bytes,
    CASE WHEN length(${who}_step_byte_offsets)<=65536 THEN ${who}_step_byte_offsets END ${who}Offsets,
    CASE WHEN length(cast(${who}_body AS blob))<=1048576 THEN cast(${who}_body AS blob) END ${who}Body`;
  const query = db.prepare(`SELECT chunk_index idx,chunk_first_step firstStep,
    chunk_last_step lastStep,${columns("user")},${columns("agent")}
    FROM conversations_fts WHERE conversation_id=? AND chunk_index>=0
    AND chunk_last_step>=? ORDER BY chunk_index LIMIT 129`);
  for (const chunk of query.iterate(r.id, start)) {
    if (++n > 128 || bytes >= 2 * 1024 * 1024) {
      next = { step: last + 1, chunk: firstChunk + n - 1 };
      break;
    }
    const { firstStep, lastStep } = chunk;
    verify(
      Number.isSafeInteger(firstStep) &&
        Number.isSafeInteger(lastStep) &&
        firstStep === (last < 0 ? start : last + 1) &&
        lastStep >= firstStep &&
        lastStep < r.steps &&
        chunk.idx === firstChunk + n - 1,
      "INDEX_LAG",
    );
    last = lastStep;
    for (const who of ["user", "agent"]) {
      const size = chunk[who + "Bytes"],
        positions = chunk[who + "Offsets"];
      if (!size && !positions) continue;
      try {
        verify(size <= 1048576, "LIMIT");
        const turns = sliceTurns({
          firstStep,
          lastStep,
          body: chunk[who + "Body"],
          positions,
        });
        for (const turn of turns) {
          if (who === "user" && analysisPrompt(turn.text))
            return { rows: [], gaps: [], next: null, internal: true };
          if (who === "user") lastUser = Number(turn.turnId);
          rows.push({
            ...turn,
            actor: who === "user" ? "user" : "assistant",
            itemId: who + ":" + turn.turnId,
            index: Number(turn.turnId),
          });
        }
        bytes += size;
      } catch (e) {
        // A body with no native positions cannot be attributed or paired.
        gaps.push({
          code: reason(e),
          start: firstStep,
          end: lastStep + 1,
          actor: who,
        });
      }
    }
  }
  rows.sort((a, b) => a.index - b.index);
  if (rows.some((row, i) => i && row.index === rows[i - 1].index))
    return failure("MALFORMED");
  if (
    (!next && last !== r.steps - 1) ||
    // Older indexes use -1 for "no last user pointer".
    (r.userStep != null &&
      r.userStep >= 0 &&
      r.userStep <= last &&
      (r.userStep >= start || lastUser >= start) &&
      lastUser !== r.userStep)
  ) {
    gaps.push({ code: "INDEX_LAG", start, end: r.steps });
  } else if (
    lastUser >= start &&
    r.userStep === lastUser &&
    !gaps.some((g) => g.actor === "user")
  ) {
    // Only the final user turn has a native author/time attestation.
    // Check the complete tail before trusting it, never backdate earlier inputs.
    const stamp = timeNs(r.userTime);
    const row = rows.find((x) => x.index === lastUser);
    if (next && !emptyUserTail(db, r, next.step, next.chunk)) {
      gaps.push({ code: "INDEX_LAG", start, end: r.steps });
    } else if (stamp && row) {
      row.at = Number(stamp / 1000000n);
      row.ownerVerified = transcriptOrigin(row, "user") === "unverified";
    }
  }
  return { rows, gaps, next };
}

function rangeScan(db, data) {
  const rows = [],
    gaps = [];
  for (const archive of data.lookup ? [data.archive] : [false, true]) {
    const page = summaries(db, {
      archive,
      after: null,
      lookup: data.lookup ?? null,
      metadataOnly: !data.lookup,
      range: true,
    });
    if (page.length > 100000) return failure("LIMIT");
    for (const r of page) {
      try {
        const entry = rangeMetadata(r, { ...data, archive });
        if (!entry) continue;
        if (!data.lookup) rows.push(entry);
        else {
          verify(
            entry.sourceRev === data.revision && entry.end === data.end,
            "CHANGED",
          );
          const cwd = projectFolder(r);
          if (internalFolder(cwd))
            return { rows: [], gaps: [], next: null, internal: true };
          const result = rangeTurns(db, r, data.step, data.chunk);
          if (cwd && !result.internal) result.cwd = cwd;
          return result;
        }
      } catch (e) {
        gaps.push({ code: reason(e), archived: archive });
      }
    }
  }
  if (data.lookup && !gaps.length) return failure("MOVED");
  return { rows, gaps };
}

export function agyHistorySource(home = homedir()) {
  return {
    async list({ cutoff, signal }) {
      const indexes = await agyGrants(home);
      const sessions = [],
        gaps = [];
      if (!indexes.length) gaps.push({ code: "MISSING" });
      for (const grant of indexes) {
        if (grant.error) {
          gaps.push({ code: grant.error });
          continue;
        }
        const result = await offThread(
          { ...grant, range: true, home, cutoff },
          signal,
        );
        signal?.throwIfAborted();
        sessions.push(...result.rows);
        gaps.push(...result.gaps);
      }
      const stamp = hash(JSON.stringify(indexes));
      return {
        sessions,
        gaps,
        stamp,
        unstable: stamp !== hash(JSON.stringify(await agyGrants(home))),
      };
    },
    async readRange(entry, { cutoff, signal, cursor }) {
      const step = cursor?.step ?? 0;
      verify(Number.isSafeInteger(step) && step >= 0 && step < entry.end);
      const result = await offThread(
        {
          name: entry.index,
          stamp: entry.stamp,
          sourceRef: entry.accountRef,
          range: true,
          home,
          cutoff,
          archive: entry.archived,
          lookup: entry.id,
          revision: entry.sourceRev,
          end: entry.end,
          step,
          chunk: cursor?.chunk ?? 0,
        },
        signal,
      );
      signal?.throwIfAborted();
      // Worker structured cloning requires an enumerable field in transit.
      // Hide it again before exposing the transient result to the scanner.
      if (result.cwd)
        Object.defineProperty(result, "cwd", { enumerable: false });
      return result;
    },
  };
}

const TEMP_PATH_RE = /^(?:\/private)?\/(?:tmp|var\/folders)\//i;

// V3.4 L0 discovery filter: drop /tmp automation & subagent logs, tag UNDATED
// with mtime fallback and INDEX_LAG explicitly.
export function normalizeAgyV34Sessions(rawSessions = [], { tmpDir = "" } = {}) {
  const tmpNorm = tmpDir ? tmpDir.replace(/\/+$/, "").toLowerCase() : "";
  const out = [];
  for (const s of rawSessions) {
    if (!s || typeof s !== "object") continue;
    const cwd = String(s.cwd || "");
    const lowerCwd = cwd.toLowerCase();
    if (
      s.isSubagent === true ||
      s.parentSessionId ||
      /subagent|automation/i.test(String(s.originator || s.kind || "")) ||
      TEMP_PATH_RE.test(lowerCwd) ||
      (tmpNorm && lowerCwd.startsWith(tmpNorm))
    ) {
      continue;
    }
    let timeReliability = "exact";
    let sortTs = Number(s.updatedAt || s.at || 0);
    if (s.indexLag === true) {
      timeReliability = "index_lag";
    } else if (!Number.isFinite(sortTs) || sortTs <= 0) {
      const mtime = Number(s.mtimeMs || 0);
      sortTs = Number.isFinite(mtime) && mtime > 0 ? mtime : 0;
      timeReliability = sortTs > 0 ? "mtime_fallback" : "undated";
    }
    out.push({
      ...s,
      source: "agy",
      backendKind: "agy",
      timeReliability,
      sortTs,
      canonicalKey: s.canonicalKey || `agy:${s.id || s.sessionId || ""}`,
    });
  }
  return out.sort((a, b) => b.sortTs - a.sortTs);
}
