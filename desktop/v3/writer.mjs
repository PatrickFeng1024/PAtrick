import {
  MessageChannel,
  Worker,
  parentPort,
  workerData,
} from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  readdirSync,
  opendirSync,
  lstatSync,
  constants,
  openSync,
  fstatSync,
  closeSync,
} from "node:fs";
import { isUtf8 } from "node:buffer";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { hash as digestBytes } from "node:crypto";
const hash = (s) => digestBytes("sha256", s);
const dir = typeof workerData === "string" ? workerData : workerData.dir;
const blobs = join(dir, "objects");
const objectName = /^[a-f0-9]{64}$/;
let db, objectDirectory;
function checkDirectory() {
  const st = lstatSync(blobs);
  if (
    !st.isDirectory() ||
    st.dev !== objectDirectory.dev ||
    st.ino !== objectDirectory.ino
  )
    throw Error("无效的资料目录");
}

function reference(payload) {
  const { v, ref } = JSON.parse(payload);
  if (v !== 1 || typeof ref !== "string" || !objectName.test(ref))
    throw Error("记录缺失或版本不兼容");
  return ref;
}

// Check the opened file itself. A link must fail even if its target contains
// the expected bytes. Never decode a title before verifying the raw bytes.
function verified(ref) {
  const path = join(blobs, ref);
  if (!constants.O_NOFOLLOW && lstatSync(path).isSymbolicLink())
    throw Error("内容校验失败");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error("内容校验失败");
    const bytes = readFileSync(fd);
    if (hash(bytes) !== ref) throw Error("内容校验失败");
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function decode(r) {
  const bytes = verified(reference(r.payload));
  if (!isUtf8(bytes)) throw Error("内容校验失败");
  return {
    key: r.stream,
    seq: r.seq,
    value: { ...JSON.parse(bytes.toString("utf8")), rev: r.rev },
  };
}

// Walk the primary key backwards under the writer's exclusive lock. Mark a
// stream seen before filtering blank goals: never resurrect an older draft.
async function preview() {
  if (!(db.prepare("SELECT max(seq) AS n FROM events").get().n > 4096)) return;
  const seen = new Set(),
    titles = [];
  for (const row of db
    .prepare(
      "SELECT stream, seq, rev, payload FROM events WHERE stream GLOB 'work:*' ORDER BY seq DESC",
    )
    .iterate()) {
    if (seen.has(row.stream)) continue;
    seen.add(row.stream);
    const { goal, status } = decode(row).value;
    if (typeof goal !== "string" || !goal.trim()) continue;
    titles.push({
      seq: row.seq,
      goal: goal.slice(0, 100),
      status: typeof status === "string" ? status : "",
    });
    if (titles.length === 50) break;
  }
  if (!titles.length) return;

  // postMessage only queues the titles. The host can still be busy when
  // replay reaches the last object. Wait for this preview's callback before
  // rechecking the files or cleaning up anything in the data directory.
  const { port1, port2 } = new MessageChannel();
  const ack = Promise.withResolvers();
  const deadline = setTimeout(() => ack.resolve(false), 30_000);
  try {
    port1.once("message", ack.resolve);
    port1.once("close", () => ack.resolve(false));
    parentPort.postMessage({ preview: titles, receipt: port2 }, [port2]);
    if ((await ack.promise) !== true) throw Error("启动预览未确认");
  } finally {
    clearTimeout(deadline);
    port1.close();
  }
}

// Helpers read disjoint sets of immutable object names. They never open the
// database or receive a write channel. Success requires every helper to exit.
function checkShard(refs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { dir, refs },
      resourceLimits: { maxYoungGenerationSizeMb: 8 },
    });
    let count;
    worker.once("message", (n) => {
      count = n;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code || count !== refs.length) reject(Error("历史校验中断"));
      else resolve();
    });
  });
}
async function checkHistory(historic) {
  const threads = Math.min(
    4,
    Math.max(1, availableParallelism() - 1),
    Math.ceil(historic.size / 8192),
  );
  if (threads < 2) {
    for (const ref of historic) verified(ref);
    return;
  }
  const refs = Array.from(historic);
  const size = Math.ceil(refs.length / threads);
  const jobs = [];
  for (let i = size; i < refs.length; i += size)
    jobs.push(checkShard(refs.slice(i, i + size)));
  jobs.push(
    (async () => {
      for (let i = 0; i < size; i++) verified(refs[i]);
    })(),
  );
  const failed = (await Promise.allSettled(jobs)).find(
    (r) => r.status === "rejected",
  );
  if (failed) throw failed.reason;
}

async function load(showPreview, replay = true) {
  let seq = 0,
    error = "",
    cleaned = false;
  const refs = new Map(),
    current = new Map();
  try {
    if (!db) throw Error("资料目录或数据库链接无效");
    checkDirectory();
    if (showPreview) {
      await preview();
      checkDirectory();
    }
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw Error("数据库损坏");
    for (const row of db
      .prepare("SELECT stream, seq, rev, payload FROM events ORDER BY seq")
      .iterate()) {
      seq = row.seq;
      refs.set(reference(row.payload), false);
      current.set(row.stream, row);
    }
    const historic = new Set(refs.keys());
    for (const row of current.values()) historic.delete(reference(row.payload));
    // A bad historical object blocks every command, but does not prevent
    // inspecting independently verified current records.
    try {
      await checkHistory(historic);
    } catch (e) {
      error = "只读 · " + e.message;
    }
    historic.clear();
    // Reopen even the previewed objects. The preview is never used for replay.
    let batch = [];
    for (const row of current.values()) {
      const record = decode(row);
      if (!replay) continue;
      batch.push(record);
      if (batch.length === 512) {
        parentPort.postMessage({ batch });
        batch = [];
      }
    }
    current.clear();
    if (batch.length) parentPort.postMessage({ batch });
    if (error) return { seq, error };
    checkDirectory();
    // Reuse the verified references as a checklist. Loading a second directory
    // listing in memory cost a full copy of every historical object name.
    const orphans = [];
    const listing = opendirSync(blobs, { bufferSize: 256 });
    try {
      for (let entry; (entry = listing.readSync()); ) {
        const { name } = entry;
        if (!objectName.test(name)) continue;
        if (refs.has(name)) {
          refs.set(name, true);
          continue;
        }
        const path = join(blobs, name);
        const st = lstatSync(path);
        if (!st.isFile() || st.nlink !== 1) throw Error("内容校验失败");
        orphans.push(path);
      }
    } finally {
      listing.closeSync();
    }
    for (const found of refs.values())
      if (!found) throw Error("记录缺失或版本不兼容");
    checkDirectory();
    for (const path of orphans) unlinkSync(path);
    cleaned = orphans.length > 0;
  } catch (e) {
    error = "只读 · " + e.message;
  }
  return { seq, error, cleaned };
}
function put({ key, value, op, kind, expected }) {
  checkDirectory();
  const text = JSON.stringify(value),
    ref = hash(text),
    digest = hash(JSON.stringify([key, ref, kind, expected]));
  const old = db
    .prepare("select * from events where owner='local' and event_key=?")
    .get(op);
  if (old) {
    if (JSON.parse(old.payload).digest !== digest) throw Error("操作键冲突");
    return { row: decode(old), repeat: true };
  }
  const path = join(blobs, ref);
  if (!existsSync(path))
    writeFileSync(path, text, { flag: "wx", mode: 0o600, flush: true });
  verified(ref);
  db.exec("BEGIN IMMEDIATE");
  try {
    const rev =
      db
        .prepare(
          "select max(rev) as r from events where owner='local' and scope='local' and stream=?",
        )
        .get(key).r ?? 0;
    if (rev !== expected) throw Error("版本已变化，请重新核对");
    const seq = db
      .prepare(
        "insert into events(owner,scope,stream,rev,event_key,kind,at_ms,payload) values('local','local',?,?,?,?,?,?)",
      )
      .run(
        key,
        rev + 1,
        op,
        kind,
        Date.now(),
        JSON.stringify({ v: 1, ref, digest }),
      ).lastInsertRowid;
    db.exec("COMMIT");
    return { row: { key, seq, value: { ...JSON.parse(text), rev: rev + 1 } } };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
if (typeof workerData !== "string") {
  for (const ref of workerData.refs) verified(ref);
  parentPort.postMessage(workerData.refs.length);
} else {
  const path = join(dir, "events.db");
  const stat = (file) => lstatSync(file, { throwIfNoEntry: false });
  const existing = stat(path);
  objectDirectory = stat(blobs);
  if (!objectDirectory && !existing) {
    mkdirSync(blobs, { recursive: true, mode: 0o700 });
    objectDirectory = stat(blobs);
  }
  // Never open SQLite through a link, or silently create a replacement
  // database and garbage-collect an existing collection of objects.
  if (
    objectDirectory?.isDirectory() &&
    (existing
      ? existing.isFile() && existing.nlink === 1
      : !readdirSync(blobs).length) &&
    ["-journal", "-wal", "-shm"].every((suffix) => {
      const file = stat(path + suffix);
      return !file || (file.isFile() && file.nlink === 1);
    })
  ) {
    db = new DatabaseSync(path);
    db.exec(
      "PRAGMA locking_mode=EXCLUSIVE;PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;BEGIN EXCLUSIVE;",
    );
    if (!existing)
      db.exec(
        `CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,stream TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0),event_key TEXT NOT NULL,kind TEXT NOT NULL,at_ms INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),UNIQUE(owner,scope,stream,rev),UNIQUE(owner,event_key)) STRICT`,
      );
    db.exec("COMMIT;");
  }
  let ready;
  parentPort.on("message", async ({ id, type, data }) => {
    try {
      let value;
      if (type === "load") {
        if (ready) throw Error("重复打开");
        const opening = load(data?.preview);
        ready = opening.then((state) => state.error);
        value = await opening;
      } else {
        if (type === "put" && !ready)
          ready = load(false, false).then((state) => state.error);
        const error = await ready;
        if (type === "close") value = db?.close();
        else if (error || type !== "put") throw Error(error || "未知请求");
        else value = put(data);
      }
      parentPort.postMessage({ id, value });
    } catch (e) {
      parentPort.postMessage({ id, error: e.message });
    }
  });
}
