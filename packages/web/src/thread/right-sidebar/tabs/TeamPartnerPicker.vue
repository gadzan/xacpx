<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { LoaderCircle, Monitor, Search, X } from "lucide-vue-next";
import type { Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import { avatarForThread } from "../../../lib/bot-avatar-state";
import { useIsMobile } from "../../../lib/use-dropdown";
import { rpcMessage } from "../../../lib/workspace-files";
import SelectMenu from "../../../components/SelectMenu.vue";
import {
  attachTeamMember,
  deriveMemberState,
  memberScopeKey,
  type TeamMember,
  type TeamMemberState,
} from "../../team-client";
import {
  isTeamMultiMachine,
  machineDisplayName,
  teamMachineChoices,
  teamRemoteReasonText,
} from "../../team-remote";
import { teamRoleErrorText } from "../../team-role-templates";
import BotAvatar from "../../../components/BotAvatar.vue";
import TeamMemberStatusIcon from "../TeamMemberStatusIcon.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  /** The Lead conversation the member joins. */
  scope: ThreadScope | null;
  locale?: string;
  /** Current team rows, used to mark members and activate them without re-attaching. */
  members?: TeamMember[];
  excludeThreadId?: string;
  autoLoad?: boolean;
  /** False when the host sheet or mobile bar already owns the title and close/back control. */
  showHeader?: boolean;
}>(), {
  locale: "en",
  members: () => [],
  excludeThreadId: "",
  autoLoad: true,
  showHeader: true,
});

const emit = defineEmits<{
  close: [];
  activate: [payload: { member: TeamMember; thread: Thread }];
  attached: [payload: { member: TeamMember; thread: Thread; alreadyMember: boolean }];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });

const isMobile = useIsMobile();
const baseId = `team-partner-picker-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
const searchRef = ref<HTMLInputElement | null>(null);
interface Candidate {
  instanceId: string;
  thread: Thread;
  key: string;
}
const candidates = ref<Candidate[]>([]);
const loading = ref(false);
const error = ref("");
const loadError = ref("");
const query = ref("");
const activeIndex = ref(0);
const busyKey = ref<string | null>(null);
const machineFilter = ref("all");
let loadEpoch = 0;
let chooseEpoch = 0;
let disposed = false;

const leadInstanceId = computed(() => props.scope?.instanceId ?? "");
const multiMachineEnabled = computed(() => isTeamMultiMachine(props.store, leadInstanceId.value));
const machineChoices = computed(() => teamMachineChoices(props.store, leadInstanceId.value, localeCode.value));
const eligibleMachines = computed(() => machineChoices.value.filter((choice) => !choice.disabled));
const machineOptions = computed(() => [{
  options: [
    { value: "all", label: tr("picker.allMachines"), testId: "team-partner-machine-option-all" },
    ...machineChoices.value.map((choice) => {
      const reason = !choice.disabled ? "" : teamRemoteReasonText(choice.reason, localeCode.value);
      return {
        value: choice.instanceId,
        label: machineDisplayName(choice, choice.instanceId, localeCode.value),
        ...(reason ? { sub: reason, hint: reason } : {}),
        disabled: choice.disabled,
        testId: `team-partner-machine-option-${choice.instanceId}`,
      };
    }),
  ],
}]);
const excludedKey = computed(() => `${leadInstanceId.value}:${props.excludeThreadId || props.scope?.threadId || ""}`);
const memberByKey = computed(() => {
  const map = new Map<string, TeamMember>();
  for (const member of props.members) {
    if (member.instanceId === leadInstanceId.value) map.set(memberScopeKey(member), member);
  }
  return map;
});

function machineLabel(instanceId: string): string {
  const choice = machineChoices.value.find((entry) => entry.instanceId === instanceId);
  return machineDisplayName(choice, instanceId, localeCode.value);
}

function titleOf(thread: Thread): string {
  return thread.title?.trim() || thread.id;
}

function typeKey(thread: Thread): string {
  return thread.kind === "direct" ? "bot" : "session";
}

function statusOf(row: { thread: Thread; instanceId: string }): TeamMemberState {
  const scope = { instanceId: row.instanceId, threadId: row.thread.id };
  return deriveMemberState(props.store, scope, [], row.thread.id, row.instanceId);
}

function avatarOf(row: { thread: Thread; instanceId: string }) {
  const pane = props.store.pane({ instanceId: row.instanceId, threadId: row.thread.id });
  return avatarForThread(row.thread, pane?.events ?? []);
}

function driverOf(row: { thread: Thread; instanceId: string }): string {
  const pane = props.store.pane({ instanceId: row.instanceId, threadId: row.thread.id });
  return row.thread.switchTarget?.agent
    ?? row.thread.executionDriver
    ?? props.store.driverForThread(row.thread, row.instanceId)
    ?? (pane ? "" : "");
}

const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return candidates.value.filter((candidate) => (
    candidate.key !== excludedKey.value
    && candidate.thread.status !== "archived"
    && (!term
      || titleOf(candidate.thread).toLowerCase().includes(term)
      || candidate.thread.id.toLowerCase().includes(term))
  ));
});

const partnerRows = computed(() => filtered.value.filter((candidate) => candidate.thread.kind === "direct"));
const sessionRows = computed(() => filtered.value.filter((candidate) => candidate.thread.kind === "session"));

interface PickerRow {
  candidate: Candidate;
  thread: Thread;
  instanceId: string;
  key: string;
  index: number;
}

function toRows(list: Candidate[], offset: number): PickerRow[] {
  return list.map((candidate, index) => ({
    candidate,
    thread: candidate.thread,
    instanceId: candidate.instanceId,
    key: candidate.key,
    index: offset + index,
  }));
}

const partnerOptions = computed<PickerRow[]>(() => toRows(partnerRows.value, 0));
const sessionOptions = computed<PickerRow[]>(() => toRows(sessionRows.value, partnerRows.value.length));
const rows = computed<PickerRow[]>(() => [...partnerOptions.value, ...sessionOptions.value]);

function optionId(key: string): string {
  return `${baseId}-option-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

function focusOption(index: number): void {
  const row = rows.value[index];
  if (!row) return;
  activeIndex.value = index;
  void nextTick(() => {
    const element = document.getElementById(optionId(row.key));
    element?.focus();
    element?.scrollIntoView?.({ block: "nearest" });
  });
}

function targetMachineIds(): string[] {
  const lead = leadInstanceId.value;
  if (!lead) return [];
  if (!multiMachineEnabled.value) return [lead];
  const eligible = eligibleMachines.value.map((choice) => choice.instanceId);
  if (machineFilter.value === "all") {
    return [...new Set([lead, ...eligible])];
  }
  if (eligible.includes(machineFilter.value)) return [machineFilter.value];
  return [lead];
}

async function loadCandidates(): Promise<void> {
  if (!props.autoLoad) return;
  const instanceId = leadInstanceId.value;
  if (!instanceId) return;
  const epoch = ++loadEpoch;
  loading.value = true;
  error.value = "";
  loadError.value = "";
  try {
    const targets = targetMachineIds();
    const kinds: ThreadKind[] = ["session", "direct"];
    let failed = false;
    const pagesByTarget = await Promise.all(targets.map(async (target) => {
      try {
        const pages = await Promise.all(kinds.map((kind) => (
          props.store.loadThreads({ instanceId: target, kind })
        )));
        return { target, pages };
      } catch {
        failed = true;
        return { target, pages: [] };
      }
    }));
    if (disposed || epoch !== loadEpoch) return;
    const seen = new Set<string>();
    const next: Candidate[] = [];
    for (const { target, pages } of pagesByTarget) {
      for (const page of pages) {
        for (const thread of page?.items ?? []) {
          const key = `${target}:${thread.id}`;
          if (seen.has(key) || key === excludedKey.value) continue;
          seen.add(key);
          next.push({ instanceId: target, thread, key });
        }
      }
    }
    candidates.value = next;
    activeIndex.value = 0;
    if (failed) loadError.value = tr("picker.loadFailed");
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    error.value = rpcMessage(cause);
  } finally {
    if (!disposed && epoch === loadEpoch) loading.value = false;
  }
}

async function choose(row: PickerRow): Promise<void> {
  const existing = memberByKey.value.get(row.key);
  if (existing) {
    emit("activate", { member: existing, thread: row.thread });
    return;
  }
  const scope = props.scope;
  if (!scope || busyKey.value) return;
  const scopeSnapshot = { instanceId: scope.instanceId, threadId: scope.threadId };
  const requestEpoch = ++chooseEpoch;
  const scopeUnchanged = (): boolean => (
    props.scope?.instanceId === scopeSnapshot.instanceId
    && props.scope?.threadId === scopeSnapshot.threadId
  );
  busyKey.value = row.key;
  error.value = "";
  try {
    const remoteTarget = row.instanceId !== scopeSnapshot.instanceId;
    const result = await attachTeamMember(props.store, {
      instanceId: scopeSnapshot.instanceId,
      leadThreadId: scopeSnapshot.threadId,
      memberThreadId: row.thread.id,
      ...(remoteTarget ? { memberInstanceId: row.instanceId } : {}),
      label: titleOf(row.thread),
    });
    if (disposed || requestEpoch !== chooseEpoch || !scopeUnchanged()) return;
    if (result.alreadyMember) emit("activate", { member: result.member, thread: row.thread });
    else emit("attached", { member: result.member, thread: row.thread, alreadyMember: false });
  } catch (cause) {
    if (disposed || requestEpoch !== chooseEpoch || !scopeUnchanged()) return;
    const message = teamRoleErrorText(cause, localeCode.value, rpcMessage(cause));
    error.value = tr("picker.attachFailed") + (message ? ` ${message}` : "");
  } finally {
    if (requestEpoch === chooseEpoch) busyKey.value = null;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("close");
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
    if (!rows.value.length) return;
    event.preventDefault();
    let nextIndex = activeIndex.value;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = rows.value.length - 1;
    else if (event.key === "ArrowDown") nextIndex = (activeIndex.value + 1) % rows.value.length;
    else nextIndex = (activeIndex.value - 1 + rows.value.length) % rows.value.length;
    focusOption(nextIndex);
    return;
  }
  if (event.key === "Enter") {
    const target = event.target as HTMLElement | null;
    const option = target?.closest<HTMLElement>('[role="option"]');
    if (target !== searchRef.value && !option) return;
    const optionIdValue = option?.id ?? "";
    const row = optionIdValue
      ? rows.value.find((candidate) => optionId(candidate.key) === optionIdValue)
      : rows.value[activeIndex.value];
    if (!row) return;
    event.preventDefault();
    void choose(row);
  }
}

watch(
  [
    () => props.scope?.instanceId,
    () => multiMachineEnabled.value,
    () => machineFilter.value,
    () => eligibleMachines.value.map((choice) => choice.instanceId).join("|"),
  ],
  () => {
    if (
      machineFilter.value !== "all"
      && !eligibleMachines.value.some((choice) => choice.instanceId === machineFilter.value)
    ) {
      machineFilter.value = "all";
      return;
    }
    loadEpoch += 1;
    chooseEpoch += 1;
    loading.value = false;
    busyKey.value = null;
    candidates.value = [];
    query.value = "";
    error.value = "";
    loadError.value = "";
    activeIndex.value = 0;
    void loadCandidates();
  },
);

watch(query, () => {
  activeIndex.value = 0;
});
watch(rows, (next) => {
  if (activeIndex.value >= next.length) activeIndex.value = 0;
});

if (props.autoLoad) void loadCandidates();
if (!isMobile.value) {
  void nextTick(() => searchRef.value?.focus({ preventScroll: true }));
}

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  chooseEpoch += 1;
});
</script>

<template>
  <div class="team-partner-picker" data-test="team-partner-picker" :aria-busy="loading ? 'true' : undefined" @keydown="onKeydown">
    <header v-if="showHeader" class="team-partner-head">
      <h2 class="team-partner-title" data-test="team-partner-title">{{ tr("picker.title") }}</h2>
      <button
        type="button"
        class="team-partner-close"
        data-test="team-partner-close"
        :aria-label="tr('picker.close')"
        :title="tr('picker.close')"
        @click="emit('close')"
      >
        <X :size="15" aria-hidden="true" />
      </button>
    </header>

    <label class="team-partner-search">
      <Search :size="14" aria-hidden="true" />
      <input
        ref="searchRef"
        v-model="query"
        type="search"
        data-test="team-partner-search"
        :placeholder="tr('picker.searchPlaceholder')"
        :aria-label="tr('picker.searchPlaceholder')"
        :aria-controls="`${baseId}-list`"
        :aria-activedescendant="rows[activeIndex] ? optionId(rows[activeIndex]!.key) : undefined"
        autocomplete="off"
      >
      <LoaderCircle v-if="loading" :size="14" class="team-partner-spin" aria-hidden="true" />
    </label>

    <div
      v-if="multiMachineEnabled"
      class="team-partner-machine"
      data-test="team-partner-machine-field"
    >
      <Monitor :size="14" aria-hidden="true" />
      <SelectMenu
        :model-value="machineFilter"
        :groups="machineOptions"
        data-test="team-partner-machine"
        :aria-label="tr('picker.machineLabel')"
        :locale="localeCode"
        @update:model-value="machineFilter = $event"
      />
    </div>
    <p v-if="error" class="team-partner-error" role="alert" data-test="team-partner-error">{{ error }}</p>
    <p v-if="loadError" class="team-partner-error" role="alert" data-test="team-partner-load-error">
      <span>{{ loadError }}</span>
      <button type="button" class="team-partner-retry" data-test="team-partner-load-retry" @click="loadCandidates">{{ tr("picker.retry") }}</button>
    </p>
    <p v-if="loading && !candidates.length" class="team-partner-note" role="status" data-test="team-partner-loading">
      {{ tr("picker.loading") }}
    </p>

    <div :id="`${baseId}-list`" class="team-partner-list" role="listbox" :aria-label="tr('picker.title')">
      <section v-if="partnerOptions.length" class="team-partner-group" data-test="team-partner-group-partners">
        <h3>{{ tr("picker.partners") }}</h3>
        <button
          v-for="row in partnerOptions"
          :id="optionId(row.key)"
          :key="row.key"
          type="button"
          role="option"
          class="team-partner-option"
          :class="{ 'is-active': activeIndex === row.index }"
          :aria-selected="activeIndex === row.index"
          :data-test="`team-partner-option-${row.thread.id}`"
          :data-scope-key="row.key"
          :data-active="activeIndex === row.index ? 'true' : undefined"
          @focus="activeIndex = row.index"
          @mouseenter="activeIndex = row.index"
          @click="choose(row)"
        >
          <BotAvatar
            :avatar="avatarOf(row)"
            :driver="driverOf(row)"
            :name="titleOf(row.thread)"
            :size="22"
            static
          />
          <span class="team-partner-copy">
            <strong>{{ titleOf(row.thread) }}</strong>
            <small>
              <template v-if="multiMachineEnabled"><Monitor :size="10" aria-hidden="true" /> {{ machineLabel(row.instanceId) }} · </template>{{ tr(`picker.${typeKey(row.thread)}`) }} · {{ tr(`status.${statusOf(row)}`) }}
            </small>
          </span>
          <span
            v-if="memberByKey.get(row.key)"
            class="team-partner-badge"
            data-test="team-partner-member-badge"
          >{{ tr("picker.alreadyMember") }}</span>
          <TeamMemberStatusIcon
            :state="statusOf(row)"
            data-test="team-partner-option-status"
          />
          <LoaderCircle
            v-if="busyKey === row.key"
            :size="14"
            class="team-partner-spin"
            aria-hidden="true"
          />
        </button>
      </section>

      <section v-if="sessionOptions.length" class="team-partner-group" data-test="team-partner-group-sessions">
        <h3>{{ tr("picker.sessions") }}</h3>
        <button
          v-for="row in sessionOptions"
          :id="optionId(row.key)"
          :key="row.key"
          type="button"
          role="option"
          class="team-partner-option"
          :class="{ 'is-active': activeIndex === row.index }"
          :aria-selected="activeIndex === row.index"
          :data-test="`team-partner-option-${row.thread.id}`"
          :data-scope-key="row.key"
          :data-active="activeIndex === row.index ? 'true' : undefined"
          @focus="activeIndex = row.index"
          @mouseenter="activeIndex = row.index"
          @click="choose(row)"
        >
          <BotAvatar
            :avatar="avatarOf(row)"
            :driver="driverOf(row)"
            :name="titleOf(row.thread)"
            :size="22"
            static
          />
          <span class="team-partner-copy">
            <strong>{{ titleOf(row.thread) }}</strong>
            <small>
              <template v-if="multiMachineEnabled"><Monitor :size="10" aria-hidden="true" /> {{ machineLabel(row.instanceId) }} · </template>{{ tr(`picker.${typeKey(row.thread)}`) }} · {{ tr(`status.${statusOf(row)}`) }}
            </small>
          </span>
          <span
            v-if="memberByKey.get(row.key)"
            class="team-partner-badge"
            data-test="team-partner-member-badge"
          >{{ tr("picker.alreadyMember") }}</span>
          <TeamMemberStatusIcon
            :state="statusOf(row)"
            data-test="team-partner-option-status"
          />
          <LoaderCircle
            v-if="busyKey === row.key"
            :size="14"
            class="team-partner-spin"
            aria-hidden="true"
          />
        </button>
      </section>
    </div>

    <p v-if="!loading && !loadError && !rows.length" class="team-partner-note" data-test="team-partner-empty">
      {{ tr("picker.empty") }}
    </p>
  </div>
</template>

<style scoped>
.team-partner-picker {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  gap: 0.625rem;
  padding: 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--raised);
  color: var(--fg);
}
.team-partner-machine {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
}
.team-partner-machine > svg { flex: none; }
.team-partner-machine > :last-child { min-width: 0; flex: 1; }
.team-partner-retry {
  min-height: 1.75rem;
  margin-left: 0.375rem;
  padding: 0 0.25rem;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.team-partner-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-partner-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.team-partner-title {
  margin: 0;
  flex: 1;
  min-width: 0;
  font-size: 0.875rem;
  font-weight: 650;
}
.team-partner-close {
  display: grid;
  width: 24px;
  height: 24px;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: var(--r-btn);
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.team-partner-close:hover { background: var(--fill-hover); color: var(--fg); }
.team-partner-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-partner-search {
  display: flex;
  min-height: 34px;
  align-items: center;
  gap: 0.375rem;
  padding: 0 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg-muted);
}
.team-partner-search:focus-within { border-color: var(--hairline-strong); outline: 2px solid var(--accent); outline-offset: -1px; }
.team-partner-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  outline: none;
}
.team-partner-search input::-webkit-search-cancel-button { display: none; }
.team-partner-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 0.625rem;
  overflow-y: auto;
}
.team-partner-group { display: grid; min-width: 0; gap: 0.125rem; }
.team-partner-group h3 {
  margin: 0 0 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.team-partner-option {
  display: flex;
  min-width: 0;
  min-height: 56px;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem;
  border: 1px solid transparent;
  border-radius: var(--r-btn);
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}
.team-partner-option:hover,
.team-partner-option.is-active { background: var(--fill-hover); }
.team-partner-option.is-active { border-color: var(--hairline); }
.team-partner-option:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.team-partner-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0.125rem;
}
.team-partner-copy strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  font-weight: 600;
}
.team-partner-copy small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.team-partner-badge {
  flex: none;
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-pill);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.625rem;
  white-space: nowrap;
}
.team-partner-note {
  margin: 0;
  padding: 0.25rem 0.125rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-partner-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-partner-spin { animation: team-partner-spin 900ms linear infinite; color: var(--fg-muted); }
@keyframes team-partner-spin { to { transform: rotate(360deg); } }
@media (pointer: coarse) {
  .team-partner-close { width: 44px; height: 44px; }
  .team-partner-search { min-height: 44px; }
  .team-partner-retry { min-height: 44px; padding: 0 0.5rem; }
  .team-partner-machine :deep([data-test="team-partner-machine"]) { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .team-partner-spin { animation: none; }
}
</style>
