import { dirname } from 'node:path';
import type { ConnectorCredentialStore, CredentialStore } from '@patrick/host';
import { startNativeWorkWorker } from '@patrick/integrations/autoloop/native-work-runtime';
import { PINNED_HUB_COMMIT, assertHubIdentity } from '@patrick/integrations/autoloop/client';
import { createGitHubClient } from '../../../packages/integrations/publisher/github.js';
import {
  createLiveFeishuNotificationPort,
  createLiveFeishuTestOutbound,
  createNativeTransport,
  probeFeishuApp,
} from '../../../packages/integrations/feishu/live-adapter.js';
import { createFeishuWsReceiver } from '../../../packages/integrations/feishu/ws-receiver.js';
import type { FeishuTestOutbound } from '../../../packages/integrations/feishu/outbound.js';
import { notifySessionEvent } from './auth.js';
import { createDirectoryWatcher } from './directory-watcher.js';
import type { LocalRuntimeContribution, LocalRuntimeResources, LocalRuntimeWorker } from './factory.js';
import { createLocalWorkStopSupervisor } from './local-work-stop.js';
import {
  createConversationResponder,
  createLocalConsultationBackend,
} from './local-consultation-backend.js';
import { probeLocalExecutionReadiness } from './local-execution.js';
import { resolveEffectiveConsultationMode, resolveEffectiveWorkBackend } from './local-setup.js';
import type { LocalHubHandle } from './local-hub-launcher.js';
import { createNotificationMaintenance } from './notification-maintenance.js';
import { createFeishuChat } from './feishu-chat.js';
import { createSourceCollectionWorker } from './source-collection.js';
import { createLocalWorkOrchestrator, type LocalWorkBackendConfig } from './work-orchestrator.js';
import { registerDeliverySettingsOperations, readActiveDeliveryTarget } from './settings/delivery.js';
import type { InspectionLiveCheck } from './settings/inspections.js';
import { createLocalConnectivityInspection } from './settings/network.js';

export type LocalFeishuWiring = {
  credentials: CredentialStore;
  /** Base URL of the workbench shown in notification cards. */
  workbenchBaseUrl?: string;
};

export type LocalRuntimeConfig = {
  accountId: string;
  domain: string;
  hub: LocalHubHandle | null;
  env: NodeJS.ProcessEnv;
  artifactsRoot: string;
  nativeLedgerRoot: string;
  connectorCredentials: ConnectorCredentialStore;
  /** AI backend for work. Defaults to environment detection. */
  backend?: LocalWorkBackendConfig;
  /** GitHub transport for delivery settings and reachability checks (defaults to global fetch). */
  githubFetch?: typeof fetch;
  inspectConnectivity: boolean;
  feishu?: LocalFeishuWiring | null;
  /** Poll overrides so tests and fast local setups need not wait for the default cadence. */
  sourcePollMs?: number;
  workPollMs?: number;
  responderPollMs?: number;
  onError?: (error: unknown) => void;
};

function secretText(bytes: Uint8Array | null | undefined): string | undefined {
  if (!bytes) return undefined;
  const text = Buffer.from(bytes).toString('utf8').trim();
  return text || undefined;
}

/** Builds the factory callback that wires the whole local personal-desk runtime.
 *
 * It is only passed when the profile trusts the loopback owner, so the hardened composition never
 * sees any of these workers.
 */
export function createLocalRuntime(config: LocalRuntimeConfig): (resources: LocalRuntimeResources) => LocalRuntimeContribution {
  const { accountId, domain, hub, env, connectorCredentials } = config;
  const reportError = (error: unknown) => {
    try { config.onError?.(error); } catch { /* A reporter cannot escape a worker. */ }
  };

  return (resources) => {
    const { db, now, blobs, answerHub, registry, credentials, workspace, signal } = resources;
    const scope = { accountId, domains: [domain] as const };
    const workers: LocalRuntimeWorker[] = [];
    const liveChecks: InspectionLiveCheck[] = [];
    const contribution: { -readonly [K in keyof LocalRuntimeContribution]: LocalRuntimeContribution[K] } = {
      workers,
      liveChecks,
    };
    if (config.inspectConnectivity) liveChecks.push(createLocalConnectivityInspection(db));

    workers.push(createSourceCollectionWorker({
      db, registry, now, signal, pollMs: config.sourcePollMs, onError: reportError,
    }));
    workers.push(createDirectoryWatcher({
      db, registry, signal, resyncMs: config.sourcePollMs, onError: reportError,
      onCollected: () => notifySessionEvent({ type: 'projection.updated', account_id: accountId, domain }),
    }));

    const backendEnv = { ...env, PATRICK_DATA_DIR: dirname(config.artifactsRoot) };
    const dynamicWorkBackend = () => resolveEffectiveWorkBackend(db, connectorCredentials, backendEnv, config.backend);
    const dynamicConsultationMode = () => resolveEffectiveConsultationMode(db, connectorCredentials, backendEnv, config.backend);
    if (hub) {
      const orchestrator = createLocalWorkOrchestrator({
        db, now,
        hub: hub.nativeWorkClient,
        answerHub,
        blobs,
        workspace,
        scope,
        artifactsRoot: config.artifactsRoot,
        ledgerRoot: config.nativeLedgerRoot,
        backend: config.backend ?? { kind: 'auto', env },
        resolveDynamicBackend: dynamicWorkBackend,
        onStateChanged: ({ dataDomain }) => {
          notifySessionEvent({ type: 'projection.updated', account_id: accountId, domain: dataDomain });
        },
        signal,
        intervalMs: config.workPollMs,
        onError: reportError,
      });
      const worker = startNativeWorkWorker(db, now, orchestrator);
      workers.push({
        start: () => worker.start(),
        stop() { worker.stop(); void orchestrator.close(); },
        join: () => worker.join(),
        get errors() { return worker.errors; },
        get active() { return worker.active; },
      });
      contribution.workStopSupervisor = createLocalWorkStopSupervisor({ db, now, orchestrator, signal });
      liveChecks.push({
        target: 'hub',
        async run(checkSignal) {
          if (hub.mode === 'embedded') {
            const probe = await hub.client.health();
            return `embedded single-db engine healthy (${probe.commit.slice(0, 12)})`;
          }
          await assertHubIdentity(hub.baseUrl, PINNED_HUB_COMMIT, checkSignal);
          return `pinned hub ${PINNED_HUB_COMMIT.slice(0, 12)} reachable (${hub.mode})`;
        },
      });
    }

    contribution.consultationBackend = createLocalConsultationBackend({
      db, now, blobs, workspace, scope: { accountId, dataDomain: domain }, backend: dynamicConsultationMode,
    });
    workers.push(createConversationResponder({
      db, now, blobs, workspace, scope, backend: dynamicConsultationMode, signal, intervalMs: config.responderPollMs, onError: reportError,
      onReply: ({ dataDomain }) => {
        notifySessionEvent({ type: 'projection.updated', account_id: accountId, domain: dataDomain });
      },
    }));

    const githubFetch = config.githubFetch ?? globalThis.fetch;
    contribution.settingsHandlers = registerDeliverySettingsOperations({
      db, credentials, now,
      deliveryCredentials: connectorCredentials,
      resolveToken: (ref) => secretText(connectorCredentials.resolveWithFallback(ref, 'GITHUB_TOKEN')),
      fetch: githubFetch,
    });
    liveChecks.push({
      target: 'delivery:github',
      async run(checkSignal) {
        const target = readActiveDeliveryTarget(db, accountId, domain, 'github');
        if (!target) return 'no enabled delivery repository';
        const token = secretText(target.credential_ref
          ? connectorCredentials.resolveWithFallback(target.credential_ref, 'GITHUB_TOKEN')
          : null);
        if (!token) return `github:${target.repo_owner}/${target.repo_name} has no usable credential`;
        const client = createGitHubClient({
          fetch: (input, init) => githubFetch(input, { ...init, signal: checkSignal }),
          authorization: () => token,
        });
        const repoId = await client.resolveRepoId(target.repo_owner, target.repo_name);
        return repoId === target.repo_id
          ? `github:${target.repo_owner}/${target.repo_name} reachable (repo ${repoId})`
          : `github:${target.repo_owner}/${target.repo_name} repository id changed`;
      },
    });

    contribution.executorProbes = (_scope, signal) =>
      probeLocalExecutionReadiness(dynamicWorkBackend(), backendEnv, signal);

    if (config.feishu) {
      const feishuCredentials = config.feishu.credentials;
      const transport = createNativeTransport({ localProxyDns: true });
      contribution.feishuProbe = async ({ appId, appSecret }) => {
        return probeFeishuApp({ appId, appSecret, transport, allowPairingTenant: true });
      };
      const outbound: FeishuTestOutbound = createLiveFeishuTestOutbound({ db, credentials: feishuCredentials, transport });
      contribution.feishuTestOutbound = outbound;
      if (hub) {
        const credentialUsable = (reference: string) => feishuCredentials.resolve(reference) !== null;
        const chat = createFeishuChat(db, accountId, domain, now, credentialUsable, () => !!dynamicConsultationMode());
        workers.push(createNotificationMaintenance(db, now, {
          dispatchReply: chat.dispatch,
          hub: hub.notificationClient,
          transport: createLiveFeishuNotificationPort({
            db, credentials: feishuCredentials, transport, workbenchBaseUrl: config.feishu.workbenchBaseUrl,
          }),
          credentialUsable,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          scopes: [{ accountId, dataDomain: domain }],
          signal,
          onError: reportError,
        }));
        const receiver = createFeishuReceiverWorker({
          onText: chat.receive,
          db, credentials: feishuCredentials, hub: answerHub, domain, accountId, now, signal, onError: reportError,
        });
        contribution.feishuReceiver = receiver;
        workers.push(receiver);
      }
    }

    return contribution;
  };
}

/** Starts the Feishu long connection when a bound connection exists, and retries while none does. */
export function createFeishuReceiverWorker(options: Parameters<typeof createFeishuWsReceiver>[0] & { retryMs?: number }) {
  const receiver = createFeishuWsReceiver(options);
  const retryMs = options.retryMs ?? 30_000;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running: Promise<void> | undefined;
  let requested = false;
  let unavailable = false;
  function attempt() {
    if (stopped) return;
    if (running) {
      requested = true;
      return;
    }
    clearTimeout(timer);
    unavailable = false;
    running = receiver.start().then((result) => {
      unavailable = !result.started;
    }, () => {
      unavailable = true;
    }).finally(() => {
      running = undefined;
      if (!stopped) {
        timer = setTimeout(attempt, requested ? 0 : retryMs);
        requested = false;
        timer.unref();
      }
    });
  }
  return {
    start: attempt,
    wake: attempt,
    state() {
      const socket = receiver.socketState();
      if (stopped || unavailable || socket === 'failed' || socket === 'closed') return 'unavailable' as const;
      if (socket === 'connected' || socket === 'running') return 'connected' as const;
      if (socket === 'reconnecting') return 'retrying' as const;
      return 'connecting' as const;
    },
    stop() { stopped = true; clearTimeout(timer); receiver.stop(); },
    async join() { await running; await receiver.join(); },
    get errors() { return receiver.errors; },
    get active() { return receiver.active; },
  };
}
