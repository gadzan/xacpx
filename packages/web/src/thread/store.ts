import { defineStore } from "pinia";
import { reactive, ref, shallowReactive } from "vue";
import type {
  CoreRpcInput,
  CoreRpcOutput,
  Interaction,
  JsonValue,
  Member,
  Policy,
  PluginManifest,
  RealtimeEvent,
  RuntimeStatus,
  SwitchTarget,
  Thread,
  ThreadEvent,
  ThreadKind,
  Turn,
  WorkItem,
  Workspace,
} from "@ganglion/xacpx-relay-protocol";
import { randomUuid } from "../lib/random-id";
import {
  EMPTY_PLUGIN_REGISTRY,
  isPluginCapabilityEnabled,
  PLUGIN_ID,
  registryFromManifests,
  type PluginRegistrySnapshot,
} from "./plugin-gate";
import {
  createBrowserThreadClient,
  ThreadRpcError,
  type ThreadClient,
} from "./client";
import type { ConnectionLifecycleState, RpcRouting } from "./transport";
import type { ThreadCommandNotice, ThreadCommandResult, ThreadCommandSummary } from "./types";
import { dropTailCache, readTailCache, writeTailCache } from "../lib/session-tail-cache";
import {
  TIMELINE_DEFAULT_ROUNDS,
  TIMELINE_MAX_PAGES,
  TIMELINE_OLDER_ROUNDS,
  TIMELINE_PAGE_EVENTS,
  countRounds,
  trimToRounds,
} from "./timeline-rounds";

export interface ThreadScope {
  instanceId: string;
  threadId: string;
}

/** The only pane identity. Two panes on the same Thread are the same pane. */
export function scopeKey(scope: ThreadScope): string {
  return `${scope.instanceId}:${scope.threadId}`;
}

export function sameScope(left: ThreadScope, right: ThreadScope): boolean {
  return left.instanceId === right.instanceId && left.threadId === right.threadId;
}

export type ThreadsListInput = CoreRpcInput<"threads.list">;
export type ThreadsListPage = CoreRpcOutput<"threads.list">;
export type ThreadTimelinePage = CoreRpcOutput<"threads.timeline.get">;
export type ThreadRuntimeModels = CoreRpcOutput<"runtime.models.get">["models"];
export type ThreadRuntimeCapabilities = CoreRpcOutput<"runtime.capabilities.get">;
export type ThreadRuntimeHealth = CoreRpcOutput<"runtime.health.get">["status"];
export type ThreadRunDetail = CoreRpcOutput<"turns.runs.get">;
export type ThreadTracePage = CoreRpcOutput<"turns.trace.get">;
export type ThreadRemoteAgent = CoreRpcOutput<"remote.agents.list">["agents"][number] & {
  configured?: boolean;
  installed?: "builtin" | "yes" | "unknown";
  modelCandidates?: string[];
};

type NamedRuntimeStatus = RuntimeStatus & { name?: string };

function runtimeInstanceName(instance: RuntimeStatus | undefined): string | undefined {
  const name = (instance as NamedRuntimeStatus | undefined)?.name;
  return typeof name === "string" && name.trim().length > 0 ? name.trim() : undefined;
}
export type ThreadCompactStatus = CoreRpcOutput<"turns.compact.status">;
export type ThreadCompactResult = CoreRpcOutput<"turns.compact">;
export type ThreadSwitchTarget = CoreRpcInput<"threads.switch.set">["target"];
export type ThreadPolicyPatch = DistributiveOmit<CoreRpcInput<"policies.update">, "instanceId" | "threadId">;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type ThreadSendDraft = DistributiveOmit<
  CoreRpcInput<"turns.send">,
  "instanceId" | "threadId" | "requestId"
> & { requestId?: string };
export type ThreadCancelDraft = DistributiveOmit<
  CoreRpcInput<"turns.cancel">,
  "instanceId" | "threadId"
>;
export type ThreadForkDraft = DistributiveOmit<
  CoreRpcInput<"threads.fork">,
  "instanceId" | "threadId"
>;
export type ThreadUpdateDraft = DistributiveOmit<
  CoreRpcInput<"threads.update">,
  "instanceId" | "threadId"
>;
export type ThreadParticipantMutation = DistributiveOmit<
  CoreRpcInput<"participants.mutate">,
  "instanceId" | "threadId"
>;
export type ThreadWorkspaceMutation = DistributiveOmit<
  CoreRpcInput<"workspaces.mutate">,
  "instanceId"
>;

/** How far a permission request's offered set is confirmed.
 *  - `confirmed`: the interaction carries `availableOutcomes`.
 *  - `checking`: a scoped list is in flight for this instance.
 *  - `check-failed`: the list failed; only an explicit retry re-requests.
 *  - `legacy-unavailable`: a successful list reported no offer set at all
 *    (an older daemon), so no decision may be offered. */
export type InteractionOfferState = "confirmed" | "checking" | "check-failed" | "legacy-unavailable";

export interface ThreadPaneState {
  key: string;
  instanceId: string;
  threadId: string;
  thread: Thread | null;
  loadingThread: boolean;
  timelineLoading: boolean;
  timelineLoaded: boolean;
  /** Overrides the default opening round window (for example, a promoted
   *  side-chat fork shows its conversation from the first round). */
  timelineRounds: number | null;
  loadingOlder: boolean;
  events: ThreadEvent[];
  // True while `events` is only the cache-painted tail from the previous
  // account generation, so an account switch can drop it instead of showing
  // another account's conversation.
  tailSeeded: boolean;
  hasMore: boolean;
  nextSeq?: number;
  clearEpoch: number;
  revision: number;
  turns: Turn[];
  queue: WorkItem[];
  queuePaused: boolean;
  interactions: Interaction[];
  /** Unsent answer text for this pane's questions, keyed by interaction id.
   *  Memory only: a pane stays warm after it leaves the screen, so leaving a
   *  conversation and coming back restores what the reader had typed without
   *  any RPC, permission change, or browser storage. Dropped as soon as the
   *  question leaves `open` (answered here, answered elsewhere, or withdrawn). */
  interactionDrafts: Record<string, string>;
  members: Member[];
  /** True once participants.list succeeded for the current account. A group
   *  binding may only be judged stale after this is true; before that an empty
   *  list is merely "not loaded yet", not proof the member is gone. */
  membersLoaded: boolean;
  membersLoading: boolean;
  policy: Policy | null;
  runs: Turn[];
  runsNextCursor?: string;
  runDetail: ThreadRunDetail | null;
  trace: ThreadTracePage | null;
  switchPending: ThreadSwitchTarget | null;
  switchError: string | null;
  /** Local replies from handled slash commands; server events stay authoritative. */
  commandReplies: ThreadCommandNotice[];
  error: string | null;
  timelineError: string | null;
  epochs: Record<ThreadPaneChannel, number>;
}

type ThreadPaneChannel =
  | "thread"
  | "timeline"
  | "queue"
  | "runs"
  | "trace"
  | "members"
  | "policy"
  | "interactions"
  | "switch";

export type ThreadLoadStatus = "idle" | "loading" | "success" | "failed";

export interface ThreadListState {
  key: string;
  query: ThreadsListInput;
  items: Thread[];
  nextCursor?: string;
  loading: boolean;
  error: string | null;
  epoch: number;
}

export interface ThreadRuntimeState {
  executionInstanceId: string;
  models?: ThreadRuntimeModels;
  capabilities?: ThreadRuntimeCapabilities;
  health?: ThreadRuntimeHealth;
  driver?: string;
  modelsLoading: boolean;
  capabilitiesLoading: boolean;
  healthLoading: boolean;
  error: string | null;
  modelsEpoch: number;
  capabilitiesEpoch: number;
  healthEpoch: number;
}

export interface RecentThread {
  instanceId: string;
  threadId: string;
  title: string;
  kind: ThreadKind;
  driver?: string;
  openedAt: number;
}

export const RECENT_THREADS_KEY = "xacpx.recent-threads.v1";
export const LOCAL_RECENT_NAMESPACE = "local";

function recentThreadsKey(namespace: string | null): string | null {
  if (!namespace) return null;
  return namespace === LOCAL_RECENT_NAMESPACE
    ? RECENT_THREADS_KEY
    : `${RECENT_THREADS_KEY}.${encodeURIComponent(namespace)}`;
}

function readRecentThreads(namespace: string | null): RecentThread[] {
  const key = recentThreadsKey(namespace);
  if (!key || typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is RecentThread => Boolean(
      entry && typeof entry === "object"
      && typeof (entry as RecentThread).instanceId === "string"
      && typeof (entry as RecentThread).threadId === "string"
      && typeof (entry as RecentThread).title === "string"
      && typeof (entry as RecentThread).openedAt === "number",
    )).slice(0, 12);
  } catch {
    return [];
  }
}

function writeRecentThreads(namespace: string | null, entries: RecentThread[]): void {
  const key = recentThreadsKey(namespace);
  if (!key || typeof localStorage === "undefined") return;
  try { localStorage.setItem(key, JSON.stringify(entries)); } catch { /* storage blocked */ }
}

/** Lightweight sidebar activity, kept without opening a pane. */
export interface ThreadActiveTurn {
  scope: ThreadScope;
  turnId: string;
  startedAt?: string;
  /** Realtime seq used as the activity watermark (send event or turn.started). */
  startedSeq?: number;
  state: Turn["state"];
}

export interface ThreadStoreData {
  panes: Record<string, ThreadPaneState>;
  /** Panes whose ThreadPane is currently mounted, not every cached pane. */
  openScopes: Record<string, boolean>;
  lists: Record<string, ThreadListState>;
  /** First-page fetch status per (instanceId, kind) list group. `listEpochs`
   *  counts attempts for staleness; only `success` here means the page really
   *  settled, which the mobile home needs before deciding anything is empty. */
  listStatus: Record<string, ThreadLoadStatus>;
  /** Explicit instance-discovery settlement; an empty list is only final on `success`. */
  instancesStatus: ThreadLoadStatus;
  /** Monotonic refresh generation per (instanceId, kind) list group. */
  listEpochs: Record<string, number>;
  /** Machine-level pagination cursor per (instanceId, kind) list group. */
  listCursors: Record<string, string>;
  /** Latest realtime seq per composite thread scope, for unread badges. */
  threadSequences: Record<string, number>;
  /** Turns started by this browser, a channel, or a scheduled job. */
  activeTurns: Record<string, ThreadActiveTurn>;
  /** One interactions snapshot per instance, shared by every sidebar row. */
  interactionsByInstance: Record<string, Interaction[]>;
  runtimes: Record<string, ThreadRuntimeState>;
  remoteInstances: RuntimeStatus[];
  instanceNames: Record<string, string>;
  remoteAgents: Record<string, ThreadRemoteAgent[]>;
  workspaces: Record<string, Workspace[]>;
  recentThreads: RecentThread[];
  commands: Record<string, ThreadCommandSummary[]>;
  plugins: PluginManifest[];
  /** Per-instance plugin directory, keyed by confirmed instanceId.
   *  A routed list/set writes only its own cell, so a late result for
   *  instance A can never overwrite instance B's rows. Unscoped calls
   *  keep using the legacy global `plugins` table above. */
  pluginsByInstance: Record<string, PluginManifest[]>;
  /** Instance whose plugin catalogue the UI last loaded, so app-level built-in
   *  activations (settings cards, composer chips) gate on the same instance the
   *  workbench is showing instead of guessing one. `null` = direct-local global.
   *  This is the *last loaded* answer: after a machine switch it still names the
   *  previous machine until the new directory lands, which is why the no-arg
   *  gate read prefers `pluginGateConfirmedInstance` when it is known. */
  pluginGateInstance: string | null;
  /** The machine the workbench is confirmed on right now (its active scope's
   *  instance). The no-arg gate read uses this cell first, so the window
   *  between switching machines and the new directory landing reads the new
   *  machine's not-yet-loaded cell (permissive) instead of gating by the
   *  previous machine's answer. `null` = no confirmed instance yet. */
  pluginGateConfirmedInstance: string | null;
  /** Per-instance "this directory has answered `plugins.list` at least once".
   *  Gating stays permissive until then so the first frame never flashes the
   *  built-in UI away, and a failed refresh keeps the previous frame. The empty
   *  key `""` is the unscoped/global table used in direct-local mode. */
  pluginRegistryLoaded: Record<string, boolean>;
  pluginStates: Record<string, { pluginId: string; enabled: boolean; revision: number }>;
  terminals: Record<string, { generation: string; epoch: number; sequence: number; dataBase64: string }>;
  /** Set when the gateway rejects a call as unauthenticated. */
  authRequired: boolean;
}

/** Events older than this are dropped from a pane. Pagination is the source of
 *  truth; the live buffer only needs to cover what the reader can scroll. */
export const MAX_LIVE_EVENTS = 1_000;

/** Profile ids that are never Agent names: Bot profiles, channel bindings and
 *  internal `namespace:value` handles. */
const OPAQUE_PROFILE_ID = /^(?:pf[_-]|bot[_-]|channel[:_])|:/i;

const emptyEpochs = (): Record<ThreadPaneChannel, number> => ({
  thread: 0,
  timeline: 0,
  queue: 0,
  runs: 0,
  trace: 0,
  members: 0,
  policy: 0,
  interactions: 0,
  switch: 0,
});

function createPane(scope: ThreadScope): ThreadPaneState {
  return {
    key: scopeKey(scope),
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    thread: null,
    loadingThread: false,
    timelineLoading: false,
    timelineLoaded: false,
    timelineRounds: null,
    loadingOlder: false,
    events: [],
    tailSeeded: false,
    hasMore: false,
    nextSeq: undefined,
    clearEpoch: 0,
    revision: 0,
    turns: [],
    queue: [],
    queuePaused: false,
    interactions: [],
    interactionDrafts: {},
    members: [],
    membersLoaded: false,
    membersLoading: false,
    policy: null,
    runs: [],
    runsNextCursor: undefined,
    runDetail: null,
    trace: null,
    switchPending: null,
    switchError: null,
    commandReplies: [],
    error: null,
    timelineError: null,
    epochs: emptyEpochs(),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pluginRpc<T>(client: ThreadClient, name: string, input: unknown, routing?: RpcRouting): Promise<T> {
  return client.pluginRpc<T>(name, input, routing);
}

function commandRpcUnavailable(error: unknown): boolean {
  if (!(error instanceof ThreadRpcError)) return false;
  return error.status === 404
    || error.code === "unknown-rpc"
    || error.code === "invalid-rpc-name"
    || error.code === "not-found";
}

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index === -1) return [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

export function mergeThreadEvent(events: readonly ThreadEvent[], event: ThreadEvent): ThreadEvent[] {
  const index = events.findIndex((entry) => entry.id === event.id);
  const next = events.slice();
  if (index === -1) {
    next.push(event);
  } else {
    next[index] = event;
  }
  next.sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id));
  return next.length > MAX_LIVE_EVENTS ? next.slice(next.length - MAX_LIVE_EVENTS) : next;
}

function mergeThreadEvents(events: readonly ThreadEvent[]): ThreadEvent[] {
  return events.reduce<ThreadEvent[]>((merged, event) => mergeThreadEvent(merged, event), []);
}

function mergeInteraction(interactions: readonly Interaction[], interaction: Interaction): Interaction[] {
  const existing = interactions.find((entry) => entry.id === interaction.id);
  // A legacy-shaped realtime frame must not erase an offered set already
  // read from the scoped list; the offer belongs to the interaction.
  const merged = existing?.availableOutcomes !== undefined && interaction.availableOutcomes === undefined
    ? { ...interaction, availableOutcomes: existing.availableOutcomes }
    : interaction;
  return upsertById(interactions.slice(), merged);
}

function threadListKey(query: ThreadsListInput): string {
  return JSON.stringify([
    query.instanceId ?? null,
    query.kind ?? null,
    query.cursor ?? null,
    query.limit ?? null,
  ]);
}

function threadListGroupKey(instanceId: string | undefined, kind: ThreadKind | undefined): string {
  return JSON.stringify([instanceId ?? null, kind ?? null]);
}

function isTerminalTurnStatus(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "indeterminate";
}

function eventPayload(event: ThreadEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
}

function eventAction(payload: Record<string, unknown>): string | undefined {
  return typeof payload.action === "string" ? payload.action : undefined;
}

function turnStartedEvent(event: ThreadEvent, payload: Record<string, unknown>): boolean {
  const action = eventAction(payload);
  return event.kind === "lifecycle" && (action === "turn.started" || (action === undefined && typeof payload.attemptId === "string"));
}

function threadClearedEvent(event: ThreadEvent, payload: Record<string, unknown>): boolean {
  return event.kind === "lifecycle"
    && (eventAction(payload) === "thread.cleared" || typeof payload.clearEpoch === "number");
}

function hasConversationInEvents(events: readonly ThreadEvent[]): boolean {
  let conversation = false;
  for (const event of events) {
    if (event.kind === "message") conversation = true;
    else if (threadClearedEvent(event, eventPayload(event))) conversation = false;
  }
  return conversation;
}

export interface ThreadRuntimeOptions {
  agent?: string;
  workspace?: string;
  botId?: string;
  /** Bypass caches and re-probe live; otherwise reuse cached results when available. */
  refresh?: boolean;
}

export function createThreadEngine(client: ThreadClient) {
  const data = shallowReactive<ThreadStoreData>({
    panes: shallowReactive<Record<string, ThreadPaneState>>({}),
    openScopes: shallowReactive<Record<string, boolean>>({}),
    lists: shallowReactive<Record<string, ThreadListState>>({}),
    listStatus: shallowReactive<Record<string, ThreadLoadStatus>>({}),
    instancesStatus: "idle",
    listEpochs: shallowReactive<Record<string, number>>({}),
    listCursors: shallowReactive<Record<string, string>>({}),
    threadSequences: shallowReactive<Record<string, number>>({}),
    activeTurns: shallowReactive<Record<string, ThreadActiveTurn>>({}),
    interactionsByInstance: shallowReactive<Record<string, Interaction[]>>({}),
    runtimes: shallowReactive<Record<string, ThreadRuntimeState>>({}),
    remoteInstances: [],
    instanceNames: shallowReactive<Record<string, string>>({}),
    remoteAgents: shallowReactive<Record<string, ThreadRemoteAgent[]>>({}),
    workspaces: shallowReactive<Record<string, Workspace[]>>({}),
    recentThreads: readRecentThreads(LOCAL_RECENT_NAMESPACE),
    commands: shallowReactive<Record<string, ThreadCommandSummary[]>>({}),
    plugins: [],
    pluginsByInstance: shallowReactive<Record<string, PluginManifest[]>>({}),
    pluginGateInstance: null,
    pluginGateConfirmedInstance: null,
    pluginRegistryLoaded: shallowReactive<Record<string, boolean>>({}),
    pluginStates: shallowReactive<Record<string, ThreadStoreData["pluginStates"][string]>>({}),
    terminals: shallowReactive<Record<string, ThreadStoreData["terminals"][string]>>({}),
    authRequired: false,
  });

  const commandLoads = new Map<string, Promise<ThreadCommandSummary[]>>();
  // One queued post-toggle refetch per instance, tagged with the account
  // epoch that queued it (see refreshHotCommands). Consumed in
  // fetchCommands' settle path; cleared on account switch with
  // commandLoads so a stale account can neither delete the new
  // account's in-flight entry nor fire into it.
  const pendingRefreshEpochs = new Map<string, number>();

  /** In-memory per-(executionInstanceId, agent, workspaceId) caches; mirrors
   *  whatever any probe on this machine returned for that target. The backend
   *  keeps its own persisted per-agent cache; `refresh: true` re-probes live. */
  const modelsByAgent = new Map<string, ThreadRuntimeModels>();
  const capabilitiesByAgent = reactive(new Map<string, ThreadRuntimeCapabilities>());
  const capabilitiesLoadingByAgent = reactive(new Map<string, number>());
  const capabilityLoadEpochs = new Map<string, number>();
  const commandLoadingByInstance = reactive(new Map<string, number>());
  function agentCacheKey(executionInstanceId: string, agent: string, workspaceId?: string): string {
    return `${executionInstanceId}\u0000${agent}\u0000${workspaceId ?? ""}`;
  }
  function threadForScope(scope: ThreadScope): Thread | undefined {
    return pane(scope)?.thread
      ?? threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
  }
  /** Cross-pane thread lookup used for parent-Bot identity walks (TOPIC-008
   *  SSOT): any loaded pane wins, then the per-instance lists, then recent. */
  function threadById(instanceId: string, threadId: string): Thread | undefined {
    for (const p of Object.values(data.panes)) {
      if (p.instanceId === instanceId && p.threadId === threadId && p.thread) return p.thread;
    }
    return threadsFor(instanceId).find((entry) => entry.id === threadId);
  }
  /** The Agent this Thread runs, when it has exactly one. A Thread created
   *  from the dialog may carry only its profile id (the Agent name it was
   *  created with), so that id is the fallback once no switch target or
   *  driver is recorded. A group runs several Agents and never picks one. */
  function threadAgentFor(scope: ThreadScope): string | undefined {
    const thread = threadForScope(scope);
    if (!thread) return undefined;
    const explicit = thread.switchTarget?.agent?.trim() || thread.executionDriver?.trim();
    if (explicit) return explicit;
    if (thread.kind !== "session" && thread.kind !== "direct") return undefined;
    const profileId = thread.profileId?.trim();
    if (!profileId) return undefined;
    const known = data.remoteAgents[executionInstanceIdFor(scope)];
    // The machine's Agent list is authoritative the moment it exists, empty or
    // not: an opaque Bot/channel profile id must never probe a nonexistent
    // Agent, and an empty roster means this machine runs none.
    if (known !== undefined) return known.some((entry) => entry.name === profileId) ? profileId : undefined;
    // Cold start: the roster has not landed yet, so an obviously opaque id can
    // still be rejected; anything else is treated as a driver name.
    if (OPAQUE_PROFILE_ID.test(profileId)) return undefined;
    return driverForThread(thread, scope.instanceId);
  }
  /** True when the Thread names no Agent other than the profile id it was
   *  created with, so only the machine's Agent list can confirm that name. */
  function needsAgentRoster(scope: ThreadScope): boolean {
    const thread = threadForScope(scope);
    if (!thread) return false;
    if (thread.switchTarget?.agent?.trim() || thread.executionDriver?.trim()) return false;
    if (thread.kind !== "session" && thread.kind !== "direct") return false;
    return Boolean(thread.profileId?.trim());
  }
  /** Resolve the Agent for a probe, fetching the machine's Agent list first for
   *  a profile-only Thread so a custom Agent name resolves on the first open
   *  and an unknown profile id never asks for a target that does not exist. */
  async function agentForRuntimeTarget(
    scope: ThreadScope,
    executionInstanceId: string,
  ): Promise<string | undefined> {
    if (needsAgentRoster(scope) && data.remoteAgents[executionInstanceId] === undefined) {
      try {
        await loadRemoteAgents(executionInstanceId);
      } catch {
        // A failed roster read leaves the name unproven; the resolver below
        // still refuses obviously opaque ids and only treats a plausible Agent
        // name as a driver, so the `/` menu keeps working on a flaky machine.
      }
    }
    return threadAgentFor(scope);
  }
  function threadWorkspaceFor(scope: ThreadScope): string | undefined {
    return threadForScope(scope)?.workspaceId;
  }
  /** Last known model list for this machine + agent + workspace, if fetched.
   *  A caller without a workspace keeps the legacy most-recent lookup for this
   *  machine + agent; callers with a thread context should pass the workspace. */
  function cachedModelsFor(executionInstanceId: string, agent: string, workspaceId?: string): ThreadRuntimeModels | undefined {
    if (workspaceId !== undefined) return modelsByAgent.get(agentCacheKey(executionInstanceId, agent, workspaceId));
    const prefix = `${executionInstanceId}\u0000${agent}\u0000`;
    let latest: ThreadRuntimeModels | undefined;
    for (const [key, value] of modelsByAgent) {
      if (key.startsWith(prefix)) latest = value;
    }
    return latest;
  }
  /** Last known capabilities (models + efforts + …) for this machine + agent + workspace. */
  function cachedCapabilitiesFor(executionInstanceId: string, agent: string, workspaceId?: string): ThreadRuntimeCapabilities | undefined {
    if (workspaceId !== undefined) return capabilitiesByAgent.get(agentCacheKey(executionInstanceId, agent, workspaceId));
    const prefix = `${executionInstanceId}\u0000${agent}\u0000`;
    let latest: ThreadRuntimeCapabilities | undefined;
    for (const [key, value] of capabilitiesByAgent) {
      if (key.startsWith(prefix)) latest = value;
    }
    return latest;
  }
  function beginCapabilityLoad(cacheKey: string): number {
    const epoch = (capabilityLoadEpochs.get(cacheKey) ?? 0) + 1;
    capabilityLoadEpochs.set(cacheKey, epoch);
    return epoch;
  }
  function canCommitCapabilityLoad(cacheKey: string, requestEpoch: number, account: number): boolean {
    return account === accountEpoch && capabilityLoadEpochs.get(cacheKey) === requestEpoch;
  }
  const interactionLoadEpochs = new Map<string, number>();
  const interactionUpdateSeq = new Map<string, number>();
  const interactionUpdates = new Map<string, Array<{ seq: number; interaction: Interaction }>>();
  /** Reactive so a card re-renders the moment a check settles, fails, or is
   *  retried; the in-flight loads below stay plain because they hold promises. */
  const interactionOfferChecks = reactive<Record<string, Record<string, Exclude<InteractionOfferState, "confirmed">>>>({});
  const interactionOfferLoads = new Map<string, Promise<Interaction[]>>();
  const interactionOfferFollowUps = new Set<string>();
  const turnWorkItems = new Map<string, { started: Set<string>; settled: Set<string> }>();
  const settledTurnIds = new Set<string>();
  const eventListeners = new Set<(event: RealtimeEvent) => void>();
  let recentNamespace: string | null = LOCAL_RECENT_NAMESPACE;
  const recentNamespaceSignal = ref<string | null>(recentNamespace);
  // Bumped whenever the account changes so an in-flight RPC started under the
  // previous account cannot apply its result (or remember its thread) here.
  let accountEpoch = 0;

  let unsubscribe: (() => void) | null = null;
  let unsubscribeReconnect: (() => void) | null = null;
  let unsubscribeUnauthorized: (() => void) | null = null;
  let disposed = false;

  function ensureSubscription(): void {
    if (unsubscribe || disposed) return;
    unsubscribe = client.subscribe(ingest);
    unsubscribeReconnect = client.onReconnect(() => { void resync(); });
    unsubscribeUnauthorized = client.onUnauthorized(() => { data.authRequired = true; });
  }

  /**
   * Start the one realtime subscription without a pane. A cold direct-local
   * `/settings` page lands here through its catalogue request: panes are what
   * normally open the socket, and without them a `plugin.changed` frame from
   * another client has nowhere to land, so the machine cards keep serving the
   * catalogue they loaded with until a refresh. Idempotent via ensureSubscription.
   */
  function ensureRealtime(): void {
    ensureSubscription();
  }

  /**
   * Release the shared subscription when nobody else is listening. A cold
   * settings page opens it on mount (above); on unmount it must not leave a
   * reconnect timer (or a socket) behind. With a workbench mounted, panes
   * and hosts hold `eventListeners`, so this is a no-op there.
   */
  function releaseRealtimeIfIdle(): void {
    if (eventListeners.size > 0) return;
    unsubscribe?.();
    unsubscribe = null;
    unsubscribeReconnect?.();
    unsubscribeReconnect = null;
    unsubscribeUnauthorized?.();
    unsubscribeUnauthorized = null;
  }

  function pane(scope: ThreadScope): ThreadPaneState | undefined {
    return data.panes[scopeKey(scope)];
  }

  function ensurePane(scope: ThreadScope): ThreadPaneState {
    const key = scopeKey(scope);
    const existing = data.panes[key];
    if (existing) return existing;
    ensureSubscription();
    const created = shallowReactive(createPane(scope));
    data.panes[key] = created;
    return created;
  }

  /** Mark a pane as actually mounted by the workbench. Cached panes stay warm
   *  after release, but reconnect replay ignores them. */
  function openPane(scope: ThreadScope): ThreadPaneState {
    const p = ensurePane(scope);
    data.openScopes[p.key] = true;
    return p;
  }

  function closePane(scope: ThreadScope): void {
    delete data.openScopes[scopeKey(scope)];
  }

  function markTurnSettled(turnId: string | undefined): void {
    if (!turnId) return;
    settledTurnIds.delete(turnId);
    settledTurnIds.add(turnId);
    if (settledTurnIds.size <= 1_000) return;
    const oldest = settledTurnIds.values().next().value;
    if (oldest !== undefined) settledTurnIds.delete(oldest);
  }

  function ensureRuntime(executionInstanceId: string): ThreadRuntimeState {
    let runtime = data.runtimes[executionInstanceId];
    if (!runtime) {
      runtime = shallowReactive({
        executionInstanceId,
        modelsLoading: false,
        capabilitiesLoading: false,
        healthLoading: false,
        error: null,
        modelsEpoch: 0,
        capabilitiesEpoch: 0,
        healthEpoch: 0,
      });
      data.runtimes[executionInstanceId] = runtime;
    }
    return runtime;
  }

  function ensureList(query: ThreadsListInput): ThreadListState {
    const key = threadListKey(query);
    let list = data.lists[key];
    if (!list) {
      list = shallowReactive({
        key,
        query: { ...query },
        items: [],
        nextCursor: undefined,
        loading: false,
        error: null,
        epoch: 0,
      });
      data.lists[key] = list;
    }
    return list;
  }

  function replaceListGroup(group: string, keepKey: string): void {
    for (const [key, list] of Object.entries(data.lists)) {
      if (key === keepKey || threadListGroupKey(list.query.instanceId, list.query.kind) !== group) continue;
      delete data.lists[key];
    }
  }

  function threadListEpoch(instanceId: string | undefined, kind: ThreadKind | undefined): number {
    return data.listEpochs[threadListGroupKey(instanceId, kind)] ?? 0;
  }

  function threadListStatus(instanceId: string | undefined, kind: ThreadKind | undefined): ThreadLoadStatus {
    return data.listStatus[threadListGroupKey(instanceId, kind)] ?? "idle";
  }

  function threadListCursor(instanceId: string | undefined, kind: ThreadKind | undefined): string | undefined {
    return data.listCursors[threadListGroupKey(instanceId, kind)];
  }

  function threadSequence(scope: ThreadScope): number {
    return Math.max(data.threadSequences[scopeKey(scope)] ?? 0, pane(scope)?.nextSeq ?? 0);
  }

  function activeTurn(scope: ThreadScope): ThreadActiveTurn | undefined {
    return data.activeTurns[scopeKey(scope)];
  }

  function pendingApprovalCount(scope: ThreadScope): number {
    return (data.interactionsByInstance[scope.instanceId] ?? [])
      .filter((interaction) => interaction.threadId === scope.threadId && interaction.status === "open")
      .length;
  }

  function setPaneTurnState(instanceId: string, threadId: string, turnId: string, state: Turn["state"]): void {
    for (const p of Object.values(data.panes)) {
      if (p.instanceId !== instanceId || p.threadId !== threadId) continue;
      if (!p.turns.some((turn) => turn.id === turnId)) continue;
      p.turns = p.turns.map((turn) => turn.id === turnId ? { ...turn, state } : turn);
    }
  }

  function applyTurnEvent(instanceId: string, event: ThreadEvent): void {
    const scope = { instanceId, threadId: event.threadId };
    const key = scopeKey(scope);
    const payload = eventPayload(event);
    if (threadClearedEvent(event, payload)) {
      delete data.activeTurns[key];
      turnWorkItems.delete(key);
      for (const p of Object.values(data.panes)) {
        if (p.instanceId !== instanceId || p.threadId !== event.threadId) continue;
        p.turns = [];
        p.queue = [];
      }
      return;
    }
    if (event.kind !== "lifecycle") return;

    if (turnStartedEvent(event, payload) && event.turnId) {
      if (settledTurnIds.has(event.turnId)) return;
      const current = data.activeTurns[key];
      const sameTurn = current?.turnId === event.turnId;
      const startedAt = event.createdAt || undefined;
      data.activeTurns[key] = sameTurn
        ? {
          ...current,
          scope,
          startedAt: current.startedAt ?? startedAt,
          startedSeq: current.startedSeq ?? event.seq,
          state: "running",
        }
        : {
          scope,
          turnId: event.turnId,
          ...(startedAt ? { startedAt } : {}),
          startedSeq: event.seq,
          state: "running",
        };
      const items = sameTurn ? turnWorkItems.get(key) ?? { started: new Set<string>(), settled: new Set<string>() } : { started: new Set<string>(), settled: new Set<string>() };
      if (event.workItemId) items.started.add(event.workItemId);
      turnWorkItems.set(key, items);
      setPaneTurnState(instanceId, event.threadId, event.turnId, "running");
      return;
    }

    const action = eventAction(payload);
    const status = typeof payload.turnStatus === "string"
      ? payload.turnStatus
      : typeof payload.status === "string" ? payload.status : undefined;
    const hasTurnTerminal = Object.prototype.hasOwnProperty.call(payload, "turnTerminal")
      && typeof payload.turnTerminal === "boolean";
    if (hasTurnTerminal && payload.turnTerminal === false) return;
    const explicitTerminal = hasTurnTerminal && payload.turnTerminal === true;
    const cancelled = action === "turn.cancelled";
    const terminalAction = action === "turn.settled" || action === "turn.failed";
    const terminalStatus = status !== undefined && isTerminalTurnStatus(status);
    // A running/waiting status is still active; never fall through to the
    // legacy "all observed members settled" heuristic for it.
    if (!explicitTerminal && !cancelled && status !== undefined && !terminalStatus) return;
    const emptyCancel = action === undefined && event.turnId !== undefined && Object.keys(payload).length === 0;
    const marker = explicitTerminal
      || terminalAction
      || terminalStatus
      || cancelled
      || (action === undefined && typeof payload.reason === "string")
      || emptyCancel;
    if (!marker) return;

    const current = data.activeTurns[key];
    if (current && event.turnId && current.turnId !== event.turnId) {
      markTurnSettled(event.turnId);
      return;
    }
    const items = turnWorkItems.get(key);
    if (event.workItemId && items) items.settled.add(event.workItemId);
    const allStartedSettled = !items
      || items.started.size <= 1
      || [...items.started].every((workItemId) => items.settled.has(workItemId));
    const force = explicitTerminal
      || cancelled
      || emptyCancel
      || (action === undefined && typeof payload.reason === "string" && event.workItemId === undefined);
    if (!force && !allStartedSettled) return;

    markTurnSettled(event.turnId);
    delete data.activeTurns[key];
    turnWorkItems.delete(key);
    if (event.turnId) setPaneTurnState(instanceId, event.threadId, event.turnId, "terminal");
  }

  function reconcileActiveFromPaneState(p: ThreadPaneState, useQueue = false, queueAuthoritative = false): void {
    const active = data.activeTurns[p.key];
    if (!active) {
      if (!useQueue) return;
      // PRED-008 R2 B-1: a stale queue response must never resurrect a turn
      // the pane already knows is terminal (WS settled landed first).
      const running = p.queue.find((item) => item.state === "running"
        && p.turns.find((turn) => turn.id === item.turnId)?.state !== "terminal");
      if (running) {
        data.activeTurns[p.key] = {
          scope: { instanceId: p.instanceId, threadId: p.threadId },
          turnId: running.turnId,
          state: "running",
        };
      }
      return;
    }
    const turn = p.turns.find((entry) => entry.id === active.turnId);
    const queueKnown = useQueue && (queueAuthoritative || p.queue.length > 0);
    const queueMatches = p.queue.some((item) => item.turnId === active.turnId);
    if (turn?.state !== "terminal" && !(queueKnown && !queueMatches)) return;
    markTurnSettled(active.turnId);
    delete data.activeTurns[p.key];
    turnWorkItems.delete(p.key);
  }

  function rebuildActiveTurn(p: ThreadPaneState): void {
    delete data.activeTurns[p.key];
    turnWorkItems.delete(p.key);
    for (const event of p.events) applyTurnEvent(p.instanceId, event);
    reconcileActiveFromPaneState(p);
  }

  /** Recover a badge-only active turn after a missed terminal frame without
   *  opening or replaying a full pane. */
  async function refreshActiveTurn(scope: ThreadScope): Promise<void> {
    const key = scopeKey(scope);
    const active = data.activeTurns[key];
    if (!active) return;
    const page = await client.rpc["threads.timeline.get"]({ ...scope, limit: 100 });
    if (data.activeTurns[key]?.turnId !== active.turnId) return;
    for (const event of page.events) {
      const current = data.activeTurns[key];
      if (!current) break;
      const payload = eventPayload(event);
      if (threadClearedEvent(event, payload)) {
        applyTurnEvent(scope.instanceId, event);
        break;
      }
      if (event.kind !== "lifecycle") continue;
      const sameTurn = event.turnId === current.turnId;
      const newerStart = turnStartedEvent(event, payload) && event.seq > (current.startedSeq ?? 0);
      if (!sameTurn && !newerStart) continue;
      applyTurnEvent(scope.instanceId, event);
    }
  }

  function applyInstanceInteractions(instanceId: string, interactions: Interaction[]): void {
    data.interactionsByInstance[instanceId] = interactions;
    for (const p of Object.values(data.panes)) {
      if (p.instanceId !== instanceId) continue;
      p.interactions = interactions.filter((interaction) => interaction.threadId === p.threadId);
      pruneInteractionDrafts(p);
    }
  }

  /** A question the server has explicitly moved out of `open` can never be
   *  answered with the text typed so far, so its draft goes with it —
   *  including when another client or the kernel itself settles the
   *  question. Absence from a snapshot is NOT an ending: the newest-100
   *  interactions.list page can evict an older still-open question, and
   *  treating that absence as settled would silently destroy the typed
   *  text even though the question is still answerable when it returns.
   *  Explicit endings are still pruned wherever they are reported — a
   *  snapshot listing the question as ended, or a realtime update for a
   *  pane that is not on screen. Account switches and pane teardown clear
   *  drafts wholesale on their own paths. */
  function pruneInteractionDrafts(p: ThreadPaneState): void {
    const ended = new Set(
      p.interactions.filter((interaction) => interaction.status !== "open").map((interaction) => interaction.id),
    );
    for (const id of Object.keys(p.interactionDrafts)) {
      if (ended.has(id)) delete p.interactionDrafts[id];
    }
  }

  function applyInteractionUpdate(interaction: Interaction): void {
    const seq = (interactionUpdateSeq.get(interaction.instanceId) ?? 0) + 1;
    interactionUpdateSeq.set(interaction.instanceId, seq);
    const log = interactionUpdates.get(interaction.instanceId) ?? [];
    log.push({ seq, interaction });
    if (log.length > 1_000) log.shift();
    interactionUpdates.set(interaction.instanceId, log);
    const current = data.interactionsByInstance[interaction.instanceId] ?? [];
    data.interactionsByInstance[interaction.instanceId] = mergeInteraction(current, interaction);
    for (const p of Object.values(data.panes)) {
      if (p.instanceId !== interaction.instanceId || p.threadId !== interaction.threadId) continue;
      p.interactions = mergeInteraction(p.interactions, interaction);
      pruneInteractionDrafts(p);
    }
  }

  function offerChecksFor(instanceId: string): Record<string, Exclude<InteractionOfferState, "confirmed">> {
    return interactionOfferChecks[instanceId] ?? (interactionOfferChecks[instanceId] = {});
  }

  function storedInteraction(instanceId: string, interactionId: string): Interaction | undefined {
    return data.interactionsByInstance[instanceId]?.find((entry) => entry.id === interactionId);
  }

  function isPermissionKind(kind: Interaction["kind"]): boolean {
    return kind === "permission" || kind === "approval";
  }

  function interactionOfferState(instanceId: string, interactionId: string): InteractionOfferState {
    if (storedInteraction(instanceId, interactionId)?.availableOutcomes !== undefined) return "confirmed";
    return interactionOfferChecks[instanceId]?.[interactionId] ?? "legacy-unavailable";
  }

  function settleInteractionOfferChecks(instanceId: string, listed: readonly Interaction[]): void {
    const checks = interactionOfferChecks[instanceId];
    if (!checks) return;
    const listedById = new Map(listed.map((entry) => [entry.id, entry]));
    for (const interactionId of Object.keys(checks)) {
      if (checks[interactionId] !== "checking") continue;
      const listedEntry = listedById.get(interactionId);
      const stored = storedInteraction(instanceId, interactionId);
      if (listedEntry?.availableOutcomes !== undefined || stored?.availableOutcomes !== undefined) delete checks[interactionId];
      else if (listedEntry) checks[interactionId] = "legacy-unavailable";
      else if (!stored || stored.status !== "open" || !isPermissionKind(stored.kind)) delete checks[interactionId];
      // Otherwise the snapshot predates a newer frame; it stays checking and
      // the follow-up in requestInteractionOfferCheck reads it again.
    }
  }

  function failInteractionOfferChecks(instanceId: string): void {
    const checks = interactionOfferChecks[instanceId];
    if (!checks) return;
    for (const interactionId of Object.keys(checks)) {
      if (checks[interactionId] !== "checking") continue;
      const stored = storedInteraction(instanceId, interactionId);
      if (stored?.status === "open" && isPermissionKind(stored.kind)) checks[interactionId] = "check-failed";
      else delete checks[interactionId];
    }
  }

  /** One in-flight list per instance: duplicate open frames coalesce onto it,
   *  and a request that arrived while it was in flight is re-read once. */
  function requestInteractionOfferCheck(instanceId: string, interactionId?: string): Promise<Interaction[]> {
    const existing = interactionOfferLoads.get(instanceId);
    if (existing) {
      if (interactionId) interactionOfferFollowUps.add(instanceId);
      return existing;
    }
    const account = accountEpoch;
    let task!: Promise<Interaction[]>;
    task = loadInstanceInteractions(instanceId)
      .then((listed) => {
        if (account === accountEpoch) settleInteractionOfferChecks(instanceId, listed);
        return listed;
      })
      .catch((error: unknown) => {
        if (account === accountEpoch) failInteractionOfferChecks(instanceId);
        throw error;
      })
      .finally(() => {
        if (interactionOfferLoads.get(instanceId) === task) interactionOfferLoads.delete(instanceId);
        if (account !== accountEpoch) return;
        const checks = interactionOfferChecks[instanceId];
        if (!checks) return;
        if (interactionOfferFollowUps.delete(instanceId)) {
          const stillChecking = Object.keys(checks).some((id) => checks[id] === "checking"
            && storedInteraction(instanceId, id)?.availableOutcomes === undefined);
          if (stillChecking) {
            void requestInteractionOfferCheck(instanceId).catch(() => undefined);
            return;
          }
        }
        // Nothing else will read this instance on its own: an offer that is
        // still unconfirmed becomes retryable instead of waiting forever.
        for (const id of Object.keys(checks)) if (checks[id] === "checking") checks[id] = "check-failed";
      });
    interactionOfferLoads.set(instanceId, task);
    return task;
  }

  function beginInteractionOfferCheck(instanceId: string, interactionId: string): void {
    const stored = storedInteraction(instanceId, interactionId);
    if (!stored || stored.status !== "open" || !isPermissionKind(stored.kind) || stored.availableOutcomes !== undefined) return;
    const checks = offerChecksFor(instanceId);
    const current = checks[interactionId];
    // A failed check and a legacy daemon are never retried by a repeated
    // frame: only the reader's explicit retry sends another request.
    if (current === "check-failed" || current === "legacy-unavailable") return;
    if (current !== "checking") checks[interactionId] = "checking";
    void requestInteractionOfferCheck(instanceId, interactionId).catch(() => undefined);
  }

  async function retryInteractionOffer(instanceId: string, interactionId: string): Promise<Interaction[]> {
    const stored = storedInteraction(instanceId, interactionId);
    if (!stored || stored.status !== "open" || stored.availableOutcomes !== undefined) return stored ? [stored] : [];
    offerChecksFor(instanceId)[interactionId] = "checking";
    return requestInteractionOfferCheck(instanceId, interactionId);
  }

  /** The unsent answer text the running dashboard still holds for one question.
   *  Empty when the reader never typed, or once the question has ended. */
  function interactionDraft(scope: ThreadScope, interactionId: string): string {
    return data.panes[scopeKey(scope)]?.interactionDrafts[interactionId] ?? "";
  }

  function setInteractionDraft(scope: ThreadScope, interactionId: string, text: string): void {
    const p = data.panes[scopeKey(scope)];
    if (!p) return;
    if (text) p.interactionDrafts[interactionId] = text;
    else delete p.interactionDrafts[interactionId];
  }

  function rememberThread(thread: Thread, instanceId: string): void {
    for (const list of Object.values(data.lists)) {
      if (list.query.instanceId && list.query.instanceId !== instanceId) continue;
      if (list.query.kind && list.query.kind !== thread.kind) continue;
      const index = list.items.findIndex((item) => item.id === thread.id);
      if (index === -1) {
        list.items = [thread, ...list.items];
      } else {
        const next = list.items.slice();
        next[index] = thread;
        list.items = next;
      }
    }
  }

  function setRecentNamespace(namespace: string | null): void {
    const next = namespace || null;
    if (next === recentNamespace) return;
    recentNamespace = next;
    recentNamespaceSignal.value = next;
    accountEpoch += 1;
    for (const p of Object.values(data.panes)) {
      // A mounted pane stays warm in memory, so every account-owned field must
      // be reset together with its in-flight request generation. Leaving any
      // one of these behind (queue, members, events, attachments) leaks the
      // previous account into a same-scope thread.
      p.thread = null;
      p.loadingThread = false;
      p.timelineLoading = false;
      p.timelineLoaded = false;
      p.loadingOlder = false;
      p.events = [];
      p.tailSeeded = false;
      p.hasMore = false;
      p.nextSeq = undefined;
      p.clearEpoch = 0;
      p.revision = 0;
      p.turns = [];
      p.queue = [];
      p.interactions = [];
      p.interactionDrafts = {};
      p.members = [];
      p.membersLoaded = false;
      p.membersLoading = false;
      p.policy = null;
      p.runs = [];
      p.runsNextCursor = undefined;
      p.runDetail = null;
      p.trace = null;
      p.switchPending = null;
      p.switchError = null;
      p.commandReplies = [];
      p.error = null;
      p.timelineError = null;
      for (const channel of Object.keys(p.epochs) as ThreadPaneChannel[]) p.epochs[channel] += 1;
    }
    data.recentThreads = next ? readRecentThreads(next) : [];
    // Sidebar indexes are account-scoped too: no active turn, unread sequence,
    // interaction snapshot or paginated page may survive an account switch.
    data.activeTurns = {};
    data.interactionsByInstance = {};
    data.threadSequences = {};
    data.listEpochs = {};
    data.listCursors = {};
    data.listStatus = {};
    data.instancesStatus = "idle";
    data.lists = {};
    interactionLoadEpochs.clear();
    interactionUpdateSeq.clear();
    interactionUpdates.clear();
    for (const instanceId of Object.keys(interactionOfferChecks)) delete interactionOfferChecks[instanceId];
    interactionOfferLoads.clear();
    interactionOfferFollowUps.clear();
    turnWorkItems.clear();
    settledTurnIds.clear();
    // In-place clear: replacing the record with a plain {} would drop
    // its shallow reactivity, and later catalog fills would stop
    // re-rendering mounted consumers (the pane menu computed).
    for (const key of Object.keys(data.commands)) delete data.commands[key];
    commandLoads.clear();
    pendingRefreshEpochs.clear();
    capabilitiesByAgent.clear();
    capabilitiesLoadingByAgent.clear();
    capabilityLoadEpochs.clear();
    commandLoadingByInstance.clear();
    // The per-instance plugin directory is account-owned too.
    // Clear in place: `data` is shallow-reactive, so replacing the
    // record with a plain {} would stop later cell writes from
    // triggering renders in mounted panels.
    for (const key of Object.keys(data.pluginsByInstance)) delete data.pluginsByInstance[key];
    for (const key of Object.keys(data.pluginRegistryLoaded)) delete data.pluginRegistryLoaded[key];
    for (const runtime of Object.values(data.runtimes)) {
      // Commands/skills are projected from the authenticated runtime target.
      runtime.capabilities = undefined;
      runtime.capabilitiesLoading = false;
      runtime.capabilitiesEpoch += 1;
    }
  }

  function rememberRecentThread(scope: ThreadScope, thread?: Thread, expectedEpoch?: number): void {
    if (!recentNamespace) return;
    if (expectedEpoch !== undefined && expectedEpoch !== accountEpoch) return;
    const known = thread ?? pane(scope)?.thread ?? threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
    const previous = data.recentThreads.find((entry) => entry.instanceId === scope.instanceId && entry.threadId === scope.threadId);
    const next: RecentThread = {
      instanceId: scope.instanceId,
      threadId: scope.threadId,
      title: known?.title || previous?.title || scope.threadId,
      kind: known?.kind ?? previous?.kind ?? "session",
      ...(known?.executionDriver ?? previous?.driver ? { driver: known?.executionDriver ?? previous?.driver } : {}),
      openedAt: Date.now(),
    };
    data.recentThreads = [next, ...data.recentThreads.filter((entry) => !(
      entry.instanceId === scope.instanceId && entry.threadId === scope.threadId
    ))].slice(0, 12);
    writeRecentThreads(recentNamespace, data.recentThreads);
  }

  function forgetThread(scope: ThreadScope): void {
    for (const list of Object.values(data.lists)) {
      if (list.query.instanceId && list.query.instanceId !== scope.instanceId) continue;
      list.items = list.items.filter((thread) => thread.id !== scope.threadId);
    }
  }

  function applyThread(p: ThreadPaneState, thread: Thread): void {
    const hasConversation = thread.hasConversation ?? p.thread?.hasConversation;
    p.thread = hasConversation === undefined ? thread : { ...thread, hasConversation };
    p.revision = thread.revision;
    p.clearEpoch = thread.clearEpoch;
    rememberThread(thread, p.instanceId);
    const recent = data.recentThreads.find((entry) => entry.instanceId === p.instanceId && entry.threadId === p.threadId);
    if (recent && (recent.title !== thread.title || recent.kind !== thread.kind || recent.driver !== thread.executionDriver)) {
      rememberRecentThread({ instanceId: p.instanceId, threadId: p.threadId }, thread);
    }
  }

  function executionInstanceIdFor(scope: ThreadScope): string {
    return pane(scope)?.thread?.executionInstanceId ?? scope.instanceId;
  }

  /** Resolve the brand driver for a Thread even when the runtime has not reported
   *  executionDriver yet: the switch target (or profile) is the agent the user picked. */
  function driverForThread(thread: Thread | null | undefined, instanceId?: string): string | undefined {
    if (!thread) return undefined;
    const executionDriver = thread.executionDriver?.trim();
    if (executionDriver) return executionDriver;
    const agentName = (thread.switchTarget?.agent ?? thread.profileId)?.trim();
    if (!agentName) return undefined;
    const executionInstanceId = thread.executionInstanceId ?? instanceId;
    const agent = executionInstanceId
      ? data.remoteAgents[executionInstanceId]?.find((entry) => entry.name === agentName)
      : undefined;
    return agent?.driver?.trim() || agentName;
  }

  function driverFor(scope: ThreadScope): string | undefined {
    const thread = pane(scope)?.thread
      ?? threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
    return driverForThread(thread, scope.instanceId);
  }

  function modelsFor(scope: ThreadScope): ThreadRuntimeModels {
    return data.runtimes[executionInstanceIdFor(scope)]?.models ?? [];
  }

  function capabilitiesFor(scope: ThreadScope, agentOverride?: string): ThreadRuntimeCapabilities | undefined {
    const executionInstanceId = executionInstanceIdFor(scope);
    const agent = agentOverride !== undefined ? agentOverride : threadAgentFor(scope);
    const workspace = threadWorkspaceFor(scope);
    // Agents and workspaces are separate caches: a selected Agent or another
    // project's skills must never inherit the first target's catalog.
    if (agent) return capabilitiesByAgent.get(agentCacheKey(executionInstanceId, agent, workspace));
    return agentOverride === undefined ? data.runtimes[executionInstanceId]?.capabilities : undefined;
  }

  function capabilitiesLoadingFor(scope: ThreadScope, agentOverride?: string): boolean {
    const executionInstanceId = executionInstanceIdFor(scope);
    const agent = agentOverride !== undefined ? agentOverride : threadAgentFor(scope);
    if (!agent) return agentOverride === undefined ? Boolean(data.runtimes[executionInstanceId]?.capabilitiesLoading) : false;
    return (capabilitiesLoadingByAgent.get(agentCacheKey(executionInstanceId, agent, threadWorkspaceFor(scope))) ?? 0) > 0;
  }

  function commandsLoadingFor(instanceId: string): boolean {
    return (commandLoadingByInstance.get(instanceId) ?? 0) > 0;
  }

  type PromptAgentCommand = { name: string; description?: string; hasInput?: boolean; kind?: "skill" | "command" };

  function normalizePromptCommands(raw: unknown[]): PromptAgentCommand[] {
    const commands = new Map<string, PromptAgentCommand>();
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const value = entry as Record<string, unknown>;
      if (typeof value.name !== "string") continue;
      const name = value.name.trim();
      if (!name) continue;
      const command: PromptAgentCommand = { name };
      if (typeof value.description === "string") command.description = value.description;
      if (typeof value.hasInput === "boolean") command.hasInput = value.hasInput;
      if (value.kind === "skill" || value.kind === "command") command.kind = value.kind;
      const key = name.toLowerCase();
      const existing = commands.get(key);
      if (existing) {
        if (existing.description === undefined && command.description !== undefined) existing.description = command.description;
        if (existing.hasInput === undefined && command.hasInput !== undefined) existing.hasInput = command.hasInput;
        if (existing.kind === undefined && command.kind !== undefined) existing.kind = command.kind;
        continue;
      }
      commands.set(key, command);
    }
    return [...commands.values()];
  }

  function commandListSignature(list: unknown[]): string {
    return JSON.stringify(list.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const value = entry as Record<string, unknown>;
      return [value.name, value.description, value.hasInput, value.kind];
    }));
  }

  /** Adopt a `prompt.commands` trace directly into the cached capabilities,
   *  preserving models/efforts; repeated identical frames do not touch the
   *  reactive cache or trigger a full models/efforts re-probe. */
  function applyPromptCommandsToCache(scope: ThreadScope, raw: unknown[]): boolean {
    const agent = threadAgentFor(scope);
    if (!agent) return false;
    const executionInstanceId = executionInstanceIdFor(scope);
    const cacheKey = agentCacheKey(executionInstanceId, agent, threadWorkspaceFor(scope));
    const existing = capabilitiesByAgent.get(cacheKey);
    if (!existing) return false;
    const normalized = normalizePromptCommands(raw);
    const record = existing.commands && typeof existing.commands === "object" && !Array.isArray(existing.commands)
      ? existing.commands as Record<string, JsonValue>
      : undefined;
    const field: "items" | "commands" = Array.isArray(record?.items)
      ? "items"
      : Array.isArray(record?.commands) ? "commands" : "items";
    const currentList = record?.[field];
    if (Array.isArray(currentList) && commandListSignature(currentList) === commandListSignature(normalized)) return true;
    const updated: ThreadRuntimeCapabilities = {
      ...existing,
      commands: { ...(record ?? {}), [field]: normalized as unknown as JsonValue },
    };
    capabilitiesByAgent.set(cacheKey, updated);
    const runtime = data.runtimes[executionInstanceId];
    if (runtime?.capabilities === existing) runtime.capabilities = updated;
    return true;
  }

  function workspacesFor(scope: ThreadScope): Workspace[] {
    const publicWorkspaces = data.workspaces[executionInstanceIdFor(scope)] ?? [];
    const thread = pane(scope)?.thread
      ?? threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
    const settings = typeof thread?.settings === "object" && thread.settings !== null && !Array.isArray(thread.settings)
      ? thread.settings as Record<string, unknown>
      : {};
    const botWorkspace = typeof settings.botWorkspace === "object" && settings.botWorkspace !== null && !Array.isArray(settings.botWorkspace)
      ? settings.botWorkspace as Record<string, unknown>
      : {};
    if (botWorkspace.managed !== true
      || typeof botWorkspace.workspaceId !== "string"
      || typeof botWorkspace.path !== "string") {
      return publicWorkspaces;
    }
    const id = botWorkspace.workspaceId;
    if (publicWorkspaces.some((workspace) => workspace.id === id)) return publicWorkspaces;
    const dedicated: Workspace = {
      id,
      name: typeof botWorkspace.name === "string" && botWorkspace.name ? botWorkspace.name : id,
      cwd: botWorkspace.path,
      kind: "dedicated",
      status: "active",
      revision: thread?.revision ?? 0,
      createdAt: thread?.createdAt ?? "1970-01-01T00:00:00.000Z",
      updatedAt: thread?.updatedAt ?? "1970-01-01T00:00:00.000Z",
    };
    return [...publicWorkspaces, dedicated];
  }

  function remoteAgentsFor(executionInstanceId: string): ThreadRemoteAgent[] {
    return data.remoteAgents[executionInstanceId] ?? [];
  }

  function instanceNameFor(instanceId: string): string {
    return data.instanceNames[instanceId] ?? instanceId;
  }

  /** Every Thread already cached for an instance, deduped across list queries. */
  function threadsFor(instanceId: string): Thread[] {
    const seen = new Set<string>();
    const threads: Thread[] = [];
    for (const list of Object.values(data.lists)) {
      if (list.query.instanceId !== instanceId) continue;
      for (const thread of list.items) {
        if (seen.has(thread.id)) continue;
        seen.add(thread.id);
        threads.push(thread);
      }
    }
    return threads.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** Authoritative sidebar source: only the explicit kind pages, never the
   *  CommandPalette's no-kind search cache. */
  function threadsForKinds(instanceId: string, kinds: readonly ThreadKind[]): Thread[] {
    const allowed = new Set(kinds);
    const seen = new Set<string>();
    const threads: Thread[] = [];
    for (const list of Object.values(data.lists)) {
      if (list.query.instanceId !== instanceId || !list.query.kind || !allowed.has(list.query.kind)) continue;
      for (const thread of list.items) {
        if (seen.has(thread.id)) continue;
        seen.add(thread.id);
        threads.push(thread);
      }
    }
    return threads.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  function workspacesForInstance(instanceId: string, executionInstanceId = instanceId): Workspace[] {
    return data.workspaces[executionInstanceId] ?? data.workspaces[instanceId] ?? [];
  }

  function ingest(event: RealtimeEvent, sourceInstanceId?: string): void {
    for (const listener of eventListeners) listener(event);
    if (event.type === "thread.event") {
      const key = scopeKey({ instanceId: event.instanceId, threadId: event.threadId });
      data.threadSequences[key] = Math.max(data.threadSequences[key] ?? 0, event.seq);
      const commandUpdates = new Map<string, { scope: ThreadScope; commands: unknown }>();
      for (const p of Object.values(data.panes)) {
        if (p.instanceId !== event.instanceId || p.threadId !== event.threadId) continue;
        p.events = mergeThreadEvent(p.events, event.event);
        p.nextSeq = Math.max(p.nextSeq ?? 0, event.seq);
        if (p.thread) p.thread = { ...p.thread, nextSeq: Math.max(p.thread.nextSeq, event.seq) };
        const stream = event.event.kind === "trace"
          ? (event.event.payload as { stream?: { type?: unknown; commands?: unknown } } | null)?.stream
          : undefined;
        if (stream?.type === "prompt.commands" && p.thread) {
          commandUpdates.set(scopeKey({ instanceId: p.instanceId, threadId: p.threadId }), {
            scope: { instanceId: p.instanceId, threadId: p.threadId },
            commands: stream.commands,
          });
        }
        if (event.event.kind === "lifecycle" && (event.event.payload as { action?: unknown } | null)?.action === "thread.cleared") {
          // The epoch changed server-side: the old timeline and its cached tail
          // belong to the previous epoch. Cancel any page still in flight so it
          // cannot paint those events back.
          const clearEpoch = (event.event.payload as { clearEpoch?: unknown } | null)?.clearEpoch;
          p.epochs.timeline += 1;
          p.timelineLoading = false;
          p.loadingOlder = false;
          p.events = [];
          p.timelineLoaded = true;
          p.hasMore = false;
          p.tailSeeded = false;
          p.nextSeq = Math.max(p.nextSeq ?? 0, event.seq);
          if (typeof clearEpoch === "number") p.clearEpoch = clearEpoch;
          if (p.thread) p.thread = { ...p.thread, hasConversation: false };
          void dropTailCache(recentNamespace, p.instanceId, p.threadId);
        } else if (event.event.kind === "message" && p.thread?.hasConversation !== true && p.thread) {
          p.thread = { ...p.thread, hasConversation: true };
        } else if (event.event.kind === "lifecycle" && ["thread.updated", "thread.archived", "thread.restored"].includes((event.event.payload as { action?: unknown } | null)?.action as string)) {
          // TOPIC-008 live metadata sync: another client (or the auto-title
          // engine) renamed / archived / restored this thread. Merge the
          // authoritative fields into the pane + lists in the same frame so
          // Header / Tab / Sidebar / TopicSwitcher follow without a reload.
          // Revision-guarded: a stale frame never overwrites a newer title.
          const payload = event.event.payload as { action?: unknown; detail?: Record<string, unknown> } | null;
          const action = payload?.action as string;
          const detail = payload?.detail ?? {};
          const incomingRevision = typeof detail.revision === "number" ? detail.revision : undefined;
          const current = p.thread;
          const stale = incomingRevision !== undefined && current != null && incomingRevision < current.revision;
          if (!stale && current) {
            const title = typeof detail.title === "string" && detail.title ? detail.title : current.title;
            const status = action === "thread.archived" ? "archived" : action === "thread.restored" ? "active" : current.status;
            const settings = detail.settings && typeof detail.settings === "object" && !Array.isArray(detail.settings)
              ? { ...(current.settings ?? {}), ...(detail.settings as Record<string, unknown>) }
              : current.settings;
            // A landed title clears any locally-known auto-title marker so
            // placeholder rendering (Header/Tab) releases the same frame.
            const policy = (() => {
              const record = current.policy && typeof current.policy === "object" ? { ...(current.policy as Record<string, unknown>) } : undefined;
              if (record && "autoTitle" in record && action === "thread.updated" && typeof detail.title === "string") delete record.autoTitle;
              return record as Thread["policy"] | undefined;
            })();
            const merged: Thread = {
              ...current,
              title,
              status: status as Thread["status"],
              ...(incomingRevision !== undefined ? { revision: incomingRevision } : {}),
              ...(settings ? { settings } : {}),
              ...(policy ? { policy } : {}),
            };
            p.thread = merged;
            if (incomingRevision !== undefined) p.revision = incomingRevision;
            rememberThread(merged, p.instanceId);
          } else if (!stale) {
            // No pane thread yet: still refresh list rows so sidebar/topic
            // surfaces converge (rememberThread inserts when absent).
            rememberThread({
              id: event.threadId,
              kind: "session",
              title: typeof detail.title === "string" ? detail.title : event.threadId,
              status: action === "thread.archived" ? "archived" : "active",
              clearEpoch: 0,
              nextSeq: event.seq,
              revision: incomingRevision ?? 0,
              createdAt: "",
              updatedAt: "",
            } as Thread, event.instanceId);
          }
        } else if (event.event.kind === "lifecycle" && ["queue.reordered", "queue.paused", "queue.resumed", "queue.merged"].includes((event.event.payload as { action?: unknown } | null)?.action as string)) {
          // Another client reordered/paused/resumed the queue: refresh from
          // the server so order, indices, movable set, and paused state
          // stay authoritative here too.
          void loadQueue({ instanceId: p.instanceId, threadId: p.threadId }).catch(() => undefined);
        }
      }
      applyTurnEvent(event.instanceId, event.event);
      for (const update of commandUpdates.values()) {
        if (Array.isArray(update.commands)) {
          if (applyPromptCommandsToCache(update.scope, update.commands)) continue;
          // No cached capabilities yet: fall back to a normal probe (not a
          // forced models/efforts refresh) so the first catalog still lands.
          void loadCapabilities(update.scope).catch(() => undefined);
        } else {
          void loadCapabilities(update.scope, { refresh: true }).catch(() => undefined);
        }
      }
      return;
    }
    if (event.type === "interaction.updated") {
      applyInteractionUpdate(event.interaction);
      // Legacy-shaped realtime frames carry no offered set. For an open
      // permission, confirm it from the instance-scoped list the pane and
      // inbox already use; duplicate frames for an instance whose check is
      // in flight coalesce onto that one request.
      if (event.interaction.status === "open" && isPermissionKind(event.interaction.kind)) {
        beginInteractionOfferCheck(event.interaction.instanceId, event.interaction.id);
      }
      return;
    }
    if (event.type === "runtime.status") {
      const status = event.status;
      const name = runtimeInstanceName(status);
      if (name) data.instanceNames[status.instanceId] = name;
      const previous = data.remoteInstances.find((entry) => entry.instanceId === status.instanceId);
      // The daemon's unscoped status frame carries no connector capabilities.
      // Preserve the last hub-discovered list across offline/online edges so a
      // restart does not look like a machine that lost team support.
      const merged = previous && previous.capabilities.length > 0 && status.capabilities.length === 0
        ? { ...status, capabilities: [...previous.capabilities] }
        : status;
      const list = data.remoteInstances.filter((entry) => entry.instanceId !== status.instanceId);
      data.remoteInstances = [...list, merged];
      const runtime = ensureRuntime(status.instanceId);
      if (runtime.driver !== status.driver) {
        runtime.models = undefined;
        runtime.capabilities = undefined;
      }
      runtime.driver = status.driver;
      runtime.health = status;
      return;
    }
    if (event.type === "plugin.changed") {
      // Trusted attribution (Hub-authenticated source instance, delivered
      // only to relay browsers that opted in on the socket): refresh only
      // that instance's confirmed cell. Never write the global table or
      // pluginStates from an attributed relay event, and never compare
      // revision across machines.
      // Attribution arrives only as the transport's second argument from
      // the Hub-wrapped envelope; the event body itself is never read for a
      // source (its strict schema carries no instanceId).
      const attributed = sourceInstanceId;
      if (attributed && confirmedHostMode.value !== "local") {
        const cell = data.pluginsByInstance[attributed];
        if (cell) {
          data.pluginsByInstance[attributed] = cell.map((plugin) => plugin.id === event.pluginId
            ? { ...plugin, enabled: event.enabled, revision: event.revision }
            : plugin);
        }
        // The toggle completed before this event: refresh that instance's
        // hot slash-command catalog (a cold one stays on-demand).
        refreshHotCommands(attributed);
        return;
      }
      // No source: in confirmed relay mode this is not any instance's fact
      // (old Hub / old daemon). Drop it; list/resync remains authoritative.
      if (!attributed && confirmedHostMode.value === "relay") return;
      // Direct-local (and not-yet-confirmed) frames keep the legacy live
      // global semantics exactly as before.
      data.pluginStates[event.pluginId] = {
        pluginId: event.pluginId,
        enabled: event.enabled,
        revision: event.revision,
      };
      // `data` is shallowReactive: replacing the array (not mutating an
      // element in place) is what re-runs consumers reading `data.plugins`
      // (machine cards, the app-level built-in gate) — a cold settings page
      // with no workbench pane mounted depends on this to drop or restore
      // the card without a refresh.
      data.plugins = data.plugins.map((plugin) => plugin.id === event.pluginId
        ? { ...plugin, enabled: event.enabled, revision: event.revision }
        : plugin);
      // Direct-local: refresh the hot catalogs of the instances this
      // browser serves (normally the one local instance), including an
      // instance whose first catalog fetch is still in flight (its
      // refresh chains after that fetch settles).
      for (const instanceId of new Set([...Object.keys(data.commands), ...commandLoads.keys()])) {
        refreshHotCommands(instanceId);
      }
      return;
    }
    if (event.type === "terminal.output") {
      data.terminals[event.terminalId] = {
        generation: event.generation,
        epoch: event.epoch,
        sequence: event.sequence,
        dataBase64: event.dataBase64,
      };
    }
  }

  function subscribe(listener: (event: RealtimeEvent) => void): () => void {
    ensureSubscription();
    eventListeners.add(listener);
    return () => { eventListeners.delete(listener); };
  }

  function onReconnect(listener: () => void): () => void {
    ensureSubscription();
    return client.onReconnect(listener);
  }

  function onConnectionState(listener: (state: ConnectionLifecycleState) => void): () => void {
    ensureSubscription();
    return client.onConnectionState(listener);
  }

  function rpc<T = unknown>(name: string, input: unknown = {}, routing?: RpcRouting): Promise<T> {
    return pluginRpc<T>(client, name, input, routing);
  }

  async function loadThread(scope: ThreadScope): Promise<Thread> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.thread;
    const account = accountEpoch;
    p.loadingThread = true;
    p.error = null;
    try {
      const result = await client.rpc["threads.get"]({ ...scope });
      if (p.epochs.thread === epoch && account === accountEpoch) applyThread(p, result.thread);
      return result.thread;
    } catch (error) {
      if (p.epochs.thread === epoch && account === accountEpoch) p.error = errorMessage(error);
      throw error;
    } finally {
      if (p.epochs.thread === epoch) p.loadingThread = false;
    }
  }

  async function loadThreads(query: ThreadsListInput = {}): Promise<ThreadsListPage> {
    ensureSubscription();
    const group = threadListGroupKey(query.instanceId, query.kind);
    const cursor = query.cursor;
    if (!cursor) {
      data.listEpochs[group] = (data.listEpochs[group] ?? 0) + 1;
      // A confirmed page stays confirmed while a background refresh is in flight:
      // an empty home must not drop back to the loading list shell and return.
      if (data.listStatus[group] !== "success") data.listStatus[group] = "loading";
    }
    const epoch = data.listEpochs[group] ?? 0;
    const list = ensureList(query);
    const listEpoch = ++list.epoch;
    const account = accountEpoch;
    list.loading = true;
    list.error = null;
    try {
      const page = await client.rpc["threads.list"]({ ...query });
      if (data.listEpochs[group] === epoch && list.epoch === listEpoch && account === accountEpoch) {
        if (!cursor) replaceListGroup(group, list.key);
        list.items = page.items;
        list.nextCursor = page.nextCursor;
        if (page.nextCursor) data.listCursors[group] = page.nextCursor;
        else delete data.listCursors[group];
        if (!cursor) data.listStatus[group] = "success";
      }
      return page;
    } catch (error) {
      if (data.listEpochs[group] === epoch && list.epoch === listEpoch && account === accountEpoch) list.error = errorMessage(error);
      if (!cursor && data.listEpochs[group] === epoch && list.epoch === listEpoch && account === accountEpoch) {
        data.listStatus[group] = "failed";
      }
      throw error;
    } finally {
      if (data.listEpochs[group] === epoch && list.epoch === listEpoch) list.loading = false;
    }
  }

  async function createThread(input: CoreRpcInput<"threads.create">): Promise<Thread> {
    const account = accountEpoch;
    const result = await client.rpc["threads.create"](input);
    if (account === accountEpoch) rememberThread(result.thread, input.instanceId);
    return result.thread;
  }

  async function updateThread(scope: ThreadScope, draft: ThreadUpdateDraft): Promise<Thread> {
    const p = ensurePane(scope);
    const account = accountEpoch;
    const result = await client.rpc["threads.update"]({ ...scope, ...draft });
    if (account === accountEpoch) applyThread(p, result.thread);
    return result.thread;
  }

  async function archiveThread(
    scope: ThreadScope,
    archived: boolean,
    expectedRevision?: number,
  ): Promise<Thread> {
    const p = ensurePane(scope);
    const account = accountEpoch;
    const result = await client.rpc["threads.archive"]({
      ...scope,
      archived,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    });
    if (account === accountEpoch) applyThread(p, result.thread);
    return result.thread;
  }

  async function deleteThread(
    scope: ThreadScope,
    mode: "detach" | "delete",
    expectedRevision?: number,
  ): Promise<void> {
    const p = ensurePane(scope);
    const namespace = recentNamespace;
    const account = accountEpoch;
    await client.rpc["threads.delete"]({
      ...scope,
      mode,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    });
    void dropTailCache(namespace, scope.instanceId, scope.threadId);
    if (account !== accountEpoch) return;
    delete data.panes[p.key];
    delete data.openScopes[p.key];
    forgetThread(scope);
    data.recentThreads = data.recentThreads.filter((entry) => !(
      entry.instanceId === scope.instanceId && entry.threadId === scope.threadId
    ));
    writeRecentThreads(recentNamespace, data.recentThreads);
  }

  async function forkThread(scope: ThreadScope, draft: ThreadForkDraft = {}): Promise<Thread> {
    const account = accountEpoch;
    const result = await client.rpc["threads.fork"]({ ...scope, ...draft });
    if (account === accountEpoch) rememberThread(result.thread, scope.instanceId);
    return result.thread;
  }

  async function clearThread(scope: ThreadScope): Promise<Thread> {
    const p = ensurePane(scope);
    const namespace = recentNamespace;
    const account = accountEpoch;
    // The Wave 3A contract intentionally has no separate clear RPC; the
    // open-ended update settings seam carries the clear intent until Wave 2B
    // gives it a dedicated operation.
    const result = await client.rpc["threads.update"]({ ...scope, settings: { clear: true } });
    void dropTailCache(namespace, scope.instanceId, scope.threadId);
    if (account !== accountEpoch) return result.thread;
    applyThread(p, result.thread);
    p.events = [];
    p.timelineLoaded = true;
    p.commandReplies = [];
    p.hasMore = false;
    p.tailSeeded = false;
    p.nextSeq = undefined;
    p.clearEpoch = result.thread.clearEpoch;
    const key = scopeKey(scope);
    markTurnSettled(data.activeTurns[key]?.turnId);
    delete data.activeTurns[key];
    return result.thread;
  }

  /**
   * Page backwards until `rounds` whole conversation rounds are in hand.
   *
   * The caller asks for rounds, not events: an agent turn can emit hundreds of
   * trace frames, so a single fixed page can stop inside the newest turn. Each
   * page is capped at the protocol maximum, the loop stops at the requested
   * round count, at the start of history, or at the safety page cap, and the
   * result is trimmed to begin on a round boundary so no turn is cut in half.
   */
  async function loadRoundPages(
    scope: ThreadScope,
    rounds: number,
    beforeSeq?: number,
  ): Promise<{ events: ThreadEvent[]; hasMore: boolean; nextSeq?: number; clearEpoch: number; revision: number }> {
    const collected: ThreadEvent[] = [];
    let cursor = beforeSeq;
    let hasMore = false;
    let nextSeq: number | undefined;
    let clearEpoch = 0;
    let revision = 0;
    for (let pageIndex = 0; pageIndex < TIMELINE_MAX_PAGES; pageIndex += 1) {
      const page = await client.rpc["threads.timeline.get"]({
        ...scope,
        limit: TIMELINE_PAGE_EVENTS,
        ...(cursor !== undefined ? { beforeSeq: cursor } : {}),
      });
      collected.unshift(...page.events);
      hasMore = page.hasMore;
      nextSeq = page.nextSeq;
      clearEpoch = page.clearEpoch;
      revision = page.revision;
      if (countRounds(collected) >= rounds || !page.hasMore) break;
      const oldest = page.events[0]?.seq;
      if (oldest === undefined) break;
      cursor = oldest;
    }
    const events = trimToRounds(collected, rounds);
    // A trimmed head means history above it was fetched and dropped, so the
    // pane may still page older even when the last page reported no more.
    const trimmed = events.length < collected.length;
    return { events, hasMore: hasMore || trimmed, ...(nextSeq !== undefined ? { nextSeq } : {}), clearEpoch, revision };
  }

  /** Load a promoted side-chat fork from its first round instead of the
   *  default three-round opening window (up to the live timeline window cap),
   *  and refresh only that pane if it is already warm. Longer histories keep
   *  their load-earlier control. */
  function revealAllHistory(scope: ThreadScope): void {
    const p = ensurePane(scope);
    p.timelineRounds = Number.POSITIVE_INFINITY;
    if (p.timelineLoaded) void loadTimeline(scope).catch(() => undefined);
  }

  async function loadTimeline(scope: ThreadScope, options: { rounds?: number } = {}): Promise<ThreadTimelinePage> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.timeline;
    const namespace = recentNamespace;
    const account = accountEpoch;
    const baselineIds = new Set(p.events.map((event) => event.id));
    p.timelineLoading = true;
    p.timelineError = null;
    // Paint the cached tail immediately; the authoritative page below decides
    // whether it survives (same clearEpoch) or is discarded.
    const seeded: Promise<{ events: ThreadEvent[]; clearEpoch: number } | null> = p.events.length === 0 && namespace
      ? readTailCache(namespace, scope.instanceId, scope.threadId, p.thread?.clearEpoch).then((cached) => {
          if (!cached || account !== accountEpoch || p.epochs.timeline !== epoch || p.events.length > 0) return null;
          p.events = cached.events;
          p.tailSeeded = true;
          return { events: cached.events, clearEpoch: cached.clearEpoch };
        })
      : Promise.resolve(null);
    try {
      const page = await loadRoundPages(scope, options.rounds ?? p.timelineRounds ?? TIMELINE_DEFAULT_ROUNDS);
      const cache = await seeded;
      if (account === accountEpoch && p.epochs.timeline === epoch) {
        // A live event can land while this page is in flight; keep it instead
        // of letting the older page erase the newer frame.
        const seededIds = new Set(cache?.events.map((event) => event.id) ?? []);
        const live = p.events.filter((event) => !baselineIds.has(event.id) && !seededIds.has(event.id));
        // The authoritative page replaces the previous timeline: a cached or
        // earlier event the server no longer returns was deleted or cleared and
        // must not survive. Events that arrived while the page was in flight are
        // kept. This makes reconciliation atomic instead of a growing union.
        p.events = mergeThreadEvents([...page.events, ...live]);
        p.timelineLoaded = true;
        p.hasMore = page.hasMore;
        p.nextSeq = Math.max(page.nextSeq ?? 0, ...p.events.map((event) => event.seq));
        p.clearEpoch = page.clearEpoch;
        p.revision = page.revision;
        if (p.thread && page.clearEpoch > p.thread.clearEpoch) {
          // The timeline epoch jump is authoritative: a clear happened while
          // this pane was away. Re-read thread detail instead of guessing from
          // a paginated event page, and drop the stale conversation flag now.
          p.thread = { ...p.thread, clearEpoch: page.clearEpoch, hasConversation: false };
          void loadThread(scope).catch(() => undefined);
        } else if (p.thread && p.thread.hasConversation === undefined && hasConversationInEvents(p.events)) {
          p.thread = { ...p.thread, hasConversation: true };
        }
        rebuildActiveTurn(p);
        p.tailSeeded = false;
        void writeTailCache(namespace, scope.instanceId, scope.threadId, p.events, page.clearEpoch);
      }
      return page;
    } catch (error) {
      if (p.epochs.timeline === epoch && account === accountEpoch) p.timelineError = errorMessage(error);
      throw error;
    } finally {
      if (p.epochs.timeline === epoch) p.timelineLoading = false;
    }
  }

  async function loadOlder(scope: ThreadScope, rounds = TIMELINE_OLDER_ROUNDS): Promise<ThreadTimelinePage | null> {
    const p = ensurePane(scope);
    const first = p.events[0];
    if (!first || !p.hasMore || p.loadingOlder) return null;
    const epoch = ++p.epochs.timeline;
    const account = accountEpoch;
    p.loadingOlder = true;
    p.timelineError = null;
    try {
      const page = await loadRoundPages(scope, rounds, first.seq);
      if (p.epochs.timeline === epoch && account === accountEpoch) {
        p.events = mergeThreadEvents([...page.events, ...p.events]);
        p.hasMore = page.hasMore;
        p.nextSeq = page.nextSeq ?? p.nextSeq;
        p.clearEpoch = page.clearEpoch;
        p.revision = page.revision;
        void writeTailCache(recentNamespace, scope.instanceId, scope.threadId, p.events, page.clearEpoch);
      }
      return page;
    } catch (error) {
      if (p.epochs.timeline === epoch && account === accountEpoch) p.timelineError = errorMessage(error);
      throw error;
    } finally {
      if (p.epochs.timeline === epoch) p.loadingOlder = false;
    }
  }

  async function switchSet(
    scope: ThreadScope,
    target: ThreadSwitchTarget,
    expectedRevision?: number,
  ): Promise<Thread> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.switch;
    p.switchPending = p.thread?.hasConversation === false ? null : target;
    p.switchError = null;
    try {
      const result = await client.rpc["threads.switch.set"]({
        ...scope,
        target,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      });
      if (p.epochs.switch === epoch) {
        p.switchPending = null;
        applyThread(p, result.thread);
      }
      return result.thread;
    } catch (error) {
      if (p.epochs.switch === epoch) {
        p.switchPending = null;
        p.switchError = errorMessage(error);
      }
      throw error;
    }
  }

  async function switchCancel(scope: ThreadScope, revision: number): Promise<Thread> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.switch;
    p.switchError = null;
    try {
      const result = await client.rpc["threads.switch.cancel"]({ ...scope, revision });
      if (p.epochs.switch === epoch) {
        p.switchPending = null;
        applyThread(p, result.thread);
      }
      return result.thread;
    } catch (error) {
      if (p.epochs.switch === epoch) p.switchError = errorMessage(error);
      throw error;
    }
  }

  /** Native context compaction for the authoritative warm session. The
   *  request carries only scope: the kernel resolves and fences the session
   *  itself and never falls through to an ordinary prompt. */
  async function compactStatus(scope: ThreadScope): Promise<ThreadCompactStatus> {
    return client.rpc["turns.compact.status"]({ instanceId: scope.instanceId, threadId: scope.threadId });
  }

  async function compact(scope: ThreadScope): Promise<ThreadCompactResult> {
    return client.rpc["turns.compact"]({ instanceId: scope.instanceId, threadId: scope.threadId });
  }

  async function send(scope: ThreadScope, draft: ThreadSendDraft): Promise<CoreRpcOutput<"turns.send">> {
    const p = ensurePane(scope);
    const { requestId, ...body } = draft;
    const result = await client.rpc["turns.send"]({
      ...scope,
      ...body,
      requestId: requestId ?? randomUuid(),
    });
    p.turns = upsertById(p.turns, result.turn);
    p.events = mergeThreadEvent(p.events, result.event);
    if (result.event.kind === "message" && p.thread && p.thread.hasConversation !== true) {
      p.thread = { ...p.thread, hasConversation: true };
    }
    const key = scopeKey(scope);
    const current = data.activeTurns[key];
    const settled = settledTurnIds.has(result.turn.id) || result.turn.state === "terminal";
    if (settled) {
      markTurnSettled(result.turn.id);
      p.turns = p.turns.map((turn) => turn.id === result.turn.id ? { ...turn, state: "terminal" } : turn);
      return result;
    }
    if (!current || current.turnId === result.turn.id) {
      data.activeTurns[key] = {
        scope,
        turnId: result.turn.id,
        ...(current?.turnId === result.turn.id && current.startedAt ? { startedAt: current.startedAt } : {}),
        startedSeq: current?.turnId === result.turn.id ? current.startedSeq ?? result.event.seq : result.event.seq,
        state: result.turn.state,
      };
    }
    return result;
  }

  async function loadCommands(instanceId: string): Promise<ThreadCommandSummary[]> {
    const cached = data.commands[instanceId];
    if (cached) return cached;
    const pending = commandLoads.get(instanceId);
    if (pending) return pending;
    return fetchCommands(instanceId);
  }

  // Refetch the instance's slash-command catalog after a confirmed
  // plugin toggle (kernel publishes plugin.changed only after the
  // toggle completes). Only a hot catalog is refreshed — a cold one
  // stays on-demand via loadCommands. Bypasses the cache; the fetch
  // itself captures the account epoch, so a stale refresh cannot land
  // after an account switch. Fire-and-forget: failures keep the old
  // catalog (fetchCommands never throws).
  function refreshHotCommands(instanceId: string): void {
    const pending = commandLoads.get(instanceId);
    if (!(instanceId in data.commands) && !pending) return;
    if (pending) {
      // A fetch dispatched before the toggle may still land with the
      // pre-toggle catalog. Record one queued refresh for the current
      // account epoch instead of chaining a continuation per event:
      // repeated toggles during the same in-flight fetch coalesce into
      // that single mark. The mark is consumed exactly where the load
      // settles (fetchCommands' finally, identity-checked), so an
      // account switch — which clears both records — can neither let a
      // stale fetch delete the new account's entry nor let a stale
      // continuation fire into it.
      pendingRefreshEpochs.set(instanceId, accountEpoch);
      return;
    }
    void fetchCommands(instanceId);
  }

  function fetchCommands(instanceId: string): Promise<ThreadCommandSummary[]> {
    let load!: Promise<ThreadCommandSummary[]>;
    load = (async () => {
      const account = accountEpoch;
      commandLoadingByInstance.set(instanceId, (commandLoadingByInstance.get(instanceId) ?? 0) + 1);
      try {
        const result = await pluginRpc<{ commands?: ThreadCommandSummary[] }>(
          client,
          "plugin.commands.list",
          { instanceId },
        );
        const commands = Array.isArray(result?.commands)
          ? result.commands
            .filter((command) => command && typeof command.name === "string")
            .map((command) => {
              const { executor: _executor, sourcePluginId: _source, ...rest } = command;
              const sourcePluginId = typeof command.sourcePluginId === "string" && command.sourcePluginId.trim()
                ? command.sourcePluginId.trim()
                : undefined;
              return {
                ...rest,
                aliases: Array.isArray(command.aliases) ? command.aliases : [],
                description: typeof command.description === "string" ? command.description : "",
                ...(command.executor === "official" || command.executor === "instance" ? { executor: command.executor } : {}),
                ...(sourcePluginId ? { sourcePluginId } : {}),
              };
            })
          : [];
        if (account === accountEpoch) data.commands[instanceId] = commands;
        return commands;
      } catch (error) {
        // A kernel without CommandsPlugin simply has no slash commands.
        if (account === accountEpoch && commandRpcUnavailable(error)) data.commands[instanceId] = [];
        return [];
      } finally {
        if (account === accountEpoch) {
          const remaining = (commandLoadingByInstance.get(instanceId) ?? 1) - 1;
          if (remaining > 0) commandLoadingByInstance.set(instanceId, remaining);
          else commandLoadingByInstance.delete(instanceId);
        }
        // Identity-checked cleanup: after an account switch this load's
        // entry is already gone from the map (cleared), and the key now
        // holds the new account's fetch — deleting here would evict it.
        const stillCurrent = commandLoads.get(instanceId) === load;
        if (stillCurrent) commandLoads.delete(instanceId);
        // Consume the single queued refresh (same epoch only) exactly
        // once, here at settle: an account switch cleared the mark (and
        // changed the epoch), so nothing stale can chain a refetch.
        if (stillCurrent && pendingRefreshEpochs.get(instanceId) === account) {
          pendingRefreshEpochs.delete(instanceId);
          void fetchCommands(instanceId);
        }
      }
    })();
    commandLoads.set(instanceId, load);
    return load;
  }

  function commandsFor(instanceId: string): ThreadCommandSummary[] {
    return data.commands[instanceId] ?? [];
  }

  async function execCommand(scope: ThreadScope, text: string): Promise<ThreadCommandResult> {
    try {
      const result = await pluginRpc<ThreadCommandResult>(client, "plugin.commands.exec", {
        instanceId: scope.instanceId,
        threadId: scope.threadId,
        text,
      });
      if (!result || typeof result.handled !== "boolean") return { handled: false };
      if (result.handled && typeof result.reply === "string" && result.reply.length > 0) {
        const p = ensurePane(scope);
        p.commandReplies = [...p.commandReplies, {
          id: randomUuid(),
          text: result.reply,
          createdAt: new Date().toISOString(),
        }].slice(-20);
      }
      return result;
    } catch (error) {
      if (commandRpcUnavailable(error)) return { handled: false };
      throw error;
    }
  }

  async function cancel(scope: ThreadScope, draft: ThreadCancelDraft): Promise<Turn> {
    const p = ensurePane(scope);
    const result = await client.rpc["turns.cancel"]({ ...scope, ...draft });
    p.turns = upsertById(p.turns, result.turn);
    const key = scopeKey(scope);
    if (data.activeTurns[key]?.turnId === result.turn.id) delete data.activeTurns[key];
    markTurnSettled(result.turn.id);
    return result.turn;
  }

  async function loadQueue(scope: ThreadScope): Promise<WorkItem[]> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.queue;
    const account = accountEpoch;
    const observedTurnId = data.activeTurns[p.key]?.turnId;
    try {
      const result = await client.rpc["turns.queue.list"]({ ...scope });
      if (p.epochs.queue === epoch && account === accountEpoch) {
        p.queue = result.items;
        p.queuePaused = result.paused === true;
        if (data.activeTurns[p.key]?.turnId === observedTurnId) reconcileActiveFromPaneState(p, true, true);
      }
      return result.items;
    } catch (error) {
      if (p.epochs.queue === epoch && account === accountEpoch) p.error = errorMessage(error);
      throw error;
    }
  }

  async function cancelQueue(scope: ThreadScope, queueItemId: string): Promise<void> {
    const p = ensurePane(scope);
    await client.rpc["turns.queue.cancel"]({ ...scope, queueItemId });
    p.queue = p.queue.filter((item) => item.id !== queueItemId);
    // The server self-heals pause state when the queue empties; mirror it
    // locally for the empty case and let loadQueue correct any remainder.
    if (!p.queue.some((item) => item.state === "queued")) p.queuePaused = false;
  }

  async function setQueuePaused(
    scope: ThreadScope,
    paused: boolean,
  ): Promise<CoreRpcOutput<"turns.queue.pause">> {
    const p = ensurePane(scope);
    const account = accountEpoch;
    const result = await client.rpc["turns.queue.pause"]({ ...scope, paused });
    if (account === accountEpoch) {
      p.queue = result.items;
      p.queuePaused = result.paused === true;
    }
    return result;
  }

  async function moveQueuedMessage(
    scope: ThreadScope,
    queueItemId: string,
    targetIndex: number,
  ): Promise<WorkItem[]> {
    const p = ensurePane(scope);
    const account = accountEpoch;
    try {
      const result = await client.rpc["turns.queue.move"]({ ...scope, queueItemId, targetIndex });
      if (account === accountEpoch) p.queue = result.items;
      return result.items;
    } catch (error) {
      // The item may have started executing between render and click
      // (conflict): resync the authoritative queue so the strip reflects
      // reality instead of staying stuck on the stale order.
      if (account === accountEpoch && error instanceof ThreadRpcError && error.code === "conflict") {
        await loadQueue(scope).catch(() => undefined);
      }
      throw error;
    }
  }

  async function mergeQueuedMessages(
    scope: ThreadScope,
    queueItemIds: string[],
  ): Promise<CoreRpcOutput<"turns.queue.merge">> {
    const p = ensurePane(scope);
    const account = accountEpoch;
    try {
      const result = await client.rpc["turns.queue.merge"]({ ...scope, queueItemIds });
      if (account === accountEpoch) p.queue = result.items;
      return result;
    } catch (error) {
      if (account === accountEpoch && error instanceof ThreadRpcError && error.code === "conflict") {
        await loadQueue(scope).catch(() => undefined);
      }
      throw error;
    }
  }

  async function editQueue(
    scope: ThreadScope,
    queueItemId: string,
    text: string,
    requestId?: string,
  ): Promise<CoreRpcOutput<"turns.queue.edit">> {
    const p = ensurePane(scope);
    const result = await client.rpc["turns.queue.edit"]({
      ...scope,
      queueItemId,
      text,
      ...(requestId ? { requestId } : {}),
    });
    if (result.event) {
      p.events = mergeThreadEvent(p.events, result.event);
      p.nextSeq = Math.max(p.nextSeq ?? 0, result.event.seq);
      if (p.thread) p.thread = { ...p.thread, nextSeq: Math.max(p.thread.nextSeq, result.event.seq) };
    }
    return result;
  }

  async function loadRuns(scope: ThreadScope, options: { cursor?: string; limit?: number } = {}): Promise<Turn[]> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.runs;
    try {
      const result = await client.rpc["turns.runs.list"]({
        ...scope,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      });
      if (p.epochs.runs === epoch) {
        p.runs = result.items;
        p.runsNextCursor = result.nextCursor;
      }
      return result.items;
    } catch (error) {
      if (p.epochs.runs === epoch) p.error = errorMessage(error);
      throw error;
    }
  }

  async function loadRun(scope: ThreadScope, runId: string): Promise<ThreadRunDetail> {
    const p = ensurePane(scope);
    const result = await client.rpc["turns.runs.get"]({ ...scope, runId });
    p.runDetail = result;
    return result;
  }

  async function loadTrace(
    scope: ThreadScope,
    runId: string,
    options: { memberTurnId?: string; attempt?: number; cursor?: number; limit?: number } = {},
  ): Promise<ThreadTracePage> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.trace;
    try {
      const result = await client.rpc["turns.trace.get"]({
        ...scope,
        runId,
        ...(options.memberTurnId === undefined ? {} : { memberTurnId: options.memberTurnId }),
        ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      });
      if (p.epochs.trace === epoch) p.trace = result;
      return result;
    } catch (error) {
      if (p.epochs.trace === epoch) p.error = errorMessage(error);
      throw error;
    }
  }

  async function loadInstanceInteractions(instanceId: string): Promise<Interaction[]> {
    ensureSubscription();
    const epoch = (interactionLoadEpochs.get(instanceId) ?? 0) + 1;
    interactionLoadEpochs.set(instanceId, epoch);
    const account = accountEpoch;
    const updateSeq = interactionUpdateSeq.get(instanceId) ?? 0;
    const result = await client.rpc["interactions.list"]({ instanceId, limit: 100 });
    if (interactionLoadEpochs.get(instanceId) === epoch && account === accountEpoch) {
      let merged = result.interactions.slice();
      for (const update of interactionUpdates.get(instanceId) ?? []) {
        if (update.seq > updateSeq) merged = mergeInteraction(merged, update.interaction);
      }
      applyInstanceInteractions(instanceId, merged);
      settleInteractionOfferChecks(instanceId, result.interactions);
    }
    return result.interactions;
  }

  async function loadInteractions(scope: ThreadScope): Promise<Interaction[]> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.interactions;
    const account = accountEpoch;
    try {
      const result = await loadInstanceInteractions(scope.instanceId);
      const interactions = (data.interactionsByInstance[scope.instanceId] ?? result)
        .filter((entry) => entry.threadId === scope.threadId);
      if (p.epochs.interactions === epoch && account === accountEpoch) p.interactions = interactions;
      return interactions;
    } catch (error) {
      if (p.epochs.interactions === epoch && account === accountEpoch) p.error = errorMessage(error);
      throw error;
    }
  }

  async function respondInteractionOnInstance(
    instanceId: string,
    interactionId: string,
    answer: string | Record<string, JsonValue>,
    requestId?: string,
  ): Promise<Interaction> {
    const result = await client.rpc["interactions.respond"]({
      instanceId,
      interactionId,
      answer,
      ...(requestId === undefined ? {} : { requestId }),
    });
    applyInteractionUpdate(result.interaction);
    return result.interaction;
  }

  async function respondInteraction(
    scope: ThreadScope,
    interactionId: string,
    answer: string | Record<string, JsonValue>,
    requestId?: string,
  ): Promise<Interaction> {
    const result = await client.rpc["interactions.respond"]({
      instanceId: scope.instanceId,
      interactionId,
      answer,
      ...(requestId === undefined ? {} : { requestId }),
    });
    applyInteractionUpdate(result.interaction);
    return result.interaction;
  }

  async function loadMembers(scope: ThreadScope): Promise<Member[]> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.members;
    const account = accountEpoch;
    p.membersLoading = true;
    try {
      const result = await client.rpc["participants.list"]({ ...scope });
      if (p.epochs.members === epoch && account === accountEpoch) {
        p.members = result.members;
        p.membersLoaded = true;
      }
      return result.members;
    } catch (error) {
      if (p.epochs.members === epoch && account === accountEpoch) p.error = errorMessage(error);
      throw error;
    } finally {
      if (p.epochs.members === epoch && account === accountEpoch) p.membersLoading = false;
    }
  }

  async function mutateParticipant(scope: ThreadScope, mutation: ThreadParticipantMutation): Promise<Member> {
    const p = ensurePane(scope);
    const result = await client.rpc["participants.mutate"]({ ...scope, ...mutation });
    p.members = upsertById(p.members, result.member);
    return result.member;
  }

  async function removeParticipant(scope: ThreadScope, participantId: string): Promise<void> {
    const p = ensurePane(scope);
    await client.rpc["participants.remove"]({ ...scope, participantId });
    p.members = p.members.filter((member) => member.id !== participantId);
  }

  async function loadPolicy(scope: ThreadScope): Promise<Policy> {
    const p = ensurePane(scope);
    const epoch = ++p.epochs.policy;
    const result = await client.rpc["policies.get"]({ ...scope });
    if (p.epochs.policy === epoch) p.policy = result.policy;
    return result.policy;
  }

  async function updatePolicy(scope: ThreadScope, patch: ThreadPolicyPatch): Promise<Policy> {
    const p = ensurePane(scope);
    const result = await client.rpc["policies.update"]({ ...scope, ...patch });
    p.policy = result.policy;
    return result.policy;
  }

  async function loadModels(scope: ThreadScope, options: ThreadRuntimeOptions = {}): Promise<ThreadRuntimeModels> {
    const p = ensurePane(scope);
    const executionInstanceId = executionInstanceIdFor(scope);
    const runtime = ensureRuntime(executionInstanceId);
    const agent = options.agent ?? await agentForRuntimeTarget(scope, executionInstanceId);
    const workspace = options.workspace ?? p.thread?.workspaceId;
    if (!agent || !workspace) {
      runtime.models = [];
      runtime.error = "runtime target is unavailable";
      return [];
    }
    const epoch = ++runtime.modelsEpoch;
    runtime.modelsLoading = true;
    runtime.error = null;
    try {
      const modelsKey = agentCacheKey(executionInstanceId, agent, workspace);
      if (options.refresh !== true) {
        const cached = modelsByAgent.get(modelsKey);
        if (cached?.length) runtime.models = cached;
      }
      // `refresh: true` forces a live re-probe; otherwise reuse whatever cache
      // (memory or persisted backend) already holds. Nothing already shown is
      // cleared while the request runs.
      const payload: CoreRpcInput<"runtime.models.get"> & { refresh?: boolean } = {
        instanceId: scope.instanceId,
        ...(executionInstanceId === scope.instanceId ? {} : { executionInstanceId }),
        agent,
        workspace,
        ...(options.refresh === true ? { refresh: true } : {}),
      };
      const result = await client.rpc["runtime.models.get"](payload);
      if (runtime.modelsEpoch === epoch) runtime.models = result.models;
      modelsByAgent.set(modelsKey, result.models);
      return result.models;
    } catch (error) {
      if (runtime.modelsEpoch === epoch) runtime.error = errorMessage(error);
      throw error;
    } finally {
      if (runtime.modelsEpoch === epoch) runtime.modelsLoading = false;
    }
  }

  async function loadCapabilities(
    scope: ThreadScope,
    options: ThreadRuntimeOptions = {},
  ): Promise<ThreadRuntimeCapabilities | undefined> {
    const p = ensurePane(scope);
    const executionInstanceId = executionInstanceIdFor(scope);
    const runtime = ensureRuntime(executionInstanceId);
    const agent = options.agent ?? await agentForRuntimeTarget(scope, executionInstanceId);
    const workspace = options.workspace ?? p.thread?.workspaceId;
    if (!agent || !workspace) {
      if (options.refresh !== true) runtime.capabilities = undefined;
      runtime.error = "runtime target is unavailable";
      return undefined;
    }
    const epoch = ++runtime.capabilitiesEpoch;
    const account = accountEpoch;
    const loadingKey = agentCacheKey(executionInstanceId, agent, workspace);
    const requestEpoch = beginCapabilityLoad(loadingKey);
    capabilitiesLoadingByAgent.set(loadingKey, (capabilitiesLoadingByAgent.get(loadingKey) ?? 0) + 1);
    // A different Thread may share this execution instance. Drop the previous
    // command/skill projection while the probe runs so stale commands cannot
    // bleed into the new target if the probe returns an older response.
    // A `refresh` of the same agent/machine keeps the current lists visible
    // while the live re-probe runs instead of blanking them.
    if (options.refresh !== true) runtime.capabilities = capabilitiesByAgent.get(loadingKey);
    runtime.capabilitiesLoading = true;
    runtime.error = null;
    try {
      const payload: CoreRpcInput<"runtime.capabilities.get"> & { refresh?: boolean } = {
        instanceId: scope.instanceId,
        ...(executionInstanceId === scope.instanceId ? {} : { executionInstanceId }),
        agent,
        workspace,
        ...(options.botId === undefined ? {} : { botId: options.botId }),
        ...(options.refresh === true ? { refresh: true } : {}),
      };
      const result = await client.rpc["runtime.capabilities.get"](payload);
      if (canCommitCapabilityLoad(loadingKey, requestEpoch, account)) {
        if (runtime.capabilitiesEpoch === epoch) runtime.capabilities = result;
        capabilitiesByAgent.set(loadingKey, result);
      }
      return result;
    } catch (error) {
      if (account === accountEpoch && runtime.capabilitiesEpoch === epoch) runtime.error = errorMessage(error);
      throw error;
    } finally {
      if (account === accountEpoch) {
        const remaining = (capabilitiesLoadingByAgent.get(loadingKey) ?? 1) - 1;
        if (remaining > 0) capabilitiesLoadingByAgent.set(loadingKey, remaining);
        else capabilitiesLoadingByAgent.delete(loadingKey);
      }
      if (account === accountEpoch && runtime.capabilitiesEpoch === epoch) runtime.capabilitiesLoading = false;
    }
  }

  async function loadHealth(scope: ThreadScope): Promise<ThreadRuntimeHealth> {
    const runtime = ensureRuntime(scope.instanceId);
    const epoch = ++runtime.healthEpoch;
    runtime.healthLoading = true;
    runtime.error = null;
    try {
      const result = await client.rpc["runtime.health.get"]({ instanceId: scope.instanceId });
      if (runtime.healthEpoch === epoch) runtime.health = result.status;
      return result.status;
    } catch (error) {
      if (runtime.healthEpoch === epoch) runtime.error = errorMessage(error);
      throw error;
    } finally {
      if (runtime.healthEpoch === epoch) runtime.healthLoading = false;
    }
  }

  async function loadRemoteInstances(includeOffline = false): Promise<RuntimeStatus[]> {
    // Keep an already-confirmed snapshot usable while refreshing; `failed` and
    // `idle` must first return to `loading`, but a background refresh must not
    // flip `home.empty` back and forth before the new snapshot arrives.
    if (data.instancesStatus !== "success") data.instancesStatus = "loading";
    try {
      const config = await client.config?.().catch(() => undefined);
      let instances: NamedRuntimeStatus[];
      try {
        const result = await client.rpc["remote.instances.list"]({ includeOffline });
        instances = result.instances as NamedRuntimeStatus[];
      } catch (error) {
        if (config?.hostMode !== "local") throw error;
        instances = [];
      }

      // Relay discovery can omit names, and the local daemon is not a remote
      // connector. `/api/instances` supplies friendly host names and seeds the
      // local instance before the first realtime frame arrives.
      const needsHostInstances = config?.hostMode === "local"
        || instances.some((instance) => !runtimeInstanceName(instance));
      const hostInstances = needsHostInstances
        ? await client.instances?.().catch(() => undefined)
        : undefined;

      if (config?.hostMode === "local") {
        const configuredId = config.defaultInstanceId?.trim();
        let local = configuredId
          ? instances.find((instance) => instance.instanceId === configuredId)
          : undefined;
        if (!local) {
          const fallback = hostInstances?.instances.find((instance) => instance.id === configuredId)
            ?? hostInstances?.instances[0];
          const instanceId = configuredId || fallback?.id;
          if (instanceId) {
            local = {
              instanceId,
              online: fallback?.online !== false,
              capabilities: [],
            };
          }
        }
        if (local) instances = [local, ...instances.filter((instance) => instance.instanceId !== local!.instanceId)];
      }

      const instanceNames = { ...data.instanceNames };
      const remoteNames = new Set<string>();
      for (const instance of instances) {
        const name = runtimeInstanceName(instance);
        if (!name) continue;
        instanceNames[instance.instanceId] = name;
        remoteNames.add(instance.instanceId);
      }
      for (const instance of hostInstances?.instances ?? []) {
        const name = instance.name?.trim();
        if (name && !remoteNames.has(instance.id)) instanceNames[instance.id] = name;
      }

      data.remoteInstances = instances;
      data.instanceNames = instanceNames;
      data.instancesStatus = "success";
      return instances;
    } catch (error) {
      data.instancesStatus = "failed";
      throw error;
    }
  }

  async function loadRemoteAgents(executionInstanceId: string): Promise<ThreadRemoteAgent[]> {
    const result = await client.rpc["remote.agents.list"]({ executionInstanceId });
    data.remoteAgents[executionInstanceId] = result.agents;
    return result.agents;
  }

  async function loadWorkspaces(scope: ThreadScope, executionInstanceId?: string): Promise<Workspace[]> {
    const target = executionInstanceId ?? executionInstanceIdFor(scope);
    return loadInstanceWorkspaces(scope.instanceId, target);
  }

  /** Sidebar and creation dialog have no Thread scope yet. */
  async function loadInstanceWorkspaces(instanceId: string, executionInstanceId?: string): Promise<Workspace[]> {
    const target = executionInstanceId ?? instanceId;
    // Workspaces are owned by the machine that executes them. In relay mode a
    // remote target must be addressed directly (its RPC validates instanceId
    // against itself, so forwarding through the lead instance is rejected).
    const result = target === instanceId
      ? await client.rpc["workspaces.list"]({ instanceId })
      : await pluginRpc<CoreRpcOutput<"workspaces.list">>(
        client,
        "workspaces.list",
        { instanceId: target },
        { instanceId: target },
      );
    const publicWorkspaces = result.workspaces.filter((workspace) => workspace.kind !== "dedicated");
    data.workspaces[target] = publicWorkspaces;
    return publicWorkspaces;
  }

  async function mutateInstanceWorkspace(
    instanceId: string,
    mutation: ThreadWorkspaceMutation,
  ): Promise<Workspace> {
    const result = await client.rpc["workspaces.mutate"]({ instanceId, ...mutation });
    const current = data.workspaces[instanceId] ?? [];
    data.workspaces[instanceId] = mutation.action === "remove"
      ? current.filter((workspace) => workspace.id !== mutation.workspaceId)
      : upsertById(current, result.workspace);
    return result.workspace;
  }

  async function mutateWorkspace(
    scope: ThreadScope,
    mutation: ThreadWorkspaceMutation,
  ): Promise<Workspace> {
    const target = mutation.executionInstanceId ?? executionInstanceIdFor(scope);
    const result = await client.rpc["workspaces.mutate"]({
      ...mutation,
      instanceId: scope.instanceId,
      ...(target === scope.instanceId ? {} : { executionInstanceId: target }),
    });
    const list = data.workspaces[target] ?? [];
    data.workspaces[target] = upsertById(list, result.workspace);
    return result.workspace;
  }

  /** Explicit execution-machine lookup for the creation dialog, before a Thread exists. */
  async function loadExecutionModels(
    instanceId: string,
    executionInstanceId: string,
    agent: string,
    workspace: string,
    options: { refresh?: boolean } = {},
  ): Promise<ThreadRuntimeModels> {
    const runtime = ensureRuntime(executionInstanceId);
    const epoch = ++runtime.modelsEpoch;
    runtime.modelsLoading = true;
    runtime.error = null;
    try {
      const payload: CoreRpcInput<"runtime.models.get"> & { refresh?: boolean } = {
        instanceId,
        ...(executionInstanceId === instanceId ? {} : { executionInstanceId }),
        agent,
        workspace,
        ...(options.refresh === true ? { refresh: true } : {}),
      };
      const result = await client.rpc["runtime.models.get"](payload);
      if (runtime.modelsEpoch === epoch) runtime.models = result.models;
      modelsByAgent.set(agentCacheKey(executionInstanceId, agent, workspace), result.models);
      return result.models;
    } catch (error) {
      if (runtime.modelsEpoch === epoch) runtime.error = errorMessage(error);
      throw error;
    } finally {
      if (runtime.modelsEpoch === epoch) runtime.modelsLoading = false;
    }
  }

  async function loadExecutionCapabilities(
    instanceId: string,
    executionInstanceId: string,
    agent: string,
    workspace: string,
    botId?: string,
    options: { refresh?: boolean } = {},
  ): Promise<ThreadRuntimeCapabilities> {
    const runtime = ensureRuntime(executionInstanceId);
    const epoch = ++runtime.capabilitiesEpoch;
    const account = accountEpoch;
    const loadingKey = agentCacheKey(executionInstanceId, agent, workspace);
    const requestEpoch = beginCapabilityLoad(loadingKey);
    runtime.capabilitiesLoading = true;
    runtime.error = null;
    try {
      const payload: CoreRpcInput<"runtime.capabilities.get"> & { refresh?: boolean } = {
        instanceId,
        ...(executionInstanceId === instanceId ? {} : { executionInstanceId }),
        agent,
        workspace,
        ...(botId === undefined ? {} : { botId }),
        ...(options.refresh === true ? { refresh: true } : {}),
      };
      const result = await client.rpc["runtime.capabilities.get"](payload);
      if (canCommitCapabilityLoad(loadingKey, requestEpoch, account)) {
        if (runtime.capabilitiesEpoch === epoch) runtime.capabilities = result;
        capabilitiesByAgent.set(loadingKey, result);
      }
      return result;
    } catch (error) {
      if (account === accountEpoch && runtime.capabilitiesEpoch === epoch) runtime.error = errorMessage(error);
      throw error;
    } finally {
      if (account === accountEpoch && runtime.capabilitiesEpoch === epoch) runtime.capabilitiesLoading = false;
    }
  }

  async function getSetting(input: CoreRpcInput<"settings.get">): Promise<JsonValue> {
    const result = await client.rpc["settings.get"](input);
    return result.value;
  }

  async function updateSetting(input: CoreRpcInput<"settings.update">): Promise<number> {
    const result = await client.rpc["settings.update"](input);
    return result.revision;
  }

  // Confirmed host mode via the existing client.config contract.
  // Reactive: panels mounted before it resolves re-read once it lands.
  // This gates only consumer routing (relay cells vs direct-local
  // global); an explicit routed list/set is always a confirmed source.
  const confirmedHostMode = ref<"local" | "relay" | undefined>(undefined);
  let hostModePromise: Promise<void> | undefined;
  function ensureHostMode(): Promise<void> {
    if (!hostModePromise) {
      hostModePromise = client.config?.()
        .then((cfg) => {
          confirmedHostMode.value = cfg?.hostMode === "relay" ? "relay" : cfg?.hostMode === "local" ? "local" : undefined;
        })
        .catch(() => { hostModePromise = undefined; }) ?? Promise.resolve();
    }
    return hostModePromise;
  }
  /** True only once the host is confirmed relay. */
  function isConfirmedRelay(): boolean {
    return confirmedHostMode.value === "relay";
  }

  /**
   * `plugins.list` is an empty-input RPC, so the instance goes in the routing
   * envelope only — the input itself must stay `{}` or the kernel's strict
   * schema rejects it.
   */
  async function listPlugins(routing?: RpcRouting): Promise<PluginManifest[]> {
    // The catalogue only stays true on the existing connection: subscribe
    // here so a directory fetched without any pane (cold /settings) still
    // receives the `plugin.changed` frames that keep it current. Relay
    // attribution and scoping in `ingest` are untouched.
    ensureSubscription();
    const account = accountEpoch;
    const result = routing
      ? await pluginRpc<{ plugins: PluginManifest[] }>(client, "plugins.list", {}, routing)
      : await client.rpc["plugins.list"]({});
    const plugins = result.plugins as PluginManifest[];
    // Account-owned: a result landing after an account switch belongs
    // to the previous account and must not repopulate the directory.
    if (account !== accountEpoch) return plugins;
    // An explicitly routed call is the caller's confirmed source: it
    // populates only its own instance cell, so a late cross-instance
    // result cannot flip another instance's rows. Unscoped calls keep
    // the legacy global table (direct-local semantics unchanged).
    if (routing?.instanceId) {
      data.pluginsByInstance[routing.instanceId] = plugins;
      data.pluginRegistryLoaded[routing.instanceId] = true;
      data.pluginGateInstance = routing.instanceId;
    } else {
      data.plugins = plugins;
      data.pluginRegistryLoaded[""] = true;
      data.pluginGateInstance = null;
    }
    return plugins;
  }

  /**
   * One instance's plugin registry, as the UI gate reads it.
   *
   * Relay hosts keep a cell per confirmed instance: reading another machine's
   * cell would gate this view by a different machine's plugins. Direct-local
   * mode has exactly one daemon, so the unscoped global table is authoritative.
   * A cell that has never answered (or whose last refresh failed) reports
   * `loaded: false`, which the gate treats as "show everything".
   */
  function pluginRegistryFor(instanceId?: string | null): PluginRegistrySnapshot {
    const requested = instanceId === undefined
      ? (data.pluginGateConfirmedInstance ?? data.pluginGateInstance)
      : instanceId;
    const scoped = typeof requested === "string" && requested.trim() ? requested.trim() : "";
    const useCell = Boolean(scoped) && confirmedHostMode.value === "relay";
    const key = useCell ? scoped : "";
    const loaded = data.pluginRegistryLoaded[key] === true;
    if (!loaded) return EMPTY_PLUGIN_REGISTRY;
    return registryFromManifests(useCell ? data.pluginsByInstance[scoped] : data.plugins, true);
  }

  /**
   * Device surfaces (instance switcher, machine pickers, per-member machine
   * labels) read the machine list through this one function, so turning the
   * `plugin-remote` block off collapses every multi-machine surface at once into
   * plain single-machine behaviour. Plugin data itself is not deleted: the raw
   * list stays on `data.remoteInstances` and comes back with the block.
   *
   * `leadInstanceId` names the instance whose registry decides — the same
   * confirmed instance the device UI is drawn for, never another machine's cell.
   */
  /**
   * The one scoped capability read every surface should use (DEV-022 B):
   * asks the unified gate about the instance the pane is actually scoped
   * to — relay cells by instanceId, direct-local against the global table,
   * never another machine's directory. Replaces per-component
   * `scopedPlugins.find(id)?.enabled !== false` checks, which read a
   * missing fragment row as "on" and fired gated RPCs against disabled
   * domains. Keys are domain ids; check `plugin-gate.ts`.
   */
  function pluginCapabilityEnabled(pluginId: string | undefined, instanceId?: string | null): boolean {
    return isPluginCapabilityEnabled(pluginRegistryFor(instanceId ?? null), pluginId);
  }

  function deviceInstances(leadInstanceId?: string | null): RuntimeStatus[] {
    if (!isPluginCapabilityEnabled(pluginRegistryFor(leadInstanceId ?? null), PLUGIN_ID.remote)) return [];
    return data.remoteInstances;
  }

  /**
   * Record the machine the workbench is confirmed on.
   *
   * The shell calls this as the active scope changes (and at mount), before the
   * new instance's `plugins.list` lands. Without it, a no-arg gate read in that
   * window would keep gating by the previous machine's catalogue.
   */
  function setPluginGateConfirmedInstance(instanceId: string | null): void {
    const next = typeof instanceId === "string" && instanceId.trim() ? instanceId.trim() : null;
    if (data.pluginGateConfirmedInstance === next) return;
    data.pluginGateConfirmedInstance = next;
  }

  /** This instance's confirmed plugin directory on a relay host (empty
   *  until listed). Direct-local consumers read the global table. */
  function pluginsForInstance(instanceId: string): PluginManifest[] {
    return data.pluginsByInstance[instanceId] ?? [];
  }

  async function setPlugin(pluginId: string, enabled: boolean, config?: JsonValue, routing?: RpcRouting): Promise<PluginManifest> {
    const account = accountEpoch;
    const input = {
      pluginId,
      enabled,
      ...(config === undefined ? {} : { config }),
    };
    const result = routing
      ? await pluginRpc<{ plugin: PluginManifest }>(client, "plugins.set", input, routing)
      : await client.rpc["plugins.set"](input);
    if (account !== accountEpoch) return result.plugin;
    if (routing?.instanceId) {
      const cell = data.pluginsByInstance[routing.instanceId];
      if (cell) {
        data.pluginsByInstance[routing.instanceId] = cell.map((plugin) => plugin.id === pluginId ? result.plugin : plugin);
      }
      // A successful toggle is a confirmed answer from this instance, even if
      // its first list is still in flight: the gate may rely on it from here on.
      data.pluginRegistryLoaded[routing.instanceId] = true;
      data.pluginGateInstance = routing.instanceId;
    } else {
      data.plugins = data.plugins.map((plugin) => plugin.id === pluginId ? result.plugin : plugin);
      data.pluginRegistryLoaded[""] = true;
      data.pluginGateInstance = null;
    }
    return result.plugin;
  }

  /** Re-fetch every mounted pane, every cached first page and one interactions
   *  snapshot per online instance after the socket returns. Hot slash-command
   *  catalogs refresh too: a plugin toggle that landed while disconnected
   *  leaves no event behind (an old Hub never attributes one), so the cached
   *  catalog would otherwise stay stale until reload. Cold catalogs stay cold
   *  and known-offline instances are skipped, via refreshHotCommands' own
   *  hot/in-flight guard. */
  async function resync(): Promise<void> {
    const lists = Object.values(data.lists).filter((list) => !list.query.cursor);
    const openPanes = Object.values(data.panes).filter((p) => data.openScopes[p.key]);
    const openKeys = new Set(openPanes.map((p) => p.key));
    const activeScopes = Object.values(data.activeTurns)
      .filter((turn) => !openKeys.has(scopeKey(turn.scope)))
      .map((turn) => turn.scope);
    const instanceIds = new Set<string>();
    const offline = new Set<string>();
    for (const instance of data.remoteInstances) {
      if (instance.online) instanceIds.add(instance.instanceId);
      else offline.add(instance.instanceId);
    }
    for (const p of openPanes) {
      if (!offline.has(p.instanceId)) instanceIds.add(p.instanceId);
    }
    for (const scope of activeScopes) {
      if (!offline.has(scope.instanceId)) instanceIds.add(scope.instanceId);
    }
    // Restoring a hot catalog is this loop's only job: it must not widen
    // the inbox scope below. The shared `instanceIds` Set keeps its
    // original meaning (online instances of open panes / active turns),
    // so a cached-command key with no pane and no turn refreshes its
    // catalog here without gaining an interactions.list. One refresh per
    // instance: the Set dedupes scopes that overlap.
    const commandRefreshIds = new Set<string>([
      ...instanceIds,
      ...Object.keys(data.commands).filter((id) => !offline.has(id)),
    ]);
    for (const instanceId of commandRefreshIds) refreshHotCommands(instanceId);
    await ensureHostMode();
    await Promise.allSettled([
      ...lists.map((list) => loadThreads(list.query)),
      ...openPanes.map((p) => loadThread(p)),
      ...openPanes.map((p) => loadTimeline(p)),
      ...openPanes.map((p) => loadQueue(p)),
      ...activeScopes.map((scope) => refreshActiveTurn(scope)),
      ...[...instanceIds].map((instanceId) => loadInstanceInteractions(instanceId)),
      loadRemoteInstances(true),
      // An unscoped plugins.list is only valid in direct-local mode; the hub
      // rejects it without an instance (400), so wait for a pane's routed refresh.
      isConfirmedRelay() ? Promise.resolve() : listPlugins(),
    ]);
  }

  function setAuthToken(token: string | undefined): void {
    client.setAuthToken(token);
    if (token) data.authRequired = false;
  }

  function dispose(): void {
    disposed = true;
    unsubscribe?.();
    unsubscribe = null;
    unsubscribeReconnect?.();
    unsubscribeReconnect = null;
    unsubscribeUnauthorized?.();
    unsubscribeUnauthorized = null;
    client.dispose();
    data.panes = {};
    data.openScopes = {};
    data.lists = {};
    data.listEpochs = {};
    data.listCursors = {};
    data.threadSequences = {};
    data.activeTurns = {};
    data.interactionsByInstance = {};
    data.runtimes = {};
    data.remoteInstances = [];
    data.instanceNames = {};
    data.remoteAgents = {};
    data.workspaces = {};
    data.recentThreads = [];
    recentNamespace = null;
    recentNamespaceSignal.value = null;
    accountEpoch += 1;
    for (const key of Object.keys(data.commands)) delete data.commands[key];
    data.plugins = [];
    data.pluginsByInstance = {};
    data.pluginRegistryLoaded = {};
    data.pluginGateInstance = null;
    data.pluginGateConfirmedInstance = null;
    data.pluginStates = {};
    data.terminals = {};
    data.authRequired = false;
    commandLoads.clear();
    pendingRefreshEpochs.clear();
    capabilitiesByAgent.clear();
    capabilitiesLoadingByAgent.clear();
    capabilityLoadEpochs.clear();
    commandLoadingByInstance.clear();
    interactionLoadEpochs.clear();
    interactionUpdateSeq.clear();
    interactionUpdates.clear();
    for (const instanceId of Object.keys(interactionOfferChecks)) delete interactionOfferChecks[instanceId];
    interactionOfferLoads.clear();
    interactionOfferFollowUps.clear();
    turnWorkItems.clear();
    settledTurnIds.clear();
    eventListeners.clear();
  }

  return {
    data,
    client,
    subscribe,
    onReconnect,
    onConnectionState,
    rpc,
    pane,
    ensurePane,
    openPane,
    closePane,
    ingest,
    loadThread,
    loadThreads,
    threadListEpoch,
    threadListStatus,
    threadListCursor,
    threadSequence,
    activeTurn,
    pendingApprovalCount,
    createThread,
    updateThread,
    archiveThread,
    deleteThread,
    forkThread,
    clearThread,
    loadTimeline,
    revealAllHistory,
    loadOlder,
    switchSet,
    switchCancel,
    send,
    compactStatus,
    compact,
    loadCommands,
    commandsFor,
    execCommand,
    cancel,
    loadQueue,
    cancelQueue,
    setQueuePaused,
    moveQueuedMessage,
    mergeQueuedMessages,
    editQueue,
    loadRuns,
    loadRun,
    loadTrace,
    loadInteractions,
    loadInstanceInteractions,
    interactionOfferState,
    retryInteractionOffer,
    interactionDraft,
    setInteractionDraft,
    respondInteraction,
    respondInteractionOnInstance,
    loadMembers,
    mutateParticipant,
    removeParticipant,
    loadPolicy,
    updatePolicy,
    loadModels,
    loadCapabilities,
    capabilitiesLoadingFor,
    commandsLoadingFor,
    agentForThread: threadAgentFor,
    cachedModelsFor,
    cachedCapabilitiesFor,
    loadHealth,
    loadExecutionModels,
    loadExecutionCapabilities,
    getSetting,
    updateSetting,
    loadRemoteInstances,
    loadRemoteAgents,
    loadWorkspaces,
    loadInstanceWorkspaces,
    mutateInstanceWorkspace,
    mutateWorkspace,
    listPlugins,
    ensureRealtime,
    releaseRealtimeIfIdle,
    setPlugin,
    pluginsForInstance,
    pluginRegistryFor,
    pluginCapabilityEnabled,
    setPluginGateConfirmedInstance,
    deviceInstances,
    isConfirmedRelay,
    ensureHostMode,
    executionInstanceIdFor,
    driverFor,
    driverForThread,
    modelsFor,
    capabilitiesFor,
    workspacesFor,
    workspacesForInstance,
    remoteAgentsFor,
    instanceNameFor,
    threadsFor,
    threadById,
    threadsForKinds,
    rememberThread,
    rememberRecentThread,
    setRecentNamespace,
    recentNamespace: () => recentNamespaceSignal.value,
    accountEpoch: () => accountEpoch,
    accountNamespace: () => recentNamespace,
    resync,
    setAuthToken,
    dispose,
  };
}

export type ThreadEngine = ReturnType<typeof createThreadEngine>;

export const useThreadStore = defineStore("thread", () =>
  createThreadEngine(createBrowserThreadClient()));
