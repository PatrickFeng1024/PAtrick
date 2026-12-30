import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../learning-comparison.mjs";
import { targetIdFor } from "../learning-association.mjs";
import { promptVersion } from "../learning-access.mjs";

const c = {
  kind: "standard",
  caseId: "current",
  topicHash: "format",
  quote: [0, 18],
};
const j = { jobId: "j", projectId: "p", extractorVersion: promptVersion };
const current = {
  scope: "project/p",
  topic: "导出列表",
  kind: "standard",
  conditions: { object: "report", audience: "internal", workType: "writing" },
};
const itemId = targetIdFor(current);
function old(results, fields = {}) {
  return {
    jobId: "old",
    state: "done",
    extracted: true,
    sessionKey: "session",
    projectId: null,
    extractorVersion: promptVersion,
    candidates: results.map((r, i) => ({
      ...c,
      scope: "project",
      caseId: r.caseId,
      index: i,
      quote: [20 * i, 20 * i + 18],
    })),
    results,
    ...fields,
  };
}
const confirmed = (caseId, projectId = "p") => ({
  caseId,
  opId: "op-" + caseId,
  itemId,
  maturity: "active",
  association: { projectId, opId: "op-" + caseId },
});
async function run(
  previous,
  { scope = current.scope, grant = true, valid = true } = {},
) {
  const observed = [];
  const ctx = { db: { get: () => undefined } };
  const results = await compare(
    ctx,
    j,
    c,
    { ...current, scope },
    new Map([["old", previous]]),
    () => true,
    async (row, other) => {
      observed.push(["review", row.projectId, other.caseId]);
      return { ...current, caseId: other.caseId };
    },
    async (row, stage) => {
      assert.equal(row, previous);
      if (!grant) throw Error("unauthorized read");
      observed.push([stage]);
      return [];
    },
    (row, result) => {
      assert.equal(row, previous);
      if (!valid) throw Error("binding changed");
      observed.push(["linked", result.caseId]);
    },
  );
  return { observed, refs: results.old.map((x) => x.caseId) };
}

test("T11 只有生效项目与当前目标都一致的旧结论可用于同一项目复核", async () => {
  const previous = old([
    confirmed("one"),
    { ...confirmed("old"), caseOnly: true, reason: "awaitingProject" },
    { ...confirmed("different"), itemId: "different" },
    {
      ...confirmed("other"),
      association: { projectId: "p", opId: "another-operation" },
    },
    confirmed("different-project", "other"),
    { caseId: "failed", reason: "notSupported", caseOnly: true },
    { caseId: "veto", reason: "review" },
  ]);
  const { observed, refs } = await run(previous);
  assert.deepEqual(refs, ["one"]);
  assert.deepEqual(observed, [
    ["verify"],
    ["linked", "one"],
    ["review", "p", "one"],
  ]);
  assert.equal(previous.projectId, null);
  await assert.rejects(run(previous, { grant: false }), /unauthorized read/);
  await assert.rejects(run(previous, { valid: false }), /binding changed/);
});

test("T11 已被否决、缺证、未完成和其他项目的旧提议不触发读正文", async () => {
  const rows = old([
    { ...confirmed("old"), caseOnly: true, reason: "awaitingProject" },
    { caseId: "no", operation: "unchanged", reason: "review" },
    { caseId: "unconfirmed", operation: "unchanged", reason: "unchanged" },
    confirmed("other", "other"),
  ]);
  rows.candidates.push({ ...c, caseId: "pending", scope: "project" });
  assert.deepEqual(await run(rows, { grant: false }), {
    observed: [],
    refs: [],
  });
});

test("T11 明确同意但无需改版的同项目旧例可比较，旧协议不能无授权重发", async () => {
  const earlier = old(
    [{ caseId: "first", operation: "unchanged", confirmedUnchanged: true }],
    { projectId: "p" },
  );
  const { refs } = await run(earlier);
  assert.deepEqual(refs, ["first"]);
  await assert.rejects(
    run({ ...earlier, extractorVersion: "episode-3.3.1" }, { grant: false }),
    { code: "protocol" },
  );
});
