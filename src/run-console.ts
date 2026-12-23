import type { AppRuntime, RemoteExecutionState, RuntimePaths } from "./main.js";
import {
  ActiveConsumerLockError,
  type ChannelStartInput,
  type ConsumerLock,
  type ConsumerLockMetadata,
} from "./channels/types.js";
import type { Agent } from "./channels/chat-agent.js";
import { XACPX_CORE_VERSION } from "./version.js";
import { getLocale } from "./i18n/index.js";

interface DaemonLifecycle {
  start: (input: { configPath: string; statePath: string }) => Promise<void>;
  heartbeat: () => Promise<void>;
  stop: () => Promise<void>;
}

interface ChannelRegistry {
  startAll(input: ChannelStartInput, createAgent?: (id: string) => Agent): Promise<void>;
  stopAll?(reason?: "shutdown" | "disabled" | "removed" | "logout"): void | Promise<void>;
  failedStartupChannelIds?(): string[];
  formElicitationChannelIds?(): string[];
  declaredElicitationFormChannelIds?(): string[];
  elicitationFormCapable?(): boolean;
  setElicitationReadinessListener?(listener: (readiness: ElicitationReadiness) => void): void;
}

export interface ElicitationReadiness {
  formCapable: boolean;
  formChannelIds: string[];
  failedChannelIds: string[];
}

type ChannelStartupPolicy = "require-one" | "best-effort";

interface RunConsoleDeps {
  buildApp: (paths: RuntimePaths, deps?: { remoteExecutionState?: RemoteExecutionState }) => Promise<AppRuntime>;
  afterBuild?: (runtime: AppRuntime) => Promise<void>;
  afterConsumerLockAcquired?: (runtime: AppRuntime) => Promise<void>;
  beforeReady?: (runtime: AppRuntime) => Promise<void>;
  channels: ChannelRegistry;
  channelStartupPolicy?: ChannelStartupPolicy;
  daemonRuntime?: DaemonLifecycle;
  heartbeatIntervalMs?: number;
  setInterval?: (fn: () => void | Promise<void>, delay: number) => unknown;
  clearInterval?: (timer: unknown) => void;
  addProcessListener?: (signal: NodeJS.Signals, handler: () => void) => void;
  removeProcessListener?: (signal: NodeJS.Signals, handler: () => void) => void;
  consumerLock?: ConsumerLock;
  consumerLockFactory?: (runtime: AppRuntime) => ConsumerLock;
  processPid?: number;
  now?: () => string;
  hostname?: () => string;
}

interface RunCleanupSequenceInput {
  removeProcessListener: (signal: NodeJS.Signals, handler: () => void) => void;
  signalHandler: () => void;
  clearIntervalFn: (timer: unknown) => void;
  heartbeatTimer: unknown;
  orphanTimer: unknown;
  activeOrphanSweep: Promise<void>;
  daemonRuntime?: DaemonLifecycle;
  daemonRuntimeStarted: boolean;
  runtime: AppRuntime | null;
  consumerLock?: ConsumerLock;
  consumerLockAcquired: boolean;
  processPid: number;
  channels?: ChannelRegistry;
}

/**
 * Structured channels keep their published start contract, but the retired
 * control facade is no longer constructed. New traffic uses rpcGateway; these
 * two methods keep legacy channel startup/cleanup paths inert and safe.
 */
function kernelControlFacade(): NonNullable<ChannelStartInput["control"]> {
  return {
    events: { subscribe: () => () => undefined },
    isPrivateConversationTopic: () => false,
    listSessions: () => [],
  };
}

export async function runConsole(paths: RuntimePaths, deps: RunConsoleDeps): Promise<void> {
  const setIntervalFn = deps.setInterval ?? ((fn, delay) => setInterval(fn, delay));
  const clearIntervalFn = deps.clearInterval ?? ((timer) => clearInterval(timer as NodeJS.Timeout));
  const addProcessListener = deps.addProcessListener ?? ((signal, handler) => process.on(signal, handler));
  const removeProcessListener = deps.removeProcessListener ?? ((signal, handler) => process.off(signal, handler));
  const processPid = deps.processPid ?? process.pid;
  const now = deps.now ?? (() => new Date().toISOString());
  const hostname = deps.hostname ?? (() => "");

  let runtime: AppRuntime | null = null;
  let consumerLock: ConsumerLock | undefined;
  let heartbeatTimer: unknown = null;
  let orphanTimer: unknown = null;
  let activeOrphanSweep = Promise.resolve();
  let orphanSweepRunning = false;
  let consumerLockAcquired = false;
  let daemonRuntimeStarted = false;
  const shutdownController = new AbortController();
  const signalHandler = () => shutdownController.abort();
  addProcessListener("SIGINT", signalHandler);
  addProcessListener("SIGTERM", signalHandler);

  try {
    const remoteExecutionState: RemoteExecutionState = {};
    runtime = await deps.buildApp(paths, { remoteExecutionState });
    await deps.afterBuild?.(runtime);
    consumerLock = deps.consumerLock ?? deps.consumerLockFactory?.(runtime);

    if (consumerLock) {
      const lockMeta: ConsumerLockMetadata = {
        pid: processPid,
        mode: deps.daemonRuntime ? "daemon" : "foreground",
        startedAt: now(),
        configPath: paths.configPath,
        statePath: paths.statePath,
        hostname: hostname() || undefined,
        ...(runtime.daemonIdentity ? {
          schemaVersion: 2 as const,
          lockId: runtime.daemonIdentity.generationId,
          processCreationDate: runtime.daemonIdentity.daemonCreationDate,
        } : {}),
      };
      await runtime.logger.info("runtime.consumer_lock.acquire_attempt", "attempting to acquire runtime ownership lock", { ...lockMeta });
      try {
        await consumerLock.acquire(lockMeta);
        consumerLockAcquired = true;
        await runtime.logger.info("runtime.consumer_lock.acquired", "acquired runtime ownership lock", { ...lockMeta });
      } catch (error) {
        if (error instanceof ActiveConsumerLockError) {
          await runtime.logger.error("runtime.consumer_lock.acquire_failed", "runtime ownership lock is already held by another process", {
            conflictType: "active_lock_holder",
            activePid: error.existing.pid,
            activeMode: error.existing.mode,
            activeConfigPath: error.existing.configPath,
            activeStatePath: error.existing.statePath,
            requestedPid: lockMeta.pid,
            requestedMode: lockMeta.mode,
          });
        } else {
          await runtime.logger.error("runtime.consumer_lock.acquire_failed", "failed to acquire runtime ownership lock", {
            conflictType: deps.daemonRuntime ? "daemon_startup_lock_failure" : "foreground_startup_lock_failure",
            requestedPid: lockMeta.pid,
            requestedMode: lockMeta.mode,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        throw error;
      }
    }
    if (!consumerLock) throw new Error("runtime ownership lock is required before activating shared runtime state");
    await deps.afterConsumerLockAcquired?.(runtime);

    const runOrphanSweep = (operation: () => Promise<void>): Promise<void> => {
      if (orphanSweepRunning) return activeOrphanSweep;
      orphanSweepRunning = true;
      activeOrphanSweep = Promise.resolve(operation())
        .catch(() => {})
        .finally(() => { orphanSweepRunning = false; });
      return activeOrphanSweep;
    };
    const reapPromise = runOrphanSweep(runtime.reapStaleQueueOwners);
    if (deps.beforeReady) {
      await reapPromise;
      await deps.beforeReady(runtime);
    }

    if (deps.daemonRuntime) {
      await deps.daemonRuntime.start({ configPath: paths.configPath, statePath: paths.statePath });
      daemonRuntimeStarted = true;
      heartbeatTimer = setIntervalFn(
        () => { void deps.daemonRuntime?.heartbeat().catch(() => {}); },
        deps.heartbeatIntervalMs ?? 30_000,
      );
    }

    await reapPromise;
    if (runtime.reconcileOrphans && deps.daemonRuntime) {
      orphanTimer = setIntervalFn(() => runOrphanSweep(runtime!.reconcileOrphans!), 60_000);
      if (orphanTimer && typeof orphanTimer === "object" && "unref" in orphanTimer
        && typeof (orphanTimer as { unref?: unknown }).unref === "function") {
        (orphanTimer as { unref(): void }).unref();
      }
    }

    const kernel = runtime.kernel;
    const fallbackAgent: Agent = { chat: async () => ({ text: "" }) };
    const channelStartPromise = deps.channels.startAll({
      agent: fallbackAgent,
      abortSignal: shutdownController.signal,
      logger: runtime.logger,
      perfTracer: runtime.perfTracer,
      commandHints: kernel?.commands.list().map(({ name, description }) => ({ name, description })) ?? [],
      coreVersion: XACPX_CORE_VERSION,
      locale: getLocale(),
      control: kernelControlFacade(),
      sessionResources: kernel?.sessionResources,
      getInstanceId: () => kernel?.getInstanceId() ?? "local",
      terminalEnabled: kernel?.terminal?.enabled,
      remoteAgentHost: runtime.remoteAgentHost,
      ...(runtime.teamRemoteEnabled ? {
        teamRemoteHost: runtime.teamRemoteHost ?? kernel?.teamRemoteHost,
        teamRemoteEnabled: true,
        teamRemoteTransportReady: ({ transport }) => {
          kernel?.setTeamRemoteTransport?.(transport);
        },
      } : { teamRemoteEnabled: false }),
      rpcGateway: kernel?.rpcGateway,
      remoteAgentTransportReady: async ({ transport, instanceId }) => {
        remoteExecutionState.transport = transport;
        remoteExecutionState.instanceId = instanceId;
        if (instanceId && kernel) {
          // Awaited: the channel refuses kernel-bound requests until
          // this settles, so the kernel never answers under the
          // pre-pairing "local" identity. A rejection propagates to
          // the channel, which stays not-ready and retries on the
          // next authenticated socket (see relay channel handshake).
          try {
            await kernel.setInstanceId(instanceId);
          } catch (error) {
            void runtime?.logger.warn(
              "kernel.instance_id.update_failed",
              "failed to update the kernel instance id after relay pairing",
              { error: error instanceof Error ? error.message : String(error) },
            );
            throw error;
          }
        }
      },
    }, (id) => kernel?.channels.agentFor(id) ?? fallbackAgent);
    channelStartPromise.catch(() => {});

    const declaredFormChannelIds = typeof deps.channels.declaredElicitationFormChannelIds === "function"
      ? deps.channels.declaredElicitationFormChannelIds()
      : [];
    const liveFormChannelIds = (): string[] =>
      typeof deps.channels.formElicitationChannelIds === "function"
        ? deps.channels.formElicitationChannelIds()
        : typeof deps.channels.elicitationFormCapable === "function" && deps.channels.elicitationFormCapable()
          ? declaredFormChannelIds
          : [];

    let rejectReadiness: (error: unknown) => void = () => {};
    let startupError: unknown;
    const auditCapability = async (): Promise<void> => {
      const live = liveFormChannelIds();
      const broken = declaredFormChannelIds.filter((id) => !live.includes(id));
      if (broken.length === 0) return;
      if (live.length > 0) {
        await runtime?.logger.error(
          "daemon.channels.elicit_form_degraded",
          "a form-capable channel failed to start; another still serves form elicitation",
          { brokenChannels: broken, liveChannels: live },
        );
        return;
      }
      await runtime?.logger.error(
        "daemon.channels.elicit_form_lost",
        "every form-capable channel failed to start; form elicitation is no longer deliverable",
        { brokenChannels: broken },
      );
      throw new Error(
        `form elicitation is advertised but no form-capable channel started (failed: ${broken.join(", ")}); refusing startup`,
      );
    };

    const readinessLost = new Promise<never>((_resolve, reject) => { rejectReadiness = reject; });
    readinessLost.catch(() => {});
    if (typeof deps.channels.setElicitationReadinessListener === "function") {
      deps.channels.setElicitationReadinessListener((readiness) => {
        if (readiness.formCapable) return;
        void auditCapability().then(undefined, (error) => {
          shutdownController.abort();
          startupError ??= error;
          rejectReadiness(error);
        });
      });
    }

    await Promise.resolve();
    if (startupError === undefined) await auditCapability();
    try {
      await Promise.race([waitForShutdown(shutdownController.signal), readinessLost, channelStartPromise]);
    } catch (error) {
      if (error === startupError || deps.channelStartupPolicy !== "best-effort") throw error;
      await runtime.logger.error(
        "daemon.channels.start_failed",
        "all channels failed to start; daemon remains alive for kernel RPC",
        { error: error instanceof Error ? error.message : String(error) },
      );
      await waitForShutdown(shutdownController.signal);
    }
    if (startupError !== undefined) throw startupError;
  } finally {
    await runCleanupSequence({
      removeProcessListener,
      signalHandler,
      clearIntervalFn,
      heartbeatTimer,
      orphanTimer,
      activeOrphanSweep,
      ...(deps.daemonRuntime ? { daemonRuntime: deps.daemonRuntime } : {}),
      runtime,
      consumerLock,
      consumerLockAcquired,
      processPid,
      channels: deps.channels,
      daemonRuntimeStarted,
    });
  }
}

async function waitForShutdown(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

async function runCleanupSequence(input: RunCleanupSequenceInput): Promise<void> {
  let cleanupError: unknown = null;
  input.removeProcessListener("SIGINT", input.signalHandler);
  input.removeProcessListener("SIGTERM", input.signalHandler);
  if (input.heartbeatTimer !== null) input.clearIntervalFn(input.heartbeatTimer);
  if (input.orphanTimer !== null) input.clearIntervalFn(input.orphanTimer);
  await input.activeOrphanSweep.catch(() => {});

  if (input.channels) {
    try { await input.channels.stopAll?.(); } catch (error) { cleanupError ??= error; }
  }
  if (input.runtime) {
    try { await input.runtime.dispose(); } catch (error) { cleanupError ??= error; }
  }
  if (input.daemonRuntime && input.daemonRuntimeStarted) {
    try { await input.daemonRuntime.stop(); } catch (error) { cleanupError ??= error; }
  }
  if (input.consumerLockAcquired) {
    try {
      await input.consumerLock?.release();
      await input.runtime?.logger.info("runtime.consumer_lock.released", "released runtime ownership lock", { pid: input.processPid });
    } catch (error) { cleanupError ??= error; }
  }
  if (cleanupError) throw cleanupError;
}
