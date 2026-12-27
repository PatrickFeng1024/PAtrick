// Local only. Opt in explicitly with PATRICK_READ_ARCHIVED_PAIRS=1 and PATRICK_HISTORY_CUTOFF (ISO date).
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  let ok = 0,
    unknown = 0;
  for (let n = 0; n < 9999; n++) {
    const pg = await threadPage(c, job, AbortSignal.timeout(60000));
    for (const row of pg.rows) {
      if (!/^[AB][。！!.\s]*$/i.test(row.text.trim())) continue;
      const key = JSON.stringify([row.threadId, row.turnId, row.itemId]);
      if (seen.has(key)) continue;
      seen.add(key);
      threads.add(row.threadId);
      if (row.pair) {
        ok++;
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
  console.log(
    JSON.stringify({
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
