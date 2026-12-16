import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import { computeThreeWayDiff, createMarkdownWorkspaceStore, openDatabase } from '@patrick/storage';
import { SOURCE_CHANGE_RULE } from '@patrick/integrations/autoloop/client';
import { createEmbeddedEngine } from '../../apps/service/src/local-engine.ts';

const tracked = execFileSync('git', ['ls-files', '-z', 'apps', 'packages', 'deploy', 'desktop', 'scripts'], { encoding: 'utf8' });
const files = tracked.split('\0').filter(path => /\.(ts|tsx|mjs|mts|js|css|swift|sql|sh|ps1|command|bat|cc|h|html)$/.test(path));
const counts = {};
const edges = new Set();
const workspaces = new Map(files.filter(path => /^(apps|packages)\//.test(path))
  .map(path => [path.split('/')[1], path.split('/').slice(0, 2).join('/')]));
for (const path of files) {
  const group = path.split('/').slice(0, 2).join('/').replace(/^scripts\/.*/, 'scripts');
  const text = readFileSync(path, 'utf8');
  const lines = text.split('\n').length - Number(text.endsWith('\n'));
  counts[group] = (counts[group] ?? 0) + lines;
  if (!/^(apps|packages)\/.*\.(ts|tsx|js|mjs|mts)$/.test(path)) continue;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    const name = specifier.text;
    const target = name.startsWith('@patrick/') ? workspaces.get(name.split('/')[1])
      : name.startsWith('.') ? normalize(join(dirname(path), name)).replaceAll('\\', '/').split('/').slice(0, 2).join('/') : '';
    if (target && target !== group && /^(apps|packages)\//.test(target)) edges.add(`${path} -> ${target}`);
  }
}
console.log({ cpu: cpus()[0]?.model, node: process.version, files: files.length, counts,
  lines: Object.values(counts).reduce((sum, lines) => sum + lines, 0), edges: edges.size });

async function measure(label, operation, check, samples = 21) {
  const times = [];
  for (let index = -3; index < samples; index++) {
    const start = performance.now();
    const output = await operation();
    const elapsed = performance.now() - start;
    await check(output);
    if (index >= 0) times.push(elapsed);
  }
  times.sort((left, right) => left - right);
  const quantile = fraction => Number(times[Math.ceil(samples * fraction) - 1].toFixed(3));
  console.log({ label, samples, medianMs: quantile(0.5), p95Ms: quantile(0.95) });
}

const lines = Array.from({ length: 2000 }, (_, index) => `第 ${index} 行，计划与复盘`);
const base = lines.join('\n');
const input = { base, current: lines.with(401, '本机修改').join('\n'), incoming: lines.with(1577, '外部修改').join('\n') };
const expected = lines.with(401, '本机修改').with(1577, '外部修改').join('\n');
await measure('merge', () => computeThreeWayDiff(input), result => assert.equal(result.merged, expected));
const distant = { base, current: lines.with(0, '首行').with(-1, '末行').join('\n'), incoming: base };
await measure('distant', () => computeThreeWayDiff(distant), result => assert.equal(result.merged, distant.current));

const directory = mkdtempSync(join(tmpdir(), 'patrick-bench-'));
let database;
try {
  database = openDatabase(join(directory, 'patrick.db'));
  const engine = createEmbeddedEngine({ db: database });
  try {
    const client = engine.clientForRole('native-work');
    database.prepare(`WITH RECURSIVE jobs(number) AS (VALUES (1) UNION ALL SELECT number+1 FROM jobs WHERE number < 10000)
      INSERT INTO local_runs(rule_name, rule_group, priority, subject, state, created_at, updated_at)
      SELECT ?, 'work', 0, 'subject-' || number, 'queued', '2026-01-01', '2026-01-01' FROM jobs`).run(SOURCE_CHANGE_RULE);
    await measure('claim', () => client.claim('bench'), async job => {
      assert.equal(job.rule.name, SOURCE_CHANGE_RULE);
      assert.ok(engine.cancelRun(job.run));
      await engine.passes.flush();
    });
    const questions = engine.clientForRole('consultation');
    await measure('no matching role', () => questions.claim('idle'), job => assert.equal(job, null));
  } finally {
    await engine.close();
  }
  const workspaceDir = join(directory, 'workspace');
  const createStore = () => createMarkdownWorkspaceStore({ db: database, workspaceDir });
  let store = createStore();
  store.ensureStructure();
  const total = 2000;
  for (let index = 0; index < total; index++) {
    writeFileSync(join(workspaceDir, `note-${index}.md`), `# Note ${index}\n\n每周计划 ${index}\n`);
  }
  await measure('reindex', () => {
    store = createStore();
    return store.syncAll();
  }, result => {
    assert.deepEqual(result, { synced: total, removed: 0, total });
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM docs_fts').get().n, total);
  });
  await measure('rescan', () => store.syncAll(), result => assert.equal(result.synced, 0));
  await measure('search', () => store.searchDocs({ query: '每周计划', limit: 20 }), result => assert.equal(result.length, 20));
  await measure('setup count', () => store.countDocs?.() ?? store.listDocs().length, result => assert.equal(result, total));
  const changed = 500;
  function editFiles(round) {
    for (let index = 0; index < changed; index++) {
      writeFileSync(join(workspaceDir, `note-${index}.md`), `# Note ${index}\n\n每周计划 ${index} 第 ${round} 次修改\n`);
    }
  }
  let revision = 1;
  editFiles(revision);
  await measure('edit 500', () => store.syncAll(), result => {
    assert.deepEqual(result, { synced: changed, removed: 0, total });
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM docs_fts').get().n, total);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM docs_fts WHERE body LIKE ?').get(`%第 ${revision} 次修改%`).n, changed);
    editFiles(++revision);
  });
  for (let index = 0; index < changed; index++) {
    writeFileSync(join(workspaceDir, `note-${index}.md`), `# Note ${index}\n\n每周计划 ${index}\n`);
  }
  database.exec('DELETE FROM workspace_docs; DELETE FROM docs_fts');
  await measure('empty index', () => {
    store = createStore();
    return store.syncAll();
  }, result => {
    assert.deepEqual(result, { synced: total, removed: 0, total });
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM docs_fts').get().n, total);
    database.exec('DELETE FROM workspace_docs; DELETE FROM docs_fts');
  });
  console.log({ peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) });
} finally {
  database?.close();
  rmSync(directory, { recursive: true, force: true });
}
