import { useRef, useState, type ReactNode } from 'react';
import type { ReadData } from '../../api/client.js';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { safeEnvelope } from './envelope.js';

type StoredPreferences = ReadData<'getPreferences'>;
type QuietHours = StoredPreferences['quiet_hours'];

function sameQuietHours(left: QuietHours, right: QuietHours) {
  return left?.start === right?.start && left?.end === right?.end;
}

export function AccountPreferences({ children }: { children: ReactNode }) {
  const { api } = useService();
  const { t, mode, reducedMotion, setReducedMotion, acknowledgePresentation } = useLocale();
  const prefs = useScopedSnapshot('getPreferences', {});
  const server = prefs.data?.data;
  const [pending, setPending] = useState(false);
  const [notificationDraft, setNotificationDraft] = useState<StoredPreferences['notifications']>();
  const [quietDraft, setQuietDraft] = useState<QuietHours>();
  const active = useRef(false);
  const [error, setError] = useState<string>();
  const notifications = notificationDraft ?? server?.notifications ?? 'necessary';
  const quiet = quietDraft === undefined ? server?.quiet_hours ?? null : quietDraft;
  const changes: Partial<Omit<StoredPreferences, 'revision'>> = {};
  if (server) {
    if (mode !== server.mode) changes.mode = mode;
    if (reducedMotion !== server.reduced_motion) changes.reduced_motion = reducedMotion;
    if (notifications !== server.notifications) changes.notifications = notifications;
    if (!sameQuietHours(quiet, server.quiet_hours)) changes.quiet_hours = quiet;
  }
  const edited = Object.keys(changes).length > 0;
  const invalid = !!quiet && (!quiet.start || !quiet.end || quiet.start === quiet.end);

  function setQuiet(value: QuietHours) {
    setQuietDraft(!active.current && sameQuietHours(value, server?.quiet_hours ?? null) ? undefined : value);
  }

  async function save() {
    const identity = prefs.data?.scope;
    if (active.current || !server || !identity || !edited || invalid) return;
    active.current = true;
    setPending(true);
    setError(undefined);
    try {
      const payload = { account_id: identity.account_id, auth_epoch: identity.permission_epoch,
        changes };
      await api.write('patchPreferences', {}, await safeEnvelope(payload, server.revision));
      if ((await prefs.refetch()).isSuccess) {
        acknowledgePresentation(changes);
        setNotificationDraft(current => current === changes.notifications ? undefined : current);
        const savedQuiet = changes.quiet_hours;
        if (savedQuiet !== undefined) {
          setQuietDraft(current => current !== undefined && sameQuietHours(current, savedQuiet) ? undefined : current);
        }
      }
    } catch (cause) {
      setError(asClientError(cause).code);
    } finally {
      active.current = false;
      setPending(false);
    }
  }

  async function refresh() {
    if ((await prefs.refetch()).isSuccess) setError(undefined);
  }

  return <section className="card preference-card">
    <h2>{t('settings.account')}</h2>
    <div className="settings-pair">
    {children}
    <label>{t('settings.notifications')}
      <select value={notifications} onChange={(event) => {
        const value = event.target.value === 'all' ? 'all' : 'necessary';
        setNotificationDraft(!active.current && value === server?.notifications ? undefined : value);
      }}>
        <option value="necessary">{t('settings.notificationsNecessary')}</option>
        <option value="all">{t('settings.notificationsAll')}</option>
      </select></label>
    </div>
    <label className="check-control"><input type="checkbox" checked={reducedMotion}
      onChange={(event) => setReducedMotion(event.target.checked)} /> {t('motion.label')}</label>
    <label className="check-control">
      <input type="checkbox" checked={quiet !== null}
        onChange={(event) => setQuiet(event.target.checked ? { start: '22:00', end: '08:00' } : null)} />
      {t('settings.quietHours')}
    </label>
    {quiet && <div className="settings-pair">
      <label>{t('settings.quietHoursStart')}
        <input type="time" value={quiet.start} aria-invalid={invalid} aria-describedby={invalid ? 'quiet-error' : undefined}
          onChange={(event) => setQuiet({ ...quiet, start: event.target.value })} /></label>
      <label>{t('settings.quietHoursEnd')}
        <input type="time" value={quiet.end} aria-invalid={invalid} aria-describedby={invalid ? 'quiet-error' : undefined}
          onChange={(event) => setQuiet({ ...quiet, end: event.target.value })} /></label>
    </div>}
    {invalid && <p id="quiet-error" role="alert">{t('settings.quietInvalid')}</p>}
    {prefs.error && <LocalizedError code={asClientError(prefs.error).code} onRetry={() => { void prefs.refetch(); }} />}
    {error && <LocalizedError code={error} onRetry={error === 'CONFLICT' ? () => { void refresh(); } : undefined} />}
    {server && !error && !prefs.error && (edited ? <p role="status">{t('settings.preferencesUnsaved')}</p>
      : <span role="status" className="saved-check" aria-label={t('settings.saved')}>✓</span>)}
    <button type="button" className="primary" onClick={() => { void save(); }} disabled={pending || !edited || invalid || prefs.isFetching}>
      {t('settings.saveAccount')}
    </button>
  </section>;
}
