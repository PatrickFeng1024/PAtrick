import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { z } from 'zod';
import type { ReadData } from '../../api/client.js';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { formatDate, type MessageKey } from '../../i18n/locale.js';
import { MarkdownWorkspaceSettings } from './MarkdownWorkspaceSettings.js';
import { ChooseDirectory } from './ChooseDirectory.js';
import { absolutePath, SettingField } from './SettingField.js';
import { SettingsChangeWizard } from './SettingsChangeWizard.js';

const vaultPage = z.strictObject({ items: z.array(z.strictObject({
  vault_id: z.string().min(1), status: z.string().min(1), data_domain: z.string().min(1),
})) });
const frequencies = ['poll', '30m', '1h', '6h', '24h'] as const;
const facetKeys: Record<string, MessageKey> = {
  ready: 'materials.facetReady', missing: 'materials.facetMissing', stopped: 'materials.facetStopped',
  unknown: 'status.unknown',
};
type Directory = ReadData<'listSources'>['items'][number];
type Vault = z.infer<typeof vaultPage>['items'][number];
type SettingsOperation = ReadData<'getSettings'>['groups'][number]['operations'][number];

/** The work materials of the account: the approved work directory and the Vault.
 *
 * The editor and the material are reported separately, so a missing desktop app
 * never reads as a missing library.
 */
export function WorkMaterials() {
  const { locale, t } = useLocale();
  const { scope, scopeOperations } = useService();
  const queryClient = useQueryClient();
  const sources = useScopedSnapshot('listSources', {});
  const vaults = useScopedSnapshot('listVaults', {}, vaultPage.parse);
  const settings = useScopedSnapshot('getSettings', {});
  const operations = settings.data?.data.groups.find((item) => item.id === 'materials')?.operations ?? [];
  const directories = (sources.data?.data.items ?? []).filter((item) => item.connector_type === 'directory');
  const vault = vaults.data?.data.items.find((item) => item.data_domain === scope?.data_domain);
  const owner = scopeOperations.includes('owner');
  function invalidateVaultQueries() {
    void vaults.refetch();
    void queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.some((item) => ['listVaults', 'getVaultConnection', 'getSettings'].includes(String(item))),
    });
  }
  return <>
    <MarkdownWorkspaceSettings>{(directory) => <section className="card" aria-label={t('materials.vault')}>
      <h2>{t('materials.vault')}</h2>
      {vaults.error && <LocalizedError code={asClientError(vaults.error).code} onRetry={() => { void vaults.refetch(); }} />}
      {vaults.data && !vault && (owner
        ? <ConnectVaultForm directory={directory} onInitialized={invalidateVaultQueries} />
        : <p role="status">{t('materials.noVault')}</p>)}
      {vault && <VaultConnectionCard key={vault.vault_id} vault={vault} directory={directory ?? ''}
        operations={operations} onChanged={invalidateVaultQueries} />}
    </section>}</MarkdownWorkspaceSettings>
    <section className="card" aria-label={t('materials.workDirectory')}>
      <h2>{t('materials.workDirectory')}</h2>
      {sources.error && <LocalizedError code={asClientError(sources.error).code} onRetry={() => { void sources.refetch(); }} />}
      {sources.data && !sources.error && directories.every((directory) => directory.status === 'disconnected') && <>
        <p role="status">{t('materials.noWorkDirectory')}</p>
        {owner && <Link className="secondary" to="/settings/collection?source=directory">
          {locale === 'zh' ? '登记工作目录' : 'Register a work directory'}
        </Link>}
      </>}
      {directories.map((directory) => <WorkDirectoryCard key={directory.source_id} directory={directory}
        owner={owner} onChanged={() => { void sources.refetch(); }} />)}
    </section>
  </>;
}

function ConnectVaultForm({ directory: workspace, onInitialized }: { directory: string | null; onInitialized: () => void }) {
  const { locale } = useLocale();
  const { api, scope } = useService();
  const [manual, setManual] = useState('');
  const directory = workspace ?? manual;
  const [initializeKit, setInitializeKit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = directory.trim();
    if (!absolutePath(trimmed) || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.write('initVault', {}, {
        root_path: trimmed,
        initialize_kit: initializeKit,
        ...(scope ? { domain: scope.data_domain } : {}),
      });
      onInitialized();
    } catch (cause) {
      setError(asClientError(cause).code);
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={(event) => { void submit(event); }} data-testid="vault-init-form">
    {workspace === null ? <SettingField label={locale === 'zh' ? '资料库目录路径' : 'Vault directory path'}
      value={manual} required disabled={busy} onChange={event => setManual(event.target.value)}
      issue={absolutePath(manual) ? undefined : (locale === 'zh' ? '请填写完整路径。' : 'Enter an absolute path.')} /> : <p className="muted">
      {directory ? (locale === 'zh' ? '使用上方已保存的 Markdown 目录。' : 'Use the saved Markdown folder above.')
        : (locale === 'zh' ? '请先保存可用的 Markdown 目录。' : 'Save a valid Markdown folder first.')}
    </p>}
    <label className="check-control">
      <input
        type="checkbox"
        checked={initializeKit}
        disabled={busy}
        data-testid="vault-init-kit-checkbox"
        onChange={(event) => setInitializeKit(event.target.checked)}
      />
      {' '}
      {locale === 'zh'
        ? '初始化 Vault 目录结构与模板（不覆盖已有文件）'
        : 'Initialize Vault kit directories and templates (preserves existing files)'}
    </label>
    {error && <LocalizedError code={error} />}
    <div className="actions">
      <button type="submit" className="primary" disabled={busy || !absolutePath(directory)} data-testid="vault-init-submit">
        {busy
          ? (locale === 'zh' ? '正在初始化资料库…' : 'Initializing Vault…')
          : (locale === 'zh' ? '接通资料库目录' : 'Connect Vault Directory')}
      </button>
    </div>
  </form>;
}

function WorkDirectoryCard({ directory, owner, onChanged }: { directory: Directory; owner: boolean; onChanged: () => void }) {
  const { locale, t } = useLocale();
  const [frequency, setFrequency] = useState(directory.frequency);
  const [action, setAction] = useState<'modify' | 'pause' | 'resume' | 'disconnect'>();
  const disconnected = directory.status === 'disconnected';
  return <>
    <p><code>{directory.normalized_target}</code></p>
    <p>{t('collection.frequency')}: {directory.frequency} · {t(directory.status === 'enabled' ? 'collection.enabled'
      : directory.status === 'paused' ? 'status.paused' : 'collection.disconnected')}</p>
    <details>
      <summary>{t('materials.directoryDetails')}</summary>
      <p>{t('materials.sourceId')}: <code>{directory.source_id}</code></p>
      <p>{t('settings.snapshotAsOf')}: <time dateTime={directory.updated_at}>{formatDate(locale, directory.updated_at)}</time></p>
    </details>
    {owner && !disconnected && <div className="actions">
      {(['modify', directory.status === 'enabled' ? 'pause' : 'resume', 'disconnect'] as const).map((next) =>
        <button key={next} type="button" aria-pressed={action === next}
          onClick={() => { setFrequency(directory.frequency); setAction(next); }}>
          {t(next === 'modify' ? 'collection.modify' : next === 'pause' ? 'collection.pause'
            : next === 'resume' ? 'collection.resume' : 'collection.disconnect')}
        </button>)}
    </div>}
    {action === 'modify' && <label>{t('collection.frequency')}
      <select value={frequency} onChange={(event) => setFrequency(event.target.value)}>
        {frequencies.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>}
    {action && <SettingsChangeWizard key={[directory.source_id, directory.config_revision, action, frequency].join(':')}
      operation="change_work_directory"
      targets={[{ target: directory.source_id, device: null, label: directory.normalized_target,
        revision: directory.config_revision,
        input: action === 'modify' ? { action, frequency } : { action } }]}
      entryLabel={action === 'modify' ? 'collection.modify' : action === 'pause' ? 'collection.pause'
        : action === 'resume' ? 'collection.resume' : 'collection.disconnect'}
      onChanged={() => { setAction(undefined); onChanged(); }} />}
  </>;
}

function VaultConnectionCard({ vault, operations, directory, onChanged }: {
  vault: Vault;
  directory: string;
  operations: SettingsOperation[];
  onChanged: () => void;
}) {
  const { locale, t } = useLocale();
  const connection = useScopedSnapshot('getVaultConnection', { id: vault.vault_id }, {
    refetchInterval: 5000,
  });
  const state = connection.data?.data;
  const [replacement, setReplacement] = useState<string>();
  const pending = operations.find((item) => item.operation === 'connect_vault');
  const relocation = operations.find((item) => item.operation === 'change_vault');
  const connectTargets = pending?.registered ? pending.targets.filter((target) => target.target === vault.vault_id) : [];
  const changeTargets = relocation?.registered ? relocation.targets.filter((target) => target.target === vault.vault_id) : [];
  const rootPath = changeTargets[0]?.label;
  const nextPath = (replacement ?? directory).trim();
  function completeChange() {
    setReplacement(undefined);
    void connection.refetch();
    onChanged();
  }
  return <>
    <p><code>{t('materials.vault')}: {vault.vault_id}</code></p>
    {rootPath && <p>{locale === 'zh' ? '当前 Vault 目录' : 'Current Vault directory'} <code>{rootPath}</code></p>}
    {connection.error && <LocalizedError code={asClientError(connection.error).code}
      onRetry={() => { void connection.refetch(); }} />}
    {state && <>
      <p>{t('materials.editor')}: {t(facetKeys[state.editor_status] ?? 'status.unknown')}</p>
      <p>{t('materials.material')}: {t(facetKeys[state.collection_status] ?? 'status.unknown')}</p>
      <p>{t('materials.writeBack')}: {t(facetKeys[state.projection_status] ?? 'status.unknown')}</p>
    </>}
    {connectTargets.length > 0 && <>
      <p role="status">
        {locale === 'zh'
          ? '资料库目录已初始化并等待确认，请完成下方核验与确认。'
          : 'Vault directory initialized and awaiting confirmation. Complete validation and confirmation below.'}
      </p>
      <SettingsChangeWizard
        operation="connect_vault"
        targets={connectTargets}
        entryLabel="settings.connectVault"
        onChanged={completeChange}
      />
    </>}
    {changeTargets.length > 0 && <details>
      <summary>{locale === 'zh' ? '更改已有资料库的位置' : 'Change existing vault location'}</summary>
      <SettingField label={locale === 'zh' ? '新的 Vault 目录路径' : 'New Vault directory path'}
        value={replacement ?? directory} issue={absolutePath(nextPath) ? undefined : t('field.directory')}
        action={<ChooseDirectory disabled={false} onChoose={setReplacement} />}
        onChange={(event) => setReplacement(event.target.value)} />
      {absolutePath(nextPath) && nextPath !== rootPath && <SettingsChangeWizard
        key={nextPath}
        operation="change_vault"
        targets={changeTargets.map((target) => ({ ...target, label: nextPath,
          input: { device_id: target.device, root_path: nextPath } }))}
        entryLabel="settings.changeVault"
        onChanged={completeChange}
      />}
    </details>}
  </>;
}
