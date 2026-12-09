<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CircleCheck, CircleDotDashed, CircleX, Sparkles, TriangleAlert } from "lucide-vue-next";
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
const now = ref(Date.now());
const elapsedStart = ref<number | null>(null);
let epoch = 0;
let disposed = false;
let accountEpoch = 0;
let clock: ReturnType<typeof setInterval> | null = null;
let clockKey = "";
let clockScope = "";
let clockTurn = "";
let clockHadActive = false;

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
    if (current === epoch && !disposed && accountEpoch === props.store.accountEpoch()) {
      state.value = deriveFromEvents() ?? deriveFromQueue();
    }
  }
}

onMounted(() => void refresh());
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
  if (clock) clearInterval(clock);
  clock = null;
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
  return status === "running" ? (props.locale?.startsWith("zh") ? "思考 / 发言中" : "Thinking / speaking")
    : status === "completed" ? t("group.round.completed")
      : status === "cancelled" ? t("group.round.cancelled")
        : status === "failed" ? t("group.round.failed")
          : t("group.round.idle");
});
const statusIcon = computed(() => state.value?.state === "running" ? Sparkles
  : state.value?.state === "completed" ? CircleCheck
    : state.value?.state === "cancelled" ? CircleX
      : state.value?.state === "failed" ? TriangleAlert : CircleDotDashed);
function startedAt(): number | null {
  const turnId = state.value?.turnId ?? active.value?.turnId;
  const currentActive = active.value;
  const activeAt = currentActive && (!turnId || currentActive.turnId === turnId) && currentActive.startedAt
    ? Date.parse(currentActive.startedAt) : NaN;
  if (Number.isFinite(activeAt)) return activeAt;
  const event = [...(props.events ?? [])].reverse().find((candidate) => {
    const parsed = roundEvent(candidate);
    return parsed?.action === "round.started" && (!turnId || candidate.turnId === turnId);
  });
  const eventAt = event ? Date.parse(event.createdAt) : NaN;
  return Number.isFinite(eventAt) ? eventAt : null;
}
watch(() => [state.value?.state, state.value?.turnId, active.value?.turnId, active.value?.startedAt, props.scope.instanceId, props.scope.threadId, props.events?.length], () => {
  const scopeId = `${props.scope.instanceId}:${props.scope.threadId}`;
  const turnId = state.value?.turnId ?? active.value?.turnId ?? "";
  if (scopeId !== clockScope || (turnId && clockTurn && turnId !== clockTurn)) clockHadActive = false;
  clockScope = scopeId;
  if (turnId) clockTurn = turnId;
  if (active.value) clockHadActive = true;
  if (state.value?.state !== "running" || (clockHadActive && !active.value)) {
    if (clock) clearInterval(clock);
    clock = null;
    clockKey = "";
    now.value = Date.now();
    if (state.value?.state !== "running") clockHadActive = false;
    return;
  }
  const key = `${props.scope.instanceId}:${props.scope.threadId}:${state.value.turnId ?? active.value?.turnId ?? ""}`;
  if (key !== clockKey) {
    clockKey = key;
    elapsedStart.value = startedAt() ?? Date.now();
  } else {
    const knownStart = startedAt();
    if (knownStart !== null) elapsedStart.value = knownStart;
  }
  now.value = Date.now();
  if (!clock) clock = setInterval(() => { now.value = Date.now(); }, 1_000);
}, { immediate: true });
const elapsed = computed(() => {
  if (elapsedStart.value === null || !visible.value) return "";
  const seconds = Math.max(0, Math.floor((now.value - elapsedStart.value) / 1_000));
  const zh = props.locale?.startsWith("zh") ?? false;
  if (seconds < 60) return zh ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return zh ? `${minutes} 分 ${seconds % 60} 秒` : `${minutes}m ${seconds % 60}s`;
  return zh ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
});
function memberStatus(member: RoundMemberState): string {
  return member.state ?? member.status ?? "queued";
}
function memberStatusLabel(member: RoundMemberState): string {
  const status = memberStatus(member);
  const zh = props.locale?.startsWith("zh") ?? false;
  return status === "running" ? (zh ? "发言中" : "Speaking")
    : status === "completed" ? (zh ? "已完成" : "Done")
      : status === "cancelled" ? (zh ? "已取消" : "Cancelled")
        : status === "failed" ? (zh ? "失败" : "Failed")
          : status === "indeterminate" ? (zh ? "状态未知" : "Unknown")
            : (zh ? "等待中" : "Waiting");
}
const progress = computed(() => {
  const current = state.value;
  if (!current || current.rounds <= 0) return "";
  const round = current.currentRound ? Math.max(1, current.currentRound) : current.state === "completed" ? current.rounds : 1;
  return `${round}/${current.rounds}`;
});
const memberStates = computed(() => {
  const current = state.value;
  const raw = current?.members ?? [];
  if (!raw.length) return [];
  const activeRound = current?.currentRound;
  if (typeof activeRound === "number") {
    const inRound = raw.filter((member) => member.round === activeRound);
    if (inRound.length) return inRound;
  }
  const hasRounds = raw.some((member) => typeof member.round === "number");
  if (!hasRounds) return raw;
  const maxRound = Math.max(...raw.map((member) => member.round ?? 0));
  return raw.filter((member) => (member.round ?? 0) === maxRound);
});
const botTitles = computed(() => new Map(props.store.threadsForKinds(props.scope.instanceId, ["direct"])
  .filter((thread) => typeof thread.profileId === "string")
  .map((thread) => [thread.profileId!, thread.title || thread.profileId!])));
const memberProfiles = computed(() => new Map((props.store.pane(props.scope)?.members ?? [])
  .map((member) => [member.id, member.profileId])));
function resolvedMemberLabel(entry: { name?: string; profileId?: string; participantId?: string; memberId?: string }): string {
  if (entry.name) return entry.name;
  const memberId = entry.participantId ?? entry.memberId;
  const profileId = entry.profileId ?? (memberId ? memberProfiles.value.get(memberId) : undefined);
  return (profileId ? botTitles.value.get(profileId) : undefined) ?? profileId ?? memberId ?? t("group.manage.member");
}
const slotKey = computed(() => JSON.stringify({
  state: state.value?.state,
  roundtable: state.value?.roundtable,
  rounds: state.value?.rounds,
  currentRound: state.value?.currentRound,
  turnId: state.value?.turnId,
  members: memberStates.value.map((member) => ({
    participantId: member.participantId,
    memberId: member.memberId,
    profileId: member.profileId,
    name: member.name,
    round: member.round,
    state: member.state,
    status: member.status,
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
      <component :is="statusIcon" :size="15" class="round-strip-icon" :class="{ 'is-running': state.state === 'running' }" aria-hidden="true" />
      <strong>{{ t('conversation.composer.discuss') }}</strong>
      <span v-if="progress" class="round-strip-progress" data-test="round-progress">{{ progress }}</span>
      <span class="round-strip-state" :data-test="`round-state-${state.state}`" role="status" aria-live="polite">{{ stateLabel }}</span>
      <span v-if="elapsed" class="round-strip-elapsed" data-test="round-elapsed" aria-live="off">{{ elapsed }}</span>
    </div>
    <ul v-if="memberStates.length" class="round-strip-members">
      <li
        v-for="(member, index) in memberStates"
        :key="`${member.round ?? 0}:${member.memberId ?? member.participantId ?? member.profileId ?? member.name ?? index}`"
        class="round-strip-member"
        :data-state="memberStatus(member)"
      ><Sparkles v-if="memberStatus(member) === 'running'" :size="11" class="round-strip-member-icon" aria-hidden="true" /><span class="round-strip-member-name">{{ resolvedMemberLabel(member) }}</span><small>{{ memberStatusLabel(member) }}</small></li>
    </ul>
  </div>
  </PluginSlot>
</template>

<style scoped>
.round-strip { display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 0.5rem 0.75rem; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--accent) 5%, var(--surface)); padding: 0.4375rem 1rem; font-size: 0.75rem; }
.round-strip-main { display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 0.375rem; }
.round-strip-icon { color: var(--accent); }
.round-strip-icon.is-running { animation: round-breathe 1.8s ease-in-out infinite; }
.round-strip-progress { border-radius: 999px; background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--accent); padding: 0.0625rem 0.375rem; font-variant-numeric: tabular-nums; }
.round-strip-state { color: var(--fg-muted); text-transform: capitalize; }
.round-strip-elapsed { color: var(--fg-subtle); font-variant-numeric: tabular-nums; }
.round-strip-members { display: flex; min-width: 0; max-width: 100%; flex-wrap: wrap; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.round-strip-member { display: inline-flex; min-width: 0; max-width: min(100%, 11rem); align-items: center; gap: 0.25rem; border-radius: 999px; background: color-mix(in srgb, var(--fg) 7%, transparent); padding: 0.125rem 0.4375rem; color: var(--fg-muted); font-size: 0.6875rem; }
.round-strip-member-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.round-strip-member small { flex: none; font-size: inherit; opacity: 0.8; }
.round-strip-member-icon { flex: none; animation: round-breathe 1.8s ease-in-out infinite; }
.round-strip-member[data-state="running"] { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.round-strip-member[data-state="completed"] { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #276749); }
.round-strip-member[data-state="cancelled"] { opacity: 0.65; }
.round-strip-member[data-state="failed"],
.round-strip-member[data-state="indeterminate"] { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
@keyframes round-breathe { 50% { opacity: 0.45; } }
@media (max-width: 600px) { .round-strip { padding-inline: 0.75rem; } }
@media (prefers-reduced-motion: reduce) { .round-strip-icon.is-running, .round-strip-member-icon { animation: none; } }
</style>
