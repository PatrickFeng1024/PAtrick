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

// The first round also supplies the calibration sample. Sampling never causes
// a separate read. Unranked sessions retain the order of the frozen selection.
export function calibrationOrder(rows) {
  const sorted = rows.slice();
  if (rows.every((r) => Number.isFinite(r.lengthHint)))
    sorted.sort((a, b) => a.lengthHint - b.lengthHint);
  const n = Math.min(5, rows.length);
  return Array.from(
    { length: n },
    (_, i) => sorted[Math.round((i * (rows.length - 1)) / Math.max(1, n - 1))],
  );
}

export function learningQueue() {
  let lastBatch,
    lastStage,
    live = 0;
  const lastSession = new Map();
  function rotate(list, last, key) {
    const order = [...new Set(list.map(key))].sort();
    const next = order.find((s) => s > last) ?? order[0];
    return list.filter((r) => key(r) === next);
  }
  return (rows) => {
    if (!rows.length) return;
    const history = rows.filter((r) => !r.live);
    const recent = rows.filter((r) => r.live);
    let ready =
      recent.length && (live < 2 || !history.length) ? recent : history;
    live = ready === history ? 0 : live + 1;
    if (ready.some((r) => r.correction))
      ready = ready.filter((r) => r.correction);
    ready = rotate(ready, lastBatch, (r) => r.batchId);
    lastBatch = ready[0].batchId;
    const sample = ready.filter((r) => r.sample && !r.extracted && !r.cursor);
    if (sample.length) ready = sample;
    else if (ready.some((r) => r.stage !== lastStage))
      ready = ready.filter((r) => r.stage !== lastStage);
    ready = rotate(ready, lastSession.get(lastBatch), (r) => r.sessionKey);
    lastSession.set(lastBatch, ready[0].sessionKey);
    lastStage = ready[0].stage;
    return ready[0];
  };
}

// Bound the operation itself, including cleanup, not just its acquisition.
export function learningReaders() {
  const busy = new Set(),
    pending = [];
  function drain() {
    while (busy.size < 2) {
      const i = pending.findIndex((r) => !busy.has(r.account));
      if (i < 0) break;
      const [{ account, run, resolve, reject }] = pending.splice(i, 1);
      busy.add(account);
      Promise.resolve()
        .then(run)
        .then(resolve, reject)
        .finally(() => {
          busy.delete(account);
          drain();
        });
    }
  }
  return (account, run) =>
    new Promise((resolve, reject) => {
      pending.push({ account, run, resolve, reject });
      drain();
    });
}
