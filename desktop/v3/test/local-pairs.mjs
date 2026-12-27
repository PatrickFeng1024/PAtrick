// Local only. Opt in explicitly with PATRICK_READ_ARCHIVED_PAIRS=1 and PATRICK_HISTORY_CUTOFF (ISO date).
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolveChoice } from "../decisions.mjs";
const cutoff = Date.parse(process.env.PATRICK_HISTORY_CUTOFF);
if (
  process.env.PATRICK_READ_ARCHIVED_PAIRS !== "1" ||
  !Number.isSafeInteger(cutoff) ||
  cutoff <= 0 ||
  cutoff > Date.now()
)
  throw Error("请先授权只读归档并设置历史截止时间");
const dir = await mkdtemp(join(tmpdir(), "patrick-pairs-"));
const { codex, identity, threadPage } = await import(
  join(process.cwd(), "history-source.mjs")
);
const c = codex(dir);
try {
  await c.initialize();
  const job = {
    source: "Codex",
    partition: "archive",
    cutoff,
    account: await identity(c),
    grantRev: 1,
    batch: "confirm",
    id: "v31",
    status: "queued",
    context: true,
    agent: null,
    read: 0,
  };
  const seen = new Set(),
    threads = new Set(),
    qs = new Set(),
    byReason = {};
  const reread = new Map(),
    shapes = {};
  const gapTypes = {},
    affected = new Set();
  let gaps = 0,
    confirmed = 0,
    unverifiedOwner = 0;
  let ok = 0,
    unknown = 0;
  for (let n = 0; n < 9999; n++) {
    const pg = await threadPage(c, job, AbortSignal.timeout(60000));
    for (const gap of pg.gaps) {
      gaps++;
      gapTypes[gap.code] = (gapTypes[gap.code] || 0) + 1;
      affected.add(gap.threadId);
    }
    for (const row of pg.rows) {
      if (!/^[AB][。！!.\s]*$/i.test(row.text.trim())) continue;
      const key = JSON.stringify([row.threadId, row.turnId, row.itemId]);
      if (seen.has(key)) continue;
      seen.add(key);
      threads.add(row.threadId);
      if (row.pair) {
        ok++;
        const shape = resolveChoice(row.pair.question, row.pair.answer).shape;
        shapes[shape] = (shapes[shape] || 0) + 1;
        if (row.ownerVerified === false) unverifiedOwner++;
        // Keep only in-memory locators and digests, never the assistant text.
        const cursor = { ...row.locator, threads: [row.threadId] };
        const pageKey = JSON.stringify(cursor);
        if (!reread.has(pageKey)) reread.set(pageKey, { cursor, expected: [] });
        reread.get(pageKey).expected.push({
          tid: row.turnId,
          mid: row.itemId,
          anchor: row.pair.anchor,
          answer: row.pair.answer,
          hash: row.pair.hash,
        });
        qs.add(row.pair.hash);
        const kind = row.pair.risk;
        byReason[kind] = (byReason[kind] || 0) + 1;
        if (JSON.stringify(row).includes(JSON.stringify(row.pair.question)))
          throw Error("exposed");
      } else unknown++;
    }
    job.read += pg.rows.length;
    job.cursor = pg.next;
    if (!job.cursor) break;
  }
  if (job.cursor) throw Error("partial traversal");
  for (const { cursor, expected } of reread.values()) {
    if ((await identity(c)) !== job.account) throw Error("account");
    const pg = await threadPage(
      c,
      { ...job, cursor },
      AbortSignal.timeout(60000),
    );
    if ((await identity(c)) !== job.account) throw Error("account");
    for (const { tid, mid, anchor, answer, hash } of expected) {
      const item = pg.rows.find(
        (x) =>
          x.threadId === cursor.threads[0] &&
          x.turnId === tid &&
          x.itemId === mid,
      );
      if (
        item?.pair?.anchor === anchor &&
        item.pair.answer === answer &&
        item.pair.hash === hash
      )
        confirmed++;
    }
  }
  if (confirmed !== ok) process.exitCode = 1;
  console.log(
    JSON.stringify({
      shapes,
      gaps,
      gapTypes,
      affectedThreads: [...threads].filter((t) => affected.has(t)).length,
      confirmed,
      unverifiedOwner,
      read: job.read,
      threads: threads.size,
      answers: seen.size,
      unique: qs.size,
      ok,
      unknown,
      byReason,
    }),
  );
} catch (e) {
  console.log(e.name, e.code);
  process.exitCode = 1;
} finally {
  c.close();
  await rm(dir, { recursive: true, force: true });
}
