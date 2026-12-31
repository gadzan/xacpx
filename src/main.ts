import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { buildChannelStatusSnapshot, expandChannelAccounts, resolveInstalledChannelTypes } from "./channels/channel-status.js";
import { saveChannelAccountCredentials } from "./channels/channel-credential-save.js";
import { setChannelLifecycle } from "./channels/channel-lifecycle-service.js";
import { createChannelVerifyRegistry, verifyChannelAccount } from "./channels/channel-verify.js";
import { listChannelCliProviders } from "./channels/cli/registry.js";
import type { ChannelRuntimeStatusFact } from "./channels/types.js";
import { ConfigStore } from "./config/config-store.js";
import { ensureConfigExists } from "./config/ensure-config.js";
import { loadConfig } from "./config/load-config.js";
import type { AppConfig, ChannelRuntimeConfig } from "./config/types.js";
import { turnIdleTimeoutSeconds } from "./config/types.js";
import { listKnownPlugins } from "./plugins/known-plugins.js";
import { RuntimeEngine } from "./bridge/engine/runtime-engine.js";
import { RuntimeTransport } from "./transport/runtime-transport.js";
import type { SessionTransport } from "./transport/types.js";
import { OrphanRegistry, type DaemonIdentity } from "./transport/orphan-registry.js";
import { sweepWindowsOrphans } from "./transport/windows-orphan-reaper.js";
import {
  bootXacpxKernel,
  type BootedXacpxKernel,
  type BootXacpxKernelOptions,
} from "./kernel/index.js";
import {
  PermissionInteractionBroker,
  getGlobalPermissionBroker,
  setGlobalPermissionBroker,
} from "./permissions/permission-interaction-broker.js";
import type { RuntimePermissionInteractionRequest } from "./permissions/permission-types.js";
import {
  ElicitationInteractionBroker,
  getGlobalElicitationBroker,
  setGlobalElicitationBroker,
  type RuntimeElicitationRequest,
} from "./interactions/elicitation-interaction-broker.js";
import { RemoteHostService } from "./remote-agent/remote-host-service.js";
import type { RemoteAgentHost, RemoteSessionTransport } from "./remote-agent/remote-agent-contract.js";
import { createAppLogger, type AppLogger } from "./logging/app-logger.js";
import { createNoopPerfTracer, createPerfTracer, type PerfTracer } from "./perf/perf-tracer.js";
import { RuntimeMediaStore } from "./channels/media-store.js";
import { bootstrapBuiltinChannels } from "./channels/bootstrap.js";
import type { MessageChannelRuntime, RpcGatewayPort } from "./channels/types.js";
import { coreEnv } from "./runtime/core-env.js";
import { coreHomeDir } from "./runtime/core-home.js";
import { resolveLocale } from "./i18n/resolve-locale.js";
import { setLocale } from "./i18n/index.js";

export interface RuntimePaths {
  configPath: string;
  /** Retained for daemon ownership metadata; the kernel no longer reads it. */
  statePath: string;
  perfLogPath?: string;
}

export interface RemoteExecutionState {
  transport?: RemoteSessionTransport;
  instanceId?: string;
}

export interface AppRuntime {
  configStore: ConfigStore;
  logger: AppLogger;
  perfTracer: PerfTracer;
  transport?: SessionTransport;
  kernel?: BootedXacpxKernel;
  remoteAgentHost?: RemoteAgentHost;
  teamRemoteHost?: import("@ganglion/xacpx-relay-protocol").TeamRemoteHost;
  teamRemoteEnabled?: boolean;
  daemonIdentity?: DaemonIdentity;
  orphanRegistry?: OrphanRegistry;
  reapStaleQueueOwners(): Promise<void>;
  reconcileOrphans?(): Promise<void>;
  dispose(): Promise<void>;
}

interface ChannelRegistryPort {
  ids?(): string[];
  setRpcGateway?(gateway: RpcGatewayPort): void;
  hasPermissionInteractionCapability?(): boolean;
  hasElicitationFormCapability?(): boolean;
  getByChatKey?(chatKey: string): MessageChannelRuntime | null;
  sampleStatusFacts?(accountsFor?: (channelId: string) => Array<string | null>): Map<string, ChannelRuntimeStatusFact>;
  /** IM-018: live runtimes for explicit verification on this instance. */
  allChannels?(): MessageChannelRuntime[];
  failedStartByChannel?(): ReadonlyMap<string, { code: string; at: number }>;
  loadFailedChannelTypes?(): ReadonlySet<string>;
}

export interface RuntimeDeps {
  createRuntimeTransport?: () => Promise<SessionTransport>;
  remoteExecutionState?: RemoteExecutionState;
  bootKernel?: (options: BootXacpxKernelOptions) => Promise<BootedXacpxKernel>;
  canReapQueueOwners?: () => boolean;
  defaultLoggingLevel?: AppConfig["logging"]["level"];
  loggerNow?: () => Date;
  channel?: ChannelRegistryPort;
  daemonIdentity?: DaemonIdentity;
  orphanRegistry?: OrphanRegistry;
}

function pairedRelayInstanceId(configPath: string): string | undefined {
  try {
    const credential = JSON.parse(
      readFileSync(join(dirname(configPath), "relay", "credential.json"), "utf8"),
    ) as { instanceId?: unknown };
    return typeof credential.instanceId === "string" ? credential.instanceId : undefined;
  } catch {
    return undefined;
  }
}

function runtimeDir(configPath: string): string {
  return join(dirname(configPath), "runtime");
}

export async function buildApp(
  paths: RuntimePaths,
  deps: RuntimeDeps = {},
): Promise<AppRuntime> {
  bootstrapBuiltinChannels();
  await ensureConfigExists(paths.configPath);
  const configStore = new ConfigStore(paths.configPath);
  const config = await loadConfig(paths.configPath, {
    defaultLoggingLevel: deps.defaultLoggingLevel,
  });
  setLocale(resolveLocale({ configLanguage: config.language }));

  const logger = createAppLogger({
    filePath: join(runtimeDir(paths.configPath), "app.log"),
    level: config.logging.level,
    maxSizeBytes: config.logging.maxSizeBytes,
    maxFiles: config.logging.maxFiles,
    retentionDays: config.logging.retentionDays,
    now: deps.loggerNow,
  });
  await logger.cleanup();
  const perfTracer: PerfTracer = config.logging.perf.enabled
    ? createPerfTracer({
        filePath: paths.perfLogPath ?? join(runtimeDir(paths.configPath), "perf.log"),
        maxSizeBytes: config.logging.perf.maxSizeBytes,
        maxFiles: config.logging.perf.maxFiles,
        retentionDays: config.logging.perf.retentionDays,
        appLogger: logger,
      })
    : createNoopPerfTracer();
  await perfTracer.cleanup();

  const remoteExecutionState = deps.remoteExecutionState ?? {};
  const channel = deps.channel;
  const permissionBroker = new PermissionInteractionBroker({
    getChannelByChatKey: (chatKey) => channel?.getByChatKey?.(chatKey) ?? null,
    logger,
  });
  setGlobalPermissionBroker(permissionBroker);
  const elicitationBroker = new ElicitationInteractionBroker({
    registry: permissionBroker.turnRegistry,
    getChannelByChatKey: (chatKey) => channel?.getByChatKey?.(chatKey) ?? null,
    logger,
  });
  setGlobalElicitationBroker(elicitationBroker);

  const remoteAgentDrivers: Record<string, string | undefined> = {};
  const remoteAgentOverrides: Record<string, string | string[]> = {};
  for (const [name, agent] of Object.entries(config.agents)) {
    remoteAgentDrivers[name] = agent.driver || undefined;
    if (agent.argv) remoteAgentOverrides[name] = [...agent.argv];
    else if (agent.command) remoteAgentOverrides[name] = agent.command;
  }
  const remoteAgentHost = config.remoteExecution?.enabled === true
    ? new RemoteHostService({
        stateDir: join(dirname(paths.configPath), "remote-agent"),
        allowedAgents: config.remoteExecution.allowedAgents,
        agentDrivers: remoteAgentDrivers,
        agentOverrides: remoteAgentOverrides,
        ...(config.transport.agentEnvAllow ? { agentProcessEnvAllow: config.transport.agentEnvAllow } : {}),
        ...(config.transport.agentEnvBlock ? { agentProcessEnvBlock: config.transport.agentEnvBlock } : {}),
      })
    : undefined;

  const engine = deps.createRuntimeTransport ? undefined : new RuntimeEngine({
    permissionMode: config.transport.permissionMode,
    nonInteractivePermissions: config.transport.nonInteractivePermissions,
    ...(typeof config.transport.sessionInitTimeoutMs === "number"
      ? { sessionInitTimeoutMs: config.transport.sessionInitTimeoutMs }
      : {}),
    turnIdleTimeoutSeconds: turnIdleTimeoutSeconds(config),
    ...(typeof config.transport.permissionPolicy === "string"
      ? { permissionPolicy: config.transport.permissionPolicy }
      : {}),
    ...(Array.isArray(config.transport.agentEnvAllow)
      ? { agentEnvAllow: config.transport.agentEnvAllow }
      : {}),
    ...(Array.isArray(config.transport.agentEnvBlock)
      ? { agentEnvBlock: config.transport.agentEnvBlock }
      : {}),
    ...(typeof config.transport.acpxMaxIncomingMessageBytes === "number"
      ? { acpxMaxIncomingMessageBytes: config.transport.acpxMaxIncomingMessageBytes }
      : {}),
    ...(typeof config.transport.acpxTerminalMaxOutputBytes === "number"
      ? { acpxTerminalMaxOutputBytes: config.transport.acpxTerminalMaxOutputBytes }
      : {}),
    permissionInteractionCapable: channel?.hasPermissionInteractionCapability?.() === true,
    elicitationInteractionCapable: channel?.hasElicitationFormCapability?.() === true,
    onPermissionRequest: async (payload) => {
      try {
        const result = await permissionBroker.requestPermission(
          payload as unknown as RuntimePermissionInteractionRequest,
        );
        return { outcome: result.outcome };
      } catch {
        return { outcome: "reject_once" };
      }
    },
    onElicitationRequest: async (payload, signal) => {
      try {
        const request: RuntimeElicitationRequest = {
          promptRequestId: payload.promptRequestId,
          elicitationRequestId: payload.elicitationRequestId,
          ...(payload.interactionId ? { interactionId: payload.interactionId } : {}),
          ...(payload.agentName ? { agentName: payload.agentName } : {}),
          request: payload.request,
        };
        return await elicitationBroker.resolveElicitation(request, signal);
      } catch {
        return { action: "cancel" };
      }
    },
  });

  // IM-018 follow-up: one finite-lifetime registry per daemon instance.
  // Verify and cancel share it, so an explicit cancel naming
  // (type, accountId, operationId) aborts exactly that live probe here.
  const verifyOps = createChannelVerifyRegistry();
  // IM-043: status reads and explicit verifies must observe credentials
  // saved in this same runtime (plugin.channel_status.save_credentials)
  // without a daemon restart. Prefer the on-disk config through the same
  // ConfigStore the save writes through; fall back to the startup snapshot
  // when the file is missing or unreadable. This only changes what the
  // read/verify paths see — no channel runtime is started or stopped.
  const liveChannelConfigs = async (): Promise<ChannelRuntimeConfig[]> => {
    try {
      return (await configStore.load()).channels ?? [];
    } catch {
      return config.channels ?? [];
    }
  };
  // One plugin home for the daemon: the kernel's market plugin and the channel
  // package evidence must look at the same directory (bootstrap's default is
  // <stateDir>/plugins).
  const channelPluginHome = join(dirname(paths.configPath), "plugins");
  // The host's registered/built-in channel types, sampled once per call and
  // shared by the channel-status snapshot and the market catalog so both agree
  // on what is installed (built-in web/relay channels live in the daemon, not
  // under pluginHome/node_modules).
  const registeredChannelTypes = (): Set<string> => new Set([
    ...(channel?.ids?.() ?? []),
    ...listChannelCliProviders().map((provider) => provider.type),
  ]);
  const bootKernel = deps.bootKernel
    ?? (channel && !deps.createRuntimeTransport ? bootXacpxKernel : undefined);
  if (!bootKernel) engine?.start();
  const kernel = bootKernel
    ? await bootKernel({
        instanceId: remoteExecutionState.instanceId ?? pairedRelayInstanceId(paths.configPath) ?? "local",
        stateDir: dirname(paths.configPath),
        config,
        configStore,
        ...(engine ? { runtime: { createEngine: () => engine } } : {}),
        channels: (channel?.ids?.() ?? []).map((id) => ({ id })),
        // The market catalog's channel rows report the same installed evidence
        // as plugin.channel_status.list: the shared plugin home plus the host's
        // registered channel types.
        marketPlugin: { pluginHome: channelPluginHome, registeredChannelTypes },
        // IM-008 B1: one live sample per call from this instance's own
        // registry/config — reading it never starts a channel or probes one.
        channelStatus: async () => {
          const channels = await liveChannelConfigs();
          return buildChannelStatusSnapshot({
          channels,
          registeredTypes: registeredChannelTypes(),
          // Package-directory evidence only — a config.plugins declaration
          // (present even when disabled or the files were removed) is not
          // proof of installation.
          installedTypes: await resolveInstalledChannelTypes({ pluginHome: channelPluginHome }),
          loadFailedTypes: channel?.loadFailedChannelTypes?.(),
          providers: new Map(listChannelCliProviders().map((provider) => [provider.type, provider])),
          runtimeFacts: channel?.sampleStatusFacts?.((channelId) => {
            const entry = channels.find((candidate) => candidate.type === channelId);
            return entry ? expandChannelAccounts(entry).map((account) => account.accountId) : [null];
          }),
          failedStarts: channel?.failedStartByChannel?.(),
          });
        },
        // IM-018 B2: explicit stored-credential verification against this
        // instance's live registry/config only. Probing starts nothing,
        // stops nothing, writes no config, and never accepts a credential
        // from the caller (the request carries type/accountId only).
        channelVerify: async (request, opts) => verifyChannelAccount({
          channels: await liveChannelConfigs(),
          runtimes: channel?.allChannels?.() ?? [],
          providers: new Map(listChannelCliProviders().map((provider) => [provider.type, provider])),
        }, request, { ...opts, ops: verifyOps }),
        channelCancelVerify: (request) => verifyOps.cancel({
          type: request.type,
          accountId: request.accountId ?? null,
          operationId: request.operationId,
        }),
        // IM-043: atomic sparse credential save through the same locked
        // ConfigStore. New channels/accounts land disabled; existing
        // enable flags are preserved; nothing is auto-started or verified.
        channelSaveCredentials: (request) => saveChannelAccountCredentials(configStore, request),
        // IM-051: atomic enable/disable switch through the same locked
        // ConfigStore (IM-039 lifecycle service). Config-only: no daemon
        // restart, no runtime start/stop, no credential deletion — and
        // list/verify see the new switch in this same runtime via
        // liveChannelConfigs() above.
        channelSetEnabled: (request) => setChannelLifecycle(configStore, request),
        // AUTO-013 R2: the real daemon supplies the Tier-2 probe capability
        // (built-in direct-HTTP probe), so `plugin.auto_review.probe` is
        // registered here — isolated kernel boots without the capability
        // keep the official RPC snapshot exact.
        autoReviewProbe: true,
        // PRED-004: same capability shape for `plugin.prompt_prediction.probe`.
        promptPredictionProbe: true,
        getRemoteTransport: () => remoteExecutionState.transport,
      })
    : undefined;
  if (kernel) channel?.setRpcGateway?.(kernel.rpcGateway);

  // CP-014 R2 P2-2: the kernel IS the Cordis ctx (XacpxKernel extends
  // CordisContext), so pass it directly for the plugins-domain check.
  const transport = await deps.createRuntimeTransport?.()
    ?? (engine ? new RuntimeTransport(engine, {
      ...(kernel ? { ctx: kernel } : {}),
      coreHome: dirname(paths.configPath),
    }) : undefined);
  if (!transport && !kernel) throw new Error("runtime transport is not configured");

  const reconcileOrphanProcesses = async (
    phase: "startup" | "periodic" | "shutdown",
  ): Promise<void> => {
    if (!deps.orphanRegistry || !deps.daemonIdentity) return;
    if (deps.canReapQueueOwners && !deps.canReapQueueOwners()) return;
    try {
      const outcome = await sweepWindowsOrphans(
        deps.orphanRegistry,
        deps.daemonIdentity.generationId,
        {
          phase,
          onWarning: (message) => {
            void logger.info("transport.orphan_reap.degraded", message, { phase }).catch(() => {});
          },
        },
      );
      await logger.info(
        "transport.orphan_reap.completed",
        "reconciled durable Windows orphan records",
        { phase, ...outcome },
      ).catch(() => {});
    } catch (error) {
      await logger.error("transport.orphan_reap.error", "orphan record reconciliation failed", {
        phase,
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => {});
    }
  };

  let disposal: Promise<void> | undefined;
  return {
    configStore,
    logger,
    perfTracer,
    ...(transport ? { transport } : {}),
    ...(kernel ? { kernel } : {}),
    ...(remoteAgentHost ? { remoteAgentHost } : {}),
    ...(kernel?.teamRemoteHost ? { teamRemoteHost: kernel.teamRemoteHost } : {}),
    teamRemoteEnabled: config.teamRemote?.enabled === true,
    ...(deps.daemonIdentity ? { daemonIdentity: deps.daemonIdentity } : {}),
    ...(deps.orphanRegistry ? { orphanRegistry: deps.orphanRegistry } : {}),
    reapStaleQueueOwners: () => reconcileOrphanProcesses("startup"),
    ...(deps.orphanRegistry && deps.daemonIdentity
      ? { reconcileOrphans: () => reconcileOrphanProcesses("periodic") }
      : {}),
    dispose: () => disposal ??= (async () => {
      permissionBroker.shutdown();
      elicitationBroker.shutdown();
      if (getGlobalElicitationBroker() === elicitationBroker) setGlobalElicitationBroker(null);
      if (getGlobalPermissionBroker() === permissionBroker) setGlobalPermissionBroker(null);
      await kernel?.stop();
      await transport?.dispose?.();
      await remoteAgentHost?.dispose();
      await reconcileOrphanProcesses("shutdown");
      await perfTracer.flush();
      await logger.flush();
    })(),
  };
}

/** The source entrypoint delegates to the same guarded runtime path as `xacpx run`. */
export async function main(): Promise<void> {
  const paths = resolveRuntimePaths();
  try {
    const runRuntime = (await import("./cli.js")).runDefaultRuntime;
    await runRuntime();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      [
        "Failed to start xacpx console.",
        `config: ${paths.configPath}`,
        `state: ${paths.statePath}`,
        message,
      ].join("\n"),
    );
  }
}

if (import.meta.main) {
  void main().catch((error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  });
}

export async function prepareChannelMedia(
  configPath: string,
  config: AppConfig,
): Promise<{
  mediaStore: RuntimeMediaStore;
  channelDeps: import("./channels/create-channel.js").CreateChannelDeps;
}> {
  const mediaStore = new RuntimeMediaStore({ rootDir: join(runtimeDir(configPath), "media") });
  await mediaStore.cleanupExpired().catch((error) => {
    console.error(
      "[xacpx] media cleanup failed:",
      error instanceof Error ? error.message : String(error),
    );
  });
  const allowedMediaRoots = Object.values(config.workspaces).map((workspace) => workspace.cwd);
  return { mediaStore, channelDeps: { mediaStore, allowedMediaRoots } };
}

export function resolveRuntimePaths(): RuntimePaths {
  const home = process.env.HOME ?? homedir();
  if (!home) throw new Error("Unable to resolve the current user home directory");
  const configPath = coreEnv("CONFIG") ?? join(coreHomeDir(home), "config.json");
  return {
    configPath,
    statePath: coreEnv("STATE") ?? join(coreHomeDir(home), "state.json"),
    perfLogPath: join(runtimeDir(configPath), "perf.log"),
  };
}
