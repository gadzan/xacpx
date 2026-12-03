import { RELAY_PROTOCOL_VERSION, type RelayEnvelope } from "./envelope.js";
import type { AgentAddressDto, AgentCommandDto, ControlEventDto, ConversationAgentSwitchDto, ConversationRunHistoryDetailDto, ConversationTurnCorrelationDto, InteractionRequestDto, InteractionSnapshotDto, MemberTurnSummaryDto, PeerMessageHistoryEntry, PeerTurnOriginDto, PlanEntryDto, PublishedAgentEndpointDto, ScheduledOriginDto, ToolStepDto, ToolStepKind, ToolStepStatus, TurnPartDto, UsageBreakdownDto, UsageCostDto } from "./dtos.js";
import type { RunsDetailsBatchResult, RunsTraceGetResult } from "./messages.js";
import { isBotAvatarConfig } from "./bot-avatar.js";
import {
  MAX_DESKTOP_ERROR_MESSAGE_LENGTH,
  MAX_DESKTOP_REQUEST_ID_LENGTH,
  MAX_DESKTOP_STREAM_ID_LENGTH,
  MAX_DESKTOP_WS_PATH_LENGTH,
  MAX_TERMINAL_ATTACHMENT_ID_LENGTH,
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ERROR_MESSAGE_LENGTH,
  MAX_TERMINAL_GENERATION_LENGTH,
  MAX_TERMINAL_ID_LENGTH,
  MAX_TERMINAL_INPUT_BYTES,
  MAX_TERMINAL_REBASE_TOTAL_BYTES,
  MAX_TERMINAL_REQUEST_ID_LENGTH,
  MAX_TERMINAL_ROWS,
  MAX_TERMINAL_SESSION_ALIAS_LENGTH,
  MAX_TOOL_STEPS,
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  REASONING_CAP,
  STATE_SYNC_PARTS_CAP,
  STATE_SYNC_TEXT_CAP,
  TERMINAL_REBASE_CHUNK_BYTES,
} from "./limits.js";
import { isDesktopSecurityKind, type DesktopCredential, type DesktopSecurityKind, type InstanceNoticePayload, type TerminalRole } from "./messages.js";
import { parseDesktopCredential } from "./desktop-credential.js";
import { hasOnlyKeys, isBoundedStr, isIntInRange, isNonNegInt, isStr, optBool, optNonNegInt, optNum, optStr, optStrArr, parseCanonicalBase64 } from "./validate-primitives.js";


/** Envelope `type` for every relay→web push. */
export const WEB_EVENT_TYPE = "web.event";

export type MessageDirection = "in" | "out";

export interface AttachmentMetadata {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  /** Downscaled data URL for images; omitted for files. */
  previewUrl?: string;
}

/** A cached chat line echoed to the web client. */
export interface MessageRecordDto {
  /** Monotonic row id from the hub store. Present on persisted rows (used as the
   *  pagination cursor for "load older"); absent on optimistic/live client rows. */
  id?: number;
  instanceId: string;
  sessionAlias: string;
  direction: MessageDirection;
  text: string;
  createdAt: string;
  /**
   * Epoch ms the assistant turn began (`LiveTurn.startedAt`). HUD telemetry only —
   * never a history-reorder key (peer/hub/browser clocks are not comparable).
   * Survives `view=compact`.
   */
  startedAt?: number;
  /**
   * Hub `messages.id` of the last transcript row at turn-start (0 = empty transcript).
   * History apply places this `out` immediately after that id; later-inserted rows
   * (received cards AND queued prompts) move after it. Omitted on legacy rows —
   * do not reorder those. Survives `view=compact`.
   */
  slotAfterId?: number;
  /**
   * Connector-local per-session seq at turn-start. Auxiliary to `slotAfterId` so a
   * Hub restart can map receive-order back to insert order. Survives `view=compact`.
   */
  startedAfterSeq?: number;
  /** Present while an inbound Web prompt is queued, so a history reload can still
   *  associate it with the later drain event. Cleared when execution starts. */
  queueItemId?: string;
  /**
   * The core's durable identity for this inbound prompt turn, stamped when the
   * hub persisted the row. A node fork names it as its source point; absent on
   * `out` rows, optimistic rows, and rows a pre-node-fork core produced.
   */
  nodeId?: string;
  /** Durable Session/Direct engine switch boundary; never carries handoff text. */
  agentSwitch?: ConversationAgentSwitchDto;
  /** Present on completed `out` turns (`toolSteps`/`reasoning`/`parts`), and on an
   *  `in` row produced by a fired scheduled task (`scheduled`, so the badge + "View"
   *  jump survive a history reload). `parts` is the ordered transcript; `toolSteps`/
   *  `reasoning` are a flat fallback for older rows that predate `parts`.
   *  `truncated` marks a recovered offline reply the connector capped at
   *  STATE_SYNC_TEXT_CAP — the persisted text is a prefix, not the full reply.
   *  `compact` is set by `GET .../messages?view=compact`: bulky tool details were
   *  omitted (collapsed cards still render); `GET .../messages/:id` returns the full row. */
  structured?: { toolSteps?: ToolStepDto[]; reasoning?: string; parts?: TurnPartDto[]; scheduled?: ScheduledOriginDto; truncated?: boolean; compact?: boolean; agentMessage?: PeerMessageHistoryEntry; agentSwitch?: ConversationAgentSwitchDto;
    /** Terminal status of the assistant turn, stamped by the hub at persist time so
     *  failure/cancel survive history convergence and page reload (the web-local
     *  `failed`/`status` flags live only on optimistic rows). Collapsing policies key
     *  off `error` — a failed turn's trace must stay unmissable. */
    turnStatus?: "done" | "cancelled" | "error";
    /** Which agent-message card this turn answered: the peer message id the turn was
     *  admitted for (source `turn-started.peerOrigin.requestMessageId`). That card is
     *  the turn's CAUSE, so history keeps it above this `out` row even though its Hub
     *  id is greater than `slotAfterId` (the turn starts before the card row exists).
     *  Absent on human/scheduled turns and on rows recovered without peerOrigin. */
    peerTriggerMessageId?: string; };
  attachments?: AttachmentMetadata[];
}

/** A snapshot of a turn still in flight on an instance, handed to a (re)connecting
 *  web client so a refresh mid-turn restores the live HUD / streaming bubble (and the
 *  session's "working" dot) instead of losing them until `turn-finished` persists.
 *  Mirrors the live `parts` transcript the streaming view builds. */
export interface LiveTurnSnapshotDto {
  instanceId: string;
  sessionAlias: string;
  parts: TurnPartDto[];
  status: "working" | "streaming";
  /** Epoch ms the turn began on the hub, so the elapsed-time HUD stays accurate. */
  startedAt: number;
  /**
   * Hub `messages.id` the live bubble is slotted after (0 = start of transcript).
   * Web places the live turn by this id, never by comparing clocks.
   */
  slotAfterId?: number;
  /**
   * Peer message id that admitted this turn (`turn-started.peerOrigin`). The received
   * card row is written AFTER the turn starts, so it can be newer than `slotAfterId`;
   * the live bubble still belongs after that card, which is the turn's cause.
   */
  peerTriggerMessageId?: string;
  /**
   * Exact Conversation/Run/MemberTurn join identity when this live turn belongs
   * to a Conversation Run. Additive; `sessionAlias` remains legacy plumbing.
   */
  conversation?: ConversationTurnCorrelationDto;
  /**
   * True when the hub capped this snapshot at STATE_SYNC_TEXT_CAP: content
   * after the cap is lost, so the trace must never certify the durable final
   * answer. Additive; absence means untruncated (old hubs never truncated).
   */
  truncated?: boolean;
}

/** The latest context-usage meter retained per session, handed to a (re)connecting web
 *  client so the context-usage bar survives a page refresh. Mirrors the `turn-usage`
 *  control event (replace-latest); absent for agents/sessions that never reported usage. */
export interface SessionUsageSnapshotDto {
  instanceId: string;
  sessionAlias: string;
  used: number;
  size: number;
  cost?: UsageCostDto;
  breakdown?: UsageBreakdownDto;
}

/** The latest agent-advertised slash commands retained per session, handed to a
 *  (re)connecting web client so the composer's "/" command hints survive a page
 *  refresh. Mirrors the `agent-commands` control event (replace-latest); absent for
 *  agents/sessions that never advertised any. */
export interface SessionCommandsSnapshotDto {
  instanceId: string;
  sessionAlias: string;
  commands: AgentCommandDto[];
}

/** Latest adapter slash commands for one Bot runtime on one Topic.
 *  Restored on reconnect. The hidden session alias is not part of this row. */
export interface ConversationCommandsSnapshotDto {
  instanceId: string;
  conversationId: string;
  topicId: string;
  botId: string;
  commands: AgentCommandDto[];
}

/** Authoritative per-instance state sent on the same WebSocket immediately after
 *  a browser subscription is installed. Because the snapshot and later deltas
 *  share one ordered channel, the browser can safely replace stale pre-disconnect
 *  turns without racing an HTTP snapshot against live control events. */
export interface InstanceStateSnapshotDto {
  turns: LiveTurnSnapshotDto[];
  usage: SessionUsageSnapshotDto[];
  commands: SessionCommandsSnapshotDto[];
  /** Absent on hubs that predate conversation slash restore. */
  conversationCommands?: ConversationCommandsSnapshotDto[];
}

/** Dashboard instance row (HTTP `/api/instances` and web store seed). */
export interface InstanceSummaryDto {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: string | null;
  coreVersion?: string | null;
  /** Last known connector capabilities; missing/undefined → treat as []. */
  capabilities?: string[];
}
/** Web-enriched agent directory DTO tagging each published endpoint with its owning Relay instanceId. */
export interface WebAgentDirectoryEndpointDto extends PublishedAgentEndpointDto {
  instanceId: string;
}

/** Server→web push payloads (tagged with the originating instance). */
export type WebServerEvent =
  | { kind: "instance-status"; instanceId: string; online: boolean }
  | { kind: "control-event"; instanceId: string; event: ControlEventDto }
  | ({ kind: "state-snapshot"; instanceId: string } & InstanceStateSnapshotDto)
  | ({
      kind: "interaction-snapshot";
      instanceId: string;
    } & InteractionSnapshotDto)
  | { kind: "notice"; instanceId: string; notice: InstanceNoticePayload }
  | {
      kind: "turn-completion";
      instanceId: string;
      sessionAlias: string;
      notificationId: string;
      ok: boolean;
      text: string;
      errorMessage?: string;
    }
  | { kind: "agent-directory"; endpoints: WebAgentDirectoryEndpointDto[] }
  | {
      kind: "terminal-opened";
      requestId: string;
      instanceId: string;
      terminalId: string;
      generation: string;
      attachmentId: string;
      role: TerminalRole;
      viewerCount: number;
    }
  | {
      kind: "terminal-request-failed";
      requestId: string;
      instanceId: string;
      code: string;
      message: string;
    }
  | {
      kind: "terminal-recovery-failed";
      instanceId: string;
      attachmentId: string;
      generation: string;
      code: string;
      message: string;
    }
  | {
      kind: "terminal-rebase-start";
      instanceId: string;
      attachmentId: string;
      generation: string;
      epoch: number;
      nextSequence: number;
      cols: number;
      rows: number;
      alternate: boolean;
      totalBytes: number;
      chunkCount: number;
    }
  | {
      kind: "terminal-rebase-chunk";
      instanceId: string;
      attachmentId: string;
      generation: string;
      epoch: number;
      index: number;
      dataBase64: string;
    }
  | {
      kind: "terminal-rebase-end";
      instanceId: string;
      attachmentId: string;
      generation: string;
      epoch: number;
    }
  | {
      kind: "terminal-bytes";
      instanceId: string;
      attachmentId: string;
      generation: string;
      epoch: number;
      sequence: number;
      dataBase64: string;
    }
  | {
      kind: "terminal-role-changed";
      instanceId: string;
      attachmentId: string;
      terminalId: string;
      role: TerminalRole;
      viewerCount: number;
    }
  | {
      kind: "terminal-exit";
      instanceId: string;
      terminalId: string;
      generation: string;
      reason: string;
      code?: number;
    }
  | {
      kind: "desktop-opened";
      requestId: string;
      instanceId: string;
      streamId: string;
      /** Single-use binary path, e.g. `/desktop/observe?ticket=…`; never persisted. */
      wsPath: string;
      /** Epoch ms when the browser ticket expires. */
      expiresAt: number;
      security: DesktopSecurityKind;
    }
  | {
      kind: "desktop-request-failed";
      requestId: string;
      instanceId: string;
      code: string;
      message: string;
    };

/** Wrap a server→web push event in a relay envelope. */
export function webEventEnvelope(event: WebServerEvent): RelayEnvelope {
  return { protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: WEB_EVENT_TYPE, payload: event };
}

const WEB_EVENT_KINDS = new Set([
  "instance-status",
  "control-event",
  "state-snapshot",
  "interaction-snapshot",
  "notice",
  "turn-completion",
  "agent-directory",
  "terminal-opened",
  "terminal-request-failed",
  "terminal-recovery-failed",
  "terminal-rebase-start",
  "terminal-rebase-chunk",
  "terminal-rebase-end",
  "terminal-bytes",
  "terminal-role-changed",
  "terminal-exit",
  "desktop-opened",
  "desktop-request-failed",
]);

/** Compile-time-exhaustive whitelist of inner control-event discriminants. The
 *  `satisfies Record<ControlEventDto["type"], true>` clause makes tsc fail if a new
 *  member is added to the ControlEventDto union without being listed here — the drift
 *  that once silently dropped `session-history` pushes. When you add a key here, also
 *  add its per-variant field check to the switch in `validControlEvent` below. */
const CONTROL_EVENT_TYPE_MAP = {
  "turn-output": true,
  "turn-started": true,
  "tool-event": true,
  "turn-thought": true,
  "plan": true,
  "turn-usage": true,
  "agent-commands": true,
  "turn-finished": true,
  "queue-updated": true,
  "sessions-changed": true,
  "workspaces-changed": true,
  "conversation-router-changed": true,
  "scheduled-changed": true,
  "session-history": true,
  "session-agent-switch": true,
  "orchestration-changed": true,
  "terminal-output": true,
  "terminal-exit": true,
  "agent-message": true,
  "agent-message-completion": true,
  "bots-changed": true,
  "conversations-changed": true,
  "conversation-topic-changed": true,
  "conversation-message": true,
  "conversation-run-changed": true,
  "member-turn-started": true,
  "member-turn-finished": true,
  "interaction-opened": true,
  "interaction-closed": true,
} satisfies Record<ControlEventDto["type"], true>;

const CONTROL_EVENT_TYPES: ReadonlySet<string> = new Set(Object.keys(CONTROL_EVENT_TYPE_MAP));

const TOOL_STEP_KIND_MAP = {
  read: true,
  search: true,
  execute: true,
  edit: true,
  delete: true,
  move: true,
  fetch: true,
  think: true,
  other: true,
} satisfies Record<ToolStepKind, true>;

const TOOL_STEP_KINDS: ReadonlySet<string> = new Set(Object.keys(TOOL_STEP_KIND_MAP));

const TOOL_STEP_STATUS_MAP = {
  running: true,
  success: true,
  error: true,
} satisfies Record<ToolStepStatus, true>;

const TOOL_STEP_STATUSES: ReadonlySet<string> = new Set(Object.keys(TOOL_STEP_STATUS_MAP));
const finiteNonNegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

function validUsageCost(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (c.amount === undefined || finiteNonNegative(c.amount))
    && (c.currency === undefined || (typeof c.currency === "string" && c.currency.length <= 32));
}

function validUsageBreakdown(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens", "thoughtTokens", "totalTokens"]
    .every((key) => c[key] === undefined || finiteNonNegative(c[key]));
}

function validAgentCommand(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.name === "string" && c.name.length > 0 && c.name.length <= 128
    && (c.description === undefined || (typeof c.description === "string" && c.description.length <= 4096))
    && (c.hasInput === undefined || typeof c.hasInput === "boolean")
    && (c.kind === undefined || c.kind === "command" || c.kind === "skill");
}

/** Shared shape check for `scheduled` origins (turn-started events, state-sync turns
 *  and finished-offline entries) — the hub persists these fields, so a junk shape must
 *  be rejected before it reaches the DB. */
function validScheduledOrigin(s: unknown): boolean {
  return s === undefined || (typeof s === "object" && s !== null
    && isStr((s as Record<string, unknown>).taskId)
    && isStr((s as Record<string, unknown>).executeAt));
}

/** Validate the inner fields of a ToolDetailDto per its discriminant — a known
 *  tag is not enough; junk/missing fields must be rejected so a buggy connector
 *  cannot push e.g. a `diff` with no `path` or a `command` that is a number. */
function validToolDetail(d: Record<string, unknown>): boolean {
  switch (d.type) {
    case "diff":
      return isStr(d.path) && isStr(d.oldText) && isStr(d.newText) && optStr(d.instruction);
    case "read":
      return isStr(d.path) && optStr(d.lines) && optStr(d.preview);
    case "command":
      return isStr(d.command) && optStr(d.output) && optNum(d.exitCode) && optBool(d.truncated);
    case "search":
      return isStr(d.query) && optStr(d.output) && optNonNegInt(d.count) && optBool(d.truncated);
    case "text":
      return isStr(d.text) && optStr(d.output);
    case "fields":
      return (
        Array.isArray(d.fields) &&
        d.fields.every((f) => f !== null && typeof f === "object" && isStr((f as Record<string, unknown>).label) && isStr((f as Record<string, unknown>).value)) &&
        optStr(d.output)
      );
    default:
      return false;
  }
}

function validToolStep(s: unknown): boolean {
  if (typeof s !== "object" || s === null) return false;
  const c = s as Record<string, unknown>;
  if (typeof c.toolCallId !== "string" || typeof c.toolName !== "string" || typeof c.title !== "string") return false;
  if (typeof c.kind !== "string" || !TOOL_STEP_KINDS.has(c.kind)) return false;
  if (typeof c.status !== "string" || !TOOL_STEP_STATUSES.has(c.status)) return false;
  if (!optStr(c.parentToolCallId) || (c.isSubagent !== undefined && typeof c.isSubagent !== "boolean")) return false;
  if (c.durationMs !== undefined && !finiteNonNegative(c.durationMs)) return false;
  if (c.startedAt !== undefined && !finiteNonNegative(c.startedAt)) return false;
  if (!optStr(c.error)) return false;
  if ((c as Record<string, unknown>).titleIsPath !== undefined && typeof (c as Record<string, unknown>).titleIsPath !== "boolean") return false;
  if (!optStr(c.terminalId)) return false;
  if (!optStr(c.agentMessageId)) return false;
  if (c.detail !== undefined) {
    if (typeof c.detail !== "object" || c.detail === null) return false;
    if (!validToolDetail(c.detail as Record<string, unknown>)) return false;
  }
  return true;
}

function validTurnPart(p: unknown): boolean {
  if (typeof p !== "object" || p === null) return false;
  const c = p as Record<string, unknown>;
  if (c.type === "text" || c.type === "reasoning") return typeof c.text === "string";
  if (c.type === "tool") return validToolStep(c.step);
  return false;
}

function validStateSyncParts(parts: unknown[]): boolean {
  if (parts.length > STATE_SYNC_PARTS_CAP || !parts.every(validTurnPart)) return false;
  let textLength = 0;
  let reasoningLength = 0;
  const toolIds = new Set<string>();
  for (const raw of parts) {
    const part = raw as TurnPartDto;
    if (part.type === "text") textLength += part.text.length;
    else if (part.type === "reasoning") reasoningLength += part.text.length;
    else toolIds.add(part.step.toolCallId);
  }
  return textLength <= STATE_SYNC_TEXT_CAP
    && reasoningLength <= REASONING_CAP
    && toolIds.size <= MAX_TOOL_STEPS;
}

function validStateSnapshot(candidate: Record<string, unknown>): boolean {
  const instanceId = candidate.instanceId;
  if (typeof instanceId !== "string") return false;
  if (!Array.isArray(candidate.turns) || !candidate.turns.every((turn) => {
    if (typeof turn !== "object" || turn === null) return false;
    const c = turn as Record<string, unknown>;
    return c.instanceId === instanceId
      && typeof c.sessionAlias === "string"
      && Array.isArray(c.parts)
      && c.parts.every(validTurnPart)
      && (c.status === "working" || c.status === "streaming")
      && finiteNonNegative(c.startedAt)
      && optNonNegInt(c.slotAfterId)
      && optStr(c.peerTriggerMessageId)
      && (c.truncated === undefined || typeof c.truncated === "boolean");
  })) return false;
  if (!Array.isArray(candidate.usage) || !candidate.usage.every((usage) => {
    if (typeof usage !== "object" || usage === null) return false;
    const c = usage as Record<string, unknown>;
    return c.instanceId === instanceId
      && typeof c.sessionAlias === "string"
      && finiteNonNegative(c.used)
      && finiteNonNegative(c.size)
      && validUsageCost(c.cost)
      && validUsageBreakdown(c.breakdown);
  })) return false;
  if (!Array.isArray(candidate.commands) || !candidate.commands.every((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const c = entry as Record<string, unknown>;
    return c.instanceId === instanceId
      && typeof c.sessionAlias === "string"
      && Array.isArray(c.commands)
      && c.commands.every(validAgentCommand);
  })) return false;
  if (candidate.conversationCommands === undefined) return true;
  return Array.isArray(candidate.conversationCommands) && candidate.conversationCommands.every((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const c = entry as Record<string, unknown>;
    return c.instanceId === instanceId
      && typeof c.conversationId === "string"
      && typeof c.topicId === "string"
      && typeof c.botId === "string"
      && Array.isArray(c.commands)
      && c.commands.every(validAgentCommand);
  });
}

function validPeerMessageHistoryEntry(m: unknown): boolean {
  if (typeof m !== "object" || m === null) return false;
  const entry = m as Record<string, unknown>;
  if (entry.kind !== "agent_message") return false;
  if (entry.direction !== "sent" && entry.direction !== "received") return false;
  if (typeof entry.messageId !== "string" || typeof entry.conversationId !== "string") return false;
  if (typeof entry.content !== "string" || typeof entry.createdAt !== "number") return false;
  if (!optStr(entry.replyTo)) return false;
  if (typeof entry.peer !== "object" || entry.peer === null) return false;
  const peer = entry.peer as Record<string, unknown>;
  if (typeof peer.handle !== "string" || typeof peer.displayName !== "string" || typeof peer.agent !== "string") return false;
  if (!optStr(peer.workspace)) return false;
  if (entry.status !== undefined && !["sending", "sent", "queued", "delivered", "failed"].includes(entry.status as string)) return false;
  if (entry.completion !== undefined && !["none", "notify", "result"].includes(entry.completion as string)) return false;
  if (entry.completionStatus !== undefined && !["pending", "completed", "failed", "cancelled"].includes(entry.completionStatus as string)) return false;
  return true;
}
function validAgentAddress(a: unknown): boolean {
  if (typeof a !== "object" || a === null) return false;
  const addr = a as Record<string, unknown>;
  return typeof addr.nodeId === "string" && typeof addr.endpointId === "string";
}

function validPeerTurnOrigin(o: unknown): boolean {
  if (o === undefined) return true;
  if (typeof o !== "object" || o === null) return false;
  const origin = o as Record<string, unknown>;
  return (
    typeof origin.requestMessageId === "string" &&
    typeof origin.completion === "string" &&
    ["none", "notify", "result"].includes(origin.completion) &&
    validAgentAddress(origin.source) &&
    validAgentAddress(origin.target)
  );
}


function validConversationCorrelation(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.conversationId === "string"
    && typeof c.topicId === "string"
    && typeof c.botId === "string"
    && typeof c.runId === "string"
    && typeof c.memberTurnId === "string"
    && (c.attempt === undefined || (typeof c.attempt === "number" && Number.isSafeInteger(c.attempt) && c.attempt >= 1))
    && (c.sourceTurnId === undefined || (typeof c.sourceTurnId === "string" && c.sourceTurnId.length > 0 && c.sourceTurnId.length <= 128));
}

function validExecutionTarget(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  return typeof t.workspace === "string"
    && (t.cwd === undefined || typeof t.cwd === "string")
    && (t.isolation === "shared" || t.isolation === "shared-single-writer" || t.isolation === "worktree-per-member");
}
function validTopicFork(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const f = value as Record<string, unknown>;
  return isBoundedStr(f.requestId, 128)
    && typeof f.sourceConversationId === "string"
    && typeof f.sourceTopicId === "string"
    && typeof f.sourceTitle === "string"
    && (f.mode === undefined || f.mode === "snapshot" || f.mode === "handoff")
    && (f.sourceMessageId === undefined || isBoundedStr(f.sourceMessageId, 128))
    && (f.sourceRunId === undefined || typeof f.sourceRunId === "string")
    && isNonNegInt(f.throughSeq)
    && typeof f.rootTopicId === "string"
    && isNonNegInt(f.copiedMessages)
    && isNonNegInt(f.omittedMessages)
    && typeof f.createdAt === "string";
}

function validSwitchTarget(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  return Object.keys(target).every((key) => ["instanceId", "agent", "model", "effort", "resetModel", "resetEffort"].includes(key))
    && typeof target.agent === "string"
    && optStr(target.instanceId) && optStr(target.model) && optStr(target.effort)
    && (target.resetModel === undefined || target.resetModel === true)
    && (target.resetEffort === undefined || target.resetEffort === true)
    && !(target.resetModel === true && target.model !== undefined)
    && !(target.resetEffort === true && target.effort !== undefined);
}

function validPendingTopicSwitch(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const intent = value as Record<string, unknown>;
  return Object.keys(intent).every((key) => ["topicId", "target", "revision", "clearEpoch", "requestedAt", "reason"].includes(key))
    && typeof intent.topicId === "string" && validSwitchTarget(intent.target)
    && isNonNegInt(intent.revision) && isNonNegInt(intent.clearEpoch)
    && typeof intent.requestedAt === "string" && optStr(intent.reason);
}

function validConversationAgentSwitch(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const agentSwitch = value as Record<string, unknown>;
  return Object.keys(agentSwitch).every((key) => ["switchId", "fromTarget", "toTarget", "handoffMode", "clearEpoch", "resumeUsed"].includes(key))
    && typeof agentSwitch.switchId === "string"
    && validSwitchTarget(agentSwitch.fromTarget) && validSwitchTarget(agentSwitch.toTarget)
    && (agentSwitch.handoffMode === "full" || agentSwitch.handoffMode === "delta")
    && isNonNegInt(agentSwitch.clearEpoch) && typeof agentSwitch.resumeUsed === "boolean";
}

function validTopicSummary(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.id === "string"
    && typeof c.conversationId === "string"
    && typeof c.title === "string"
    && (c.status === "active" || c.status === "archived" || c.status === "deleting")
    && typeof c.createdAt === "string"
    && typeof c.updatedAt === "string"
    && validExecutionTarget(c.executionTarget)
    && (c.maxConcurrentMemberTurns === undefined || (typeof c.maxConcurrentMemberTurns === "number"
      && Number.isInteger(c.maxConcurrentMemberTurns) && c.maxConcurrentMemberTurns >= 1 && c.maxConcurrentMemberTurns <= 64))
    && (c.contextGeneration === undefined || (typeof c.contextGeneration === "number"
      && Number.isInteger(c.contextGeneration) && c.contextGeneration >= 1))
    && validTopicFork(c.forkedFrom)
    && (c.defaultDirect === undefined || c.defaultDirect === true)
    && optStr(c.executionInstanceId)
    && (c.effectiveTarget === undefined || validSwitchTarget(c.effectiveTarget))
    && (c.pendingSwitch === undefined || validPendingTopicSwitch(c.pendingSwitch));
}

function validDispatchedSession(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  if (!Object.keys(d).every((key) => ["sessionAlias", "displayName", "agent", "workspace", "taskPreview"].includes(key))) return false;
  if (typeof d.sessionAlias !== "string" || d.sessionAlias.length === 0 || d.sessionAlias.length > 256) return false;
  if (d.sessionAlias.startsWith("brt_")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\0-\x1F\x7F]/.test(d.sessionAlias)) return false;
  if (typeof d.agent !== "string" || d.agent.length > 128) return false;
  if (typeof d.workspace !== "string" || d.workspace.length > 256) return false;
  if (d.displayName !== undefined && (typeof d.displayName !== "string" || d.displayName.length > 256)) return false;
  if (d.taskPreview !== undefined && (typeof d.taskPreview !== "string" || d.taskPreview.length > 2000)) return false;
  return true;
}

function validDirectPeerReceipt(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  if (!Object.keys(r).every((key) => ["messageId", "direction", "peer", "content", "createdAt", "replyTo", "peerBotId", "peerSessionAlias", "runId", "memberTurnId"].includes(key))) return false;
  if (typeof r.messageId !== "string" || r.messageId.length === 0 || r.messageId.length > 256) return false;
  if (r.direction !== "sent" && r.direction !== "received") return false;
  const peer = r.peer as Record<string, unknown> | undefined;
  if (!peer || typeof peer !== "object" || Array.isArray(peer)) return false;
  if (!Object.keys(peer).every((key) => ["handle", "displayName", "agent", "workspace"].includes(key))) return false;
  if (typeof peer.handle !== "string" || peer.handle.length === 0 || peer.handle.length > 2048) return false;
  if (typeof peer.displayName !== "string" || peer.displayName.length > 256) return false;
  if (typeof peer.agent !== "string" || peer.agent.length > 256) return false;
  if (peer.workspace !== undefined && (typeof peer.workspace !== "string" || peer.workspace.length > 256)) return false;
  if (typeof r.content !== "string" || r.content.length > 16 * 1024) return false;
  if (typeof r.createdAt !== "string" || Number.isNaN(Date.parse(r.createdAt))) return false;
  if (r.replyTo !== undefined && (typeof r.replyTo !== "string" || r.replyTo.length === 0 || r.replyTo.length > 256)) return false;
  if (r.peerBotId !== undefined && (typeof r.peerBotId !== "string" || r.peerBotId.length === 0 || r.peerBotId.length > 256)) return false;
  if (r.peerSessionAlias !== undefined && (typeof r.peerSessionAlias !== "string" || r.peerSessionAlias.length === 0 || r.peerSessionAlias.length > 256)) return false;
  if (r.peerSessionAlias !== undefined && r.peerSessionAlias.startsWith("brt_")) return false;
  if (r.runId !== undefined && (typeof r.runId !== "string" || r.runId.length === 0 || r.runId.length > 256)) return false;
  if (r.memberTurnId !== undefined && (typeof r.memberTurnId !== "string" || r.memberTurnId.length === 0 || r.memberTurnId.length > 256)) return false;
  return true;
}

function validConversationMessage(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.id === "string"
    && typeof c.conversationId === "string"
    && typeof c.topicId === "string"
    && typeof c.seq === "number"
    && (c.role === "human" || c.role === "bot" || c.role === "system")
    && typeof c.content === "string"
    && typeof c.createdAt === "string"
    && optStr(c.senderBotId) && optStr(c.replyTo) && optStr(c.runId) && optStr(c.promptRequestId)
    && optStr(c.forkedFromMessageId)
    && (c.handoff === undefined || (c.role === "system" && typeof c.runId === "string"
      && typeof c.senderBotId === "string" && validPublicHandoff(c.handoff)))
    && (c.dispatchedSession === undefined || (c.role === "system" && validDispatchedSession(c.dispatchedSession)))
    && (c.peerReceipt === undefined || (c.role === "system" && validDirectPeerReceipt(c.peerReceipt)))
    && (c.agentSwitch === undefined || (c.role === "system" && validConversationAgentSwitch(c.agentSwitch)));
}

function validPublicHandoff(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const h = value as Record<string, unknown>;
  return Object.keys(h).every((key) => ["senderMemberTurnId", "to", "assignmentId", "memberTurnId", "task", "expectedOutput"].includes(key))
    && isBoundedStr(h.senderMemberTurnId, 128) && isBoundedStr(h.to, 128)
    && isBoundedStr(h.assignmentId, 128) && isBoundedStr(h.memberTurnId, 128)
    && isBoundedStr(h.task, 16_000)
    && (h.expectedOutput === undefined || isBoundedStr(h.expectedOutput, 8_000));
}

/** An optional product id: absent, or a non-empty string (mirrors `optProductId`). */
function optInteractionProductId(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && value.length > 0);
}

/**
 * Local mirror of `validateInteractionRequest` (payload-validators.ts).
 *
 * web-dtos deliberately keeps its own validators rather than importing the
 * control-RPC ones: this file guards the hub→web direction, and a single
 * validator shared across both boundaries would let a hub-side relaxation
 * silently widen what a browser accepts. The duplication is the isolation.
 */
function validInteractionRequest(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (!isBoundedStr(c.requestId, 128)) return false;
  if (c.kind !== "permission" && c.kind !== "elicitation") return false;
  if (typeof c.expiresAt !== "number" || !Number.isFinite(c.expiresAt) || c.expiresAt <= 0) return false;
  // Session-scoped placement: mirror of the hub validator. Absent is legal (a
  // conversation interaction, or an older hub); present must be a real alias.
  if (c.sessionAlias !== undefined
    && (typeof c.sessionAlias !== "string" || c.sessionAlias.length === 0 || c.sessionAlias.length > 200)) return false;
  if (c.conversation !== undefined) {
    if (typeof c.conversation !== "object" || c.conversation === null) return false;
    const conv = c.conversation as Record<string, unknown>;
    if (typeof conv.conversationId !== "string" || conv.conversationId.length === 0) return false;
    if (typeof conv.topicId !== "string" || conv.topicId.length === 0) return false;
    // Mirror of the hub validator: the row ids are optional, but a present value
    // must be a real id rather than "".
    if (!optInteractionProductId(conv.botId)) return false;
    if (!optInteractionProductId(conv.runId)) return false;
    if (!optInteractionProductId(conv.memberTurnId)) return false;
    if (!optInteractionProductId(conv.promptRequestId)) return false;
    if (conv.attempt !== undefined && (typeof conv.attempt !== "number" || !Number.isSafeInteger(conv.attempt) || conv.attempt < 1)) return false;
    if (conv.sourceTurnId !== undefined && (typeof conv.sourceTurnId !== "string" || !conv.sourceTurnId || conv.sourceTurnId.length > 128)) return false;
    // No hidden runtime alias may travel as a product routing key.
    for (const item of Object.values(conv)) {
      if (typeof item === "string" && item.startsWith("brt_")) return false;
    }
  }
  if (c.kind === "elicitation") {
    const e = c.elicitation;
    if (typeof e !== "object" || e === null) return false;
    const elicitation = e as Record<string, unknown>;
    if (elicitation.mode !== "form") return false;
    if (!optStr(elicitation.message)) return false;
    if (typeof elicitation.message === "string" && elicitation.message.length > 8000) return false;
    if (!optStr(elicitation.schemaTitle)) return false;
    if (!Array.isArray(elicitation.fields)) return false;
    if (elicitation.fields.length > 100) return false;
    // Zero fields is legal (mirrors core/relay-protocol): an all-optional
    // form opens, renders a confirmation state, and accepts with null content.
    return elicitation.fields.every(validInteractionField)
      && c.permission === undefined;
  }
  const perm = c.permission;
  if (typeof perm !== "object" || perm === null) return false;
  const permission = perm as Record<string, unknown>;
  if (!Array.isArray(permission.availableOutcomes)) return false;
  return c.elicitation === undefined;
}

/** One normalized form field, mirrored from payload-validators.ts (see above). */
function validInteractionField(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const f = value as Record<string, unknown>;
  if (f.kind !== "text" && f.kind !== "single-select" && f.kind !== "number"
    && f.kind !== "boolean" && f.kind !== "multi-select") return false;
  if (!isBoundedStr(f.key, 64)) return false;
  if (!isBoundedStr(f.title, 200)) return false;
  if (typeof f.required !== "boolean") return false;
  if (!optStr(f.description)) return false;
  const isSelect = f.kind === "single-select" || f.kind === "multi-select";
  if (isSelect) {
    const options = f.options;
    if (!Array.isArray(options) || options.length === 0 || options.length > 200) return false;
    for (const option of options) {
      if (typeof option !== "object" || option === null) return false;
      const o = option as Record<string, unknown>;
      // `value` is what core validates; `label` is agent-controlled display text.
      if (!isBoundedStr(o.value, 200)) return false;
      if (!isBoundedStr(o.label, 200)) return false;
      if (!optStr(o.description)) return false;
    }
  } else if (f.options !== undefined) {
    return false;
  }
  if (f.defaultValue !== undefined) {
    const d = f.defaultValue;
    const scalar = typeof d === "string" || typeof d === "number" || typeof d === "boolean";
    const array = Array.isArray(d) && d.every((item) => typeof item === "string");
    if (!scalar && !array) return false;
    if (typeof d === "string" && d.length > 8000) return false;
  }
  return true;
}

function validConversationRun(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.id === "string"
    && (c.worktree === undefined || isConversationWorktreeStatus(c.worktree))
    && typeof c.conversationId === "string"
    && typeof c.topicId === "string"
    && typeof c.requestMessageId === "string"
    && typeof c.requestId === "string"
    && (c.mode === "explicit" || c.mode === "automatic")
    && (c.shape === undefined || c.shape === "single" || c.shape === "fanout" || c.shape === "roundtable")
    && (c.rounds === undefined || (typeof c.rounds === "number" && Number.isSafeInteger(c.rounds) && c.rounds >= 1))
    && optStr(c.leadBotId)
    && (c.state === "queued" || c.state === "running" || c.state === "waiting-human"
      || c.state === "paused"
      || c.state === "completed" || c.state === "failed" || c.state === "cancelled"
      || c.state === "indeterminate")
    && typeof c.profileRevision === "number"
    && (c.maxMemberTurns === undefined || typeof c.maxMemberTurns === "number")
    && (c.budgetEpoch === undefined
      || (typeof c.budgetEpoch === "number" && Number.isSafeInteger(c.budgetEpoch) && c.budgetEpoch >= 0))
    && (c.consumedMemberTurns === undefined || typeof c.consumedMemberTurns === "number")
    && (c.failedBotIds === undefined
      || (Array.isArray(c.failedBotIds) && c.failedBotIds.every((entry) => typeof entry === "string")))
    && (c.unavailableBotIds === undefined
      || (Array.isArray(c.unavailableBotIds) && c.unavailableBotIds.every((entry) => typeof entry === "string")))
    && (c.quarantinedBotIds === undefined
      || (Array.isArray(c.quarantinedBotIds) && c.quarantinedBotIds.every((entry) => isBoundedStr(entry, 128))))
    && typeof c.createdAt === "string"
    && optStr(c.completionReason) && optStr(c.routingReason) && optStr(c.startedAt) && optStr(c.finishedAt)
    && optStr(c.abandonedAt)
    && optStr(c.pauseReason) && optStr(c.pauseRequestedAt) && optStr(c.pausedAt)
    && (c.controlRevision === undefined || (typeof c.controlRevision === "number" && Number.isSafeInteger(c.controlRevision) && c.controlRevision >= 0))
    && (c.progressRevision === undefined || (typeof c.progressRevision === "number" && Number.isSafeInteger(c.progressRevision) && c.progressRevision >= 0))
    && (c.waitingQuestion === undefined || (c.mode === "automatic" && c.state === "waiting-human"
      && typeof c.waitingQuestion === "string" && c.waitingQuestion.trim().length > 0))
    && (c.activeBatch === undefined || typeof c.activeBatch === "number")
    // PR8: automatic-Run routing substate. Absent on explicit Runs; present
    // exactly on automatic ones. Validated as the durable vocabulary so a
    // foreign value fails the event rather than reaching the run card.
    && (c.routingState === undefined
      || c.routingState === "queued" || c.routingState === "routing"
      || c.routingState === "dispatching" || c.routingState === "done");
}

export function isConversationWorktreeStatus(value: unknown): value is import("./dtos.js").ConversationWorktreeStatusDto {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, any>;
  const str = (s: unknown): s is string => typeof s === "string" && s.length <= 32768;
  const list = (s: unknown): s is string[] => Array.isArray(s) && s.length <= 100000 && s.every(str);
  const sha = (s: unknown): boolean => typeof s === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s);
  const object = (s: unknown): s is Record<string, any> => typeof s === "object" && s !== null && !Array.isArray(s);
  if (!str(v.runId) || !sha(v.baseCommitSha) || !["pending", "integrated", "abandoned"].includes(v.disposition)
    || !Number.isSafeInteger(v.revision) || v.revision < 1 || !Array.isArray(v.resources) || v.resources.length > 256
    || v.resources.some((r: unknown) => !object(r) || !["id", "botId", "worktreePath", "branchRef"].every(k => str(r[k]))
      || !["member", "integration"].includes(r.kind) || !["planned", "provisioning", "ready", "active", "awaiting-integration", "integrated", "cleanup-pending", "cleaned", "provision-failed", "missing", "recovery-required", "cleanup-failed"].includes(r.state)
      || r.ownerToken !== undefined || r.gitDir !== undefined || (r.snapshotSha !== undefined && !sha(r.snapshotSha)) || (r.lastError !== undefined && !str(r.lastError)))) return false;
  if (v.preview !== undefined && (!object(v.preview) || !str(v.preview.id) || !str(v.preview.createdAt) || !Array.isArray(v.preview.members)
    || v.preview.members.length > 128 || v.preview.members.some((m: unknown) => !object(m) || !str(m.botId) || !str(m.worktreeId)
      || !sha(m.head) || !sha(m.tree) || !list(m.files) || !str(m.diff)))) return false;
  const i = v.integration;
  if (v.orphanWorktreePaths !== undefined && !list(v.orphanWorktreePaths)) return false;
  if (i !== undefined && (!object(i) || !["id", "requestId", "previewId", "resourceId", "createdAt", "updatedAt"].every(k => str(i[k]))
    || !Number.isSafeInteger(i.generation) || i.generation < 1 || i.operationSource !== "control"
    || !["preparing", "integrating", "integrated", "conflicted", "failed", "recovery-required", "abandoned"].includes(i.state)
    || !list(i.orderedBotIds) || !Array.isArray(i.patches) || !i.patches.every(sha) || !sha(i.candidateCommitSha)
    || !Number.isInteger(i.nextIndex) || i.nextIndex < 0 || i.nextIndex > i.orderedBotIds.length || !list(i.conflictFiles)
    || (i.expectedParent !== undefined && !sha(i.expectedParent)) || (i.lastError !== undefined && !str(i.lastError)))) return false;
  return true;
}

function validMemberTurnSummary(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return typeof c.id === "string"
    && typeof c.runId === "string"
    && typeof c.conversationId === "string"
    && typeof c.topicId === "string"
    && typeof c.botId === "string"
    && typeof c.batch === "number"
    && optNonNegInt(c.memberIndex)
    && (c.effect === undefined || c.effect === "unknown" || c.effect === "read-only" || c.effect === "mutating")
    && (c.effectProvenance === undefined || (c.effect === "read-only" && c.effectProvenance === "declared-enforced"))
    && typeof c.attempt === "number"
    && (c.origin === "human-explicit" || c.origin === "human"
      || c.origin === "router" || c.origin === "handoff" || c.origin === "followup"
      || c.origin === "retry" || c.origin === "recovery" || c.origin === "roundtable")
    && (c.state === "queued" || c.state === "dispatched" || c.state === "running"
      || c.state === "completed" || c.state === "failed" || c.state === "cancelled"
      || c.state === "indeterminate")
    && typeof c.createdAt === "string"
    && optStr(c.promptRequestId) && optStr(c.startedAt) && optStr(c.finishedAt)
    && optStr(c.assignmentId) && optStr(c.task) && optStr(c.expectedOutput)
    && optStrArr(c.dependsOn) && optStr(c.failureReason)
    // PR8 structured blocked-step evidence: durable, so it survives reconnect;
    // never a permission upgrade.
    && (c.blockedReason === undefined
      || c.blockedReason === "human-authority-required"
      || c.blockedReason === "human-authority-unknown")
    // Scoped human-Stop evidence: only the known reason is accepted.
    && (c.cancellationReason === undefined || c.cancellationReason === "human-cancelled")
    // The wake turn names the leader turn it summarizes.
    && optStr(c.followupSenderMemberTurnId)
    // Roundtable position and terminal speech outcome. Absent on every other
    // shape and on older wire shapes.
    && (c.roundIndex === undefined || (typeof c.roundIndex === "number" && Number.isSafeInteger(c.roundIndex) && c.roundIndex >= 1))
    && (c.speakerIndex === undefined || optNonNegInt(c.speakerIndex))
    && (c.speechOutcome === undefined || c.speechOutcome === "message" || c.speechOutcome === "pass");
}

const historyObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const historyId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;
const historyInt = (value: unknown, min = 0): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= min;
const historyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key));
function historyBytes(value: unknown, max: number): boolean {
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength <= max; } catch { return false; }
}
export function isPublicPlanEntryDto(value: unknown): value is PlanEntryDto {
  return historyObject(value) && historyKeys(value, ["content", "priority", "status"])
    && typeof value.content === "string" && value.content.length <= 16000
    && (value.priority === undefined || value.priority === "high" || value.priority === "medium" || value.priority === "low")
    && (value.status === "pending" || value.status === "in_progress" || value.status === "completed");
}

export function isPublicPlanEntriesDto(value: unknown): value is PlanEntryDto[] {
  return Array.isArray(value) && value.length <= 200 && value.every(isPublicPlanEntryDto);
}

const historyRunKeys = [
  "id", "conversationId", "topicId", "requestMessageId", "requestId", "mode", "state", "completionReason",
  "profileRevision", "activeBatch", "maxMemberTurns", "budgetEpoch", "consumedMemberTurns", "failedBotIds",
  "shape", "rounds", "leadBotId",
  "unavailableBotIds", "quarantinedBotIds", "routingState", "routingReason", "waitingQuestion", "createdAt",
  "startedAt", "finishedAt", "abandonedAt",
  "controlRevision", "progressRevision", "pauseReason", "pauseRequestedAt", "pausedAt",
  "memberTurns", "profileSnapshot", "worktree",
] as const satisfies readonly (keyof ConversationRunHistoryDetailDto)[];
const historyMemberKeys = [
  "id", "runId", "conversationId", "topicId", "botId", "batch", "memberIndex", "attempt", "origin", "state",
  "effect", "effectProvenance", "promptRequestId", "createdAt", "startedAt", "finishedAt", "assignmentId", "task",
  "expectedOutput", "dependsOn", "failureReason", "blockedReason", "cancellationReason",
  "roundIndex", "speakerIndex", "speechOutcome",
  "followupSenderMemberTurnId",
] as const satisfies readonly (keyof MemberTurnSummaryDto)[];

function historyWorktree(value: unknown, runId: string): boolean {
  if (!isConversationWorktreeStatus(value) || !historyObject(value)
    || !historyKeys(value, ["runId", "baseCommitSha", "disposition", "revision", "resources", "preview", "integration", "orphanWorktreePaths"])
    || value.runId !== runId) return false;
  if (!value.resources.every(resource => historyKeys(resource,
    ["id", "botId", "kind", "state", "worktreePath", "branchRef", "snapshotSha", "lastError"]))) return false;
  if (value.preview !== undefined && (!historyKeys(value.preview, ["id", "createdAt", "members"])
    || !value.preview.members.every(member => historyKeys(member, ["botId", "worktreeId", "head", "tree", "files", "diff"])))) return false;
  return value.integration === undefined || historyKeys(value.integration,
    ["id", "generation", "operationSource", "requestId", "previewId", "state", "resourceId", "orderedBotIds", "patches",
      "nextIndex", "candidateCommitSha", "expectedParent", "conflictFiles", "createdAt", "updatedAt", "lastError"]);
}

export function isRunsDetailsBatchResult(value: unknown): value is RunsDetailsBatchResult {
  if (!historyObject(value) || !historyKeys(value, ["runs", "missingRunIds"]) || !historyBytes(value, 1024 * 1024)
    || !Array.isArray(value.runs) || value.runs.length > 50) return false;
  const ids = new Set<string>();
  const memberIds = new Set<string>();
  let conversationId: string | undefined;
  let topicId: string | undefined;
  for (const run of value.runs) {
    if (!historyObject(run) || !historyKeys(run, historyRunKeys) || !validConversationRun(run)
      || !historyId(run.id) || ids.has(run.id) || !historyId(run.conversationId) || !historyId(run.topicId)
      || !historyId(run.requestMessageId) || !historyId(run.requestId) || !historyInt(run.profileRevision)
      || (conversationId !== undefined && run.conversationId !== conversationId)
      || (topicId !== undefined && run.topicId !== topicId)
      || ![run.activeBatch, run.maxMemberTurns, run.consumedMemberTurns].every(n => n === undefined || historyInt(n))
      || ![run.failedBotIds, run.unavailableBotIds, run.quarantinedBotIds].every(list => list === undefined
        || (Array.isArray(list) && list.every(historyId) && new Set(list).size === list.length))
      || (run.worktree !== undefined && !historyWorktree(run.worktree, run.id))
      || !Array.isArray(run.memberTurns) || run.memberTurns.length > 1000) return false;
    ids.add(run.id);
    conversationId = run.conversationId;
    topicId = run.topicId;
    for (const member of run.memberTurns) {
      if (!historyObject(member) || !historyKeys(member, historyMemberKeys) || !validMemberTurnSummary(member)
        || !historyId(member.id) || memberIds.has(member.id) || !historyId(member.botId)
        || member.runId !== run.id || member.conversationId !== run.conversationId || member.topicId !== run.topicId
        || !historyInt(member.batch) || !historyInt(member.attempt, 1)) return false;
      memberIds.add(member.id);
    }
    if (run.profileSnapshot !== undefined) {
      const snapshot = run.profileSnapshot;
      if (!historyObject(snapshot) || !historyKeys(snapshot, ["revision", "capturedAt", "presentation"])
        || !historyInt(snapshot.revision, 1) || typeof snapshot.capturedAt !== "string" || !historyObject(snapshot.presentation)
        || !historyKeys(snapshot.presentation, ["name", "avatar", "role"])
        || typeof snapshot.presentation.name !== "string" || !optStr(snapshot.presentation.role)
        || (snapshot.presentation.avatar !== undefined && !isBotAvatarConfig(snapshot.presentation.avatar))) return false;
    }
  }
  if (value.missingRunIds === undefined) return true;
  return Array.isArray(value.missingRunIds) && value.missingRunIds.length <= 50
    && value.missingRunIds.every(id => historyId(id) && !ids.has(id))
    && new Set(value.missingRunIds).size === value.missingRunIds.length;
}

export function isPublicToolStepDto(value: unknown): value is ToolStepDto {
  if (!historyObject(value) || !validToolStep(value)
    || !historyKeys(value, ["toolCallId", "parentToolCallId", "isSubagent", "toolName", "kind", "title", "titleIsPath",
      "status", "detail", "terminalId", "durationMs", "startedAt", "error", "agentMessageId"])
    || (typeof value.error === "string" && value.error.length > 4000)) return false;
  if (value.detail === undefined) return true;
  const detail = value.detail;
  if (!historyObject(detail)) return false;
  switch (detail.type) {
    case "diff": return historyKeys(detail, ["type", "path", "oldText", "newText", "instruction"]);
    case "read": return historyKeys(detail, ["type", "path", "lines", "preview"]);
    case "command": return historyKeys(detail, ["type", "command", "output", "exitCode", "truncated"])
      && (detail.exitCode === undefined || (typeof detail.exitCode === "number" && Number.isFinite(detail.exitCode)));
    case "search": return historyKeys(detail, ["type", "query", "output", "count", "truncated"]);
    case "text": return historyKeys(detail, ["type", "text", "output"]);
    case "fields": return historyKeys(detail, ["type", "fields", "output"])
      && Array.isArray(detail.fields) && detail.fields.every(field => historyObject(field) && historyKeys(field, ["label", "value"]));
    default: return false;
  }
}

export function isRunsTraceGetResult(value: unknown): value is RunsTraceGetResult {
  if (!historyObject(value) || !historyKeys(value, ["memberTurnId", "attempt", "recordingState", "completenessReason", "events", "nextSeq", "hasMore", "plan", "attempts"])
    || !historyBytes(value, 512 * 1024)) return false;
  const body = value as {
    memberTurnId: unknown; attempt: unknown; recordingState: unknown; completenessReason: unknown;
    events: unknown; nextSeq: unknown; hasMore: unknown; plan: unknown; attempts: unknown;
  };
  if (!historyId(body.memberTurnId) || !historyInt(body.attempt, 1)
    || !["recording", "complete", "interrupted", "unavailable"].includes(body.recordingState as string)
    || !optStr(body.completenessReason) || (typeof body.completenessReason === "string" && body.completenessReason.length > 4000)
    || typeof body.hasMore !== "boolean" || (body.nextSeq !== undefined && !historyInt(body.nextSeq))
    || (body.plan !== undefined && !isPublicPlanEntriesDto(body.plan))
    || (body.attempts !== undefined && (!Array.isArray(body.attempts) || body.attempts.length > 200
      || !body.attempts.every(attempt => historyInt(attempt, 1))
      || new Set(body.attempts).size !== body.attempts.length))) return false;
  if (!Array.isArray(body.events) || body.events.length > 100) return false;
  const events = body.events as unknown[];
  let previous = 0;
  for (const event of events) {
    if (!historyObject(event) || !historyKeys(event, ["seq", "kind", "payload", "createdAt"])
      || !historyInt(event.seq, 1) || (event.seq as number) <= previous || typeof event.createdAt !== "string"
      || !historyObject(event.payload) || !historyBytes(event, 128 * 1024)) return false;
    previous = event.seq as number;
    const payload = event.payload;
    switch (event.kind) {
      case "text": case "reasoning":
        if (!historyKeys(payload, ["text"]) || typeof payload.text !== "string") return false;
        break;
      case "tool":
        if (!historyKeys(payload, ["step"]) || !isPublicToolStepDto(payload.step)) return false;
        break;
      case "plan": if (!historyKeys(payload, ["entries"]) || !isPublicPlanEntriesDto(payload.entries)) return false; break;
      case "terminal":
        if (!historyKeys(payload, ["ok", "cancelled", "errorMessage"]) || typeof payload.ok !== "boolean"
          || !optBool(payload.cancelled) || !optStr(payload.errorMessage)
          || (typeof payload.errorMessage === "string" && payload.errorMessage.length > 4000)) return false;
        break;
      default: return false;
    }
  }
  return (events.length === 0 || body.nextSeq === undefined || body.nextSeq === previous)
    && (!body.hasMore || (events.length > 0 && body.nextSeq !== undefined));
}

/**
 * The wire shape of ONE open interaction, wherever it appears.
 *
 * A live `interaction-opened` control-event and an entry of the authoritative
 * `interaction-snapshot` are the same fact delivered by two routes, so both go
 * through this ONE helper. It was two hand-written checks before, and they had
 * already drifted — the snapshot required bounded `chatKey`/`sessionAlias` while
 * the live event required only `typeof === "string"`, which is the convention
 * every other control event uses for those fields.
 *
 * The drift is exactly what this removes: a snapshot entry could be rejected by
 * a rule its live twin never faced, and any field added to one wire path later
 * would silently be missing from the other. One function means the two paths
 * cannot disagree about what an open interaction is.
 *
 * `chatKey`/`sessionAlias` stay unbounded to match the rest of the file. Bounding
 * only these would rightly refuse every existing real client whose keys exceed
 * the cap; the per-field bounds belong to the request itself.
 */
function validInteractionOpenShape(c: Record<string, unknown>): boolean {
  return typeof c.chatKey === "string"
    && typeof c.sessionAlias === "string"
    && validInteractionRequest(c.interaction);
}

/** Deep-validate an inner ControlEventDto: discriminant + per-variant required fields.
 *  The switch is compile-time exhaustive over ControlEventDto["type"] (see the `never`
 *  check in `default`), mirroring CONTROL_EVENT_TYPE_MAP above. */
export function validControlEvent(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const c = e as Record<string, unknown>;
  if (typeof c.type !== "string" || !CONTROL_EVENT_TYPES.has(c.type)) return false;
  const type = c.type as ControlEventDto["type"];
  switch (type) {
    case "turn-output":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.chunk === "string"
        && validConversationCorrelation(c.conversation);
    case "turn-finished":
      // All fields the hub persists (text fallback, errorMessage row, cancelled flag,
      // recovery receipt) are validated so a buggy connector cannot slip a non-string
      // into SQLite and trigger a disconnect loop.
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.ok === "boolean"
        && optStr(c.text) && optStr(c.recoveryId) && optStr(c.errorMessage) && optBool(c.cancelled) && optBool(c.silent)
        && validPeerTurnOrigin(c.peerOrigin)
        && optNonNegInt(c.startedAfterSeq)
        && (c.startedAt === undefined || finiteNonNegative(c.startedAt))
        && validConversationCorrelation(c.conversation);
    case "scheduled-changed":
      return typeof c.chatKey === "string";
    case "turn-started":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && optStr(c.prompt) && optStr(c.queueItemId) && optStr(c.promptRequestId) && optStr(c.nodeId) && optStr(c.recoveryId)
        && validScheduledOrigin(c.scheduled)
        && validPeerTurnOrigin(c.peerOrigin)
        && optNonNegInt(c.startedAfterSeq) && optNonNegInt(c.slotAfterId)
        && (c.startedAt === undefined || finiteNonNegative(c.startedAt))
        && validConversationCorrelation(c.conversation);
    case "turn-thought":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.chunk === "string"
        && validConversationCorrelation(c.conversation);
    case "plan":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.entries)
        && validConversationCorrelation(c.conversation);
    case "turn-usage":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && finiteNonNegative(c.used) && finiteNonNegative(c.size)
        && validUsageCost(c.cost) && validUsageBreakdown(c.breakdown)
        && validConversationCorrelation(c.conversation);
    case "agent-commands":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && Array.isArray(c.commands)
        && c.commands.every(validAgentCommand)
        && validConversationCorrelation(c.conversation);
    case "queue-updated":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.items);
    case "session-history":
      // Recovered rows are rendered directly; each must carry a direction + text so
      // the web's history seed can't crash on a junk row from a buggy connector.
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && Array.isArray(c.messages)
        && c.messages.every((m) => m !== null && typeof m === "object"
          && ((m as { direction?: unknown }).direction === "in" || (m as { direction?: unknown }).direction === "out")
          && typeof (m as { text?: unknown }).text === "string");
    case "session-agent-switch":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && typeof c.text === "string" && validConversationAgentSwitch(c.agentSwitch);
    case "tool-event":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && validToolStep(c.step)
        && validConversationCorrelation(c.conversation);
    case "terminal-output":
      return typeof c.terminalId === "string" && typeof c.seq === "number" && typeof c.data === "string";
    case "terminal-exit":
      return typeof c.terminalId === "string" && typeof c.code === "number";
    case "agent-message":
      return typeof c.sessionAlias === "string" && optStr(c.chatKey) && validPeerMessageHistoryEntry(c.message);
    case "agent-message-completion":
      return (
        typeof c.sessionAlias === "string" &&
        optStr(c.messageId) &&
        (c.completionStatus === "completed" || c.completionStatus === "failed" || c.completionStatus === "cancelled")
      );
    case "sessions-changed":
      return (c.readySessionAlias === undefined && c.readyTransportSession === undefined)
        || (typeof c.readySessionAlias === "string" && c.readySessionAlias.length > 0
          && typeof c.readyTransportSession === "string" && c.readyTransportSession.length > 0);
    case "workspaces-changed":
    case "conversation-router-changed":
    case "orchestration-changed":
    case "bots-changed":
    case "conversations-changed":
      return true; // no extra fields
    case "conversation-topic-changed":
      return validTopicSummary(c.topic);
    case "conversation-message":
      return validConversationMessage(c.message);
    case "conversation-run-changed":
      return validConversationRun(c.run);
    case "member-turn-started":
    case "member-turn-finished":
      return validConversationRun(c.run) && validMemberTurnSummary(c.memberTurn);
    case "interaction-opened":
      // The request must itself validate: a form that failed protocol validation
      // must never reach a renderer, and the guard here is the last one before web.
      return validInteractionOpenShape(c);
    case "interaction-closed":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string"
        && typeof c.requestId === "string" && c.requestId.length > 0
        && (c.reason === "resolved" || c.reason === "withdrawn" || c.reason === "expired");
    default: {
      // Exhaustiveness guard: adding a ControlEventDto member without a case above is a tsc error.
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

const NOTICE_KINDS = new Set(["task-completion", "task-progress", "coordinator-message", "queue-overflow"]);

/** Deep-validate an `instance.state.sync` payload with the same posture as
 *  `validControlEvent`: discriminant-free, but every field the hub will read must
 *  have the right shape — a malformed sync must be dropped, never reconciled into
 *  the hub's in-memory state or history. */
export function validInstanceStateSync(p: unknown): boolean {
  if (typeof p !== "object" || p === null) return false;
  const c = p as Record<string, unknown>;
  if (!Array.isArray(c.turns) || !c.turns.every((t) => {
    if (typeof t !== "object" || t === null) return false;
    const turn = t as Record<string, unknown>;
    return typeof turn.sessionAlias === "string"
      && optStr(turn.prompt) && optStr(turn.queueItemId) && optStr(turn.recoveryId) && optStr(turn.promptRequestId)
      && optStr(turn.nodeId)
      && optStr(turn.peerTriggerMessageId)
      && validScheduledOrigin(turn.scheduled)
      && finiteNonNegative(turn.startedAt)
      && optNonNegInt(turn.startedAfterSeq)
      && typeof turn.text === "string"
      && typeof turn.reasoning === "string"
      && Array.isArray(turn.steps) && turn.steps.every(validToolStep)
      && (turn.parts === undefined || (Array.isArray(turn.parts) && validStateSyncParts(turn.parts)))
      && (turn.truncated === undefined || typeof turn.truncated === "boolean")
      && validConversationCorrelation(turn.conversation);
  })) return false;
  if (!Array.isArray(c.usage) || !c.usage.every((u) => {
    if (typeof u !== "object" || u === null) return false;
    const usage = u as Record<string, unknown>;
    return typeof usage.sessionAlias === "string"
      && finiteNonNegative(usage.used) && finiteNonNegative(usage.size)
      && validUsageCost(usage.cost) && validUsageBreakdown(usage.breakdown);
  })) return false;
  if (!Array.isArray(c.commands) || !c.commands.every((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const commands = entry as Record<string, unknown>;
    return typeof commands.sessionAlias === "string"
      && Array.isArray(commands.commands) && commands.commands.every(validAgentCommand);
  })) return false;
  if (c.conversationCommands !== undefined && (!Array.isArray(c.conversationCommands) || !c.conversationCommands.every((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const row = entry as Record<string, unknown>;
    return typeof row.conversationId === "string"
      && typeof row.topicId === "string"
      && typeof row.botId === "string"
      && Array.isArray(row.commands)
      && row.commands.every(validAgentCommand);
  }))) return false;
  return Array.isArray(c.finishedOffline) && c.finishedOffline.every((f) => {
    if (typeof f !== "object" || f === null) return false;
    const finished = f as Record<string, unknown>;
    return typeof finished.sessionAlias === "string"
      && typeof finished.ok === "boolean"
      && optStr(finished.errorMessage) && optStr(finished.text) && optStr(finished.prompt)
      && optStr(finished.queueItemId) && optStr(finished.recoveryId) && optStr(finished.promptRequestId)
      && optStr(finished.nodeId)
      && validScheduledOrigin(finished.scheduled)
      && (finished.cancelled === undefined || typeof finished.cancelled === "boolean")
      && (finished.truncated === undefined || typeof finished.truncated === "boolean")
      && (finished.startedAt === undefined || finiteNonNegative(finished.startedAt))
      && optNonNegInt(finished.startedAfterSeq)
      && optStr(finished.peerTriggerMessageId)
      && validConversationCorrelation(finished.conversation);
  });
}

/** Deep-validate an inner InstanceNoticePayload: known kind + required text. */
function validNotice(n: unknown): boolean {
  if (typeof n !== "object" || n === null) return false;
  const c = n as Record<string, unknown>;
  return typeof c.kind === "string" && NOTICE_KINDS.has(c.kind) && typeof c.text === "string";
}

function expectedRebaseChunkCount(totalBytes: number): number {
  return totalBytes === 0 ? 0 : Math.ceil(totalBytes / TERMINAL_REBASE_CHUNK_BYTES);
}

function validTerminalRole(value: unknown): value is TerminalRole {
  return value === "controller" || value === "spectator";
}

function validTargetedTerminalEvent(candidate: Record<string, unknown>): boolean {
  switch (candidate.kind) {
    case "terminal-opened":
      return isBoundedStr(candidate.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && validTerminalRole(candidate.role)
        && isNonNegInt(candidate.viewerCount);
    case "terminal-request-failed":
      return isBoundedStr(candidate.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(candidate.code, 128)
        && typeof candidate.message === "string"
        && candidate.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-recovery-failed":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isBoundedStr(candidate.code, 128)
        && typeof candidate.message === "string"
        && candidate.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-rebase-start":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(candidate.epoch)
        && isNonNegInt(candidate.nextSequence)
        && isIntInRange(candidate.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
        && isIntInRange(candidate.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
        && typeof candidate.alternate === "boolean"
        && isIntInRange(candidate.totalBytes, 0, MAX_TERMINAL_REBASE_TOTAL_BYTES)
        && isNonNegInt(candidate.chunkCount)
        && candidate.chunkCount === expectedRebaseChunkCount(candidate.totalBytes as number);
    case "terminal-rebase-chunk":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(candidate.epoch)
        && isNonNegInt(candidate.index)
        && parseCanonicalBase64(candidate.dataBase64, TERMINAL_REBASE_CHUNK_BYTES) !== null;
    case "terminal-rebase-end":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(candidate.epoch);
    case "terminal-bytes":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(candidate.epoch)
        && isNonNegInt(candidate.sequence)
        && parseCanonicalBase64(candidate.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null;
    case "terminal-role-changed":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH)
        && validTerminalRole(candidate.role)
        && isNonNegInt(candidate.viewerCount);
    case "terminal-exit":
      return isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH)
        && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isBoundedStr(candidate.reason, 128)
        && optNum(candidate.code)
        && (candidate.code === undefined || Number.isInteger(candidate.code));
    default:
      return false;
  }
}

function validDesktopServerEvent(candidate: Record<string, unknown>): boolean {
  switch (candidate.kind) {
    case "desktop-opened":
      return isBoundedStr(candidate.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH)
        && isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(candidate.streamId, MAX_DESKTOP_STREAM_ID_LENGTH)
        && isBoundedStr(candidate.wsPath, MAX_DESKTOP_WS_PATH_LENGTH)
        && (candidate.wsPath as string).startsWith("/desktop/observe?ticket=")
        && isNonNegInt(candidate.expiresAt)
        && isDesktopSecurityKind(candidate.security);
    case "desktop-request-failed":
      return isBoundedStr(candidate.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH)
        && isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(candidate.code, 128)
        && typeof candidate.message === "string"
        && candidate.message.length <= MAX_DESKTOP_ERROR_MESSAGE_LENGTH;
    default:
      return false;
  }
}

const AGENT_DIRECTORY_ENDPOINT_KINDS: ReadonlySet<string> = new Set(["logical", "worker", "bot"]);

function validAgentDirectoryEndpoint(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  if (typeof e.nodeId !== "string" || typeof e.endpointId !== "string" || typeof e.agent !== "string") return false;
  if (e.endpointKind !== undefined && (typeof e.endpointKind !== "string" || !AGENT_DIRECTORY_ENDPOINT_KINDS.has(e.endpointKind))) return false;
  if (e.botId !== undefined && typeof e.botId !== "string") return false;
  if (typeof e.sessionAlias === "string" && e.sessionAlias.startsWith("brt_")) return false;
  return true;
}

/** Parse + validate a relay→web push payload; returns null for any malformed envelope. */
export function parseWebServerEvent(envelope: RelayEnvelope): WebServerEvent | null {
  if (envelope.kind !== "event" || envelope.type !== WEB_EVENT_TYPE) return null;
  const payload = envelope.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const candidate = payload as Record<string, unknown>;
  if (typeof candidate.kind !== "string" || !WEB_EVENT_KINDS.has(candidate.kind)) return null;
  if (candidate.kind === "agent-directory") {
    if (!Array.isArray(candidate.endpoints)) return null;
    return (candidate.endpoints as unknown[]).every(validAgentDirectoryEndpoint) ? (payload as WebServerEvent) : null;
  }
  if (typeof candidate.instanceId !== "string") return null;
  if (candidate.kind === "instance-status" && typeof candidate.online !== "boolean") return null;
  if (candidate.kind === "control-event" && !validControlEvent(candidate.event)) return null;
  if (candidate.kind === "state-snapshot" && !validStateSnapshot(candidate)) return null;
  // The authoritative open set. Every entry is a full `interactionRequest`
  // frame, so it goes through the SAME validator the live path uses — a snapshot
  // that could smuggle a shape the open path rejects would let a reconnect
  // resurrect a form the hub would never have accepted in the first place.
  if (candidate.kind === "interaction-snapshot") {
    const entries = (candidate as Record<string, unknown>).interactions;
    if (!Array.isArray(entries)) return null;
    // Every entry carries its routing fields plus a full interaction request, and
    // both halves are checked by the SAME `validInteractionOpenShape` the live
    // `interaction-opened` control event goes through — not a near-copy of it.
    // Those two checks had already drifted apart (one bounded `chatKey`, the
    // other did not), and a near-copy would drift again the moment a field is
    // added to one wire path. One helper is what makes the two routes provably
    // agree on what an open interaction is.
    //
    // THIS file's own mirror validator, not the control-RPC one: the boundary
    // isolation above is the point, and a snapshot that could smuggle a shape the
    // live open path rejects would let a reconnect resurrect a form the hub never
    // should have accepted in the first place.
    return entries.every((entry) => {
      if (typeof entry !== "object" || entry === null) return false;
      return validInteractionOpenShape(entry as Record<string, unknown>);
    })
      ? (payload as WebServerEvent)
      : null;
  }
  if (candidate.kind === "notice" && !validNotice(candidate.notice)) return null;
  if (candidate.kind === "turn-completion") {
    return isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
      && typeof candidate.sessionAlias === "string"
      && typeof candidate.notificationId === "string"
      && typeof candidate.ok === "boolean"
      && typeof candidate.text === "string"
      && (candidate.errorMessage === undefined || typeof candidate.errorMessage === "string")
      ? (payload as WebServerEvent)
      : null;
  }
  if (candidate.kind.startsWith("terminal-") && !validTargetedTerminalEvent(candidate)) return null;
  if (candidate.kind.startsWith("desktop-") && !validDesktopServerEvent(candidate)) return null;
  return payload as WebServerEvent;
}

// --- web→hub upstream messages (new direction; no prior precedent) ---

export const WEB_CLIENT_TYPE = "web.client";
export const MAX_WEB_INSTANCE_ID_LENGTH = 128;

export type WebClientMessage =
  // Legacy live-PTY path (kept until RMUX cutover).
  | { kind: "terminal-input"; instanceId: string; terminalId: string; data: string }
  | { kind: "terminal-resize"; instanceId: string; terminalId: string; cols: number; rows: number }
  | { kind: "terminal-close"; instanceId: string; terminalId: string }
  // Recoverable RMUX path.
  | { kind: "terminal-open"; requestId: string; instanceId: string; sessionAlias: string; cols: number; rows: number }
  | { kind: "terminal-stream-start"; requestId: string; instanceId: string; attachmentId: string }
  | { kind: "terminal-input"; instanceId: string; attachmentId: string; generation: string; dataBase64: string }
  | { kind: "terminal-resize"; instanceId: string; attachmentId: string; generation: string; cols: number; rows: number }
  | { kind: "terminal-heartbeat"; instanceId: string; attachmentId: string }
  | { kind: "terminal-take-control"; requestId: string; instanceId: string; attachmentId: string; generation: string }
  | { kind: "terminal-resync"; requestId: string; instanceId: string; attachmentId: string; generation: string }
  | { kind: "terminal-terminate"; requestId: string; instanceId: string; terminalId: string; generation: string }
  | { kind: "terminal-detach"; instanceId: string; attachmentId: string }
  | { kind: "desktop-open"; requestId: string; instanceId: string; credential?: DesktopCredential }
  | {
      kind: "desktop-close";
      instanceId: string;
      /**
       * Exactly one target. `streamId` closes a live/paired stream the browser
       * already learned about; `requestId` aborts an open that never answered
       * (fast close-then-reopen), which is the only handle the browser has on a
       * still-pending prepare.
       */
    } & ({ streamId: string } | { requestId: string })
  | { kind: "subscribe"; instanceIds: string[] };

export function webClientEnvelope(msg: WebClientMessage): RelayEnvelope {
  return { protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: WEB_CLIENT_TYPE, payload: msg };
}

const DESKTOP_OPEN_KEYS = { kind: true, requestId: true, instanceId: true, credential: true } satisfies Record<keyof Extract<WebClientMessage, { kind: "desktop-open" }>, true>;

function rejectsBrowserStampedIdentity(c: Record<string, unknown>): boolean {
  return c.viewerId !== undefined || c.cwd !== undefined;
}

function validLegacyTerminalInput(c: Record<string, unknown>): boolean {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
    && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH)
    && typeof c.data === "string"
    && c.attachmentId === undefined
    && c.generation === undefined
    && c.dataBase64 === undefined
    && !rejectsBrowserStampedIdentity(c);
}

function validRecoverableTerminalInput(c: Record<string, unknown>): boolean {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
    && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && parseCanonicalBase64(c.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null
    && c.terminalId === undefined
    && c.data === undefined
    && !rejectsBrowserStampedIdentity(c);
}

function validLegacyTerminalResize(c: Record<string, unknown>): boolean {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
    && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH)
    && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
    && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
    && c.attachmentId === undefined
    && c.generation === undefined
    && !rejectsBrowserStampedIdentity(c);
}

function validRecoverableTerminalResize(c: Record<string, unknown>): boolean {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
    && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
    && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
    && c.terminalId === undefined
    && !rejectsBrowserStampedIdentity(c);
}

export function parseWebClientMessage(envelope: RelayEnvelope): WebClientMessage | null {
  if (envelope.kind !== "event" || envelope.type !== WEB_CLIENT_TYPE) return null;
  const p = envelope.payload;
  if (typeof p !== "object" || p === null) return null;
  const c = p as Record<string, unknown>;
  if (c.kind === "subscribe") {
    return Array.isArray(c.instanceIds)
      && c.instanceIds.every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_WEB_INSTANCE_ID_LENGTH)
      ? (p as WebClientMessage)
      : null;
  }
  if (typeof c.kind !== "string" || (!c.kind.startsWith("terminal-") && !c.kind.startsWith("desktop-"))) return null;
  if (rejectsBrowserStampedIdentity(c)) return null;

  switch (c.kind) {
    case "terminal-open":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.sessionAlias, MAX_TERMINAL_SESSION_ALIAS_LENGTH)
        && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
        && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
        ? (p as WebClientMessage)
        : null;
    case "terminal-stream-start":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "terminal-input":
      if (c.attachmentId !== undefined) return validRecoverableTerminalInput(c) ? (p as WebClientMessage) : null;
      return validLegacyTerminalInput(c) ? (p as WebClientMessage) : null;
    case "terminal-resize":
      if (c.attachmentId !== undefined) return validRecoverableTerminalResize(c) ? (p as WebClientMessage) : null;
      return validLegacyTerminalResize(c) ? (p as WebClientMessage) : null;
    case "terminal-heartbeat":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "terminal-take-control":
    case "terminal-resync":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "terminal-terminate":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH)
        && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH)
        && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "terminal-detach":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "terminal-close":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH)
        ? (p as WebClientMessage)
        : null;
    case "desktop-open": {
      if (!hasOnlyKeys(c, DESKTOP_OPEN_KEYS)
        || !isBoundedStr(c.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH)
        || !isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)) return null;
      const open = { kind: "desktop-open", requestId: c.requestId, instanceId: c.instanceId } as const;
      if (c.credential === undefined) return open;
      const credential = parseDesktopCredential(c.credential);
      return credential ? { ...open, credential } : null;
    }
    case "desktop-close":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH)
        // Exactly one target: a live stream, or a pending prepare the viewer
        // learned nothing about yet. Both, or neither, is malformed.
        && ((isBoundedStr(c.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) && c.requestId === undefined)
          || (isBoundedStr(c.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH) && c.streamId === undefined))
        ? (p as WebClientMessage)
        : null;
    default:
      return null;
  }
}
