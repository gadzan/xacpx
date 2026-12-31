<script setup lang="ts">
import { computed, defineComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { Lock, Monitor, X } from "lucide-vue-next";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import type { ThreadScope, ThreadEngine, ThreadSendDraft, ThreadSwitchTarget } from "./store";
import type { Interaction, JsonValue, Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import { scopeKey, useThreadStore } from "./store";
import { ThreadRpcError } from "./client";
import { isStatusCommandName, pinsOfficialStatus } from "../lib/status-executor";
import { adapterFor } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import ThreadHeader from "./ThreadHeader.vue";
import ThreadSwitchControl from "./ThreadSwitchControl.vue";
import ThreadTimeline from "./ThreadTimeline.vue";
import ThreadComposer from "../components/ThreadComposer.vue";
import PermissionSelector, { type ThreadPermissionMode } from "../components/PermissionSelector.vue";
import StatusExecutorSelector, { type StatusExecutorPreference } from "../components/StatusExecutorSelector.vue";
import ThreadInteractionForm from "./ThreadInteractionForm.vue";
import { autoReviewToastScope, autoReviewUnavailableText, fullAccessConfirmCopy, isAutoReviewUnavailableReason } from "./auto-review-copy";
import { confirm } from "../lib/use-confirm";
import ForkTopicDialog, { type ForkBoundary } from "../components/ForkTopicDialog.vue";
import ThreadImpactDialog from "../components/ThreadImpactDialog.vue";
import ConversationWorktreePanel from "../components/ConversationWorktreePanel.vue";
import TraceOverlayDrawer from "../components/TraceOverlayDrawer.vue";
import SubagentTraceDialog from "../components/SubagentTraceDialog.vue";
import PeerChipGroup from "../components/PeerChipGroup.vue";
import UsagePopover from "../components/UsagePopover.vue";
import MobileSessionDetailsSheet, { type MobileConversationAction, type MobileWorkbenchAction } from "../components/MobileSessionDetailsSheet.vue";
import { useThreadUsage } from "../components/usage-state";
import { compactErrorMessageKey, type CompactAvailability, type CompactOutcome } from "../lib/compact-status";
import PluginSlot from "./PluginSlot.vue";
import { timelinePart } from "../lib/turn-parts";
import { forkOriginFor } from "../lib/topic-nav";
import type { ThreadCommandSummary, ThreadComposerPayload } from "./types";
import { dispatchTeamMembers, deriveMemberState, parseTeamMentions, teamMemberHandle, teamMemberInstanceId, type TeamDispatch, type TeamMember, type TeamMemberState } from "./team-client";
import { randomUuid } from "../lib/random-id";
import { toSendAttachment } from "../lib/attachments";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { buildExportFilename, formatThreadMarkdown } from "./export-markdown";
import { displayInstanceName } from "./instance-name";
import { avatarForThread, rememberThreadAvatar, resolveThreadBotIdentity, threadAvatarMembers } from "../lib/bot-avatar-state";
import { botDisabled, groupDescription } from "../lib/bot-group-api";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import type { CompletionMember, CompletionPeer } from "../lib/completion-registry";
import { COMPLETION_PEER_KINDS, peerOfThread, peerThreadsFor } from "../lib/completion-peers";
import BotSettingsDrawer from "../components/BotSettingsDrawer.vue";
import { isSafeLocation } from "../lib/safe-session";
import BotRemovalDialog from "../components/BotRemovalDialog.vue";
import BotEmptyState from "../components/BotEmptyState.vue";
import GroupSettingsDrawer from "../components/GroupSettingsDrawer.vue";
import RoundStrip from "../components/RoundStrip.vue";
import { modalLayers, navigateBack } from "../lib/mobile-back";
import { useModalA11y } from "../lib/use-modal-a11y";
import { detectEnabledPaneMod } from "../lib/claude-plugins";

const props = withDefaults(defineProps<{
  scope: ThreadScope;
  store?: ThreadEngine;
  autoLoad?: boolean;
  locale?: ThreadLocale | string;
  mobileChrome?: boolean;
  mobileDetailsOpen?: boolean;
  inboxCount?: number;
  canCreate?: boolean;
  /** Whether this pane owns conversation shortcuts (Ctrl+F, jump-latest).
   *  Unset keeps the workbench rule: the focused `.workbench-pane` decides. An
   *  embedded pane with no workbench ancestor passes its own focus answer so a
   *  split pane and the main pane never claim the same key at once. */
  shortcutActive?: boolean;
  /** Embedded panes (member tabs) already render their own compact header. */
  hideHeader?: boolean;
  /** Members of the Lead's transparent team; enables @ dispatch in the composer. */
  teamMembers?: import("./team-client").TeamMember[];
  /** Lead dispatch receipts rendered in place in the timeline. */
  teamDispatches?: import("./team-client").TeamDispatch[];
  /** Whether timeline receipts and @ team completion are active for this pane. */
  teamLead?: boolean;
}>(), {
  teamLead: false,
});
const emit = defineEmits<{
  "open-scheduled": [];
  "close-mobile-details": [];
  "mobile-workbench": [action: MobileWorkbenchAction];
  open: [scope: ThreadScope];
  "open-new-tab": [scope: ThreadScope];
  "created-untitled": [scope: ThreadScope];
  "archived-current": [scope: ThreadScope];
  removed: [scope: ThreadScope];
  split: [scope: ThreadScope];
  deleted: [scope: ThreadScope];
  "inspect-team-dispatch": [dispatch: import("./team-client").TeamDispatch];
  "team-dispatched": [dispatches: import("./team-client").TeamDispatch[]];
  "terminal-takeover": [scope: ThreadScope];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const router = useRouter();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const composerError = ref<string | null>(null);
/** Turn whose failed-prompt retry is in flight; non-null blocks a second. */
const retryingTurnId = ref<string | null>(null);
/** Identity of the in-flight retry; only that attempt may release the lock.
 *  A late settle from a previous scope must not clear a newer scope's lock. */
let retryOpToken: symbol | null = null;
const interactionForm = ref<InstanceType<typeof ThreadInteractionForm> | null>(null);
const groupSettingsView = ref<"members" | "policy" | "roundtable" | null>(null);
const showPersona = ref(false);
const showWorktree = ref(false);
const showTrace = ref(false);
const showRemoval = ref(false);
const traceTurnId = ref<string | null>(null);
const showFork = ref(false);
const forkBoundary = ref<ForkBoundary | null>(null);
const showImpact = ref(false);
const impactAction = ref<"clear" | "delete">("clear");
const showSubagents = ref(false);
const subagentTurnId = ref<string | null>(null);

const transcript = ref<HTMLElement | null>(null);
const mobilePrelude = shallowRef<HTMLElement | null>(null);
const composer = ref<InstanceType<typeof ThreadComposer> | null>(null);
const showUsage = ref(false);
const usageAnchor = ref<{ top: number; left: number; width: number; height: number } | null>(null);
const usageTrigger = ref<HTMLElement | null>(null);

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const copy = (en: string, zhText: string) => (zh.value ? zhText : en);
const { t: i18nT } = useI18n();

const pane = computed(() => store.pane(props.scope));
const paneModAvailable = ref(false);
const takeoverActive = ref(false);
let paneModEpoch = 0;
const paneModWatchKey = computed(() => {
  const thread = pane.value?.thread;
  if (!thread) return "";
  return [
    props.scope.instanceId,
    thread.id,
    thread.revision,
    thread.switchTarget?.agent ?? "",
    thread.executionDriver ?? "",
    thread.workspaceId ?? "",
  ].join("\u0000");
});
watch(paneModWatchKey, async () => {
  const current = ++paneModEpoch;
  paneModAvailable.value = false;
  takeoverActive.value = false;
  const thread = pane.value?.thread;
  if (!thread) return;
  const available = await detectEnabledPaneMod(store, props.scope, thread, store.isConfirmedRelay());
  if (current !== paneModEpoch) return;
  paneModAvailable.value = available;
}, { immediate: true });
watch(() => props.scope, () => {
  paneModEpoch += 1;
  paneModAvailable.value = false;
  takeoverActive.value = false;
});
function requestTerminalTakeover(): void {
  if (!paneModAvailable.value) return;
  takeoverActive.value = true;
  if (props.mobileChrome) emit("close-mobile-details");
  emit("terminal-takeover", props.scope);
}
function dismissTerminalTakeover(): void {
  takeoverActive.value = false;
}

const switchError = computed(() => pane.value?.switchError ?? pane.value?.error ?? null);
const commands = computed<ThreadCommandSummary[]>(() => store.commandsFor(props.scope.instanceId));
const kind = computed(() => pane.value?.thread?.kind ?? "session");
const adapter = computed(() => pluginHost?.adapterFor(kind.value) ?? adapterFor(kind.value));
const openInteraction = computed(() =>
  pane.value?.interactions.find((interaction) => interaction.status === "open") ?? null,
);
/** Last kernel-confirmed interaction for this pane, kept on screen after it
 *  leaves `open` so the reader sees a receipt instead of the form vanishing
 *  the instant the answer lands. Cleared as soon as a new open item arrives
 *  (that item takes over the same slot) or the pane switches scope. */
const settledInteraction = ref<{
  key: string;
  interaction: Interaction;
  outcome: "accepted" | "declined" | "cancelled";
} | null>(null);
const settledFor = computed(() => {
  const settled = settledInteraction.value;
  if (!settled || openInteraction.value) return null;
  const entry = (pane.value?.interactions ?? []).find((interaction) => interaction.id === settled.interaction.id);
  return entry && entry.status !== "open" ? { ...settled, interaction: entry } : null;
});
function settleInteraction(
  interaction: Interaction,
  outcome: "accepted" | "declined" | "cancelled",
): void {
  settledInteraction.value = {
    key: scopeKey(props.scope),
    interaction,
    outcome,
  };
}
watch(
  () => props.scope,
  () => { settledInteraction.value = null; },
);
/**
 * When the other end settles the focused interaction, its card unmounts and
 * the browser drops focus to <body>, interrupting keyboard work. The watch
 * below hands focus back to THIS pane's composer (the same target
 * dismissReceipt uses). It runs in the default `pre` flush — before the
 * card's DOM is patched away — so it can read the live
 * document.activeElement while the card is still mounted: focus is only
 * claimed when the card (this pane's interaction root) truly holds it at
 * settle time. A reader who deliberately blurred away beforehand, or who
 * has since focused anything else, is never pulled back. The transfer
 * itself waits for nextTick and re-checks that no successor question, own
 * receipt, or other focus has taken over, and that the scope did not
 * switch away. On coarse pointers a non-editing reader (e.g. focused on a
 * permission button) is left alone so refocusing a textarea cannot pop the
 * soft keyboard up uninvited; a reader who was typing keeps editing.
 */
const paneRoot = ref<HTMLElement | null>(null);
watch(openInteraction, (next, previous) => {
  if (!previous || next || settledFor.value) return;
  const heldScopeKey = scopeKey(props.scope);
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  const owner = active.closest('[data-test="thread-interaction"]');
  if (!owner || !paneRoot.value?.contains(owner)) return;
  const editing = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active.isContentEditable;
  const finePointer = typeof window.matchMedia !== "function" || window.matchMedia("(pointer: fine)").matches;
  if (!editing && !finePointer) return;
  void nextTick(() => {
    if (heldScopeKey !== scopeKey(props.scope) || openInteraction.value || settledFor.value) return;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const composerEl = paneRoot.value?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]');
    if (composerEl && !composerEl.disabled && composerEl.isConnected) composerEl.focus({ preventScroll: true });
  });
});
/** Answer text this dashboard already holds for the open question. It lives in
 *  the pane state, so the form can be rebuilt for the same conversation
 *  (`ThreadPane`/`ThreadInteractionForm` remount on a scope switch) without
 *  losing what the reader typed and without touching server or browser
 *  storage. */
function interactionDraftFor(interaction: Interaction | null): string {
  return interaction ? store.interactionDraft(props.scope, interaction.id) : "";
}
function saveInteractionDraft(text: string): void {
  const interaction = openInteraction.value;
  if (!interaction) return;
  store.setInteractionDraft(props.scope, interaction.id, text);
}
function retryInteractionOffer(): void {
  const interaction = openInteraction.value;
  if (!interaction) return;
  void store.retryInteractionOffer(interaction.instanceId, interaction.id).catch(() => undefined);
}
const activeTurn = computed(() =>
  [...(pane.value?.turns ?? [])].reverse().find((turn) => turn.state !== "terminal") ?? null,
);
const executionLabel = computed(() => {
  const execution = store.executionInstanceIdFor(props.scope);
  return execution === props.scope.instanceId ? undefined : displayInstanceName(store, execution);
});
const forkOrigin = computed(() => forkOriginFor(props.scope, store.recentNamespace() ?? ""));
const avatarMembers = computed<AvatarMember[]>(() => {
  const current = pane.value;
  return current?.thread ? threadAvatarMembers(current.thread, current.members, current.events) : [];
});
const teamCompletionMembers = computed<CompletionMember[]>(() => {
  if (!props.teamLead) return [];
  const members = props.teamMembers ?? [];
  const zh = resolveThreadLocale(props.locale) === "zh";
  const labels: Record<TeamMemberState, string> = {
    needs_approval: zh ? "待审批" : "Needs approval",
    failed: zh ? "异常" : "Failed",
    running: zh ? "运行中" : "Running",
    completed: zh ? "已完成" : "Completed",
    idle: zh ? "空闲" : "Idle",
  };
  return members.map((member) => {
    const memberInstanceId = teamMemberInstanceId(member);
    const scope = { instanceId: memberInstanceId, threadId: member.memberThreadId };
    const state = deriveMemberState(store, scope, props.teamDispatches ?? [], member.memberThreadId, memberInstanceId);
    const thread = store.pane(scope)?.thread;
    return {
      id: member.memberThreadId,
      teamMemberId: member.id,
      name: member.label,
      handle: teamMemberHandle(member, members),
      profileId: member.kind === "worker" ? "Worker" : (zh ? "伙伴" : "Partner"),
      avatar: thread ? avatarForThread(thread, store.pane(scope)?.events ?? []) : undefined,
      driver: thread ? (thread.switchTarget?.agent ?? thread.executionDriver ?? store.driverForThread(thread, memberInstanceId)) : null,
      role: member.kind === "worker" ? "Worker" : (zh ? "伙伴" : "Partner"),
      status: labels[state],
      enabled: true,
    };
  });
});

const composerMembers = computed(() => (pane.value?.members ?? []).map((member) => {
  const avatar = avatarMembers.value.find((entry) => entry.id === member.id);
  return {
    id: member.id,
    profileId: member.profileId,
    name: avatar?.name ?? member.profileId,
    ...(avatar?.avatar ? { avatar: avatar.avatar } : {}),
    driver: avatar?.driver ?? member.profileId,
    role: member.role,
    enabled: member.enabled,
  };
}));
/** Conversations this composer can address with `@`: the instance's other
 *  Bots, Groups and live Sessions/Topics. The shared filter owns what counts as
 *  addressable; the pane adds the avatar and driver its own rows already use. */
const composerPeers = computed<CompletionPeer[]>(() =>
  peerThreadsFor(
    store.threadsForKinds(props.scope.instanceId, [...COMPLETION_PEER_KINDS]),
    props.scope.threadId,
  ).map((thread) => {
    const avatar = avatarForThread(thread);
    const driver = thread.switchTarget?.agent ?? thread.executionDriver ?? null;
    return {
      ...peerOfThread(thread),
      ...(avatar ? { avatar } : {}),
      driver,
    };
  }));
const timelineEvents = computed(() => pane.value?.events ?? []);
/** Real parent kind for a Topic, resolved once per parent. The sidebar lists
 *  are paginated, so a Group parent outside the loaded page must not be
 *  guessed from the topic's own members. */
const resolvedParentKind = shallowRef<ThreadKind | null>(null);
const resolvedParentId = shallowRef<string | null>(null);
const parentThread = computed(() => {
  const parentId = pane.value?.thread?.kind === "topic" ? pane.value.thread.parentThreadId : undefined;
  if (!parentId) return null;
  const listed = store.threadsForKinds(props.scope.instanceId, ["direct", "group"])
    .find((thread) => thread.id === parentId);
  if (listed) return listed;
  const cached = store.pane({ instanceId: props.scope.instanceId, threadId: parentId })?.thread;
  if (cached) return cached;
  return resolvedParentKind.value && resolvedParentId.value === parentId
    ? ({ id: parentId, kind: resolvedParentKind.value } as Thread)
    : null;
});
/** A Topic inherits the group surface only when it really belongs to a Group:
 *  a Bot sub-topic has no members, no roundtable and no routing policy. While
 *  the parent kind is still unknown the Topic is treated as group-like so the
 *  parent resolves and its members load — the header only offers the entry
 *  once the parent is known to be a Group. */
const groupLike = computed(() => {
  if (kind.value === "group") return true;
  if (kind.value !== "topic") return false;
  if (parentThread.value) return parentThread.value.kind === "group";
  return true;
});
/** TOPIC-008 SSOT: a topic draws its parent Bot's avatar across header,
 *  empty state and mobile surfaces. Group topics keep their stack. */
function inheritedAvatarFor(thread: import("@ganglion/xacpx-relay-protocol").Thread | null | undefined, events: readonly import("@ganglion/xacpx-relay-protocol").ThreadEvent[] = []): ReturnType<typeof avatarForThread> {
  if (!thread) return undefined;
  return resolveThreadBotIdentity(thread, (id: string) => store.threadById?.(props.scope.instanceId, id), events).avatar;
}
const parentResolved = computed(() => kind.value !== "topic"
  || !pane.value?.thread?.parentThreadId
  || parentThread.value !== null);
const isGroupTopic = computed(() => kind.value === "topic" && parentThread.value?.kind === "group");
/** The shared drawer serves a plain Group too, under the same condition. */
const groupDrawerVisible = computed(() => kind.value === "group" || isGroupTopic.value);
const parentBotDisabled = computed(() => {
  const parent = parentThread.value;
  if (!parent) return false;
  return botDisabled(parent, store.pane({ instanceId: props.scope.instanceId, threadId: parent.id })?.events ?? []);
});
const botDisabledState = computed(() => Boolean(pane.value?.thread && (
  ((kind.value === "direct" || kind.value === "group") && botDisabled(pane.value.thread, pane.value.events))
  || parentBotDisabled.value
)));
/** Retry is a send, so it shares the composer's writability: a loaded,
 *  nonarchived thread whose bot is enabled. An archived or still-loading
 *  thread keeps the passive failure row. */
const canRetryFailedTurn = computed(() => Boolean(pane.value?.thread)
  && pane.value!.thread!.status !== "archived"
  && !botDisabledState.value);
const botEmpty = computed(() => Boolean(pane.value?.thread
  && kind.value === "direct"
  && pane.value.timelineLoaded
  && !pane.value.events.some((event) => event.kind === "message")));
const currentGroupDescription = computed(() => pane.value?.thread && kind.value === "group"
  ? groupDescription(pane.value.thread, pane.value.events)
  : "");
const { usage, source: usageSource } = useThreadUsage(
  store,
  computed(() => props.scope),
  timelineEvents,
  computed(() => activeTurn.value?.id),
);
const switchTarget = computed(() => pane.value?.thread?.switchTarget ?? null);
const targetAgent = computed(() => switchTarget.value?.agent ?? pane.value?.thread?.executionDriver ?? "");
const targetMachine = computed(() => pane.value?.thread?.executionInstanceId ?? props.scope.instanceId);
const canSwitchTarget = computed(() => Boolean(
  pane.value?.thread
  && adapter.value.capabilities.switchTarget
  && targetAgent.value,
));
const composerControlsVisible = computed(() => canSwitchTarget.value);
const usagePercent = computed(() => {
  const value = usage.value;
  if (!value) return "";
  const percent = value.contextTokens > value.contextWindow && value.contextWindow > 0
    ? Math.round((value.contextTokens / value.contextWindow) * 1000) / 10
    : value.percent;
  return `${Math.round(percent)}%`;
});
const usageTone = computed(() => {
  const percent = usage.value?.percent ?? 0;
  return percent >= 90 ? "danger" : percent >= 75 ? "warn" : "accent";
});
const RING_SIZE = 18;
const RING_STROKE = 2.25;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const usageDashOffset = computed(() => {
  const pct = Math.min(100, Math.max(0, Math.round(usage.value?.percent ?? 0)));
  return RING_CIRCUMFERENCE - (RING_CIRCUMFERENCE * pct) / 100;
});

/** Native context compaction: one state shared by the popover button and an
 *  exact attachment-less `/compact` submission. */
const compactAvailability = ref<CompactAvailability>("idle");
const compactReason = ref<string | null>(null);
const compactBusy = ref(false);
const compactOutcome = ref<CompactOutcome>(null);
const compactErrorReason = ref<string | null>(null);
let compactEpoch = 0;
let compactStatusEpoch = 0;
let compactOpenEpoch = 0;
let compactStatusInFlight: {
  key: string;
  account: number;
  cycle: number;
  epoch: number;
  dirty: boolean;
  promise: Promise<void>;
} | null = null;
let compactOpToken: symbol | null = null;
let compactSuccessTimer: ReturnType<typeof setTimeout> | null = null;
const COMPACT_SUCCESS_DISMISS_MS = 3000;
const compactErrorText = computed(() => i18nT(compactErrorMessageKey(compactErrorReason.value)));
const compactThreadBusy = computed(() => Boolean(activeTurn.value)
  || (pane.value?.queue ?? []).some((item) => item.state !== "terminal")
  || Boolean(store.activeTurn(props.scope)));
const latestSnapshotUsageSeq = computed(() => {
  let latest = 0;
  for (const event of timelineEvents.value) {
    const payload = recordOf(event.payload);
    if (payload?.snapshotOnly !== true) continue;
    const stream = recordOf(payload.stream);
    if (stream?.type !== "prompt.usage") continue;
    if (event.seq > latest) latest = event.seq;
  }
  return latest;
});
let compactSnapshotBaseline: number | null = null;

function clearCompactSuccessTimer(): void {
  if (compactSuccessTimer === null) return;
  clearTimeout(compactSuccessTimer);
  compactSuccessTimer = null;
}

function resetCompactState(): void {
  compactEpoch += 1;
  compactStatusEpoch += 1;
  compactOpenEpoch += 1;
  compactStatusInFlight = null;
  compactOpToken = null;
  compactSnapshotBaseline = null;
  clearCompactSuccessTimer();
  compactAvailability.value = "idle";
  compactReason.value = null;
  compactBusy.value = false;
  compactOutcome.value = null;
  compactErrorReason.value = null;
}

async function refreshCompactStatus(options: { followUp?: boolean } = {}): Promise<void> {
  // A local compaction owns the shared state while it runs; background reads
  // must not start and race the operation's own result or error lookup.
  if (compactBusy.value) return;
  const scope = { ...props.scope };
  const key = scopeKey(scope);
  const account = store.accountEpoch();
  const cycle = compactOpenEpoch;
  const existing = compactStatusInFlight;
  if (existing && existing.key === key && existing.account === account && existing.cycle === cycle) {
    // Only a real state transition asks for one trailing check; duplicate
    // focus revalidations still merge into the current request without one.
    if (options.followUp) existing.dirty = true;
    return existing.promise;
  }
  const epoch = ++compactStatusEpoch;
  const isCurrentStatus = (): boolean => epoch === compactStatusEpoch
    && cycle === compactOpenEpoch
    && account === store.accountEpoch()
    && scopeKey(props.scope) === key;
  // A background recheck keeps the currently rendered action in place; only
  // the very first lookup shows the checking state.
  if (compactAvailability.value === "idle") {
    compactAvailability.value = "loading";
    compactReason.value = null;
  }
  const inFlight = { key, account, cycle, epoch, dirty: false, promise: Promise.resolve() };
  compactStatusInFlight = inFlight;
  inFlight.promise = (async () => {
    try {
      while (true) {
        if (!isCurrentStatus()) return;
        inFlight.dirty = false;
        let status: Awaited<ReturnType<typeof store.compactStatus>> | undefined;
        let failed = false;
        try {
          status = await store.compactStatus(scope);
        } catch {
          if (!isCurrentStatus()) return;
          failed = true;
        }
        if (!isCurrentStatus()) return;
        // A real state change arrived while this response was in flight: the
        // response is stale, so skip it and run one trailing check.
        if (inFlight.dirty) continue;
        if (failed) {
          compactAvailability.value = "unavailable";
          compactReason.value = null;
          if (compactOutcome.value === "error" && compactErrorReason.value === "runtime-busy") {
            compactOutcome.value = null;
            compactErrorReason.value = null;
          }
        } else if (status?.available === true) {
          compactAvailability.value = "available";
          compactReason.value = null;
          if (compactOutcome.value === "error") {
            compactOutcome.value = null;
            compactErrorReason.value = null;
          }
        } else {
          const reason = typeof status?.reason === "string" ? status.reason : null;
          compactAvailability.value = "unavailable";
          compactReason.value = reason;
          if (compactOutcome.value === "error" && compactErrorReason.value !== reason) {
            compactOutcome.value = null;
            compactErrorReason.value = null;
          }
        }
        return;
      }
    } finally {
      if (compactStatusInFlight === inFlight) compactStatusInFlight = null;
    }
  })();
  return inFlight.promise;
}

async function compactContext(): Promise<void> {
  if (compactBusy.value) return;
  const scope = { ...props.scope };
  const key = scopeKey(scope);
  const account = store.accountEpoch();
  const generation = compactEpoch;
  const token = Symbol();
  // Invalidate any generic status query before local compaction takes over.
  compactStatusEpoch += 1;
  compactStatusInFlight = null;
  compactOpToken = token;
  clearCompactSuccessTimer();
  compactBusy.value = true;
  compactOutcome.value = null;
  compactErrorReason.value = null;
  composerError.value = null;
  const isCurrentOp = (): boolean => generation === compactEpoch
    && account === store.accountEpoch()
    && scopeKey(props.scope) === key;
  try {
    await store.compact(scope);
    if (!isCurrentOp()) return;
    compactOutcome.value = "success";
    compactAvailability.value = "available";
    compactReason.value = null;
    clearCompactSuccessTimer();
    compactSuccessTimer = setTimeout(() => {
      compactSuccessTimer = null;
      if (!isCurrentOp() || compactOutcome.value !== "success") return;
      compactOutcome.value = null;
    }, COMPACT_SUCCESS_DISMISS_MS);
  } catch (error) {
    if (!isCurrentOp()) return;
    let code = error instanceof ThreadRpcError ? error.code : null;
    if (code === "compact-unsupported") {
      // The kernel folds pending-switch / no-warm-session / ambiguous-target
      // into compact-unsupported. Ask the existing status RPC for the real
      // reason before telling the user why it could not compact.
      try {
        const status = await store.compactStatus(scope);
        if (!isCurrentOp()) return;
        if (status?.available === false && typeof status.reason === "string" && status.reason !== "compact-unsupported") {
          code = status.reason;
        }
      } catch {
        if (!isCurrentOp()) return;
      }
    }
    if (!isCurrentOp()) return;
    compactOutcome.value = "error";
    compactErrorReason.value = code;
    if (code && [
      "runtime-busy",
      "compact-unsupported",
      "remote-unavailable",
      "thread-unavailable",
      "pending-switch",
      "ambiguous-target",
      "no-warm-session",
    ].includes(code)) {
      compactAvailability.value = "unavailable";
      compactReason.value = code;
    }
  } finally {
    if (compactOpToken === token) {
      compactOpToken = null;
      compactBusy.value = false;
    }
  }
}

function recheckCompactOnWindowFocus(): void {
  if (!showUsage.value || compactBusy.value) return;
  void refreshCompactStatus();
}
watch(showUsage, (open) => {
  // A new open/close lifecycle owns a fresh status cycle: any response from
  // the previous lifecycle is stale and must not write into this one.
  compactOpenEpoch += 1;
  compactStatusInFlight = null;
  if (open) {
    compactSnapshotBaseline = latestSnapshotUsageSeq.value;
    window.addEventListener("focus", recheckCompactOnWindowFocus);
    void refreshCompactStatus();
  } else {
    compactSnapshotBaseline = null;
    window.removeEventListener("focus", recheckCompactOnWindowFocus);
  }
});
// Existing turns/queue can make compaction busy after the popover opened.
// Refresh once on the busy→idle edge only; never poll.
watch(compactThreadBusy, (busy, wasBusy) => {
  if (busy || wasBusy !== true || !showUsage.value || compactBusy.value) return;
  void refreshCompactStatus({ followUp: true });
});
// Another client's compaction has no local busy signal; its completed
// snapshotOnly usage event is the reliable completion cue. Recheck once.
watch(latestSnapshotUsageSeq, (seq) => {
  if (!showUsage.value || compactBusy.value || compactSnapshotBaseline === null) return;
  if (seq <= compactSnapshotBaseline) return;
  compactSnapshotBaseline = seq;
  void refreshCompactStatus({ followUp: true });
});

const PERMISSION_MODES: readonly ThreadPermissionMode[] = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parsePermissionMode(value: unknown): ThreadPermissionMode | undefined {
  return typeof value === "string" && PERMISSION_MODES.includes(value as ThreadPermissionMode)
    ? (value as ThreadPermissionMode)
    : undefined;
}

/** Thread overrides are authoritative; an older policy snapshot may also carry one. */
function explicitPermissionMode(thread: unknown): ThreadPermissionMode | undefined {
  const settings = recordOf(recordOf(thread)?.settings);
  const policySettings = recordOf(recordOf(recordOf(thread)?.policy)?.settings);
  return parsePermissionMode(settings?.permissionMode) ?? parsePermissionMode(policySettings?.permissionMode);
}

const permissionPending = ref<ThreadPermissionMode | null>(null);
let permissionEpoch = 0;

type StatusExecutorValue = StatusExecutorPreference;
const statusExecutorBusy = ref(false);
const statusExecutorError = ref<string | null>(null);
let statusExecutorEpoch = 0;

function statusCommandRow(): ThreadCommandSummary | undefined {
  return commands.value.find((command) => isStatusCommandName(command.name));
}

function explicitStatusExecutor(thread: unknown): StatusExecutorValue | undefined {
  return pinsOfficialStatus(thread) ? "official" : undefined;
}

const statusExecutorVisible = computed(() => {
  if (!pane.value?.thread) return false;
  const row = statusCommandRow();
  // A lawful catalog executor is the gate: without it nothing shows or
  // writes, even if a thread carries a leftover default from elsewhere.
  // With a valid row, offer the choice only when it can change the
  // outcome (instance executor) or an explicit pin must stay undoable.
  if (!row || (row.executor !== "official" && row.executor !== "instance")) return false;
  return row.executor === "instance" || Boolean(explicitStatusExecutor(pane.value.thread));
});

const confirmedStatusExecutor = computed<StatusExecutorValue>(() =>
  explicitStatusExecutor(pane.value?.thread) ?? "instance");

function withStatusExecutor(settings: Record<string, JsonValue>, value: StatusExecutorValue): Record<string, JsonValue> {
  const composerRecord = recordOf(settings.composer);
  const composer: Record<string, JsonValue> = composerRecord ? { ...(composerRecord as Record<string, JsonValue>) } : {};
  const defaultsRecord = recordOf(composer.commandDefaults);
  const commandDefaults: Record<string, JsonValue> = defaultsRecord ? { ...(defaultsRecord as Record<string, JsonValue>) } : {};
  if (value === "official") commandDefaults["/status"] = "default";
  else delete commandDefaults["/status"];
  composer.commandDefaults = commandDefaults;
  return { ...settings, composer };
}

async function updateStatusExecutor(next: StatusExecutorValue): Promise<void> {
  const thread = pane.value?.thread;
  if (!thread || statusExecutorBusy.value || !statusExecutorVisible.value) return;
  const epoch = ++statusExecutorEpoch;
  const scope = { ...props.scope };
  const isCurrentScope = (): boolean => epoch === statusExecutorEpoch && scopeKey(props.scope) === scopeKey(scope);
  statusExecutorBusy.value = true;
  statusExecutorError.value = null;
  try {
    // The pane snapshot is only a draft: re-read the authoritative thread
    // so sibling settings written meanwhile are preserved verbatim.
    const latest = await store.loadThread(scope);
    // Leaving this pane (or switching scope) while that read was pending
    // abandons the write entirely — a stale read must never become a write.
    if (!isCurrentScope()) return;
    const latestSettings = latest.settings && typeof latest.settings === "object" && !Array.isArray(latest.settings)
      ? (latest.settings as Record<string, JsonValue>)
      : {};
    await store.updateThread(scope, {
      settings: withStatusExecutor(latestSettings, next),
      expectedRevision: latest.revision,
    });
  } catch (error) {
    if (!isCurrentScope()) return;
    const raw = error instanceof Error ? error.message : String(error);
    if (error instanceof ThreadRpcError && error.code === "revision-conflict") {
      try {
        await store.loadThread(scope);
        if (!isCurrentScope()) return;
        statusExecutorError.value = copy(
          "This session changed elsewhere, so the choice was not saved. Latest state was re-read — choose again if you still want it.",
          "该会话已在别处变更，本次选择未保存。已重读最新状态，如仍需要请重新选择。",
        );
      } catch (rereadError) {
        if (!isCurrentScope()) return;
        const rereadRaw = rereadError instanceof Error ? rereadError.message : String(rereadError);
        statusExecutorError.value = copy(
          `This session changed elsewhere, so the choice was not saved. Re-reading the latest state also failed (${rereadRaw}).`,
          `该会话已在别处变更，本次选择未保存。重读最新状态也失败（${rereadRaw}）。`,
        );
      }
    } else {
      statusExecutorError.value = raw;
    }
  } finally {
    if (isCurrentScope()) statusExecutorBusy.value = false;
  }
}
const threadPermissionMode = computed<ThreadPermissionMode>(() => permissionPending.value
  ?? explicitPermissionMode(pane.value?.thread)
  ?? "auto");
const permissionInherited = computed(() => !permissionPending.value && !explicitPermissionMode(pane.value?.thread));

// AUTO-017 §4 helpers (pane-owned; the card itself stays presentational).
const autoReviewToastedScopes = new Set<string>();
function gotoAutoReviewSettings(): void {
  void router.push({ name: "settings" }).catch(() => undefined);
}
async function switchToFullAccessWithConfirm(): Promise<void> {
  const current = threadPermissionMode.value;
  if (current === "bypassPermissions") return;
  const confirmCopy = fullAccessConfirmCopy(resolveThreadLocale(props.locale));
  const message = `${confirmCopy.description}\n${confirmCopy.rows.map((r) => `${r.title}：${r.desc}`).join("\n")}\n${confirmCopy.footnote}`;
  const ok = await confirm({ title: confirmCopy.title, message, confirmLabel: confirmCopy.confirmLabel, cancelLabel: confirmCopy.cancelLabel, tone: "danger" });
  if (!ok) return;
  // AUTO-021 F-5: same throwing commit as the selector dialog — failure
  // surfaces via composerError inside updatePermissionMode's catch path
  // below is avoided by throwing here and reporting inline on the card.
  try {
    await commitPermissionMode("bypassPermissions");
  } catch (error) {
    composerError.value = error instanceof Error ? error.message : String(error);
    pluginHost?.toast(`${confirmCopy.switchFailed}（${composerError.value}）`);
  }
}
watch(openInteraction, (interaction) => {
  // §4.3/D-U3: unavailable toast fires at most once per Thread+instance
  // for the life of this pane lifetime; reconnect/paging/stale shapes of
  // the same scope never re-toast, a new thread/instance may.
  if (!interaction || interaction.autoReviewUnavailable !== true) return;
  const scope = autoReviewToastScope(props.scope.threadId, props.scope.instanceId);
  if (autoReviewToastedScopes.has(scope)) return;
  autoReviewToastedScopes.add(scope);
  const reason = isAutoReviewUnavailableReason(interaction.autoReviewUnavailableReason) ? interaction.autoReviewUnavailableReason : undefined;
  pluginHost?.toast(autoReviewUnavailableText(resolveThreadLocale(props.locale), reason));
}, { immediate: true });

async function updatePermissionMode(next: ThreadPermissionMode): Promise<void> {
  const thread = pane.value?.thread;
  if (!thread || (!permissionInherited.value && next === threadPermissionMode.value)) return;
  const epoch = ++permissionEpoch;
  const scope = { ...props.scope };
  permissionPending.value = next;
  composerError.value = null;
  try {
    const currentSettings = thread.settings && typeof thread.settings === "object" && !Array.isArray(thread.settings)
      ? (thread.settings as Record<string, JsonValue>)
      : {};
    await store.updateThread(scope, {
      settings: { ...currentSettings, permissionMode: next },
      expectedRevision: thread.revision,
    });
  } catch (error) {
    if (epoch === permissionEpoch) {
      composerError.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (epoch === permissionEpoch) permissionPending.value = null;
  }
}

/** AUTO-021 F-5 wiring: the selector's §3.6 dialog awaits this callback.
 *  Failures THROW (dialog keeps its in-dialog error row, gear unchanged,
 *  focus stays inside); success resolves after updateThread lands.
 *  Mirror updatePermissionMode's epoch discipline so a stale scope's
 *  late settle cannot clear a newer switch's pending state. */
async function commitPermissionMode(next: ThreadPermissionMode): Promise<void> {
  const thread = pane.value?.thread;
  if (!thread) throw new Error("thread unavailable");
  if (!permissionInherited.value && next === threadPermissionMode.value) return;
  const epoch = ++permissionEpoch;
  const scope = { ...props.scope };
  permissionPending.value = next;
  composerError.value = null;
  try {
    const currentSettings = thread.settings && typeof thread.settings === "object" && !Array.isArray(thread.settings)
      ? (thread.settings as Record<string, JsonValue>)
      : {};
    await store.updateThread(scope, {
      settings: { ...currentSettings, permissionMode: next },
      expectedRevision: thread.revision,
    });
  } catch (error) {
    if (epoch === permissionEpoch) permissionPending.value = null;
    throw error;
  }
  if (epoch === permissionEpoch) permissionPending.value = null;
}

const composerWorkspace = computed(() => {
  const thread = pane.value?.thread;
  if (!thread) return null;
  const settings = thread.settings && typeof thread.settings === "object" && !Array.isArray(thread.settings)
    ? (thread.settings as Record<string, unknown>)
    : undefined;
  const botWs = settings?.botWorkspace && typeof settings.botWorkspace === "object" && !Array.isArray(settings.botWorkspace)
    ? (settings.botWorkspace as Record<string, unknown>)
    : undefined;
  const workspaces = store.workspacesFor(props.scope);
  const match = workspaces.find((ws) => ws.id === thread.workspaceId || ws.name === thread.workspaceId);
  const isPrivate = Boolean(botWs?.managed === true || (kind.value === "direct" && !match && botWs?.path));
  const zh = resolveThreadLocale(props.locale) === "zh";
  const rawName = match?.name
    ?? (typeof botWs?.path === "string" ? botWs.path.split(/[\\/]/).filter(Boolean).at(-1) : undefined)
    ?? thread.workspaceId;
  const label = isPrivate ? (zh ? "专属工作区" : "Private workspace") : rawName;
  const fullPath = match?.cwd ?? (typeof botWs?.path === "string" ? botWs.path : thread.workspaceId);
  const title = executionLabel.value ? `${fullPath} · @${executionLabel.value}` : fullPath;
  return label ? { label, title, isPrivate, machine: executionLabel.value } : null;
});
const usageLabel = computed(() => usage.value
  ? i18nT("chat.contextUsage", { used: usage.value.contextTokens.toLocaleString(), size: usage.value.contextWindow.toLocaleString() })
  : i18nT("chat.usage.contextWindow"));
type SwitchEventTarget = { agent?: string; model?: string; effort?: string; executionInstanceId?: string };
function switchTargetFromEvent(event: { payload?: unknown }): SwitchEventTarget | null {
  const record = event.payload as { target?: SwitchEventTarget } | null;
  if (!record?.target || typeof record.target.agent !== "string") return null;
  return record.target;
}
function sameSwitchTarget(left: SwitchEventTarget | null, right: ThreadSwitchTarget | null): boolean {
  if (!left || !right) return false;
  return left.agent === right.agent
    && (left.model ?? undefined) === (right.model ?? undefined)
    && (left.effort ?? undefined) === (right.effort ?? undefined)
    && (left.executionInstanceId ?? undefined) === (right.executionInstanceId ?? undefined);
}
interface PendingSwitchState {
  target: ThreadSwitchTarget;
  revision: number;
  busy: boolean;
  running: boolean;
  /** Seq of the real switch.set event carrying this pending target. Null while
   *  a switch.set request is still in flight (or when the current thread has
   *  not surfaced its event yet). */
  eventSeq: number | null;
}
const pendingSwitch = computed<PendingSwitchState | null>(() => {
  const current = pane.value;
  // A blank session has no conversation to switch away from: its target is
  // the initial runtime for the first message, never a pending switch.
  const hasConversation = (current?.thread as { hasConversation?: boolean } | undefined)?.hasConversation;
  if (hasConversation === false) return null;
  const revision = current?.thread?.revision ?? 0;
  const running = Boolean(store.activeTurn(props.scope));
  if (current?.switchPending) {
    return { target: current.switchPending, revision, busy: true, running, eventSeq: null };
  }
  const target = switchTarget.value;
  if (!target) return null;
  const events = timelineEvents.value;
  // The latest switch event is the boundary: a cancellation carries no target,
  // so it clears any historical same-target pending switch; a set only counts
  // while it still matches the persisted target.
  const switchEvent = [...events].reverse().find((event) => event.kind === "switch");
  if (!switchEvent) return null;
  const switchEventTarget = switchTargetFromEvent(switchEvent);
  if (!switchEventTarget || !sameSwitchTarget(switchEventTarget, target)) return null;
  // The target is set for later turns, but it only becomes pending while no
  // reply or turn has started under it yet.
  const applied = events.some((event) => {
    if (event.seq <= switchEvent.seq) return false;
    if (event.kind === "message") return true;
    return event.kind === "lifecycle" && timelinePart(event).action === "turn.started";
  });
  if (applied) return null;
  return { target, revision, busy: false, running, eventSeq: switchEvent.seq };
});
const runningMemberIds = computed(() =>
  (pane.value?.queue ?? [])
    .filter((item) => item.state === "running" && item.memberId)
    .map((item) => item.memberId!),
);
const leadMemberId = computed(() => pane.value?.members.find((member) => member.role === "lead")?.id);
const memberOnlineIds = computed<string[] | undefined>(() => {
  const thread = pane.value?.thread;
  if (!thread) return undefined;
  const status = store.data.runtimes[thread.executionInstanceId ?? props.scope.instanceId]?.health;
  if (!status) return undefined;
  return status.online ? avatarMembers.value.map((member) => member.id) : [];
});

function toggleUsage(event?: MouseEvent): void {
  if (!showUsage.value && event?.currentTarget instanceof HTMLElement) {
    const rect = event.currentTarget.getBoundingClientRect();
    usageAnchor.value = { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
    usageTrigger.value = event.currentTarget;
  }
  showUsage.value = !showUsage.value;
}
watch(usage, (value) => {
  if (!value && showUsage.value) showUsage.value = false;
});
function mentionMember(member: AvatarMember): void {
  const name = member.name?.trim();
  const handle = name && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) ? name : member.id;
  composer.value?.insertMention(handle);
}
function inspectMember(): void {
  groupSettingsView.value = "members";
}

/** Cold-open Group Topic extras are resolved concurrently by refresh() and
 *  resolveParentKind(), and pane switches can re-enter refresh(); coalesce
 *  same-scope loads inside a short window so participants/policies are not
 *  fetched 2–3× for one opening. */
const groupExtrasInFlight = new Map<string, { members?: Promise<unknown>; policy?: Promise<unknown> }>();
function loadGroupExtrasOnce(): void {
  const scope = props.scope;
  const pane = store.pane(scope);
  const key = `${scope.instanceId}:${scope.threadId}`;
  const entry = groupExtrasInFlight.get(key) ?? {};
  groupExtrasInFlight.set(key, entry);
  if (adapter.value.capabilities.participants && groupLike.value && !entry.members && !pane?.membersLoaded && !pane?.membersLoading) {
    entry.members = store.loadMembers(scope).catch(() => {});
    void entry.members.finally(() => {
      if (groupExtrasInFlight.get(key) === entry) groupExtrasInFlight.delete(key);
    });
  }
  if (adapter.value.capabilities.policies && groupLike.value && !entry.policy && !pane?.policy) {
    entry.policy = store.loadPolicy(scope).catch(() => {});
    void entry.policy.finally(() => {
      if (groupExtrasInFlight.get(key) === entry) groupExtrasInFlight.delete(key);
    });
  }
}

async function refresh(): Promise<void> {
  store.ensurePane(props.scope);
  if (props.autoLoad === false) return;
  const account = store.accountEpoch();
  await Promise.allSettled([store.loadThread(props.scope), store.loadTimeline(props.scope)]);
  // A Topic's parent kind decides whether the group surfaces exist; resolving
  // it before the extras keeps a cold-open Group Topic from losing them.
  await resolveParentKind();
  if (account !== store.accountEpoch()) return;
  if (pane.value?.thread) {
    const resolvedAvatar = avatarForThread(pane.value.thread, pane.value.events);
    rememberThreadAvatar(pane.value.thread.id, resolvedAvatar, pane.value.thread.revision);
  }
  const extras: Promise<unknown>[] = [store.loadInteractions(props.scope), store.loadQueue(props.scope)];
  loadGroupExtrasOnce();
  await Promise.allSettled(extras);
}

const parentResolution = shallowRef<Promise<unknown> | null>(null);
let parentResolvedFor: string | null = null;
const resolveParentKind = async (): Promise<void> => {
  const thread = pane.value?.thread;
  if (!thread || thread.kind !== "topic" || !thread.parentThreadId) return;
  const parentId = thread.parentThreadId;
  if (parentResolvedFor === parentId && parentThread.value) return;
  if (parentThread.value) {
    parentResolvedFor = parentId;
    return;
  }
  if (!parentResolution.value) {
    parentResolution.value = store.loadThread({ instanceId: props.scope.instanceId, threadId: parentId });
  }
  try {
    const parent = await parentResolution.value as Thread;
    if (pane.value?.thread?.parentThreadId !== parentId) return;
    parentResolvedFor = parentId;
    resolvedParentId.value = parentId;
    resolvedParentKind.value = parent.kind;
    // The parent is known now; load this Topic's roster and policy when it
    // turns out to belong to a Group (coalesced by loadGroupExtrasOnce).
    if (parent.kind === "group") loadGroupExtrasOnce();
  } catch {
    // A missing parent simply keeps the Topic's own (group) loading path.
  } finally {
    parentResolution.value = null;
  }
};

// The pane refresh can finish before another caller's thread read (for
// example the Team panel's cold-restore load) lands. Load group extras when
// the group kind actually becomes available instead of only once in refresh().
watch(
  () => (groupLike.value && (adapter.value.capabilities.participants || adapter.value.capabilities.policies) ? kind.value : null),
  (availableKind) => {
    if (availableKind) loadGroupExtrasOnce();
  },
);

onMounted(() => {
  // The active transcript owns scrolling. Add the mobile prelude before its first
  // child so banners and panels share its inset, scroll, and keyboard reading order.
  const scrollport = transcript.value?.querySelector(".thread-timeline");
  if (scrollport) {
    const target = document.createElement("div");
    target.className = "thread-pane-mobile-prelude";
    scrollport.prepend(target);
    mobilePrelude.value = target;
  }
  store.openPane(props.scope);
  unsubscribeEvents = store.subscribe((event) => {
    if (event.type !== "thread.event") return;
    if (event.instanceId !== props.scope.instanceId || event.threadId !== props.scope.threadId) return;
    if (event.event.kind !== "lifecycle") return;
    void store.loadQueue(props.scope).catch(() => {});
  });
  void refresh();
  void resolveParentKind();
});
onBeforeUnmount(() => {
  unsubscribeEvents?.();
  unsubscribeEvents = null;
  window.removeEventListener("focus", recheckCompactOnWindowFocus);
  resetCompactState();
  // A pending executor write must not fire after this pane is gone:
  // WorkbenchShell keys panes by scope, so leaving a session unmounts
  // rather than switching props, and the scope watch never runs.
  statusExecutorEpoch += 1;
  store.closePane(props.scope);
});
watch(
  () => store.recentNamespace(),
  () => {
    groupExtrasInFlight.clear();
    resetCompactState();
    void refresh();
    void resolveParentKind();
  },
);
watch(
  () => [props.scope.instanceId, props.scope.threadId],
  (_next, previous) => {
    if (previous) store.closePane({ instanceId: previous[0]!, threadId: previous[1]! });
    groupSettingsView.value = null;
    showPersona.value = false;
    closeWorktree();
    showRemoval.value = false;
    store.openPane(props.scope);
    showTrace.value = false;
    showFork.value = false;
    showImpact.value = false;
    showSubagents.value = false;
    closeWorktree();
    resetCompactState();
    showUsage.value = false;
    permissionPending.value = null;
    permissionEpoch += 1;
    statusExecutorError.value = null;
    statusExecutorEpoch += 1;
    statusExecutorBusy.value = false;
    retryingTurnId.value = null;
    retryOpToken = null;
    void refresh();
    void resolveParentKind();
  },
);

let unsubscribeEvents: (() => void) | null = null;

/** One-click recovery of a failed turn: replay its original prompt straight
 *  through `turns.send` (a slash-looking prompt is the user's text, not a
 *  command re-interpretation). Single-flight, and the scope is captured so a
 *  late reply cannot write another conversation's error. */
async function retryFailedTurn(payload: { turnId: string; draft: ThreadSendDraft }): Promise<void> {
  if (retryingTurnId.value !== null) return;
  const scopeAtRetry = { ...props.scope };
  const token = Symbol();
  retryOpToken = token;
  retryingTurnId.value = payload.turnId;
  composerError.value = null;
  try {
    await store.send(scopeAtRetry, payload.draft);
    void store.loadQueue(scopeAtRetry).catch(() => {});
  } catch (error) {
    if (scopeKey(props.scope) === scopeKey(scopeAtRetry)) {
      composerError.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (retryOpToken === token) {
      retryOpToken = null;
      retryingTurnId.value = null;
    }
  }
}

function teamMentionsFor(text: string): ReturnType<typeof parseTeamMentions> | null {
  if (!props.teamLead) return null;
  const members = props.teamMembers ?? [];
  if (!members.length) return null;
  const mentions = parseTeamMentions(text, members);
  return mentions.memberThreadIds.length > 0 ? mentions : null;
}

/** Keep the draft and its attachments when an @member dispatch cannot carry them. */
function beforeComposerSend(payload: ThreadComposerPayload): boolean {
  if (payload.attachments?.length && teamMentionsFor(payload.text.trim())) {
    composerError.value = copy(
      "Remove attachments before dispatching to a team member.",
      "带附件时不能 @成员 派活，请先移除附件。",
    );
    return false;
  }
  return true;
}

async function send(payload: ThreadComposerPayload): Promise<void> {
  composerError.value = null;
  const text = payload.text.trim();
  const mentions = teamMentionsFor(text);
  if (mentions) {
    if (payload.attachments?.length) {
      composerError.value = copy(
        "Remove attachments before dispatching to a team member.",
        "带附件时不能 @成员 派活，请先移除附件。",
      );
      return;
    }
    try {
      const result = await dispatchTeamMembers(store, {
        instanceId: props.scope.instanceId,
        leadThreadId: props.scope.threadId,
        memberThreadIds: mentions.memberThreadIds,
        text: mentions.text,
        requestId: randomUuid(),
      });
      if (result.dispatches?.length) emit("team-dispatched", result.dispatches);
      await store.loadTimeline(props.scope).catch(() => undefined);
    } catch (error) {
      composerError.value = error instanceof Error ? error.message : String(error);
    }
    return;
  }
  if (!payload.attachments?.length && text === "/compact") {
    // Exact, attachment-less `/compact` is native compaction — the same
    // request and state as the popover action. It must never fall through
    // to plugin commands, turns.send, or memory injection.
    await compactContext();
    return;
  }
  if (!payload.attachments?.length && text.startsWith("/")) {
    try {
      const command = await store.execCommand(props.scope, text);
      if (command.handled) {
        await Promise.allSettled([
          store.loadThread(props.scope),
          store.loadTimeline(props.scope),
        ]);
        return;
      }
    } catch (error) {
      // Only an unavailable command RPC falls back to turns.send inside the
      // store. A command that ran and failed must surface instead of being
      // replayed to the agent as a prompt.
      composerError.value = error instanceof Error ? error.message : String(error);
      return;
    }
  }
  const draft: ThreadSendDraft = {
    text,
    ...(payload.mentions ? { mentions: payload.mentions } : {}),
    ...(payload.attachments?.length
      ? { attachments: payload.attachments.map(toSendAttachment) }
      : {}),
  };
  try {
    await store.send(props.scope, draft);
    void store.loadQueue(props.scope).catch(() => {});
  } catch (error) {
    composerError.value = error instanceof Error ? error.message : String(error);
  }
}

async function stopAll(): Promise<void> {
  const turn = activeTurn.value;
  if (!turn) return;
  try {
    await store.cancel(props.scope, { runId: turn.id });
  } catch (error) {
    composerError.value = error instanceof Error ? error.message : String(error);
  }
}

async function switchTo(target: ThreadSwitchTarget): Promise<void> {
  try {
    await store.switchSet(props.scope, target, pane.value?.thread?.revision);
  } catch {
    // The engine stores the error for the pane's visible alert.
  }
}

async function cancelSwitch(revision: number): Promise<void> {
  try {
    await store.switchCancel(props.scope, revision);
  } catch {
    // Same as switchTo: the pane owns the user-visible error.
  }
}

async function archive(archived: boolean): Promise<void> {
  try {
    await store.archiveThread(props.scope, archived, pane.value?.thread?.revision);
  } catch {
    // Pane keeps the error.
  }
}

function isInteractionClosed(error: unknown): boolean {
  return error instanceof ThreadRpcError && error.code === "interaction-closed";
}

/**
 * The kernel already settled this question elsewhere (typed
 * interaction-closed): the local card is stale, not a failed own answer.
 * Re-read the instance's interactions once through `loadInstanceInteractions`
 * — the same authorized list+merge that `loadInteractions` wraps, without
 * writing a load failure into this pane's `error`. The store merge then flips
 * the item out of `open` and the normal openInteraction/#924 path takes over —
 * no resend, no receipt claiming this pane answered. If the re-read fails or
 * still shows the id open, the typed closed fact alone retires the local card
 * via the form's local `gone` outcome — but only while this pane still shows
 * that question (a merge that did land flips it out of `open`, so the same
 * check retires the need for a snapshot), so the fallback never fires into a
 * pane that has moved on.
 * Scoped to the pane that started the submit: a pane switch abandons the local
 * fallback so another conversation is never touched.
 */
async function handleInteractionClosed(interactionId: string, scopeAtSubmit: ThreadScope): Promise<void> {
  const stillThisPane = (): boolean => paneRoot.value !== null
    && scopeKey(props.scope) === scopeKey(scopeAtSubmit)
    && openInteraction.value?.id === interactionId;
  if (!stillThisPane()) return;
  try {
    await store.loadInstanceInteractions(scopeAtSubmit.instanceId);
  } catch {
    // Local explanation only: the typed closed fact already retires the card.
  }
  await nextTick();
  if (!stillThisPane()) return;
  interactionForm.value?.finish("gone", interactionId);
}

async function respond(answer: string | Record<string, JsonValue>): Promise<void> {
  const interaction = openInteraction.value;
  if (!interaction) return;
  const scopeAtSubmit = { ...props.scope };
  try {
    const settled = await store.respondInteraction(props.scope, interaction.id, answer);
    // The store merge flips the item out of `open` before this await resumes,
    // so `openInteraction` no longer names it and a form-side finish() would
    // be skipped. Record the confirmed receipt here instead; the form keeps
    // rendering the settled item until the next open one replaces it. Only
    // this pane's own confirmations count — a realtime settle from elsewhere
    // stays silent (the drawer entry simply leaves the pending list).
    if (settled.threadId === props.scope.threadId && settled.instanceId === props.scope.instanceId) {
      settleInteraction(settled, "accepted");
    }
    interactionForm.value?.finish("accepted", interaction.id);
  } catch (error) {
    if (isInteractionClosed(error) && interaction.kind === "question") {
      await handleInteractionClosed(interaction.id, scopeAtSubmit);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (openInteraction.value?.id === interaction.id) {
      interactionForm.value?.fail(message, interaction.id);
      composerError.value = message;
    }
  }
}

async function declineInteraction(action: "decline" | "cancel"): Promise<void> {
  const interaction = openInteraction.value;
  if (!interaction) return;
  const scopeAtSubmit = { ...props.scope };
  try {
    const settled = await store.respondInteraction(props.scope, interaction.id, { action });
    if (settled.threadId === props.scope.threadId && settled.instanceId === props.scope.instanceId) {
      settleInteraction(settled, action === "decline" ? "declined" : "cancelled");
    }
    interactionForm.value?.finish(action === "decline" ? "declined" : "cancelled", interaction.id);
  } catch (error) {
    if (isInteractionClosed(error) && interaction.kind === "question") {
      await handleInteractionClosed(interaction.id, scopeAtSubmit);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (openInteraction.value?.id === interaction.id) {
      interactionForm.value?.fail(message, interaction.id);
      composerError.value = message;
    }
  }
}

/** Export the currently loaded conversation as a .md download. Only the
 *  loaded page is in hand, so when older history exists the toast says
 *  "loaded messages" honestly instead of implying a full export. */
function exportMarkdown(): void {
  const current = pane.value;
  const events = current?.events ?? [];
  const { markdown, messageCount } = formatThreadMarkdown({
    title: current?.thread?.title ?? "",
    events,
    // composerMembers already resolved profileId -> display name via
    // threadAvatarMembers; pane.members (RpcMember) carries no name.
    members: composerMembers.value,
    locale: resolveThreadLocale(props.locale),
  });
  if (messageCount === 0) {
    pluginHost?.toast(t("exportMarkdownEmpty"));
    return;
  }
  const filename = buildExportFilename(current?.thread?.title ?? "", current?.thread?.id);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  // Mounted briefly so strict engines (Safari) dispatch the download;
  // the object URL is released on the next tick, after the click.
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  const key = current?.hasMore ? "exportMarkdownLoadedDone" : "exportMarkdownDone";
  pluginHost?.toast(t(key).replace("{count}", () => String(messageCount)));
}

async function writeClipboardText(markdown: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch {
      // Non-secure contexts and permission prompts can block the async API.
    }
  }
  if (typeof document.execCommand !== "function") return false;
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = markdown;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** Copy the currently loaded conversation to the clipboard; older history
 *  still on the server is named honestly in the partial toast. */
async function copyMarkdown(): Promise<void> {
  const current = pane.value;
  const { markdown, messageCount } = formatThreadMarkdown({
    title: current?.thread?.title ?? "",
    events: current?.events ?? [],
    members: composerMembers.value,
    locale: resolveThreadLocale(props.locale),
  });
  if (messageCount === 0) {
    pluginHost?.toast(t("exportMarkdownEmpty"));
    return;
  }
  if (!(await writeClipboardText(markdown))) {
    pluginHost?.toast(t("copyMarkdownFailed"));
    return;
  }
  const key = current?.hasMore ? "copyMarkdownPartial" : "copyMarkdownSuccess";
  pluginHost?.toast(t(key).replace("{count}", () => String(messageCount)));
}
function openTrace(turnId?: string): void {
  if (turnId) {
    traceTurnId.value = turnId;
    showTrace.value = true;
    return;
  }
  if (showTrace.value && traceTurnId.value === null) {
    showTrace.value = false;
    return;
  }
  traceTurnId.value = null;
  showTrace.value = true;
}

function openFork(boundary?: ForkBoundary | null): void {
  forkBoundary.value = boundary ?? null;
  showFork.value = true;
}

function openImpact(action: "clear" | "delete"): void {
  impactAction.value = action;
  showImpact.value = true;
}

function openSubagents(turnId: string): void {
  subagentTurnId.value = turnId;
  showSubagents.value = true;
}

function forkCreated(scope: ThreadScope): void {
  showFork.value = false;
  emit("open", scope);
}

function splitTo(scope: ThreadScope): void {
  showSubagents.value = false;
  emit("split", scope);
}

function impactCleared(): void {
  showImpact.value = false;
  void refresh();
}

function impactDeleted(scope: ThreadScope): void {
  showImpact.value = false;
  emit("deleted", scope);
}

function togglePersona(): void {
  showPersona.value = !showPersona.value;
}

/** Group surfaces live in the shared drawer; they open once the parent is
 *  known to be a Group (see resolveParentKind). */
function openGroupView(view: "members" | "policy" | "roundtable"): void {
  if (!isGroupTopic.value && kind.value !== "group") return;
  groupSettingsView.value = groupSettingsView.value === view ? null : view;
}

const worktreePanel = ref<HTMLElement | null>(null);
const worktreeDragY = ref(0);
const worktreeDragging = ref(false);
let worktreeStartY = 0;
let worktreeClosed = false;

/** CSS custom property the mobile sheet's inline transform is driven from. */
const worktreeDragStyle = computed(() => worktreeDragY.value
  ? { "--thread-worktree-drag-y": `${worktreeDragY.value}px` } as Record<string, string>
  : undefined);

/** The entrance keyframes and the sheet gesture share an animated property
 *  in their past lives; with `backwards` fill the gesture's own transform
 *  channel is what a finger writes, so it moves 1:1 from the first frame. */
const worktreeGestured = ref(false);

function openWorktree(): void {
  worktreeClosed = false;
  worktreeGestured.value = false;
  showWorktree.value = true;
}
function closeWorktree(): void {
  if (worktreeClosed) return;
  worktreeClosed = true;
  showWorktree.value = false;
  worktreeGestured.value = false;
}

function dismissWorktree(): void {
  if (worktreeClosed) return;
  // A child dialog sits above this drawer and owns the top layer; its own scrim
  // handles dismissal, so an outside click must not tear down both at once.
  if (modalLayers.value[modalLayers.value.length - 1]?.close !== closeWorktree) return;
  navigateBack();
}

function worktreePointerDown(event: PointerEvent): void {
  if (event.isPrimary === false || (event.pointerType === "mouse" && event.button !== 0)) return;
  worktreeStartY = event.clientY;
  worktreeDragY.value = 0;
  worktreeGestured.value = true;
  worktreeDragging.value = true;
  (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
}

function worktreePointerMove(event: PointerEvent): void {
  if (!worktreeDragging.value || event.isPrimary === false) return;
  worktreeDragY.value = Math.max(0, event.clientY - worktreeStartY);
}

function worktreePointerUp(): void {
  if (!worktreeDragging.value) return;
  worktreeDragging.value = false;
  const dragged = worktreeDragY.value;
  worktreeDragY.value = 0;
  if (dragged > 88) dismissWorktree();
}

function worktreePointerCancel(): void {
  worktreeDragging.value = false;
  worktreeDragY.value = 0;
}

const WorktreeA11y = defineComponent({
  setup() {
    useModalA11y(worktreePanel, closeWorktree, { mobileOnly: false });
    return () => null;
  },
});

async function leaveMobileDetails(run: () => void): Promise<void> {
  emit("close-mobile-details");
  // Release the sheet's focus and scroll lock before the next panel mounts.
  await nextTick();
  run();
}

function openMobileConversationAction(action: MobileConversationAction): void {
  void leaveMobileDetails(() => {
    switch (action) {
      case "trace": openTrace(); return;
      case "fork": openFork(); return;
      case "clear": openImpact("clear"); return;
      case "archive": void archive(pane.value?.thread?.status !== "archived"); return;
      case "delete": openImpact("delete"); return;
      case "members": openGroupView("members"); return;
      case "policy": openGroupView("policy"); return;
      case "persona": togglePersona(); return;
      case "worktree": openWorktree(); return;
      case "roundtable": openGroupView("roundtable"); return;
      case "export-markdown": exportMarkdown(); return;
      case "copy-markdown": void copyMarkdown(); return;
    }
  });
}

async function sendStarter(text: string): Promise<void> {
  await send({ text });
}

function botRemoved(): void {
  showRemoval.value = false;
  showPersona.value = false;
  emit("removed", props.scope);
}

</script>

<template>
  <article ref="paneRoot" class="thread-pane" :class="{ 'has-mobile-chrome': mobileChrome }" data-test="thread-pane" :data-thread-key="pane?.key ?? ''">
    <Teleport :to="mobilePrelude ?? undefined" :disabled="!mobileChrome || !mobilePrelude">
    <ThreadHeader
      v-if="hideHeader !== true"
      :mobile-chrome="mobileChrome"
      :scope="scope"
      :store="store"
      :thread="pane?.thread ?? null"
      :adapter="adapter"
      :avatar="pane?.thread ? inheritedAvatarFor(pane.thread, pane.events) : undefined"
      :driver="store.driverFor(scope)"
      :members="avatarMembers"
      :execution-label="executionLabel"
      :description="currentGroupDescription"
      :bot-disabled="botDisabledState"
      :switch-pending="pane?.switchPending ?? null"
      :switch-error="switchError"
      :usage="usage"
      :usage-source="usageSource"
      :group-topic="isGroupTopic"
      :group-unknown="kind === 'topic' && !parentResolved"
      :pane-mod-available="paneModAvailable"
      @usage="toggleUsage"
      @terminal-takeover="requestTerminalTakeover"
      @switch="switchTo"
      @cancel-switch="cancelSwitch"
      @archive="archive"
      @fork="openFork()"
      @clear="openImpact('clear')"
      @delete="openImpact('delete')"
      @open="emit('open', $event)"
      @open-new-tab="emit('open-new-tab', $event)"
      @created-untitled="emit('created-untitled', $event)"
      @archived-current="emit('archived-current', $event)"
      @members="openGroupView('members')"
      @policy="openGroupView('policy')"
      @persona="togglePersona"
      @worktree="openWorktree"
      @roundtable="openGroupView('roundtable')"
      @trace="openTrace()"
      @export-markdown="exportMarkdown"
      @copy-markdown="copyMarkdown"
      :locale="locale"
    />

    <MobileSessionDetailsSheet
      v-if="mobileChrome && mobileDetailsOpen"
      :store="store"
      :scope="scope"
      :thread="pane?.thread ?? null"
      :adapter="adapter"
      :driver="store.driverFor(scope)"
      :avatar="pane?.thread ? inheritedAvatarFor(pane.thread, pane.events) : undefined"
      :description="currentGroupDescription"
      :members="avatarMembers"
      :usage="usage"
      :usage-source="usageSource"
      :inbox-count="inboxCount ?? 0"
      :can-create="canCreate"
      :group-topic="isGroupTopic"
      :group-unknown="kind === 'topic' && !parentResolved"
      :pane-mod-available="paneModAvailable"
      :locale="locale"
      @terminal-takeover="requestTerminalTakeover"
      @close="emit('close-mobile-details')"
      @conversation="openMobileConversationAction"
      @workbench="(action) => leaveMobileDetails(() => emit('mobile-workbench', action))"
      @open="(target) => leaveMobileDetails(() => emit('open', target))"
      @open-new-tab="(target) => leaveMobileDetails(() => emit('open-new-tab', target))"
      @created-untitled="(target) => leaveMobileDetails(() => emit('created-untitled', target))"
      @archived-current="(target) => leaveMobileDetails(() => emit('archived-current', target))"
    />

    <p v-if="mobileChrome && switchError" class="thread-pane-error mobile-switch-error" role="alert" data-test="thread-switch-error">
      {{ switchError }}
    </p>
    <PluginSlot name="pane.banner" :context="{ scope, thread: pane?.thread ?? undefined }" />
    <PluginSlot name="thread.banner" :context="{ scope, thread: pane?.thread ?? undefined }" />
    <Transition name="thread-fade">
      <aside v-if="forkOrigin" class="thread-pane-handoff" data-test="thread-fork-origin">
        <p>{{ t('forkSource') }} <strong>{{ forkOrigin.title }}</strong></p>
        <button type="button" data-test="thread-fork-return" @click="emit('open', forkOrigin.scope)">{{ t('forkReturnSource') }}</button>
      </aside>
    </Transition>
    <RoundStrip
      v-if="kind === 'group' && pane?.thread"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :events="pane.events"
      :locale="locale"
    />
    <PeerChipGroup
      v-if="kind === 'group' && avatarMembers.length"
      :members="avatarMembers"
      :running-ids="runningMemberIds"
      :online-ids="memberOnlineIds"
      :lead-id="leadMemberId"
      @mention="mentionMember"
      @inspect="inspectMember"
    />
    <Transition name="thread-fade">
      <UsagePopover
        v-if="showUsage && usage"
        :usage="usage"
        :source="usageSource"
        :anchor="usageAnchor"
        :trigger="usageTrigger"
        :locale="locale"
        :compact-availability="compactAvailability"
        :compact-reason="compactReason"
        :compact-busy="compactBusy"
        :compact-outcome="compactOutcome"
        :compact-error-reason="compactErrorReason"
        @compact="compactContext"
        @dismiss="showUsage = false"
      />
    </Transition>
    <p v-if="statusExecutorError" class="thread-pane-error" role="alert" data-test="status-executor-error">
      {{ statusExecutorError }}
    </p>
    <Transition name="thread-fade">
      <p v-if="!showUsage && compactBusy" class="thread-compact-status" role="status" data-test="thread-compact-status">
        {{ i18nT("chat.usage.compactBusy") }}
      </p>
      <p v-else-if="!showUsage && compactOutcome === 'success'" class="thread-compact-status" role="status" data-test="thread-compact-success">
        {{ i18nT("chat.usage.compactSuccess") }}
      </p>
      <p v-else-if="!showUsage && compactOutcome === 'error'" class="thread-pane-error" role="alert" data-test="thread-compact-error">
        {{ compactErrorText }}
      </p>
    </Transition>
    <Transition name="thread-fade">
      <p v-if="composerError" class="thread-pane-error" role="alert" data-test="thread-pane-error">
        {{ composerError }}
      </p>
      <p v-else-if="pane?.timelineError" class="thread-pane-error" role="alert" data-test="thread-timeline-error">
        {{ pane.timelineError }}
      </p>
    </Transition>

    <GroupSettingsDrawer
      v-if="groupSettingsView && pane?.thread && groupDrawerVisible"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :policy="pane.policy ?? null"
      :events="pane.events"
      :locale="locale"
      :view="groupSettingsView"
      @close="groupSettingsView = null"
    />

    <BotEmptyState
      v-if="botEmpty && pane?.thread"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :events="pane.events"
      :disabled="botDisabledState"
      :locale="locale"
      @starter="sendStarter"
    />
    <PluginSlot v-else-if="pane?.timelineLoaded && !pane.events.some((event) => event.kind === 'message')" name="pane.empty" :context="{ scope, thread: pane?.thread ?? undefined }" />
    </Teleport>

    <div ref="transcript" class="thread-pane-transcript">
      <ThreadTimeline
        :events="pane?.events ?? []"
        :notices="pane?.commandReplies ?? []"
        :scope="scope"
        :thread="pane?.thread ?? undefined"
        :kind="kind"
        :members="avatarMembers"
        :driver="store.driverFor(scope)"
        :loading="pane?.timelineLoading ?? false"
        :loading-older="pane?.loadingOlder ?? false"
        :has-more="pane?.hasMore ?? false"
        :team-members="teamLead ? (teamMembers ?? []) : []"
        :team-dispatches="teamLead ? (teamDispatches ?? []) : []"
        :instance-name="(id) => store.instanceNameFor(id)"
        :can-open-scheduled="true"
        :shortcut-active="shortcutActive"
        :can-retry="canRetryFailedTurn"
        :can-quote="canRetryFailedTurn"
        :retrying-turn-id="retryingTurnId"
        :active-turn-id="store.activeTurn(scope)?.turnId ?? null"
        :pending-switch="pendingSwitch"
        @open-scheduled="emit('open-scheduled')"
        @cancel-switch="cancelSwitch"
        @retry="retryFailedTurn"
        :locale="locale"
        :settled-interaction-id="settledFor?.interaction.id"
        @load-older="store.loadOlder(scope)"
        @fork="openFork($event)"
        @trace="openTrace($event)"
        @quote="composer?.insertQuote($event)"
        @inspect-dispatch="emit('inspect-team-dispatch', $event)"
      />
    </div>

    <ThreadInteractionForm
      v-if="openInteraction || settledFor"
      :key="openInteraction ? `${scope.instanceId}:${scope.threadId}:${openInteraction.id}` : `settled:${settledFor!.key}:${settledFor!.interaction.id}`"
      ref="interactionForm"
      :interaction="(openInteraction ?? settledFor!.interaction)"
      :settled-outcome="openInteraction ? null : settledFor!.outcome"
      :draft="interactionDraftFor(openInteraction)"
      :offer-state="openInteraction ? store.interactionOfferState(openInteraction.instanceId, openInteraction.id) : undefined"
      agent-name="Agent"
      :locale="locale"
      @submit="respond"
      @decline="declineInteraction('decline')"
      @cancel="declineInteraction('cancel')"
      @retry-offer="retryInteractionOffer"
      @draft="saveInteractionDraft"
      @goto-settings="gotoAutoReviewSettings"
      @switch-full-access="switchToFullAccessWithConfirm"
    />

    <div
      v-if="paneModAvailable && takeoverActive"
      class="claude-takeover-bar"
      role="status"
      data-test="claude-pane-takeover-bar"
    >
      <span class="claude-takeover-copy">
        {{ t('claudeTakeoverBar') }}
        <code class="claude-takeover-command" data-test="claude-pane-takeover-command">{{ t('claudeTakeoverCommandHint') }}</code>
      </span>
      <button
        type="button"
        class="claude-takeover-dismiss"
        data-test="claude-pane-takeover-dismiss"
        :aria-label="t('claudeTakeoverDismiss')"
        :title="t('claudeTakeoverDismiss')"
        @click="dismissTerminalTakeover"
      ><X :size="14" aria-hidden="true" /></button>
    </div>

    <ThreadComposer
      ref="composer"
      :adapter="adapter"
      :commands="commands"
      :scope="scope"
      :thread="pane?.thread ?? undefined"
      :draft-key="`${scope.instanceId}:${scope.threadId}`"
      :locale="locale"
      :usage="usage"
      :usage-source="usageSource"
      :switch-target="switchTarget"
      :disabled="!pane?.thread || botDisabledState"
      :placeholder="kind === 'direct' ? t('directComposerPlaceholder') : undefined"
      :streaming="!!activeTurn"
      :store="store"
      :members="composerMembers"
      :peers="composerPeers"
      :team-members="teamCompletionMembers"
      :queue="pane?.queue ?? []"
      :queue-paused="pane?.queuePaused ?? false"
      :events="pane?.events ?? []"
      :controls="composerControlsVisible"
      :before-send="beforeComposerSend"
      :takeover-paused="paneModAvailable && takeoverActive"
      @send="send"
      @stop="stopAll"
      @stop-all="stopAll"
      @open-usage="toggleUsage"
      @switch="switchTo"
      @commands-needed="store.loadCommands(scope.instanceId)"
    >
      <template #leading>
        <PermissionSelector
          v-if="pane?.thread && kind !== 'group'"
          :model-value="threadPermissionMode"
          :inherited="permissionInherited"
          :disabled="!pane?.thread || botDisabledState"
          :busy="permissionPending !== null"
          :locale="locale"
          :on-commit-mode="commitPermissionMode"
          @update:model-value="updatePermissionMode"
        />
        <StatusExecutorSelector
          v-if="statusExecutorVisible"
          :model-value="confirmedStatusExecutor"
          :disabled="!pane?.thread || botDisabledState"
          :busy="statusExecutorBusy"
          :locale="locale"
          @update:model-value="updateStatusExecutor"
        />
      </template>
      <template #controls>
        <ThreadSwitchControl
          v-if="canSwitchTarget && pane?.thread"
          :store="store"
          :scope="scope"
          :thread="pane.thread"
          :agent="targetAgent"
          :execution-instance-id="targetMachine"
          :model="pane.thread.switchTarget?.model"
          :effort="pane.thread.switchTarget?.effort"
          :member-id="leadMemberId"
          :locale="locale"
          @apply="switchTo"
        />
      </template>
      <template v-if="composerWorkspace || usage" #footer>
        <div
          v-if="composerWorkspace"
          class="thread-pane-workspace"
          data-test="composer-workspace-chip"
          :title="composerWorkspace.title"
        >
          <Lock v-if="composerWorkspace.isPrivate" :size="12" aria-hidden="true" />
          <Monitor v-else :size="13" aria-hidden="true" />
          <span class="thread-pane-workspace-name">{{ composerWorkspace.label }}</span>
          <span v-if="composerWorkspace.machine" class="thread-pane-workspace-machine">@{{ composerWorkspace.machine }}</span>
        </div>
        <span v-else class="thread-pane-footer-spacer" />
        <button
          v-if="usage"
          type="button"
          class="thread-pane-usage"
          data-test="thread-usage"
          :data-tone="usageTone"
          :data-source="usageSource ?? 'none'"
          :aria-label="usageLabel"
          :title="usageLabel"
          aria-haspopup="dialog"
          :aria-expanded="showUsage"
          @click="toggleUsage"
        >
          <svg
            :width="RING_SIZE"
            :height="RING_SIZE"
            :viewBox="`0 0 ${RING_SIZE} ${RING_SIZE}`"
            class="thread-pane-usage-ring"
            aria-hidden="true"
            focusable="false"
          >
            <circle
              :cx="RING_SIZE / 2"
              :cy="RING_SIZE / 2"
              :r="RING_RADIUS"
              fill="none"
              stroke="var(--fill-track)"
              :stroke-width="RING_STROKE"
            />
            <circle
              :cx="RING_SIZE / 2"
              :cy="RING_SIZE / 2"
              :r="RING_RADIUS"
              fill="none"
              stroke="currentColor"
              :stroke-width="RING_STROKE"
              :stroke-dasharray="RING_CIRCUMFERENCE"
              :stroke-dashoffset="usageDashOffset"
              stroke-linecap="round"
              :transform="`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`"
            />
          </svg>
          <span v-if="usagePercent" data-test="thread-usage-percent">{{ usagePercent }}</span>
        </button>
      </template>
    </ThreadComposer>

    <BotSettingsDrawer
      v-if="showPersona && pane?.thread && kind === 'direct'"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :events="pane.events"
      :locale="locale"
      @close="showPersona = false"
      @remove="showRemoval = true"
    />

    <BotRemovalDialog
      v-if="showRemoval && pane?.thread"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :locale="locale"
      @close="showRemoval = false"
      @removed="botRemoved"
    />

    <Teleport to="body">
      <template v-if="showWorktree">
        <div class="thread-worktree-backdrop" data-test="thread-worktree-backdrop" @click="dismissWorktree" />
        <WorktreeA11y />
        <section
          ref="worktreePanel"
          class="thread-worktree-drawer"
          :class="{ dragging: worktreeDragging, 'worktree-gestured': worktreeGestured }"
          :style="worktreeDragStyle"
          data-test="thread-worktree-panel"
          role="dialog"
          aria-modal="true"
          :aria-label="t('worktree')"
          tabindex="-1"
        >
          <div
            class="thread-worktree-grabber"
            data-test="thread-worktree-grabber"
            aria-hidden="true"
            @pointerdown="worktreePointerDown"
            @pointermove="worktreePointerMove"
            @pointerup="worktreePointerUp"
            @pointercancel="worktreePointerCancel"
          ><span /></div>
          <header class="thread-worktree-head">
            <h2>{{ t('worktree') }}</h2>
            <button
              type="button"
              class="thread-worktree-close"
              data-test="thread-worktree-close"
              :aria-label="copy('Close', '关闭')"
              :title="copy('Close', '关闭')"
              @click="dismissWorktree"
            ><X :size="16" aria-hidden="true" /></button>
          </header>
          <div class="thread-worktree-body">
            <PluginSlot name="thread.worktree" :context="{ scope, thread: pane?.thread ?? undefined, store }">
              <ConversationWorktreePanel :store="store" :scope="scope" :thread="pane?.thread ?? null" :locale="locale" />
            </PluginSlot>
          </div>
        </section>
      </template>
    </Teleport>

    <TraceOverlayDrawer
      :open="showTrace"
      :store="store"
      :scope="scope"
      :thread="pane?.thread ?? null"
      :turn-id="traceTurnId"
      :locale="locale"
      @close="showTrace = false"
      @subagents="openSubagents"
      @fork="openFork({ runId: $event })"
    />

    <ForkTopicDialog
      :open="showFork"
      :store="store"
      :scope="scope"
      :thread="pane?.thread ?? null"
      :events="pane?.events ?? []"
      :boundary="forkBoundary"
      :locale="locale"
      @close="showFork = false"
      @created="forkCreated"
    />

    <ThreadImpactDialog
      :open="showImpact"
      :store="store"
      :scope="scope"
      :thread="pane?.thread ?? null"
      :action="impactAction"
      :locale="locale"
      @close="showImpact = false"
      @cleared="impactCleared"
      @deleted="impactDeleted($event.scope)"
    />

    <SubagentTraceDialog
      :open="showSubagents"
      :store="store"
      :scope="scope"
      :thread="pane?.thread ?? null"
      :turn-id="subagentTurnId"
      :locale="locale"
      @close="showSubagents = false"
      @open-scope="splitTo($event)"
    />
  </article>
</template>

<style scoped>
.thread-pane {
  --thread-canvas-rgb: var(--c-raised);
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  /* UI-045 A: on desktop the pane is transparent so the .workbench-main
     canvas is the only colour source and the connected window tab truly
     merges into the body. Mobile/full-width chrome keeps --bg. */
  background: transparent;
}
/* UI-077: the slot mirrors the real painted canvas behind this pane so
   bottom-fade overlays (the timeline jump scrim) dissolve into the same RGB
   layer instead of a nearby token. Desktop light uses the raised main sheet;
   dark uses its L1 surface. Right-sidebar panes sit on L1 surface in both
   themes; mobile and mobile-chrome panes paint --bg themselves. */
.dark .thread-pane { --thread-canvas-rgb: var(--c-surface); }
.rsb .thread-pane,
.dark .rsb .thread-pane { --thread-canvas-rgb: var(--c-surface); }
@media (max-width: 1023px) {
  .thread-pane,
  .dark .thread-pane,
  .rsb .thread-pane,
  .dark .rsb .thread-pane {
    --thread-canvas-rgb: var(--c-bg);
    background: var(--bg);
  }
}
.thread-pane.has-mobile-chrome,
.dark .thread-pane.has-mobile-chrome,
.rsb .thread-pane.has-mobile-chrome,
.dark .rsb .thread-pane.has-mobile-chrome {
  --thread-canvas-rgb: var(--c-bg);
  background: var(--bg);
}
.thread-pane :deep(.thread-pane-mobile-prelude) {
  display: contents;
}
.thread-pane.has-mobile-chrome :deep(.thread-timeline) {
  padding-top: calc(var(--mobile-bar-inset, 0px) + 0.75rem);
  scroll-padding-top: var(--mobile-bar-inset, 0px);
}
.thread-pane-error.mobile-switch-error {
  position: sticky;
  top: var(--mobile-bar-inset, 0px);
  z-index: 1;
  background: color-mix(in srgb, var(--danger) 8%, var(--bg));
}
.thread-pane > * {
  flex: none;
}
.thread-pane-transcript {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}
.thread-pane-workspace {
  display: inline-flex;
  min-width: 0;
  max-width: 65%;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-pane-workspace-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-pane-workspace-machine {
  flex: none;
  color: var(--fg-faint, var(--fg-muted));
  font-size: 0.6875rem;
}
.thread-pane-footer-spacer {
  flex: 1 1 auto;
}
.thread-pane-usage {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.5rem;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.25rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.thread-pane-usage:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.thread-pane-usage:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.thread-pane-usage[data-tone="accent"] { color: var(--fg-muted); }
.thread-pane-usage[data-tone="warn"] { color: var(--warning); }
.thread-pane-usage[data-tone="danger"] { color: var(--danger); }
.thread-pane-usage-ring {
  flex: none;
}
@media (max-width: 1023px) {
  .thread-pane-usage {
    min-height: 1.75rem;
  }
}
.thread-pane-error {
  margin: 0;
  padding: 0.5rem 1rem;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  font-size: 0.8125rem;
}
.thread-compact-status {
  margin: 0;
  padding: 0.5rem 1rem;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  font-size: 0.8125rem;
}
.thread-pane-handoff {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border-bottom: 1px solid var(--border);
  background: var(--accent-soft);
  padding: 0.5rem 1rem;
  font-size: 0.75rem;
}
.thread-pane-handoff p { margin: 0; }
.thread-pane-handoff strong { color: var(--fg); }
.thread-pane-handoff button {
  border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--border));
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--accent);
  padding: 0.25rem 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-fade-enter-active,
.thread-fade-leave-active {
  transition: opacity 160ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform 160ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-fade-enter-from,
.thread-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.thread-worktree-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: color-mix(in srgb, var(--bg) 45%, transparent);
  backdrop-filter: blur(2px);
  animation: thread-worktree-fade var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)) both;
}
.thread-worktree-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  z-index: 71;
  display: flex;
  flex-direction: column;
  width: min(34rem, 92vw);
  height: 100dvh;
  max-height: 100dvh;
  overflow: hidden;
  border-left: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface) 94%, var(--bg));
  box-shadow: var(--shadow-pop);
  outline: none;
  transform: translateY(var(--thread-worktree-drag-y, 0px));
  /* The only channel a finger writes; with `backwards` fill the entrance no
     longer overrides it once the sheet has arrived. */
  transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  animation: thread-worktree-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)) backwards;
}
/* While a finger is down the drawer follows it exactly; after the first
   gesture this class keeps the entrance from replaying on release — the
   sheet only springs back through the transform transition above. */
.thread-worktree-drawer.dragging {
  transition: none;
}
.thread-worktree-drawer.worktree-gestured {
  animation: none;
}
.thread-worktree-grabber {
  display: none;
}
.thread-worktree-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 0.75rem 0.625rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.thread-worktree-head h2 {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
}
.thread-worktree-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast, 120ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 120ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-worktree-close:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.thread-worktree-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-worktree-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0.875rem 1rem calc(1.25rem + env(safe-area-inset-bottom, 0px));
}
@media (max-width: 639px) {
  .thread-worktree-backdrop {
    background: color-mix(in srgb, var(--bg) 58%, transparent);
    backdrop-filter: blur(4px);
  }
  .thread-worktree-drawer {
    inset: auto 0 0;
    width: 100%;
    height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    max-height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    border: 1px solid var(--border);
    border-bottom: 0;
    border-radius: 1.25rem 1.25rem 0 0;
    box-shadow: var(--shadow-pop);
    animation-name: thread-worktree-rise;
  }
  .thread-worktree-grabber {
    display: grid;
    flex: none;
    place-items: center;
    height: 1.375rem;
    touch-action: none;
    cursor: grab;
  }
  .thread-worktree-grabber span {
    width: 2.25rem;
    height: 0.3125rem;
    border-radius: 999px;
    background: var(--border);
  }
  .thread-worktree-close {
    width: 2.75rem;
    height: 2.75rem;
  }
}
@media (pointer: coarse) {
  .thread-worktree-close {
    width: 2.75rem;
    height: 2.75rem;
  }
}
@keyframes thread-worktree-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes thread-worktree-slide {
  from { transform: translateX(100%); }
  to { transform: translateX(0); }
}
@keyframes thread-worktree-rise {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}
.claude-takeover-bar {
  display: flex;
  width: min(48rem, calc(100% - 2rem));
  min-height: 44px;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0 auto 0.5rem;
  padding: 0 0.25rem 0 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.35;
}
.claude-takeover-copy { min-width: 0; overflow-wrap: anywhere; }
.claude-takeover-command {
  display: inline-block;
  margin-left: 0.25rem;
  padding: 0.0625rem 0.3125rem;
  border: 1px solid var(--hairline);
  border-radius: 4px;
  background: var(--raised);
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  white-space: nowrap;
}
.claude-takeover-dismiss {
  display: grid;
  width: 44px;
  height: 44px;
  flex: 0 0 44px;
  place-items: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.claude-takeover-dismiss:hover { background: var(--fill-hover); color: var(--fg); }
.claude-takeover-dismiss:focus-visible { outline: 2px solid var(--focus, var(--fg)); outline-offset: -4px; }
@media (max-width: 640px) {
  .claude-takeover-bar { width: calc(100% - 1.5rem); margin-bottom: 0.375rem; }
}
@media (prefers-reduced-motion: reduce) {
  .thread-fade-enter-active,
  .thread-fade-leave-active,
  .thread-worktree-backdrop,
  .thread-worktree-drawer,
  .thread-worktree-close,
  .claude-takeover-dismiss {
    animation: none;
    transition: none;
  }
}
</style>
