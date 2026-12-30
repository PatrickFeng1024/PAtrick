// A unit is a selectable boundary in a masked owner event, not a claim.
// No shared digest, byte location, or text lookup is exposed to the peer.
const boundary = /⟦P:[\w-]{43}⟧|[。！？!?；;，,：:\r\n]+|\.(?=\s|$)/gu;
export function numberUnits(event, source) {
  const { text, ref } = event;
  const units = {};
  let from = 0,
    index = 0;
  const bounds = source ? new Map() : null;
  function take(to) {
    if (to <= from) return;
    const key = ref + "." + ++index;
    units[key] = text.slice(from, to);
    bounds?.set(key, [from, to]);
    from = to;
  }
  for (const m of text.matchAll(boundary)) {
    if (m[0].startsWith("⟦")) continue;
    // Keep a numbered list marker with its clause, never as an empty topic.
    if (m[0] === "." && /^\s*\d{1,2}$/u.test(text.slice(from, m.index)))
      continue;
    take(m.index + m[0].length);
  }
  take(text.length);
  if (source) {
    source.bounds = bounds;
    source.offset = event.start;
  }
  event.units = units;
  delete event.text;
}

// A model can only specify two *keys* local to this projection. Its offsets
// and free text are never interpreted as provenance.
export function selectedUnit(source, first, last) {
  const left = source.bounds.get(first);
  const right = source.bounds.get(last);
  if (!left || !right || left[0] > right[0]) return;
  const full = source.text.slice(left[0], right[1]);
  const text = full.trimStart();
  const body = text.replace(/[，,\s]+$/u, "");
  if (!body) return;
  const from = left[0] + full.length - text.length;
  return { from, to: from + body.length };
}
