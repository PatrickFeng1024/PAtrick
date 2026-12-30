import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import {
  mkdtemp,
  mkdir,
  rm,
  appendFile,
  writeFile,
  rename,
  truncate,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import { openJournal } from "../journal.mjs";
import { historyProgress, historyRanges } from "../history-study.mjs";
import {
  list,
  scanJsonl,
  liveTranscriptEvents,
  installTranscriptScanner,
} from "../transcript-scanner.mjs";

const plan = {
  agent: "Antigravity",
  accountRef: "processor",
  extractModel: "low-model",
  verifyModel: "medium-model",
};
const entry = (n, changes = {}) => ({
  id: "session-" + n,
  sourceRev: "v1",
  end: 200,
  at: 1710000000000 - n,
  accountRef: "local",
  archived: n % 4 === 0,
  ...changes,
});
const items = (count) => Array.from({ length: count }, (_, n) => entry(n));
const source = (sessions) => ({
  list: async () => ({ sessions, stamp: "generation1" }),
  readRange: async (e) => ({
    rows: [{ actor: "user", text: "未授权原文" + e.id, index: 1 }],
  }),
});
async function setup(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), "t6-synthetic-"));
  const db = await openJournal(dir);
  const ctx = {
    db,
    dir,
    historyHome: dir,
    api: {},
    views: [],
    dispose: [],
    onHistoryBatch: async () => {},
    ...extra,
  };
  let scanner = await installTranscriptScanner(ctx);
  t.after(async () => {
    await scanner.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    scanner,
    ctx,
    call: ctx.api.historyRange,
    dir,
    db,
    async restart() {
      await scanner.close();
      scanner = await installTranscriptScanner(ctx);
      return scanner;
    },
  };
}
function confirmation(
  view,
  rangeKind = view.defaultRange,
  processorPlan = plan,
) {
  return {
    action: "confirm",
    snapshotId: view.snapshotId,
    rangeKind,
    selectionDigest: view.ranges.find((r) => r.rangeKind === rangeKind)
      .selectionDigest,
    processorPlan,
    allowOnline: !!processorPlan,
  };
}
async function until(test) {
  for (let i = 0; i < 200; i++) {
    if (test()) return;
    await delay(10);
  }
  assert.fail("background scan did not settle");
}

test("G4a frozen global ranks, metadata-only preview, dedup and exact 50→100 expansion", async (t) => {
  const codex = [],
    agy = [];
  for (let i = 0; i < 382; i++) {
    const c = i < 100 ? i % 50 < 32 : i < 272;
    (c ? codex : agy).push(
      entry(i, {
        archived: i < 50 ? i < 9 : i < 100 ? i < 62 : i < 163,
        title: "隐私标题",
        summary: "隐私摘要",
        path: "/private/path",
      }),
    );
  }
  codex.push({ ...codex[10], archived: true });
  const adapters = { Codex: source(codex), Antigravity: source(agy) };
  let reads = 0;
  adapters.Antigravity.readRange = async (e) => {
    reads++;
    assert.equal(e.id, "session-49");
    return { rows: [], gaps: [{ code: "MOVED" }] };
  };
  const { call, scanner, db } = await setup(t, { historyAdapters: adapters });
  const view = await call({
    action: "preview",
    sources: Object.keys(adapters),
    processorPlan: plan,
  });
  assert.equal(db.seq, 0);
  assert.equal(reads, 0);
  assert.equal(view.duplicates, 1);
  assert.equal(view.defaultRange, "50");
  assert.deepEqual(
    view.ranges.map((r) => [
      r.count,
      r.bySource.Codex,
      r.bySource.Antigravity,
      r.archived,
    ]),
    [
      [50, 32, 18, 9],
      [100, 64, 36, 21],
      [382, 236, 146, 84],
    ],
  );
  assert.doesNotMatch(JSON.stringify(view), /隐私|private|session-/);
  const request = confirmation(view);
  await assert.rejects(call({ ...request, selectionDigest: "edited" }));
  await assert.rejects(call({ ...request, allowOnline: false }));
  await assert.rejects(
    call({ ...request, processorPlan: { ...plan, allowPrevious: true } }),
  );
  const first = await call(request);
  assert.equal(first.feeds.Codex.length, 32);
  assert.equal(first.feeds.Antigravity[17].ordinal, 49);
  const input = { batchId: first.batchId, source: "Antigravity", ordinal: 49 };
  const page = await scanner.readRange(input);
  assert.equal(reads, 1);
  assert.equal(page.done, false);
  assert.equal(page.gaps[0].code, "MOVED");
  await scanner.checkpoint({ ...input, page });
  await assert.rejects(scanner.readRange({ ...input, ordinal: 50 }));
  await assert.rejects(scanner.readRange({ ...input, source: "Codex" }));
  const expanded = await call({
    action: "preview",
    snapshotId: view.snapshotId,
    processorPlan: plan,
  });
  assert.equal(expanded.ranges[1].added, 50);
  const second = await call(confirmation(expanded, "100"));
  const feed = Object.values(second.feeds).flat();
  assert.equal(feed.length, 50);
  assert.equal(Math.min(...feed.map((e) => e.ordinal)), 50);
  assert.equal(scanner.status(second.batchId).progress.pending, 1);
  assert.doesNotMatch(
    JSON.stringify([...db.records.values()]),
    /隐私|private|未授权原文/,
  );
  await call({ action: "clear", snapshotId: view.snapshotId });
  await assert.rejects(
    call({ action: "preview", snapshotId: view.snapshotId }),
  );
});

test("equivalent options, undated warning, unknown revision, stable ties, version drift", async () => {
  const ranges = (input) =>
    historyRanges(
      input.map((row) => ({ ...row, source: "Codex" })),
      ["Codex"],
      "test",
    );
  for (const count of [0, 49, 50, 100]) {
    const view = ranges(items(count));
    assert.equal(view.defaultRange, count > 50 ? "50" : count ? "all" : null);
    assert.equal(view.ranges.length, count > 50 ? 2 : count ? 1 : 0);
  }
  const view = ranges([...items(49), entry(55, { at: null })]);
  assert.equal(view.defaultRange, "50");
  assert.deepEqual(
    view.ranges.map((r) => r.count),
    [49, 50],
  );
  assert.equal(ranges([entry(44, { at: null })]).defaultRange, "all");
  let calls = 0;
  const catalogue = {
    async list({ cursor }) {
      calls++;
      if (!cursor)
        return {
          sessions: [entry(1), entry(3, { sourceRev: null })],
          stamp: "a",
          next: "p2",
        };
      return {
        sessions: [entry(0, { at: entry(1).at })],
        stamp: calls === 2 ? "b" : "a",
      };
    },
  };
  const result = await list({
    sources: ["Codex"],
    adapters: { Codex: catalogue },
  });
  assert.equal(calls, 4);
  assert.equal(result.entries.length, 2);
  assert.ok(result.entries[0].sourceRef < result.entries[1].sourceRef);
  assert.equal(result.gaps[0].code, "REVISION");
  const unstable = await list({
    sources: ["Codex"],
    adapters: {
      Codex: { list: () => ({ sessions: [entry(1)], unstable: true }) },
    },
  });
  assert.equal(unstable.entries.length, 0);
  assert.equal(unstable.gaps[0].code, "CHANGED");
});

const line = (o) => JSON.stringify(o) + "\n";
const meta = (id) =>
  line({ type: "session_meta", payload: { id, source: "cli" } });
const user = (message, turn_id = "one") =>
  line({
    type: "event_msg",
    payload: { type: "user_message", message, turn_id },
  });
const mirror = (text) =>
  line({
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      turn_id: "one",
      content: [{ type: "input_text", text }],
    },
  });

test("LF offsets survive split UTF-8, bad bytes, partial tail, paired representations and page cuts", async () => {
  const text = "甲😀乙";
  const first = user(text) + mirror(text);
  const bad = Buffer.from([0xc3, 0x0a]);
  const data = Buffer.concat([
    Buffer.from(first),
    bad,
    Buffer.from(user(text) + user(text, "two") + "{"),
  ]);
  const whole = await scanJsonl(Array.from(data, (b) => Buffer.of(b)));
  assert.deepEqual(
    whole.rows.map((r) => r.text),
    [text, text, text],
  );
  assert.deepEqual(whole.gaps, [
    {
      code: "MALFORMED",
      start: Buffer.byteLength(first),
      end: Buffer.byteLength(first) + 2,
    },
    { code: "TAIL", start: data.length - 1, end: data.length },
  ]);
  assert.equal(whole.resume.offset, data.length - 1);
  let cursor;
  const rows = [];
  do {
    const page = await scanJsonl([data], { maxEvents: 1, cursor });
    rows.push(...page.rows);
    cursor = page.next;
  } while (cursor);
  assert.deepEqual(
    rows.map((r) => [r.turnId, r.index]),
    [
      ["one", 0],
      ["one", 1],
      ["two", 0],
    ],
  );
  assert.equal(
    (await scanJsonl([Buffer.from(line({ type: "unknown" }))])).gaps[0].code,
    "UNSUPPORTED",
  );
});

test("local-only host reads current + zstd archive, checkpoints, verifies prefix, invalidates rewrites", async (t) => {
  const invalid = [];
  const { ctx, call, dir, scanner, db } = await setup(t, {
    invalidateSource: (...args) => invalid.push(args),
    onHistoryBatch() {
      assert.fail("local-only must never invoke analysis");
    },
  });
  const active = join(dir, ".codex", "sessions", "2025", "02", "01");
  const archive = join(dir, ".codex", "archived_sessions");
  await mkdir(active, { recursive: true });
  await mkdir(archive, { recursive: true });
  const name = "rollout-2025-02-01T13-00-00-";
  const path = join(active, name + "native.jsonl");
  await writeFile(path, meta("native") + user("初始私密内容"));
  await writeFile(
    join(archive, name + "old.jsonl.zst"),
    zstdCompressSync(Buffer.from(meta("old") + user("归档私密内容"))),
  );
  const preview = () => call({ action: "preview", sources: ["Codex"] });
  const local = async () => {
    const view = await preview();
    const result = await call(confirmation(view, "all", null));
    await until(() => scanner.status(result.batchId).state === "located");
    return result;
  };
  const first = await local();
  assert.equal(first.selectedCount, 2);
  assert.equal(ctx.views[0]().historyBatches[0].progress.located, 2);
  assert.equal(scanner.status(first.batchId).progress.processed, 0);
  const input = {
    batchId: first.batchId,
    source: "Codex",
    ordinal: first.feeds.Codex.find((e) => !e.archived).ordinal,
  };
  const saved = (await scanner.readRange(input)).events[0];
  assert.equal(saved.text, "初始私密内容");
  const reread = () =>
    scanner.reread({
      batchId: first.batchId,
      locator: JSON.parse(JSON.stringify(saved.locator)),
    });
  await appendFile(path, user("增量私密内容"));
  assert.equal((await reread()).digest, saved.digest);
  const second = await local();
  assert.equal(second.feeds.Codex.length, 1);
  const [changed] = second.feeds.Codex;
  const page = await scanner.readRange({
    batchId: second.batchId,
    ordinal: changed.ordinal,
    source: "Codex",
  });
  assert.deepEqual(
    page.events.map((e) => e.text),
    ["增量私密内容"],
  );
  assert.equal(invalid.length, 0);
  const moved = join(archive, name + "native.jsonl");
  await rename(path, moved);
  assert.equal((await reread()).digest, saved.digest);
  await truncate(moved, 1);
  await assert.rejects(reread());
  assert.equal(invalid[0][0], saved.sourceRef);
  assert.doesNotMatch(
    JSON.stringify([...db.records.values()]),
    /私密内容|rollout-|\.codex/,
  );
});

test("revocation during read, expiry and cross-source identical text never grant implicit scope", async (t) => {
  const deferred = Promise.withResolvers();
  let onBatch;
  let now = 1800000000000;
  const adapter = source(items(1));
  const { call, scanner } = await setup(t, {
    historyAdapters: { Codex: adapter, Antigravity: source(items(1)) },
    historyNow: () => now,
    onHistoryBatch: (b) => {
      onBatch = b;
    },
  });
  const processorPlan = { ...plan, allowPrevious: true, expiry: now + 100 };
  const view = await call({
    action: "preview",
    sources: ["Codex", "Antigravity"],
    processorPlan,
  });
  const { batchId, feeds } = await call(
    confirmation(view, "all", processorPlan),
  );
  await until(() => onBatch);
  assert.equal(onBatch.expiry, now + 100);
  assert.equal(onBatch.processorPlan.allowPrevious, true);
  const get = (source) =>
    scanner.readRange({ batchId, source, ordinal: feeds[source][0].ordinal });
  const a = (await get("Codex")).events[0],
    b = (await get("Antigravity")).events[0];
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.eventId, b.eventId);
  adapter.readRange = () => deferred.promise;
  const pending = get("Codex");
  await delay(1);
  await call({ action: "pause", batchId });
  deferred.resolve({ rows: [{ text: "迟到的回答", index: 0 }] });
  await assert.rejects(pending);
  await call({ action: "resume", batchId });
  now += 101;
  await assert.rejects(get("Antigravity"));
  await call({ action: "revoke", batchId });
  await assert.rejects(get("Codex"));
});

test("live origins, work identity and mutually exclusive settlement", () => {
  const messages = [
    { by: "你", text: "原文", pasted: true },
    { by: "PAtrick", text: "代答" },
    { by: "你", text: "> 引文" },
    { by: "Codex", text: "建议" },
    { by: "工具", text: "输出" },
  ];
  const live = (id) =>
    liveTranscriptEvents({ id, rev: 1, agent: "Codex", messages });
  assert.deepEqual(
    live("w1").map((e) => e.origin),
    ["pasted", "automatic", "quoted", "model_suggestion", "external_tool"],
  );
  assert.notEqual(live("w1")[0].eventId, live("w2")[0].eventId);
  const stats = historyProgress([
    { tasks: [{ state: "written" }, { state: "failed" }] },
    { tasks: [{ state: "pending" }, { state: "skipped" }] },
    { state: "queued" },
    { state: "no_content" },
    { state: "skipped" },
  ]);
  assert.deepEqual(
    [
      stats.total,
      stats.failed,
      stats.pending,
      stats.skipped,
      stats.running,
      stats.processed,
    ],
    [5, 1, 1, 1, 1, 1],
  );
});

test("zstd resumes in decoded coordinates, recovers durable locators, and avoids implicit reimport", async (t) => {
  const { restart, dir, scanner, call } = await setup(t);
  const folder = join(dir, ".codex", "archived_sessions");
  await mkdir(folder, { recursive: true });
  const body =
    meta("sample") +
    Array.from({ length: 300 }, (_, i) => user("事件" + i)).join("");
  const path = join(folder, "rollout-2024-02-01T12-00-00-sample.jsonl.zst");
  await writeFile(path, zstdCompressSync(Buffer.from(body)));
  const preview = {
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  };
  const initial = await call(preview);
  const result = await call(confirmation(initial));
  const input = { batchId: result.batchId, source: "Codex", ordinal: 0 };
  const first = await scanner.readRange(input);
  assert.equal(first.events.length, 256);
  assert.ok(first.next.value.offset > result.feeds.Codex[0].end);
  await scanner.checkpoint({ ...input, page: first });
  const restored = await restart();
  const point = await restored.checkpoint(input);
  const next = await restored.readRange({ ...input, cursor: point.next });
  assert.equal(next.events.length, 44);
  assert.equal(next.events.at(-1).text, "事件299");
  assert.equal(
    new Set([...first.events, ...next.events].map((e) => e.eventId)).size,
    300,
  );
  await restored.checkpoint({ ...input, page: next });
  const { locator } = next.events.at(-1);
  const event = await restored.reread({
    ...input,
    locator: structuredClone(locator),
  });
  assert.equal(event.text, "事件299");
  await restored.historyRange({ action: "revoke", batchId: input.batchId });
  const blocked = await restored.historyRange(preview);
  assert.equal(blocked.ranges[0].unavailable, 1);
  const again = await restored.historyRange({ ...preview, relearn: true });
  assert.equal(again.ranges[0].added, 1);
  await assert.rejects(restored.historyRange(confirmation(again)));
});

test("a broken prior prefix is invalidated before a newly authorized full scan", async (t) => {
  const invalid = [];
  const { dir, call, scanner } = await setup(t, {
    invalidateSource: (...args) => invalid.push(args),
  });
  const folder = join(dir, ".codex", "sessions");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "rollout-2024-01-01T01-02-03-a.jsonl");
  async function processFile() {
    const view = await call({
      action: "preview",
      sources: ["Codex"],
      processorPlan: plan,
    });
    const { batchId } = await call(confirmation(view));
    const input = { batchId, ordinal: 0, source: "Codex" };
    const page = await scanner.readRange(input);
    await scanner.checkpoint({ ...input, page });
    return { input, page };
  }
  await writeFile(path, meta("a") + user("原话") + user("跨页").slice(0, -2));
  const first = await processFile();
  assert.equal(first.page.gaps[0].code, "TAIL");
  await appendFile(path, user("跨页").slice(-2));
  const second = await processFile();
  assert.deepEqual(
    second.page.events.map((e) => e.text),
    ["跨页"],
  );
  assert.equal(invalid.length, 0);
  await writeFile(
    path,
    meta("a") + user("重写") + user("跨页") + user("第三句话"),
  );
  const third = await processFile();
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0][1], second.page.events[0].sourceRev);
  assert.equal(third.page.events[1].eventId, second.page.events[0].eventId);
  assert.deepEqual(
    (await scanner.readRange(third.input)).events.map((e) => e.text),
    ["重写", "跨页", "第三句话"],
  );
});

test("a live append between pages keeps the authorized prefix, rejects a rewrite and never imports the suffix", async (t) => {
  const { dir, scanner, call } = await setup(t);
  const folder = join(dir, ".codex", "sessions");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "rollout-2024-02-01T12-00-00-active.jsonl");
  const raw =
    meta("active") +
    Array.from({ length: 300 }, (_, i) => user("event " + i)).join("");
  await writeFile(path, raw);
  const view = await call({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const result = await call(confirmation(view));
  const input = { batchId: result.batchId, source: "Codex", ordinal: 0 };
  const first = await scanner.readRange(input);
  assert.equal(first.events.length, 256);
  await scanner.checkpoint({ ...input, page: first });
  await appendFile(path, user("not authorized"));
  const rest = await scanner.readRange({ ...input, cursor: first.next });
  assert.deepEqual(rest.gaps, []);
  assert.equal(rest.events.length, 44);
  assert.equal(rest.events.at(-1).text, "event 299");
  await writeFile(
    path,
    raw.replace("event 3", "alter 3") + user("not authorized"),
  );
  const invalid = await scanner.readRange({ ...input, cursor: first.next });
  assert.equal(invalid.events.length, 0);
  assert.equal(invalid.gaps[0].code, "CHANGED");
});

test("both history sources exclude registered analysis sessions before preview and again on reread", async (t) => {
  const hidden = new Set(["Codex:session-0", "Antigravity:session-0"]);
  const read = [];
  const adapters = Object.fromEntries(
    ["Codex", "Antigravity"].map((agent) => [
      agent,
      {
        list: async () => ({
          sessions: [
            entry(0),
            entry(1),
            entry(2, { origin: "patrick_internal" }),
            entry(3, { originator: "patrick_history" }),
          ],
        }),
        readRange: async (e) => {
          read.push(agent + ":" + e.id);
          return {
            rows: [{ text: "本机原话", actor: "user", index: 0, at: 1 }],
          };
        },
      },
    ]),
  );
  const { call, scanner, db } = await setup(t, {
    historyAdapters: adapters,
    isInternalSession: (source, id) => hidden.has(source + ":" + id),
  });
  const view = await call({
    action: "preview",
    sources: Object.keys(adapters),
    processorPlan: plan,
  });
  assert.equal(view.ranges[0].count, 2);
  assert.deepEqual(read, []);
  const { batchId, feeds } = await call(confirmation(view));
  for (const source of Object.keys(adapters)) {
    const input = { source, batchId, ordinal: feeds[source][0].ordinal };
    const page = await scanner.readRange(input);
    const { locator } = page.events[0];
    hidden.add(source + ":session-1");
    await assert.rejects(scanner.reread({ batchId, locator }));
    await assert.rejects(scanner.checkpoint({ ...input, page }));
  }
  assert.equal(read.length, 2);
  assert.doesNotMatch(
    JSON.stringify([...db.records.values()]),
    /session-[023]|本机原话/,
  );
});

test("source extensions cannot persist raw directories in a cursor, resume, proof or event locator", async (t) => {
  const adapter = source(items(1));
  const { call, scanner, db } = await setup(t, {
    historyAdapters: { Codex: adapter },
  });
  const view = await call({
    action: "preview",
    sources: ["Codex"],
    processorPlan: plan,
  });
  const { batchId } = await call(confirmation(view));
  for (const extra of [
    { next: { cwd: "private-dir" } },
    { next: { ["/private-dir"]: true } },
    { resume: { header: { workspacePath: "private-dir" } } },
    { proof: { hint: "file:///private-dir" } },
    { rows: [{ text: "正文", index: 0, start: "/private-dir" }] },
  ]) {
    adapter.readRange = async () => ({ rows: [], ...extra });
    await assert.rejects(
      scanner.readRange({ batchId, source: "Codex", ordinal: 0 }),
      { code: "locator" },
    );
  }
  assert.doesNotMatch(
    JSON.stringify([...db.records.values()]),
    /private-dir|正文/,
  );
});
