<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { Activity, AlertTriangle, CalendarClock, Check, ChevronDown, ChevronUp, Copy, GitFork, Quote, RotateCw, Sparkles, TriangleAlert } from "lucide-vue-next";
import type { Thread, ThreadEvent, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import TranscriptRow from "../components/TranscriptRow.vue";
import StreamMarkdown from "../components/StreamMarkdown.vue";
import BotAvatar from "../components/BotAvatar.vue";
import TurnParts from "../components/TurnParts.vue";
import WorkProcessTicker from "../components/WorkProcessTicker.vue";
import AgentSwitchDivider from "../components/AgentSwitchDivider.vue";
import TranscriptJumpLatest from "../components/TranscriptJumpLatest.vue";
import SelectionQuoteButton from "../components/SelectionQuoteButton.vue";
import FindInThreadBar from "../components/FindInThreadBar.vue";
import PluginTimelineCard from "../components/PluginTimelineCard.vue";
import TeamDispatchReceipt from "./right-sidebar/tabs/TeamDispatchReceipt.vue";
import type { TeamDispatch, TeamMember } from "./team-client";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import { avatarForThread } from "../lib/bot-avatar-state";
import { timelinePart, turnPartsFromEvents, type TurnPartView } from "../lib/turn-parts";
import { formatWorkedDuration, indexWorkedEvents, isWorkSettled, resolveWorkedFromIndex, splitRowParts, type TurnWorkedTiming } from "../lib/timeline-worked";
import { extractTickerEntries } from "../lib/work-ticker";
import { readTranscriptScroll, writeTranscriptScroll, transcriptScrollKey } from "../lib/transcript-scroll";
import { adapterFor } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type TimelineCardContext, type TimelineCardMatch } from "./plugin-ui";
import PluginSlot from "./PluginSlot.vue";
import { modalLayers } from "../lib/mobile-back";
import type { ThreadCommandNotice } from "./types";
import type { ThreadScope, ThreadSendDraft, ThreadSwitchTarget } from "./store";
import { resolveFailedTurnRetryDraft } from "../lib/failed-turn-retry";
import { buildRowQuoteText } from "../lib/timeline-quote";
import { computeDayDividers, formatFullTimestamp } from "../lib/timeline-dates";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
import { autoReviewCardCopy } from "./auto-review-copy";
import {
  collapsedVisualLines,
  mayExceedVisualLineThreshold,
  readMeasuredUserMessage,
  rememberMeasuredUserMessage,
  shouldCollapseUserMessage,
  userMessageCollapseThreshold,
} from "./user-message-collapse";

const props = withDefaults(defineProps<{
  events: ThreadEvent[];
  notices?: ThreadCommandNotice[];
  scope?: ThreadScope;
  thread?: Thread;
  kind: ThreadKind;
  /** Explicitly claim conversation shortcuts when embedded; otherwise the
   *  workbench pane's `focused` class chooses the currently active pane. */
  shortcutActive?: boolean;
  members?: AvatarMember[];
  driver?: string | null;
  loading?: boolean;
  loadingOlder?: boolean;
  hasMore?: boolean;
  locale?: ThreadLocale | string;
  /** Friendly machine name for cross-machine switch boundaries. */
  instanceName?: (instanceId: string) => string;
  /** The interaction this pane already confirms with its own receipt. The row
   *  stands down for that one id, so a closure is never shown twice. A pane
   *  holds one receipt at a time, so this is a single id, not a set. */
  settledInteractionId?: string | null;
  /** Whether clicking a scheduler-origin badge can open the scheduled-tasks
   *  panel. The workbench pane passes true (it re-emits `open-scheduled`);
   *  standalone embeds leave it unset and the badge renders read-only. */
  canOpenScheduled?: boolean;
  /** One-click recovery for failed turns. Only the writable workbench pane
   *  opts in; read-only/trace embeds keep the stock passive failure row. */
  canRetry?: boolean;
  /** One-click row quote into the composer. Only the writable workbench
   *  pane opts in (same writability as sending); read-only/trace embeds
   *  leave it unset and no quote button renders. */
  canQuote?: boolean;
  /** Turn whose retry is in flight, so its button disables and relabels. */
  retryingTurnId?: string | null;
  /** The turn the engine is running right now, so its rows keep ticking. */
  activeTurnId?: string | null;
  /** The current thread's real pending switch, anchored to its switch.set
   *  event seq. Rendered on that existing boundary, or as a matching fallback
   *  divider when no timeline boundary is available. */
  /** Lead team members/dispatches: receipts render in the Lead timeline. */
  teamMembers?: TeamMember[];
  teamDispatches?: TeamDispatch[];
  pendingSwitch?: {
    target: ThreadSwitchTarget;
    revision: number;
    busy: boolean;
    running: boolean;
    eventSeq: number | null;
  } | null;
}>(), {
  shortcutActive: undefined,
  settledInteractionId: undefined,
  canOpenScheduled: false,
  canRetry: false,
  canQuote: false,
  retryingTurnId: null,
  activeTurnId: null,
  pendingSwitch: null,
  teamMembers: () => [],
  teamDispatches: () => [],
});

const emit = defineEmits<{
  loadOlder: [];
  fork: [boundary: { eventId: string; seq: number }];
  trace: [turnId: string];
  quote: [text: string];
  retry: [payload: { turnId: string; draft: ThreadSendDraft }];
  "open-scheduled": [];
  "cancel-switch": [revision: number];
  "inspect-dispatch": [dispatch: TeamDispatch];
}>();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const adapter = computed(() => pluginHost?.adapterFor(props.kind) ?? adapterFor(props.kind));
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
const threadAvatar = computed(() => props.thread ? avatarForThread(props.thread, props.events) : undefined);
const dispatchById = computed(() => new Map(
  props.teamDispatches
    .filter((dispatch): dispatch is TeamDispatch => Boolean(dispatch && typeof dispatch.id === "string" && dispatch.id))
    .map((dispatch) => [dispatch.id, dispatch]),
));
const memberById = computed(() => new Map(
  props.teamMembers
    .filter((member) => member && typeof member.memberThreadId === "string")
    .map((member) => [member.memberThreadId, member]),
));
const scrollEl = ref<HTMLElement | null>(null);
const rowsEl = ref<HTMLElement | null>(null);
const atBottom = ref(true);
/** The bottom scrim follows distance-from-bottom (>2px), decoupled from the
 *  jump disc's 48px intent band and its 2s auto-hide. */
const scrimVisible = ref(false);
const unread = ref(0);
/** Scroll-intent visibility for the floating jump-to-bottom disc. Reading upward
 *  lowers the curtain; a downward scroll (past the 1px dead zone) raises it for
 *  two seconds, paused while the pointer or keyboard focus is on the disc. */
const JUMP_INTENT_DEAD_ZONE_PX = 1;
const JUMP_INTENT_IDLE_MS = 2000;
const jumpIntentVisible = ref(false);
let jumpHideTimer: ReturnType<typeof setTimeout> | null = null;
let jumpHideDeadline = 0;
let jumpHideRemaining = JUMP_INTENT_IDLE_MS;
let jumpPointerInside = false;
let jumpFocusInside = false;
let lastScrollTop = 0;
/** Programmatic movement (find jump, previous-own jump, restore, resize reflow,
 *  prepend compensation) must never masquerade as downward reading intent.
 *  A gesture begun after the suppression does take over like a reader scroll. */
const JUMP_PROGRAMMATIC_SUPPRESS_MS = 220;
const JUMP_SMOOTH_SUPPRESS_MS = 600;
const JUMP_SMOOTH_TAIL_MS = 160;
const JUMP_SMOOTH_HARD_CAP_MS = 1800;
const JUMP_RESIZE_SUPPRESS_MS = 320;
let userScrollGestureSeq = 0;
let jumpSuppressDeadline = 0;
let jumpSuppressGestureSeq = 0;
let jumpSuppressSmooth = false;
let jumpSuppressHardStop = 0;
const jumpLatestVisible = computed(() => !atBottom.value && (jumpIntentVisible.value || unread.value > 0));
const failedPluginCards = ref(new Set<string>());
let previousEvents: ThreadEvent[] = [...props.events];
/**
 * What the reader was looking at when a page was requested: the top visible
 * row's seq and its offset from the scroller's top edge. Anchoring on the row
 * (not on scrollHeight before and after) survives the real problem — a
 * prepended page keeps growing for a few frames as markdown and images lay
 * out — so the offset is re-applied until the layout settles.
 */
let prependAnchor: { seq: string; offset: number } | null = null;
let anchorFrame: number | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let restoreToken = 0;
const findOpen = ref(false);
const findQuery = ref("");
const findCaseSensitive = ref(false);
const findActive = ref(0);
const findBarShell = ref<HTMLElement | null>(null);
let findReturnFocus: HTMLElement | null = null;
let findScrollTimer: ReturnType<typeof setTimeout> | null = null;
/** Query of the find-bar load-earlier click awaiting its page landing.
 *  Cleared on the first prepend that consumes it (or on query change/close),
 *  so only that one landing may steal the scroll for a new hit; ordinary
 *  top-of-timeline loads never enter this state. */
let findLoadAwaitingQuery: string | null = null;

interface TimelineRow {
  key: string;
  kind: string;
  event: ThreadEvent;
  events?: ThreadEvent[];
  parts?: TurnPartView[];
  card?: TimelineCardMatch;
  context: TimelineCardContext;
  /** What the native fallback draws when no plugin card claims this event. */
  display?: "message" | "parts" | "merged" | "switch" | "summary" | "failure" | "question-closed" | "auto-review-blocked";
  /** Verified closure facts for a `question-closed` row (id + outcome). */
  closed?: ClosedQuestion;
  /** AUTO-017 §4/C-6: redacted block reason for an `auto-review-blocked`
   *  row; null means no reason is expanded (no expand area at all). */
  blockedReason?: string | null;
  /** D-U5 adjacency merge bookkeeping: consecutive blocked rows share one
   *  secondary row (reasons joined), never a popup/toast. */
  blockedCount?: number;
  own?: boolean;
  /** Recoverable send draft for a failure row; absent means no retry. */
  retryDraft?: ThreadSendDraft | null;
  /** True when the queued human prompt was edited via `turns.queue.edit`. */
  edited?: boolean;
  /** Own user rows past their visual-line threshold, computed once at
   *  row-build time so renders never rescan the text. */
  collapsible?: boolean;
  /** Set only while that row's real height is still unknown: the text and
   *  threshold a hidden mirror should measure. Cleared once the ruler has
   *  answered, so the estimate never outlives a measurement. */
  collapseMeasure?: { text: string; threshold: number };
  /** Own rows dispatched by the scheduler (metadata.source), computed once
   *  at row-build time like `collapsible`; drives the origin badge. */
  schedulerSourced?: boolean;
  /** Dispatch receipts anchored under this user message. */
  dispatchIds?: string[];
  /** A member-session message routed from the Lead. */
  fromLead?: boolean;
}

function memberForEvent(event: ThreadEvent): AvatarMember | undefined {
  const memberId = event.memberId ?? payload(event).memberId;
  return typeof memberId === "string" ? props.members?.find((member) => member.id === memberId) : undefined;
}
function avatarForEvent(event: ThreadEvent) { return memberForEvent(event)?.avatar ?? threadAvatar.value; }
function driverForEvent(event: ThreadEvent): string | null | undefined { return memberForEvent(event)?.driver ?? props.driver; }
function nameForEvent(event: ThreadEvent): string | undefined { return memberForEvent(event)?.name ?? messageSpeaker(event); }
function payload(event: ThreadEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
}
function messageText(event: ThreadEvent): string { return typeof payload(event).text === "string" ? payload(event).text as string : ""; }
function messageSpeaker(event: ThreadEvent): string | undefined {
  const value = payload(event).speaker ?? payload(event).author;
  if (typeof value === "string" && value) return value;
  const metadata = payload(event).metadata;
  const meta = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : {};
  const speaker = meta.speaker;
  if (typeof speaker === "string" && speaker) return speaker;
  if (speaker && typeof speaker === "object" && !Array.isArray(speaker)) {
    const label = (speaker as Record<string, unknown>).label;
    if (typeof label === "string" && label) return label;
  }
  return undefined;
}
function messageFromLead(event: ThreadEvent): boolean {
  if (event.kind !== "message") return false;
  const metadata = payload(event).metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const fromLead = (metadata as Record<string, unknown>).fromLead;
  return Boolean(fromLead && typeof fromLead === "object" && !Array.isArray(fromLead));
}
function messageDispatchIds(event: ThreadEvent): string[] {
  if (event.kind !== "message") return [];
  const metadata = payload(event).metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const ids = (metadata as Record<string, unknown>).teamDispatchIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
}
/** Scheduler-sourced user messages collapse at the tighter threshold and
 *  carry the origin badge. The kernel stamps
 *  `payload.metadata.source === "scheduler"` on scheduler dispatches
 *  (turns.send); nothing else is invented — the protocol never carries an
 *  actor, so an actor-only event is never treated as scheduler-sourced. */
function messageSchedulerSourced(event: ThreadEvent): boolean {
  const metadata = payload(event).metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return (metadata as Record<string, unknown>).source === "scheduler";
  }
  return false;
}

/** Per-row manual expansion keys, scoped by instance/thread + the row's
 *  own key so switching threads never carries an expansion over (row keys
 *  alone can collide when two threads share event ids). */
const expandedUserRows = ref(new Set<string>());
function userRowKey(row: TimelineRow): string {
  const scopePart = props.scope ? transcriptScrollKey(props.scope.instanceId, props.scope.threadId) : "";
  return `${scopePart}\0${row.key}`;
}
/** Bumped whenever a measurement lands, so the row computed rebuilds and the
 *  measured answer replaces the estimate. */
const measuredRevision = ref(0);
/**
 * Whether a message needs the collapsible affordance. The cheap estimate
 * decides whether measuring is worth it at all; once the hidden mirror has
 * reported the real line count at this width, that answer wins — the estimate
 * miscounts wrapped code, wide glyphs and proportional fonts.
 */
function collapseThresholdFor(event: ThreadEvent): number {
  return userMessageCollapseThreshold(messageSchedulerSourced(event));
}
function collapseMeasurementFor(event: ThreadEvent): { text: string; threshold: number } | null {
  const text = messageText(event);
  const threshold = collapseThresholdFor(event);
  if (!mayExceedVisualLineThreshold(text, threshold)) return null;
  return { text, threshold };
}
function collapsibleFor(event: ThreadEvent): boolean {
  const measure = collapseMeasurementFor(event);
  if (!measure) return false;
  const width = scrollEl.value?.clientWidth ?? 0;
  const cached = width > 0 ? readMeasuredUserMessage(measure.text, measure.threshold, width) : undefined;
  return cached ?? shouldCollapseUserMessage(measure.text, measure.threshold);
}
/** A row still waiting on its ruler: estimated long, never measured at this
 *  width. */
function needsMeasurementFor(event: ThreadEvent): boolean {
  const measure = collapseMeasurementFor(event);
  if (!measure) return false;
  const width = scrollEl.value?.clientWidth ?? 0;
  if (width <= 0) return false;
  return readMeasuredUserMessage(measure.text, measure.threshold, width) === undefined;
}
function userRowCollapsed(row: TimelineRow): boolean {
  return row.collapsible === true && !expandedUserRows.value.has(userRowKey(row));
}
function toggleUserRow(row: TimelineRow): void {
  const key = userRowKey(row);
  const next = new Set(expandedUserRows.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedUserRows.value = next;
}

function messageOwn(event: ThreadEvent): boolean {
  const value = payload(event);
  if (value.own === true || value.role === "user") return true;
  if ((event as { actor?: unknown }).actor === "human") return true;
  // `turns.send` persists the human message without a role, member or speaker:
  // `{ kind: "message", payload: { text, metadata } }`.
  if (event.kind !== "message") return false;
  const metadata = value.metadata && typeof value.metadata === "object" && !Array.isArray(value.metadata)
    ? value.metadata as Record<string, unknown>
    : {};
  if (metadata.speaker !== undefined) return false;
  if (event.memberId !== undefined || value.memberId !== undefined || value.speaker !== undefined || value.author !== undefined) return false;
  return !["assistant", "agent", "bot", "system"].includes(typeof value.role === "string" ? value.role : "");
}
function explicitTitle(event: ThreadEvent): string | undefined {
  const value = payload(event);
  const label = value.title ?? value.summary;
  return typeof label === "string" && label ? label : undefined;
}
function eventSummary(event: ThreadEvent): string { return explicitTitle(event) ?? event.kind; }
/** How a question closed, in the vocabulary this end's own receipt already uses. */
type ClosedQuestionStatus = "answered" | "cancelled" | "declined";
interface ClosedQuestion { id: string; status: ClosedQuestionStatus }
const CLOSED_QUESTION_LABEL: Record<ClosedQuestionStatus, Parameters<typeof threadText>[0]> = {
  answered: "questionAnswered",
  cancelled: "questionCancelled",
  declined: "questionDeclined",
};
/**
 * The one reader-visible trace of a question interaction closing: the kernel
 * persists a `kind: "interaction"` event per status change, so a client that
 * watched another end answer (or that reloads afterwards) can still tell
 * "the question was answered" apart from the card simply vanishing. Only
 * question closures count — permission/approval decisions never become a
 * timeline row, and a still-open question is not feedback. The row reports
 * the outcome only: the question body and the answer stay out of the timeline,
 * and no answerer or device is invented because a reloaded timeline cannot
 * know which client answered. Expired questions are deliberately not
 * reported: expiry is a timer, not an answer, and the row must not present
 * it as a closure someone made.
 *
 * Every fact the row needs is verified here, once, and the template renders the
 * result as-is:
 * - the id, because without it the record cannot be matched to a receipt;
 * - `status: "cancelled"` — the runtime withdrew the pending question;
 * - `status: "answered"` with the card's own gesture recorded in the answer:
 *   `{action: "cancel"}` for 「取消」 and `{action: "decline"}` for 「拒绝」.
 *   A question accepts any answer, so the kernel stores both gestures as
 *   answered and reading the status alone would tell the other end "answered"
 *   while this end's receipt says cancelled/declined. Only those exact records
 *   count: a typed answer that happens to read "cancel"/"decline" is a real
 *   answer, and every answer shape the row does not recognise stays answered.
 *   The answer's content is never rendered.
 */
function closedQuestion(event: ThreadEvent): ClosedQuestion | null {
  if (event.kind !== "interaction") return null;
  const value = payload(event);
  if (value.kind !== "question") return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (value.status === "cancelled") return { id: value.id, status: "cancelled" };
  if (value.status !== "answered") return null;
  const answer = value.answer;
  const gesture = typeof answer === "object" && answer !== null && !Array.isArray(answer)
    ? (answer as { action?: unknown }).action
    : undefined;
  if (gesture === "cancel") return { id: value.id, status: "cancelled" };
  if (gesture === "decline") return { id: value.id, status: "declined" };
  return { id: value.id, status: "answered" };
}
/** AUTO-017 §4: a Tier-2 `block` verdict carried on a timeline event
 *  (PR-2 emits `tag: "auto-review-blocked"` with the redacted reason as
 *  `text`). Returns the reason (may be null) or null when not blocked. */
function autoReviewBlockedReason(event: ThreadEvent): { reason: string | null } | null {
  const value = payload(event);
  const tag = typeof value.tag === "string" ? value.tag : event.kind;
  const text = typeof value.text === "string" ? value.text.trim() : "";
  const verdict = typeof value.verdict === "string" ? value.verdict : "";
  const isBlocked = tag === "auto-review-blocked" || verdict === "block";
  if (!isBlocked) return null;
  return { reason: text ? text : null };
}
function isFailureEvent(event: ThreadEvent): boolean {
  const value = payload(event);
  return value.action === "turn.failed"
    || value.status === "failed"
    || value.turnStatus === "failed"
    || (value.error !== undefined && value.error !== null && value.error !== false && value.error !== "");
}
/** Retry draft for a failure row, or null when the pane may not retry or the
 *  failed turn has no recoverable own prompt. Computed per row build (like
 *  `closed`/`collapsible`), never per render. */
const retryDraftFor = (event: ThreadEvent): ThreadSendDraft | null =>
  props.canRetry ? resolveFailedTurnRetryDraft(props.events, event) : null;

function failureRetryBusy(event: ThreadEvent): boolean {
  const turnId = turnIdForEvent(event);
  return turnId !== undefined && props.retryingTurnId === turnId;
}

function retryFailedTurn(event: ThreadEvent, draft: ThreadSendDraft): void {
  const turnId = turnIdForEvent(event);
  if (!turnId) return;
  emit("retry", { turnId, draft });
}

function failureText(event: ThreadEvent): string {
  const value = payload(event);
  const result = value.result && typeof value.result === "object" && !Array.isArray(value.result)
    ? value.result as Record<string, unknown>
    : undefined;
  // turn.settled carries the runtime/scheduler error under result.error; older
  // failure payloads put it at the top level. Show whichever explains what
  // happened instead of falling back to the raw event kind ("lifecycle").
  for (const candidate of [value.error, result?.error, value.reason, result?.reason, value.message, result?.message, value.summary, value.title]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      const nestedMessage = (candidate as { message?: unknown }).message;
      if (typeof nestedMessage === "string" && nestedMessage.trim()) return nestedMessage.trim();
    }
  }
  return t("turnFailed");
}
function detail(event: ThreadEvent): string {
  try { return JSON.stringify(event.payload, null, 2); } catch { return String(event.payload); }
}
function streaming(event: ThreadEvent, index: number): boolean {
  return index === props.events.length - 1 && event.kind === "message" && payload(event).streaming === true;
}
function switchTargetValue(value: unknown): ThreadSwitchTarget | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.agent !== "string" || !record.agent) return null;
  return {
    agent: record.agent,
    ...(typeof record.model === "string" && record.model ? { model: record.model } : {}),
    ...(typeof record.effort === "string" && record.effort ? { effort: record.effort } : {}),
    ...(typeof record.executionInstanceId === "string" && record.executionInstanceId
      ? { executionInstanceId: record.executionInstanceId }
      : {}),
  };
}
function switchTarget(event: ThreadEvent): ThreadSwitchTarget | null {
  return switchTargetValue(payload(event).target ?? payload(event).toTarget);
}
function switchFrom(event: ThreadEvent): ThreadSwitchTarget | null {
  return switchTargetValue(payload(event).fromTarget ?? payload(event).previousTarget);
}
function instanceName(instanceId: string): string { return props.instanceName?.(instanceId) ?? instanceId; }

const DISPLAY_TRACE_TYPES = new Set([
  "prompt.segment",
  "prompt.thought",
  "prompt.tool_event",
  "prompt.plan",
  "agent_message",
  "agent.message",
]);

function contextFor(event: ThreadEvent): TimelineCardContext {
  const { part, streamType, action } = timelinePart(event);
  return {
    state: pluginHost?.getState() ?? { safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" },
    scope: props.scope,
    thread: props.thread,
    event,
    part,
    streamType,
    ...(action ? { action } : {}),
  };
}

function memberIdForEvent(event: ThreadEvent): string | undefined {
  const payloadMemberId = payload(event).memberId;
  const memberId = event.memberId ?? (typeof payloadMemberId === "string" ? payloadMemberId : undefined);
  return memberId || undefined;
}
function speakerKey(event: ThreadEvent): string {
  const key = payload(event).key;
  if (typeof key === "string" && key) return key;
  return memberIdForEvent(event) ?? messageSpeaker(event) ?? "";
}
function turnIdForEvent(event: ThreadEvent): string | undefined {
  const payloadTurnId = payload(event).turnId;
  return event.turnId ?? (typeof payloadTurnId === "string" && payloadTurnId ? payloadTurnId : undefined);
}
function renderedGroupKey(event: ThreadEvent): string | null {
  const turnId = turnIdForEvent(event);
  if (!turnId) return null;
  // Older group traces carry no memberId; the work item still names which
  // member produced the row, so two members' work never merge into one row.
  const speaker = speakerKey(event)
    || (typeof event.workItemId === "string" && event.workItemId ? `wi:${event.workItemId}` : "");
  return `${turnId}\0${speaker}`;
}
function isRenderedMessage(event: ThreadEvent): boolean { return event.kind === "message" && !messageOwn(event); }

/** One open group of interleaved trace/message events that belong to the same
 *  member of the same turn. Concurrent group turns arrive interleaved
 *  (B thought, B tool, A thought, A tool, B tool, A answer, B answer), so
 *  grouping only adjacent events would split each member into several ghost
 *  rows. A group holds its first position in the timeline and keeps collecting
 *  its member's later events until a real boundary closes it. */
interface PendingGroup {
  key: string;
  events: ThreadEvent[];
}

function rowsFor(events: readonly ThreadEvent[]): TimelineRow[] {
  const slots: Array<{ row?: TimelineRow; group?: PendingGroup }> = [];
  const pendingSwitchSlots: Array<{ row?: TimelineRow; group?: PendingGroup }> = [];
  const open = new Map<string, PendingGroup>();
  const revisedByTurn = new Map<string, string>();
  for (const event of events) {
    const data = payload(event);
    const isRevision = (event.kind === "lifecycle" && data.action === "message.revised")
      || (event.kind as string) === "message.revised";
    if (!isRevision) continue;
    const turnId = turnIdForEvent(event);
    if (turnId && typeof data.text === "string") {
      revisedByTurn.set(turnId, data.text);
    }
  }
  // A Thread is born with its initial model selection already set. That
  // `switch.set` is configuration, not a mid-conversation handoff, so only a
  // switch after real dialogue earns a divider.
  let hasConversation = false;
  const pushRow = (row: TimelineRow): { row?: TimelineRow; group?: PendingGroup } => {
    const slot: { row?: TimelineRow; group?: PendingGroup } = { row };
    slots.push(slot);
    return slot;
  };
  const buildGroupRow = (group: PendingGroup): TimelineRow | undefined => {
    const { events: groupEvents, key: groupKey } = group;
    if (groupEvents.length === 0) return undefined;
    const last = groupEvents[groupEvents.length - 1]!;
    const messages = groupEvents.filter(isRenderedMessage);
    const traces = groupEvents.filter((event) => event.kind === "trace" && DISPLAY_TRACE_TYPES.has(timelinePart(event).streamType ?? ""));
    const streamType = timelinePart(last).streamType;
    const streamActive = messages.length === 0 && last.id === props.events.at(-1)?.id
      && (streamType === "prompt.segment" || streamType === "prompt.thought");
    const parts = turnPartsFromEvents(traces, streamActive)
      .filter((part) => part.type !== "usage" && part.type !== "unknown");
    if (parts.length === 0 && messages.length === 0) return undefined;
    const event = messages.at(-1) ?? last;
    return {
      key: `group:${groupKey}:${groupEvents[0]!.id}`,
      kind: messages.length > 0 ? "message" : "trace",
      event,
      events: groupEvents,
      parts,
      context: contextFor(event),
      display: messages.length > 0 ? (parts.length > 0 ? "merged" : "message") : "parts",
      own: false,
    };
  };
  /** A real boundary (own message, plugin card, switch, failure, summary)
   *  settles every open group in place; later events for the same member start
   *  a new group after it. */
  const closeGroups = (): void => {
    if (open.size === 0) return;
    for (const slot of slots) {
      if (!slot.group) continue;
      const row = buildGroupRow(slot.group);
      if (row) {
        slot.row = row;
        hasConversation = true;
      }
      delete slot.group;
    }
    open.clear();
  };
  const groupFor = (key: string): void => {
    const existing = open.get(key);
    if (existing) return;
    const group: PendingGroup = { key, events: [] };
    open.set(key, group);
    slots.push({ group });
  };
  for (const event of events) {
    // A message or turn start applies every switch before it; those dividers
    // stay. Only switches after the latest applied boundary are pending.
    if (event.kind === "message" || (event.kind === "lifecycle" && payload(event).action === "turn.started")) {
      pendingSwitchSlots.length = 0;
    }
    const context = contextFor(event);
    const card = failedPluginCards.value.has(event.id) ? null : pluginHost?.matchTimelineCard(event, context) ?? null;
    if (card) {
      closeGroups();
      pushRow({ key: `plugin:${event.id}:${card.id}`, kind: event.kind, event, card, context });
      if (event.kind === "message" || DISPLAY_TRACE_TYPES.has(context.streamType ?? "")) hasConversation = true;
      continue;
    }
    if (event.kind === "message") {
      const own = messageOwn(event);
      if (own) {
        closeGroups();
        const turnId = turnIdForEvent(event);
        const revisedText = turnId ? revisedByTurn.get(turnId) : undefined;
        const effectiveEvent = revisedText !== undefined
          ? { ...event, payload: { ...payload(event), text: revisedText } }
          : event;
        const effectiveContext = revisedText !== undefined ? contextFor(effectiveEvent) : context;
        const collapsible = collapsibleFor(effectiveEvent);
        const measure = collapsible && needsMeasurementFor(effectiveEvent)
          ? collapseMeasurementFor(effectiveEvent)
          : null;
        pushRow({
          key: `event:${event.id}`,
          kind: "message",
          event: effectiveEvent,
          context: effectiveContext,
          display: "message",
          own,
          collapsible,
          ...(measure ? { collapseMeasure: measure } : {}),
          schedulerSourced: messageSchedulerSourced(effectiveEvent),
          ...(messageDispatchIds(effectiveEvent).length ? { dispatchIds: messageDispatchIds(effectiveEvent) } : {}),
          ...(messageFromLead(effectiveEvent) ? { fromLead: true } : {}),
          ...(revisedText !== undefined ? { edited: true } : {}),
        });
        hasConversation = true;
        continue;
      }
      const key = renderedGroupKey(event);
      if (!key || pluginHost?.hasOverride("message", true)) {
        closeGroups();
        pushRow({ key: `event:${event.id}`, kind: "message", event, context, display: "message", own: false });
        hasConversation = true;
        continue;
      }
      groupFor(key);
      open.get(key)!.events.push(event);
      continue;
    }
    // Settled questions keep their place in the timeline after the card is
    // gone. This runs before the failure/title fallbacks below so the row is
    // driven by the interaction status alone — a payload without a title
    // must not collapse into silence, and a failure-shaped payload (an error
    // field rides along on some interaction payloads) must not turn a closure
    // into an alert. Plugin cards still win above: a card that matches this
    // event replaces the row, because `row.card` is checked first in the
    // template and this branch is never reached for a claimed event.
    // AUTO-017 §4/C-6 + D-U5: a Tier-2 block becomes ONE muted secondary
    // row; adjacent blocks merge into it (no popup, no toast). Placed
    // before the failure fallback so an error-shaped block payload can
    // never escalate into an alert row.
    const blocked = autoReviewBlockedReason(event);
    if (blocked) {
      closeGroups();
      const lastSlot = slots[slots.length - 1];
      const lastRow = lastSlot?.row;
      if (lastRow?.display === "auto-review-blocked") {
        lastRow.blockedCount = (lastRow.blockedCount ?? 1) + 1;
        if (blocked.reason) {
          lastRow.blockedReason = lastRow.blockedReason ? `${lastRow.blockedReason}\n${blocked.reason}` : blocked.reason;
        }
      } else {
        pushRow({ key: `event:${event.id}`, kind: "interaction", event, context, display: "auto-review-blocked", blockedReason: blocked.reason, blockedCount: 1, own: false });
      }
      hasConversation = true;
      continue;
    }
    const closed = closedQuestion(event);
    if (closed) {
      // The closure this pane already receipts in its composer area: nothing is
      // drawn, and the surrounding message group is left unbroken because no
      // timeline row appears at this position.
      if (closed.id === props.settledInteractionId) continue;
      closeGroups();
      pushRow({ key: `event:${event.id}`, kind: "interaction", event, context, display: "question-closed", closed, own: false });
      hasConversation = true;
      continue;
    }
    if (event.kind === "switch") {
      closeGroups();
      const target = switchTarget(event);
      if (!target) {
        for (const slot of pendingSwitchSlots) {
          const index = slots.indexOf(slot);
          if (index >= 0) slots.splice(index, 1);
        }
        pendingSwitchSlots.length = 0;
      } else if (hasConversation) {
        pendingSwitchSlots.push(pushRow({ key: `event:${event.id}`, kind: "switch", event, context, display: "switch", own: false }));
      }
      continue;
    }
    if (isFailureEvent(event)) {
      closeGroups();
      pushRow({ key: `event:${event.id}`, kind: event.kind, event, context, display: "failure", own: false, retryDraft: retryDraftFor(event) });
      hasConversation = true;
      continue;
    }
    if (event.kind === "lifecycle" || event.kind === "route"
      || event.kind.startsWith("thread.") || event.kind.startsWith("turn.")
      || event.kind.startsWith("participant.") || event.kind.startsWith("bot.")) {
      continue;
    }
    if (event.kind === "trace") {
      const streamType = context.streamType ?? "";
      if (DISPLAY_TRACE_TYPES.has(streamType)) {
        const key = renderedGroupKey(event);
        if (key && !pluginHost?.hasOverride("trace", true)) {
          groupFor(key);
          open.get(key)!.events.push(event);
          continue;
        }
        const traceKey = `${event.turnId ?? "turn"}\0${memberIdForEvent(event) ?? ""}\0${event.workItemId ?? ""}`;
        groupFor(traceKey);
        open.get(traceKey)!.events.push(event);
        continue;
      }
      const title = explicitTitle(event);
      if (title) {
        closeGroups();
        pushRow({ key: `event:${event.id}`, kind: "trace", event, context, display: "summary", own: false });
        hasConversation = true;
      }
      continue;
    }
    const title = explicitTitle(event);
    if (title) {
      closeGroups();
      pushRow({ key: `event:${event.id}`, kind: event.kind, event, context, display: "summary", own: false });
      hasConversation = true;
    }
  }
  closeGroups();
  return slots.flatMap((slot) => slot.row ? [slot.row] : []);
}
const rows = computed(() => {
  void pluginHost?.revision.value;
  // A landed measurement must rebuild the rows so the ruler's answer replaces
  // the estimate for that message.
  void measuredRevision.value;
  return rowsFor(props.events);
});
const linkedDispatchIds = computed(() => new Set(rows.value.flatMap((row) => row.dispatchIds ?? [])));
const unlinkedDispatches = computed(() => props.teamDispatches.filter((dispatch) => (
  dispatch && typeof dispatch.id === "string" && dispatch.id && !linkedDispatchIds.value.has(dispatch.id)
)));
function dispatchEntriesForRow(row: TimelineRow): Array<{ key: string; dispatch: TeamDispatch | null }> {
  const ids = Array.isArray(row.dispatchIds) ? row.dispatchIds : [];
  return ids.map((dispatchId, index) => {
    const id = typeof dispatchId === "string" ? dispatchId : "";
    return {
      key: id || `missing:${index}`,
      dispatch: id ? dispatchById.value.get(id) ?? null : null,
    };
  });
}

function pendingFor(row: TimelineRow): { revision: number; busy: boolean; running: boolean } | null {
  const pending = props.pendingSwitch;
  if (!pending || pending.eventSeq == null || row.display !== "switch") return null;
  if (row.event.seq !== pending.eventSeq) return null;
  return { revision: pending.revision, busy: pending.busy, running: pending.running };
}
const pendingFallback = computed(() => {
  const pending = props.pendingSwitch;
  if (!pending) return null;
  if (pending.eventSeq != null && rows.value.some((row) => row.display === "switch" && row.event.seq === pending.eventSeq)) return null;
  return pending;
});
function cancelPendingSwitch(revision: number): void {
  emit("cancel-switch", revision);
}

const nowMs = ref(Date.now());
type RowWorkedTiming = TurnWorkedTiming & { label: string | null };

function rowTurnId(row: TimelineRow): string | undefined {
  return turnIdForEvent(row.event)
    ?? row.events?.map((event) => turnIdForEvent(event)).find((turnId) => Boolean(turnId));
}

/** The member a row speaks for. A group turn fans one turn out to several work
 *  items, so a row without this can only fall back to turn-level markers. */
function rowWorkItemId(row: TimelineRow): string | undefined {
  for (const event of row.events ?? [row.event]) {
    if (typeof event.workItemId === "string" && event.workItemId) return event.workItemId;
  }
  return undefined;
}

function rowStreaming(row: TimelineRow): boolean {
  if ((row.events ?? [row.event]).some((event) => streaming(event, props.events.indexOf(event)))) return true;
  return (row.parts ?? []).some((part) =>
    (part.type === "markdown" || part.type === "reasoning") && part.streaming,
  );
}

/** One pass over the timeline; every row then resolves in constant time. */
const workedIndex = computed(() => indexWorkedEvents(props.events));

/** A merged row already renders its answer from the message events, so every
 *  trace part there is process. Only a trace-only row needs the split. */
function rowWorkParts(row: TimelineRow): TurnPartView[] {
  if (row.display === "merged") return row.parts ?? [];
  return splitRowParts(row.parts ?? []).work;
}

function rowReplyParts(row: TimelineRow): TurnPartView[] {
  if (row.display === "merged") return [];
  return splitRowParts(row.parts ?? []).reply;
}

/** A trace-only row keeps its answer outside the fold, so it reads like a
 *  merged reply instead of an expandable log. */
function partsRowHasDivider(row: TimelineRow): boolean {
  return rowWorkParts(row).length > 0;
}

const workedByRowKey = computed<Map<string, RowWorkedTiming>>(() => {
  const map = new Map<string, RowWorkedTiming>();
  const index = workedIndex.value;
  const locale = resolveThreadLocale(props.locale);
  for (const row of rows.value) {
    if (row.own || !row.display || !["message", "parts", "merged"].includes(row.display)) continue;
    const turnId = rowTurnId(row);
    if (!turnId) continue;
    const timing = resolveWorkedFromIndex(index, {
      turnId,
      workItemId: rowWorkItemId(row),
      activeTurnId: props.activeTurnId,
      streaming: rowStreaming(row),
      now: nowMs.value,
    });
    const label = timing.durationMs !== null
      ? formatWorkedDuration(timing.durationMs, locale, timing.running ? "running" : "completed")
      : null;
    map.set(row.key, { ...timing, label });
  }
  return map;
});

function workedForRow(row: TimelineRow): RowWorkedTiming | undefined {
  return workedByRowKey.value.get(row.key);
}

function workedLabelForRow(row: TimelineRow): string {
  const worked = workedForRow(row);
  if (worked?.label) return worked.label;
  return resolveThreadLocale(props.locale) === "zh" ? "工作过程" : "Work process";
}

function showMetaWorked(row: TimelineRow): boolean {
  if (row.own || rowWorkParts(row).length > 0) return false;
  const worked = workedForRow(row);
  return Boolean(worked && !worked.running && worked.durationMs !== null && worked.durationMs >= 1000 && worked.label);
}

function metaWorkedLabel(row: TimelineRow): string {
  return workedForRow(row)?.label ?? "";
}

const hasRunningWorked = computed(() => {
  for (const worked of workedByRowKey.value.values()) {
    if (worked.running) return true;
  }
  return false;
});
let workedTimer: ReturnType<typeof setInterval> | null = null;
function syncWorkedTimer(running: boolean): void {
  if (running) {
    nowMs.value = Date.now();
    if (!workedTimer) workedTimer = setInterval(() => { nowMs.value = Date.now(); }, 1000);
    return;
  }
  if (workedTimer) {
    clearInterval(workedTimer);
    workedTimer = null;
  }
  // The settle may land between ticks. Without this refresh the last tick's
  // clock would sit behind the settle stamp and the final duration would read
  // as still in the future.
  nowMs.value = Date.now();
}
watch(hasRunningWorked, (running) => syncWorkedTimer(running), { immediate: true });

const processExpandedOverrides = ref<Record<string, boolean>>({});
/** AUTO-017 §4/C-6: block-reason expansion (keyboard-reachable text button). */
const blockedReasonExpanded = ref<Record<string, boolean>>({});
function toggleBlockedReason(key: string): void {
  blockedReasonExpanded.value = { ...blockedReasonExpanded.value, [key]: blockedReasonExpanded.value[key] !== true };
}
const processRegionId = `thread-timeline-process-${useId().replace(/[^a-zA-Z0-9_-]/g, "_")}`;
function processRowKey(row: TimelineRow): string {
  const scopePart = props.scope ? transcriptScrollKey(props.scope.instanceId, props.scope.threadId) : "";
  return `${scopePart}\0${row.key}`;
}
/** A live plan step or running tool is still changing. A pending plan item is
 *  not active work, so it must not keep the row alive forever. */
function processHasRunningStep(row: TimelineRow): boolean {
  return rowWorkParts(row).some((part) => {
    if (part.type === "tool") return part.step.status === "running";
    if (part.type === "plan") return part.entries.some((entry) => entry.status === "in_progress");
    return false;
  });
}
function processFailedToolCount(row: TimelineRow): number {
  return rowWorkParts(row).filter((part) => part.type === "tool" && part.step.status === "error").length;
}
/** True when this row's member/turn has a real settle in the loaded timeline. */
function rowHasSettled(row: TimelineRow): boolean {
  const turnId = rowTurnId(row);
  if (!turnId) return false;
  return isWorkSettled(workedIndex.value, { turnId, workItemId: rowWorkItemId(row) ?? undefined });
}
/** A row only owns live chrome while its own turn is the one the engine is
 *  running right now. A reloaded history row, a settled turn, or a turn the
 *  reader cancelled can all keep a stale `running` tool step or `in_progress`
 *  plan entry in its parts; none of those may spin the divider or mount the
 *  ticker for a turn that is no longer running. */
function rowIsActiveTurn(row: TimelineRow): boolean {
  const turnId = rowTurnId(row);
  return Boolean(turnId) && props.activeTurnId != null && props.activeTurnId === turnId;
}
function processIsRunning(row: TimelineRow): boolean {
  if (!rowIsActiveTurn(row)) return false;
  // A real settle ends the turn even when the active pointer has not moved
  // yet: `turns.cancel` / `turn.cancelled` / `turn.settled` land before the
  // store clears its active turn.
  if (rowHasSettled(row)) return false;
  return workedForRow(row)?.running === true
    || rowStreaming(row)
    || processHasRunningStep(row);
}
/** The work process now starts folded for every row, including a live turn.
 *  The collapsed divider plus the live ticker carry the progress; the manual
 *  expansion override is the only way a row opens. */
function processDefaultExpanded(_row: TimelineRow): boolean {
  return false;
}
function processExpanded(row: TimelineRow): boolean {
  return processExpandedOverrides.value[processRowKey(row)] === true;
}
function toggleProcessRow(row: TimelineRow): void {
  processExpandedOverrides.value = {
    ...processExpandedOverrides.value,
    [processRowKey(row)]: !processExpanded(row),
  };
}
const tickerLocale = computed(() => resolveThreadLocale(props.locale));
/** Rows that carry at least one narratable work step. A merged row whose work
 *  is only narration has nothing to announce, so it must not mount a
 *  zero-height focusable ticker button. */
const tickerableRowKeys = computed(() => {
  const keys = new Set<string>();
  const locale = tickerLocale.value;
  for (const row of rows.value) {
    if (row.own || !row.display || !partsRowHasDivider(row)) continue;
    if (extractTickerEntries(rowWorkParts(row), locale).length > 0) keys.add(row.key);
  }
  return keys;
});
function processTickerVisible(row: TimelineRow): boolean {
  return !processExpanded(row) && processIsRunning(row) && tickerableRowKeys.value.has(row.key);
}
function processFailedToolLabel(row: TimelineRow): string {
  const count = processFailedToolCount(row);
  return resolveThreadLocale(props.locale) === "zh" ? `${count} 步失败` : `${count} failed`;
}
function expandProcessFromTicker(row: TimelineRow): void {
  processExpandedOverrides.value = {
    ...processExpandedOverrides.value,
    [processRowKey(row)]: true,
  };
  const key = processRowKey(row);
  void nextTick(() => {
    const buttons = scrollEl.value?.querySelectorAll<HTMLButtonElement>('[data-test="timeline-work-divider"]');
    if (!buttons) return;
    for (const button of buttons) {
      if (button.dataset.processKey === key) {
        button.focus();
        return;
      }
    }
  });
}
function processToggleLabel(row: TimelineRow): string {
  const zh = resolveThreadLocale(props.locale) === "zh";
  const duration = workedForRow(row)?.label ?? null;
  const failed = processFailedToolCount(row);
  // The visible failure badge must also be spoken, or the button announces a
  // clean fold while its own text reports failed steps.
  const details = [
    duration,
    failed > 0 ? (zh ? `含 ${failed} 步失败` : `${failed} failed`) : null,
  ].filter((part): part is string => Boolean(part)).join(zh ? "，" : ", ");
  const action = processExpanded(row)
    ? (zh ? "收起工作过程" : "Collapse work process")
    : (zh ? "展开工作过程" : "Expand work process");
  return details ? `${action}（${details}）` : action;
}

/**
 * Measure the rows that only have an estimate so far.
 *
 * Each waiting row renders a hidden mirror carrying the same text and the
 * bubble's own typography; `scrollHeight` over `lineHeight` is the real line
 * count at this width. Layout-free contexts (jsdom, a display:none pane) report
 * zero and are skipped, which keeps the estimate in place instead of asserting
 * a message is short because nothing was laid out.
 */
function measureCollapseMirrors(): void {
  const element = scrollEl.value;
  const list = element?.querySelector<HTMLElement>(".thread-timeline-list");
  if (!element || !list) return;
  const width = element.clientWidth;
  if (width <= 0) return;
  let measured = false;
  rows.value.forEach((row, index) => {
    const pending = row.collapseMeasure;
    if (!pending) return;
    const mirror = (list.children.item(index) as HTMLElement | null)
      ?.querySelector<HTMLElement>("[data-collapse-measure]");
    if (!mirror) return;
    const lineHeight = Number.parseFloat(getComputedStyle(mirror).lineHeight) || 0;
    const height = mirror.scrollHeight;
    if (!lineHeight || height <= 0) return;
    const lines = Math.round(height / lineHeight);
    rememberMeasuredUserMessage(pending.text, pending.threshold, width, lines > pending.threshold);
    measured = true;
  });
  if (measured) measuredRevision.value += 1;
}

// Pruning lives in a watcher, never inside the computed: a revision (or
// any rebuild) can make a manually expanded row short again; drop its
// stale key so a later lengthening re-collapses cleanly instead of
// resurrecting the old manual choice.
watch(rows, (built) => {
  if (expandedUserRows.value.size === 0) return;
  const stillCollapsible = new Set(built.filter((row) => row.collapsible === true).map((row) => userRowKey(row)));
  const pruned = new Set([...expandedUserRows.value].filter((key) => stillCollapsible.has(key)));
  if (pruned.size !== expandedUserRows.value.size) expandedUserRows.value = pruned;
});

function searchableRowText(row: TimelineRow): string {
  if (row.display === "message") return messageText(row.event);
  if (row.display === "merged") {
    return (row.events ?? []).filter(isRenderedMessage).map(messageText).join("\n");
  }
  return "";
}

interface FindMatch {
  rowIndex: number;
  rowKey: string;
}

/** Single normalization for every find consumer (counts, row highlights,
 *  long-message auto-expand): lowercase only in insensitive mode. */
function normalizedFindQuery(): string {
  const query = findQuery.value.trim();
  return findCaseSensitive.value ? query : query.toLowerCase();
}

/** Counted against the loaded conversation only; every occurrence is a hit, and
 *  hits inside the same message share that row's highlight. */
const findMatches = computed<FindMatch[]>(() => {
  const query = normalizedFindQuery();
  if (!query) return [];
  const matches: FindMatch[] = [];
  rows.value.forEach((row, rowIndex) => {
    const text = searchableRowText(row);
    if (!text) return;
    const haystack = findCaseSensitive.value ? text : text.toLowerCase();
    let from = 0;
    while (from <= haystack.length - query.length) {
      const at = haystack.indexOf(query, from);
      if (at < 0) break;
      matches.push({ rowIndex, rowKey: row.key });
      from = at + query.length;
    }
  });
  return matches;
});
const findActiveIndex = computed(() => findMatches.value.length
  ? Math.max(0, Math.min(findActive.value, findMatches.value.length - 1))
  : 0);
const findActiveMatch = computed(() => findMatches.value[findActiveIndex.value]);
const findMatchedRowKeys = computed(() => new Set(findMatches.value.map((match) => match.rowKey)));
const findActiveRowKey = computed(() => findActiveMatch.value?.rowKey ?? null);

function failPlugin(eventId: string): void {
  const next = new Set(failedPluginCards.value);
  next.add(eventId);
  failedPluginCards.value = next;
}
watch(() => pluginHost?.revision.value, () => { failedPluginCards.value = new Set(); });

function copyText(row: TimelineRow): string {
  const partsText = row.parts?.flatMap((part) => part.type === "markdown"
    ? [part.text]
    : part.type === "agent-message" ? [part.message.text] : []) ?? [];
  const messagesText = (row.events ?? (row.event.kind === "message" ? [row.event] : []))
    .filter(isRenderedMessage)
    .map(messageText);
  return [...partsText, ...messagesText].filter((text) => text.length > 0).join("\n\n");
}
function timeLabel(event: ThreadEvent): string {
  const date = new Date(event.createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(resolveThreadLocale(props.locale) === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date);
}
function dateTime(event: ThreadEvent): string | undefined {
  const date = new Date(event.createdAt);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
function fullTimestamp(event: ThreadEvent): string | undefined {
  return formatFullTimestamp(event.createdAt, resolveThreadLocale(props.locale));
}
/** Day dividers over the built rows (index-keyed; rows themselves are
 *  never re-shaped, so find/scroll indices cannot drift). */
const dayDividers = computed(() => computeDayDividers(
  rows.value.map((row) => ({ createdAt: row.event.createdAt })),
  resolveThreadLocale(props.locale),
));
/** Quote source for a row: own messages are excluded from `copyText`
 *  (copy is for agent text), so an own row quotes its (possibly revised)
 *  message text directly; other rows quote the same text Copy would send. */
function quoteText(row: TimelineRow): string {
  return row.own ? messageText(row.event) : copyText(row);
}

/** One-click quote of a whole row, bounded at 600 code points by
 *  buildRowQuoteText and prefixed per line with `> ` (the same shape
 *  SelectionQuoteButton.formatQuote emits): insertQuote appends the
 *  block and focuses the draft. Never reads beyond the row's text. */
function quoteRow(row: TimelineRow): void {
  const quoted = buildRowQuoteText(quoteText(row));
  if (quoted) emit("quote", `${quoted.split("\n").map((line) => `> ${line}`).join("\n")}\n\n`);
}

function distanceFromBottom(element: HTMLElement): number {
  return element.scrollHeight - element.clientHeight - element.scrollTop;
}
let scrimRaf: number | null = null;
function measureScrim(): void {
  const element = scrollEl.value;
  if (!element) {
    scrimVisible.value = false;
    return;
  }
  const distance = Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
  scrimVisible.value = distance > 2;
}
/** Coalesce resize/content observations into one frame; never a timer. */
function scheduleScrimMeasure(): void {
  if (scrimRaf !== null) return;
  scrimRaf = requestAnimationFrame(() => {
    scrimRaf = null;
    measureScrim();
  });
}
function clearJumpHideTimer(): void {
  if (!jumpHideTimer) return;
  clearTimeout(jumpHideTimer);
  jumpHideTimer = null;
}
function clearJumpIntent(): void {
  clearJumpHideTimer();
  jumpIntentVisible.value = false;
  jumpHideRemaining = JUMP_INTENT_IDLE_MS;
  jumpPointerInside = false;
  jumpFocusInside = false;
}
function suppressJumpIntent(durationMs: number, smooth = false): void {
  const now = Date.now();
  jumpSuppressDeadline = Math.max(jumpSuppressDeadline, now + durationMs);
  jumpSuppressGestureSeq = userScrollGestureSeq;
  jumpSuppressSmooth = smooth;
  jumpSuppressHardStop = now + (smooth ? JUMP_SMOOTH_HARD_CAP_MS : durationMs);
}
function jumpIntentSuppressed(now = Date.now()): boolean {
  // While a prepended page is being anchored, every frame re-syncs the
  // baseline. Any scroll event inside that window is layout movement, not
  // reader intent; a real gesture calls releasePrependAnchor() first.
  if (prependAnchor !== null) return true;
  if (now >= jumpSuppressDeadline) return false;
  // A real wheel/touch/scrollbar/key gesture after the programmatic action
  // started takes ownership back from it.
  if (userScrollGestureSeq !== jumpSuppressGestureSeq) return false;
  if (jumpSuppressSmooth) {
    // Keep a smooth jump covered until its scroll events go quiet, bounded.
    jumpSuppressDeadline = Math.min(jumpSuppressHardStop, Math.max(jumpSuppressDeadline, now + JUMP_SMOOTH_TAIL_MS));
  }
  return true;
}
function pauseJumpAutoHide(): void {
  if (!jumpHideTimer) return;
  clearJumpHideTimer();
  // Remember exactly what was left so leaving resumes the fade, not a fresh wait.
  jumpHideRemaining = Math.max(0, jumpHideDeadline - Date.now());
}
function scheduleJumpAutoHide(delay = JUMP_INTENT_IDLE_MS): void {
  clearJumpHideTimer();
  jumpHideRemaining = delay;
  if (!jumpIntentVisible.value || unread.value > 0 || jumpPointerInside || jumpFocusInside) return;
  jumpHideDeadline = Date.now() + delay;
  jumpHideTimer = setTimeout(() => {
    jumpHideTimer = null;
    if (jumpIntentVisible.value && unread.value === 0 && !jumpPointerInside && !jumpFocusInside) {
      jumpIntentVisible.value = false;
    }
  }, delay);
}
function resumeJumpAutoHide(): void {
  if (!jumpIntentVisible.value || unread.value > 0 || jumpPointerInside || jumpFocusInside) return;
  scheduleJumpAutoHide(jumpHideRemaining);
}
function onJumpPointerEnter(): void {
  jumpPointerInside = true;
  pauseJumpAutoHide();
}
function onJumpPointerLeave(): void {
  jumpPointerInside = false;
  resumeJumpAutoHide();
}
function onJumpFocusIn(): void {
  jumpFocusInside = true;
  pauseJumpAutoHide();
}
function onJumpFocusOut(): void {
  jumpFocusInside = false;
  resumeJumpAutoHide();
}
function scrollToBottom(): void {
  const element = scrollEl.value;
  if (!element) return;
  element.scrollTop = element.scrollHeight;
  lastScrollTop = element.scrollTop;
  atBottom.value = true;
  unread.value = 0;
  scrimVisible.value = false;
  clearJumpIntent();
}
function savePosition(): void {
  if (!props.scope || !scrollEl.value) return;
  const element = scrollEl.value;
  writeTranscriptScroll(props.scope.instanceId, props.scope.threadId, {
    top: element.scrollTop,
    atBottom: distanceFromBottom(element) <= 48,
  });
}
function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(savePosition, 120);
}
function onScroll(): void {
  const element = scrollEl.value;
  if (!element) return;
  const top = element.scrollTop;
  const delta = top - lastScrollTop;
  lastScrollTop = top;
  const bottom = distanceFromBottom(element) <= 48;
  atBottom.value = bottom;
  const suppressed = !bottom && jumpIntentSuppressed();
  if (bottom) {
    unread.value = 0;
    clearJumpIntent();
  } else if (suppressed) {
    // Programmatic scroll / prepend / resize reflow: keep the reading state,
    // never raise the jump disc from motion the reader did not ask for.
  } else if (delta < -JUMP_INTENT_DEAD_ZONE_PX) {
    // Scrolling back up to read is not a call to jump forward: retire the disc.
    clearJumpIntent();
  } else if (delta > JUMP_INTENT_DEAD_ZONE_PX) {
    jumpIntentVisible.value = true;
    if (unread.value > 0) clearJumpHideTimer();
    else scheduleJumpAutoHide(JUMP_INTENT_IDLE_MS);
  }
  measureScrim();
  maybeAutoLoadOlder(element);
  scheduleSave();
}
function isVisible(element: HTMLElement): boolean {
  if (element.getClientRects().length === 0) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || getComputedStyle(node).display === "none") return false;
  }
  return true;
}

function hasBlockingDialog(element: HTMLElement, eventTarget: Node | null, activeElement: Element | null): boolean {
  if (eventTarget && element.contains(eventTarget)) return false;
  if (activeElement && element.contains(activeElement)) return false;
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].some((dialog) =>
    isVisible(dialog) && !dialog.contains(element),
  );
}

function scrollToFindMatch(instant = false): void {
  if (!findOpen.value) return;  const match = findActiveMatch.value;
  // A hit inside a collapsed long user message must be truly visible:
  // expand that row first, then locate it on the next frame.
  if (match) {
    const hitRow = rows.value[match.rowIndex];
    if (hitRow && userRowCollapsed(hitRow)) {
      const next = new Set(expandedUserRows.value);
      next.add(userRowKey(hitRow));
      expandedUserRows.value = next;
      void nextTick(() => scrollToFindMatch(instant));
      return;
    }
  }
  const list = scrollEl.value?.querySelector<HTMLElement>(".thread-timeline-list");
  const row = list?.children.item(match?.rowIndex ?? -1) as HTMLElement | null;
  if (!row) return;
  const reduced = instant || (typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  suppressJumpIntent(reduced ? JUMP_PROGRAMMATIC_SUPPRESS_MS : JUMP_SMOOTH_SUPPRESS_MS, !reduced);
  row.scrollIntoView?.({ block: "center", inline: "nearest", behavior: reduced ? "auto" : "smooth" });
  scheduleSave();
}

function scheduleFindScroll(): void {
  if (findScrollTimer) clearTimeout(findScrollTimer);
  findScrollTimer = setTimeout(() => {
    findScrollTimer = null;
    scrollToFindMatch();
  }, 120);
}

function updateFindQuery(value: string): void {
  findQuery.value = value;
  findActive.value = 0;
  findLoadAwaitingQuery = null;
  scheduleFindScroll();
}

function updateFindCaseSensitive(value: boolean): void {
  if (findCaseSensitive.value === value) return;
  findCaseSensitive.value = value;
  findActive.value = 0;
  findLoadAwaitingQuery = null;
  scheduleFindScroll();
}

/** One click loads one earlier page through the existing pane path. The
 *  query stays applied; when the page lands, the prepend watcher reuses the
 *  normal find locate. No repeated scanning is implied. */
function loadOlderForFind(): void {
  if (props.loadingOlder || !props.hasMore) return;
  findLoadAwaitingQuery = normalizedFindQuery();
  emit("loadOlder");
}

function moveFind(direction: 1 | -1): void {
  const total = findMatches.value.length;
  if (total === 0) return;
  if (findScrollTimer) {
    clearTimeout(findScrollTimer);
    findScrollTimer = null;
  }
  findActive.value = (findActiveIndex.value + direction + total) % total;
  void nextTick(scrollToFindMatch);
}

function focusFindInput(): void {
  const input = findBarShell.value?.querySelector<HTMLInputElement>('[data-test="find-in-thread-input"]');
  if (!input) return;
  input.focus({ preventScroll: true });
  input.select();
}

function onFindFocusIn(event: FocusEvent): void {
  if (!findOpen.value || !(event.target instanceof Node)) return;
  if (findBarShell.value?.contains(event.target) || scrollEl.value?.contains(event.target)) return;
  closeFind(false);
}

function openFind(): void {
  if (!findOpen.value) {
    findReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    findOpen.value = true;
    document.addEventListener("keydown", onFindEscape, true);
    document.addEventListener("focusin", onFindFocusIn, true);
  }
  void nextTick(focusFindInput);
}

function closeFind(restoreFocus = true): void {
  if (!findOpen.value) return;
  findOpen.value = false;
  findLoadAwaitingQuery = null;
  findQuery.value = "";
  findCaseSensitive.value = false;
  findActive.value = 0;
  if (findScrollTimer) {
    clearTimeout(findScrollTimer);
    findScrollTimer = null;
  }
  document.removeEventListener("keydown", onFindEscape, true);
  document.removeEventListener("focusin", onFindFocusIn, true);
  const previous = findReturnFocus;
  findReturnFocus = null;
  if (restoreFocus && previous) {
    void nextTick(() => {
      if (previous.isConnected) previous.focus({ preventScroll: true });
    });
  }
}

function onFindEscape(event: KeyboardEvent): void {
  if (!findOpen.value || event.key !== "Escape" || event.defaultPrevented
    || event.isComposing || event.keyCode === 229) return;
  if (modalLayers.value.length > 0) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  closeFind(true);
}

/** Ctrl/Cmd+F owns a text field only when it belongs to this find bar. Editors,
 *  terminals, form fields and other panes keep the browser/editor shortcut. */
function editingSurface(element: Element | null, active: HTMLElement | null, ownedSurfaces = false): boolean {
  const common = "input, textarea, select, [role='textbox'], [contenteditable]:not([contenteditable='false'])";
  return Boolean(element?.closest(common)
    || active?.closest(common)
    || active?.isContentEditable
    || (ownedSurfaces && (element?.closest(".cm-editor, .xterm, .file-viewer")
      || active?.closest(".cm-editor, .xterm, .file-viewer"))));
}

function onTimelineKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const findShortcut = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
    && event.key.toLowerCase() === "f";
  const endShortcut = event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
    && event.key === "End";
  if (!findShortcut && !endShortcut) return;

  const element = scrollEl.value;
  if (!element || !isVisible(element)) return;

  const target = event.target instanceof Node ? event.target : null;
  const targetElement = event.target instanceof Element ? event.target : target?.parentElement ?? null;
  const active = document.activeElement as HTMLElement | null;
  const insideFindBar = Boolean(targetElement?.closest(".find-in-thread-bar"));

  if (findShortcut) {
    if (modalLayers.value.length > 0) return;
    if (findOpen.value && insideFindBar) {
      event.preventDefault();
      void nextTick(focusFindInput);
      return;
    }
    if (editingSurface(targetElement ?? active, active, true)) return;
  } else if (editingSurface(targetElement ?? active, active)) {
    // Ctrl+End keeps its older editing guard: typed fields and editors own it.
    return;
  }

  const targetInside = Boolean(target && element.contains(target));
  const ownPane = element.closest(".thread-pane");
  const targetPane = targetElement?.closest(".thread-pane") ?? null;
  const targetTimeline = targetElement?.closest(".thread-timeline") ?? null;
  if (!targetInside && targetTimeline && targetTimeline !== element) return;
  if (!targetInside && targetPane && targetPane !== ownPane) return;

  const workbenchPane = element.closest(".workbench-pane");
  const paneActive = props.shortcutActive ?? (workbenchPane ? workbenchPane.classList.contains("focused") : true);
  if (props.shortcutActive === false) return;
  if (!targetInside && !paneActive && props.shortcutActive !== true) return;
  if (workbenchPane && !paneActive && props.shortcutActive !== true) return;
  if (hasBlockingDialog(element, target, active)) return;

  event.preventDefault();
  if (findShortcut) {
    // FileViewer also listens on window; this pane owns the key while focus is here.
    event.stopPropagation();
    openFind();
    return;
  }
  jumpLatest();
}
/** Record the first row straddling the top edge, so a prepend can put it back. */
function capturePrependAnchor(): void {
  const element = scrollEl.value;
  const list = element?.querySelector<HTMLElement>(".thread-timeline-list");
  if (!element || !list) { prependAnchor = null; return; }
  const top = element.getBoundingClientRect().top;
  // The first row that starts below the edge, not the one straddling it: a row
  // cut by the edge is the seam itself, and a prepended page can merge into it
  // and change its height. Only content above the anchor may move.
  const rows = [...list.children] as HTMLElement[];
  const row = rows.find((child) => child.getBoundingClientRect().top >= top) ?? rows[0];
  const seq = row?.getAttribute("data-event-seq") ?? "";
  prependAnchor = row && seq ? { seq, offset: row.getBoundingClientRect().top - top } : null;
}
/** Put that row back where it was, and keep doing it while the page lays out.
 *  A prepended page settles over several frames (markdown chunks, avatars,
 *  images), so the offset is re-applied for a short window instead of once. */
const PREPEND_ANCHOR_WINDOW_MS = 900;
function settlePrependAnchor(): void {
  if (anchorFrame !== null) { cancelAnimationFrame(anchorFrame); anchorFrame = null; }
  if (!prependAnchor) return;
  const deadline = performance.now() + PREPEND_ANCHOR_WINDOW_MS;
  const step = (): void => {
    anchorFrame = null;
    const element = scrollEl.value;
    const list = element?.querySelector<HTMLElement>(".thread-timeline-list");
    const anchor = prependAnchor;
    if (!element || !list || !anchor) return;
    const top = element.getBoundingClientRect().top;
    const row = [...list.children]
      .find((child) => child.getAttribute("data-event-seq") === anchor.seq) as HTMLElement | undefined;
    if (row) {
      const drift = (row.getBoundingClientRect().top - top) - anchor.offset;
      if (Math.abs(drift) >= 0.5) element.scrollTop += drift;
    }
    // Sync every frame, drift or not: layout growth and the anchor's own
    // compensation are one motion, never a reader scroll delta.
    lastScrollTop = element.scrollTop;
    if (performance.now() >= deadline) { prependAnchor = null; return; }
    anchorFrame = requestAnimationFrame(step);
  };
  step();
}
function onLoadOlder(fromAutoLoad = false): void {
  // The ordinary top entry starts a pagination of its own: any find-bar
  // intent still awaiting a landing must not hijack this load's scroll.
  // The automatic top edge never steals that intent either — it fires while
  // the reader is scrolling, not while the find bar asked for another page.
  if (!fromAutoLoad) findLoadAwaitingQuery = null;
  capturePrependAnchor();
  emit("loadOlder");
}

/** How close to the top edge starts pulling the next round. */
const AUTO_LOAD_TOP_PX = 240;
/** Chained automatic loads allowed before the reader has to gesture again. */
const AUTO_LOAD_MAX_CHAIN = 3;
let autoLoadChain = 0;
/** Only a gesture proves the reader is scrolling. Programmatic scrolls (the
 *  open position, the prepend anchor, browser scroll anchoring) all look the
 *  same to a scroll event, and treating them as intent pulled a round the
 *  reader never asked for. */
let readerScrolled = false;
/** Drop any pending prepend compensation. A reader gesture owns the viewport
 *  from that moment: a frame still pulling `scrollTop` back to the anchor would
 *  cancel their scroll outright. */
function releasePrependAnchor(): void {
  const hadActiveAnchor = prependAnchor !== null || anchorFrame !== null;
  if (anchorFrame !== null) {
    cancelAnimationFrame(anchorFrame);
    anchorFrame = null;
  }
  prependAnchor = null;
  // Re-base only when an unfinished anchor actually moved the viewport.
  // An ordinary wheel/touch/pointer/key gesture has no anchor to drop, and
  // re-basing here would erase the delta before onScroll sees it.
  if (hadActiveAnchor && scrollEl.value) lastScrollTop = scrollEl.value.scrollTop;
}
/** A real gesture re-arms the chain; a prepend that anchors the viewport
 *  further down would otherwise disable auto-load until the next page turn. */
function armAutoLoad(): void {
  releasePrependAnchor();
  readerScrolled = true;
  autoLoadChain = 0;
  userScrollGestureSeq += 1;
}
function maybeAutoLoadOlder(element: HTMLElement): void {
  if (!props.hasMore || props.loadingOlder || props.loading) return;
  if (!readerScrolled) return;
  if (autoLoadChain >= AUTO_LOAD_MAX_CHAIN) return;
  if (element.scrollTop > AUTO_LOAD_TOP_PX) return;
  autoLoadChain += 1;
  onLoadOlder(true);
}
function jumpLatest(): void {
  scrollToBottom();
  scheduleSave();
}

function restorePosition(): void {
  const token = ++restoreToken;
  // A freshly opened pane has no reader intent yet; the browser's own scroll
  // anchoring around the first paint must not read as one.
  readerScrolled = false;
  void nextTick(() => {
    if (token !== restoreToken || !scrollEl.value) return;
    const saved = props.scope ? readTranscriptScroll(props.scope.instanceId, props.scope.threadId) : null;
    if (!saved || saved.atBottom) {
      scrollToBottom();
      return;
    }
    suppressJumpIntent(JUMP_PROGRAMMATIC_SUPPRESS_MS);
    scrollEl.value.scrollTop = Math.min(saved.top, Math.max(0, scrollEl.value.scrollHeight - scrollEl.value.clientHeight));
    lastScrollTop = scrollEl.value.scrollTop;
    atBottom.value = distanceFromBottom(scrollEl.value) <= 48;
    unread.value = 0;
    clearJumpIntent();
    measureScrim();
    scheduleScrimMeasure();
  });
}

watch(
  () => props.events,
  (events) => {
    const previous = previousEvents;
    previousEvents = events;
    const previousIds = new Set(previous.map((event) => event.id));
    const prepended = previous.length > 0 && events.length > previous.length && events[0]?.id !== previous[0]?.id;
    void nextTick(() => {
      const element = scrollEl.value;
      if (!element) return;
      measureScrim();
      if (prepended) {
        // Only the find bar's own load-earlier landing may steal the scroll,
        // and only when that same query gained a hit in the new page. Jump
        // directly (instant) so Chromium's scroll anchoring on a newly
        // prepended page cannot overshoot a smooth scroll off-viewport.
        const locateFindHit = findOpen.value && findLoadAwaitingQuery !== null
          && findLoadAwaitingQuery === normalizedFindQuery()
          && findMatches.value.length > 0;
        findLoadAwaitingQuery = null;
        if (locateFindHit) {
          prependAnchor = null;
          scrollToFindMatch(true);
          return;
        }
        settlePrependAnchor();
        scheduleScrimMeasure();
        scheduleSave();
        return;
      }
      const appended = events.filter((event) => !previousIds.has(event.id));
      if (appended.length === 0) return;
      if (atBottom.value) scrollToBottom();
      else {
        // The label counts messages, not trace frames: a long tool/reasoning
        // stream must not claim it added dozens of unread messages.
        const appendedMessages = appended.filter((event) => event.kind === "message").length;
        unread.value = Math.min(99, unread.value + appendedMessages);
      }
      scheduleSave();
    });
  },
  { flush: "post" },
);
watch(
  () => modalLayers.value.length,
  (count) => { if (count > 0) closeFind(false); },
);
watch(
  () => [props.scope?.instanceId, props.scope?.threadId],
  (_next, previous) => {
    closeFind(false);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const [oldInstanceId, oldThreadId] = previous ?? [];
    if (oldInstanceId && oldThreadId && scrollEl.value) {
      writeTranscriptScroll(oldInstanceId, oldThreadId, {
        top: scrollEl.value.scrollTop,
        atBottom: distanceFromBottom(scrollEl.value) <= 48,
      });
    }
    previousEvents = [...props.events];
    prependAnchor = null;
    unread.value = 0;
    atBottom.value = true;
    lastScrollTop = 0;
    scrimVisible.value = false;
    clearJumpIntent();
    processExpandedOverrides.value = {};
    restorePosition();
  },
);
let collapseRaf: number | null = null;
function scheduleCollapseMeasure(): void {
  if (collapseRaf !== null) return;
  collapseRaf = requestAnimationFrame(() => {
    collapseRaf = null;
    measureCollapseMirrors();
  });
}
/** Re-wrapping at another width can change a message's line count, so a width
 *  change re-asks every row. */
let widthObserver: ResizeObserver | null = null;
let observedWidth = 0;
let observedHeight = 0;
function onTimelineResize(): void {
  // Height/width reflow can clamp scrollTop on its own; never read that as intent.
  suppressJumpIntent(JUMP_RESIZE_SUPPRESS_MS);
  scheduleScrimMeasure();
}
function observeWidth(): void {
  const element = scrollEl.value;
  if (!element || typeof ResizeObserver === "undefined") return;
  observedWidth = element.clientWidth;
  observedHeight = element.clientHeight;
  widthObserver?.disconnect();
  widthObserver = new ResizeObserver(() => {
    scheduleScrimMeasure();
    const target = scrollEl.value;
    if (!target) return;
    const width = target.clientWidth;
    const height = target.clientHeight;
    if (width === observedWidth && height === observedHeight) return;
    const widthChanged = width !== observedWidth;
    observedWidth = width;
    observedHeight = height;
    suppressJumpIntent(JUMP_RESIZE_SUPPRESS_MS);
    if (!widthChanged) return;
    measuredRevision.value += 1;
    scheduleCollapseMeasure();
  });
  widthObserver.observe(element);
  if (rowsEl.value) widthObserver.observe(rowsEl.value);
}
watch(rowsEl, (next, previous) => {
  if (!widthObserver) return;
  if (previous) widthObserver.unobserve(previous);
  if (next) widthObserver.observe(next);
});

onMounted(() => {
  restorePosition();
  measureScrim();
  scheduleCollapseMeasure();
  observeWidth();
  window.addEventListener("resize", onTimelineResize);
  document.addEventListener("keydown", onTimelineKeydown);
});
watch(rows, () => { scheduleCollapseMeasure(); });
onBeforeUnmount(() => {
  closeFind(false);
  if (workedTimer) { clearInterval(workedTimer); workedTimer = null; }
  widthObserver?.disconnect();
  widthObserver = null;
  window.removeEventListener("resize", onTimelineResize);
  if (collapseRaf !== null) { cancelAnimationFrame(collapseRaf); collapseRaf = null; }
  if (scrimRaf !== null) { cancelAnimationFrame(scrimRaf); scrimRaf = null; }
  releasePrependAnchor();
  document.removeEventListener("keydown", onFindEscape, true);
  document.removeEventListener("focusin", onFindFocusIn, true);
  document.removeEventListener("keydown", onTimelineKeydown);
  if (saveTimer) clearTimeout(saveTimer);
  if (findScrollTimer) clearTimeout(findScrollTimer);
  clearJumpHideTimer();
  savePosition();
});
</script>

<template>
  <div class="thread-timeline-shell">
    <section ref="scrollEl" class="thread-timeline" data-test="thread-timeline" aria-live="polite" @scroll="onScroll"
      @wheel.passive="armAutoLoad" @touchstart.passive="armAutoLoad" @pointerdown="armAutoLoad" @keydown="armAutoLoad">
      <div v-if="findOpen" class="find-in-thread-spacer" aria-hidden="true" />
      <PluginSlot name="timeline.before" :context="{ scope, thread, threadId: events[0]?.threadId }" />
      <div v-if="hasMore || loadingOlder" class="thread-timeline-older-row" data-test="thread-timeline-older-row">
        <button
          type="button"
          class="thread-timeline-older"
          data-test="thread-timeline-older"
          :disabled="loadingOlder"
          :aria-busy="loadingOlder"
          @click="onLoadOlder()"
        >{{ loadingOlder ? t('loading') : t('loadEarlier') }}</button>
      </div>

      <div v-if="loading && events.length === 0" class="thread-timeline-empty" data-test="thread-timeline-loading">
        {{ t('loading') }}
      </div>
      <div v-else-if="rows.length === 0 && !notices?.length" class="thread-timeline-empty" data-test="thread-timeline-empty">
        {{ t('noMessages') }}
      </div>

      <ol v-if="rows.length > 0" ref="rowsEl" class="thread-timeline-list">
        <li
          v-for="(row, index) in rows"
          :key="row.key"
          :data-event-id="row.event.id"
          :data-event-seq="row.event.seq"
          :data-find-match="findMatchedRowKeys.has(row.key) ? 'true' : undefined"
          :data-find-active="findActiveRowKey === row.key ? 'true' : undefined"
          :class="{ 'find-match': findMatchedRowKeys.has(row.key), 'find-active': findActiveRowKey === row.key }"
        >
          <div
            v-if="dayDividers.get(index)"
            class="timeline-day-divider"
            data-test="timeline-day-divider"
            role="separator"
            :aria-label="dayDividers.get(index)"
          ><span>{{ dayDividers.get(index) }}</span></div>
          <PluginTimelineCard
            v-if="row.card"
            :host="pluginHost!"
            :card="row.card"
            :context="row.context"
            @fallback="failPlugin(row.event.id)"
          />
          <PluginSlot v-else :name="row.kind" message :context="row.context">
            <TranscriptRow
              v-if="row.display === 'message' || row.display === 'parts' || row.display === 'merged'"
              :data-test="row.own ? 'timeline-user-message' : 'timeline-agent-reply'"
              :row-id="row.event.id"
              :driver="driverForEvent(row.event)"
              :speaker="row.own ? undefined : nameForEvent(row.event)"
              :speaker-clickable="adapter.kind !== 'session' && !row.own && !!row.event.turnId"
              :own="row.own === true"
              :hide-identity-on-mobile="adapter.kind === 'session' || adapter.kind === 'direct'"
              @speaker-click="emit('trace', row.event.turnId!)"
            >
              <template v-if="!row.own && adapter.kind !== 'session'" #avatar>
                <BotAvatar :avatar="avatarForEvent(row.event)" :driver="driverForEvent(row.event)" :name="nameForEvent(row.event)" :size="28" static />
              </template>
              <div
                v-if="row.own"
                class="timeline-user-bubble relative min-w-0 max-w-full rounded-2xl rounded-br-[4px] border border-accent/20 bg-accent-soft px-3.5 py-2 text-sm leading-[1.6] text-fg shadow-press"
                data-test="timeline-user-bubble"
              >
                <span
                  v-if="row.fromLead === true"
                  class="timeline-from-lead"
                  data-test="team-from-lead-marker"
                >{{ String(locale ?? '').toLowerCase().startsWith('zh') ? '来自 Lead' : 'From Lead' }}</span>
                <template v-if="row.own && row.schedulerSourced === true">
                  <button
                    v-if="canOpenScheduled"
                    type="button"
                    class="timeline-scheduler-origin"
                    data-test="timeline-scheduler-origin"
                    :aria-label="t('schedulerOriginOpen')"
                    :title="t('schedulerOriginOpen')"
                    @click.stop="emit('open-scheduled')"
                  ><CalendarClock :size="12" aria-hidden="true" />{{ t('schedulerOrigin') }}</button>
                  <span
                    v-else
                    class="timeline-scheduler-origin"
                    data-test="timeline-scheduler-origin"
                    :title="t('schedulerOriginTitle')"
                  ><CalendarClock :size="12" aria-hidden="true" />{{ t('schedulerOrigin') }}</span>
                </template>
                <div
                  v-if="row.collapseMeasure"
                  class="timeline-user-measure"
                  data-collapse-measure
                  aria-hidden="true"
                >{{ row.collapseMeasure.text }}</div>
                <div
                  class="timeline-user-body"
                  data-test="timeline-user-body"
                  :class="{ 'is-collapsed': userRowCollapsed(row) }"
                  :style="userRowCollapsed(row) ? { '--timeline-user-clamp': String(collapsedVisualLines(row.schedulerSourced === true)) } : undefined"
                >
                  <StreamMarkdown :text="messageText(row.event)" :streaming="streaming(row.event, events.indexOf(row.event))" />
                </div>
                <button
                  v-if="row.collapsible === true"
                  type="button"
                  class="timeline-user-toggle"
                  data-test="timeline-user-collapse-toggle"
                  :aria-expanded="!userRowCollapsed(row)"
                  @click.stop="toggleUserRow(row)"
                >
                  <span>{{ userRowCollapsed(row) ? t('showMoreMessage') : t('showLessMessage') }}</span>
                  <ChevronDown v-if="userRowCollapsed(row)" :size="13" aria-hidden="true" />
                  <ChevronUp v-else :size="13" aria-hidden="true" />
                </button>
              </div>
              <template v-if="!row.own && row.display === 'parts'">
                <div
                  v-if="workedForRow(row)?.running && workedForRow(row)?.label && !partsRowHasDivider(row)"
                  class="timeline-work-live"
                  data-test="timeline-worked-live"
                >
                  <span class="timeline-work-live-label" data-test="timeline-worked-label">{{ workedForRow(row)?.label }}</span>
                </div>
                <template v-if="partsRowHasDivider(row)">
                  <button
                    type="button"
                    class="timeline-work-divider hover:bg-fg/5"
                    :class="{ 'is-live': processIsRunning(row) }"
                    data-test="timeline-work-divider"
                    :data-process-key="processRowKey(row)"
                    :data-state="processIsRunning(row) ? 'running' : 'completed'"
                    :aria-expanded="processExpanded(row)"
                    :aria-controls="processExpanded(row) ? `${processRegionId}-${row.event.id}` : undefined"
                    :aria-label="processToggleLabel(row)"
                    @click.stop="toggleProcessRow(row)"
                  >
                    <span
                      v-if="processIsRunning(row)"
                      class="timeline-work-status-dot"
                      :class="{ 'is-running': processIsRunning(row) }"
                      data-test="timeline-work-status-dot"
                      aria-hidden="true"
                    />
                    <span class="timeline-work-divider-label" data-test="timeline-worked-label">{{ workedLabelForRow(row) }}</span>
                    <span
                      v-if="processFailedToolCount(row) > 0"
                      class="timeline-work-failed"
                      data-test="timeline-work-failed"
                    ><AlertTriangle :size="11" aria-hidden="true" />{{ processFailedToolLabel(row) }}</span>
                    <ChevronDown :size="13" class="timeline-work-chevron" :class="{ 'is-expanded': processExpanded(row) }" aria-hidden="true" />
                  </button>
                  <Transition name="work-ticker-fold">
                    <WorkProcessTicker
                      v-if="processTickerVisible(row)"
                      :parts="rowWorkParts(row)"
                      :locale="tickerLocale"
                      @expand="expandProcessFromTicker(row)"
                    />
                  </Transition>
                  <Transition name="timeline-work-fold">
                    <div
                      v-show="processExpanded(row)"
                      :id="`${processRegionId}-${row.event.id}`"
                      class="timeline-work-process"
                      data-test="timeline-work-process"
                      :inert="processExpanded(row) ? undefined : true"
                      :aria-hidden="processExpanded(row) ? undefined : 'true'"
                    >
                      <div class="timeline-work-fold-inner">
                        <TurnParts :parts="splitRowParts(row.parts ?? []).work" />
                      </div>
                    </div>
                  </Transition>
                  <div class="timeline-agent-body" data-test="timeline-agent-body">
                    <TurnParts :parts="rowReplyParts(row)" />
                  </div>
                </template>
                <TurnParts v-else :parts="row.parts ?? []" />
              </template>
              <template v-else-if="!row.own && row.display === 'message'">
                <div
                  v-if="workedForRow(row)?.running && workedForRow(row)?.label"
                  class="timeline-work-live"
                  data-test="timeline-worked-live"
                >
                  <span class="timeline-work-live-label" data-test="timeline-worked-label">{{ workedForRow(row)?.label }}</span>
                </div>
                <StreamMarkdown :text="messageText(row.event)" :streaming="streaming(row.event, events.indexOf(row.event))" />
              </template>
              <template v-else-if="!row.own && row.display === 'merged'">
                <template v-if="rowWorkParts(row).length">
                  <button
                    type="button"
                    class="timeline-work-divider hover:bg-fg/5"
                    :class="{ 'is-live': processIsRunning(row) }"
                    data-test="timeline-work-divider"
                    :data-process-key="processRowKey(row)"
                    :data-state="processIsRunning(row) ? 'running' : 'completed'"
                    :aria-expanded="processExpanded(row)"
                    :aria-controls="processExpanded(row) ? `${processRegionId}-${row.event.id}` : undefined"
                    :aria-label="processToggleLabel(row)"
                    @click.stop="toggleProcessRow(row)"
                  >
                    <span
                      v-if="processIsRunning(row)"
                      class="timeline-work-status-dot"
                      :class="{ 'is-running': processIsRunning(row) }"
                      data-test="timeline-work-status-dot"
                      aria-hidden="true"
                    />
                    <span class="timeline-work-divider-label" data-test="timeline-worked-label">{{ workedLabelForRow(row) }}</span>
                    <span
                      v-if="processFailedToolCount(row) > 0"
                      class="timeline-work-failed"
                      data-test="timeline-work-failed"
                    ><AlertTriangle :size="11" aria-hidden="true" />{{ processFailedToolLabel(row) }}</span>
                    <ChevronDown :size="13" class="timeline-work-chevron" :class="{ 'is-expanded': processExpanded(row) }" aria-hidden="true" />
                  </button>
                  <Transition name="work-ticker-fold">
                    <WorkProcessTicker
                      v-if="processTickerVisible(row)"
                      :parts="rowWorkParts(row)"
                      :locale="tickerLocale"
                      @expand="expandProcessFromTicker(row)"
                    />
                  </Transition>
                  <Transition name="timeline-work-fold">
                    <div
                      v-show="processExpanded(row)"
                      :id="`${processRegionId}-${row.event.id}`"
                      class="timeline-work-process"
                      data-test="timeline-work-process"
                      :inert="processExpanded(row) ? undefined : true"
                      :aria-hidden="processExpanded(row) ? undefined : 'true'"
                    >
                      <div class="timeline-work-fold-inner">
                        <PluginSlot
                          name="trace"
                          message
                          :context="contextFor(row.events?.[0] ?? row.event)"
                        >
                          <TurnParts :parts="rowWorkParts(row)" />
                        </PluginSlot>
                      </div>
                    </div>
                  </Transition>
                </template>
                <div v-if="rowReplyParts(row).length" class="timeline-agent-body" data-test="timeline-agent-body">
                  <TurnParts :parts="rowReplyParts(row)" />
                </div>
                <StreamMarkdown
                  v-for="event in (row.events ?? []).filter(isRenderedMessage)"
                  :key="event.id"
                  class="timeline-agent-message"
                  :text="messageText(event)"
                  :streaming="streaming(event, events.indexOf(event))"
                />
              </template>
              <template #meta>
                <div
                  class="timeline-meta flex items-center text-fg-muted"
                  :class="row.own ? 'flex-row-reverse' : ''"
                  data-test="timeline-meta"
                >
                  <time
                    data-test="timeline-meta-time"
                    class="shrink-0 whitespace-nowrap font-mono text-xs tabular-nums"
                    :datetime="dateTime(row.event)"
                    :title="fullTimestamp(row.event)"
                  >{{ timeLabel(row.event) }}</time>
                  <span
                    v-if="showMetaWorked(row)"
                    class="timeline-meta-worked tabular-nums"
                    data-test="timeline-meta-worked"
                  >{{ metaWorkedLabel(row) }}</span>
                  <span
                    v-if="row.edited"
                    data-test="timeline-message-edited"
                    class="mx-1 shrink-0 whitespace-nowrap text-xs text-fg-muted"
                  >{{ t('messageEdited') }}</span>
                  <PluginSlot
                    v-for="event in row.events ?? [row.event]"
                    :key="`actions:${event.id}`"
                    name="timeline.message-actions"
                    :context="row.events ? contextFor(event) : row.context"
                  />
                  <div class="timeline-meta-actions flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100 motion-reduce:transition-none">
                    <button
                      v-if="!row.own && row.event.turnId"
                      type="button"
                      class="timeline-meta-action grid place-items-center border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      data-test="timeline-trace"
                      :title="t('trace')"
                      :aria-label="t('trace')"
                      @click="emit('trace', row.event.turnId!)"
                    ><Activity :size="14" /></button>
                    <button
                      type="button"
                      class="timeline-meta-action grid place-items-center border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      data-test="timeline-fork"
                      :title="t('forkFromHere')"
                      :aria-label="t('forkFromHere')"
                      @click="emit('fork', { eventId: row.event.id, seq: row.event.seq })"
                    ><GitFork :size="14" /></button>
                    <!-- No @click here on purpose: TranscriptRow captures this
                         button's click at the row root and performs the copy
                         with its own clipboard fallback + feedback state. -->
                    <button
                      v-if="copyText(row)"
                      type="button"
                      class="timeline-meta-action grid place-items-center border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      data-test="timeline-copy"
                      :title="t('copySelection')"
                      :aria-label="t('copySelection')"
                    ><Copy :size="14" /></button>
                    <button
                      v-if="canQuote && buildRowQuoteText(quoteText(row))"
                      type="button"
                      class="timeline-meta-action grid place-items-center border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      data-test="timeline-quote"
                      :title="t('quoteMessage')"
                      :aria-label="t('quoteMessage')"
                      @click="quoteRow(row)"
                    ><Quote :size="14" /></button>
                  </div>
                </div>
              </template>
            </TranscriptRow>
            <div
              v-if="dispatchEntriesForRow(row).length"
              class="timeline-dispatch-list"
              data-test="timeline-dispatch-list"
            >
              <TeamDispatchReceipt
                v-for="entry in dispatchEntriesForRow(row)"
                :key="entry.key"
                :dispatch="entry.dispatch"
                :member="entry.dispatch ? memberById.get(entry.dispatch.memberThreadId) ?? null : null"
                :locale="locale"
                @inspect="emit('inspect-dispatch', $event)"
              />
            </div>
            <AgentSwitchDivider
              v-else-if="row.display === 'switch' && switchTarget(row.event)"
              :to="switchTarget(row.event)!"
              :from="switchFrom(row.event)"
              :owner-instance-id="scope?.instanceId"
              :instance-name="instanceName"
              :pending="pendingFor(row)"
              compact
              @cancel="cancelPendingSwitch"
            />
            <div
              v-else-if="row.display === 'question-closed' && row.closed"
              class="thread-event thread-event-question-closed"
              :data-test="`thread-interaction-${row.closed.status}`"
              :data-interaction-id="row.closed.id"
              role="status"
            >
              <Check :size="15" class="shrink-0" aria-hidden="true" />
              <span>{{ t(CLOSED_QUESTION_LABEL[row.closed.status]) }}</span>
            </div>
            <div
              v-else-if="row.display === 'auto-review-blocked'"
              class="thread-event-auto-blocked"
              data-test="thread-auto-review-blocked"
              role="status"
            >
              <Sparkles :size="14" class="shrink-0" aria-hidden="true" />
              <span class="thread-event-auto-blocked-text">{{ autoReviewCardCopy(tickerLocale).blockedLine }}<span v-if="(row.blockedCount ?? 1) > 1"> ×{{ row.blockedCount }}</span></span>
              <template v-if="row.blockedReason">
                <button
                  type="button"
                  class="thread-event-auto-blocked-toggle"
                  :data-test="`thread-auto-review-blocked-toggle-${row.key}`"
                  :aria-expanded="blockedReasonExpanded[row.key] === true"
                  @click="toggleBlockedReason(row.key)"
                >{{ blockedReasonExpanded[row.key] ? autoReviewCardCopy(tickerLocale).hideReason : autoReviewCardCopy(tickerLocale).viewReason }}</button>
                <span v-if="blockedReasonExpanded[row.key]" class="thread-event-auto-blocked-reason" :data-test="`thread-auto-review-blocked-reason-${row.key}`">{{ row.blockedReason }}</span>
              </template>
            </div>
            <div v-else-if="row.display === 'failure'" class="thread-event-failure" data-test="thread-event-failed" role="alert">
              <TriangleAlert :size="15" class="shrink-0" aria-hidden="true" />
              <span class="thread-event-failure-text">{{ failureText(row.event) }}</span>
              <button
                v-if="row.retryDraft"
                type="button"
                class="thread-event-retry"
                data-test="thread-failed-retry"
                :disabled="failureRetryBusy(row.event)"
                :aria-label="failureRetryBusy(row.event) ? t('retryingTurn') : t('retryTurn')"
                @click="retryFailedTurn(row.event, row.retryDraft)"
              >
                <RotateCw :size="14" class="shrink-0" aria-hidden="true" />
                <span>{{ failureRetryBusy(row.event) ? t('retryingTurn') : t('retryTurn') }}</span>
              </button>
            </div>
            <details v-else-if="row.display === 'summary'" class="thread-event" data-test="thread-event">
              <summary class="thread-event-summary">
                <span class="thread-event-kind">{{ row.event.kind }}</span>
                <span class="thread-event-title">{{ eventSummary(row.event) }}</span>
                <span class="thread-event-seq">#{{ row.event.seq }}</span>
              </summary>
              <pre class="thread-event-payload">{{ detail(row.event) }}</pre>
            </details>
          </PluginSlot>
        </li>
      </ol>
      <div
        v-if="unlinkedDispatches.length"
        class="timeline-dispatch-list is-detached"
        data-test="timeline-dispatch-list"
      >
        <TeamDispatchReceipt
          v-for="dispatch in unlinkedDispatches"
          :key="dispatch.id"
          :dispatch="dispatch"
          :member="memberById.get(dispatch.memberThreadId) ?? null"
          :locale="locale"
          @inspect="emit('inspect-dispatch', $event)"
        />
      </div>
      <div v-if="pendingFallback" class="thread-timeline-pending" data-test="timeline-pending-switch">
        <AgentSwitchDivider
          :to="pendingFallback.target"
          :owner-instance-id="scope?.instanceId"
          :instance-name="instanceName"
          :pending="{ revision: pendingFallback.revision, busy: pendingFallback.busy, running: pendingFallback.running }"
          compact
          @cancel="cancelPendingSwitch"
        />
      </div>

      <ul v-if="notices?.length" class="thread-command-notices" data-test="thread-command-replies">
        <li v-for="notice in notices" :key="notice.id" class="thread-command-notice" data-test="thread-command-reply">
          <span class="thread-command-notice-label">{{ t('commandResult') }}</span>
          <StreamMarkdown :text="notice.text" />
        </li>
      </ul>
      <PluginSlot name="timeline.after" :context="{ scope, thread, threadId: events[0]?.threadId }" />
      <PluginSlot name="timeline.footer" :context="{ scope, thread, threadId: events[0]?.threadId }" />
    </section>
    <div v-if="findOpen" ref="findBarShell" class="find-in-thread-slot">
      <FindInThreadBar
        :query="findQuery"
        :case-sensitive="findCaseSensitive"
        :match-count="findMatches.length"
        :active-index="findActiveIndex"
        :has-more="hasMore"
        :loading-older="loadingOlder"
        :locale="locale"
        @update:query="updateFindQuery"
        @update:case-sensitive="updateFindCaseSensitive"
        @previous="moveFind(-1)"
        @next="moveFind(1)"
        @load-older="loadOlderForFind"
        @close="closeFind(true)"
      />
    </div>
    <SelectionQuoteButton :container="scrollEl" :locale="locale" @quote="emit('quote', $event)" />
    <TranscriptJumpLatest
      :visible="jumpLatestVisible"
      :scrim-visible="scrimVisible"
      :unread="unread"
      @jump="jumpLatest"
      @pointer-enter="onJumpPointerEnter"
      @pointer-leave="onJumpPointerLeave"
      @focus="onJumpFocusIn"
      @blur="onJumpFocusOut"
    />
  </div>
</template>

<style scoped>
.thread-timeline-shell { position: relative; display: flex; flex: 1 1 auto; min-height: 0; height: 100%; flex-direction: column; }
.find-in-thread-slot { display: contents; }
.find-in-thread-spacer { display: none; }
@media (max-width: 640px) {
  .find-in-thread-spacer {
    display: block;
    height: 3rem;
    pointer-events: none;
    animation: find-in-thread-spacer-in 180ms var(--ease, ease-out);
  }
}
@keyframes find-in-thread-spacer-in {
  from { height: 0; }
  to { height: 3rem; }
}
@media (prefers-reduced-motion: reduce) {
  .find-in-thread-spacer { animation: none; }
}
.thread-timeline {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 1rem 0.75rem 0.75rem;
  padding-top: calc(1rem + var(--mobile-bar-inset, 0px));
  display: grid;
  align-content: start;
  gap: 0.75rem;
  overscroll-behavior: contain;
  /* Prepend compensation is explicit (the anchor row's offset is re-applied).
     Leaving the browser's own anchoring on would compensate a second time and
     move the row the reader was looking at. */
  overflow-anchor: none;
}
.thread-timeline-pending {
  width: 100%;
  max-width: 57.125rem;
  margin: 0 auto;
  padding: 0 0.25rem;
}
.thread-timeline-list {
  list-style: none;
  width: 100%;
  max-width: 57.125rem;
  margin: 0 auto;
  padding: 0;
  display: grid;
  gap: 0.75rem;
}
.thread-timeline-list > li {
  border-radius: 0.75rem;
  transition: background-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.thread-timeline-list > li.find-match {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warning) 38%, transparent);
}
.thread-timeline-list > li.find-active {
  background: color-mix(in srgb, var(--warning) 5%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warning) 60%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .thread-timeline-list > li { transition: none; }
}
.thread-timeline-older-row {
  display: flex;
  justify-content: center;
  padding: 0.125rem 0 0.25rem;
}
.thread-timeline-older {
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.125rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.25rem;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease;
}
.thread-timeline-older:hover { color: var(--fg); background: var(--fill-hover); }
.thread-timeline-older:disabled { cursor: default; opacity: 0.65; }
.thread-timeline-older:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-timeline-empty {
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--fg-muted);
  text-align: center;
  padding: 2rem 1rem;
}
.thread-command-notices {
  list-style: none;
  width: 100%;
  max-width: 48rem;
  margin: 0 auto;
  padding: 0;
  display: grid;
  gap: 0.5rem;
}
.thread-command-notice {
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
}
.thread-command-notice-label {
  display: block;
  margin-bottom: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-event {
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  padding: 0.5rem 0.75rem;
}
.thread-event-summary {
  display: flex;
  gap: 0.5rem;
  align-items: baseline;
  cursor: pointer;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.thread-event-kind {
  color: var(--accent);
  font-weight: 600;
}
.thread-event-title {
  color: var(--fg);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-event-question-closed {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.thread-event-failure {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border));
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  padding: 0.5rem 0.75rem;
  color: var(--danger);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.thread-event-failure-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.thread-event-retry {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 0 auto;
  min-height: 1.75rem;
  padding: 0.125rem 0.5rem;
  border: 1px solid color-mix(in srgb, var(--danger) 45%, var(--border));
  border-radius: 999px;
  background: var(--surface);
  color: var(--danger);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
  cursor: pointer;
}
.thread-event-retry:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
}
.thread-event-retry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-event-retry:disabled {
  opacity: 0.55;
  cursor: default;
}
@media (pointer: coarse) {
  .thread-event-retry {
    min-height: 2.75rem;
    padding: 0.375rem 0.75rem;
  }
}
/* Narrow panes get the same 44px touch target without a coarse pointer:
   the emulated touch viewport reports fine, so width alone must carry it. */
@media (max-width: 640px) {
  .thread-event-retry {
    min-height: 2.75rem;
    padding: 0.375rem 0.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-event-retry { transition: none; }
}
.timeline-work-divider {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
  min-height: 1.75rem;
  margin: 0;
  padding: 0.25rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  text-align: left;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: color 120ms ease, background-color 120ms ease;
}
.timeline-work-divider:hover {
  color: var(--fg);
  background: color-mix(in srgb, var(--fg) 5%, transparent);
}
.timeline-work-divider:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.timeline-work-divider-label {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
/* The dot keeps its 6px slot in both states — together with the 6px gap it is
   exactly the 12px the label would otherwise jump when a turn settles. Only
   the paint is toggled, so the label never moves. */
.timeline-work-status-dot {
  flex: none;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: rgb(var(--c-accent-text));
}
.timeline-work-status-dot.is-running {
  opacity: 1;
  animation: timeline-work-dot-pulse 1.6s ease-in-out infinite;
}
@keyframes timeline-work-dot-pulse {
  0%, 100% { opacity: 0.55; transform: scale(0.8); }
  50% { opacity: 1; transform: scale(1); }
}
.timeline-work-failed {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.1875rem;
  color: rgb(var(--c-danger-text));
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}
.timeline-work-failed :deep(svg) {
  flex: none;
  width: 11px;
  height: 11px;
}
.timeline-work-chevron {
  flex: none;
  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.timeline-work-chevron.is-expanded { transform: rotate(180deg); }
.timeline-work-process {
  display: grid;
  grid-template-rows: 1fr;
  width: 100%;
  min-width: 0;
  max-width: 100%;
}
.timeline-work-fold-inner {
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
}
.timeline-work-fold-enter-active,
.timeline-work-fold-leave-active {
  overflow: hidden;
  transition: grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  transform-origin: top left;
}
.timeline-work-fold-enter-from,
.timeline-work-fold-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
.timeline-agent-body { min-width: 0; }
.timeline-work-live {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.timeline-work-live::before {
  content: "";
  flex: none;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 65%, transparent);
}
.timeline-work-live-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.timeline-meta {
  min-height: 2rem;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding-top: 0.125rem;
  user-select: none;
  touch-action: manipulation;
}
.timeline-meta-worked {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.25;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
/* UI-003: actions stay in natural DOM order to the RIGHT of time/worked/
   edited. The old order:-1 + negative margin floated them left of the
   time and pushed <time> off the row's left edge even while invisible. */
.timeline-meta-actions {
  gap: 0.25rem;
}
.timeline-meta-action {
  width: 2rem;
  height: 2rem;
  border-radius: 0.375rem;
  cursor: pointer;
}
.thread-timeline :deep(.stream-md),
.thread-timeline :deep(.turn-parts) {
  user-select: text;
  -webkit-user-select: text;
}
.timeline-agent-message { min-width: 0; }
@media (max-width: 1023px), (pointer: coarse) {
  .timeline-work-divider {
    min-height: 2.75rem;
    padding-block: 0.5rem;
  }
  .timeline-meta {
    min-height: 2.75rem;
    gap: 0;
    padding-top: 0;
    margin-top: -0.25rem;
  }
  .timeline-meta-worked { margin-left: 0.25rem; }
  .timeline-meta-actions {
    gap: 0;
    opacity: 1;
  }
  .timeline-meta-action {
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.5rem;
  }
}
@media (max-width: 640px) {
  .timeline-work-divider {
    min-height: 2rem;
    padding: 0.25rem 0.5rem;
  }
  .timeline-work-process :deep(.turn-parts) {
    gap: 0.1875rem;
  }
}
.thread-event-payload {
  margin: 0.5rem 0 0;
  max-height: 16rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.75rem;
}
.timeline-scheduler-origin {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  margin-bottom: 0.375rem;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--r-pill, 999px);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}
button.timeline-scheduler-origin {
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
button.timeline-scheduler-origin:hover { background: var(--fill-hover); border-color: var(--border-hover); color: var(--fg); }
button.timeline-scheduler-origin:active { background-color: var(--fill-hover); }
button.timeline-scheduler-origin:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--accent); }
@media (pointer: coarse) {
  button.timeline-scheduler-origin { min-height: 2.75rem; padding: 0.25rem 0.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  button.timeline-scheduler-origin { transition: none; }
}
.timeline-day-divider {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  margin: 0 0 0.625rem;
  user-select: none;
  -webkit-user-select: none;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.2;
}
.timeline-day-divider::before,
.timeline-day-divider::after {
  content: "";
  flex: 1;
  min-width: 0;
  border-top: 1px solid var(--hairline);
}
.timeline-day-divider span {
  flex: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--surface);
  padding: 0.125rem 0.5rem;
}
/* Collapsed messages clamp to a fixed number of visual lines (10 for a typed
   message, 3 for a scheduler automation), the same shape Cindy clamps to: the
   cut is a clean line, not a fade over a fixed pixel height. */
.timeline-user-body.is-collapsed {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--timeline-user-clamp, 10);
  line-clamp: var(--timeline-user-clamp, 10);
  overflow: hidden;
}
/* The hidden ruler: the message's own text at the bubble's width and
   typography, with its height collapsed so it never affects layout. */
.timeline-user-measure {
  position: absolute;
  inset-inline: 0.875rem;
  top: 0;
  max-height: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  line-height: inherit;
}
.timeline-user-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  margin-top: 0.375rem;
  min-height: 1.5rem;
  padding: 0.0625rem 0.25rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.25rem;
  cursor: pointer;
  transition: color var(--dur-micro, 100ms) var(--ease, cubic-bezier(0.25, 1, 0.5, 1));
}
.timeline-user-toggle:hover { color: var(--fg); }
.timeline-user-toggle:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--accent); }
@media (max-width: 1023px), (pointer: coarse) {
  .timeline-user-toggle { min-height: 2.75rem; padding: 0.5rem 0.75rem; gap: 0.375rem; }
}
@media (max-width: 1023px), (pointer: coarse) {
  .thread-timeline-older { min-height: 2.25rem; padding: 0.25rem 0.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .thread-timeline-older { transition: none; }
}
@media (prefers-reduced-motion: reduce) {
  .timeline-user-toggle { transition: none; }
  .timeline-work-divider { transition: none; }
  .timeline-work-status-dot.is-running { animation: none; }
  .timeline-work-chevron { transition: none; }
  .timeline-work-fold-enter-active,
  .timeline-work-fold-leave-active { transition: none; }
}

.timeline-from-lead {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  margin-bottom: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.375rem;
  background: var(--raised);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.4;
}
.timeline-dispatch-list {
  display: flex;
  width: 100%;
  max-width: 100%;
  flex-direction: column;
  gap: 0.375rem;
  margin-top: 0.375rem;
}
.timeline-dispatch-list.is-detached {
  margin: 0.5rem 0 0;
  padding: 0 1rem;
}
/* AUTO-017 §4/C-6: block secondary row — 12px muted, Sparkles, no popup. */
.thread-event-auto-blocked {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
  min-width: 0;
}
.thread-event-auto-blocked-text { overflow-wrap: anywhere; }
.thread-event-auto-blocked-toggle {
  font: inherit;
  color: var(--fg-muted);
  background: none;
  border: 0;
  padding: 0.125rem 0.25rem;
  text-decoration: underline;
  text-underline-offset: 0.1875rem;
  cursor: pointer;
}
.thread-event-auto-blocked-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.thread-event-auto-blocked-reason {
  flex: 1 1 100%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--fg-muted);
}

</style>
