<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { ThreadScope, ThreadEngine, ThreadSendDraft, ThreadSwitchTarget } from "./store";
import type { JsonValue, Thread } from "@ganglion/xacpx-relay-protocol";
import { useThreadStore } from "./store";
import { adapterFor } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import ThreadHeader from "./ThreadHeader.vue";
import ThreadTimeline from "./ThreadTimeline.vue";
import ThreadComposer from "../components/ThreadComposer.vue";
import ThreadInteractionForm from "./ThreadInteractionForm.vue";
import ThreadTraceDrawer from "./ThreadTraceDrawer.vue";
import SessionModelBanner from "../components/SessionModelBanner.vue";
import PendingSwitchStrip from "../components/PendingSwitchStrip.vue";
import PeerChipGroup from "../components/PeerChipGroup.vue";
import UsagePopover from "../components/UsagePopover.vue";
import { useThreadUsage } from "../components/usage-state";
import PluginSlot from "./PluginSlot.vue";
import { timelinePart } from "../lib/turn-parts";
import type { ThreadCommandSummary, ThreadComposerPayload } from "./types";
import { toSendAttachment } from "../lib/attachments";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName } from "./instance-name";
import { avatarForThread, rememberThreadAvatar, threadAvatarMembers } from "../lib/bot-avatar-state";
import { botDisabled, groupDescription } from "../lib/bot-group-api";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import BotEditPanel from "../components/BotEditPanel.vue";
import BotRemovalDialog from "../components/BotRemovalDialog.vue";
import BotEmptyState from "../components/BotEmptyState.vue";
import GroupMemberPanel from "../components/GroupMemberPanel.vue";
import GroupPolicyPanel from "../components/GroupPolicyPanel.vue";
import RoundStrip from "../components/RoundStrip.vue";

const props = defineProps<{
  scope: ThreadScope;
  store?: ThreadEngine;
  autoLoad?: boolean;
  locale?: ThreadLocale | string;
}>();
const emit = defineEmits<{
  open: [scope: ThreadScope];
  removed: [scope: ThreadScope];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const composerError = ref<string | null>(null);
const interactionForm = ref<InstanceType<typeof ThreadInteractionForm> | null>(null);
const showMembers = ref(false);
const showPolicy = ref(false);
const showPersona = ref(false);
const showTopic = ref(false);
const showWorktree = ref(false);
const showTrace = ref(false);
const policyFocus = ref<"policy" | "roundtable">("policy");
const showRemoval = ref(false);
const traceLoading = ref(false);
const traceRunId = ref<string | null>(null);
const topicTitle = ref("");
const inheritTopicMembers = ref(true);
const selectedTopicMemberIds = ref<string[]>([]);
const topicBusy = ref(false);
const topicError = ref<string | null>(null);

const composer = ref<InstanceType<typeof ThreadComposer> | null>(null);
const showUsage = ref(false);
const usageAnchor = ref<{ top: number; left: number; width: number; height: number } | null>(null);
const usageTrigger = ref<HTMLElement | null>(null);

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));

const pane = computed(() => store.pane(props.scope));
const commands = computed<ThreadCommandSummary[]>(() => store.commandsFor(props.scope.instanceId));
const kind = computed(() => pane.value?.thread?.kind ?? "session");
const adapter = computed(() => pluginHost?.adapterFor(kind.value) ?? adapterFor(kind.value));
const openInteraction = computed(() =>
  pane.value?.interactions.find((interaction) => interaction.status === "open") ?? null,
);
const activeTurn = computed(() =>
  [...(pane.value?.turns ?? [])].reverse().find((turn) => turn.state !== "terminal") ?? null,
);
const executionLabel = computed(() => {
  const execution = store.executionInstanceIdFor(props.scope);
  return execution === props.scope.instanceId ? undefined : displayInstanceName(store, execution);
});
const topicPluginEnabled = computed(() => {
  const state = store.data.pluginStates["plugin-topic"];
  if (state) return state.enabled;
  const plugin = store.data.plugins.find((entry) => entry.id === "plugin-topic");
  return plugin?.enabled ?? true;
});
const topicMemberOptions = computed(() =>
  (pane.value?.members ?? []).filter((member) => member.enabled),
);
const selectedTopicMembers = computed(() =>
  topicMemberOptions.value.filter((member) => selectedTopicMemberIds.value.includes(member.id)),
);
const avatarMembers = computed<AvatarMember[]>(() => {
  const current = pane.value;
  return current?.thread ? threadAvatarMembers(current.thread, current.members, current.events) : [];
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
const canCreateTopic = computed(() => Boolean(
  topicTitle.value.trim()
  && !topicBusy.value
  && pane.value?.thread
  && (inheritTopicMembers.value || selectedTopicMembers.value.length > 0),
));
const timelineEvents = computed(() => pane.value?.events ?? []);
const parentBotDisabled = computed(() => {
  const parentId = pane.value?.thread?.kind === "topic" ? pane.value.thread.parentThreadId : undefined;
  if (!parentId) return false;
  const parent = store.threadsForKinds(props.scope.instanceId, ["direct", "group"])
    .find((thread) => thread.id === parentId);
  if (!parent) return false;
  return botDisabled(parent, store.pane({ instanceId: props.scope.instanceId, threadId: parentId })?.events ?? []);
});
const botDisabledState = computed(() => Boolean(pane.value?.thread && (
  ((kind.value === "direct" || kind.value === "group") && botDisabled(pane.value.thread, pane.value.events))
  || parentBotDisabled.value
)));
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
const pendingSwitchTarget = computed<ThreadSwitchTarget | null>(() => {
  if (pane.value?.switchPending) return pane.value.switchPending;
  const target = switchTarget.value;
  if (!target) return null;
  const events = timelineEvents.value;
  const switchEvent = [...events].reverse().find((event) => {
    if (event.kind !== "switch") return false;
    const record = event.payload as { target?: { agent?: string; model?: string } } | null;
    return record?.target?.agent === target.agent && (record.target.model ?? undefined) === (target.model ?? undefined);
  });
  if (!switchEvent) return null;
  // The target is persisted for later turns, but it only becomes *pending*
  // when the user set it explicitly (a switch event) and no turn has started
  // under it yet. Initial/current targets are not pending.
  const applied = events.some((event) => {
    if (event.seq <= switchEvent.seq) return false;
    if (event.kind === "message") return true;
    return event.kind === "lifecycle" && timelinePart(event).action === "turn.started";
  });
  return applied ? null : target;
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
  showMembers.value = true;
}
function ensureTopicMembersLoaded(): void {
  if (!pane.value?.thread || (pane.value.members.length ?? 0) > 0) return;
  void store.loadMembers(props.scope).catch(() => {});
}
watch(showTopic, (open) => {
  if (open) ensureTopicMembersLoaded();
});
watch(inheritTopicMembers, (inherit) => {
  if (!inherit) {
    selectedTopicMemberIds.value = [];
    ensureTopicMembersLoaded();
  }
});

async function refresh(): Promise<void> {
  store.ensurePane(props.scope);
  if (props.autoLoad === false) return;
  await Promise.allSettled([store.loadThread(props.scope), store.loadTimeline(props.scope)]);
  if (pane.value?.thread) {
    const resolvedAvatar = avatarForThread(pane.value.thread, pane.value.events);
    rememberThreadAvatar(pane.value.thread.id, resolvedAvatar, pane.value.thread.revision);
  }
  const extras: Promise<unknown>[] = [store.loadInteractions(props.scope), store.loadQueue(props.scope)];
  if (adapter.value.capabilities.participants) extras.push(store.loadMembers(props.scope));
  if (adapter.value.capabilities.policies) extras.push(store.loadPolicy(props.scope));
  await Promise.allSettled(extras);
}

onMounted(() => {
  store.openPane(props.scope);
  unsubscribeEvents = store.subscribe((event) => {
    if (event.type !== "thread.event") return;
    if (event.instanceId !== props.scope.instanceId || event.threadId !== props.scope.threadId) return;
    if (event.event.kind !== "lifecycle") return;
    void store.loadQueue(props.scope).catch(() => {});
  });
  void refresh();
});
onBeforeUnmount(() => {
  unsubscribeEvents?.();
  unsubscribeEvents = null;
  store.closePane(props.scope);
});
watch(
  () => [props.scope.instanceId, props.scope.threadId],
  (_next, previous) => {
    if (previous) store.closePane({ instanceId: previous[0]!, threadId: previous[1]! });
    showMembers.value = false;
    showPolicy.value = false;
    showPersona.value = false;
    showTopic.value = false;
    showWorktree.value = false;
    showRemoval.value = false;
    store.openPane(props.scope);
    void refresh();
  },
);

let unsubscribeEvents: (() => void) | null = null;

async function send(payload: ThreadComposerPayload): Promise<void> {
  composerError.value = null;
  const text = payload.text.trim();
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
    // The engine keeps the switch error on the pane for the header to render.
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

async function fork(): Promise<void> {
  try {
    await store.forkThread(props.scope);
  } catch {
    // Pane keeps the error.
  }
}

async function clear(): Promise<void> {
  try {
    await store.clearThread(props.scope);
  } catch {
    // Pane keeps the error.
  }
}

async function respond(answer: string | Record<string, JsonValue>): Promise<void> {
  const interaction = openInteraction.value;
  if (!interaction) return;
  try {
    await store.respondInteraction(props.scope, interaction.id, answer);
    interactionForm.value?.finish("accepted");
  } catch (error) {
    interactionForm.value?.fail(error instanceof Error ? error.message : String(error));
    composerError.value = error instanceof Error ? error.message : String(error);
  }
}

async function declineInteraction(action: "decline" | "cancel"): Promise<void> {
  const interaction = openInteraction.value;
  if (!interaction) return;
  try {
    await store.respondInteraction(props.scope, interaction.id, { action });
    interactionForm.value?.finish(action === "decline" ? "declined" : "cancelled");
  } catch (error) {
    interactionForm.value?.fail(error instanceof Error ? error.message : String(error));
    composerError.value = error instanceof Error ? error.message : String(error);
  }
}

async function openTrace(): Promise<void> {
  showTrace.value = true;
  traceLoading.value = true;
  try {
    let run = pane.value?.runs[0] ?? activeTurn.value;
    if (!run) {
      const runs = await store.loadRuns(props.scope, { limit: 20 });
      run = runs[0];
    }
    if (!run) return;
    traceRunId.value = run.id;
    await store.loadTrace(props.scope, run.id, { limit: 200 });
  } catch (error) {
    composerError.value = error instanceof Error ? error.message : String(error);
  } finally {
    traceLoading.value = false;
  }
}

async function loadOlderTrace(): Promise<void> {
  const trace = pane.value?.trace;
  if (!traceRunId.value || trace?.nextSeq === undefined) return;
  traceLoading.value = true;
  try {
    await store.loadTrace(props.scope, traceRunId.value, { cursor: trace.nextSeq, limit: 200 });
  } catch (error) {
    composerError.value = error instanceof Error ? error.message : String(error);
  } finally {
    traceLoading.value = false;
  }
}

function togglePersona(): void {
  showPersona.value = !showPersona.value;
}

function togglePolicy(focus: "policy" | "roundtable"): void {
  const sameSection = policyFocus.value === focus;
  policyFocus.value = focus;
  showPolicy.value = showPolicy.value && sameSection ? false : true;
}

async function sendStarter(text: string): Promise<void> {
  await send({ text });
}

function botRemoved(): void {
  showRemoval.value = false;
  showPersona.value = false;
  emit("removed", props.scope);
}

async function createTopic(): Promise<void> {
  const title = topicTitle.value.trim();
  if (!canCreateTopic.value || !title) return;
  topicBusy.value = true;
  topicError.value = null;
  try {
    const input: Record<string, unknown> = {
      parentThreadId: props.scope.threadId,
      title,
    };
    if (!inheritTopicMembers.value) {
      input.members = selectedTopicMembers.value.map((member) => ({
        profileId: member.profileId,
        role: member.role,
      }));
    }
    const result = await store.rpc<{ thread: Thread }>(
      "plugin.topic.create",
      input,
      { instanceId: props.scope.instanceId },
    );
    store.rememberThread(result.thread, props.scope.instanceId);
    const topicScope = { instanceId: props.scope.instanceId, threadId: result.thread.id };
    await store.loadThread(topicScope);
    topicTitle.value = "";
    emit("open", topicScope);
  } catch (error) {
    topicError.value = error instanceof Error ? error.message : String(error);
  } finally {
    topicBusy.value = false;
  }
}
</script>

<template>
  <article class="thread-pane" data-test="thread-pane" :data-thread-key="pane?.key ?? ''">
    <ThreadHeader
      :scope="scope"
      :store="store"
      :thread="pane?.thread ?? null"
      :adapter="adapter"
      :avatar="pane?.thread ? avatarForThread(pane.thread, pane.events) : undefined"
      :driver="store.driverFor(scope)"
      :members="avatarMembers"
      :execution-label="executionLabel"
      :description="currentGroupDescription"
      :bot-disabled="botDisabledState"
      :switch-pending="pane?.switchPending ?? null"
      :switch-error="pane?.switchError ?? pane?.error ?? null"
      :usage="usage"
      :usage-source="usageSource"
      @usage="toggleUsage"
      @switch="switchTo"
      @cancel-switch="cancelSwitch"
      @archive="archive"
      @fork="fork"
      @clear="clear"
      @members="showMembers = !showMembers"
      @policy="togglePolicy('policy')"
      @persona="togglePersona"
      @topic="showTopic = !showTopic"
      @worktree="showWorktree = !showWorktree"
      @roundtable="togglePolicy('roundtable')"
      @trace="openTrace"
      :locale="locale"
    />

    <PluginSlot name="pane.banner" :context="{ scope, thread: pane?.thread ?? undefined }" />
    <PluginSlot name="thread.banner" :context="{ scope, thread: pane?.thread ?? undefined }" />
    <SessionModelBanner
      v-if="pane?.thread"
      :thread-title="pane.thread.title"
      :agent="switchTarget?.agent ?? pane.thread.switchTarget?.agent"
      :driver="store.driverFor(scope)"
      :model="switchTarget?.model"
      :effort="switchTarget?.effort"
      :instance-name="executionLabel"
    />
    <PendingSwitchStrip
      v-if="pendingSwitchTarget"
      :target="pendingSwitchTarget"
      :revision="pane?.thread?.revision ?? 0"
      :busy="Boolean(pane?.switchPending)"
      :owner-instance-id="scope.instanceId"
      :instance-name="(id) => store.instanceNameFor(id)"
      @cancel="cancelSwitch"
    />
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
    <UsagePopover
      v-if="showUsage && usage"
      :usage="usage"
      :source="usageSource"
      :anchor="usageAnchor"
      :trigger="usageTrigger"
      @dismiss="showUsage = false"
    />
    <p v-if="composerError" class="thread-pane-error" role="alert" data-test="thread-pane-error">
      {{ composerError }}
    </p>
    <p v-else-if="pane?.timelineError" class="thread-pane-error" role="alert" data-test="thread-timeline-error">
      {{ pane.timelineError }}
    </p>

    <BotEditPanel
      v-if="showPersona && pane?.thread && kind === 'direct'"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :events="pane.events"
      :locale="locale"
      @close="showPersona = false"
      @remove="showRemoval = true"
    />

    <aside v-if="showTopic" class="thread-pane-panel" data-test="thread-topic-panel">
      <h2>Topics</h2>
      <p class="thread-pane-muted">
        {{ pane?.thread?.parentThreadId ? `Parent: ${pane.thread.parentThreadId}` : "Root thread" }}
      </p>
      <template v-if="topicPluginEnabled">
        <form class="thread-topic-form" data-test="thread-topic-form" @submit.prevent="createTopic">
          <label>
            <span>New topic</span>
            <input v-model="topicTitle" data-test="thread-topic-title" maxlength="500" placeholder="Topic title" />
          </label>
          <label class="thread-topic-inherit">
            <input v-model="inheritTopicMembers" type="checkbox" data-test="thread-topic-inherit" />
            <span>Inherit parent Thread members</span>
          </label>
          <div v-if="!inheritTopicMembers" class="thread-topic-members" data-test="thread-topic-members">
            <p class="thread-pane-muted">
              {{ topicMemberOptions.length ? "Choose the members for this topic." : "The parent Thread has no enabled members." }}
            </p>
            <label v-for="member in topicMemberOptions" :key="member.id" class="thread-topic-member">
              <input
                v-model="selectedTopicMemberIds"
                type="checkbox"
                :value="member.id"
                :data-test="`thread-topic-member-${member.id}`"
              />
              <span>{{ member.profileId }}</span>
            </label>
          </div>
          <button type="submit" data-test="thread-topic-create" :disabled="!canCreateTopic">
            {{ topicBusy ? "Creating…" : "New topic" }}
          </button>
        </form>
        <p v-if="topicError" class="thread-pane-error" role="alert" data-test="thread-topic-error">{{ topicError }}</p>
      </template>
      <p v-else class="thread-pane-muted" data-test="thread-topic-disabled">The Topic plugin is disabled.</p>
    </aside>

    <aside v-if="showWorktree" class="thread-pane-panel" data-test="thread-worktree-panel">
      <h2>Worktree</h2>
      <p class="thread-pane-muted">{{ pane?.thread?.workspaceId ?? "No worktree attached." }}</p>
    </aside>

    <GroupMemberPanel
      v-if="showMembers && pane?.thread && (kind === 'group' || kind === 'topic')"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :events="pane.events"
      :locale="locale"
      @close="showMembers = false"
    />

    <GroupPolicyPanel
      v-if="showPolicy && pane?.thread && kind === 'group'"
      :scope="scope"
      :store="store"
      :thread="pane.thread"
      :policy="pane.policy ?? null"
      :events="pane.events"
      :locale="locale"
      :focus="policyFocus"
      @close="showPolicy = false"
    />
    <aside v-else-if="showPolicy && pane?.thread" class="thread-pane-panel" data-test="thread-policy-panel">
      <h2>{{ t('policy') }}</h2>
      <p v-if="!pane.policy" class="thread-pane-muted">No policy loaded.</p>
      <dl v-else>
        <dt>{{ t('routing') }}</dt><dd>{{ pane.policy.routing }}</dd>
        <dt>{{ t('collaboration') }}</dt><dd>{{ pane.policy.collaboration }}</dd>
        <dt>{{ t('memory') }}</dt><dd>{{ pane.policy.memory }}</dd>
        <dt>{{ t('isolation') }}</dt><dd>{{ pane.policy.isolation }}</dd>
      </dl>
      <button type="button" class="thread-persona-save" @click="showPolicy = false">{{ t('cancel') }}</button>
    </aside>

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
    <div class="thread-pane-transcript">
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
        :instance-name="(id) => store.instanceNameFor(id)"
        :locale="locale"
        @load-older="store.loadOlder(scope)"
      />
    </div>

    <ThreadInteractionForm
      v-if="openInteraction"
      ref="interactionForm"
      :interaction="openInteraction"
      agent-name="Agent"
      :locale="locale"
      @submit="respond"
      @decline="declineInteraction('decline')"
      @cancel="declineInteraction('cancel')"
    />

    <ThreadComposer
      ref="composer"
      :adapter="adapter"
      :commands="commands"
      :scope="scope"
      :thread="pane?.thread ?? undefined"
      :draft-key="`${scope.instanceId}:${scope.threadId}`"
      :locale="locale"
      :disabled="!pane?.thread || botDisabledState"
      :placeholder="kind === 'direct' ? t('directComposerPlaceholder') : undefined"
      :streaming="!!activeTurn"
      :store="store"
      :members="composerMembers"
      :queue="pane?.queue ?? []"
      :events="pane?.events ?? []"
      @send="send"
      @stop="stopAll"
      @stop-all="stopAll"
      @commands-needed="store.loadCommands(scope.instanceId)"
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

    <ThreadTraceDrawer
      :open="showTrace"
      :trace="pane?.trace ?? null"
      :kind="kind"
      :driver="store.driverFor(scope)"
      :loading="traceLoading"
      :error="pane?.error ?? null"
      :locale="locale"
      @close="showTrace = false"
      @load-older="loadOlderTrace"
    />
  </article>
</template>

<style scoped>
.thread-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg);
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
.thread-pane-error {
  margin: 0;
  padding: 0.5rem 1rem;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  font-size: 0.8125rem;
}
.thread-persona-form {
  display: grid;
  gap: 0.75rem;
  margin-top: 0.75rem;
}
.thread-persona-form .thread-field {
  display: grid;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-persona-form input,
.thread-persona-form textarea {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.5rem 0.625rem;
  font: inherit;
}
.thread-persona-save {
  justify-self: start;
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.thread-persona-save:hover {
  border-color: var(--accent);
}
.thread-pane-panel {
  border-bottom: 1px solid var(--border);
  padding: 0.5rem 1rem;
  font-size: 0.8125rem;
}
.thread-pane-panel h2 {
  margin: 0 0 0.25rem;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--fg-muted);
}
.thread-pane-panel ul,
.thread-pane-panel dl {
  margin: 0;
}
.thread-pane-panel dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0.125rem 0.5rem;
}
.thread-pane-panel dt {
  color: var(--fg-muted);
}
.thread-pane-panel dd {
  margin: 0;
}
.thread-pane-muted {
  margin: 0;
  color: var(--fg-muted);
}
.thread-topic-form {
  display: grid;
  gap: 0.5rem;
  margin-top: 0.625rem;
}
.thread-topic-form label {
  display: grid;
  gap: 0.25rem;
  color: var(--fg-muted);
}
.thread-topic-form input[type="text"], .thread-topic-form input:not([type]) {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
}
.thread-topic-form .thread-topic-inherit {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}
.thread-topic-form .thread-topic-inherit input {
  margin: 0;
}
.thread-topic-members {
  display: grid;
  gap: 0.25rem;
  padding: 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
}
.thread-topic-members .thread-pane-muted {
  font-size: 0.75rem;
}
.thread-topic-form .thread-topic-member {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg);
  font-size: 0.8125rem;
}
.thread-topic-form .thread-topic-member input {
  margin: 0;
}
.thread-topic-form button {
  justify-self: start;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.625rem;
  font: inherit;
  cursor: pointer;
}
.thread-topic-form button:disabled {
  cursor: default;
  opacity: 0.55;
}
.thread-topic-form + .thread-pane-error {
  margin-top: 0.5rem;
}
</style>
