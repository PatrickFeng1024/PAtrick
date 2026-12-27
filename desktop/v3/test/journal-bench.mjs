// Opt in. Compare both real journal implementations on the same saved snapshot.
// Run from a full git checkout with node test/journal-bench.mjs.
import { openJournal } from "../journal.mjs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { mkdtemp, mkdir, writeFile, rm, cp } from "node:fs/promises";
const base = "8b701bd6";
const root = await mkdtemp(join(tmpdir(), "patrick-journal-"));
const readers = [];
const sample = (run, n) => {
  let checksum = 0;
  const t = performance.now();
  for (let i = 0; i < n; i++) {
    const rows = run();
    checksum += rows.length + rows[0].seqNo + rows.at(-1).seqNo;
  }
  assert.ok(Number.isSafeInteger(checksum) && checksum > 0);
  return performance.now() - t;
};
try {
  for (const path of ["journal.mjs", "writer.mjs"]) {
    await writeFile(
      join(root, path),
      execFileSync("git", ["show", base + ":desktop/v3/" + path], {
        cwd: import.meta.dirname,
      }),
    );
  }
  const old = await import(pathToFileURL(join(root, "journal.mjs")));
  const dir = join(root, "seed");
  await mkdir(dir);
  const db = await openJournal(dir);
  try {
    for (const [kind, count] of [
      ["work", 256],
      ["item", 1024],
      ["learning", 128],
    ]) {
      for (let i = 0; i < count; i++) {
        await db.save(kind + ":" + i, {
          id: kind + "-" + i,
          seqNo: i,
          messages: [{ by: "synthetic", text: String(i).repeat(64) }],
        });
      }
    }
  } finally {
    await db.close();
  }
  for (const [id, open] of [
    ["preview9", old.openJournal],
    ["current", openJournal],
  ]) {
    const path = join(root, id);
    await cp(dir, path, { recursive: true });
    readers.push(await open(path));
  }
  for (const family of ["work:", "item:", "learning:"]) {
    const calls = readers.map((db) => () => db.all(family));
    assert.deepEqual(calls[0](), calls[1]());
    const times = [[], []];
    for (let i = 0; i < 13; i++) {
      for (const side of [i % 2, 1 - (i % 2)])
        times[side].push(sample(calls[side], 500));
    }
    const [before, after] = times.map(
      (t) => +t.sort((a, b) => a - b)[6].toFixed(3),
    );
    for (const reader of readers)
      await reader.save(family + "next", { seqNo: 9999 });
    assert.deepEqual(calls[0](), calls[1]());
    assert.equal(calls[1]()[0].seqNo, 9999);
    console.log(
      JSON.stringify({
        family,
        n: 500,
        medianOf: 13,
        beforeMs: before,
        afterMs: after,
        ratio: +(before / after).toFixed(2),
      }),
    );
  }
} finally {
  await Promise.all(readers.map((r) => r.close()));
  await rm(root, { recursive: true, force: true });
}
