import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLearningPrompt, maskedPromptBytes } from "../learning-privacy.mjs";
import {
  anchorEvent,
  extractionPrompt,
  materialize,
  parseExtraction,
  parseVerification,
  restoredCases,
  splitExtraction,
  verificationPages,
} from "../episode-consolidator.mjs";

const line = "泊位列表默认按到港时间排序。";
const owner = (text, n) => ({
  actor: "user",
  text,
  eventId: "owner-" + n,
  origin: "owner",
  at: 1750000000000 + n,
});
function fixture(texts, page) {
  const events = texts.map(owner);
  const job = {
    jobId: "j",
    projectId: "p",
    workId: "w",
    sessionKey: "session",
    anchors: events.map(anchorEvent),
  };
  job.cases = restoredCases(job, events);
  page ??= splitExtraction(events, job.anchors, 8192).pages[0];
  const prompt = extractionPrompt(events, job.anchors, page);
  const controller = new AbortController();
  const masked = maskLearningPrompt(prompt, "extract", controller.signal, true);
  assert.equal(maskedPromptBytes(prompt, true), Buffer.byteLength(masked.text));
  const data = JSON.parse(masked.text.split("\n").at(-1));
  const receipt = (candidates) =>
    masked.restore({
      coverage: data.events.map((e) => e.ref),
      candidates,
      unreadableRefs: [],
    });
  const parse = (candidates) =>
    parseExtraction(receipt(candidates), job, events, page);
  const as = (c) => materialize(job, c, events);
  return { data, masked, receipt, parse, as, controller };
}
test("T10 新协议必须明确报告未读项，不能用旧字段或空值冒充已完整读取", () => {
  const f = fixture([line]);
  const base = { coverage: ["e0"], candidates: [] };
  for (const suffix of [
    {},
    { missing: [] },
    { unreadableRefs: null },
    { missing: [], unreadableRefs: [] },
  ]) {
    assert.equal(f.masked.restore({ ...base, ...suffix }), null);
  }
  assert.deepEqual(f.masked.restore({ ...base, unreadableRefs: ["e0"] }), {
    ...base,
    missing: ["e0"],
  });
  f.masked.dispose();
});

const candidate = (first, last = first, changes = {}) => ({
  answerRef: "e0",
  first,
  last,
  kind: "projectRule",
  duration: "long",
  stance: "affirm",
  scope: "project",
  action: null,
  reason: null,
  ...changes,
});

test("T10 位置穿过脱敏和原文解析，重复引文不再按第一个匹配定位", () => {
  const lead = "备注：📦，邮箱 a@example.org。";
  const f = fixture([lead + line + line]);
  const row = f.data.events[0];
  assert.equal(row.text, undefined);
  assert.equal(Object.keys(row.units).length, 5);
  assert.ok(!f.masked.text.includes("example.org"));
  assert.match(row.units["e0.3"], /⟦P:[\w-]{43}⟧/u);
  const { candidates, unverified } = f.parse([
    candidate("e0.5"),
    candidate("e0.4"),
    candidate("e0.5"),
  ]);
  assert.deepEqual(unverified, []);
  assert.equal(candidates.length, 2);
  const start = Buffer.byteLength(lead),
    size = Buffer.byteLength(line);
  assert.deepEqual(
    candidates.map((c) => c.quote),
    [
      [start + size, start + size * 2],
      [start, start + size],
    ],
  );
  assert.equal(f.as(candidates[0]).quote, line);
  assert.doesNotMatch(JSON.stringify(candidates), /泊位|example\.org|⟦P:/u);
  f.masked.dispose();
  assert.equal(f.masked.text, undefined);
  assert.throws(() => f.receipt([]));
});

test("T10 一段内的错误定位、伪造偏移、代号挪用不能破坏独立原句", () => {
  const f = fixture([
    "联系人是 a@example.org。" + line,
    "电话是 13800138000。",
  ]);
  const alias = f.data.events[1].units["e1.1"].match(/⟦P:[\w-]{43}⟧/u)[0];
  const reply = f.parse([
    candidate("e0.9"),
    candidate("e0.2", "e0.1"),
    candidate("e1.1"),
    candidate("e0.2", "e1.1"),
    candidate("e0.2", "e0.2", { ownerQuote: line }),
    candidate("e0.2", "e0.2", { start: 0, end: 20 }),
    candidate("e0.1", "e0.1", { action: alias }),
    candidate("e0.2", "e0.2", { reason: alias }),
    candidate("e0.2"),
  ]);
  assert.deepEqual(reply.unverified, [0]);
  assert.equal(reply.candidates.length, 1);
  assert.equal(f.as(reply.candidates[0]).quote, line);
  assert.equal(f.as(reply.candidates[0]).explicit, true);
  f.controller.abort();
  assert.equal(f.masked.text, undefined);
  assert.throws(() => f.receipt([]));
});

test("T10 只能选连续原文，同一处代号仅能被核对一次，不能去掉隐私对象", () => {
  const text = "导出清单，除 a@example.org 外，默认使用中文。";
  const f = fixture([text]);
  const { candidates, unverified } = f.parse([
    candidate("e0.1", "e0.3"),
    candidate("e0.1", "e0.3"),
  ]);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].quote, [0, Buffer.byteLength(text)]);
  assert.deepEqual(unverified, [0]);
  assert.equal(f.as(candidates[0]).caseReason, "privacy");
  f.masked.dispose();
});

test("T10 多字节页起点和前后空白按原始位置核实，不能借编号跳到前一页", () => {
  const prefix = line + "🧩。";
  const suffix = "  " + line + "  ";
  const f = fixture(
    [prefix + suffix],
    [
      {
        index: 0,
        start: Buffer.byteLength(prefix),
        end: Buffer.byteLength(prefix + suffix),
      },
    ],
  );
  const [c] = f.parse([candidate("e0.1")]).candidates;
  assert.equal(c.quote[0], Buffer.byteLength(prefix + "  "));
  assert.equal(f.as(c).quote, line);
  f.masked.dispose();
});

test("T10 同一引文的矛盾分类或动作禁止生效，分项选择互不干扰", () => {
  const f = fixture([line]);
  for (const other of [
    { kind: "projectFact" },
    { action: "按到港时间排序" },
    { stance: "reject" },
  ]) {
    const output = f.parse([
      candidate("e0.1"),
      candidate("e0.1", "e0.1", other),
    ]);
    assert.ok(output.candidates.length);
    for (const c of output.candidates)
      assert.equal(f.as(c).caseReason, "ambiguous");
  }
  f.masked.dispose();
});

test("T10 24条密集输入不让单次回包超载，长段落也按编号后的实际预算切页", () => {
  const texts = [
    ...Array(24).fill("好。"),
    "试验中：甲，乙，丙，丁。".repeat(90),
  ];
  const events = texts.map(owner);
  const anchors = events.map(anchorEvent);
  const { pages, withheld } = splitExtraction(events, anchors, 2048);
  assert.deepEqual(withheld, []);
  const rebuilt = events.map(() => "");
  for (const page of pages) {
    assert.ok(page.length >= 1 && page.length <= 6);
    const f = fixture(texts, page);
    assert.ok(Buffer.byteLength(f.masked.text) <= 2048);
    for (const e of f.data.events)
      rebuilt[Number(e.ref.slice(1))] += Object.values(e.units).join("");
    f.masked.dispose();
  }
  assert.deepEqual(rebuilt, texts);
});

test("T11 语义复核不声称项目权限；完整性缺失或试图改变模式均无效", () => {
  const candidate = {
    ref: "c",
    owner: line,
    quote: line,
    scope: "work",
    kind: "standard",
    reviewMode: "semanticOnly",
  };
  const targetId = "1".repeat(64);
  const [page] = verificationPages(candidate, [], targetId, 0, 8192);
  const masked = maskLearningPrompt(page.text, "verify", undefined, true);
  const projected = JSON.parse(masked.text.split("\n").at(-1));
  assert.equal(projected.candidate.scope, "work");
  assert.equal(projected.candidate.reviewMode, "semanticOnly");
  assert.equal(projected.candidate.projectBasis, undefined);
  const v = {
    targetId,
    baseVersion: 0,
    page: 1,
    operation: "create",
    agrees: true,
    basis: "projectRule",
    support: ["c"],
    oppose: [],
  };
  assert.equal(parseVerification(v, page, true).complete, false);
  assert.equal(
    parseVerification({ ...v, complete: true }, page, true).reviewMode,
    "semanticOnly",
  );
  assert.throws(() =>
    parseVerification({ ...v, reviewMode: "compare" }, page, true),
  );
  masked.dispose();
});
