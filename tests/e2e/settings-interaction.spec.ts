import { expect } from '@playwright/test';
import en from '../../apps/web/src/i18n/en.json' with { type: 'json' };
import { feishuSetupCopy } from '../../apps/web/src/features/settings/FeishuSetupCopy.js';
import { applyFeishuChange, bot, connectFeishu, feishuRegion, pairFeishu, test, verifyFeishuMessage } from './settings-feishu-fixture.js';

const copy = feishuSetupCopy.en;
test.use({ locale: 'en-US' });

test('recovers a missing receipt only after review and a fresh explicit send', async ({ page, service }) => {
  await page.goto(service.origin + '/settings/interaction');
  await connectFeishu(page);
  await pairFeishu(page, service);
  const region = feishuRegion(page);
  const button = (name: string) => region.getByRole('button', { name, exact: true });
  service.fixture.failNextSend('denied');
  await button(copy.send).click();
  await expect(region.getByText(copy.testFailure.FEISHU_TEST_PERMISSION)).toBeVisible();
  expect(service.fixture.messages).toHaveLength(0);

  await button(copy.preview).click();
  service.fixture.failNextSend('disconnect');
  await button(copy.send).click();
  await expect(region.getByText(copy.test.unknown)).toBeVisible();
  await page.reload();
  await expect(button(copy.send)).toHaveCount(0);
  await expect(button(copy.preview)).toHaveCount(0);
  await button(copy.reviewAgain).click();
  await expect(region.getByText(copy.test.previewed)).toBeVisible();
  await expect(button(copy.reviewAgain)).toHaveCount(0);
  expect(service.fixture.messages).toHaveLength(1);
  const original = service.fixture.messages[0];
  expect(service.db.prepare('SELECT status FROM channel_tests WHERE test_id=?').pluck().get(original.uuid)).toBe('expired');
  await button(copy.send).click();
  await expect(region.getByText(copy.reply)).toBeVisible();
  expect(service.fixture.messages).toHaveLength(2);
  const sent = service.fixture.messages[1];
  expect(sent.uuid).not.toBe(original.uuid);
  expect(sent.receive_id).toBe(bot.owner);
  expect(await service.receive(`Late reply ${sent.uuid}`, bot.owner, original.id)).toMatchObject({ handled: false, reason: 'test_reply_mismatch' });
  expect(await service.receive('Received', bot.owner, sent.id)).toMatchObject({ handled: true, action: 'test_verified' });
  await expect(region.getByText(copy.enableNext)).toBeVisible();
  expect(service.db.prepare('SELECT COUNT(*) FROM channel_bindings').pluck().get()).toBe(1);
});

test('configures, rejects and confirms pairing, then persists verified Feishu enablement and disablement', async ({ page, service }) => {
  await page.goto(service.origin + '/settings');
  await page.getByRole('link', { name: en['settings.interaction'], exact: true }).click();
  await expect(page).toHaveURL(service.origin + '/settings/interaction');
  const region = feishuRegion(page);
  const state = (text: string) => region.getByText(text, { exact: true });

  await region.getByLabel(copy.appId).fill(bot.appId);
  await region.getByLabel(copy.secret, { exact: true }).fill('invalid-app-secret');
  await region.getByRole('button', { name: copy.connect, exact: true }).click();
  await expect(region.getByRole('alert')).toHaveText(copy.problems.feishu_credentials);
  await expect(region.getByLabel(copy.secret, { exact: true })).toHaveValue('');
  await expect(region.getByLabel(copy.appId)).toHaveValue(bot.appId);
  expect(service.db.prepare('SELECT COUNT(*) FROM channel_connections').pluck().get()).toBe(0);
  expect(service.fixture.credentialsUsed).toHaveLength(0);
  await connectFeishu(page);
  expect(service.fixture.messages).toHaveLength(0);
  expect(service.db.prepare('SELECT app_id,tenant_key,credential_version,status FROM channel_connections').get())
    .toEqual({ app_id: bot.appId, tenant_key: bot.tenant, credential_version: 1, status: 'needs_binding' });

  await pairFeishu(page, service, true);
  expect(service.db.prepare('SELECT owner_open_id,chat_id FROM channel_bindings').get())
    .toEqual({ owner_open_id: bot.owner, chat_id: bot.chat });
  await page.reload();
  await expect(state(copy.connection.needs_test)).toBeVisible();
  await expect(region.getByText(copy.setup, { exact: true })).toHaveCount(0);
  await verifyFeishuMessage(page, service);

  await applyFeishuChange(page, en['settings.enableFeishu'], undefined, true);
  expect(service.db.prepare('SELECT status,transport_mode FROM channel_connections').get())
    .toEqual({ status: 'ready', transport_mode: 'active' });
  await expect(state(copy.activeVerified)).toBeVisible();
  await page.reload();
  await expect(state(copy.activeVerified)).toBeVisible();
  await expect.soft(state(copy.transportUnavailable)).toBeHidden({ timeout: 2500 });
  await expect(region.getByText(bot.owner, { exact: false })).toBeHidden();
  await region.getByRole('button', { name: 'Manage connection' }).click();
  await applyFeishuChange(page, en['settings.disableFeishu']);
  expect(service.db.prepare('SELECT status,transport_mode FROM channel_connections').get())
    .toEqual({ status: 'disabled', transport_mode: 'disabled' });
  await expect.soft(region.getByRole('status').filter({ hasText: /^Disabled$/u })).toBeVisible({ timeout: 2500 });
  await expect(service.dispatchDelivery('disabled-channel')).rejects.toThrow('NOTIFICATION_UNAUTHORIZED');
  expect(service.fixture.messages).toHaveLength(1);
  await page.reload();
  await expect(region.getByRole('status').filter({ hasText: copy.connection.disabled })).toHaveText(copy.connection.disabled);
});

test('re-pairs a configured bot and restores the verified rotated connection after a process restart', async ({ page, service }) => {
  await page.goto(service.origin + '/settings/interaction');
  const region = feishuRegion(page);
  await connectFeishu(page);
  await pairFeishu(page, service);
  await verifyFeishuMessage(page, service);
  await applyFeishuChange(page, en['settings.enableFeishu']);

  const before = service.db.prepare('SELECT current_pairing_id,connection_epoch FROM channel_connections').get() as
    { current_pairing_id: string; connection_epoch: number };
  await region.getByRole('button', { name: 'Manage connection' }).click();
  await region.getByText(copy.changeIdentity, { exact: true }).click();
  await expect(region.getByText(copy.rebindWarning)).toBeVisible();
  await applyFeishuChange(page, en['settings.feishuRebind']);
  expect(service.db.prepare('SELECT current_pairing_id, current_test_id, owner_open_id, status, transport_mode, connection_epoch FROM channel_connections').get())
    .toEqual({ current_pairing_id: null, current_test_id: null, owner_open_id: null,
      status: 'needs_binding', transport_mode: 'probe', connection_epoch: before.connection_epoch + 1 });
  await pairFeishu(page, service);
  expect(service.db.prepare('SELECT current_pairing_id FROM channel_connections').pluck().get()).not.toBe(before.current_pairing_id);
  await verifyFeishuMessage(page, service);
  await applyFeishuChange(page, en['settings.enableFeishu']);
  const credential = service.db.prepare('SELECT credential_ref,credential_version FROM channel_connections').get() as
    { credential_ref: string; credential_version: number };

  const newSecret = region.getByLabel(copy.rotationSecret);
  await region.getByText(copy.rotationStage, { exact: true }).click();
  await newSecret.fill(bot.nextSecret);
  await region.getByRole('button', { name: copy.rotationStageSecret, exact: true }).click();
  await expect(region.getByRole('heading', { name: en['settings.feishuRotate'], exact: true })).toBeVisible();
  expect(service.db.prepare('SELECT credential_ref,credential_version FROM channel_connections').get()).toEqual(credential);
  await applyFeishuChange(page, en['settings.feishuRotate']);
  const rotated = service.db.prepare('SELECT credential_ref,credential_version,status FROM channel_connections').get() as
    { credential_ref: string; credential_version: number; status: string };
  expect(rotated).toMatchObject({ credential_version: 2, status: 'needs_binding' });
  expect(rotated.credential_ref).not.toBe(credential.credential_ref);
  await page.reload();
  await expect(region.getByText(copy.connection.needs_binding, { exact: true })).toBeVisible();
  await pairFeishu(page, service);
  await verifyFeishuMessage(page, service, bot.nextSecret);
  await applyFeishuChange(page, en['settings.enableFeishu']);
  expect(service.fixture.messages).toHaveLength(3);
  const active = service.db.prepare(`SELECT current_pairing_id, current_test_id, status, transport_mode, credential_ref
    FROM channel_connections`).get() as { current_pairing_id: string; current_test_id: string };
  expect(active).toMatchObject({ status: 'ready', transport_mode: 'active', credential_ref: rotated.credential_ref });
  const savedTest = service.db.prepare('SELECT message_id, inbound_evidence FROM channel_tests WHERE test_id=?')
    .get(active.current_test_id) as { message_id: string; inbound_evidence: string };
  expect(savedTest).toMatchObject({ message_id: service.fixture.messages[2].id, inbound_evidence: expect.stringMatching(/^feishu:dm:/u) });

  const authCount = service.fixture.credentialsUsed.length;
  const restarted = await service.restart();
  expect(restarted.pid).not.toBe(process.pid);
  expect(service.fixture.credentialsUsed.slice(authCount)).toEqual([bot.nextSecret]);
  expect(service.fixture.webSocketConnections).toEqual([{ appId: bot.appId, tenantKey: bot.tenant }]);

  await page.goto(restarted.origin + '/settings/interaction');
  await expect(region.getByRole('status').filter({ hasText: copy.activeVerified })).toContainText('✓');
  await region.getByRole('button', { name: 'Manage connection' }).click();
  await expect(region.getByText(bot.owner, { exact: false })).toBeVisible();
  const read = async (path: string) => {
    const response = await page.request.get(restarted.origin + '/api/v1/channels/feishu' + path);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  expect(await read('')).toMatchObject({ data: { status: 'ready', transport_mode: 'active' } });
  expect(await read('/bindings/current')).toMatchObject({ data: {
    pairing_id: active.current_pairing_id, status: 'consumed', code: null,
    current_test_id: active.current_test_id, destination: bot.owner,
  } });
  expect(await read('/tests/' + active.current_test_id)).toMatchObject({ data: {
    ...savedTest, test_id: active.current_test_id, status: 'verified', credential_version: 2,
  } });
  await page.route('**/channels/feishu/tests/' + active.current_test_id, async (route) => {
    const response = await route.fetch();
    const snapshot = await response.json();
    snapshot.data.inbound_evidence = null;
    await route.fulfill({ response, json: snapshot });
  });
  await page.reload();
  await expect(region.getByText(copy.activeUnverified)).toBeVisible();
  await expect(region.getByText(copy.activeVerified)).toHaveCount(0);
});
