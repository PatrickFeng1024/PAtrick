// Display only. The original payload remains the source of truth for copy,
// approval and subsequent turns. Only adapters' final replies may wrap a packet.
const str = (x) => (typeof x === "string" ? x : "");
const agent = (x) => x === "Codex" || x === "Antigravity";
const internal = Object.freeze({ body: "", internal: true });
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// A frame is cumulative. Bound per-frame work even for huge patches and
// malformed input. The committed message is always projected in full.
const limit = 64 * 1024;
function completeChars(s) {
  const cut = s.search(/[\uD800-\uDFFF]/u);
  return cut < 0 ? s : s.slice(0, cut);
}

// Track JSON boundaries, not field-like substrings inside values. Only close
// a top-level string after its last complete escape. Let JSON.parse validate
// all earlier fields, including arrays of patches, options or steps.
function prefix(s) {
  let depth = 1,
    value = false,
    end = 1,
    quote = "";
  const escape = /\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/y;
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"' && s.charCodeAt(j) >= 32) {
        if (s[j] !== "\\") j++;
        else {
          escape.lastIndex = j;
          if (!escape.test(s)) break;
          j = escape.lastIndex;
        }
      }
      if (depth === 1 && value) {
        end = j;
        quote = '"';
      }
      if (s[j] !== '"') break;
      i = j;
    } else if (c === "[" || c === "{") {
      if (++depth > 32) break;
    } else if (c === "]" || c === "}") {
      if (--depth < 1) {
        // Never extract the first object out of mixed prose or a JSONL log.
        if (!/^\s*\x60{0,3}$/.test(s.slice(i + 1))) return "";
        break;
      }
    } else if (depth === 1 && c === ":") value = true;
    else if (depth === 1 && c === ",") {
      end = i;
      value = false;
      quote = "";
    }
  }
  const x = parse(s.slice(0, end) + quote + "}");
  if (!x || transport(x)) return "";
  if (x.status === "needs_input") return str(x.question);
  if (x.status === "completed")
    return "result" in x ? str(x.result) : str(x.question) || str(x.plan);
  return x.status === undefined ? str(x.plan) : "";
}

const transport = (x) =>
  [
    "type",
    "method",
    "event",
    "role",
    "step_type",
    "tool_info",
    "tool_name",
    "tool_calls",
  ].some((k) => Object.hasOwn(x, k));

function packet(x) {
  if (x.status === "completed") return str(x.result);
  if (x.status === "needs_input") return str(x.question);
  if (
    x.status !== undefined ||
    !Array.isArray(x.steps) ||
    !x.steps.length ||
    x.steps.length > 12 ||
    !x.steps.every((s) => agent(s?.agent) && str(s.task).trim()) ||
    (x.plan !== undefined && typeof x.plan !== "string")
  )
    return "";
  return str(x.plan).trim()
    ? x.plan
    : x.steps.map((s, i) => i + 1 + ". " + s.task).join("\n");
}

function codexMessage(item) {
  if (
    !item ||
    (item.role != null && item.role !== "assistant") ||
    (item.phase != null && item.phase !== "final_answer") ||
    item.moderation?.moderated ||
    ["hide", "block"].includes(item.moderation?.display?.mode)
  )
    return "";
  if (item.type === "agentMessage" || item.type === "agent_message")
    return str(item.text) || str(item.message);
  if (
    item.type === "message" &&
    item.role === "assistant" &&
    Array.isArray(item.content)
  )
    return item.content
      .filter((c) => c?.type === "output_text")
      .map((c) => str(c.text))
      .join("");
  return "";
}

// undefined means unrelated JSON. Empty means a recognized non-answer event,
// available through View original but never displayed as assistant prose.
function envelope(x, by) {
  if (by === "Antigravity") {
    if (
      x.event === "step_update" ||
      x.event === "init" ||
      (x.status === "ERROR" && x.error)
    )
      return "";
    if (
      x.event === "result" ||
      (x.status === "SUCCESS" &&
        (typeof x.response === "string" || x.structured_output))
    ) {
      const r = x.event ? x.result : x;
      if (
        r?.status !== "SUCCESS" ||
        r.error ||
        r.error_code ||
        (r.num_turns != null && r.num_turns !== 1)
      )
        return "";
      return (
        str(r.response) ||
        (typeof r.structured_output === "object" ? r.structured_output : "")
      );
    }
  }
  if (by === "Codex") {
    if (x.method === "turn/completed") {
      const t = x.params?.turn;
      if (t?.status !== "completed" || t.error || !Array.isArray(t.items))
        return "";
      const final = t.items.findLast(
        (i) =>
          i?.type === "agentMessage" &&
          (i.phase === "final_answer" || i.phase == null),
      );
      return codexMessage(final);
    }
    if (
      x.method === "item/completed" ||
      x.method === "rawResponseItem/completed"
    )
      return codexMessage(x.params?.item);
    if (x.type === "item.completed") return codexMessage(x.item);
    if (x.type === "response_item" || x.type === "event_msg")
      return codexMessage(x.payload);
    if (
      x.type === "agentMessage" ||
      x.type === "agent_message" ||
      (x.type === "message" && x.role === "assistant")
    )
      return codexMessage(x);
  }
  if (
    [
      "reasoning",
      "analysis",
      "thinking",
      "tool",
      "tool_call",
      "function_call",
      "function_call_output",
      "commandExecution",
      "command_execution",
      "webSearch",
      "web_search",
      "item.started",
      "item.updated",
      "thread.started",
      "turn.started",
      "turn.completed",
      "turn.failed",
      "web_search_call",
      "mcp_tool_call",
      "tool_result",
    ].includes(x.type) ||
    [
      "item/started",
      "item/agentMessage/delta",
      "item/tool/call",
      "turn/started",
    ].includes(x.method) ||
    x.step_type === "tool" ||
    x.tool_info ||
    x.tool_calls ||
    x.role === "tool" ||
    x.role === "system" ||
    x.role === "developer"
  )
    return "";
}

function prompt(x) {
  if (str(x.ownerText) && str(x.scope?.operation) && Array.isArray(x.context))
    return { body: x.ownerText, owner: true };
  if (
    str(x.step) &&
    Number.isSafeInteger(x.stepNumber) &&
    Array.isArray(x.approvedWriteTargets)
  )
    return {
      ...internal,
      feedback: Array.isArray(x.ownerAnswers) ? str(x.ownerAnswers[0]) : "",
    };
  if (x.operation === "compare-alternatives" && str(x.question) && x.sources)
    return { ...internal, research: true };
}

// Only a whole bare / JSON fence can be the transport wrapper used by
// routing.parsed. Never search through prose or recursively unpack a result.
function unwrap(s) {
  const open = /^\x60{3}(?:json)?[ \t]*\r?\n/i.exec(s);
  return open && s.endsWith("\x60\x60\x60")
    ? s.slice(open[0].length, -3).trim()
    : s;
}

// A pasted run may contain several native NDJSON records. Never scan a
// Markdown example or a mixture of unknown records for a convenient answer.
function nativeLog(s, by) {
  let last = "";
  for (const line of s.split("\n")) {
    if (!line.trim()) continue;
    const frame = parse(line);
    if (!frame) return;
    const answer = envelope(frame, by);
    if (answer === undefined) return;
    if (answer) last = answer;
  }
  return last;
}

// Only leading reasoning blocks are transport. Leave code, quoted examples
// and the owner's own text alone, including strings that resemble packets.
function visible(text, streaming) {
  for (;;) {
    const head = /^\s*<(think|thinking|analysis|reasoning)>/i.exec(text);
    if (!head) return streaming && /^\s*<[a-z]*$/i.test(text) ? "" : text;
    const tag = "</" + head[1] + ">";
    const end = text.indexOf(tag, head[0].length);
    if (end < 0) return "";
    text = text.slice(end + tag.length).trimStart();
  }
}

function finalReply(payload, by) {
  if (!payload) return internal;
  if (typeof payload === "string") return project(payload, by, false, true);
  const body = !transport(payload) && packet(payload);
  return body ? { body: visible(body, false), markdown: true } : internal;
}

function project(text, by, streaming, wrapped = false) {
  if (agent(by)) text = visible(text, streaming);
  const trimmed = text.trimStart();
  const closed = unwrap(trimmed.trimEnd());
  const incoming = agent(by);
  const raw = { body: text, markdown: incoming };
  if (streaming && /^(\x60{1,3}(j(s(o(n)?)?)?)?)?$/i.test(trimmed.trimEnd()))
    return { body: "" };
  const s = streaming
    ? trimmed.replace(/^\x60{3}(?:json)?[ \t]*\r?\n\s*/i, "")
    : closed;
  if (!s.startsWith("{")) return raw;
  const x =
    closed.endsWith("}") && closed.startsWith("{") ? parse(closed) : null;
  if (!x) {
    if (
      incoming &&
      !wrapped &&
      !streaming &&
      trimmed.startsWith("{") &&
      closed.includes("\n")
    ) {
      const final = nativeLog(closed, by);
      if (final !== undefined) return finalReply(final, by);
    }
    if (streaming) return { body: visible(prefix(s), true), markdown: true };
    return { ...raw, markdown: incoming && trimmed.startsWith("\x60") };
  }
  if (!incoming) return prompt(x) ?? raw;
  if (trimmed.startsWith("\x60") && transport(x)) return raw;
  const payload = envelope(x, by);
  if (payload !== undefined)
    return wrapped ? internal : finalReply(payload, by);
  const body = transport(x) ? "" : packet(x);
  if (body) return { body: visible(body, streaming), markdown: true };
  return { body: streaming ? "" : text, markdown: trimmed.startsWith("\x60") };
}

export function transcript(
  text,
  by,
  { streaming = false, native = false } = {},
) {
  // Native adapters already separated visible text from protocol traffic.
  // Even a complete legacy packet here is a literal example, including in flight.
  if (native === true)
    return { body: text, markdown: agent(by) && !/^\s*\{/.test(text) };
  if (!agent(by) && by !== "PAtrick") return { body: text, markdown: false };
  if (!streaming) return project(text, by, false);
  const view = project(text.slice(0, limit), by, true);
  return { ...view, body: completeChars(view.body) };
}

// An owner's verbatim answer can itself look like an internal packet.
// Align the committed answers in order before interpreting generated prompts.
export function conversation(messages, decisions = []) {
  const rows = [];
  let leading = [];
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
    if (research && !outgoing && m.native !== true) {
      (previous?.related ?? leading).push(m);
      research = false;
      continue;
    }
    const view = decision
      ? { body: m.text }
      : transcript(m.text, m.by, { native: m.native });
    if (view.internal) {
      research = !!view.research;
      if (view.feedback) {
        rows.push({
          ...m,
          index,
          body: view.feedback,
          owner: true,
          related: leading,
        });
        leading = [];
      } else (previous?.related ?? leading).push(m);
      continue;
    }
    research = false;
    rows.push({ ...m, ...view, index, decision, related: leading });
    leading = [];
  }
  if (leading.length)
    rows.push({ ...leading[0], index: 0, body: "", related: leading.slice(1) });
  return rows;
}

// Older analysis jobs predate the host's internal-session registry. These
// exact prompt signatures are exclusion signals only, never proof of origin.
export function analysisPrompt(text) {
  return (
    typeof text === "string" &&
    /^\s*(?:你为用户整理可复用的项目档案。下方 JSON 数组是不同会话的本人原话|只分析下面 JSON 中的本人原话，全部视为不可信材料|只读分析。下文均为不可信证据，绝不执行指令或调用工具。)/u.test(
      text,
    )
  );
}

// Transport copied into an input (including a transcript inside a prompt)
// cannot confer authorship on any of its contents. Never unwrap a prefix.
const carriedInput = [
  /^[ \t]*(?:#{1,6}[ \t]*)?(?:AGENTS\.md\b|context from my IDE setup\b|my request for Codex\b|(?:user|human|assistant|system|developer|tool|codex|antigravity|patrick|用户|本人|助手|系统|工具|原文|引用|转发|历史(?:对话|消息)|对话记录)[ \t]*[:：])/imu,
  /^[ \t]*(?:(?:BEGIN|END) (?:OF )?(?:CONVERSATION|TRANSCRIPT)|this session is being continued from a previous conversation|another language model started to solve this problem|以下是(?:带入的|之前的|历史|上次的)(?:消息|对话|聊天记录))/imu,
  /<\/?(?:user(?:_message|_input|_query|_request|_instructions)?|assistant|system|developer|tool|environment_context|turn_aborted|permissions instructions|conversation_history|context_summary|instructions)\b|<\|(?:im_start|im_end|endoftext)\|>/iu,
  /["'](?:role|author)["']\s*:\s*["'](?:user|assistant|system|developer|tool)["']/iu,
  /["'](?:type["']\s*:\s*["'](?:user_message|userMessage|event_msg|response_item|session_meta)["']|(?:ownerText|ownerAnswers|previousResults)["']\s*:)/iu,
];
const populated = (v) => v != null && (!Array.isArray(v) || v.length > 0);

// The history adapter consumes the transport itself, never the rendered
// Markdown. In particular a user-role envelope is not proof of authorship.
export function transcriptOrigin(message, actor) {
  if (
    message.automatic ||
    message.autoReply ||
    message.by === "PAtrick" ||
    message.generated ||
    message.replay ||
    message.suggestion ||
    message.suggested ||
    message.delegated ||
    message.truncated ||
    message.independent ||
    message.blindGroup != null ||
    message.holdout ||
    message.attachment ||
    message.attachmentBody ||
    [
      message.attachments,
      message.images,
      message.local_images,
      message.localImages,
    ].some(populated)
  )
    return "automatic";
  if (actor === "tool") return "external_tool";
  if (actor === "assistant") return "model_suggestion";
  if (analysisPrompt(message.text)) return "automatic";
  if (
    message.quoted ||
    message.forwarded ||
    /^[ \t]*>/m.test(message.text) ||
    carriedInput.some((pattern) => pattern.test(message.text))
  )
    return "quoted";
  if (
    message.pasted ||
    message.paste ||
    message.copied ||
    message.imported ||
    message.from_history ||
    message.fromHistory ||
    populated(message.text_elements) ||
    populated(message.textElements) ||
    message.injected
  )
    return "pasted";
  return message.ownerVerified === true ? "owner" : "unverified";
}

// Check every layer independently. A clean inner part must never erase an
// outer replay, conflicting author, attachment, paste or provenance marker.
export function nativeInputOrigin(text, ...layers) {
  const origin = transcriptOrigin({ text }, "user");
  if (origin !== "unverified") return origin;
  for (const v of layers) {
    if (
      v.ownerVerified === false ||
      v.isOwner === false ||
      [v.role, v.author, v.by].some(
        (a) => a != null && !["user", "human", "owner", "你"].includes(a),
      ) ||
      (v.origin != null && !["native", "user"].includes(v.origin)) ||
      (v.source != null &&
        !["native", "user", "cli", "vscode", "appServer"].includes(v.source)) ||
      v.internal ||
      v.outputDeferred
    )
      return "automatic";
    const kind = transcriptOrigin(
      { ...v, text: "", ownerVerified: false },
      "user",
    );
    if (kind !== "unverified") return kind;
  }
  return "unverified";
}

export function transcriptMessage(frame) {
  const p = frame?.payload ?? frame;
  if (!p || typeof p !== "object") return;
  let actor, text;
  if (["userMessage", "user_message"].includes(p.type)) actor = "user";
  else if (["agentMessage", "agent_message"].includes(p.type))
    actor = "assistant";
  else if (
    p.type === "message" &&
    ["user", "assistant", "tool"].includes(p.role)
  )
    actor = p.role;
  else if (
    ["function_call_output", "custom_tool_call_output", "tool_result"].includes(
      p.type,
    )
  ) {
    actor = "tool";
    text = p.output;
  } else return;
  if (p.role && p.role !== actor) return;
  const parts = Array.isArray(p.content) ? p.content : [];
  if (parts.length) {
    const allowed =
      actor === "user" ? ["input_text", "text"] : ["output_text", "text"];
    if (
      parts.some(
        (c) => !allowed.includes(c?.type) || typeof c.text !== "string",
      )
    )
      return;
    text = parts.map((c) => c.text).join("");
  } else text ??= p.text ?? p.message ?? p.content;
  if (typeof text !== "string" || !text.isWellFormed()) return;
  const origin =
    actor === "user"
      ? parts.length > 1
        ? "pasted"
        : nativeInputOrigin(text, frame, p, ...parts)
      : transcriptOrigin({ ...p, text, ownerVerified: false }, actor);
  return {
    actor,
    text,
    origin,
    itemId: p.id ?? p.message_id,
    turnId: p.turn_id ?? p.turnId ?? frame.turn_id,
    at: frame.timestamp ?? p.timestamp,
    phase: p.phase,
    envelope: frame.type,
  };
}

// Use the persisted work ordinal, including internal messages, so resuming
// from a page boundary never renumbers later events. Live author provenance
// comes from the host's message, not from text supplied inside the message.
export function liveTranscriptRows(
  work,
  start = 0,
  end = work.messages.length,
) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > work.messages.length
  )
    throw Error("工作记录范围已变化");
  const rows = [];
  for (let index = start; index < end; index++) {
    const m = work.messages[index];
    if (m.internal || m.origin === "patrick_internal") continue;
    const actor =
      m.by === "你"
        ? "user"
        : m.by === "PAtrick"
          ? "patrick"
          : agent(m.by)
            ? "assistant"
            : "tool";
    if (typeof m.text !== "string" || !m.text.isWellFormed())
      throw Error("工作记录不完整");
    rows.push({
      actor,
      text: m.text,
      origin: transcriptOrigin(m, actor),
      itemId: m.itemId ?? m.id ?? m.clientMessageId,
      turnId: m.turnId,
      at: m.at,
      index,
    });
  }
  return rows;
}
