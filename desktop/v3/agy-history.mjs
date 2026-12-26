// Only the local, opt-in v3 search index. Never open a trajectory or load a session.
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

const sources = ["antigravity-cli", "antigravity"];
const incomplete = "索引缺少部分会话或完整轮次。仅整理了可核对的内容。";
const unavailable =
  "本机索引不可用、版本不兼容或已变化。请等索引更新后重新授权，也可导入导出文件。";
const pathOf = (home, name) =>
  join(home, ".gemini", name, "conversation_summaries.db");
const hash = (s) => createHash("sha256").update(s).digest("hex");
function verify(value) {
  if (!value) throw Error("Unsupported index");
}
async function stat(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
// Bind the grant to a file generation, including any auxiliary journals.
// An immutable reader cannot see uncheckpointed WAL rows.
async function generation(home, name) {
  verify(sources.includes(name));
  const file = pathOf(home, name);
  for (const dir of [join(home, ".gemini"), join(home, ".gemini", name)]) {
    const s = await stat(dir);
    if (!s) return null;
    verify(s.isDirectory());
  }
  const s = await stat(file);
  if (!s) return null;
  verify(
    s.isFile() &&
      s.nlink === 1n &&
      s.size > 0n &&
      s.size <= 256n * 1024n * 1024n,
  );
  for (const suffix of ["-wal", "-journal"]) {
    const side = await stat(file + suffix);
    verify(!side || (side.isFile() && !side.size));
  }
  return hash([file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join("|"));
}
export async function agyGrants(home = homedir()) {
  const grants = [];
  for (const name of sources) {
    const stamp = await generation(home, name).catch(() => "unavailable");
    if (stamp) grants.push({ name, stamp });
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
function scan(db, { name, archive, cutoff, after, lookup }) {
  db.exec("PRAGMA trusted_schema=OFF;PRAGMA query_only=ON");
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
    );
  }
  const v = db
    .prepare("SELECT version FROM search_schema_version LIMIT 2")
    .all();
  verify(v.length === 1 && v[0].version === 3);
  const cols = new Set(
    db
      .prepare("PRAGMA table_info(conversation_summaries)")
      .all()
      .map((r) => r.name),
  );
  const pending = [
    "non_top_level",
    "has_waiting_steps",
    "spawner_conversation_id",
  ]
    .filter((c) => cols.has(c))
    .map((c) => " AND coalesce(s." + c + ",0) IN (0,'')")
    .join("");
  // Metadata lives on -1. Body chunks usually have archived=0 even for archives.
  const rows = [];
  let partial,
    skipped = 0,
    pageBytes = 0;
  if (!after && !lookup) {
    const missing = db
      .prepare(
        `SELECT 1 FROM conversation_summaries s LEFT JOIN conversations_fts m
      ON m.conversation_id=s.conversation_id AND m.chunk_index=-1
      WHERE (m.archived IS NULL OR m.archived NOT IN(0,1)) AND coalesce(s.source,'')='' AND s.nesting_depth=0 LIMIT 1`,
      )
      .get();
    if (missing) partial = incomplete;
  }
  const batch = db
    .prepare(
      `SELECT m.rowid pos,m.conversation_id id,m.step_count steps,cast(m.last_modified_time AS TEXT) changed,
    s.last_modified_time at,s.step_count summarySteps,
    (s.nesting_depth=0 AND s.parent_conversation_id='' AND s.killed=0 AND s.not_fully_idle=0 AND s.status='CASCADE_RUN_STATUS_IDLE' ` +
        pending +
        `) eligible
    FROM conversations_fts m LEFT JOIN conversation_summaries s USING(conversation_id)
    WHERE m.chunk_index=-1 AND m.archived=? AND m.rowid>? AND (? IS NULL OR m.conversation_id=?)
    ORDER BY m.rowid LIMIT 13`,
    )
    .all(+archive, after, lookup, lookup);
  const chunks =
    db.prepare(`SELECT chunk_first_step firstStep,chunk_last_step lastStep,
    CASE WHEN length(user_step_byte_offsets)<=65536 THEN user_step_byte_offsets END positions,
    CASE WHEN length(cast(user_body AS blob))<=1048576 THEN cast(user_body AS blob) END body
    FROM conversations_fts WHERE conversation_id=? AND chunk_index>=0 AND length(cast(user_body AS blob))>0 ORDER BY chunk_index LIMIT 129`);
  for (const r of batch.slice(0, 12)) {
    try {
      const at = Date.parse(r.at);
      verify(
        typeof r.id === "string" &&
          /^[\w-]{1,128}$/.test(r.id) &&
          r.eligible === 1 &&
          r.steps === r.summarySteps &&
          r.steps > 0 &&
          Number.isFinite(at) &&
          at <= cutoff &&
          /^\d{19}$/.test(r.changed) &&
          Number(r.changed.slice(0, 13)) <= cutoff,
      );
      const seen = new Set(),
        messages = [];
      let count = 0;
      for (const row of chunks.iterate(r.id)) {
        verify(++count <= 128 && row.firstStep >= 0 && row.lastStep < r.steps);
        for (const turn of sliceTurns(row)) {
          verify(!seen.has(turn.turnId));
          seen.add(turn.turnId);
          if (Buffer.byteLength(turn.text) > 8192) {
            skipped++;
            continue;
          }
          pageBytes += Buffer.byteLength(turn.text);
          verify(
            pageBytes <= 4 * 1024 * 1024 &&
              rows.length + messages.length < 1000,
          );
          messages.push({
            ...turn,
            threadId: r.id,
            at,
            locator: { name, threadId: r.id },
          });
        }
      }
      verify(count > 0);
      rows.push(...messages);
    } catch {
      skipped++;
      partial = incomplete;
    }
  }
  return {
    rows,
    partial,
    skipped,
    after: batch.length > 12 ? batch[11].pos : null,
  };
}
async function read(data) {
  const { home, name, stamp } = data;
  verify(
    stamp &&
      stamp !== "unavailable" &&
      (await generation(home, name)) === stamp,
  );
  const uri = pathToFileURL(pathOf(home, name)).href + "?mode=ro&immutable=1";
  const db = new DatabaseSync(uri, { readOnly: true, allowExtension: false });
  let result;
  try {
    result = scan(db, data);
  } finally {
    db.close();
  }
  verify((await generation(home, name)) === stamp);
  return result;
}
if (parentPort && workerData?.kind === "agy-index") {
  read(workerData).then(
    (r) => parentPort.postMessage(r),
    () => parentPort.postMessage({ rows: [], partial: unavailable }),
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
    const timer = setTimeout(end, 15000);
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
  const grants = job.indexes || [],
    index = locator
      ? grants.findIndex((g) => g.name === locator.name)
      : (job.cursor?.index ?? 0);
  const grant = grants[index];
  if (!grant) return { rows: [], next: null, partial: unavailable };
  const result = await offThread(
    {
      ...grant,
      home,
      cutoff: job.cutoff,
      archive: job.partition === "archive",
      after: locator ? 0 : (job.cursor?.after ?? 0),
      lookup: locator?.threadId ?? null,
    },
    signal,
  ).catch(() => ({ rows: [], partial: unavailable }));
  signal?.throwIfAborted();
  const next = result.after
    ? { index, after: result.after }
    : index + 1 < grants.length
      ? { index: index + 1 }
      : null;
  return { ...result, next };
}
