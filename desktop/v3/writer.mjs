import { parentPort, workerData as dir } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const blobs = join(dir, "objects");
mkdirSync(blobs, { recursive: true, mode: 0o700 });
if (lstatSync(blobs).isSymbolicLink()) throw Error("无效的资料目录");
const db = new DatabaseSync(join(dir, "events.db"));
db.exec(`PRAGMA locking_mode=EXCLUSIVE;PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;BEGIN EXCLUSIVE;
CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,stream TEXT NOT NULL,rev INTEGER NOT NULL CHECK(rev>0),event_key TEXT NOT NULL,kind TEXT NOT NULL,at_ms INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),UNIQUE(owner,scope,stream,rev),UNIQUE(owner,event_key)) STRICT;COMMIT;`);
function decode(r) {
  const { v, ref } = JSON.parse(r.payload);
  if (v !== 1 || !/^[a-f0-9]{64}$/.test(ref)) throw Error("未知记录版本");
  const path = join(blobs, ref);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw Error("内容校验失败");
  const text = readFileSync(path, "utf8");
  if (hash(text) !== ref) throw Error("内容校验失败");
  return {
    key: r.stream,
    seq: r.seq,
    value: { ...JSON.parse(text), rev: r.rev },
  };
}
function load() {
  let seq = 0,
    error = "",
    rows = [];
  const files = new Set(readdirSync(blobs));
  const refs = new Set(),
    current = new Map();
  try {
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw Error("数据库损坏");
    for (const row of db
      .prepare("SELECT stream, seq, rev, payload FROM events ORDER BY seq")
      .iterate()) {
      seq = row.seq;
      const p = JSON.parse(row.payload);
      if (p.v !== 1 || !/^[0-9a-f]{64}$/.test(p.ref) || !files.has(p.ref))
        throw Error("记录缺失或版本不兼容");
      refs.add(p.ref);
      current.set(row.stream, row);
    }
    const historic = new Set(refs);
    const preview = [];
    for (const r of current.values()) {
      const record = decode(r);
      historic.delete(JSON.parse(r.payload).ref);
      rows.push(record);
      if (record.key.startsWith("work:") && record.value.goal?.trim())
        preview.push({
          seq: r.seq,
          goal: record.value.goal.slice(0, 100),
          status: record.value.status,
        });
    }
    // Allow reading validated titles only. The writer never accepts a command
    // or boots background services until all historical objects are checked.
    if (historic.size > 4096 && preview.length) {
      parentPort.postMessage({
        preview: preview.sort((a, b) => b.seq - a.seq).slice(0, 50),
      });
    }
    for (const ref of historic) {
      const path = join(blobs, ref);
      const st = lstatSync(path);
      if (!st.isFile() || st.nlink !== 1 || hash(readFileSync(path)) !== ref)
        throw Error("内容校验失败");
    }
    for (const name of files)
      if (/^[a-f0-9]{64}$/.test(name) && !refs.has(name))
        unlinkSync(join(blobs, name));
  } catch (e) {
    error = "只读 · " + e.message;
  }
  return { seq, error, rows };
}
function put({ key, value, op, kind, expected }) {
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
  if (hash(readFileSync(path)) !== ref) throw Error("内容损坏");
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
parentPort.on("message", ({ id, type, data }) => {
  try {
    const value =
      type === "load" ? load() : type === "close" ? db.close() : put(data);
    parentPort.postMessage({ id, value });
  } catch (e) {
    parentPort.postMessage({ id, error: e.message });
  }
});
