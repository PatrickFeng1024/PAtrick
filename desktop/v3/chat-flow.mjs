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
