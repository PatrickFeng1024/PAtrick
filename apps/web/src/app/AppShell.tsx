import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import type { ReadData } from '../api/client.js';
import { asClientError, useScopedSnapshot, useService, useSnapshotEvents, type ScopedSnapshotResult } from '../api/query.js';
import { Icon } from '../components/icons.js';
import { ServiceLogo } from '../components/ServiceLogo.js';
import { Dialog, LocalizedError, StatusEvidence } from '../components/shared.js';
import { LocaleProvider, useLocale } from '../i18n/LocaleProvider.js';
import type { LocaleMode, MessageKey } from '../i18n/locale.js';
import { ConsultationPanel } from '../features/consultation/ConsultationPanel.js';
import { CommandSession } from '../features/work/CommandSession.js';
import '../features/work/t15.css';
import { demoScope, isDemo } from './demo.js';
import logo from '../patrick.svg?inline';
import { navigation, settingsNavigation } from './navigation.js';
import type { NavigationItem } from './navigation.js';

export type ShellHealthContext = {
  health: ScopedSnapshotResult<'getSystemHealth'>;
  healthStatus: MessageKey;
  connected: boolean | undefined;
  projectionCurrent: boolean;
  verifiedAsOf?: string;
};

export function AppShell() {
  const { scope, accessGeneration } = useService();
  const identity = isDemo ? 'demo' : scope ? `account:${scope.account_id}` : null;
  const commandScope = JSON.stringify([scope?.account_id, scope?.data_domain, scope?.permission_epoch, accessGeneration]);
  return <LocaleProvider key={identity} account={identity}>
    <CommandSession key={commandScope}><Shell /></CommandSession>
  </LocaleProvider>;
}

function Shell() {
  const { locale, t } = useLocale();
  const { scope, accessGeneration, accessError, signOut } = useService();
  const [drawer, setDrawer] = useState(false);
  const [consulting, setConsulting] = useState<string | null>(null);
  const [hidden, setHidden] = useState(document.hidden);
  const { pathname, search } = useLocation();
  const active = [...settingsNavigation, ...navigation].find((item) => item.path === pathname)
    ?? (pathname.startsWith('/work/') ? navigation[1] : undefined);
  const health = useScopedSnapshot('getSystemHealth', {}, { enabled: !isDemo, refetchInterval: 15_000, projection: true });
  const connected = useSnapshotEvents(health.data);
  const latestHealth = health.data;
  const scopeKey = scope ? JSON.stringify([scope.account_id, scope.data_domain, scope.permission_epoch, accessGeneration]) : null;
  const [lastVerified, setLastVerified] = useState<{ scopeKey: string; asOf: string }>();
  const trustedAsOf = scopeKey && latestHealth?.freshness === 'fresh' && latestHealth.data.freshness === 'fresh' &&
    Number.isFinite(Date.parse(latestHealth.as_of)) ? latestHealth.as_of : undefined;
  useEffect(() => {
    if (scopeKey && trustedAsOf) setLastVerified({ scopeKey, asOf: trustedAsOf });
  }, [scopeKey, trustedAsOf]);
  const verifiedAsOf = trustedAsOf ?? (lastVerified?.scopeKey === scopeKey ? lastVerified.asOf : undefined);
  const healthError = health.error ? asClientError(health.error) : null;
  const liveHealth = !isDemo && !healthError && connected === true && latestHealth?.freshness === 'fresh'
    ? latestHealth.data : undefined;
  const hasLiveProjection = liveHealth?.freshness === 'fresh';
  const projectionCurrent = hasLiveProjection && trustedAsOf !== undefined;
  const healthStatus: MessageKey = healthError?.code === 'UNAVAILABLE' || connected === false ? 'status.offline'
    : hasLiveProjection ? `status.${liveHealth.service}` : 'status.unknown';
  const offlineAsOf = healthStatus === 'status.offline' ? verifiedAsOf : undefined;

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 48rem)');
    const onWidth = () => { if (!media.matches) setDrawer(false); };
    media.addEventListener('change', onWidth);
    return () => media.removeEventListener('change', onWidth);
  }, []);

  const title = pathname === '/' ? (locale === 'zh' ? '对话' : 'Chat') : active ? t(active.label) : t('app.name');

  const onboarding = pathname === '/setup';
  const section = settingsNavigation.find((item) => item.path === pathname);
  useEffect(() => {
    if (!section) return;
    const tab = document.querySelector<HTMLElement>('.settings-tabs [aria-current="page"]');
    if (!tab?.parentElement) return;
    const tabs = tab.parentElement;
    const reveal = () => { tabs.scrollLeft = tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2; };
    const observer = new ResizeObserver(reveal);
    observer.observe(tabs);
    reveal();
    return () => observer.disconnect();
  }, [section]);
  return <div className="app-shell" data-view={onboarding ? 'setup' : pathname === '/' ? 'chat' : 'workbench'}>
    <a className="skip-link" href="#main-content">{t('aria.skip')}</a>
    {!onboarding && <aside className="desktop-sidebar"><Sidebar health={liveHealth} status={healthStatus} asOf={offlineAsOf} hidden={hidden} /></aside>}
    {drawer && <Dialog className="mobile-drawer" title={t('aria.navigation')} onClose={() => setDrawer(false)}>
      <Sidebar health={liveHealth} status={healthStatus} asOf={offlineAsOf} hidden={hidden} onNavigate={() => setDrawer(false)} />
    </Dialog>}
    <div className="main-panel">
      <header className="topbar">
        {onboarding ? <span className="setup-wordmark"><img src={logo} alt="" width="36" height="36" />PAtrick</span> : <>
          <button className="icon-button drawer-toggle" type="button" onClick={() => setDrawer(true)}
            aria-expanded={drawer} aria-haspopup="dialog" aria-label={t('aria.openNavigation')}><Icon name="menu" /></button>
          <span className="crumb">{section && <><Link to="/settings"><span aria-hidden="true">‹ </span>{t('nav.settings')}</Link>
            <span aria-hidden="true"> / </span></>}<span>{title}</span></span>
        </>}
        <div className="topbar-actions">
          <LanguageSelect compact />
          {!onboarding && pathname !== '/' && <button type="button" className="consult-action" onClick={() => setConsulting(pathname + search)} aria-haspopup="dialog">
            <Icon name="chat" /><span>{t('button.consult')}</span>
          </button>}
          {!onboarding && !!scope && <button type="button" onClick={() => { void signOut(); }}>{t('button.signOut')}</button>}
        </div>
      </header>
      <main id="main-content" className={section ? 'page settings-detail' : 'page'} tabIndex={-1} lang={locale === 'zh' ? 'zh-CN' : 'en'}>
        {isDemo && <p className="demo-banner">{t('app.demo')}</p>}
        {section && <nav className="settings-tabs" aria-label={t('aria.settings')}>
          {settingsNavigation.map((item) => <NavLink key={item.path} to={item.path}>{t(item.label)}</NavLink>)}
        </nav>}
        {scope && accessError && <LocalizedError code={accessError.code} />}
        <Outlet context={{ health, healthStatus, connected, projectionCurrent, verifiedAsOf } satisfies ShellHealthContext} />
      </main>
    </div>
    {consulting && <ConsultationPanel sourceRoute={consulting} returnTo={() => setConsulting(null)}
      demoDraft={isDemo ? { account: demoScope.account_id, domain: demoScope.data_domain,
        conversation: 'global-consultation', resource: 'global', version: 0, kind: 'consultation' } : undefined} />}
  </div>;
}

function Sidebar({ health, status, asOf, hidden, onNavigate }: {
  health?: ReadData<'getSystemHealth'>; status: MessageKey; asOf?: string; hidden: boolean; onNavigate?: () => void;
}) {
  const { locale, t, reducedMotion } = useLocale();
  return <>
    <div className="brand" data-status={status}>
      <ServiceLogo label={t('app.name')} health={health} reducedMotion={reducedMotion} pageVisible={!hidden} />
      <strong aria-hidden="true">PAtrick</strong>
      <StatusEvidence status={status} asOf={asOf} announce />
    </div>
    {!isDemo && <NavLink to="/" className="nav-link chat-link" onClick={onNavigate}>
      <Icon name="chat" /><span>{locale === 'zh' ? '对话' : 'Chat'}</span>
    </NavLink>}
    <nav className="navigation" aria-label={t('aria.navigation')}>
      {navigation.map((item) => <NavigationLink key={item.path} item={item} onNavigate={onNavigate} />)}
    </nav>
  </>;
}

export function NavigationLink({ item, onNavigate }: { item: NavigationItem; onNavigate?: () => void }) {
  const { t } = useLocale();
  return <NavLink to={item.path} className={item.path === '/settings' ? 'nav-link settings-link' : 'nav-link'} onClick={onNavigate}>
    <Icon name={item.icon} /><span>{t(item.label)}</span>
  </NavLink>;
}

export function LanguageSelect({ compact = false }: { compact?: boolean }) {
  const { mode, setMode, t } = useLocale();
  const choices: LocaleMode[] = ['system', 'en', 'zh'];
  return <label className="language-select">
    <span className={compact ? 'sr-only' : undefined}>{t('language.label')}</span>
    <select value={mode} onChange={(event) => setMode(event.target.value as LocaleMode)}>
      {choices.map((choice) => <option key={choice} value={choice}>{t(`language.${choice}`)}</option>)}
    </select>
  </label>;
}
