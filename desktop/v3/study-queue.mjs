// Freeze the queue once after scanning. All ranks are retained, only their
// order changes. A new round starts after each thread had a chance.
export function fairOrder(rows) {
  const counts = new Map(),
    rounds = [];
  const sorted = rows
    .slice()
    .sort((a, b) => b.rank - a.rank || b.at - a.at || a.id.localeCompare(b.id));
  for (const c of sorted) {
    const n = counts.get(c.threadId) || 0;
    counts.set(c.threadId, n + 1);
    (rounds[n] ??= []).push(c);
  }
  return rounds.flat();
}
export function studyBudget(j) {
  // Jobs persisted before 3.1 already have at most 24 queued entries. Charge
  // previous attempts conservatively when adding a repair page to such a job.
  return j.allBatches
    ? Infinity
    : Math.max(0, 24 - (j.used ?? (j.attempted ?? 0) * 6));
}
export function nextGroup(j) {
  let bytes = 0;
  const items = [];
  for (const c of j.inbox) {
    const size = c.end - c.start;
    if (items.length >= Math.min(6, studyBudget(j)) || bytes + size > 8192)
      break;
    bytes += size;
    items.push(c);
  }
  return items;
}
