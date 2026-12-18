import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import type { Json } from '@patrick/contracts';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { formatDate } from '../../i18n/locale.js';
import { feishuSetupCopy } from './FeishuSetupCopy.js';
import { SettingsChangeWizard } from './SettingsChangeWizard.js';
import { useConnectSettings } from './settingsChange.js';
import { ClientError } from '../../api/client.js';
import { SettingField } from './SettingField.js';

export const pairingSchema = z.strictObject({
  pairing_id: z.string().nullable(),
  status: z.enum(['open', 'candidate', 'expired', 'consumed']).nullable(),
  expires_at: z.string().nullable(),
  candidate_open_id: z.string().nullable(),
  data_domain: z.string().min(1),
  app_id: z.string().nullable(),
  destination: z.string().nullable(),
  current_test_id: z.string().nullable(),
  code: z.string().regex(/^[A-Za-z0-9_-]{24}$/u).nullable(),
  credential_setup_available: z.boolean(),
  transport_available: z.boolean(),
  owner_actions_available: z.boolean(),
  pairing_start_available: z.boolean().default(false),
  receiver_state: z.enum(['connecting', 'connected', 'retrying', 'unavailable']).optional(),
  reject_pairing_available: z.boolean().default(false),
});
const sample = 'PAtrick 连接测试，不含业务资料。';

const sessionPermissions = z.object({ operations: z.array(z.string()) });

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname === '127.0.0.1'
    || hostname === '[::1]'
    || hostname === '::1';
}

export function FeishuSetup({ onChanged }: { onChanged: () => void }) {
  const { locale } = useLocale();
  const copy = feishuSetupCopy[locale];
  const id = useId();
  const permissions = useScopedSnapshot('getSession', {}, sessionPermissions.parse);
  const operations = permissions.data?.data.operations;
  if (operations?.some((permission) => permission === 'owner' || permission === 'channels.read')) {
    return <FeishuSetupDetails onChanged={onChanged} />;
  }
  return <section className="card" aria-labelledby={id}>
    <h2 id={id}>{copy.title}</h2>
    {permissions.error ? <LocalizedError code={asClientError(permissions.error).code} onRetry={() => { void permissions.refetch(); }} />
      : <p role="status">{operations ? copy.readUnavailable : copy.checking}</p>}
  </section>;
}

function FeishuSetupDetails({ onChanged }: { onChanged: () => void }) {
  const { api, scope, accessGeneration } = useService();
  const { locale } = useLocale();
  const [search] = useSearchParams();
  const changeId = search.get('change');
  const lastChange = useRef(changeId);
  const copy = feishuSetupCopy[locale];
  const [rotation, setRotation] = useState<string>();
  const [managing, setManaging] = useState(false);
  const [copied, setCopied] = useState('');
  const connect = useConnectSettings();
  const [connected, setConnected] = useState(false);
  const [secretGeneration, resetSecret] = useState(0);
  const titleId = useId();
  const connection = useScopedSnapshot('getFeishuChannel', {});
  const pairing = useScopedSnapshot('getFeishuBinding', { id: 'current' }, pairingSchema.parse);
  const refreshConnection = connection.refetch;
  const refreshPairing = pairing.refetch;
  const details = pairing.data?.data;
  const status = connection.data?.data.status;
  const testId = details?.current_test_id ?? '';
  const report = useScopedSnapshot('getFeishuTest', { id: testId }, { enabled: !!testId });
  const refreshReport = report.refetch;
  const currentTest = report.data?.data;
  const reviewUnknown = currentTest?.status === 'unknown' && currentTest.test_id === testId
    && !currentTest.message_id && !currentTest.inbound_evidence && currentTest.destination === details?.destination;
  const waitingForCode = status === 'needs_binding' && details?.owner_actions_available && details.status === 'open';
  const waitingForTest = status === 'needs_test' && (currentTest?.status === 'sending' || currentTest?.status === 'sent');
  const refreshSettings = useEffectEvent(onChanged);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ClientError>();
  const issue = failure?.reason && Object.hasOwn(copy.problems, failure.reason)
    ? copy.problems[failure.reason as keyof typeof copy.problems] : undefined;
  const [pairCode, setPairCode] = useState<{ pairingId: string; code: string; duration: number }>();
  const lifetime = useRef<AbortController | null>(null);
  const action = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [accessGeneration, scope?.account_id, scope?.data_domain, scope?.permission_epoch]);

  useEffect(() => {
    if (changeId === lastChange.current) return;
    lastChange.current = changeId;
    if (changeId) {
      void refreshConnection();
      void refreshPairing();
    }
  }, [changeId, refreshConnection, refreshPairing]);

  useEffect(() => {
    if (!pairCode) return;
    const timer = window.setTimeout(() => setPairCode(undefined), pairCode.duration);
    return () => window.clearTimeout(timer);
  }, [pairCode]);

  useEffect(() => {
    if (busy || (!waitingForCode && !waitingForTest)) return;
    let active = true;
    async function check() {
      if (document.hidden || !active) return;
      const next = waitingForCode ? await refreshPairing({ cancelRefetch: false }) : await refreshReport({ cancelRefetch: false });
      if (!active || next.isError) return;
      const state = next.data?.data.status;
      if (state === 'candidate' || state === 'verified' || state === 'consumed' || state === 'expired') {
        void refreshConnection({ cancelRefetch: false });
        if (state === 'verified' || state === 'consumed') refreshSettings();
      }
    }
    const timer = window.setInterval(() => { void check(); }, 1500);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [busy, waitingForCode, waitingForTest, refreshPairing, refreshReport, refreshConnection, details?.pairing_id, testId]);

  function act(run: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || action.current || !scope) return;
    action.current = true;
    setBusy(true);
    setFailure(undefined);
    void run(signal).then(async () => {
      if (signal.aborted) return;
      const [, binding] = await Promise.all([connection.refetch(), pairing.refetch()]);
      if (testId && binding.data?.data.current_test_id === testId) await report.refetch();
      if (!signal.aborted) onChanged();
    }).catch(async (error: unknown) => {
      if (signal.aborted) return;
      setFailure(asClientError(error));
      await Promise.allSettled([connection.refetch(), pairing.refetch()]);
    }).finally(() => {
      action.current = false;
      if (!signal.aborted) setBusy(false);
    });
  }

  function command(name: string, signal: AbortSignal, payload: Json = {}, id?: string) {
    return api.command(name, id ? { id } : {}, {
      client_request_id: globalThis.crypto.randomUUID(), expected_revision: null, payload,
    }, { signal });
  }

  const isLoopbackHttp = window.location.protocol === 'http:' && isLoopbackHost(window.location.hostname);
  const setupProtocolAllowed = window.location.protocol === 'https:' || isLoopbackHttp;
  const canConfigure = details?.credential_setup_available === true && setupProtocolAllowed;
  const localLoopbackNotice = canConfigure && isLoopbackHttp;

  function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const appId = form.elements.namedItem('app_id');
    const secret = form.elements.namedItem('app_secret');
    if (!canConfigure || !(appId instanceof HTMLInputElement) || !(secret instanceof HTMLInputElement)) return;
    const body = { app_id: appId.value.trim(), app_secret: secret.value.trim() };
    secret.value = '';
    resetSecret((generation) => generation + 1);
    act(async (signal) => {
      try {
        const staged = await api.write('putFeishuCredentials', {}, body, { signal }) as { credential_ref?: string };
        body.app_secret = '';
        if (!staged.credential_ref) throw new ClientError('INVALID_RESPONSE');
        await connect({ operation: 'set_feishu_connection', target: body.app_id,
          input: { credential_ref: staged.credential_ref, app_id: body.app_id } }, signal);
        setConnected(true);
      } finally { body.app_secret = ''; }
    });
  }

  /** Stages a new app secret and offers the rotation as a trusted change.
   *
   * The secret never reaches a setting draft: the credential endpoint keeps it and
   * hands back a reference, and only that reference travels with the change.
   */
  function stageRotation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const secret = form.elements.namedItem('rotation_secret');
    const channelId = connection.data?.data.connection_id;
    const appId = details?.app_id ?? '';
    if (!canConfigure || !(secret instanceof HTMLInputElement) || !channelId) return;
    const body = { app_id: appId, app_secret: secret.value };
    secret.value = '';
    act(async (signal) => {
      try {
        const response = await api.write('putFeishuCredentials', {}, body, { signal });
        const staged = response as { credential_ref?: string };
        if (!staged.credential_ref) throw new ClientError('INVALID_RESPONSE');
        setRotation(staged.credential_ref);
      } finally { body.app_secret = ''; }
    });
  }

  function startPairing(rejectedId?: string) {
    act(async (signal) => {
      setPairCode(undefined);
      const result = rejectedId
        ? await command('rejectFeishuBinding', signal, { pairing_id: rejectedId })
        : await command('createFeishuBinding', signal);
      const id = result.receipt_url.match(/^\/api\/v1\/channels\/feishu\/bindings\/(pair_[a-f0-9]{16})$/u)?.[1];
      if (signal.aborted) return;
      if (!id) throw new Error('Invalid pairing receipt');
      const snapshot = await api.read('getFeishuBinding', { id }, { signal });
      const receipt = pairingSchema.parse(snapshot.data);
      const duration = receipt.expires_at ? Date.parse(receipt.expires_at) - Date.parse(snapshot.as_of) : 0;
      if (signal.aborted) return;
      if (receipt.pairing_id !== id || !receipt.code || !(duration > 0)) throw new Error('Pairing code unavailable');
      setPairCode({ pairingId: id, code: receipt.code, duration });
    });
  }

  const nativeProbeRequired = connection.data?.data.reason_code === 'NATIVE_PROBE_REQUIRED';
  const transportAvailable = details?.transport_available === true;
  const reportedError = connection.error ?? pairing.error ?? report.error;
  const receiverReady = !details?.receiver_state || details.receiver_state === 'connected';
  const canShowCode = waitingForCode && receiverReady && pairCode?.pairingId === details?.pairing_id;
  const channel = connection.data?.data;
  const active = channel?.transport_mode === 'active' || channel?.transport_mode === 'draining';
  const verifiedRoundTrip = !reportedError && channel?.transport_mode === 'active' && details?.status === 'consumed'
    && currentTest?.status === 'verified' && currentTest.message_id && currentTest.inbound_evidence
    && currentTest.test_id === testId && currentTest.config_revision === channel.config_revision
    && currentTest.app_id === details.app_id && currentTest.destination === details.destination
    && currentTest.data_domain === details.data_domain;
  const checkingReceipt = status === 'ready' && (pairing.isPending || (!!testId && report.isPending));
  const checkedStatus = !status || checkingReceipt ? copy.checking : status !== 'ready' ? copy.connection[status]
    : verifiedRoundTrip ? copy.activeVerified : copy.activeUnverified;
  const canRebind = details?.owner_actions_available && status !== 'draining' && (details.destination || status === 'disabled');
  const compact = status === 'ready' && verifiedRoundTrip;
  const zh = locale === 'zh';

  return <section className="card feishu-settings" aria-labelledby={titleId}>
    <h2 id={titleId}>{copy.title}</h2>
    <p role="status">{status === 'ready' && !checkingReceipt && !reportedError && <span className="saved-check" aria-hidden="true">✓ </span>}<span>{checkedStatus}</span></p>
    {compact && <div className="feishu-ready">
      <p>{zh ? '打开飞书，在机器人私聊中直接提问。' : 'Ask a question in your private chat with the bot.'}</p>
      <button type="button" aria-expanded={managing} onClick={() => setManaging(!managing)}>
        {managing ? (zh ? '收起管理' : 'Close settings') : (zh ? '管理连接' : 'Manage connection')}
      </button>
    </div>}
    {reportedError && <LocalizedError code={asClientError(reportedError).code} onRetry={() => act(async () => {})} />}
    {(!compact || managing) && <div className="feishu-fields">
        {active && details?.app_id && <p>{copy.appId}: {details.app_id}</p>}
        {active && details?.destination && <p>{copy.identity}: {details.destination}</p>}
        {active && connection.data && <p>{copy.lastChecked}: <time dateTime={connection.data.as_of}>{formatDate(locale, connection.data.as_of)}</time></p>}
        {status === 'needs_binding' && !nativeProbeRequired && !waitingForCode && details?.status !== 'candidate' && (channel?.reason_code === 'TENANT_FROM_PAIRING'
          ? <p className="saved-check" role="status">✓ {copy.tenantOnPairing}</p>
          : connected && <p className="saved-check" role="status">✓ {copy.connected}</p>)}
        {status === 'not_configured' && (canConfigure ? <form className="bot-connect" onSubmit={saveCredentials} autoComplete="off" onChange={() => setFailure(undefined)}>
          <SettingField label={copy.appId} name="app_id" placeholder="cli_…" pattern="\s*\S+\s*" required maxLength={200} autoCapitalize="none" disabled={busy} />
          <SettingField key={secretGeneration} label={copy.secret} name="app_secret" type="password" pattern="\s*\S+\s*"
            maxLength={1024} required autoComplete="new-password" disabled={busy} />
          {localLoopbackNotice && <p className="muted">{copy.hint}</p>}
          <button className="primary" type="submit" disabled={busy}>{busy ? copy.connecting : copy.connect}</button>
        </form> : <p>{copy.secureUnavailable}</p>)}
        {issue ? <p role="alert">{issue}</p> : failure && <LocalizedError code={failure.code} />}
        {nativeProbeRequired && <p>{copy.nativeProbeRequired}</p>}
        {status === 'ready' && channel?.connection_id && details?.owner_actions_available &&
          <SettingsChangeWizard operation="disable_feishu"
            targets={[{ target: channel.connection_id, device: null, revision: channel.config_revision ?? 0 }]}
            entryLabel="settings.disableFeishu" onChanged={onChanged} />}
        {!active && status !== 'not_configured' && details?.app_id && <>
          {status === 'needs_binding' && <h3>{copy.bindingStage}</h3>}
          {status === 'needs_binding' && details.owner_actions_available && (
            details.status === 'candidate' && details.pairing_id && details.candidate_open_id ?
              <div className="pairing-panel">
                <p className="saved-check" role="status">✓ {copy.received}</p>
                <p>{copy.identity}: {details.candidate_open_id}</p>
                <p>{copy.domain}: {details.data_domain}</p>
                <button className="primary" type="button" disabled={busy} onClick={() => {
                  act(async (signal) => {
                    await command('confirmFeishuBinding', signal, {}, details.pairing_id ?? undefined);
                    const updated = await pairing.refetch();
                    const bound = updated.data?.data;
                    if (updated.isSuccess && bound?.transport_available && bound.destination && bound.pairing_id === details.pairing_id
                      && !bound.current_test_id && bound.app_id === details.app_id && bound.data_domain === details.data_domain) {
                      await command('createFeishuTest', signal, { destination: bound.destination });
                    }
                  });
                }}>{copy.confirm}</button>
                {details.reject_pairing_available && <button type="button" disabled={busy}
                  onClick={() => { if (details.pairing_id) startPairing(details.pairing_id); }}>{copy.reject}</button>}
              </div> :
              <div className={waitingForCode ? 'pairing-panel' : undefined}>
                {waitingForCode && <>
                  {!receiverReady && <p role="status">{details.receiver_state === 'connecting' ? copy.opening : copy.reconnecting}</p>}
                  {pairCode && canShowCode && <p>{copy.pairingSend}<code className="pairing-code">{pairCode.code}</code></p>}
                  {pairCode && canShowCode && navigator.clipboard && <button type="button" onClick={() => {
                    void navigator.clipboard.writeText(pairCode.code).then(() => setCopied(pairCode.code), () => setCopied('failed'));
                  }}>{copied === pairCode.code ? (zh ? '已复制 ✓' : 'Copied ✓') : copied === 'failed'
                      ? (zh ? '请手动复制配对码' : 'Copy the code manually') : (zh ? '复制配对码' : 'Copy code')}</button>}
                  {receiverReady && <p role="status">{canShowCode ? copy.waiting : copy.awaitingExisting}</p>}
                  {details.expires_at && <p className="muted">{copy.expires} {formatDate(locale, details.expires_at)}</p>}
                  <details><summary>{copy.noReply}</summary><p>{copy.subscription}</p></details>
                </>}
                {details.status === 'expired' && <p role="status">{copy.expired}</p>}
                <button className={waitingForCode ? undefined : 'primary'} type="button" disabled={busy || !details.pairing_start_available} onClick={() => startPairing()}>
                  {waitingForCode ? copy.regenerate : copy.pairingStart}
                </button>
              </div>
          )}
          {(status === 'needs_test' || status === 'needs_enable') && details.destination && <div className="pairing-panel">
            <h3>{copy.testStage}</h3>
            {!transportAvailable && <p>{copy.transportUnavailable}</p>}
            {transportAvailable && status === 'needs_test' && !testId &&
              <p role="status">{copy.paired}</p>}
            {currentTest?.status === 'expired' && <p role="status">{currentTest.reason_code
              ? copy.testFailure[currentTest.reason_code] : copy.test.expired}</p>}
            {currentTest && currentTest.status !== 'expired' && <>
              {currentTest.status === 'previewed' && <>
                <p>{copy.identity}: {currentTest.destination}</p>
                <blockquote>{sample}</blockquote>
              </>}
              <p role="status">{(!transportAvailable && ['sending', 'sent', 'verified'].includes(currentTest.status)) ||
                (currentTest.status === 'verified' && (!currentTest.message_id || !currentTest.inbound_evidence)) ||
                (currentTest.status === 'sent' && !currentTest.message_id)
                ? copy.unverifiedTransport : copy.test[currentTest.status]}</p>
              {transportAvailable && currentTest.message_id && <details><summary>{copy.messageId}</summary><code>{currentTest.message_id}</code></details>}
              {transportAvailable && currentTest.status === 'sent' && currentTest.message_id && <p>{copy.reply}</p>}
              {transportAvailable && currentTest.status === 'verified' && currentTest.message_id && currentTest.inbound_evidence &&
                <p>{copy.enableNext}</p>}
              {currentTest.status === 'previewed' && details.owner_actions_available && <button className="primary" type="button" disabled={busy || !transportAvailable} onClick={() => {
                act(async (signal) => {
                  const sampleHash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(sample));
                  const hex = Array.from(new Uint8Array(sampleHash), (byte) => byte.toString(16).padStart(2, '0')).join('');
                  if (currentTest.preview_hash !== hex || currentTest.destination !== details.destination ||
                      currentTest.app_id !== details.app_id || currentTest.data_domain !== details.data_domain) {
                    setFailure(new ClientError('CONFLICT'));
                    return;
                  }
                  await command('sendFeishuTest', signal, { test_id: currentTest.test_id,
                    destination: currentTest.destination, preview_hash: currentTest.preview_hash }, currentTest.test_id);
                });
              }}>{copy.send}</button>}
            </>}
            {details.owner_actions_available && status === 'needs_test' && (!testId || currentTest?.status === 'expired' || reviewUnknown) &&
              <button className="primary" type="button" disabled={busy || (reviewUnknown && !transportAvailable)} onClick={() => {
                act(async (signal) => {
                  await command('createFeishuTest', signal, { destination: details.destination,
                    ...(reviewUnknown ? { replace_unknown_test_id: testId } : {}) });
                });
              }}>{reviewUnknown ? copy.reviewAgain : copy.preview}</button>}
          </div>}
        </>}
        {status !== 'not_configured' && <button type="button" disabled={busy} onClick={() => act(async () => {})}>{copy.refresh}</button>}
        {canRebind && channel?.connection_id && <details key={channel.connection_id}>
          <summary>{copy.changeIdentity}</summary>
          <p>{copy.rebindWarning}</p>
          <SettingsChangeWizard operation="rebind_feishu"
            targets={[{ target: channel.connection_id, device: null, revision: channel.config_revision ?? 0 }]}
            entryLabel="settings.feishuRebind" onChanged={onChanged} />
        </details>}
        {status !== 'not_configured' && channel?.connection_id && <details key={channel.config_revision}>
          <summary>{copy.rotationStage}</summary>
          {!canConfigure ? <p>{copy.secureUnavailable}</p> : !rotation ? <form onSubmit={stageRotation} autoComplete="off">
            <SettingField label={copy.rotationSecret} name="rotation_secret" type="password" pattern="\S+" maxLength={1024}
              required autoComplete="new-password" disabled={busy} />
            <button type="submit" disabled={busy}>{copy.rotationStageSecret}</button>
          </form> : <SettingsChangeWizard operation="rotate_feishu_credential"
            targets={[{ target: channel.connection_id, device: null,
              revision: channel.config_revision ?? 0, input: { credential_ref: rotation } }]}
            entryLabel="settings.feishuRotate" onChanged={() => {
              setRotation(undefined);
              onChanged();
            }} />}
        </details>}
    </div>}
    {!active && status === 'not_configured' && <details className="feishu-sample">
      <summary>{locale === 'zh' ? '查看卡片样式' : 'Preview card style'}</summary>
      <article><strong>PAtrick</strong><p>{locale === 'zh' ? '已收到你的消息。回复此卡片即可继续对话。' : 'Message received. Reply to this card to continue.'}</p></article>
    </details>}
  </section>;
}
