import type { IncomingMessage } from "node:http";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { serve, type ServerType } from "@hono/node-server";
import { WebSocketServer } from "ws";

import {
  DESKTOP_TICKET_TTL_MS,
  DESKTOP_WS_MAX_PAYLOAD_BYTES,
  MAX_DESKTOP_TICKET_LENGTH,
  MAX_TOOL_STEPS, MSG, REASONING_CAP, STATE_SYNC_PARTS_CAP, STATE_SYNC_TEXT_CAP, parseRealtimeEvent, type RealtimeEvent,
  type AgentCommandDto, type ControlEventDto, type ConversationTurnCorrelationDto, type InstanceEventPayload, type InstanceNoticePayload, type InstanceRecoveryAckPayload, type InstanceStateSyncPayload, type LiveTurnSnapshotDto, type RelayEnvelope,
  type ConversationCommandsSnapshotDto, type InstanceStateSnapshotDto, type ScheduledOriginDto, type SessionCommandsSnapshotDto, type SessionUsageSnapshotDto, type ToolStepDto, type TurnPartDto, type UsageBreakdownDto, type UsageCostDto,
  validControlEvent, validInstanceStateSync,
} from "@ganglion/xacpx-relay-protocol";

import { createSqlDriver, initSchema, retireMessageTables, type SqlDriver } from "./db.js";
import { AccountStore } from "./stores/accounts.js";
import { InstanceStore } from "./stores/instances.js";
import type { MessageHistoryStore } from "./stores/messages.js";
import { MEMORY_GLOBAL_MAX_ROWS, MemoryMessageStore } from "./stores/messages-memory.js";
import { PendingCompletionRouteStore } from "./stores/pending-completion-routes.js";
import { RecoveryReceiptStore } from "./stores/recovery-receipts.js";
import { TurnSlotAnchorStore, canonicalRecoveryId } from "./stores/turn-slot-anchors.js";
import { DEFAULT_REQUEST_TIMEOUT_MS, InstanceGateway } from "./gateway/instance-gateway.js";
import { WebGateway } from "./gateway/web-gateway.js";
import { RpcWebGateway } from "./gateway/rpc-web-gateway.js";
import { DesktopStreamGateway } from "./gateway/desktop-stream-gateway.js";
import { cancelViewerDesktopStreams, cancelViewerDesktopStreamByRequest, sendDesktopCancel, type DesktopStreamOwner } from "./gateway/desktop-viewer-cancel.js";
import { PushNotifier, vapidFromEnv, validateVapidConfig, type VapidConfig } from "./push.js";
import { PushSubscriptionStore } from "./stores/push-subscriptions.js";
import { handleConnectorTerminalEvent, handleWebClientMessage } from "./gateway/web-inbound.js";
import { createApp } from "./http/app.js";
import { createRelayUpdateChecker, readRelayVersion } from "./version.js";
import { startMaintenanceLoop } from "./maintenance.js";
import { createNoopRelayLogger, type RelayLogger } from "./logging.js";
import { InteractionRegistry } from "./interaction-registry.js";

const WEB_CLIENT_MAX_PAYLOAD_BYTES = 256 * 1024;
// Connector frame carrying one unified `RealtimeEvent`; mirrors
// packages/channel-relay/src/rpc-transport.ts.
const RELAY_RPC_EVENT_TYPE = "rpc.event";
// Per-string bound on tool-step / seeded-history content entering the turn buffer. Full
// file diffs or command output can reach megabytes; everything buffered is broadcast,
// snapshotted and persisted into the message's `structured` column, then served 100
// rows per history page. Compliant connectors already cap at 8000/4000 chars
// (tool-presentation.ts) — this is defence in depth against non-conforming connectors.
// Counted in UTF-16 code units (string.length), not bytes.
const TOOL_DETAIL_CAP = 32 * 1024;
// Bound on the hub-side in-memory set of finishedOffline fingerprints persisted via
// `instance.state.sync` (see the dedup logic in the sync handler). 32 turns is the
// connector FIFO's max, so a few restarts' worth fits comfortably.
const RECOVERY_FINGERPRINTS_MAX = 128;

const capText = (s: string): string => (s.length > TOOL_DETAIL_CAP ? `${s.slice(0, TOOL_DETAIL_CAP)}…` : s);

function hasOversizedString(value: unknown): boolean {
  if (typeof value === "string") return value.length > TOOL_DETAIL_CAP;
  if (Array.isArray(value)) return value.some(hasOversizedString);
  if (value !== null && typeof value === "object") return Object.values(value).some(hasOversizedString);
  return false;
}

function capDeep<T>(value: T): T {
  if (typeof value === "string") return capText(value) as T;
  if (Array.isArray(value)) return value.map(capDeep) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = capDeep(v);
    return out as T;
  }
  return value;
}

/** Returns the step with every oversized string truncated — title, error, and all
 *  detail variants (diff texts, command/search output, read preview, fields, …) —
 *  or the original step when everything already fits (the common case: no copies
 *  on the hot path). Deep-generic so future detail variants are covered by default. */
export function capToolStep(step: ToolStepDto): ToolStepDto {
  return hasOversizedString(step) ? capDeep(step) : step;
}

/** Same bound for a session-history seed's `structured` payload (toolSteps / parts /
 *  reasoning), which enters the DB without passing through the turn buffer. */
export function capSeededStructured<T>(structured: T): T {
  return hasOversizedString(structured) ? capDeep(structured) : structured;
}

function capSyncedParts(parts: TurnPartDto[]): TurnPartDto[] {
  let textRemaining = STATE_SYNC_TEXT_CAP;
  let reasoningRemaining = REASONING_CAP;
  let toolCount = 0;
  const out: TurnPartDto[] = [];
  for (const part of parts.slice(0, STATE_SYNC_PARTS_CAP)) {
    if (part.type === "text") {
      const text = part.text.slice(0, textRemaining);
      textRemaining -= text.length;
      if (text) out.push({ type: "text", text });
    } else if (part.type === "reasoning") {
      const text = part.text.slice(0, reasoningRemaining);
      reasoningRemaining -= text.length;
      if (text.trim()) out.push({ type: "reasoning", text });
    } else if (toolCount < MAX_TOOL_STEPS) {
      out.push({ type: "tool", step: capToolStep(part.step) });
      toolCount += 1;
    }
  }
  return out;
}

/** Terminal status stamped into a persisted `out` row's `structured` so failure and
 *  cancellation survive history convergence and page reload (the web's `failed`/
 *  `status` flags live only on optimistic rows). The turn-trace collapse policy keys
 *  off `error` — a failed turn's trace must stay visible. */
function turnStatusOf(ok: boolean, cancelled?: boolean): "done" | "cancelled" | "error" {
  return cancelled ? "cancelled" : ok ? "done" : "error";
}

export interface RelayRuntime {
  db: SqlDriver;
  accounts: AccountStore;
  instances: InstanceStore;
  messages: MessageHistoryStore;
  recoveryReceipts: RecoveryReceiptStore;
  slotAnchors: TurnSlotAnchorStore;
  pushSubscriptions: PushSubscriptionStore;
  pushNotifier: PushNotifier;
  gateway: InstanceGateway;
  webGateway: WebGateway;
  /** Account-scoped fan-out for the unified `/ws/rpc` stream. */
  rpcWeb: RpcWebGateway;
  desktop: DesktopStreamGateway;
  /**
   * StreamId → viewer/account/instance owner. Binds a desktop stream to the
   * control socket that requested it for its whole lifetime (pending prepare and
   * the paired binary session), so a control-socket close cancels its streams
   * and a desktop-close from any other viewer is rejected. Ownership is
   * hub-stamped, never browser-supplied. Exposed so `startRelayServer`'s `/ws`
   * handler tracks through the SAME map as the runtime's own wiring — two maps
   * would let one side's `cancel`/`ownsStream` miss the other side's bookkeeping.
   */
  desktopStreamOwners: Map<string, DesktopStreamOwner>;
  stateSnapshot(instanceId: string): InstanceStateSnapshotDto;
  /**
   * The hub's pending-interaction registry.
   *
   * Exposed so the web subscribe path can replay the interactions that are still
   * open to a socket that connected after the form was announced
   * (`interaction-opened` is a one-shot push). Optional so a runtime built
   * without a registry still satisfies this interface.
   */
  interactions?: InteractionRegistry;
  app: ReturnType<typeof createApp>;
  pendingWebPromptsCount?(): number;
  close(): void;
}

export interface CreateRuntimeOptions {
  webRoot?: string;
  /**
   * @deprecated Retired with server-side history: accepted so old callers
   * keep compiling, but never read — the hub no longer prunes by age.
   */
  historyRetentionDays?: number;
  requestTimeoutMs?: number;
  trustProxy?: boolean;
  /**
   * True when the runtime backs a SERVING hub (`startRelayServer`). Only then
   * may the constructor perform destructive startup cleanup (dropping the
   * legacy `messages` table, clearing stale slot anchors). Management commands
   * (`ls`, `add token`, `rm token`, …) open the same `--db` against a possibly
   * RUNNING hub and must stay side-effect free — clearing anchors out from
   * under an in-flight turn would misorder its queued prompts and peer cards.
   */
  serving?: boolean;
  /** Web push VAPID config; omitted = resolve from env, null = force-disable. */
  vapid?: VapidConfig | null;
  logger?: RelayLogger;
  now?: () => Date;
}

/** Testable assembly without any network listener. */
export async function createRelayRuntime(dbPath: string, options: CreateRuntimeOptions = {}): Promise<RelayRuntime> {
  const db = await createSqlDriver(dbPath);
  initSchema(db);
  const logger = options.logger ?? createNoopRelayLogger();
  // History retirement: message CONTENT must never touch SQLite again. Only a
  // SERVING hub drops a legacy `messages` table (and its rows) left by an
  // older hub — management commands share this constructor against a possibly
  // running hub and must not destroy anything. IRREVERSIBLE without a
  // pre-upgrade `cp relay.db` backup — the upgrade notes require one, and the
  // drop is logged loudly here for the same reason.
  if (options.serving) {
    retireMessageTables(db, (dropped) => {
      if (dropped > 0) {
        logger.warn("relay.history.retired", `dropped legacy messages table and VACUUMed (${dropped} rows, unrecoverable without a pre-upgrade backup); transcripts are client-side now`, {});
      }
    });
  }
  const nowMs = () => (options.now ? options.now().getTime() : Date.now());
  const accounts = new AccountStore(db);
  const instances = new InstanceStore(db);
  const messages: MessageHistoryStore = new MemoryMessageStore(options.now);
  const slotAnchors = new TurnSlotAnchorStore(db);
  // Slot anchors reference hub transcript ids, which restart every boot —
  // anything left by a previous boot is stale by construction. Recovery
  // receipts are boot-independent dedup keys and are kept. The clear runs only
  // for a SERVING hub: management commands must not pull anchors out from
  // under a running hub's in-flight turns.
  if (options.serving) {
    const clearedAnchors = slotAnchors.clearAll();
    if (clearedAnchors > 0) {
      logger.warn("relay.slots.retired", `dropped ${clearedAnchors} stale slot anchor(s) from a previous boot`, {});
    }
  }
  let gatewayRef: InstanceGateway | null = null;
  // Desktop streams bind to the requesting control socket's viewerId for their
  // whole lifetime (pending prepare AND the paired binary session): a
  // control-socket close cancels its streams, and desktop-close from any other
  // viewer is rejected. Ownership is hub-stamped, never browser-supplied.
  const desktopStreamOwners = new Map<string, DesktopStreamOwner>();
  const desktop = new DesktopStreamGateway({
    logger,
    // Opt-in per-stream forwarding stats (XACPX_RELAY_DESKTOP_DIAGNOSTICS=1).
    // Default off: no extra log line, no behavioural change.
    diagnostics: desktopDiagnosticsFromEnv(process.env),
    onStreamClosed: (streamId) => {
      desktopStreamOwners.delete(streamId);
    },
  });
  const rpcWeb = new RpcWebGateway({ logger });
  const webGateway = new WebGateway({
    logger,
    onAttachmentDetached: (info) => {
      gatewayRef?.sendEvent(info.instanceId, MSG.terminalDetach, {
        attachmentId: info.attachmentId,
        viewerId: info.viewerId,
      });
    },
    // A clean browser close goes through web-inbound's desktop-close, which
    // already cancels the connector-side prepare. This arm covers the abnormal
    // cases — tab closed, network dropped, browser crashed, backpressure
    // eviction — where only the control /ws disappears. Plan Task 5 and design
    // §13.2 both require the viewer's streams to be cancelled on the connector
    // side too, not just in hub state.
    onViewerClosed: (viewerId) => {
      cancelViewerDesktopStreams(gatewayRef, desktop, desktopStreamOwners, viewerId);
    },
  });
  const pushSubscriptions = new PushSubscriptionStore(db);
  // Validate ONCE here; both the notifier and the public-key endpoint use this
  // effective config, so a malformed key downgrades to fully-disabled instead
  // of leaving the browser half-configured against a broken sender.
  const rawVapid = options.vapid !== undefined ? options.vapid : vapidFromEnv(process.env);
  const vapid = validateVapidConfig(rawVapid);
  if (rawVapid && !vapid) {
    logger.warn("relay.push.disabled", "web push disabled: invalid VAPID config (subject must be mailto:/https:, keys must be valid P-256 base64url material)");
  } else if (!vapid) {
    logger.warn("relay.push.disabled", "web push disabled: no VAPID config (XACPX_RELAY_VAPID_* env or --vapid-* flags)");
  }
  const pushNotifier = new PushNotifier({ config: vapid, subscriptions: pushSubscriptions, logger });

  // Accumulate streaming turn state per (instance, session); flush to history on finish.
  // `parts` records text / reasoning / tool events in arrival order so the web can
  // replay history inline (same model the live view builds). `steps`/`reasoning`/`text`
  // remain for the flat fallback + the persisted `text` column. `truncated` rides the
  // state sync: a connector that capped this turn at STATE_SYNC_TEXT_CAP marks it so
  // the final flush persists structured.truncated instead of a silently-gappy reply.
  interface TurnNotificationContext {
    origin: "relay-web";
    promptRequestId: string;
  }
  interface TurnAccumulator {
    text: string;
    steps: Map<string, ToolStepDto>;
    reasoning: string;
    parts: TurnPartDto[];
    startedAt: number;
    /** Hub `messages.id` at turn-start (0 = empty transcript). History reorder key. */
    slotAfterId: number;
    /** Connector-local receive-order seq at turn-start; maps to `slotAfterId` after restart. */
    startedAfterSeq?: number;
    peerTriggerMessageId?: string;
    /** The core's prompt-turn identity for this turn; a peer row is stamped with it
     *  when the router appends that row AFTER turn-started. */
    nodeId?: string;
    truncated?: boolean;
    notification?: TurnNotificationContext;
    /** Product-owned Conversation join. sessionAlias is legacy plumbing when set. */
    conversation?: ConversationTurnCorrelationDto;
  }
  interface OutSlot {
    slotAfterId: number;
    startedAt?: number;
    startedAfterSeq?: number;
  }
  const turnBuffers = new Map<string, TurnAccumulator>();
  interface WebPromptGrant {
    instanceId: string;
    sessionAlias: string;
    createdAt: number;
    queueItemId?: string;
    state: "pending" | "active";
  }
  const pendingWebPrompts = new Map<string, WebPromptGrant>();
  const queueItemToPromptRequestId = new Map<string, string>();
  const PENDING_WEB_PROMPTS_MAX = 4096;
  const PENDING_WEB_PROMPT_TTL_MS = 24 * 60 * 60_000;
  const queueKey = (instanceId: string, queueItemId: string) => `${instanceId}\0${queueItemId}`;

  const removePendingWebPrompt = (promptRequestId: string) => {
    const entry = pendingWebPrompts.get(promptRequestId);
    if (entry) {
      if (entry.queueItemId) {
        queueItemToPromptRequestId.delete(queueKey(entry.instanceId, entry.queueItemId));
      }
      pendingWebPrompts.delete(promptRequestId);
    }
  };

  const prunePendingWebPrompts = () => {
    const now = nowMs();
    for (const [id, entry] of pendingWebPrompts) {
      if (entry.state === "pending" && now - entry.createdAt > PENDING_WEB_PROMPT_TTL_MS) {
        removePendingWebPrompt(id);
      }
    }
  };

  const recordPendingWebPrompt = (promptRequestId: string, instanceId: string, sessionAlias: string): boolean => {
    prunePendingWebPrompts();
    while (pendingWebPrompts.size >= PENDING_WEB_PROMPTS_MAX) {
      // Evict oldest pending grant first to protect active turns under load
      let victimId: string | undefined;
      for (const [id, grant] of pendingWebPrompts) {
        if (grant.state === "pending") {
          victimId = id;
          break;
        }
      }
      if (!victimId) {
        logger.warn("relay.web_prompt.capacity_exhausted", "web prompt grant capacity exhausted by active turns", {
          instanceId,
          sessionAlias,
          capacity: PENDING_WEB_PROMPTS_MAX,
        });
        return false;
      }
      removePendingWebPrompt(victimId);
    }
    pendingWebPrompts.set(promptRequestId, {
      instanceId,
      sessionAlias,
      createdAt: nowMs(),
      state: "pending",
    });
    return true;
  };

  const associateQueueItem = (promptRequestId: string, instanceId: string, queueItemId: string) => {
    const entry = pendingWebPrompts.get(promptRequestId);
    if (entry && entry.instanceId === instanceId) {
      entry.queueItemId = queueItemId;
      queueItemToPromptRequestId.set(queueKey(instanceId, queueItemId), promptRequestId);
    }
  };

  const cancelPendingQueueItem = (instanceId: string, queueItemId: string) => {
    const qKey = queueKey(instanceId, queueItemId);
    const promptRequestId = queueItemToPromptRequestId.get(qKey);
    if (promptRequestId) {
      removePendingWebPrompt(promptRequestId);
    }
  };

  const clearPendingForSession = (instanceId: string, sessionAlias: string) => {
    for (const [id, grant] of pendingWebPrompts) {
      if (grant.instanceId === instanceId && grant.sessionAlias === sessionAlias && grant.state === "pending") {
        removePendingWebPrompt(id);
      }
    }
  };
  const key = (instanceId: string, alias: string) => `${instanceId}\0${alias}`;
  // Content fingerprints (`instanceId, alias, prompt, outText`) of finishedOffline
  // entries this runtime has already persisted from an `instance.state.sync`. A sync
  // is re-sent whenever the previous send wasn't confirmed, and this set makes the
  // redelivery exactly idempotent while a DIFFERENT turn that happens to produce the
  // same reply is still persisted. Bounded FIFO (insertion order) — see
  // RECOVERY_FINGERPRINTS_MAX.
  const recoveredFingerprints = new Set<string>();
  const rememberFingerprint = (fingerprint: string) => {
    recoveredFingerprints.add(fingerprint);
    if (recoveredFingerprints.size > RECOVERY_FINGERPRINTS_MAX) {
      recoveredFingerprints.delete(recoveredFingerprints.values().next().value!);
    }
  };
  // Cross-restart dedup for recoveryId-carrying finishedOffline entries (see the
  // store's doc comment). Receipts are SQLite (boot-independent); message rows
  // are process-local memory, so a receipt may outlive its rows after a hub
  // restart — the sync path treats "receipt exists, no rows" as already
  // delivered and drops the redelivery (the daemon is the truth source).
  const recoveryReceipts = new RecoveryReceiptStore(db);
  // Latest context-usage meter per (instance, session). Unlike turnBuffers this is
  // session-scoped — it survives turn-finished (replace-latest) so a (re)connecting web
  // client can restore the usage bar after a refresh (see GET /api/active-turns). Cleared
  // when the instance goes offline. Absent for agents/sessions that never report usage.
  interface UsageSnapshot { used: number; size: number; cost?: UsageCostDto; breakdown?: UsageBreakdownDto }
  const sessionUsage = new Map<string, UsageSnapshot>();
  const listSessionUsage = (instanceId: string): SessionUsageSnapshotDto[] => {
    const prefix = `${instanceId}\0`;
    const out: SessionUsageSnapshotDto[] = [];
    for (const [k, u] of sessionUsage) {
      if (!k.startsWith(prefix)) continue;
      out.push({ instanceId, sessionAlias: k.slice(prefix.length), used: u.used, size: u.size, ...(u.cost ? { cost: u.cost } : {}), ...(u.breakdown ? { breakdown: u.breakdown } : {}) });
    }
    return out;
  };
  // Latest agent-advertised slash commands per (instance, session). Like sessionUsage this
  // is session-scoped (replace-latest) so a (re)connecting web client can restore the
  // composer's "/" command hints after a refresh (see GET /api/active-turns). Agents
  // typically advertise once at session start, so without this the hints vanish on reload.
  // Cleared when the instance goes offline. Absent for sessions that advertised none.
  const sessionCommands = new Map<string, AgentCommandDto[]>();
  const conversationCommands = new Map<string, { conversationId: string; topicId: string; botId: string; commands: AgentCommandDto[] }>();
  const conversationCommandKey = (instanceId: string, conversationId: string, topicId: string, botId: string): string =>
    `${instanceId}\0${conversationId}\0${topicId}\0${botId}`;
  const listConversationCommands = (instanceId: string): ConversationCommandsSnapshotDto[] => {
    const prefix = `${instanceId}\0`;
    const out: ConversationCommandsSnapshotDto[] = [];
    for (const [k, row] of conversationCommands) {
      if (!k.startsWith(prefix)) continue;
      out.push({ instanceId, conversationId: row.conversationId, topicId: row.topicId, botId: row.botId, commands: row.commands });
    }
    return out;
  };
  const listSessionCommands = (instanceId: string): SessionCommandsSnapshotDto[] => {
    const prefix = `${instanceId}\0`;
    const out: SessionCommandsSnapshotDto[] = [];
    for (const [k, commands] of sessionCommands) {
      if (!k.startsWith(prefix)) continue;
      out.push({ instanceId, sessionAlias: k.slice(prefix.length), commands });
    }
    return out;
  };
  // Snapshot the in-flight turns for one instance so a (re)connecting web client can
  // rebuild the live view after a refresh (see GET /api/active-turns). `parts` is the
  // live array — fine to hand out by reference since the route serializes it at once.
  const listActiveTurns = (instanceId: string): LiveTurnSnapshotDto[] => {
    const prefix = `${instanceId}\0`;
    const out: LiveTurnSnapshotDto[] = [];
    for (const [k, a] of turnBuffers) {
      if (!k.startsWith(prefix)) continue;
      out.push({
        instanceId,
        sessionAlias: k.slice(prefix.length),
        parts: a.parts,
        status: a.text ? "streaming" : "working",
        startedAt: a.startedAt,
        ...(typeof a.slotAfterId === "number" ? { slotAfterId: a.slotAfterId } : {}),
        ...(a.peerTriggerMessageId ? { peerTriggerMessageId: a.peerTriggerMessageId } : {}),
        ...(a.conversation ? { conversation: a.conversation } : {}),
        // A mirror-capped turn stays capped: web must never certify its
        // partial trace as the complete final answer.
        ...(a.truncated ? { truncated: true } : {}),
      });
    }
    return out;
  };
  const stateSnapshot = (instanceId: string): InstanceStateSnapshotDto => ({
    turns: listActiveTurns(instanceId),
    usage: listSessionUsage(instanceId),
    commands: listSessionCommands(instanceId),
    conversationCommands: listConversationCommands(instanceId),
  });
  // Coalescing appenders — consecutive same-type chunks merge into one part.
  const pushTextPart = (a: TurnAccumulator, chunk: string) => {
    const last = a.parts[a.parts.length - 1];
    if (last?.type === "text") last.text += chunk;
    else a.parts.push({ type: "text", text: chunk });
  };
  const pushReasoningPart = (a: TurnAccumulator, chunk: string) => {
    const last = a.parts[a.parts.length - 1];
    if (last?.type === "reasoning") { last.text = (last.text + chunk).slice(0, REASONING_CAP); return; }
    // Don't open a reasoning part on a blank chunk: some models stream empty/whitespace
    // thought deltas, which would persist as an empty reasoning block in replayed history.
    if (!chunk.trim()) return;
    a.parts.push({ type: "reasoning", text: chunk.slice(0, REASONING_CAP) });
  };
  const pushToolPart = (a: TurnAccumulator, step: ToolStepDto) => {
    const i = a.parts.findIndex((p) => p.type === "tool" && p.step.toolCallId === step.toolCallId);
    if (i >= 0) (a.parts[i] as Extract<TurnPartDto, { type: "tool" }>).step = step;
    else a.parts.push({ type: "tool", step });
  };

  const pendingCompletionRoutes = new PendingCompletionRouteStore(db);
  const interactions = new InteractionRegistry({
    debug: (event, message, fields) => logger.debug(event, message, fields),
  });
  // ONE broadcast per interaction close, for every closer.
  //
  // Emitted from the registry itself (see `createApp`) rather than from each
  // closer, so the browser's state is independent of which path ran.
  //
  // The instance id is FORWARDED FROM THE EVENT, not blanked. The web gateway
  // fences control-events on each socket's instance subscription, and the
  // dashboard subscribes to its real instances on connect — so an event wrapped
  // with instanceId "" is dropped by every subscribed socket. Every interaction
  // event now names the connector that owns it, and the wrapper must carry that
  // through or the fence silently discards it.
  const broadcastControlEvent = (accountId: string, event: ControlEventDto): void => {
    webGateway.broadcast(accountId, {
      kind: "control-event",
      instanceId: (event as { instanceId?: string }).instanceId ?? "",
      event,
    });
  };
  const gateway = new InstanceGateway({
    instances,
    accounts,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    logger,
    pendingCompletionRoutes,
    interactions,
    broadcastControlEvent,
    onDirectoryChange: (accountId, endpoints) => {
      webGateway.broadcast(accountId, { kind: "agent-directory", endpoints });
    },
    onStatusChange: (instanceId, accountId, online) => {
      if (!online) {
        desktop.closeForInstance(instanceId, "instance-offline");
        const prefix = `${instanceId}\0`;
        for (const k of turnBuffers.keys()) if (k.startsWith(prefix)) turnBuffers.delete(k);
        for (const k of sessionUsage.keys()) if (k.startsWith(prefix)) sessionUsage.delete(k);
        for (const k of sessionCommands.keys()) if (k.startsWith(prefix)) sessionCommands.delete(k);
        for (const k of conversationCommands.keys()) if (k.startsWith(prefix)) conversationCommands.delete(k);
      }
      webGateway.broadcast(accountId, { kind: "instance-status", instanceId, online });
      webGateway.broadcast(accountId, {
        kind: "agent-directory",
        endpoints: gateway.getWebPublishedEndpoints(accountId),
      });
    },
    onEvent: (instanceId, accountId, envelope: RelayEnvelope) => {
      if (envelope.type === RELAY_RPC_EVENT_TYPE) {
        const raw = (envelope.payload as { event?: unknown } | undefined)?.event;
        let event: RealtimeEvent | undefined;
        try {
          event = parseRealtimeEvent(raw);
        } catch {
          logger.debug("relay.rpc.event_invalid", "dropped malformed realtime event", { instanceId });
        }
        if (event) rpcWeb.broadcast(accountId, event);
        return;
      }
      // Recoverable terminal streams are attachment-targeted and must never enter
      // the SQLite messages / turn accumulator / state-snapshot path (Task 20).
      if (handleConnectorTerminalEvent(webGateway, instanceId, envelope.type, envelope.payload)) {
        return;
      }
      // Shared inbound-prompt reconciliation (live turn-started AND state-sync
      // restore/backfill) — one code path so the two cannot drift apart. See the
      // helper body for the correlation order (queue association first, pre-write
      // correlation only when the row is truly absent).
      const recentRows = (sessionAlias: string) =>
        messages.listBySession(accountId, instanceId, sessionAlias, { limit: 5 }).messages;
      const hasTrailingPrompt = (sessionAlias: string, prompt: string): boolean => {
        const rows = recentRows(sessionAlias);
        const last = rows[rows.length - 1];
        return last?.direction === "in" && last.text === prompt;
      };
      const reconcileInboundPromptRow = (
        sessionAlias: string,
        opts: { prompt?: string; queueItemId?: string; scheduled?: ScheduledOriginDto; promptRequestId?: string },
        liveFallback: boolean,
      ): "appended" | "correlated" | "unchanged" => {
        if (opts.queueItemId) {
          const correlation = { instanceId, sessionAlias, queueItemId: opts.queueItemId };
          const state = messages.queuedState(correlation);
          if (state === "pending") {
            return messages.promoteQueued(correlation) ? "correlated" : "unchanged";
          }
          if (state === "fallback") {
            messages.finalizeQueuedFallback(correlation);
            return "correlated";
          }
          if (state === "executed") return "correlated"; // already promoted/finalized — the row exists
          // absent: try the pre-write correlation before fabricating a row
          if (opts.promptRequestId) {
            const rowId = messages.findByPromptRequest(instanceId, sessionAlias, opts.promptRequestId);
            if (rowId !== undefined && messages.promoteQueuedRow(rowId, correlation)) return "correlated";
          }
          if (opts.prompt) {
            if (liveFallback) messages.appendQueuedFallback(correlation, opts.prompt);
            else messages.appendExecutedQueuedFallback(correlation, opts.prompt);
            return "appended";
          }
          return "unchanged";
        }
        if (opts.promptRequestId) {
          // Pre-written web prompt with no queue marker: the row already exists — do
          // not duplicate it (the queue response may have been lost entirely).
          // A peer turn's prompt request id is its Agent message id, and its row
          // carries that id only inside the structured payload — the row already
          // exists when the target was busy and this turn started later.
          if (
            messages.findByPromptRequest(instanceId, sessionAlias, opts.promptRequestId) !== undefined
            || messages.findByPeerMessage(instanceId, sessionAlias, opts.promptRequestId) !== undefined
          ) {
            return "correlated";
          }
        }
        if (opts.prompt !== undefined) {
          if (opts.scheduled && messages.hasScheduledInbound(instanceId, sessionAlias, opts.scheduled.taskId)) return "unchanged";
          if (!opts.scheduled && hasTrailingPrompt(sessionAlias, opts.prompt)) return "unchanged";
          messages.append(instanceId, sessionAlias, "in", opts.prompt, opts.scheduled ? { scheduled: opts.scheduled } : undefined);
          return "appended";
        }
        return "unchanged";
      };
      const reconcileInboundPrompt = (
        sessionAlias: string,
        opts: { prompt?: string; queueItemId?: string; scheduled?: ScheduledOriginDto; promptRequestId?: string; nodeId?: string },
        liveFallback: boolean,
      ): void => {
        const outcome = reconcileInboundPromptRow(sessionAlias, opts, liveFallback);
        // A deduped replay did not touch this turn's row: it may leave an older
        // row's stamp alone, but it must never overwrite a newer turn's node id.
        if (!opts.nodeId || outcome === "unchanged") return;
        messages.attachNodeId(instanceId, sessionAlias, opts.nodeId, {
          ...(opts.promptRequestId !== undefined ? { promptRequestId: opts.promptRequestId } : {}),
          ...(opts.queueItemId !== undefined ? { queueItemId: opts.queueItemId } : {}),
        });
      };
      const rememberAnchor = (sessionAlias: string, slot: OutSlot, recoveryId?: string): void => {
        slotAnchors.put({
          instanceId,
          sessionAlias,
          recoveryId: canonicalRecoveryId(sessionAlias, recoveryId),
          slotAfterId: slot.slotAfterId,
          ...(slot.startedAt !== undefined ? { startedAt: slot.startedAt } : {}),
          ...(slot.startedAfterSeq !== undefined ? { startedAfterSeq: slot.startedAfterSeq } : {}),
        });
      };
      const snapshotSlotAfterReconcile = (sessionAlias: string, extras: { startedAt?: number; startedAfterSeq?: number } = {}): OutSlot => ({
        slotAfterId: messages.lastId(instanceId, sessionAlias) ?? 0,
        ...(extras.startedAt !== undefined ? { startedAt: extras.startedAt } : {}),
        ...(extras.startedAfterSeq !== undefined ? { startedAfterSeq: extras.startedAfterSeq } : {}),
      });
      const resolveFinishSlot = (
        sessionAlias: string,
        opts: { recoveryId?: string; startedAfterSeq?: number; startedAt?: number },
      ): OutSlot => {
        const stored = slotAnchors.take(instanceId, sessionAlias, opts.recoveryId);
        if (stored) {
          return {
            slotAfterId: stored.slotAfterId,
            startedAt: stored.startedAt ?? opts.startedAt,
            startedAfterSeq: stored.startedAfterSeq ?? opts.startedAfterSeq,
          };
        }
        return snapshotSlotAfterReconcile(sessionAlias, { startedAt: opts.startedAt, startedAfterSeq: opts.startedAfterSeq });
      };
      const restoreRunningSlot = (
        sessionAlias: string,
        turn: { recoveryId?: string; startedAfterSeq?: number; startedAt: number },
      ): OutSlot => {
        // Exact recovery identity only. A non-empty recoveryId miss means Hub
        // never saw this start — snapshot lastId after prompt reconcile. Do
        // not bind a leftover session anchor from an expired earlier turn.
        const stored = slotAnchors.get(instanceId, canonicalRecoveryId(sessionAlias, turn.recoveryId));
        if (stored) {
          return {
            slotAfterId: stored.slotAfterId,
            startedAt: stored.startedAt ?? turn.startedAt,
            startedAfterSeq: stored.startedAfterSeq ?? turn.startedAfterSeq,
          };
        }
        const slot = snapshotSlotAfterReconcile(sessionAlias, { startedAt: turn.startedAt, startedAfterSeq: turn.startedAfterSeq });
        rememberAnchor(sessionAlias, slot, turn.recoveryId);
        return slot;
      };
      const appendAssistantOut = (
        sessionAlias: string,
        text: string,
        structured: Parameters<MessageHistoryStore["append"]>[4],
        slot: OutSlot,
      ): void => {
        messages.append(
          instanceId,
          sessionAlias,
          "out",
          text,
          structured,
          undefined,
          undefined,
          undefined,
          slot.startedAt,
          slot.slotAfterId,
          slot.startedAfterSeq,
        );
      };
      // Wraps the whole handler (not just messages.append): a throwing store write must be
      // attributed to this instance's event persistence, not surface as the gateway's
      // generic relay.instance.message_failed (see instance-gateway's outer message guard).
      try {
        if (envelope.type === MSG.instanceEvent) {
          const raw = (envelope.payload as InstanceEventPayload | undefined)?.event;
          if (!validControlEvent(raw)) {
            // A malformed event from a buggy/hostile connector must not broadcast to
            // browsers or seed history. Drop it; log type + instanceId only (no payload).
            logger.debug("relay.event.invalid", "dropped malformed instance event", {
              instanceId,
              eventType: typeof raw === "object" && raw !== null ? String((raw as { type?: unknown }).type) : "(none)",
            });
            return;
          }
          // Cap oversized tool steps BEFORE broadcast so the live view and the
          // persisted history stay byte-identical, and an oversized event from a
          // non-conforming connector isn't fanned out untruncated to every browser.
          const event = ((): ControlEventDto => {
            const e = raw as ControlEventDto;
            return e.type === "tool-event" ? { ...e, step: capToolStep(e.step) } : e;
          })();
          let outbound: ControlEventDto = event;
          if (event.type === "turn-started") {
            const k = key(instanceId, event.sessionAlias);
            let notification: TurnNotificationContext | undefined;
            if (typeof event.promptRequestId === "string") {
              const grant = pendingWebPrompts.get(event.promptRequestId);
              if (grant && grant.instanceId === instanceId && grant.sessionAlias === event.sessionAlias) {
                if (!event.scheduled && !event.peerOrigin) {
                  grant.state = "active";
                  grant.createdAt = nowMs();
                  notification = { origin: "relay-web", promptRequestId: event.promptRequestId };
                } else {
                  removePendingWebPrompt(event.promptRequestId);
                }
              }
            }
            // Reconcile the inbound prompt FIRST (queued promotion / pre-write
            // correlation / scheduled append) and only install the streaming buffer
            // once it succeeded. Snapshot the last Hub message id AFTER that write —
            // that id is the durable live-slot anchor (receive/insert order, not a clock).
            try {
              let slot: OutSlot | undefined;
              db.transaction(() => {
                reconcileInboundPrompt(
                  event.sessionAlias,
                  { prompt: event.prompt, queueItemId: event.queueItemId, scheduled: event.scheduled, promptRequestId: event.promptRequestId, nodeId: event.nodeId },
                  true,
                );
                slot = snapshotSlotAfterReconcile(event.sessionAlias, {
                  startedAt: nowMs(),
                  startedAfterSeq: event.startedAfterSeq,
                });
                rememberAnchor(event.sessionAlias, slot, event.recoveryId);
              });
              const startedAt = slot!.startedAt ?? nowMs();
              turnBuffers.set(k, {
                text: "",
                steps: new Map(),
                reasoning: "",
                parts: [],
                startedAt,
                slotAfterId: slot!.slotAfterId,
                ...(slot!.startedAfterSeq !== undefined ? { startedAfterSeq: slot!.startedAfterSeq } : {}),
                ...(event.peerOrigin?.requestMessageId
                  ? { peerTriggerMessageId: event.peerOrigin.requestMessageId }
                  : {}),
                ...(event.nodeId ? { nodeId: event.nodeId } : {}),
                ...(notification ? { notification } : {}),
                ...(event.conversation ? { conversation: event.conversation } : {}),
              });
              // Broadcast the buffer's startedAt so the web's optimistic row and the
              // eventual persisted row (flushed from THIS buffer) carry the SAME value —
              // the web's trace-key identity survives history convergence. Whatever
              // clock stamped slot.startedAt (hub now, or a restored connector anchor),
              // flush and broadcast always agree because both read it back from here.
              outbound = { ...event, slotAfterId: slot!.slotAfterId, startedAt };
            } catch (err) {
              turnBuffers.delete(k);
              gateway.disconnect(instanceId);
              throw err;
            }
          }
          webGateway.broadcast(accountId, { kind: "control-event", instanceId, event: outbound });
          if (event.type === "turn-output") {
            // Only append to an existing buffer; never lazily resurrect one. A buffer
            // is created solely by turn-started, so a stray streaming event arriving
            // after an offline sweep (or with no turn-started) is dropped instead of
            // leaking a buffer that no turn-finished will ever clear.
            const a = turnBuffers.get(key(instanceId, event.sessionAlias));
            if (a) { a.text += event.chunk; pushTextPart(a, event.chunk); }
          } else if (event.type === "tool-event") {
            const a = turnBuffers.get(key(instanceId, event.sessionAlias));
            if (a && (a.steps.has(event.step.toolCallId) || a.steps.size < MAX_TOOL_STEPS)) {
              // Already capped before broadcast above.
              a.steps.set(event.step.toolCallId, event.step);
              pushToolPart(a, event.step);
            }
          } else if (event.type === "turn-thought") {
            const a = turnBuffers.get(key(instanceId, event.sessionAlias));
            if (a) { a.reasoning = (a.reasoning + event.chunk).slice(0, REASONING_CAP); pushReasoningPart(a, event.chunk); }
          } else if (event.type === "turn-finished") {
            const k = key(instanceId, event.sessionAlias);
            const a = turnBuffers.get(k);
            turnBuffers.delete(k);
            const promptRequestId = a?.notification?.promptRequestId;
            const peerTriggerMessageId = a?.peerTriggerMessageId ?? event.peerOrigin?.requestMessageId;
            const flush = (): void => {
              if (!a) {
                // No buffer (e.g. hub restarted mid-turn and the offline sweep dropped it).
                // The daemon carries the final reply text on turn-finished so the answer
                // can still land in history instead of leaving a prompt with no reply.
                // Presence (not truthiness): an empty-string reply is still a reply.
                // A failed turn without a reply text falls back to its errorMessage —
                // an error row closes the hole for failures the same way text does
                // for successes.
                // Silent overflow tips are toast-only: do not persist an empty out row.
                if (event.silent && (event.text === undefined || event.text === "")) {
                  slotAnchors.take(instanceId, event.sessionAlias, event.recoveryId);
                  return;
                }
                const slot = resolveFinishSlot(event.sessionAlias, {
                  recoveryId: event.recoveryId,
                  startedAfterSeq: event.startedAfterSeq,
                  startedAt: event.startedAt,
                });
                const trigger = peerTriggerMessageId ? { peerTriggerMessageId } : {};
                if (event.text !== undefined) {
                  appendAssistantOut(event.sessionAlias, event.text, { ...trigger, turnStatus: turnStatusOf(event.ok, event.cancelled) }, slot);
                } else if (!event.ok && event.errorMessage !== undefined) {
                  appendAssistantOut(event.sessionAlias, event.errorMessage, { ...trigger, turnStatus: turnStatusOf(event.ok, event.cancelled) }, slot);
                } else {
                  logger.warn("relay.event.turn_finished_without_content", "turn finished with no buffered content", {
                    instanceId, sessionAlias: event.sessionAlias,
                  });
                }
                return;
              }
              const steps = [...a.steps.values()];
              // Treat whitespace-only reasoning as absent: it would otherwise persist as an
              // empty `structured.reasoning` and render as a blank reasoning panel in history.
              const hasReasoning = a.reasoning.trim().length > 0;
              const hasStructured = steps.length > 0 || hasReasoning;
              // Same resolution as the recovered-offline path: streamed text wins; a
              // FAILED turn with no streamed output must surface its errorMessage
              // instead of leaving a prompt with no answer (the exact hole recovery
              // closes for successes).
              const text = a.text || (!event.ok && event.errorMessage !== undefined ? event.errorMessage : a.text);
              // Presence semantics, matching the no-buffer and recovered-offline paths:
              // an empty SUCCESSFUL reply is still a reply and gets its row — a buffered
              // turn that ran and returned nothing must not leave a prompt with no
              // answer (and its receipt is already committed, so the entry can never be
              // re-delivered to backfill it). A failed turn with truly nothing to say
              // still leaves no row.
              // Silent overflow tips skip that empty-success row so the toast is not
              // duplicated as a blank chat bubble.
              if (event.silent && !hasStructured && text === "") {
                slotAnchors.take(instanceId, event.sessionAlias, event.recoveryId);
                return;
              }
              if (hasStructured || text !== "" || event.ok) {
                const turnStatus = turnStatusOf(event.ok, event.cancelled);
                const trigger = peerTriggerMessageId ? { peerTriggerMessageId } : {};
                const structured = hasStructured
                  ? { toolSteps: steps, ...(hasReasoning ? { reasoning: a.reasoning } : {}), ...(a.parts.length ? { parts: a.parts } : {}), ...(a.truncated ? { truncated: true } : {}), ...trigger, turnStatus }
                  : { ...(a.truncated ? { truncated: true } : {}), ...trigger, turnStatus };
                slotAnchors.take(instanceId, event.sessionAlias, event.recoveryId);
                appendAssistantOut(event.sessionAlias, text, structured, {
                  slotAfterId: a.slotAfterId,
                  startedAt: a.startedAt,
                  startedAfterSeq: a.startedAfterSeq,
                });
              } else {
                slotAnchors.take(instanceId, event.sessionAlias, event.recoveryId);
              }
            };
            const recoveryId = event.recoveryId;
            if (recoveryId) {
              // Message + receipt must commit as ONE unit: a crash between them would
              // either lose the dedup guard (double-persist on redelivery) or leak a
              // receipt for rows that never landed. The ack goes out ONLY after the
              // commit — confirming on the connector's ws flush would clear its FIFO
              // before the hub actually persisted, leaving a permanent history hole
              // if the hub dies in between.
              try {
                db.transaction(() => {
                  flush();
                  recoveryReceipts.remember(instanceId, recoveryId);
                });
              } catch (err) {
                // The connector only re-sends pending entries on reconnect, so a
                // silent persistence failure would strand this turn in its FIFO until
                // eviction. Force a reconnect: the re-auth pushes a fresh state sync
                // and the entry gets another chance (deduped by receipt if it already
                // landed on a partial write).
                gateway.disconnect(instanceId);
                throw err;
              }
              if (promptRequestId) {
                removePendingWebPrompt(promptRequestId);
              }
              gateway.sendEvent(instanceId, MSG.instanceRecoveryAck, { recoveryIds: [recoveryId] } satisfies InstanceRecoveryAckPayload);
            } else {
              flush();
              if (promptRequestId) {
                removePendingWebPrompt(promptRequestId);
              }
            }
            if (a?.notification?.origin === "relay-web" && !event.peerOrigin && event.cancelled !== true) {
              const instanceName = instances.getOwned(instanceId, accountId)?.name ?? instanceId;
              const completedText = a.text || event.text || "";
              const notifId = `turn-${instanceId}-${event.sessionAlias}-${promptRequestId ?? recoveryId ?? Date.now()}`;
              void pushNotifier.sendTurnCompletion(accountId, {
                instanceId,
                instanceName,
                sessionAlias: event.sessionAlias,
                text: completedText,
                ok: event.ok,
                errorMessage: event.errorMessage,
              });
              webGateway.broadcast(accountId, {
                kind: "turn-completion",
                instanceId,
                sessionAlias: event.sessionAlias,
                notificationId: notifId,
                ok: event.ok,
                text: completedText,
                errorMessage: event.errorMessage,
              });
            }
          } else if (event.type === "turn-usage") {
            // Ordinary session meter only. Conversation-correlated usage stays
            // off the sessionUsage map so hidden Bot aliases cannot reappear as
            // active-turn/session context bars.
            if (!event.conversation) {
              sessionUsage.set(key(instanceId, event.sessionAlias), { used: event.used, size: event.size, ...(event.cost ? { cost: event.cost } : {}), ...(event.breakdown ? { breakdown: event.breakdown } : {}) });
            }
          } else if (event.type === "agent-commands") {
            if (event.conversation?.botId) {
              conversationCommands.set(conversationCommandKey(
                instanceId,
                event.conversation.conversationId,
                event.conversation.topicId,
                event.conversation.botId,
              ), {
                conversationId: event.conversation.conversationId,
                topicId: event.conversation.topicId,
                botId: event.conversation.botId,
                commands: event.commands,
              });
            } else if (!event.conversation) {
              sessionCommands.set(key(instanceId, event.sessionAlias), event.commands);
            }
          } else if (event.type === "session-history") {
            // Seed a freshly-attached native session's recovered prior conversation into
            // history (one-time). Guard against re-seeding an already-populated session so a
            // redelivered event can't duplicate the backlog.
            const existing = messages.listBySession(accountId, instanceId, event.sessionAlias, { limit: 1 });
            if (existing.messages.length === 0) {
              for (const row of event.messages) {
                messages.append(instanceId, event.sessionAlias, row.direction, row.text, row.structured ? capSeededStructured(row.structured) : row.structured);
              }
            }
          } else if (event.type === "session-agent-switch") {
            // Core emits this after the switched turn's finish row. Appending it
            // here keeps a received peer card directly adjacent to its reply.
            messages.append(instanceId, event.sessionAlias, "out", event.text, {
              agentSwitch: event.agentSwitch,
            });
          } else if (event.type === "agent-message") {
            const updated = messages.updateAgentMessage(
              instanceId,
              event.sessionAlias,
              event.message,
            );
            if (!updated) {
              const direction = event.message.direction === "sent" ? "out" : "in";
              messages.append(
                instanceId,
                event.sessionAlias,
                direction,
                event.message.content,
                { agentMessage: event.message },
                undefined,
                undefined,
                new Date(event.message.createdAt).toISOString(),
              );
              // A peer turn's inbound row is appended HERE, after its turn-started,
              // so the reconcile that ran then had no row to stamp. The turn's
              // buffer still holds the core's node id: stamp the row now or the Web
              // never offers a fork on the prompt that triggered this turn.
              //
              // Gate on peerTriggerMessageId: a BUSY target writes the card at
              // delivery time while SOME OTHER turn's buffer is live. Stamping
              // from that unrelated buffer paints the card with the live turn's
              // node id — the Web then offers a per-message fork that forks at
              // the wrong prompt. The busy/queued path is stamped later by
              // reconcileInboundPrompt once THIS turn's turn-started arrives
              // (findByPeerMessage). Only stamp here when the live buffer is
              // actually the turn that this card triggered.
              const pending = turnBuffers.get(key(instanceId, event.sessionAlias));
              if (
                pending?.nodeId
                && direction === "in"
                && pending.peerTriggerMessageId === event.message.messageId
              ) {
                messages.attachNodeId(instanceId, event.sessionAlias, pending.nodeId, {
                  peerMessageId: event.message.messageId,
                });
              }
            }
          } else if (event.type === "agent-message-completion") {
            // v0.3: completion-status PATCH. Only flips the terminal status on
            // the already-persisted sender card — the durable row's content,
            // peer, conversation and completion mode are never rebuilt here.
            messages.patchAgentMessageCompletionStatus(
              instanceId,
              event.sessionAlias,
              event.messageId,
              event.completionStatus,
            );
          }
        } else if (envelope.type === MSG.instanceStateSync) {
          if (!validInstanceStateSync(envelope.payload)) {
            // Malformed sync from a buggy/hostile connector: drop it and leave this
            // instance's in-memory state untouched (same posture as relay.event.invalid).
            logger.debug("relay.event.invalid", "dropped malformed instance state sync", { instanceId });
            return;
          }
          const sync = envelope.payload as InstanceStateSyncPayload;
          // Recency guards against duplicate persists. A sync is re-sent whenever the
          // previous send wasn't confirmed (or the connector simply reconnects again),
          // so blind appends would duplicate transcript rows. The last few rows are
          // enough precision: a recovered prompt/answer is always among the newest
          // entries in its session when the sync lands.
          const hasRecentRow = (sessionAlias: string, direction: "in" | "out", text: string): boolean =>
            recentRows(sessionAlias).some((m) => m.direction === direction && m.text === text);
          // Pair matching for the finishedOffline out row: a previous sync persists a
          // recovered turn as an adjacent `in`(prompt) → `out`(reply) pair, so matching
          // the PAIR means two different turns that happen to produce identical reply
          // text ("ok", "/status" output, …) are NOT deduped into each other the way a
          // bare text match would — only an actual redelivery matches.
          const hasRecentTurnPair = (sessionAlias: string, prompt: string, outText: string): boolean => {
            const rows = recentRows(sessionAlias);
            for (let i = 0; i + 1 < rows.length; i++) {
              const cur = rows[i]!;
              const next = rows[i + 1]!;
              if (cur.direction === "in" && cur.text === prompt && next.direction === "out" && next.text === outText) return true;
            }
            return false;
          };
          // The WHOLE reconciliation is wrapped so ANY database failure — not just the
          // finished-entry transactions — forces a reconnect: the connector only
          // re-sends its state sync on re-auth, so a silent failure would strand the
          // active turn (its prompt row never lands) with no way to retry. Database
          // work happens BEFORE the in-memory replacement, so a failure never leaves
          // half-updated hub state behind.
          try {
            // 1. Finished turns are reconciled FIRST, so their rows land before any
            //    active-turn prompt backfill (message order). A finished entry and a
            //    running turn may share a sessionAlias legitimately (turn A finished
            //    while the queue started turn B on the same session) — they are
            //    distinguished by recoveryId, NOT by alias.
            const activeRecoveryIds = new Set(sync.turns.flatMap((t) => t.recoveryId ? [t.recoveryId] : []));
            // Recovery ids to ack once their (message + receipt) transactions below
            // have all committed — one ack frame, sent after the loop.
            const ackedRecoveryIds: string[] = [];
            for (const finished of sync.finishedOffline) {
              // Truly contradictory (the SAME turn listed as both finished and running):
              // trust the running turn; it will flush normally. Different turns on the
              // same alias are both persisted.
              if (finished.recoveryId && activeRecoveryIds.has(finished.recoveryId)) continue;
              let grant: WebPromptGrant | undefined;
              if (typeof finished.promptRequestId === "string") {
                const g = pendingWebPrompts.get(finished.promptRequestId);
                if (g && g.instanceId === instanceId && g.sessionAlias === finished.sessionAlias) {
                  grant = g;
                }
              }
              // A failed turn with no (or an empty) reply must surface its error text,
              // never an empty out row: the connector's accumulator starts text at ""
              // and a legacy/buggy sync may ship text:"" alongside errorMessage.
              const text = finished.ok
                ? finished.text
                : (finished.text ? finished.text : finished.errorMessage);
              const recoveryId = finished.recoveryId;
              if (recoveryId && recoveryReceipts.has(instanceId, recoveryId)) {
                // Already committed (live flush or a previous sync) but the connector
                // never got the ack — re-ack so its FIFO can finally drop the entry.
                ackedRecoveryIds.push(recoveryId);
                if (grant && finished.promptRequestId) {
                  removePendingWebPrompt(finished.promptRequestId);
                }
                continue;
              }
              const fingerprint = `${instanceId}\0${finished.sessionAlias}\0${finished.prompt ?? ""}\0${text ?? ""}`;
              if (!recoveryId && recoveredFingerprints.has(fingerprint)) {
                if (grant && finished.promptRequestId) {
                  removePendingWebPrompt(finished.promptRequestId);
                }
                continue;
              }
              const alreadyPersisted = !recoveryId && text !== undefined
                ? finished.prompt !== undefined
                  ? hasRecentTurnPair(finished.sessionAlias, finished.prompt, text)
                  : hasRecentRow(finished.sessionAlias, "out", text)
                : false;
              // The reply row(s) and the receipt are written in ONE transaction (the
              // same invariant as the live turn-finished flush): a crash between them
              // would re-append the whole group on redelivery. `truncated` rides the
              // structured metadata so a capped reply never reads as a complete one.
              const persist = (): void => {
                if (!alreadyPersisted) {
                  reconcileInboundPrompt(
                    finished.sessionAlias,
                    {
                      prompt: finished.prompt, queueItemId: finished.queueItemId, scheduled: finished.scheduled, promptRequestId: finished.promptRequestId, nodeId: finished.nodeId,
                    },
                    false,
                  );
                }
                // Presence (not truthiness): an empty-string reply still gets its row.
                if (text !== undefined && !alreadyPersisted) {
                  const slot = resolveFinishSlot(finished.sessionAlias, {
                    recoveryId: finished.recoveryId,
                    startedAfterSeq: finished.startedAfterSeq,
                    startedAt: finished.startedAt,
                  });
                  appendAssistantOut(
                    finished.sessionAlias,
                    text,
                    {
                      ...(finished.truncated ? { truncated: true } : {}),
                      ...(finished.peerTriggerMessageId ? { peerTriggerMessageId: finished.peerTriggerMessageId } : {}),
                      turnStatus: turnStatusOf(finished.ok, finished.cancelled),
                    },
                    slot,
                  );
                } else {
                  slotAnchors.take(instanceId, finished.sessionAlias, finished.recoveryId);
                }
              };
              if (recoveryId) {
                db.transaction(() => {
                  persist();
                  recoveryReceipts.remember(instanceId, recoveryId);
                });
                ackedRecoveryIds.push(recoveryId);
                if (grant && finished.promptRequestId) {
                  removePendingWebPrompt(finished.promptRequestId);
                }
              } else {
                persist();
                rememberFingerprint(fingerprint);
                if (grant && finished.promptRequestId) {
                  removePendingWebPrompt(finished.promptRequestId);
                }
              }
              if (grant && !finished.scheduled && finished.cancelled !== true) {
                const instanceName = instances.getOwned(instanceId, accountId)?.name ?? instanceId;
                const completedText = text ?? "";
                const notifId = `turn-${instanceId}-${finished.sessionAlias}-${finished.promptRequestId ?? recoveryId ?? fingerprint}`;
                void pushNotifier.sendTurnCompletion(accountId, {
                  instanceId,
                  instanceName,
                  sessionAlias: finished.sessionAlias,
                  text: completedText,
                  ok: finished.ok,
                  errorMessage: finished.errorMessage,
                });
                webGateway.broadcast(accountId, {
                  kind: "turn-completion",
                  instanceId,
                  sessionAlias: finished.sessionAlias,
                  notificationId: notifId,
                  ok: finished.ok,
                  text: completedText,
                  errorMessage: finished.errorMessage,
                });
              }
            }
            if (ackedRecoveryIds.length > 0) {
              gateway.sendEvent(instanceId, MSG.instanceRecoveryAck, { recoveryIds: ackedRecoveryIds } satisfies InstanceRecoveryAckPayload);
            }
            // 2. Active-turn prompt reconciliation (database only) — still before any
            //    in-memory change, so a failure here leaves the OLD hub state intact
            //    and the connector retries the whole sync on reconnect.
            for (const turn of sync.turns) {
              reconcileInboundPrompt(
                turn.sessionAlias,
                { prompt: turn.prompt, queueItemId: turn.queueItemId, scheduled: turn.scheduled, promptRequestId: turn.promptRequestId, nodeId: turn.nodeId },
                false,
              );
            }
            // 3. Replace in-memory state now that the DB work committed.
            const prefix = `${instanceId}\0`;
            for (const k of turnBuffers.keys()) if (k.startsWith(prefix)) turnBuffers.delete(k);
            for (const k of sessionUsage.keys()) if (k.startsWith(prefix)) sessionUsage.delete(k);
            for (const k of sessionCommands.keys()) if (k.startsWith(prefix)) sessionCommands.delete(k);
            for (const turn of sync.turns) {
              let notification: TurnNotificationContext | undefined;
              if (!turn.scheduled && typeof turn.promptRequestId === "string") {
                const grant = pendingWebPrompts.get(turn.promptRequestId);
                if (grant && grant.instanceId === instanceId && grant.sessionAlias === turn.sessionAlias) {
                  grant.state = "active";
                  grant.createdAt = nowMs();
                  notification = { origin: "relay-web", promptRequestId: turn.promptRequestId };
                }
              }
              const text = turn.text.slice(0, STATE_SYNC_TEXT_CAP);
              const reasoning = turn.reasoning.slice(0, REASONING_CAP);
              const steps = turn.steps.slice(0, MAX_TOOL_STEPS).map(capToolStep);
              // The mirror ships flat text/reasoning/steps; rebuild the ordered `parts`
              // so snapshot and flush treat this identically to a live accumulator —
              // subsequent turn-output/tool-event appends and turn-finished flush keep
              // working unchanged (text last, as it postdates activity in live order).
              const parts: TurnPartDto[] = turn.parts
                ? capSyncedParts(turn.parts)
                : steps.map((step) => ({ type: "tool", step }));
              if (!turn.parts) {
                if (reasoning.trim()) parts.push({ type: "reasoning", text: reasoning });
                if (text) parts.push({ type: "text", text });
              }
              turnBuffers.set(key(instanceId, turn.sessionAlias), {
                text,
                steps: new Map(steps.map((s) => [s.toolCallId, s])),
                reasoning,
                parts,
                // Restored original start so the elapsed-time HUD survives the restart.
                startedAt: turn.startedAt,
                // Durable insert-order slot: prefer the SQLite anchor from the original
                // turn-started (exact recoveryId, or per-session legacy key). A miss
                // snapshots lastId AFTER prompt reconcile — leftover anchors from
                // expired turns are never inherited. Mid-turn cards were not persisted
                // while the Hub was down.
                ...(() => {
                  const slot = restoreRunningSlot(turn.sessionAlias, {
                    recoveryId: turn.recoveryId,
                    startedAfterSeq: turn.startedAfterSeq,
                    startedAt: turn.startedAt,
                  });
                  return {
                    slotAfterId: slot.slotAfterId,
                    ...(slot.startedAfterSeq !== undefined ? { startedAfterSeq: slot.startedAfterSeq } : {}),
                  };
                })(),
                // A mirror that capped this turn at STATE_SYNC_TEXT_CAP marks it so the
                // final flush persists structured.truncated instead of a gappy reply
                // that reads as complete.
                ...(turn.truncated ? { truncated: true } : {}),
                ...(turn.peerTriggerMessageId ? { peerTriggerMessageId: turn.peerTriggerMessageId } : {}),
                ...(notification ? { notification } : {}),
                ...(turn.conversation ? { conversation: turn.conversation } : {}),
              });
            }
            const productSessionAliases = new Set<string>();
            for (const turn of sync.turns) {
              if (turn.conversation) productSessionAliases.add(turn.sessionAlias);
            }
            for (const finished of sync.finishedOffline) {
              if (finished.conversation) productSessionAliases.add(finished.sessionAlias);
            }
            for (const meter of sync.usage) {
              if (productSessionAliases.has(meter.sessionAlias)) continue;
              sessionUsage.set(key(instanceId, meter.sessionAlias), { used: meter.used, size: meter.size, ...(meter.cost ? { cost: meter.cost } : {}), ...(meter.breakdown ? { breakdown: meter.breakdown } : {}) });
            }
            for (const entry of sync.commands) {
              if (productSessionAliases.has(entry.sessionAlias)) continue;
              sessionCommands.set(key(instanceId, entry.sessionAlias), entry.commands);
            }
            if (sync.conversationCommands) {
              for (const k of conversationCommands.keys()) if (k.startsWith(prefix)) conversationCommands.delete(k);
              for (const row of sync.conversationCommands) {
                conversationCommands.set(conversationCommandKey(instanceId, row.conversationId, row.topicId, row.botId), {
                  conversationId: row.conversationId,
                  topicId: row.topicId,
                  botId: row.botId,
                  commands: row.commands,
                });
              }
            }
            // Drop leftover anchors the connector no longer reports (expired /
            // FIFO-evicted pendingFinished). A later turn must not inherit them.
            const keepAnchors = new Set<string>();
            for (const turn of sync.turns) keepAnchors.add(canonicalRecoveryId(turn.sessionAlias, turn.recoveryId));
            for (const finished of sync.finishedOffline) keepAnchors.add(canonicalRecoveryId(finished.sessionAlias, finished.recoveryId));
            slotAnchors.retain(instanceId, keepAnchors);
            webGateway.broadcast(accountId, { kind: "state-snapshot", instanceId, ...stateSnapshot(instanceId) });
          } catch (err) {
            // Same posture as the live flush: a persistence failure must never be
            // silent — force a reconnect so the connector re-sends its state sync and
            // the whole reconciliation gets a fresh attempt (old memory state intact).
            gateway.disconnect(instanceId);
            throw err;
          }
        } else if (envelope.type === MSG.instanceNotice) {
          const notice = envelope.payload as InstanceNoticePayload;
          webGateway.broadcast(accountId, { kind: "notice", instanceId, notice });
          if (notice.kind === "task-completion") {
            const instanceName = instances.getOwned(instanceId, accountId)?.name ?? instanceId;
            // Fire-and-forget: push delivery must never block the WS broadcast or
            // the persist path; failures are logged inside PushNotifier.
            void pushNotifier.sendTaskCompletion(accountId, { instanceId, instanceName, text: notice.text });
          }
        }
      } catch (err) {
        logger.error("relay.event.persist_failed", "failed to persist instance event", { instanceId, error: String(err) });
      }
    },
  });
  gatewayRef = gateway;
  const app = createApp({
    accounts, instances, messages, gateway, webRoot: options.webRoot,
    // NOTE: no historyRetentionDays / maxMessagesPerSession — both are
    // @deprecated on AppDeps and unread. Kept out so a future reader does
    // not mistake them for live config.
    activeTurns: listActiveTurns,
    sessionUsage: listSessionUsage,
    sessionCommands: listSessionCommands,
    conversationCommands: listConversationCommands,
    trustProxy: options.trustProxy,
    now: options.now,
    checkUpdate: createRelayUpdateChecker({ current: readRelayVersion() }),
    vapidPublicKey: vapid ? () => vapid.publicKey : undefined,
    pushSubscriptions,
    interactions,
    onWebPromptCreated: ({ promptRequestId, instanceId, sessionAlias }) => {
      recordPendingWebPrompt(promptRequestId, instanceId, sessionAlias);
    },
    onWebPromptRejected: (promptRequestId) => {
      removePendingWebPrompt(promptRequestId);
    },
    onWebPromptQueued: ({ promptRequestId, instanceId, queueItemId }) => {
      associateQueueItem(promptRequestId, instanceId, queueItemId);
    },
    onWebPromptQueueCancelled: (instanceId, queueItemId) => {
      cancelPendingQueueItem(instanceId, queueItemId);
    },
    onWebPromptSessionCleared: (instanceId, sessionAlias) => {
      clearPendingForSession(instanceId, sessionAlias);
    },
    turnSlotAnchors: slotAnchors,
  });
  const completionRouteSweepTimer = setInterval(
    () => gateway.sweepExpiredCompletionRoutes(),
    60 * 60_000,
  );
  completionRouteSweepTimer.unref?.();
  // Quiescent TTL reaper for abandoned desktop streams (browser never
  // attached): reserve()-driven sweep alone cannot fire when no new desktop
  // opens arrive. Interval matches the desktop ticket/reservation TTL so an
  // orphan connector tunnel + pre-attach buffer can never outlive one TTL
  // window past expiry. Routes through the single closeStream path.
  const desktopSweepTimer = setInterval(
    () => desktop.sweepExpired(),
    DESKTOP_TICKET_TTL_MS,
  );
  desktopSweepTimer.unref?.();
  return {
    db,
    accounts,
    instances,
    messages,
    recoveryReceipts,
    slotAnchors,
    pushSubscriptions,
    pushNotifier,
    gateway,
    webGateway,
    rpcWeb,
    desktop,
    desktopStreamOwners,
    stateSnapshot,
    // Pending interactions, so the web subscribe path can replay what is still
    // open to a socket that connected after the form was announced.
    interactions,
    pendingWebPromptsCount: () => pendingWebPrompts.size,
    app,
    close: () => {
      clearInterval(completionRouteSweepTimer);
      clearInterval(desktopSweepTimer);
      rpcWeb.close();
      db.close();
    },
  };
}

export interface StartRelayOptions {
  dbPath: string;
  httpPort: number;
  /**
   * Dedicated instance-gateway port (legacy two-port layout). Omit (default) to
   * merge the gateway onto the HTTP port: connectors then reach it via a WS
   * upgrade at `/` or `/gateway`, so a single port + domain serves everything.
   */
  wsPort?: number;
  host?: string;
  webRoot?: string;
  /**
   * @deprecated Retired with server-side history: accepted so old callers
   * keep compiling, but never read — the hub no longer prunes by age.
   * Not forwarded to the runtime.
   */
  historyRetentionDays?: number;
  requestTimeoutMs?: number;
  trustProxy?: boolean;
  /** Web push VAPID config; forwarded to createRelayRuntime. */
  vapid?: VapidConfig | null;
  logger?: RelayLogger;
}

export interface RunningRelay {
  runtime: RelayRuntime;
  httpPort: number;
  /** The dedicated gateway port, or `null` when the gateway is merged onto the HTTP port. */
  wsPort: number | null;
  close(): Promise<void>;
}

export async function startRelayServer(options: StartRelayOptions): Promise<RunningRelay> {
  const runtime = await createRelayRuntime(options.dbPath, {
    webRoot: options.webRoot,
    serving: true,
    requestTimeoutMs: options.requestTimeoutMs,
    vapid: options.vapid,
    trustProxy: options.trustProxy,
    logger: options.logger,
  });
  const host = options.host ?? "0.0.0.0";

  // Memory store self-caps on write (per-session ring + global budget);
  // the hourly pass only enforces the global count cap — no age prune
  // (an age of 0 would wipe everything older than this instant).
  const retention = { maxPerSession: MEMORY_GLOBAL_MAX_ROWS };
  const stopMaintenance = startMaintenanceLoop(
    { accounts: runtime.accounts, instances: runtime.instances, messages: runtime.messages, recoveryReceipts: runtime.recoveryReceipts },
    retention,
    60 * 60 * 1000,
  );

  // serve() returns the server synchronously; listeningListener fires when bound.
  const httpServer: ServerType = await new Promise((resolve, reject) => {
    let server: ServerType;
    try {
      server = serve(
        { fetch: runtime.app.fetch, port: options.httpPort, hostname: host },
        () => resolve(server),
      );
    } catch (err) {
      reject(err);
    }
  });

  // Default (merged): the instance gateway shares the HTTP port, handled as a
  // noServer WS upgrade alongside the dashboard's `/ws`. Passing `wsPort` opts
  // into the legacy dedicated-port layout (e.g. to firewall the gateway apart).
  const dedicated = options.wsPort !== undefined;
  // Shared desktop binary planes: 1 MiB frame gate matching the hub's
  // DESKTOP_WS_MAX_PAYLOAD_BYTES. Independent connections so framebuffer bursts
  // never share head-of-line blocking with /ws control. Both the dedicated
  // gateway-port listener below and the merged httpServer 'upgrade' handler
  // route into these.
  const webWss = new WebSocketServer({ noServer: true, maxPayload: WEB_CLIENT_MAX_PAYLOAD_BYTES });
  const rpcWss = new WebSocketServer({ noServer: true, maxPayload: WEB_CLIENT_MAX_PAYLOAD_BYTES });
  const desktopBrowserWss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_WS_MAX_PAYLOAD_BYTES });
  const desktopConnectorWss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_WS_MAX_PAYLOAD_BYTES });
  let wss: WebSocketServer | undefined;
  let gatewayWss: WebSocketServer | undefined;
  let dedicatedControlWss: WebSocketServer | undefined;
  // Dedicated gateway port's HTTP server (ws needs a server to attach to in
  // noServer mode). Declared here so close() and wsPort can reach it.
  let gatewayHttpServer: ServerType | undefined;
  if (dedicated) {
    // Same desktop hard gate as the merged listener: upgrades are routed by
    // path BEFORE the WS handshake completes, so `/desktop/instance` consumes
    // its connector ticket at request time (a raw prober that never finishes
    // the upgrade still burns it), and the binary plane runs under the 1 MiB
    // DESKTOP_WS_MAX_PAYLOAD_BYTES gate. ws's noServer mode attaches to a
    // Node HTTP server, so bind our own and route upgrades from it.
    // Block-local + non-nullable: the outer declaration stays `| undefined`
    // for close()/wsPort, and TS narrowing would not survive into the async
    // listen callback (TS18048) if we used the outer name there.
    const dedicatedHttpServer = createServer((req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain" });
      res.end("Upgrade Required");
    });
    gatewayHttpServer = dedicatedHttpServer;
    wss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_WS_MAX_PAYLOAD_BYTES });
    dedicatedControlWss = new WebSocketServer({ noServer: true });
    dedicatedHttpServer.on("upgrade", (req, socket, head) => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      // Connector desktop binary plane (never a separate VNC port): the ticket
      // is consumed BEFORE the handshake completes and a rejected ticket is
      // closed with 4403, exactly like the merged listener's failure mode.
      if (path === "/desktop/instance") {
        const ticket = desktopTicketFromUrl(req.url ?? "");
        if (!ticket) { try { socket.destroy(); } catch { /* gone */ } return; }
        const precheck = runtime.desktop.precheckConnectorTicket(ticket);
        if (!precheck.ok) { try { socket.destroy(); } catch { /* gone */ } return; }
        desktopConnectorWss.handleUpgrade(req, socket, head, (ws) => {
          const attached = runtime.desktop.attachConnector(precheck.claim, adaptDesktopSocket(ws));
          if (!attached.ok) {
            try { ws.close(4403, attached.reason); } catch { /* gone */ }
          }
        });
        return;
      }
      // Instance control: the gateway's own credential handshake authenticates
      // the connector (no cookie on this plane).
      dedicatedControlWss!.handleUpgrade(req, socket, head, (ws) => runtime.gateway.handleConnection(ws));
    });
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: unknown) => reject(err instanceof Error ? err : new Error(String(err)));
      dedicatedHttpServer.once("error", onErr);
      dedicatedHttpServer.listen(options.wsPort, host, () => {
        dedicatedHttpServer.removeListener("error", onErr);
        resolve();
      });
    });
  } else {
    gatewayWss = new WebSocketServer({ noServer: true });
  }

  httpServer.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path === "/ws/rpc") {
      const token = parseCookie(req.headers.cookie ?? "")["xrelay_session"];
      const account = token ? runtime.accounts.getSessionAccount(token) : null;
      if (!account) { socket.destroy(); return; }
      rpcWss.handleUpgrade(req, socket, head, (ws) => {
        runtime.rpcWeb.register(account.id, ws);
      });
      return;
    }
    if (path === "/ws") {
      const token = parseCookie(req.headers.cookie ?? "")["xrelay_session"];
      const account = token ? runtime.accounts.getSessionAccount(token) : null;
      if (!account) { socket.destroy(); return; }
      webWss.handleUpgrade(req, socket, head, (ws) => {
        runtime.webGateway.register(account.id, ws);
        ws.on("message", (data: unknown) => handleWebClientMessage({
          instances: runtime.instances,
          gateway: runtime.gateway,
          webGateway: runtime.webGateway,
          stateSnapshot: runtime.stateSnapshot,
          desktop: {
            reserve: (reserveAccountId, instanceId) => {
              const reserved = runtime.desktop.reserve({
                accountId: reserveAccountId,
                instanceId,
                ttlMs: DESKTOP_TICKET_TTL_MS,
              });
              if (!reserved.ok) return reserved;
              return { ok: true as const, streamId: reserved.record.streamId };
            },
            mintConnectorTicket: (streamId, ticketAccountId, instanceId) =>
              runtime.desktop.ticketStore.mintTicket({ streamId, accountId: ticketAccountId, instanceId, side: "connector" }),
            mintBrowserTicket: (streamId, ticketAccountId, instanceId) =>
              runtime.desktop.mintBrowserTicket({ streamId, accountId: ticketAccountId, instanceId }),
            markReady: (streamId, security) => runtime.desktop.reportConnectorReady(streamId, security),
            cancel: (streamId, reason) => {
              runtime.desktopStreamOwners.delete(streamId);
              runtime.desktop.closeStream(streamId, reason);
            },
            cancelPendingByRequest: (requestId, ownerViewerId, reason) =>
              cancelViewerDesktopStreamByRequest(
                runtime.gateway,
                runtime.desktop,
                runtime.desktopStreamOwners,
                requestId,
                ownerViewerId,
                reason,
              ),
            ownsStream: (streamId, ownerViewerId) => runtime.desktopStreamOwners.get(streamId)?.viewerId === ownerViewerId,
            // Hub-stamped identity for the stream. Returned to the close path so
            // the connector cancel goes to the instance that actually owns the
            // stream, never to whatever `instanceId` the browser put on the wire.
            streamOwner: (streamId) => runtime.desktopStreamOwners.get(streamId),
            trackOwner: (streamId, owner) => {
              runtime.desktopStreamOwners.set(streamId, owner);
            },
          },
          interactions: runtime.interactions,
        }, account.id, ws, String(data)));
      });
      return;
    }
    // Browser desktop binary plane (same HTTP/dashboard port as /ws, separate
    // connection): cookie-authenticated, then single-use ticket in the query.
    if (path === "/desktop/observe") {
      const token = parseCookie(req.headers.cookie ?? "")["xrelay_session"];
      const account = token ? runtime.accounts.getSessionAccount(token) : null;
      if (!account) { socket.destroy(); return; }
      const ticket = desktopTicketFromUrl(req.url ?? "");
      if (!ticket) { socket.destroy(); return; }
      desktopBrowserWss.handleUpgrade(req, socket, head, (ws) => {
        // Enforce the ticket's account binding against the upgrade's cookie
        // identity: account B presenting account A's unconsumed ticket burns
        // the ticket (single-use consume) and gets 4403, never the stream.
        const attached = runtime.desktop.attachBrowser(ticket, adaptDesktopSocket(ws), account.id);
        if (!attached.ok) {
          try { ws.close(4403, attached.reason); } catch { /* already gone */ }
        }
      });
      return;
    }
    // Merged gateway: connectors dial the bare host (root) or an explicit
    // `/gateway`. Auth is the gateway's own token/credential handshake, so no
    // cookie gate here. In dedicated --ws-port mode the gateway lives on that
    // port alone (so it can be firewalled apart), so `gatewayWss` stays
    // undefined and these paths reject here.
    if (gatewayWss && (path === "/" || path === "/gateway" || path.startsWith("/gateway/"))) {
      gatewayWss.handleUpgrade(req, socket, head, (ws) => runtime.gateway.handleConnection(ws));
      return;
    }
    // Connector desktop binary plane. Merged mode shares the HTTP port; in
    // dedicated --ws-port mode the plane is served ONLY on the dedicated
    // listener — exposing it on both ports would defeat the port split the
    // operator asked for.
    if (!dedicated && path === "/desktop/instance") {
      const ticket = desktopTicketFromUrl(req.url ?? "");
      if (!ticket) { socket.destroy(); return; }
      // Same pre-upgrade consume as the dedicated listener: the ticket burns
      // even if the peer aborts mid-handshake, and connector `open` then
      // implies the hub already accepted this exact ticket.
      const precheck = runtime.desktop.precheckConnectorTicket(ticket);
      if (!precheck.ok) { socket.destroy(); return; }
      desktopConnectorWss.handleUpgrade(req, socket, head, (ws) => {
        const attached = runtime.desktop.attachConnector(precheck.claim, adaptDesktopSocket(ws));
        if (!attached.ok) {
          try { ws.close(4403, attached.reason); } catch { /* already gone */ }
        }
      });
      return;
    }
    socket.destroy();
  });

  const httpPort = (httpServer.address() as { port: number }).port;
  const wsPort = dedicated && gatewayHttpServer
    ? (gatewayHttpServer.address() as { port: number } | null)?.port ?? null
    : null;
  return {
    runtime,
    httpPort,
    wsPort,
    close: async () => {
      stopMaintenance();
      await new Promise<void>((resolve) => webWss.close(() => resolve()));
      await new Promise<void>((resolve) => desktopBrowserWss.close(() => resolve()));
      await new Promise<void>((resolve) => desktopConnectorWss.close(() => resolve()));
      if (gatewayWss) await new Promise<void>((resolve) => gatewayWss!.close(() => resolve()));
      if (dedicatedControlWss) await new Promise<void>((resolve) => dedicatedControlWss!.close(() => resolve()));
      if (wss) await new Promise<void>((resolve) => wss!.close(() => resolve()));
      if (gatewayHttpServer) {
        await new Promise<void>((resolve) => gatewayHttpServer!.close(() => resolve()));
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      rpcWss.close();
      runtime.close();
    },
  };
}
/** Extract the single-use `ticket` query param from a desktop upgrade URL. */
export function desktopTicketFromUrl(url: string): string | null {
  const query = url.split("?")[1] ?? "";
  for (const part of query.split("&")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx) !== "ticket") continue;
    // Fail closed on malformed percent-encoding: /desktop/instance is
    // reachable without authentication, so a request like `?ticket=%` must
    // reject as missing-ticket, never throw synchronously out of the
    // upgrade/connection handler (remote-triggerable process DoS).
    let ticket: string;
    try {
      ticket = decodeURIComponent(part.slice(idx + 1));
    } catch {
      return null;
    }
    if (ticket.length === 0 || ticket.length > MAX_DESKTOP_TICKET_LENGTH) return null;
    return ticket;
  }
  return null;
}

/** Adapt a `ws` binary socket to the desktop gateway's narrow socket surface. */
function adaptDesktopSocket(ws: {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
}): {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
} {
  // The `ws` client AND server sockets emit 'error' (bare ErrorEvent) before
  // 'close' on every abnormal shutdown. Without a persistent error listener
  // Node throws, which under `bun test` fails the entire file even when the
  // close path is fully handled.
  ws.on("error", () => {});
  return ws;
}

/**
 * Opt-in desktop forwarding stats. Off unless the operator asks for it: the
 * line is numbers-only (bytes each way, peak bufferedAmount, source pause
 * count/ms) and exists to diagnose a laggy remote desktop, not to be on by
 * default.
 */
export function desktopDiagnosticsFromEnv(env: Record<string, string | undefined>): boolean {
  const raw = env.XACPX_RELAY_DESKTOP_DIAGNOSTICS;
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function parseCookie(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
