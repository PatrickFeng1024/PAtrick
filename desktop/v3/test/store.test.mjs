import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openJournal } from "../journal.mjs";
test("exclusive journal, CAS, replay and missing content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pat-store-"));
  let db = await openJournal(dir);
  try {
    await assert.rejects(openJournal(dir));
    const a = await db.save("x", { data: 2 }, 0, "op");
    assert.deepEqual(a, await db.save("x", { data: 2 }, 0, "op"));
    await assert.rejects(db.save("y", { data: 3 }, 0, "op"));
    await assert.rejects(db.save("x", { data: 2 }, 0));
    await db.close();
    db = await openJournal(dir);
    assert.equal(db.get("x").data, 2);
    await db.close();
    unlinkSync(join(dir, "objects", readdirSync(join(dir, "objects"))[0]));
    db = await openJournal(dir);
    assert.ok(db.error);
    await assert.rejects(db.save("y", {}));
  } finally {
    await db.close();
    rmSync(dir, { recursive: true });
  }
});
