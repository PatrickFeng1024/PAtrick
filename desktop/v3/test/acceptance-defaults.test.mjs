import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../journal.mjs";
import { runtime } from "../runtime.mjs";

const initial = {
  agents: [],
  language: "zh",
  policy: "",
  memory: 2048,
  capacity: 1024,
};
async function profile(t, previous) {
  const dir = await mkdtemp(join(tmpdir(), "patrick-defaults-"));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });
  if (previous) {
    const db = await openJournal(dir);
    try {
      await db.save("settings", {
        ...initial,
        onboarded: true,
        policy: "仅使用已批准的工作资料",
        ...previous,
      });
    } finally {
      await db.close();
    }
  }
  async function restart() {
    await app?.close();
    app = await runtime({ dir, providers: {}, changed() {} });
    return app.api;
  }
  return {
    restart,
    api: await restart(),
    read: () => app.api.snapshot().settings,
  };
}
function verify(settings, web, mode) {
  assert.equal(settings.onlineResearch, web);
  assert.equal(settings.judgmentMode, mode);
  assert.deepEqual(settings.agents, []);
}
test("first launch and onboarding default to web and qualified auto-replies without authorizing any Agent", async (t) => {
  const p = await profile(t);
  verify(p.read(), true, "auto");
  assert.equal(p.read().rev, 0);
  await p.api.preferences({ ...initial, rev: 0 });
  await p.restart();
  verify(p.read(), true, "auto");
  assert.equal(p.read().onboarded, true);
});
for (const [label, stored, web, mode] of [
  ["preference record predating both fields", {}, true, "auto"],
  [
    "saved Preview 3 choices",
    { onlineResearch: false, judgmentMode: "suggest" },
    false,
    "suggest",
  ],
  ["only web disabled", { onlineResearch: false }, false, "auto"],
  ["only independent answers", { judgmentMode: "blind" }, true, "blind"],
  [
    "explicit mixed mode",
    { judgmentMode: "suggest", onlineResearch: true },
    true,
    "suggest",
  ],
])
  test(
    "preserve " + label + " across upgrade, unrelated edit and restart",
    async (t) => {
      const p = await profile(t, stored);
      verify(p.read(), web, mode);
      assert.equal(p.read().rev, 1);
      assert.equal(p.read().policy, "仅使用已批准的工作资料");
      await p.api.preferences({
        ...initial,
        policy: p.read().policy,
        language: "en",
        rev: 1,
      });
      await p.restart();
      verify(p.read(), web, mode);
      assert.equal(p.read().rev, 2);
      assert.equal(p.read().language, "en");
    },
  );
test("invalid or stale preference updates cannot override an explicit opt-out", async (t) => {
  const p = await profile(t);
  const original = p.read();
  const saved = await p.api.preferences({
    ...original,
    onlineResearch: false,
    judgmentMode: "suggest",
  });
  for (const bad of [
    { onlineResearch: "false" },
    { onlineResearch: null },
    { judgmentMode: "on" },
    { judgmentMode: null },
  ]) {
    await assert.rejects(
      p.api.preferences({ ...saved, ...bad }),
      /检查设置范围/,
    );
    assert.deepEqual(p.read(), saved);
  }
  await assert.rejects(p.api.preferences(original));
  await p.restart();
  verify(p.read(), false, "suggest");
  assert.equal(p.read().rev, saved.rev);
});
