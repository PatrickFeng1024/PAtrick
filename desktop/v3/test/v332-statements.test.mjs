import assert from "node:assert/strict";
import test from "node:test";
import {
  interpret,
  locateStatement,
  noDecision,
  productDefault,
  qualified,
} from "../learning-statements.mjs";
import { privacyRanges } from "../learning-privacy.mjs";

const at = Date.parse("2026-08-12T07:00:00Z");
const rule = "泊位列表默认按到港时间排序。";
const fact = "这个工具面向调度员。";
const email = "dispatch@example.invalid";
const bytes = Buffer.byteLength;

function examine(text, quote = text, basis = "projectRule", extra = {}) {
  const pos = text.lastIndexOf(quote);
  assert.ok(pos >= 0);
  const start = bytes(text.slice(0, pos));
  const candidate = {
    quote: [start, start + bytes(quote)],
    projectBasis: basis,
    kind: basis === "projectFact" ? "fact" : "standard",
    duration: "long",
    scope: "project",
    ...extra,
  };
  const part = locateStatement(
    text,
    candidate.quote,
    privacyRanges(text),
    basis,
  );
  const spec = interpret(part, candidate, at);
  const eligible =
    part.complete &&
    !part.private &&
    !spec.uncertain &&
    !spec.once &&
    !spec.suggested &&
    spec.explicit;
  return { part, spec, eligible, candidate };
}

test("T11 · 弱疑问有独立对象才送完整上下文复核，保留原文字节", () => {
  for (const [quote, tail, basis] of [
    [fact, "配色可能要改吗？", "projectFact"],
    [
      "隼翼是面向救援队的演练工具",
      "，能不能讲讲可能的实现方案？",
      "projectFact",
    ],
    ["这套系统用于记录温度", "。图标也许要换吗？", "projectFact"],
    [rule, "导航栏要不要调整？", "projectRule"],
    [rule.slice(0, -1), "。配色可能要改吗？", null],
  ]) {
    const text = "🚢。\n" + quote + tail;
    const { part, eligible } = examine(text, quote, basis);
    assert.ok(eligible, text);
    assert.equal(part.needsContext, true, text);
    assert.equal(part.text.replace(/。$/u, ""), quote.replace(/。$/u, ""));
  }
});

test("T11 · 同一对象、指代不清、无独立对象和反对不能用弱上下文放行", () => {
  for (const tail of [
    "可能不是这个人群。",
    "调度员可能不合适吗？",
    "面向谁还要再想想吗？",
    "调度员适合吗？",
    "你确定是调度员吗？",
    "是否真要服务调度员？",
    "能不能再说一下？",
    "目标用户可能要换吗？",
    "这个可能要改吗？",
    "能不能换掉它的配色？",
    "也许要改吗？",
    "真的合适吗？",
    "能不能重新考虑？",
    "配色可能要改，但我撤回前一句。",
    "配色可能只在本周调整吗？",
    "能不能按你的建议改配色？",
  ]) {
    const text = fact + tail;
    assert.equal(examine(text, fact, "projectFact").eligible, false, text);
  }
  for (const tail of [
    "到港时间可能不准确吗？",
    "可以调整排序吗？",
    "该列表的颜色需要改吗？",
    "你确定按到港时间排序吗？",
    "之前那条能不能改？",
    "能不能反过来？",
    "这样是否妥当？",
  ])
    assert.equal(examine(rule + tail, rule).eligible, false, tail);
});

test("T11 · 跨页、隔句的撤回、期限、否决、限定和隐私在本机生效", () => {
  const gap = "配色可能要改吗？" + "附注".repeat(1600) + "。";
  for (const basis of ["projectRule", null]) {
    for (const tail of [
      "撤回前面的要求。",
      "我否决这个决定。",
      "不要记住。",
      "前一条只是建议。",
      "按你推荐的方式排序。",
      "临时泊位除外。",
      "仅本次演示有效。",
      "需经确认后才生效。",
      "到 2027-03-01 为止。",
      "2026年12月31日前有效。",
      "限本周五前。",
      "只适用于夜班。",
      "否则改按编号。",
    ]) {
      const text = rule + gap + tail;
      assert.equal(examine(text, rule, basis).eligible, false, tail);
    }
    for (const prefix of [
      "以下是建议：",
      "本次演示：",
      "仅限本周：",
      "如果验收通过：",
      "以下是例外：",
      "截至 2026-11-30：",
      "以下只是草案：",
    ]) {
      const text = prefix + "\n" + "说明".repeat(1600) + "。\n" + rule;
      assert.equal(examine(text, rule, basis).eligible, false, prefix);
    }
    for (const text of [
      "只对 " + email + " 有效：\n" + rule,
      rule + gap + "除 " + email + " 外。",
    ])
      assert.equal(examine(text, rule, basis).part.private, true, text);
    assert.ok(examine(rule + "联系人是 " + email + "。", rule, basis).eligible);
  }
});

test("T11 · E909 无冒号的段首限定跨越 180 句，普通标题不限制后文", () => {
  const middle = "工作台左侧展示文档列表和操作记录。".repeat(180);
  assert.ok(bytes(middle) > 8192);
  for (const basis of ["projectRule", null]) {
    for (const title of [
      "本次演示",
      "本轮评审",
      "仅限试用",
      "有效至2026年9月1日",
      "以下为建议",
    ]) {
      const text = title + "\n" + middle + rule;
      const { eligible, part } = examine(text, rule, basis);
      assert.equal(part.complete, true, title);
      assert.equal(part.private, false, title);
      assert.equal(part.qualified, true, title);
      assert.equal(eligible, false, title);
    }
    for (const title of [
      "演示安排",
      "新增功能",
      "项目背景",
      "排序说明",
      "近期文档",
      "请检查导出功能",
    ]) {
      const text = title + "\n" + middle + rule;
      assert.ok(examine(text, rule, basis).eligible, title);
    }
  }
});

test("T11 · 标题可随原话保留，或只引正文，标题中的限定不可丢", () => {
  for (const title of ["新增功能：", "具体要求: ", "新要求："]) {
    const text = title + rule;
    for (const quote of [text, rule]) {
      const { part, eligible } = examine(text, quote);
      assert.ok(eligible, quote);
      assert.equal(part.text, quote);
    }
    assert.ok(examine(title + "\n" + rule, rule).eligible);
  }
  for (const title of [
    "本次演示：",
    "以下是建议：",
    "只在离线时：",
    "试行到2026-09-01：",
    "内部版：",
    "先不采用：",
    "尚未确认：",
    "可选功能：",
    "按上次的方案：",
  ]) {
    const text = title + rule;
    for (const quote of [text, rule])
      assert.equal(examine(text, quote).eligible, false, text);
  }
  const repeated = "以下是建议：" + rule + "🚢。" + rule;
  const first = bytes("以下是建议：");
  const part = locateStatement(
    repeated,
    [first, first + bytes(rule)],
    [],
    "projectRule",
  );
  assert.ok(part.qualified);
  assert.equal(
    locateStatement("🚢" + rule, [1, bytes("🚢" + rule)], [], "projectRule")
      .complete,
    false,
  );
});

test("T11 · 组合条件只能连同对象、否定和分支复核，不能简化为默认动作", () => {
  const whole =
    "新增通知中心，断网状态下如果出现超时，消息必须自动重试，否则只提醒一次。";
  for (const text of [
    whole,
    "增加收件箱，如果网络断开，草稿必须自动保存，否则不得缓存。",
    "新增面板，报警记录包含采集时间与当日数据，自动聚合事件。",
    "新增功能：若网络断开，消息必须自动重试，否则只提醒一次。",
    "新增需求：当网络断开时，消息必须自动重试，否则只提醒一次。",
    "通知默认按到达时间排序，如果来源缺失，则放到最后。",
  ]) {
    const { part, eligible, candidate } = examine(text);
    assert.ok(eligible, text);
    assert.equal(part.needsContext, true);
    assert.equal(part.text, text);
    assert.equal(qualified(text), true);
    assert.equal(productDefault(text), null);
    assert.equal(noDecision(text, candidate), false);
  }
  for (const quote of [
    "消息必须自动重试",
    "消息必须自动重试，否则只提醒一次。",
    "新增通知中心，断网状态下如果出现超时，消息必须自动重试",
    "否则只提醒一次。",
  ])
    assert.equal(examine(whole, quote).eligible, false, quote);
  const prohibition = "离线时，报告不得自动外发。";
  assert.ok(examine(prohibition).spec.negative);
  assert.equal(examine(prohibition, "报告不得自动外发。").eligible, false);
  assert.equal(
    examine(prohibition + "紧急演习除外。", prohibition).eligible,
    false,
  );
  for (const text of [
    "新增通知中心，默认重试。",
    "新增通知中心，如果超时，消息必须自动重试，否则。",
    "增加一个入口，检查默认设置。",
    "新增通知中心，建议消息必须自动重试。",
    "新增通知中心，这次消息必须自动重试。",
    "新增通知中心，消息必须自动重试，除非离线。",
  ])
    assert.equal(examine(text).eligible, false, text);
});

test("T11 · 多逗号的前项普通动作不限定新对象，真正的前提仍需保留", () => {
  for (const prefix of [
    "请先检查文档，汇总问题，整理截图，",
    "增加导航，调整布局，更新图标，",
    "检查控件，打开面板，记录结果，",
  ]) {
    const { part, eligible, candidate } = examine(prefix + rule, rule);
    assert.ok(eligible, prefix);
    assert.equal(part.needsContext, true);
    assert.equal(noDecision(prefix + rule, candidate), false);
  }
  for (const prefix of [
    "请先检查文档，仅在港口版，整理截图，",
    "如果运力不足，更新图标，",
    "截止到2026年10月1日，调整布局，",
    "按你的建议，打开面板，",
    "试运行阶段，检查控件，",
    "断网状态下，",
    "本次演示：增加导航，更新图标，",
  ])
    assert.equal(examine(prefix + rule, rule).eligible, false, prefix);
});

test("T11 · 纯检查和执行任务不因模型填写项目类型、动作或理由而建档", () => {
  for (const text of [
    "检查默认排序",
    "请检查默认排序的参数。",
    "检查列表默认按到港时间排序。",
    "验证默认选项。",
    "检查导出功能。",
    "打开默认视图。",
    "新增通知中心。",
    "增加默认选项。",
  ]) {
    for (const basis of ["projectRule", "projectFact", null]) {
      const { candidate } = examine(text, text, basis, { reason: [0, 3] });
      assert.ok(noDecision(text, candidate), text);
    }
  }
  const task = "检查默认排序";
  assert.ok(noDecision(task, examine(task, "默认排序").candidate));
  for (const text of [
    "这次导出按时间排序。",
    "这次先用旧版。",
    "按你推荐的方式排序。",
    "我选择第二个。",
    "检查完毕，决定改用新规则。",
    "本项目的分拣单目前默认先列易碎件。",
    rule,
  ])
    assert.equal(noDecision(text, examine(text).candidate), false, text);
});

test("T11 · 日期须能精确核验，过去、歧义及无效日期不能变成长期判断", () => {
  const limited = (s) =>
    examine(s + "内部文档统一用中文。", undefined, null, {
      duration: "limited",
    }).spec;
  for (const s of [
    "截至2026-10-01",
    "2026年10月1日前",
    "有效期至 2026-10-01",
    "至2026-10-01为止",
  ])
    assert.equal(limited(s).validUntil, Date.parse("2026-10-01"), s);
  for (const s of [
    "2026-02-30前",
    "到2025-10-01",
    "这个月的10号前",
    "本周五前",
    "从2026-09-01到2026-10-01",
    "2026-09-01后",
  ])
    assert.equal(limited(s).validUntil, null, s);
  for (const s of [
    "有效至2026-10-01",
    "到2026年10月1日为止",
    "本周五前",
    "试行期间",
  ])
    assert.equal(examine(s + rule).eligible, false, s);
});

test("T11 · 问题复用产品名或类别时按质疑焦点判断", () => {
  const claim = "星港是面向码头工人的排班工具";
  for (const tail of [
    "能不能讲讲星港在手机上可能的实现方案？",
    "排班工具的界面配色可能需要调整吗？",
    "能否结合星港的使用场景，先梳理排班工具的数据结构，考虑不同终端的部署成本，再讲讲可能的实现方案、选型依据，以及需要先做哪些验证？",
    "能不能先说明星港排班工具在手持设备上的交互方式，考虑不同网络状态，梳理数据模型和界面布局，估算可能的开发周期，复用现有模块，列出需要验证的关键步骤，再给几个实现方案作为可选的设计方向？",
  ]) {
    const { eligible, part } = examine(
      claim + "，" + tail,
      claim,
      "projectFact",
    );
    assert.ok(eligible, tail);
    assert.equal(part.needsContext, true);
  }
  for (const tail of [
    "星港可能要改名吗？",
    "星港真是面向码头工人的吗？",
    "目标人群可能不对吗？",
    "它需要再确认。",
    "用户可能要换吗？",
    "需经确认后才生效。",
    "能否解释一下？",
    "需要再讨论一下吗？",
    "可能要改为工程师吗？",
  ])
    assert.equal(
      examine(claim + "。" + tail, claim, "projectFact").eligible,
      false,
      tail,
    );
});

test("T11 · 前项的视图与新对象分开，后分句的行为可以沿用引文内的主语", () => {
  const lead =
    "界面调整：在巡检视图中增加表格，允许查看历次结果，调整工具栏顺序，";
  const quote =
    "设备告警记录完整保存巡检过程中采集的读数和现场说明，自动生成每日摘要。";
  const { eligible, part } = examine(lead + quote, quote);
  assert.ok(eligible);
  assert.equal(part.needsContext, true);
  assert.equal(part.text, quote);
  assert.equal(examine(lead + quote, "自动生成每日摘要。").eligible, false);
  const addition = "新增告警面板，" + quote;
  const combined = examine(addition);
  assert.ok(combined.eligible && combined.part.needsContext);
  assert.equal(noDecision(addition, combined.candidate), false);
  for (const prefix of [
    "仅在巡检视图中，",
    "一旦断网，",
    "在巡检结束后，",
    "只对夜班，",
    "按之前的约定，",
  ])
    assert.equal(examine(lead + prefix + quote, quote).eligible, false, prefix);
  const other = "任务列表默认按优先级排序。";
  assert.ok(
    examine(rule.slice(0, -1) + "，" + other, rule.slice(0, -1)).eligible,
  );
  for (const tail of [
    "按天分组。",
    "经确认才生效。",
    "并按编号排序。",
    "默认折叠详情。",
  ])
    assert.equal(
      examine(rule.slice(0, -1) + "，" + tail, rule.slice(0, -1)).eligible,
      false,
      tail,
    );
});

test("T11 · 多段条件允许完整复核，邻项普通场景不扩散到本项", () => {
  const title = "新增功能：";
  const body =
    "设备同步面板展示待传记录，按采集顺序排列，保留来源，如果连接中断，上传队列必须自动暂停，保存最新进度，在连接恢复后继续上传，否则保持在线，自动同步采集结果。";
  const next = "在设备视图中增加搜索栏，支持按标签查找设备。";
  for (const quote of [body, title + body]) {
    const text = title + body + next;
    const { part, eligible } = examine(text, quote);
    assert.ok(eligible, quote);
    assert.equal(part.text, quote);
    assert.equal(part.needsContext, true);
    assert.equal(qualified(quote), true);
    assert.equal(productDefault(quote), null);
    assert.equal(examine(text, quote.split("，否则")[0]).eligible, false);
    assert.equal(
      examine(text + "以上仅在试运行期间有效。", quote).eligible,
      false,
    );
  }
  const quote = body.slice(0, -1);
  for (const tail of [next, "巡检记录在历史面板显示。"]) {
    const { part, eligible } = examine(title + quote + "，" + tail, quote);
    assert.ok(eligible, tail);
    assert.ok(part.needsContext);
  }
});

test("T11 · 仅供参考限定独立辅助字段时保留主规则，指代主项或整句时拒收", () => {
  const primary = "以后巡检报告按工单号排序";
  const rule = primary + "，提交日期仅供参考。";
  const result = examine(rule, rule, null);
  assert.equal(result.eligible, true);
  assert.equal(result.part.text, rule);
  for (const tail of [
    "仅供参考",
    "本规则仅供参考",
    "以上仅供参考",
    "这列仅供参考",
    "所选字段仅供参考",
  ]) {
    const q = primary + "，" + tail + "。";
    assert.equal(examine(q, q, null).eligible, false, tail);
  }
  const self = "以后巡检报告按提交日期排序，提交日期仅供参考。";
  assert.equal(examine(self, self, null).eligible, false);
});

test("T11 · 日历的起始日是字段值，独立截止条件仍然有效", () => {
  const q = "以后日历一律将周日作为每周的第一天。";
  assert.equal(examine(q, q, null).eligible, true);
  for (const value of [
    "周日之前改好日历。",
    "只到下周一有效，" + q,
    "本周五前，" + q,
    q + "仅限本周。",
  ]) {
    assert.equal(examine(value, value, null).eligible, false, value);
  }
});
