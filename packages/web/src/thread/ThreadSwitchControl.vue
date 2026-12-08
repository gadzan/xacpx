<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, Brain, ChevronDown } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope, ThreadSwitchTarget } from "./store";
import { extractEffortOptions } from "./capabilities";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import AgentPicker, { type AgentOption } from "../components/AgentPicker.vue";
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
const agents = ref<AgentOption[]>([]);
const models = ref<Array<{ modelId: string; name?: string }>>([]);
const efforts = ref<string[]>([]);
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
</script>

<template>
  <div ref="root" class="thread-switch">
    <button
      ref="trigger"
      type="button"
      class="thread-switch-trigger"
      data-test="thread-switch-trigger"
      :aria-expanded="open"
      @click="openPanel"
    >
      <Brain :size="14" class="thread-switch-icon" aria-hidden="true" />
      <span>{{ label }}</span>
      <ChevronDown :size="14" />
    </button>

    <MobileSheet
      v-if="open && isMobile"
      :title="t('switchTarget')"
      test-id="thread-switch-sheet"
      :locale="locale"
      @close="closePanel()"
    >
      <div class="thread-switch-panel is-sheet" data-test="thread-switch-panel">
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
  color: var(--accent);
}
.thread-switch-trigger span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
    max-width: min(10rem, 42vw);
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
</style>
