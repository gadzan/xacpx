import { defineStore } from "pinia";
import { computed, markRaw, ref } from "vue";
import type { AgentCommandDto, AttachmentMetadata, ConversationAgentSwitchDto, ConversationCommandsSnapshotDto, LiveTurnSnapshotDto, MessageRecordDto, PlanEntryDto, PromptAttachmentRef, QueueItemDto, ScheduledOriginDto, SessionCommandsSnapshotDto, SessionUsageSnapshotDto, ToolStepDto, TurnPartDto, UsageBreakdownDto, UsageCostDto, WebServerEvent } from "@ganglion/xacpx-relay-protocol";
import { api, ApiError } from "../api/client";
import { createDebouncedFlush } from "../lib/debounce-flush";
import { placeTurnsInSlots, slotAfterIndexFromAnchor } from "../lib/history-turn-slots";
import * as tailCache from "../lib/session-tail-cache";
import { useAuthStore } from "./auth";
import { useConversationCommandsStore } from "./conversation-commands";
import { useInstancesStore } from "./instances";
import { useSessionControlsStore } from "./session-controls";
import { showLocalTurnNotification, isSessionActiveInAnyTab, claimNotificationSlot, recordTabFocus } from "../lib/local-notification";

// Remember which session was open so a page refresh returns to it (selection is not
// part of the route). Paired with the active-turn snapshot, a refresh mid-turn lands
// back on the live conversation instead of an empty pane.
const SELECTION_KEY = "xrelay.selectedSession";
function persistSelection(instanceId: string, alias: string): void {
  try { localStorage.setItem(SELECTION_KEY, JSON.stringify({ instanceId, alias })); } catch { /* storage may be blocked */ }
}
function clearPersistedSelection(): void {
  try { localStorage.removeItem(SELECTION_KEY); } catch { /* storage may be blocked */ }
}
export function loadPersistedSelection(): { instanceId: string; alias: string } | null {
  try {
    const raw = localStorage.getItem(SELECTION_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { instanceId?: unknown; alias?: unknown };
    return typeof v.instanceId === "string" && typeof v.alias === "string" ? { instanceId: v.instanceId, alias: v.alias } : null;
  } catch { return null; }
}

export type TurnStatus = "working" | "streaming" | "done" | "cancelled" | "error";

/** Per-session context usage: window fill plus optional cost & token breakdown. */
export type SessionUsage = { used: number; size: number; cost?: UsageCostDto; breakdown?: UsageBreakdownDto };

/** One transcript entry, kept in arrival order to mirror the hub's persistence.
 *  Presentation may derive activity / narrative lanes without mutating wire order. */
export type TurnPart = TurnPartDto;

export interface LiveTurn {
  parts: TurnPart[];
  status: "working" | "streaming";
  startedAt: number;
  /**
   * Index of the last transcript message that existed at turn-started (inclusive).
   * The live bubble renders after this row so later received cards / queued prompts
   * can append below the still-running turn. `-1` = slot at the start of the list.
   * Omitted → render after the last current message (legacy / tests).
   * This is insert-order (transcript index at turn-start), never inferred from clocks.
   */
  slotAfterIndex?: number;
  /**
   * Hub `messages.id` of the last row at turn-start (0 = empty transcript). Used to
   * recompute `slotAfterIndex` after history apply. Absent on purely local live turns
   * whose transcript rows have not yet been assigned Hub ids.
   */
  slotAfterId?: number;
  /**
   * Peer message id that admitted this turn. That received card is written to the Hub
   * AFTER the turn starts, so it is newer than `slotAfterId` — but it is the turn's
   * CAUSE, so the bubble still belongs after it, and a card arriving later in the
   * stream must be inserted at the slot instead of below the bubble.
   */
  peerTriggerMessageId?: string;
}

// Coalescing appenders — consecutive same-type chunks merge into one part. Text chunks
// already carry their own "\n\n" separators (restored at control-service), so text parts
// concatenate verbatim. Exported-free module helpers keep applyEvent terse.
function appendText(parts: TurnPart[], chunk: string): void {
  const last = parts[parts.length - 1];
  if (last?.type === "text") last.text += chunk;
  else parts.push({ type: "text", text: chunk });
}
function appendReasoning(parts: TurnPart[], chunk: string): void {
  const last = parts[parts.length - 1];
  if (last?.type === "reasoning") {
    // Block already open: append verbatim so internal whitespace/newlines survive.
    last.text += chunk;
    return;
  }
  // Don't OPEN a reasoning block on a blank chunk — some models (e.g. glm-5.2) emit
  // empty/whitespace thought deltas, which otherwise render as an empty "推理" panel.
  if (!chunk.trim()) return;
  parts.push({ type: "reasoning", text: chunk });
}
function upsertTool(parts: TurnPart[], step: ToolStepDto): void {
  const i = parts.findIndex((p) => p.type === "tool" && p.step.toolCallId === step.toolCallId);
  if (i >= 0) parts[i] = { type: "tool", step };
  else parts.push({ type: "tool", step });
}
const textOf = (parts: TurnPart[]): string => parts.filter((p) => p.type === "text").map((p) => p.text).join("");
const toolStepsOf = (parts: TurnPart[]): ToolStepDto[] => parts.filter((p) => p.type === "tool").map((p) => (p as Extract<TurnPart, { type: "tool" }>).step);
const reasoningOf = (parts: TurnPart[]): string => parts.filter((p) => p.type === "reasoning").map((p) => p.text).join("");

export interface ChatMessage extends MessageRecordDto {
  /** Session switch boundary. The conversation DTO shares this safe metadata;
   *  handoff text never crosses the wire. */
  agentSwitch?: ConversationAgentSwitchDto;
  failed?: boolean;
  status?: TurnStatus;
  // Present on an inbound prompt produced by a fired scheduled task — drives the
  // "⏰ Scheduled" badge so a turn that appears on its own has visible provenance.
  scheduled?: ScheduledOriginDto;
}

interface PendingCancel {
  turn?: LiveTurn;
  /** Exact optimistic row inserted by this Stop. Holding the object identity avoids
   *  guessing by startedAt, which is only millisecond telemetry and can collide. */
  optimisticRow?: ChatMessage;
  /** An offline status or ambiguous RPC failure occurred while Stop was unresolved.
   *  Rollback must now wait for a newer ordered snapshot/finish/start. */
  ambiguousBoundary?: boolean;
  /** The cancel RPC failed ambiguously; the next ordered event decides the truth. */
  rpcFailedAmbiguous?: boolean;
  /** A same-turn authoritative snapshot arrived after the ambiguity boundary while
   *  the RPC was unresolved. If the RPC then fails, that snapshot can restore live. */
  activeSnapshotAfterAmbiguousBoundary?: boolean;
}

// History rows are immutable once loaded (updates arrive as whole-row replacements), so
// deep-proxying their potentially huge `structured` payload (full tool diffs, command
// output, ordered parts) is pure overhead — markRaw keeps it out of Vue's reactivity.
function rawStructured<T extends MessageRecordDto>(row: T): T {
  if (row.structured) row.structured = markRaw(row.structured);
  return row;
}

function isFullStructured(structured: MessageRecordDto["structured"] | undefined): boolean {
  return structured !== undefined && structured.compact !== true;
}

/** The hub stamps authoritative metadata at persist time (turnStatus, truncated) —
 *  a locally richer payload (live-flushed / previously-hydrated) lacks it. Keep the
 *  full transcript payload from the local row but let the incoming compact row's
 *  authoritative fields survive the merge; `compact` itself is dropped because the
 *  result is a full payload. */
function mergeCompactMetadata(
  incoming: MessageRecordDto["structured"],
  richer: MessageRecordDto["structured"],
): MessageRecordDto["structured"] {
  if (!incoming || !richer) return richer ?? incoming;
  // The compact row is the newer authoritative snapshot: keep its receipt
  // correlation (`parts[].step.agentMessageId`), agentMessage status and terminal
  // metadata. The richer local row only contributes bulky tool details that
  // compaction removed; spreading it wholesale used to erase a newly-arrived
  // agentMessageId and break Session sent folding after refresh.
  const merged = { ...richer, ...incoming };
  const richerSteps = new Map<string, ToolStepDto>();
  for (const part of richer.parts ?? []) {
    if (part.type === "tool") richerSteps.set(part.step.toolCallId, part.step);
  }
  for (const step of richer.toolSteps ?? []) {
    if (!richerSteps.has(step.toolCallId)) richerSteps.set(step.toolCallId, step);
  }
  const incomingSteps = incoming.parts?.length
    ? incoming.parts.filter((part) => part.type === "tool").map((part) => part.step)
    : incoming.toolSteps;
  if (incomingSteps?.length) {
    const mergeStep = (step: ToolStepDto): ToolStepDto => {
      const richerStep = richerSteps.get(step.toolCallId);
      return richerStep?.detail
        ? { ...richerStep, ...step, detail: richerStep.detail }
        : step;
    };
    if (incoming.parts?.length) {
      merged.parts = incoming.parts.map((part) => part.type === "tool"
        ? { type: "tool", step: mergeStep(part.step) }
        : part);
    } else if (richer.parts?.length) {
      const incomingById = new Map(incomingSteps.map((step) => [step.toolCallId, step]));
      const parts = richer.parts.map((part) => part.type === "tool" && incomingById.has(part.step.toolCallId)
        ? { type: "tool" as const, step: mergeStep(incomingById.get(part.step.toolCallId)!) }
        : part);
      const represented = new Set(parts.filter((part) => part.type === "tool").map((part) => part.step.toolCallId));
      for (const step of incomingSteps) {
        if (!represented.has(step.toolCallId)) parts.push({ type: "tool", step: mergeStep(step) });
      }
      merged.parts = parts;
    } else {
      merged.toolSteps = incomingSteps.map(mergeStep);
    }
  }
  delete merged.compact;
  return merged;
}

/** Prefer already-hydrated / live-flushed tool details over a compact list row so
 *  turn-finished convergence and a cache seed with full details don't regress.
 *  The incoming row keeps authoritative correlation and metadata; the merge only
 *  restores bulky details from the local payload. */
function keepRicherStructured(incoming: MessageRecordDto[], previous: ChatMessage[]): MessageRecordDto[] {
  if (previous.length === 0) return incoming;
  const byId = new Map<number, ChatMessage>();
  for (const m of previous) {
    if (typeof m.id === "number") byId.set(m.id, m);
  }
  const flushed = [...previous].reverse().find((m) => m.id === undefined && m.direction === "out" && isFullStructured(m.structured));
  let lastOutIndex = -1;
  for (let i = incoming.length - 1; i >= 0; i--) {
    if (incoming[i]?.direction === "out") { lastOutIndex = i; break; }
  }
  return incoming.map((row, i) => {
    const prev = typeof row.id === "number" ? byId.get(row.id) : undefined;
    let next: MessageRecordDto = row;
    if (row.structured?.compact === true && isFullStructured(prev?.structured)) {
      next = { ...row, structured: mergeCompactMetadata(row.structured, prev!.structured) };
    } else if (i === lastOutIndex && flushed?.structured && row.structured?.compact === true && flushed.text === row.text) {
      next = { ...row, structured: mergeCompactMetadata(row.structured, flushed.structured) };
    }
    const startedAt = next.startedAt ?? prev?.startedAt ?? (i === lastOutIndex ? flushed?.startedAt : undefined);
    if (startedAt !== undefined && next.startedAt === undefined) next = { ...next, startedAt };
    const slotAfterId = next.slotAfterId ?? prev?.slotAfterId ?? (i === lastOutIndex ? flushed?.slotAfterId : undefined);
    if (slotAfterId !== undefined && next.slotAfterId === undefined) next = { ...next, slotAfterId };
    const startedAfterSeq = next.startedAfterSeq ?? prev?.startedAfterSeq ?? (i === lastOutIndex ? flushed?.startedAfterSeq : undefined);
    if (startedAfterSeq !== undefined && next.startedAfterSeq === undefined) next = { ...next, startedAfterSeq };
    return next;
  });
}

/** A switch boundary event can arrive after the history snapshot was taken but
 *  before that response is applied. Keep the live boundary until its durable row
 *  replaces it, using the backend switch id as the stable identity. */
function keepLiveSwitchBoundaries(incoming: MessageRecordDto[], previous: ChatMessage[]): MessageRecordDto[] {
  const persisted = new Set(incoming.map((row) => row.agentSwitch?.switchId).filter((id): id is string => !!id));
  const live = previous.filter((row) => row.id === undefined && row.agentSwitch && !persisted.has(row.agentSwitch.switchId));
  return live.length > 0 ? [...incoming, ...live] : incoming;
}

export interface SessionPaneState {
  messages: ChatMessage[];
  hasMoreOlder: boolean;
  loadingOlder: boolean;
  loadingHistory: boolean;
  historyCapped: { kept: number; dropped: number } | null;
  error: string;
  sending: boolean;
}

export function sessionKeyFor(instanceId: string, alias: string): string {
  return `${instanceId}::${alias}`;
}

function defaultSessionPaneState(): SessionPaneState {
  return {
    messages: [],
    hasMoreOlder: false,
    loadingOlder: false,
    loadingHistory: false,
    historyCapped: null,
    error: "",
    sending: false,
  };
}

export const useChatStore = defineStore("chat", () => {
  const instanceId = ref<string | null>(null);
  const sessionAlias = ref<string | null>(null);
  // Multi-pane: per-session transcript + pane flags keyed by `sessionKeyFor`.
  // Top-level refs below are computed proxies for the selected key (zero breakage).
  const sessionsByKey = ref<Record<string, SessionPaneState>>({});
  function getSessionState(id: string, alias: string): SessionPaneState {
    const k = sessionKeyFor(id, alias);
    if (!sessionsByKey.value[k]) {
      sessionsByKey.value[k] = defaultSessionPaneState();
    }
    // Return the stored (reactive) entry, not the pre-wrap plain object, so
    // identity is stable across calls and matches `sessionsByKey[k]`.
    return sessionsByKey.value[k]!;
  }
  const selectedPaneKey = computed(() =>
    instanceId.value && sessionAlias.value
      ? sessionKeyFor(instanceId.value, sessionAlias.value)
      : null,
  );
  function selectedPane(createIfMissing = false): SessionPaneState | null {
    const k = selectedPaneKey.value;
    if (!k) return null;
    const existing = sessionsByKey.value[k];
    if (existing) return existing;
    if (!createIfMissing) return null;
    const s = defaultSessionPaneState();
    sessionsByKey.value[k] = s;
    return s;
  }
  const messages = computed<ChatMessage[]>({
    get: () => selectedPane()?.messages ?? [],
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.messages = v;
    },
  });
  const liveTurns = ref<Record<string, LiveTurn>>({});
  // The agent's plan/todo list, kept PER SESSION and OUTSIDE the live turn so it survives
  // turn-finished — an agent often ends a turn mid-plan to ask a question, and the panel
  // must not vanish. REPLACE semantics: a newer plan event for the session supersedes it.
  const plans = ref<Record<string, PlanEntryDto[]>>({});
  // Context-usage meter per session (latest `turn-usage`): `used` tokens in context +
  // `size` total window. Session-scoped like `plans` so it persists across turns (REPLACE
  // semantics). Absent for agents that don't report usage (e.g. codex) — the meter hides.
  const usage = ref<Record<string, SessionUsage>>({});
  // Agent-advertised slash commands per session (latest `agent-commands`). Session-scoped
  // like plans/usage (REPLACE), persists across turns. Empty for agents that don't advertise.
  const agentCommands = ref<Record<string, AgentCommandDto[]>>({});
  // Server-side prompt queue per session (latest `queue-updated`), REPLACE semantics like
  // plans/usage. Purely server-authoritative — populated only by the event, never by send().
  const queues = ref<Record<string, QueueItemDto[]>>({});
  // Sessions whose turn finished while NOT being viewed — drives the "unread" attention
  // dot in the session list. Reassigned (never mutated in place) so the Set stays reactive.
  const unread = ref<Set<string>>(new Set());
  // Keys whose most recent event was `turn-finished`. Guards the seed-vs-finish race: a
  // `turn-finished` can arrive (over the live ws) AFTER the hub served the active-turns
  // snapshot but BEFORE seedActiveTurns applies it — without this, the stale snapshot
  // would resurrect the finished turn and wedge the session "working" forever. Cleared
  // when a fresh `turn-started` supersedes the finish. Non-reactive: a plain guard set.
  const finishedTurns = new Set<string>();
  // A local Stop is stronger than an old-socket finish guard: until the cancel attempt
  // is authoritatively settled, reconnect snapshots and late deltas must stay hidden.
  // Keep a private copy of the turn updated while hidden so an RPC failure can roll
  // back to the complete still-running state instead of rebuilding from a suffix.
  const pendingCancels = new Map<string, PendingCancel>();
  const bufKey = (instanceId: string, alias: string) => `${instanceId}\0${alias}`;

  /** Which attention signal a session should show in the list. `working` (a live turn)
   *  outranks `unread` (a finished-but-unviewed result); otherwise `idle`. */
  function sessionAttention(instId: string, alias: string): "working" | "unread" | "idle" {
    const k = bufKey(instId, alias);
    if (liveTurns.value[k]) return "working";
    if (unread.value.has(k)) return "unread";
    return "idle";
  }

  /** Epoch ms when the session's live turn began, or null if it isn't working. */
  function runningSince(instId: string, alias: string): number | null {
    return liveTurns.value[bufKey(instId, alias)]?.startedAt ?? null;
  }

  const selectedKey = computed(() =>
    instanceId.value && sessionAlias.value ? bufKey(instanceId.value, sessionAlias.value) : null,
  );
  const liveTurn = computed<LiveTurn | null>(() =>
    selectedKey.value ? liveTurns.value[selectedKey.value] ?? null : null,
  );
  const sessionPlan = computed<PlanEntryDto[] | null>(() =>
    selectedKey.value ? plans.value[selectedKey.value] ?? null : null,
  );
  const sessionUsage = computed<SessionUsage | null>(() =>
    selectedKey.value ? usage.value[selectedKey.value] ?? null : null,
  );
  const sessionCommands = computed<AgentCommandDto[]>(() =>
    selectedKey.value ? agentCommands.value[selectedKey.value] ?? [] : [],
  );
  const sessionQueue = computed<QueueItemDto[]>(() =>
    selectedKey.value ? queues.value[selectedKey.value] ?? [] : [],
  );
  const streaming = computed(() => (liveTurn.value ? textOf(liveTurn.value.parts) : ""));
  const liveToolSteps = computed(() => (liveTurn.value ? toolStepsOf(liveTurn.value.parts) : []));
  const busy = computed(() => liveTurn.value !== null);

  /** Per-pane live/plan/queue/busy for split columns: same backing maps as the
   *  selected proxies above, keyed by explicit (instanceId, sessionAlias) so a
   *  background column never reads the primary pane's live state. */
  function liveTurnFor(id: string, alias: string): LiveTurn | null {
    return liveTurns.value[bufKey(id, alias)] ?? null;
  }
  function planFor(id: string, alias: string): PlanEntryDto[] | null {
    return plans.value[bufKey(id, alias)] ?? null;
  }
  function queueFor(id: string, alias: string): QueueItemDto[] {
    return queues.value[bufKey(id, alias)] ?? [];
  }
  function busyFor(id: string, alias: string): boolean {
    return liveTurnFor(id, alias) !== null;
  }

  const sending = computed<boolean>({
    get: () => selectedPane()?.sending ?? false,
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.sending = v;
    },
  });
  // A turn-finished event may trigger history convergence while a queued prompt RPC
  // still has no queueItemId. Keep that session on its optimistic transcript until
  // the response establishes correlation; a later finish reloads authoritative rows.
  const pendingPromptRequests = new Map<string, number>();
  const deferredHistoryLoads = new Set<string>();
  const hydratingMessages = new Map<number, Promise<void>>();
  const error = computed<string>({
    get: () => selectedPane()?.error ?? "",
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.error = v;
    },
  });
  // "View" on a fired scheduled task asks MessageList to scroll to that run. Nonce-keyed
  // so repeat clicks on the same task re-trigger the jump (a plain id wouldn't change).
  const scrollRequest = ref<{ taskId: string; nonce: number } | null>(null);
  let scrollNonce = 0;
  function requestScrollToScheduled(taskId: string): void {
    scrollRequest.value = { taskId, nonce: ++scrollNonce };
  }
  // Cursor pagination for "load older" on scroll-up. `hasMoreOlder` = older rows exist
  // beyond what's loaded; `loadingOlder` guards against overlapping fetches.
  // First screen is the newest 10 hub rows (~5 exchanges). Compact view omits bulky
  // tool details; expand hydrates the full row via ensureFullMessage().
  // History-retirement: the hub page is only this boot's rows — the working
  // set is the UNION of the hub page and the client IndexedDB transcript.
  // TRANSCRIPT_SHOW/PAGE bound how much of that union we display / page in.
  const TRANSCRIPT_SHOW = 50;
  const TRANSCRIPT_PAGE = 50;
  /** Merge two oldest-first row lists by id (incoming wins); result oldest-first.
   *  Rows WITHOUT a numeric id cannot be deduped by key, so they are never dropped:
   *  an older hub may omit ids, and silently deleting a row the server did return
   *  is worse than a possible repeat. They keep arrival order at the end (the
   *  callers slice the tail, so that reads as "newest"). */
  function unionRows(a: MessageRecordDto[], b: MessageRecordDto[]): MessageRecordDto[] {
    const byId = new Map<number, MessageRecordDto>();
    for (const r of a) if (typeof r.id === "number") byId.set(r.id, r);
    for (const r of b) if (typeof r.id === "number") byId.set(r.id, r);
    const keyed = [...byId.values()].sort((x, y) => (x.id as number) - (y.id as number));
    const unkeyed = [...a, ...b].filter((r) => typeof r.id !== "number");
    return unkeyed.length === 0 ? keyed : [...keyed, ...unkeyed];
  }
  // Upper-bound notice: cumulative rows evicted by the client transcript caps
  // (per-session 1000 rows / 8 MB, global 64 MB, 30-day TTL). Non-null → the
  // MessageList banner tells the user older history was trimmed locally.
  const historyCapped = computed<{ kept: number; dropped: number } | null>({
    get: () => selectedPane()?.historyCapped ?? null,
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.historyCapped = v;
    },
  });
  const setHistoryCapped = (total: number, droppedTotal: number): void => {
    historyCapped.value = droppedTotal > 0 ? { kept: total, dropped: droppedTotal } : null;
  };
  function setHistoryCappedFor(id: string, alias: string, total: number, droppedTotal: number): void {
    getSessionState(id, alias).historyCapped = droppedTotal > 0 ? { kept: total, dropped: droppedTotal } : null;
  }
  const HISTORY_PAGE = 10;
  const historyPath = (id: string, alias: string, before?: number): string => {
    const qs = before === undefined
      ? `limit=${HISTORY_PAGE}&view=compact`
      : `before=${before}&limit=${HISTORY_PAGE}&view=compact`;
    return `/api/instances/${id}/sessions/${alias}/messages?${qs}`;
  };
  const hasMoreOlder = computed<boolean>({
    get: () => selectedPane()?.hasMoreOlder ?? false,
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.hasMoreOlder = v;
    },
  });
  const loadingOlder = computed<boolean>({
    get: () => selectedPane()?.loadingOlder ?? false,
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.loadingOlder = v;
    },
  });
  // True while the initial history page for a freshly selected session is in flight —
  // drives the transcript skeleton. Background reloads (turn-finished convergence) set
  // it too, but the skeleton only renders when the pane is empty, so those never flash.
  const loadingHistory = computed<boolean>({
    get: () => selectedPane()?.loadingHistory ?? false,
    set: (v) => {
      const p = selectedPane(true);
      if (p) p.loadingHistory = v;
    },
  });
  // An async history response may replace messages only if the user is still on
  // the same selection, it is the newest request, and no transcript mutation
  // happened while it was in flight.
  let historyRequestSequence = 0;
  let transcriptRevision = 0;
  const touchTranscript = (): void => { transcriptRevision += 1; };

  function paneForBufKey(k: string): SessionPaneState | null {
    const idx = k.indexOf("\0");
    if (idx < 0) return null;
    const id = k.slice(0, idx);
    const alias = k.slice(idx + 1);
    return getSessionState(id, alias);
  }

  function ensureTurn(k: string, startedAt?: number): LiveTurn {
    let t = liveTurns.value[k];
    if (!t) {
      const pane = paneForBufKey(k);
      const baseLen = pane
        ? pane.messages.length
        : selectedKey.value === k
          ? messages.value.length
          : 0;
      t = {
        parts: [],
        status: "working",
        // Hub-stamped turn start (newer hubs broadcast it on turn-started): the SAME
        // value the persisted row will carry, so the optimistic → persisted transition
        // keeps one identity. Browser clock is the fallback for older hubs.
        startedAt: startedAt ?? Date.now(),
        slotAfterIndex: baseLen - 1,
      };
      liveTurns.value[k] = t;
    }
    return t;
  }

  function cloneLiveTurn(t: LiveTurn): LiveTurn {
    return {
      ...t,
      parts: t.parts.map((part) => (
        part.type === "tool"
          ? { ...part, step: { ...part.step } }
          : { ...part }
      )) as TurnPart[],
    };
  }

  function ensurePendingCancelTurn(k: string, pending: PendingCancel): LiveTurn {
    let t = pending.turn;
    if (!t) {
      const pane = paneForBufKey(k);
      const baseLen = pane
        ? pane.messages.length
        : selectedKey.value === k
          ? messages.value.length
          : 0;
      t = {
        parts: [],
        status: "working",
        startedAt: Date.now(),
        slotAfterIndex: baseLen - 1,
      };
      pending.turn = t;
    }
    return t;
  }

  /** True when an authoritative snapshot still describes the turn hidden by Stop.
   *  Once the local turn has Hub slot identity, never discard it: a peer without the
   *  anchor cannot prove same-turn identity from millisecond telemetry alone. Only a
   *  legacy local turn that never received slotAfterId may fall back to startedAt. */
  function sameLiveTurnIdentity(live: LiveTurn, snapshot: LiveTurnSnapshotDto): boolean {
    if (typeof live.slotAfterId === "number") {
      return typeof snapshot.slotAfterId === "number"
        && live.slotAfterId === snapshot.slotAfterId
        && live.startedAt === snapshot.startedAt;
    }
    return live.startedAt === snapshot.startedAt;
  }

  /** True only for a Hub-persisted out row that represents this exact live turn.
   *  Local optimistic/live-flushed rows have no id and must not suppress a later
   *  authoritative finish. An anchored current turn requires the persisted row to
   *  carry the same anchor; startedAt-only fallback is reserved for legacy current
   *  turns that never had slotAfterId. */
  function hasAuthoritativeTurnRow(turn: LiveTurn): boolean {
    return messages.value.some((message) => {
      if (message.direction !== "out" || typeof message.id !== "number") return false;
      if (typeof turn.slotAfterId === "number") {
        return typeof message.slotAfterId === "number"
          && message.slotAfterId === turn.slotAfterId
          && message.startedAt === turn.startedAt;
      }
      return message.startedAt === turn.startedAt;
    });
  }

  function removePendingCancelRow(id: string, alias: string, k: string, pending: PendingCancel): void {
    const cancelledIndex = pending.optimisticRow
      ? messages.value.indexOf(pending.optimisticRow)
      : -1;
    if (cancelledIndex >= 0) {
      messages.value.splice(cancelledIndex, 1);
      touchTranscript();
      cacheWrite.schedule();
    } else if (selectedKey.value !== k) {
      // select() may already have cached the optimistic row before switching away.
      const user = useAuthStore().account?.username;
      if (user) void tailCache.drop(user, id, alias);
    }
  }

  function convergePendingCancelHistory(id: string, alias: string, k: string, pending: PendingCancel): void {
    removePendingCancelRow(id, alias, k, pending);
    if (selectedKey.value === k) void loadHistory().catch(() => {});
  }

  /** Place the live bubble after the Hub insert-order anchor (history/seed/snapshot). */
  function syncLiveSlot(k: string): void {
    const t = liveTurns.value[k];
    if (!t) return;
    if (typeof t.slotAfterId !== "number") return;
    if (selectedKey.value === k) {
      t.slotAfterIndex = slotAfterIndexFromAnchor(messages.value, t.slotAfterId, t.peerTriggerMessageId);
      return;
    }
    // Multi-pane: keep background panes anchored too so selecting them later
    // places the pre-buffered reply correctly.
    const pane = paneForBufKey(k);
    if (pane) {
      t.slotAfterIndex = slotAfterIndexFromAnchor(pane.messages, t.slotAfterId, t.peerTriggerMessageId);
    }
  }

  // Known transport incarnations (SessionDto.transportSession) per session, fed
  // by each instance's authoritative session list (reconcileTailCache). Binds
  // cache entries to the session's identity: a same-alias recreation must not
  // resurrect the deleted predecessor's tail. "" = not yet known (matches any).
  const sessionIncarnations = new Map<string, string>();
  const incarnationOf = (id: string, alias: string): string => sessionIncarnations.get(bufKey(id, alias)) ?? "";

  // Stale-while-revalidate tail cache (#205): select() kicks off an async seed
  // from IndexedDB (pendingSeed below); authoritative rows (loadHistory) are
  // written back debounced so bursty turn-finished convergence doesn't hammer
  // serialization. The writer reads selection/messages at FLUSH time, so a flush
  // always persists what is actually displayed for the session it is keyed to.
  const cacheWrite = createDebouncedFlush(() => {
    const user = useAuthStore().account?.username;
    if (!user || !instanceId.value || !sessionAlias.value) return;
    // An empty window must never wipe the cached transcript (selection
    // switches and empty sessions flush nothing; deletion is explicit).
    if (messages.value.length === 0) return;
    // While a live turn streams for this session the transcript mutates every
    // chunk; the turn-finished convergence schedules another write — persist
    // the settled transcript instead of the hot path.
    if (liveTurns.value[bufKey(instanceId.value, sessionAlias.value)]) return;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const snapshot = messages.value;
    void tailCache.writeTranscript(user, id, alias, snapshot, incarnationOf(id, alias)).then((r) => {
      // Caps evicted rows on this write — refresh the banner totals.
      if (r.dropped > 0 && id === instanceId.value && alias === sessionAlias.value) {
        void tailCache.readTranscript(user, id, alias, incarnationOf(id, alias), 1).then((t) => {
          if (t && id === instanceId.value && alias === sessionAlias.value) setHistoryCapped(t.total, t.droppedTotal);
        });
      }
    });
  }, 500);
  // Best-effort: an IDB write started during unload may not commit (unlike the
  // old synchronous localStorage flush); loadHistory converges on the next visit.
  if (typeof window !== "undefined") window.addEventListener("pagehide", () => cacheWrite.flush());

  // True while `messages` holds ONLY rows seeded from the tail cache — i.e. no
  // optimistic/live rows a wholesale history replace could clobber. loadHistory's
  // pending-prompt guard treats such a transcript as empty (the #199 semantics:
  // fetching over it clobbers nothing), cleared by the first authoritative replace
  // or any local push.
  let seededFromCache = false;
  // True while ANY wildcard-seeded rows remain in the transcript (a live-turn
  // flush appends but does not remove them; only an authoritative replace or a
  // selection reset does). Unlike seededFromCache this survives flushTurn — it
  // marks the transcript as a possible predecessor tail for the recreation
  // guard in reconcileTailCache.
  let seedRowsPresent = false;
  // The in-flight cache seed for the current selection (null when none was kicked
  // off) — loadHistory awaits it so its guards observe the seeded transcript
  // before deciding to fetch/skeleton.
  let pendingSeed: Promise<void> | null = null;

  /** Purge one session's cached tail. Routed through the chat store (not called on
   *  the cache module directly) so a purge also cancels a pending debounced
   *  write-back targeting that session — otherwise a write scheduled just before an
   *  archive/remove would fire after the drop and resurrect the entry as a ghost. */
  function purgeTailCache(id: string, alias: string): void {
    if (instanceId.value === id && sessionAlias.value === alias) cacheWrite.cancel();
    sessionIncarnations.delete(bufKey(id, alias));
    const user = useAuthStore().account?.username;
    if (user) void tailCache.drop(user, id, alias);
  }

  /** Reconcile an instance's cached tails against its authoritative alive
   *  sessions (alias + incarnation), keeping the incarnation registry in sync
   *  (see purgeTailCache for why this lives on the chat store). */
  function reconcileTailCache(id: string, alive: tailCache.AliveSession[]): void {
    const aliveByAlias = new Map(alive.map((s) => [s.alias, s.incarnation ?? ""]));
    if (instanceId.value === id && sessionAlias.value !== null) {
      const incoming = aliveByAlias.get(sessionAlias.value);
      if (incoming === undefined) {
        cacheWrite.cancel();
      } else {
        // Same-alias recreation observed WHILE selected: the pane still shows the
        // predecessor's transcript, so a pending debounced write-back would
        // re-poison the cache under the NEW incarnation. Cancel it and refetch.
        // A still-unknown prev ("") counts as suspect while wildcard-seeded rows
        // remain in the transcript — the seed may be the predecessor's tail.
        const prev = incarnationOf(id, sessionAlias.value);
        const recreated = prev !== "" && incoming !== "" && prev !== incoming;
        if (recreated || (prev === "" && incoming !== "" && seedRowsPresent)) {
          cacheWrite.cancel();
          if (recreated) void loadHistory().catch(() => {});
        }
      }
    }
    // Refresh the registry, pruning this instance's dead aliases so a stale
    // incarnation cannot outlive its session.
    const prefix = bufKey(id, "");
    for (const key of sessionIncarnations.keys()) {
      if (key.startsWith(prefix) && !aliveByAlias.has(key.slice(prefix.length))) sessionIncarnations.delete(key);
    }
    for (const s of alive) {
      if (s.incarnation) sessionIncarnations.set(bufKey(id, s.alias), s.incarnation);
    }
    const user = useAuthStore().account?.username;
    if (user) void tailCache.reconcile(user, id, alive);
  }

  /** Finalize a live turn: clear it (so `busy`/HUD release) and, if it streamed any
   *  content into the selected session, flush it into a persisted-shaped message.
   *  Used by both turn-finished and the optimistic local cancel. Idempotent — a
   *  second call for an already-cleared turn is a no-op. */
  function flushTurn(instId: string, alias: string, status: TurnStatus, errorMessage?: string): ChatMessage | undefined {
    const k = bufKey(instId, alias);
    const t = liveTurns.value[k];
    delete liveTurns.value[k];
    const selected = instId === instanceId.value && alias === sessionAlias.value;
    if (status === "error" && selected) error.value = errorMessage ?? "turn-failed";
    if (!t) return undefined;
    const text = textOf(t.parts);
    const toolSteps = toolStepsOf(t.parts);
    const reasoning = reasoningOf(t.parts);
    const hasContent = text.length > 0 || toolSteps.length > 0 || reasoning.length > 0;
    if (hasContent && selected) {
      const hasStructured = toolSteps.length > 0 || reasoning.length > 0;
      const trigger = t.peerTriggerMessageId
        ? { peerTriggerMessageId: t.peerTriggerMessageId }
        : undefined;
      const structured = hasStructured || trigger
        ? markRaw({
          ...(hasStructured ? { toolSteps, ...(reasoning ? { reasoning } : {}), parts: t.parts } : {}),
          ...trigger,
        })
        : undefined;
      const insertAt = Math.min(Math.max((t.slotAfterIndex ?? messages.value.length - 1) + 1, 0), messages.value.length);
      const row: ChatMessage = {
        instanceId: instId,
        sessionAlias: alias,
        direction: "out",
        text,
        createdAt: new Date().toISOString(),
        startedAt: t.startedAt,
        ...(typeof t.slotAfterId === "number" ? { slotAfterId: t.slotAfterId } : {}),
        failed: status === "error",
        status,
        ...(structured ? { structured } : {}),
      };
      messages.value.splice(insertAt, 0, row);
      touchTranscript();
      seededFromCache = false;
      cacheWrite.schedule();
      // Read it back from the reactive array so rollback holds the same proxy identity
      // that future messages.value.indexOf() sees.
      return messages.value[insertAt];
    }
    return undefined;
  }

  function select(id: string, alias: string): void {
    // Persist the outgoing session's tail before the transcript resets, so a quick
    // back-and-forth switch still finds the freshest rows in the cache.
    cacheWrite.flush();
    instanceId.value = id;
    sessionAlias.value = alias;
    persistSelection(id, alias);
    recordTabFocus(id, alias);
    // Multi-pane: panes are independent records, but `select()` keeps exact
    // legacy single-pane semantics — the newly selected transcript always
    // resets (split columns never call select(); they use the explicit-key
    // APIs, so background panes are unaffected by this reset).
    const pane = getSessionState(id, alias);
    pane.messages = [];
    pane.hasMoreOlder = false;
    pane.historyCapped = null;
    pane.loadingOlder = false;
    pane.loadingHistory = false;
    messages.value = pane.messages;
    touchTranscript();
    historyRequestSequence += 1;
    // Legacy: selecting clears the error banner. Per-pane keeps other panes' errors.
    pane.error = "";
    error.value = "";
    hasMoreOlder.value = false;
    loadingOlder.value = false;
    loadingHistory.value = false;
    historyCapped.value = null;
    // Stale-while-revalidate: seed the transcript from the cached tail so the first
    // screen renders near-instantly (an IndexedDB read is ms-scale; loadHistory
    // awaits pendingSeed before its guards/fetch so a hit still suppresses the
    // skeleton). loadHistory() replaces the seed wholesale when the authoritative
    // page arrives; stable p${id} row keys make that replace flicker-free.
    const user = useAuthStore().account?.username;
    seededFromCache = false;
    seedRowsPresent = false;
    pendingSeed = user ? seedFromCache(user, id, alias) : null;
    // Viewing a session clears its unread signal.
    const k = bufKey(id, alias);
    if (unread.value.has(k)) {
      const next = new Set(unread.value);
      next.delete(k);
      unread.value = next;
    }
    syncLiveSlot(k);
  }

  /** Apply the cached tail for a freshly selected session, unless the selection
   *  changed or the transcript gained rows (live turn / authoritative history)
   *  while the read was in flight — those must never be clobbered by a seed. */
  async function seedFromCache(user: string, id: string, alias: string): Promise<void> {
    const revision = transcriptRevision;
    // Seed the newest working set from the client transcript (the hub only
    // holds this boot's rows — without the cache a refresh would blank history).
    const page = await tailCache.readTranscript(user, id, alias, incarnationOf(id, alias), TRANSCRIPT_SHOW);
    if (!page || page.rows.length === 0) return;
    if (id !== instanceId.value || alias !== sessionAlias.value) return;
    if (messages.value.length > 0 || revision !== transcriptRevision) return;
    messages.value = placeTurnsInSlots(page.rows.map(rawStructured));
    touchTranscript();
    seededFromCache = true;
    seedRowsPresent = true;
    hasMoreOlder.value = page.hasMore;
    setHistoryCapped(page.total, page.droppedTotal);
    if (instanceId.value && sessionAlias.value) syncLiveSlot(bufKey(instanceId.value, sessionAlias.value));
  }

  /** Drop the active selection back to the empty "no session" state — used when the
   *  selected session is deleted out from under the view. */
  function clearSelection(): void {
    cacheWrite.flush();
    seededFromCache = false;
    seedRowsPresent = false;
    pendingSeed = null;
    instanceId.value = null;
    sessionAlias.value = null;
    recordTabFocus(null, null);
    clearPersistedSelection();
    messages.value = [];
    touchTranscript();
    historyRequestSequence += 1;
    error.value = "";
    hasMoreOlder.value = false;
    loadingOlder.value = false;
    loadingHistory.value = false;
    historyCapped.value = null;
  }

  async function loadHistory(): Promise<void> {
    if (!instanceId.value || !sessionAlias.value) return;
    // Let a cache seed kicked off by select() land first (ms-scale IndexedDB read):
    // the guards below must observe the seeded transcript, and a hit keeps the
    // skeleton suppressed during the fetch. No seed → stay synchronous. A select()
    // during the await replaces pendingSeed — loop until the awaited seed is the
    // current one, then clear it (consumed).
    for (let seed = pendingSeed; seed; seed = pendingSeed) {
      await seed;
      if (pendingSeed === seed) { pendingSeed = null; break; }
    }
    if (!instanceId.value || !sessionAlias.value) return;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const historyKey = bufKey(id, alias);
    // While a prompt RPC is pending, history is not yet authoritative for that prompt:
    // the hub persists the "in" row on enqueue, but its queueItemId is only stamped
    // once the RPC response arrives (markQueued). Rows fetched inside that window lack
    // the correlation id, so a later drain event can't match them and would push a
    // duplicate bubble. Always schedule a convergence reload for after the RPC settles
    // (send()'s finally) to pull the authoritative rows back. Beyond that, defer only
    // background convergence reloads: a non-empty transcript may hold an optimistic
    // prompt row whose queueItemId correlation the pending RPC hasn't established yet,
    // and replacing it would break the drain-event dedupe. A freshly selected pane is
    // empty or holds only cache-seeded persisted rows (select() cleared it, then may
    // have seeded the tail cache — spec #205), so fetching history there clobbers
    // nothing — skipping it would leave the stale tail + live turn (without the just
    // sent prompt) visible until the RPC settles.
    if ((pendingPromptRequests.get(historyKey) ?? 0) > 0) {
      deferredHistoryLoads.add(historyKey);
      if (messages.value.length > 0 && !seededFromCache) return;
    }
    const requestSequence = ++historyRequestSequence;
    const revision = transcriptRevision;
    loadingHistory.value = true;
    try {
      const [{ messages: rows, hasMore }, pending] = await Promise.all([
        api.get<{ messages: MessageRecordDto[]; hasMore?: boolean }>(
          historyPath(id, alias),
        ),
        // Durable pending queue: the connector's in-memory queue is ephemeral,
        // so a refresh would otherwise lose every not-yet-drained strip chip.
        // Transcript pages exclude pending rows; this is the strip's own source.
        api.get<{ items: QueueItemDto[] }>(
          `/api/instances/${id}/sessions/${alias}/messages?view=pending`,
        ).catch(() => ({ items: [] as QueueItemDto[] })),
      ]);
      if (id !== instanceId.value || alias !== sessionAlias.value) return;
      if (requestSequence !== historyRequestSequence) return;
      // A live event may mutate the selected transcript while this request is in
      // flight (most notably turn-started when switching to a working session).
      // The response can no longer replace local state safely, but abandoning it
      // would leave the pane with only the live turn. Retry against the same
      // selection so persisted history and the current turn converge.
      if (revision !== transcriptRevision) return loadHistory();
      // Union the hub page (this boot's rows) with the client transcript: hub
      // ids are boot-epoch based, so no cross-boot id collision; the working
      // set is the newest TRANSCRIPT_SHOW of the union.
      const cacheUser = useAuthStore().account?.username;
      const cached = cacheUser
        ? await tailCache.readTranscript(cacheUser, id, alias, incarnationOf(id, alias), TRANSCRIPT_SHOW + 1)
        : null;
      const union = unionRows(cached?.rows ?? [], rows);
      const shown = union.slice(-TRANSCRIPT_SHOW);
      const withBoundaries = keepLiveSwitchBoundaries(shown, messages.value);
      messages.value = placeTurnsInSlots(keepRicherStructured(withBoundaries, messages.value).map(rawStructured));
      // Server-authoritative pending snapshot wins over the send()-time fallback
      // chip (local clock/preview); a live queue-updated later replaces again.
      queues.value[historyKey] = pending.items;
      touchTranscript();
      seededFromCache = false;
      seedRowsPresent = false;
      hasMoreOlder.value = (hasMore ?? false) || (cached?.hasMore ?? false) || union.length > shown.length;
      if (cached) setHistoryCapped(cached.total, cached.droppedTotal);
      // Authoritative rows landed — refresh this session's client transcript (debounced).
      cacheWrite.schedule();
      syncLiveSlot(historyKey);
    } finally {
      // Only the newest request owns the flag — a stale response must not dismiss
      // the skeleton a newer selection just raised.
      if (requestSequence === historyRequestSequence) loadingHistory.value = false;
    }
  }

  /** Fetch the page of history immediately older than the oldest row we hold and PREPEND
   *  it (cursor = oldest persisted id). The caller (MessageList) preserves scroll position
   *  across the prepend. No-op while another page is in flight or when none remain.
   *  Pages the union of the hub (this boot) and the client transcript, so scrolling
   *  past the boot boundary keeps working after a hub restart. */
  async function loadOlder(): Promise<void> {
    if (!instanceId.value || !sessionAlias.value || loadingOlder.value || !hasMoreOlder.value) return;
    const oldestId = messages.value.find((m) => typeof m.id === "number")?.id;
    if (oldestId === undefined) return;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    loadingOlder.value = true;
    try {
      const cacheUser = useAuthStore().account?.username;
      const [hubPage, cachedOlder] = await Promise.all([
        api.get<{ messages: MessageRecordDto[]; hasMore?: boolean }>(
          historyPath(id, alias, oldestId),
        ),
        cacheUser
          ? tailCache.readOlder(cacheUser, id, alias, oldestId, TRANSCRIPT_PAGE, incarnationOf(id, alias))
          : null,
      ]);
      // The session may have changed while awaiting; only apply if still selected.
      if (id !== instanceId.value || alias !== sessionAlias.value) return;
      const have = new Set(messages.value.map((m) => m.id));
      const merged = unionRows(cachedOlder?.rows ?? [], hubPage.messages).filter((m) => !have.has(m.id));
      if (merged.length > 0) {
        messages.value = placeTurnsInSlots([...merged.map(rawStructured), ...messages.value]);
        touchTranscript();
        const live = liveTurns.value[bufKey(id, alias)];
        if (live) live.slotAfterIndex = (live.slotAfterIndex ?? 0) + merged.length;
        syncLiveSlot(bufKey(id, alias));
      }
      hasMoreOlder.value = (hubPage.hasMore ?? false) || (cachedOlder?.hasMore ?? false);
      if (cachedOlder) setHistoryCapped(cachedOlder.total, cachedOlder.droppedTotal);
    } catch {
      // Best-effort: leave hasMoreOlder set so a later scroll retries.
    } finally {
      loadingOlder.value = false;
    }
  }

  /** Rebuild live turns from the hub's in-flight snapshot (after a refresh/reconnect).
   *  Seeds by absolute (instance, session) key so sidebar "working" dots light up and
   *  the open conversation's HUD/streaming bubble reappear; subsequent ws events
   *  (turn-output / tool-event / turn-finished) continue and finalize each turn. */
  function seedActiveTurns(turns: LiveTurnSnapshotDto[]): void {
    for (const t of turns) {
      if (t.conversation) continue;
      const k = bufKey(t.instanceId, t.sessionAlias);
      // Don't overwrite a live turn already tracked from the ws stream (it's fresher),
      // and don't resurrect one that finished or is hidden by an optimistic cancel.
      if (liveTurns.value[k] || finishedTurns.has(k) || pendingCancels.has(k)) continue;
      liveTurns.value[k] = {
        parts: t.parts as TurnPart[],
        status: t.status,
        startedAt: t.startedAt,
        ...(typeof t.slotAfterId === "number" ? { slotAfterId: t.slotAfterId } : {}),
        ...(t.peerTriggerMessageId ? { peerTriggerMessageId: t.peerTriggerMessageId } : {}),
        slotAfterIndex: selectedKey.value === k && typeof t.slotAfterId === "number"
          ? slotAfterIndexFromAnchor(messages.value, t.slotAfterId, t.peerTriggerMessageId)
          : selectedKey.value === k ? messages.value.length - 1 : -1,
      };
    }
  }

  /** Replace one instance's live state from the ordered subscription snapshot.
   *  Unlike the best-effort HTTP seed above, this is authoritative: frames sent
   *  before it are represented by the snapshot, and later deltas arrive after it
   *  on the same WebSocket. Clearing absent turns is what releases stale spinners
   *  when a turn completed while the browser was disconnected. */
  function applyStateSnapshot(
    instId: string,
    turns: LiveTurnSnapshotDto[],
    usageSnapshot: SessionUsageSnapshotDto[],
    commandsSnapshot: SessionCommandsSnapshotDto[],
  ): void {
    const prefix = `${instId}\0`;

    // A snapshot is a newer ordering boundary than any finish guard retained from
    // the old socket. Local optimistic cancels are different: an active row may just
    // mean the server is still draining the cancel RPC, so keep it hidden and refresh
    // the private rollback copy instead of resurrecting busy.
    for (const k of [...finishedTurns]) if (k.startsWith(prefix)) finishedTurns.delete(k);

    const activeSnapshotKeys = new Set<string>();
    const nextTurns = { ...liveTurns.value };
    for (const k of Object.keys(nextTurns)) if (k.startsWith(prefix)) delete nextTurns[k];
    for (const turn of turns) {
      if (turn.conversation) continue;
      const k = bufKey(instId, turn.sessionAlias);
      activeSnapshotKeys.add(k);
      const pending = pendingCancels.get(k);
      const samePendingTurn = !!pending?.turn && sameLiveTurnIdentity(pending.turn, turn);

      // A different authoritative turn supersedes the optimistic Stop. Its transcript
      // position belongs to ITS slotAfterId, never to the old hidden turn's view-local
      // slot. Drop the speculative cancelled row and converge history for the old turn.
      if (pending && !samePendingTurn) {
        pendingCancels.delete(k);
        finishedTurns.delete(k);
        convergePendingCancelHistory(instId, turn.sessionAlias, k, pending);
      }

      const matchingPending = samePendingTurn ? pending : undefined;
      const snapshotTurn: LiveTurn = {
        parts: turn.parts as TurnPart[],
        status: turn.status,
        startedAt: turn.startedAt,
        ...(typeof turn.slotAfterId === "number" ? { slotAfterId: turn.slotAfterId } : {}),
        ...(turn.peerTriggerMessageId ? { peerTriggerMessageId: turn.peerTriggerMessageId } : {}),
        slotAfterIndex: selectedKey.value === k && typeof turn.slotAfterId === "number"
          ? slotAfterIndexFromAnchor(messages.value, turn.slotAfterId, turn.peerTriggerMessageId)
          : matchingPending?.turn?.slotAfterIndex
            ?? (selectedKey.value === k ? messages.value.length - 1 : -1),
      };

      if (matchingPending) {
        matchingPending.turn = snapshotTurn;
        if (matchingPending.ambiguousBoundary) matchingPending.activeSnapshotAfterAmbiguousBoundary = true;
        if (matchingPending.rpcFailedAmbiguous) {
          // The cancel transport failed, and reconnect now proves the same turn is
          // still active. Roll back the speculative Stop to this authoritative state.
          pendingCancels.delete(k);
          finishedTurns.delete(k);
          removePendingCancelRow(instId, turn.sessionAlias, k, matchingPending);
          nextTurns[k] = snapshotTurn;
        } else {
          continue;
        }
      } else {
        nextTurns[k] = snapshotTurn;
      }
    }
    // An ordered snapshot that omits a locally-cancelled turn is authoritative proof
    // that it is no longer active. The optimistic status is no longer needed: history
    // now owns the terminal truth (done/cancelled/error), so converge instead of
    // leaving a speculative cancelled row behind.
    for (const [k, pending] of [...pendingCancels]) {
      if (k.startsWith(prefix) && !activeSnapshotKeys.has(k)) {
        pendingCancels.delete(k);
        finishedTurns.add(k);
        convergePendingCancelHistory(instId, k.slice(prefix.length), k, pending);
      }
    }
    liveTurns.value = nextTurns;

    const nextUsage = { ...usage.value };
    for (const k of Object.keys(nextUsage)) if (k.startsWith(prefix)) delete nextUsage[k];
    usage.value = nextUsage;
    seedUsage(usageSnapshot);

    const nextCommands = { ...agentCommands.value };
    for (const k of Object.keys(nextCommands)) if (k.startsWith(prefix)) delete nextCommands[k];
    agentCommands.value = nextCommands;
    seedCommands(commandsSnapshot);
  }

  /** Seed the per-session context-usage meter from the hub's snapshot (after a
   *  refresh/reconnect), so the usage bar reappears without waiting for the next turn. */
  function seedUsage(snapshots: SessionUsageSnapshotDto[]): void {
    for (const u of snapshots) {
      usage.value[bufKey(u.instanceId, u.sessionAlias)] = { used: u.used, size: u.size, ...(u.cost ? { cost: u.cost } : {}), ...(u.breakdown ? { breakdown: u.breakdown } : {}) };
    }
  }

  /** Seed the per-session agent command list from the hub's snapshot (after a
   *  refresh/reconnect), so the composer's "/" hints reappear without waiting for the
   *  agent to re-advertise (which it typically only does at session start). */
  function seedCommands(snapshots: SessionCommandsSnapshotDto[]): void {
    for (const s of snapshots) {
      agentCommands.value[bufKey(s.instanceId, s.sessionAlias)] = s.commands;
    }
  }

  async function loadActiveTurns(): Promise<void> {
    const { turns, usage: usageSnapshot, commands: commandsSnapshot, conversationCommands } = await api.get<{ turns: LiveTurnSnapshotDto[]; usage?: SessionUsageSnapshotDto[]; commands?: SessionCommandsSnapshotDto[]; conversationCommands?: ConversationCommandsSnapshotDto[] }>("/api/active-turns");
    seedActiveTurns(turns);
    if (usageSnapshot) seedUsage(usageSnapshot);
    if (commandsSnapshot) seedCommands(commandsSnapshot);
    if (conversationCommands) {
      const commands = useConversationCommandsStore();
      const byInstance = new Map<string, ConversationCommandsSnapshotDto[]>();
      for (const row of conversationCommands) {
        const list = byInstance.get(row.instanceId) ?? [];
        list.push(row);
        byInstance.set(row.instanceId, list);
      }
      for (const [instanceId, rows] of byInstance) commands.replaceInstance(instanceId, rows);
    }
  }

  function applyEvent(event: WebServerEvent): void {
    if (event.kind === "instance-status" && !event.online) {
      const prefix = `${event.instanceId}\0`;
      for (const k of Object.keys(liveTurns.value)) if (k.startsWith(prefix)) delete liveTurns.value[k];
      // Offline clears visible live state, but it does NOT prove the daemon turn ended:
      // channel-relay may recover the same running turn on reconnect. Freeze pending
      // Stop state so a transport-level cancel failure cannot resurrect stale live
      // immediately, while retaining enough identity to reconcile the next snapshot.
      for (const [k, pending] of pendingCancels) {
        if (k.startsWith(prefix)) {
          pending.ambiguousBoundary = true;
          finishedTurns.add(k);
        }
      }
      const next = new Set([...unread.value].filter((k) => !k.startsWith(prefix)));
      if (next.size !== unread.value.size) unread.value = next;
      return;
    }
    if (event.kind === "state-snapshot") {
      applyStateSnapshot(event.instanceId, event.turns, event.usage, event.commands);
      return;
    }
    if (event.kind === "turn-completion") {
      if ("conversation" in event && event.conversation) return;
      const alias = event.sessionAlias;
      const selected = event.instanceId === instanceId.value && alias === sessionAlias.value;
      const isActiveInAnyTab = isSessionActiveInAnyTab(event.instanceId, alias, selected);
      if (!isActiveInAnyTab && claimNotificationSlot(event.notificationId)) {
        const instancesStore = useInstancesStore();
        const instName = instancesStore.byId(event.instanceId)?.name ?? event.instanceId;
        void showLocalTurnNotification({
          instanceId: event.instanceId,
          instanceName: instName,
          sessionAlias: alias,
          ok: event.ok !== false,
          text: event.text,
          errorMessage: event.errorMessage,
        });
      }
      return;
    }
    if (event.kind !== "control-event") return;
    const e = event.event;
    if ("conversation" in e && e.conversation) return;
    if (e.type === "turn-started") {
      const k = bufKey(event.instanceId, e.sessionAlias);
      // A fresh ordered start supersedes any pending Stop for the previous turn. Do
      // not merely drop the guard: its optimistic "cancelled" row may be wrong if the
      // old finish was missed or the cancel RPC later fails. Remove that speculative
      // row and converge persisted history before exposing the replacement turn.
      const pending = pendingCancels.get(k);
      if (pending) {
        pendingCancels.delete(k);
        if (event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value) {
          convergePendingCancelHistory(event.instanceId, e.sessionAlias, k, pending);
        } else if (sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)]) {
          removePendingCancelRowFor(event.instanceId, e.sessionAlias, k, pending);
          void loadHistoryFor(event.instanceId, e.sessionAlias).catch(() => {});
        } else {
          convergePendingCancelHistory(event.instanceId, e.sessionAlias, k, pending);
        }
      }
      finishedTurns.delete(k);
      const live = ensureTurn(k, e.startedAt);
      // slotAfterId is durable turn identity, not view-local presentation state.
      // A background turn must retain it so selecting that session later can place
      // the pre-buffered live reply back after its triggering persisted prompt.
      if (typeof e.slotAfterId === "number") live.slotAfterId = e.slotAfterId;
      if (e.peerOrigin?.requestMessageId) live.peerTriggerMessageId = e.peerOrigin.requestMessageId;
      // Scheduled turns have no optimistic bubble; drained queue turns use queueItemId
      // to move their existing bubble. Other clients can add the carried prompt here.
      const selected = event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value;
      if (e.queueItemId && selected) {
        const queuedIndex = messages.value.findIndex((message) => message.queueItemId === e.queueItemId);
        if (queuedIndex >= 0) {
          const [queued] = messages.value.splice(queuedIndex, 1);
          messages.value.push(queued!);
          touchTranscript();
        } else if (e.prompt) {
          messages.value.push({
            instanceId: event.instanceId,
            sessionAlias: e.sessionAlias,
            direction: "in",
            text: e.prompt,
            createdAt: new Date().toISOString(),
            queueItemId: e.queueItemId,
          });
          touchTranscript();
          seededFromCache = false;
        }
      } else if (e.prompt && selected) {
        messages.value.push({
          instanceId: event.instanceId,
          sessionAlias: e.sessionAlias,
          direction: "in",
          text: e.prompt,
          createdAt: new Date().toISOString(),
          ...(e.scheduled ? { scheduled: e.scheduled } : {}),
        });
        touchTranscript();
        seededFromCache = false;
      }
      // Anchor the live slot after whatever is now last (triggering received card,
      // the prompt just appended, or the drained queued bubble). Later mid-turn
      // rows append below this slot. Insert order — never infer from startedAt.
      if (selected) {
        live.slotAfterIndex = messages.value.length - 1;
      } else {
        // Split columns read the same backing record via getSessionState, so a
        // background pane needs the same queue/prompt/slot update — otherwise the
        // sub-column stays empty until it is selected. Unloaded sessions (no pane
        // record yet) keep the old behavior: track the live turn only.
        const pane = sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)];
        if (pane) {
          if (e.queueItemId) {
            const queuedIndex = pane.messages.findIndex((message) => message.queueItemId === e.queueItemId);
            if (queuedIndex >= 0) {
              const [queued] = pane.messages.splice(queuedIndex, 1);
              pane.messages.push(queued!);
              touchTranscript();
            } else if (e.prompt) {
              pane.messages.push({
                instanceId: event.instanceId,
                sessionAlias: e.sessionAlias,
                direction: "in",
                text: e.prompt,
                createdAt: new Date().toISOString(),
                queueItemId: e.queueItemId,
              });
              touchTranscript();
            }
          } else if (e.prompt) {
            pane.messages.push({
              instanceId: event.instanceId,
              sessionAlias: e.sessionAlias,
              direction: "in",
              text: e.prompt,
              createdAt: new Date().toISOString(),
              ...(e.scheduled ? { scheduled: e.scheduled } : {}),
            });
            touchTranscript();
          }
          live.slotAfterIndex = pane.messages.length - 1;
        }
      }
    } else if (e.type === "turn-output") {
      const k = bufKey(event.instanceId, e.sessionAlias);
      const pending = pendingCancels.get(k);
      if (pending) {
        const t = ensurePendingCancelTurn(k, pending);
        appendText(t.parts, e.chunk);
        t.status = "streaming";
      } else if (!finishedTurns.has(k)) {
        const t = ensureTurn(k);
        appendText(t.parts, e.chunk);
        t.status = "streaming";
      }
    } else if (e.type === "tool-event") {
      const k = bufKey(event.instanceId, e.sessionAlias);
      const pending = pendingCancels.get(k);
      if (pending) {
        upsertTool(ensurePendingCancelTurn(k, pending).parts, e.step);
      } else if (!finishedTurns.has(k)) {
        const t = ensureTurn(k);
        upsertTool(t.parts, e.step);
      }
    } else if (e.type === "turn-thought") {
      const k = bufKey(event.instanceId, e.sessionAlias);
      const pending = pendingCancels.get(k);
      if (pending) {
        appendReasoning(ensurePendingCancelTurn(k, pending).parts, e.chunk);
      } else if (!finishedTurns.has(k)) {
        appendReasoning(ensureTurn(k).parts, e.chunk);
      }
    } else if (e.type === "plan") {
      // Lifetime decoupled from the live turn: persists past turn-finished, replaced only
      // by a newer plan for this session. Keyed per session.
      plans.value[bufKey(event.instanceId, e.sessionAlias)] = e.entries;
    } else if (e.type === "turn-usage") {
      // Latest context-usage for the session (REPLACE). Like plans, persists across turns.
      usage.value[bufKey(event.instanceId, e.sessionAlias)] = { used: e.used, size: e.size, ...(e.cost ? { cost: e.cost } : {}), ...(e.breakdown ? { breakdown: e.breakdown } : {}) };
    } else if (e.type === "agent-commands") {
      // Latest agent slash-command list for the session (REPLACE). Drives composer "/" hints.
      agentCommands.value[bufKey(event.instanceId, e.sessionAlias)] = e.commands;
    } else if (e.type === "queue-updated") {
      // Server-authoritative snapshot of the session's pending prompt queue (REPLACE).
      queues.value[bufKey(event.instanceId, e.sessionAlias)] = e.items;
    } else if (e.type === "agent-message") {
      const selected = event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value;
      const applyAgentMessage = (target: ChatMessage[], onInsert: (index: number) => void): void => {
        const existing = target.find(
          (m) =>
            m.structured?.agentMessage &&
            m.structured.agentMessage.direction === e.message.direction &&
            m.structured.agentMessage.messageId === e.message.messageId,
        );
        if (existing) {
          existing.structured = markRaw({
            ...existing.structured,
            agentMessage: e.message,
          });
        } else {
          const direction = e.message.direction === "sent" ? "out" : "in";
          const row: ChatMessage = {
            instanceId: event.instanceId,
            sessionAlias: e.sessionAlias,
            direction,
            text: e.message.content,
            createdAt: new Date(e.message.createdAt).toISOString(),
            structured: markRaw({ agentMessage: e.message }),
          };
          const live = liveTurns.value[bufKey(event.instanceId, e.sessionAlias)];
          if (direction === "in" && live?.peerTriggerMessageId === e.message.messageId) {
            const at = Math.min(
              Math.max((live.slotAfterIndex ?? target.length - 1) + 1, 0),
              target.length,
            );
            target.splice(at, 0, row);
            onInsert(at);
          } else {
            target.push(row);
          }
        }
        touchTranscript();
      };
      if (selected) {
        const liveKey = bufKey(event.instanceId, e.sessionAlias);
        applyAgentMessage(messages.value, (at) => {
          const live = liveTurns.value[liveKey];
          if (live) live.slotAfterIndex = at;
        });
      } else {
        const pane = sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)];
        if (pane) {
          const liveKey = bufKey(event.instanceId, e.sessionAlias);
          applyAgentMessage(pane.messages, (at) => {
            const live = liveTurns.value[liveKey];
            if (live) live.slotAfterIndex = at;
          });
        }
        const k = bufKey(event.instanceId, e.sessionAlias);
        const next = new Set(unread.value);
        next.add(k);
        unread.value = next;
      }
    } else if (e.type === "agent-message-completion") {
      // v0.3 completion-status PATCH: flip the terminal status on the existing
      // sender card. Never append or synthesize a row from this event. Split
      // columns share the same backing record, so patch a loaded background pane
      // too; unloaded sessions keep the old behavior (no row to patch yet).
      const selected = event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value;
      const patchCompletion = (target: ChatMessage[]): void => {
        const existing = target.find(
          (m) =>
            m.structured?.agentMessage &&
            m.structured.agentMessage.messageId === e.messageId,
        );
        if (existing && existing.structured?.agentMessage) {
          existing.structured = markRaw({
            ...existing.structured,
            agentMessage: {
              ...existing.structured.agentMessage,
              completionStatus: e.completionStatus,
            },
          });
          touchTranscript();
        }
      };
      if (selected) {
        patchCompletion(messages.value);
      } else {
        const pane = sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)];
        if (pane) patchCompletion(pane.messages);
      }
    } else if (e.type === "session-history") {
      // hub. If we're viewing it, reload history so the backlog appears (otherwise it's
      // already persisted and the next loadHistory on select will show it).
      if (event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value) {
        void loadHistory().catch(() => {});
      } else if (sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)]) {
        void loadHistoryFor(event.instanceId, e.sessionAlias).catch(() => {});
      }
    } else if (e.type === "session-agent-switch") {
      const selected = event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value;
      const target = selected
        ? messages.value
        : sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)]?.messages;
      if (!target) return;
      const existing = target.findIndex((message) => message.agentSwitch?.switchId === e.agentSwitch.switchId);
      if (existing >= 0) target[existing] = { ...target[existing], agentSwitch: e.agentSwitch };
      else target.push({
        instanceId: event.instanceId,
        sessionAlias: e.sessionAlias,
        direction: "out",
        // The durable text is a safe label, but the divider is the only renderer.
        // Keep handoff content out of the optimistic row entirely.
        text: "",
        createdAt: new Date().toISOString(),
        agentSwitch: e.agentSwitch,
      });
      touchTranscript();
    } else if (e.type === "turn-finished") {
      const status: TurnStatus = e.cancelled ? "cancelled" : e.ok ? "done" : "error";
      const selected = event.instanceId === instanceId.value && e.sessionAlias === sessionAlias.value;
      const k = bufKey(event.instanceId, e.sessionAlias);
      // The server finish is authoritative terminal truth. If Stop already flushed a
      // speculative cancelled row, remove exactly that row and restore the private
      // buffered turn (including late hidden deltas) before flushing the real status.
      // This converges immediately even if the follow-up history request fails.
      const pending = pendingCancels.get(k);
      let terminalAlreadyInHistory = false;
      // Split columns share the same backing record: route the Stop-guard and the
      // live flush through the per-pane helpers when the finish lands on a loaded
      // background pane, so the sub-column shows the reply instead of dropping it.
      // Exactly one of flushTurn / flushTurnFor and loadHistory / loadHistoryFor
      // runs per finish — never both — so the selected proxy and the pane record
      // cannot double-append the same terminal row.
      const bgPane = !selected
        ? sessionsByKey.value[sessionKeyFor(event.instanceId, e.sessionAlias)]
        : undefined;
      if (pending) {
        pendingCancels.delete(k);
        if (selected) {
          removePendingCancelRow(event.instanceId, e.sessionAlias, k, pending);
          terminalAlreadyInHistory = pending.turn !== undefined
            && hasAuthoritativeTurnRow(pending.turn);
        } else if (bgPane) {
          removePendingCancelRowFor(event.instanceId, e.sessionAlias, k, pending);
          terminalAlreadyInHistory = pending.turn !== undefined
            && hasAuthoritativeTurnRowInPane(event.instanceId, e.sessionAlias, pending.turn);
        } else {
          removePendingCancelRow(event.instanceId, e.sessionAlias, k, pending);
        }
        if (!terminalAlreadyInHistory && !liveTurns.value[k] && pending.turn) {
          liveTurns.value[k] = pending.turn;
        }
      }
      // Mark finished so a late active-turns HTTP seed cannot resurrect the turn after
      // this ordered event. If cancelled:false already converged authoritative history,
      // do not synthesize the same terminal row a second time.
      finishedTurns.add(k);
      if (!terminalAlreadyInHistory) {
        if (selected) flushTurn(event.instanceId, e.sessionAlias, status, e.errorMessage);
        else if (bgPane) flushTurnFor(event.instanceId, e.sessionAlias, status, e.errorMessage);
        else flushTurn(event.instanceId, e.sessionAlias, status, e.errorMessage);
      } else if (status === "error") {
        if (selected) {
          // flushTurn normally owns the selected-session error banner; when the
          // authoritative row is already present and local flush is intentionally
          // skipped for dedupe, preserve that user-visible terminal error.
          error.value = e.errorMessage ?? "turn-failed";
        } else if (bgPane) {
          bgPane.error = e.errorMessage ?? "turn-failed";
        }
      }
      // Keep the immediate live flush for responsiveness, then converge on the
      // persisted rows. Starting this request invalidates any older history read,
      // so HTTP/WS arrival order cannot delete or permanently duplicate the final.
      if (selected) void loadHistory().catch(() => {});
      else if (bgPane) void loadHistoryFor(event.instanceId, e.sessionAlias).catch(() => {});
      // A result that landed in a session the user isn't viewing earns an unread dot.
      if (!selected && (status === "done" || status === "error")) {
        const k = bufKey(event.instanceId, e.sessionAlias);
        const next = new Set(unread.value);
        next.add(k);
        unread.value = next;
      }
    }
  }

  async function send(
    text: string,
    attachments: PromptAttachmentRef[] = [],
    agentMentions?: Array<{ range: [number, number]; handle: string }>,
  ): Promise<void> {
    if (!instanceId.value || !sessionAlias.value) return;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const pendingEffortSet = useSessionControlsStore().waitForEffortSet(id, alias);
    if (pendingEffortSet) await pendingEffortSet;
    const pendingKey = bufKey(id, alias);
    pendingPromptRequests.set(pendingKey, (pendingPromptRequests.get(pendingKey) ?? 0) + 1);
    error.value = "";
    sending.value = true;
    const optimistic: ChatMessage = {
      instanceId: id,
      sessionAlias: alias,
      direction: "in",
      text,
      createdAt: new Date().toISOString(),
      ...(attachments.length > 0
        ? { attachments: attachments.map((a): AttachmentMetadata => ({ id: a.id, filename: a.fileName, mimeType: a.mimeType, size: a.size, kind: a.kind, ...(a.previewUrl ? { previewUrl: a.previewUrl } : {}) })) }
        : {}),
    };
    messages.value.push(optimistic);
    touchTranscript();
    seededFromCache = false;
    // Sending a prompt wakes an archived session and warms a cold one server-side
    // (session-turn-runner clears both on prompt start), so flip the sidebar row's
    // indicators immediately. `archived` converges anyway via the sessions-changed
    // push, but cold→warm has NO push (markWarm deliberately skips the event), so
    // this optimistic clear is the ONLY way the cold icon disappears before the
    // next unrelated re-fetch. A failed send restores the prior values; if
    // loadSessions replaced the row meanwhile, the rollback mutates a detached
    // object and is a harmless no-op.
    const sessionRow = useInstancesStore().byId(id)?.sessions.find((s) => s.alias === alias);
    const prevWarm = sessionRow?.warm;
    const prevArchived = sessionRow?.archived === true;
    const clearedIndicators = sessionRow !== undefined && (sessionRow.warm === false || sessionRow.archived);
    if (sessionRow) {
      if (sessionRow.warm === false) sessionRow.warm = true;
      if (sessionRow.archived) sessionRow.archived = false;
    }
    // Conservative on ok:false: the prompt RPC resolves only after the turn ends, so
    // a failure may still have warmed the process (turn ran, agent errored). We can't
    // tell that apart from "turn never started", so restore the cold icon — worst
    // case it over-reports cold and the next send clears it again.
    const rollbackIndicators = (): void => {
      if (!sessionRow || !clearedIndicators) return;
      sessionRow.warm = prevWarm;
      sessionRow.archived = prevArchived;
    };
    // `optimistic` above is the RAW object; the array element is a reactive proxy. Mutating the
    // raw ref (optimistic.failed = true) never trips Vue's set-trap, so the failed bubble would
    // only surface on the next list change (the next message). Mark failure through the proxy so
    // the bubble turns red — and shows Failed/Resend — the instant the send errors.
    const entry = messages.value[messages.value.length - 1]!;
    let transportFailure = false;
    try {
      // The web dashboard is GUI-first: every message — including `/`-prefixed text —
      // is sent as a prompt so it streams as a normal turn. xacpx slash commands are
      // not handled here; the console forwards control-channel `/` text to the agent
      // verbatim (see command-router passthrough). Only WeChat/Feishu, which lack a
      // GUI, still rely on xacpx command handling.
      const res = await api.rpc<{ ok?: boolean; errorMessage?: string; queued?: boolean; queueItemId?: string }>(id, "control.prompt", {
        sessionAlias: alias,
        text,
        ...(attachments.length > 0 ? { media: attachments } : {}),
        ...(agentMentions && agentMentions.length > 0 ? { agentMentions } : {}),
      });
      if (res && res.ok === false) {
        error.value = res.errorMessage ?? "prompt-failed";
        entry.failed = true;
        rollbackIndicators();
        touchTranscript();
      } else if (res?.queued && res.queueItemId) {
        // Queue-only display: the prompt lives in the strip until its turn drains,
        // never as a transcript bubble. Remove the optimistic row just pushed; the
        // drain-time turn-started (same queueItemId + prompt) rebuilds it at the
        // actual execution point. If the drain event already built that bubble
        // (it won the race), drop the optimistic row and keep the event one.
        const entryIndex = messages.value.indexOf(entry);
        if (entryIndex >= 0) messages.value.splice(entryIndex, 1);
        if (!messages.value.some((message) => message.queueItemId === res.queueItemId)
          && !queues.value[bufKey(id, alias)]?.some((item) => item.id === res.queueItemId)) {
          // Neither the drain event nor the connector's queue-updated push has
          // surfaced this item yet; the local chip is the last-resort fallback.
          queues.value[bufKey(id, alias)] = [
            ...(queues.value[bufKey(id, alias)] ?? []),
            { id: res.queueItemId, textPreview: text.slice(0, 120), enqueuedAt: new Date().toISOString() },
          ];
        }
        touchTranscript();
      }
    } catch (e) {
      const isTimeout = e instanceof ApiError && (e.status === 504 || e.code === "timeout");
      // Fetch reports a dropped connection as a bare TypeError, even when the Hub
      // already accepted the prompt and the turn is streaming over WebSocket. Its
      // delivery state is therefore indeterminate, just like a 504. Do not mark the
      // optimistic row as definitely failed (or invite an unsafe duplicate resend);
      // live events and the next history convergence provide the authoritative state.
      const isTransportFailure = e instanceof TypeError;
      transportFailure = isTransportFailure;
      if (!isTimeout && !isTransportFailure) {
        error.value = e instanceof ApiError ? e.code : "send-failed";
        entry.failed = true;
        rollbackIndicators();
        touchTranscript();
      }
    } finally {
      const remaining = (pendingPromptRequests.get(pendingKey) ?? 1) - 1;
      if (remaining > 0) pendingPromptRequests.set(pendingKey, remaining);
      else {
        pendingPromptRequests.delete(pendingKey);
      }
      // A transport failure is ambiguous: the prompt may have reached the Hub, or
      // it may never have left the browser. Once all overlapping prompt RPCs settle,
      // replace the optimistic transcript with the authoritative history page so a
      // never-delivered bubble cannot remain forever. If another prompt is pending,
      // defer the same convergence until that last request settles.
      if (transportFailure) deferredHistoryLoads.add(pendingKey);
      const shouldReload = remaining === 0 && deferredHistoryLoads.delete(pendingKey);
      if (shouldReload && selectedKey.value === pendingKey) void loadHistory().catch(() => {});
      sending.value = false;
    }
  }

  /** Retry a failed outbound user message. Drops the failed attempt from the transcript
   *  (send() re-adds it optimistically) so a successful retry leaves exactly one clean
   *  entry rather than a failed line plus a duplicate. */
  async function resend(message: ChatMessage): Promise<void> {
    if (!message.failed || message.direction !== "in") return;
    const idx = messages.value.indexOf(message);
    if (idx >= 0) {
      messages.value.splice(idx, 1);
      touchTranscript();
    }
    await send(message.text);
  }

  /**
   * Start a fresh context for the open session without dropping it.
   *
   * Backed by the same reset the `/clear` command runs, addressed by alias. The alias
   * survives; the transport session behind it is replaced.
   */
  async function clearContext(): Promise<string> {
    if (!instanceId.value || !sessionAlias.value) throw new Error("no-session");
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const result = await api.rpc<{ output?: string }>(id, "control.sessions.clear", {
      alias,
    });
    // The reset swaps the transport session underneath the same alias, so the cached
    // transcript no longer describes this session. History is the daemon's to refill.
    purgeTailCache(id, alias);
    return result?.output ?? "";
  }

  async function cancel(): Promise<void> {
    if (!instanceId.value || !sessionAlias.value) return;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const k = bufKey(id, alias);
    if (pendingCancels.has(k)) return;

    // Optimistically finalize locally so the input/HUD release immediately instead of
    // waiting for the server's turn-finished echo (which may be lost if the agent dies).
    // Keep a private copy of the live turn: late deltas and ordered reconnect snapshots
    // update that hidden copy while the visible UI remains cancelled.
    const live = liveTurns.value[k];
    const pending: PendingCancel = live ? { turn: cloneLiveTurn(live) } : {};
    pendingCancels.set(k, pending);
    finishedTurns.add(k);
    pending.optimisticRow = flushTurn(id, alias, "cancelled");
    try {
      const result = await api.rpc<{ cancelled: boolean }>(id, "control.prompt.cancel", { sessionAlias: alias });
      // cancelled:false means the server had no in-flight turn at RPC time, but an
      // older active state-snapshot may still arrive over the independent WebSocket.
      // Remove the speculative "cancelled" row and converge history, but KEEP this
      // identity-bearing pending entry as a tombstone. A same-turn snapshot stays
      // hidden until an ordered snapshot omits it, a different turn replaces it, or a
      // fresh turn-started establishes the next identity.
      if (result?.cancelled === false && pendingCancels.get(k) === pending) {
        finishedTurns.add(k);
        convergePendingCancelHistory(id, alias, k, pending);
        return;
      }
      // Keep pendingCancels until turn-finished, an authoritative snapshot with no
      // active turn, or a fresh turn-started. A successful RPC can return while the
      // server is still draining old stream frames.
    } catch (e) {
      // A newer ordered event may already have proven the old turn finished or started
      // a replacement turn. In that case this transport-level failure is stale.
      if (pendingCancels.get(k) !== pending) return;

      error.value = e instanceof ApiError ? e.code : "cancel-failed";
      const ambiguousFailure = e instanceof TypeError
        || (e instanceof ApiError && (
          e.status === 504
          || e.code === "timeout"
          || e.code === "instance-offline"
          || e.code === "instance-reconnected"
        ));

      if (pending.ambiguousBoundary || ambiguousFailure) {
        // HTTP/RPC and WebSocket status frames have no shared browser ordering.
        // Treat the error itself as an ambiguity boundary so a 503/504 arriving
        // before instance-status(false) can never restore a stale turn.
        pending.ambiguousBoundary = true;
        removePendingCancelRow(id, alias, k, pending);
        if (pending.activeSnapshotAfterAmbiguousBoundary && pending.turn) {
          pendingCancels.delete(k);
          finishedTurns.delete(k);
          liveTurns.value[k] = pending.turn;
          syncLiveSlot(k);
        } else {
          pending.rpcFailedAmbiguous = true;
        }
        return;
      }

      pendingCancels.delete(k);
      finishedTurns.delete(k);

      // A normal online failure is definitive enough to restore the private buffered
      // turn immediately; no disconnect boundary made that copy stale.
      const restored = pending.turn;
      if (restored) {
        removePendingCancelRow(id, alias, k, pending);
        liveTurns.value[k] = restored;
        syncLiveSlot(k);
      }
    }
  }

  /** Cancel a still-pending queued prompt. Drops the chip optimistically (so the strip
   *  reacts immediately) and issues the RPC best-effort — if it fails, the next
   *  `queue-updated` snapshot re-syncs the truth anyway. */
  async function cancelQueuedItem(instanceId: string, alias: string, itemId: string): Promise<void> {
    const key = bufKey(instanceId, alias);
    const list = queues.value[key];
    if (list) queues.value[key] = list.filter((i) => i.id !== itemId);
    try {
      await api.rpc(instanceId, "control.queue.cancel", { sessionAlias: alias, itemId });
    } catch {
      // best-effort; a queue-updated re-syncs
    }
  }

  /** Replace a compact list row with the full persisted structured payload so
   *  expanding a tool/subagent card can show diffs and command output. No-op when
   *  the row is already full, missing, or the selection changed. */
  async function ensureFullMessage(messageId: number): Promise<void> {
    const existing = messages.value.find((m) => m.id === messageId);
    if (!existing?.structured?.compact) return;
    if (!instanceId.value || !sessionAlias.value) return;
    const inFlight = hydratingMessages.get(messageId);
    if (inFlight) return inFlight;
    const id = instanceId.value;
    const alias = sessionAlias.value;
    const work = (async () => {
      // Client transcript first: the hub only holds this boot's rows, so an
      // older row 404s there but may hydrate fine locally.
      const cacheUser = useAuthStore().account?.username;
      const cachedRow = cacheUser
        ? await tailCache.readRow(cacheUser, id, alias, messageId, incarnationOf(id, alias))
        : null;
      let message: MessageRecordDto;
      if (cachedRow?.structured && cachedRow.structured.compact !== true) {
        message = cachedRow;
      } else {
        try {
          ({ message } = await api.get<{ message: MessageRecordDto }>(
            `/api/instances/${id}/sessions/${alias}/messages/${messageId}`,
          ));
        } catch {
          // Best-effort (e.g. pre-restart row on a rebooted hub): leave the
          // compact card rather than surfacing a fetch error.
          return;
        }
      }
      if (id !== instanceId.value || alias !== sessionAlias.value) return;
      const idx = messages.value.findIndex((m) => m.id === messageId);
      if (idx < 0) return;
      const current = messages.value[idx]!;
      // A live event may have already replaced this row with full structured.
      if (current.structured?.compact !== true) return;
      const next = [...messages.value];
      next[idx] = rawStructured({ ...current, ...message, structured: message.structured });
      messages.value = next;
      cacheWrite.schedule();
    })();
    hydratingMessages.set(messageId, work);
    try {
      await work;
    } finally {
      hydratingMessages.delete(messageId);
    }
  }

  // ---- Multi-pane concurrent API (explicit key, never current selection) ----
  const historySeqByPane = new Map<string, number>();

  function hasAuthoritativeTurnRowInPane(id: string, alias: string, turn: LiveTurn): boolean {
    const pane = getSessionState(id, alias);
    return pane.messages.some((message) => {
      if (message.direction !== "out" || typeof message.id !== "number") return false;
      if (typeof turn.slotAfterId === "number") {
        return typeof message.slotAfterId === "number"
          && message.slotAfterId === turn.slotAfterId
          && message.startedAt === turn.startedAt;
      }
      return message.startedAt === turn.startedAt;
    });
  }

  function removePendingCancelRowFor(id: string, alias: string, k: string, pending: PendingCancel): void {
    const pane = getSessionState(id, alias);
    const cancelledIndex = pending.optimisticRow
      ? pane.messages.indexOf(pending.optimisticRow)
      : -1;
    if (cancelledIndex >= 0) {
      pane.messages.splice(cancelledIndex, 1);
    } else {
      const user = useAuthStore().account?.username;
      if (user) void tailCache.drop(user, id, alias);
    }
  }

  function flushTurnFor(instId: string, alias: string, status: TurnStatus, errorMessage?: string): ChatMessage | undefined {
    const k = bufKey(instId, alias);
    const t = liveTurns.value[k];
    delete liveTurns.value[k];
    const pane = getSessionState(instId, alias);
    if (status === "error") pane.error = errorMessage ?? "turn-failed";
    if (!t) return undefined;
    const text = textOf(t.parts);
    const toolSteps = toolStepsOf(t.parts);
    const reasoning = reasoningOf(t.parts);
    const hasContent = text.length > 0 || toolSteps.length > 0 || reasoning.length > 0;
    if (!hasContent) return undefined;
    const hasStructured = toolSteps.length > 0 || reasoning.length > 0;
    const trigger = t.peerTriggerMessageId ? { peerTriggerMessageId: t.peerTriggerMessageId } : undefined;
    const structured = hasStructured || trigger
      ? markRaw({
        ...(hasStructured ? { toolSteps, ...(reasoning ? { reasoning } : {}), parts: t.parts } : {}),
        ...trigger,
      })
      : undefined;
    const insertAt = Math.min(Math.max((t.slotAfterIndex ?? pane.messages.length - 1) + 1, 0), pane.messages.length);
    const row: ChatMessage = {
      instanceId: instId,
      sessionAlias: alias,
      direction: "out",
      text,
      createdAt: new Date().toISOString(),
      startedAt: t.startedAt,
      ...(typeof t.slotAfterId === "number" ? { slotAfterId: t.slotAfterId } : {}),
      failed: status === "error",
      status,
      ...(structured ? { structured } : {}),
    };
    pane.messages.splice(insertAt, 0, row);
    return pane.messages[insertAt];
  }

  async function loadHistoryFor(id: string, alias: string): Promise<void> {
    const pane = getSessionState(id, alias);
    const paneKey = sessionKeyFor(id, alias);
    const historyKey = bufKey(id, alias);
    if ((pendingPromptRequests.get(historyKey) ?? 0) > 0) {
      deferredHistoryLoads.add(historyKey);
      if (pane.messages.length > 0) return;
    }
    const seq = (historySeqByPane.get(paneKey) ?? 0) + 1;
    historySeqByPane.set(paneKey, seq);
    pane.loadingHistory = true;
    try {
      const [{ messages: rows, hasMore }, pending] = await Promise.all([
        api.get<{ messages: MessageRecordDto[]; hasMore?: boolean }>(historyPath(id, alias)),
        api.get<{ items: QueueItemDto[] }>(`/api/instances/${id}/sessions/${alias}/messages?view=pending`).catch(() => ({ items: [] as QueueItemDto[] })),
      ]);
      if (historySeqByPane.get(paneKey) !== seq) return;
      const cacheUser = useAuthStore().account?.username;
      const cached = cacheUser
        ? await tailCache.readTranscript(cacheUser, id, alias, incarnationOf(id, alias), TRANSCRIPT_SHOW + 1)
        : null;
      if (historySeqByPane.get(paneKey) !== seq) return;
      const union = unionRows(cached?.rows ?? [], rows);
      const shown = union.slice(-TRANSCRIPT_SHOW);
      const withBoundaries = keepLiveSwitchBoundaries(shown, pane.messages);
      pane.messages = placeTurnsInSlots(keepRicherStructured(withBoundaries, pane.messages).map(rawStructured));
      queues.value[historyKey] = pending.items;
      pane.hasMoreOlder = (hasMore ?? false) || (cached?.hasMore ?? false) || union.length > shown.length;
      if (cached) setHistoryCappedFor(id, alias, cached.total, cached.droppedTotal);
      syncLiveSlot(historyKey);
    } finally {
      if (historySeqByPane.get(paneKey) === seq) pane.loadingHistory = false;
    }
  }

  async function ensureSessionLoaded(id: string, alias: string): Promise<void> {
    const pane = getSessionState(id, alias);
    if (pane.messages.length === 0 && !pane.loadingHistory) {
      await loadHistoryFor(id, alias);
    }
  }

  async function loadOlderFor(id: string, alias: string): Promise<void> {
    const pane = getSessionState(id, alias);
    if (pane.loadingOlder || !pane.hasMoreOlder) return;
    const oldestId = pane.messages.find((m) => typeof m.id === "number")?.id;
    if (oldestId === undefined) return;
    pane.loadingOlder = true;
    try {
      const cacheUser = useAuthStore().account?.username;
      const [hubPage, cachedOlder] = await Promise.all([
        api.get<{ messages: MessageRecordDto[]; hasMore?: boolean }>(historyPath(id, alias, oldestId)),
        cacheUser ? tailCache.readOlder(cacheUser, id, alias, oldestId, TRANSCRIPT_PAGE, incarnationOf(id, alias)) : null,
      ]);
      const have = new Set(pane.messages.map((m) => m.id));
      const merged = unionRows(cachedOlder?.rows ?? [], hubPage.messages).filter((m) => !have.has(m.id));
      if (merged.length > 0) {
        pane.messages = placeTurnsInSlots([...merged.map(rawStructured), ...pane.messages]);
        const live = liveTurns.value[bufKey(id, alias)];
        if (live) live.slotAfterIndex = (live.slotAfterIndex ?? 0) + merged.length;
        syncLiveSlot(bufKey(id, alias));
      }
      pane.hasMoreOlder = (hubPage.hasMore ?? false) || (cachedOlder?.hasMore ?? false);
      if (cachedOlder) setHistoryCappedFor(id, alias, cachedOlder.total, cachedOlder.droppedTotal);
    } catch {
      // Best-effort
    } finally {
      pane.loadingOlder = false;
    }
  }

  async function sendPromptFor(
    id: string,
    alias: string,
    text: string,
    attachments: PromptAttachmentRef[] = [],
    agentMentions?: Array<{ range: [number, number]; handle: string }>,
  ): Promise<void> {
    const pane = getSessionState(id, alias);
    const pendingEffortSet = useSessionControlsStore().waitForEffortSet(id, alias);
    if (pendingEffortSet) await pendingEffortSet;
    const pendingKey = bufKey(id, alias);
    pendingPromptRequests.set(pendingKey, (pendingPromptRequests.get(pendingKey) ?? 0) + 1);
    pane.error = "";
    pane.sending = true;
    const optimistic: ChatMessage = {
      instanceId: id,
      sessionAlias: alias,
      direction: "in",
      text,
      createdAt: new Date().toISOString(),
      ...(attachments.length > 0
        ? { attachments: attachments.map((a): AttachmentMetadata => ({ id: a.id, filename: a.fileName, mimeType: a.mimeType, size: a.size, kind: a.kind, ...(a.previewUrl ? { previewUrl: a.previewUrl } : {}) })) }
        : {}),
    };
    pane.messages.push(optimistic);
    const entry = pane.messages[pane.messages.length - 1]!;
    let transportFailure = false;
    try {
      const res = await api.rpc<{ ok?: boolean; errorMessage?: string; queued?: boolean; queueItemId?: string }>(id, "control.prompt", {
        sessionAlias: alias,
        text,
        ...(attachments.length > 0 ? { media: attachments } : {}),
        ...(agentMentions && agentMentions.length > 0 ? { agentMentions } : {}),
      });
      if (res && res.ok === false) {
        pane.error = res.errorMessage ?? "prompt-failed";
        entry.failed = true;
      } else if (res?.queued && res.queueItemId) {
        const entryIndex = pane.messages.indexOf(entry);
        if (entryIndex >= 0) pane.messages.splice(entryIndex, 1);
        if (!pane.messages.some((message) => message.queueItemId === res.queueItemId)
          && !queues.value[bufKey(id, alias)]?.some((item) => item.id === res.queueItemId)) {
          queues.value[bufKey(id, alias)] = [
            ...(queues.value[bufKey(id, alias)] ?? []),
            { id: res.queueItemId, textPreview: text.slice(0, 120), enqueuedAt: new Date().toISOString() },
          ];
        }
      }
    } catch (e) {
      const isTimeout = e instanceof ApiError && (e.status === 504 || e.code === "timeout");
      const isTransportFailure = e instanceof TypeError;
      transportFailure = isTransportFailure;
      if (!isTimeout && !isTransportFailure) {
        pane.error = e instanceof ApiError ? e.code : "send-failed";
        entry.failed = true;
      }
    } finally {
      const remaining = (pendingPromptRequests.get(pendingKey) ?? 1) - 1;
      if (remaining > 0) pendingPromptRequests.set(pendingKey, remaining);
      else pendingPromptRequests.delete(pendingKey);
      if (transportFailure) deferredHistoryLoads.add(pendingKey);
      const shouldReload = remaining === 0 && deferredHistoryLoads.delete(pendingKey);
      if (shouldReload) void loadHistoryFor(id, alias).catch(() => {});
      pane.sending = false;
    }
  }

  async function cancelTurnFor(id: string, alias: string): Promise<void> {
    const k = bufKey(id, alias);
    if (pendingCancels.has(k)) return;
    const live = liveTurns.value[k];
    const pending: PendingCancel = live ? { turn: cloneLiveTurn(live) } : {};
    pendingCancels.set(k, pending);
    finishedTurns.add(k);
    pending.optimisticRow = flushTurnFor(id, alias, "cancelled");
    try {
      const result = await api.rpc<{ cancelled: boolean }>(id, "control.prompt.cancel", { sessionAlias: alias });
      if (result?.cancelled === false && pendingCancels.get(k) === pending) {
        finishedTurns.add(k);
        removePendingCancelRowFor(id, alias, k, pending);
        void loadHistoryFor(id, alias).catch(() => {});
        return;
      }
    } catch (e) {
      if (pendingCancels.get(k) !== pending) return;
      const pane = getSessionState(id, alias);
      pane.error = e instanceof ApiError ? e.code : "cancel-failed";
      const ambiguousFailure = e instanceof TypeError
        || (e instanceof ApiError && (e.status === 504 || e.code === "timeout" || e.code === "instance-offline" || e.code === "instance-reconnected"));
      if (pending.ambiguousBoundary || ambiguousFailure) {
        pending.ambiguousBoundary = true;
        removePendingCancelRowFor(id, alias, k, pending);
        if (pending.activeSnapshotAfterAmbiguousBoundary && pending.turn) {
          pendingCancels.delete(k);
          finishedTurns.delete(k);
          liveTurns.value[k] = pending.turn;
          syncLiveSlot(k);
        } else {
          pending.rpcFailedAmbiguous = true;
        }
        return;
      }
      pendingCancels.delete(k);
      finishedTurns.delete(k);
      const restored = pending.turn;
      if (restored) {
        removePendingCancelRowFor(id, alias, k, pending);
        liveTurns.value[k] = restored;
        syncLiveSlot(k);
      }
    }
  }

  return { instanceId, sessionAlias, messages, streaming, liveTurn, liveTurnFor, sessionPlan, planFor, sessionUsage, sessionCommands, liveToolSteps, busy, busyFor, unread, sessionAttention, runningSince, sending, error, scrollRequest, requestScrollToScheduled, hasMoreOlder, loadingOlder, loadingHistory, historyCapped, queues, sessionQueue, queueFor, select, clearSelection, loadHistory, loadOlder, ensureFullMessage, loadActiveTurns, seedActiveTurns, applyStateSnapshot, applyEvent, send, resend, cancel, clearContext, cancelQueuedItem, purgeTailCache, reconcileTailCache, sessionsByKey, getSessionState, ensureSessionLoaded, loadHistoryFor, loadOlderFor, sendPromptFor, cancelTurnFor };
});
