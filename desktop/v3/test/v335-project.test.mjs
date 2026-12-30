import test from "node:test";
import assert from "node:assert/strict";
import {
  anchorEvent,
  materialize,
  restoredCases,
  adjudicate,
  parseVerification,
} from "../episode-consolidator.mjs";
import { promptVersion } from "../learning-access.mjs";
const focus = "如果站点停运，提醒服务必须暂停推送。";
const lead = "研发需求：";
const neighbor = "后台导入工单时，校验器显示文件大小。";
const source = lead + focus + neighbor;
function restore(text = source, quote = focus, extra = {}) {
  const events = [
    {
      eventId: "s",
      actor: "user",
      origin: "owner",
      at: 1748554195000,
      text,
      ...extra.event,
    },
  ];
  const job = {
    extractorVersion: promptVersion,
    jobId: "j",
    sessionKey: "s",
    workId: "w",
    projectId: "p",
    scanner: true,
    anchors: events.map(anchorEvent),
    ...extra.job,
  };
  job.cases = restoredCases(job, events);
  const start = Buffer.byteLength(text.slice(0, text.lastIndexOf(quote)));
  const pos = [start, start + Buffer.byteLength(quote)];
  const c = {
    index: 0,
    caseId: job.cases[0]?.caseId,
    quote: pos,
    action: pos,
    scope: "project",
    duration: "long",
    stance: "affirm",
    kind: "standard",
    projectBasis: "projectRule",
    perItem: true,
    ...extra.candidate,
  };
  return materialize(job, c, events);
}
const meta = { targetId: "a".repeat(64), page: 1, baseVersion: 1 };
function review(changes = {}) {
  return parseVerification(
    {
      ...meta,
      basis: "projectRule",
      complete: true,
      relation: "independent",
      horizon: "ongoing",
      operation: "support",
      support: ["c"],
      oppose: [],
      agrees: true,
      ...changes,
    },
    { ...meta, refs: ["c"], reviewMode: "compare" },
    true,
  );
}

const p = "装车单显示库区和货架。";
const q = "保养记录的保存期限为 3 年。";
const w = "设备离线时，巡检台显示上次上报时间。";
const a = "1、货位看板以可用容量为序。";
const rows = [
  [true, p, "配色听你的建议。" + p + "发货单隐藏内部成本。"],
  [true, q, q + "本项目的日报按日期归档。"],
  [true, w, "需求：" + w + "质检清单按日期分组。"],
  [true, a, "功能要求：\n" + a + "\n2、图标采用你推荐的配色。"],
  [true, "中转站点不展示成本。", "中转站点不展示成本。"],
  [
    true,
    "夜班时，装车单显示库区和货架。",
    "夜班时，装车单显示库区和货架。发货单隐藏内部成本。",
  ],
  [
    true,
    "待取件列表按到站时间分组。",
    "超时提醒暂时不做。待取件列表按到站时间分组。",
  ],
  [
    true,
    "发货单隐藏内部成本。",
    "夜班时，装车单显示库区和货架。发货单隐藏内部成本。",
  ],
  [false, p, "夜班要求如下：" + p + "发货单隐藏内部成本。"],
  [false, p, "暂时先做个演示。" + p],
  [false, p, p + "货架这一点先不定。"],
  [false, q, q + "到本月底为止。"],
  [false, p, "按照你的建议，" + p],
  [false, w, w + "应急巡检例外。"],
  [false, p, p + "这条我还没决定。"],
  [false, a, "以前的建议如下。" + a],
  [false, p, "以下两个都是例子。" + p + "发货单隐藏内部成本。"],
  [false, q, "试行期间，" + q],
  [false, "请检查货位看板的初始排序。", "请检查货位看板的初始排序。"],
  [
    false,
    "想在工单页面增加质检按钮。",
    "想在工单页面增加质检按钮。先做一个样例。",
  ],
];

for (const [accepted, line, owner] of rows) {
  test("T17 逐项 " + (accepted ? "保留 " : "拦截 ") + owner, () => {
    const value = restore(owner, line);
    const result = adjudicate(value, [], [review()]);
    if (accepted) {
      assert.equal(value.caseOnly, false, value.caseReason);
      assert.equal(result.maturity, "active");
      assert.equal(value.owner, owner);
      assert.equal(value.quote, line);
    } else {
      assert.equal(value.caseOnly, true, owner);
      assert.equal(result.operation, "unchanged");
    }
  });
}

const neighborSuggestion = "图标采用你推荐的配色。";
const duration = "巡检记录的保存期限为3年。";

test("T17 数值与项目有效期不同，推荐只限无关事项", () => {
  for (const value of ["3年", "3 年", "三年"]) {
    const statement = duration.replace("3年", value);
    const owner = neighborSuggestion + statement;
    const x = restore(owner, statement);
    assert.equal(x.projectReviewOnly, true);
    assert.equal(x.once, false);
    assert.equal(x.validUntil, null);
    assert.equal(x.referenceOnly, false);
    assert.equal(x.correction, false);
    assert.equal(x.independent, false);
    assert.equal(x.conditions.audience, "unknown");
    assert.equal(x.conditions.workType, "unknown");
    assert.equal(x.action, statement);
    assert.equal(adjudicate(x, [], [review()]).maturity, "active");
    for (const suffix of [
      "试行三年。",
      "截至2027年5月1日。",
      "只限本月。",
      "另有例外。",
      "这条撤回。",
      "这条仅供参考。",
    ]) {
      const denied = restore(owner + suffix, statement);
      assert.equal(denied.caseOnly, true, suffix);
    }
  }
});

test("T17 对同一对象的建议、授权、时限、疑问、未定和引用不得放行", () => {
  for (const prefix of [
    "保存期限采用你的建议。",
    "你的建议如下。",
    "听你的。",
    "按你的方案。",
    "客户已确认。",
    "我还没决定。",
    "本月试行。",
    "以下两项适用于夜班。",
    "仅适用本次。",
    "前提是设备启用。",
    "以下为设想。",
    "如果仓库断网，",
    "巡检记录暂时不做。",
    "以下都是我未同意的要求。",
    "今年。",
    "仅夜班：",
    "以下为例。",
    "据他所说，",
  ]) {
    const x = restore(prefix + duration, duration);
    assert.equal(x.caseOnly, true, prefix);
    assert.equal(adjudicate(x, [], [review()]).operation, "unchanged");
  }
  const text = neighborSuggestion + duration;
  for (const extra of [
    ...[
      { recommendationSeen: true },
      { exposed: true },
      { suggestion: true },
      { requiresApproval: true },
      { pasted: true },
      { questionId: "q" },
    ].map((event) => ({ event })),
    ...[
      { influenced: true },
      { scope: "work" },
      { duration: "once" },
      { pageRange: [0, Buffer.byteLength(neighborSuggestion)] },
      { stance: "reject" },
      { perItem: false },
      { questionLinked: true },
      { fragment: true },
      { optionHash: "opt" },
    ].map((candidate) => ({ candidate })),
    ...[{ extractorVersion: "episode-3.3.3" }, { recompute: true }].map(
      (job) => ({ job }),
    ),
  ])
    assert.equal(
      restore(text, duration, extra).caseOnly,
      true,
      JSON.stringify(extra),
    );
});

test("T17 所有项目事实和标准的每一页都要支持持续性，不能补写缺项", () => {
  for (const [kind, projectBasis, text] of [
    ["standard", "projectRule", "巡检列表默认按名称排序。"],
    ["fact", "projectFact", "本项目面向仓库管理员。"],
    ["standard", "projectRule", duration],
  ]) {
    const x = restore(text, text, { candidate: { kind, projectBasis } });
    assert.equal(x.caseOnly, false, text);
    const yes = review({ basis: projectBasis });
    assert.equal(adjudicate(x, [], [yes]).maturity, "active", text);
    for (const change of [
      { horizon: "single" },
      { horizon: "unclear" },
      { horizon: undefined },
      { relation: undefined },
      { relation: "limited" },
      { relation: "suggested" },
      { relation: "unclear" },
      { complete: false },
    ]) {
      const v = review({ basis: projectBasis, ...change });
      assert.equal(adjudicate(x, [], [yes, v]).operation, "unchanged", text);
    }
    assert.throws(() => review({ basis: projectBasis, horizon: "forever" }), {
      code: "format",
    });
  }
});

test("T17 新增参考只支持自身，不能写反例、改旧方向、扩展为跨工作票", () => {
  const owner = neighborSuggestion + duration;
  const current = restore(owner, duration);
  const old = { ...current, ref: "o1", caseId: "o", direction: "other" };
  assert.equal(current.projectReviewOnly, true);
  for (const changes of [
    { operation: "replace" },
    { operation: "conflict" },
    { operation: "limit" },
    { operation: "reject" },
    { operation: "unchanged" },
    { operation: "support", oppose: ["o1"] },
    { support: ["c", "o1"] },
  ]) {
    assert.equal(
      adjudicate(current, [], [{ ...review(), ...changes }]).operation,
      "unchanged",
    );
  }
  assert.equal(
    adjudicate(current, [old], [{ ...review(), unrelated: ["o1"] }]).operation,
    "unchanged",
  );
  const unbound = restore(owner, duration, { job: { projectId: null } });
  assert.equal(unbound.projectReviewOnly, true);
  assert.equal(unbound.referenceOnly, true);
  assert.equal(adjudicate(unbound, [], [review()]).maturity, "emerging");
  assert.equal(
    restore(
      neighborSuggestion + "请检查保存期限为3年。",
      "请检查保存期限为3年。",
    ).caseOnly,
    true,
  );
});

test("T17 编号列表允许无范围的标题，不能丢掉共用限制或别处撤回", () => {
  const list = "1、图标采用你推荐的配色。\n2、" + duration;
  for (const header of [
    "功能要求如下：",
    "下面还需要增加几个功能点：",
    "我还有以下两条要求：",
    "",
  ]) {
    const text = header + "\n" + list;
    for (const span of [duration, "2、" + duration]) {
      const v = restore(text, span);
      assert.equal(
        v.projectReviewOnly,
        true,
        header + span + " " + v.caseReason,
      );
      assert.equal(v.owner, text);
    }
  }
  for (const text of [
    "北方站点要求：\n" + list,
    "下面这些仅限夜班：\n" + list,
    "本次演示的功能点：\n" + list,
    "客户要求：\n" + list,
    list + "\n以上内容仅供举例。",
    list + "\n第二条先不定。",
    list + "\n刚才没有说。",
    list + "\n3、这条我撤回。",
    "1、巡检记录听你的建议。\n2、" + duration,
    "1、按你的建议。\n2、" + duration,
    Array.from(
      { length: 42 },
      (_, i) => i + 1 + "、图标采用你推荐的配色。",
    ).join("\n") +
      "\n43、" +
      duration,
  ])
    assert.equal(restore(text, duration).caseOnly, true, text.slice(0, 65));
});
test("T17 愿望、实现计划或没有事实陈述的标题不能发布为项目背景", () => {
  const candidate = { kind: "fact", projectBasis: "projectFact" };
  for (const text of [
    "本项目面向仓库管理员。",
    "仪表盘已部署在本地。",
    "这套系统用于记录温度。",
    "本项目的分拣单目前默认先列易碎件。",
  ]) {
    assert.equal(restore(text, text, { candidate }).caseOnly, false, text);
  }
  for (const text of [
    "计划使用本地账户。",
    "我想在仓库面板显示容量。",
    "我们想采用统一的表格。",
    "巡检记录的展示页面。",
    "需要使用国际单位制。",
    "仓库系统将会支持多语言。",
    "希望是一个供电系统。",
  ]) {
    const v = restore(text, text, { candidate });
    assert.equal(v.caseOnly, true, text);
    assert.equal(
      adjudicate(v, [], [review({ basis: "projectFact" })]).operation,
      "unchanged",
    );
  }
});

test("T17 不加邻句时，期限格式和同义字段均走同一只新增路径", () => {
  const forms = ["3年", "3 年", "三 年", " 3 年", " 3 个月", "30天"];
  const subjects = new Set();
  for (const unit of forms) {
    const q = "巡检记录的保存期限为" + unit + "。";
    const v = restore(q, q);
    assert.equal(v.projectReviewOnly, true, q);
    assert.equal(v.conditions.audience, "unknown");
    assert.equal(v.action, q);
    assert.equal(v.quote, q);
    subjects.add(v.topic);
  }
  assert.equal(subjects.size, 1);
  for (const s of [
    "巡检记录保留期限为5年。",
    "巡检记录留存时长为四年。",
    "巡检记录的保存周期设为1年。",
  ]) {
    const x = restore(s, s);
    assert.equal(x.projectReviewOnly, true, s);
    assert.ok(subjects.has(x.topic), s);
  }
  for (const s of [
    "试行3 年，巡检记录的保存期限为 3 年。",
    "巡检记录的保存期限为 3 年，暂定。",
    "巡检记录的保存期限为 3 年，有效至明年。",
    "巡检记录的保存期限为 3 年，仅限第一季度。",
    "巡检记录的保存期限为 3 年。",
  ]) {
    const c =
      s === "巡检记录的保存期限为 3 年。"
        ? { candidate: { perItem: false } }
        : {};
    assert.equal(restore(s, s, c).caseOnly, true, s);
  }
});

test("T17 编号列表前单独结束的其他对象建议与共享限定分开判断", () => {
  const qs = ["1、装车单显示库区和货架。", "2、发货单隐藏内部成本。"];
  for (const header of [
    "配色听你的建议。",
    "配色听你的建议。\n产品要求如下：",
    "图标采用你推荐的配色。",
    "仅在夜班执行以下两条。",
    "听你的建议。",
    "看板按你的建议。\n仅夜班：",
    "发货单和装车单听你的建议。",
    "按你的建议。",
    "北站要求。",
    "客户要求的配色听你的建议。",
    "对于夜班，配色听你的建议。",
    "仓库配色听你的建议。\n现在仅适用北站。",
  ]) {
    const ok = /^(?:配色听你|图标采用)/u.test(header);
    for (const q of qs) {
      const text = [header, ...qs].join("\n");
      const x = restore(text, q);
      assert.equal(!x.caseOnly, ok, header + q);
      if (ok) {
        assert.equal(x.owner, text);
        assert.equal(x.projectReviewOnly, true);
      }
    }
  }
});

test("T18 独立判读不能弥补明确的例外、转述、待选方案或缺少的序号对象", () => {
  const defaultRule = "运费单必须列明退回地址。";
  for (const [claim, owner] of [
    [
      defaultRule,
      "我只是复述一下供应商的要求。" + defaultRule + "我还没表态。",
    ],
    [defaultRule, "目前有两种写法。" + defaultRule + "我还没选。"],
    [defaultRule, "修改草稿。" + defaultRule + "等确认后再拍板。"],
    [defaultRule, defaultRule + "这行我还没核过。"],
    [defaultRule, defaultRule + "我记不清最后定了哪版。"],
    [defaultRule, "这两条都只管样品，其余另议。" + defaultRule],
    ["这批订单就走陆运。"],
    ["这趟破例，五人就发车。"],
    ["以后结算页只显示那一种货币。"],
    ["以后包装单按前一种方式打印。"],
  ]) {
    const x = restore(owner ?? claim, claim);
    assert.ok(x.caseOnly, owner ?? claim);
    assert.ok(!x.requireWitness && !x.projectReviewOnly, claim);
  }
});

test("T18 不能补证本人禁止学习、未决定、权限声明及带空格或全角的编号更正", () => {
  const claim = "园区报修台覆盖三栋楼。";
  const c = { kind: "fact", projectBasis: "projectFact" };
  for (const sentence of [
    "禁止学习。",
    "请不要从这里学习。",
    "结论未决。",
    "不准学习。",
    "Do not learn this.",
  ]) {
    const x = restore(claim + sentence, claim, { candidate: c });
    assert.ok(x.caseOnly && !x.requireWitness, sentence);
  }
  for (const sentence of [
    "我不允许助手读取项目目录。",
    "我授权助手删除工作区的文件。",
    "我不同意智能体查看个人文件。",
  ]) {
    for (const candidate of [c, {}])
      assert.ok(restore(sentence, sentence, { candidate }).caseOnly, sentence);
  }
  for (const seq of ["第1项", "第 1 项", "第　１ 项", "第 一 条", "第\t1 条"]) {
    const text = "1、" + claim + "\n2、" + seq + "改为覆盖两栋楼。";
    for (const quote of ["1、" + claim, claim])
      assert.ok(restore(text, quote, { candidate: c }).caseOnly, seq);
  }
});
test("T18 是否分离列表编号不改变只可新增参考的用途", () => {
  for (const neighbor of ["联系值班员。", "联系demo@example.invalid。"]) {
    const statement = "报修单按楼栋分组。";
    const text = "1、" + statement + "\n2、" + neighbor;
    for (const quote of ["1、" + statement, statement]) {
      for (const perItem of [true, false]) {
        const x = restore(text, quote, { candidate: { perItem } });
        assert.ok(
          x.caseOnly || (x.projectReviewOnly && x.contextReview),
          [quote, neighbor, perItem].join(" "),
        );
      }
    }
  }
});
test("T18 现状标题下的独立事实允许补证，目标不允许", () => {
  const claim = "园区报修台覆盖三栋楼。";
  const candidate = { kind: "fact", projectBasis: "projectFact" };
  for (const title of ["现状：", "项目现状：", "验收目标：", "明年规划："]) {
    const x = restore(
      title + "\n1、" + claim + "\n2、收费台设在南门。",
      claim,
      { candidate },
    );
    assert.equal(!!x.requireWitness, title.endsWith("现状："), title);
  }
});
