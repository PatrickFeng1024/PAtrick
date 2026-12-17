import { useEffect, useId, useState } from 'react';
import type { Json } from '@patrick/contracts/envelope';
import { githubDeliveryAccess, validGithubBranch } from '@patrick/contracts/resources';
import { type GithubDeliveryPull, type GithubRepository } from '../../api/client.js';
import { asClientError, useService } from '../../api/query.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { SettingField, validToken } from './SettingField.js';
import { SettingsChangeWizard } from './SettingsChangeWizard.js';

type Target = { target: string; device: string | null; label?: string; status: string; revision: number; input?: Json };
type Repository = Pick<GithubRepository, 'id' | 'repo'>;

export function GithubDeliverySettings({ target, disableTarget, onChanged }: {
  target: Target;
  disableTarget?: Target;
  onChanged: () => void;
}) {
  const { t, locale } = useLocale();
  const zh = locale === 'zh';
  const { api } = useService();
  const title = useId();
  const saved = target.input && typeof target.input === 'object' && !Array.isArray(target.input) ? target.input : {};
  const savedRepo = typeof saved.repo === 'string' ? saved.repo : '';
  const savedOwner = savedRepo.split('/')[0];
  const savedId = typeof saved.repo_id === 'string' ? saved.repo_id : '';
  const access = githubDeliveryAccess.safeParse(saved.access).data;
  const original = savedId ? [{ id: savedId, repo: savedRepo }] : [];
  const [owner, setOwner] = useState(savedOwner);
  const [token, setToken] = useState('');
  const [staged, setStaged] = useState<string>();
  const [filter, setFilter] = useState('');
  const [repositories, setRepositories] = useState<GithubRepository[]>();
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [all, setAll] = useState(access?.mode === 'all');
  const [selected, setSelected] = useState<Repository[]>(access?.repositories ?? original);
  const [repoId, setRepoId] = useState(savedId);
  const [branch, setBranch] = useState(typeof saved.base_ref === 'string' ? saved.base_ref : 'main');
  const [create, setCreate] = useState(access?.create_pr ?? true);
  const [merge, setMerge] = useState(access?.merge_main ?? false);
  const [action, setAction] = useState<'configure' | 'disable' | null>(target.revision ? null : 'configure');
  const ownerValid = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/iu.test(owner.trim());
  const sameOwner = owner.trim().toLowerCase() === savedOwner.toLowerCase();
  const reference = staged ?? (sameOwner && typeof saved.credential_ref === 'string' && saved.credential_ref.startsWith('conn_')
    ? saved.credential_ref : undefined);
  const fixed = saved.write_policy === 'ruleset';
  const writable = repositories?.filter(item => item.writable && (!fixed || item.id === savedId));
  const choices = all ? writable ?? original : selected;
  const current = choices.find(item => item.id === repoId);
  const scope = all ? (zh ? `${owner.trim()} 下所有可写仓库` : `All writable repositories under ${owner.trim()}`)
    : (zh ? `指定的 ${selected.length} 个仓库` : selected.length === 1 ? '1 selected repository' : `${selected.length} selected repositories`);
  const createLabel = zh ? '发起 PR' : 'Create pull requests';
  const mergeLabel = zh ? '合并 PR 到 main' : 'Merge pull requests into main';
  const permissions = [create && createLabel, merge && mergeLabel].filter(Boolean).join(' · ');
  const input: Json = {
    repo: current?.repo ?? '', repo_id: repoId, base_ref: branch.trim(), status: 'enabled',
    credential_ref: reference ?? null, write_policy: saved.write_policy ?? 'pat-single-branch',
    ...(fixed ? { ruleset_id: saved.ruleset_id, app_id: saved.app_id } : {}),
    access: { mode: all ? 'all' : 'selected', repositories: all ? [] : selected, create_pr: create, merge_main: merge },
  };

  function resetList() {
    setRepositories(undefined);
    setNext(null);
    setFilter('');
    setError('');
    setStaged(undefined);
    setAction('configure');
  }

  function cancel() {
    resetList();
    setToken('');
    setOwner(savedOwner);
    setRepoId(savedId);
    setSelected(access?.repositories ?? original);
    setBranch(typeof saved.base_ref === 'string' ? saved.base_ref : 'main');
    setAll(access?.mode === 'all');
    setCreate(access?.create_pr ?? true);
    setMerge(access?.merge_main ?? false);
    setAction(null);
  }

  async function list(page: number) {
    if (busy || !ownerValid) return;
    setBusy(true);
    setError('');
    try {
      let credential = reference;
      if (token.trim()) {
        const result = await api.write('putSourceCredential', {}, { token: token.trim() }) as { credential_ref?: string };
        credential = result.credential_ref;
        setStaged(credential);
        setToken('');
      }
      if (!credential) throw new Error('MISSING_CREDENTIAL');
      const result = await api.githubRepositories(owner.trim(), credential, page);
      const rows = new Map((page === 1 ? [] : repositories)?.map(item => [item.id, item]));
      for (const item of result.items) rows.set(item.id, item);
      setRepositories([...rows.values()]);
      setNext(result.next);
      setAction('configure');
    } catch (cause) {
      const expired = asClientError(cause).reason === 'github_token';
      if (expired) setStaged(undefined);
      setError(expired ? (zh ? '令牌无效或已过期，请重新填写。' : 'Enter a new token. This one has expired or is invalid.')
        : (zh ? '无法读取仓库，请检查账号、授权和网络。' : 'Check the account, token access and connection.'));
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string) {
    setRepoId(id);
    if (!merge) setBranch(repositories?.find(item => item.id === id)?.branch ?? 'main');
  }

  function toggle(item: GithubRepository, checked: boolean) {
    const entries = selected.filter(entry => entry.id !== item.id);
    if (checked) entries.push({ id: item.id, repo: item.repo });
    setSelected(entries);
    if (!repoId && checked) choose(item.id);
    if (!checked && repoId === item.id) setRepoId('');
  }

  const ready = !!current && (create || merge) && validGithubBranch(branch.trim()) && !!reference && !token && !busy;
  const enabled = target.status === 'enabled';
  const configure = action === 'configure';
  return <section className="card github-delivery" aria-labelledby={title}>
    <h2><span id={title}>{t('settings.githubDelivery')}</span> {enabled && !configure &&
      <span className="saved-check" role="img" aria-label={t('collection.enabled')}>✓</span>}</h2>
    {!enabled && <p role="status">{t(target.revision ? 'settings.githubDisabled' : 'settings.githubNotConfigured')}</p>}
    {!configure && <>
      <div className="delivery-summary">
        <strong>{savedRepo} → {String(saved.base_ref)}</strong>
        <span>{scope} · {permissions}</span>
        {!all && selected.length > 1 && <small>{selected.map(item => item.repo).join(' · ')}</small>}
      </div>
      {enabled && merge && <VerifiedPulls />}
    </>}
    {configure && <>
      <div className="settings-pair">
        <SettingField label={zh ? 'GitHub 个人或组织账号' : 'GitHub user or organization'} required
          value={owner} maxLength={39} disabled={busy || fixed} issue={ownerValid ? undefined : t('field.owner')}
          placeholder="TJ" onChange={event => {
            setOwner(event.target.value);
            resetList();
            setSelected([]);
            setRepoId('');
            setAll(false);
            setMerge(false);
          }} />
        <SettingField label={t('settings.githubPat')} type="password" value={token} maxLength={4096}
          autoComplete="new-password" disabled={busy} issue={validToken(token) ? undefined : t('github.tokenHint')}
          placeholder={reference ? (zh ? '留空沿用当前令牌' : 'Keep the current token') : 'github_pat_…'}
          onChange={event => { setToken(event.target.value); resetList(); }} />
      </div>
      <div className="actions">
        <button className={repositories ? undefined : 'primary'} type="button"
          disabled={busy || !ownerValid || (token ? !validToken(token) : !reference)} onClick={() => void list(1)}>
          {busy ? (zh ? '正在读取…' : 'Loading…') : (zh ? '读取授权仓库' : 'List authorized repositories')}
        </button>
        {!!target.revision && <button type="button" disabled={busy} onClick={cancel}>{t('button.cancel')}</button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {(repositories || (current && reference)) && <>
        <div className="repository-picker">
          <h3>{zh ? '仓库范围' : 'Repository access'}</h3>
          {!fixed && <div className="actions">
            <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{zh ? '指定仓库' : 'Selected repositories'}</button>
            <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{zh ? '所有可写仓库' : 'All writable repositories'}</button>
          </div>}
          {all && <p>{zh ? '包括此账号今后授权给令牌的可写仓库。' : 'Includes future writable repositories authorized for this token.'}</p>}
          {!all && repositories && <>
            {repositories.length > 5 && <label>{zh ? '筛选已加载的仓库' : 'Filter loaded repositories'}
              <input type="search" value={filter} onChange={event => setFilter(event.target.value)} />
            </label>}
            <ul>{repositories.filter(item => item.repo.toLowerCase().includes(filter.trim().toLowerCase())).map(item =>
              <li key={item.id}><label><input type="checkbox" checked={selected.some(entry => entry.id === item.id)}
                disabled={!item.writable || busy || fixed} onChange={event => toggle(item, event.target.checked)} />
                {item.repo} · {item.branch} {!item.writable && (zh ? '不可写' : 'Unavailable')}</label></li>)}</ul>
            {!fixed && selected.filter(item => !writable?.some(row => item.id === row.id && row.repo === item.repo)).map(item =>
              <label key={item.id}><input type="checkbox" checked onChange={() => {
                setSelected(selected.filter(other => other.id !== item.id));
                if (repoId === item.id) choose('');
              }} />{item.repo} · {zh ? '尚未核实，可取消勾选' : 'Unverified, uncheck to remove'}</label>)}
          </>}
          {!repositories && !all && <p>{selected.map(item => item.repo).join(' · ')}</p>}
          {next && <button type="button" disabled={busy} onClick={() => void list(next)}>{zh ? '加载更多' : 'Load more'}</button>}
          {writable?.length === 0 && !next && <p role="status">{zh ? '未发现可写仓库，请核对账号与令牌权限。' : 'No writable repositories. Check the account and token.'}</p>}
          <div className="settings-pair">
            <label>{zh ? '当前交付仓库' : 'Delivery repository'}
              <select value={current?.id ?? ''} onChange={event => choose(event.target.value)}>
                <option value="">{zh ? '请选择一个仓库' : 'Choose a repository'}</option>
                {choices.map(item => <option key={item.id} value={item.id}>{item.repo}</option>)}
              </select>
            </label>
            <SettingField label={t('settings.githubBaseBranch')} value={branch} disabled={busy || merge}
              issue={validGithubBranch(branch.trim()) ? undefined : t('github.branchHint')}
              onChange={event => setBranch(event.target.value)} />
          </div>
        </div>
        <h3>{zh ? '允许的操作' : 'Allowed actions'}</h3>
        <div className="settings-pair">
          <label><input type="checkbox" checked={create} onChange={event => setCreate(event.target.checked)} />{createLabel}</label>
          <label><input type="checkbox" checked={merge} onChange={event => {
            setMerge(event.target.checked);
            if (event.target.checked) setBranch('main');
          }} />{mergeLabel}</label>
        </div>
        {!create && !merge ? <p role="alert">{zh ? '请至少选择一项操作，或停用交付。' : 'Select an action or disable delivery.'}</p>
          : <small>{zh ? '每次只向当前仓库发起 PR。合并须逐条确认，并遵守 GitHub 分支保护。'
            : 'One delivery repository per PR. Merging requires individual confirmation and follows GitHub branch protection.'}</small>}
        {ready && <SettingsChangeWizard key={JSON.stringify(input)} operation="configure_github_delivery"
          targets={[{ ...target, label: `${scope} · ${permissions} · ${current.repo} → ${branch}`, input }]}
          entryLabel="settings.githubConfigure" onChanged={onChanged} />}
      </>}
    </>}
    {!action && <div className="actions">
      <button type="button" onClick={() => setAction('configure')}>{t('settings.githubConfigure')}</button>
      {disableTarget && <button type="button" onClick={() => setAction('disable')}>{t('settings.githubDisable')}</button>}
    </div>}
    {action === 'disable' && disableTarget && <>
      <SettingsChangeWizard operation="disable_github_delivery" targets={[disableTarget]} entryLabel="settings.githubDisable" onChanged={onChanged} />
      <button type="button" onClick={() => setAction(null)}>{t('button.cancel')}</button>
    </>}
  </section>;
}

function VerifiedPulls() {
  const { api } = useService();
  const { t, locale } = useLocale();
  const zh = locale === 'zh';
  const [items, setItems] = useState<GithubDeliveryPull[]>([]);
  const [pending, setPending] = useState<GithubDeliveryPull>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api.githubPulls({ signal: controller.signal }).then(response => setItems(response.items)).catch(() => {
      if (!controller.signal.aborted) setError(zh ? '无法读取已核验的 PR。' : 'Unable to load verified pull requests.');
    });
    return () => controller.abort();
  }, [api, zh]);

  async function merge(pull: GithubDeliveryPull) {
    setBusy(true);
    setError('');
    setResult('');
    try {
      await api.confirmLocalSession();
      const response = await api.mergeGithubPull(pull);
      if (!response.merged) throw new Error('UNCONFIRMED');
      setResult(`${pull.repo} #${pull.number} ${zh ? '已合并到 main' : 'merged into main'}`);
      setItems(entries => entries.filter(item => item.intent_id !== pull.intent_id));
    } catch (cause) {
      const reason = asClientError(cause).reason;
      setError(reason === 'github_pull_changed' ? (zh ? 'PR 或授权已变化，请在 GitHub 核对。' : 'Check the changed PR or permissions on GitHub.')
        : reason === 'github_merge_blocked' ? (zh ? 'GitHub 拒绝合并，请核对权限、检查结果和分支保护。' : 'GitHub blocked this merge. Check permissions, checks and branch protection.')
        : (zh ? '无法确认合并结果，请先在 GitHub 核对。' : 'Merge unconfirmed. Check GitHub before trying again.'));
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  }

  return <>
    {items.map(pull => <div className="delivery-summary" key={pull.intent_id}>
      <a href={`https://github.com/${pull.repo}/pull/${pull.number}`} target="_blank" rel="noreferrer">{pull.repo} #{pull.number} · {pull.title}</a>
      {pending === pull ? <>
        <p>{zh ? '将以下提交合并到 main，所有协作者都能看到此变更。' : 'Merge this commit into main for all collaborators.'}</p>
        <code>{pull.branch} · {pull.head_sha}</code>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => setPending(undefined)}>{t('button.cancel')}</button>
          <button type="button" className="primary" disabled={busy} onClick={() => void merge(pull)}>
            {zh ? '确认合并到 main' : 'Confirm merge into main'}
          </button>
        </div>
      </> : <button type="button" disabled={busy} onClick={() => setPending(pull)}>{zh ? '核对并合并' : 'Review and merge'}</button>}
    </div>)}
    {error && <p role="alert">{error}</p>}
    {result && <p role="status">✓ {result}</p>}
  </>;
}
