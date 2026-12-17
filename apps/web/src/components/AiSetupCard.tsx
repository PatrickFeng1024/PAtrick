import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ClientError } from '../api/client.js';
import type {
  AiProviderPresetDto,
  SetupAiBackendKindDto,
  SetupSaveAiInputDto,
  SetupStatusDto,
  SetupTestAiResultDto,
} from '../api/client.js';
import { useService } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import { SettingField } from '../features/settings/SettingField.js';
import './setup.css';

export interface AiSetupCardProps {
  mode: 'onboarding' | 'settings';
  initialStatus?: SetupStatusDto;
  onCompleted?: (status: SetupStatusDto) => void;
  onDismissed?: () => void;
}

const presetNames: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', deepseek: 'DeepSeek', gemini: 'Gemini' };

const keyConsoles: Record<string, string> = {
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  gemini: 'https://aistudio.google.com/apikey',
};

const ADVANCED_FIELD = /\b(?:base[ _-]?url|model[ _-]?id|protocol|backend|execution engine|invalid model|model.{0,40}(?:not found|does not exist|not supported))\b/i;
const HTTP_PROTOCOLS = new Set(['openai-chat', 'openai-responses', 'anthropic-messages']);

function formatCliArgs(args: readonly string[]): string {
  return args[0]?.startsWith('[') || args.some((arg) => !arg || /\s/.test(arg))
    ? JSON.stringify(args) : args.join(' ');
}

const COPY = {
  zh: {
    onboardingTitle: '连接你的 AI',
    onboardingDesc: '选一种连接方式。也可以先使用本地工作区，稍后再设置。',
    settingsTitle: '连接你的 AI',
    settingsDesc: '选择一种连接方式，随时可以更换。',
    detectedEnvTitle: '已在本机环境探测到可用模型配置',
    adoptEnvBtn: '一键沿用环境配置',
    modeApi: 'API 模型预设 / 自定义端点',
    modeCli: '本地 CLI / ACP / pi-rpc',
    backendLabel: '执行底座引擎',
    presetLabel: '选择服务商',
    baseUrlLabel: 'Base URL (API 地址)',
    modelIdLabel: 'Model ID (模型名称)',
    protocolLabel: '协议格式',
    apiKeyLabel: 'API Key（同一服务地址可留空以沿用密钥）',
    apiKeyPlaceholderSaved: '已保存，留空可继续使用',
    apiKeyPlaceholderNew: '粘贴服务商提供的密钥',
    cliSelectLabel: '本机命令 / 协议模式',
    commandLabel: '执行命令路径',
    argsLabel: '附加参数（空格分隔或 JSON 数组）',
    invalidArgs: '附加参数的 JSON 必须是字符串数组。',
    advancedOptions: '高级参数',
    providerConsole: '获取密钥 ↗',
    testAndStart: '测试并开始使用',
    testBtn: '测试连接',
    testingBtn: '连接检测中...',
    saveBtn: '保存并立即生效',
    savingBtn: '保存中...',
    skipBtn: '暂时跳过，先使用工作区',
    clearBtn: '清除已保存 Web 配置',
    savedOk: '已保存并热生效到运行时（无需重启服务）。',
    statusActiveWeb: '当前生效来源：Web 工作台保存（0600 隔离存储）',
    statusActiveEnv: '当前生效来源：本机环境变量',
    statusNone: '尚未连接，仍可使用本机工作区。',
    cliInstalled: '已安装',
    cliMissing: '未检测到',
    cliReady: 'CLI 可执行',
    cliLoginCheck: '版本检查通过，登录状态将在运行时验证。',
    envKeyUsed: '使用环境变量中的密钥。',
    apiKeyRequired: '请提供新服务地址对应的 API Key。',
    testStatusLabels: {
      ok: '连接成功',
      invalid_key: '认证失败 / API Key 无效',
      quota_exceeded: '配额不足 (QUOTA_EXCEEDED)',
      unreachable: '端点不可达或命令不可用',
      invalid_config: '配置需要调整',
    },
  },
  en: {
    onboardingTitle: 'Connect your AI',
    onboardingDesc: 'Choose a connection or start with your local workspace and set up AI later.',
    settingsTitle: 'Connect your AI',
    settingsDesc: 'Choose a connection. You can change it at any time.',
    detectedEnvTitle: 'Existing AI configuration detected in your local environment',
    adoptEnvBtn: 'Use Detected Config',
    modeApi: 'API Provider / Custom Endpoint',
    modeCli: 'Local CLI / ACP / pi-rpc',
    backendLabel: 'Execution Engine',
    presetLabel: 'Provider Presets',
    baseUrlLabel: 'Base URL',
    modelIdLabel: 'Model ID',
    protocolLabel: 'Wire Protocol',
    apiKeyLabel: 'API Key (leave blank to reuse the key for the same endpoint)',
    apiKeyPlaceholderSaved: 'Saved securely in 0600 store; enter to replace',
    apiKeyPlaceholderNew: 'Paste your provider’s API key',
    cliSelectLabel: 'Local Agent / Protocol Mode',
    commandLabel: 'Executable Command',
    argsLabel: 'Extra Arguments (space-separated or JSON array)',
    invalidArgs: 'Enter extra arguments as a JSON array of strings.',
    advancedOptions: 'Advanced Options',
    providerConsole: 'Get a key ↗',
    testAndStart: 'Test & Start',
    testBtn: 'Test Connection',
    testingBtn: 'Testing...',
    saveBtn: 'Save & Activate Now',
    savingBtn: 'Saving...',
    skipBtn: 'Skip for Now (Open Workspace)',
    clearBtn: 'Reset Saved Web Config',
    savedOk: 'Saved and activated immediately in the running service (zero restart).',
    statusActiveWeb: 'Active source: Web Workbench (0600 credential store)',
    statusActiveEnv: 'Active source: Local Environment Variables',
    statusNone: 'No AI backend active yet (workspace stays usable; AI calls prompt setup)',
    cliInstalled: 'installed',
    cliMissing: 'not found',
    cliReady: 'CLI executable found',
    cliLoginCheck: 'Version check passed. Login is verified when the CLI runs.',
    envKeyUsed: 'Used the API key from the environment.',
    apiKeyRequired: 'Enter an API key for the new service address.',
    testStatusLabels: {
      ok: 'Connected',
      invalid_key: 'Invalid API Key',
      quota_exceeded: 'Quota Exceeded (QUOTA_EXCEEDED)',
      unreachable: 'Unreachable / Not Found',
      invalid_config: 'Check Configuration',
    },
  },
} as const;

export async function runTestAndSaveAi({
  payload, testSetupAi, saveSetupAi, onTestResult, onCompleted,
}: {
  payload: SetupSaveAiInputDto;
  testSetupAi: (input: SetupSaveAiInputDto) => Promise<SetupTestAiResultDto>;
  saveSetupAi: (input: SetupSaveAiInputDto) => Promise<SetupStatusDto>;
  onTestResult?: (result: SetupTestAiResultDto) => void;
  onCompleted?: (status: SetupStatusDto) => void;
}): Promise<void> {
  const result = await testSetupAi(payload);
  onTestResult?.(result);
  if (result.ok !== true) return;
  const savedStatus = await saveSetupAi(payload);
  onCompleted?.(savedStatus);
}

export function AiSetupCard({ mode, initialStatus, onCompleted, onDismissed }: AiSetupCardProps) {
  const { locale, t } = useLocale();
  const copy = COPY[locale];
  const service = useService() as { api?: ReturnType<typeof useService>['api'] } | null;
  const api = service?.api;
  const hasApi = Boolean(api && typeof api.saveSetupAi === 'function');

  const [status, setStatus] = useState<SetupStatusDto | null>(initialStatus ?? null);
  const [reload, setReload] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const presets = status?.presets ?? [];
  const onboarding = mode === 'onboarding';
  const chinese = locale === 'zh';
  const keyId = useId();
  const keyInput = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<'api' | 'cli'>(() => {
    const backend = initialStatus?.ai.backend;
    return backend && backend !== 'pi' && backend !== 'http-llm' ? 'cli' : 'api';
  });
  const [presetId, setPresetId] = useState<string>(() => initialStatus?.ai.preset_id ?? 'openai');
  const [advancedOpen, setAdvancedOpen] = useState(() => presetId === 'custom');
  const [backendKind, setBackendKind] = useState<SetupAiBackendKindDto>(() => initialStatus?.ai.backend ?? 'pi');
  const [provider, setProvider] = useState(() => initialStatus?.ai.provider ?? 'openai');
  const [modelId, setModelId] = useState(() => initialStatus?.ai.model_id ?? 'gpt-4o-mini');
  const [baseUrl, setBaseUrl] = useState(() => initialStatus?.ai.base_url ?? 'https://api.openai.com/v1');
  const [protocol, setProtocol] = useState(() => initialStatus?.ai.protocol ?? 'openai-chat');
  const [apiKey, setApiKey] = useState('');
  const [command, setCommand] = useState(() => initialStatus?.ai.command ?? 'pi');
  const [argsText, setArgsText] = useState(() => formatCliArgs(initialStatus?.ai.args ?? []));

  const [busy, setBusy] = useState<'save' | 'adopt' | 'dismiss' | 'reset' | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SetupTestAiResultDto | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const hydrateFromStatus = useCallback((next: SetupStatusDto) => {
    setStatus(next);
    const { ai } = next;
    if (ai.backend && ai.backend !== 'pi' && ai.backend !== 'http-llm') {
      setTab('cli');
      setBackendKind(ai.backend);
      setCommand(ai.command ?? (ai.backend === 'pi-rpc' ? 'pi' : ai.backend === 'acp' ? '' : ai.backend));
      setArgsText(formatCliArgs(ai.args));
    } else {
      const preset = next.presets.find((candidate) => candidate.id === ai.preset_id)
        ?? next.presets.find((candidate) => candidate.provider === ai.provider)
        ?? next.presets[0];
      if (!preset) return;
      setTab('api');
      setBackendKind(ai.backend ?? preset.backend);
      setPresetId(preset.id);
      setProvider(ai.provider ?? preset.provider);
      setModelId(ai.model_id ?? preset.default_model);
      setBaseUrl(ai.base_url ?? preset.base_url);
      setProtocol(ai.protocol === 'openai-completions' ? 'openai-chat' : ai.protocol ?? preset.protocol);
    }
  }, []);

  useEffect(() => {
    if (initialStatus || !api || typeof api.readSetupStatus !== 'function') return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    let active = true;
    void api.readSetupStatus({ signal: controller.signal, formOnly: true })
      .then((res) => {
        if (!res?.presets?.length) throw new Error('MISSING_PRESETS');
        if (active) hydrateFromStatus(res);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [api, hydrateFromStatus, initialStatus, reload]);

  const probeTools = (!onboarding || tab === 'cli') && status?.detected.clis.length === 0;
  const [probing, setProbing] = useState(false);
  useEffect(() => {
    if (!api || !probeTools) return;
    const controller = new AbortController();
    setProbing(true);
    void api.readSetupStatus({ signal: controller.signal }).then(({ detected }) => {
      if (!controller.signal.aborted) setStatus((previous) => previous && { ...previous, detected });
    }).catch(() => {
      if (!controller.signal.aborted) setErrorMessage(chinese ? '自动检测失败，可手动填写命令路径。' : 'Detection failed. Enter the command path manually.');
    }).finally(() => { if (!controller.signal.aborted) setProbing(false); });
    return () => controller.abort();
  }, [api, probeTools, chinese]);

  useEffect(() => {
    setAdvancedOpen(presetId === 'custom');
  }, [presetId, tab]);

  function clearFeedback() {
    setTestResult(null);
    setErrorMessage(null);
    setFeedback(null);
  }

  function selectPreset(preset: AiProviderPresetDto) {
    if (presetId === preset.id) return;
    clearFeedback();
    setApiKey('');
    setTab('api');
    setPresetId(preset.id);
    setAdvancedOpen(preset.id === 'custom');
    setBackendKind(preset.backend);
    setProvider(preset.provider);
    setBaseUrl(preset.base_url);
    setModelId(preset.default_model);
    setProtocol(preset.protocol);
  }

  function parseArguments(text: string) {
    if (!text.startsWith('[')) return text ? text.split(/\s+/) : [];
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.every((value) => typeof value === 'string')) return parsed as string[];
    } catch { return null; }
    return null;
  }

  function buildPayload(): SetupSaveAiInputDto {
    if (tab === 'cli') {
      const cliKind = backendKind === 'pi' || backendKind === 'http-llm' ? 'pi-rpc' : backendKind;
      const args = parseArguments(argsText.trim());
      if (!args) throw new Error(copy.invalidArgs);
      return {
        backend: cliKind,
        command: command.trim() || (cliKind === 'pi-rpc' ? 'pi' : cliKind === 'acp' ? null : cliKind),
        args,
      };
    }
    const apiBackend: SetupAiBackendKindDto = backendKind === 'http-llm' ? 'http-llm' : 'pi';
    return {
      backend: apiBackend,
      preset_id: presetId,
      provider: provider.trim() || 'openai',
      model_id: modelId.trim(),
      base_url: baseUrl.trim() || null,
      protocol: protocol.trim() || 'openai-chat',
      ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
    };
  }

  function showTestResult(res: SetupTestAiResultDto) {
    setTestResult(res);
    if (tab === 'api' && res.reason !== 'ai_key_required' && (res.status === 'invalid_config'
      || (res.status === 'unreachable' && ADVANCED_FIELD.test(res.detail)))) {
      setAdvancedOpen(true);
    }
  }

  function showError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = error instanceof ClientError ? error.reason : undefined;
    if (reason === 'ai_key_required') {
      setErrorMessage(copy.apiKeyRequired);
      return;
    }
    if (tab === 'api' && ADVANCED_FIELD.test(reason ?? message)) setAdvancedOpen(true);
    setErrorMessage(message === copy.invalidArgs ? message : chinese
      ? '未能完成操作。请检查配置和本机服务后重试。' : 'Check the configuration and local service, then try again.');
  }

  function saved(next: SetupStatusDto) {
    setApiKey('');
    hydrateFromStatus(next);
    setFeedback(copy.savedOk);
    onCompleted?.(next);
  }

  async function handleTest(save: boolean) {
    if (busy || testing || !api) return;
    setTesting(true);
    clearFeedback();
    try {
      const payload = buildPayload();
      if (!save) return showTestResult(await api.testSetupAi(payload));
      await runTestAndSaveAi({
        payload,
        testSetupAi: (input) => api.testSetupAi(input),
        saveSetupAi: (input) => {
          setBusy('save');
          setTesting(false);
          return api.saveSetupAi(input, { formOnly: onboarding });
        },
        onTestResult: showTestResult,
        onCompleted: saved,
      });
    } catch (error) {
      showError(error);
    } finally {
      setTesting(false);
      setBusy(null);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (!onboarding && submitter instanceof HTMLButtonElement && submitter.value === 'save-only') void updateSetup('save');
    else void handleTest(true);
  }

  async function updateSetup(action: NonNullable<typeof busy>) {
    if (busy || testing || !api) return;
    setBusy(action);
    clearFeedback();
    try {
      if (action === 'dismiss') {
        await api.dismissSetup();
        onDismissed?.();
      } else if (action === 'reset') {
        hydrateFromStatus(await api.clearSetupAi());
        setApiKey('');
        setFeedback(chinese ? '已清除保存的配置。' : 'Saved configuration cleared.');
      } else {
        saved(action === 'adopt' ? await api.adoptEnvSetup() : await api.saveSetupAi(buildPayload()));
      }
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  const keyConsole = keyConsoles[presetId];
  const sameEndpoint = !!status?.ai.has_api_key && baseUrl.trim() === status.ai.base_url;
  const missingKey = testResult?.reason === 'ai_key_required';
  const keyIssue = testResult?.status === 'invalid_key' || missingKey;
  const malformedKey = /\s/u.test(apiKey.trim());
  const validUrl = !baseUrl || (/^https?:\/\/\S+$/iu.test(baseUrl) && URL.canParse(baseUrl)
    && !new URL(baseUrl).username && !new URL(baseUrl).password);
  const invalidInput = tab === 'api' ? malformedKey || !validUrl || !modelId.trim()
    : (backendKind === 'acp' && !command.trim()) || !parseArguments(argsText.trim());
  const blocked = testing || busy !== null;
  const help = testResult && !testResult.ok ? (
    tab === 'cli' ? (chinese ? '请检查命令路径、可执行权限和本机登录状态。' : 'Check the executable path, permissions and local sign-in.')
    : keyIssue ? (chinese ? '检查服务商是否匹配，粘贴有效密钥后重试。' : 'Check the selected provider and paste a valid key.')
    : testResult.status === 'quota_exceeded' ? (chinese ? '请检查服务商账户的余额和配额。' : 'Check your provider balance and quota.')
    : testResult.status === 'unreachable' ? (chinese ? '请检查网络、服务地址和速率限制。' : 'Check the endpoint, network and rate limits.')
    : (chinese ? '请展开高级参数，核对模型名称、地址和协议。' : 'Check the model, URL and protocol under Advanced Options.')
  ) : '';
  useEffect(() => {
    if (!blocked && keyIssue) keyInput.current?.focus();
  }, [blocked, keyIssue]);
  if (!status) return <section className="card setup-card" data-mode={mode} aria-busy={!loadFailed}>
    {loadFailed ? <>
      <p role="alert">{chinese ? '无法读取本机配置。请检查服务是否运行。' : 'Could not load settings. Check that the local service is running.'}</p>
      <button type="button" onClick={() => { setLoadFailed(false); setReload((count) => count + 1); }}>{chinese ? '重新读取' : 'Retry'}</button>
    </> : <p role="status">{chinese ? '正在读取本机配置…' : 'Loading local settings…'}</p>}
    {onboarding && <Link to="/knowledge">{copy.skipBtn}</Link>}
  </section>;
  const activeText = status?.active_source === 'web'
    ? copy.statusActiveWeb
    : status?.active_source === 'env'
      ? copy.statusActiveEnv
      : copy.statusNone;
  const cliProbePassed = testResult?.ok === true && ['codex', 'grok', 'dsh', 'acp', 'pi-rpc'].includes(testResult.provider);

  return (
    <section className="card setup-card" data-testid="ai-setup-card" data-mode={mode} aria-busy={blocked}>
      <div>
        {onboarding ? <h1>{copy.onboardingTitle}</h1> : <h2>{copy.settingsTitle}</h2>}
        <p className="setup-intro">{onboarding ? copy.onboardingDesc : copy.settingsDesc}</p>
        {!onboarding && <p role="status" data-testid="ai-setup-active-source">
          {status.active_source !== 'none' && <span className="saved-check" aria-hidden="true">✓ </span>}
          <strong>{activeText}</strong>
        </p>}
      </div>

      {status?.detected.has_any_env_ai && status.active_source !== 'web' && (
        <div className="setup-detect-box" data-testid="setup-detected-env">
          <div>
            <strong>{copy.detectedEnvTitle}</strong>
            <div>
              {status.detected.preferred_backend_env && <code>PATRICK_BACKEND={status.detected.preferred_backend_env} </code>}
              {status.detected.model_id && <code>{status.detected.model_id}</code>}
            </div>
          </div>
          {hasApi && (
            <button type="button" data-testid="setup-use-env-btn" disabled={blocked} onClick={() => void updateSetup('adopt')}>
              {copy.adoptEnvBtn}
            </button>
          )}
        </div>
      )}

      <div className="setup-preset-row connection-tabs" role="group" aria-label={chinese ? '连接方式' : 'Connection type'}>
        <button
          type="button"
          className="setup-preset-btn"
          aria-pressed={tab === 'api'}
          disabled={blocked}
          onClick={() => {
            if (tab === 'api') return;
            clearFeedback();
            setTab('api');
            setBackendKind(presets.find((preset) => preset.id === presetId)?.backend ?? 'pi');
          }}
        >
          {onboarding ? (chinese ? '在线模型' : 'API model') : copy.modeApi}
        </button>
        <button
          type="button"
          className="setup-preset-btn"
          aria-pressed={tab === 'cli'}
          disabled={blocked}
          onClick={() => {
            if (tab === 'cli') return;
            clearFeedback();
            setApiKey('');
            setTab('cli');
            if (backendKind === 'pi' || backendKind === 'http-llm') {
              const detected = status.detected.clis.find((item) => item.installed);
              setBackendKind(detected && detected.id !== 'pi' ? detected.id : 'pi-rpc');
              setCommand(detected?.command ?? 'pi');
              setArgsText('');
              setTestResult(null);
            }
          }}
        >
          {onboarding ? (chinese ? '本机工具' : 'Local tool') : copy.modeCli}
        </button>
      </div>

      {!onboarding && <div className="cli-discovery" role="status" data-testid="cli-discovery">
        {probing ? (chinese ? '正在查找本机命令行工具…' : 'Looking for local tools…')
          : status.detected.clis.some((tool) => tool.installed)
            ? <><span className="saved-check" aria-hidden="true">✓ </span>
              {chinese ? '检测到 ' : 'Installed tools · '}
              {status.detected.clis.filter((tool) => tool.installed).map((tool) => tool.id).join(' · ')}</>
            : (chinese ? '未检测到本机工具，可手动指定命令。' : 'No local tools detected. You can enter a command.')}
      </div>}
      <form
        className="setup-form"
        onSubmit={handleSubmit}
        onChange={clearFeedback}
        onInvalidCapture={(event) => {
          if ((event.target as HTMLElement).closest('details')) setAdvancedOpen(true);
        }}
      >
        <fieldset className="setup-form-grid" disabled={blocked}>
        {tab === 'api' ? (
          <>
            <div>
              <div className="setup-field-title">{copy.presetLabel}</div>
              <div className="setup-preset-row">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="setup-preset-btn"
                    data-testid={`setup-preset-${preset.id}`}
                    aria-pressed={presetId === preset.id}
                    onClick={() => selectPreset(preset)}
                  >
                    {preset.id === 'custom' ? (chinese ? '自定义' : 'Custom') : presetNames[preset.id] ?? preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="setup-key">
              <div className="setup-field-title">
                <label htmlFor={keyId}>{onboarding ? 'API Key' : copy.apiKeyLabel}</label>
                {keyConsole && <a href={keyConsole} target="_blank" rel="noopener noreferrer">{copy.providerConsole}</a>}
              </div>
              <input
                ref={keyInput}
                id={keyId}
                aria-invalid={!!keyIssue || malformedKey}
                aria-describedby={`${keyId}-hint`}
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={sameEndpoint ? copy.apiKeyPlaceholderSaved : copy.apiKeyPlaceholderNew}
              />
              {keyIssue ? <small id={`${keyId}-hint`} role="alert" data-testid="setup-test-result">
                {missingKey ? (chinese ? '请先填写服务商提供的密钥。' : 'Enter your provider’s API key.')
                  : `${copy.testStatusLabels.invalid_key} · ${help}`}
              </small> : <small id={`${keyId}-hint`}>{malformedKey ? t('field.secret') : apiKey.trim()
                ? (chinese ? '已填写。测试连接可验证密钥。' : 'Key entered. Test the connection to verify it.')
                : presetId === 'custom'
                ? (chinese ? '先填写服务地址和模型名称。连接本机服务时可留空密钥。' : 'Set the URL and model first. Local services can run without a key.')
                : chinese ? '密钥仅保存在这台电脑上。' : 'Your key is stored only on this computer.'}</small>}
            </div>
            <details
              data-testid="setup-advanced-options"
              open={advancedOpen}
              onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
            >
              <summary>{copy.advancedOptions}</summary>
              <div className="setup-advanced-fields">
                <label>
                  {copy.backendLabel}
                  <select
                    value={backendKind === 'http-llm' ? 'http-llm' : 'pi'}
                    onChange={(e) => {
                      const next = e.target.value as SetupAiBackendKindDto;
                      setBackendKind(next);
                      if (next === 'http-llm' && !HTTP_PROTOCOLS.has(protocol)) {
                        setProtocol(presets.find((preset) => preset.id === presetId)?.protocol ?? 'openai-chat');
                      }
                    }}
                  >
                    <option value="pi">pi-agent-core (Tool-capable Multi-Model Agent)</option>
                    <option value="http-llm">http-llm (Direct HTTP Endpoint)</option>
                  </select>
                </label>

                <label>
                  {copy.protocolLabel}
                  <select value={protocol} onChange={(e) => setProtocol(e.target.value)}>
                    <option value="openai-chat">openai-chat (/chat/completions)</option>
                    <option value="openai-responses">openai-responses (/responses)</option>
                    <option value="anthropic-messages">anthropic-messages (/messages)</option>
                    {!HTTP_PROTOCOLS.has(protocol) && <option value={protocol}>{protocol}</option>}
                  </select>
                </label>

                <SettingField label={copy.baseUrlLabel} type="url" value={baseUrl}
                  issue={validUrl ? undefined : t('field.url')}
                  onChange={(event) => { setBaseUrl(event.target.value); setApiKey(''); }}
                  placeholder="https://api.openai.com/v1" />
                <SettingField label={copy.modelIdLabel} value={modelId} required
                  issue={modelId.trim() ? undefined : t('field.required')}
                  onChange={(event) => setModelId(event.target.value)} placeholder="gpt-4o-mini" />
              </div>
            </details>
          </>
        ) : (
          <>
            <label>
              {copy.cliSelectLabel}
              <select
                value={backendKind}
                onChange={(e) => {
                  const nextKind = e.target.value as SetupAiBackendKindDto;
                  setBackendKind(nextKind);
                  setCommand(nextKind === 'pi-rpc' ? 'pi' : nextKind === 'acp' ? '' : nextKind);
                  setArgsText('');
                  setTestResult(null);
                }}
              >
                <option value="pi-rpc">pi-rpc (pi --mode rpc)</option>
                <option value="acp">acp (ACP stdio JSON-RPC 2.0)</option>
                <option value="codex">codex CLI</option>
                <option value="grok">grok CLI</option>
                <option value="dsh">dsh (DeepSeek Harness CLI)</option>
              </select>
            </label>

            {status?.detected.clis && status.detected.clis.length > 0 && (
              <div className="local-tools" data-testid="setup-detected-clis">
                {status.detected.clis.map((cli) => (
                  <button type="button" disabled={!cli.installed} key={cli.id}
                    aria-pressed={backendKind === (cli.id === 'pi' ? 'pi-rpc' : cli.id)} onClick={() => {
                    clearFeedback();
                    setBackendKind(cli.id === 'pi' ? 'pi-rpc' : cli.id);
                    setCommand(cli.command);
                    setArgsText('');
                  }}>
                    <strong>{cli.id}</strong><span>{cli.installed ? `${copy.cliInstalled}${cli.version ? ` (${cli.version})` : ''}` : copy.cliMissing}</span>
                  </button>
                ))}
              </div>
            )}

            <SettingField label={copy.commandLabel} value={command} required={backendKind === 'acp'}
              remote={backendKind === 'acp' && !command.trim() ? (chinese ? '请填写 ACP 可执行命令。' : 'Enter the ACP executable command.') : undefined}
              issue={command.trim() ? undefined : t('field.required')} placeholder="pi"
              onChange={(event) => setCommand(event.target.value)} />

            {(backendKind === 'acp' || backendKind === 'pi-rpc') && (
              <SettingField label={copy.argsLabel} value={argsText} placeholder="--model ..."
                issue={parseArguments(argsText.trim()) ? undefined : copy.invalidArgs}
                onChange={(event) => setArgsText(event.target.value)} />
            )}
          </>
        )}

        </fieldset>
        {errorMessage && (
          <div className="setup-test-result setup-test-error" role="alert" data-testid="ai-setup-error">
            {errorMessage}
          </div>
        )}

        {testResult && !errorMessage && !keyIssue && (
          <div
            className={`setup-test-result ${testResult.ok === true ? 'setup-test-ok' : 'setup-test-error'}`}
            role="status"
            data-testid="ai-setup-test-result"
          >
            <span data-testid="setup-test-result">
              <strong>{cliProbePassed ? copy.cliReady : copy.testStatusLabels[testResult.status]}</strong> ({testResult.latency_ms} ms) {' '}
              {cliProbePassed ? copy.cliLoginCheck : help}
              {testResult.credential_source === 'env' && <> {copy.envKeyUsed}</>}
            </span>
          </div>
        )}

        {feedback && <p role="status" data-testid="ai-setup-saved"><span aria-hidden="true" className="saved-check">✓ </span>{feedback}</p>}

        <div className="actions">
          <button
            className="primary"
            data-testid="setup-test-and-start-btn"
            aria-busy={testing || busy === 'save'}
            type="submit"
            disabled={blocked || invalidInput || !hasApi || typeof api?.testSetupAi !== 'function'}
          >
            {testing ? copy.testingBtn : busy === 'save' ? copy.savingBtn : copy.testAndStart}
          </button>
          {!onboarding && <button type="button" disabled={blocked || invalidInput || !hasApi} onClick={() => void handleTest(false)}>
            {testing ? copy.testingBtn : copy.testBtn}
          </button>}
          {!onboarding && <button type="submit" value="save-only" disabled={blocked || invalidInput || !hasApi}>
            {busy === 'save' ? copy.savingBtn : copy.saveBtn}
          </button>}
          {mode === 'onboarding' && (
            <button className="setup-skip" type="button" disabled={blocked || !hasApi} onClick={() => void updateSetup('dismiss')}>
              {busy === 'dismiss' ? (chinese ? '正在打开工作区…' : 'Opening workspace…') : copy.skipBtn}
            </button>
          )}
          {mode === 'settings' && status?.active_source === 'web' && (
            <button type="button" disabled={blocked || !hasApi} onClick={() => void updateSetup('reset')}>
              {copy.clearBtn}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
