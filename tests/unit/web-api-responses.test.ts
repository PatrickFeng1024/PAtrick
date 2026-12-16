import { expect, expectTypeOf, test, vi } from 'vitest';
import type { RouteName, SnapshotRouteName } from '@patrick/contracts/resources';
import { ApiClient } from '../../apps/web/src/api/client.js';

const scope = { account_id: 'owner', data_domain: 'local', permission_epoch: 1 };
const asOf = '2040-01-01T00:00:00.000Z';
const watermark = { hub_seq: 1, domain_seq: 2 };
const source = {
  source_id: 'source', connector_type: 'directory', normalized_target: '/notes',
  frequency: 'poll', config_revision: 1, status: 'enabled', updated_at: asOf,
};

function snapshot(data: unknown) {
  return { schema_version: '1.0', scope, as_of: asOf, watermark, freshness: 'fresh', data };
}

function scopedClient(response: unknown) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(response));
  const api = new ApiClient(fetcher);
  api.authorize(scope);
  return { api, fetcher };
}

test('registered source lists expose typed data and reject invalid inputs', async () => {
  const page = { items: [source], next_cursor: null };
  const { api, fetcher } = scopedClient(snapshot(page));
  await expect(api.read('listSources', { cursor: '' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  expect(fetcher).not.toHaveBeenCalled();

  const result = await api.read('listSources');
  expect(result.data).toEqual(page);
  expectTypeOf(result.data.next_cursor).toEqualTypeOf<string | null>();
  expectTypeOf(result.data.items[0].source_id).toEqualTypeOf<string>();
  const receipts = scopedClient(snapshot({ items: [] })).api;
  await expect(receipts.read('getSourceReceipts', { id: source.source_id })).resolves.toMatchObject({ data: { items: [] } });
});

test.each([
  { items: [source], next_cursor: false },
  { items: [{ ...source, config_revision: 0 }], next_cursor: null },
  { items: [], next_cursor: null, unknown: true },
])('registered source lists reject malformed response data %#', async (page) => {
  const { api } = scopedClient(snapshot(page));
  await expect(api.read('listSources')).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
});

test('a valid typed snapshot outside the authorized domain still revokes reads', async () => {
  const page = { ...snapshot({ items: [source], next_cursor: null }), scope: { ...scope, data_domain: 'other' } };
  const { api, fetcher } = scopedClient(page);
  await expect(api.read('listSources')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(api.read('listSources')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('streaming and work delivery retain their separate read paths', async () => {
  expectTypeOf<Extract<RouteName<'read'>, 'listEvents'>>().toEqualTypeOf<'listEvents'>();
  expectTypeOf<Extract<SnapshotRouteName, 'listEvents'>>().toBeNever();
  const { api, fetcher } = scopedClient(snapshot({ state: 'delivered' }));
  await expect(api.read('listEvents')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  await expect(api.read('getWorkDelivery', { id: 'work' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  expect(fetcher).not.toHaveBeenCalled();

  const result = await api.readWorkDelivery('work', 1);
  expect(result.data).toEqual({ state: 'delivered' });
  expectTypeOf(result.data).toBeUnknown();
});

test('submitted inspections return typed records and reject malformed snapshots', async () => {
  const intent = { client_request_id: 'inspection', expected_revision: null, payload: {} };
  const { api } = scopedClient(snapshot({ records: [{ target: 'host', observed: 'ready' }] }));
  const result = await api.submit('inspectSettings', {}, intent);
  expect(result.data.records).toEqual([{ target: 'host', observed: 'ready' }]);
  expectTypeOf(result.data.records[0].observed).toEqualTypeOf<string>();

  const malformed = scopedClient(snapshot({ records: [{ target: 'host', observed: false }] })).api;
  await expect(malformed.submit('inspectSettings', {}, intent)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

test('direct diagnostics responses retain their registered strict schema', async () => {
  const preview = {
    preview_id: 'preview', revision: 1, watermark, manifest_hash: 'a'.repeat(64), expires_at: asOf,
    report: { schema_version: '1.0', projection: {
      freshness: 'unknown', as_of: null, work: null, connections: { vault: 'unknown', feishu: 'unknown' }, edits: null,
    } },
  };
  const request = {
    client_request_id: 'diagnostics', expected_revision: null, payload_hash: 'a'.repeat(64),
    payload: { request_scope: { ...scope, caller_id: 'web' } },
  };
  const { api } = scopedClient(preview);
  const result = await api.write('previewDiagnostics', {}, request);
  expect(result).toEqual(preview);
  expectTypeOf(result.preview_id).toEqualTypeOf<string>();

  const malformed = scopedClient({ ...preview, unexpected: true }).api;
  await expect(malformed.write('previewDiagnostics', {}, request)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
