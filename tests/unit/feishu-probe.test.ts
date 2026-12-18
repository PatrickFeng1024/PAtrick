import { expect, test } from 'vitest';
import { probeFeishuApp, selectFeishuIpv4 } from '../../packages/integrations/feishu/live-adapter.js';

test('only the local Feishu API accepts a uniform proxy DNS answer set', () => {
  const host = 'open.feishu.cn';
  const proxy = ['198.18.0.1', '198.19.255.254'];
  expect(selectFeishuIpv4(proxy, host, true)).toBe(proxy[0]);
  expect(selectFeishuIpv4(['1.1.1.1'], host)).toBe('1.1.1.1');
  expect(() => selectFeishuIpv4(proxy, host)).toThrow('FEISHU_TRANSPORT');
  for (const other of ['accounts.feishu.cn', 'open.feishu.cn.invalid', 'open.larksuite.com']) {
    expect(() => selectFeishuIpv4(proxy, other, true)).toThrow('FEISHU_TRANSPORT');
  }
  for (const address of ['198.17.255.255', '198.20.0.1', '198.18.0.256', '127.0.0.1', '169.254.169.254', '10.1.1.1', '::1']) {
    expect(() => selectFeishuIpv4([address], host, true)).toThrow('FEISHU_TRANSPORT');
    expect(() => selectFeishuIpv4([...proxy, address], host, true)).toThrow('FEISHU_TRANSPORT');
  }
  expect(() => selectFeishuIpv4(['1.1.1.1', ...proxy], host, true)).toThrow('FEISHU_TRANSPORT');
  expect(() => selectFeishuIpv4([], host, true)).toThrow('FEISHU_TRANSPORT');
});

const token = { code: 0, tenant_access_token: 'test-tenant-token' };
const tenant = { code: 0, data: { tenant: { tenant_key: 'tenant-1' } } };
const bot = { code: 0, bot: { open_id: 'ou_bot' } };

function probe(...responses: object[]) {
  return probeFeishuApp({ appId: 'cli_probe', appSecret: 'test-only', transport: async (url, take) => {
    const request = take(url);
    expect(request?.method).toBe(url.includes('tenant_access_token') ? 'POST' : 'GET');
    const result = responses.shift();
    if (result instanceof Error) throw result;
    if (!result) throw new Error('unexpected request');
    return { status: 200, headers: [], body: Buffer.from(JSON.stringify(result)) };
  } });
}

test('a live bot must identify its tenant even when the organization endpoint denies access', async () => {
  const denied = { code: 99991672 };
  await expect(probe(token, denied, bot)).rejects.toThrow('FEISHU_TENANT_KEY_MISSING');
  await expect(probe(token, denied, { code: 0, data: { bot: { open_id: 'ou_bot', tenant_key: 'tenant-1' } } }))
    .resolves.toMatchObject({ tenant_key: 'tenant-1', bot_open_id: 'ou_bot' });
  await expect(probe(token, tenant, denied)).rejects.toThrow('FEISHU_BOT_UNAVAILABLE');
  await expect(probe(token, tenant, { code: 0, bot: {} })).rejects.toThrow('FEISHU_BOT_UNAVAILABLE');
});

test('Feishu rejects bad credentials, throttling and transport failures with distinct safe codes', async () => {
  await expect(probe({ code: 10003, msg: 'sensitive upstream text' })).rejects.toThrow(/^FEISHU_TENANT_TOKEN_FAILED$/u);
  await expect(probe({ code: 99991400 })).rejects.toThrow('FEISHU_RATE_LIMIT');
  await expect(probe(token, new Error('FEISHU_TRANSPORT'), bot)).rejects.toThrow('FEISHU_TRANSPORT');
  await expect(probe(token, tenant, new Error('FEISHU_TRANSPORT'))).rejects.toThrow('FEISHU_TRANSPORT');
});

test('only an explicit tenant scope denial with a verified bot admits delayed tenant verification', async () => {
  function localProbe(tenantReply: object, botReply: object = bot) {
    const replies = [token, tenantReply, botReply];
    return probeFeishuApp({
      appId: 'cli_probe', appSecret: 'test-only', allowPairingTenant: true,
      transport: async (url, take) => {
        take(url);
        const reply = replies.shift();
        return { status: reply === tenantReply ? 400 : 200, headers: [], body: Buffer.from(JSON.stringify(reply)) };
      },
    });
  }
  await expect(localProbe({ code: 99991672 })).resolves.toMatchObject({
    tenant_key: 'pending-tenant', bot_open_id: 'ou_bot', tenant_from_pairing: true,
  });
  await expect(localProbe({ code: 99991672 }, { code: 0, bot: {} })).rejects.toThrow('FEISHU_BOT_UNAVAILABLE');
  await expect(localProbe({ code: 0 })).rejects.toThrow('FEISHU_TENANT_KEY_MISSING');
  await expect(localProbe({ code: 99991400 })).rejects.toThrow('FEISHU_RATE_LIMIT');
});
