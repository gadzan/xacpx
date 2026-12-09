<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, LoaderCircle, Search, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { threadAvatar } from "../lib/bot-avatar-state";
import { botDisabled, threadProfileId } from "../lib/bot-group-api";
import BotAvatar from "./BotAvatar.vue";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  existingProfileIds?: string[];
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  added: [];
}>();

const { t, locale: i18nLocale } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const selected = ref("");
const role = ref<"member" | "observer">("member");
const query = ref("");
const composing = ref(false);
const busy = ref(false);
const loading = ref(false);
const error = ref("");
const loadError = ref("");
let disposed = false;

const zh = computed(() => (props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
function copy(en: string, zhText: string): string {
  return zh.value ? zhText : en;
}

const existing = computed(() => new Set(props.existingProfileIds ?? []));

interface Candidate {
  thread: Thread;
  profileId: string;
  existing: boolean;
  disabled: boolean;
  available: boolean;
}

const candidates = computed<Candidate[]>(() => {
  const seen = new Set<string>();
  const rows: Candidate[] = [];
  for (const thread of props.store.threadsForKinds(props.scope.instanceId, ["direct"])) {
    if (thread.status === "deleted") continue;
    const profileId = threadProfileId(thread);
    if (!profileId || seen.has(profileId)) continue;
    seen.add(profileId);
    const inGroup = existing.value.has(profileId);
    const disabled = botDisabled(thread);
    rows.push({ thread, profileId, existing: inGroup, disabled, available: !inGroup && !disabled });
  }
  // Addable Bots stay together at the top; in-group and disabled Bots remain
  // visible so the list explains why they cannot be picked.
  return rows.sort((left, right) => Number(right.available) - Number(left.available));
});

const normalizedQuery = computed(() => query.value.trim().toLowerCase());
const filteredCandidates = computed(() => {
  const term = normalizedQuery.value;
  if (!term) return candidates.value;
  return candidates.value.filter((candidate) => [
    candidate.thread.title,
    candidate.thread.executionDriver,
    candidate.profileId,
    copy("Bot member observer", "机器人 成员 观察者"),
    candidate.existing ? copy("In group", "已在群内") : "",
    candidate.disabled ? copy("Disabled", "已停用") : "",
  ].join(" ").toLocaleLowerCase().includes(term));
});
const availableCount = computed(() => filteredCandidates.value.filter((candidate) => candidate.available).length);
const selectedCandidate = computed(() => candidates.value.find((candidate) => candidate.profileId === selected.value && candidate.available));

watch(filteredCandidates, (rows) => {
  if (selected.value && !rows.some((candidate) => candidate.profileId === selected.value && candidate.available)) {
    selected.value = "";
  }
});

function roleText(value: "member" | "observer"): string {
  return value === "observer" ? copy("Observer", "观察者") : copy("Member", "成员");
}

function candidateStatus(candidate: Candidate): string {
  if (candidate.existing) return copy("In group", "已在群内");
  if (candidate.disabled) return copy("Disabled", "已停用");
  if (selected.value === candidate.profileId) return copy("Selected", "已选择");
  return copy("Available", "可添加");
}

function candidateName(candidate: Candidate): string {
  return candidate.thread.title || candidate.profileId;
}

function selectCandidate(candidate: Candidate): void {
  if (busy.value || !candidate.available) return;
  selected.value = candidate.profileId;
  error.value = "";
}

function onSearchInput(event: Event): void {
  if (composing.value) return;
  query.value = (event.target as HTMLInputElement).value;
}

function onCompositionEnd(event: CompositionEvent): void {
  composing.value = false;
  query.value = (event.target as HTMLInputElement).value;
}

function clearSearch(): void {
  query.value = "";
  searchInput.value?.focus();
}

function close(): void {
  if (busy.value) return;
  emit("close");
}
useModalA11y(dialog, close, {
  onEscape: () => busy.value,
  // A coarse pointer means a soft keyboard would cover the list before the user
  // has even chosen to search. Keep the panel itself focused there.
  initialFocus: () => window.matchMedia?.("(pointer: coarse)").matches ? dialog.value : searchInput.value ?? dialog.value,
});

async function loadCandidates(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    await props.store.loadThreads({ instanceId: props.scope.instanceId, kind: "direct", limit: 100 });
  } catch (cause) {
    if (!disposed) loadError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed) loading.value = false;
  }
}

onMounted(() => {
  if (!candidates.value.length) void loadCandidates();
});
onBeforeUnmount(() => {
  disposed = true;
});

async function add(): Promise<void> {
  const candidate = selectedCandidate.value;
  if (!candidate || busy.value) return;
  const profileId = candidate.profileId;
  busy.value = true;
  error.value = "";
  try {
    await props.store.mutateParticipant(props.scope, {
      action: "add",
      botId: profileId,
      role: role.value,
    });
    emit("added");
    emit("close");
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    error.value = `${copy("Could not add this Bot.", "添加失败。")} ${reason}`;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="group-member-scrim" data-test="group-member-dialog" @click.self="close">
      <section
        ref="dialog"
        class="group-member-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-member-title"
        aria-describedby="group-member-hint"
        tabindex="-1"
      >
        <header class="group-member-header">
          <div class="group-member-heading">
            <h2 id="group-member-title">{{ t('group.manage.members') }}</h2>
            <p id="group-member-hint">{{ t('group.manage.membersHint') }}</p>
          </div>
          <button
            type="button"
            class="group-member-icon"
            :aria-label="t('common.close')"
            :title="t('common.close')"
            data-test="group-member-dialog-close"
            :disabled="busy"
            @click="close"
          >
            <X :size="16" />
          </button>
        </header>

        <label class="group-member-search">
          <Search :size="15" aria-hidden="true" />
          <input
            ref="searchInput"
            :value="query"
            type="search"
            data-test="group-member-search"
            :placeholder="copy('Search Bots by name, role or driver', '按名称、角色或驱动搜索机器人')"
            :aria-label="copy('Search Bots', '搜索机器人')"
            :disabled="busy"
            autocomplete="off"
            @input="onSearchInput"
            @compositionstart="composing = true"
            @compositionend="onCompositionEnd"
          />
          <button
            v-if="query"
            type="button"
            class="group-member-search-clear"
            data-test="group-member-search-clear"
            :aria-label="copy('Clear search', '清空搜索')"
            :title="copy('Clear search', '清空搜索')"
            :disabled="busy"
            @click="clearSearch"
          >
            <X :size="13" />
          </button>
          <span v-if="!loading && !loadError && candidates.length" class="group-member-available-count" data-test="group-member-available-count">
            {{ copy(`${availableCount} available`, `可添加 ${availableCount} 个`) }}
          </span>
        </label>

        <div class="group-member-results" aria-live="polite">
          <div v-if="loading" class="group-member-state" data-test="group-member-loading">
            <LoaderCircle :size="20" class="group-member-spin" aria-hidden="true" />
            <span>{{ copy('Loading Bots…', '正在加载机器人…') }}</span>
          </div>
          <div v-else-if="loadError" class="group-member-state is-error" data-test="group-member-load-error" role="alert">
            <strong>{{ copy('Could not load Bots.', '无法加载机器人。') }}</strong>
            <span>{{ loadError }}</span>
            <button type="button" class="group-member-state-action" :disabled="busy" @click="void loadCandidates()">
              {{ copy('Try again', '重试') }}
            </button>
          </div>
          <p v-else-if="!candidates.length" class="group-member-empty" data-test="group-member-none">{{ t('bot.nav.noOtherBot') }}</p>
          <div v-else-if="!filteredCandidates.length" class="group-member-state" data-test="group-member-no-results">
            <Search :size="20" aria-hidden="true" />
            <strong>{{ copy('No matching Bots', '没有匹配的机器人') }}</strong>
            <span>{{ copy(`Nothing matches “${query.trim()}”.`, `没有与“${query.trim()}”匹配的结果。`) }}</span>
            <button type="button" class="group-member-state-action" data-test="group-member-no-results-clear" :disabled="busy" @click="clearSearch">
              {{ copy('Clear filter', '清空筛选') }}
            </button>
          </div>
          <ul v-else class="group-member-candidates" data-test="group-member-candidates">
            <li v-for="candidate in filteredCandidates" :key="candidate.profileId">
              <button
                type="button"
                class="group-member-candidate"
                :class="{ selected: selected === candidate.profileId, unavailable: !candidate.available }"
                :data-test="`group-member-candidate-${candidate.profileId}`"
                :data-status="candidate.existing ? 'existing' : candidate.disabled ? 'disabled' : selected === candidate.profileId ? 'selected' : 'available'"
                :disabled="busy || !candidate.available"
                :aria-pressed="candidate.available ? selected === candidate.profileId : undefined"
                :title="candidate.available ? undefined : candidateStatus(candidate)"
                @click="selectCandidate(candidate)"
              >
                <BotAvatar
                  :avatar="threadAvatar(candidate.thread)"
                  :driver="candidate.thread.executionDriver"
                  :name="candidateName(candidate)"
                  :size="40"
                />
                <span class="group-member-identity">
                  <strong :title="candidateName(candidate)">{{ candidateName(candidate) }}</strong>
                  <span class="group-member-meta">
                    <span v-if="candidate.thread.executionDriver" class="group-member-driver">{{ candidate.thread.executionDriver }}</span>
                    <span class="group-member-role-copy">{{ selected === candidate.profileId ? roleText(role) : copy('Bot', '机器人') }}</span>
                  </span>
                </span>
                <span
                  class="group-member-status"
                  :data-status="candidate.existing ? 'existing' : candidate.disabled ? 'disabled' : selected === candidate.profileId ? 'selected' : 'available'"
                  :data-test="`group-member-status-${candidate.profileId}`"
                >{{ candidateStatus(candidate) }}</span>
                <Check v-if="selected === candidate.profileId" :size="14" class="group-member-check" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </div>

        <label class="group-member-field">
          <span>{{ t('group.manage.role') }}</span>
          <select v-model="role" data-test="group-member-role" :disabled="busy">
            <option value="member">{{ copy('Member', '成员') }}</option>
            <option value="observer">{{ copy('Observer', '观察者') }}</option>
          </select>
        </label>

        <p v-if="error" class="group-member-error" role="alert" data-test="group-member-error">{{ error }}</p>

        <footer class="group-member-actions">
          <button type="button" class="group-member-secondary" :disabled="busy" @click="close">{{ t('common.cancel') }}</button>
          <button
            type="button"
            class="group-member-primary"
            data-test="group-member-add"
            :disabled="!selectedCandidate || busy"
            @click="add"
          >
            <LoaderCircle v-if="busy" :size="14" class="group-member-spin" aria-hidden="true" />
            {{ busy ? t('common.loading') : error ? copy('Try again', '重试添加') : t('common.add') }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.group-member-scrim {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgb(0 0 0 / 0.38);
  animation: group-member-scrim-in 160ms var(--ease);
}
.group-member-dialog {
  display: flex;
  width: min(27rem, 100%);
  max-height: min(88dvh, 40rem);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 1rem;
  background: var(--surface);
  padding: 1rem;
  box-shadow: 0 24px 80px rgb(0 0 0 / 0.3);
  animation: group-member-dialog-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.group-member-header {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
}
.group-member-heading { min-width: 0; }
.group-member-header h2 { margin: 0; font-size: 1rem; }
.group-member-header p {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.group-member-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.group-member-icon:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-icon:disabled { opacity: 0.45; cursor: default; }
.group-member-search {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.5rem;
  margin-top: 0.75rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0 0.5rem 0 0.6875rem;
  color: var(--fg-subtle);
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.group-member-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent);
}
.group-member-search input {
  flex: 1;
  min-width: 0;
  height: 2.375rem;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  outline: none;
}
.group-member-search input::placeholder { color: var(--fg-subtle); }
.group-member-search input::-webkit-search-cancel-button { display: none; }
.group-member-search-clear {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-subtle);
  cursor: pointer;
}
.group-member-search-clear:hover { background: var(--fill-hover); color: var(--fg); }
.group-member-search-clear:disabled { opacity: 0.45; cursor: default; }
.group-member-available-count {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.group-member-results {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 21.5rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.75rem 0.125rem 0.25rem;
}
.group-member-candidates {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  padding: 0 0.125rem 0 0;
  list-style: none;
}
.group-member-candidate {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  width: 100%;
  min-height: 3rem;
  align-items: center;
  gap: 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.25rem 0.625rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}
.group-member-candidate:hover:not(:disabled),
.group-member-candidate.selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}
.group-member-candidate.selected { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }
.group-member-candidate:disabled { cursor: default; }
.group-member-candidate.unavailable { opacity: 0.68; }
.group-member-identity {
  display: grid;
  min-width: 0;
  gap: 0.1875rem;
}
.group-member-identity strong {
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 0.8125rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-member-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.3125rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.group-member-driver {
  max-width: 8rem;
  overflow: hidden;
  border-radius: 0.3125rem;
  background: color-mix(in srgb, var(--fg) 6%, transparent);
  padding: 0.0625rem 0.3125rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-member-role-copy { white-space: nowrap; }
.group-member-status {
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 6%, transparent);
  padding: 0.1875rem 0.4375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.2;
  white-space: nowrap;
}
.group-member-status[data-status="available"] {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
}
.group-member-status[data-status="selected"] {
  background: var(--accent);
  color: var(--on-accent, #fff);
}
.group-member-check { flex: none; color: var(--accent); }
.group-member-empty,
.group-member-state {
  display: grid;
  justify-items: center;
  gap: 0.375rem;
  margin: 0;
  border: 1px dashed var(--hairline-strong);
  border-radius: 0.75rem;
  padding: 1rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
  text-align: center;
  overflow-wrap: anywhere;
}
.group-member-state strong { color: var(--fg); font-size: 0.8125rem; }
.group-member-state.is-error { border-color: color-mix(in srgb, var(--danger) 35%, var(--hairline-strong)); }
.group-member-state.is-error strong { color: var(--danger); }
.group-member-state-action {
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.group-member-state-action:hover { border-color: var(--accent); }
.group-member-field {
  display: grid;
  flex: none;
  gap: 0.25rem;
  margin-top: 0.75rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.group-member-field select {
  min-height: 2.5rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
}
.group-member-error {
  flex: none;
  margin: 0.75rem 0 0;
  color: var(--danger);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.group-member-actions {
  display: flex;
  flex: none;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.75rem;
}
.group-member-actions button {
  display: inline-flex;
  min-height: 2rem;
  align-items: center;
  justify-content: center;
  gap: 0.3125rem;
  border-radius: 0.5rem;
  padding: 0 0.875rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.group-member-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.group-member-primary { border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent, #fff); }
.group-member-actions button:disabled,
.group-member-secondary:disabled { opacity: 0.5; cursor: default; }
.group-member-spin { animation: group-member-spin 900ms linear infinite; }
.group-member-scrim :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 600px) {
  .group-member-scrim {
    place-items: end center;
    padding: 0;
    animation: group-member-sheet-scrim-in 180ms var(--ease);
  }
  .group-member-dialog {
    width: 100%;
    max-height: min(92dvh, 44rem);
    border-radius: 1rem 1rem 0 0;
    border-width: 1px 0 0;
    padding: 0.875rem 1rem calc(0.875rem + env(safe-area-inset-bottom, 0px));
    animation: group-member-sheet-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .group-member-icon,
  .group-member-search-clear { width: 2.75rem; height: 2.75rem; }
  .group-member-search { min-height: 2.75rem; }
  .group-member-search input { height: 2.625rem; }
  .group-member-status { padding: 0.25rem 0.5rem; }
  .group-member-field select,
  .group-member-state-action,
  .group-member-actions button { min-height: 2.75rem; }
  .group-member-actions button { flex: 1 1 0; }
}
@keyframes group-member-scrim-in { from { opacity: 0; } }
@keyframes group-member-dialog-in { from { opacity: 0; transform: translateY(6px) scale(0.985); } }
@keyframes group-member-sheet-scrim-in { from { opacity: 0; } }
@keyframes group-member-sheet-in { from { transform: translateY(100%); } }
@keyframes group-member-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .group-member-scrim,
  .group-member-dialog { animation: none; }
  .group-member-search,
  .group-member-icon,
  .group-member-candidate { transition: none; }
  .group-member-spin { animation: none; }
}
</style>
