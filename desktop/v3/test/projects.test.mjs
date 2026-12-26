import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { runtime } from "../runtime.mjs";
test("grouped drafts and equal directories", async () => {
  const p = mkdtempSync(tmpdir() + "/pat-project-"),
    a = p + "/a",
    b = p + "/b";
  for (const d of [a, b, a + "/child"]) mkdirSync(d);
  const h = await runtime({
    dir: p + "/data",
    changed() {},
    pick: async () => [a, a, b],
  });
  try {
    const roots = await h.api.pick();
    assert.equal(roots.length, 2);
    await assert.rejects(
      h.api.project({ name: "x", roots: [a, a + "/child"] }),
    );
    const pr = await h.api.project({ name: "A", roots });
    await h.api.draft({ id: "one", projectId: pr.id, text: "draft" });
    await h.api.draft({ id: "two", text: "solo" });
    assert.equal(h.api.snapshot().works[0].roots.length, 0);
    assert.equal(h.api.snapshot().works[1].roots.length, 2);
  } finally {
    await h.close();
    rmSync(p, { recursive: true });
  }
});
