<script setup lang="ts">
import { computed, inject, nextTick, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronDown,
  ArrowLeft,
  Columns2,
  Folder,
  MessagesSquare,
  Hash,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-vue-next";
import { useDirectBotsStore } from "../stores/direct-bots";
import { paneKeyFor, primaryKeyFor, splitPrimaryKey, useSplitLayoutStore } from "../stores/split-layout";
import { useGroupsStore } from "../stores/groups";
import { useConversationCommandsStore } from "../stores/conversation-commands";
import {
  supportsBotDedicatedWorkspaceCleanup,
  supportsConversationTimelineV1,
  supportsDirectTopicFork,
  supportsDirectTopicForkMessage,
  supportsRunsCancelMember,
  useInstancesStore,
} from "../stores/instances";
import type {
  ConversationRunDetailDto,
  ConversationRunDto,
  InteractionValueDto,
  MemberTurnSummaryDto,
  SwitchTargetDto,
  TopicSummaryDto,
} from "@ganglion/xacpx-relay-protocol";
import { MSG, isErrorPayload } from "@ganglion/xacpx-relay-protocol";
import { api } from "../api/client";
import BotAvatar from "./BotAvatar.vue";
import BotHeaderActions from "./BotHeaderActions.vue";
import SeamlessSwitchControl from "./SeamlessSwitchControl.vue";
import PendingSwitchStrip from "./PendingSwitchStrip.vue";
import MobileConnStrip from "./MobileConnStrip.vue";
import MobileSheet from "./MobileSheet.vue";
import MobileSplitPagesButton from "./MobileSplitPagesButton.vue";
import { avatarHasOpenInteraction, botAvatarState } from "../lib/bot-avatar-state";
import ConversationTimeline from "./ConversationTimeline.vue";
import ConversationPromptInput from "./ConversationPromptInput.vue";
import PlanPanel from "./PlanPanel.vue";
import TraceOverlay from "./TraceOverlay.vue";
import { traceEventsToParts } from "../lib/group-run-presentation";
import { compareMemberTurns, runBudgetOf } from "../lib/run-detail";
import { pushToast } from "../lib/use-toasts";
import { sortTopicsNewestFirst } from "../lib/topic-order";
import { useConversationTimelineFeed } from "../lib/use-timeline-feed";
import { activeSpeakerTurnId, type RoomView, type TimelineLiveTurn } from "../lib/room-view";
import { textBubblesOf } from "../lib/turn-presentation";
import { peerMessagesByTurn } from "../lib/timeline-peer";
import BotDialog from "./BotDialog.vue";
import BotRemovalDialog from "./BotRemovalDialog.vue";
import NewTopicDialog from "./NewTopicDialog.vue";
import ForkTopicDialog, { type ForkTopicRequest } from "./ForkTopicDialog.vue";
import { isTerminalRunState } from "../stores/groups";
import TopicSwitcher from "./TopicSwitcher.vue";
import OverflowChipStrip from "./OverflowChipStrip.vue";
import { useIsMobile } from "../lib/use-dropdown";
import { locateTarget } from "../stores/split-layout";
import { backInFlight } from "../lib/mobile-back";

const emit = defineEmits<{
  navigateBot: [instanceId: string, botId: string];
  navigateGroup: [instanceId: string, groupId: string];
  /** Mobile top bar's ←: back to the home list (DashboardView clears the selection). */
  back: [];
}>();

const directBotsStore = useDirectBotsStore();
const splitLayout = useSplitLayoutStore();
const groupsStore = useGroupsStore();
const instancesStore = useInstancesStore();
const { t } = useI18n();

/** The layout primary hosting this pane (provided by SplitWorkbench; null for
 *  the standalone primary pane). Scoped columns open dispatched sessions here. */
const injectedPrimaryKey = inject(splitPrimaryKey, null);

/** The layout + position of the pane this component renders. A pane hosted in a
 *  workbench column trusts that layout's injected key: the same Bot can also own
 *  its own standalone single-column layout, and scanning for it first would
 *  report the wrong page count and open the wrong sheet. Only an independently
 *  mounted pane (the primary Bot view, no workbench) derives its key from the
 *  selection. */
const pagerContext = computed(() => {
  const target = scopedTarget.value ?? (
    directBotsStore.instanceId && directBotsStore.selectedBotId
      ? { kind: "bot" as const, instanceId: directBotsStore.instanceId, botId: directBotsStore.selectedBotId }
      : null
  );
  if (!target) return null;
  const injected = injectedPrimaryKey?.value;
  if (injected) {
    const layout = splitLayout.layoutsByPrimary[injected];
    const index = layout?.columns.findIndex((column) => paneKeyFor(column.target) === paneKeyFor(target)) ?? -1;
    if (layout && index >= 0) return { target, primary: injected, index, total: layout.columns.length };
  }
  const found = locateTarget(splitLayout.layoutsByPrimary, target);
  // A Bot with no layout yet is a lone page that has not been split.
  return {
    target,
    primary: found?.primary ?? primaryKeyFor(target),
    index: found ? found.index : 0,
    total: found ? found.layout.columns.length : 1,
  };
});
function openBotPagesSheet(): void {
  if (!pagerContext.value) return;
  splitLayout.openSplitSheet("pages", pagerContext.value.primary);
}
function openBotAddSheet(): void {
  const context = pagerContext.value;
  if (!context) return;
  splitLayout.ensureLayout(context.primary);
  splitLayout.openSplitSheet("add", context.primary);
}
const bot = computed(() => scopedTarget.value ? scopedBot.value : directBotsStore.currentBot);
// One copy set for the empty Bot page: the intro hint follows the composer's
// state (enabled -> "send a message", disabled Bot -> enable it first, loading ->
// no hint while the composer shows the loading placeholder).
const emptyHint = computed<string | null>(() => {
  if (bot.value?.retired) return null;
  if (bot.value && !bot.value.enabled) return t("bot.chat.emptyHintDisabled");
  if (!viewTopicReady.value) return null;
  return t("bot.chat.emptyHint");
});

// Starter chips on an empty Bot page come from the agent's OWN advertisement for
// this conversation+topic (`control.conversation.completions.get` results land in
// this store, as do `agent-commands` events). No advertisement means no chips — an
// empty page must not invent a `/review`.
const composerRef = ref<InstanceType<typeof ConversationPromptInput> | null>(null);
const starterCommands = computed(() => {
  const instanceId = viewInstanceId.value;
  const activeConversationId = viewConversationId.value;
  const activeTopicId = viewActiveTopicId.value;
  const selectedBotId = viewBotId.value;
  if (!instanceId || !activeConversationId || !activeTopicId || !selectedBotId) return [];
  if (bot.value?.retired || (bot.value && !bot.value.enabled)) return [];
  return useConversationCommandsStore()
    .commandsFor({ instanceId, conversationId: activeConversationId, topicId: activeTopicId, botId: selectedBotId })
    .slice(0, 3);
});
/** Chips hide while the composer holds a draft: filling would overwrite it,
 *  and the draft store is the same one the input writes, so this tracks live. */
const draftActive = computed(() => composerRef.value?.hasDraft ?? false);
function fillStarter(name: string): void {
  // Same shape the completion list inserts: slash, name, one trailing space.
  // Then into the field: the tap means "keep writing".
  composerRef.value?.fillDraft(`/${name} `);
  composerRef.value?.focusInput();
}
const instance = computed(() => {
  const id = scopedTarget.value?.instanceId ?? directBotsStore.instanceId;
  return id ? instancesStore.byId(id) : undefined;
});

const avatarState = computed(() => botAvatarState({
  retired: bot.value?.retired,
  online: instance.value?.online,
  runState: viewActiveRun.value?.state,
  liveStatus: viewLiveTurn.value?.status,
  waiting: avatarHasOpenInteraction(directBotsStore.pendingInteraction, {
    instanceId: viewInstanceId.value,
    botId: bot.value?.id,
    run: viewActiveRun.value,
    memberTurnId: viewActiveMemberTurn.value?.id,
  }),
}));
const avatarActivityKey = computed(() => [
  viewInstanceId.value, bot.value?.id, viewConversationId.value,
  viewActiveTopicId.value, viewActiveRun.value?.id,
].join(":"));
/** One rhythm per Bot, shared with its sidebar row, so both faces blink together. */
const blinkKey = computed(() => [viewInstanceId.value, bot.value?.id].filter(Boolean).join(":"));
const observedCompletion = computed(() => !!viewActiveRun.value
  && directBotsStore.liveCompletedRunId === viewActiveRun.value.id);

const editDialogOpen = ref(false);
const newTopicDialogOpen = ref(false);

interface DirectDetailTarget {
  run: ConversationRunDto;
  memberTurns: MemberTurnSummaryDto[];
  memberTurnId?: string;
}

/** The one open key for the drawer: bot meta, avatar, speaker label and the
 *  status bar all land here. */
const detailTarget = ref<DirectDetailTarget | null>(null);
const detailTraceScope = computed(() => directBotsStore.directTraceScopeKey(
  viewInstanceId.value, viewConversationId.value, viewActiveTopicId.value,
));
const detailAttempt = ref<number | undefined>(undefined);
/** `runs.get` proved this Run absent for the current Topic. Retry re-runs the
 *  same read on the member that was clicked; nothing else refetches it. */
const unavailable = ref<{ runId: string; memberTurnId?: string } | null>(null);
const stopPendingMember = ref<string | null>(null);

function setDirectDetail(
  run: ConversationRunDto,
  memberTurns: MemberTurnSummaryDto[],
  preferredMemberTurnId: string | undefined,
): void {
  const sorted = [...memberTurns].sort(compareMemberTurns);
  const selected = sorted.find((member) => member.id === preferredMemberTurnId)
    ?? sorted.find((member) => member.state === "running" || member.state === "dispatched")
    ?? sorted[sorted.length - 1];
  detailTarget.value = {
    run,
    memberTurns: sorted,
    ...(selected ? { memberTurnId: selected.id } : {}),
  };
  detailAttempt.value = selected?.attempt;
  if (selected) {
    directBotsStore.ensureDirectTracePage(run.id, selected.id, selected.attempt, undefined, detailTraceScope.value ?? undefined);
    directBotsStore.setDirectTraceFollow(run.id, selected.id, selected.attempt, detailTraceScope.value ?? undefined);
  }
}

/** Timeline entry (bot meta, avatar, speaker label, status bar): load the
 *  Run's full member list, then show the Run-wide drawer. The live Run is
 *  rendered immediately while the read model catches up. */
async function openTimelineDetail(payload: { runId?: string; memberTurnId?: string }): Promise<void> {
  const iId = viewInstanceId.value;
  if (!iId) return;
  const runId = payload.runId ?? viewActiveRun.value?.id;
  if (!runId) return;
  const openedScope = detailTraceScope.value;
  // Any successful open retires the previous Run's banner.
  unavailable.value = null;
  const active = viewActiveRun.value;
  if (active?.id === runId) {
    const member = viewActiveMemberTurn.value;
    setDirectDetail(active, member ? [member] : [], payload.memberTurnId ?? member?.id);
  }
  try {
    const raw = await api.rpc<{ run: ConversationRunDetailDto }>(iId, MSG.runsGet, { runId });
    if (detailTraceScope.value !== openedScope) return;
    if (isErrorPayload(raw)) {
      if (detailTarget.value?.run.id !== runId) {
        unavailable.value = { runId, ...(payload.memberTurnId ? { memberTurnId: payload.memberTurnId } : {}) };
      }
      return;
    }
    const run = raw.run;
    setDirectDetail(
      run,
      run.memberTurns,
      payload.memberTurnId ?? detailTarget.value?.memberTurnId,
    );
  } catch {
    if (detailTraceScope.value !== openedScope) return;
    // The optimistic live target is enough while it exists; otherwise the
    // inline Retry is the only path back to a drawer.
    if (detailTarget.value?.run.id !== runId) {
      unavailable.value = { runId, ...(payload.memberTurnId ? { memberTurnId: payload.memberTurnId } : {}) };
    }
  }
}

function retryTimelineDetail(): void {
  const target = unavailable.value;
  if (!target) return;
  unavailable.value = null;
  void openTimelineDetail({ runId: target.runId, ...(target.memberTurnId ? { memberTurnId: target.memberTurnId } : {}) });
}

/** The attempt selector inside the drawer: the follow cursor moves with it, or
 *  every frame of the new attempt is rejected as a mismatch. */
function handleDirectAttempt(attempt: number): void {
  detailAttempt.value = attempt;
  const target = detailTarget.value;
  const member = detailSelectedMember.value;
  if (!target || !member) return;
  directBotsStore.ensureDirectTracePage(target.run.id, member.id, attempt, undefined, detailTraceScope.value ?? undefined);
  directBotsStore.setDirectTraceFollow(target.run.id, member.id, attempt, detailTraceScope.value ?? undefined);
}

function selectDirectMember(memberTurnId: string): void {
  const target = detailTarget.value;
  const member = target?.memberTurns.find((candidate) => candidate.id === memberTurnId);
  if (!target || !member) return;
  detailTarget.value = { ...target, memberTurnId };
  detailAttempt.value = member.attempt;
  directBotsStore.ensureDirectTracePage(target.run.id, member.id, member.attempt, undefined, detailTraceScope.value ?? undefined);
  directBotsStore.setDirectTraceFollow(target.run.id, member.id, member.attempt, detailTraceScope.value ?? undefined);
}

function closeTraceOverlay(): void {
  directBotsStore.clearDirectTraceFollow();
  detailTarget.value = null;
  detailAttempt.value = undefined;
}

const detailMembers = computed(() => detailTarget.value?.memberTurns ?? []);
const detailSelectedMember = computed(() => {
  const target = detailTarget.value;
  if (!target) return undefined;
  return target.memberTurns.find((member) => member.id === target.memberTurnId)
    ?? target.memberTurns.find((member) => member.state === "running" || member.state === "dispatched")
    ?? target.memberTurns[target.memberTurns.length - 1];
});
const detailEffectiveAttempt = computed(() => detailAttempt.value ?? detailSelectedMember.value?.attempt);

const detailTracePage = computed(() => {
  const run = detailTarget.value?.run;
  const member = detailSelectedMember.value;
  const attempt = detailEffectiveAttempt.value;
  if (!run || !member || attempt === undefined) return null;
  const scope = detailTraceScope.value;
  if (!scope) return null;
  return directBotsStore.directTracePages[directBotsStore.directTracePageKey(scope, run.id, member.id, attempt)] ?? null;
});

const detailTraceParts = computed(() => {
  const page = detailTracePage.value;
  const selected = detailSelectedMember.value;
  const decoded = traceEventsToParts(page?.events ?? []);
  if (decoded.parts.length || (page?.events.length ?? 0) > 0) return decoded.parts;
  // While the drawer opens mid-stream the durable pages may still be empty:
  // fall back to the live parts of the selected member only.
  const live = viewLiveTurn.value;
  const activeMember = viewActiveMemberTurn.value;
  return selected && activeMember?.id === selected.id && detailEffectiveAttempt.value === selected.attempt
    ? live?.parts
    : undefined;
});

const detailPeerMessages = computed(() => {
  const run = detailTarget.value?.run;
  if (!run) return { sent: [], received: [] };
  return peerMessagesByTurn(
    timelineFeed.timeline.value?.entries ?? [],
    run.id,
    detailSelectedMember.value?.id,
    { strictSentMember: true },
  );
});

const detailInteractions = computed(() => {
  const instId = viewInstanceId.value;
  if (!instId) return [];
  return detailMembers.value
    .map((member) => directBotsStore.interactionForMember(instId, member))
    .filter((interaction): interaction is NonNullable<typeof interaction> => interaction !== null);
});

function detailInteraction(requestId: string) {
  return detailInteractions.value.find((interaction) => interaction.request.requestId === requestId);
}

function handleDetailAnswer(requestId: string, key: string, value: InteractionValueDto): void {
  const interaction = detailInteraction(requestId);
  if (interaction) directBotsStore.setInteractionAnswer(key, value, interaction);
}

function handleDetailSubmit(requestId: string): void {
  const interaction = detailInteraction(requestId);
  if (interaction) void directBotsStore.submitInteraction("accept", interaction);
}

function handleDetailDecline(requestId: string): void {
  const interaction = detailInteraction(requestId);
  if (interaction) void directBotsStore.declineInteraction(interaction);
}

function handleDetailCancel(requestId: string): void {
  const interaction = detailInteraction(requestId);
  if (interaction) void directBotsStore.cancelInteraction(interaction);
}

function handleDetailDismiss(requestId: string): void {
  const interaction = detailInteraction(requestId);
  if (interaction) directBotsStore.dismissResolvedInteraction(interaction);
}

async function handleDetailStopMember(memberTurnId: string): Promise<void> {
  const run = detailTarget.value?.run;
  const instId = viewInstanceId.value;
  if (!run || !instId) return;
  stopPendingMember.value = memberTurnId;
  try {
    await api.rpc(instId, MSG.runsCancelMember, { runId: run.id, memberTurnId });
  } catch (err: unknown) {
    pushToast("error", "group.run.stopMemberFailed", { msg: err instanceof Error ? err.message : String(err) });
  } finally {
    if (stopPendingMember.value === memberTurnId) stopPendingMember.value = null;
  }
}

const detailCapability = computed(() => ({
  cancelMember: supportsRunsCancelMember(instance.value),
}));
const detailBudget = computed(() => detailTarget.value ? runBudgetOf(detailTarget.value.run) : undefined);
// Mobile (<lg) chrome: one 52px bar (avatar + name + topic switcher subtitle + ⋯) plus
// the sheets its ⋯ entries open. The topic switcher is the group chat's TopicSwitcher
// (popover on desktop, its own MobileSheet below lg).
// One bottom sheet at a time (same rule as DashboardView): opening "Talk with" from ⋯
// replaces the ⋯ sheet instead of stacking on it.
type BotSheetId = "more" | "nav";
const activeSheet = ref<BotSheetId | null>(null);
function openSheet(id: BotSheetId): void { activeSheet.value = id; }
function closeSheet(): void { activeSheet.value = null; }

/** One TopicSwitcher at a time: the desktop header's from lg down to… below lg it
 *  stays parked offscreen, because its own sheet has to outlive the ⋯ sheet that
 *  opens it — a switcher rendered INSIDE the ⋯ sheet is unmounted by the very click
 *  that should open its sheet. The ⋯ sheet's topic row clicks this parked trigger. */
const isMobile = useIsMobile();
const mobileTopicHost = ref<HTMLElement | null>(null);
function openMobileTopics(): void {
  closeSheet();
  void nextTick(() => mobileTopicHost.value?.querySelector("button")?.click());
}

function requireTopicContext(): { instanceId: string; conversationId: string } | null {
  const target = scopedTarget.value;
  if (target) {
    return paneScopeConvId.value ? { instanceId: target.instanceId, conversationId: paneScopeConvId.value } : null;
  }
  const instanceId = directBotsStore.instanceId;
  const conversationId = directBotsStore.activeConversationId;
  if (!instanceId || !conversationId) return null;
  return { instanceId, conversationId };
}

async function previewTopic(topicId: string) {
  const ctx = requireTopicContext();
  if (!ctx) throw new Error("topic unavailable");
  return directBotsStore.previewTopic(ctx.instanceId, ctx.conversationId, topicId);
}

const otherBots = computed(() => {
  const instanceId = viewInstanceId.value;
  const currentId = bot.value?.id;
  if (!instanceId || !currentId) return [];
  return (directBotsStore.botsByInstance[instanceId] ?? [])
    .filter((row) => row.id !== currentId && row.retired !== true);
});

const memberGroups = computed(() => {
  const instanceId = viewInstanceId.value;
  const currentId = bot.value?.id;
  if (!instanceId || !currentId) return [];
  return (groupsStore.groupsByInstance[instanceId] ?? []).filter((group) => group.botIds.includes(currentId));
});

function openOtherBot(botId: string): void {
  const instanceId = viewInstanceId.value;
  if (!instanceId) return;
  closeSheet();
  emit("navigateBot", instanceId, botId);
}

function openGroup(groupId: string): void {
  const instanceId = viewInstanceId.value;
  if (!instanceId) return;
  closeSheet();
  emit("navigateGroup", instanceId, groupId);
}

async function renameTopic(topicId: string, title: string) {
  const ctx = requireTopicContext();
  if (!ctx) return;
  await directBotsStore.updateTopic(ctx.instanceId, ctx.conversationId, topicId, title);
}

async function archiveTopic(topicId: string) {
  const ctx = requireTopicContext();
  if (!ctx) return;
  await directBotsStore.archiveTopic(ctx.instanceId, ctx.conversationId, topicId);
}

async function restoreTopic(topicId: string) {
  const ctx = requireTopicContext();
  if (!ctx) return;
  await directBotsStore.restoreTopic(ctx.instanceId, ctx.conversationId, topicId);
}

async function teardownTopic(topicId: string, requestId: string, releaseBindings: boolean) {
  const ctx = requireTopicContext();
  if (!ctx) return;
  await directBotsStore.teardownTopic(ctx.instanceId, ctx.conversationId, topicId, requestId, releaseBindings);
}

async function clearTopic(topicId: string, requestId: string, releaseBindings: boolean) {
  const ctx = requireTopicContext();
  if (!ctx) return;
  await directBotsStore.clearTopic(ctx.instanceId, ctx.conversationId, topicId, requestId, releaseBindings);
}

async function abandonUnknownRuns(runIds: string[]): Promise<void> {
  const ctx = requireTopicContext();
  if (!ctx) return;
  for (const runId of runIds) {
    await directBotsStore.abandonRun(ctx.instanceId, runId);
  }
}

// --- Direct Topic fork (design §4.5) ----------------------------------------
const forkSupported = computed(() => supportsDirectTopicFork(instance.value));
/**
 * The per-row entry additionally requires the message capability: under a new
 * web / old connector or core skew the validator would reject the shape with
 * `invalid-payload`, so the row control hides while the Topic-menu and
 * run-level entries keep working on the base capability.
 */
const forkMessageSupported = computed(() => supportsDirectTopicForkMessage(instance.value));

interface DirectForkTarget {
  topic: TopicSummaryDto;
  sourcePoint:
    | { type: "latest_stable" }
    | { type: "run"; runId: string }
    | { type: "message"; messageId: string };
  resolvedRun?: ConversationRunDto;
}

const forkTarget = ref<DirectForkTarget | null>(null);

/** The dialog's one call; the pane owns the instance and the store. */
async function forkDirectTopicFromDialog(input: ForkTopicRequest): Promise<TopicSummaryDto> {
  const instanceId = directBotsStore.instanceId;
  if (!instanceId) throw new Error("no active instance");
  return directBotsStore.forkDirectTopic(instanceId, input);
}

function openForkFromTopic(topic: TopicSummaryDto): void {
  if (!forkSupported.value) return;
  const resolvedRun = terminalRunForTopic(topic.id);
  forkTarget.value = {
    topic,
    sourcePoint: { type: "latest_stable" },
    ...(resolvedRun ? { resolvedRun } : {}),
  };
}

/** The newest terminal Run this pane already knows about, for the label only. */
function terminalRunForTopic(topicId: string): ConversationRunDto | undefined {
  const active = viewActiveRun.value;
  return active && active.topicId === topicId && isTerminalRunState(active.state) ? active : undefined;
}

function openForkFromRun(run: ConversationRunDto): void {
  const topic = viewTopics.value.find((candidate) => candidate.id === run.topicId);
  if (!topic || !forkSupported.value || !isTerminalRunState(run.state)) return;
  closeTraceOverlay();
  forkTarget.value = { topic, sourcePoint: { type: "run", runId: run.id }, resolvedRun: run };
}

/** Fork at one visible message row (design §5.2), with the same ownership
 *  proof the Group pane uses: the row must be in this Topic's own timeline. */
function openForkFromMessage(messageId: string): void {
  const topic = viewTopic.value;
  if (!topic || !forkMessageSupported.value) return;
  const entry = (timelineFeed.timeline.value?.entries ?? [])
    .find((candidate) => candidate.kind === "message" && candidate.message.id === messageId);
  if (!entry || entry.kind !== "message" || entry.message.topicId !== topic.id) return;
  forkTarget.value = { topic, sourcePoint: { type: "message", messageId } };
}

const detailRunForkable = computed(() =>
  forkSupported.value && !!detailTarget.value && isTerminalRunState(detailTarget.value.run.state));

const forkSourceAvailable = computed(() => {
  const sourceTopicId = viewTopic.value?.forkedFrom?.sourceTopicId;
  return !!sourceTopicId && viewTopics.value.some((topic) => topic.id === sourceTopicId);
});

function openForkSourceTopic(): void {
  const sourceTopicId = viewTopic.value?.forkedFrom?.sourceTopicId;
  if (!sourceTopicId) return;
  if (scopedTarget.value) {
    if (viewTopics.value.some((topic) => topic.id === sourceTopicId)) setScopedTopic(sourceTopicId);
    return;
  }
  if (directBotsStore.currentTopics.some((topic) => topic.id === sourceTopicId)) {
    void directBotsStore.switchTopic(sourceTopicId);
  }
}

const props = defineProps<{
  instanceId?: string;
  botId?: string;
  topicId?: string;
  paneMode?: "primary" | "split";
  /** Split workbench, multi-column: the 32px column header above already names this
   *  Bot, so the metadata row becomes the shared 32px chip strip instead of this
   *  two-line 44px header. Single column keeps the original header untouched. */
  splitCompactHeader?: boolean;
}>();

/** Split-workbench target: when instanceId+botId are provided, identity (avatar, name,
 *  topic entry) resolves from props instead of the global selection. Only a SECONDARY
 *  column is scoped: column 0 IS the selection (the layout primary is derived from it),
 *  so it keeps the single-pane behaviour wholesale — full Topic menu with Fork, the
 *  edit/delete dialogs, the general error banner. Gating those on "has scope props"
 *  silently stripped the primary Bot pane of its own features the moment the split
 *  workbench became the default desktop container. */
const scopedTarget = computed(() =>
  props.paneMode === "primary"
    ? null
    : props.instanceId && props.botId
      ? {
          kind: "bot" as const,
          instanceId: props.instanceId,
          botId: props.botId,
          ...(props.topicId ? { topicId: props.topicId } : {}),
        }
      : null,
);

/** Background-column scope resolution: (bot) → { conversationId, topicId } via
 *  the store (mirrors selectBot, never touches the selection). An explicit
 *  topicId prop always wins over discovery. */
const paneScopeConvId = ref<string | null>(null);
const paneScopeTopicId = ref<string | null>(null);
const paneScopeReady = ref(false);
const paneScopeError = ref(false);
let paneScopeGen = 0;
async function resolvePaneScope(target: { instanceId: string; botId: string; topicId?: string }): Promise<void> {
  const gen = ++paneScopeGen;
  paneScopeReady.value = false;
  paneScopeError.value = false;
  paneScopeConvId.value = null;
  paneScopeTopicId.value = target.topicId ?? null;
  const stored = directBotsStore.getBotPaneState(target.instanceId, target.botId);
  if (!target.topicId && stored.topicId) paneScopeTopicId.value = stored.topicId;
  if (stored.conversationId) paneScopeConvId.value = stored.conversationId;
  const resolved = await directBotsStore.ensureBotPaneScope(target.instanceId, target.botId);
  if (paneScopeGen !== gen) return;
  if (!resolved) {
    paneScopeError.value = true;
    return;
  }
  paneScopeConvId.value = resolved.conversationId;
  if (target.topicId) {
    // Explicit prop wins — persist it so a remount keeps showing it.
    paneScopeTopicId.value = target.topicId;
    directBotsStore.getBotPaneState(target.instanceId, target.botId).topicId = target.topicId;
  } else {
    paneScopeTopicId.value = resolved.topicId;
  }
  paneScopeReady.value = true;
}
watch(
  scopedTarget,
  (target) => {
    if (target) void resolvePaneScope(target);
    else {
      paneScopeGen += 1;
      paneScopeConvId.value = null;
      paneScopeTopicId.value = null;
      paneScopeReady.value = false;
      paneScopeError.value = false;
    }
  },
  { immediate: true },
);
function retryPaneScope(): void {
  const target = scopedTarget.value;
  if (target) void resolvePaneScope(target);
}

const scopedBot = computed(() => {
  const target = scopedTarget.value;
  if (!target) return undefined;
  return (directBotsStore.botsByInstance[target.instanceId] ?? []).find((b) => b.id === target.botId);
});
/** Selection-independent identity for every downstream computed: scoped panes
 *  resolve from props + resolved scope, the primary pane from the selection. */
const viewInstanceId = computed(() => scopedTarget.value?.instanceId ?? directBotsStore.instanceId);
const viewBotId = computed(() => scopedTarget.value?.botId ?? directBotsStore.selectedBotId);
const viewConversationId = computed(() =>
  scopedTarget.value ? paneScopeConvId.value : directBotsStore.activeConversationId,
);
const viewActiveTopicId = computed(() =>
  scopedTarget.value ? paneScopeTopicId.value : directBotsStore.activeTopicId,
);
const viewTopicReady = computed(() =>
  scopedTarget.value ? paneScopeReady.value : directBotsStore.topicReady,
);
function scopedTriple(): { iId: string; cId: string; tId: string } | null {
  const target = scopedTarget.value;
  if (!target || !paneScopeConvId.value || !paneScopeTopicId.value) return null;
  return { iId: target.instanceId, cId: paneScopeConvId.value, tId: paneScopeTopicId.value };
}
const viewActiveRun = computed(() => {
  const s = scopedTriple();
  return s
    ? directBotsStore.activeRunForTopic(s.iId, s.cId, s.tId)
    : directBotsStore.activeRun;
});
const viewLiveTurn = computed(() => {
  const s = scopedTriple();
  return s
    ? directBotsStore.liveTurnForTopic(s.iId, s.cId, s.tId)
    : directBotsStore.liveTurn;
});
const viewActiveMemberTurn = computed(() => {
  const s = scopedTriple();
  return s
    ? directBotsStore.activeMemberTurnForTopic(s.iId, s.cId, s.tId)
    : directBotsStore.activeMemberTurn;
});

// A scoped pane starts its own detail scope resolution above, and the drawer may
// already be open when that scope settles. Drop a drawer that belongs to the
// previous (instance, conversation, topic) instead of letting it keep reading a
// foreign trace page. The watch getter runs immediately, so these computeds are
// all initialised by now.
watch(
  () => [viewInstanceId.value, viewConversationId.value, viewActiveTopicId.value].join(":"),
  () => {
    unavailable.value = null;
    directBotsStore.clearDirectTraceFollow();
    detailTarget.value = null;
  },
);
let releaseScopedTraceScope: (() => void) | undefined;
watch(detailTraceScope, (scope) => {
  releaseScopedTraceScope?.();
  releaseScopedTraceScope = scopedTarget.value && scope
    ? directBotsStore.protectDirectTraceScope(scope)
    : undefined;
}, { immediate: true });
onUnmounted(() => releaseScopedTraceScope?.());
const viewTopics = computed(() => {
  const target = scopedTarget.value;
  if (!target || !paneScopeConvId.value) return directBotsStore.currentTopics;
  return sortTopicsNewestFirst(
    directBotsStore.topicsByConversation[`${target.instanceId}:${paneScopeConvId.value}`] ?? [],
  );
});
const viewTopic = computed(() => {
  if (!scopedTarget.value) return directBotsStore.currentTopic;
  return viewTopics.value.find((t) => t.id === viewActiveTopicId.value);
});
const viewPlanEntries = computed(() =>
  scopedTarget.value
    ? viewActiveRun.value ? directBotsStore.planByRunId[viewActiveRun.value.id] ?? [] : []
    : directBotsStore.planEntries,
);
/** Scoped topic switch: move the pane's own topic (feed + live follow), refresh
 *  the tracked run. The global selection is untouched. */
function setScopedTopic(topicId: string): void {
  const target = scopedTarget.value;
  if (!target || !paneScopeConvId.value) return;
  paneScopeTopicId.value = topicId;
  directBotsStore.getBotPaneState(target.instanceId, target.botId).topicId = topicId;
  void directBotsStore.discoverScopedRun(target.instanceId, paneScopeConvId.value, topicId);
}
function onTopicSelect(topicId: string): void {
  if (scopedTarget.value) setScopedTopic(topicId);
  else void directBotsStore.switchTopic(topicId);
}
function onCreateTopicRequest(): void {
  // Scoped columns create inside their own conversation through the same
  // dialog (bound to an explicit scope); the primary pane keeps the dialog
  // bound to the global selection.
  scopedTopicDialogOpen.value = true;
  if (!scopedTarget.value) newTopicDialogOpen.value = true;
}
function onScopedTopicCreated(topicId: string): void {
  scopedTopicDialogOpen.value = false;
  setScopedTopic(topicId);
}
const scopedTopicDialogOpen = ref(false);

const removalOpen = ref(false);

function openRemoval(): void {
  if (!bot.value || bot.value.retired) return;
  removalOpen.value = true;
}

// --- One timeline, one status bar (design §8) -------------------------------
/** The timeline is the only conversation surface; a daemon without it sees one
 *  upgrade notice and no write controls. */
const timelineSupported = computed(() => supportsConversationTimelineV1(instance.value));
const pendingTopicSwitch = computed(() => {
  const iId = viewInstanceId.value;
  const conversationId = viewConversationId.value;
  const topicId = viewActiveTopicId.value;
  return iId && conversationId && topicId
    ? directBotsStore.topicPendingSwitch(iId, conversationId, topicId)
    : undefined;
});
const effectiveTopicTarget = computed(() => {
  const iId = viewInstanceId.value;
  const conversationId = viewConversationId.value;
  const topicId = viewActiveTopicId.value;
  if (!iId || !conversationId || !topicId || !bot.value) return undefined;
  return directBotsStore.topicEffectiveTarget(iId, conversationId, topicId, {
    instanceId: viewTopic.value?.executionInstanceId ?? bot.value.executionInstanceId ?? iId,
    agent: bot.value.agent,
    model: bot.value.model ?? undefined,
    effort: bot.value.effort ?? undefined,
  });
});
const botDriver = computed(() => {
  const iId = viewInstanceId.value;
  if (!iId || !bot.value) return undefined;
  const target = effectiveTopicTarget.value ?? {
    instanceId: bot.value.executionInstanceId || iId,
    agent: bot.value.agent,
  };
  return instancesStore.executionDriver(iId, target.instanceId, target.agent);
});
async function applyTopicSwitch(target: SwitchTargetDto): Promise<void> {
  const iId = viewInstanceId.value;
  const conversationId = viewConversationId.value;
  const topicId = viewActiveTopicId.value;
  if (iId && conversationId && topicId) await directBotsStore.setTopicSwitch(iId, conversationId, topicId, target);
}
async function cancelTopicPendingSwitch(revision: number): Promise<void> {
  const iId = viewInstanceId.value;
  const conversationId = viewConversationId.value;
  const topicId = viewActiveTopicId.value;
  if (iId && conversationId && topicId) await directBotsStore.cancelTopicSwitch(iId, conversationId, topicId, revision);
}

/** Direct is the single-participant Room: same read model, same shell. */
const roomView = computed<RoomView>(() => ({
  conversationId: viewConversationId.value ?? null,
  topicId: viewActiveTopicId.value ?? null,
  participants: bot.value
    ? [{
        botId: bot.value.id,
        name: bot.value.name,
        ...(bot.value.role ? { role: bot.value.role } : {}),
        ...(botDriver.value ? { driver: botDriver.value } : {}),
        ...(bot.value.avatar ? { avatar: bot.value.avatar } : {}),
        enabled: bot.value.enabled,
        ...(bot.value.retired ? { retired: true } : {}),
      }]
    : [],
}));

/** The live bubble exists only while the MemberTurn is known: the overlay is
 *  keyed by `memberTurnId`, so a reply can never attach to the wrong turn. */
const liveOverlay = computed<TimelineLiveTurn[]>(() => {
  const live = viewLiveTurn.value;
  const member = viewActiveMemberTurn.value;
  if (!live || !member) return [];
  return [{
    memberTurnId: member.id,
    botId: member.botId,
    text: textBubblesOf(live.parts).join("\n\n"),
    status: live.status,
    revision: live.revision,
    // The timeline needs the steps themselves, not just the reply text: without them a
    // working Bot showed a bare spinner while tools ran.
    parts: live.parts,
  }];
});

const timelineReloadKey = computed(() => {
  if (scopedTarget.value) {
    const s = scopedTriple();
    return [
      paneScopeReady.value ? 1 : 0,
      s ? directBotsStore.topicRevisionFor(s.iId, s.cId, s.tId) : 0,
      viewActiveRun.value?.id ?? "",
      viewActiveRun.value?.state ?? "",
      viewActiveMemberTurn.value?.id ?? "",
      viewActiveMemberTurn.value?.state ?? "",
    ].join(":");
  }
  return [
    directBotsStore.messages.length,
    directBotsStore.newestSeq ?? 0,
    directBotsStore.activeRun?.id ?? "",
    directBotsStore.activeRun?.state ?? "",
    directBotsStore.activeMemberTurn?.id ?? "",
    directBotsStore.activeMemberTurn?.state ?? "",
  ].join(":");
});

const timelineFeed = useConversationTimelineFeed({
  instanceId: computed(() => viewInstanceId.value),
  conversationId: computed(() => viewConversationId.value),
  topicId: computed(() => viewActiveTopicId.value),
  enabled: timelineSupported,
  roomReady: computed(() => viewTopicReady.value),
  reloadKey: timelineReloadKey,
});

/** Sessions this topic dispatched (system dispatch notices), de-duplicated by alias.
 *  Scoped columns read their own timeline feed; the primary pane reads the selection. */
const dispatchedSessions = computed(() => {
  const topicId = viewActiveTopicId.value;
  if (!topicId) return [];
  const seen = new Map<string, { sessionAlias: string; displayName?: string; agent: string }>();
  const rows = scopedTarget.value
    ? (timelineFeed.timeline.value?.entries ?? [])
      .filter((entry) => entry.kind === "message")
      .map((entry) => (entry as { message: (typeof directBotsStore.messages)[number] }).message)
    : directBotsStore.messages;
  for (const message of rows) {
    if (message.topicId !== topicId || !message.dispatchedSession) continue;
    const dispatched = message.dispatchedSession;
    if (seen.has(dispatched.sessionAlias)) continue;
    seen.set(dispatched.sessionAlias, {
      sessionAlias: dispatched.sessionAlias,
      ...(dispatched.displayName ? { displayName: dispatched.displayName } : {}),
      agent: dispatched.agent,
    });
  }
  return [...seen.values()];
});

function dispatchedColumns(primary: string, instanceId: string, sessionAlias: string) {
  return (splitLayout.layoutsByPrimary[primary]?.columns ?? []).filter((candidate) =>
    candidate.target.kind === "session"
    && candidate.target.instanceId === instanceId
    && candidate.target.sessionAlias === sessionAlias,
  );
}
function dispatchedBotPrimary(): string | null {
  const target = scopedTarget.value;
  if (target) {
    // A column opens under the layout that hosts it (injected by SplitWorkbench);
    // without one, fall back to the selection-derived key.
    const injected = injectedPrimaryKey?.value;
    if (injected) return injected;
    return primaryKeyFor({ kind: "bot", instanceId: target.instanceId, botId: target.botId });
  }
  const instanceId = directBotsStore.instanceId;
  const botId = directBotsStore.selectedBotId;
  return instanceId && botId ? primaryKeyFor({ kind: "bot", instanceId, botId }) : null;
}
function dispatchedInstanceId(): string | null {
  return scopedTarget.value?.instanceId ?? directBotsStore.instanceId;
}
/** Open the dispatched session in a split column (un-dismissing a previously closed
 *  one) and focus it. */
function openDispatchedInSplit(sessionAlias: string): void {
  const instanceId = dispatchedInstanceId();
  const primary = dispatchedBotPrimary();
  if (!instanceId || !primary) return;
  void instancesStore.loadSessions(instanceId).catch(() => {});
  splitLayout.reopenDispatchedSession(primary, instanceId, sessionAlias);
}
/** Focus the already-open column; a dismissed/not-yet-open session opens instead
 *  (reopen focuses the column it returns). */
function focusDispatched(sessionAlias: string): void {
  const instanceId = dispatchedInstanceId();
  const primary = dispatchedBotPrimary();
  if (!instanceId || !primary) return;
  const column = dispatchedColumns(primary, instanceId, sessionAlias)[0];
  if (column) splitLayout.focusColumn(primary, column.id);
  else {
    void instancesStore.loadSessions(instanceId).catch(() => {});
    splitLayout.reopenDispatchedSession(primary, instanceId, sessionAlias);
  }
}
function isDispatchedOpen(sessionAlias: string): boolean {
  const instanceId = dispatchedInstanceId();
  const primary = dispatchedBotPrimary();
  if (!instanceId || !primary) return false;
  return dispatchedColumns(primary, instanceId, sessionAlias).length > 0;
}

// Stable per-bot scroll identity for split columns (selection-independent, includes
// the resolved topic so switching topics starts at the newest page). Legacy
// single-pane mode passes nothing and the timeline keeps its existing behaviour.
const paneScrollKey = computed(() => {
  const target = scopedTarget.value;
  if (!target) return undefined;
  const topicId = paneScopeTopicId.value;
  return paneKeyFor({
    kind: "bot",
    instanceId: target.instanceId,
    botId: target.botId,
    ...(topicId ? { topicId } : {}),
  });
});

</script>

<template>
  <div class="relative flex h-full flex-col bg-bg text-fg lg:bg-transparent" :data-pane-mode="paneMode ?? 'single'">
    <!-- Mobile floating identity (<lg), modeled on the reference mock: the
         timeline runs full-height and the identity floats OVER it — back and ⋯ as
         glass discs at the edges, a centered glass pill (name only) with a large
         avatar disc overlapping its top edge; that disc is glass too (glass-disc),
         so avatars without art still read against the scrolling timeline. Content
         scrolls beneath. Zero layout height, so the timeline keeps the whole
         screen. The topic lives in the ⋯ sheet (TopicSwitcher renders its own
         MobileSheet). The timeline never repeats the avatar in front of bubbles
         (TranscriptRow hideIdentityOnMobile). pointer-events-none on the layer,
         auto on the two buttons, so scrolling over the pill still scrolls the
         timeline. Desktop keeps the opaque header below (a backdrop-filtered
         ANCESTOR would trap TopicSwitcher's popover — see that header's comment). -->
    <div class="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] lg:hidden">
      <button type="button" data-test="mobile-back" :aria-label='$t("nav.back")' :title='$t("nav.back")' :disabled="backInFlight"
              class="glass-control glass-btn pointer-events-auto grid h-11 w-11 place-items-center rounded-full text-fg disabled:opacity-40"
              @click="emit('back')"><ArrowLeft :size="20" /></button>
      <div class="glass-control glass-chip absolute left-1/2 top-[calc(0.875rem+env(safe-area-inset-top))] mt-[2.7rem] flex -translate-x-1/2 flex-col items-center rounded-full px-3 py-1.5">
        <span class="glass-control glass-disc absolute -top-2 left-1/2 -mt-[2.7rem] grid h-14 w-14 -translate-x-1/2 place-items-center rounded-full">
          <BotAvatar :key="avatarActivityKey" :avatar="bot?.avatar" :driver="botDriver" :name="bot?.name" :size="56"
                     :blink-key="blinkKey"
                     :state="avatarState" :activity-key="avatarActivityKey" :observed-completion="observedCompletion"
                     :disabled="bot ? !bot.enabled : false" :retired="bot?.retired" />
        </span>
        <span class="max-w-36 truncate text-xs font-semibold text-fg">{{ bot?.name ?? $t("bot.nav.title") }}</span>
      </div>
      <div class="pointer-events-auto flex shrink-0 items-center gap-1.5">
        <SeamlessSwitchControl
          v-if="bot && viewActiveTopicId"
          compact
          :instance-id="viewInstanceId"
          :agent="effectiveTopicTarget?.agent ?? bot.agent"
          :workspace="bot.workspace"
          :effective-target="effectiveTopicTarget"
          :bot-id="bot.id"
          :pending="pendingTopicSwitch"
          :disabled="!timelineSupported || !viewTopicReady || bot.retired === true || viewTopic?.status !== 'active'"
          @apply="applyTopicSwitch"
          @cancel="cancelTopicPendingSwitch"
        />
        <MobileSplitPagesButton v-if="pagerContext && pagerContext.total > 1" :primary="pagerContext.primary" />
        <button type="button" data-test="mobile-bot-more" :aria-label='$t("common.more")'
                class="glass-control glass-btn grid h-11 w-11 place-items-center rounded-full text-fg"
                @click="openSheet('more')"><MoreHorizontal :size="20" /></button>
      </div>
    </div>
    <!-- Parked topic trigger (<lg): see openMobileTopics. Only the TRIGGER moves
         offscreen — its sheet is a sibling, so it must not inherit clip, opacity or
         transform from this host (each of those would hide or re-anchor the sheet). -->
    <!-- The upgrade notice owns the pane: no Topic entry point may mount while
         the daemon cannot serve the timeline. -->
    <div v-if="timelineSupported && isMobile" ref="mobileTopicHost" class="parked-topic">
      <TopicSwitcher
        variant="direct"
        :topics="viewTopics"
        :active-topic-id="viewActiveTopicId"
        :preview-topic="previewTopic"
        :rename-topic="renameTopic"
        :archive-topic="archiveTopic"
        :restore-topic="restoreTopic"
        :teardown-topic="teardownTopic"
        :clear-topic="clearTopic"
        :fork-topic="!scopedTarget && forkSupported ? openForkFromTopic : undefined"
        :abandon-unknown-runs="abandonUnknownRuns"
        @select="onTopicSelect"
        @create="onCreateTopicRequest"
      />
    </div>
    <MobileConnStrip />

    <!-- Top Header: Bot metadata, topic switcher & actions (desktop only). Opaque on
         purpose (same as GroupPane): a backdrop-filtered ancestor becomes the containing
         block for fixed/absolute descendants and would trap TopicSwitcher's popover,
         confirm dialog and row menu inside this header. -->
    <!-- One horizontal flow, like ChatPane: avatar, name, then the metadata chips on the
         same 44px baseline. The old two-row stack (name row + chip row) needed ~42px of a
         44px bar, so it sat flush against both hairlines. A split column hides this bar;
         its metadata moves to the shared 32px strip below. -->
    <header v-if="!props.splitCompactHeader" data-conversation-header class="hidden lg:flex shrink-0 h-11 items-center gap-2.5 border-b border-hairline bg-transparent px-4">
      <BotAvatar :key="avatarActivityKey" :avatar="bot?.avatar" :driver="botDriver" :name="bot?.name" :size="26" class="shrink-0"
                 :blink-key="blinkKey"
                 :state="avatarState" :activity-key="avatarActivityKey" :observed-completion="observedCompletion"
                 :disabled="bot ? !bot.enabled : false" :retired="bot?.retired" />

      <h2 class="shrink-0 truncate text-sm font-semibold tracking-tight text-fg">{{ bot?.name ?? $t("bot.nav.title") }}</h2>
      <!-- Enabled is the normal state, so it gets no badge at all; only the exception
           (a disabled Bot) earns a quiet label. Three green dots in 200px were the
           loudest thing in the chrome. -->
      <span v-if="bot && !bot.enabled" class="shrink-0 rounded-md border border-hairline bg-bg/60 px-1.5 py-0.5 text-xs font-medium text-fg-muted">
        {{ $t("bot.status.disabled") }}
      </span>

      <!-- No `overflow-*` anywhere on this row: any overflow value other than
           `visible` forces its cross axis to `auto` too, which would cut the Topic
           popover off at this row's 22px height (it opens at `top-full`). Flexible
           text truncates on its own instead. -->
      <div v-if="timelineSupported" data-test="bot-header-meta" class="flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap text-xs text-fg-muted">
        <TopicSwitcher
          class="shrink-0"
          v-if="!isMobile"
          variant="direct"
          :topics="viewTopics"
          :active-topic-id="viewActiveTopicId"
          :preview-topic="previewTopic"
          :rename-topic="renameTopic"
          :archive-topic="archiveTopic"
          :restore-topic="restoreTopic"
          :teardown-topic="teardownTopic"
          :clear-topic="clearTopic"
          :fork-topic="!scopedTarget && forkSupported ? openForkFromTopic : undefined"
          :abandon-unknown-runs="abandonUnknownRuns"
          @select="onTopicSelect"
          @create="onCreateTopicRequest"
        />
        <span aria-hidden="true">·</span>
        <!-- Role segment and its separator render together, and only for a
             non-blank role, so a role-less Bot reads "Default · repo · agent". -->
        <template v-if="bot?.role?.trim()">
          <span class="min-w-0 truncate font-medium text-fg/80">{{ bot.role }}</span>
          <span aria-hidden="true">·</span>
        </template>
        <span class="flex min-w-0 items-center gap-1">
          <Folder :size="10" class="shrink-0" />
          <span class="min-w-0 truncate">{{ bot?.workspace }}</span>
        </span>
        <span>·</span>
        <span class="min-w-0 truncate">{{ bot?.agent }}</span>
        <span v-if="bot?.model" class="min-w-0 truncate">· {{ bot.model }}</span>
      </div>

      <!-- Actions: dispatched sessions, edit, delete. "Talk with another Bot" lives
           in the mobile ⋯ sheet only: the desktop sidebar already lists every Bot
           and Group, so the header control was a second way to the same places. -->
      <div class="ml-auto flex shrink-0 items-center gap-0.5">
        <SeamlessSwitchControl
          v-if="bot && viewActiveTopicId"
          :instance-id="viewInstanceId"
          :agent="effectiveTopicTarget?.agent ?? bot.agent"
          :workspace="bot.workspace"
          :effective-target="effectiveTopicTarget"
          :bot-id="bot.id"
          :pending="pendingTopicSwitch"
          :disabled="!timelineSupported || !viewTopicReady || bot.retired === true || viewTopic?.status !== 'active'"
          @apply="applyTopicSwitch"
          @cancel="cancelTopicPendingSwitch"
        />
        <BotHeaderActions
          :rows="dispatchedSessions"
          :is-open="isDispatchedOpen"
          :scoped="!!scopedTarget"
          :retired="bot?.retired === true"
          @edit="editDialogOpen = true"
          @remove="openRemoval"
          @open-dispatched="openDispatchedInSplit"
          @focus-dispatched="focusDispatched" />
      </div>
      <slot name="actions" />
    </header>

    <!-- Split workbench, multi-column: the 32px column header above already names this
         Bot, so this row carries only the metadata — the same shared 32px strip the
         Session column renders, which is what keeps both column tops at 64px. -->
    <OverflowChipStrip v-else data-test="split-bot-strip">
      <template #leading>
        <div class="max-w-[11rem] min-w-0">
          <TopicSwitcher
            v-if="!isMobile"
            variant="direct"
            :topics="viewTopics"
            :active-topic-id="viewActiveTopicId"
            :preview-topic="previewTopic"
            :rename-topic="renameTopic"
            :archive-topic="archiveTopic"
            :restore-topic="restoreTopic"
            :teardown-topic="teardownTopic"
            :clear-topic="clearTopic"
            :fork-topic="!scopedTarget && forkSupported ? openForkFromTopic : undefined"
            :abandon-unknown-runs="abandonUnknownRuns"
            @select="onTopicSelect"
            @create="onCreateTopicRequest"
          />
        </div>
      </template>
      <span v-if="bot?.workspace" class="split-chip" :title="bot.workspace">
        <Folder :size="11" class="shrink-0 text-warn" aria-hidden="true" />
        <span class="truncate">{{ bot.workspace }}</span>
      </span>
      <span v-if="bot?.agent" class="split-chip" :title="bot.agent">
        <span class="truncate">{{ bot.agent }}</span>
      </span>
      <span v-if="bot?.model" class="split-chip" :title="bot.model">
        <span class="truncate">{{ bot.model }}</span>
      </span>
      <span v-if="bot?.role?.trim()" class="split-chip" :title="bot.role">
        <span class="truncate">{{ bot.role }}</span>
      </span>
      <template #trailing>
        <SeamlessSwitchControl
          v-if="bot && viewActiveTopicId"
          compact
          :instance-id="viewInstanceId"
          :agent="effectiveTopicTarget?.agent ?? bot.agent"
          :workspace="bot.workspace"
          :effective-target="effectiveTopicTarget"
          :bot-id="bot.id"
          :pending="pendingTopicSwitch"
          :disabled="!timelineSupported || !viewTopicReady || bot.retired === true || viewTopic?.status !== 'active'"
          @apply="applyTopicSwitch"
          @cancel="cancelTopicPendingSwitch"
        />
        <BotHeaderActions
          compact
          :rows="dispatchedSessions"
          :is-open="isDispatchedOpen"
          :scoped="!!scopedTarget"
          :retired="bot?.retired === true"
          @edit="editDialogOpen = true"
          @remove="openRemoval"
          @open-dispatched="openDispatchedInSplit"
          @focus-dispatched="focusDispatched" />
      </template>
      <template #popover>
        <div class="flex flex-col gap-1">
          <div data-test="overflow-popover-status" class="flex items-center gap-2 px-2 py-1 text-xs">
            <span class="h-2 w-2 shrink-0 rounded-full" :class="bot?.enabled ? 'bg-run' : 'bg-fg-muted'" aria-hidden="true" />
            <span class="text-fg">{{ bot?.enabled ? t('bot.status.enabled') : t('bot.status.disabled') }}</span>
          </div>
          <div v-if="bot?.role?.trim()" data-test="overflow-popover-role" class="px-2 py-1 text-xs">
            <span class="block text-[10px] uppercase tracking-wide text-fg-muted">{{ t('bot.dialog.role') }}</span>
            <span class="block break-words text-fg">{{ bot.role }}</span>
          </div>
          <div v-if="bot?.workspace" data-test="overflow-popover-workspace" class="px-2 py-1 text-xs">
            <span class="block text-[10px] uppercase tracking-wide text-fg-muted">{{ t('files.title') }}</span>
            <span class="block break-all font-mono text-fg">{{ bot.workspace }}</span>
          </div>
          <div v-if="bot?.agent" data-test="overflow-popover-agent" class="px-2 py-1 text-xs">
            <span class="block text-[10px] uppercase tracking-wide text-fg-muted">{{ t('bot.fields.agent') }}</span>
            <span class="block break-all text-fg">{{ bot.agent }}</span>
          </div>
          <div v-if="bot?.model" data-test="overflow-popover-model" class="px-2 py-1 text-xs">
            <span class="block text-[10px] uppercase tracking-wide text-fg-muted">{{ t('bot.dialog.model') }}</span>
            <span class="block break-all font-mono text-fg">{{ bot.model }}</span>
          </div>
        </div>
      </template>
    </OverflowChipStrip>

    <div v-if="bot?.retired" data-test="removed-bot-banner" class="border-b border-hairline bg-fg/[0.03] px-4 py-1.5 text-xs text-fg-muted">
      {{ $t("bot.removal.removedBanner") }}
    </div>

    <!-- Error Banner if any general error -->
    <div v-if="!scopedTarget && (directBotsStore.generalErrorCode || directBotsStore.generalError)" class="flex items-center justify-between bg-danger/10 px-3 lg:px-5 py-2 text-xs text-danger-text">
      <span>{{ directBotsStore.generalErrorCode ? $t(`bot.errors.${directBotsStore.generalErrorCode}`) : directBotsStore.generalError }}</span>
      <button type="button" @click="directBotsStore.generalError = null; directBotsStore.generalErrorCode = null">
        <X :size="14" />
      </button>
    </div>

    <!-- Message Area -->
    <!-- The floating identity chip costs no layout height, so the timeline
         reserves scroll padding instead: content starts below the chip, then
         scrolls beneath its glass. -->
    <!-- One timeline for Direct and Group. A daemon that does not advertise
         `conversations.timeline.v1` cannot be served: say so once, and keep
         every write control disabled. -->
    <ConversationTimeline
      v-if="timelineSupported"
      :room="roomView"
      :scroll-pane-key="paneScrollKey"
      :timeline="timelineFeed.timeline.value"
      :live-overlay="liveOverlay"
      :pending="timelineFeed.pending.value"
      :loading="timelineFeed.loading.value"
      :loading-older="timelineFeed.loadingOlder.value"
      :error="timelineFeed.error.value"
      :empty-hint="emptyHint"
      :is-run-queued="directBotsStore.isRunQueued"
      :load-older="timelineFeed.loadOlder"
      :top-inset-class="viewTopic?.forkedFrom
        ? 'pt-[0.5rem] lg:pt-5'
        : 'pt-[calc(6rem+env(safe-area-inset-top))] lg:pt-5'"
      banner-inset-class="mt-[calc(6rem+env(safe-area-inset-top))] lg:mt-0"
      :forked-from="scopedTarget ? null : (viewTopic?.forkedFrom ?? null)"
      :fork-source-available="scopedTarget ? false : forkSourceAvailable"
      :fork-message="!scopedTarget && forkMessageSupported ? openForkFromMessage : undefined"
      @open-source-topic="openForkSourceTopic"
      @open-detail="openTimelineDetail"
    >
      <template #empty="{ hint }">
        <!-- The empty Bot page names the Bot it belongs to: avatar disc, name, and
             where it runs. Starter chips are the agent's advertised commands; with no
             advertisement the page keeps just the hint. A tap fills, never sends. -->
        <div data-test="direct-empty" class="flex flex-col items-center gap-2.5">
          <BotAvatar :avatar="bot?.avatar" :driver="botDriver" :name="bot?.name" :size="56" :blink-key="blinkKey"
                     :disabled="bot ? !bot.enabled : false" :retired="bot?.retired" />
          <p data-test="direct-empty-name" class="text-sm font-semibold tracking-tight text-fg">
            {{ bot?.name ?? $t("bot.nav.title") }}
          </p>
          <p v-if="bot" data-test="direct-empty-meta" class="text-xs text-fg-muted">
            {{ [bot.role?.trim(), bot.workspace, bot.agent].filter(Boolean).join(" · ") }}
          </p>
          <div v-if="starterCommands.length && !draftActive" data-test="direct-empty-starters" class="mt-1 flex flex-wrap justify-center gap-2">
            <button
              v-for="command in starterCommands"
              :key="command.name"
              type="button"
              :data-test="`direct-starter-${command.name}`"
              class="rounded-pill border border-hairline bg-bg/50 px-3 py-1.5 text-xs font-medium text-fg shadow-press transition-colors hover:bg-fill-hover dark:bg-white/[0.04] [@media(pointer:coarse)]:min-h-11"
              :title="command.description"
              @click="fillStarter(command.name)"
            >/{{ command.name }}</button>
          </div>
          <p v-if="hint" data-test="timeline-empty-hint" class="max-w-xs text-xs text-fg-muted">{{ hint }}</p>
        </div>
      </template>
    </ConversationTimeline>
    <div
      v-else
      data-test="timeline-upgrade-required"
      class="flex min-h-0 flex-1 items-center justify-center px-6 text-center"
    >
      <p class="max-w-sm text-xs text-fg-muted">{{ $t("conversation.timeline.upgradeRequired") }}</p>
    </div>
    <!-- One Run-wide detail drawer (design §8.4). Primary and scoped panes both
         open it; every scope-dependent read below uses the view-* ids instead of
         the global selection, so a split column never borrows its neighbour's
         trace page. -->
    <TraceOverlay
      v-if="detailTarget"
      :id="scopedTarget ? 'direct-scoped-trace-overlay' : 'direct-trace-overlay'"
      :run="detailTarget.run"
      :member-turns="detailMembers"
      :selected-member-turn-id="detailSelectedMember?.id"
      :participants="roomView.participants"
      :budget="detailBudget"
      :interactions="detailInteractions"
      :capability="detailCapability"
      :cancel-pending="!!stopPendingMember"
      :topic-title="viewTopic?.title"
      :fork-available="detailRunForkable"
      :attempt="detailEffectiveAttempt"
      :attempts="detailTracePage?.attempts"
      :parts="detailTraceParts"
      :sent-peer-messages="detailPeerMessages.sent"
      :received-peer-messages="detailPeerMessages.received"
      :recording-state="detailTracePage?.recordingState"
      :trace-loading="detailTracePage?.loading"
      :trace-error="detailTracePage?.error"
      :trace-has-earlier="detailTracePage?.hasEarlier"
      :trace-streaming="!detailTracePage?.events.length && !!detailSelectedMember && viewActiveMemberTurn?.id === detailSelectedMember.id && !!viewLiveTurn"
      @close="closeTraceOverlay"
      @fork="detailTarget && openForkFromRun(detailTarget.run)"
      @attempt="handleDirectAttempt"
      @select-member="selectDirectMember"
      @stop-member="handleDetailStopMember"
      @interaction-answer="handleDetailAnswer"
      @interaction-submit="handleDetailSubmit"
      @interaction-decline="handleDetailDecline"
      @interaction-cancel="handleDetailCancel"
      @interaction-dismiss="handleDetailDismiss"
      @retry-trace="detailSelectedMember && detailEffectiveAttempt !== undefined && detailTarget && directBotsStore.ensureDirectTracePage(detailTarget.run.id, detailSelectedMember.id, detailEffectiveAttempt, undefined, detailTraceScope ?? undefined)"
    />

    <!-- The plan is part of the run's visible surface. The timeline path keeps
         it above the composer. -->
    <div
      v-if="timelineSupported && directBotsStore.planEntries?.length"
      data-test="direct-plan-panel"
      class="mx-auto w-full max-w-3xl px-4 lg:px-0"
    >
      <PlanPanel :entries="viewPlanEntries" class="w-full" />
    </div>

    <!-- No status bar on a Direct Bot. It only ever had one speaker, so its one line
         read "<Bot> is speaking" — a caption repeating what the bubble already shows —
         and Stop now lives in the composer. The Group pane keeps its bar: there the
         round/speaker progress is real information. -->

    <PendingSwitchStrip v-if="pendingTopicSwitch" :pending="pendingTopicSwitch" :owner-instance-id="viewInstanceId ?? undefined" @cancel="cancelTopicPendingSwitch" />
    <ConversationPromptInput
      ref="composerRef"
      :disabled="!timelineSupported || bot?.retired === true || !viewTopicReady || (!!viewActiveTopicId && viewTopic?.status !== 'active')"
      :scope="scopedTarget ? { instanceId: scopedTarget.instanceId, conversationId: viewConversationId, topicId: viewActiveTopicId, botId: scopedTarget.botId } : null"
      :scope-ready="paneScopeReady"
      :deliver="scopedTarget ? undefined : directBotsStore.sendPrompt"
    />
    <div v-if="unavailable" data-test="run-detail-unavailable"
         class="flex items-center justify-between border-b border-hairline bg-warn/[0.08] px-4 py-1.5 text-xs text-fg">
      <span>{{ $t("conversation.runDetail.unavailable") }}</span>
      <button type="button" data-test="run-detail-retry"
              class="rounded-btn border border-hairline bg-raised/75 px-2 py-0.5 font-medium text-fg shadow-btn-raised transition-colors hover:bg-raised dark:bg-white/[0.06] dark:hover:bg-white/[0.11]"
              @click="retryTimelineDetail">
        {{ $t("bot.prompt.retry") }}
      </button>
    </div>
    <!-- Scoped column scope failure: the bot/conversation/topic could not be
         resolved (or the RPC failed). Retry re-runs resolution. -->
    <div v-if="scopedTarget && paneScopeError"
         data-test="scoped-scope-error"
         class="flex items-center justify-between border-b border-hairline bg-danger/[0.07] px-4 py-1.5 text-xs text-danger-text">
      <span>{{ $t("bot.errors.discoveryFailed") }}</span>
      <button type="button"
              class="rounded-btn border border-hairline bg-raised/75 px-2 py-0.5 font-medium text-fg shadow-btn-raised transition-colors hover:bg-raised dark:bg-white/[0.06] dark:hover:bg-white/[0.11]"
              @click="retryPaneScope">
        {{ $t("bot.prompt.retry") }}
      </button>
    </div>
    <!-- History failure: Retry reloads the topic (history + durable run
      discovery). Shown whenever the timeline failed to converge — the
      composer may still be enabled, but the newest window is stale/holed.
      Primary pane only; scoped columns surface feed errors inline. -->
    <div v-if="!scopedTarget && directBotsStore.historyError && directBotsStore.activeTopicId"
         class="flex items-center justify-between border-b border-hairline bg-danger/[0.07] px-4 py-1.5 text-xs text-danger-text">
      <span>{{ $t(`bot.errors.${directBotsStore.historyError}`) }}</span>
      <button type="button"
              class="rounded-btn border border-hairline bg-raised/75 px-2 py-0.5 font-medium text-fg shadow-btn-raised transition-colors hover:bg-raised dark:bg-white/[0.06] dark:hover:bg-white/[0.11]"
              @click="directBotsStore.instanceId && directBotsStore.activeConversationId && directBotsStore.loadHistory(directBotsStore.instanceId, directBotsStore.activeConversationId, directBotsStore.activeTopicId)">
        {{ $t("bot.prompt.retry") }}
      </button>
    </div>
    <!-- Edit Bot Dialog (primary pane only) -->
    <BotDialog
      v-if="editDialogOpen && !scopedTarget && directBotsStore.instanceId && bot"
      :instance-id="directBotsStore.instanceId"
      :instance-name="instance?.name ?? directBotsStore.instanceId"
      :bot="bot"
      @close="editDialogOpen = false"
    />

    <BotRemovalDialog
      v-if="removalOpen && !scopedTarget && directBotsStore.instanceId && bot"
      :bot-name="bot.name"
      :preview="() => directBotsStore.previewBotRemoval(directBotsStore.instanceId!, bot!.id)"
      :remove="(input) => directBotsStore.removeBot(directBotsStore.instanceId!, { botId: bot!.id, ...input })"
      :get-operation="(id) => directBotsStore.getLifecycleOperation(directBotsStore.instanceId!, id)"
      :abandon-run="(runId) => directBotsStore.abandonRun(directBotsStore.instanceId!, runId)"
      :supports-workspace-cleanup="supportsBotDedicatedWorkspaceCleanup(instance)"
      @close="removalOpen = false"
      @removed="removalOpen = false"
    />

    <NewTopicDialog
      v-if="newTopicDialogOpen && !scopedTarget"
      @close="newTopicDialogOpen = false"
    />

    <NewTopicDialog
      v-if="scopedTarget && scopedTopicDialogOpen && paneScopeConvId"
      :scope="{ instanceId: scopedTarget.instanceId, conversationId: paneScopeConvId }"
      @created="onScopedTopicCreated"
      @close="scopedTopicDialogOpen = false"
    />

    <ForkTopicDialog
      v-if="forkTarget && !scopedTarget"
      :source-topic="forkTarget.topic"
      :source-point="forkTarget.sourcePoint"
      :resolved-run="forkTarget.resolvedRun ?? null"
      :conversation-id="directBotsStore.activeConversationId ?? ''"
      mode="handoff"
      :fork="forkDirectTopicFromDialog"
      @close="forkTarget = null"
    />

    <!-- Bot ⋯ sheet (<lg): topics, "talk with", edit, delete. The desktop header
         carries topics, dispatched sessions, edit and delete; "talk with" is
         mobile-only because the sidebar already lists Bots and Groups there. -->
    <MobileSheet v-if="activeSheet === 'more'" :title='$t("common.more")' test-id="mobile-bot-more-sheet" @close="closeSheet">
      <!-- The pager entries lead: in a split view this sheet is one tap away from
           the pages, and a single page offers adding one. -->
      <button v-if="pagerContext" type="button"
              :data-test="pagerContext.total > 1 ? 'sheet-split-pages' : 'sheet-split-add'"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-surface-2"
              @click="pagerContext.total > 1 ? (closeSheet(), openBotPagesSheet()) : (closeSheet(), openBotAddSheet())">
        <Columns2 :size="18" class="shrink-0 text-fg-muted" />
        <span class="min-w-0 flex-1 truncate">{{ pagerContext.total > 1
          ? `${t('split.pages.title')} (${pagerContext.index + 1}/${pagerContext.total})`
          : t('split.pages.add') }}</span>
      </button>
      <!-- Topics live here on mobile (the floating header has no subtitle row). The
           row hands off to the parked trigger, so the topic sheet outlives this one. -->
      <button v-if="timelineSupported" type="button" data-test="sheet-bot-topic"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openMobileTopics">
        <Hash :size="18" class="shrink-0 text-fg-muted" />
        <span class="min-w-0 flex-1 truncate">{{ $t("mobileBar.switchTopic") }}</span>
        <span class="max-w-32 truncate text-xs text-fg-muted">{{ viewTopic?.title ?? $t("bot.topic.default") }}</span>
        <ChevronDown :size="14" class="shrink-0 text-fg-muted" />
      </button>
      <button type="button" data-test="sheet-bot-nav"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openSheet('nav')">
        <MessagesSquare :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("bot.nav.talkWith") }}</span>
      </button>
      <button type="button" data-test="sheet-bot-edit"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="editDialogOpen = true; closeSheet()">
        <Pencil :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("bot.actions.edit") }}</span>
      </button>
      <button type="button" data-test="sheet-bot-delete"
              :disabled="bot?.retired === true"
              :title="bot?.retired ? $t('bot.removal.removed') : $t('bot.removal.action')"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-danger-text transition-colors hover:bg-danger/10 hover:text-danger-text disabled:cursor-not-allowed disabled:opacity-40"
              @click="openRemoval(); closeSheet()">
        <Trash2 :size="18" class="shrink-0" />
        <span>{{ $t("bot.removal.action") }}</span>
      </button>
    </MobileSheet>

    <!-- "Talk with" sheet: other Bots plus the Groups this Bot belongs to. -->
    <MobileSheet v-if="activeSheet === 'nav'" :title='$t("bot.nav.talkWith")' test-id="bot-nav-sheet" @close="closeSheet">
      <p class="px-3 pb-1 pt-2 text-xs font-medium text-fg-muted">{{ $t("bot.nav.talkWith") }}</p>
      <button v-for="other in otherBots" :key="other.id" type="button" data-test="sheet-bot-option"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openOtherBot(other.id)">
        <span class="truncate">{{ other.name }}</span>
      </button>
      <p v-if="otherBots.length === 0" class="px-3 py-1.5 text-xs text-fg-muted">{{ $t("bot.nav.noOtherBot") }}</p>
      <p class="px-3 pb-1 pt-2 text-xs font-medium text-fg-muted">{{ $t("bot.nav.collaborate") }}</p>
      <button v-for="group in memberGroups" :key="group.id" type="button" data-test="sheet-group-option"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openGroup(group.id)">
        <span class="truncate">{{ group.title }}</span>
      </button>
      <p v-if="memberGroups.length === 0" class="px-3 py-1.5 text-xs text-fg-muted">{{ $t("bot.nav.noGroup") }}</p>
    </MobileSheet>

  </div>
</template>

<style scoped>
/* Floating glass for the mobile identity (<lg): the back / ⋯ discs, the avatar
   disc and the name pill. The recipe is the global `.glass-control` (specular
   sheen, foreground hairline, one wide low shadow) — counted once in style.css,
   not duplicated per pane. Scoped to the leaves themselves: a backdrop-filtered
   ANCESTOR would become the containing block for TopicSwitcher's popover and
   sheets and trap them inside this bar. */
/* The avatar disc is the one pane with something behind it that must not show
   through: the name pill's hairline crosses under its top half. */
.glass-disc {
  background:
    var(--glass-sheen),
    rgb(var(--c-surface) / 0.94);
}
:global(html.dark .glass-disc) {
  background:
    var(--glass-sheen),
    rgb(var(--c-raised) / 0.94);
}
/* Hover keeps the pane translucent: an opaque surface-2 utility would replace the
   glass fill and flash the blur off on tap. */
.glass-btn {
  transition: background-color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}
.glass-btn:hover { background-color: rgb(var(--c-surface-2) / 0.72); }
.glass-btn:active { transform: scale(0.96); }
@media (prefers-reduced-motion: reduce) {
  .glass-btn { transition: none; }
  .glass-btn:active { transform: none; }
}
/* The pane's box-shadow outranks the global button focus ring, so the indicator
   is drawn as an outline. Re-assert the shadow and the circle: the global
   button:focus-visible rule would otherwise swap in its 6px radius and halo. */
.glass-btn:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 2px;
  border-radius: 9999px;
  box-shadow: var(--glass-control-shadow);
}

/* The parked TopicSwitcher trigger (<lg): out of sight and out of flow, but its
   sheet/dropdown siblings stay in the normal tree (fixed, unclipped). */
.parked-topic {
  position: relative;
  height: 0;
}
/* TopicSwitcher is a multi-root fragment, so Vue cannot stamp this component's
   scope id on its root: only :deep() reaches the trigger pill. */
.parked-topic :deep([data-test="topic-menu"]) {
  position: absolute;
  top: 0;
  left: -9999px;
}
</style>
