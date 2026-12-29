// Offsets are UTF-16 indices so slices can be joined without re-encoding.
export function appendFlow(current, packet, rev) {
  if (!packet || packet.rev !== rev) return current;
  const same = current?.stream === packet.stream;
  if (current && !same && packet.stream < current.stream) return current;
  const text = same ? current.text : "";
  if (packet.offset > text.length) return null; // resynchronise a missing prefix
  const overlap = text.length - packet.offset;
  if (overlap >= packet.delta.length) return current;
  return {
    rev,
    stream: packet.stream,
    agent: packet.agent,
    text: text + packet.delta.slice(overlap),
  };
}

export function windowUsage(value) {
  const used = value?.last?.totalTokens,
    limit = value?.modelContextWindow;
  if (
    !Number.isSafeInteger(used) ||
    used < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1
  )
    return;
  return { used, limit };
}

// Only inspect completed assistant messages. Strip fences before slicing so a
// code block longer than the inspection window cannot reveal a false prompt.
export function terminalQuestion(text) {
  if (typeof text !== "string") return;
  const visible = [];
  let fence;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (
      fence ||
      /^\s*(?:>|[“「‘"『]|(?:tool|log|stderr|stdout|进度|日志|引用|工具输出)\s*[:：])/iu.test(
        line,
      )
    )
      continue;
    visible.push(line);
  }
  const tail = visible.join("\n").trim().slice(-16384);
  const lines = tail
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const last = lines.at(-1) ?? "";
  const optionLine = /^(?:[-*+]\s+|[A-F0-9][.、)]\s*)/u;
  const ask = optionLine.test(last)
    ? lines.findLast((s) => !optionLine.test(s))
    : last;
  if (
    !ask ||
    /(?:难道|岂不是|何尝|何必|谁不|不是.{0,15}吗[？?]|正在|进度汇报|无需回答|rhetorical)/iu.test(
      ask,
    )
  )
    return;
  if (
    !/(?:请(?:问|确认|选择|提供|指定|告诉|回复|输入)|能否|可否|是否|需不需要|可以.{0,20}吗|要不要|你.{0,24}(?:想|希望|选|确认|吗|呢)|哪个|哪[一种天项位里个些]|什么|多少|几[个行条天]|怎么|如何|怎样|还是|选[谁哪]|何时|\b(?:which|would you|do you|can you|could you|should I|what|how many|please (?:choose|confirm|provide|select))\b)/iu.test(
      ask,
    )
  )
    return;
  if (
    !/[?？]\**$/u.test(ask) &&
    !/^(?:请(?:确认|选择|提供|指定|告诉|回复|输入)|please (?:choose|confirm|provide|select))/iu.test(
      ask,
    )
  )
    return;
  return tail;
}

// Shared by the desktop and mobile projections. A real approval never falls
// back to an older business card on the same work.
export function activeQuestion(work) {
  if (
    !work ||
    work.uncertain ||
    work.stopping ||
    work.revoked ||
    !["waiting", "active"].includes(work.status)
  )
    return;
  const q = work.request ?? work.question;
  if (q && !q.closed && !q.answer && !q.dispatch) return q;
}
