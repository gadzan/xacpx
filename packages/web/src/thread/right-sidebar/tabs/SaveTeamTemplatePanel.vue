<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Lock, Monitor, Save, WifiOff, X } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../store";
import { useIsMobile } from "../../../lib/use-dropdown";
import { useModalA11y } from "../../../lib/use-modal-a11y";
import {
  listTeamTemplates,
  mutateTeamTemplate,
  teamMemberInstanceId,
  type TeamMember,
  type TeamPreset,
  type TeamPresetSlot,
  type TeamRoleTemplate,
} from "../../team-client";
import {
  isTeamMultiMachine,
  machineDisplayName,
  teamMachineChoice,
} from "../../team-remote";
import {
  TEAM_PRESET_LIMIT,
  TEAM_PRESET_SLOT_LIMIT,
  isZhLocale,
  mergeRoleTemplates,
  mergeTeamPresets,
  presetNameExists,
  teamRoleErrorText,
} from "../../team-role-templates";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  members?: TeamMember[];
  locale?: string;
  restoreFocus?: boolean;
}>(), {
  members: () => [],
  locale: "en",
  restoreFocus: true,
});

const emit = defineEmits<{
  close: [];
  saved: [preset: TeamPreset | null];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const zh = computed(() => isZhLocale(localeCode.value));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.savePanel.${key}`, params, { locale: localeCode.value });
const isMobile = useIsMobile();

const dialogEl = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const nameRef = ref<HTMLInputElement | null>(null);
const serverTemplates = ref<TeamRoleTemplate[]>([]);
const serverPresets = ref<TeamPreset[]>([]);
const loading = ref(false);
const loadError = ref("");
const name = ref("");
const nameTouched = ref(false);
const error = ref("");
const nameError = ref("");
const saving = ref(false);
let disposed = false;
let loadEpoch = 0;

const mergedTemplates = computed(() => mergeRoleTemplates(localeCode.value, serverTemplates.value));
const multiMachineEnabled = computed(() => isTeamMultiMachine(props.store, props.scope?.instanceId ?? ""));
function rowMachine(row: Row): { name: string; offline: boolean } | null {
  if (!multiMachineEnabled.value || !row.memberInstanceId) return null;
  const choice = teamMachineChoice(props.store, props.scope?.instanceId ?? "", row.memberInstanceId, localeCode.value);
  return {
    name: machineDisplayName(choice, row.memberInstanceId, localeCode.value),
    offline: !choice || choice.online !== true,
  };
}
const allPresets = computed(() => mergeTeamPresets(localeCode.value, serverPresets.value, mergedTemplates.value.all).all);
const customPresetCount = computed(() => mergeTeamPresets(localeCode.value, serverPresets.value, mergedTemplates.value.all).customs.length);
const atPresetLimit = computed(() => customPresetCount.value >= TEAM_PRESET_LIMIT);

interface Row {
  member: TeamMember;
  scopeKey: string;
  memberInstanceId?: string;
  roleName: string;
  roleTemplateId?: string;
  rolePrompt: string;
  readOnly: boolean;
  label: string;
  agent?: string;
  model?: string;
  effort?: string;
  unsaveable?: string;
}

const rows = computed<Row[]>(() => props.members
  .filter((member) => member.kind === "worker" && member.roleName?.trim())
  .map((member) => {
    const roleName = member.roleName!.trim();
    const roleTemplateId = member.roleTemplateId?.trim() || undefined;
    const template = roleTemplateId
      ? mergedTemplates.value.all.find((entry) => entry.id === roleTemplateId)
      : undefined;
    const prompt = template?.prompt?.trim() ?? "";
    const execInstanceId = teamMemberInstanceId(member);
    const scopeKey = `${execInstanceId}:${member.memberThreadId}`;
    const pane = props.store.pane({ instanceId: execInstanceId, threadId: member.memberThreadId });
    const thread = pane?.thread ?? null;
    const agent = thread?.switchTarget?.agent?.trim() || thread?.executionDriver?.trim() || "";
    const model = thread?.switchTarget?.model?.trim() || "";
    const effort = thread?.switchTarget?.effort?.trim() || "";
    return {
      member,
      scopeKey,
      ...(execInstanceId !== props.scope?.instanceId ? { memberInstanceId: execInstanceId } : {}),
      roleName,
      ...(roleTemplateId ? { roleTemplateId } : {}),
      rolePrompt: prompt,
      readOnly: typeof member.readOnly === "boolean" ? member.readOnly : template?.readOnly === true,
      label: member.label || roleName,
      ...(agent ? { agent } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(!prompt ? { unsaveable: tr("templateMissing") } : {}),
    };
  }));

const unsaveableRows = computed(() => rows.value.filter((row) => row.unsaveable));
const saveableRows = computed(() => rows.value.filter((row) => !row.unsaveable));
const cappedRows = computed(() => saveableRows.value.slice(0, TEAM_PRESET_SLOT_LIMIT));
const extraRowCount = computed(() => Math.max(0, saveableRows.value.length - TEAM_PRESET_SLOT_LIMIT));

const slots = computed<TeamPresetSlot[]>(() => cappedRows.value.map((row) => ({
  label: row.label,
  ...(row.roleTemplateId ? { roleTemplateId: row.roleTemplateId } : {}),
  ...(row.memberInstanceId ? { memberInstanceId: row.memberInstanceId } : {}),
  roleName: row.roleName,
  rolePrompt: row.rolePrompt,
  readOnly: row.readOnly,
  ...(row.agent ? { agent: row.agent } : {}),
  ...(row.model ? { model: row.model } : {}),
  ...(row.effort ? { effort: row.effort } : {}),
})));

const defaultName = computed(() => {
  const names = cappedRows.value.map((row) => row.roleName);
  return names.join(zh.value ? "、" : " / ").slice(0, 40);
});

const duplicateName = computed(() => (
  Boolean(name.value.trim()) && presetNameExists(name.value, allPresets.value)
));
const leadWorkspaceName = computed(() => {
  const workspaceId = props.scope ? props.store.pane(props.scope)?.thread?.workspaceId?.trim() : "";
  if (!workspaceId) return zh.value ? "当前工作区" : "Current workspace";
  return props.scope
    ? props.store.workspacesFor(props.scope).find((entry) => entry.id === workspaceId)?.name || workspaceId
    : workspaceId;
});
const workspaceLine = computed(() => (
  zh.value ? `Lead 当前工作区：${leadWorkspaceName.value}` : `Lead's current workspace: ${leadWorkspaceName.value}`
));
const canSubmit = computed(() => (
  !saving.value && !loading.value && !atPresetLimit.value && !duplicateName.value
  && cappedRows.value.length > 0 && slots.value.length > 0
));

watch(defaultName, (next) => {
  if (!nameTouched.value) name.value = next;
}, { immediate: true });

watch([name, nameTouched], () => {
  nameError.value = "";
  error.value = "";
});

async function loadMissingMemberThreads(): Promise<void> {
  if (typeof props.store.loadThread !== "function") return;
  const seen = new Set<string>();
  const scopes: ThreadScope[] = [];
  for (const member of props.members) {
    if (member.kind !== "worker" || !member.roleName?.trim()) continue;
    const scope = { instanceId: teamMemberInstanceId(member), threadId: member.memberThreadId };
    const key = `${scope.instanceId}:${scope.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!props.store.pane(scope)?.thread) scopes.push(scope);
  }
  await Promise.all(scopes.map(async (scope) => {
    try {
      await props.store.loadThread(scope);
    } catch {
      // Keep whatever runtime fields are already available when a member thread cannot be read.
    }
  }));
}

async function load(): Promise<void> {
  if (!props.scope) return;
  const epoch = ++loadEpoch;
  loading.value = true;
  loadError.value = "";
  try {
    const [result] = await Promise.all([
      listTeamTemplates(props.store, { instanceId: props.scope.instanceId }),
      loadMissingMemberThreads(),
    ]);
    if (disposed || epoch !== loadEpoch) return;
    serverTemplates.value = result.roles;
    serverPresets.value = result.presets;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    loadError.value = teamRoleErrorText(cause, localeCode.value, tr("loadFailed"));
  } finally {
    if (!disposed && epoch === loadEpoch) loading.value = false;
  }
}

function close(): void {
  if (saving.value) return;
  emit("close");
}

async function submit(): Promise<void> {
  if (!props.scope || saving.value) return;
  error.value = "";
  nameError.value = "";
  const trimmed = name.value.trim();
  if (!trimmed) {
    nameError.value = tr("nameRequired");
    return;
  }
  if (trimmed.length > 40) {
    nameError.value = tr("nameTooLong");
    return;
  }
  if (duplicateName.value) {
    nameError.value = tr("duplicateName");
    return;
  }
  if (atPresetLimit.value) {
    error.value = tr("limit");
    return;
  }
  await loadMissingMemberThreads();
  if (!slots.value.length) {
    error.value = tr("noSlots");
    return;
  }
  saving.value = true;
  try {
    const result = await mutateTeamTemplate(props.store, {
      instanceId: props.scope.instanceId,
      kind: "preset",
      name: trimmed,
      description: "",
      slots: slots.value,
    });
    if (disposed) return;
    const saved = (result.preset ?? result.teamPreset) as TeamPreset | undefined;
    emit("saved", saved ?? null);
  } catch (cause) {
    if (disposed) return;
    error.value = teamRoleErrorText(cause, localeCode.value, tr("saveFailed"));
  } finally {
    if (!disposed) saving.value = false;
  }
}

useModalA11y(dialogEl, close, {
  restoreFocus: props.restoreFocus,
  initialFocus: () => (
    isMobile.value ? closeRef.value ?? dialogEl.value : nameRef.value ?? closeRef.value ?? dialogEl.value
  ),
  onEscape: () => {
    if (saving.value) return true;
    emit("close");
    return true;
  },
});

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (saving.value) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  emit("close");
}

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
  disposed = true;
  loadEpoch += 1;
});
</script>

<template>
  <Teleport to="body">
    <div class="st-layer" data-test="team-save-layer">
      <div class="st-scrim" @click="close" />
      <section
        ref="dialogEl"
        class="st-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="team-save-title"
        data-test="team-save-panel"
        :aria-busy="saving ? 'true' : undefined"
        tabindex="-1"
      >
        <header class="st-header">
          <div class="st-heading">
            <span class="st-eyebrow">{{ tr("eyebrow") }}</span>
            <h2 id="team-save-title" data-test="team-save-title">{{ tr("title") }}</h2>
          </div>
          <button
            ref="closeRef"
            type="button"
            class="st-icon-button"
            data-test="team-save-close"
            :aria-label="tr('close')"
            :title="tr('close')"
            :disabled="saving"
            @click="close"
          ><X :size="18" aria-hidden="true" /></button>
        </header>

        <div class="st-body thin-scroll">
          <label class="st-field">
            <span>{{ tr("nameLabel") }}</span>
            <input
              ref="nameRef"
              v-model="name"
              type="text"
              data-test="team-save-name"
              maxlength="40"
              :placeholder="defaultName || tr('namePlaceholder')"
              :disabled="saving"
              @input="nameTouched = true"
            />
          </label>
          <p v-if="nameError || duplicateName" class="st-error" role="alert" data-test="team-save-name-error">
            {{ nameError || tr("duplicateName") }}
          </p>
          <p v-if="atPresetLimit" class="st-note is-error" role="status" data-test="team-save-limit">{{ tr("limit") }}</p>
          <p v-if="loading" class="st-note" role="status">{{ tr("loading") }}</p>
          <p v-if="loadError" class="st-note is-error" role="status">{{ loadError }}</p>

          <section class="st-section" aria-labelledby="st-slots-title">
            <span id="st-slots-title" class="st-label">{{ tr("slotsLabel") }}</span>
            <ul v-if="rows.length" class="st-list" data-test="team-save-slots">
              <li
                v-for="(row, index) in rows"
                :key="row.scopeKey"
                class="st-row"
                :class="{ 'is-unsaveable': Boolean(row.unsaveable) }"
                :data-test="`team-save-slot-${index}`"
              >
                <span class="st-row-copy">
                  <strong>{{ row.label }}</strong>
                  <small>{{ row.roleName }}<template v-if="row.readOnly"> · {{ tr("readOnly") }}</template></small>
                  <small
                    v-if="rowMachine(row)"
                    class="st-row-machine"
                    :data-test="`team-save-slot-machine-${index}`"
                  ><WifiOff v-if="rowMachine(row)!.offline" :size="11" :data-test="`team-save-slot-offline-${index}`" aria-hidden="true" /><Monitor v-else :size="11" aria-hidden="true" /> {{ rowMachine(row)!.name }}</small>
                  <small v-if="row.unsaveable" class="st-row-reason" data-test="team-save-unsaveable">{{ row.unsaveable }}</small>
                </span>
                <Lock v-if="row.readOnly" :size="13" aria-hidden="true" />
              </li>
            </ul>
            <p v-else-if="!loading" class="st-note" data-test="team-save-empty">{{ tr("noRoleWorkers") }}</p>
            <p v-if="extraRowCount > 0" class="st-note" data-test="team-save-extra">{{ tr("extraSlots", { count: extraRowCount }) }}</p>
            <p v-if="unsaveableRows.length" class="st-note" data-test="team-save-unsaveable-note">{{ tr("unsaveableNote") }}</p>
          </section>

          <div class="st-workspace" data-test="team-save-workspace">
            <span>{{ workspaceLine }}</span>
            <small>{{ tr("workspaceHint") }}</small>
          </div>
          <p v-if="error" class="st-error" role="alert" data-test="team-save-error">{{ error }}</p>
        </div>

        <footer class="st-footer">
          <button
            type="button"
            class="st-button is-secondary"
            data-test="team-save-cancel"
            :disabled="saving"
            @click="close"
          >{{ tr("cancel") }}</button>
          <button
            type="button"
            class="st-button is-primary"
            data-test="team-save-submit"
            :disabled="!canSubmit"
            :aria-busy="saving ? 'true' : undefined"
            @click="submit"
          ><Save :size="15" aria-hidden="true" /> {{ saving ? tr("saving") : tr("save") }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.st-layer {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: grid;
  place-items: center;
  padding: 1rem;
}
.st-scrim { position: absolute; inset: 0; background: var(--scrim); }
.st-dialog {
  position: relative;
  display: flex;
  width: min(460px, calc(100vw - 32px));
  max-height: min(calc(100dvh - 48px), 640px);
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-dialog);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-press);
}
.st-dialog:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.st-header {
  display: flex;
  min-height: 3.5rem;
  flex: none;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 0.875rem 0.625rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.st-heading { display: grid; min-width: 0; flex: 1; gap: 0.125rem; }
.st-eyebrow {
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.st-heading h2 { margin: 0; font-size: 1rem; font-weight: 650; line-height: 1.3; }
.st-icon-button {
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
.st-icon-button:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.st-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.st-icon-button:disabled { opacity: 0.45; cursor: default; }
.st-body {
  display: grid;
  min-height: 0;
  min-width: 0;
  flex: 1;
  align-content: start;
  gap: 0.75rem;
  overflow-y: auto;
  padding: 1rem;
}
.st-field { display: grid; min-width: 0; gap: 0.3125rem; color: var(--fg-muted); font-size: 0.75rem; }
.st-field input {
  width: 100%;
  min-width: 0;
  min-height: 2.25rem;
  box-sizing: border-box;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--bg);
  padding: 0.5rem 0.625rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
}
.st-field input::placeholder { color: var(--fg-muted); }
.st-field input:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
.st-field input:disabled { opacity: 0.55; }
.st-section { display: grid; min-width: 0; gap: 0.4375rem; }
.st-label { color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.st-list { display: grid; gap: 0.375rem; margin: 0; padding: 0; list-style: none; }
.st-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg-muted);
}
.st-row.is-unsaveable { background: var(--bg); }
.st-row-copy { display: grid; min-width: 0; flex: 1; gap: 0.125rem; }
.st-row-copy strong { color: var(--fg); font-size: 0.75rem; font-weight: 600; overflow-wrap: anywhere; }
.st-row-copy small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; overflow-wrap: anywhere; }
.st-row-copy .st-row-reason { color: rgb(var(--c-danger-text)); }
.st-note { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.st-note.is-error { color: rgb(var(--c-danger-text)); }
.st-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
.st-workspace {
  display: grid;
  gap: 0.1875rem;
  padding: 0.5625rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.45;
}
.st-workspace span { overflow-wrap: anywhere; }
.st-workspace small { color: var(--fg-muted); font-size: 0.6875rem; }
.st-footer {
  display: flex;
  min-width: 0;
  flex: none;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.625rem 0.75rem calc(0.625rem + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--hairline);
  background: var(--raised);
}
.st-button {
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
.st-button.is-secondary { background: transparent; }
.st-button.is-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.st-button.is-primary:hover:not(:disabled) { background: rgb(var(--c-accent-hover)); }
.st-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.st-button:disabled { opacity: 0.5; cursor: default; }
@media (max-width: 639px) {
  .st-layer { padding: 0; place-items: stretch; }
  .st-dialog {
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .st-header {
    min-height: 44px;
    padding: env(safe-area-inset-top, 0px) 0.25rem 0 0.75rem;
  }
  .st-body { padding: 0.75rem; }
  .st-footer { padding: 0.375rem 0.75rem calc(0.375rem + env(safe-area-inset-bottom, 0px)); }
  .st-icon-button,
  .st-field input,
  .st-button { min-height: 44px; }
  .st-icon-button { width: 44px; height: 44px; }
  .st-button { min-height: 48px; flex: 1; }
}
@media (pointer: coarse) {
  .st-icon-button,
  .st-field input,
  .st-button { min-height: 44px; }
  .st-icon-button { width: 44px; height: 44px; }
  .st-button { min-height: 48px; }
}
@media (prefers-reduced-motion: reduce) {
  .st-button, .st-icon-button { transition: none; }
}
</style>
