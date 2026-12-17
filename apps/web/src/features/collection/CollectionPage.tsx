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
import { RssHistoryPanel, RssHistoryReceiptFromUrl } from './RssHistoryPanel.js';
import { safeEnvelope } from '../settings/envelope.js';
import { absolutePath, SettingField, validToken } from '../settings/SettingField.js';
import { githubFailures, githubInput } from './githubInput.js';

const options = ['poll', '30m', '1h', '6h', '24h'] as const;
const labels: Record<string, MessageKey> = {
  rss: 'collection.rss', webpage: 'collection.webpage', directory: 'collection.directory', github: 'collection.github',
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
  const canPreview = owner || scopeOperations.includes('sources.detect');
  const [target, setTarget] = useState('');
  const [params] = useSearchParams();
  const directory = params.get('source') === 'directory';
  const [entry, setEntry] = useState<'github' | 'directory' | 'legacy'>(directory ? 'directory' : 'github');
  const [legacyType, setLegacyType] = useState<'rss' | 'webpage' | 'github' | 'directory'>('rss');
  const legacy = entry !== 'github';
  const type = entry === 'legacy' ? legacyType : entry;
  const [github, setGithub] = useState({ repo: '', branch: 'main', path: '' });
  const [token, setToken] = useState('');
  const [credential, setCredential] = useState<{ ref: string; expires: number }>();
  const credentialRef = credential?.ref;
  const [frequency, chooseFrequency] = useState<string>('poll');
  const [editFrequency, chooseEditFrequency] = useState<string>('poll');
  const [autoTrigger, setAutoTrigger] = useState(directory);
  const [editAutoTrigger, setEditAutoTrigger] = useState(false);
  const [preview, showPreview] = useState<Preview>();
  const previewPanel = useRef<HTMLElement>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<ClientError>();
  const form = useRef<HTMLFormElement>(null);
  const problem = type === 'github' && failure?.reason ? githubFailures.get(failure.reason) : undefined;
  const fieldError = (field: string) => problem?.[0] === field ? t(problem[1]) : undefined;
  const [collecting, setCollecting] = useState(false);
  const [collectNotice, setCollectNotice] = useState<string>();
  const [collectFailure, setCollectFailure] = useState<string>();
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

  const { repo: githubRepo, branch: githubBranch, path: githubPath, issues, ready: githubReady } = githubInput(github);
  const addressValid = type === 'directory' ? absolutePath(target) : /^https?:\/\/[^/\s]+/iu.test(target.trim())
    && URL.canParse(target.trim()) && !new URL(target.trim()).username && !new URL(target.trim()).password;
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
    clearPreview();
  }

  function updateGithub(field: keyof typeof github, value: string) {
    setGithub({ ...github, [field]: value });
    clearPreview();
  }

  function changeType(next: 'rss' | 'webpage' | 'github' | 'directory') {
    setEntry('legacy');
    setLegacyType(next);
    setAutoTrigger(next === 'directory');
    resetCredential();
  }

  /** Stages the GitHub token so the secret never travels with the change. */
  async function stageToken() {
    if (!validToken(token) || loading) return;
    const expires = Date.now() + 600_000;
    setLoading(true);
    clearPreview();
    try {
      const staged = await api.write('putSourceCredential', {}, { token: token.trim() }) as { credential_ref?: string };
      if (!staged.credential_ref) throw new ClientError('INVALID_RESPONSE');
      setCredential({ ref: staged.credential_ref, expires });
      setToken('');
    } catch (error) {
      setFailure(asClientError(error));
    } finally {
      setLoading(false);
    }
  }
  function clearPreview() { showPreview(undefined); setFailure(undefined); attempt.current = null; }

  async function detect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !callerId || !effectiveTarget || active.current) return;
    if (type === 'github' && (!githubReady || !credentialRef)) return;
    showPreview(undefined);
    setFailure(undefined);
    setLoading(true);
    const pending = new AbortController();
    active.current = pending;
    const url = effectiveTarget;
    if (!attempt.current || attempt.current.type !== type || attempt.current.url !== url) {
      attempt.current = { type, url, id: crypto.randomUUID() };
    }
    try {
      const draft: Json = type === 'github'
        ? { type, target: url, repo: githubRepo, branch: githubBranch, path: githubPath, credential_ref: credentialRef ?? '' }
        : { type, target: url };
      const intent = await safeEnvelope({ ...draft, request_scope: { ...scope, caller_id: callerId } }, null, attempt.current.id);
      pending.signal.throwIfAborted();
      const result = await api.write('detectSources', {}, intent, { signal: pending.signal });
      pending.signal.throwIfAborted();
      if (!sameScope(result.scope, scope)) throw new ClientError('INVALID_RESPONSE');
      attempt.current = null;
      showPreview(result.data);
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
      setCollectFailure(asClientError(error).code);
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
  const triggerToggleLabel = locale === 'zh'
    ? '新文件或变更自动启动工作'
    : 'Automatically start work on new or updated files';
  const triggerBadgeLabel = locale === 'zh' ? '自动触发工作' : 'Auto-trigger';

  function editOperationFor(current: Source, action: Edit): string {
    if (current.connector_type === 'directory') return 'change_work_directory';
    if (current.connector_type === 'github') return 'change_github_source';
    return action + '_http_source';
  }

  function editInputFor(current: Source, action: Edit): Json {
    if (current.connector_type === 'directory' || current.connector_type === 'github') {
      return action === 'modify'
        ? { action, frequency: editFrequency, has_trigger_rule: editAutoTrigger }
        : { action };
    }
    return action === 'modify'
      ? { frequency: editFrequency, has_trigger_rule: editAutoTrigger }
      : null;
  }

  return <>
    {canPreview && <section className="card source-card">
      <h2>{legacy ? (locale === 'zh' ? '兼容来源' : 'Legacy sources') : (locale === 'zh' ? '指定 GitHub 输入仓库' : 'GitHub input repository')}</h2>
      {(type === 'rss' || type === 'webpage') && <p>{t('collection.previewHint')}</p>}
      <form ref={form} className="source-form" onSubmit={(event) => { void detect(event); }}>
        <label className="source-type">{t('collection.type')}
          <select value={type} disabled={loading}
            onChange={(event) => changeType(event.target.value === 'webpage' ? 'webpage' : event.target.value === 'github' ? 'github'
              : event.target.value === 'directory' ? 'directory' : 'rss')}>
            {legacy && <><option value="rss">{t('collection.rss')}</option><option value="webpage">{t('collection.webpage')}</option></>}
            <option value="github">{t('collection.github')}</option>{legacy && <option value="directory">{t('collection.directory')}</option>}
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
          <SettingField name="token" label={t('collection.token')} type="password" maxLength={4096} required={!credentialRef}
            value={token} disabled={loading} autoComplete="new-password" placeholder={credentialRef ? t('github.staged') : undefined}
            hint={t('github.scope')} issue={!validToken(token) ? t('github.tokenHint') : undefined} remote={fieldError('token')}
            success={preview ? t('github.verified') : credentialRef ? t('collection.tokenStaged') : token && t('github.stageHint')}
            onChange={(event) => { setToken(event.target.value); setCredential(undefined); clearPreview(); }}
            action={<button type="button" disabled={loading || !validToken(token)} onClick={() => { void stageToken(); }}>
              {t('collection.stageToken')}
            </button>} />
        </> : <SettingField label={t(type === 'directory' ? 'collection.path' : 'collection.url')}
          type={type === 'directory' ? 'text' : 'url'} required maxLength={2048} value={target} disabled={loading}
          issue={addressValid ? undefined : t(type === 'directory' ? 'field.directory' : 'field.url')}
          onChange={(event) => { setTarget(event.target.value); clearPreview(); }} />}
        <div className="source-actions">
          <label className="check-control"><input type="checkbox" checked={legacy} disabled={loading}
            onChange={(event) => {
              setEntry(event.target.checked ? 'legacy' : 'github');
              setAutoTrigger(event.target.checked && legacyType === 'directory');
              resetCredential();
            }} />
            {locale === 'zh' ? '显示旧版来源选项' : 'Show legacy source options'}
          </label>
          <button className="primary" type="submit" disabled={loading || !effectiveTarget
            || (type === 'github' && (!githubReady || !credentialRef))}>
            {t(loading ? 'status.refreshing' : preview?.type === 'github' ? 'github.previewAgain' : 'collection.preview')}
          </button>
        </div>
      </form>
      {problem && !problem[0] && <p role="alert">{t(problem[1])}</p>}
      {failure && !problem && <LocalizedError code={failure.code} />}
    </section>}
    {canPreview && preview && <section className="card source-preview" aria-label={t('collection.preview')} ref={previewPanel} tabIndex={-1}>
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
          : preview.type === 'github' ? <p className="muted">{t('github.scopePreview')}</p>
          : <>
            <p>{t('collection.allowedScope')}</p>
            <ul>{preview.allowed_urls.map((url) => <li key={url}><code>{url}</code></li>)}</ul>
          </>}
        {preview.duplicate_source_id
          ? <p>{t('collection.duplicate')} <button type="button" onClick={() => selectSource(preview.duplicate_source_id!)}>
            {t('collection.showExisting')}
          </button></p>
          : owner && <>
            <div className="source-preview-options">
              <label>{t('collection.frequency')}
                <Frequency value={frequency} onChange={chooseFrequency} />
              </label>
              <label className="check-control">
                <input type="checkbox" checked={autoTrigger} onChange={(event) => setAutoTrigger(event.target.checked)} />
                {' '}{triggerToggleLabel}
              </label>
            </div>
            {preview.type === 'directory' ? <SettingsChangeWizard key={[preview.preview_id, frequency, String(autoTrigger)].join(':')}
              operation="enable_work_directory"
              targets={[{
                target: preview.preview_id,
                label: preview.target,
                device: null,
                revision: 0,
                input: { frequency, has_trigger_rule: autoTrigger },
              }]}
              entryLabel="collection.enable" onChanged={() => { clearPreview(); page(undefined); refresh(); }} />
              : preview.type === 'github' && credentialRef ? <SettingsChangeWizard
                key={[preview.preview_id, credentialRef, frequency, String(autoTrigger)].join(':')}
                operation="enable_github_source"
                targets={[{
                  target: preview.target,
                  label: preview.target,
                  device: null,
                  revision: 0,
                  input: {
                    credential_ref: credentialRef,
                    repo: githubRepo,
                    branch: githubBranch,
                    path: githubPath,
                    frequency,
                    has_trigger_rule: autoTrigger,
                  },
                }]}
                entryLabel="collection.enable" onChanged={() => { resetCredential(); page(undefined); refresh(); }} />
              : <SettingsChangeWizard key={[preview.preview_id, frequency, String(autoTrigger)].join(':')} operation="enable_http_source"
                targets={[{
                  target: preview.preview_id,
                  label: preview.target,
                  device: null,
                  revision: 0,
                  input: { frequency, has_trigger_rule: autoTrigger },
                }]}
                entryLabel="collection.enable" onChanged={() => { clearPreview(); page(undefined); refresh(); }} />}
          </>}
    </section>}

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
          {row.has_trigger_rule && <> · <span className="badge">{triggerBadgeLabel}</span></>}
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
        {' · '}
        {source.has_trigger_rule
          ? <span className="badge">{triggerBadgeLabel}</span>
          : <span>{locale === 'zh' ? '仅采集（不自动触发工作）' : 'Collect only (auto-trigger off)'}</span>}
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
      {collectFailure && <LocalizedError code={collectFailure} />}
      {owner && ['rss', 'webpage', 'directory', 'github'].includes(source.connector_type) && source.status !== 'disconnected' &&
        <div>{(['modify', source.status === 'enabled' ? 'pause' : 'resume', 'disconnect'] as const).map((action) =>
          <button key={action} type="button" onClick={() => {
            chooseEditFrequency(source.frequency);
            setEditAutoTrigger(Boolean(source.has_trigger_rule));
            edit(action);
          }}
            aria-pressed={operation === action}>{t(labels[action])}</button>)}</div>}
      {operation && source.status !== 'disconnected' && <>
        {operation === 'modify' && <>
          <label>{t('collection.frequency')}<Frequency value={editFrequency} onChange={chooseEditFrequency} /></label>
          <label>
            <input type="checkbox" checked={editAutoTrigger} onChange={(event) => setEditAutoTrigger(event.target.checked)} />
            {' '}{triggerToggleLabel}
          </label>
        </>}
        <SettingsChangeWizard key={[source.source_id, source.config_revision, operation, editFrequency, String(editAutoTrigger)].join(':')}
          operation={editOperationFor(source, operation)}
          targets={[{
            target: source.source_id,
            device: null,
            label: source.normalized_target,
            revision: source.config_revision,
            input: editInputFor(source, operation),
          }]}
          entryLabel={labels[operation]}
          onChanged={() => { edit(undefined); refresh(); }} />
      </>}
      {owner && source.connector_type === 'rss' && source.status === 'enabled' &&
        <RssHistoryPanel key={[source.source_id, source.config_revision].join(':')} sourceId={source.source_id}
          revision={source.config_revision} label={source.normalized_target} />}
      <h3>{t('collection.receipts')}</h3>
      {log.error && <LocalizedError code={asClientError(log.error).code} onRetry={() => { void log.refetch(); }} />}
      {log.data?.data.items.length === 0 && <p>{t('collection.noReceipts')}</p>}
      {!!log.data?.data.items.length && <ul>{log.data.data.items.map((item) => <li key={item.event_id}>
        {t(labels[item.kind] ?? 'status.unknown')} · {formatDate(locale, item.observed_at)}
        {item.accepted && ['first_collection', 'success'].includes(item.kind) && <> · {t('collection.objects')}: {item.object_count}</>}
        {item.reason && <> · <code>{item.reason}</code></>}
      </li>)}</ul>}
    </section>}
    <RssHistoryReceiptFromUrl />
    <ChangeReceipt />
  </>;
}

function Frequency({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useLocale();
  return <select value={value} onChange={(event) => onChange(event.target.value)}>
    {options.map((item) => <option key={item} value={item}>{item === 'poll' ? t('collection.defaultFrequency') : item}</option>)}
  </select>;
}
