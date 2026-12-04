import type { AppRuntime, RemoteExecutionState, RuntimePaths } from "./main";
import {
  ActiveConsumerLockError,
  type ChannelStartInput,
  type ConsumerLock,
  type ConsumerLockMetadata,
} from "./channels/types.js";
import { XACPX_CORE_VERSION } from "./version.js";
import { getLocale } from "./i18n/index.js";
import { asPublicControl } from "./control/public-control.js";
import { conversationKernel } from "./control/control-service.js";
import { createConversationChannelRouter } from "./channels/conversation-channel-router.js";
import type { Agent } from "./channels/chat-agent.js";

type ChannelCommandHints = NonNullable<ChannelStartInput["commandHints"]>;

/** The kernel owns the command catalog; structured channels only need a flat list. */
function kernelCommandHints(runtime: AppRuntime): ChannelCommandHints {
  return runtime.kernel?.commands.list().map(({ name, description }) => ({ name, description })) ?? [];
}

interface DaemonLifecycle {
  start: (input: { configPath: string; statePath: string }) => Promise<void>;
  heartbeat: () => Promise<void>;
  stop: () => Promise<void>;
}

interface ChannelRegistry {
  startAll(input: ChannelStartInput, createConversationRoute?: (id: string, agent: Agent) => ChannelStartInput["routeConversation"]): Promise<void>;
  isLocalSlashCommand?(channelId: string, text: string): boolean;
  stopAll?(reason?: "shutdown" | "disabled" | "removed" | "logout"): void | Promise<void>;
  /**
   * Live interaction-capability reads. Optional so existing test doubles that
   * only stub `startAll` keep working: when absent, the truthfulness check is
   * skipped rather than guessing.
   */
  failedStartupChannelIds?(): string[];
  formElicitationChannelIds?(): string[];
  declaredElicitationFormChannelIds?(): string[];
  elicitationFormCapable?(): boolean;
  setElicitationReadinessListener?(listener: (readiness: ElicitationReadiness) => void): void;
}

/**
 * The live form-Elicitation picture, published as channel outcomes become known.
 * `startAll()` is not a readiness barrier — a healthy channel's `start()` may
 * stay pending for the daemon's whole lifetime — so this is the only signal that
 * arrives at a knowable moment.
 */
export interface ElicitationReadiness {
  formCapable: boolean;
  formChannelIds: string[];
  failedChannelIds: string[];
}

type ChannelStartupPolicy = "require-one" | "best-effort";

interface RunConsoleDeps {
  buildApp: (paths: RuntimePaths, deps?: { remoteExecutionState?: RemoteExecutionState }) => Promise<AppRuntime>;
  afterBuild?: (runtime: AppRuntime) => Promise<void>;
  /**
   * Activates durable process-owned state after the required consumer lock is
   * held, but before reconciliation or orphan cleanup can mutate shared state.
   */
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

export async function runConsole(paths: RuntimePaths, deps: RunConsoleDeps): Promise<void> {
  const setIntervalFn = deps.setInterval ?? ((fn, delay) => setInterval(fn, delay));
  const clearIntervalFn = deps.clearInterval ?? ((timer) => clearInterval(timer as NodeJS.Timeout));
  const addProcessListener = deps.addProcessListener ?? ((signal, handler) => process.on(signal, handler));
  const removeProcessListener =
    deps.removeProcessListener ?? ((signal, handler) => process.off(signal, handler));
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
  const signalHandler = () => {
    shutdownController.abort();
  };
  addProcessListener("SIGINT", signalHandler);
  addProcessListener("SIGTERM", signalHandler);

  try {
    const remoteExecutionState: RemoteExecutionState = {};
    runtime = await deps.buildApp(paths, { remoteExecutionState });
    if (deps.afterBuild) {
      await deps.afterBuild(runtime);
    }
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
      await runtime.logger.info("runtime.consumer_lock.acquire_attempt", "attempting to acquire runtime ownership lock", {
        pid: lockMeta.pid,
        mode: lockMeta.mode,
        configPath: lockMeta.configPath,
        statePath: lockMeta.statePath,
        hostname: lockMeta.hostname,
      });
      try {
        await consumerLock.acquire(lockMeta);
        consumerLockAcquired = true;
        await runtime.logger.info("runtime.consumer_lock.acquired", "acquired runtime ownership lock", {
          pid: lockMeta.pid,
          mode: lockMeta.mode,
          configPath: lockMeta.configPath,
          statePath: lockMeta.statePath,
        });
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

    if (!consumerLock) {
      throw new Error("runtime ownership lock is required before activating shared runtime state");
    }
    if (deps.afterConsumerLockAcquired) {
      await deps.afterConsumerLockAcquired(runtime);
    }

    // Drain any tasks that were queued at shutdown and close stale ephemeral
    // worker sessions left over from a previous run. This must happen only
    // after this process owns the consumer/runtime identity; a conflicting
    // foreground process must not mutate the active daemon's state.
    try {
      await runtime.orchestration.service.reconcileParallelSlots();
    } catch (reconcileError) {
      await runtime.logger.error(
        "orchestration.parallel.reconcile_failed",
        "failed to reconcile parallel slots at startup",
        {
          message: reconcileError instanceof Error ? reconcileError.message : String(reconcileError),
        },
      );
    }

    // Sweep warm acpx queue owners orphaned by a previous daemon that exited without a
    // clean shutdown (Windows verified stop can terminate the daemon before
    // dispose() can reap; crashes and reboots skip dispose entirely). Kicked off after
    // the consumer lock is held — so no peer instance owns these — and its target set is
    // snapshotted synchronously here, before this run launches any owner, so it can never
    // target a current-run owner regardless of when the bounded (~5s) sweep finishes.
    //
    // Deliberately NOT awaited before the ready signal: the sweep is best-effort orphan
    // cleanup, and awaiting it used to push the daemonRuntime.start() status write past
    // the controller's startup timeout whenever the sweep used its full budget, making
    // `xacpx start`/`restart` falsely report "did not report ready". We join it before
    // channels begin serving so it still finishes before any current-run owner of a
    // stale session identity could be launched. Best-effort: never rejects.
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
      // First-run onboarding creates a session and its warm owner; let the sweep finish
      // first so it can never target that owner. Gated by the generous onboarding startup
      // timeout, not the 5s default, so blocking here is safe.
      await reapPromise;
      await deps.beforeReady(runtime);
    }

    if (deps.daemonRuntime) {
      await deps.daemonRuntime.start({
        configPath: paths.configPath,
        statePath: paths.statePath,
      });
      daemonRuntimeStarted = true;
      await runtime.orchestration.server.start();
      heartbeatTimer = setIntervalFn(
        () => {
          void deps.daemonRuntime?.heartbeat().catch(() => {});
        },
        deps.heartbeatIntervalMs ?? 30_000,
      );
    }

    // Join the orphan sweep before channels begin serving so it cannot race a current-run
    // owner that reuses a stale session identity. By now the ready signal is already out.
    await reapPromise;
    // P1 G6: prime Runtime durable queues ONLY after consumer lock AND
    // stale-orphan sweep is done — and orchestration IPC when in daemon mode
    // (foreground `xacpx run` starts no orchestration server, so supplied-MCP
    // orchestration calls still need daemon IPC). An early prime in buildApp()
    // or before reap could spawn workers and drain messages before this
    // process owns the single-consumer lock or while the sweep may still
    // terminate the physical owner.
    try {
      const maybePrime = (runtime as unknown as { transport?: { primeRuntimeQueues?: (sessions: unknown[]) => Promise<void> } }).transport;
      const maybeSessions = (runtime as unknown as { sessions?: { listAllResolvedSessions?: () => { transportEngine?: string }[]; listAllResolvedLogicalSessions?: () => { transportEngine?: string }[]; listRuntimeQueueRecoverySessions?: () => { transportEngine?: string }[] } }).sessions;
      // G6: the recovery catalog is keyed by LOGICAL session id (one journal
      // per logical session AND per worker binding), so it must not use the
      // physical-deduped listAllResolvedSessions — shared-physical aliases
      // and worker journals would otherwise never auto-drain.
      const listRecovery = maybeSessions && typeof maybeSessions.listRuntimeQueueRecoverySessions === "function"
        ? () => maybeSessions.listRuntimeQueueRecoverySessions!()
        : maybeSessions && typeof maybeSessions.listAllResolvedLogicalSessions === "function"
          ? () => maybeSessions.listAllResolvedLogicalSessions!()
          : maybeSessions && typeof maybeSessions.listAllResolvedSessions === "function"
            ? () => maybeSessions.listAllResolvedSessions!()
            : null;
      if (maybePrime && typeof maybePrime.primeRuntimeQueues === "function" && listRecovery) {
        const runtimeSessions = listRecovery().filter((s) => s.transportEngine === "runtime");
        if (runtimeSessions.length > 0) {
          await maybePrime.primeRuntimeQueues(runtimeSessions);
          await runtime.logger.info("bridge.runtime_queue.primed", "primed runtime queues from catalog after lock+reap ready (IPC in daemon mode)", { count: runtimeSessions.length }).catch(() => {});
        }
      }
    } catch (err) {
      await runtime.logger.warn("bridge.runtime_queue.prime_failed", "failed to prime runtime queues after lock+reap", { error: err instanceof Error ? err.message : String(err) }).catch(() => {});
    }
    try {
      if (typeof runtime.conversations?.activateAfterConsumerLock === "function") {
        await runtime.conversations.activateAfterConsumerLock();
      }
    } catch (error) {
      // Activation fail-closes the Conversation consumer (`conversations_unavailable`)
      // rather than leaving `consumerActivated` true while channels serve. Ordinary
      // session channels may still start; new Conversation accept must not.
      await runtime.logger.error(
        "conversations.recover_failed",
        "failed to recover pending Conversation dispatch after consumer lock",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    if (runtime.reconcileOrphans && deps.daemonRuntime) {
      orphanTimer = setIntervalFn(() => runOrphanSweep(runtime!.reconcileOrphans!), 60_000);
      if (orphanTimer && typeof orphanTimer === "object" && "unref" in orphanTimer
        && typeof (orphanTimer as { unref?: unknown }).unref === "function") {
        (orphanTimer as { unref(): void }).unref();
      }
    }

    const controlService = runtime.control;
    let startupError: unknown;
    const conversationRuntime = runtime.conversations;
    const channelStartPromise = deps.channels.startAll({
      agent: runtime.agent,
      abortSignal: shutdownController.signal,
      sessions: runtime.sessions,
      sessionResources: runtime.sessionResources,
      activeTurns: runtime.activeTurns,
      logger: runtime.logger,
      perfTracer: runtime.perfTracer,
      commandHints: kernelCommandHints(runtime),
      coreVersion: XACPX_CORE_VERSION,
      locale: getLocale(),
      control: asPublicControl(controlService),
      remoteAgentHost: runtime.remoteAgentHost,
      remoteAgentTransportReady: ({ transport, instanceId }) => {
        remoteExecutionState.transport = transport;
        remoteExecutionState.instanceId = instanceId;
      },
      trustedConversationPrompt: controlService
        ? (input, ingress) =>
          conversationKernel(controlService).promptConversationFromHumanIngress(input, ingress)
        : undefined,
      trustedConversationPolicyPrompt: controlService
        ? (input, ingress) => conversationKernel(controlService).promptConversationWithPolicyFromHumanIngress(input, ingress)
        : undefined,
    }, (id, agent) => conversationRuntime && controlService && id !== "relay"
      ? createConversationChannelRouter(id, agent, conversationRuntime, controlService.events, shutdownController.signal,
        (text) => deps.channels.isLocalSlashCommand?.(id, text) ?? false)
      : undefined);
    // Observe rejections immediately so a channel failure cannot become an
    // unhandled rejection while the scheduler startup path is still running.
    channelStartPromise.catch(() => {});

    // Interaction-capability truthfulness.
    //
    // `elicitationModes` is per-channel and fixed at construction, so the daemon
    // computed the form capability before any channel existed and told the
    // bridge the answer once. `startAll()` tolerates partial failure and is NOT
    // a readiness barrier — a healthy channel's `start()` can stay pending for
    // the daemon's lifetime — so a failed form channel would otherwise leave a
    // frozen `form=true` that every request then fails to honour.
    //
    // Two mechanisms, both keyed on the same live read:
    //
    //   1. A listener on the registry, fired as each channel's outcome becomes
    //      known. It corrects the flag the bridge was given, immediately.
    //   2. This explicit audit, which derives the broken set from the DECLARED
    //      form channels minus the live ones — not by filtering the failed set
    //      against itself, which is vacuously empty.
    const declaredFormChannelIds = typeof deps.channels.declaredElicitationFormChannelIds === "function"
      ? deps.channels.declaredElicitationFormChannelIds()
      : [];
    const liveFormChannelIds = (): string[] =>
      typeof deps.channels.formElicitationChannelIds === "function"
        ? deps.channels.formElicitationChannelIds()
        : typeof deps.channels.elicitationFormCapable === "function"
          && deps.channels.elicitationFormCapable()
          ? declaredFormChannelIds
          : [];

    // Declared before the audit that uses it, because the readiness listener
    // registered below calls it from inside a channel's own `start()`.
    let rejectReadiness: (error: unknown) => void = () => {};

    const auditCapability = async (logger = runtime?.logger): Promise<void> => {
      const live = liveFormChannelIds();
      // A form channel is broken when it declares the mode but is not live.
      // Derived from the DECLARED set, not by filtering the failed set —
      // filtering against itself is vacuously empty and never fires.
      const broken = declaredFormChannelIds.filter((id) => !live.includes(id));
      if (broken.length === 0) return;
      if (live.length > 0) {
        await logger?.error(
          "daemon.channels.elicit_form_degraded",
          "a form-capable channel failed to start; another still serves form elicitation",
          { brokenChannels: broken, liveChannels: live },
        );
        return;
      }
      await logger?.error(
        "daemon.channels.elicit_form_lost",
        "every form-capable channel failed to start; form elicitation is no longer deliverable",
        { brokenChannels: broken },
      );
      // Fatal regardless of `channelStartupPolicy`, and deliberately so.
      //
      // `best-effort` exists so one broken non-interaction channel does not stop
      // the daemon serving its other work. This is a different situation: the
      // daemon ALREADY told the bridge that form Elicitation is available, the
      // bridge told the agent, and the workers are now running with that flag
      // baked into the RuntimeEngine at construction. Correcting it after the
      // fact would need a capability-update channel the bridge protocol does
      // not have, so the only honest alternatives are to refuse the run or to
      // run while lying. Refusing is chosen: an agent that asks a form question
      // and gets a cancel with no operator-visible cause is worse than a
      // daemon that says why it would not start.
      throw new Error(
        `form elicitation is advertised but no form-capable channel started (failed: ${broken.join(", ")}); refusing startup`,
      );
    };
    // The ONLY readiness verdict this run may act on.
    //
    // A readiness loss is fatal regardless of `channelStartupPolicy`, which is
    // why this is a pure failure signal rather than a gate that also resolves on
    // success: the run must be able to end because of it at ANY later point, not
    // only while startup is still in progress. A promise that resolves on success
    // closes that window permanently — once it has resolved, no later `reject`
    // can change it, so a Feishu bind that fails hundreds of milliseconds AFTER a
    // clean audit would be silently swallowed.
    //
    // It never resolves, so it is raced rather than awaited: the run must still
    // proceed normally when the capability is intact, and that is what the
    // shutdown wait below provides.
    const readinessLost = new Promise<never>((_resolve, reject) => {
      rejectReadiness = reject;
    });
    // Unhandled-rejection guard: every consumer of this promise races it or
    // already rejected it, but a listener firing during shutdown leaves a
    // rejection with nobody waiting.
    readinessLost.catch(() => {});

    // Registered BEFORE the first explicit audit, so it observes every outcome
    // the audit can observe — including the ones that arrive later, once a
    // channel's own `start()` has had time to bind.
    if (typeof deps.channels.setElicitationReadinessListener === "function") {
      deps.channels.setElicitationReadinessListener((readiness) => {
        if (readiness.formCapable) return;
        // Not swallowed: a dead form capability discovered mid-startup is the
        // same fatal condition as the audit below, and the listener runs first.
        // It is detached because it is invoked from inside a channel's own
        // start, where throwing would only take that channel down — so the
        // failure is turned into a REJECTION of the run instead. Recording it in
        // a local nothing reads would make the comment above a lie: the daemon
        // would abort and then finish starting normally.
        void auditCapability().then(undefined, (error) => {
          shutdownController.abort();
          startupError ??= error;
          rejectReadiness(error);
        });
      });
    }

    // Give the per-channel outcomes a chance to land before the explicit audit,
    // then always run it once so the check is not solely listener-driven.
    await Promise.resolve();
    if (startupError === undefined) await auditCapability();

    try {
      await runtime.scheduled.scheduler.start();
    } catch (error) {
      shutdownController.abort();
      throw error;
    }

    // ONE startup-failure path, so the capability verdict cannot be skipped by a
    // shape it was not written for.
    //
    // The original code had two: this `best-effort` early return and the wait
    // below. An "all channels immediately fail" fixture left through the first,
    // which returned before the readiness listener was even installed — so the
    // one form channel failing at that instant was treated as an ordinary
    // channel failure and the daemon stayed up, advertising a capability it no
    // longer had. That was exactly the case the audit's own comment calls "fatal
    // regardless of policy".
    //
    // Both exits now converge here, and the capability failure is trialled by
    // IDENTITY (`startupError`) rather than by which route reported it.
    //
    // The wait resolves on whichever comes first: a shutdown signal, the channel
    // start settling, or a readiness rejection. For a DAEMON the normal lease is
    // the signal — the shutdown the readiness listener itself requests — so the
    // verdict has to be re-read afterwards rather than inferred from which promise
    // happened to settle first. Checking only the caught error would miss the
    // delayed case entirely, because the listener's abort is what ends the wait
    // and the audit's rejection is settled asynchronously.
    try {
      await Promise.race([
        waitForShutdown(shutdownController.signal),
        readinessLost,
        channelStartPromise,
      ]);
    } catch (error) {
      runtime.scheduled.scheduler.stop();
      // A readiness loss is fatal on its own, regardless of policy: the daemon has
      // already handed the agent a flag it can no longer honour, and the bridge
      // protocol has no capability-update channel to correct it.
      if (error === startupError || deps.channelStartupPolicy !== "best-effort") {
        throw error;
      }
      await runtime.logger.error(
        "daemon.channels.start_failed",
        "all channels failed to start; daemon remains alive for orchestration IPC",
        { error: error instanceof Error ? error.message : String(error) },
      );
      // KEEP the documented `best-effort` lease — the daemon stays up for
      // orchestration IPC — but do NOT return here.
      //
      // Returning was the bug: it skipped the capability verdict below. The
      // channel start rejecting does not pre-empt the readiness audit, and the
      // two arrived as DIFFERENT objects, so the `error === startupError`
      // identity check above cannot see the capability failure. Reached whenever
      // the channel start wins the race while the audit is still settling — the
      // easy version of which is the audit parked on its own `logger.error`, so
      // the channel rejection lands first by a wide margin.
      //
      // Falling through is safe in the ordinary case: `startupError` is empty
      // when there was no capability loss, so this is still a normal shutdown
      // followed by a normal return.
      await waitForShutdown(shutdownController.signal);
    }
    // The capability verdict, re-read rather than inferred from the race above.
    //
    // Reached when the wait ended on the shutdown signal or the channel start
    // settling instead of on the rejection — which is the common case, because
    // the readiness listener's abort is what ends the wait and the audit's
    // rejection lands asynchronously. A record in `startupError` at this point is
    // the fatal capability condition the run must not complete on.
    if (startupError !== undefined) {
      runtime.scheduled.scheduler.stop();
      throw startupError;
    }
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
  if (signal.aborted) {
    return;
  }
  await new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

async function runCleanupSequence(input: RunCleanupSequenceInput): Promise<void> {
  let cleanupError: unknown = null;
  input.removeProcessListener("SIGINT", input.signalHandler);
  input.removeProcessListener("SIGTERM", input.signalHandler);
  if (input.heartbeatTimer !== null) {
    input.clearIntervalFn(input.heartbeatTimer);
  }
  if (input.orphanTimer !== null) {
    input.clearIntervalFn(input.orphanTimer);
  }
  await input.activeOrphanSweep.catch(() => {});
  if (input.daemonRuntime && input.runtime) {
    try {
      await input.runtime.orchestration.server.stop();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (input.runtime) {
    try {
      await input.runtime.dispose();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (input.channels) {
    try {
      await input.channels.stopAll?.();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (input.daemonRuntime && input.daemonRuntimeStarted) {
    try {
      await input.daemonRuntime.stop();
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (input.consumerLockAcquired) {
    try {
      await input.consumerLock?.release();
      if (input.runtime) {
        await input.runtime.logger.info("runtime.consumer_lock.released", "released runtime ownership lock", {
          pid: input.processPid,
        });
      }
    } catch (error) {
      cleanupError ??= error;
    }
  }

  if (cleanupError) {
    throw cleanupError;
  }
}
