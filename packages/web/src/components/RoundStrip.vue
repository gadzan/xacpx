<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CircleDotDashed } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { groupRoundState, groupRoundtableConfig, type RoundMemberState, type RoundState } from "../lib/bot-group-api";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  locale?: string;
}>();
const { t } = useI18n();
const state = ref<RoundState | null>(null);
let epoch = 0;
let disposed = false;
let accountEpoch = 0;

const active = computed(() => props.store.activeTurn(props.scope));
const configured = computed(() => groupRoundtableConfig(
  props.thread,
  props.store.pane(props.scope)?.policy ?? null,
  props.events ?? [],
).enabled);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function roundEvent(event: ThreadEvent): { action: string; round?: number; rounds?: number; member?: string; memberId?: string; state?: string } | null {
  const kind = String(event.kind);
  if (kind !== "trace" && !kind.startsWith("round.")) return null;
  const payload = record(event.payload);
  const stream = record(payload?.stream) ?? payload;
  if (!stream) return null;
  const explicit = [stream.action, stream.type, stream.event].find((value): value is string => typeof value === "string");
  const durable = kind === "trace" && typeof stream.round === "number"
    && (typeof stream.memberId === "string" || Array.isArray(stream.statuses) || typeof stream.status === "string");
  const action = explicit?.startsWith("round.") ? explicit
    : kind.startsWith("round.") ? kind
      : durable ? (Array.isArray(stream.statuses) ? "round.completed" : "round.step") : "";
  if (!action.startsWith("round.")) return null;
  if (!/round\.(started|step|completed|cancelled|failed)/.test(action)) return null;
  const round = [stream.round, stream.currentRound, stream.index].find((value): value is number => typeof value === "number");
  const rounds = [stream.rounds, stream.totalRounds].find((value): value is number => typeof value === "number");
  const member = [stream.member, stream.name, stream.profileId].find((value): value is string => typeof value === "string");
  const memberId = [stream.memberId, stream.participantId].find((value): value is string => typeof value === "string");
  const memberState = [stream.state, stream.status].find((value): value is string => typeof value === "string");
  return {
    action,
    ...(round !== undefined ? { round } : {}),
    ...(rounds !== undefined ? { rounds } : {}),
    ...(member ? { member } : {}),
    ...(memberId ? { memberId } : {}),
    ...(memberState ? { state: memberState } : {}),
  };
}

function deriveFromEvents(): RoundState | null {
  let result: RoundState | null = null;
  let rounds = 2;
  let turnId: string | undefined;
  const members = new Map<string, RoundMemberState>();
  for (const event of props.events ?? []) {
    const parsed = roundEvent(event);
    if (!parsed) continue;
    const action = parsed.action;
    const status: RoundState["state"] = action.endsWith("completed")
      ? (parsed.state === "failed" ? "failed" : parsed.state === "cancelled" ? "cancelled" : "completed")
      : action.endsWith("failed") ? "failed"
        : action.endsWith("cancelled") ? "cancelled"
          : "running";
    rounds = parsed.rounds ?? rounds;
    turnId = event.turnId ?? turnId;
    result = {
      roundtable: true,
      rounds,
      ...(parsed.round !== undefined ? { currentRound: parsed.round } : {}),
      state: status,
      ...(turnId ? { turnId } : {}),
      members: [],
    };
    const memberKey = parsed.memberId ?? parsed.member;
    if (memberKey) {
      members.set(memberKey, {
        ...(parsed.memberId ? { participantId: parsed.memberId } : { name: parsed.member }),
        state: parsed.state ?? (status === "running" ? "running" : status),
      });
    }
  }
  if (result && members.size) result.members = [...members].map(([name, value]) => ({ name, ...value }));
  return result;
}

function deriveFromQueue(): RoundState | null {
  if (!configured.value) return null;
  const pane = props.store.pane(props.scope);
  const running = (pane?.queue ?? []).filter((item) => item.state === "running");
  if (!active.value && !running.length) return null;
  const rounds = groupRoundtableConfig(props.thread, pane?.policy ?? null, props.events ?? []).rounds;
  return {
    roundtable: true,
    rounds,
    currentRound: 1,
    state: active.value ? "running" : "idle",
    ...(active.value?.turnId ? { turnId: active.value.turnId } : {}),
    members: running.map((item) => ({ participantId: item.memberId, state: "running" })),
  };
}

async function refresh(): Promise<void> {
  const current = ++epoch;
  accountEpoch = props.store.accountEpoch();
  try {
    const response = await groupRoundState(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      ...(active.value?.turnId ? { turnId: active.value.turnId } : {}),
    });
    if (current !== epoch || disposed || accountEpoch !== props.store.accountEpoch()) return;
    if (response.ok) {
      const expectedTurn = active.value?.turnId;
      if (expectedTurn && response.data.turnId && response.data.turnId !== expectedTurn) return;
      state.value = response.data;
    } else if (response.unavailable) {
      state.value = deriveFromEvents() ?? deriveFromQueue();
    }
  } catch {
    if (current === epoch) state.value = deriveFromEvents() ?? deriveFromQueue();
  }
}

onMounted(() => void refresh());
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  state.value = null;
  void refresh();
});
watch(() => active.value?.turnId, (turnId) => {
  if (state.value?.turnId && turnId && state.value.turnId !== turnId) state.value = null;
  void refresh();
});
watch(() => props.events?.length, () => {
  const events = props.events ?? [];
  const latest = events[events.length - 1];
  if (latest && roundEvent(latest)) void refresh();
});

const visible = computed(() => {
  const current = state.value;
  if (!current || !current.roundtable) return false;
  return current.state === "running" || current.state === "completed" || current.state === "cancelled" || current.state === "failed";
});
const stateLabel = computed(() => {
  const status = state.value?.state;
  return status === "running" ? t("group.round.running")
    : status === "completed" ? t("group.round.completed")
      : status === "cancelled" ? t("group.round.cancelled")
        : status === "failed" ? t("group.round.failed")
          : t("group.round.idle");
});
const progress = computed(() => {
  const current = state.value;
  if (!current || current.rounds <= 0) return "";
  const round = current.currentRound ? Math.max(1, current.currentRound) : current.state === "completed" ? current.rounds : 1;
  return `${round}/${current.rounds}`;
});
const memberStates = computed(() => state.value?.members ?? []);
const botTitles = computed(() => new Map(props.store.threadsForKinds(props.scope.instanceId, ["direct"])
  .filter((thread) => typeof thread.profileId === "string")
  .map((thread) => [thread.profileId!, thread.title || thread.profileId!])));
const memberProfiles = computed(() => new Map((props.store.pane(props.scope)?.members ?? [])
  .map((member) => [member.id, member.profileId])));
function resolvedMemberLabel(entry: { name?: string; profileId?: string; participantId?: string }): string {
  if (entry.name) return entry.name;
  const profileId = entry.profileId ?? (entry.participantId ? memberProfiles.value.get(entry.participantId) : undefined);
  return (profileId ? botTitles.value.get(profileId) : undefined) ?? profileId ?? entry.participantId ?? t("group.manage.member");
}
const slotKey = computed(() => JSON.stringify({
  state: state.value?.state,
  roundtable: state.value?.roundtable,
  rounds: state.value?.rounds,
  currentRound: state.value?.currentRound,
  turnId: state.value?.turnId,
  members: memberStates.value.map((member) => ({
    participantId: member.participantId,
    profileId: member.profileId,
    name: member.name,
    round: member.round,
    state: member.state,
  })),
}));
const overrideContext = computed(() => ({
  scope: props.scope,
  store: props.store,
  thread: props.thread,
  round: state.value,
  progress: progress.value,
  stateLabel: stateLabel.value,
  members: memberStates.value,
  refresh,
}));
</script>

<template>
  <PluginSlot v-if="visible && state" name="group.round-strip" replace :context-key="slotKey" :context="overrideContext">
  <div v-if="visible && state" class="round-strip" data-test="round-strip" :data-state="state.state">
    <div class="round-strip-main">
      <CircleDotDashed :size="15" class="round-strip-icon" />
      <strong>{{ t('conversation.composer.discuss') }}</strong>
      <span v-if="progress" class="round-strip-progress" data-test="round-progress">{{ progress }}</span>
      <span class="round-strip-state" :data-test="`round-state-${state.state}`">{{ stateLabel }}</span>
    </div>
    <ul v-if="memberStates.length" class="round-strip-members">
      <li
        v-for="(member, index) in memberStates"
        :key="member.participantId ?? member.profileId ?? member.name ?? index"
        class="round-strip-member"
        :data-state="member.state"
      >{{ resolvedMemberLabel(member) }}</li>
    </ul>
  </div>
  </PluginSlot>
</template>

<style scoped>
.round-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem 0.75rem; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--accent) 5%, var(--surface)); padding: 0.4375rem 1rem; font-size: 0.75rem; }
.round-strip-main { display: flex; align-items: center; gap: 0.375rem; }
.round-strip-icon { color: var(--accent); }
.round-strip-progress { border-radius: 999px; background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--accent); padding: 0.0625rem 0.375rem; font-variant-numeric: tabular-nums; }
.round-strip-state { color: var(--fg-muted); text-transform: capitalize; }
.round-strip-members { display: flex; flex-wrap: wrap; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.round-strip-member { border-radius: 999px; background: color-mix(in srgb, var(--fg) 7%, transparent); padding: 0.0625rem 0.4375rem; color: var(--fg-muted); font-size: 0.6875rem; }
.round-strip-member[data-state="running"] { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.round-strip-member[data-state="completed"] { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #276749); }
@media (max-width: 600px) { .round-strip { padding-inline: 0.75rem; } }
</style>
