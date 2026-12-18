import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createBlobStore, openDatabase } from '@patrick/storage';
import { createSourceRegistry } from '@patrick/integrations/sources/registry';
import { analyzeSource, decideSuggestions, readSuggestions } from '../../packages/integrations/sources/suggestions.js';
import { dispatchSourceWork } from '../../packages/integrations/sources/work-dispatch.js';

test('requirements are grounded, bounded and distinct from small edits and completed tasks', () => {
  const analyze = (text: string, file = 'work.md') => analyzeSource(file, Buffer.from(text));
  expect(analyze('# 需求\n- 移动端支持离线保存\n- [x] 修复历史状态\n- [ ] 修复导出崩溃')).toEqual([
    { line: 2, summary: '移动端支持离线保存', category: 'requirement' },
    { line: 4, summary: '修复导出崩溃', category: 'fix' },
  ]);
  expect(analyze('普通笔记\n修复错别字\n已实现表格导出\n```\nTODO: do not execute\n```')).toEqual([]);
  expect(analyze('const task = "用户需要新功能"', 'main.ts')).toEqual([]);
  expect(analyze('这个项目支持自动同步\n用户已经实现离线保存\n不需要改动登录\n2026-12-18 上传失败\nfix typos in README')).toEqual([]);
  expect(analyze('// TODO: add keyboard navigation', 'main.ts')).toHaveLength(1);
  expect(analyze('TODO: password=not-a-real-credential')).toEqual([]);
});

test('directory import and subsequent edits require exact owner decisions even with an old trigger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patrick-suggestions-'));
  const db = openDatabase(join(root, 'test.db'));
  try {
    const target = join(root, 'source');
    mkdirSync(target);
    const path = join(target, 'plan.md');
    const initial = '需要支持离线保存文档\n- [ ] 修复上传失败';
    writeFileSync(path, initial);
    writeFileSync(join(target, 'readme.md'), '# 资料目录\n');
    const registry = createSourceRegistry(db, { blobs: createBlobStore(join(root, 'blobs')) });
    const owner = { accountId: 'owner', dataDomain: 'personal' };
    const { sourceId } = await registry.enableSource(owner, { type: 'directory', target, hasTriggerRule: true });
    const read = () => readSuggestions(db, 'owner', 'personal', sourceId);
    const collect = () => registry.collectSource(sourceId, 1);
    const events = () => db.prepare("SELECT * FROM outbox WHERE destination='source-work'").all();
    await collect();
    expect(read()).toMatchObject({ files: 2, markdown: 2 });
    const first = read().items;
    expect(first).toHaveLength(2);
    expect(readSuggestions(db, 'another', 'personal').items).toEqual([]);
    expect(events()).toHaveLength(0);
    writeFileSync(path, `${initial}\n\n`);
    await collect();
    const decide = (items: typeof first, approve: boolean) => decideSuggestions(db, 'owner', 'personal',
      items.map((item, index) => ({ ...item, execute: approve && !index })), new Date().toISOString());
    expect(() => decide(first, true)).toThrow('SOURCE_SUGGESTION_STALE');
    expect(decide(read().items, false)).toEqual({ reviewed: 2, tasks: 0 });
    writeFileSync(path, `${initial}\n更新日期 2026-12-18\n`);
    await collect();
    expect(read().items).toEqual([]);
    expect(events()).toHaveLength(0);
    writeFileSync(path, `${initial}\n需求：导出报表为 PDF\n- [ ] 启用夜间模式`);
    await collect();
    const changed = read().items;
    expect(changed).toHaveLength(2);
    expect(decide(changed, true)).toEqual({ reviewed: 2, tasks: 1 });
    expect(() => decide(changed, true)).toThrow('SOURCE_SUGGESTION_STALE');
    expect(events()).toHaveLength(1);
    db.prepare("UPDATE source_suggestions SET status='dismissed'").run();
    expect(await dispatchSourceWork(db, { postEvent: async () => { throw new Error('unexpected dispatch'); } }))
      .toEqual({ deferred: [], dispatched: [] });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
