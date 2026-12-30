<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CircleStop, Plus, Power, Search, Trash2, X } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { avatarForThread } from "../lib/bot-avatar-state";
import { confirm } from "../lib/use-confirm";
import {
  groupDescription,
  groupRoundState,
  threadProfileId,
  stopAllGroupMembers,
  stopGroupMember,
  type RoundState,
} from "../lib/bot-group-api";
import BotAvatar from "./BotAvatar.vue";
import GroupMemberDialog from "./GroupMemberDialog.vue";
import PluginSlot from "../thread/PluginSlot.vue";
import { groupSettingsText } from "./group-settings/labels";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  locale?: string;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const locale = computed(() => props.locale);
const showAdd = ref(false);
const query = ref("");
const busyMember = ref<string | null>(null);
const error = ref("");
const notice = ref("");
const round = ref<RoundState | null>(null);
let epoch = 0;
let disposed = false;
let accountEpoch = 0;

const pane = computed(() => props.store.pane(props.scope));
const members = computed(() => pane.value?.members ?? []);
const bots = computed(() => props.store.threadsForKinds(props.scope.instanceId, ["direct"]));
const description = computed(() => groupDescription(props.thread, props.events ?? []));
const active = computed(() => props.store.activeTurn(props.scope));

interface MemberRow {
  id: string;
  profileId: string;
  role: string;
  enabled: boolean;
  name: string;
  avatar?: ReturnType<typeof avatarForThread>;
  driver?: string | null;
  running: boolean;
}

const runningQueueIds = computed(() => new Set((pane.value?.queue ?? [])
  .filter((item) => item.state === "running" && item.memberId)
  .map((item) => item.memberId!)));

const roundRunningIds = computed(() => new Set((round.value?.members ?? [])
  .filter((entry) => entry.state === "running")
  .flatMap((entry) => [entry.participantId, entry.profileId].filter((value): value is string => Boolean(value)))));

const roundNames = computed(() => {
  const names = new Map<string, string>();
  for (const entry of round.value?.members ?? []) {
    if (!entry.name) continue;
    for (const key of [entry.participantId, entry.memberId, entry.profileId]) if (key) names.set(key, entry.name);
  }
  return names;
});

const rows = computed<MemberRow[]>(() => members.value.map((member) => {
  const bot = bots.value.find((thread) => threadProfileId(thread) === member.profileId);
  return {
    id: member.id,
    profileId: member.profileId,
    role: member.role,
    enabled: member.enabled !== false,
    name: bot?.title || roundNames.value.get(member.id) || roundNames.value.get(member.profileId) || member.profileId,
    avatar: bot ? avatarForThread(bot, props.events ?? []) : undefined,
    driver: bot?.executionDriver ?? null,
    running: member.enabled !== false
      && (runningQueueIds.value.has(member.id) || roundRunningIds.value.has(member.id) || roundRunningIds.value.has(member.profileId)),
  };
}));
const disabledCount = computed(() => rows.value.filter((row) => !row.enabled).length);
const runningCount = computed(() => rows.value.filter((row) => row.running).length);
const normalizedQuery = computed(() => query.value.trim().toLowerCase());

function roleText(role: string): string {
  if (role === "lead") return groupSettingsText(props.locale, "roleLead");
  if (role === "observer") return groupSettingsText(props.locale, "roleObserver");
  return groupSettingsText(props.locale, "roleMember");
}

const filteredRows = computed(() => {
  const term = normalizedQuery.value;
  if (!term) return rows.value;
  return rows.value.filter((row) => [row.name, row.role, roleText(row.role), row.driver ?? "", row.profileId]
    .join(" ")
    .toLowerCase()
    .includes(term));
});
const interruptible = computed(() => Boolean(active.value) || round.value?.state === "running");
const existingProfileIds = computed(() => rows.value.map((row) => row.profileId));
const slotKey = computed(() => JSON.stringify({
  members: rows.value.map((row) => ({
    id: row.id,
    profileId: row.profileId,
    role: row.role,
    enabled: row.enabled,
    running: row.running,
  })),
  round: round.value ? {
    state: round.value.state,
    rounds: round.value.rounds,
    currentRound: round.value.currentRound,
    turnId: round.value.turnId,
    members: round.value.members.map((member) => ({
      participantId: member.participantId,
      profileId: member.profileId,
      name: member.name,
      round: member.round,
      state: member.state,
    })),
  } : null,
}));
const overrideContext = computed(() => ({
  scope: props.scope,
  store: props.store,
  thread: props.thread,
  rows: rows.value,
  members: members.value,
  round: round.value,
  description: description.value,
  busyMember: busyMember.value,
  error: error.value,
  notice: notice.value,
  interruptible: interruptible.value,
  actions: {
    close: () => emit("close"),
    refresh: async () => { await props.store.loadMembers(props.scope); listRefresh(); },
    add: () => { showAdd.value = true; },
    setEnabled,
    setRole,
    remove,
    stop,
    stopAll,
  },
}));
const overrideContextKey = computed(() => [
  slotKey.value,
  description.value,
  showAdd.value,
  busyMember.value,
  error.value,
  notice.value,
].join("|"));

function isRoundEvent(event: ThreadEvent): boolean {
  if (String(event.kind).startsWith("round.")) return true;
  if (event.kind !== "trace") return false;
  const payload = typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
  const stream = typeof payload.stream === "object" && payload.stream !== null && !Array.isArray(payload.stream)
    ? payload.stream as Record<string, unknown>
    : payload;
  const action = [stream.action, stream.type, stream.event].find((value): value is string => typeof value === "string") ?? "";
  return /^round\./.test(action)
    || (typeof stream.round === "number"
      && (typeof stream.memberId === "string" || Array.isArray(stream.statuses) || typeof stream.status === "string"));
}

function deriveRoundFromQueue(): RoundState | null {
  if (!active.value) return null;
  return {
    roundtable: false,
    rounds: 1,
    state: "running",
    turnId: active.value.turnId,
    members: [...runningQueueIds.value].map((participantId) => ({ participantId, state: "running" })),
  };
}

async function refreshRound(): Promise<void> {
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
      round.value = response.data;
    } else if (response.unavailable) {
      round.value = deriveRoundFromQueue();
    }
  } catch {
    if (current === epoch) round.value = deriveRoundFromQueue();
  }
}

onMounted(() => {
  if (!members.value.length) void props.store.loadMembers(props.scope).catch(() => []);
  if (!bots.value.length) void props.store.loadThreads({ instanceId: props.scope.instanceId, kind: "direct", limit: 100 }).catch(() => []);
  void refreshRound();
});
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  round.value = null;
  void props.store.loadMembers(props.scope).catch(() => []);
  void refreshRound();
});
watch(() => active.value?.turnId, () => void refreshRound());
watch(() => pane.value?.events.length, () => {
  const events = pane.value?.events ?? [];
  const latest = events[events.length - 1];
  if (latest && isRoundEvent(latest)) void refreshRound();
});
watch(() => pane.value?.queue.length, () => void refreshRound());

async function onMemberAdded(): Promise<void> {
  try {
    await props.store.loadMembers(props.scope);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
  listRefresh();
}

function listRefresh(): void {
  // Recompute round membership after a join/leave without needing a new turn.
  void refreshRound();
}

async function setEnabled(row: MemberRow, enabled: boolean): Promise<void> {
  if (busyMember.value) return;
  busyMember.value = row.id;
  error.value = "";
  try {
    await props.store.mutateParticipant(props.scope, { action: "update", participantId: row.id, enabled });
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyMember.value = null;
  }
}

async function setRole(row: MemberRow, role: "lead" | "member" | "observer"): Promise<void> {
  if (busyMember.value || !role) return;
  busyMember.value = row.id;
  error.value = "";
  try {
    if (role === "lead") {
      // One Lead per Group: demote the previous one before promoting this row.
      for (const member of rows.value) {
        if (member.id !== row.id && member.role === "lead") {
          await props.store.mutateParticipant(props.scope, { action: "update", participantId: member.id, role: "member" });
        }
      }
    }
    await props.store.mutateParticipant(props.scope, { action: "update", participantId: row.id, role });
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyMember.value = null;
  }
}

async function remove(row: MemberRow): Promise<void> {
  if (busyMember.value) return;
  const ok = await confirm({
    title: t("group.panel.removeTitle"),
    message: t("group.panel.removeMessage"),
    confirmLabel: t("common.remove"),
    tone: "danger",
  });
  if (!ok) return;
  busyMember.value = row.id;
  error.value = "";
  try {
    await props.store.removeParticipant(props.scope, row.id);
    await props.store.loadMembers(props.scope);
    listRefresh();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyMember.value = null;
  }
}

async function stop(row: MemberRow): Promise<void> {
  if (busyMember.value) return;
  busyMember.value = row.id;
  error.value = "";
  notice.value = "";
  try {
    const response = await stopGroupMember(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      participantId: row.id,
    });
    if (!response.ok && !response.unavailable) throw new Error(response.message);
    if (!response.ok) {
      if (!active.value) {
        notice.value = t("group.manage.stopFallbackUnavailable");
        return;
      }
      const stopAllRun = await confirm({
        title: t("bot.prompt.stop"),
        message: t("group.manage.stopOneFallback"),
        confirmLabel: t("bot.prompt.stop"),
        tone: "danger",
      });
      if (!stopAllRun) return;
      await props.store.cancel(props.scope, { runId: active.value.turnId });
      notice.value = t("group.manage.stoppedAll");
    }
    await refreshRound();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyMember.value = null;
  }
}

async function stopAll(): Promise<void> {
  if (!interruptible.value || busyMember.value) return;
  busyMember.value = active.value?.turnId ?? "all";
  error.value = "";
  notice.value = "";
  try {
    const response = await stopAllGroupMembers(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
    });
    if (!response.ok && !response.unavailable) throw new Error(response.message);
    if (!response.ok) {
      if (!active.value) {
        notice.value = t("group.manage.stopFallbackUnavailable");
        return;
      }
      await props.store.cancel(props.scope, { runId: active.value.turnId });
      notice.value = t("group.manage.stoppedAll");
    }
    await refreshRound();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyMember.value = null;
  }
}
</script>

<template>
  <PluginSlot name="group.members" replace :context-key="overrideContextKey" :context="overrideContext">
  <aside class="group-member-panel" data-test="thread-members-panel">
    <header class="group-member-panel-header">
      <div>
        <p class="group-member-panel-eyebrow">{{ t('group.nav.title') }}</p>
        <h2>{{ t('group.panel.title') }}</h2>
        <p v-if="description" class="group-member-description" data-test="group-description">{{ description }}</p>
      </div>
      <button type="button" class="group-member-panel-icon" data-test="group-member-close" :aria-label="t('common.close')" @click="emit('close')"><X :size="16" /></button>
    </header>

    <div class="group-member-panel-tools">
      <div class="group-member-summary" data-test="group-member-stats">
        <span class="group-member-count" data-test="group-member-count">{{ groupSettingsText(locale, 'membersSummary').replace('{total}', String(rows.length)) }}</span>
        <span v-if="rows.length" class="group-member-stat is-running" data-test="group-member-running">{{ groupSettingsText(locale, 'runningSummary').replace('{count}', String(runningCount)) }}</span>
        <span v-if="rows.length" class="group-member-stat" data-test="group-member-disabled-count">{{ groupSettingsText(locale, 'disabledSummary').replace('{count}', String(disabledCount)) }}</span>
      </div>
      <button v-if="interruptible" type="button" class="group-member-stop-all" data-test="group-member-stop-all" :disabled="Boolean(busyMember)" @click="stopAll">
        <CircleStop :size="13" />{{ t('bot.prompt.stop') }}
      </button>
      <button type="button" class="group-member-add" data-test="group-member-add-open" @click="showAdd = true"><Plus :size="13" />{{ t('common.add') }}</button>
    </div>

    <label class="group-member-search">
      <Search :size="14" aria-hidden="true" />
      <input
        v-model="query"
        type="search"
        data-test="group-member-search"
        :placeholder="groupSettingsText(locale, 'searchMembersPlaceholder')"
        :aria-label="groupSettingsText(locale, 'searchMembers')"
      />
      <button v-if="query" type="button" class="group-member-search-clear" data-test="group-member-search-clear" :aria-label="groupSettingsText(locale, 'clearSearch')" @click="query = ''">
        <X :size="13" />
      </button>
    </label>

    <p v-if="!rows.length" class="group-member-panel-empty" data-test="group-member-empty">{{ groupSettingsText(locale, 'membersEmpty') }}</p>
    <p v-else-if="!filteredRows.length" class="group-member-no-results" data-test="group-member-no-results">{{ groupSettingsText(locale, 'membersNoMatch').replace('{query}', query.trim()) }}</p>
    <ul v-else class="group-member-rows">
      <li v-for="row in filteredRows" :key="row.id" class="group-member-row" :class="{ disabled: !row.enabled, running: row.running }" :data-test="`group-member-${row.id}`">
        <div class="group-member-presence">
          <BotAvatar :avatar="row.avatar" :driver="row.driver" :name="row.name" :size="38" :state="row.running ? 'working' : 'idle'" />
          <span v-if="row.running || !row.enabled" class="group-member-presence-dot" :class="{ 'is-running': row.running, 'is-off': !row.enabled }" :title="row.running ? groupSettingsText(locale, 'running') : row.enabled ? groupSettingsText(locale, 'ready') : groupSettingsText(locale, 'disabled')" />
        </div>
        <div class="group-member-identity">
          <div class="group-member-name-line">
            <strong>{{ row.name }}</strong>
          </div>
          <div class="group-member-meta">
            <select :value="row.role" class="group-member-role" :aria-label="`${groupSettingsText(locale, 'roleMember')} · ${row.name}`" :disabled="Boolean(busyMember)" :data-test="`group-member-role-${row.id}`" @change="setRole(row, ($event.target as HTMLSelectElement).value as 'lead' | 'member' | 'observer')">
              <option value="lead">{{ t('group.panel.lead') }}</option>
              <option value="member">{{ t('group.manage.member') }}</option>
              <option value="observer">{{ t('group.manage.observer') }}</option>
            </select>
            <span v-if="row.driver" class="group-member-driver">{{ row.driver }}</span>
            <span class="group-member-state" :class="{ 'is-running': row.running, 'is-off': !row.enabled }">{{ row.running ? groupSettingsText(locale, 'running') : row.enabled ? groupSettingsText(locale, 'ready') : groupSettingsText(locale, 'disabled') }}</span>
          </div>
        </div>
        <div class="group-member-row-actions">
          <button v-if="row.running" type="button" class="group-member-row-icon" :aria-label="`${t('bot.prompt.stop')} ${row.name}`" :title="t('bot.prompt.stop')" :data-test="`group-member-stop-${row.id}`" :disabled="Boolean(busyMember)" @click="stop(row)"><CircleStop :size="15" /></button>
          <button type="button" class="group-member-row-icon" :aria-label="row.enabled ? t('bot.actions.disable') : t('bot.actions.enable')" :title="row.enabled ? t('bot.actions.disable') : t('bot.actions.enable')" :data-test="`group-member-enable-${row.id}`" :disabled="Boolean(busyMember)" @click="setEnabled(row, !row.enabled)"><Power :size="15" /></button>
          <button type="button" class="group-member-row-icon danger" :aria-label="t('common.remove')" :title="t('common.remove')" :data-test="`group-member-remove-${row.id}`" :disabled="Boolean(busyMember)" @click="remove(row)"><Trash2 :size="15" /></button>
        </div>
      </li>
    </ul>

    <p v-if="error" class="group-member-error" role="alert" data-test="group-member-panel-error">{{ error }}</p>
    <p v-if="notice" class="group-member-notice" data-test="group-member-panel-notice">{{ notice }}</p>

    <GroupMemberDialog
      v-if="showAdd"
      :scope="scope"
      :store="store"
      :thread="thread"
      :existing-profile-ids="existingProfileIds"
      :locale="locale"
      @close="showAdd = false"
      @added="onMemberAdded"
    />
  </aside>
  </PluginSlot>
</template>

<style scoped>
.group-member-panel { display: flex; flex-direction: column; gap: 0.875rem; max-height: min(62vh, 34rem); overflow: auto; border-bottom: 1px solid var(--border); background: var(--surface); padding: 0.875rem 1rem 1rem; }
.group-member-panel-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.group-member-panel-eyebrow { margin: 0; color: var(--accent); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.group-member-panel-header h2 { margin: 0.125rem 0 0; font-size: 1rem; }
.group-member-description { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; overflow-wrap: anywhere; }
.group-member-panel-icon { display: grid; place-items: center; flex: none; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.group-member-panel-icon:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-panel-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem; }
.group-member-summary { display: flex; align-items: center; flex-wrap: wrap; flex: 1 1 10rem; gap: 0.375rem; min-width: 0; }
.group-member-count { color: var(--fg); font-size: 0.75rem; font-weight: 600; }
.group-member-stat { border-radius: 999px; background: color-mix(in srgb, var(--fg) 6%, transparent); padding: 0.125rem 0.4375rem; color: var(--fg-muted); font-size: 0.6875rem; }
.group-member-stat.is-running { background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--accent); }
.group-member-add, .group-member-stop-all { display: inline-flex; align-items: center; justify-content: center; gap: 0.3125rem; min-height: 2rem; border: 1px solid var(--border); border-radius: 0.5625rem; background: var(--bg); color: var(--fg); padding: 0 0.625rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.group-member-add:hover { background: var(--fill-hover); border-color: var(--border-hover); }
.group-member-stop-all { color: var(--danger); }
.group-member-add:disabled, .group-member-stop-all:disabled { opacity: 0.55; cursor: default; }
.group-member-search { display: flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; border: 1px solid var(--hairline-strong); border-radius: 0.625rem; background: var(--bg); padding: 0 0.5rem 0 0.6875rem; color: var(--fg-subtle); transition: border-color 120ms ease, box-shadow 120ms ease; }
.group-member-search:focus-within { border-color: var(--border-focus); outline: none; box-shadow: none; }
.group-member-search input { flex: 1; min-width: 0; height: 2.375rem; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.8125rem; outline: none; }
.group-member-search input::placeholder { color: var(--fg-subtle); }
.group-member-search input::-webkit-search-cancel-button { display: none; }
.group-member-search-clear { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-subtle); cursor: pointer; }
.group-member-search-clear:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-panel-empty, .group-member-no-results { margin: 0; border: 1px solid var(--hairline-strong); border-radius: 0.75rem; padding: 1rem; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; text-align: center; overflow-wrap: anywhere; }
.group-member-rows { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.group-member-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 0.625rem; min-width: 0; border: 1px solid var(--hairline); border-radius: 0.75rem; background: color-mix(in srgb, var(--raised) 72%, var(--surface)); padding: 0.5rem 0.5rem 0.5rem 0.625rem; transition: border-color 120ms ease, background 120ms ease; }
.group-member-row:hover { border-color: var(--hairline-strong); background: var(--raised); }
.group-member-row.disabled { opacity: 0.7; }
.group-member-presence { position: relative; display: grid; flex: none; place-items: center; }
.group-member-presence-dot { position: absolute; right: -0.0625rem; bottom: -0.0625rem; width: 0.625rem; height: 0.625rem; border: 2px solid var(--surface); border-radius: 999px; background: var(--fg-subtle); }
.group-member-presence-dot.is-running { background: var(--accent); }
.group-member-presence-dot.is-off { background: var(--fg-subtle); }
.group-member-identity { display: grid; gap: 0.25rem; min-width: 0; }
.group-member-name-line { display: flex; align-items: center; flex-wrap: wrap; gap: 0.3125rem; min-width: 0; }
.group-member-name-line strong { overflow: hidden; color: var(--fg); font-size: 0.8125rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.group-member-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 0.3125rem; min-width: 0; }
.group-member-role { max-width: 7rem; border: 0; border-radius: 0.3125rem; background: transparent; color: var(--fg-muted); padding: 0.0625rem 0.125rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.group-member-role:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-driver { max-width: 7rem; overflow: hidden; border-radius: 0.3125rem; background: color-mix(in srgb, var(--fg) 6%, transparent); padding: 0.0625rem 0.3125rem; color: var(--fg-muted); font-size: 0.625rem; text-overflow: ellipsis; white-space: nowrap; }
.group-member-state { color: var(--fg-subtle); font-size: 0.625rem; }
.group-member-state.is-running { color: var(--accent); }
.group-member-state.is-off { color: var(--fg-subtle); }
.group-member-row-actions { display: flex; align-items: center; gap: 0.125rem; }
.group-member-row-icon { display: grid; place-items: center; width: 2rem; height: 2rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; transition: background 120ms ease, color 120ms ease; }
.group-member-row-icon:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-row-icon.danger:hover { color: var(--danger); }
.group-member-row-icon:disabled { opacity: 0.45; cursor: default; }
.group-member-row-icon:focus-visible, .group-member-add:focus-visible, .group-member-stop-all:focus-visible, .group-member-search-clear:focus-visible, .group-member-panel-icon:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.group-member-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.group-member-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
@media (max-width: 600px) {
  .group-member-panel { max-height: 58vh; padding: 0.75rem; }
  .group-member-row-icon { width: 2.75rem; height: 2.75rem; }
  .group-member-add, .group-member-stop-all, .group-member-search-clear { min-height: 2.75rem; }
  .group-member-search-clear { width: 2.75rem; height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .group-member-search, .group-member-row, .group-member-row-icon { transition: none; }
}
</style>
