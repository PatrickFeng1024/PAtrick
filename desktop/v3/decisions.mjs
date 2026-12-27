// Structural recovery, not a statement of the owner's intent.
export function resolveChoice(q, answer) {
  if (typeof q !== "string" || !q.trim() || Buffer.byteLength(q) > 65536)
    return { gap: "size" };
  const segments = q
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*/g, "")
    .split("\n");
  const options = [];
  let fenced = false;
  for (const [n, s] of segments.entries()) {
    if (/^\s*(?:```|~~~)/u.test(s)) {
      fenced = !fenced;
      segments[n] = "";
      continue;
    }
    if (fenced || /^\s*>/.test(s)) {
      segments[n] = "";
      continue;
    }
    const m =
      /^\s*(?:[-*+•]\s+|#{1,4}\s+)?(?:方案|选项|路线|选择|备选)?\s*[([【]?([A-F])(?:[.)、:\]】]|(?=\s|\())\s*(.+?)\s*$/u.exec(
        s,
      );
    if (m) options.push({ id: m[1], body: m[2].trim(), n });
  }
  if (!options.length) {
    for (const [n, s] of segments.entries()) {
      const m = /^\s*\|\s*([A-F])(?:\([^|]{1,24}\))?\s*\|\s*([^|]+)\|/.exec(s);
      if (m) options.push({ id: m[1], body: m[2].trim(), n });
    }
  }
  if (!options.length) {
    const groups = [];
    for (const [n, s] of segments.entries()) {
      const hits = [...s.matchAll(/(?:^|[\s:,;])([A-F])[)\]:、]\s*/g)];
      if (hits.length > 1)
        groups.push(
          hits.map((x, i) => ({
            id: x[1],
            body: s.slice(x.index + x[0].length, hits[i + 1]?.index).trim(),
            n,
          })),
        );
    }
    if (groups.length === 1) options.push(...groups[0]);
  }
  if (options[0]?.id === "B" && options[1]?.id === "C") {
    let n = options[0].n - 1;
    while (n > 0 && !segments[n].trim()) n--;
    const m =
      /^(?=.{1,30}\s+A:)(?=.*(?:推荐|建议|选择|方案|选项|路线|默认|采用|倾向|首选)).{1,30}\s+A:\s*(.+)$/.exec(
        segments[n] ?? "",
      );
    if (m) options.unshift({ id: "A", body: m[1].trim(), n });
  }
  const shape = options.map((o) => o.id).join("");
  if (!/^AB(?:C(?:D(?:E(?:F)?)?)?)?$/.test(shape))
    return { gap: "labels", shape: shape.slice(0, 10) };
  const title =
    segments.slice(0, options[0].n).join("\n").trim() ||
    (options[0].n === 0 ? segments[0].match(/^(.+?)\bA[):]/)?.[1]?.trim() : "");
  const selected = options.find((o) => o.id === answer);
  if (
    !title ||
    !selected ||
    options.some((o) => !o.body) ||
    new Set(options.map((o) => o.body)).size !== options.length
  )
    return { gap: "ambiguous", shape };
  return { shape, selected, title, options };
}

// Keep natural language history local. It never substitutes for a submitted
// decision ID or an acceptance receipt.
export function choiceLabel(text) {
  const m = /^(?:我?选(?:择)?\s*)?([A-F])[。！!.\s]*$/iu.exec(text.trim());
  return m?.[1].toUpperCase();
}
export function pairRisk(text) {
  if (
    /授权|权限|确认执行|批准|允许.{0,15}(?:写|发|执行)|approve|permission|consent/iu.test(
      text,
    )
  )
    return "approval";
  if (
    /第\s*\d+\s*题|\d+\s*\/\s*\d+|问卷|盲评|测评|答题|题目|quiz|survey/iu.test(
      text,
    )
  )
    return "survey";
  if (/推荐|建议|recommend|suggest/iu.test(text)) return "suggested";
  return "unknown";
}
