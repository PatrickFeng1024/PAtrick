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
import { noDecision } from "../learning-statements.mjs";
import { originalNumber } from "../learning-units.mjs";
const first = "温度计超过上限时，蜂鸣器响两声";
const second = "座位图沿舞台方向排列";
function restore(text, quote, extra = {}) {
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
  const start = Buffer.byteLength(text.slice(0, text.indexOf(quote)));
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
  return {
    row: materialize(job, c, events),
    skip: noDecision(text, c),
    number: originalNumber(text, pos),
  };
}

function accept(
  row,
  subject = "座位图",
  predicate = "沿舞台方向排列",
  patch = {},
) {
  const target = { targetId: "h", baseVersion: 0, page: 1 };
  const v = parseVerification(
    {
      ...target,
      operation: "create",
      basis: "projectRule",
      horizon: "ongoing",
      relation: "independent",
      complete: true,
      agrees: true,
      support: ["c"],
      oppose: [],
      unrelated: [],
      subject,
      predicate,
      ...patch,
    },
    { ...target, refs: ["c"], reviewMode: "semanticOnly" },
    true,
    row.requireWitness ? row.quote : undefined,
  );
  return adjudicate(row, [], [v]);
}
test("T20a 完整独立的条件邻项不要求句号或业务动词", () => {
  for (const marker of ["、", ". ", "）"])
    for (const eol of ["\n", "\r\n"])
      for (const punctuation of ["", "。"])
        for (const reverse of [true, false]) {
          const lines = reverse ? [second, first] : [first, second];
          const list = [
            "项目要求：",
            ...lines.map((s, i) => String(i + 1) + marker + s + punctuation),
          ].join(eol);
          const { row: x, skip, number } = restore(list, second + punctuation);
          assert.equal(skip, false);
          assert.ok(number);
          assert.equal(x.quote, second + punctuation);
          assert.equal(x.caseOnly, false, list);
          assert.equal(x.projectReviewOnly, true);
          assert.equal(x.requireWitness, true);
          assert.equal(x.action, x.quote);
          assert.equal(x.owner, list);
          assert.equal(accept(x).maturity, "active");
          for (const patch of [
            { complete: false },
            { horizon: "single" },
            { relation: "limited" },
            { basis: "projectFact" },
            { subject: "蜂鸣器" },
            { predicate: "排列在上面" },
            { operation: "replace" },
          ])
            assert.notEqual(
              accept(x, undefined, undefined, patch).maturity,
              "active",
            );
        }
});
test("T20a 边界不等于意图，不能把普通任务、半截话或共用限制当作独立邻项", () => {
  for (const before of [
    "演示阶段：\n1. " + first,
    "1. 如果本轮复核通过",
    "1. 只有主管验收",
    "1. 座位图收费时，座位图位置跟着旋转",
    "1. 如果有余位，按以下要求",
    "1. 清单有条件才成立",
    "1. 先用预览版，后面的规则再决定",
    "1. 这些先试试",
    "1. 第一项未通过",
    "1. 等负责人明确意见再做",
    "1. 未经批准",
    "1. 仅限开放日",
    "1. 根据他的建议",
    "1. 你同意以下条件吗",
    "1. 前三天使用",
  ]) {
    const msg = before + "\n2. " + second;
    const { row } = restore(msg, second);
    assert.equal(row.caseOnly, true, before);
  }
});
test("T20b 为什么、要不要和问号均先按原话判定，不能用肯定的两轮模型产出绕过", () => {
  for (const statement of [
    second + "？",
    second + "?",
    second + "吗",
    "要不要" + second,
    "为什么" + second,
    "能否" + second,
    "座位图默认按门牌排序？",
    "报修台覆盖三个区域？",
  ]) {
    for (const list of [
      statement,
      "1. " + statement + "\n2. 清空构建目录",
      "1. " + first + "\n2. " + statement,
    ]) {
      for (const candidate of [
        {},
        { projectBasis: "projectFact", kind: "fact" },
        { projectBasis: undefined },
      ]) {
        const { row } = restore(list, statement, { candidate });
        assert.equal(row.caseOnly, true, statement);
        assert.notEqual(row.requireWitness, true);
        assert.notEqual(row.contextReview, true);
      }
    }
  }
});
test("T20b 即使模型把动作标为长期项目要求或附理由，纯操作也不建档", () => {
  for (const op of [
    "清空构建目录",
    "清理构建缓存",
    "部署到预览环境",
    "帮我检查打包结果",
    "删除签收记录",
    "导出报表",
    "提交到远程仓库",
    "复制工程文件",
    "重启本地程序",
    "安装最新客户端",
    "运行单元测试",
    "备份构建项目",
    "请把构建目录清空",
  ]) {
    for (const s of [op, "2. " + op]) {
      const text = "1. " + second + "\n2. " + op;
      const { row, skip } = restore(text, s);
      assert.equal(skip, true, s);
      assert.equal(row.caseOnly, true, s);
    }
  }
});
test("T20b 真正的选择与持续禁止仍有意义，不能当作操作丢弃", () => {
  for (const statement of [
    "以后列表导出前必须隐藏内部编号。",
    "工单列表禁止显示处理人。",
    "本次选择按地区分组，暂不更改默认。",
    "下载按钮默认隐藏。",
  ]) {
    assert.equal(restore(statement, statement).skip, false, statement);
  }
});
test("T20c 旧协议和项目事实不新增资格，原协议形状仍可辨识", () => {
  const text = "1. 气球贴着圆弧升起\n2. " + second;
  const old = restore(text, second, {
    job: { extractorVersion: "episode-3.3.6" },
  });
  assert.equal(old.row.caseOnly, true);
  assert.equal(restore(text, second).row.requireWitness, true);
  for (const candidate of [
    { perItem: false },
    { pageRange: [0, Buffer.byteLength(text)] },
    { scope: "global" },
    { kind: "fact", projectBasis: "projectFact" },
    { stance: "uncertain" },
    { duration: "once" },
    { influenced: true },
  ]) {
    assert.notEqual(
      restore(text, second, { candidate }).row.requireWitness,
      true,
    );
  }
});
test("T20c 含代号、共享私密限定或来源不能确认时不得走结构补证", () => {
  for (const prefix of [
    "1. 这个工作只给小组 a@example.com 查看",
    "1. 邮箱 a@example.com 接收目录",
    "1. 代号 ⟦P:mistyped⟧ 还没确定",
  ]) {
    assert.notEqual(
      restore(prefix + "\n2. " + second, second).row.requireWitness,
      true,
    );
  }
  const list = "1. " + first + "\n2. " + second;
  assert.notEqual(
    restore(list, second, { event: { origin: "agent" } }).row.requireWitness,
    true,
  );
});

test("T20 私密条件、反问或撤销不能在换行时被截掉", () => {
  const choice = "本项目以后内部文档一律用简体中文。";
  for (const ending of [
    "本规则只给 a@example.com 用。",
    "本规则不予通过。",
    "是否可行？",
    "这是练习题。",
    "前面的约定不再生效。",
  ]) {
    for (const lineBreak of ["\n", "\r\n"]) {
      const raw = choice + lineBreak + ending;
      for (const candidate of [
        {},
        { projectBasis: undefined, kind: "standard" },
      ]) {
        assert.equal(
          restore(raw, choice, { candidate }).row.caseOnly,
          true,
          ending,
        );
      }
    }
  }
});
test("T20 双换行字节只能给完整项目行补证，不能新增全局、记忆或投票", () => {
  const x = "本项目以后内部文档一律用简体中文。";
  for (const msg of [x + "\r\n明天继续。", "1. " + x + "\r\n2. " + second]) {
    for (const candidate of [
      { scope: "global" },
      { projectBasis: "projectFact", kind: "fact" },
      { projectBasis: undefined },
      { kind: "choice", projectBasis: undefined },
      { pageRange: [0, Buffer.byteLength(msg)] },
    ]) {
      assert.equal(restore(msg, x, { candidate }).row.caseOnly, true);
    }
  }
});
test("T20 整单限制、否决和题干必须阻断所有项目入口", () => {
  for (const s of [
    "本清单无效",
    "如果通过验收，本清单才会生效",
    "我否决本清单。",
    "判断题",
    "这些要求不能作为标准",
    "此清单尚未生效",
    "以下两项需要复核后才能执行",
    "这一组不生效",
  ]) {
    for (const rule of [second, "工单列表默认按时间排序。"]) {
      for (const lineBreak of ["\r\n", "\n"]) {
        const msg = "1. " + s + lineBreak + "2. " + rule;
        assert.equal(restore(msg, rule).row.caseOnly, true, s + " / " + rule);
      }
    }
  }
});
test("T20 操作名称也会是主语，持续禁止和产品状态不按一次命令处理", () => {
  for (const line of [
    "导出记录禁止显示姓名。",
    "删除按钮隐藏。",
    "导出按钮放在底部。",
    "移动端沿屏幕边缘展示。",
    "备份记录不得覆盖手改内容。",
  ]) {
    const r = restore(line, line);
    assert.equal(r.skip, false, line);
    assert.equal(r.row.caseOnly, false, line);
  }
});

test("T20 一次保存与长期保存期限分开，操作名称不吞掉时间依据", () => {
  const ambiguous = "导出报告保存一年。";
  const one = restore(ambiguous, ambiguous);
  assert.equal(one.skip, false);
  assert.equal(one.row.caseReason, "once");
  const clear = "导出报告的保存期限为 1 年。";
  const x = restore(clear, clear);
  assert.equal(x.skip, false);
  assert.equal(x.row.projectReviewOnly, true);
});
test("T20 两项都能核对，条件仍绑定第一项，不能拆掉触发", () => {
  for (const eol of ["\r\n", "\n"]) {
    for (const rev of [false, true]) {
      const lines = rev ? [second, first] : [first, second];
      const list = lines.map((x, i) => String(i + 1) + ". " + x).join(eol);
      const x = restore(list, first).row;
      assert.equal(x.caseOnly, false);
      assert.equal(x.action, first);
      assert.equal(x.projectReviewOnly, true);
      assert.equal(restore(list, "蜂鸣器响两声").row.caseOnly, true);
    }
  }
});

test("T20 后文撤回、暂缓或缩小同一项时不能保留无条件版本", () => {
  const a = "计时器到点响三声";
  for (const amendment of [
    "暂缓给计时器配置到点响铃",
    "计时器到点响三声的功能暂缓上线",
    "静音款的计时器免于到点响三声的要求",
    "演练期间计时器无需响三声",
    "室外的计时器不必响三声",
    "便携版计时器不受响三声的限制",
    "取消计时器到点响三声的设计",
    "不采用计时器到点响三声的方案",
    "计时器到点响三声还要讨论",
    "上一项暂缓实施",
  ]) {
    for (const punct of ["", "。"]) {
      const msg = "1. " + a + punct + "\n2. " + amendment + punct;
      for (const candidate of [
        {},
        { projectBasis: undefined },
        { projectBasis: "projectFact", kind: "fact" },
      ]) {
        assert.equal(
          restore(msg, a + punct, { candidate }).row.caseOnly,
          true,
          amendment,
        );
      }
    }
  }
});
test("T20 讨论、尚待决定、暂缓实施本身也不是长期规则", () => {
  for (const x of [
    "仅脚轮的直径留待讨论",
    "仅地垫的宽度尚待决定",
    "仅提手长度留待商定",
    "暂缓实施计时器到点响三声的功能",
    "计时器响铃的提案尚待评估",
  ]) {
    for (const text of [
      x,
      "1. " + second + "\n2. " + x,
      "1. " + x + "\n2. " + second,
    ]) {
      assert.equal(restore(text, x).row.caseOnly, true, x);
    }
  }
});
test("T20 名称开头的等字不构成共同前置条件", () => {
  const a = "等候时间牌每五分钟更新预计等待时长";
  for (const lines of [
    [a, second],
    [second, a],
  ]) {
    const text = "1. " + lines[0] + "\n2. " + lines[1];
    for (const line of lines)
      assert.equal(restore(text, line).row.caseOnly, false, line);
  }
});

test("T20 祈使语气和处置句不能借编号变为产品约定", () => {
  for (const cmd of [
    "把周一的签到表导出一份",
    "把昨晚的照片按时间排好",
    "给这份周报套一层底色",
    "算一算上个月的工时",
    "查查昨天哪辆车晚点",
    "截一张当前的水位图",
    "打印一下金属板报价",
    "单独播放刚录好的那段音频",
    "调出北区上个月的停机记录",
    "剪掉开头那两秒空白",
  ]) {
    for (const text of [
      "1. " + second + "\n2. " + cmd,
      "1. " + cmd + "。\n2. " + second + "。",
      cmd,
    ]) {
      const x = restore(text, cmd);
      assert.equal(x.skip, true, cmd);
      assert.equal(x.row.caseOnly, true, cmd);
    }
  }
  for (const x of [
    "修复档案页提供照片对照",
    "把手表面不得喷漆",
    "每次把文件存成两份",
    "工单列表禁止显示处理人",
    "列表只显示昨天的数据",
    "本次选择把工时表发给本人",
  ]) {
    assert.equal(restore(x, x).skip, false, x);
  }
});
test("T20 缩小范围、反向修改与只在特定条件生效要回查其他行", () => {
  const x = "窑炉监控页显示温度差";
  for (const tail of [
    "窑炉监控页只在试烧时显示温度差",
    "窑炉监控页仅用于巡检",
    "窑炉监控页的这项操作不予保留",
    "窑炉监控页去掉温度差，改为只显示压力",
    "窑炉监控页在新版本中不显示温度差",
  ]) {
    const text = "1. " + x + "\n2. " + second + "\n3. " + tail;
    assert.equal(restore(text, x).row.caseOnly, true, tail);
  }
  for (const claim of [
    "计时器需不需要提示音还在评估中",
    "门锁旋钮的直径还没敲定",
    "亮度要持续几秒，还得等测试结束才能定",
  ]) {
    assert.equal(
      restore("1. " + second + "\n2. " + claim, claim).row.caseOnly,
      true,
      claim,
    );
  }
});

test("T20 数量和时间参数不是一次操作，后续限制需要有自己的明确对象", () => {
  const a = "计时器显示秒数";
  for (const eol of ["\n", "\r\n"])
    for (const dot of ["", "。"])
      for (const reverse of [false, true]) {
        for (const [line, next, ok] of [
          ["每张订单只生成一份", second, true],
          ["月榜按上个月的积分排列", second, true],
          [a, "门禁屏不显示访客姓名", true],
          [a, "原设计不予保留", false],
          [a, "便携款只在通电时生效", false],
          [a, "还在评估中", false],
          [a, "通电时计时器不必显示秒数", false],
        ]) {
          const msg = (reverse ? [next, line] : [line, next])
            .map((s, i) => String(i + 1) + ". " + s + dot)
            .join(eol);
          const { skip, row } = restore(msg, line + dot);
          assert.equal(skip, false, msg);
          assert.equal(row.caseOnly, !ok, msg);
          if (ok) assert.equal(row.projectReviewOnly, true, msg);
        }
      }
  for (const text of [
    "工单昨天已完成",
    "预览窗有一张当前照片",
    "项目刚刚上线",
    "把蓝色作为主题色",
    "把手沿柜门下缘排列",
    "每张订单生成一份",
    "门禁放行后提示一下",
  ])
    assert.equal(restore(text, text).skip, false, text);
});

test("T20 单独命令不建档，确有关联选项的回答仍要核对原题", () => {
  const s = "清空构建目录";
  assert.equal(restore(s, s).skip, true);
  const x = restore(s, s, {
    candidate: {
      kind: "choice",
      projectBasis: undefined,
      optionHash: "option",
      questionLinked: true,
    },
  });
  assert.equal(x.skip, false);
  assert.equal(x.row.caseOnly, true);
});
test("T20 新增证据须有明确断言，不能只靠序号、动作或时间", () => {
  for (const s of [
    "在这块木板上试印一下",
    "用这批砂石算一下运费",
    "挑几份样图出来",
    "退回到验收前的那一步",
    "上个月的名册给我看",
    "水位尺该做多高还拿不准",
    "曲面板装不装托架",
    "水泵规格还没定",
    "关于琴盒的夹层，还要再商量",
  ]) {
    const list = "1. " + second + "\n2. " + s;
    assert.equal(restore(list, s).row.caseOnly, true, s);
  }
  for (const s of [
    "墙面空调配有独立温度计",
    "月榜按上个月的积分排列",
    "修复工作台配有独立灯带",
    "楼梯灯随环境亮度变化",
  ]) {
    const list = "1. " + second + "\n2. " + s;
    const x = restore(list, s);
    assert.equal(x.skip, false, s);
    assert.equal(x.row.caseOnly, false, s);
    assert.equal(x.row.projectReviewOnly, true, s);
  }
});
test("T20 同一对象后文另有说明，即使隔了一行也不能忽略修订", () => {
  const policy = "供水阀接近上限时关闭";
  for (const note of [
    "供水阀低压模式下不自动关闭",
    "室外供水阀只在维护时关闭",
    "供水阀改成手动控制",
    "供水阀先报警，管理员决定是否关闭",
  ]) {
    const list = "1. " + policy + "\n2. " + second + "\n3. " + note;
    assert.equal(restore(list, policy).row.caseOnly, true, note);
  }
});
