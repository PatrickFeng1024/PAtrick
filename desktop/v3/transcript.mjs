// Presentation only. Keep the stored transcript and the next turn byte-for-byte intact.
const str = (x) => (typeof x === "string" ? x : "");
const array = (x) => (Array.isArray(x) ? x : []);
const join = (xs, separator = "\n") =>
  array(xs).map(str).filter(Boolean).join(separator);
const object = (x) => x && typeof x === "object" && !Array.isArray(x);

// Show only a complete prefix of a top-level string during a streamed reply.
// Do not interpret an inner object or a string inside a code sample as a reply.
function prefix(s) {
  const field = /\s*"(\w+)"\s*:\s*/y;
  const literal = /"(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/y;
  let i = 1;
  while (i < s.length) {
    field.lastIndex = i;
    const match = field.exec(s);
    if (!match) break;
    literal.lastIndex = field.lastIndex;
    const value = literal.exec(s);
    if (!value) break;
    if (["plan", "question", "result"].includes(match[1])) {
      try {
        return JSON.parse(value[0] + '"').replace(/[\uD800-\uDBFF]$/, "");
      } catch {
        break;
      }
    }
    if (s[literal.lastIndex] !== '"') break;
    i = literal.lastIndex + 1;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i++] !== ",") break;
  }
  return "";
}

export function transcript(text, by, { streaming = false, en = false } = {}) {
  const incoming = by === "Codex" || by === "Antigravity";
  const original = { body: text, markdown: incoming, fields: [] };
  if (!incoming && by !== "PAtrick") return original;
  const s = text
    .trim()
    .replace(/^\x60{3}(?:json)?\s*/i, "")
    .replace(/\x60{3}$/, "")
    .trim();
  if (!s.startsWith("{")) {
    if (streaming && /^(\x60{1,3}(j(s(o(n)?)?)?)?)?$/i.test(text.trim()))
      return { ...original, body: "" };
    return original;
  }
  let x;
  try {
    x = JSON.parse(s);
  } catch {
    return { ...original, body: streaming ? prefix(s) : text, markdown: false };
  }
  const fields = [];
  const add = (zh, english, value) => {
    if (str(value)) fields.push([en ? english : zh, value]);
  };
  const message = (body, markdown = false) => ({
    body,
    markdown,
    fields,
    wrapped: true,
  });
  if (!incoming) {
    if (
      str(x.ownerText) &&
      str(x.scope?.operation) &&
      Array.isArray(x.context)
    ) {
      add("目录", "Folders", join(x.scope.directories, " · "));
      add("范围", "Scope", x.scope.operation);
      add("分工", "Assignment", x.allocation);
      add(
        "随附记忆与标准",
        "Memories and rules",
        join(
          x.context.map((c) => c?.text),
          "\n\n",
        ),
      );
      add("独立作答", "Independent answer", x.independent);
      add("联网调研", "Web research", x.webResearch);
      add(
        "可用 Agent",
        "Available agents",
        join(
          array(x.capabilities).map((c) => join([c?.agent, c?.scope], " · ")),
        ),
      );
      return message(x.ownerText);
    }
    if (
      str(x.step) &&
      Number.isSafeInteger(x.stepNumber) &&
      Array.isArray(x.approvedWriteTargets)
    ) {
      add("目标", "Goal", x.goal);
      add(
        "可修改目录",
        "Writable folders",
        join(x.approvedWriteTargets, " · ") || (en ? "Read only" : "只读"),
      );
      add(
        "随附文件",
        "Files",
        join(array(x.materials?.files ?? x.materials).map((f) => f?.path)),
      );
      add("先前答复", "Earlier answers", join(x.ownerAnswers));
      add(
        "上一步结果",
        "Previous results",
        join(
          array(x.previousResults).map((r) => r?.text),
          "\n\n",
        ),
      );
      return message(
        (en ? "Step " + x.stepNumber : "第 " + x.stepNumber + " 步") +
          " · " +
          x.step,
      );
    }
    if (
      x.operation === "compare-alternatives" &&
      str(x.question) &&
      object(x.sources)
    ) {
      add("比较维度", "Criteria", join(x.axes, " · "));
      for (const [key, value] of Object.entries(x.sources))
        add(key, key, value);
      return message(x.question);
    }
    return original;
  }
  if (x.status === "completed" && str(x.result)) {
    add("变更文件", "Changes", join(array(x.patches).map((p) => p?.path)));
    return message(x.result, true);
  }
  if (
    (x.status === "needs_input" && str(x.question)) ||
    (Array.isArray(x.candidates) && !x.status)
  ) {
    const options = x.status ? array(x.options) : x.candidates;
    for (const choice of options) {
      if (!object(choice)) {
        add("选项", "Option", choice);
        continue;
      }
      add("方案", "Option", choice.title);
      add("优点", "Pros", join(choice.pros));
      add("缺点", "Cons", join(choice.cons));
      add("依据", "Source", join([choice.source, choice.quote], " · "));
      add("反证", "Counterevidence", choice.counterevidence);
      add("待验证", "Unverified", choice.unknown);
      add("指令", "Instruction", choice.instruction);
    }
    if (x.status) return message(x.question, true);
    if (fields.length || !options.length)
      return message(
        options.length
          ? en
            ? "Alternatives"
            : "方案比较"
          : en
            ? "No candidates returned"
            : "未返回候选方案",
      );
  }
  if (!x.status && Array.isArray(x.steps)) {
    x.steps.forEach((step, i) => {
      if (str(step?.task))
        add(
          i + 1 + " · " + join([step.agent, step.model], " / "),
          i + 1 + " · " + join([step.agent, step.model], " / "),
          step.task,
        );
    });
    if (fields.length || str(x.plan))
      return message(str(x.plan) || (en ? "Plan" : "工作计划"), true);
  }
  return { ...original, markdown: false };
}
