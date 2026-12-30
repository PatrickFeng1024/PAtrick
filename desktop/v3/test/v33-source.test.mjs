import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  appendFile,
  realpath,
  rename,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { agyHistorySource } from "../agy-history.mjs";
import { codexHistorySource } from "../history-source.mjs";
import {
  directoryClaim,
  resolveDirectory,
  studyPrompt,
} from "../history-study.mjs";
import { openJournal } from "../journal.mjs";
import {
  createTranscriptScanner,
  liveTranscriptEvents,
  scanJsonl,
} from "../transcript-scanner.mjs";
import { fixture } from "./agy-index-fixture.mjs";

const at = "2023-01-01T00:00:00Z";
const options = { expectedId: "native", expectedSource: "cli" };
const frame = (type, payload, timestamp = at) =>
  JSON.stringify({ type, payload, timestamp }) + "\n";
const meta = (cwd, extra = {}) =>
  frame("session_meta", { id: "native", source: "cli", cwd, ...extra });
const direct = (message, extra = {}) =>
  frame("event_msg", { type: "user_message", turn_id: "t", message, ...extra });
const asDigest = (s) => createHash("sha256").update(s).digest("hex");
const fake = {
  verifiedWorkId: asDigest("invented-work"),
  verifiedLineageId: asDigest("invented-root"),
};
const noProof = (e) => {
  assert.ok(!("verifiedWorkId" in e));
  assert.ok(!("verifiedLineageId" in e));
  assert.ok(!("workId" in e));
};

const temp = async () =>
  realpath(await mkdtemp(join(tmpdir(), "t1-synthetic-")));
async function scannerFor(t, extra = {}) {
  const dir = await temp();
  let scanner, db;
  // after hooks run in registration order. The writer may still have a
  // queued checkpoint when the test body returns, including after restart.
  t.after(async () => {
    await scanner?.close();
    await db?.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function open() {
    db = await openJournal(dir);
    scanner = createTranscriptScanner({
      db,
      historyHome: dir,
      onHistoryBatch() {},
      ...extra,
    });
    return scanner;
  }
  await open();
  const grant = async (source = "Codex") => {
    const processorPlan = {
      agent: "Antigravity",
      accountRef: "synthetic",
      extractModel: "test",
      verifyModel: "test",
    };
    const v = await scanner.historyRange({
      action: "preview",
      sources: [source],
      processorPlan,
    });
    const { batchId } = await scanner.historyRange({
      action: "confirm",
      snapshotId: v.snapshotId,
      rangeKind: "all",
      selectionDigest: v.ranges.find((r) => r.rangeKind === "all")
        .selectionDigest,
      processorPlan,
      allowOnline: true,
    });
    return { batchId, source, ordinal: 0 };
  };
  return {
    dir,
    get db() {
      return db;
    },
    get scanner() {
      return scanner;
    },
    grant,
    async restart() {
      await scanner.close();
      await db.close();
      scanner = db = undefined;
      return open();
    },
  };
}

for (const compressed of [false, true])
  test(
    "T1 header is recovered on every page, checkpoint and reread " +
      (compressed ? "zstd archive" : "active JSONL"),
    async (t) => {
      const f = await scannerFor(t),
        home = f.dir,
        root = join(home, ".codex"),
        folder = join(root, compressed ? "archived_sessions" : "sessions");
      await mkdir(folder, { recursive: true });
      const db = new DatabaseSync(join(root, "state_5.sqlite"));
      db.exec(
        "CREATE TABLE threads(id TEXT PRIMARY KEY,archived INTEGER,source TEXT,updated_at INTEGER, originator TEXT)",
      );
      db.prepare(
        "INSERT INTO threads VALUES('native',?,'cli',1700000000,'codex_cli')",
      ).run(+compressed);
      db.close();
      const project = join(home, "项目 私有目录"),
        cwd = join(project, "src");
      await mkdir(cwd, { recursive: true });
      const { dev, ino } = await stat(project, { bigint: true });
      const registered = {
        id: "project",
        roots: [project],
        ids: { [project]: dev + ":" + ino },
      };
      const path = join(
        folder,
        "rollout-2023-01-01T00-00-00-native.jsonl" + (compressed ? ".zst" : ""),
      );
      const data =
        meta(cwd, { base_instructions: "合成".repeat(18000), ...fake }) +
        frame("turn_context", { turn_id: "t", cwd: "/not-a-project" }) +
        Array.from({ length: 258 }, (_, i) =>
          direct("第" + i + "条", { ...fake, cwd: "/also-false" }),
        ).join("");
      await writeFile(
        path,
        compressed ? zstdCompressSync(Buffer.from(data)) : data,
      );
      const adapter = codexHistorySource({ home });
      const list = await adapter.list();
      assert.doesNotMatch(JSON.stringify(list), /私有目录|not-a-project|第0条/);
      const first = await adapter.readRange(list.sessions[0], {
        scanJsonl,
        maxEvents: 1,
      });
      assert.equal(first.cwd, cwd);
      assert.doesNotMatch(JSON.stringify(first), /私有目录/);
      const next = await adapter.readRange(list.sessions[0], {
        scanJsonl,
        maxEvents: 1,
        cursor: structuredClone(first.next),
      });
      assert.equal(next.cwd, cwd);
      assert.equal(next.rows[0].text, "第1条");
      const input = await f.grant();
      const a = await f.scanner.readRange(input);
      assert.equal(a.events.length, 256);
      const claim = await directoryClaim(cwd);
      assert.deepEqual(a.events[0].directory, claim);
      assert.equal(resolveDirectory(claim, [registered]), "project");
      assert.equal(
        resolveDirectory(claim, [
          registered,
          { ...registered, id: "conflict" },
        ]),
        null,
      );
      await f.scanner.checkpoint({ ...input, page: a });
      const restored = await f.restart();
      const point = await restored.checkpoint(input);
      const b = await restored.readRange({ ...input, cursor: point.next });
      assert.equal(b.events.length, 2);
      assert.equal(b.events[0].text, "第256条");
      assert.equal(b.events[0].origin, "owner");
      assert.deepEqual(b.events[0].directory, claim);
      noProof(b.events[0]);
      await restored.checkpoint({ ...input, page: b });
      const pin = JSON.parse(JSON.stringify(b.events[0].locator));
      const reread = await restored.reread({ ...input, locator: pin });
      assert.deepEqual(reread.directory, claim);
      assert.deepEqual(reread.locator, pin);
      assert.equal(reread.digest, b.events[0].digest);
      if (!compressed) {
        await appendFile(path, direct("追加条目"));
        const incremental = await f.grant();
        const page = await restored.readRange(incremental);
        assert.deepEqual(
          page.events.map((e) => e.text),
          ["追加条目"],
        );
        assert.deepEqual(page.events[0].directory, claim);
        await restored.checkpoint({ ...incremental, page });
        assert.deepEqual(
          (await restored.reread({ ...input, locator: pin })).directory,
          claim,
        );
      }
      assert.doesNotMatch(
        JSON.stringify([...f.db.records.values()]),
        /私有目录|not-a-project|also-false|第256条|合成|rollout-|\.codex/,
      );
      await rename(cwd, cwd + "-old");
      await mkdir(cwd);
      await assert.rejects(restored.reread({ ...input, locator: pin }));
      const changed = new DatabaseSync(join(root, "state_5.sqlite"));
      changed.exec("UPDATE threads SET originator='patrick_history'");
      changed.close();
      await assert.rejects(adapter.readRange(list.sessions[0], { scanJsonl }), {
        code: "CHANGED",
      });
    },
  );

test("T1 only a matching, indexed, first native header may supply a bounded directory", async () => {
  const user = direct("原话", { cwd: "/injected" });
  for (const cwd of [
    "/",
    "relative",
    "file:///fake",
    "//server/mount",
    "/bad/../folder",
    "/path/./x",
    "/bad\\path",
    "/control\n",
    "/nul\0x",
    "/\ud800",
    "/" + "界".repeat(1500),
    {},
  ]) {
    const r = await scanJsonl([meta(cwd) + user], options);
    assert.equal(r.cwd, undefined);
  }
  for (const head of [
    meta("/fake", { source: "vscode" }),
    meta("/fake", { forked_from_id: "parent" }),
    meta("/fake", { id: "other" }),
    meta("/fake", { originator: "PAtrick" }),
    meta("/fake", { imported: true }),
    "{}\n" + meta("/fake"),
    meta("/valid") + meta("/fake"),
  ]) {
    const p = await scanJsonl([head + user], options);
    assert.equal(p.cwd, undefined);
    assert.ok(!p.rows.some((r) => r.origin === "owner"));
  }
  const noIndex = await scanJsonl([meta("/unconfirmed") + user], {
    expectedId: "native",
  });
  assert.equal(noIndex.cwd, undefined);
  assert.equal(noIndex.rows[0].origin, "unverified");
  const body = await scanJsonl(
    [
      meta(undefined) +
        frame("turn_context", { cwd: "/fake", turn_id: "t" }) +
        user,
    ],
    options,
  );
  assert.equal(body.cwd, undefined);
  assert.equal(body.rows[0].origin, "owner");
});

test("T1 Antigravity uses consistent summary metadata only, never FTS labels, old prompts or role prefixes", async (t) => {
  const home = await temp(),
    f = fixture(home),
    cwd = join(home, "路径 A");
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(cwd);
  const entries = [
    "valid",
    "labels",
    "conflict",
    "oversize",
    "invalid",
    "copied",
    "internal",
    "legacy",
    "sandbox",
    "multi",
  ];
  for (const id of entries)
    f.add(id, id === "valid", [
      id === "legacy"
        ? studyPrompt(["旧提示"])
        : id === "copied"
          ? "User: 这是旧对话"
          : "新输入",
    ]);
  f.db.exec(`
    ALTER TABLE conversation_summaries ADD COLUMN cwd TEXT;
    ALTER TABLE conversation_summaries ADD COLUMN workspace_uris TEXT;
    ALTER TABLE conversation_summaries ADD COLUMN originator TEXT;
    ALTER TABLE conversation_summaries ADD COLUMN last_user_input_time TEXT DEFAULT '2023-01-01T00:00:00Z';
    ALTER TABLE conversation_summaries ADD COLUMN last_user_input_step_index INTEGER DEFAULT 0;
    UPDATE conversations_fts SET workspace='/not-a-root',project='/wrong',agent_body='';
    UPDATE conversation_summaries SET originator='PAtrick' WHERE conversation_id='internal';
  `);
  const set = (id, path, uris) =>
    f.db
      .prepare(
        "UPDATE conversation_summaries SET cwd=?,workspace_uris=? WHERE conversation_id=?",
      )
      .run(path, uris, id);
  const uri = pathToFileURL(cwd).href;
  set("valid", cwd, JSON.stringify([uri]));
  set("conflict", "/different", JSON.stringify([uri]));
  set("oversize", cwd, " ".repeat(8193));
  set("invalid", cwd, JSON.stringify(["file:///a/../b"]));
  set("multi", cwd, JSON.stringify([uri, "file:///other"]));
  set("sandbox", "/local/study-123456/.patrick-agy-abc123/work", null);
  f.db.close();
  const adapter = agyHistorySource(home);
  const opt = { cutoff: Date.now() };
  const list = await adapter.list(opt);
  assert.ok(!list.sessions.some((e) => e.id === "internal"));
  assert.doesNotMatch(JSON.stringify(list), /路径|not-a-root|旧提示/);
  for (const entry of list.sessions) {
    const page = await adapter.readRange(entry, opt);
    assert.equal(page.cwd, entry.id === "valid" ? cwd : undefined, entry.id);
    assert.doesNotMatch(JSON.stringify(page), /路径|not-a-root|旧提示/);
    if (["legacy", "sandbox"].includes(entry.id))
      assert.deepEqual(page.rows, []);
    else
      assert.equal(page.rows[0].ownerVerified, entry.id !== "copied", entry.id);
  }
});

test("T1 only host-attested work and lineage digests survive, never a native ID or payload assertion", async (t) => {
  const host = {
    verifiedWorkId: asDigest("work"),
    verifiedLineageId: asDigest("lineage"),
  };
  const entries = [
    {},
    host,
    { ...host, verifiedLineageId: null },
    { ...host, verifiedWorkId: "raw" },
    { ...host, copied: true },
  ].map((fields, i) => ({
    id: "s" + i,
    accountRef: "library",
    archived: false,
    sourceRev: "one",
    at: 100 - i,
    end: 1,
    ...fields,
  }));
  const adapter = {
    list: async () => ({ sessions: entries }),
    readRange: async () => ({
      rows: [
        {
          index: 0,
          actor: "user",
          origin: "owner",
          at: 1,
          text: "内容",
          ...fake,
        },
      ],
    }),
  };
  const f = await scannerFor(t, {
    historyAdapters: { Codex: adapter },
  });
  const input = await f.grant();
  for (const [ordinal] of entries.entries()) {
    const [e] = (await f.scanner.readRange({ ...input, ordinal })).events;
    if (ordinal === 1) {
      assert.equal(e.verifiedWorkId, host.verifiedWorkId);
      assert.equal(e.verifiedLineageId, host.verifiedLineageId);
    } else noProof(e);
  }
  const live = (extra) =>
    liveTranscriptEvents({
      id: "work-a",
      agent: "Codex",
      rev: 1,
      messages: [{ by: "你", text: "原话", ...fake }],
      ...extra,
    })[0];
  noProof(live({ sessionId: "some-session" }));
  noProof(live({ lineage: "same", sessionId: "same" }));
  const a = live({ lineage: "root" }),
    b = live({ id: "work-b", lineage: "root" });
  assert.match(a.verifiedWorkId, /^[a-f0-9]{64}$/);
  assert.match(a.verifiedLineageId, /^[a-f0-9]{64}$/);
  assert.notEqual(a.verifiedWorkId, b.verifiedWorkId);
  assert.equal(a.verifiedLineageId, b.verifiedLineageId);
});
