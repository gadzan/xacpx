<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, Monitor, RefreshCw, Search } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope, ThreadSwitchTarget } from "./store";
import { extractEffortOptions } from "./capabilities";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import AgentPicker, { type AgentOption } from "../components/AgentPicker.vue";
import AgentIcon from "../components/AgentIcon.vue";
import ModelPicker from "../components/ModelPicker.vue";
import SelectMenu, { type SelectGroup } from "../components/SelectMenu.vue";
import MobileSheet from "../components/MobileSheet.vue";
import { useIsMobile } from "../lib/use-dropdown";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  thread: Thread | null;
  agent: string;
  executionInstanceId: string;
  model?: string;
  effort?: string;
  locale?: ThreadLocale | string;
  placement?: "up" | "down";
}>(), { placement: "up" });

const emit = defineEmits<{ apply: [target: ThreadSwitchTarget] }>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const isMobile = useIsMobile();
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const open = ref(false);
const loading = ref(false);
const refreshing = ref(false);
const error = ref("");
const machine = ref(props.executionInstanceId);
const selectedAgent = ref(props.agent);
const probedAgent = ref(props.agent);
const selectedModel = ref(props.model ?? "");
const selectedEffort = ref(props.effort ?? "");
const agents = ref<AgentOption[]>(props.store.data.remoteAgents[props.executionInstanceId] ?? []);
const models = ref<Array<{ modelId: string; name?: string }>>([]);
const efforts = ref<string[]>([]);
const query = ref("");
const needle = computed(() => query.value.trim().toLowerCase());
const modelCandidates = computed(() => agents.value.find((agent) => agent.name === selectedAgent.value)?.modelCandidates ?? []);
const effortGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "", label: t("defaultOption"), testId: "effort-option-default" },
    ...efforts.value.map((effort) => ({ value: effort, label: effort, testId: "effort-option" })),
  ],
}]);
let revision = 0;

const machines = computed(() => {
  const ids = new Set<string>([props.scope.instanceId]);
  for (const instance of props.store.data.remoteInstances) {
    if (instance.online) ids.add(instance.instanceId);
  }
  return [...ids];
});

const label = computed(() => {
  const parts = [selectedAgent.value || props.agent];
  if (selectedModel.value) parts.push(selectedModel.value);
  if (selectedEffort.value) parts.push(selectedEffort.value);
  return parts.join(" · ");
});

function modelShortName(modelId: string, name?: string): string {
  const id = modelId.trim();
  const named = name?.trim();
  return named && named !== id ? named : id.slice(id.lastIndexOf("/") + 1) || id;
}

const selectedModelLabel = computed(() => {
  if (!selectedModel.value) return "";
  return modelShortName(selectedModel.value, models.value.find((model) => model.modelId === selectedModel.value)?.name);
});
const triggerDriver = computed(() =>
  agents.value.find((agent) => agent.name === selectedAgent.value)?.driver
  || selectedAgent.value
  || props.agent,
);
const triggerLabel = computed(() => selectedModelLabel.value || selectedAgent.value || props.agent);
const selectedEffortLabel = computed(() => selectedEffort.value);
const effortValues = computed(() => ["", ...efforts.value]);

const mobileModels = computed(() => {
  const matches = (id: string, name?: string) => !needle.value
    || id.toLowerCase().includes(needle.value)
    || (name ?? "").toLowerCase().includes(needle.value);
  const detected = models.value
    .filter((model) => matches(model.modelId, model.name))
    .map((model) => ({
      id: model.modelId,
      label: modelShortName(model.modelId, model.name),
      detail: model.name && model.name.trim() !== model.modelId && model.modelId.includes("/") ? model.modelId : "",
    }));
  const known = new Set(models.value.map((model) => model.modelId));
  const suggested = modelCandidates.value
    .filter((candidate) => !known.has(candidate) && matches(candidate, candidate))
    .map((candidate) => ({ id: candidate, label: modelShortName(candidate), detail: candidate }));
  return { detected, suggested };
});
const mobileModelsEmpty = computed(() =>
  mobileModels.value.detected.length === 0 && mobileModels.value.suggested.length === 0,
);
const showDefaultModel = computed(() => !needle.value || t("defaultOption").toLowerCase().includes(needle.value));

const changed = computed(() => machine.value !== props.executionInstanceId
  || selectedAgent.value !== props.agent
  || selectedModel.value !== (props.model ?? "")
  || selectedEffort.value !== (props.effort ?? ""));

async function refreshRuntime(forceRefresh = false): Promise<void> {
  const current = ++revision;
  if (!selectedAgent.value || !props.thread?.workspaceId) {
    // Nothing to probe; keep what's on screen when this is a live re-probe.
    if (!forceRefresh) {
      models.value = [];
      efforts.value = [];
    }
    return;
  }
  if (!forceRefresh) {
    // Reuse anything already known for this machine + agent while we sync.
    const cached = props.store.cachedCapabilitiesFor(machine.value, selectedAgent.value);
    if (cached) {
      if (cached.models.length) models.value = cached.models;
      const cachedEfforts = extractEffortOptions(cached.efforts);
      if (cachedEfforts.length) efforts.value = cachedEfforts;
    }
  }
  loading.value = true;
  if (forceRefresh) refreshing.value = true;
  error.value = "";
  try {
    const capabilities = await props.store.loadExecutionCapabilities(
      props.scope.instanceId,
      machine.value,
      selectedAgent.value,
      props.thread.workspaceId,
      undefined,
      forceRefresh ? { refresh: true } : undefined,
    );
    if (current !== revision) return;
    models.value = capabilities.models;
    efforts.value = extractEffortOptions(capabilities.efforts);
  } catch (cause) {
    if (current !== revision) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === revision) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

async function loadAgents(): Promise<void> {
  const current = ++revision;
  loading.value = true;
  error.value = "";
  try {
    const list = await props.store.loadRemoteAgents(machine.value);
    if (current !== revision) return;
    agents.value = list;
    if (!list.some((entry) => entry.name === selectedAgent.value)) {
      selectedAgent.value = list[0]?.name ?? "";
      probedAgent.value = selectedAgent.value;
      selectedModel.value = "";
      selectedEffort.value = "";
    }
  } catch (cause) {
    if (current !== revision) return;
    selectedModel.value = "";
    selectedEffort.value = "";
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === revision) loading.value = false;
  }
  await refreshRuntime();
}

function closePanel(options: { focusTrigger?: boolean } = {}): void {
  if (!open.value) return;
  open.value = false;
  if (options.focusTrigger) trigger.value?.focus();
}

function onPointerDown(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target;
  if (!target) return;
  if (target instanceof Node && root.value?.contains(target)) return;
  if (target instanceof Element && target.closest("[data-dd-panel], .mobile-sheet-panel")) return;
  closePanel();
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value || event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  closePanel({ focusTrigger: true });
}

onMounted(() => {
  void ensureInstanceNames(props.store);
  document.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown);
  document.removeEventListener("keydown", onKeydown);
});

watch(
  () => [props.scope.instanceId, props.scope.threadId],
  () => { closePanel(); },
);

async function openPanel(): Promise<void> {
  if (open.value) {
    open.value = false;
    return;
  }
  machine.value = props.executionInstanceId;
  selectedAgent.value = props.agent;
  probedAgent.value = props.agent;
  selectedModel.value = props.model ?? "";
  selectedEffort.value = props.effort ?? "";
  query.value = "";
  open.value = true;
  if (!props.store.data.remoteInstances.length) {
    await props.store.loadRemoteInstances(true).catch(() => {});
  }
  await loadAgents();
}

async function chooseMachine(value: string): Promise<void> {
  machine.value = value;
  selectedModel.value = "";
  selectedEffort.value = "";
  await loadAgents();
}

async function chooseAgent(value: string): Promise<void> {
  selectedAgent.value = value;
  if (value === probedAgent.value) return;
  probedAgent.value = value;
  selectedModel.value = "";
  selectedEffort.value = "";
  await refreshRuntime();
}

function apply(): void {
  if (!selectedAgent.value) return;
  const remote = machine.value !== props.scope.instanceId;
  emit("apply", {
    agent: selectedAgent.value,
    ...(selectedModel.value ? { model: selectedModel.value } : {}),
    ...(selectedEffort.value ? { effort: selectedEffort.value } : {}),
    ...(remote ? { executionInstanceId: machine.value } : {}),
  });
  open.value = false;
}

function selectModel(modelId: string): void {
  selectedModel.value = modelId;
}

function selectEffort(value: string): void {
  selectedEffort.value = value;
}
</script>

<template>
  <div ref="root" class="thread-switch">
    <button
      ref="trigger"
      type="button"
      class="thread-switch-trigger"
      data-test="thread-switch-trigger"
      :aria-expanded="open"
      :title="label"
      @click="openPanel"
    >
      <AgentIcon :driver="triggerDriver" :size="14" class="thread-switch-icon" />
      <span class="thread-switch-model">{{ triggerLabel }}</span>
      <span v-if="selectedEffortLabel" class="thread-switch-effort-badge">{{ selectedEffortLabel }}</span>
      <ChevronDown :size="14" class="thread-switch-chevron" />
    </button>

    <MobileSheet
      v-if="open && isMobile"
      :title="t('switchTarget')"
      test-id="thread-switch-sheet"
      :locale="locale"
      @close="closePanel()"
    >
      <div class="thread-switch-panel is-sheet thread-switch-mobile-picker" data-test="thread-switch-panel">
        <div class="thread-switch-mobile-search">
          <Search :size="16" class="thread-switch-mobile-search-icon" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            data-test="thread-switch-model-search"
            data-sheet-initial-focus
            autocomplete="off"
            :placeholder="t('filterOptions')"
            :aria-label="t('filterOptions')"
          />
          <button
            type="button"
            data-test="model-picker-refresh"
            :aria-label="t('refreshModels')"
            :title="t('refreshModels')"
            :disabled="loading || refreshing"
            @click="refreshRuntime(true)"
          >
            <RefreshCw :size="15" :class="refreshing ? 'is-spinning' : ''" />
          </button>
        </div>

        <section v-if="machines.length" class="thread-switch-mobile-section" data-test="thread-switch-machine">
          <h3>{{ t('executionMachine') }}</h3>
          <div class="thread-switch-mobile-pills">
            <button
              v-for="id in machines"
              :key="id"
              type="button"
              :data-machine-id="id"
              :aria-pressed="machine === id"
              :class="{ 'is-selected': machine === id }"
              :disabled="loading"
              @click="chooseMachine(id)"
            >
              <Monitor :size="14" aria-hidden="true" />
              <span>{{ displayInstanceName(props.store, id) }}</span>
              <Check v-if="machine === id" :size="14" aria-hidden="true" />
            </button>
          </div>
        </section>

        <section class="thread-switch-mobile-section" data-test="thread-switch-agent">
          <h3>{{ t('agent') }}</h3>
          <div class="thread-switch-mobile-pills thread-switch-mobile-agents">
            <button
              v-for="agent in agents"
              :key="agent.name"
              type="button"
              :data-agent-name="agent.name"
              :aria-pressed="selectedAgent === agent.name"
              :class="{ 'is-selected': selectedAgent === agent.name }"
              :disabled="loading"
              @click="chooseAgent(agent.name)"
            >
              <AgentIcon :driver="agent.driver" :size="16" />
              <span>{{ agent.name }}</span>
              <Check v-if="selectedAgent === agent.name" :size="14" aria-hidden="true" />
            </button>
            <span v-if="!agents.length && loading" class="thread-switch-mobile-muted">{{ t('probingModels') }}</span>
          </div>
        </section>

        <section class="thread-switch-mobile-section" data-test="thread-switch-model">
          <h3>{{ t('model') }}</h3>
          <div class="thread-switch-mobile-list">
            <button
              v-if="showDefaultModel"
              type="button"
              data-test="model-option"
              :data-model-id="''"
              :aria-pressed="selectedModel === ''"
              :class="{ 'is-selected': selectedModel === '' }"
              @click="selectModel('')"
            >
              <span class="thread-switch-mobile-row-main">
                <span class="thread-switch-mobile-row-title">{{ t('defaultOption') }}</span>
              </span>
              <Check v-if="selectedModel === ''" :size="16" aria-hidden="true" />
            </button>
            <button
              v-for="row in mobileModels.detected"
              :key="row.id"
              type="button"
              data-test="model-option"
              :data-model-id="row.id"
              :aria-pressed="selectedModel === row.id"
              :class="{ 'is-selected': selectedModel === row.id }"
              @click="selectModel(row.id)"
            >
              <span class="thread-switch-mobile-row-main">
                <span class="thread-switch-mobile-row-title">{{ row.label }}</span>
                <span v-if="row.detail" class="thread-switch-mobile-row-detail">{{ row.detail }}</span>
              </span>
              <Check v-if="selectedModel === row.id" :size="16" aria-hidden="true" />
            </button>
            <p v-if="mobileModels.suggested.length" class="thread-switch-mobile-caption">{{ t('modelCandidates') }}</p>
            <button
              v-for="row in mobileModels.suggested"
              :key="row.id"
              type="button"
              data-test="model-option"
              :data-model-id="row.id"
              :aria-pressed="selectedModel === row.id"
              :class="{ 'is-selected': selectedModel === row.id }"
              @click="selectModel(row.id)"
            >
              <span class="thread-switch-mobile-row-main">
                <span class="thread-switch-mobile-row-title">{{ row.label }}</span>
                <span class="thread-switch-mobile-row-detail">{{ row.detail }}</span>
              </span>
              <Check v-if="selectedModel === row.id" :size="16" aria-hidden="true" />
            </button>
            <p v-if="loading" class="thread-switch-mobile-muted">{{ t('probingModels') }}</p>
            <p v-else-if="mobileModelsEmpty" class="thread-switch-mobile-muted">{{ t('noModelMatches') }}</p>
          </div>
        </section>

        <section v-if="efforts.length" class="thread-switch-mobile-section" data-test="thread-switch-effort">
          <h3>{{ t('effort') }}</h3>
          <div class="thread-switch-mobile-segments">
            <button
              v-for="value in effortValues"
              :key="value || 'default'"
              type="button"
              data-test="effort-option"
              :data-value="value"
              :data-selected="selectedEffort === value ? value : undefined"
              :aria-pressed="selectedEffort === value"
              :class="{ 'is-selected': selectedEffort === value }"
              @click="selectEffort(value)"
            >
              {{ value || t('defaultOption') }}
            </button>
          </div>
        </section>

        <p v-if="error" class="thread-switch-error" role="alert">{{ error }}</p>
        <div class="thread-switch-mobile-footer">
          <button
            type="button"
            class="thread-switch-apply"
            data-test="thread-switch-apply"
            :disabled="loading || !selectedAgent || !changed"
            @click="apply"
          >
            <Check :size="14" /> {{ t('switchApply') }}
          </button>
        </div>
      </div>
    </MobileSheet>

    <div
      v-else-if="open"
      class="thread-switch-panel"
      :class="placement === 'up' ? 'is-up' : 'is-down'"
      data-test="thread-switch-panel"
    >
      <label class="thread-switch-field">
        <span>{{ t('executionMachine') }}</span>
        <select
          data-test="thread-switch-machine"
          :value="machine"
          :disabled="loading"
          @change="chooseMachine(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="id in machines" :key="id" :value="id" :title="id">{{ displayInstanceName(props.store, id) }}</option>
        </select>
      </label>

      <div class="thread-switch-field">
        <span>{{ t('agent') }}</span>
        <AgentPicker :model-value="selectedAgent" :agents="agents" :loading="loading" data-test="thread-switch-agent" :locale="locale" @update:model-value="selectedAgent = $event" @select="chooseAgent" @commit="chooseAgent" />
      </div>

      <div class="thread-switch-field">
        <span>{{ t('model') }}</span>
        <ModelPicker :model-value="selectedModel" :models="models" :candidates="modelCandidates" :loading="loading" :refreshing="refreshing" data-test="thread-switch-model" :locale="locale" @update:model-value="selectedModel = $event" @refresh="refreshRuntime(true)" />
      </div>

      <div class="thread-switch-field">
        <span>{{ t('effort') }}</span>
        <SelectMenu v-if="efforts.length" v-model="selectedEffort" :groups="effortGroups" data-test="thread-switch-effort" :aria-label="t('effort')" />
        <input v-else v-model="selectedEffort" data-test="thread-switch-effort" :placeholder="t('defaultOption')" />
      </div>

      <p v-if="error" class="thread-switch-error" role="alert">{{ error }}</p>
      <button
        type="button"
        class="thread-switch-apply"
        data-test="thread-switch-apply"
        :disabled="loading || !selectedAgent || !changed"
        @click="apply"
      >
        <Check :size="14" /> {{ t('switchApply') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.thread-switch {
  position: relative;
}
.thread-switch-trigger {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  max-width: 14rem;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.375rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.thread-switch-icon {
  flex: none;
}
.thread-switch-model {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.thread-switch-effort-badge {
  flex: none;
  max-width: 4.25rem;
  overflow: hidden;
  border-radius: 999px;
  background: var(--fill-track);
  color: var(--fg-muted);
  padding: 0.0625rem 0.3125rem;
  font-size: 0.625rem;
  font-weight: 650;
  line-height: 1.1;
  text-overflow: ellipsis;
  text-transform: uppercase;
  white-space: nowrap;
}
.thread-switch-chevron {
  flex: none;
  color: var(--fg-muted);
}
.thread-switch-trigger:hover {
  color: var(--fg);
  background: var(--fill-hover);
}
.thread-switch-panel {
  position: absolute;
  z-index: 20;
  display: grid;
  width: min(20rem, calc(100vw - 2rem));
  max-height: calc(100vh - 2rem);
  gap: 0.5rem;
  overflow: visible;
  border: 1px solid var(--hairline);
  border-radius: var(--r-menu);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
  padding: 0.75rem;
}
.thread-switch-panel.is-up {
  top: auto;
  bottom: calc(100% + 0.5rem);
  left: 0;
  right: auto;
}
.thread-switch-panel.is-down {
  top: calc(100% + 0.5rem);
  bottom: auto;
  left: 0;
  right: auto;
}
.thread-switch-panel.is-sheet {
  position: static;
  width: 100%;
  max-height: none;
  border: 0;
  background: transparent;
  box-shadow: none;
  padding: 0 0.25rem;
}
.thread-switch-field {
  display: grid;
  gap: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-switch-field select {
  min-height: 2rem;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.375rem;
  font: inherit;
}
.thread-switch-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-switch-apply {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  min-height: 2rem;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  cursor: pointer;
}
.thread-switch-apply:disabled {
  opacity: 0.5;
  cursor: default;
}
@media (max-width: 1023px) {
  .thread-switch-trigger {
    min-height: 2rem;
    max-width: min(9rem, 38vw);
    padding: 0 0.3125rem;
  }
  .thread-switch-panel.is-sheet .thread-switch-field select,
  .thread-switch-panel.is-sheet .thread-switch-field input {
    min-height: 2.75rem;
  }
  .thread-switch-panel.is-sheet .thread-switch-apply {
    width: 100%;
    min-height: 2.75rem;
    margin-top: 0.25rem;
  }
}

.thread-switch-mobile-picker {
  display: grid;
  gap: 0.875rem;
  padding: 0 0.25rem 0.25rem;
  color: var(--fg);
  font-size: 0.8125rem;
}
.thread-switch-mobile-search {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0 -0.25rem;
  padding: 0.375rem 0.25rem 0.5rem;
  background: linear-gradient(var(--surface) 82%, transparent);
}
.thread-switch-mobile-search-icon {
  flex: none;
  color: var(--fg-muted);
}
.thread-switch-mobile-search input {
  width: 100%;
  min-width: 0;
  min-height: 2.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  outline: none;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
}
.thread-switch-mobile-search input:focus {
  border-color: var(--hairline-strong);
}
.thread-switch-mobile-search button {
  display: grid;
  width: 2.5rem;
  height: 2.5rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--bg);
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-switch-mobile-search button:disabled {
  opacity: 0.45;
}
.thread-switch-mobile-search button:hover:not(:disabled) {
  color: var(--fg);
}
.thread-switch-mobile-search .is-spinning {
  animation: thread-switch-spin 900ms linear infinite;
}
.thread-switch-mobile-section {
  display: grid;
  min-width: 0;
  gap: 0.375rem;
}
.thread-switch-mobile-section h3 {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.thread-switch-mobile-pills,
.thread-switch-mobile-segments {
  display: flex;
  min-width: 0;
  gap: 0.375rem;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
}
.thread-switch-mobile-pills::-webkit-scrollbar,
.thread-switch-mobile-segments::-webkit-scrollbar {
  display: none;
}
.thread-switch-mobile-pills button {
  display: inline-flex;
  min-height: 2.25rem;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  cursor: pointer;
}
.thread-switch-mobile-pills button.is-selected {
  border-color: var(--hairline-strong);
  background: var(--fill-strong);
}
.thread-switch-mobile-pills button:disabled {
  opacity: 0.55;
}
.thread-switch-mobile-agents button {
  max-width: 11rem;
}
.thread-switch-mobile-agents button > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-switch-mobile-list {
  display: grid;
  min-width: 0;
  gap: 0.125rem;
}
.thread-switch-mobile-list > button {
  display: flex;
  width: 100%;
  min-height: 2.75rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border: 0;
  border-radius: 0.625rem;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.thread-switch-mobile-list > button:hover {
  background: var(--fill-hover);
}
.thread-switch-mobile-list > button.is-selected {
  background: var(--fill-strong);
  font-weight: 600;
}
.thread-switch-mobile-row-main {
  display: grid;
  min-width: 0;
  gap: 0.0625rem;
}
.thread-switch-mobile-row-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-switch-mobile-row-detail {
  overflow: hidden;
  color: var(--fg-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.6875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-switch-mobile-caption {
  margin: 0.375rem 0 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
}
.thread-switch-mobile-muted {
  margin: 0.25rem 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-switch-mobile-segments button {
  min-height: 2.25rem;
  flex: none;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.thread-switch-mobile-segments button.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, var(--bg));
  color: var(--fg);
  font-weight: 600;
}
.thread-switch-mobile-footer {
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin: 0 -0.25rem;
  padding: 0.5rem 0.25rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
  background: linear-gradient(transparent, var(--surface) 22%);
}
.thread-switch-mobile-footer .thread-switch-apply {
  width: 100%;
  min-height: 2.75rem;
}
@keyframes thread-switch-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .thread-switch-mobile-search .is-spinning { animation: none; }
}
</style>
