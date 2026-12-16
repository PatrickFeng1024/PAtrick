import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import {
  computeThreeWayDiff,
  createMarkdownWorkspaceStore,
  openDatabase,
  parseMarkdownDocument,
  serializeMarkdownDocument,
  WorkspaceDocConflictError,
  WorkspaceDocNotFoundError,
  WorkspaceDocPathError,
} from '@patrick/storage';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempSetup() {
  const dir = mkdtempSync(join(tmpdir(), 'patrick-md-store-'));
  dirs.push(dir);
  const db = openDatabase(join(dir, 'patrick.db'));
  const workspaceDir = join(dir, 'workspace');
  const store = createMarkdownWorkspaceStore({ db, workspaceDir });
  return { dir, db, workspaceDir, store };
}

test('parses SKILL.md-compatible YAML frontmatter and serializes roundtrip cleanly', () => {
  const raw = [
    '---',
    'name: release-checklist',
    'description: "Ensure zero native addons & passing matrix"',
    'kind: standard',
    'tags: [ci, release, "node:sqlite"]',
    'updated_at: 2026-12-06T12:00:00Z',
    '---',
    '',
    '# Release Checklist',
    '',
    'Run lint, typecheck, and all unit/integration tests before merging.',
  ].join('\n');

  const parsed = parseMarkdownDocument(raw, 'standards/release.md');
  expect(parsed.title).toBe('release-checklist');
  expect(parsed.kind).toBe('standard');
  expect(parsed.summary).toBe('Ensure zero native addons & passing matrix');
  expect(parsed.tags).toEqual(['ci', 'release', 'node:sqlite']);

  const roundtrip = serializeMarkdownDocument(parsed.frontmatter, parsed.body);
  const reparsed = parseMarkdownDocument(roundtrip, 'standards/release.md');
  expect(reparsed.title).toBe('release-checklist');
  expect(reparsed.tags).toEqual(['ci', 'release', 'node:sqlite']);
  expect(reparsed.body.trim()).toBe(parsed.body.trim());
});

test('falls back to H1 heading and multiline dash tags when summary/title absent', () => {
  const raw = [
    '---',
    'tags:',
    '  - 复盘',
    '  - 架构规范',
    '---',
    '',
    '# 多端同步经验沉淀',
    '',
    '使用单一 SQLite 数据库并结合 trigram 全文检索实现毫秒级检索。',
  ].join('\n');

  const parsed = parseMarkdownDocument(raw, 'knowledge/sync.md');
  expect(parsed.kind).toBe('knowledge');
  expect(parsed.title).toBe('多端同步经验沉淀');
  expect(parsed.tags).toEqual(['复盘', '架构规范']);
  expect(parsed.summary).toContain('SQLite');
});

test('enforces strict path bounds and rejects symlink escape', () => {
  const { dir, db, workspaceDir, store } = tempSetup();
  store.ensureStructure();
  const outsideFile = join(dir, 'secret.md');
  writeFileSync(outsideFile, '# Secret\nDo not leak\n');
  const symlinkPath = join(workspaceDir, 'knowledge', 'escape.md');
  symlinkSync(outsideFile, symlinkPath);

  try {
    expect(() => store.readDoc('/abs/path.md')).toThrow(WorkspaceDocPathError);
    expect(() => store.readDoc('../secret.md')).toThrow(WorkspaceDocPathError);
    expect(() => store.readDoc('knowledge/../../secret.md')).toThrow(WorkspaceDocPathError);
    expect(() => store.readDoc('knowledge/note.txt')).toThrow(WorkspaceDocPathError);
    expect(() => store.writeDoc({ path: 'knowledge\\bad.md', content: '# bad' })).toThrow(WorkspaceDocPathError);
    expect(() => store.readDoc('knowledge/escape.md')).toThrow(WorkspaceDocPathError);
    expect(() => store.readDoc('knowledge/missing.md')).toThrow(WorkspaceDocNotFoundError);
  } finally {
    db.close();
  }
});

test('a write through an in-workspace file link replaces the link and preserves its target', () => {
  const { db, store, workspaceDir } = tempSetup();
  try {
    const original = store.writeDoc({ path: 'original.md', content: '# Original' });
    symlinkSync(join(workspaceDir, 'original.md'), join(workspaceDir, 'link.md'));
    expect(store.syncPath('link.md')?.sha256).toBe(original.sha256);
    store.writeDoc({ path: 'link.md', content: '# Independent file', expectedSha256: original.sha256 });
    expect(store.readDoc('link.md').content).toBe('# Independent file');
    expect(store.readDoc('original.md').content).toBe('# Original');
  } finally {
    db.close();
  }
});

test('supports atomic write, optimistic expectedSha256 lock, FTS5 trigram and 1-2 char search, and watcher sync', async () => {
  const { db, workspaceDir, store } = tempSetup();
  try {
    const initial = store.writeDoc({
      path: 'knowledge/architecture-notes.md',
      content: '---\ntitle: PAtrick 轻量化架构笔记\ntags: [v2-lite, sqlite]\n---\n\n使用内置 node:sqlite 驱动和 trigram 全文检索。\n',
      expectedSha256: null,
    });
    expect(existsSync(join(workspaceDir, 'knowledge/architecture-notes.md'))).toBe(true);
    expect(initial.kind).toBe('knowledge');

    expect(() => store.writeDoc({
      path: 'knowledge/architecture-notes.md',
      content: '# stale overwrite',
      expectedSha256: '0'.repeat(64),
    })).toThrow(WorkspaceDocConflictError);

    const updated = store.writeDoc({
      path: 'knowledge/architecture-notes.md',
      content: '---\ntitle: PAtrick 轻量化架构笔记\ntags: [v2-lite, sqlite]\n---\n\n使用内置 node:sqlite 驱动，彻底告别 C++ 编译和 Obsidian。\n',
      expectedSha256: initial.sha256,
    });
    expect(updated.sha256).not.toBe(initial.sha256);

    const chineseTrigramHits = store.searchDocs({ query: '轻量化架构' });
    expect(chineseTrigramHits.map((h) => h.path)).toContain('knowledge/architecture-notes.md');

    const englishHits = store.searchDocs({ query: 'trigram' });
    expect(englishHits.map((h) => h.path)).toEqual([]);

    const obsidianHits = store.searchDocs({ query: 'Obsidian' });
    expect(obsidianHits.map((h) => h.path)).toContain('knowledge/architecture-notes.md');

    const twoCharHits = store.searchDocs({ query: '架构' });
    expect(twoCharHits.map((h) => h.path)).toContain('knowledge/architecture-notes.md');

    const oneCharHits = store.searchDocs({ query: '轻' });
    expect(oneCharHits.map((h) => h.path)).toContain('knowledge/architecture-notes.md');

    let syncEvents = 0;
    const watcher = store.startWatcher({
      debounceMs: 40,
      onSync: () => { syncEvents += 1; },
    });
    try {
      mkdirSync(join(workspaceDir, 'standards/candidates'), { recursive: true });
      writeFileSync(
        join(workspaceDir, 'standards/candidates/pr-review.md'),
        '# Candidate Review Rule\n\nAlways attach 3-way diff evidence.\n',
      );
      await expect.poll(() => syncEvents, { timeout: 3000 }).toBeGreaterThanOrEqual(1);
      const docs = store.listDocs({ kind: 'candidate' });
      expect(docs.map((d) => d.path)).toEqual(['standards/candidates/pr-review.md']);
      expect(readFileSync(join(workspaceDir, 'standards/candidates/pr-review.md'), 'utf8')).toContain('3-way diff');
    } finally {
      watcher.close();
    }

    expect(() => store.deleteDoc({ path: 'knowledge/architecture-notes.md', expectedSha256: initial.sha256 })).toThrow(WorkspaceDocConflictError);
    expect(store.deleteDoc({ path: 'knowledge/architecture-notes.md', expectedSha256: updated.sha256 })).toEqual({
      deleted: true,
      path: 'knowledge/architecture-notes.md',
    });
    expect(store.searchDocs({ query: '轻量化架构' })).toEqual([]);
  } finally {
    db.close();
  }
});

test('switching directories fully refreshes metadata and indexes each physical file once', () => {
  const { dir, db, store } = tempSetup();
  try {
    const path = 'knowledge/shared.md';
    const content = '# Shared\n\nSearchable contents.\n';
    const previous = store.writeDoc({ path, content });
    const revision = store.workspaceRevision;
    const next = join(realpathSync(dir), 'next');
    mkdirSync(join(next, 'knowledge'), { recursive: true });
    const nextFile = join(next, path);
    writeFileSync(nextFile, content);
    const mtime = new Date('2025-02-01T12:00:00Z');
    utimesSync(nextFile, mtime, mtime);
    symlinkSync(next, join(next, 'knowledge', 'cycle'), 'dir');
    symlinkSync(join(next, 'knowledge'), join(next, 'alias'), 'dir');
    symlinkSync(join(next, 'missing'), join(next, 'broken'), 'dir');
    symlinkSync(nextFile, join(next, 'alias.md'));

    store.switchDirectory(next);

    expect(store.workspaceRevision).toBe(revision + 1);
    expect(store.countDocs()).toBe(1);
    expect(store.listDocs()).toMatchObject([{ path, sha256: previous.sha256, mtimeMs: +mtime, updatedAt: mtime.toISOString() }]);
    expect(store.searchDocs({ query: 'Searchable' }).map((doc) => doc.path)).toEqual([path]);
    expect(store.syncAll()).toEqual({ synced: 0, removed: 0, total: 1 });
  } finally {
    db.close();
  }
});

test('the workspace revision observes physical replacement and allows the same directory to recover', () => {
  const { dir, db, workspaceDir, store } = tempSetup();
  try {
    const offline = join(dir, 'offline');
    const replacement = join(dir, 'replacement');
    mkdirSync(replacement);
    const revision = store.workspaceRevision;

    renameSync(workspaceDir, offline);
    expect(store.available).toBe(false);
    expect(store.workspaceRevision).toBe(revision);
    renameSync(offline, workspaceDir);
    expect(store.workspaceRevision).toBe(revision);

    renameSync(workspaceDir, offline);
    renameSync(replacement, workspaceDir);
    expect(store.workspaceRevision).toBe(revision + 1);
    expect(store.workspaceRevision).toBe(revision + 1);
  } finally {
    db.close();
  }
});

test('a failed settings transaction keeps the previous index, directory and watcher', async () => {
  const { dir, db, workspaceDir, store } = tempSetup();
  const previous = store.writeDoc({ path: 'previous.md', content: '# Previous searchable content' });
  const next = join(realpathSync(dir), 'next');
  mkdirSync(next);
  writeFileSync(join(next, 'next.md'), '# Candidate searchable content');
  const setting = 'markdown_workspace_directory';
  const settingRow = () => db.prepare('SELECT value_json FROM local_runtime_settings WHERE setting_key = ?').get(setting);
  const revision = store.workspaceRevision;
  let syncEvents = 0;
  const watcher = store.startWatcher({ debounceMs: 25, onSync: () => { syncEvents += 1; } });
  try {
    expect(() => store.switchDirectory(next, {
      persist: () => {
        expect(db.inTransaction).toBe(true);
        db.prepare('INSERT INTO local_runtime_settings (setting_key, value_json, updated_at) VALUES (?, ?, ?)')
          .run(setting, JSON.stringify(next), new Date().toISOString());
        throw new Error('settings write failed');
      },
    })).toThrow('settings write failed');
    expect(settingRow()).toBeUndefined();
    expect(store.workspaceDir).toBe(workspaceDir);
    expect(store.workspaceRevision).toBe(revision);
    expect(store.listDocs()).toMatchObject([{ path: previous.path, sha256: previous.sha256 }]);
    expect(store.searchDocs({ query: 'searchable' }).map((doc) => doc.path)).toEqual(['previous.md']);

    writeFileSync(join(workspaceDir, 'external.md'), '# Original directory is still watched');
    await expect.poll(() => syncEvents).toBeGreaterThan(0);
    expect(store.listDocs().map((doc) => doc.path)).toEqual(['external.md', 'previous.md']);

    store.switchDirectory(next);
    writeFileSync(join(workspaceDir, 'stale.md'), '# Old directory change');
    writeFileSync(join(next, 'external.md'), '# New directory is now watched');
    await expect.poll(() => store.listDocs().map((doc) => doc.path)).toEqual(['external.md', 'next.md']);
  } finally {
    watcher.close();
    db.close();
  }
});

test('rebuilds replace stale index rows and rescans detect edits with the same size and mtime', () => {
  const { db, store, workspaceDir } = tempSetup();
  try {
    const first = join(workspaceDir, 'first.md');
    const mtime = new Date('2025-02-01T12:00:00Z');
    writeFileSync(first, '# Previous content');
    utimesSync(first, mtime, mtime);
    writeFileSync(join(workspaceDir, 'second.md'), '# Previous content');
    for (let index = 0; index < 64; index++) {
      writeFileSync(join(workspaceDir, `extra-${index}.md`), '# Additional note');
    }
    expect(store.syncAll()).toEqual({ synced: 66, removed: 0, total: 66 });
    expect(store.countDocs()).toBe(66);
    writeFileSync(first, '# Modified content');
    utimesSync(first, mtime, mtime);
    expect(store.syncAll()).toEqual({ synced: 1, removed: 0, total: 66 });
    expect(store.searchDocs({ query: 'Previous' }).map(hit => hit.path)).toEqual(['second.md']);
    expect(store.searchDocs({ query: 'Modified' }).map(hit => hit.path)).toEqual(['first.md']);
    expect(store.searchDocs({ query: 'content' })).toHaveLength(2);
    expect(store.syncAll()).toEqual({ synced: 0, removed: 0, total: 66 });

    renameSync(join(workspaceDir, 'second.md'), join(workspaceDir, 'renamed.md'));
    const fresh = createMarkdownWorkspaceStore({ db, workspaceDir });
    expect(fresh.syncAll()).toEqual({ synced: 66, removed: 1, total: 66 });
    expect(fresh.countDocs()).toBe(66);
    expect(fresh.searchDocs({ query: 'Previous' }).map(hit => hit.path)).toEqual(['renamed.md']);
    expect(fresh.searchDocs({ query: 'Additional', limit: 100 })).toHaveLength(64);
    expect(db.prepare('SELECT count(*) AS n FROM docs_fts').get()).toEqual({ n: 66 });
    const restart = () => createMarkdownWorkspaceStore({ db, workspaceDir });
    const changes = db.prepare('SELECT total_changes() AS total');
    const before = changes.get();
    expect(restart().syncAll()).toEqual({ synced: 66, removed: 0, total: 66 });
    expect(changes.get()).toEqual(before);
    writeFileSync(join(workspaceDir, 'extra-0.md'), '# Additional note updated');
    expect(fresh.syncAll()).toEqual({ synced: 1, removed: 0, total: 66 });
    const reordered = changes.get();
    expect(restart().searchDocs({ query: 'updated' })).toHaveLength(1);
    expect(changes.get()).toEqual(reordered);
    db.exec(`UPDATE docs_fts SET body = 'stale text' WHERE path = 'first.md'`);
    expect(restart().searchDocs({ query: 'stale' })).toEqual([]);
    db.exec(`UPDATE workspace_docs SET title = 'wrong' WHERE path = 'first.md'`);
    expect(restart().listDocs({ prefix: 'first' })[0]?.title).toBe('Modified content');
    db.exec(`INSERT INTO docs_fts(path, body) VALUES ('first.md', 'stale text')`);
    expect(restart().searchDocs({ query: 'stale' })).toEqual([]);
    db.exec(`DELETE FROM docs_fts WHERE path = 'first.md'`);
    expect(restart().searchDocs({ query: 'Modified' })).toHaveLength(1);
    const bulk = restart();
    bulk.syncAll();
    for (let index = 0; index < 64; index++) {
      writeFileSync(join(workspaceDir, `extra-${index}.md`), '# Bulk update');
    }
    rmSync(first);
    writeFileSync(join(workspaceDir, "quote's [note].md"), '# Bulk update');
    expect(bulk.syncAll()).toEqual({ synced: 65, removed: 1, total: 66 });
    expect(bulk.searchDocs({ query: 'Additional' })).toHaveLength(0);
    expect(bulk.searchDocs({ query: 'Modified' })).toHaveLength(0);
    expect(bulk.searchDocs({ query: 'Bulk update', limit: 100 })).toHaveLength(65);
    expect(bulk.searchDocs({ query: 'Previous' })).toHaveLength(1);
  } finally {
    db.close();
  }
});

test('a directory swapped for a symlink just before opening a scanned file leaves the index intact', () => {
  const { dir, db, store, workspaceDir } = tempSetup();
  const open = vi.mocked(openSync);
  const actualOpen = open.getMockImplementation()!;
  try {
    store.writeDoc({ path: 'previous.md', content: '# Previous' });
    const nested = join(realpathSync.native(workspaceDir), 'nested');
    const outside = join(dir, 'outside');
    mkdirSync(nested);
    mkdirSync(outside);
    const note = join(nested, 'note.md');
    writeFileSync(note, '# Inside');
    writeFileSync(join(outside, 'note.md'), '# Outside');
    open.mockImplementation((path, flags, mode) => {
      if (path === note) {
        renameSync(nested, join(dir, 'original'));
        symlinkSync(outside, nested, 'dir');
      }
      return actualOpen(path, flags, mode);
    });

    expect(() => store.syncAll()).toThrow(WorkspaceDocPathError);
    expect(db.prepare('SELECT path FROM docs_fts').all()).toEqual([{ path: 'previous.md' }]);
  } finally {
    open.mockImplementation(actualOpen);
    db.close();
  }
});

test('three-way merge keeps the original tie break at repeated suffix lines and CRLF boundaries', () => {
  const repeated = computeThreeWayDiff({ base: 'a\nb', current: 'b\nb', incoming: 'a\nb\nc' });
  expect(repeated.merged).toBeNull();
  expect(repeated.hunks.at(-1)).toEqual({ kind: 'conflict', base: [], current: ['b'], incoming: ['c'] });
  expect(computeThreeWayDiff({ base: 'a\nb\nb', current: 'b', incoming: 'a\nb' }).merged).toBe('b');
  const blank = computeThreeWayDiff({ base: '标题\r\n\r\n内容\r\n', current: '标题\n补充\n\n内容\n', incoming: '标题\n\n新内容\n' });
  expect(blank.merged).toBe('标题\n补充\n\n新内容\n');
  expect(blank.stats).toEqual({ unchanged: 2, localOnly: 1, incomingOnly: 1, conflicts: 0 });
  const middle = Array.from({ length: 20000 }, (_, index) => String(index)).join('\n');
  const merged = computeThreeWayDiff({
    base: `start\n${middle}\nend`, current: `first\n${middle}\nend`, incoming: `start\n${middle}\nlast`,
  });
  expect(merged.hunks).toHaveLength(3);
  expect(merged.merged).toEqual(`first\n${middle}\nlast`);
  const wide = { base: `start\n${middle}\nend`, current: `first\n${middle}\nlast` };
  expect(computeThreeWayDiff({ ...wide, incoming: wide.base }).merged).toBe(wide.current);
  const independent = computeThreeWayDiff({ ...wide, incoming: wide.base.replace('\n9000\n', '\ninserted\n9000\n') });
  expect(independent.merged).toEqual(wide.current.replace('\n9000\n', '\ninserted\n9000\n'));
  const uncertain = computeThreeWayDiff({ ...wide, incoming: `start\n${middle}\nexternal` });
  expect(uncertain.merged).toBeNull();
  expect(uncertain.hunks.at(-1)).toEqual({ kind: 'conflict', base: ['end'], current: ['last'], incoming: ['external'] });
  const rewrite = computeThreeWayDiff({ ...wide, current: 'new\n'.repeat(20000), incoming: 'other\n'.repeat(20000) });
  expect(rewrite.merged).toBeNull();
  expect(rewrite.stats.conflicts).toEqual(1);
});

test('computeThreeWayDiff cleanly merges disjoint edits and flags overlapping conflicts', () => {
  const base = ['line 1', 'line 2', 'line 3', 'line 4'].join('\n') + '\n';
  const current = ['line 1 (local)', 'line 2', 'line 3', 'line 4'].join('\n') + '\n';
  const incoming = ['line 1', 'line 2', 'line 3', 'line 4 (candidate)'].join('\n') + '\n';

  const clean = computeThreeWayDiff({ base, current, incoming });
  expect(clean.hasConflicts).toBe(false);
  expect(clean.stats.localOnly).toBe(1);
  expect(clean.stats.incomingOnly).toBe(1);
  expect(clean.merged).toBe(['line 1 (local)', 'line 2', 'line 3', 'line 4 (candidate)'].join('\n') + '\n');

  const conflictingIncoming = ['line 1 (incoming conflict)', 'line 2', 'line 3', 'line 4'].join('\n') + '\n';
  const conflicted = computeThreeWayDiff({ base, current, incoming: conflictingIncoming });
  expect(conflicted.hasConflicts).toBe(true);
  expect(conflicted.merged).toBeNull();
  expect(conflicted.stats.conflicts).toBe(1);
  expect(conflicted.hunks.find((h) => h.kind === 'conflict')).toEqual({
    kind: 'conflict',
    base: ['line 1'],
    current: ['line 1 (local)'],
    incoming: ['line 1 (incoming conflict)'],
  });
});
