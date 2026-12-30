import assert from "node:assert/strict";
import { test } from "node:test";
import {
  manualFollowup,
  repeatsQuestion,
  terminalQuestion,
} from "../chat-flow.mjs";

// Fixed synthetic development set. Exercise the host's route order.
const positives = [
  "提醒服务要暂停推送吗？",
  "需要更新目录吗？",
  "备份任务还需要保留吗？",
  "请确认交接表要先归档吗？",
  "通知应该延后发送吗？",
  "要继续吗？",
  "这份报告需重做吗?",
  "这次清单还要导出吗？",
  "需要继续处理吗？",
  "应该复核发货明细吗？",
  "要我改成按出发时间排序吗？",
  "行程清单需要标记状态吗？",
  "提醒状态已载入。\n要切换到夜间模式吗？",
  "提醒服务要暂停推送吗? ",
  "项目简介要用中文吗？",
  "这次应该把截图附上吗？",
];
const negatives = [
  "难道提醒服务要暂停推送吗？",
  "提醒服务不是要暂停推送吗？",
  "哪还需要继续处理吗？",
  "示例：提醒服务要暂停推送吗？",
  "进度：需要继续吗？",
  "> 这次还要导出吗？",
  "    需要保留吗？",
  "    \t要展示箭头吗？",
  "他说需要修改吗？",
  "他说：“需要回填吗？”",
  "测试问题：要恢复检查吗？",
  "他问需要更新目录吗？",
  "请原样复述这句话：需要继续吗？",
  "这还用问，要继续吗？",
  "已完成，无需回答。还需要继续吗？",
  "待办清单\n- 还需要更新吗？",
  "工具输出：需要采集吗？",
  "日志：需要更改吗？",
  "~~~txt\n需要回答吗？\n~~~",
  "~~~txt\n需要重试吗？",
  "这次需要重做。",
  "https://example.invalid/需要继续吗？",
  "问：备份还要保留吗？",
  "「是否核验」需要引号吗？",
  "他需要照顾吗？",
  "这是重要内容吗？",
  "原件主要靠邮寄吗？",
  "报表摘要正确吗？",
  "权限请求：需要启动程序吗？",
  "人员要给我授权吗？",
  "需要使用系统密码吗？",
  "不需要答，服务还需要暂停吗？",
  "需要更新吗？已经更新。",
  "确认一下，历史对话中有提到要更新吗？",
  "文件名是“清单要确认吗？”",
  "要删除所有文件吗？",
  "文本示意\n提醒服务要暂停推送吗？",
  "Q: 还需要翻译吗？",
  "先复述一下\n还需要继续吗？",
  "这里的要点清楚吗？",
];

test("only the original confirmation is routed automatically in the 16 action questions", () => {
  for (const text of positives) {
    const automatic = terminalQuestion(text);
    assert.equal(automatic, text.startsWith("请确认") ? text : undefined, text);
    assert.equal(
      automatic ?? manualFollowup(text),
      text.trimEnd().split("\n").at(-1),
      text,
    );
  }
});

function ignored(text) {
  assert.equal(terminalQuestion(text), undefined, text);
  assert.equal(manualFollowup(text), undefined, text);
}

test("neither route accepts the 40 synthetic counterexamples", () => {
  for (const text of negatives) ignored(text);
});

test("both routes reject examples, reported speech, rhetorical questions and code", () => {
  for (const ask of ["是否另存副本？", "需要另存副本吗？"]) {
    for (const prefix of [
      "例如：",
      "举例\n",
      "示例 ",
      "举个例子，",
      "【示例】",
      "**示例**：",
      "引述：",
      "原样输出：",
      "引用内容如下：\n",
      "系统日志：\n",
      "对方提问：",
      "以下是问题示例：\n",
      "反例\n",
      "问：",
      "原话：\n",
      "引用：\n",
      "用户问：",
      "她说",
      "请复述以下内容。\n",
      "无需回答。\n",
      "这还用问，",
      "难道",
      "哪还",
      "    ",
      " \t",
      "> ",
      "日志：",
      "进度：",
      "~~~text\n",
      "```\n",
    ])
      ignored(prefix + ask);
  }
  for (const text of [
    "示例：请确认是否保留。",
    "比如要不要再试一次？",
    "不就是要你选一个吗？",
    "是否继续还用问吗？",
    "这不就需要继续吗？",
    "这不应该继续吗？",
    "怎么会需要再问你吗？",
    "这还需要我问吗？",
    "要不要继续还用得着问吗？",
    "何苦再问是否继续？",
    "他问我要不要改标题？",
    "    请确认是否继续？\n- 是\n- 否",
    "Example: Should I continue?",
    "For example, which option would you choose?",
  ])
    ignored(text);
});

test("existing questions keep their original body and choices", () => {
  for (const text of [
    "请确认其他问题是否都解决了。",
    "请确认用户说明是否完整。",
    "请确认原文",
    "请确认以下示例",
    "请确认以下引用：\n- 甲\n- 乙",
    "请问哪里能查看结果？",
    "请确认。",
    "请确认是否保留示例？",
    "请确认格式，例如 CSV 或 TSV。",
    "请问是否需要我复述要求？",
    "请确认以下内容：\n- 灰色\n- 白色",
    "请问选哪一个？\nA. 中文\nB. 英文",
    "请选择：\n    1. 甲\n    2. 乙",
    "请确认引用格式是否正确？",
    "Which example should I use?",
    "Would you like to continue?",
    "Please confirm the language.",
    "Please confirm a format, for example CSV.",
    "What format?\n- CSV\n- JSON",
  ])
    assert.equal(terminalQuestion(text), text, text);
  for (const fence of ["~~~", "```"]) {
    assert.equal(
      terminalQuestion(
        fence + "text\n示例：请问哪项？\n" + fence + "\n请确认。",
      ),
      "请确认。",
    );
  }
});

test("an example or log introduces a prompt only in its own context", () => {
  for (const [ask, automatic] of [
    ["请问用哪种格式？", true],
    ["需要导出表格吗？", false],
  ]) {
    for (const label of [
      "例如：",
      "以下是一个示例。",
      "示例 2",
      "工具输出：",
      "日志：",
      "引用：",
    ]) {
      ignored(label + "\n" + ask);
    }
    for (const [prefix, visible] of [
      ["格式有很多，例如 CSV。\n", "格式有很多，例如 CSV。\n"],
      ["报告补充了一个例子。\n", "报告补充了一个例子。\n"],
      ["示例：导出表格。\n", "示例：导出表格。\n"],
      ["例如，表格可以导出为 CSV。\n\n", "例如，表格可以导出为 CSV。\n\n"],
      [
        "示例：这是演示内容。\n接下来需要决定格式。\n",
        "示例：这是演示内容。\n接下来需要决定格式。\n",
      ],
      ["例如：\n> 请问用哪种格式？\n", "例如：\n"],
      ["> 示例：请问是否继续？\n", ""],
      ["引用：示例\n", ""],
      ["日志：例如正在导出\n", ""],
      ["示例：\n```txt\n是否继续？\n```\n", "示例：\n"],
      ["~~~txt\n日志：难道还用问吗？\n~~~\n", ""],
    ]) {
      const text = prefix + ask;
      assert.equal(
        terminalQuestion(text),
        automatic ? visible + ask : undefined,
        text,
      );
      if (!automatic) assert.equal(manualFollowup(text), ask, text);
    }
  }
});

test("manual prompts are short plain action questions measured in UTF-16 units", () => {
  const last = "需要导出 PDF 吗？";
  const line = "图".repeat(86 - last.length) + last;
  const message = "🟡".repeat(212) + "\r\n" + line;
  assert.equal(message.length, 512);
  assert.equal(manualFollowup(message), line);
  assert.equal(manualFollowup("图" + message), undefined);
  assert.equal(manualFollowup("图" + line), undefined);
  assert.equal(manualFollowup("排版已完成。\r\n" + last + "  \r\n"), last);
  for (const text of [
    null,
    undefined,
    {},
    0,
    "",
    " ",
    "吗？",
    "需要吗？",
    "需要归档吗",
    "要归档吗？\n已归档。",
    "要归档吗？\n> 示例",
    "要归档吗？\n- 保留\n- 归档",
    "要归档吗？\n~~~\n要归档吗？",
  ]) {
    assert.equal(manualFollowup(text), undefined);
  }
});

test("noun compounds, labels, quoted text and sensitive actions do not create manual prompts", () => {
  for (const text of [
    "这项需求已完成吗？",
    "会谈纪要准确吗？",
    "提要涵盖了全部内容吗？",
    "材料齐全是必要条件吗？",
    "这份文件要素齐全吗？",
    "要求已经满足了吗？",
    "他应该休息吗？",
    "并不需要调整吗？",
    "1. 需要继续吗？",
    "B) 应该重新整理吗？",
    "- 要改名吗？",
    "【记录】需要继续吗？",
    "用例：\n需要重新整理吗？",
    "工具输出：\n需要继续吗？",
    "她提到需要改名吗？",
    "需要提供口令吗？",
    "要读取访问令牌吗？",
    "应该批准请求吗？",
    "要发送 API KEY 吗？",
    "需要提供 Token 吗？",
    "需要执行命令吗？",
    "需要转账吗？",
    "要清空历史记录吗？",
    "需要覆盖原文件吗？",
    "需要恢复出厂设置吗？",
  ])
    ignored(text);
});

test("a repeat must match the whole question or its own final line", () => {
  const previous = "简报要按周分组吗？";
  for (const text of [
    previous,
    "简报要按周分组吗",
    "简报要按周分组吗。",
    "已处理。\r\n简报要按周分组吗?  \n",
  ]) {
    assert.equal(repeatsQuestion(text, previous), true, text);
  }
  assert.equal(
    repeatsQuestion("补充说明。\n是否归档？", "初稿已完成。\n是否归档?"),
    true,
  );
  assert.equal(repeatsQuestion("请确认版本!", "请确认版本。"), true);
  assert.equal(repeatsQuestion("已完成。\n请确认版本。", "请确认版本："), true);
  assert.equal(
    repeatsQuestion("新进展。\n简报要按周分组吗？", "简报要按周分组吗"),
    true,
  );
  assert.equal(
    repeatsQuestion(
      "已核对。\n选哪种？\nA. 甲\nB. 乙",
      "选哪种？\r\nA. 甲\r\nB. 乙",
    ),
    true,
  );
  for (const text of [
    null,
    undefined,
    {},
    "",
    "这份" + previous,
    "简报不要按周分组吗？",
    "简报要按月分组吗？",
    previous + "\n是否归档？",
  ]) {
    assert.equal(repeatsQuestion(text, previous), false, text);
  }
  for (const other of [undefined, null, {}, "", "  ", "？", "按周分组吗？"]) {
    assert.equal(repeatsQuestion(previous, other), false);
  }
  assert.equal(
    repeatsQuestion("选哪个城市？\nA. 甲\nB. 乙", "选哪个项目？\nA. 甲\nB. 乙"),
    false,
  );
  assert.equal(
    repeatsQuestion("改标题吗？\n请确认。", "改正文吗？\n请确认。"),
    false,
  );
  assert.equal(
    repeatsQuestion("改标题吗？\nA. 明天？", "改正文吗？\nA. 明天？"),
    false,
  );
  assert.equal(repeatsQuestion("要更新 A 1 吗？", "要更新 A1 吗？"), false);
  assert.equal(repeatsQuestion("要更新 A1 吗？", "要更新 a1 吗？"), false);
});

test("T17 记录保存时长只交还本人，不扩大自动路由", () => {
  assert.equal(
    terminalQuestion("报表需要保留几个月？"),
    "报表需要保留几个月？",
  );
  for (const question of [
    "巡检记录保存多久？",
    "报表需要保留几周？",
    "工单留存几年?",
    "备份应归档多长时间？",
  ]) {
    assert.equal(terminalQuestion(question), undefined);
    assert.equal(manualFollowup(question), question);
  }
  for (const text of [
    "密码记录保存多久？",
    "授权信息保存多久？",
    "日志：巡检记录保存多久？",
    "巡检记录保存多久？三年。",
    "他说巡检记录保存多久？",
    "示例\n巡检记录保存多久？",
    "工具输出\n巡检记录保存多久？",
    "难道要保存多久？",
    "删除之后保留多久？",
    "巡检记录已经保存多久？",
    "    巡检记录保存多久？",
  ])
    ignored(text);
});
