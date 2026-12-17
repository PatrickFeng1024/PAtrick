import { useId, useState } from 'react';
import type { Json } from '@patrick/contracts/envelope';
import { validGithubBranch, validGithubRepo } from '@patrick/contracts/resources';
import { SettingField, validToken } from './SettingField.js';
import { ClientError, type GithubRepository } from '../../api/client.js';
import { asClientError, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { SettingsChangeWizard } from './SettingsChangeWizard.js';

type Target = { target: string; device: string | null; label?: string; status: string; revision: number; input?: Json };

export function GithubDeliverySettings({ target, disableTarget, onChanged }: {
  target: Target;
  disableTarget?: Target;
  onChanged: () => void;
}) {
  const { t, locale } = useLocale();
  const chinese = locale === 'zh';
  const { api } = useService();
  const title = useId();
  const saved = target.input && typeof target.input === 'object' && !Array.isArray(target.input) ? target.input : {};
  const savedRepo = typeof saved.repo === 'string' ? saved.repo : '';
  const [repo, setRepo] = useState(savedRepo);
  const [owner, setOwner] = useState(savedRepo.split('/')[0]);
  const [filter, setFilter] = useState('');
  const [repositories, setRepositories] = useState<GithubRepository[]>();
  const [next, setNext] = useState<number | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [selected, setSelected] = useState<GithubRepository>();
  const [branch, setBranch] = useState(typeof saved.base_ref === 'string' ? saved.base_ref : 'main');
  const [token, setToken] = useState('');
  const [staged, setStaged] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [action, setAction] = useState<'configure' | 'disable' | null>(target.revision === 0 ? 'configure' : null);
  const repository = repo.trim();
  const base = branch.trim();
  const ownerValid = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu.test(owner.trim());
  const sameRepo = repository.toLowerCase() === savedRepo.toLowerCase();
  const input: Json = {
    repo: repository,
    base_ref: base,
    status: 'enabled',
    write_policy: sameRepo ? saved.write_policy ?? 'pat-single-branch' : 'pat-single-branch',
    ...(sameRepo && typeof saved.repo_id === 'string' ? { repo_id: saved.repo_id } : selected ? { repo_id: selected.id } : {}),
    ...(sameRepo && typeof saved.ruleset_id === 'number' ? { ruleset_id: saved.ruleset_id } : {}),
    ...(sameRepo && typeof saved.app_id === 'number' ? { app_id: saved.app_id } : {}),
    credential_ref: staged ?? (sameRepo ? saved.credential_ref ?? null : null),
  };
  function resetList() {
    setRepositories(undefined);
    setNext(null);
    setSelected(undefined);
    setFilter('');
    setLookupError('');
  }
  async function list(page: number) {
    if (!staged || busy || !ownerValid) return;
    setBusy(true);
    setLookupError('');
    try {
      const result = await api.githubRepositories(owner.trim(), staged, page);
      const rows = new Map((page === 1 ? [] : repositories)?.map((item) => [item.id, item]));
      for (const item of result.items) rows.set(item.id, item);
      setRepositories([...rows.values()]);
      setNext(result.next);
    } catch (cause) {
      const expired = asClientError(cause).reason === 'github_token';
      setLookupError(expired ? (chinese ? '令牌无效或已过期，请重新暂存。' : 'Stage a valid token again.')
        : (chinese ? '无法读取仓库，请检查账号、授权或网络后重试。' : 'Check the account, token access and connection, then retry.'));
    } finally {
      setBusy(false);
    }
  }
  async function stageToken() {
    if (busy || !validToken(token)) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.write('putSourceCredential', {}, { token: token.trim() }) as { credential_ref?: string };
      if (!result.credential_ref) throw new ClientError('INVALID_RESPONSE');
      setStaged(result.credential_ref);
      setToken('');
      setAction('configure');
    } catch (cause) {
      setError(asClientError(cause).code);
    } finally {
      setBusy(false);
    }
  }
  function finish() {
    resetList();
    setAction(null);
    setStaged(undefined);
    onChanged();
  }

  return <section className="card github-delivery" aria-labelledby={title}>
    <h2 id={title}>{t('settings.githubDelivery')}</h2>
    <p role="status">{t(target.status === 'enabled' ? 'collection.enabled'
      : target.status === 'disabled' ? 'settings.githubDisabled' : 'settings.githubNotConfigured')}</p>
    <SettingField label={chinese ? 'GitHub 个人或组织账号' : 'GitHub user or organization'}
      value={owner} maxLength={39} disabled={busy} issue={ownerValid ? undefined : t('field.owner')}
      placeholder="TJ" onChange={(event) => {
        setOwner(event.target.value); resetList(); setRepo(''); setBranch(''); setAction(null);
      }} />
    <SettingField label={t('settings.githubPat')} type="password" value={token} maxLength={4096}
      autoComplete="new-password" disabled={busy} issue={validToken(token) ? undefined : t('github.tokenHint')}
      success={staged ? t('settings.githubTokenStaged') : token && t('github.stageHint')}
      onChange={(event) => { setToken(event.target.value); setStaged(undefined); setError(undefined); resetList(); }} />
    <div className="actions">
      <button type="button" disabled={busy || !validToken(token)} onClick={() => { void stageToken(); }}>{t('collection.stageToken')}</button>
      <button className="primary" type="button" disabled={busy || !staged || !ownerValid} onClick={() => void list(1)}>
        {chinese ? '读取授权仓库' : 'List authorized repositories'}
      </button>
      {target.revision > 0 && action !== 'configure' && <button type="button" onClick={() => setAction('configure')}>
        {t('settings.githubConfigure')}
      </button>}
      {disableTarget && action !== 'disable' && <button type="button" disabled={busy} onClick={() => setAction('disable')}>
        {t('settings.githubDisable')}
      </button>}
    </div>
    {error && <LocalizedError code={error} />}
    {busy && <p role="status">{chinese ? '正在连接…' : 'Connecting…'}</p>}
    {lookupError && <p role="alert">{lookupError}</p>}
    {repositories && <div className="repository-picker">
      <label>{chinese ? '筛选已加载的仓库' : 'Filter loaded repositories'}
        <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
      </label>
      <p role="status">{chinese ? `已找到 ${repositories.length} 个仓库，单次只交付到选中的仓库。`
        : `${repositories.length} repositories found. Only the selected repository receives a delivery.`}</p>
      <ul>{repositories.filter((item) => item.repo.toLowerCase().includes(filter.trim().toLowerCase())).map((item) =>
        <li key={item.id}><button type="button" disabled={!item.writable || busy} aria-pressed={item.id === selected?.id}
          onClick={() => { setRepo(item.repo); setBranch(item.branch); setSelected(item); setAction('configure'); }}>
          {item.repo} · {item.branch} {!item.writable && (chinese ? '不可写' : 'Unavailable')}
        </button></li>)}</ul>
      {next && <button type="button" disabled={busy} onClick={() => void list(next)}>{chinese ? '加载更多' : 'Load more'}</button>}
    </div>}
    {(owner || repo || staged || action === 'configure' && target.revision > 0) && <div className="settings-pair">
      <SettingField label={t('collection.repo')} value={repo} placeholder="owner/repo" disabled={busy}
        issue={validGithubRepo(repository) ? undefined : (chinese ? '填写 owner/repo。' : 'Enter owner/repo.')}
        onChange={(event) => { setRepo(event.target.value); setSelected(undefined); setAction('configure'); }} />
      <SettingField label={t('settings.githubBaseBranch')} value={branch} disabled={busy}
        issue={validGithubBranch(base) ? undefined : t('github.branchHint')}
        onChange={(event) => { setBranch(event.target.value); setAction('configure'); }} />
    </div>}
    {owner.trim() && repository && repository.split('/')[0].toLowerCase() !== owner.trim().toLowerCase() &&
      <p role="alert">{chinese ? '请先切换到目标仓库所属的账号。' : 'Switch to the account that owns this repository.'}</p>}
    {action === 'configure' && validGithubRepo(repository) && validGithubBranch(base) && !busy && !token.trim() &&
      (!owner.trim() || repository.split('/')[0].toLowerCase() === owner.trim().toLowerCase()) &&
      <SettingsChangeWizard key={JSON.stringify(input)} operation="configure_github_delivery"
        targets={[{ ...target, label: `${repository} (${base})`, input }]} entryLabel="settings.githubConfigure" onChanged={finish} />}
    {action === 'disable' && disableTarget && <SettingsChangeWizard operation="disable_github_delivery"
      targets={[disableTarget]} entryLabel="settings.githubDisable" onChanged={finish} />}
  </section>;
}
