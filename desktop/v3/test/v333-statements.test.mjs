import assert from "node:assert/strict";
import test from "node:test";
import {
  contextReviewEligible,
  interpret,
  locateStatement,
} from "../learning-statements.mjs";

const rule = "行程清单默认按出发时间排序。";
const conditional = "如果站点停运，提醒服务必须暂停推送。";
const before = "提交采购清单时，核算表展示货物来源，其中数量按仓库汇总。";
const after = "后台导入工单时，校验器显示文件大小。";

function examine(quote, left = "", right = "") {
  const text = left + quote + right;
  const lo = Buffer.byteLength(left);
  const candidate = {
    quote: [lo, lo + Buffer.byteLength(quote)],
    projectBasis: "projectRule",
    scope: "project",
    duration: "long",
    kind: "standard",
    stance: "affirm",
  };
  const part = Object.freeze(
    locateStatement(text, candidate.quote, [], candidate.projectBasis),
  );
  const spec = Object.freeze(interpret(part, candidate, Date.UTC(2026, 7, 12)));
  const review = contextReviewEligible(text, candidate, part, spec);
  return { part, spec, review };
}

test("T13 · 不改变旧的定位和解释，独立的触发动作可交完整语境复核", () => {
  for (const [quote, left, right] of [
    [conditional, "研发需求：", after],
    [rule, before],
    [rule, "夜班交接时，派单台显示值班人。"],
    [rule, "🧭。\n" + before + "\n", "\n" + after],
    [conditional, before, after],
  ]) {
    const { part, spec, review } = examine(quote, left, right);
    assert.equal(part.text, quote);
    assert.equal(part.qualified, true);
    assert.equal(spec.uncertain, true);
    assert.equal(spec.explicit, true);
    assert.equal(review, true, left + quote + (right ?? ""));
  }
});

test("T13 · 标题放在选段内、行首或上一行，范围和立场不能丢", () => {
  for (const [expected, titles] of [
    [
      true,
      [
        "功能描述：",
        "产品需求：",
        "研发需求：",
        "项目规则: ",
        "设计说明：",
        "具体要求：",
      ],
    ],
    [
      false,
      [
        "以下仅为设想：",
        "北方站点要求：",
        "夜间功能描述：",
        "北部需求：",
        "特定用户适用范围：",
        "功能提议：",
        "仅限试用：",
      ],
    ],
  ]) {
    for (const title of titles) {
      assert.equal(examine(conditional, title, after).review, expected, title);
      assert.equal(
        examine(conditional, title + "\n", after).review,
        expected,
        title,
      );
      assert.equal(
        examine(title + conditional, "", after).review,
        expected,
        title,
      );
    }
  }
  for (const title of ["北部", "夜间", "外部用户要求", "功能提议"])
    assert.equal(
      examine(conditional, title + "\n", after).review,
      false,
      title,
    );
});

test("T13 · 按字节取完整条件、默认动作和禁令，任一分支不得落在选段外", () => {
  const condition = "如果归档时发现记录与已登记的版本不一致，";
  const action = "校对面板默认展示新旧两版的差异，保留原始记录及其来源";
  const ban = "，禁止编辑人员覆盖已归档的内容，否则允许继续提交变更。";
  const whole = condition + action + ban;
  const { review, spec } = examine(whole, "功能描述：", after + before);
  assert.ok(review && spec.negative && spec.explicit);
  assert.equal(examine(action + ban, condition).review, false);
  assert.equal(examine(condition + action, "", ban).review, false);
  assert.equal(examine(condition, "", action + ban).review, false);
  assert.equal(examine(condition + "\n" + action + ban).review, false);
  assert.equal(examine("如果站点停运，禁止推送。").review, false);
  assert.equal(
    examine("如果站点停运，提醒服务禁止推送。", before).review,
    true,
  );
});

test("T13 · 长操作以逗号结束时核对新主语，未完条件和共用前提仍拦截", () => {
  const lead =
    "操作面板：打开目录，" +
    "查看本地文档的生成时间、修改时间和处理状态，".repeat(7) +
    "导入文件时，检查器显示校验结果，其中大小按字节统计，";
  const quote = "站内广播默认播报两次。";
  assert.ok(examine(quote, lead).review);
  assert.equal(examine("默认播报两次。", lead).review, false);
  for (const prefix of [
    "本次演示\n",
    "夜班设置如下。",
    "批量导入时，",
    "批量导入时，\n",
    "仅限夜班。派单台显示值班人。",
    "以下两项仅限夜班。\n" + before,
    "如果验收通过：\n" + before,
    "以下仅为设想。" + before,
    "截至本周五。\n" + before,
    "按你的建议，",
    "如果运力不足，更新图标，",
    lead + "批量导入时，",
    "导入时，未审核的，",
    "批量导入时，查看来源，",
  ])
    assert.equal(examine(quote, prefix, after).review, false, prefix);
});

test("T13 · 持续的产品行为可以没有默认字样，任务、疑问和转述不补权", () => {
  for (const quote of [
    "夜班交接时，派单台显示值班人。",
    "核算表展示货物来源。",
    "编辑区支持多行输入。",
    "归档列表按日期分组。",
    "编辑器保存光标位置。",
  ]) {
    const { spec, review } = examine(quote);
    assert.equal(spec.explicit, false);
    assert.equal(review, true, quote);
  }
  for (const quote of [
    "请先检查默认排序。",
    "生成默认报表。",
    "帮我整理行程清单。",
    "本次演示用默认排序。",
    "行程清单默认按出发时间排序吗？",
    "是否默认按出发时间排序。",
    "它默认按出发时间排序。",
    "行程清单按上述方式自动排序。",
    "我不接受行程清单默认按出发时间排序。",
    "建议行程清单默认按出发时间排序。",
    "客户说行程清单默认按出发时间排序。",
    "行程清单目前默认按出发时间排序。",
    "行程清单默认设置已经改变。",
    "行程清单默认按出发时间排序，除非航班延误。",
    "若停运，默认暂停播报。",
    "讨论一下列表显示方式。",
    "该项默认按出发时间排序。",
  ])
    assert.equal(examine(quote, before).review, false, quote);
});

test("T13 · 隔句的例外、时限、撤回和补充仍按整条输入检查", () => {
  for (const limit of [
    "但救援站点例外。",
    "这条先不定。",
    "只在试运行期间有效。",
    "以上只是举例。",
    "行程清单仅限夜班使用。",
    "按你推荐的方式排序。",
    "这条我撤回。",
    "我不同意。",
    "如果航班延误，行程清单默认按到达时间排序。",
    "出发时间是否合适？",
    "先别定。",
    "它在夜间，按班次汇总。",
    "如果是夜班，不允许录入。",
  ]) {
    assert.equal(examine(rule, before, limit).review, false, limit);
    assert.equal(
      examine(rule, before, after + "\n" + limit).review,
      false,
      limit,
    );
  }
  const stem = rule.slice(0, -1);
  for (const tail of [
    "？",
    "，并按仓库分组。",
    "，并且保留标签，按日期分组。",
    "，否则按名称排序。",
    "，但仅限白天。",
  ])
    assert.equal(examine(stem, before, tail).review, false, tail);
});

test("T13 · 建议和疑问须区分对象，不能按引文搜索错用第一次出现的位置", () => {
  const quote = "出库表显示货物来源。";
  for (const left of [
    "采用你推荐的配色。",
    "整体配色按你的建议。",
    "导航栏要不要调整？",
  ])
    assert.ok(examine(quote, left, after).review, left);
  for (const left of ["按他们推荐的方式排序。", "行程清单的排序合适吗？"])
    assert.equal(examine(rule, left, after).review, false, left);
  const stem = quote.slice(0, -1);
  const gap = "，并保留操作时间。🛶。\n";
  assert.equal(examine(stem, "", gap + quote).review, false);
  assert.equal(examine(stem, stem + gap, "。").review, true);
  assert.equal(examine(quote, "", "批量导入时，" + quote).review, false);
});
