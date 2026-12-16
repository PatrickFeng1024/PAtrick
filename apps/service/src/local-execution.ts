import type { StreamFn } from '@earendil-works/pi-agent-core';
import { runAcpStdio, runCommandTemplate, runPiRpc, type PiRpcOptions } from '@patrick/executor/acp-rpc';
import type { HarnessRpcInput } from '@patrick/executor/harness-rpc';
import {
  createHttpLlmBackend, type HttpLlmConfig, type HttpLlmPricing, type HttpLlmTurnOptions,
} from '@patrick/executor/http-llm';
import {
  createLocalDirectExecutor, envWithManagedToolsPath, type LocalCliAuthMode, type LocalDirectExecutor,
  type LocalDirectExecutorOptions, type LocalDirectPromptInput, type LocalDirectPromptResult,
} from '@patrick/executor/local-cli';
import {
  createPiAgentBackend, piAgentHttpProbeConfig, type PiAgentConfig, type PiAgentResult, type PiAgentRunOptions,
} from '@patrick/executor/pi-agent';
import type { QuotaExceededError } from '@patrick/executor/quota';
import { probeLocalExecutorReadiness } from '@patrick/executor/readiness';
import type { BackendId, ObservedProcess, TokenUsage } from '@patrick/executor/types';
import type { ModelRoute } from '../../../packages/executor/src/backends/codex.js';
import { recordSpendLog, type SpendLogInput } from './local-engine.js';

type HttpBackend = {
  kind: 'http-llm';
  config: HttpLlmConfig;
  fetch?: typeof fetch;
  maxTokens?: number;
  timeoutMs?: number;
  maxToolTurns?: number;
  pricing?: HttpLlmPricing;
};

type PiBackend = {
  kind: 'pi-agent';
  config: PiAgentConfig;
  streamFn?: StreamFn;
  timeoutMs?: number;
  sessionDir?: string;
};

type RpcBackend = {
  kind: 'acp-rpc';
  mode: 'pi-rpc' | 'acp' | 'command';
  command: string;
  args?: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  provider?: string;
};

type CliBackend = {
  kind: 'local-cli';
  backend: BackendId;
  executor?: LocalDirectExecutor;
  executorOptions?: LocalDirectExecutorOptions;
  authMode?: LocalCliAuthMode;
  route?: ModelRoute | null;
  routeToken?: string;
  timeoutMs?: number;
};

export type LocalExecutionBackend = HttpBackend | PiBackend | RpcBackend | CliBackend;

export function parseAcpArgsEnv(raw: string | undefined): string[] {
  const trimmed = raw?.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return trimmed.split(/\s+/);
    }
  }
  return trimmed.split(/\s+/);
}

export function createHttpCompletion(backend: HttpBackend) {
  const llm = createHttpLlmBackend(backend.config, {
    fetch: backend.fetch,
    defaultMaxTokens: backend.maxTokens ?? 4096,
    defaultTimeoutMs: backend.timeoutMs ?? 90_000,
    pricing: backend.pricing,
  });
  return (input: Omit<HttpLlmTurnOptions, 'timeoutMs' | 'maxToolTurns'>) => llm.complete({
    ...input,
    timeoutMs: backend.timeoutMs ?? 90_000,
    maxToolTurns: backend.maxToolTurns ?? 6,
  });
}

export function createPiCompletion(backend: PiBackend, defaultTimeoutMs = 120_000) {
  const agent = createPiAgentBackend(backend.config);
  return (input: Omit<PiAgentRunOptions, 'sessionDir' | 'streamFn' | 'timeoutMs'>) => agent.complete({
    ...input,
    sessionDir: backend.sessionDir,
    streamFn: backend.streamFn,
    timeoutMs: backend.timeoutMs ?? defaultTimeoutMs,
  });
}

export function runLocalRpc(backend: RpcBackend, input: Pick<PiRpcOptions, 'prompt' | 'cwd' | 'signal' | 'onPartial'>) {
  const options = {
    ...input,
    command: backend.command,
    args: backend.args,
    env: backend.env,
    timeoutMs: backend.timeoutMs,
    provider: backend.provider,
  };
  if (backend.mode === 'pi-rpc') return runPiRpc(options);
  if (backend.mode === 'acp') return runAcpStdio({ ...options, cwd: input.cwd ?? process.cwd() });
  return runCommandTemplate({ ...options, args: backend.args ?? [] });
}

export function createCliExecutorCache() {
  let cached: { spec: LocalDirectExecutorOptions | undefined; executor: LocalDirectExecutor } | undefined;
  return (backend: CliBackend) => {
    if (backend.executor) return backend.executor;
    if (!cached || cached.spec !== backend.executorOptions) {
      cached = { spec: backend.executorOptions, executor: createLocalDirectExecutor(backend.executorOptions) };
    }
    return cached.executor;
  };
}

export function runLocalCli(
  backend: CliBackend,
  executor: LocalDirectExecutor,
  harnessInput: HarnessRpcInput,
  input: Pick<LocalDirectPromptInput, 'prompt' | 'cwd' | 'signal' | 'onStdout' | 'onSpawn'>,
) {
  return executor.runPrompt({
    ...input,
    backend: backend.backend,
    authMode: backend.authMode ?? 'auto',
    route: backend.route,
    routeToken: backend.routeToken,
    timeoutMs: backend.timeoutMs ?? 180_000,
    harness: { kind: 'start', input: harnessInput },
  });
}

export function probeLocalExecutionReadiness(
  backend: LocalExecutionBackend | { kind: 'auto' } | null,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const cli = backend?.kind === 'local-cli' ? backend.executorOptions : undefined;
  const http = backend?.kind === 'http-llm' ? backend : null;
  const pi = backend?.kind === 'pi-agent' ? piAgentHttpProbeConfig(backend.config) : null;
  const rpc = backend?.kind === 'acp-rpc' && backend.mode !== 'command'
    ? { backend: backend.mode, command: backend.command, env: backend.env } : undefined;
  return probeLocalExecutorReadiness({
    env: envWithManagedToolsPath(cli?.env ?? env), commands: cli?.commands, rpc,
    httpLlm: http?.config ?? pi, httpBackend: pi ? 'pi-agent' : undefined, fetch: http?.fetch, signal,
  });
}

function spendSource(backend: LocalExecutionBackend): Pick<SpendLogInput, 'backend' | 'provider' | 'model'> {
  switch (backend.kind) {
    case 'pi-agent':
      return { backend: backend.kind, provider: backend.config.provider, model: backend.config.modelId };
    case 'http-llm':
      return { backend: backend.kind, provider: backend.config.protocol, model: backend.config.model };
    case 'acp-rpc':
      return { backend: backend.mode, provider: backend.provider ?? backend.mode, model: backend.command };
    case 'local-cli':
      return { backend: backend.kind, provider: backend.backend, model: backend.backend };
  }
}

export function createExecutionSpend(
  db: Parameters<typeof recordSpendLog>[0],
  now: () => Date,
  subject: Pick<SpendLogInput, 'workId' | 'consultationId'>,
) {
  function record(input: SpendLogInput): void {
    const createdAt = now().toISOString();
    try {
      recordSpendLog(db, { ...subject, ...input, createdAt });
    } catch {
      return;
    }
  }

  function success(
    source: Pick<SpendLogInput, 'backend' | 'provider' | 'model'>,
    usage: TokenUsage | null,
    costMicros?: number,
    cacheWriteTokens?: number,
  ): void {
    record({
      ...source, status: 'ok', costMicros, cacheWriteTokens,
      inputTokens: usage?.input, outputTokens: usage?.output, cacheReadTokens: usage?.cached,
    });
  }

  return {
    completed(backend: LocalExecutionBackend, usage: TokenUsage | null, costMicros?: number): void {
      success(spendSource(backend), usage, costMicros);
    },
    piCompleted(result: PiAgentResult, costMicros = result.usage.costMicros): TokenUsage {
      const usage = { input: result.usage.input, output: result.usage.output, cached: result.usage.cacheRead };
      success({ backend: 'pi-agent', provider: result.provider, model: result.model }, usage, costMicros, result.usage.cacheWrite);
      return usage;
    },
    quotaExceeded(backend: LocalExecutionBackend, error: QuotaExceededError): void {
      record({
        ...spendSource(backend), provider: error.provider, status: 'quota_exceeded',
        errorCode: 'QUOTA_EXCEEDED', errorMessage: error.message,
      });
    },
    failed(backend: LocalExecutionBackend, error: unknown): void {
      record({
        ...spendSource(backend), status: 'error',
        errorCode: error instanceof Error ? error.name : 'ERROR',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    },
  };
}

export function cliTerminal(result: LocalDirectPromptResult, fallbackError: string): ObservedProcess {
  return result.terminal ?? {
    closed: false, drained: false, exitCode: 1, stdout: '', stderr: result.error ?? fallbackError,
  };
}

export function synthesizeCodexProcess(sessionId: string, text: string, usage: TokenUsage | null): ObservedProcess {
  const tokens = usage ?? { input: 1, output: Math.max(1, Math.ceil(text.length / 4)), cached: 0 };
  const stdout = [
    JSON.stringify({ type: 'thread.started', thread_id: sessionId }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }),
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: tokens.input, output_tokens: tokens.output, cached_input_tokens: tokens.cached },
    }),
  ].join('\n') + '\n';
  return { closed: true, drained: true, exitCode: 0, stdout, stderr: '' };
}
