import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ClientError, scopedQueryKey, type ReadData, type WriteResponse } from '../../api/client.js';
import { sameScope } from '../../api/events.js';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { formatDate, type MessageKey } from '../../i18n/locale.js';
import type { Json } from '@patrick/contracts';
import { ChangeReceipt } from '../settings/SettingsGroup.js';
import { SettingsChangeWizard } from '../settings/SettingsChangeWizard.js';
import { safeEnvelope } from '../settings/envelope.js';
import { useConnectSettings } from '../settings/settingsChange.js';
import { absolutePath, SettingField, validToken } from '../settings/SettingField.js';
import { ChooseDirectory } from '../settings/ChooseDirectory.js';
import { SourceSuggestions } from './SourceSuggestions.js';
import { githubFailures, githubInput, githubReceiptError } from './githubInput.js';

const options = ['poll', '30m', '1h', '6h', '24h'] as const;
const labels: Record<string, MessageKey> = {
  directory: 'collection.directory', github: 'collection.github',
  enabled: 'collection.enabled', paused: 'status.paused', disconnected: 'collection.disconnected', offline: 'status.offline',
  placeholder: 'collection.placeholder', enable: 'collection.enable', first_collection: 'collection.first',
  success: 'collection.success', failure: 'status.failed', pause: 'collection.pause', resume: 'collection.resume',
  disconnect: 'collection.disconnect', modify: 'collection.modify', withdraw: 'collection.withdraw',
};
type Source = ReadData<'getSource'>;
type Preview = WriteResponse<'detectSources'>['data'];
type Edit = 'modify' | 'pause' | 'resume' | 'disconnect';
const readerLifetimeMs = 30_000;
const readerRefreshMs = 10_000;

/** A capability response is current only for a bounded interval from request start. */
function useDirectoryReader(enabled: boolean) {
  const { api, scope, accessGeneration } = useService();
  const generation = useRef(0);
  const instance = useRef(Symbol('directory-reader'));
  const [requiredGeneration, setRequiredGeneration] = useState(0);
  const query = useQuery({
    queryKey: scope ? [...scopedQueryKey(scope, 'getSourceReaderCapabilities', {}), accessGeneration]
      : ['patrick:locked', 'getSourceReaderCapabilities'],
    enabled: !!scope && enabled,
    retry: false,
    staleTime: 0,
    refetchInterval: readerRefreshMs,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const startedAt = Date.now();
      const startedMonotonic = performance.now();
      const requestGeneration = generation.current;
      const result = await api.read('getSourceReaderCapabilities', {}, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(readerLifetimeMs)]),
      });
      const elapsed = Date.now() - startedAt;
      const monotonicElapsed = performance.now() - startedMonotonic;
      if (elapsed < 0 || monotonicElapsed < 0 || elapsed >= readerLifetimeMs || monotonicElapsed >= readerLifetimeMs) {
        throw new ClientError('UNAVAILABLE');
      }
      return { data: result.data, startedAt, startedMonotonic,
        generation: requestGeneration, instance: instance.current };
    },
  });
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const [online, setOnline] = useState(() => navigator.onLine);
  const [, checkExpiry] = useState(0);
  const refetch = query.refetch;

  useEffect(() => {
    function invalidate() {
      const next = ++generation.current;
      setRequiredGeneration(next);
    }
    function revalidate() {
      invalidate();
      if (!enabled || !navigator.onLine || document.visibilityState !== 'visible') return;
      void refetch();
    }
    function visibilityChanged() {
      const next = document.visibilityState === 'visible';
      setVisible(next);
      if (next) revalidate();
      else invalidate();
    }
    function wentOffline() { setOnline(false); invalidate(); }
    function wentOnline() { setOnline(true); revalidate(); }
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('offline', wentOffline);
    window.addEventListener('online', wentOnline);
    return () => {
      generation.current++;
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('offline', wentOffline);
      window.removeEventListener('online', wentOnline);
    };
  }, [enabled, refetch]);

  useEffect(() => {
    if (!query.data) return;
    const remaining = Math.min(readerLifetimeMs - (Date.now() - query.data.startedAt),
      readerLifetimeMs - (performance.now() - query.data.startedMonotonic));
    if (remaining <= 0) { checkExpiry((n) => n + 1); return; }
    const timer = window.setTimeout(() => checkExpiry((n) => n + 1), remaining);
    return () => window.clearTimeout(timer);
  }, [query.data]);

  const wallAge = query.data ? Date.now() - query.data.startedAt : -1;
  const monotonicAge = query.data ? performance.now() - query.data.startedMonotonic : -1;
  const fresh = visible && online && !query.error && query.data?.instance === instance.current
    && query.data.generation >= requiredGeneration && wallAge >= 0 && wallAge < readerLifetimeMs
    && monotonicAge >= 0 && monotonicAge < readerLifetimeMs;
  return { ...query, fresh };
}

export function CollectionPage() {
  const { scope, callerId, accessGeneration, scopeOperations } = useService();
  const { t } = useLocale();
  if (!scope || !callerId) return null;
  if (!scopeOperations.includes('owner') && !scopeOperations.includes('sources.read')) return <p role="status">{t('collection.restricted')}</p>;
  return <ScopedCollection key={JSON.stringify([scope, callerId, accessGeneration])} />;
}

function ScopedCollection() {
  const { t, locale } = useLocale();
  const { api, scope, callerId, scopeOperations } = useService();
  const owner = scopeOperations.includes('owner');
  const connect = useConnectSettings();
  const [started, setStarted] = useState<string>();
  const canPreview = owner || scopeOperations.includes('sources.detect');
  const [target, setTarget] = useState('');
  const [params] = useSearchParams();
  const directory = params.get('source') === 'directory';
  const [type, setType] = useState<'github' | 'directory'>(directory ? 'directory' : 'github');
  const [github, setGithub] = useState({ repo: '', branch: 'main', path: '' });
  const [token, setToken] = useState('');
  const [tokenFieldKey, setTokenFieldKey] = useState(0);
  const [credential, setCredential] = useState<{ ref: string; expires: number }>();
  const credentialRef = credential?.ref;
  const tokenReady = !!credentialRef || validToken(token);
  const [frequency, chooseFrequency] = useState<string>('poll');
  const [editFrequency, chooseEditFrequency] = useState<string>('poll');
  const [preview, showPreview] = useState<Preview>();
  const previewPanel = useRef<HTMLElement>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<ClientError>();
  const form = useRef<HTMLFormElement>(null);
  const problem = type === 'github' && failure?.reason ? githubFailures.get(failure.reason) : undefined;
  const fieldError = (field: string) => problem?.[0] === field ? t(problem[1]) : undefined;
  const [collecting, setCollecting] = useState(false);
  const [collectNotice, setCollectNotice] = useState<string>();
  const [collectFailure, setCollectFailure] = useState<ClientError>();
  const collectProblem = collectFailure?.reason && githubFailures.get(collectFailure.reason)?.[1];
  const [cursor, setCursor] = useState<string>();
  const [selectedId, select] = useState<string>();
  const [operation, edit] = useState<Edit>();
  const active = useRef<AbortController | null>(null);
  const attempt = useRef<{ type: string; url: string; id: string } | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const sources = useScopedSnapshot('listSources', { cursor });
  const detail = useScopedSnapshot('getSource', { id: selectedId }, { enabled: !!selectedId });
  const source = detail.data?.data;
  const hasDirectory = !!source && source.connector_type === 'directory'
    || !!sources.data?.data.items.some((item) => item.connector_type === 'directory');
  const reader = useDirectoryReader(hasDirectory);
  const log = useScopedSnapshot('getSourceReceipts', { id: source?.source_id },
    { enabled: !!source, refetchInterval: 10_000 });
  const latest = log.data?.data.items[0];
  const startFailure = source?.connector_type === 'github' && source.normalized_target === started &&
    latest?.kind === 'failure' && !latest.accepted ? githubReceiptError(latest.reason ?? '') : undefined;

  const { repo: githubRepo, branch: githubBranch, path: githubPath, issues, ready: githubReady } = githubInput(github);
  const addressValid = absolutePath(target);
  const effectiveTarget = type === 'github'
    ? (githubReady ? `github://${githubRepo}@${githubBranch}/${githubPath}` : '')
    : addressValid ? target.trim() : '';

  useEffect(() => {
    if (!credential) return;
    const timer = window.setTimeout(() => {
      active.current?.abort();
      active.current = null;
      setLoading(false);
      setCredential(undefined);
      showPreview(undefined);
      attempt.current = null;
      setFailure(new ClientError('UNPROCESSABLE', 422, false, undefined, undefined, 'github_expired'));
    }, credential.expires - Date.now());
    return () => window.clearTimeout(timer);
  }, [credential]);

  useEffect(() => {
    if (problem?.[0] && !loading) form.current?.querySelector<HTMLInputElement>(`[name="${problem[0]}"]`)?.focus();
  }, [problem, loading]);

  useEffect(() => {
    if (!preview || !previewPanel.current) return;
    previewPanel.current.focus({ preventScroll: true });
    previewPanel.current.scrollIntoView({ block: 'nearest' });
  }, [preview]);

  function resetCredential() {
    setCredential(undefined);
    setToken('');
    setTokenFieldKey((previous) => previous + 1);
    clearPreview();
  }

  function updateGithub(field: keyof typeof github, value: string) {
    setGithub({ ...github, [field]: value });
    clearPreview();
  }

  function changeType(next: 'github' | 'directory') {
    setType(next);
    setTarget('');
    resetCredential();
  }

  /** Stages the GitHub token so the secret never travels with the change. */
  async function stageToken(signal: AbortSignal) {
    if (credentialRef) return credentialRef;
    const expires = Date.now() + 600_000;
    const staged = await api.write('putSourceCredential', {}, { token: token.trim() }, { signal }) as { credential_ref?: string };
    signal.throwIfAborted();
    if (!staged.credential_ref) throw new ClientError('INVALID_RESPONSE');
    setCredential({ ref: staged.credential_ref, expires });
    setToken('');
    return staged.credential_ref;
  }
  function clearPreview() { showPreview(undefined); setStarted(undefined); setFailure(undefined); attempt.current = null; }

  async function detect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !callerId || !effectiveTarget || active.current) return;
    if (type === 'github' && (!githubReady || !tokenReady)) return;
    showPreview(undefined);
    setStarted(undefined);
    setFailure(undefined);
    setLoading(true);
    const pending = new AbortController();
    active.current = pending;
    const url = effectiveTarget;
    if (!attempt.current || attempt.current.type !== type || attempt.current.url !== url) {
      attempt.current = { type, url, id: crypto.randomUUID() };
    }
    try {
      const githubScope = type === 'github'
        ? { repo: githubRepo, branch: githubBranch, path: githubPath, credential_ref: await stageToken(pending.signal) }
        : null;
      const draft: Json = { type, target: url, ...githubScope };
      const intent = await safeEnvelope({ ...draft, request_scope: { ...scope, caller_id: callerId } }, null, attempt.current.id);
      pending.signal.throwIfAborted();
      const result = await api.write('detectSources', {}, intent, { signal: pending.signal });
      pending.signal.throwIfAborted();
      if (!sameScope(result.scope, scope) || result.data.type !== type) throw new ClientError('INVALID_RESPONSE');
      attempt.current = null;
      const detected = result.data;
      if (!owner || detected.duplicate_source_id) {
        showPreview(detected);
        if (owner) setCredential(undefined);
        return;
      }
      await connect({
        operation: githubScope ? 'enable_github_source' : 'enable_work_directory',
        target: githubScope ? detected.target : detected.preview_id,
        input: { ...githubScope, frequency },
      }, pending.signal);
      resetCredential();
      setStarted(detected.target);
      page(undefined);
      const updated = await sources.refetch();
      if (!pending.signal.aborted) selectSource(updated.data?.data.items.find(row =>
        row.connector_type === type && row.normalized_target === detected.target)?.source_id);
    } catch (error) {
      if (!pending.signal.aborted) {
        const failure = asClientError(error);
        if (failure.reason === 'github_expired' || failure.reason === 'github_token') setCredential(undefined);
        setFailure(failure);
      }
    } finally {
      if (active.current === pending) active.current = null;
      if (!pending.signal.aborted) setLoading(false);
    }
  }

  async function collectNow() {
    if (!source || !scope || collecting) return;
    setCollecting(true);
    setCollectNotice(undefined);
    setCollectFailure(undefined);
    try {
      const result = await api.write(
        'collectSourceNow',
        { id: source.source_id },
        { domain: scope.data_domain },
      );
      if (!sameScope(result.scope, scope)) throw new ClientError('INVALID_RESPONSE');
      setCollectNotice(
        result.data.collected
          ? (locale === 'zh'
            ? `立即采集完成：更新 ${result.data.object_count} 个对象`
            : `Collection completed: ${result.data.object_count} item(s) updated`)
          : (locale === 'zh'
            ? `未能完成采集：${result.data.reason ?? result.data.status}`
            : `Collection not accepted: ${result.data.reason ?? result.data.status}`),
      );
      refresh();
    } catch (error) {
      setCollectFailure(asClientError(error));
    } finally {
      setCollecting(false);
    }
  }

  function refresh() { void sources.refetch(); if (selectedId) void detail.refetch(); if (source) void log.refetch(); if (hasDirectory) void reader.refetch(); }
  function selectSource(nextId: string | undefined) {
    select(nextId);
    edit(undefined);
    setCollectNotice(undefined);
    setCollectFailure(undefined);
  }
  function page(next: string | undefined) { setCursor(next); selectSource(undefined); }
  function sourceLabel(row: Source) { return t(labels[row.status] ?? 'status.unknown'); }
  function directoryReaderLabel() {
    if (!reader.fresh) return t('collection.directoryReaderUnknown');
    return reader.data?.data.directory.state === 'blocked'
      ? t('collection.directoryReaderBlocked') : t('collection.directoryReaderReady');
  }
  function editOperationFor(current: Source): string {
    return current.connector_type === 'directory' ? 'change_work_directory' : 'change_github_source';
  }

  function editInputFor(action: Edit): Json {
    return action === 'modify' ? { action, frequency: editFrequency } : { action };
  }

  return <>
    {canPreview && <section className="card source-card">
      <h2>{type === 'github' ? (locale === 'zh' ? '指定 GitHub 输入仓库' : 'GitHub input repository') : t(labels[type]!)}</h2>
      <form ref={form} className="source-form" onSubmit={(event) => { void detect(event); }}>
        <label className="source-type">{t('collection.type')}
          <select value={type} disabled={loading}
            onChange={(event) => changeType(event.target.value === 'github' ? 'github' : 'directory')}>
            <option value="github">{t('collection.github')}</option>
            <option value="directory">{t('collection.directory')}</option>
          </select>
        </label>
        {type === 'github' ? <>
          <SettingField name="repo" label={t('collection.repo')} required maxLength={200} value={github.repo} disabled={loading}
            placeholder="owner/repo" hint={t('github.repoHint')} issue={issues.repo && t(issues.repo)} remote={fieldError('repo')}
            success={github.repo && t('github.repoValid')} onChange={(event) => updateGithub('repo', event.target.value)} />
          <div className="source-scope">
            <SettingField name="branch" label={t('collection.branch')} required maxLength={200} value={github.branch}
              disabled={loading} issue={issues.branch && t(issues.branch)} remote={fieldError('branch')}
              success={github.branch && t('github.branchValid')} onChange={(event) => updateGithub('branch', event.target.value)} />
            <SettingField name="path" label={t('github.path')} required maxLength={1024} value={github.path} disabled={loading}
              placeholder="docs" hint={t('github.pathHint')} issue={issues.path && t(issues.path)} remote={fieldError('path')}
              success={preview ? t('github.pathValid') : undefined} onChange={(event) => updateGithub('path', event.target.value)}
              extra={!github.path || github.path === '/' ? <button type="button" disabled={loading} onClick={() => updateGithub('path', '.')}>
                {t('github.root')}</button> : /^\/[^/]/u.test(github.path) ? <button type="button" disabled={loading}
                onClick={() => updateGithub('path', github.path.slice(1))}>{t('github.removeSlash')}</button> : null} />
          </div>
          <SettingField key={tokenFieldKey} name="token" label={t('collection.token')} type="password" maxLength={4096} required={!credentialRef}
            value={token} disabled={loading} autoComplete="new-password" placeholder={credentialRef ? t('github.staged') : undefined}
            hint={t('github.scope')} issue={!validToken(token) ? t('github.tokenHint') : undefined} remote={fieldError('token')}
            success={preview && !owner ? `✓ ${t('github.verified')}` : credentialRef ? t('collection.tokenStaged') : undefined}
            onChange={(event) => { setToken(event.target.value); setCredential(undefined); clearPreview(); }} />
        </> : <SettingField label={t('collection.path')}
          type="text" required maxLength={2048} value={target} disabled={loading}
          action={type === 'directory' && <ChooseDirectory disabled={loading} onChoose={path => { setTarget(path); clearPreview(); }} />}
          issue={addressValid ? undefined : t('field.directory')}
          onChange={(event) => { setTarget(event.target.value); clearPreview(); }} />}
        <div className="source-submit">
          {owner && <div className="source-preview-options">
            <label>{t('collection.frequency')}
              <Frequency value={frequency} disabled={loading} onChange={value => { chooseFrequency(value); clearPreview(); }} />
            </label>
            <p className="muted">{locale === 'zh' ? '采集后先分析需求。只有你确认的事项才会成为任务。' : 'Review suggested requirements before creating tasks.'}</p>
          </div>}
          <div className="source-actions">
            <button className="primary" type="submit" disabled={loading || !effectiveTarget
              || (type === 'github' && (!githubReady || !tokenReady))}>
              {t(loading ? 'collection.testing' : owner ? 'collection.start' : 'collection.preview')}
            </button>
          </div>
        </div>
      </form>
      {startFailure ? <p role="alert">{t(startFailure)}</p>
        : started && <p className="saved-check" role="status">✓ {t('collection.started')} <code>{started}</code></p>}
      {owner && preview?.duplicate_source_id && <p role="status">{t('collection.duplicate')}{' '}
        <button type="button" onClick={() => selectSource(preview.duplicate_source_id!)}>{t('collection.showExisting')}</button>
      </p>}
      {problem && !problem[0] && <p role="alert">{t(problem[1])}</p>}
      {failure && !problem && <LocalizedError code={failure.code} />}
    </section>}
    {!owner && canPreview && preview && <section className="card source-preview" aria-label={t('collection.preview')} ref={previewPanel} tabIndex={-1}>
        <div className="source-preview-heading">
          <div>
            <h2>{t('collection.preview')}</h2>
            <p>{preview.type === 'github' ? <>{githubRepo} · {githubBranch} / {githubPath}</> : <code>{preview.target}</code>}</p>
          </div>
          <Link className="secondary" to="/settings">{t('github.backSettings')}</Link>
        </div>
        <div className="source-preview-info">
          <p>{t('collection.samples')}: {preview.samples.length}</p>
          <p>{t('settings.validationExpiry')} <time dateTime={preview.expires_at}>{formatDate(locale, preview.expires_at)}</time></p>
        </div>
        {preview.samples.length > 0 && <ul className="source-samples">{preview.samples.map(({ locator, byteLength }) =>
          <li key={locator}><code>{locator}</code><span>{new Intl.NumberFormat(locale).format(byteLength)} B</span></li>)}</ul>}
        {preview.type === 'directory' ? <p>{t('collection.directoryScope')}</p>
          : <p className="muted">{t('github.scopePreview')}</p>}
        {preview.duplicate_source_id
          ? <p>{t('collection.duplicate')} <button type="button" onClick={() => selectSource(preview.duplicate_source_id!)}>
            {t('collection.showExisting')}
          </button></p>
          : null}
    </section>}

    {owner && <SourceSuggestions key={selectedId ?? 'all'} sourceId={selectedId} showSummary />}
    <section className="card source-list">
      <h2>{t('collection.sources')}</h2>
      <button type="button" className="secondary" onClick={refresh}>{t('button.refreshStatus')}</button>
      {sources.error && <LocalizedError code={asClientError(sources.error).code} onRetry={refresh} />}
      {sources.isPending && <p role="status">{t('status.loading')}</p>}
      {!sources.error && sources.data && sources.data.freshness !== 'fresh' &&
        <p role="status">{t(sources.data.freshness === 'stale' ? 'status.stale' : 'status.unknown')}</p>}
      {!sources.error && sources.data?.freshness === 'fresh' && !sources.data.data.items.length && <p>{t('collection.empty')}</p>}
      {sources.data?.data.items.length ? <ul>{sources.data.data.items.map((row) =>
        <li key={row.source_id}>
          <button type="button" onClick={() => selectSource(row.source_id)} aria-pressed={selectedId === row.source_id}>
            {row.normalized_target}
          </button>{' · '}{t(labels[row.connector_type] ?? 'status.unknown')}{' · '}{sourceLabel(row)}
          {row.connector_type === 'directory' && <> · <span role="status">{directoryReaderLabel()}</span></>}
        </li>)}</ul> : null}
      {!!cursor && <button type="button" onClick={() => page(undefined)}>{t('collection.firstPage')}</button>}
      {sources.data?.data.next_cursor && <button type="button" onClick={() => page(sources.data!.data.next_cursor!)}>{t('collection.nextPage')}</button>}
    </section>

    {detail.error && <LocalizedError code={asClientError(detail.error).code} onRetry={() => { void detail.refetch(); }} />}
    {source && <section className="card" aria-label={t('collection.details')}>
      <h2>{t('collection.details')}</h2>
      <p><code>{source.normalized_target}</code></p>
      <p>
        {sourceLabel(source)} · {t('collection.frequency')}: {source.frequency}
      </p>
      {source.connector_type === 'directory' && <p role="status">{directoryReaderLabel()}
        {reader.fresh && reader.data?.data.directory.state === 'blocked' && <> {t('collection.directoryReaderNext')}</>}
      </p>}
      {owner && source.status === 'enabled' && <div>
        <button type="button" className="secondary" disabled={collecting} onClick={() => { void collectNow(); }}>
          {collecting
            ? (locale === 'zh' ? '正在采集…' : 'Collecting…')
            : (locale === 'zh' ? '立即采集' : 'Collect Now')}
        </button>
      </div>}
      {collectNotice && <p role="status">{collectNotice}</p>}
      {collectFailure && (collectProblem ? <p role="alert">{t(collectProblem)}</p> : <LocalizedError code={collectFailure.code} />)}
      {owner && source.status !== 'disconnected' &&
        <div>{(['modify', source.status === 'enabled' ? 'pause' : 'resume', 'disconnect'] as const).map((action) =>
          <button key={action} type="button" onClick={() => {
            chooseEditFrequency(source.frequency);
            edit(action);
          }}
            aria-pressed={operation === action}>{t(labels[action])}</button>)}</div>}
      {operation && source.status !== 'disconnected' && <>
        {operation === 'modify' && <>
          <label>{t('collection.frequency')}<Frequency value={editFrequency} onChange={chooseEditFrequency} /></label>
        </>}
        <SettingsChangeWizard key={[source.source_id, source.config_revision, operation, editFrequency].join(':')}
          operation={editOperationFor(source)}
          targets={[{
            target: source.source_id,
            device: null,
            label: source.normalized_target,
            revision: source.config_revision,
            input: editInputFor(operation),
          }]}
          entryLabel={labels[operation]}
          onChanged={() => { edit(undefined); refresh(); }} />
      </>}
      <h3>{t('collection.receipts')}</h3>
      {log.error && <LocalizedError code={asClientError(log.error).code} onRetry={() => { void log.refetch(); }} />}
      {log.data?.data.items.length === 0 && <p>{t('collection.noReceipts')}</p>}
      {!!log.data?.data.items.length && <ul>{log.data.data.items.map((item) => <li key={item.event_id}>
        {t(labels[item.kind] ?? 'status.unknown')} · {formatDate(locale, item.observed_at)}
        {item.accepted && ['first_collection', 'success'].includes(item.kind) && <> · {t('collection.objects')}: {item.object_count}</>}
        {item.reason && <> · {source.connector_type === 'github' && item.kind === 'failure'
          ? t(githubReceiptError(item.reason)) : <code>{item.reason}</code>}</>}
      </li>)}</ul>}
    </section>}
    <ChangeReceipt />
  </>;
}

function Frequency({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const { t } = useLocale();
  return <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
    {options.map((item) => <option key={item} value={item}>{item === 'poll' ? t('collection.defaultFrequency') : item}</option>)}
  </select>;
}
