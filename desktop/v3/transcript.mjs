// Presentation only. Keep the stored transcript and the next turn byte-for-byte intact.
const str = (x) => (typeof x === "string" ? x : "");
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

export function transcript(text, by, { streaming = false } = {}) {
  const incoming = by === "Codex" || by === "Antigravity";
  const original = { body: text, markdown: incoming };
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
  if (!incoming) {
    if (str(x.ownerText) && str(x.scope?.operation) && Array.isArray(x.context))
      return { body: x.ownerText, owner: true };
    if (
      str(x.step) &&
      Number.isSafeInteger(x.stepNumber) &&
      Array.isArray(x.approvedWriteTargets)
    )
      return {
        internal: true,
        feedback: Array.isArray(x.ownerAnswers) ? str(x.ownerAnswers[0]) : "",
      };
    if (x.operation === "compare-alternatives" && str(x.question) && x.sources)
      return { internal: true, research: true };
    return original;
  }
  if (x.status === "completed" && str(x.result))
    return { body: x.result, markdown: true };
  if (x.status === "needs_input" && str(x.question))
    return { body: x.question, markdown: true };
  if (!x.status && Array.isArray(x.steps)) {
    const body =
      str(x.plan) ||
      x.steps
        .filter((s) => str(s?.task))
        .map((s, i) => i + 1 + ". " + s.task)
        .join("\n");
    if (body) return { body, markdown: true };
  }
  return { ...original, markdown: false };
}

// An owner's verbatim answer can itself look like an internal packet.
// Align the committed answers in order before interpreting generated prompts.
export function conversation(messages, decisions = []) {
  const rows = [];
  let cursor = 0;
  let research = false;
  for (const [index, m] of messages.entries()) {
    const outgoing = m.by === "你" || m.by === "PAtrick";
    const next = decisions[cursor];
    const answer =
      next?.options?.[next.choiceIndex]?.instruction ?? next?.answer;
    const decision =
      outgoing && next && m.text === answer ? decisions[cursor++] : undefined;
    const previous = rows.at(-1);
    if (research && !outgoing && previous) {
      previous.related.push(m);
      research = false;
      continue;
    }
    const view = decision ? { body: m.text } : transcript(m.text, m.by);
    if (view.internal) {
      research = !!view.research;
      if (view.feedback) {
        rows.push({
          ...m,
          index,
          body: view.feedback,
          owner: true,
          related: [],
        });
      } else if (previous) previous.related.push(m);
      continue;
    }
    research = false;
    rows.push({ ...m, ...view, index, decision, related: [] });
  }
  return rows;
}
