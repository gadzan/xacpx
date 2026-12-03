import { DirectMessagingService } from "./direct-messaging";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { BotRemovalService } from "../bots/bot-removal-service";
import { ROUTER_CONFIG_PATH, type RouterAvailability } from "@ganglion/xacpx-relay-protocol";

import { BotRuntimeManager, type BotRuntimeManagerOptions } from "../bots/bot-runtime-manager";
import { BotService } from "../bots/bot-service";
import type { BotConversationWork } from "../bots/bot-service";
import type { AppConfig } from "../config/types";
import { ConversationError } from "./conversation-error";
import type { ConversationExecutionPort } from "./conversation-execution-port";
import { emitConversationProductEvent, type ConversationProductEventSink } from "./conversation-product-events";
import type { ControlEventBus } from "../control/control-event-bus";
import { MemberTurnTraceRecorder } from "./member-turn-trace-recorder";
import { resolveRuntimeDirFromConfigPath } from "../daemon/daemon-files";
import type { AsyncMutex } from "../orchestration/async-mutex";
import type { SessionPeerDeliveryInput } from "../orchestration/agent-messaging-types";
import { createStrictOwnedSessionRelease, type ReleaseOwnedSession } from "../sessions/owned-session-release";
import type { SessionService } from "../sessions/session-service";
import type { StateStore } from "../state/state-store";
import type { AppState } from "../state/types";
import type { SessionTransport } from "../transport/types";
import { ConversationDispatcher, type LeaseScheduler } from "./conversation-dispatcher";
import { conversationExecutionOrigin } from "./conversation-execution";
import { bindRouter } from "./conversation-router-gate";
import { ConversationRouterEngine } from "./conversation-router-engine";
import { disabledRouterAvailability, unprovenRouterAvailability, type ProductionRouterResolution } from "./production-router";
import { ConversationRunService } from "./conversation-run-service";
import { ControlConversationTurnRunner } from "./conversation-turn-runner";
import { SqliteConversationStore } from "./sqlite-conversation-store";
import { GroupHandoffService } from "./group-handoff";
import { ConversationBindingService } from "./conversation-bindings";
import { ConversationWorktreeManager } from "./conversation-worktree-manager";
import { WorktreeIntegrationService } from "./worktree-integration-service";
import { publicMemoryMembersFor } from "./conversation-types";

function settleRouter(router: unknown, declared: RouterAvailability | undefined): {
  router?: ReturnType<typeof bindRouter>;
  availability: RouterAvailability;
} {
  const bound = bindRouter(router);
  if (declared?.status === "ready") {
    return bound ? { router: bound, availability: declared } : { availability: unprovenRouterAvailability() };
  }
  if (declared) return { availability: declared };
  if (bound) return { router: bound, availability: { status: "ready", configPath: ROUTER_CONFIG_PATH } };
  return { availability: disabledRouterAvailability() };
}

export function resolveConversationStorePath(configPath: string): string {
  return join(resolveRuntimeDirFromConfigPath(configPath), "conversations.sqlite");
}

export interface ConversationRuntime {
  directMessaging: DirectMessagingService;
  worktrees: ConversationWorktreeManager;
  integrations: WorktreeIntegrationService;
  store: SqliteConversationStore;
  bots: BotService;
  botRuntime: BotRuntimeManager;
  dispatcher: ConversationDispatcher;
  runs: ConversationRunService;
  removals: BotRemovalService;
  handoffs: GroupHandoffService;
  bindings: ConversationBindingService;
  /** Router availability. Starts as the resolver's snapshot and is replaced by
   *  `applyRouterResolution`; the composer reads this instead of guessing. */
  routerAvailability: RouterAvailability;
  /**
   * Hot-apply a re-resolved production router (the automatic-collaboration
   * switch). Rebuilds the engine from the same capability gate as startup, so
   * a router that cannot prove its restriction leaves automatic mode
   * unsupported. In-flight routing steps finish on the engine they captured.
   */
  applyRouterResolution(resolution: ProductionRouterResolution): void;
  authorityEpoch: string;
  kick(): Promise<void>;
  /**
   * Start durable consume after this process holds the daemon consumer lock.
   * `buildApp` constructs the runtime; it must not recover or drain work.
   */
  activateAfterConsumerLock(): Promise<void>;
  /** Fail-closed gate for all public Bot/Conversation Control mutations (and reads). */
  assertOpen(): void;
  /** Lease one public Bot/Conversation mutation until it returns. Shutdown waits. */
  withOperation<T>(fn: () => Promise<T>): Promise<T>;
  shutdown(): Promise<void>;
}

export interface CreateConversationRuntimeInput {
  messagingNodeId?: string;
  config: Pick<AppConfig, "agents" | "workspaces"> & Partial<Pick<AppConfig, "channel" | "channels" | "conversations">>;
  state: AppState;
  stateStore: Pick<StateStore, "save"> & { saveNow?: (state: AppState) => Promise<void> };
  sessions: SessionService;
  /** Core-private Conversation execution port — never the public Control facade. */
  control: ConversationExecutionPort;
  sqlitePath: string;
  releaseOwnedSession: ReleaseOwnedSession;
  /** Optional worker-only release used by seamless Direct Topic switches. */
  releaseDirectWorker?: BotRuntimeManagerOptions["releaseDirectWorker"];
  /** Stable local Relay instance identity used by Topic switch classification.
   *  A function keeps it current when the Relay channel attaches after build. */
  instanceId?: string | (() => string);
  /** Adapter-owned hot-switch/resume capabilities. */
  switchCapabilities?: BotRuntimeManagerOptions["switchCapabilities"];
  /** Production eager native resume seam for Direct Topic switches. */
  resumeDirectEngine?: BotRuntimeManagerOptions["resumeDirectEngine"];
  validateDirectTarget?: BotRuntimeManagerOptions["validateDirectTarget"];
  verifyDirectEngine?: BotRuntimeManagerOptions["verifyDirectEngine"];
  onProductEvent?: ConversationProductEventSink;
  controlEvents?: ControlEventBus;
  onTraceError?: (error: unknown) => void;
  /** First fatal lease or background scheduling error. `undefined` is a real value. */
  onSchedulingFailure?: (error: unknown) => void;
  authorityEpoch?: string;
  ownerId?: string;
  autoKick?: boolean;
  /**
   * PR8 stateless automatic Router. Only an implementation that proves its
   * capability restriction before execution is accepted; anything else
   * (including a permissive default) leaves automatic mode unsupported.
   */
  router?: unknown;
  /**
   * Availability from the production resolver. When set, a router is attached
   * only for `ready`. Callers that pass a router and omit this field keep the
   * existing test seam.
   */
  routerAvailability?: RouterAvailability;
  /** Engine-enforced decision deadline; adapters cannot disable it. */
  routerDecisionTimeoutMs?: number;
  /**
   * Daemon-wide AppState COW mutex. Must be the same instance passed to
   * SessionService / Orchestration. Do not invent a Conversation-only mutex.
   */
  stateMutex?: AsyncMutex;
  now?: () => Date;
  leaseMs?: number;
  leaseScheduler?: LeaseScheduler;
  /** Test seam: throw once from inside a live lease renewal transaction. */
  beforeLeaseRenewal?: () => void;
  /** Test seam forwarded to ConversationRunService. Production leaves it unset. */
  beforeAcceptPersist?: () => Promise<void>;
  afterTeardownMarkedDeleting?: () => Promise<void>;
  beforeTeardownFinalize?: () => Promise<void>;
  /** Test seam: runs after the removal barrier is durable and before cleanup. */
  afterBotRemovalBarrier?: () => Promise<void>;
  /**
   * Bot -> session delivery seam (Milestone 1). DirectMessaging bot->session
   * fan-out delegates here; production wires `agentMessaging.deliverFromBot`.
   * Optional so tests can construct the runtime without a router. Invoked at
   * delivery time, never at construction, so the router and the runtime can
   * reference each other without a construction cycle.
   */
  deliverToSession?: (input: SessionPeerDeliveryInput) => Promise<unknown>;
}

export async function createConversationRuntime(
  input: CreateConversationRuntimeInput,
): Promise<ConversationRuntime> {
  const store = await SqliteConversationStore.open(input.sqlitePath, {
    ...(input.beforeLeaseRenewal ? { beforeLeaseRenewal: input.beforeLeaseRenewal } : {}),
    // V2 P0-B is the production behavior (design §4.2/§6). The config key is
    // an operator rollback to the pre-P0-B1 batch semantics, not an opt-in.
    followupRedispatch: input.config.conversations?.followupRedispatch !== false,
    // Membership is read live, so an ex-member gains no future rows; peer
    // Topics are excluded, and a Group whose projection is off writes nothing.
    publicMemoryMembers: (conversationId, topicId) =>
      publicMemoryMembersFor(input.state.conversations[conversationId], input.state.conversation_topics[topicId]),
    // Opt-in handoff task-text summary, read live from the Group record.
    // Anything but an explicit `summary` keeps #557 behavior: zero rows.
    handoffMemoryMode: (conversationId) => {
      const group = input.state.conversations[conversationId];
      return group?.kind === "group" && group.handoffMemory === "summary" ? "summary" : "off";
    },
  });
  const traceRecorder = input.controlEvents ? new MemberTurnTraceRecorder({
    store, state: input.state, events: input.controlEvents,
    ...(input.now ? { now: () => input.now!().toISOString() } : {}),
    ...(input.onTraceError ? { onError: input.onTraceError } : {}),
  }) : undefined;
  const shared = {
    ...(input.stateMutex ? { stateMutex: input.stateMutex } : {}),
    ...(input.now ? { now: input.now } : {}),
  };
  const worktrees = new ConversationWorktreeManager(store.worktrees, resolve(dirname(input.sqlitePath), "..", "worktrees", "conversations"), input.config);
  input.sessions.setConversationWorktreeResolver?.(session => worktrees.resolveSessionCwd(session));
  const bots = new BotService(input.config, input.state, input.stateStore, shared);
  const botsWorkBridge: BotConversationWork = {
    hasDurableBotWork: (botId) => store.hasDurableBotWork(botId),
    hasDurableGroupWork: (conversationId) => store.hasDurableGroupWork(conversationId),
    hasNonterminalGroupMemberWork: (conversationId, botId) => store.hasNonterminalGroupMemberWork(conversationId, botId),
    botRemovalPhase: (botId) => store.botRemovalPhase(botId),
    rememberBotRemovalBarrier: (botId, phase, now) => store.rememberBotRemovalBarrier(botId, phase, now),
    forgetGroupMemberMemory: (conversationId, botId) => store.deletePublicMemoryForGroupMember(conversationId, botId),
    retainGroupMemberMemory: (conversationId, remainingBotIds) => store.retainGroupMemberMemory(conversationId, remainingBotIds),
  };
  bots.setConversationWork(botsWorkBridge);
  const productSinkRef: ConversationProductEventSink | undefined = input.onProductEvent;
  const botRuntime = new BotRuntimeManager(bots, input.sessions, input.state, input.stateStore, {
    releaseOwnedSession: input.releaseOwnedSession,
    ...(input.releaseDirectWorker ? { releaseDirectWorker: input.releaseDirectWorker } : {}),
    ...(input.instanceId ? { instanceId: input.instanceId } : {}),
    ...(input.switchCapabilities ? { switchCapabilities: input.switchCapabilities } : {}),
    ...(input.resumeDirectEngine ? { resumeDirectEngine: input.resumeDirectEngine } : {}),
    ...(input.validateDirectTarget ? { validateDirectTarget: input.validateDirectTarget } : {}),
    ...(input.verifyDirectEngine ? { verifyDirectEngine: input.verifyDirectEngine } : {}),
    forkHandoffs: {
      getTopicForkHandoff: (topicId: string) => store.getTopicForkHandoff(topicId),
    },
    onRuntimeMaterialized: () => {
      // Actual binding/session publish is the ground truth for Bot
      // lifecycle: execution-start may never follow (cancel in the
      // materialize/start window), so converge Web clients immediately via
      // the catalog channel instead of waiting for member-turn-started.
      try {
        productSinkRef?.({ type: "bots-changed" });
      } catch {
        // Product projection must not affect dispatch fencing.
      }
    },
    ...shared,
  });
  const execution: ConversationExecutionPort = {
    promptImmediate: (promptInput) => input.control.promptImmediate(promptInput),
    cancelTurnForPromptRequest: (...args) => input.control.cancelTurnForPromptRequest(...args),
    inspectPromptRequest: (...args) => input.control.inspectPromptRequest(...args),
    cancelQueuedConversationItem: (...args) => input.control.cancelQueuedConversationItem(...args),
  };
  const runner = new ControlConversationTurnRunner(execution);
  let runsRef: ConversationRunService | undefined;
  bots.setReenabledHook(() => {
    // A Bot that flips back to enabled may have durable pending work that a
    // disabled-period drain released back to pending. Wake via the
    // activation-aware seam so an unavailable consumer (initial recovery
    // failure) stays parked instead of draining through a direct kick.
    runsRef?.wakePendingWork();
  });
  // PR8 automatic Router. Built ONLY from a capability-provable implementation
  // supplied by the wire-in: an absent router leaves `automatic` targets
  // unsupported (`automatic_unsupported`), which preserves PR7 behavior for
  // every deployment that has not opted in. `bindRouter` refuses any object
  // that cannot prove its restriction up front — never a permissive default.
  // The runtime switch reuses these exact options, so a hot-applied router is
  // bound by the same reads, gates, and deadline as the startup path.
  const routerEngineOptions = {
    store,
    readGroup: (conversationId: string) => input.state.conversations[conversationId],
    readTopic: (conversationId: string, topicId: string) => {
      const topic = input.state.conversation_topics[topicId];
      return topic?.conversationId === conversationId ? topic : undefined;
    },
    readBot: (botId: string) => bots.getBot(botId),
    runLifecycleAll: <T>(botIds: readonly string[], critical: () => Promise<T>) => bots.runLifecycleAll(botIds, critical),
    now: input.now ?? (() => new Date()),
    decisionTimeoutMs: input.routerDecisionTimeoutMs,
  };
  const settled = settleRouter(input.router, input.routerAvailability);
  const routerEngine = settled.router ? new ConversationRouterEngine(settled.router, routerEngineOptions) : undefined;
  // Replaced wholesale by applyRouterResolution below; the getter keeps the
  // published surface read-only for consumers.
  let routerAvailability: RouterAvailability = settled.availability;
  const dispatcher = new ConversationDispatcher(store, botRuntime, runner, input.sessions, {
    authorityEpoch: input.authorityEpoch ?? randomUUID(),
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    ...(input.onProductEvent ? { onProductEvent: input.onProductEvent } : {}),
    onTopicChanged: (topicId) => {
      const topic = input.state.conversation_topics[topicId];
      if (topic) emitConversationProductEvent(input.onProductEvent, { type: "conversation-topic-changed", topic });
    },
    ...(input.now ? { now: input.now } : {}),
    ...(input.leaseMs !== undefined ? { leaseMs: input.leaseMs } : {}),
    ...(input.leaseScheduler ? { leaseScheduler: input.leaseScheduler } : {}),
  });
  dispatcher.setWorktreeManager(worktrees);
  // §14.3 late-result evidence: a provider settling after the cancel-settle
  // deadline sealed the Run must reach the store's indeterminate
  // reconciliation instead of being dropped. Wiring lives here (not in the
  // runner constructor) because the dispatcher owns the store.
  runner.setLateResultHandler((runInput, result) => {
    dispatcher.reconcileLateProviderResult(runInput, result);
  });
  const integrations = new WorktreeIntegrationService(worktrees, store, input.state, botRuntime, input.releaseOwnedSession);
  const runs = new ConversationRunService(
    store,
    bots,
    botRuntime,
    dispatcher,
    input.sessions,
    input.state,
    input.stateStore,
    {
      releaseOwnedSession: input.releaseOwnedSession,
      worktrees,
      beforeWorktreeCleanup: async (conversationId, topicId) => {
        await integrations.cleanupScope(conversationId, topicId);
      },
      autoKick: input.autoKick ?? true,
      ...(routerEngine ? { routerEngine } : {}),
      ...(input.onProductEvent ? { onProductEvent: input.onProductEvent } : {}),
      ...(input.onSchedulingFailure ? { onSchedulingFailure: input.onSchedulingFailure } : {}),
      onBeforeStoreClose: () => traceRecorder?.dispose(),
      ...(input.beforeAcceptPersist ? { beforeAcceptPersist: input.beforeAcceptPersist } : {}),
      ...(input.afterTeardownMarkedDeleting ? { afterTeardownMarkedDeleting: input.afterTeardownMarkedDeleting } : {}),
      ...(input.beforeTeardownFinalize ? { beforeTeardownFinalize: input.beforeTeardownFinalize } : {}),
      ...shared,
    },
  );
  runsRef = runs;
  // RunService installs the store as the default work view (the store now
  // retains public memory to current membership). Reinstall the wider
  // bridge so both forget and retain stay wired if those surfaces diverge.
  bots.setConversationWork(botsWorkBridge);
  const directMessaging = new DirectMessagingService({ state: input.state, bots, store, runs, ...(input.now ? {now:input.now} : {}), nodeId: input.messagingNodeId ?? "test-node", ...(input.deliverToSession ? { deliverToSession: input.deliverToSession } : {}), ...(productSinkRef ? { onProductEvent: productSinkRef } : {}) });
  runs.setMentionResolver((botId, mentions) => directMessaging.registry.mentions(botId, mentions));
  dispatcher.setDirectMessaging(directMessaging);
  const removals = new BotRemovalService(
    bots,
    runs,
    store,
    input.state,
    input.now ?? (() => new Date()),
    input.afterBotRemovalBarrier,
  );
  const handoffs = new GroupHandoffService({ store, bots, state: input.state, now: input.now,
    onProductEvent: input.onProductEvent, wake: () => runs.wakePendingWork() });
  dispatcher.setHandoffService(handoffs);
  // PR8 automatic continuation: the dispatcher hands a settled automatic batch
  // back to the routing service, which owns the Router call and the durable
  // decision. Fire-and-forget from the dispatcher's perspective — routing never
  // blocks a dispatch settlement, and a duplicate kick is a no-op.
  dispatcher.setAutomaticRoutingHandler((runId) => {
    runs.trackAutomaticRouting(runId);
  });
  let lifecycle: "open" | "stopping" | "closed" = "open";
  let activeOps = 0;
  const idleWaiters: Array<() => void> = [];
  let shutdownWork: Promise<void> | undefined;
  const assertOpen = (): void => {
    if (lifecycle !== "open") {
      throw new ConversationError("runtime_closed", "conversation runtime is closed");
    }
  };
  const withOperation = async <T>(fn: () => Promise<T>): Promise<T> => {
    assertOpen();
    activeOps += 1;
    try {
      return await fn();
    } finally {
      activeOps -= 1;
      if (activeOps === 0 && idleWaiters.length > 0) {
        const waiters = idleWaiters.splice(0);
        for (const resolve of waiters) resolve();
      }
    }
  };
  const waitIdle = (): Promise<void> => {
    if (activeOps === 0) return Promise.resolve();
    return new Promise((resolve) => {
      idleWaiters.push(resolve);
    });
  };
  return {
    directMessaging,
    worktrees,
    integrations,
    store,
    bots,
    botRuntime,
    dispatcher,
    runs,
    removals,
    handoffs,
    bindings: new ConversationBindingService(store, runs, bots, input.config),
    get routerAvailability() {
      return routerAvailability;
    },
    applyRouterResolution: (resolution) => {
      // A closed runtime keeps its frozen snapshot: swapping the engine without
      // the availability (or the reverse) would make the two disagree.
      if (lifecycle !== "open") return;
      const next = settleRouter(resolution.router, resolution.availability);
      // Swap before publishing availability so a reader that sees `ready`
      // also sees the engine that makes it true.
      runs.setRouterEngine(next.router ? new ConversationRouterEngine(next.router, routerEngineOptions) : undefined);
      routerAvailability = next.availability;
    },
    authorityEpoch: dispatcher.authorityEpoch,
    kick: () => dispatcher.kick(),
    activateAfterConsumerLock: () => {
      traceRecorder?.activate();
      return runs.activateAfterConsumerLock();
    },
    assertOpen,
    withOperation,
    shutdown: () => {
      if (!shutdownWork) {
        shutdownWork = (async () => {
          if (lifecycle === "closed") {
            return;
          }
          lifecycle = "stopping";
          try {
            await waitIdle();
            bots.close();
            await runs.shutdown();
          } finally {
            // Entered operations and already-started executions retain their
            // capabilities until their drain; failed shutdown still revokes.
            handoffs.close();
            directMessaging.close();
            lifecycle = "closed";
          }
        })();
      }
      return shutdownWork;
    },
  };
}

export function createProductionOwnedSessionRelease(input: {
  sessions: SessionService;
  transport: Pick<SessionTransport, "releaseLogicalSession" | "deleteSession">;
}): ReleaseOwnedSession {
  return createStrictOwnedSessionRelease(input);
}
