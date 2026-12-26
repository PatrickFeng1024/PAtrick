// Synthetic replay probe. No access to real accounts, adapters, files, DB or models.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { arch, platform } from 'node:os'

const sessions = 1000, perSession = 100, cutoff = 102
const make = (id, n, body = '本项目试点报告先用英文') =>
  JSON.stringify({ id, n, role: n % 4 ? 'agent' : 'owner', done: true, body })
const old = Array.from({ length: sessions }, (_, id) => ({
  rev: 1, rows: Array.from({ length: perSession }, (_, n) => make(id, n)),
}))
const dirty = [0, 12, 87, 148, 227, 448, 500, 675, 800, 991]
const fresh = [...old]
fresh[0] = { rev: 2, prefixOf: 1, rows: [...old[0].rows, make(0, 100, '以后每周一先写结论')] }
// Other changed entries moved to the archive while retaining their content revisions.
for (const id of dirty.slice(1)) fresh[id] = { ...old[id], archived: true }
const all = old.map((_, id) => id)
const empty = new Map()
function replay(mode, source, cache, changes, allowed = true) {
  const patch = new Map()
  let reads = 0
  if (!allowed) return { patch, reads, revoked: true }
  const trusted = cache.size && changes !== null
  const ids = mode >= 1 && trusted ? new Set(changes) : all
  for (const id of ids) {
    const page = source[id], prev = cache.get(id)
    if (!page) { patch.set(id, null); continue }
    if (mode >= 2 && trusted && prev && page.rev != null && page.rev === prev.rev) continue
    // prefixOf is an explicit provider guarantee in the fixture, NOT inferred from length.
    const extend = mode >= 3 && trusted && prev && page.prefixOf != null &&
      page.prefixOf === prev.rev && page.rows.length >= prev.length
    const values = extend ? [...prev.values] : []
    for (let i = extend ? prev.length : 0; i < page.rows.length; i++) {
      const row = JSON.parse(page.rows[i])
      reads++
      if (row.role === 'owner' && row.done && row.n < cutoff) values.push([row.n, row.body])
    }
    patch.set(id, { rev: page.rev, length: page.rows.length, values })
  }
  return { patch, reads, revoked: false }
}
const base = replay(0, old, empty, null).patch
const modes = [0, 1, 2, 3]
function resolved({ patch, revoked }, cache) {
  if (revoked) return new Map()
  const out = new Map(cache)
  for (const [id, value] of patch) {
    if (value) out.set(id, value)
    else out.delete(id)
  }
  return out
}
function verify(source, changed, cache = base, allowed = true) {
  const expected = resolved(replay(0, source, empty, null, allowed), empty)
  for (const mode of modes) {
    assert.deepEqual(resolved(replay(mode, source, cache, changed, allowed), cache), expected)
  }
  return expected
}
assert.deepEqual(verify(fresh, dirty).get(0).values.at(-1), [100, '以后每周一先写结论'])
verify(fresh, [...dirty, ...dirty])
verify(fresh, null) // gap in provider feed
verify(fresh, dirty, empty)
verify(fresh, dirty, base, false)
const changed = [...fresh]
changed[0] = {rev: 3, rows: [make(0, 0, '改写'), ...old[0].rows.slice(1)]}
changed[12] = {rev: 3, rows: old[12].rows.slice(0, 6)}
changed[87] = undefined
changed[148] = {rev: null, rows: [make(148, 104), JSON.stringify({n: 0, role:'owner', done:false})]}
const revised = verify(changed, dirty)
assert.equal(revised.get(0).values[0][1], '改写')
assert.equal(revised.get(12).values.length, 2)
assert(!revised.has(87))
assert.equal(revised.get(148).values.length, 0)
const once = resolved(replay(3, fresh, base, dirty), base)
verify(fresh, dirty, once)
const timed = (cache, feed, rounds) => {
  const results = modes.map(() => [])
  let sink = 0
  const batch = modes.map(mode => {
    const n = replay(mode, fresh, cache, feed).reads
    return n > 10000 ? 1 : n > 500 ? 16 : 128
  })
  for (let i = -3; i < rounds; i++) {
    for (const j of modes) {
      const mode = (j + i + 4) % 4
      const count = batch[mode]
      const t0 = performance.now()
      for (let k = 0; k < count; k++) {
        const { patch, reads } = replay(mode, fresh, cache, feed)
        sink += reads + patch.size + (patch.get(0)?.values.length ?? 0)
      }
      const us = (performance.now() - t0) * 1000 / count
      if (i >= 0) results[mode].push(us)
    }
  }
  const ordered = results.map(r => r.sort((a,b) => a-b))
  const median = ordered.map(r => r[Math.floor(rounds / 2)])
  return { rounds, sink, rows: ordered.map((r, mode) => ({
    mode, parses: replay(mode, fresh, cache, feed).reads, batch: batch[mode],
    medianUs: +median[mode].toFixed(3), p95Us: +r[Math.ceil(.95 * rounds) - 1].toFixed(3),
    relativeToPrevious: mode ? +(median[mode-1]/median[mode]).toFixed(2) : null,
  })) }
}
console.log(JSON.stringify({ node: process.version, os: platform(), cpu: arch(), sessions,
  perSession, checks: 'projection equivalence, movement, duplicate, gap, cold, revoke, rewrite, truncate, delete, after-cutoff, unfinished, replay',
  sparse: timed(base, dirty, 31), cold: timed(empty, null, 21), duplicate: timed(once, dirty, 21),
}, null, 2))
