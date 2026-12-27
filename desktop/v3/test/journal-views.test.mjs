import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openJournal } from "../journal.mjs";

test("group snapshots are immutable and current before and after replay", async () => {
  const dir = await mkdtemp(join(tmpdir(), "patrick-index-"));
  let db = await openJournal(dir);
  try {
    const a = await db.save("work:a", { id: "a", msg: [{ body: "a" }] });
    const list = db.all("work:");
    assert.throws(() => {
      list[0].msg[0].body = "x";
    }, TypeError);
    list.splice(0);
    assert.equal(db.all("work:")[0].msg[0].body, "a");
    await db.save("learning:x", { id: "x" });
    assert.deepEqual(db.all("work:"), [a]);
    const b = await db.save("work:b", { id: "b" });
    assert.deepEqual(db.all("work:"), [b, a]);
    const aa = await db.save(
      "work:a",
      { id: "a", msg: [{ body: "updated" }] },
      a.rev,
    );
    assert.deepEqual(db.all("work:"), [aa, b]);
    await db.close();
    db = await openJournal(dir);
    assert.deepEqual(db.all("work:"), [aa, b]);
    assert.ok(Object.isFrozen(db.all("work:")[0].msg[0]));
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
