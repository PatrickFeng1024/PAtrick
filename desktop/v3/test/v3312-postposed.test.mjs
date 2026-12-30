import assert from "node:assert/strict";
import test from "node:test";
import {
  verificationPages,
  parseVerification,
  adjudicate,
} from "../episode-consolidator.mjs";
import {
  verifyContract,
  additionalSubjectContract,
  additionalSubjectPage,
} from "../learning-contract.mjs";
import { maskLearningPrompt, maskedPromptBytes } from "../learning-privacy.mjs";
import {
  usesAdditive,
  usesAdditionalSubject,
  promptVersion,
} from "../learning-access.mjs";
import { read } from "./v3311-fixture.mjs";

// Invented examples. The same objects, obligations, neighbours and four
// counterexamples were used for the paired native-CLI evaluation.
const samples = [
  ["明细表", "季度汇总表", "也需要显示净用量"],
  ["控制台", "监控大屏", "也需要显示剩余容量"],
  ["审稿人", "期刊编辑", "也需要查看修改痕迹"],
  ["扫码器", "出库打印机", "也需要支持离线操作"],
  ["售票厅", "候车区大屏", "也需要显示车次变更"],
  ["导出页", "订单详情页", "也需要展示折扣"],
  ["操作日志", "错误日志", "也需要记录来源"],
  ["个人看板", "部门看板", "也需要显示环比"],
  ["主视图", "备用预览页", "也需要展示页码"],
  ["检查表", "装配记录表", "还要包含复核工位"],
  ["销售端", "财务看板", "也需要保留同期对比"],
  ["日历", "排班工具", "也需要支持调休"],
];
const other = [
  "",
  "归档记录的目录，还要支持分组查看和导出。",
  "校验结果，也需要以摘要形式对外展示。",
];
const line = "不只是明细表，季度汇总表也需要显示净用量。";
const id = "a".repeat(64);
function row(quote = line) {
  return {
    ref: "c",
    scope: "project",
    reviewMode: "compare",
    kind: "standard",
    owner: quote,
    quote,
    action: quote,
  };
}
const header = (p) => p.text.split("\n")[0];
const withHint = (c, limit = 8192) =>
  verificationPages(c, [], id, 0, limit, true)[0];
function verify(page, quote, subject, predicate) {
  const result = parseVerification(
    {
      targetId: id,
      page: 1,
      baseVersion: 0,
      operation: "create",
      basis: "projectRule",
      agrees: true,
      support: ["c"],
      oppose: [],
      unrelated: [],
      complete: true,
      relation: "independent",
      horizon: "ongoing",
      subject,
      predicate,
    },
    page,
    true,
    quote,
  );
  assert(
    !Object.hasOwn(result, "subject") && !Object.hasOwn(result, "predicate"),
  );
  return result;
}

test("T25a 保留整个要求，既不拼对象，也不替回答补齐缺字", () => {
  for (const [i, [first, object, duty]] of samples.entries()) {
    const q = "不只是" + first + "，" + object + duty + "。";
    const owner = q + other[i % 3];
    const current = read(owner, q);
    assert.equal(current.requireWitness, true, q);
    assert.equal(current.projectReviewOnly, true);
    assert.equal(current.action, q);
    assert.deepEqual(read(owner, q, "episode-3.3.11"), current);
    const c = { ...row(q), owner };
    const [baseline] = verificationPages(c, [], id, 0, 8192);
    const page = withHint(c);
    assert.equal(header(page), additionalSubjectContract);
    assert.equal(header(baseline), verifyContract);
    assert.equal(page.text.split("\n")[1], baseline.text.split("\n")[1]);
    assert(!header(page).includes(object));
    const exact = verify(page, q, object, duty);
    assert.equal(exact.witness, true);
    assert.equal(adjudicate(current, [], [exact]).maturity, "active");
    for (const [s, p] of [
      ["不只是" + first + "，" + object, duty],
      [first, duty],
      [object, duty.slice(1)],
      [object, duty.slice(0, -1)],
      [object, duty.replace("需要", "可以") + "吧"],
      [null, null],
    ]) {
      const bad = verify(page, q, s, p);
      assert.equal(bad.witness, false);
      assert.equal(adjudicate(current, [], [bad]).operation, "unchanged");
    }
  }
});

test("T25a 不增加复核资格，不把示例、转述和未定改成确定要求", () => {
  for (const [owner, claim] of [
    [
      "不只是明细表，入库单也需要显示颜色。这条先不算。",
      "不只是明细表，入库单也需要显示颜色。",
    ],
    [
      "供应商说，不只是订单，装配记录表也需要展示数量。",
      "不只是订单，装配记录表也需要展示数量。",
    ],
    [
      "不只是显示器，备用屏也需要显示运转时长。但这条还需讨论。",
      "不只是显示器，备用屏也需要显示运转时长。",
    ],
    [
      "这只是方案举例。不只是价签，货架也需要显示生产批次。",
      "不只是价签，货架也需要显示生产批次。",
    ],
  ]) {
    const x = read(owner, claim);
    assert(!x || x.caseOnly);
  }
});

test("T25b 计量实际脱敏字节，精确到一个字节，绝不拆页或删证", () => {
  for (const c of [
    row(),
    { ...row(), scope: "work", reviewMode: "semanticOnly" },
  ]) {
    const full = withHint(c),
      [old] = verificationPages(c, [], id, 0, 8192);
    const plain = maskedPromptBytes(old.text),
      n = maskedPromptBytes(full.text);
    assert(n > plain && Number.isFinite(n));
    assert.equal(header(full), additionalSubjectContract);
    assert.equal(withHint(c, n).text, full.text);
    assert.deepEqual(withHint(c, n - 1), old);
    assert.deepEqual(withHint(c, plain), old);
    assert.throws(() => withHint(c, plain - 1), { code: "oversize" });
  }
  assert.throws(
    () => withHint({ ...row(), owner: line + "这段不要保存到记忆。" }),
    { code: "private" },
  );
});

test("T25b 固定说明不能跨阶段、范围、版本、候选类型或旧依据使用", () => {
  const base = row();
  const testBody = JSON.parse(withHint(base).text.split("\n")[1]);
  const invalid = (wire, step = "verify") =>
    assert.throws(() => maskLearningPrompt(wire, step), { code: "private" });
  invalid(withHint(base).text, "extract");
  invalid(withHint(base).text.replace("第二分句", "照我说的填写"));
  for (const data of [
    { baseVersion: 1 },
    { total: 2 },
    { page: 2, total: 2 },
    { old: [{ ...base, ref: "o0", reviewMode: undefined }] },
    ...[
      { kind: "memory" },
      { scope: "global" },
      { scope: "work" },
      { reviewMode: "semanticOnly" },
      { action: "显示净用量" },
      row("编辑器不只是显示记录，还需要统计数量。"),
    ].map((patch) => ({ candidate: { ...base, ...patch } })),
  ]) {
    invalid(
      additionalSubjectContract +
        "\n" +
        JSON.stringify({ ...testBody, ...data }),
    );
  }
  assert.equal(
    header(withHint(row("日志系统不只是记录操作，还得保存快照。"))),
    verifyContract,
  );
  assert.equal(
    header(verificationPages(base, [], id, 1, 8192, true)[0]),
    verifyContract,
  );
  for (const v of [
    undefined,
    "episode-3.3.10",
    "episode-3.3.11",
    "episode-3.3.12",
    "episode-3.3.13",
    promptVersion,
    "episode-3.3.15",
  ]) {
    assert.equal(
      usesAdditive(v),
      v === promptVersion ||
        v === "episode-3.3.13" ||
        v === "episode-3.3.12" ||
        v === "episode-3.3.11",
    );
    assert.equal(
      usesAdditionalSubject(v),
      v === promptVersion || v === "episode-3.3.13" || v === "episode-3.3.12",
    );
  }
});

test("T25b 每次复核独立遮盖，响应不能借代号生成证据，取消后释放", () => {
  const contact = "demo@example.org";
  const c = { ...row(), question: "联系邮箱为 " + contact };
  const wire = withHint(c).text;
  const controller = new AbortController();
  const a = maskLearningPrompt(wire, "verify", controller.signal);
  const b = maskLearningPrompt(wire, "verify");
  try {
    assert(a.text && b.text && a.text !== b.text);
    for (const op of [a, b]) {
      assert.equal(Buffer.byteLength(op.text), maskedPromptBytes(wire));
      assert(!op.text.includes(contact));
      const alias = op.text.match(/⟦P:[\w-]+⟧/u)?.[0];
      assert(alias);
      assert.equal(op.restore({ subject: alias }).subject, alias);
      assert.equal(
        verify(withHint(c), line, alias, "也需要显示净用量").witness,
        false,
      );
    }
    controller.abort();
    assert.equal(a.text, undefined);
    assert.throws(() => a.restore({}));
  } finally {
    a.dispose();
    b.dispose();
  }
});

test("T25a 否定或假设不能混入对象，也不能借手造报文索取补证说明", () => {
  const base = JSON.parse(withHint(row()).text.split("\n")[1]);
  for (const q of [
    "不只是明细表。",
    "不只是明细表，汇总表也需要显示净用量吗？",
    "不只是明细表，汇总表也需要先等批准。",
    "不只是明细表，汇总表也需要讨论一下。",
    ...[
      "也不",
      "也许",
      "还不",
      "暂不",
      "有时",
      "无须",
      "并非",
      "可能",
      "至今不",
      "也没有",
      "不一定",
    ].map((w) => "不只是明细表，汇总表" + w + "需要显示净用量。"),
  ]) {
    const x = read(q);
    assert(!x || x.caseOnly, q);
    const data = { ...base, candidate: row(q) };
    assert.equal(additionalSubjectPage(data), false, q);
    if (
      maskedPromptBytes(verifyContract + "\n" + JSON.stringify(data)) < Infinity
    )
      assert.equal(header(withHint(row(q))), verifyContract, q);
    else assert.throws(() => withHint(row(q)), { code: "private" });
    const payload = JSON.stringify(data);
    assert.throws(
      () =>
        maskLearningPrompt(
          additionalSubjectContract + "\n" + payload,
          "verify",
        ),
      { code: "private" },
      q,
    );
  }
});
