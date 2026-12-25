// Synthetic disk cost only. No application data, no Electron, no OS cache flush.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'

const design = readFileSync(new URL('../PAtrick技术设计-V3.0.md', import.meta.url), 'utf8')
const schema = design.match(/CREATE TABLE events \([\s\S]+?\) STRICT;/)[0]
const folder = mkdtempSync(join(tmpdir(), 'patrick-probe-'))
const file = join(folder, 'synthetic.sqlite')
const hash = text => createHash('sha256').update(text).digest('hex')
const entries = 100000, works = 10000, items = 10500
function prepare() {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;')
    db.exec(schema)
    const add = db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)')
    db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < entries; i++) {
      const work = i % works, group = Math.floor(work / 100)
      add.run(i + 1, 'owner', 'project:' + group, 'work:' + work,
        Math.floor(i / works) + 1, 'op:' + i, 'progress', i,
        JSON.stringify({ v: 1, work, group, waiting: i % 7 === 0 }))
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  return Array.from({ length: items }, (_, i) => {
    const path = join(folder, (i < 10000 ? 'memory-' : 'standard-') + i + '.md')
    const text = '# Test ' + i + '\n' + 'Synthetic example. '.repeat(50) + '\n'
    writeFileSync(path, text, { flag: 'wx' })
    return { path, digest: hash(text) }
  })
}

function measure(files) {
  const start = performance.now()
  const db = new DatabaseSync(file, { readOnly: true })
  const latest = new Map()
  let n = 0
  try {
    for (const { seq, payload } of db.prepare('SELECT seq,payload FROM events ORDER BY seq').iterate()) {
      const row = JSON.parse(payload)
      latest.set(row.work, { seq, ...row })
      n++
    }
  } finally {
    db.close()
  }
  assert.equal(n, entries)
  assert.equal(latest.size, works)
  assert.equal(latest.get(0).seq, entries - works + 1)
  const split = performance.now()
  for (const { path, digest } of files) assert.equal(hash(readFileSync(path)), digest)
  const end = performance.now()
  const ms = x => Number(x.toFixed(2))
  return { replayMs: ms(split - start), verifyMs: ms(end - split), totalMs: ms(end - start) }
}

try {
  const files = prepare()
  const runs = Array.from({ length: 3 }, () => measure(files))
  console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, entries, works, items, runs }))
} finally {
  rmSync(folder, { recursive: true, force: true })
}
