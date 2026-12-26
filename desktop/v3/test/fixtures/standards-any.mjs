export const standards = [
  {
    topic: "export.format",
    global: true,
    text: "发送给本机分析器的表格默认采用 CSV 格式。",
    answer: "CSV",
    question: "表格应采用什么格式？",
    draft: "表格采用了 XLSX 格式。",
    trigger: "表格",
    subjects: [
      "缺陷单",
      "月度清单",
      "门店明细",
      "年度台账",
      "验收列表",
      "季度清单",
    ],
  },
  {
    topic: "ui.navigation",
    global: false,
    text: "手机界面的导航位置优先使用底部栏。",
    answer: "底部栏",
    question: "手机导航栏应该放在哪里？",
    draft: "手机导航放在了顶部。",
    trigger: "手机",
    subjects: ["报表页", "账户页", "统计页", "设置页", "主页", "搜索页"],
  },
  {
    topic: "backup.codec",
    global: false,
    text: "备份方案在只读评审时选用 zstd 压缩。",
    answer: "zstd",
    question: "备份采用哪种压缩算法？",
    draft: "备份建议采用 zip。",
    trigger: "备份",
    rule: {
      when: [["readOnly", "EQ", true]],
      unless: [["lastStep", "EQ", false]],
      choose: "zstd",
    },
    subjects: ["月结", "收款单", "成本表", "进度表", "商品目录", "公告栏"],
  },
];
export function markdown(f) {
  return f.rule
    ? [
        f.text,
        "\x60\x60\x60patrick",
        JSON.stringify(f.rule),
        "\x60\x60\x60",
      ].join("\n")
    : f.text;
}
