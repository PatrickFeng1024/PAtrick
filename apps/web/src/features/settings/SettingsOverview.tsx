import { Link, useOutletContext } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { scopedQueryKey } from '../../api/client.js';
import { useScopedSnapshot, useService } from '../../api/query.js';
import { settingsNavigation } from '../../app/navigation.js';
import { Icon } from '../../components/icons.js';
import { pairingSchema } from './FeishuSetup.js';
import { SettingsReadiness } from './SettingsReadiness.js';
import type { ShellHealthContext } from '../../app/AppShell.js';
import { isDemo } from '../../app/demo.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { formatDate, type MessageKey } from '../../i18n/locale.js';

const issues: Record<string, MessageKey> = {
  vault_needs_permission: 'settings.overview.vaultPermission',
  vault_degraded: 'settings.overview.vaultDegraded',
  feishu_degraded: 'settings.overview.feishuDegraded',
  edit_requires_attention: 'settings.overview.editAttention',
};

type Indicator = [label: MessageKey, tone?: 'ready' | 'attention'];

function useSettingsStatus() {
  const { api, scope, scopeOperations, accessGeneration } = useService();
  const owner = scopeOperations.includes('owner');
  const refresh = { refetchOnMount: 'always' } as const;
  const sources = useScopedSnapshot('listSources', {}, { ...refresh, enabled: owner || scopeOperations.includes('sources.read') });
  const settings = useScopedSnapshot('getSettings', {}, refresh);
  const preferences = useScopedSnapshot('getPreferences', {}, refresh);
  const channels = { ...refresh, enabled: owner || scopeOperations.includes('channels.read') };
  const feishu = useScopedSnapshot('getFeishuChannel', {}, channels);
  const pairing = useScopedSnapshot('getFeishuBinding', { id: 'current' }, pairingSchema.parse, channels);
  const key = (name: string) => scope ? [...scopedQueryKey(scope, name), accessGeneration] : ['patrick:locked', name];
  const workspace = useQuery({
    ...refresh, queryKey: key('readWorkspaceSettings'), enabled: !!scope, retry: false,
    queryFn: ({ signal }) => api.readWorkspaceSettings({ signal }),
  });
  const setup = useQuery({
    ...refresh, queryKey: key('readSetupReadiness'), enabled: !!scope && owner, retry: false,
    queryFn: ({ signal }) => api.readSetupReadiness({ signal }),
  });
  const entries = sources.data?.data.items;
  const delivery = settings.data?.data.groups.find((group) => group.id === 'operation')?.operations
    .find((item) => item.operation === 'configure_github_delivery')?.targets[0];
  const channel = feishu.data?.data.status;
  const prefs = preferences.data?.data;
  const unknown: Indicator = ['settings.state.unknown'];
  const pending: Indicator = ['settings.state.attention', 'attention'];
  const states: Record<string, Indicator> = {
    collection: !entries || sources.error || sources.data?.freshness !== 'fresh' ? unknown
      : entries.some((item) => item.status === 'offline') ? pending
      : entries.some((item) => item.status === 'enabled') ? ['settings.state.enabled', 'ready']
      : entries.some((item) => item.status === 'paused') ? ['status.paused']
      : sources.data.data.next_cursor ? unknown : ['settings.state.add'],
    materials: !workspace.data || workspace.error ? unknown : workspace.data.available ? ['settings.state.folder', 'ready'] : pending,
    execution: !setup.data || setup.error ? unknown : setup.data.needs_setup ? ['settings.state.connect', 'attention'] : ['settings.state.configured', 'ready'],
    operation: !delivery || settings.error || settings.data?.freshness !== 'fresh' ? unknown
      : delivery.status === 'enabled' ? ['settings.state.delivery', 'ready'] : ['settings.state.noDelivery'],
    interaction: !channel || feishu.error || feishu.data?.freshness !== 'fresh' ? unknown
      : channel === 'not_configured' || channel === 'needs_binding' ? ['settings.state.unbound']
      : channel === 'disabled' ? ['collection.disconnected']
      : channel === 'ready' ? (!pairing.error && pairing.data?.freshness === 'fresh' && pairing.data.data.transport_available
        ? ['settings.state.connected', 'ready'] : unknown) : pending,
    preferences: !prefs || preferences.error || preferences.data?.freshness !== 'fresh' ? unknown
      : prefs.mode === 'system' && !prefs.reduced_motion && !prefs.quiet_hours && prefs.notifications === 'necessary'
        ? ['settings.state.defaults', 'ready'] : ['settings.state.custom', 'ready'],
  };
  const checks = [sources, settings, preferences, feishu, pairing, workspace, setup];
  return { states, refreshing: checks.some((check) => check.isFetching),
    refreshAll: () => { for (const check of checks) if (check.isEnabled) void check.refetch(); } };
}

export function SettingsOverview() {
  const { locale, t } = useLocale();
  const { states, refreshing, refreshAll } = useSettingsStatus();
  const { health, connected, projectionCurrent, verifiedAsOf } = useOutletContext<ShellHealthContext>();
  const snapshot = health.data;
  const offline = !isDemo && connected === false;
  const unavailable = !isDemo && !offline && !!health.error;
  const current = !isDemo && !health.error && connected === true && snapshot?.freshness === 'fresh' &&
    snapshot.data.freshness === 'fresh';
  const service = current && snapshot.data.service === 'running' ? 'settings.overview.current'
    : current && snapshot.data.service === 'paused' ? 'settings.overview.paused' : 'settings.overview.unknown';
  const stale = !offline && !unavailable && !!snapshot && (snapshot.freshness === 'stale' || snapshot.data.freshness === 'stale');
  const issue = current && Object.hasOwn(issues, snapshot.data.impact) ? issues[snapshot.data.impact] : undefined;

  const busy = health.isFetching || refreshing;
  return <>
    <div className="page-title settings-page-title">
      <h1>{t('nav.settings')}</h1><p>{t('summary.settingsHome')}</p>
      {!isDemo && <button type="button" disabled={busy} aria-busy={busy} onClick={() => { void health.refetch(); refreshAll(); }}>
        {t(busy ? 'status.refreshing' : 'button.refreshStatus')}
      </button>}
    </div>
    <nav className="settings-grid" aria-label={t('aria.settings')}>
      {settingsNavigation.map((item) => {
        const [status, tone] = states[item.path.split('/').at(-1)!];
        return <Link key={item.path} to={item.path} className="settings-row"
          aria-labelledby={item.label} aria-describedby={`${item.description} ${item.label}-status`}>
          <span className="settings-icon"><Icon name={item.icon} /></span>
          <span className="settings-row-copy">
            <strong id={item.label}>{t(item.label)}</strong>
            <span id={item.description}>{t(item.description)}</span>
          </span>
          <span className="setting-state" data-tone={tone} id={`${item.label}-status`}>{t(status)}</span>
          <span aria-hidden="true">›</span>
        </Link>;
      })}
    </nav>
    <section className="settings-health" aria-label={t('settings.overview.title')}>
      <div>
        <strong data-tone={current && snapshot.data.service === 'running' ? 'ready' : undefined}>
          {t(current && snapshot.data.service === 'running' ? 'settings.state.running' : service)}
        </strong>
        <Link to="/system">{t('settings.overview.system')} <span aria-hidden="true">→</span></Link>
      </div>
      {offline && <p>{t('settings.overview.offline')}</p>}
      {unavailable && <p>{t('settings.overview.unavailable')}</p>}
      {stale && <p>{t('settings.overview.stale')}</p>}
      {issue && <p>{t('settings.overview.issue')} {t(issue)}</p>}
      <details>
        <summary>{t('settings.state.details')}</summary>
        <p>{t('settings.overview.status')}{locale === 'en' ? ' ' : ''}<strong>{t(service)}</strong></p>
        <p>{t('settings.overview.device')} · {verifiedAsOf ? <>{t(projectionCurrent ? 'settings.overview.asOf' : 'settings.overview.lastAsOf')}{' '}
          <time dateTime={verifiedAsOf}>{formatDate(locale, verifiedAsOf)}</time></> : t('settings.overview.noSnapshot')}</p>
        <SettingsReadiness />
      </details>
    </section>
  </>;
}
