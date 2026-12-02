import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { coreHomeDir } from "./runtime/core-home";
import { coreEnv } from "./runtime/core-env";
import { resolveBotsHome } from "./bots/bots-home";

import { CommandRouter } from "./commands/command-router";
import type { ConfigMutationMutex } from "./commands/router-types";
import { ConfigStore } from "./config/config-store";
import { ensureConfigExists } from "./config/ensure-config";
import { loadConfig } from "./config/load-config";
import { resolveAcpxCommandMetadata } from "./config/resolve-acpx-command";
import { ConsoleAgent } from "./console-agent";
import { isRestartRequiredTransportChange } from "./config/transport-topology";
import type { AppConfig, ConversationRouterConfigPatch, LoggingLevel } from "./config/types";
import {
  terminalEnabled,
  terminalIdleTimeoutSeconds,
  terminalShell,
  filesWriteEnabled,
  turnIdleTimeoutSeconds,
} from "./config/types";
import { createAppLogger, type AppLogger } from "./logging/app-logger";
import {
  resolveDaemonOrchestrationSocketPath,
  resolveRuntimeDirFromConfigPath,
} from "./daemon/daemon-files";
import type {
  OrchestrationTaskRecord,
  WorkerBindingRecord,
} from "./orchestration/orchestration-types";
import {
  createOrchestrationEndpoint,
  resolveOrchestrationEndpoint,
} from "./orchestration/orchestration-ipc";
import { AsyncMutex } from "./orchestration/async-mutex";
import { OrchestrationServer } from "./orchestration/orchestration-server";
import { OrchestrationService } from "./orchestration/orchestration-service";
import { PeerService } from "./peer/peer-service";
import { PeerStore } from "./peer/peer-store";
import { MessagingNodeIdentityStore } from "./orchestration/messaging-node-identity-store";
import { AgentEndpointRegistry } from "./orchestration/agent-endpoint-registry";
import { AgentMessageRouter } from "./orchestration/agent-message-router";
import { BotOrchestrationService } from "./orchestration/bot-orchestration-service";
import {
  RelayAgentMessageRoute,
  type RelayRouteClient,
} from "./orchestration/relay-agent-message-route";
import { LocalAgentMessageDeliveryAdapter } from "./orchestration/local-agent-message-delivery";
import { buildCoordinatorPrompt } from "./orchestration/build-coordinator-prompt";
import { sameCoordinatorSession } from "./orchestration/coordinator-identity";
import {
  buildWorkerAnswerPrompt,
  buildWorkerTaskPrompt,
} from "./orchestration/worker-prompts";
import {
  persistWorkerBindingIdentity,
  persistWorkerBindingLaunch,
  releaseWorkerOwnerSessions,
  resolveWorkerAgentLaunch,
  shouldGuardWorkerAcpOutput,
} from "./orchestration/worker-launch";
import { SessionForkStore } from "./sessions/session-fork-store";
import { ScheduledTaskScheduler } from "./scheduled/scheduled-scheduler";
import { ScheduledTaskService } from "./scheduled/scheduled-service";
import { buildScheduledDispatchTask } from "./scheduled/scheduled-dispatch";
import { createScheduledTaskFromRoute } from "./scheduled/scheduled-route-create";
import {
  cancelScheduledTaskFromRoute,
  listScheduledTasksFromRoute,
} from "./scheduled/scheduled-route-manage";
import {
  SessionService,
  type SessionLockedTransaction,
} from "./sessions/session-service";
import { CoreSessionResourceCatalog } from "./sessions/session-resource-catalog";
import type { SessionResourceCatalog } from "./sessions/session-resource-catalog";
import {
  createActiveTurnRegistry,
  type ActiveTurnRegistry,
} from "./sessions/active-turn-registry";
import { DebouncedStateStore } from "./state/debounced-state-store";
import { StateStore } from "./state/state-store";
import type { AppState } from "./state/types";
import { isHiddenProductSessionOwner } from "./state/types";
import { toDisplaySessionAlias, toInternalSessionAlias, listKnownChannelIds } from "./channels/channel-scope";
import { createStateCapabilityCache } from "./agents/capability-cache";
import { spawnAcpxBridgeClient } from "./transport/acpx-bridge/acpx-bridge-client";
import { AcpxBridgeTransport } from "./transport/acpx-bridge/acpx-bridge-transport";
import { AcpxCliTransport } from "./transport/acpx-cli/acpx-cli-transport";
import { createBackgroundFollowupTransport } from "./transport/background-followup-transport";
import type { ResolvedSession, SessionTransport } from "./transport/types";
import { reapQueueOwners } from "./transport/queue-owner-reaper";
import { collectReapTargets } from "./transport/collect-reap-targets";
import type {
  MessageChannelRuntime,
  CoordinatorMessageInput,
} from "./channels/types.js";
import {
  PermissionInteractionBroker,
  getGlobalPermissionBroker,
  setGlobalPermissionBroker,
} from "./permissions/permission-interaction-broker.js";
import type { RuntimePermissionInteractionRequest } from "./permissions/permission-types.js";
import {
  ElicitationInteractionBroker,
  type RuntimeElicitationRequest,
  setGlobalElicitationBroker,
  getGlobalElicitationBroker,
} from "./interactions/elicitation-interaction-broker.js";
import { RuntimeMediaStore } from "./channels/media-store.js";
import { isQuotaDeferredError } from "./weixin/messaging/quota-errors";
import { normalizeWeixinUserIdFromChatKey } from "./weixin/messaging/inbound.js";
import { setWeixinLog } from "./weixin/util/weixin-log";
import { ProgressLineBuffer } from "./orchestration/progress-line-parser";
import {
  renderTaskHeartbeat,
  renderTaskProgress,
} from "./formatting/render-text";
import { QuotaManager } from "./weixin/messaging/quota-manager";
import { createControlEventBus } from "./control/control-event-bus";
import { ControlService, conversationKernel } from "./control/control-service";
import {
  createConversationRuntime,
  createProductionOwnedSessionRelease,
  resolveConversationStorePath,
  type ConversationRuntime,
} from "./conversations/conversation-composition";
import { resolveProductionRouter, type JevRouterHandoff } from "./conversations/production-router";
import { resolveDefaultRouterEntry } from "./conversations/default-router";
import { JevSettingsStore, resolveJevSettingsPath, type JevSettingsFile } from "./conversations/jev-settings-store";
import { askJevChoice, DEFAULT_JEV_ENDPOINT, DEFAULT_JEV_MODEL, maskProxyUrl } from "./conversations/jev-client";
import { ConversationError } from "./conversations/conversation-error";
import { SessionWarmthTracker } from "./control/session-warmth-tracker";
import { createTerminalService } from "./control/terminal-service";
import { UploadStore } from "./control/upload-store.js";
import { WorkspaceRemovalRefusedError } from "./config/workspace-removal";
import { sameWorkspacePath } from "./commands/workspace-path";
import { listAgentCatalog } from "./config/agent-catalog";
import { resolveConfiguredAgentLaunch } from "./config/resolve-agent-command";
import { createAcpxAgentRegistryLoader } from "./transport/agent-registry";
import { startConfigWatcher } from "./config/config-watcher";
import type {
  DaemonIdentity,
  OrphanRegistry,
} from "./transport/orphan-registry";
import { sweepWindowsOrphans } from "./transport/windows-orphan-reaper";
import { replaceRuntimeState } from "./state/replace-runtime-state";
import { LaunchIntentCoordinator } from "./transport/launch-intent-coordinator";
import { withAdapterOperationLock } from "./adapters/adapter-locks";
import { validateAndReResolveAdapterCommand } from "./adapters/adapter-preinstall";
import { classifyPreinstalledAdapterCommandShape } from "./adapters/adapter-catalog";
import {
  probeWindowsProcessIdentity,
  snapshotWindowsProcessesByToken,
} from "./process/windows-process-tree";
import { createQueueOwnerAdapterContext } from "./transport/queue-owner-adapter-context";
import {
  computeAgentOverlayEntries,
  ensureAgentOverlays,
  type EnsureAgentOverlaysResult,
} from "./transport/acpx-agent-overlay";
import {
  assertEligibleForRuntimePermissionChange,
} from "./bridge/engine/runtime/runtime-permission-policy";

export interface ApplyRuntimePermissionConfigOptions {
  config: AppConfig;
  nextConfig: AppConfig;
  sessions: SessionService;
  transport: SessionTransport;
  provisionOverlays: (target: AppConfig) => Promise<void>;
  logger: AppLogger;
  /** Authoritative interaction capability (broker + channel dispatch wired). */
  permissionInteractionCapable?: boolean;
}

export async function applyRuntimePermissionConfig(
  options: ApplyRuntimePermissionConfigOptions,
): Promise<AppConfig> {
  const { config, nextConfig, sessions, transport, provisionOverlays, logger, permissionInteractionCapable } =
    options;
  try {
    // Transport topology is restart-required: the live transport object is
    // constructed once in buildApp(). A different type/command on disk is a
    // pending restart, never a hot apply. replaceRuntimeConfig() below holds
    // the live type/command while every other field hot-applies, so the
    // persisted affinity selector (which sees the held live config) cannot
    // disagree with the transport that actually executes sessions.
    // 1. Fail-closed Runtime eligibility gate. Shared with the `/config set`
    // + `/pm` handlers (assertEligibleForRuntimePermissionChange) so the two
    // paths cannot drift on interaction availability or the error contract.
    // The helper also parses/validates the policy (malformed → throw).
    assertEligibleForRuntimePermissionChange(
      sessions.hasPersistedRuntimeBindings(),
      {
        permissionPolicy: nextConfig.transport.permissionPolicy,
        nonInteractivePermissions: nextConfig.transport.nonInteractivePermissions,
      },
      { interactionAvailable: permissionInteractionCapable ?? false },
    );

    // 3. Diff permission tuple (mode / nonInteractive / policy)
    const currentMode = config.transport.permissionMode;
    const currentNonInteractive = config.transport.nonInteractivePermissions;
    const currentPolicy = config.transport.permissionPolicy;

    const nextMode = nextConfig.transport.permissionMode;
    const nextNonInteractive = nextConfig.transport.nonInteractivePermissions;
    const nextPolicy = nextConfig.transport.permissionPolicy;
    const permissionChanged =
      currentMode !== nextMode ||
      currentNonInteractive !== nextNonInteractive ||
      currentPolicy !== nextPolicy;

    // 4. Provision overlays BEFORE committing the new permission to the live
    // transport. provisionOverlays() can throw (malformed acpx config, alias
    // argv conflict, lock/verification failure): committing the policy first
    // would leave the executor running approve-all while the live config
    // still says deny-all and the reload reports FAILED (partial commit).
    // Overlay provisioning is additive — a leftover correct alias is safe,
    // a widened live policy with a stale config is not.
    await provisionOverlays(nextConfig);

    // 5. Only then commit the permission tuple to the live transport, then
    // publish. replaceRuntimeConfig() holds a pending restart topology while
    // every other field hot-applies; surface the hold so it stays visible.
    if (permissionChanged && transport.updatePermissionPolicy) {
      await transport.updatePermissionPolicy({
        permissionMode: nextMode,
        nonInteractivePermissions: nextNonInteractive,
        ...(typeof nextPolicy === "string"
          ? { permissionPolicy: nextPolicy }
          : {}),
      });
    }
    setLocale(resolveLocale({ configLanguage: nextConfig.language }));
    const topologyHeld = replaceRuntimeConfig(config, nextConfig);
    if (topologyHeld) {
      void logger.warn(
        "config.topology_pending_restart",
        "transport topology change on disk is pending a daemon restart; live transport keeps running",
        { liveType: config.transport.type, diskType: nextConfig.transport.type },
      );
    }
    return config;
  } catch (error) {
    void logger.error(
      "config.reload_failed",
      "failed to reload config after file change",
      {
        error: error instanceof Error ? error.message : String(error),
      },
    );
    throw error;
  }
}

async function defaultProvisionAgentOverlays(
  config: AppConfig,
  logger: AppLogger,
): Promise<EnsureAgentOverlaysResult> {
  const entries = computeAgentOverlayEntries(config);
  const result = await ensureAgentOverlays(entries);
  for (const [alias, outcome] of Object.entries(result.outcomes)) {
    await logger.info("acpx.overlay", `acpx agent overlay ${outcome}`, {
      alias,
    });
  }
  return result;
}

export interface RuntimePaths {
  configPath: string;
  statePath: string;
  perfLogPath?: string;
  orchestrationSocketPath?: string;
}

export interface AppRuntime {
  agent: ConsoleAgent;
  router: CommandRouter;
  sessions: SessionService;
  sessionResources: SessionResourceCatalog;
  activeTurns: ActiveTurnRegistry;
  stateStore: StateStore;
  configStore: ConfigStore;
  logger: AppLogger;
  perfTracer: PerfTracer;
  quota: QuotaManager;
  transport: SessionTransport;
  daemonIdentity?: DaemonIdentity;
  orphanRegistry?: OrphanRegistry;
  launchIntentCoordinator?: LaunchIntentCoordinator;
  orchestration: {
    service: OrchestrationService;
    server: OrchestrationServer;
    endpoint: ReturnType<typeof resolveOrchestrationEndpoint>;
  };
  /** The production Agent Messaging router (local + relay routes), wired into
   *  both the orchestration server and the control service. Exposed so tests
   *  can drive the exact production object over a real multi-daemon topology. */
  agentMessaging: AgentMessageRouter;
  scheduled: {
    service: ScheduledTaskService;
    scheduler: ScheduledTaskScheduler;
  };
  control: ControlService;
  /** Production Conversation/Bot runtime. Bound before Control/Relay accept work. */
  conversations: ConversationRuntime;
  /**
   * Terminate warm acpx queue owners orphaned by a previous daemon that exited
   * without a clean shutdown (Windows verified stop, crashes,
   * machine reboot). Run once at startup before serving: this daemon has not launched
   * any owners yet, so every owner recorded for a known session is stale. Best-effort.
   */
  reapStaleQueueOwners: () => Promise<void>;
  reconcileOrphans?: () => Promise<void>;
  dispose: () => Promise<void>;
  reloadRuntimeConfig?: () => Promise<AppConfig>;
  applyRuntimePermissionConfig?: (nextConfig: AppConfig) => Promise<AppConfig>;
  /**
   * Daemon-wide config disk + permission executor serialization domain.
   * Exposed so tests can build handler contexts sharing the production
   * instance (handler transaction vs watcher reload interleavings).
   */
  configMutationMutex: ConfigMutationMutex;
}

interface RuntimeDeps {
  createCliTransport?: (command: string) => SessionTransport;
  createBridgeTransport?: () => Promise<SessionTransport>;
  defaultLoggingLevel?: LoggingLevel;
  loggerNow?: () => Date;
  channel?: Pick<
    MessageChannelRuntime,
    | "notifyTaskCompletion"
    | "notifyTaskProgress"
    | "sendCoordinatorMessage"
    | "sendScheduledMessage"
    | "sendAgentMessageRoute"
    | "sendAgentMessageCompletion"
    | "syncAgentEndpoints"
  > & {
    configureOrchestration?: MessageChannelRuntime["configureOrchestration"];
    supportsScheduledMessages?: (chatKey: string) => boolean;
    nativeSessionListFormat?: (chatKey: string) => "cards" | "table";
    getByChatKey?: (chatKey: string) => MessageChannelRuntime | null;
    hasPermissionInteractionCapability?: () => boolean;
    hasElicitationFormCapability?: () => boolean;
  };
  sendOrchestrationNotice?: (task: OrchestrationTaskRecord) => Promise<void>;
  sendCoordinatorMessage?: (input: CoordinatorMessageInput) => Promise<void>;
  /**
   * state.json write debounce window in ms. Coalesces bursts of mutations
   * into one disk write. Defaults to 50ms; tests pass 0 for deterministic
   * sync semantics.
   */
  stateSaveDebounceMs?: number;
  daemonIdentity?: DaemonIdentity;
  orphanRegistry?: OrphanRegistry;
  canReapQueueOwners?: () => boolean;
  /**
   * Provision xacpx-managed acpx agent overlays before transport creation.
   * Injectable for tests; defaults to provisioning from the loaded config.
   */
  provisionAgentOverlays?: (
    config: AppConfig,
    logger: AppLogger,
  ) => Promise<EnsureAgentOverlaysResult>;
}

function startProgressHeartbeat(
  orchestration: OrchestrationService,
  config: AppConfig,
  logger: AppLogger,
  channel: RuntimeDeps["channel"] | null,
): NodeJS.Timeout | undefined {
  const thresholdSeconds = config.orchestration.progressHeartbeatSeconds;
  if (thresholdSeconds <= 0) {
    return undefined;
  }

  let ticking = false;
  return setInterval(async () => {
    // Skip this tick if the previous one is still running (e.g. a slow channel
    // delivery) so heartbeat ticks cannot overlap and stack up.
    if (ticking) return;
    ticking = true;
    try {
      const tasks = await orchestration.listHeartbeatTasks(thresholdSeconds);
      for (const task of tasks) {
        try {
          const elapsedSeconds =
            (Date.now() -
              new Date(task.lastProgressAt ?? task.createdAt).getTime()) /
            1000;
          if (task.chatKey && task.replyContextToken && channel) {
            await channel.notifyTaskProgress(
              task,
              renderTaskHeartbeat(task, elapsedSeconds),
            );
          }
          await orchestration.recordTaskProgress(task.taskId);
        } catch (error) {
          await logger.error(
            "orchestration.heartbeat.send_failed",
            "failed to send heartbeat",
            {
              taskId: task.taskId,
              message: error instanceof Error ? error.message : String(error),
            },
          );
        }
      }
    } catch (error) {
      await logger.error(
        "orchestration.heartbeat.check_failed",
        "heartbeat check failed",
        {
          message: error instanceof Error ? error.message : String(error),
        },
      );
    } finally {
      ticking = false;
    }
  }, 60_000);
}

import {
  createPerfTracer,
  createNoopPerfTracer,
  type PerfTracer,
} from "./perf/perf-tracer";
import { bootstrapBuiltinChannels } from "./channels/bootstrap.js";
import { setLocale, resolveLocale, getLocale } from "./i18n";

export async function buildApp(
  paths: RuntimePaths,
  deps: RuntimeDeps = {},
): Promise<AppRuntime> {
  bootstrapBuiltinChannels();
  await ensureConfigExists(paths.configPath);
  const configStore = new ConfigStore(paths.configPath);
  // Jev secrets live beside the config, never inside it: config.json is logged
  // in doctor output and copied into bug reports, the key must not be.
  const jevSettings = new JevSettingsStore(resolveJevSettingsPath(paths.configPath));
  const config = await loadConfig(paths.configPath, {
    defaultLoggingLevel: deps.defaultLoggingLevel,
  });
  setLocale(resolveLocale({ configLanguage: config.language }));
  // Hot-reload path: any new/changed agent (argv, adapter pin, registry) may need
  // a fresh overlay alias. Provision BEFORE swapping the in-memory config so a
  // conflicting/failed overlay never leaves memory and disk disagreeing.
  const logger = createAppLogger({
    filePath: resolveAppLogPath(paths.configPath),
    level: config.logging.level,
    maxSizeBytes: config.logging.maxSizeBytes,
    maxFiles: config.logging.maxFiles,
    retentionDays: config.logging.retentionDays,
    now: deps.loggerNow,
  });
  // Route the weixin subsystem's logs through the DI'd app logger (no more
  // world-readable /tmp/openclaw). Must run before any weixin activity starts.
  setWeixinLog(logger);
  await logger.cleanup();
  // Hot-reload path: any new/changed agent (argv, adapter pin, registry) may need
  // a fresh overlay alias. Provision BEFORE swapping the in-memory config so a
  // conflicting/failed overlay never leaves memory and disk disagreeing.
  const provisionOverlays = async (target: AppConfig): Promise<void> => {
    await (deps.provisionAgentOverlays ?? defaultProvisionAgentOverlays)(
      target,
      logger,
    );
  };
  const perfLogPath = paths.perfLogPath ?? resolvePerfLogPath(paths.configPath);
  const perfTracer: PerfTracer = config.logging.perf.enabled
    ? createPerfTracer({
        filePath: perfLogPath,
        maxSizeBytes: config.logging.perf.maxSizeBytes,
        maxFiles: config.logging.perf.maxFiles,
        retentionDays: config.logging.perf.retentionDays,
        appLogger: logger,
      })
    : createNoopPerfTracer();
  await perfTracer.cleanup();
  // Provision xacpx-managed acpx agent overlays (`~/.acpx/config.json` agents
  // entries) before any transport exists, so every acpx launch resolves its
  // positional alias to the exact structured argv.
  await (deps.provisionAgentOverlays ?? defaultProvisionAgentOverlays)(
    config,
    logger,
  );
  const acpxCommandMetadata = resolveAcpxCommandMetadata({
    configuredCommand: config.transport.command,
  });
  const acpxCommand = acpxCommandMetadata.command;
  const stateStore = new StateStore(paths.statePath);
  const state = await stateStore.load();
  const stateLoadReport = stateStore.lastLoadReport;
  if (stateLoadReport) {
    // Loud by design: a quarantined record means data was dropped to keep the
    // daemon bootable; operators must be able to find what was lost and where.
    for (const record of stateLoadReport.dropped) {
      await logger.error(
        "state.record_quarantined",
        "dropped malformed state.json record",
        {
          statePath: paths.statePath,
          section: record.section,
          key: record.key,
          reason: record.reason,
        },
      );
    }
    if (stateLoadReport.corruptPath) {
      await logger.error(
        "state.file_corrupt",
        "state.json was unreadable; renamed aside and starting empty",
        {
          statePath: paths.statePath,
          corruptPath: stateLoadReport.corruptPath,
        },
      );
    }
    if (stateLoadReport.quarantinePath) {
      await logger.error(
        "state.file_quarantined",
        "original state.json backed up before dropping records",
        {
          statePath: paths.statePath,
          quarantinePath: stateLoadReport.quarantinePath,
        },
      );
    }
    if (stateLoadReport.backupError) {
      await logger.error(
        "state.quarantine_backup_failed",
        "failed to back up the original state.json",
        {
          statePath: paths.statePath,
          message: stateLoadReport.backupError,
        },
      );
    }
    for (const record of stateLoadReport.migrated ?? []) {
      const endpointIdentity =
        record.section === "orchestration.workerBindings" ||
        record.section === "orchestration.externalCoordinators";
      const transportEngineMigrated = record.reason.includes("transport_engine");
      await logger.info(
        endpointIdentity
          ? "state.agent_endpoint_id_migrated"
          : transportEngineMigrated
            ? "state.session_transport_engine_migrated"
            : "state.session_id_migrated",
        endpointIdentity
          ? "assigned a stable Agent Messaging endpoint id to a legacy orchestration record"
          : transportEngineMigrated
            ? "assigned transport_engine=cli to a legacy session record missing transport_engine"
            : "assigned a new logical_session_id to a legacy session record",
        {
          statePath: paths.statePath,
          section: record.section,
          key: record.key,
          reason: record.reason,
        },
      );
    }
  }
  // Lock order is C (configMutationMutex) outer, S (stateMutex) inner.
  // Workspace deletion must hold both across the usage check and removal.
  // Session and worker binding paths take only S; never acquire C while holding S.
  // Reversing the order can deadlock a deletion waiting for S.
  const stateMutex = new AsyncMutex();
  /**
   * Daemon-wide config disk + permission executor serialization domain (see
   * ConfigMutationMutex in commands/router-types). Held across every
   * write → permission-transaction → publish/rollback sequence (/config, /pm)
   * and across every load → permission-transaction → publish sequence
   * (watcher + orchestration reloads), so a stale reload snapshot can never
   * commit a value the owning handler already rolled back.
   */
  const configMutationMutex = new AsyncMutex();
  const debouncedStateStore = new DebouncedStateStore({
    delegate: stateStore,
    intervalMs: deps.stateSaveDebounceMs ?? 50,
    onError: (error) => {
      void logger.error(
        "state.debounced_save.failed",
        "debounced state.json write failed",
        {
          message: error instanceof Error ? error.message : String(error),
        },
      );
    },
  });
  // Fork provenance + the one-time handoff live outside state.json: a 12k
  // prompt block must never ride every whole-file state save. An unavailable
  // store only disables forking; it must not brick the daemon.
  let sessionForks: SessionForkStore | undefined;
  try {
    sessionForks = await SessionForkStore.open(
      join(resolveRuntimeDirFromConfigPath(paths.configPath), "session-forks.sqlite"),
    );
  } catch (error) {
    await logger.warn(
      "session.forks.store_unavailable",
      "ordinary-session fork store could not be opened; forking stays disabled",
      { message: error instanceof Error ? error.message : String(error) },
    );
  }
  const runtimeRoot = dirname(paths.configPath);
  // Adapter model lists survive a daemon restart through the regenerable
  // capability_lists state section. Persistence rides the same debounced
  // writer every other mutation uses, serialized by the shared state mutex.
  const capabilityCache = createStateCapabilityCache(
    state,
    (critical) => stateMutex.run(critical),
    (next) => debouncedStateStore.saveNow(next),
  );
  const messagingNodeIdentity = await new MessagingNodeIdentityStore(
    join(runtimeRoot, "agent-messaging", "node.json"),
  ).loadOrCreate();
  // Channel permission interaction broker (plan channel-permission-interaction).
  // Exact-turn routing only: session-handler binds interactionId → chat route
  // at prompt dispatch; this resolver maps it back to the originating channel
  // at permission time. deps.channel is the live MessageChannelRegistry in
  // production (cli.ts); tests without a registry stay fail-closed.
  const channelRegistryLike = deps.channel;
  // Authoritative capability: some registered channel truly implements
  // requestPermission — NOT mere registry presence. This single value feeds
  // SessionService affinity, the startup gate, the watcher hot-apply, the
  // /config + /pm handlers (via CommandRouter), and the bridge subprocess
  // (via spawn env). Per-chat support stays per-request fail-closed.
  let permissionInteractionCapable = false;
  try {
    permissionInteractionCapable =
      typeof channelRegistryLike?.hasPermissionInteractionCapability === "function" &&
      channelRegistryLike.hasPermissionInteractionCapability() === true;
  } catch {
    permissionInteractionCapable = false;
  }
  const permissionBroker = new PermissionInteractionBroker({
    getChannelByChatKey: (chatKey) => {
      try {
        return channelRegistryLike?.getByChatKey?.(chatKey) ?? null;
      } catch {
        return null;
      }
    },
    logger,
  });
  setGlobalPermissionBroker(permissionBroker);
  // ACP form Elicitation broker (M1). Owns the same exact-turn registry as
  // the permission broker — an interaction route is bound once per human
  // prompt and consumed by either broker through the opaque interactionId,
  // with independent terminal semantics. Replace the old unconditional
  // cancel with real dispatch; every failure path still cancels.
  let elicitationInteractionCapable = false;
  /**
   * Re-evaluated on every access rather than frozen once.
   *
   * `deps.channel` is the live registry, and `startAll()` runs AFTER this value
   * is first read (the daemon computes it before channels exist, then spawns
   * channels in run-console). A channel that declares `form` at construction
   * and then fails to start — a Feishu account whose card-callback port is
   * taken — would otherwise leave a frozen `true` while nothing can deliver a
   * form, and the agent would be told to use a capability that cancels every
   * request. Reading through the registry's live probe makes the failed channel
   * visible immediately, without needing a capability refresh on the wire.
   */
  const isElicitationFormCapable = (): boolean => {
    try {
      elicitationInteractionCapable =
        typeof channelRegistryLike?.hasElicitationFormCapability === "function" &&
        channelRegistryLike.hasElicitationFormCapability() === true;
    } catch {
      elicitationInteractionCapable = false;
    }
    return elicitationInteractionCapable;
  };
  isElicitationFormCapable();
  const elicitationBroker = new ElicitationInteractionBroker({
    registry: permissionBroker.turnRegistry,
    getChannelByChatKey: (chatKey) => {
      try {
        return channelRegistryLike?.getByChatKey?.(chatKey) ?? null;
      } catch {
        return null;
      }
    },
    logger,
  });
  setGlobalElicitationBroker(elicitationBroker);
  const sessions = new SessionService(config, debouncedStateStore, state, {
    stateMutex,
    runtimeRoot,
    acpxCommandMetadata,
    // True capability only: escalation MAY be Runtime-routed somewhere.
    // Per-request fail-closed still applies for unsupported channels and
    // non-human turns.
    ...(permissionInteractionCapable ? { permissionInteractionCapable: true as const } : {}),
  });
  if (sessions.hasPersistedRuntimeBindings()) {
    // Fail startup LOUD, reusing the shared gate: both a runtime-ineligible
    // tuple AND a malformed/unreadable policy (parse errors propagate, never
    // read as "no policy") refuse startup while bindings exist.
    try {
      assertEligibleForRuntimePermissionChange(true, {
        permissionPolicy: config.transport.permissionPolicy,
        nonInteractivePermissions: config.transport.nonInteractivePermissions,
      }, { interactionAvailable: permissionInteractionCapable });
    } catch (error) {
      // Fail startup LOUD: persisted Runtime bindings can no longer legally
      // run under this config, and silently starting degraded would brick
      // every bound session with RUNTIME_ENGINE_UNSUPPORTED.
      // Close the fork store first: it holds an open SQLite handle inside the
      // state directory, and leaking it keeps the whole directory locked on
      // Windows (a later `rm -rf` of the state root fails with EBUSY).
      sessionForks?.close();
      throw new Error(
        `state has persisted runtime bindings but the current transport permission config is invalid (${error instanceof Error ? error.message : String(error)}); refusing startup (migrate bindings to cli or restore an eligible policy)`,
      );
    }
  }
  // Generic catalog over logical session resources (immutable id, aliases,
  // authoritative workspace cwd, archived flag). Structured channels consume
  // it via ChannelStartInput.sessionResources. Archive/restore/remove
  // transitions publish their lifecycle events through it; SessionService
  // gates each emission on the transition being durably persisted first.
  const sessionResources = new CoreSessionResourceCatalog({
    sessions,
    config,
    logger,
  });
  sessions.setSessionResourceLifecyclePublisher((transition) =>
    sessionResources.publishLifecycleEvent(transition),
  );
  const launchIntentCoordinator =
    new LaunchIntentCoordinator<SessionLockedTransaction>({
      platform: process.platform,
      runtimeRoot,
      configRoot: runtimeRoot,
      generationId: deps.daemonIdentity?.generationId ?? randomUUID(),
      ...(deps.orphanRegistry ? { registry: deps.orphanRegistry } : {}),
      classifyAdapter: (command) =>
        classifyPreinstalledAdapterCommandShape(command),
      resolveAdapter: async (command) =>
        (await validateAndReResolveAdapterCommand(runtimeRoot, command))
          .agentCommand,
      withSessionLock: (critical) => sessions.withSessionLock(critical),
      withAdapterLock: (id, critical) =>
        withAdapterOperationLock({ id, runtimeRoot }, critical),
      persistCommand: (locked, sessionKey, command) =>
        locked.setTransportAgentCommandDurably(sessionKey, command),
      queryLauncherIdentity: async (pid) => {
        const identity = await probeWindowsProcessIdentity(pid);
        return identity.status === "found"
          ? { creationDate: identity.identity.creationDate }
          : null;
      },
      verifyOwner: async (pid, token) => {
        const snapshot = await snapshotWindowsProcessesByToken(token);
        const candidate = snapshot?.find((item) => item.pid === pid);
        if (!candidate) return null;
        const identity = await probeWindowsProcessIdentity(pid);
        if (identity.status !== "found") return null;
        const delta =
          BigInt(identity.identity.creationDate) -
          BigInt(candidate.creationDate);
        if ((delta < 0n ? -delta : delta) > 9n) return null;
        return {
          creationDate: identity.identity.creationDate,
          commandLine: candidate.commandLine,
          executablePath: identity.identity.executablePath,
        };
      },
      snapshotToken: (token) => snapshotWindowsProcessesByToken(token),
      onWarning: (message, context) => {
        void logger
          .info("transport.launch_intent.warning", message, {
            ...(context ? { context: JSON.stringify(context) } : {}),
          })
          .catch(() => {});
      },
    });
  // One shared, non-persisted registry of in-flight (chatKey, alias) turns. The
  // monitor marks turns active/inactive around dispatch; the command router can
  // later read it to tell the user "session X is still running".
  const activeTurns = createActiveTurnRegistry();
  const scheduledService = new ScheduledTaskService(
    state,
    debouncedStateStore,
    { stateMutex },
  );
  const pendingWorkerDispatches = new Set<Promise<void>>();
  const loadAgentRegistry = createAcpxAgentRegistryLoader({ logger });
  const baseTransport =
    config.transport.type === "acpx-bridge"
      ? await (deps.createBridgeTransport?.() ??
          Promise.resolve(
            new AcpxBridgeTransport(
              await spawnAcpxBridgeClient({
                acpxCommand,
                bridgeEntryPath: resolveBridgeEntryPath(),
                agentOverlays: computeAgentOverlayEntries(config),
                permissionInteractionCapable,
                // Read live at spawn time, not from the pre-start snapshot.
                elicitationFormCapable: isElicitationFormCapable(),
                permissionMode: config.transport.permissionMode,
                nonInteractivePermissions:
                  config.transport.nonInteractivePermissions,
                ...(typeof config.transport.permissionPolicy === "string"
                  ? { permissionPolicy: config.transport.permissionPolicy }
                  : {}),
                ...(typeof config.transport.queueOwnerTtlSeconds === "number"
                  ? {
                      queueOwnerTtlSeconds:
                        config.transport.queueOwnerTtlSeconds,
                    }
                  : {}),
                ...(typeof config.transport.acpxMaxIncomingMessageBytes === "number"
                  ? { acpxMaxIncomingMessageBytes: config.transport.acpxMaxIncomingMessageBytes }
                  : {}),
                ...(typeof config.transport.acpxTerminalMaxOutputBytes === "number"
                  ? { acpxTerminalMaxOutputBytes: config.transport.acpxTerminalMaxOutputBytes }
                  : {}),
                ...(typeof config.transport.sessionInitTimeoutMs === "number"
                  ? {
                      sessionInitTimeoutMs:
                        config.transport.sessionInitTimeoutMs,
                    }
                  : {}),
                ...(Array.isArray(config.transport.agentEnvAllow)
                  ? { agentEnvAllow: config.transport.agentEnvAllow }
                  : {}),
                ...(Array.isArray(config.transport.agentEnvBlock)
                  ? { agentEnvBlock: config.transport.agentEnvBlock }
                  : {}),
                ...(deps.orphanRegistry
                  ? {
                      generationFilePath: join(
                        deps.orphanRegistry.root,
                        "generation.json",
                      ),
                    }
                  : {}),
                // A dropped (undecodable) bridge stdout line can be a lost
                // response; the client-side request timeout unblocks the
                // caller, but the corruption itself must be visible in logs.
                onMalformedLine: (line) => {
                  void logger.error(
                    "bridge.protocol.malformed_line",
                    "dropped undecodable bridge output line",
                    {
                      line: line.length > 500 ? `${line.slice(0, 500)}…` : line,
                    },
                  );
                },
                onBridgeRequest: async (method, params, context) => {
                  if (method === "resolvePermissionRequest") {
                    try {
                      const result = await permissionBroker.requestPermission(
                        params as unknown as RuntimePermissionInteractionRequest,
                      );
                      return { outcome: result.outcome };
                    } catch {
                      return { outcome: "reject_once" };
                    }
                  }
                  if (method === "resolveElicitationRequest") {
                    const broker = elicitationBroker;
                    if (!broker) return { action: "cancel" };
                    try {
                      const request: RuntimeElicitationRequest = {
                        promptRequestId: (params as { promptRequestId?: unknown }).promptRequestId as string,
                        elicitationRequestId: (params as { elicitationRequestId?: unknown }).elicitationRequestId as string,
                        ...(typeof (params as { interactionId?: unknown }).interactionId === "string"
                          ? { interactionId: (params as { interactionId: string }).interactionId }
                          : {}),
                        // Trusted agent identity for the ACP "identify the
                        // requesting Agent" requirement, carried from the
                        // EXACT prompt turn's own params (`input.agent`).
                        // Never from the worker's ensure identity (round 7
                        // Blocking: that is a pooled worker, not the agent
                        // this user chose) and never from a session-alias
                        // lookup a concurrent turn could change.
                        ...(typeof (params as { agentName?: unknown }).agentName === "string"
                          ? { agentName: (params as { agentName: string }).agentName }
                          : {}),
                        request: (params as { request?: unknown }).request,
                      };
                      return await broker.resolveElicitation(request, context.signal);
                    } catch {
                      return { action: "cancel" };
                    }
                  }
                  return await launchIntentCoordinator.handle(method as never, params as never, context);
                },
                onBridgeDisconnect: () => launchIntentCoordinator.disconnect(),
              }),
            ),
          ))
      : (deps.createCliTransport?.(acpxCommand) ??
        new AcpxCliTransport({
          ...config.transport,
          loadAgentRegistry,
          command: acpxCommand,
          createAdapterContext: ({ id, sessionKey, agentCommand }) =>
            createQueueOwnerAdapterContext({
              id,
              sessionKey,
              agentCommand,
              launcherIdentity: async () => {
                if (process.platform !== "win32")
                  return { pid: process.pid, creationDate: "0" };
                const identity = await probeWindowsProcessIdentity(process.pid);
                if (identity.status !== "found")
                  throw new Error("CLI launcher identity is unavailable");
                return {
                  pid: process.pid,
                  creationDate: identity.identity.creationDate,
                };
              },
              requestDaemon: (method, params) =>
                launchIntentCoordinator.handle(method, params, {
                  launcherPid: process.pid,
                }),
              readCurrentGeneration: async () => {
                const current = await deps.orphanRegistry?.readGeneration();
                return current && current.terminating !== true
                  ? current.generationId
                  : null;
              },
            }),
        }));
  const transport = createBackgroundFollowupTransport(baseTransport, {
    logger,
    resolveDriver: (agent) => config.agents[agent]?.driver,
  });
  // Affinity/transport boundary: a non-bridge transport cannot execute
  // Runtime-bound sessions. Refuse startup LOUD rather than letting the CLI
  // silently run persisted Runtime affinity (the Runtime fence cannot
  // protect against a CLI queue owner).
  if (config.transport.type !== "acpx-bridge" && sessions.hasPersistedRuntimeBindings()) {
    // Same resource discipline as the permission refusal above: release the
    // fork store's SQLite handle so the state directory is not left locked.
    sessionForks?.close();
    throw new Error(
      'state has persisted runtime bindings but transport.type is not "acpx-bridge"; refusing startup (migrate bindings to cli or switch transport.type to acpx-bridge)',
    );
  }
  // PR10 capability gate: ask the Bridge host for its real Runtime capability
  // (native ACP base + contract probe on the host that will own workers, not a
  // local file check). Cached into SessionService so auto/strict resolution
  // gates on the probe BEFORE persisting affinity — a worker file existing
  // locally must never bind runtime when the Bridge host cannot pass the probe.
  // Probe failure pins a known-bad capability (fail-safe to cli), never the
  // local file check.
  try {
    const maybeCapable = baseTransport as unknown as { getEngineCapabilities?: () => Promise<{ runtimeAvailable?: boolean; runtimeImportOk?: boolean; contractProbeOk?: boolean }> };
    if (typeof maybeCapable.getEngineCapabilities === "function") {
      const capabilities = await maybeCapable.getEngineCapabilities();
      sessions.setRuntimeCapability({
        ...(capabilities.runtimeAvailable !== undefined ? { runtimeAvailable: capabilities.runtimeAvailable } : {}),
        ...(capabilities.runtimeImportOk !== undefined ? { runtimeImportOk: capabilities.runtimeImportOk } : {}),
        ...(capabilities.contractProbeOk !== undefined ? { contractProbeOk: capabilities.contractProbeOk } : {}),
      });
      await logger.info("transport.engine.capabilities", "cached Bridge engine capabilities", {
        runtimeAvailable: capabilities.runtimeAvailable,
        runtimeImportOk: capabilities.runtimeImportOk,
        contractProbeOk: capabilities.contractProbeOk,
      }).catch(() => {});
    }
  } catch (error) {
    // Fail-safe: an unavailable probe is NOT evidence of availability. Pin a
    // known-bad capability so auto falls back to cli and strict runtime fails
    // before persistence, instead of falling back to the local file check.
    sessions.setRuntimeCapability({
      runtimeAvailable: false,
      runtimeImportOk: false,
      contractProbeOk: false,
    });
    await logger.warn("transport.engine.capabilities_failed", "Bridge capability probe failed; treating Runtime as unavailable", {
      error: error instanceof Error ? error.message : String(error),
    }).catch(() => {});
  }
  const applyPermissionConfig = async (
    nextConfig: AppConfig,
  ): Promise<AppConfig> => {
    return await applyRuntimePermissionConfig({
      config,
      nextConfig,
      sessions,
      transport,
      provisionOverlays,
      logger,
      permissionInteractionCapable,
    });
  };
  const reloadRuntimeConfig = async (): Promise<AppConfig> => {
    // Load + permission transaction + live publish as one serialized unit:
    // the snapshot must be taken inside the same domain that serializes the
    // /config + /pm write → transact → publish/rollback sequences.
    return await configMutationMutex.run(async () => {
      const updated = await configStore.load();
      return await applyPermissionConfig(updated);
    });
  };
  // Per-chatKey outbound quota (WeChat 24h budget). Shared across SDK boundary
  // (inbound reset / final reservation) and orchestration deliveries (mid gate).
  // Observer pipes every quota decision into the AppLogger so the path is
  // visible at runtime (otherwise quota throttling is invisible to operators).
  const quota = new QuotaManager(
    {
      onInbound: (chatKey) => {
        void logger.info(
          "weixin.quota.inbound_reset",
          "inbound message reset quota window",
          {
            chatKey,
          },
        );
      },
      onMidReserved: (chatKey, snap) => {
        void logger.info(
          "weixin.quota.mid_reserved",
          "mid-segment quota reserved",
          {
            chatKey,
            mid_used: snap.midUsed,
            remaining: snap.remaining,
          },
        );
      },
      onMidRejected: (chatKey, snap) => {
        void logger.info(
          "weixin.quota.mid_rejected",
          "mid-segment quota exhausted; segment dropped/deferred",
          {
            chatKey,
            mid_used: snap.midUsed,
            remaining: snap.remaining,
          },
        );
      },
      onFinalReserved: (chatKey, snap) => {
        void logger.info(
          "weixin.quota.final_reserved",
          "final-tier quota reserved",
          {
            chatKey,
            mid_used: snap.midUsed,
            final_used: snap.finalUsed,
            remaining: snap.remaining,
          },
        );
      },
      onFinalRejected: (chatKey, snap) => {
        void logger.error(
          "weixin.quota.final_rejected",
          "final-tier quota exhausted; final message dropped",
          {
            chatKey,
            mid_used: snap.midUsed,
            final_used: snap.finalUsed,
          },
        );
      },
    },
    (key) =>
      key.startsWith("weixin:") ? normalizeWeixinUserIdFromChatKey(key) : key,
  );
  let orchestration!: OrchestrationService;
  let sendCompletionNotice!: (task: OrchestrationTaskRecord) => Promise<void>;
  const sendCoordinatorMessage =
    deps.sendCoordinatorMessage ??
    (deps.channel
      ? (input: CoordinatorMessageInput) =>
          deps.channel!.sendCoordinatorMessage(input)
      : async () => {});

  const wakeCoordinatorLocks = new Map<string, Promise<void>>();
  const wakeCoordinator = async (coordinatorSession: string): Promise<void> => {
    const previous =
      wakeCoordinatorLocks.get(coordinatorSession) ?? Promise.resolve();
    const next = previous.then(
      () => doWakeCoordinator(coordinatorSession),
      () => doWakeCoordinator(coordinatorSession),
    );
    const tracked = next.catch(() => {});
    wakeCoordinatorLocks.set(coordinatorSession, tracked);
    void tracked.finally(() => {
      if (wakeCoordinatorLocks.get(coordinatorSession) === tracked) {
        wakeCoordinatorLocks.delete(coordinatorSession);
      }
    });
    return next;
  };
  const doWakeCoordinator = async (
    coordinatorSession: string,
  ): Promise<void> => {
    const session =
      await sessions.getPreferredSessionForTransport(coordinatorSession);
    if (!session) {
      throw new Error(
        `no logical session is attached to coordinator "${coordinatorSession}"`,
      );
    }
    session.mcpCoordinatorSession = coordinatorSession;

    const { promptText, taskIds, groupIds } = await buildCoordinatorPrompt({
      orchestration,
      coordinatorSession,
    });
    if (promptText.trim().length === 0) {
      return;
    }

    // Auto-wake has no inbound message bound to it, so the coordinator's
    // reply has nowhere to go unless we push it via the recorded route.
    const route = state.orchestration.coordinatorRoutes?.[coordinatorSession];
    const pushReply: ((text: string) => Promise<void>) | undefined =
      route && route.chatKey
        ? async (text) => {
            await sendCoordinatorMessage({
              coordinatorSession,
              chatKey: route.chatKey,
              ...(route.accountId ? { accountId: route.accountId } : {}),
              ...(route.replyContextToken
                ? { replyContextToken: route.replyContextToken }
                : {}),
              text,
            });
          }
        : undefined;

    try {
      await transport.prompt(session, promptText, pushReply);
      if (groupIds.length > 0) {
        await orchestration.markCoordinatorGroupsInjected(groupIds);
      }
      if (taskIds.length > 0) {
        await orchestration.markTaskInjectionApplied(taskIds);
      }
    } catch (error) {
      if (isQuotaDeferredError(error)) {
        // Deferred (not failed): leave injectionPending so the next wake retries.
        await logger.info(
          "orchestration.coordinator_wake.deferred",
          "coordinator wake deferred because outbound quota is exhausted",
          {
            coordinatorSession,
            chatKey: error.chatKey,
            taskIds: taskIds.join(","),
            groupIds: groupIds.join(","),
          },
        );
        return;
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      if (groupIds.length > 0) {
        await orchestration.markCoordinatorGroupsInjectionFailed(
          groupIds,
          errorMessage,
        );
      }
      if (taskIds.length > 0) {
        await orchestration.markTaskInjectionFailed(taskIds, errorMessage);
      }
      throw error;
    }
  };

  const finalizeWorkerTurn = async (input: {
    taskId: string;
    workerSession: string;
    status: "completed" | "failed";
    summary?: string;
    resultText?: string;
  }): Promise<OrchestrationTaskRecord | undefined> => {
    const currentTask = await orchestration.getTask(input.taskId);
    if (!currentTask) {
      return undefined;
    }
    if (currentTask.workerSession !== input.workerSession) {
      await logger.debug(
        "orchestration.worker.reply_skipped",
        "skipping worker turn finalization because the task worker changed",
        {
          taskId: input.taskId,
          expectedWorkerSession: input.workerSession,
          actualWorkerSession: currentTask.workerSession,
        },
      );
      return undefined;
    }
    if (currentTask.status !== "running") {
      await logger.debug(
        "orchestration.worker.reply_skipped",
        "skipping worker turn finalization because the task is no longer running",
        {
          taskId: input.taskId,
          workerSession: input.workerSession,
          status: currentTask.status,
        },
      );
      return undefined;
    }

    try {
      return await orchestration.recordWorkerReply({
        taskId: input.taskId,
        sourceHandle: input.workerSession,
        status: input.status,
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.resultText !== undefined
          ? { resultText: input.resultText }
          : {}),
      });
    } catch (error) {
      await logger.error(
        "orchestration.worker.reply_record_failed",
        "failed to persist worker task result",
        {
          taskId: input.taskId,
          workerSession: input.workerSession,
          message: error instanceof Error ? error.message : String(error),
        },
      );
      return undefined;
    }
  };
  const ensureWorkerBindingIdentity = async (input: {
    workerSession: string;
    targetAgent: string;
    workspace: string;
    cwd?: string;
  }): Promise<void> => {
    // G11 copy-on-write, serialized on the shared stateMutex via
    // persistWorkerBindingIdentity (see worker-launch.ts for the race
    // contract). Callers (worker dispatch, ensureWorkerSession) always run
    // outside the non-reentrant mutex, so this cannot self-deadlock.
    // The engine inherits the worker's physical group (same rule as logical
    // sessions): a config-only engine could bind a CLI shell over a
    // Runtime-owned physical session.
    await persistWorkerBindingIdentity(state, input, {
      resolveEngine: (shape) =>
        sessions.resolveEngineForWorkerBinding({
          workerSession: input.workerSession,
          targetAgent: shape.agent,
          workspace: shape.workspace,
          ...(input.cwd ? { cwd: input.cwd } : {}),
        }),
      saveNow: (nextState) => debouncedStateStore.saveNow(nextState),
      publish: (nextState) => replaceRuntimeState(state, nextState),
      runExclusive: (critical) => stateMutex.run(critical),
    });
    // Snapshot the launch this dispatch is about to use (persist-before-owner,
    // same rule as logical sessions): after a managed-pin/config change the
    // current resolution can no longer locate the previous owner, so restart
    // reaping needs the last-dispatched identity. No-op save when unchanged.
    const agentConfig = config.agents[input.targetAgent];
    if (agentConfig) {
      const launch = resolveWorkerAgentLaunch(
        agentConfig,
        config.transport,
        state.orchestration.workerBindings[input.workerSession],
      );
      await persistWorkerBindingLaunch(state, { workerSession: input.workerSession }, launch, {
        saveNow: (nextState) => debouncedStateStore.saveNow(nextState),
        publish: (nextState) => replaceRuntimeState(state, nextState),
        runExclusive: (critical) => stateMutex.run(critical),
      });
    }
  };

  const resolveWorkerRuntimeSession = (
    input: {
      workerSession: string;
      targetAgent: string;
      workspace: string;
      cwd?: string;
    },
    bindingSnapshot?: Pick<
      WorkerBindingRecord,
      "guardAcpOutput" | "logicalSessionId" | "transportEngine"
    >,
  ): ResolvedSession => {
    const binding =
      bindingSnapshot ??
      state.orchestration.workerBindings[input.workerSession];
    // A complete persisted binding IS the worker's identity: resolve through
    // the same constructor the physical-membership scan and queue recovery
    // use, so the dispatch key, the fence key, and the scan key cannot
    // diverge. The durable engine also wins over current config here, so a
    // config flip between ensure and dispatch cannot rebind the prompt.
    if (!bindingSnapshot) {
      const persisted = sessions.resolveWorkerBindingSession(input.workerSession);
      if (persisted && (input.cwd === undefined || persisted.cwd === input.cwd)) {
        return persisted;
      }
    }
    const guardAcpOutput = shouldGuardWorkerAcpOutput(binding);
    const logicalSessionId = binding?.logicalSessionId;
    const transportEngine =
      binding?.transportEngine ??
      sessions.resolveEngineForWorkerBinding({
        workerSession: input.workerSession,
        targetAgent: input.targetAgent,
        workspace: input.workspace,
        ...(input.cwd ? { cwd: input.cwd } : {}),
      });
    if (!input.cwd) {
      const resolved = sessions.resolveSession(
        input.workerSession,
        input.targetAgent,
        input.workspace,
        input.workerSession,
        { guardAcpOutput },
      );
      return {
        ...resolved,
        ...(logicalSessionId ? { logicalSessionId } : {}),
        transportEngine:
          binding?.transportEngine ?? resolved.transportEngine ?? transportEngine,
      };
    }

    const agentConfig = config.agents[input.targetAgent];
    if (!agentConfig) {
      throw new Error(`agent "${input.targetAgent}" is not configured`);
    }

    const launch = resolveWorkerAgentLaunch(
      agentConfig,
      config.transport,
      binding,
    );
    return {
      alias: input.workerSession,
      agent: input.targetAgent,
      driver: agentConfig.driver,
      settingsPolicy: agentConfig.settingsPolicy,
      ...(launch.agentCommand ? { agentCommand: launch.agentCommand } : {}),
      ...(launch.acpxAgent ? { acpxAgent: launch.acpxAgent } : {}),
      ...(launch.rawCommand ? { rawCommand: launch.rawCommand } : {}),
      ...(launch.agentArgv ? { agentArgv: launch.agentArgv } : {}),
      model: agentConfig.model,
      workspace: input.workspace,
      transportSession: input.workerSession,
      cwd: input.cwd,
      ...(logicalSessionId ? { logicalSessionId } : {}),
      transportEngine,
    };
  };

  const launchWorkerTurn = (input: {
    taskId: string;
    workerSession: string;
    coordinatorSession: string;
    targetAgent: string;
    workspace: string;
    cwd?: string;
    promptText: string;
  }): void => {
    const workerDispatch = (async () => {
      let taskRecord: OrchestrationTaskRecord | undefined;
      try {
        await reloadRuntimeConfig();
        await ensureWorkerBindingIdentity({
          workerSession: input.workerSession,
          targetAgent: input.targetAgent,
          workspace: input.workspace,
          ...(input.cwd ? { cwd: input.cwd } : {}),
        });
        const session = resolveWorkerRuntimeSession(input);
        session.mcpCoordinatorSession = input.coordinatorSession;
        session.mcpSourceHandle = input.workerSession;
        const progressBuffer = new ProgressLineBuffer();
        const recordProgress = async (summary: string) => {
          try {
            await orchestration.recordTaskProgress(input.taskId, summary);
            const taskState = await orchestration.getTask(input.taskId);
            if (
              taskState?.chatKey &&
              taskState.replyContextToken &&
              deps.channel
            ) {
              await deps.channel.notifyTaskProgress(
                taskState,
                renderTaskProgress(taskState, summary),
              );
            }
          } catch (error) {
            await logger.error(
              "orchestration.progress.send_failed",
              "failed to send task progress",
              {
                taskId: input.taskId,
                message: error instanceof Error ? error.message : String(error),
              },
            );
          }
        };
        const result = await transport.prompt(
          session,
          input.promptText,
          undefined,
          undefined,
          {
            onSegment: async (chunk) => {
              const summaries = progressBuffer.feed(chunk, {
                segmentComplete: true,
              });
              for (const summary of summaries) {
                await recordProgress(summary);
              }
            },
          },
        );
        for (const summary of progressBuffer.flush()) {
          await recordProgress(summary);
        }
        taskRecord = await finalizeWorkerTurn({
          taskId: input.taskId,
          workerSession: input.workerSession,
          status: "completed",
          resultText: result.text,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await logger.error(
          "orchestration.worker.dispatch_failed",
          "worker task dispatch failed",
          {
            taskId: input.taskId,
            workerSession: input.workerSession,
            message,
          },
        );
        taskRecord = await finalizeWorkerTurn({
          taskId: input.taskId,
          workerSession: input.workerSession,
          status: "failed",
          summary: message,
          resultText: "",
        });
      }

      try {
        await orchestration.reconcileParallelSlots();
      } catch (reconcileError) {
        await logger.error(
          "orchestration.parallel.reconcile_failed",
          "failed to reconcile parallel slots after worker turn",
          {
            taskId: input.taskId,
            message:
              reconcileError instanceof Error
                ? reconcileError.message
                : String(reconcileError),
          },
        );
      }

      if (taskRecord && shouldNotifyTaskCompletion(taskRecord)) {
        try {
          await sendCompletionNotice(taskRecord);
        } catch (noticeError) {
          await logger.error(
            "orchestration.worker.notice_failed",
            "failed to notify delegated task result",
            {
              taskId: input.taskId,
              workerSession: input.workerSession,
              message:
                noticeError instanceof Error
                  ? noticeError.message
                  : String(noticeError),
            },
          );
        }
      }

      if (
        taskRecord &&
        !isRuntimeExternalCoordinator(taskRecord.coordinatorSession)
      ) {
        try {
          await wakeCoordinator(taskRecord.coordinatorSession);
        } catch (wakeError) {
          await logger.error(
            "orchestration.worker.wake_failed",
            "failed to wake coordinator after worker task finished",
            {
              taskId: input.taskId,
              coordinatorSession: taskRecord.coordinatorSession,
              message:
                wakeError instanceof Error
                  ? wakeError.message
                  : String(wakeError),
            },
          );
        }
      }
    })();
    pendingWorkerDispatches.add(workerDispatch);
    void workerDispatch.finally(() => {
      pendingWorkerDispatches.delete(workerDispatch);
    });
  };

  const isRuntimeExternalCoordinator = (
    coordinatorSession: string,
  ): boolean => {
    return Boolean(
      state.orchestration.externalCoordinators[coordinatorSession],
    );
  };

  orchestration = new OrchestrationService({
    now: deps.loggerNow ?? (() => new Date()),
    createId: () => randomUUID(),
    createAgentEndpointId: () => randomUUID(),
    config,
    loadState: async () => JSON.parse(JSON.stringify(state)) as typeof state,
    saveState: async (nextState) => {
      // Orchestration is durability-gated: a task transition becomes visible
      // in memory only AFTER it is persisted (see the "keeps the previous
      // orchestration snapshot visible until task completion is persisted"
      // test). saveNow() writes immediately — it does not wait out the
      // debounce window and does not resolve at commit time like save() —
      // and rejects on write failure so the mutation fails loudly.
      await debouncedStateStore.saveNow(nextState);
      replaceRuntimeState(state, nextState);
    },
    stateMutex,
    resolveWorkerBindingEngine: (request) =>
      sessions.resolveEngineForWorkerBinding(request),
    ensureWorkerSession: async ({
      workerSession,
      targetAgent,
      workspace,
      cwd,
      coordinatorSession,
    }) => {
      await reloadRuntimeConfig();
      await ensureWorkerBindingIdentity({
        workerSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
      });
      const session = resolveWorkerRuntimeSession({
        workerSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
      });
      session.mcpCoordinatorSession = coordinatorSession;
      session.mcpSourceHandle = workerSession;
      await transport.ensureSession(session);
      return workerSession;
    },
    dispatchWorkerTask: async ({
      workerSession,
      coordinatorSession,
      targetAgent,
      workspace,
      cwd,
      taskId,
      role,
      task,
    }) => {
      launchWorkerTurn({
        taskId,
        workerSession,
        coordinatorSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
        promptText: buildWorkerTaskPrompt({
          taskId,
          workerSession,
          role,
          task,
        }),
      });
    },
    cancelWorkerTask: async ({
      workerSession,
      targetAgent,
      workspace,
      cwd,
    }) => {
      const session = resolveWorkerRuntimeSession({
        workerSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
      });
      const result = await transport.cancel(session);
      if (!result.cancelled) {
        throw new Error(
          result.message || "worker task cancel was not acknowledged",
        );
      }
    },
    // Verified owner teardown for a STAGED worker identity
    // (rollback-after-owner): the caller passes the staged LID/engine, never
    // re-resolved, so convergence targets exactly the owner ensure started.
    // Runtime releases the logical identity (worker shutdown, fence retire,
    // journal drop — all verified, fails closed on an active turn); CLI
    // closes its acpx session. Either failure retains the caller's shell.
    releaseWorkerSession: async ({
      workerSession,
      targetAgent,
      workspace,
      cwd,
      logicalSessionId,
      transportEngine,
      launchAgentCommand,
      launchAcpxAgent,
      launchRawCommand,
    }) => {
      const session = resolveWorkerRuntimeSession({
        workerSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
      });
      session.logicalSessionId = logicalSessionId;
      session.transportEngine = transportEngine;
      if (transportEngine === "runtime") {
        if (!transport.releaseLogicalSession) {
          throw new Error(
            `transport cannot release runtime worker "${workerSession}": no releaseLogicalSession operation`,
          );
        }
        await transport.releaseLogicalSession(session);
        return;
      }
      if (!transport.removeSession) {
        throw new Error(
          `transport cannot converge worker "${workerSession}": no removeSession operation`,
        );
      }
      // Converge the last-dispatched identity alongside the current one (see
      // releaseWorkerOwnerSessions): the binding is deleted right after this
      // returns, so a previous-pin owner would otherwise become undiscoverable.
      await releaseWorkerOwnerSessions(
        (candidate) => transport.removeSession!(candidate),
        session,
        { launchAgentCommand, launchAcpxAgent, launchRawCommand },
      );
    },
    resumeWorkerTask: async ({
      taskId,
      workerSession,
      coordinatorSession,
      targetAgent,
      workspace,
      cwd,
      answer,
    }) => {
      launchWorkerTurn({
        taskId,
        workerSession,
        coordinatorSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
        promptText: buildWorkerAnswerPrompt(answer),
      });
    },
    wakeCoordinatorSession: async ({ coordinatorSession }) => {
      await wakeCoordinator(coordinatorSession);
    },
    deliverCoordinatorMessage: async (input) => {
      await sendCoordinatorMessage(input);
    },
    interruptWorkerTask: async ({
      workerSession,
      targetAgent,
      workspace,
      cwd,
    }) => {
      const session = resolveWorkerRuntimeSession({
        workerSession,
        targetAgent,
        workspace,
        ...(cwd ? { cwd } : {}),
      });
      const result = await transport.cancel(session);
      if (!result.cancelled) {
        throw new Error(
          result.message || "worker interrupt was not acknowledged",
        );
      }
    },
    findReusableWorkerSession: async ({
      coordinatorSession,
      workspace,
      cwd,
      targetAgent,
      role,
    }) => {
      const binding = Object.entries(state.orchestration.workerBindings).find(
        ([, current]) =>
          current.ephemeral !== true &&
          sameCoordinatorSession(
            current.coordinatorSession,
            coordinatorSession,
          ) &&
          current.workspace === workspace &&
          current.cwd === cwd &&
          current.targetAgent === targetAgent &&
          current.role === role,
      );
      return binding?.[0] ?? null;
    },
    logger,
  });
  if (deps.channel) {
    deps.channel.configureOrchestration?.({
      markTaskNoticeDelivered: async (taskId, accountId) => {
        await orchestration.markTaskNoticeDelivered(taskId, accountId);
      },
      markTaskNoticeFailed: async (taskId, errorMessage) => {
        await orchestration.markTaskNoticeFailed({ taskId, errorMessage });
      },
    });
  }
  sendCompletionNotice =
    deps.sendOrchestrationNotice ??
    (deps.channel
      ? async (task) => {
          await deps.channel!.notifyTaskCompletion(task);
        }
      : async () => {});
  for (const task of await orchestration.listPendingTaskNotices()) {
    try {
      await sendCompletionNotice(task);
    } catch (error) {
      await logger.error(
        "orchestration.notice.replay_failed",
        "failed to replay pending orchestration notice",
        {
          taskId: task.taskId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }
  const progressHeartbeatInterval = startProgressHeartbeat(
    orchestration,
    config,
    logger,
    deps.channel ?? null,
  );
  // Milestone 1 bot↔session bridges. Mutable holders so the endpoint registry
  // and the message router can reference the Conversation runtime built later
  // without a construction cycle; every read happens at delivery time, after startup.
  let conversationBotsRef: ConversationRuntime["bots"] | undefined;
  let conversationDirectMessagingRef: ConversationRuntime["directMessaging"] | undefined;
  const agentEndpointRegistry = new AgentEndpointRegistry({
    nodeId: messagingNodeIdentity.nodeId,
    loadState: async () => state,
    isSessionActive: (internalAlias: string) =>
      Boolean((controlRef?.isSessionBusy(internalAlias) ?? false) || activeTurns.isActiveAnywhere(internalAlias)),
    // Milestone 1 bot↔session split: publish enabled Bots as `product-bot-<id>`
    // endpoints alongside ordinary sessions. Read lazily so the registry can be
    // built before the Conversation runtime exists; populated after `createConversationRuntime`.
    listBots: () =>
      (conversationBotsRef?.listBots() ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        agent: b.agent,
        workspace: b.workspace,
        enabled: b.enabled,
      })),
  });
  let controlRef: ControlService | null = null;
  const localAgentMessageDelivery = new LocalAgentMessageDeliveryAdapter({
    transport,
    resolveLogicalSession: async (transportSession) =>
      await sessions.getPreferredSessionForTransport(transportSession),
    resolveWorkerSession: (target) => {
      try {
        return resolveWorkerRuntimeSession(
          {
            workerSession: target.workerSession,
            targetAgent: target.binding.targetAgent,
            workspace: target.binding.workspace,
            ...(target.binding.cwd ? { cwd: target.binding.cwd } : {}),
          },
          target.binding,
        );
      } catch {
        return null;
      }
    },
    deliverLogicalTurn: async (alias, renderedText, messageId, peerOrigin, requestedMode, trustedPeerEnvelope) => {
      if (controlRef) {
        const chatKey = `relay:agent-message:${alias}`;
        return await controlRef.submitPeerTurn({
          chatKey,
          sessionAlias: alias,
          boundSessionAlias: alias,
          text: renderedText,
          senderId: "agent-messaging",
          messageId,
          requestedMode,
          peerOrigin,
          trustedPeerEnvelope,
        });
      }
      return { status: "queued", modeUsed: "queue" };
    },
    deliverCompletionTurn: async (alias, completion, requestMessageId) => {
      if (controlRef) {
        return await controlRef.submitCompletionTurn({
          sourceAlias: alias,
          completion,
          requestMessageId,
        });
      }
      return { status: "queued" };
    },
  });
  const relayAgentMessageRoute = new RelayAgentMessageRoute(
    deps.channel?.sendAgentMessageRoute
      ? (deps.channel as unknown as RelayRouteClient)
      : undefined,
  );
  const controlEvents = createControlEventBus(logger);
  // Durable, bounded pending-completion grants: the daemon may restart between
  // an outbound completion-bearing request and the peer's terminal turn. Only
  // small authorization metadata is persisted — never result bodies.
  const pendingCompletionsPath = join(
    runtimeRoot,
    "agent-messaging",
    "pending-completions.json",
  );
  const completionOutboxPath = join(
    runtimeRoot,
    "agent-messaging",
    "completion-outbox.json",
  );
  type OutboxEntry = Parameters<
    NonNullable<
      ConstructorParameters<typeof AgentMessageRouter>[0]["completionOutboxStore"]
    >["upsert"]
  >[0];
  const completionOutboxLoadRaw = (): Map<string, OutboxEntry> => {
    try {
      const raw = readFileSync(completionOutboxPath, "utf8");
      const parsed = JSON.parse(raw) as { entries?: OutboxEntry[] };
      return new Map(
        Array.isArray(parsed.entries)
          ? parsed.entries.map((e) => [e.key, e])
          : [],
      );
    } catch {
      return new Map();
    }
  };
  const completionOutboxWriteRaw = (
    entries: Map<string, OutboxEntry>,
  ): void => {
    const tmp = `${completionOutboxPath}.tmp`;
    mkdirSync(dirname(completionOutboxPath), { recursive: true });
    writeFileSync(tmp, JSON.stringify({ entries: [...entries.values()] }));
    renameSync(tmp, completionOutboxPath);
  };
  const agentMessaging = new AgentMessageRouter({
    registry: agentEndpointRegistry,
    delivery: localAgentMessageDelivery,
    remoteRoute: relayAgentMessageRoute,
    // Session-state lookup for bot-originated delivery (alias → logical session).
    loadState: async () => state,
    // Session → bot fire-and-forget (Milestone 1). Resolved lazily so the
    // router can be built before the Conversation runtime exists.
    deliverToBot: async (input) => {
      const direct = conversationDirectMessagingRef;
      if (!direct) {
        throw new Error("Bot delivery is not wired yet (Conversation runtime not ready)");
      }
      const accepted = await direct.deliverFromSession({
        fromSessionAlias: input.fromHandle,
        fromName: input.fromName,
        content: input.content,
        messageId: input.messageId,
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        toBotId: input.toBotId,
      });
      return { messageId: accepted.messageId, deliveryState: "accepted" };
    },
    logger,
    events: controlEvents,
    pendingCompletionStore: {
      load: () => {
        try {
          const raw = readFileSync(pendingCompletionsPath, "utf8");
          const parsed = JSON.parse(raw) as { grants?: unknown };
          return Array.isArray(parsed.grants) ? (parsed.grants as never) : [];
        } catch {
          return [];
        }
      },
      save: (grants) => {
        const tmp = `${pendingCompletionsPath}.tmp`;
        mkdirSync(dirname(pendingCompletionsPath), { recursive: true });
        writeFileSync(tmp, JSON.stringify({ grants }, null, 2));
        renameSync(tmp, pendingCompletionsPath);
      },
    },
    completionOutboxStore: {
      load: () => {
        try {
          const raw = readFileSync(completionOutboxPath, "utf8");
          const parsed = JSON.parse(raw) as { entries?: unknown };
          return Array.isArray(parsed.entries)
            ? (parsed.entries as never)
            : [];
        } catch {
          return [];
        }
      },
      upsert: (entry) => {
        const entries = completionOutboxLoadRaw();
        entries.set(entry.key, entry);
        completionOutboxWriteRaw(entries);
      },
      delete: (key) => {
        const entries = completionOutboxLoadRaw();
        if (!entries.delete(key)) return;
        completionOutboxWriteRaw(entries);
      },
    },
  });
  const orchestrationEndpoint = createOrchestrationEndpoint(
    paths.orchestrationSocketPath ??
      resolveOrchestrationSocketPathFromConfigPath(paths.configPath),
  );
  // Peer delegation (prototype): a single PeerService for the daemon,
  // bound to the orchestration server as a dep (never through
  // OrchestrationService — peer requests are not orchestration tasks).
  // Session resolution is chat-independent on purpose: direct internal
  // alias first, then stable transport-session lookup. There is no
  // chat-scoped step here — the daemon has no chat to scope by, and
  // guessing one (e.g. a hardcoded "peer-chat" or "weixin") could
  // resolve a bare display alias to the wrong channel's session. A bare
  // display alias from a non-weixin channel (stored as
  // "channel:alias") therefore does not resolve; pass the transport
  // session name ("workspace:alias", `:reset-…` suffix tolerated) instead.
  // Weixin sessions stay unprefixed and product-owned sessions are
  // unscoped, so their display aliases resolve via the direct step.
  const peerService = new PeerService({
    resolveSession: async (key) => {
      const direct = await sessions.getSession(key);
      if (direct) return direct;
      return await sessions.getPreferredSessionForTransport(key);
    },
    promptSession: async (session, text) => transport.prompt(session, text),
    store: new PeerStore(join(dirname(paths.statePath), "peer-requests.json")),
  });
  // Channel scope bot-dispatched sessions live in. The relay hub and the
  // local web console share one session list, so prefer "relay" when its
  // plugin is loaded; a relay-less daemon (local web only) falls back to
  // "web" instead of dropping sessions into the weixin namespace.
  const botDispatchScope = (): string => {
    const known = listKnownChannelIds();
    if (known.includes("relay")) return "relay";
    if (known.includes("web")) return "web";
    return "relay";
  };
  const botDispatchChatKey = (): string => `${botDispatchScope()}:bot-dispatch`;
  // Milestone 1 bot↔session split: bot-side orchestration handle for
  // direct-execution RPCs. Reads the live config at call time so out-of-band
  // edits apply without a restart. Delivery itself stays on the
  // AgentMessageRouter ↔ DirectMessagingService seams below. All runtime
  // handles are resolved lazily at call time (after control/conversations exist).
  const botOrchestration = new BotOrchestrationService({
    getWorkspaces: () =>
      Object.entries(config.workspaces)
        .filter(([, w]) => !w.dedicated)
        .map(([name, w]) => ({
          name,
          cwd: w.cwd,
          ...(w.description ? { description: w.description } : {}),
        })),
    getAgents: () =>
      Object.entries(config.agents).map(([name, a]) => ({
        name,
        driver: a.driver,
        ...(typeof a.model === "string" && a.model ? { model: a.model } : {}),
      })),
    sessionAliasScope: () => botDispatchScope(),
    existingAliases: () => Object.keys(state.sessions),
    isHiddenSession: (alias) => {
      const record = sessions.getLogicalSessionRecord(alias);
      return record ? isHiddenProductSessionOwner(record.owner) : false;
    },
    getSession: (alias) => {
      const session = state.sessions[alias];
      return session
        ? { alias: session.alias, ...(session.archived ? { archived: true as const } : {}) }
        : undefined;
    },
    createLogicalSession: async ({ agent, workspace, slug, displayName, model }) => {
      if (!controlRef) {
        throw new Error("control service is not ready");
      }
      // Bare slug in, channel scoping applied here: `resolveAliasForChat`
      // returns an already-scoped alias unchanged, and scopes a bare slug
      // into this daemon's shared-session channel (relay, else web).
      const chatKey = botDispatchChatKey();
      const info = await controlRef.createSession(
        chatKey,
        slug,
        agent,
        workspace,
        undefined,
        model,
      );
      if (displayName && displayName !== info.alias) {
        await controlRef.setSessionDisplayName(chatKey, info.alias, displayName);
      }
      // The service pre-deduped the slug, so the internal alias is this
      // scope applied to the created display alias.
      const internal = toInternalSessionAlias(botDispatchScope(), info.alias);
      return {
        alias: internal,
        displayAlias: toDisplaySessionAlias(internal),
      };
    },
    renameLogicalSession: async ({ alias, displayName }) => {
      // Resolve display or internal aliases without trusting the caller's
      // string for owner metadata: hidden/archived checks run on the stored
      // record, and the rename writes by internal alias only.
      const record = state.sessions[alias] ??
        Object.values(state.sessions).find((s) => toDisplaySessionAlias(s.alias) === alias);
      if (!record) {
        throw new Error("session not found");
      }
      if (
        record.archived === true ||
        record.alias.startsWith("brt_") ||
        isHiddenProductSessionOwner(record.owner)
      ) {
        throw new Error("hidden product sessions cannot be renamed");
      }
      await sessions.setDisplayName(record.alias, displayName);
      controlEvents.emit({ type: "sessions-changed" });
      return { alias: record.alias, displayName };
    },
    appendDispatchedSystemMessage: async ({ botId, topicId, message, conversationId, dispatchedSession }) => {
      const resolvedConversationId =
        conversationId ?? state.conversation_topics[topicId]?.conversationId;
      if (!resolvedConversationId || !topicId) {
        throw new Error("no direct topic for dispatched receipt");
      }
      const persisted = conversations.store.appendSystemDispatchedSessionMessage({
        conversationId: resolvedConversationId,
        topicId,
        content: message,
        dispatchedSession,
        senderBotId: botId,
      });
      conversationKernel(control).emitConversationProduct({
        type: "conversation-message",
        message: persisted,
      });
    },
    dispatchTaskToSession: async ({ fromBotId, alias, task }) => {
      const fromBot = conversationBotsRef?.getBot(fromBotId);
      await agentMessaging.deliverFromBot({
        toSessionAlias: alias,
        fromBotId,
        fromName: fromBot?.name ?? fromBotId,
        content: task,
        messageId: randomUUID(),
      });
    },
    getBot: (id) => {
      try {
        return conversationBotsRef?.getBot(id);
      } catch {
        return undefined;
      }
    },
    countBots: () => conversationBotsRef?.listBots().length ?? 0,
    createBot: async (input) => {
      if (!controlRef) {
        throw new Error("control service is not ready");
      }
      const created = await controlRef.createBot({
        name: input.name,
        agent: input.agent,
        ...(input.workspace ? { workspace: input.workspace } : {}),
        ...(input.role ? { role: input.role } : {}),
        ...(input.instructions ? { instructions: input.instructions } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.createdByBotId ? { createdByBotId: input.createdByBotId } : {}),
        ...(input.spawnDepth !== undefined ? { spawnDepth: input.spawnDepth } : {}),
      });
      return { botId: created.id, name: created.name };
    },
    sendToBotPeer: async ({ fromBotId, toBotId, task, executionToken }) => {
      const direct = conversationDirectMessagingRef;
      if (!direct) {
        throw new Error("direct messaging is not ready");
      }
      // Bot → Bot delivery through the requesting Bot's own execution: the
      // child lands in a private peer topic carrying from-kind="bot" and an
      // encoded, replyable `from` handle for the parent.
      await direct.send(
        { coordinatorSession: executionToken, sourceHandle: executionToken },
        {
          to: direct.registry.handle(toBotId),
          content: task,
          mode: "auto",
          completion: "none",
        },
      );
    },
    getRequestContext: (params) => {
      const record = (params ?? {}) as { sourceHandle?: unknown; coordinatorSession?: unknown };
      const token =
        typeof record.sourceHandle === "string"
          ? record.sourceHandle
          : typeof record.coordinatorSession === "string"
            ? record.coordinatorSession
            : "";
      const direct = conversationDirectMessagingRef;
      if (!direct) {
        throw new Error("direct messaging is not ready");
      }
      const member = direct.describeExecution({
        coordinatorSession: token,
        sourceHandle: token,
      });
      return {
        requestingBotId: member.botId,
        topicId: member.topicId,
        conversationId: member.conversationId,
        executionToken: token,
      };
    },
  });
  const orchestrationServer = new OrchestrationServer(
    orchestrationEndpoint,
    orchestration,
    {
      peer: {
        delegate: peerService.delegate.bind(peerService),
        approve: peerService.approve.bind(peerService),
        watch: peerService.watch.bind(peerService),
        confirm: peerService.confirm.bind(peerService),
        cancel: peerService.cancel.bind(peerService),
        list: peerService.list.bind(peerService),
        get: peerService.get.bind(peerService),
      },
      groupSend: async (invocation) => await conversations.withOperation(async () => {
        const receipt = await conversations.handoffs.send(invocation);
        return { runId: receipt.run.id, assignmentId: receipt.memberTurn.assignmentId!,
          memberTurnId: receipt.memberTurn.id, messageId: receipt.message.id };
      }),
      groupSay: async (invocation) => await conversations.withOperation(async () => {
        const receipt = await conversations.handoffs.say(invocation);
        return { messageId: receipt.message.id, remaining: receipt.remaining, reused: receipt.reused };
      }),
      groupReadResult: async (invocation) => await conversations.withOperation(async () => conversations.handoffs.readResult(invocation)),
      botOrchestration,
      agentMessaging: {
        listReachable: async binding => binding.sourceHandle?.startsWith('direct-execution:')
          ? conversations.withOperation(async () => conversations.directMessaging.listReachable(binding))
          : agentMessaging.listReachable(binding),
        send: async (binding, message) => binding.sourceHandle?.startsWith('direct-execution:')
          ? conversations.withOperation(async () => conversations.directMessaging.send(binding, message))
          : agentMessaging.send(binding, message),
      },
      onSocketHardenError: (error) => {
        void logger.error(
          "orchestration.socket.chmod_failed",
          "failed to restrict orchestration socket to owner-only (0600); falling back to runtime dir permissions",
          { message: error instanceof Error ? error.message : String(error) },
        );
      },
      createScheduledTaskFromRoute: async (input) =>
        await createScheduledTaskFromRoute(input, {
          state,
          config,
          sessions,
          scheduled: scheduledService,
          ...(deps.channel?.supportsScheduledMessages
            ? {
                supportsScheduledMessages:
                  deps.channel.supportsScheduledMessages.bind(deps.channel),
              }
            : {}),
        }),
      listScheduledTasksFromRoute: async (input) =>
        await listScheduledTasksFromRoute(input, {
          state,
          scheduled: scheduledService,
        }),
      cancelScheduledTaskFromRoute: async (input) =>
        await cancelScheduledTaskFromRoute(input, {
          state,
          scheduled: scheduledService,
        }),
    },
  );
  const router = new CommandRouter(
    sessions,
    transport,
    config,
    configStore,
    logger,
    undefined,
    orchestration,
    quota,
    scheduledService,
    deps.channel?.supportsScheduledMessages
      ? {
          supportsScheduledMessages:
            deps.channel.supportsScheduledMessages.bind(deps.channel),
        }
      : undefined,
    deps.channel?.nativeSessionListFormat
      ? deps.channel.nativeSessionListFormat.bind(deps.channel)
      : undefined,
    activeTurns,
    controlEvents,
    configMutationMutex,
    permissionInteractionCapable,
  );
  const agent = new ConsoleAgent(router, logger);
  const terminalService = createTerminalService({
    events: controlEvents,
    idleTimeoutSeconds: () => terminalIdleTimeoutSeconds(config),
    shell: () => terminalShell(config),
  });
  const uploadStore = new UploadStore();
  void uploadStore.cleanup(); // best-effort startup sweep of expired uploads
  // A long-lived daemon never re-sweeps on the startup pass alone, so expired uploads
  // would accumulate forever despite the 24h TTL. Re-run hourly; cleared on dispose.
  const uploadCleanupInterval = setInterval(
    () => void uploadStore.cleanup().catch(() => {}),
    60 * 60 * 1000,
  );
  // Warmth poller for the relay-web cold-session indicator: samples queue-owner
  // liveness every 60s and nudges dashboards via `sessions-changed` when a session
  // silently goes cold (TTL expiry). Only when the transport can observe liveness.
  const sessionWarmth = transport.isSessionWarm
    ? new SessionWarmthTracker({
        listSessions: () => sessions.listAllResolvedSessions(),
        isWarm: (session) => transport.isSessionWarm!(session),
        events: controlEvents,
        logger,
      })
    : undefined;
  sessionWarmth?.start();
  // Publish a freshly persisted config onto the live in-memory config. A pending
  // restart topology on disk is held (live transport.type/command keep running)
  // while every other field hot-applies; the hold is logged so it stays visible.
  const publishLiveConfig = (updated: AppConfig): void => {
    if (replaceRuntimeConfig(config, updated)) {
      void logger.warn(
        "config.topology_pending_restart",
        "transport topology change on disk is pending a daemon restart; live transport keeps running",
        { liveType: config.transport.type, diskType: updated.transport.type },
      );
    }
  };

  // The Conversation runtime is constructed AFTER ControlService (it needs the
  // bound kernel), but the router switch applies to the live runtime. This ref
  // is the seam: set once the runtime exists, read by the switch.
  let conversationRuntimeRef: ConversationRuntime | undefined;
  // The Jev handoff the router spawn receives. A read failure (corrupt secrets
  // file) resolves to "no Jev", which surfaces as `jev-not-configured` rather
  // than a crash: the operator can then fix or rewrite the file.
  const readJevHandoff = async (): Promise<JevRouterHandoff | undefined> => {
    let stored: JevSettingsFile;
    try {
      stored = await jevSettings.read();
    } catch {
      return undefined;
    }
    if (typeof stored.apiKey !== "string" || stored.apiKey.trim().length === 0) return undefined;
    return {
      endpoint: stored.endpoint ?? DEFAULT_JEV_ENDPOINT,
      apiKey: stored.apiKey,
      ...(stored.proxyUrl !== undefined ? { proxyUrl: stored.proxyUrl } : {}),
      model: stored.model ?? DEFAULT_JEV_MODEL,
    };
  };
  // The switch must enable automatic collaboration on a fresh install with no
  // operator-supplied command, so the daemon itself writes the bundled default
  // router entry when a patch would otherwise leave the feature on with nothing
  // to probe. An operator-configured command always wins: the default is only
  // the fallback for a config that has none, and it is the same external entry
  // `production-router.ts` probes and bounds, never a second routing path.
  const withDefaultRouterCommand = async (
    patch: ConversationRouterConfigPatch,
  ): Promise<ConversationRouterConfigPatch> => {
    // A patch that names `command` (including `null`, an explicit removal) is
    // the operator speaking; the daemon never overrides it.
    if (patch.command !== undefined) return patch;
    if ((patch.enabled ?? config.conversations?.router?.enabled) !== true) return patch;
    // The persisted value, not the startup snapshot: a config.json hand-edited
    // after boot is live on disk, and overwriting an operator's own command
    // with the default would be a silent downgrade of their router.
    const persisted = await configStore.getRawValue(["conversations", "router", "command"]);
    if (persisted.present && typeof persisted.value === "string" && persisted.value.trim() !== "") {
      return patch;
    }
    try {
      return { ...patch, command: resolveDefaultRouterEntry() };
    } catch {
      // An unresolvable entry is applied as the patch arrived: the probe then
      // fails and Relay Web shows its generic failure, never a placeholder.
      return patch;
    }
  };
  // Workspace deletion shared by the direct remove and the transaction remove.
  // Runs under C (configMutationMutex, held by both callers) and takes S
  // (stateMutex) itself, so the occupancy check and the removal share one
  // S section: sessions bind to a workspace name holding only S, and no other
  // holder may bind between the check and the delete. Disk IO (configStore)
  // runs inside S; this path serves operator deletes and Bot rollback only, so
  // the brief state stall is acceptable.
  const removeWorkspaceUnderStateLock = async (name: string, expectedCwd?: string): Promise<void> => {
    await stateMutex.run(async () => {
      if (sessions.isWorkspaceInUse(name)) {
        const users = [
          ...sessions.aliasesUsingWorkspace(name),
          ...sessions.workerBindingsUsingWorkspace(name),
        ];
        throw new WorkspaceRemovalRefusedError(
          "in_use",
          name,
          `workspace "${name}" is still used by sessions: ${users.join(", ")}; remove those sessions first`,
        );
      }
      if (expectedCwd !== undefined) {
        const registered = config.workspaces[name];
        if (!registered || !sameWorkspacePath(registered.cwd, expectedCwd)) {
          throw new WorkspaceRemovalRefusedError(
            "cwd_mismatch",
            name,
            `workspace "${name}" no longer points at the expected directory; leaving it alone`,
          );
        }
      }
      const updated = await configStore.removeWorkspace(name, expectedCwd);
      publishLiveConfig(updated);
      controlEvents.emit({ type: "workspaces-changed" });
    });
  };

  const control = new ControlService({
    logger,
    agent,
    sessions,
    capabilityCache,
    transport,
    createSessionWithTransport: (internalAlias, agent, workspace, model) =>
      router.createSessionWithTransport(internalAlias, agent, workspace, model),
    listNativeSessions: (agent, workspace) =>
      router.listNativeSessionsForControl(agent, workspace),
    attachNativeSessionWithTransport: (
      internalAlias,
      agent,
      workspace,
      agentSessionId,
      nativeMeta,
    ) =>
      router.attachNativeSessionWithTransport(
        internalAlias,
        agent,
        workspace,
        agentSessionId,
        nativeMeta,
      ),
    removeSessionWithTransport: (internalAlias) =>
      router.removeSessionWithTransport(internalAlias),
    archiveSessionWithTransport: (internalAlias) =>
      router.archiveSessionWithTransport(internalAlias),
    unarchiveSession: (internalAlias) => router.unarchiveSession(internalAlias),
    resetSessionContext: (internalAlias) => router.resetSessionContext(internalAlias),
    activeTurns,
    ...(sessionForks ? { sessionForks } : {}),
    ...(sessionWarmth ? { sessionWarmth } : {}),
    botsHomeRoot: resolveBotsHome(),
    scheduled: scheduledService,
    orchestration,
    events: controlEvents,
    agents: {
      list: () =>
        Object.entries(config.agents).map(([name, agentConfig]) => ({
          name,
          driver: agentConfig.driver,
        })),
      resolveCapabilityContext: (agent, workspace) => {
        const agentConfig = config.agents[agent];
        const workspaceConfig = config.workspaces[workspace];
        if (!agentConfig || !workspaceConfig) {
          return { error: "choose a configured agent and workspace" };
        }
        try {
          const launch = resolveConfiguredAgentLaunch(agentConfig, config.transport);
          return {
            cwd: workspaceConfig.cwd,
            driver: agentConfig.driver,
            ...(agentConfig.settingsPolicy ? { settingsPolicy: agentConfig.settingsPolicy } : {}),
            launch,
            suggestions: agentConfig.modelCandidates ?? [],
            ...(agentConfig.model ? { configuredModel: agentConfig.model } : {}),
          };
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      loadAgentRegistry,
      catalog: () =>
        listAgentCatalog(config, { registry: loadAgentRegistry() }),
      create: async (name, driver) => {
        // Store mutation + whole-snapshot publish join the shared config
        // mutation domain (see ConfigMutationMutex).
        return await configMutationMutex.run(async () => {
          const updated = await configStore.upsertAgent(name, { driver });
          await provisionOverlays(updated);
          publishLiveConfig(updated);
          return { name, driver };
        });
      },
      remove: async (name) => {
        const users = [
          ...sessions.aliasesUsingAgent(name),
          ...sessions.workerBindingsUsingAgent(name),
        ];
        if (users.length > 0) {
          throw new Error(
            `agent "${name}" is still used by sessions: ${users.join(", ")}; remove those sessions first`,
          );
        }
        await configMutationMutex.run(async () => {
          const updated = await configStore.removeAgent(name);
          publishLiveConfig(updated);
        });
      },
    },
    workspaces: {
      list: () =>
        Object.entries(config.workspaces).map(([name, workspace]) => ({
          name,
          cwd: workspace.cwd,
          ...(workspace.description
            ? { description: workspace.description }
            : {}),
          ...(workspace.dedicated ? { dedicated: true } : {}),
        })),
      create: async (name, cwd, description, options) => {
        return await configMutationMutex.run(async () => {
          const updated = await configStore.upsertWorkspace(
            name,
            cwd,
            description,
            options,
          );
          publishLiveConfig(updated);
          // Push to every web client (the caller updates optimistically; peers need this).
          // The config watcher won't double-fire: it diffs against in-memory config, which
          // replaceRuntimeConfig already refreshed above, so its later event is a no-op.
          controlEvents.emit({ type: "workspaces-changed" });
          // The persisted values equal the inputs; build the DTO from them directly
          // (avoids an unchecked index read of the freshly-written workspaces map).
          return { name, cwd, ...(description ? { description } : {}), ...(options?.dedicated ? { dedicated: true } : {}) };
        });
      },
      remove: async (name, expectedCwd) => {
        await configMutationMutex.run(() => removeWorkspaceUnderStateLock(name, expectedCwd));
      },
      transaction: (fn) => configMutationMutex.run(() => fn({
        list: () => Object.entries(config.workspaces).map(([name, workspace]) => ({ name, ...workspace })),
        create: async (name, cwd, description, options) => {
          const updated = await configStore.upsertWorkspace(name, cwd, description, options);
          publishLiveConfig(updated);
          controlEvents.emit({ type: "workspaces-changed" });
          return { name, cwd, ...(description ? { description } : {}), ...(options?.dedicated ? { dedicated: true } : {}) };
        },
        remove: async (name, expectedCwd) => {
          await removeWorkspaceUnderStateLock(name, expectedCwd);
        },
      })),
    },
    conversationRouter: {
      // The persisted section, read off the live config the store mutations
      // keep current. `enabled` is the intent as written, never a derivation
      // from availability.
      readConfig: () => {
        const router = config.conversations?.router;
        return {
          enabled: router?.enabled === true,
          ...(router?.command ? { command: router.command } : {}),
          ...(router?.authEnv ? { authEnv: router.authEnv } : {}),
        };
      },
      update: async (patch) => {
        return await configMutationMutex.run(async () => {
          // Per-key patch: only the named router keys are touched, so a
          // hand-edited config.json keeps every unrelated field (same rule as
          // every other ConfigStore mutation). A patch that turns the feature
          // on with no command of its own carries the bundled default router,
          // so the switch alone is enough to enable it.
          const updated = await configStore.updateConversationRouter(await withDefaultRouterCommand(patch));
          publishLiveConfig(updated);
          // Re-resolve from the persisted config exactly like startup — the
          // capability probe runs when turning on, so a patch that leaves the
          // router on without a proven restriction resolves to a non-ready
          // status with its reason.
          const resolution = await resolveProductionRouter({
            config: updated,
            env: process.env,
            jev: await readJevHandoff(),
          });
          // The runtime is constructed after ControlService; a patch that lands
          // before it exists is persisted and reflected at startup instead.
          conversationRuntimeRef?.applyRouterResolution(resolution);
          void logger.info("conversations.router", "automatic collaboration router patch", {
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.command !== undefined ? { command: patch.command } : {}),
            ...(patch.authEnv !== undefined ? { authEnv: patch.authEnv } : {}),
            status: resolution.availability.status,
            configPath: resolution.availability.configPath,
            ...(resolution.availability.status === "ready"
              ? {}
              : { code: resolution.availability.reason.code }),
          });
          controlEvents.emit({ type: "conversation-router-changed" });
          return resolution.availability;
        });
      },
      setEnabled: async (enabled) => {
        return await configMutationMutex.run(async () => {
          // Raw patch: only the switch subtree is touched, so a hand-edited
          // config.json keeps every unrelated field (same rule as every other
          // ConfigStore mutation). Turning the switch on with no configured
          // command writes the bundled default router alongside it, so the
          // single-key write stays the path whenever there is nothing to add.
          const patch = await withDefaultRouterCommand({ enabled });
          const updated = patch.command === undefined
            ? await configStore.setRawValue(
              ["conversations", "router", "enabled"],
              enabled,
            )
            : await configStore.updateConversationRouter(patch);
          publishLiveConfig(updated);
          // Re-resolve from the persisted config exactly like startup — the
          // capability probe runs when turning on, so a flip without a proven
          // restriction resolves to a non-ready status with its reason.
          const resolution = await resolveProductionRouter({
            config: updated,
            env: process.env,
            jev: await readJevHandoff(),
          });
          // The runtime is constructed after ControlService; a flip that lands
          // before it exists is persisted and reflected at startup instead.
          conversationRuntimeRef?.applyRouterResolution(resolution);
          void logger.info("conversations.router", "automatic collaboration switch", {
            enabled,
            status: resolution.availability.status,
            configPath: resolution.availability.configPath,
            ...(resolution.availability.status === "ready"
              ? {}
              : { code: resolution.availability.reason.code }),
          });
          controlEvents.emit({ type: "conversation-router-changed" });
          return resolution.availability;
        });
      },
    },
    relayTerminalSettings: {
      get: async () => {
        const persisted = await configStore.getRawValue([
          "channels", { id: "relay" }, "options", "terminal", "enabled",
        ]);
        return { enabled: persisted.present && persisted.value === true, restartRequired: true };
      },
      update: async (enabled) => {
        return await configMutationMutex.run(async () => {
          await configStore.setRawValue([
            "channels", { id: "relay", createWith: { id: "relay", type: "relay", enabled: false } }, "options", "terminal", "enabled",
          ], enabled);
          return { enabled, restartRequired: true };
        });
      },
    },
    filesSettings: createFilesSettingsDep({
      config,
      configStore,
      configMutationMutex,
      publishLiveConfig,
      onFlipped: (enabled) => {
        void logger.info("control.files.write_switch", "file write switch flipped", {
          enabled,
        });
      },
    }),
    jev: {
      get: () => jevSettings.view(),
      update: async (patch) => {
        const view = await configMutationMutex.run(async () => {
          const next = await jevSettings.update(patch);
          // A new key (or a cleared one) changes whether automatic
          // collaboration can be `ready`, so re-resolve exactly like a router
          // patch and let the web converge on the new state.
          // Read the persisted config, not the startup snapshot: the router
          // switch may have been flipped since boot.
          const resolution = await resolveProductionRouter({
            config: await configStore.load(),
            env: process.env,
            jev: await readJevHandoff(),
          });
          conversationRuntimeRef?.applyRouterResolution(resolution);
          void logger.info("conversations.router", "jev settings updated", {
            status: resolution.availability.status,
            configPath: resolution.availability.configPath,
            ...(resolution.availability.status === "ready"
              ? {}
              : { code: resolution.availability.reason.code }),
            endpoint: next.endpoint,
            proxyUrl: maskProxyUrl(next.proxyUrl) ?? null,
            keyConfigured: next.keyConfigured,
          });
          controlEvents.emit({ type: "conversation-router-changed" });
          return next;
        });
        return view;
      },
      test: async (payload) => {
        const stored = await jevSettings.read();
        const apiKey = payload.apiKey ?? stored.apiKey;
        if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
          return { ok: false, code: "no-key", message: "No Jev API key is configured for this instance." };
        }
        const endpoint = stored.endpoint ?? DEFAULT_JEV_ENDPOINT;
        const model = stored.model ?? DEFAULT_JEV_MODEL;
        const answer = await askJevChoice({
          endpoint,
          apiKey,
          ...(stored.proxyUrl !== undefined ? { proxyUrl: stored.proxyUrl } : {}),
          model,
          message: "ping",
          question: "Reply with the first choice.",
          choices: [{ key: "ping", description: "Connection test" }],
        });
        if (answer.ok) return { ok: true, latencyMs: answer.latencyMs };
        return { ok: false, code: answer.code, message: answer.message };
      },
    },
    uploadStore,
    terminal: terminalService,
    terminalEnabled: () => terminalEnabled(config),
    filesWriteEnabled: () => filesWriteEnabled(config),
    turnIdleTimeoutMs: () => turnIdleTimeoutSeconds(config) * 1000,
    onTurnIdleTimeout: ({ chatKey, sessionAlias, idleMs }) => {
      void logger.info(
        "control.turn.idle_timeout",
        "reclaimed a wedged turn after inactivity",
        {
          chatKey,
          sessionAlias,
          idleMs,
        },
      );
    },
    onPeerInterruptEvent: (event) => {
      void logger.info(`agent_messaging.peer_interrupt_${event.kind}`, "peer interrupt lane event", {
        chatKey: event.chatKey,
        sessionAlias: event.sessionAlias,
        ...(event.requestMessageId !== undefined
          ? { requestMessageId: event.requestMessageId }
          : {}),
        ...(event.promptRequestId !== undefined
          ? { promptRequestId: event.promptRequestId }
          : {}),
        ...(event.pendingRequestMessageId !== undefined
          ? { pendingRequestMessageId: event.pendingRequestMessageId }
          : {}),
        ...(event.predecessorWasAlreadyAborted !== undefined
          ? { predecessorWasAlreadyAborted: event.predecessorWasAlreadyAborted }
          : {}),
      });
    },
    agentMessaging: {
      deliverInbound: async (input) =>
        await agentMessaging.deliverInbound(input),
      deliverInboundCompletion: async (input) =>
        await agentMessaging.deliverInboundCompletion(input),
      getPublishedEndpoints: async () =>
        await agentEndpointRegistry.getPublishedEndpoints(),
      resolveTargetByHandle: async (handle) =>
        await agentEndpointRegistry.resolveTargetByHandle(handle),
      updateRemoteEndpoints: (nodeId, endpoints) =>
        agentEndpointRegistry.updateRemoteEndpoints(nodeId, endpoints),
      syncRemoteDirectorySnapshot: (endpoints) =>
        agentEndpointRegistry.syncRemoteDirectorySnapshot(endpoints),
      getTraceRecords: (limit) => agentMessaging.getTraceRecords(limit),
    },
    // v0.3: a queued peer item carrying a completion contract was removed
    // before it could start (cancel / clear / archive). No turn-finished
    // will ever fire for it — resolve the source's contract with exactly
    // one terminal cancelled outcome through the same state machine.
    onQueuedPeerCancelled: (detail) => {
      void agentMessaging
        .completePeerTurn(detail.peerOrigin, {
          ok: false,
          cancelled: true,
          errorMessage: "peer turn cancelled before execution",
        })
        .catch((error) => {
          void logger.error(
            "agent_messaging.queued_peer_cancel_failed",
            "failed to deliver terminal cancellation for removed queued peer item",
            {
              requestMessageId: detail.peerOrigin.requestMessageId,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        });
    },
  });
  controlRef = control;
  const routerResolution = await resolveProductionRouter({
    config,
    env: process.env,
    jev: await readJevHandoff(),
  });
  void logger.info("conversations.router", "conversation router availability", {
    status: routerResolution.availability.status,
    configPath: routerResolution.availability.configPath,
    ...(routerResolution.availability.status === "ready"
      ? {}
      : { code: routerResolution.availability.reason.code }),
  });
  const conversations = await createConversationRuntime({
    config,
    state,
    stateStore: debouncedStateStore,
    sessions,
    control: conversationKernel(control),
    controlEvents,
    onTraceError: (error) => {
      void logger.error("conversations.trace_failed", "public member trace recording failed", {
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => {});
    },
    messagingNodeId: messagingNodeIdentity.nodeId,
    sqlitePath: resolveConversationStorePath(paths.configPath),
    releaseOwnedSession: createProductionOwnedSessionRelease({ sessions, transport }),
    ...(routerResolution.router ? { router: routerResolution.router } : {}),
    routerAvailability: routerResolution.availability,
    onProductEvent: (event) => conversationKernel(control).emitConversationProduct(event),
    onSchedulingFailure: (error) => {
      const code = error instanceof ConversationError ? error.code : undefined;
      void logger.error(
        "conversations.scheduling_failed",
        "Conversation dispatcher hit a fatal scheduling error and stopped accepting new Runs",
        {
          error: error instanceof Error ? error.message : String(error),
          ...(code ? { code } : {}),
        },
      ).catch(() => {});
    },
    autoKick: true,
    stateMutex,
    // Milestone 1 bot → session fan-out: DirectMessaging bot→session sends
    // land in the target session lane. Deferred to call time so the router
    // (built above) and the runtime (built here) can reference each other.
    deliverToSession: (input) => agentMessaging.deliverFromBot(input),
  });
  conversationRuntimeRef = conversations;
  // Populate the Milestone 1 bridge holders now that the runtime exists.
  conversationBotsRef = conversations.bots;
  conversationDirectMessagingRef = conversations.directMessaging;
  conversationKernel(control).bindConversationRuntime(conversations);
  controlEvents.subscribe((event) => {
    if (
      event.type === "turn-finished" &&
      event.peerOrigin &&
      event.peerOrigin.completion !== "none"
    ) {
      void agentMessaging
        .completePeerTurn(event.peerOrigin, {
          ok: event.ok,
          text: event.text,
          errorMessage: event.errorMessage,
          cancelled: event.cancelled,
        })
        .catch((error) => {
          void logger.error(
            "agent_messaging.complete_peer_turn_failed",
            "failed to deliver peer turn completion",
            {
              requestMessageId: event.peerOrigin?.requestMessageId,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        });
    }
  });
  // Pick up out-of-band config edits without a daemon restart. `xacpx workspace add`
  // (and `agent add`, `/config` from another process) run as separate CLI processes:
  // they only write config.json and can't reach this daemon's in-memory config, so the
  // control API — and thus the relay web panel — would serve a stale list until restart.
  // Reload on file change; when the workspace set actually changed, tell structured
  // consumers so they re-fetch. The whole config (agents included) is refreshed in
  // memory either way, so a manual web refresh also reflects out-of-band agent edits.
  // A collision-free signature of the workspace set (JSON of sorted name/cwd/description
  // tuples), used to decide whether a config reload actually changed workspaces.
  const workspaceSignature = (cfg: AppConfig): string =>
    JSON.stringify(
      Object.keys(cfg.workspaces)
        .sort()
        .map((name) => {
          const ws = cfg.workspaces[name]!;
          return [name, ws.cwd, ws.description ?? ""];
        }),
    );
  const configWatcher = startConfigWatcher({
    configPath: paths.configPath,
    logger,
    onChange: () => {
      const before = workspaceSignature(config);
      void reloadRuntimeConfig()
        .then(() => {
          if (workspaceSignature(config) !== before) {
            controlEvents.emit({ type: "workspaces-changed" });
          }
        })
        .catch((error) => {
          void logger.error(
            "config.reload_failed",
            "failed to reload config after file change",
            {
              error: error instanceof Error ? error.message : String(error),
            },
          );
        });
    },
  });

  const scheduledScheduler = new ScheduledTaskScheduler(scheduledService, {
    dispatchTask: buildScheduledDispatchTask({
      getSession: (alias) => sessions.getSession(alias),
      resolveAliasForChat: (chatKey, alias) =>
        sessions.resolveAliasForChat(chatKey, alias),
      resolveSession: (alias, agent, workspace, transportSession, options) =>
        sessions.resolveSession(
          alias,
          agent,
          workspace,
          transportSession,
          options,
        ),
      sendScheduledMessage: async (input) => {
        if (!deps.channel?.sendScheduledMessage) {
          throw new Error(
            "no channel runtime available for scheduled task dispatch",
          );
        }
        await deps.channel.sendScheduledMessage(input);
      },
      ...(transport.removeSession
        ? { removeSession: (session) => transport.removeSession!(session) }
        : {}),
      logger,
    }),
    // A fired task reaches a terminal state here; tell structured consumers (the web
    // panel) so it reloads and the run shows its Done/Failed status instead of vanishing.
    onSettled: (task) =>
      controlEvents.emit({ type: "scheduled-changed", chatKey: task.chat_key }),
    logger,
  });

  // Terminate warm acpx queue owners for our sessions. At shutdown this stops them
  // lingering until their --ttl expires (or forever, when ttl=0). At startup it sweeps
  // owners orphaned by a previous daemon that died without a clean shutdown (Windows
  // verified `stop`, crashes, reboots) — safe because this daemon has
  // not launched any owners yet, so every recorded owner is stale. Best-effort and
  // bounded: failures/timeouts just leave owners to expire on TTL.
  const reapWarmQueueOwners = async (
    phase: "startup" | "periodic" | "shutdown",
  ): Promise<void> => {
    try {
      if (deps.canReapQueueOwners && !deps.canReapQueueOwners()) return;
      if (deps.orphanRegistry && deps.daemonIdentity) {
        const outcome = await sweepWindowsOrphans(
          deps.orphanRegistry,
          deps.daemonIdentity.generationId,
          {
            phase,
            onWarning: (message) => {
              void logger
                .info("transport.orphan_reap.degraded", message, { phase })
                .catch(() => {});
            },
          },
        );
        await logger
          .info(
            "transport.orphan_reap.completed",
            "reconciled durable Windows orphan records",
            {
              phase,
              ...outcome,
            },
          )
          .catch(() => {});
        return;
      }
      const targets = collectReapTargets(sessions, state.orchestration, config);
      if (targets.length === 0) {
        return;
      }
      const { terminated, attempted } = await reapQueueOwners(
        acpxCommand,
        targets,
        {
          onError: (target, error) => {
            void logger
              .info(
                "transport.queue_owner_reap.failed",
                "failed to reap queue owner",
                {
                  phase,
                  transport_session: target.transportSession,
                  error: error instanceof Error ? error.message : String(error),
                },
              )
              .catch(() => {});
          },
        },
      );
      await logger
        .info(
          "transport.queue_owner_reap.completed",
          "reaped warm queue owners",
          {
            phase,
            terminated,
            attempted,
          },
        )
        .catch(() => {});
    } catch (err) {
      await logger
        .error("transport.queue_owner_reap.error", "queue owner reap failed", {
          phase,
          error: err instanceof Error ? err.message : String(err),
        })
        .catch(() => {});
    }
  };

  return {
    agent,
    router,
    sessions,
    sessionResources,
    activeTurns,
    stateStore,
    configStore,
    logger,
    perfTracer,
    quota,
    transport,
    ...(deps.daemonIdentity ? { daemonIdentity: deps.daemonIdentity } : {}),
    ...(deps.orphanRegistry ? { orphanRegistry: deps.orphanRegistry } : {}),
    launchIntentCoordinator,
    orchestration: {
      service: orchestration,
      server: orchestrationServer,
      endpoint: orchestrationEndpoint,
    },
    agentMessaging,
    scheduled: {
      service: scheduledService,
      scheduler: scheduledScheduler,
    },
    control,
    conversations,
    reloadRuntimeConfig,
    applyRuntimePermissionConfig: applyPermissionConfig,
    configMutationMutex,
    reapStaleQueueOwners: () => reapWarmQueueOwners("startup"),
    ...(deps.orphanRegistry && deps.daemonIdentity
      ? { reconcileOrphans: () => reapWarmQueueOwners("periodic") }
      : {}),
    dispose: async () => {
      control.cancelPendingCatalogWaits();
      // Invalidate pending permission UI first: no approval may settle after
      // shutdown starts. Memory-only state is never resurrected on restart.
      try {
        permissionBroker.shutdown();
      } catch {}
      // Same for Elicitation: pending form state is ephemeral (G8) and must
      // cancel, never survive or persist across restart.
      try {
        elicitationBroker.shutdown();
      } catch {}
      if (getGlobalElicitationBroker() === elicitationBroker) {
        setGlobalElicitationBroker(null);
      }
      if (getGlobalPermissionBroker() === permissionBroker) {
        setGlobalPermissionBroker(null);
      }
      scheduledScheduler.stop();
      sessionWarmth?.stop();
      configWatcher.close();
      clearInterval(uploadCleanupInterval);
      terminalService.disposeAll();
      if (progressHeartbeatInterval !== undefined) {
        clearInterval(progressHeartbeatInterval);
      }
      await Promise.allSettled([...pendingWorkerDispatches]);
      try {
        await conversations.shutdown();
      } catch (err) {
        await logger
          .error(
            "conversations.shutdown_failed",
            "conversation runtime shutdown failed",
            {
              error: err instanceof Error ? err.message : String(err),
            },
          )
          .catch(() => {});
      }
      sessionForks?.close();
      await debouncedStateStore.dispose();
      if ("dispose" in transport && typeof transport.dispose === "function") {
        // Bridge dispose waits for its subprocess to acknowledge shutdown and
        // terminate. Do this before the final orphan sweep and before runConsole
        // releases the consumer guard, so no old launcher can publish afterward.
        await transport.dispose();
      }
      await reapWarmQueueOwners("shutdown");
      try {
        await perfTracer.flush();
      } catch (err) {
        await logger
          .error(
            "perf.flush_failed",
            "perf tracer flush failed during shutdown",
            {
              error: err instanceof Error ? err.message : String(err),
            },
          )
          .catch(() => {});
      }
      await logger.flush();
    },
  };
}

export interface FilesSettingsDep {
  get(): Promise<{ enabled: boolean; restartRequired: false }>;
  update(enabled: boolean): Promise<{ enabled: boolean; restartRequired: false }>;
}

/**
 * The instance dialog's file-write switch. Extracted from `buildApp` so the
 * hot-apply path is reachable from tests: a test that drives this factory fails
 * if the `publishLiveConfig` call ever disappears, which is the whole reason the
 * switch needs no restart.
 *
 * `get` reads the LIVE config rather than the file: it is what
 * `filesWriteEnabled()` gates on, so the answer is the value actually in force.
 * `update` patches only `files.writeEnabled` under the shared config mutation
 * domain (the same one `reloadRuntimeConfig` and every other config write use),
 * then publishes the parsed document onto the live config object the gate
 * closes over.
 */
export function createFilesSettingsDep(deps: {
  config: AppConfig;
  configStore: Pick<ConfigStore, "setRawValue">;
  configMutationMutex: Pick<ConfigMutationMutex, "run">;
  publishLiveConfig: (updated: AppConfig) => void;
  onFlipped?: (enabled: boolean) => void;
}): FilesSettingsDep {
  const { config, configStore, configMutationMutex, publishLiveConfig, onFlipped } = deps;
  return {
    get: async () => ({ enabled: filesWriteEnabled(config), restartRequired: false }),
    update: async (enabled) => {
      return await configMutationMutex.run(async () => {
        const updated = await configStore.setRawValue(["files", "writeEnabled"], enabled);
        publishLiveConfig(updated);
        onFlipped?.(enabled);
        return { enabled, restartRequired: false };
      });
    },
  };
}

function replaceRuntimeConfig(target: AppConfig, source: AppConfig): boolean {
  // Copy every AppConfig field onto the live config object in place, preserving
  // its identity for holders of the reference. Object.assign stays exhaustive
  // automatically, so a newly added AppConfig field cannot be silently missed.
  // Returns true when a pending restart topology on disk was HELD: the live
  // transport.type/command keep their current values while every other field
  // hot-applies. Callers log the hold so the pending restart stays visible.
  const liveType = target.transport.type;
  const liveCommand = target.transport.command;
  const held = isRestartRequiredTransportChange(
    { type: liveType, ...(liveCommand !== undefined ? { command: liveCommand } : {}) },
    source.transport,
  );
  Object.assign(target, source);
  if (held) {
    target.transport = {
      ...source.transport,
      type: liveType,
      ...(liveCommand !== undefined ? { command: liveCommand } : {}),
    };
    if (liveCommand === undefined) {
      delete target.transport.command;
    }
  }
  return held;
}

function hasPrimeRuntimeQueues(
  target: unknown,
): target is { primeRuntimeQueues(sessions: ResolvedSession[]): Promise<void> } {
  return (
    typeof target === "object" &&
    target !== null &&
    "primeRuntimeQueues" in target &&
    typeof (target as { primeRuntimeQueues?: unknown }).primeRuntimeQueues === "function"
  );
}

/**
 * The source entrypoint delegates to the same guarded runtime path as
 * `xacpx run`; it must never grow a second, lock-free startup sequence.
 */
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
  // Do not top-level-await main(): runDefaultRuntime imports this module's
  // buildApp exports, so awaiting here would leave both sides of that dynamic
  // import cycle waiting for this module evaluation to finish.
  void main().catch((error) => {
    console.error(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    process.exitCode = 1;
  });
}

export async function prepareChannelMedia(
  configPath: string,
  config: AppConfig,
): Promise<{
  mediaStore: RuntimeMediaStore;
  channelDeps: import("./channels/create-channel").CreateChannelDeps;
}> {
  const runtimeDir = join(dirname(configPath), "runtime");
  const mediaRootDir = join(runtimeDir, "media");
  const mediaStore = new RuntimeMediaStore({ rootDir: mediaRootDir });
  await mediaStore.cleanupExpired().catch((error) => {
    console.error(
      "[xacpx] media cleanup failed:",
      error instanceof Error ? error.message : String(error),
    );
  });
  const allowedMediaRoots = Object.values(config.workspaces).map(
    (ws) => ws.cwd,
  );
  return { mediaStore, channelDeps: { mediaStore, allowedMediaRoots } };
}

export function resolveRuntimePaths(): RuntimePaths {
  const home = process.env.HOME ?? homedir();
  if (!home) {
    throw new Error("Unable to resolve the current user home directory");
  }

  const configPath =
    coreEnv("CONFIG") ?? join(coreHomeDir(home), "config.json");
  const runtimeDir = join(dirname(configPath), "runtime");

  return {
    configPath,
    statePath: coreEnv("STATE") ?? join(coreHomeDir(home), "state.json"),
    perfLogPath: join(runtimeDir, "perf.log"),
    orchestrationSocketPath:
      coreEnv("ORCHESTRATION_SOCKET") ??
      resolveDaemonOrchestrationSocketPath(runtimeDir),
  };
}

export function resolveBridgeEntryPath(): string {
  if (import.meta.url.includes("/dist/")) {
    return fileURLToPath(new URL("./bridge/bridge-main.js", import.meta.url));
  }

  return fileURLToPath(new URL("./bridge/bridge-main.ts", import.meta.url));
}

function resolveAppLogPath(configPath: string): string {
  const rootDir = dirname(configPath);
  const runtimeDir = join(rootDir, "runtime");
  return join(runtimeDir, "app.log");
}

function resolvePerfLogPath(configPath: string): string {
  const rootDir = dirname(configPath);
  const runtimeDir = join(rootDir, "runtime");
  return join(runtimeDir, "perf.log");
}

function resolveOrchestrationSocketPathFromConfigPath(
  configPath: string,
): string {
  const runtimeDir = resolveRuntimeDirFromConfigPath(configPath);
  return resolveDaemonOrchestrationSocketPath(runtimeDir);
}

function shouldNotifyTaskCompletion(task: OrchestrationTaskRecord): boolean {
  return Boolean(
    task.chatKey &&
    task.replyContextToken &&
    (task.status === "completed" || task.status === "failed"),
  );
}
