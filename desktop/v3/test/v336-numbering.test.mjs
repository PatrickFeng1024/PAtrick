import { test } from "node:test";
import assert from "node:assert/strict";
import { originalNumber, projectTextRange } from "../learning-units.mjs";

const fact = "工坊排班台覆盖 3 个厂区。";
const rule = "工单完成时，通知栏显示处理人。";
const bytes = Buffer.byteLength;

function checkItem(before, marker, body, after, valid) {
  const text = before + marker + body + after;
  const lo = bytes(before);
  const hi = lo + bytes(marker + body);
  const selected = Object.freeze([lo, hi]);
  const content = Object.freeze([lo + bytes(marker), hi]);
  const result = projectTextRange(text, selected);
  if (valid) {
    assert.deepEqual(result, content, text);
    assert.equal(originalNumber(text, result), marker);
    assert.equal(
      originalNumber(text, result) +
        Buffer.from(text)
          .subarray(...result)
          .toString(),
      marker + body,
    );
  } else {
    assert.equal(result, selected, text);
    assert.equal(originalNumber(text, content), "", text);
  }
  assert.equal(originalNumber(text, selected), "");
  assert.equal(projectTextRange(text, content), content);
}

test("T18a 只移起点，按原字节回看编号及其后空白，不带标题、缩进或邻项", () => {
  checkItem("现状：\n", "1、", fact, "\n2、看板覆盖北区。", true);
  checkItem(
    "功能要求：\r\n  1、🧩报修单按楼栋分组。  \r\n  ",
    "2、\t　 ",
    rule,
    "  \r\n",
    true,
  );
  for (const sep of [".", ")", "）"]) {
    checkItem("1" + sep + " " + rule + "\n", "2" + sep + "  ", fact, "", true);
  }
});

test("T18a 与原有列表语境检查保持 40 项上限", () => {
  for (const count of [10, 40, 41]) {
    const before = Array.from(
      { length: count - 1 },
      (_, i) => `${i + 1}、看板显示${i}条记录\n`,
    ).join("");
    checkItem(before, count + "、 ", rule, "", count <= 40);
  }
});

test("T18a 单项、断号、重复、嵌套、同行、版号或小数有歧义时整组不动", () => {
  for (const tail of [
    "",
    "\n1、" + rule,
    "\n3、" + rule,
    "\n2. " + rule,
    "\n  2、" + rule,
    "\n2、",
    "\n2、  。",
    "\n2、3",
    "\n2、" + fact,
    "2、" + rule,
    "\n2、" + rule + "3、看板显示厂区。",
    "\n2、2.1 子任务",
    "\n2、（一）子任务",
    "\n2、另一个项目 ３、嵌套项",
    "\n2、阈值为 1.5。",
    "\n2、版本 v2.3 已发布。",
    "\n2、⟦P:masked⟧",
    "\n2、\ud800",
    "\n2、" + rule + "\n未编号的续行",
  ])
    checkItem("", "1、", fact, tail, false);
  checkItem("", "1.", "2 版本说明", "\n2.3 版本说明", false);
  checkItem("", "2、", fact, "\n3、" + rule, false);
});

test("T18a 标题限制、共享条件、跨项指代或按序号撤回保留原范围", () => {
  for (const prefix of [
    "仅做演示：\n",
    "明年规划\n",
    "夜班要求：\n",
    "客户要求：\n",
    "功能要求：",
  ]) {
    checkItem(prefix, "1、", fact, "\n2、" + rule, false);
  }
  for (const other of [
    "如第二项处理。",
    "按第 1 条执行。",
    "同上。",
    "照上面处理。",
    "见 1。",
    "前一项不适用。",
    "第一条撤回。",
    "以上均仅限本周。",
    "这两条只做演示。",
    "仅在夜班执行。",
    "仅本周有效。",
    "全部在夜班生效。",
    "第二条待定。",
  ]) {
    checkItem("", "1、", fact, "\n2、" + other, false);
    checkItem("1、" + other + "\n", "2、", rule, "", false);
  }
  checkItem("", "1、", fact, "\n2、" + rule + "\n第二条待定。", false);
});

test("T18a 逐字节穷举起止位置，只有整项可去编号，只有对应正文可回看编号", () => {
  const text = "1、甲🧩\n2、 乙";
  // Each tuple is [marker start, body start, end, literal marker] in UTF-8.
  const items = [
    [0, 4, 11, "1、"],
    [12, 17, 20, "2、 "],
  ];
  for (let lo = -1; lo <= bytes(text) + 1; lo++) {
    for (let hi = -1; hi <= bytes(text) + 1; hi++) {
      const range = [lo, hi];
      const item = items.find(([, , end]) => end === hi);
      const result = projectTextRange(text, range);
      if (item?.[0] === lo) assert.deepEqual(result, [item[1], hi]);
      else assert.equal(result, range);
      assert.equal(
        originalNumber(text, range),
        item?.[1] === lo ? item[3] : "",
      );
    }
  }
});

test("T18a 拒绝非法区间", () => {
  const text = "1、甲\n2、乙";
  for (const range of [[0, 7, 7], [4, "7"], [0.5, 7], null, undefined]) {
    assert.equal(projectTextRange(text, range), range);
    assert.equal(originalNumber(text, range), "");
  }
});
