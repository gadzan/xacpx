<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronRight, Lock, Trash2, UsersRound, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import { useModalA11y } from "../../../lib/use-modal-a11y";
import { randomUuid } from "../../../lib/random-id";
import {
  createTeamMember,
  listTeamTemplates,
  mutateTeamTemplate,
  removeTeamTemplate,
  type TeamMember,
  type TeamPreset,
  type TeamPresetSlot,
  type TeamRoleTemplate,
} from "../../team-client";
import {
  TEAM_PRESET_LIMIT,
  isZhLocale,
  mergeRoleTemplates,
  mergeTeamPresets,
  teamRoleErrorText,
} from "../../team-role-templates";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  locale?: string;
  restoreFocus?: boolean;
}>(), { locale: "en", restoreFocus: true });

const emit = defineEmits<{
  close: [];
  "member-created": [payload: { member: TeamMember; thread: Thread | undefined }];
  "open-member": [member: TeamMember];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const zh = computed(() => isZhLocale(localeCode.value));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.presetPanel.${key}`, params, { locale: localeCode.value });

const dialogEl = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const serverTemplates = ref<TeamRoleTemplate[]>([]);
const serverPresets = ref<TeamPreset[]>([]);
const loadingPresets = ref(false);
const loadError = ref("");
const selectedPresetId = ref("delivery-team");
const mergedTemplates = computed(() => mergeRoleTemplates(localeCode.value, serverTemplates.value));
const customPresets = computed(() => mergeTeamPresets(localeCode.value, serverPresets.value, mergedTemplates.value.all).customs);
const allPresets = computed(() => mergeTeamPresets(localeCode.value, serverPresets.value, mergedTemplates.value.all).all);
const selectedPreset = computed<TeamPreset>(() => (
  allPresets.value.find((preset) => preset.id === selectedPresetId.value)
  ?? allPresets.value[0]
  ?? {
    id: "delivery-team",
    name: zh.value ? "交付小组" : "Delivery team",
    description: "",
    slots: [],
    builtin: true,
    readOnly: true,
  }
));
const previewSlots = computed<TeamPresetSlot[]>(() => selectedPreset.value.slots.slice(0, 3));
const extraSlotCount = computed(() => Math.max(0, selectedPreset.value.slots.length - 3));
const slotTotal = computed(() => selectedPreset.value.slots.length);
const leadThread = computed(() => (props.scope ? props.store.pane(props.scope)?.thread ?? null : null));
const leadWorkspaceName = computed(() => {
  const workspaceId = leadThread.value?.workspaceId?.trim();
  if (!workspaceId) return zh.value ? "当前工作区" : "Current workspace";
  return props.scope
    ? props.store.workspacesFor(props.scope).find((entry) => entry.id === workspaceId)?.name || workspaceId
    : workspaceId;
});
const workspaceLine = computed(() => (
  zh.value ? `Lead 当前工作区：${leadWorkspaceName.value}` : `Lead's current workspace: ${leadWorkspaceName.value}`
));

type SlotResultStatus = "pending" | "running" | "success" | "failed";
interface SlotResult {
  status: SlotResultStatus;
  member?: TeamMember;
  error?: string;
}

const started = ref(false);
const running = ref(false);
const results = ref<SlotResult[]>([]);
const progressCurrent = ref(0);
const progressTotal = ref(0);
const actionError = ref("");
let slotRequestIds: string[] = [];
let disposed = false;
let loadEpoch = 0;
const undoToast = ref<{ message: string; preset: TeamPreset } | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | null = null;

const failedIndexes = computed(() => results.value
  .map((result, index) => (result.status === "failed" ? index : -1))
  .filter((index) => index >= 0));
const hasFailed = computed(() => failedIndexes.value.length > 0);
const progressText = computed(() => tr("progress", {
  current: progressCurrent.value,
  total: progressTotal.value,
}));

function errorText(cause: unknown): string {
  return teamRoleErrorText(cause, localeCode.value, zh.value ? "操作失败，请稍后重试。" : "Something went wrong. Try again.");
}

async function loadPresets(): Promise<void> {
  if (!props.scope) return;
  const epoch = ++loadEpoch;
  loadingPresets.value = true;
  loadError.value = "";
  try {
    const result = await listTeamTemplates(props.store, { instanceId: props.scope.instanceId });
    if (disposed || epoch !== loadEpoch) return;
    serverTemplates.value = result.roles;
    serverPresets.value = result.presets;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    loadError.value = errorText(cause);
  } finally {
    if (!disposed && epoch === loadEpoch) loadingPresets.value = false;
  }
}

function selectPreset(id: string): void {
  if (running.value || id === selectedPresetId.value) return;
  selectedPresetId.value = id;
  started.value = false;
  results.value = [];
  slotRequestIds = [];
  actionError.value = "";
}

function resetResultsForCurrent(): void {
  const count = selectedPreset.value.slots.length;
  results.value = Array.from({ length: count }, () => ({ status: "pending" }));
  slotRequestIds = Array.from({ length: count }, () => randomUuid());
  started.value = true;
  progressCurrent.value = 0;
  progressTotal.value = count;
}

function slotPayload(slot: TeamPresetSlot, requestId: string) {
  const scope = props.scope!;
  const label = (slot.label?.trim() || slot.roleName.trim() || (zh.value ? "Worker" : "Worker"));
  return {
    instanceId: scope.instanceId,
    leadThreadId: scope.threadId,
    label,
    ...(slot.roleTemplateId !== undefined ? { roleTemplateId: slot.roleTemplateId } : {}),
    roleName: slot.roleName,
    rolePrompt: slot.rolePrompt,
    readOnly: slot.readOnly === true,
    ...(slot.agent !== undefined && slot.agent !== "" ? { agent: slot.agent } : {}),
    ...(slot.model !== undefined && slot.model !== "" ? { model: slot.model } : {}),
    ...(slot.effort !== undefined && slot.effort !== "" ? { effort: slot.effort } : {}),
    requestId,
  };
}

async function createSlot(index: number): Promise<void> {
  const slot = selectedPreset.value.slots[index];
  if (!slot || !props.scope) return;
  const requestId = slotRequestIds[index] || (slotRequestIds[index] = randomUuid());
  results.value[index] = { status: "running" };
  progressCurrent.value = index + 1;
  progressTotal.value = selectedPreset.value.slots.length;
  try {
    const result = await createTeamMember(props.store, slotPayload(slot, requestId));
    if (disposed) return;
    results.value[index] = { status: "success", member: result.member };
    emit("member-created", { member: result.member, thread: result.thread });
  } catch (cause) {
    if (disposed) return;
    results.value[index] = { status: "failed", error: errorText(cause) };
  }
}

async function createPreset(): Promise<void> {
  if (!props.scope || running.value || !slotTotal.value) return;
  if (!started.value) resetResultsForCurrent();
  if (!slotRequestIds.length) slotRequestIds = selectedPreset.value.slots.map(() => randomUuid());
  running.value = true;
  actionError.value = "";
  progressTotal.value = slotTotal.value;
  try {
    const indexes = started.value && results.value.some((result) => result.status !== "pending")
      ? failedIndexes.value
      : selectedPreset.value.slots.map((_, index) => index);
    const targets = indexes.length ? indexes : selectedPreset.value.slots.map((_, index) => index);
    for (const index of targets) {
      await createSlot(index);
      if (disposed) return;
    }
  } finally {
    if (!disposed) running.value = false;
  }
}

async function retryFailed(): Promise<void> {
  if (!props.scope || running.value || !hasFailed.value) return;
  running.value = true;
  actionError.value = "";
  progressTotal.value = slotTotal.value;
  try {
    for (const index of [...failedIndexes.value]) {
      await createSlot(index);
      if (disposed) return;
    }
  } finally {
    if (!disposed) running.value = false;
  }
}

async function retrySlot(index: number): Promise<void> {
  if (!props.scope || running.value || results.value[index]?.status !== "failed") return;
  running.value = true;
  actionError.value = "";
  progressTotal.value = slotTotal.value;
  try {
    await createSlot(index);
  } finally {
    if (!disposed) running.value = false;
  }
}

function finish(): void {
  if (running.value) return;
  emit("close");
}

function openMember(result: SlotResult): void {
  if (result.status !== "success" || !result.member || running.value) return;
  emit("open-member", result.member);
}

async function deletePreset(preset: TeamPreset): Promise<void> {
  if (!props.scope || preset.builtin || running.value) return;
  const snapshot: TeamPreset = {
    ...preset,
    slots: preset.slots.map((slot) => ({ ...slot })),
  };
  try {
    const result = await removeTeamTemplate(props.store, {
      instanceId: props.scope.instanceId,
      kind: "preset",
      id: preset.id,
    });
    if (disposed) return;
    if (result?.removed === false) {
      const missing = new Error(zh.value ? "团队预设已不存在。" : "This team preset no longer exists.");
      (missing as Error & { code?: string }).code = "team-preset-not-found";
      throw missing;
    }
    serverPresets.value = serverPresets.value.filter((entry) => entry.id !== preset.id);
    if (selectedPresetId.value === preset.id) selectPreset("delivery-team");
    showUndoToast({
      message: zh.value ? `已删除预设「${snapshot.name}」` : `Deleted preset “${snapshot.name}”`,
      preset: snapshot,
    });
  } catch (cause) {
    if (disposed) return;
    actionError.value = errorText(cause);
  }
}

function showUndoToast(next: { message: string; preset: TeamPreset }): void {
  if (undoTimer) clearTimeout(undoTimer);
  undoToast.value = next;
  undoTimer = setTimeout(() => {
    undoToast.value = null;
    undoTimer = null;
  }, 8_000);
}

async function undoDelete(): Promise<void> {
  const toast = undoToast.value;
  if (!toast || !props.scope) return;
  undoToast.value = null;
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
  const snapshot = toast.preset;
  try {
    const result = await mutateTeamTemplate(props.store, {
      instanceId: props.scope.instanceId,
      kind: "preset",
      name: snapshot.name,
      description: snapshot.description,
      slots: snapshot.slots.map((slot) => ({ ...slot })),
    });
    if (disposed) return;
    const saved = (result.preset ?? result.teamPreset) as TeamPreset | undefined;
    const restored: TeamPreset = saved?.id
      ? { ...snapshot, ...saved, builtin: false, readOnly: false }
      : { ...snapshot, builtin: false, readOnly: false };
    serverPresets.value = [...serverPresets.value.filter((entry) => entry.id !== restored.id), restored];
    if (selectedPresetId.value === restored.id) selectedPresetId.value = "";
    selectPreset(restored.id);
  } catch (cause) {
    if (disposed) return;
    actionError.value = errorText(cause);
  }
}

function requestClose(): void {
  if (running.value) return;
  emit("close");
}

useModalA11y(dialogEl, requestClose, {
  restoreFocus: props.restoreFocus,
  initialFocus: () => closeRef.value ?? dialogEl.value,
  onEscape: () => {
    if (running.value) return true;
    emit("close");
    return true;
  },
});

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (running.value) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  emit("close");
}

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
  void loadPresets();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
  disposed = true;
  loadEpoch += 1;
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
});
</script>

<template>
  <Teleport to="body">
    <div class="tp-layer" data-test="team-preset-layer">
      <div class="tp-scrim" @click="requestClose" />
      <section
        ref="dialogEl"
        class="tp-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="team-preset-title"
        data-test="team-preset-panel"
        :aria-busy="running ? 'true' : undefined"
        tabindex="-1"
      >
        <header class="tp-header">
          <div class="tp-heading">
            <span class="tp-eyebrow">{{ tr("eyebrow") }}</span>
            <h2 id="team-preset-title" data-test="team-preset-title">{{ tr("title") }}</h2>
          </div>
          <button
            ref="closeRef"
            type="button"
            class="tp-icon-button"
            data-test="team-preset-close"
            :aria-label="tr('close')"
            :title="tr('close')"
            :disabled="running"
            @click="requestClose"
          ><X :size="18" aria-hidden="true" /></button>
        </header>

        <div class="tp-body">
          <p v-if="loadError" class="tp-note is-error" role="status">{{ loadError }}</p>
          <section class="tp-section" aria-labelledby="tp-preset-list-label">
            <span id="tp-preset-list-label" class="tp-label">{{ tr("presetsLabel") }}</span>
            <div class="tp-preset-list" data-test="team-preset-list">
              <div
                v-for="preset in allPresets"
                :key="preset.id"
                class="tp-preset-card"
                :class="{ 'is-selected': selectedPreset.id === preset.id }"
              >
                <button
                  type="button"
                  class="tp-preset-select"
                  :data-test="`team-preset-card-${preset.id}`"
                  :aria-pressed="selectedPreset.id === preset.id ? 'true' : 'false'"
                  :disabled="running || loadingPresets"
                  @click="selectPreset(preset.id)"
                >
                  <span class="tp-preset-name-row">
                    <strong>{{ preset.name }}</strong>
                    <span v-if="preset.builtin" class="tp-badge">{{ tr("readOnly") }}</span>
                  </span>
                  <small>{{ preset.description }}</small>
                  <span class="tp-preset-count">{{ preset.slots.length }} {{ zh ? "位成员" : "members" }}</span>
                </button>
                <button
                  v-if="!preset.builtin"
                  type="button"
                  class="tp-preset-delete"
                  :data-test="`team-preset-delete-${preset.id}`"
                  :aria-label="tr('deletePreset', { name: preset.name })"
                  :title="tr('deletePreset', { name: preset.name })"
                  :disabled="running"
                  @click="deletePreset(preset)"
                ><Trash2 :size="15" aria-hidden="true" /></button>
              </div>
            </div>
            <p v-if="customPresets.length >= TEAM_PRESET_LIMIT" class="tp-note" data-test="team-preset-limit-note">
              {{ tr("limit") }}
            </p>
          </section>

          <section class="tp-section" aria-labelledby="tp-preview-label">
            <span id="tp-preview-label" class="tp-label">{{ tr("previewLabel") }}</span>
            <div class="tp-preview" data-test="team-preset-preview">
              <p class="tp-preset-desc">{{ selectedPreset.description }}</p>
              <ol class="tp-slots">
                <li v-for="(slot, index) in previewSlots" :key="index" class="tp-slot" :data-test="`team-preset-slot-${index}`">
                  <span class="tp-slot-index">{{ index + 1 }}</span>
                  <span class="tp-slot-copy">
                    <strong>{{ slot.label || slot.roleName }}</strong>
                    <small v-if="slot.label && slot.label !== slot.roleName">{{ slot.roleName }}</small>
                  </span>
                  <span v-if="slot.readOnly" class="tp-slot-readonly"><Lock :size="12" aria-hidden="true" /> {{ tr("roleReadOnly") }}</span>
                </li>
              </ol>
              <p v-if="extraSlotCount > 0" class="tp-note">{{ tr("moreSlots", { count: extraSlotCount }) }}</p>
              <div class="tp-workspace" data-test="team-preset-workspace">
                <span>{{ workspaceLine }}</span>
                <small>{{ tr("workspaceHint") }}</small>
              </div>
            </div>
          </section>

          <template v-if="started">
            <p v-if="running" class="tp-progress" role="status" data-test="team-preset-progress">
              {{ progressText }}
            </p>
            <ul class="tp-results" data-test="team-preset-results">
              <li v-for="(slot, index) in selectedPreset.slots" :key="index" class="tp-result">
                <template v-if="results[index]?.status === 'success'">
                  <button
                    type="button"
                    class="tp-result-success"
                    :data-test="`team-preset-result-success-${index}`"
                    :disabled="running"
                    @click="openMember(results[index]!)"
                  >
                    <Check :size="15" aria-hidden="true" />
                    <span>{{ slot.label || slot.roleName }}</span>
                    <small>{{ results[index]?.member?.label }}</small>
                    <ChevronRight :size="14" aria-hidden="true" />
                  </button>
                </template>
                <template v-else-if="results[index]?.status === 'failed'">
                  <div class="tp-result-failed" :data-test="`team-preset-result-error-${index}`">
                    <span class="tp-result-failed-copy">
                      <strong>{{ slot.label || slot.roleName }}</strong>
                      <small role="alert">{{ results[index]?.error }}</small>
                    </span>
                    <button
                      type="button"
                      class="tp-link"
                      :data-test="`team-preset-retry-slot-${index}`"
                      :disabled="running"
                      @click="retrySlot(index)"
                    >{{ tr("retry") }}</button>
                  </div>
                </template>
                <span v-else class="tp-result-pending" :data-test="`team-preset-result-pending-${index}`">
                  {{ results[index]?.status === "running" ? tr("creatingSlot", { name: slot.label || slot.roleName }) : slot.label || slot.roleName }}
                </span>
              </li>
            </ul>
          </template>
          <p v-if="actionError" class="tp-error" role="alert" data-test="team-preset-error">{{ actionError }}</p>
          <div v-if="undoToast" class="tp-undo-toast" role="status" data-test="team-preset-undo-toast">
            <span>{{ undoToast.message }}</span>
            <button type="button" class="tp-link" data-test="team-preset-undo" :disabled="running" @click="undoDelete">{{ tr("undo") }}</button>
          </div>
        </div>

        <footer class="tp-footer">
          <template v-if="!started">
            <button
              type="button"
              class="tp-button is-primary"
              data-test="team-preset-create"
              :disabled="running || loadingPresets || !slotTotal || !scope"
              :aria-busy="running ? 'true' : undefined"
              @click="createPreset"
            ><UsersRound :size="16" aria-hidden="true" /> {{ running ? progressText : tr("createMembers", { count: slotTotal }) }}</button>
          </template>
          <template v-else>
            <button
              type="button"
              class="tp-button is-secondary"
              data-test="team-preset-retry-failed"
              :disabled="running || !hasFailed"
              @click="retryFailed"
            >{{ tr("retryFailed") }}</button>
            <button
              type="button"
              class="tp-button is-primary"
              data-test="team-preset-done"
              :disabled="running"
              @click="finish"
            >{{ tr("done") }}</button>
          </template>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.tp-layer {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: grid;
  place-items: center;
  padding: 1rem;
}
.tp-scrim { position: absolute; inset: 0; background: rgb(0 0 0 / 0.32); }
.tp-dialog {
  position: relative;
  display: flex;
  width: min(520px, calc(100vw - 32px));
  max-height: min(calc(100dvh - 48px), 680px);
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-dialog);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-press);
}
.tp-dialog:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.tp-header {
  display: flex;
  min-height: 3.5rem;
  flex: none;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 0.875rem 0.625rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.tp-heading { display: grid; min-width: 0; flex: 1; gap: 0.125rem; }
.tp-eyebrow {
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.tp-heading h2 { margin: 0; font-size: 1rem; font-weight: 650; line-height: 1.3; }
.tp-icon-button {
  display: inline-grid;
  width: 2.25rem;
  height: 2.25rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.tp-icon-button:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.tp-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tp-icon-button:disabled { opacity: 0.45; cursor: default; }
.tp-body {
  display: grid;
  min-height: 0;
  min-width: 0;
  flex: 1;
  align-content: start;
  gap: 1rem;
  overflow-y: auto;
  padding: 1rem;
}
.tp-section { display: grid; min-width: 0; gap: 0.5rem; }
.tp-label { color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.tp-preset-list { display: grid; gap: 0.5rem; }
.tp-preset-card {
  display: flex;
  min-width: 0;
  align-items: stretch;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--surface);
  overflow: hidden;
}
.tp-preset-card.is-selected { border-color: var(--accent); background: var(--accent-soft); }
.tp-preset-select {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 0.1875rem;
  padding: 0.625rem 0.75rem;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.tp-preset-select:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.tp-preset-name-row { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.tp-preset-name-row strong { min-width: 0; max-width: 100%; overflow-wrap: anywhere; font-size: 0.8125rem; font-weight: 650; }
.tp-badge {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  padding: 0 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.tp-preset-select small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.tp-preset-count { color: var(--fg-muted); font-size: 0.625rem; }
.tp-preset-delete {
  display: inline-grid;
  width: 2.25rem;
  flex: none;
  place-items: center;
  border: 0;
  border-left: 1px solid var(--hairline);
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.tp-preset-delete:hover:not(:disabled) { background: var(--fill-hover); color: rgb(var(--c-danger-text)); }
.tp-preset-delete:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.tp-preset-delete:disabled { opacity: 0.45; cursor: default; }
.tp-preview {
  display: grid;
  min-width: 0;
  gap: 0.6875rem;
  padding: 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--surface);
}
.tp-preset-desc { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.tp-slots { display: grid; gap: 0.375rem; margin: 0; padding: 0; list-style: none; }
.tp-slot { display: flex; min-width: 0; align-items: center; gap: 0.5rem; }
.tp-slot-index {
  display: inline-grid;
  width: 1.25rem;
  height: 1.25rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.tp-slot-copy { display: grid; min-width: 0; flex: 1; gap: 0.0625rem; }
.tp-slot-copy strong { overflow: hidden; font-size: 0.75rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.tp-slot-copy small { color: var(--fg-muted); font-size: 0.6875rem; }
.tp-slot-readonly { display: inline-flex; flex: none; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.625rem; }
.tp-workspace {
  display: grid;
  gap: 0.1875rem;
  padding-top: 0.5625rem;
  border-top: 1px solid var(--hairline);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.45;
}
.tp-workspace span { overflow-wrap: anywhere; }
.tp-workspace small { color: var(--fg-muted); font-size: 0.6875rem; }
.tp-note { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.tp-note.is-error { color: rgb(var(--c-danger-text)); }
.tp-progress { margin: 0; color: var(--fg); font-size: 0.75rem; font-weight: 600; }
.tp-results { display: grid; gap: 0.375rem; margin: 0; padding: 0; list-style: none; }
.tp-result { min-width: 0; }
.tp-result-success {
  display: flex;
  width: 100%;
  min-height: 2.125rem;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.tp-result-success:hover { background: var(--fill-hover); }
.tp-result-success:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tp-result-success span { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-result-success small { color: var(--fg-muted); font-size: 0.6875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
.tp-result-failed {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4375rem 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
}
.tp-result-failed-copy { display: grid; min-width: 0; flex: 1; gap: 0.125rem; }
.tp-result-failed-copy strong { font-size: 0.75rem; font-weight: 600; }
.tp-result-failed-copy small { color: rgb(var(--c-danger-text)); font-size: 0.6875rem; line-height: 1.4; overflow-wrap: anywhere; }
.tp-result-pending { display: block; padding: 0.375rem 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.tp-link {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.tp-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.tp-link:disabled { opacity: 0.45; cursor: default; }
.tp-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
.tp-undo-toast {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
}
.tp-footer {
  display: flex;
  min-width: 0;
  flex: none;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.625rem 0.75rem calc(0.625rem + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--hairline);
  background: var(--raised);
}
.tp-button {
  display: inline-flex;
  min-height: 2.25rem;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  padding: 0 0.8125rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.tp-button.is-secondary { background: transparent; }
.tp-button.is-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.tp-button.is-primary:hover:not(:disabled) { background: rgb(var(--c-accent-hover)); }
.tp-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tp-button:disabled { opacity: 0.5; cursor: default; }
@media (max-width: 639px) {
  .tp-layer { padding: 0; place-items: stretch; }
  .tp-dialog {
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .tp-header {
    min-height: 44px;
    padding: env(safe-area-inset-top, 0px) 0.25rem 0 0.75rem;
  }
  .tp-body { padding: 0.75rem; }
  .tp-footer { padding: 0.375rem 0.75rem calc(0.375rem + env(safe-area-inset-bottom, 0px)); }
  .tp-icon-button,
  .tp-preset-select,
  .tp-preset-delete,
  .tp-result-success,
  .tp-link,
  .tp-button { min-height: 44px; }
  .tp-icon-button { width: 44px; height: 44px; }
  .tp-preset-delete { width: 44px; }
  .tp-button { min-height: 48px; flex: 1; }
}
@media (pointer: coarse) {
  .tp-icon-button,
  .tp-preset-select,
  .tp-preset-delete,
  .tp-result-success,
  .tp-link,
  .tp-button { min-height: 44px; }
  .tp-icon-button { width: 44px; height: 44px; }
  .tp-preset-delete { width: 44px; }
  .tp-button { min-height: 48px; }
}
@media (prefers-reduced-motion: reduce) {
  .tp-icon-button, .tp-button { transition: none; }
}
</style>
