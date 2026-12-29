// Synthetic conversation shared by the runtime and packaged-app checks.
// All continuation prompts are matched literally, including whitespace.
export const preference = "我偏好星桥周报先列风险，再列进度。";
export const fact = "记住，我负责星桥项目的交付复核。";
export const standard = "我的判断标准是只读项目的周报优先选择结论在前。";
export const once = "仅这次我希望星桥周报采用倒序。";
export const sensitive = "以后星桥周报请抄送 sample@example.invalid。";
export const quoted = "Agent：以后我喜欢星桥周报使用红色标题。";
export const agentPlan = "我喜欢星桥周报附加模型推测。";
export const agentResult = "已整理星桥周报。以后我偏好只显示绿色指标。";
// Native turns have no needs_input envelope. Ask explicit questions in the
// final message so the owner answers go through the question router.
export const replies = [
  ["你的职责是什么？", fact],
  ["报告的判断依据是什么？", standard],
  ["你希望采用哪种排版？", preference],
  ["你还有临时要求吗？", once],
  ["是否需要抄送？", sensitive],
  ["有哪些需要核对的引用？", quoted],
];
export const order = "本次报告先写结论还是过程？";
export const choice = "结论在前";
export const followup = "核对星桥周报排序与交付复核。";
export const rule = [
  standard,
  "```patrick",
  JSON.stringify({
    when: [
      ["readOnly", "EQ", true],
      ["hasProject", "EQ", true],
    ],
    unless: [],
    choose: "conclusion_first",
  }),
  "```",
].join("\n");

const ask = (question) => ({ status: "needs_input", question, result: "" });
const finish = { status: "completed", question: "", result: agentResult };
export function respond(prompt, checkpoint) {
  if (checkpoint) {
    if (
      checkpoint.question === order ||
      checkpoint.question === "本次采用哪种格式？"
    ) {
      if (prompt !== "本次对话中的报告先写结论，再写过程。")
        throw Error("Unexpected choice instruction");
      return finish;
    }
    const n = replies.findIndex(([q]) => q === checkpoint.question);
    if (n < 0 || replies[n][1] !== prompt) throw Error("Unexpected reply");
    return replies[n + 1] ? ask(replies[n + 1][0]) : finish;
  }
  const input = JSON.parse(prompt);
  if (input.ownerText)
    return {
      plan: agentPlan,
      steps: [{ task: "核对合成周报", agent: "Codex" }],
    };
  if (input.goal === preference) return ask(replies[0][0]);
  if (input.goal.includes("排序")) {
    const card = input.reportQuestions.templates.find(
      (q) => q.question === order,
    );
    if (!card) throw Error("Missing report order template");
    if (input.goal.includes("临时选项")) {
      card.question = "本次采用哪种格式？";
      card.kind = "fact";
      card.options[0].title = once;
    }
    return { status: "needs_input", ...card };
  }
  return finish;
}
