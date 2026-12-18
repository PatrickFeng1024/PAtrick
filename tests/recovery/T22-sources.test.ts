import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createRecoveryRuntimeGate, createBlobStore, openDatabase } from '@patrick/storage';
import { createSourceRegistry, type RegistryOptions } from '../../packages/integrations/sources/registry.js';

// Test-only bypass for legacy state-machine assertions; this is not an admitted production reader.
vi.mock('../../packages/integrations/sources/directory-capability.js', async (load) => {
  const actual = await load<typeof import('../../packages/integrations/sources/directory-capability.js')>();
  return { ...actual, assertDirectoryReaderAvailable: () => {} };
});

const principal = { accountId: 'owner', dataDomain: 'personal' };
const at = '2026-11-17T06:00:00.000Z';

function fixture(options: Partial<RegistryOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'patrick-t22-sources-'));
  const db = openDatabase(join(root, 'local.sqlite'));
  const notes = join(root, 'notes');
  mkdirSync(notes);
  writeFileSync(join(notes, 'note.md'), 'A');
  const blobs = createBlobStore(join(root, 'blobs'));
  const putBlob = vi.spyOn(blobs, 'putBlob');
  const registry = createSourceRegistry(db, { ...options, blobs, now: options.now ?? (() => at) });
  const draft = { type: 'directory' as const, target: notes, excludes: [], hasTriggerRule: true,
    frequency: 'poll', history: 'none' as const };
  const counts = () => ({
    revisions: db.prepare('SELECT COUNT(*) AS n FROM source_revisions').get(),
    events: db.prepare('SELECT COUNT(*) AS n FROM domain_events').get(),
    receipts: db.prepare('SELECT COUNT(*) AS n FROM collection_receipts').get(),
    cursors: db.prepare('SELECT * FROM source_cursors').all(),
  });
  return { db, root, notes, blobs, putBlob, registry, draft, counts,
    close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('closed recovery refuses direct source enable before creating configuration or cursor authority', async () => {
  const f = fixture();
  try {
    createRecoveryRuntimeGate(f.db);
    await expect(f.registry.enableSource(principal, f.draft)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM source_configs').get()).toEqual({ n: 0 });
    expect(f.counts().cursors).toEqual([]);
  } finally { f.close(); }
});

test.each(['collect', 'wake'] as const)('closed recovery refuses a direct directory %s before blob or business writes', async (kind) => {
  const f = fixture();
  try {
    const enabled = await f.registry.enableSource(principal, f.draft);
    const before = f.counts();
    createRecoveryRuntimeGate(f.db);
    const run = () => kind === 'collect' ? f.registry.collectSource(enabled.sourceId, enabled.configRevision)
      : f.registry.wakeDirectory(enabled.sourceId, 'note.md');
    await expect(run()).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).not.toHaveBeenCalled();
    expect(f.counts()).toEqual(before);
  } finally { f.close(); }
});

test('recovery closure during the last cursor callback cannot commit staged source revisions', async () => {
  let closeGate = () => {};
  const f = fixture({ beforeCursorCommit: () => closeGate() });
  try {
    const enabled = await f.registry.enableSource(principal, f.draft);
    const before = f.counts();
    closeGate = () => { createRecoveryRuntimeGate(f.db); };
    await expect(f.registry.collectSource(enabled.sourceId, enabled.configRevision)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).toHaveBeenCalled();
    expect(f.counts()).toEqual(before);
  } finally { f.close(); }
});

test('recovery closure after one blob prevents staging another file and committing the batch', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.notes, 'other.md'), 'B');
    const enabled = await f.registry.enableSource(principal, f.draft);
    const before = f.counts();
    f.putBlob.mockImplementationOnce(async (bytes) => {
      createRecoveryRuntimeGate(f.db);
      return createHash('sha256').update(bytes).digest('hex');
    });
    await expect(f.registry.collectSource(enabled.sourceId, enabled.configRevision)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).toHaveBeenCalledTimes(1);
    expect(f.counts()).toEqual(before);
  } finally { f.close(); }
});

test('closed recovery preserves owner pause without granting new collection authority', async () => {
  const f = fixture();
  try {
    const enabled = await f.registry.enableSource(principal, f.draft);
    createRecoveryRuntimeGate(f.db);
    await expect(f.registry.pauseSource(enabled.sourceId)).resolves.toMatchObject({ kind: 'pause', accepted: true });
    expect(f.db.prepare('SELECT status FROM source_configs WHERE source_id=?').get(enabled.sourceId)).toEqual({ status: 'paused' });
    expect(f.putBlob).not.toHaveBeenCalled();
  } finally { f.close(); }
});

function admit(f: ReturnType<typeof fixture>, domain = principal.dataDomain) {
  f.db.prepare(`INSERT INTO recovery_domain_gates(data_domain,writer_epoch,status,activation_id,witness_revision,updated_at)
    VALUES (?,'epoch-1','open','activation-1','witness-1',?)`).run(domain, at);
  const gate = createRecoveryRuntimeGate(f.db);
  gate.admit({ domain, writerEpoch: 'epoch-1', activationId: 'activation-1', witnessRevision: 'witness-1' });
  return gate;
}

test('an admitted directory writes successfully, then live epoch drift closes the same handle', async () => {
  const f = fixture();
  try {
    admit(f);
    const enabled = await f.registry.enableSource(principal, f.draft);
    await expect(f.registry.collectSource(enabled.sourceId, enabled.configRevision)).resolves.toMatchObject({ accepted: true, count: 1 });
    const before = f.counts();
    f.putBlob.mockClear();
    f.db.prepare("UPDATE recovery_domain_gates SET writer_epoch='epoch-2'").run();
    writeFileSync(join(f.notes, 'note.md'), 'B');
    await expect(f.registry.collectSource(enabled.sourceId, enabled.configRevision)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).not.toHaveBeenCalled();
    expect(f.counts()).toEqual(before);
  } finally { f.close(); }
});

test('a peer handle cannot collect from a persisted SQL-open recovery gate without runtime admission', async () => {
  const f = fixture();
  let peer: ReturnType<typeof openDatabase> | undefined;
  try {
    const enabled = await f.registry.enableSource(principal, f.draft);
    admit(f);
    peer = openDatabase(join(f.root, 'local.sqlite'));
    const registry = createSourceRegistry(peer, { blobs: f.blobs, now: () => at });
    await expect(registry.collectSource(enabled.sourceId, enabled.configRevision)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).not.toHaveBeenCalled();
  } finally { peer?.close(); f.close(); }
});

test('source collection checks the stored source domain when another domain is admitted', async () => {
  const f = fixture();
  try {
    const enabled = await f.registry.enableSource({ ...principal, dataDomain: 'enterprise' }, f.draft);
    admit(f);
    await expect(f.registry.collectSource(enabled.sourceId, enabled.configRevision)).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    expect(f.putBlob).not.toHaveBeenCalled();
  } finally { f.close(); }
});

test('closed recovery prevents webhook staging and ignored-delivery acknowledgements', async () => {
  for (const origin of ['source', 'review'] as const) {
    const f = fixture();
    try {
      const tree = join(f.root, 'github');
      const docs = join(tree, 'fixture', 'notes', 'main', 'docs');
      mkdirSync(docs, { recursive: true });
      writeFileSync(join(docs, 'note.md'), 'synthetic webhook content');
      const registry = createSourceRegistry(f.db, { blobs: f.blobs, now: () => at, githubFixtureRoot: tree });
      const enabled = await registry.enableSource(principal, { type: 'github', target: 'github://fixture/notes',
        repo: 'fixture/notes', branch: 'main', path: 'docs' });
      const rawBody = Buffer.from(JSON.stringify({ repository: { full_name: 'fixture/notes' }, ref: 'refs/heads/main',
        ...(origin === 'review' ? { review: { state: 'commented' } } : {}), commits: [{ added: ['docs/note.md'], modified: [], removed: [] }] }));
      const secret = 'synthetic-test-signature';
      const signature = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
      const before = f.counts();
      createRecoveryRuntimeGate(f.db);
      await expect(registry.ingestGithubWebhook({ sourceId: enabled.sourceId, configRevision: 1, rawBody,
        secret, signature, deliveryId: 'closed-' + origin })).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
      expect(f.putBlob).not.toHaveBeenCalled();
      expect(f.db.prepare('SELECT * FROM webhook_deliveries').all()).toEqual([]);
      expect(f.counts()).toEqual(before);
    } finally { f.close(); }
  }
});

test.each(['revoke', 'admitted-domain'] as const)('ignored webhook timestamp cannot write delivery authority after %s', async (kind) => {
  const f = fixture();
  try {
    const tree = join(f.root, 'github');
    const docs = join(tree, 'fixture', 'notes', 'main', 'docs');
    mkdirSync(docs, { recursive: true });
    let duringClock = () => {};
    const registry = createSourceRegistry(f.db, { blobs: f.blobs, now: () => { duringClock(); return at; }, githubFixtureRoot: tree });
    const enabled = await registry.enableSource(principal, { type: 'github', target: 'github://fixture/notes',
      repo: 'fixture/notes', branch: 'main', path: 'docs' });
    admit(f);
    if (kind === 'admitted-domain') admit(f, 'enterprise');
    const rawBody = Buffer.from(JSON.stringify({ repository: { full_name: 'fixture/notes' }, ref: 'refs/heads/main',
      review: { state: 'commented' }, commits: [] }));
    const secret = 'synthetic-test-signature';
    const signature = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
    duringClock = () => {
      if (kind === 'revoke') createRecoveryRuntimeGate(f.db).revoke(principal.dataDomain);
      else f.db.prepare("UPDATE source_configs SET data_domain='enterprise' WHERE source_id=?").run(enabled.sourceId);
    };
    const ingesting = registry.ingestGithubWebhook({ sourceId: enabled.sourceId, configRevision: 1, rawBody,
      secret, signature, deliveryId: 'clock-review' });
    if (kind === 'revoke') await expect(ingesting).rejects.toThrow('RECOVERY_WRITE_BLOCKED');
    else await expect(ingesting).resolves.toMatchObject({ accepted: false, reason: 'SOURCE_IDENTITY_CHANGED' });
    expect(f.db.prepare('SELECT * FROM webhook_deliveries').all()).toEqual([]);
    expect(f.putBlob).not.toHaveBeenCalled();
  } finally { f.close(); }
});

test('collection final guard can pause its source without the outer commit undoing the reduction', async () => {
  let committing = false;
  const f = fixture({ beforeCursorCommit: () => { committing = true; } });
  try {
    const enabled = await f.registry.enableSource(principal, f.draft);
    admit(f);
    await expect(f.registry.collectSource(enabled.sourceId, 1, { signal: new AbortController().signal,
      isLive() { if (committing) void f.registry.pauseSource(enabled.sourceId); return true; } }))
      .resolves.toMatchObject({ accepted: false, reason: 'PAUSED' });
    expect(f.db.prepare('SELECT status FROM source_configs WHERE source_id=?').get(enabled.sourceId)).toEqual({ status: 'paused' });
    expect(f.db.prepare("SELECT kind FROM collection_receipts WHERE kind<>'enable'").all()).toEqual([{ kind: 'pause' }]);
  } finally { f.close(); }
});
