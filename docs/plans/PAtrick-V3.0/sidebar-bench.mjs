// Synthetic, in-memory comparison of project sidebar reads. No private inputs.
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
import { platform, arch } from 'node:os'

const projects = 100, jobs = 100, turns = 10, page = 20
const count = projects * jobs
const initial = Array.from({ length: count * turns }, (_, i) => event(i, i % count))
function event(seq, id) {
  return {
    seq, id, bucket: Math.floor(id / jobs),
    waiting: (seq + id) % 7 === 0,
    done: (seq + id) % 11 === 0,
  }
}
function order(a, b) {
  return Number(b.waiting) - Number(a.waiting) || b.seq - a.seq
}
function select(rows, bucket) {
  const found = []
  for (const row of rows) if (row.bucket === bucket && !row.done) found.push(row)
  return found.sort(order).slice(0, page)
}
// A read takes a single user's already-authorized state. Opening a different
// workspace, removing rights, etc. requires a new projection, outside this timer.
function visible(group) {
  const rows = Array.from(group.rows.values())
  const result = []
  for (const waiting of [true, false]) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].waiting === waiting) result.push(rows[i])
      if (result.length === page) return result
    }
  }
  return result
}
function create(level, history) {
  if (level === 0) {
    const log = history.slice()
    return {
      write: e => log.push(e),
      read(bucket) {
        const current = new Map()
        for (const row of log) current.set(row.id, row)
        return select(current.values(), bucket)
      },
    }
  }
  if (level === 1) {
    const current = new Map()
    const write = row => current.set(row.id, row)
    for (const e of history) write(e)
    return { write, read: bucket => select(current.values(), bucket) }
  }
  const groups = new Map()
  function write(row) {
    let group = groups.get(row.bucket)
    if (!group) {
      group = { rows: new Map(), view: null }
      groups.set(row.bucket, group)
    }
    // Commit order is already activity order. Delete first to move a
    // changed row to the end. Keep no archived rows in the active group.
    group.rows.delete(row.id)
    if (!row.done) group.rows.set(row.id, row)
    group.view = null
  }
  for (const e of history) write(e)
  return {
    write,
    read(bucket) {
      const group = groups.get(bucket)
      if (!group) return []
      if (level === 2) return visible(group)
      // Only the local renderer-facing projection may reuse this immutable
      // array. The IPC boundary still has to copy the authorized fields.
      group.view ??= Object.freeze(visible(group))
      return group.view
    },
  }
}

// Compare complete output for every project, including after changes and archive.
const all = [0, 1, 2, 3].map(l => create(l, initial))
let comparisons = 0
function verify(bucket) {
  const expected = all[0].read(bucket)
  for (const projection of all.slice(1)) {
    assert.deepEqual(projection.read(bucket), expected)
    comparisons++
  }
}
for (let i = 0; i <= projects; i++) verify(i)
for (let i = 0; i < projects; i++) {
  const row = event(initial.length + i, i * jobs + 99)
  for (const projection of all) projection.write(row)
  verify(i)
}

function percentile(samples, q) {
  return samples.slice().sort((a, b) => a - b)[Math.ceil(q * samples.length) - 1]
}
let checksum = 0
function sample(level, every, rounds, clone = false) {
  const start = performance.now()
  const projection = create(level, initial)
  const buildMs = performance.now() - start
  for (let i = 0; i < projects; i++) projection.read(i)
  const times = []
  for (let round = 0; round < rounds; round++) {
    const before = performance.now()
    for (let i = 0; i < projects; i++) {
      const n = round * projects + i
      const bucket = (n * 37) % projects
      if (every && n % every === 0) {
        projection.write(event(initial.length + n, bucket * jobs + (round % jobs)))
      }
      const out = clone ? structuredClone(projection.read(bucket)) : projection.read(bucket)
      checksum += out[0].seq + out.length
    }
    times.push((performance.now() - before) * 1000 / projects)
  }
  return { level, buildMs, p50us: percentile(times, 0.50), p95us: percentile(times, 0.95) }
}
const levels = [0, 1, 2, 3]
// Same deterministic 100-project order. Levels 1-3 get additional rounds to
// reduce JIT noise, without changing the 100-project read-only inputs.
const copied = [2, 3].map(l => sample(l, 0, 201, true))
const warm = levels.map(l => sample(l, 0, l === 0 ? 21 : 201))
const mixed = levels.map(l => sample(l, 10, 21))
const updates = [1, 2, 3].map(l => sample(l, 1, 101))

// Compare fresh full pages and unchanged-version replies including structured
// clone. The "client" has a bounded current-page cache by group. The transport
// still carries one metadata reply for a hit. Actual Electron IPC is not timed.
function handoff(reuse, every) {
  const view = create(reuse ? 3 : 2, initial)
  const versions = new Map()
  const held = new Map()
  const times = []
  let pages = 0, digest = 0
  for (let round = -1; round < 101; round++) {
    const start = performance.now()
    for (let i = 0; i < projects; i++) {
      const n = round * projects + i, bucket = (i * 37) % projects
      if (round >= 0 && every && n % every === 0) {
        const e = event(initial.length + n, bucket * jobs + (round % jobs))
        view.write(e)
        versions.set(bucket, e.seq)
      }
      const prior = held.get(bucket)
      const rev = versions.get(bucket) ?? initial.length - 1
      const fresh = reuse && prior?.rev === rev
      const reply = structuredClone(fresh ? { bucket, rev } : { bucket, rev, rows: view.read(bucket) })
      if (reply.rows) {
        held.set(bucket, reply)
        if (round >= 0) pages++
      }
      const out = held.get(bucket)
      assert.equal(out.rev, rev)
      digest += out.rows[0].seq + out.rows.length
    }
    if (round >= 0) times.push((performance.now() - start) * 1000 / projects)
  }
  return { every, reuse, pages, digest, p50us: percentile(times, 0.50), p95us: percentile(times, 0.95) }
}
const transfers = [0, 10, 1].map(every => {
  const full = handoff(false, every), versioned = handoff(true, every)
  assert.equal(full.digest, versioned.digest)
  return { full, versioned }
})


console.log(JSON.stringify({
  node: process.version, platform: platform(), arch: arch(), projects, jobs, turns, page,
  comparisons, checksum, warm, mixed, updates, copied, transfers,
}, null, 2))
