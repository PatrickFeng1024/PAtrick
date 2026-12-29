// Keep raw bytes until LF. A split multibyte character counts against the same
// limit as an unsplit frame. Grow geometrically, not one Buffer per incoming byte.
export const FRAME_LIMIT = 16 * 1024 * 1024;
export function createFramer(accept, limit = FRAME_LIMIT) {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let scratch = Buffer.alloc(0),
    used = 0;
  function append(data) {
    if (used + data.length > limit) throw Error("智能体单帧过大");
    if (used + data.length > scratch.length) {
      const next = Buffer.allocUnsafe(
        Math.min(limit, Math.max(4096, scratch.length * 2, used + data.length)),
      );
      scratch.copy(next, 0, 0, used);
      scratch = next;
    }
    data.copy(scratch, used);
    used += data.length;
  }
  return {
    push(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (let start = 0; start < bytes.length; ) {
        const lf = bytes.indexOf(10, start);
        if (lf < 0) return append(bytes.subarray(start));
        const part = bytes.subarray(start, lf);
        if (used + part.length > limit) throw Error("智能体单帧过大");
        if (used) append(part);
        const frame = used ? scratch.subarray(0, used) : part;
        const text = utf8.decode(
          frame.at(-1) === 13 ? frame.subarray(0, -1) : frame,
        );
        used = 0;
        if (scratch.length > 262144) scratch = Buffer.alloc(0);
        if (text.trim()) accept(text);
        start = lf + 1;
      }
    },
    end() {
      if (used) throw Error("智能体协议流不完整");
    },
  };
}
