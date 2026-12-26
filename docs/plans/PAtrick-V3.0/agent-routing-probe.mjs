// Design probe. Pure synthetic data, no access to Agent processes or user files.
import { strict as assert } from 'node:assert'
import { performance } from 'node:perf_hooks'

const order = ['codex', 'antigravity']
const [codex, agy] = order
const known = (short, week) => ({ windows: [[300, short], [10080, week]], age: 1 })
const untrusted = { windows: [], age: Infinity }

function select(snapshots, previous, manual) {
  const eligible = order.filter(id => {
    const snap = snapshots[id]
    return !snap.blocked && !snap.windows.some(([, remaining]) => remaining === 0)
  })
  if (!eligible.length) return { reason: 'unavailable' }
  if (manual) return eligible.includes(manual)
    ? { id: manual, reason: 'manual' }
    : { reason: 'check-handoff' }
  if (eligible.length === 1) return { id: eligible[0], reason: 'only' }
  const [a, b] = eligible.map(id => snapshots[id])
  const usable = s => s.age >= 0 && s.age < 60 && s.windows.length > 0 &&
    s.windows.every(([duration, percent]) => duration > 0 &&
      Number.isFinite(percent) && percent >= 0 && percent <= 100)
  // Adapters supply sorted, complete, account-bound percentage windows. A
  // confirmed exhausted or rate-limited account is blocked before selection.
  const comparable = usable(a) && usable(b) && a.windows.length === b.windows.length &&
    a.windows.every(([duration], i) => duration === b.windows[i][0])
  if (comparable) {
    const score = s => Math.min(...s.windows.map(([, remaining]) => Math.round(remaining * 100)))
    if (score(a) !== score(b)) return { id: score(a) > score(b) ? codex : agy, reason: 'highest' }
  }
  return { id: previous === codex ? agy : codex, reason: comparable ? 'tie' : 'incomparable' }
}

const even = { codex: known(80, 30), antigravity: known(60, 30) }
const limited = { blocked: true }
assert.equal(select({ ...even, antigravity: known(55, 45) }).id, agy)
assert.equal(select({ ...even, codex: known(75, 60) }, codex).id, codex)
assert.equal(select({ ...even, codex: known(80, 0) }).id, agy)
assert.equal(select({ ...even, codex: known(80, 30.0001) }, codex).reason, 'tie')
assert.equal(select(even).reason, 'tie')
for (const snapshot of [untrusted, { ...even.codex, age: 60 },
  { windows: [[300, 70]], age: 1 }, known(99, 110), known(99, null)]) {
  assert.deepEqual(select({ ...even, antigravity: snapshot }, codex),
    { id: agy, reason: 'incomparable' })
}
assert.equal(select({ ...even, codex: limited }).id, agy)
assert.equal(select({ codex: limited, antigravity: limited }).reason, 'unavailable')
assert.equal(select({ ...even, codex: limited }, agy, codex).reason, 'check-handoff')

// Serialize two concurrent previews, a retry, a manual assignment and a restart.
// The ledger is an oracle for the ordering rules, not a database benchmark.
const ledger = []
function lastAuto() { return ledger.findLast(e => e.auto)?.id }
function commit(work, preview, manual) {
  const prior = ledger.find(e => e.work === work)
  if (prior) return prior.id
  const { id } = select(even, lastAuto(), manual)
  if (id !== preview) return 'STALE_PREVIEW'
  ledger.push({ work, id, auto: !manual })
  return id
}
const preview = select(even, lastAuto()).id
assert.equal(commit('a', preview), codex)
assert.equal(commit('b', preview), 'STALE_PREVIEW')
assert.equal(commit('a', preview), codex)
assert.equal(commit('m', agy, agy), agy)
assert.equal(commit('b', agy), agy)
assert.equal(ledger.length, 3)
assert.equal(select(even, JSON.parse(JSON.stringify(ledger)).findLast(e => e.auto).id).id, codex)

// Isolate only the lookup after the host has established a scope and topic.
// Include blocked IDs. Never use a top-k shortcut here. No user text is stored.
function bench(scopes, topics, perTopic) {
  const rows = Array.from({ length: scopes * topics * perTopic }, (_, id) =>
    ({ id, scope: Math.floor(id / (topics * perTopic)), topic: Math.floor(id / perTopic) % topics }))
  const start = performance.now()
  const byScope = Map.groupBy(rows, row => row.scope)
  const split = performance.now()
  const index = new Map(Array.from(byScope, ([scope, items]) =>
    [scope, Map.groupBy(items, row => row.topic)]))
  const built = performance.now()
  const queries = Array.from({ length: 127 }, (_, i) => [(i * 17) % scopes, (i * 31) % topics])
  const methods = [
    (s, t) => rows.filter(row => row.scope === s && row.topic === t),
    (s, t) => byScope.get(s).filter(row => row.topic === t),
    (s, t) => index.get(s).get(t).slice(),
    (s, t) => index.get(s).get(t),
  ]
  // Prove equality of ordered IDs, including the last exception, before timing.
  for (const [s, t] of queries) {
    const expected = methods[0](s, t)
    assert.equal(expected.length, perTopic)
    for (const method of methods.slice(1)) assert.deepEqual(method(s, t), expected)
  }
  const denied = new Set()
  function consume(items) {
    let value = 0
    for (const { id } of items) value = (value * 31 + (denied.has(id) ? -1 : id)) | 0
    return value
  }
  const before = consume(methods[3](0, 0))
  denied.add(perTopic - 1)
  assert.notEqual(before, consume(methods[3](0, 0)))
  const samples = methods.map(() => [])
  let checksum = 0
  function run(method, n) {
    const t0 = performance.now()
    for (let i = 0; i < n; i++) {
      const q = queries[i % queries.length]
      checksum = (checksum + consume(method(q[0], q[1]))) | 0
    }
    return (performance.now() - t0) * 1000 / n
  }
  const counts = methods.map(method => {
    run(method, 127)
    const us = run(method, 254)
    return Math.max(127, Math.min(127 * 1000, Math.ceil(3000 / (127 * us)) * 127))
  })
  for (let batch = 0; batch < 34; batch++) {
    for (let k = 0; k < methods.length; k++) {
      const j = (batch + k) % methods.length
      const us = run(methods[j], counts[j])
      if (batch >= 3) samples[j].push(us)
    }
  }
  const times = samples.map(values => {
    values.sort((a, b) => a - b)
    return { p50: values[15], p95: values[29] }
  })
  const gain = times.slice(1).map((row, i) => times[i].p50 / row.p50)
  return { scopes, topics, perTopic, scopeBuildMs: split - start, topicBuildMs: built - split,
    samples: 31, unit: 'us/query (batch means)', counts, times, gain, checksum }
}
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  routing: 'passed', small: bench(4, 5, 10), large: bench(100, 100, 10) }, null, 2))
