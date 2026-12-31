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

// The caller has checked the complete, unmasked owner event. Both directions
// require the same unique, whole item and never search for a substitute span.
const listTitle =
  /^(?:项目|产品|功能)?(?:现状|背景|要求|需求|规则|约定|规范)(?:如下)?[：:]?$/u;
const numberedLine =
  /^([ \t]*)((\d{1,2})([、）)]|\.(?!\p{Nd}))[\p{Zs}\t]*)(\S.*)$/u;
const ambiguousItem =
  /[。；;！!?？.]\s*\S|[：:]|[，,]$|[\p{Nd}一二三四五六七八九十][、）)]|\p{Nd}[.．]|[①-⑳]|^[-*+]\s/u;
const linkedItem =
  /第\s*[一二三四五六七八九十两\p{Nd}]|[上下前后这该此各每两][一两\p{Nd}]?[项条点]|(?:见|如|同|按|照|参考|#)\s*\p{Nd}|同上|如上|下同|同理|[上下前后]面|上述|前述|以上|以下|下列|前者|后者|其余/u;
const sharedScope =
  /本组|这些|全部|所有|均|一律|仅|只[限对在供]|适用于|演示|试用|暂时|临时|截至|截止|有效期|待定|撤回|撤销|作废|例外/u;

// Restrict use by the original line, independent of whether the number can
// be stripped or whether another line needs masking. This grants no access.
export function inNumberedLine(text, range) {
  const b = Buffer.from(text);
  const lineStart = range[0] === 0 ? 0 : b.lastIndexOf(10, range[0] - 1) + 1;
  const line = b.subarray(lineStart, range[1]).toString().normalize("NFKC");
  return /^\s*(?:[(]?\d{1,3}(?:[、)]|\.(?!\d))|[一二三四五六七八九十]+、)/u.test(
    line,
  );
}

function numberedItem(text, range) {
  if (
    typeof text !== "string" ||
    !Array.isArray(range) ||
    range.length !== 2 ||
    !range.every(Number.isSafeInteger) ||
    /⟦P:|\r(?!\n)|[\p{Cs}\u2028\u2029]/u.test(text)
  )
    return;
  let offset = 0,
    count = 0,
    title = false,
    style,
    item;
  for (const raw of text.split("\n")) {
    const start = offset;
    offset += Buffer.byteLength(raw) + 1;
    const line = raw.trimEnd();
    if (!line) continue;
    if (!count && !title && listTitle.test(line.trimStart())) {
      title = true;
      continue;
    }
    const match = numberedLine.exec(line);
    if (!match) return;
    const [, indent, marker, number, separator, body] = match;
    style ??= indent + separator;
    if (
      number !== String(++count) ||
      count > 40 ||
      style !== indent + separator ||
      !/\p{L}/u.test(body) ||
      ambiguousItem.test(body) ||
      linkedItem.test(body) ||
      sharedScope.test(body)
    )
      return;
    if (start + Buffer.byteLength(line) === range[1]) {
      const at = start + Buffer.byteLength(indent);
      item = { at, from: at + Buffer.byteLength(marker), marker, body };
    }
  }
  if (
    count >= 2 &&
    item &&
    text.indexOf(item.body) === text.lastIndexOf(item.body)
  )
    return item;
}

export function projectTextRange(text, range) {
  const item = numberedItem(text, range);
  return item && range[0] === item.at ? [item.from, range[1]] : range;
}

// Single-source UTF-8 byte-range slicer for V3.4 anchors. Rejects invalid
// bounds, mid-UTF-8 continuation bytes, and split UTF-16 surrogate pairs.
export function utf8Range(text, startByte, endByte) {
  if (
    typeof text !== "string" ||
    !Number.isSafeInteger(startByte) ||
    !Number.isSafeInteger(endByte) ||
    startByte < 0 ||
    endByte < startByte
  ) {
    throw new RangeError("INVALID_UTF8_RANGE");
  }
  const buf = Buffer.from(text, "utf8");
  if (endByte > buf.length) throw new RangeError("UTF8_RANGE_OUT_OF_BOUNDS");
  // Reject landing on UTF-8 continuation bytes (10xxxxxx).
  if (startByte < buf.length && (buf[startByte] & 0xc0) === 0x80)
    throw new RangeError("UTF8_RANGE_SPLIT_MULTIBYTE");
  if (endByte < buf.length && (buf[endByte] & 0xc0) === 0x80)
    throw new RangeError("UTF8_RANGE_SPLIT_MULTIBYTE");
  const slice = buf.subarray(startByte, endByte).toString("utf8");
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(slice))
    throw new RangeError("UTF8_RANGE_SPLIT_SURROGATE");
  return slice;
}

export function originalNumber(text, range) {
  const item = numberedItem(text, range);
  return item && range[0] === item.from ? item.marker : "";
}
