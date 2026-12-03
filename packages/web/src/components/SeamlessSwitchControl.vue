<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, SlidersHorizontal } from "lucide-vue-next";
import type { AgentCapabilityState, AgentDto, PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";
import { useIsMobile } from "../lib/use-dropdown";
import { useInstancesStore } from "../stores/instances";
import { completeExecutionTarget, normalizeExecutionInstanceId, sameExecutionTarget, type EffectiveExecutionTarget } from "../lib/execution-target";
import MobileSheet from "./MobileSheet.vue";
import SeamlessSwitchFields from "./SeamlessSwitchFields.vue";

const props = defineProps<{
  instanceId: string | null;
  agent: string;
  workspace: string;
  model?: string;
  effort?: string;
  effectiveTarget?: EffectiveExecutionTarget;
  botId?: string;
  pending?: SwitchIntentDto | PendingTopicSwitchDto;
  compact?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  apply: [target: SwitchTargetDto];
  cancel: [revision: number];
  fetched: [];
}>();
const { t } = useI18n();
const instances = useInstancesStore();
const mobile = useIsMobile();
const open = ref(false);
const trigger = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const panelStyle = ref<CSSProperties>({ visibility: "hidden" });
const selectedAgent = ref(props.agent);
const selectedModel = ref<string | undefined>();
const selectedEffort = ref<string | undefined>();
const selectedExecutionInstanceId = ref(normalizeExecutionInstanceId(props.effectiveTarget?.instanceId, props.instanceId ?? ""));
const machineAgents = ref<AgentDto[]>([]);
const agentsLoading = ref(false);
const agentsError = ref("");
const capability = ref<{ status: "loading" } | AgentCapabilityState>({ status: "loading" });
const loading = ref(false);
let capabilityRevision = 0;
let agentsRevision = 0;
let loadingScope = "";

const agents = computed<AgentDto[]>(() => machineAgents.value);
const currentTarget = computed<EffectiveExecutionTarget>(() => props.effectiveTarget ?? {
  instanceId: normalizeExecutionInstanceId(undefined, props.instanceId ?? ""),
  agent: props.agent,
  model: props.model || undefined,
  effort: props.effort || undefined,
});
const selectedTarget = computed<EffectiveExecutionTarget>(() => ({
  instanceId: selectedExecutionInstanceId.value,
  agent: selectedAgent.value,
  model: selectedModel.value,
  effort: selectedEffort.value,
}));
const changed = computed(() => !sameExecutionTarget(selectedTarget.value, currentTarget.value));
const actionLabel = computed(() => props.pending && !changed.value ? t("switch.cancel") : t("switch.apply"));

function scopeFor(agent: string): string {
  return `${props.instanceId ?? ""}\u0000${selectedExecutionInstanceId.value}\u0000${props.workspace}\u0000${props.botId ?? ""}\u0000${agent}`;
}

async function loadAgentsFor(executionInstanceId: string, preferredAgent: string): Promise<void> {
  if (!props.instanceId) return;
  const revision = ++agentsRevision;
  agentsLoading.value = true;
  agentsError.value = "";
  try {
    const list = await instances.loadExecutionAgents(props.instanceId, executionInstanceId);
    if (revision !== agentsRevision) return;
    machineAgents.value = list;
    selectedAgent.value = list.some((entry) => entry.name === preferredAgent) ? preferredAgent : list[0]?.name ?? "";
    if (!list.length) {
      capability.value = { status: "loading" };
      agentsError.value = t("execution.noAgents");
    }
  } catch (error) {
    if (revision !== agentsRevision) return;
    machineAgents.value = [];
    selectedAgent.value = "";
    agentsError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (revision === agentsRevision) agentsLoading.value = false;
  }
}

async function loadCapabilities(agent: string, resetForAgent: boolean): Promise<void> {
  const scope = scopeFor(agent);
  if (!props.instanceId || !props.workspace || !agent || loadingScope === scope) return;
  const revision = ++capabilityRevision;
  loadingScope = scope;
  loading.value = true;
  capability.value = { status: "loading" };
  const state = await instances.getAgentCapabilities(props.instanceId, {
    agent,
    workspace: props.workspace,
    ...(props.botId ? { botId: props.botId } : {}),
    ...(selectedExecutionInstanceId.value !== props.instanceId ? { instanceId: selectedExecutionInstanceId.value } : {}),
  });
  if (revision !== capabilityRevision) return;
  loadingScope = "";
  capability.value = state;
  loading.value = false;
  if (resetForAgent) {
    selectedModel.value = state.status === "ready" ? state.appliedModelId : undefined;
    selectedEffort.value = undefined;
  }
}

function seed(): void {
  const source = props.pending?.target ?? currentTarget.value;
  selectedExecutionInstanceId.value = normalizeExecutionInstanceId(source.instanceId, props.instanceId ?? "");
  selectedAgent.value = source.agent;
  const sourceModel = "model" in source ? source.model : undefined;
  const sourceEffort = "effort" in source ? source.effort : undefined;
  const resetModel = "resetModel" in source && source.resetModel === true;
  const resetEffort = "resetEffort" in source && source.resetEffort === true;
  selectedModel.value = resetModel ? undefined : sourceModel ? sourceModel : sourceModel === undefined ? currentTarget.value.model : undefined;
  selectedEffort.value = resetEffort ? undefined : sourceEffort ? sourceEffort : sourceEffort === undefined ? currentTarget.value.effort : undefined;
}

function closePanel(restoreFocus = false): void {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) void nextTick(() => trigger.value?.focus());
}

async function openPanel(): Promise<void> {
  if (open.value) {
    closePanel(true);
    return;
  }
  seed();
  open.value = true;
  await nextTick();
  await loadAgentsFor(selectedExecutionInstanceId.value, selectedAgent.value);
  if (selectedAgent.value) void loadCapabilities(selectedAgent.value, false);
  if (!mobile.value) {
    await positionPanel();
    const first = panel.value?.querySelector<HTMLElement>("select, input, button");
    first?.focus();
  }
}

function onAgentChange(agent: string): void {
  selectedAgent.value = agent;
  const returningToEffective = selectedExecutionInstanceId.value === currentTarget.value.instanceId
    && agent === currentTarget.value.agent;
  selectedModel.value = returningToEffective ? currentTarget.value.model : undefined;
  selectedEffort.value = returningToEffective ? currentTarget.value.effort : undefined;
  void loadCapabilities(agent, !returningToEffective);
}

async function onMachineChange(executionInstanceId: string): Promise<void> {
  const target = normalizeExecutionInstanceId(executionInstanceId, props.instanceId ?? "");
  if (target === selectedExecutionInstanceId.value) return;
  selectedExecutionInstanceId.value = target;
  const returningToEffective = target === currentTarget.value.instanceId
    && selectedAgent.value === currentTarget.value.agent;
  selectedModel.value = returningToEffective ? currentTarget.value.model : undefined;
  selectedEffort.value = returningToEffective ? currentTarget.value.effort : undefined;
  capability.value = { status: "loading" };
  await loadAgentsFor(target, selectedAgent.value);
  const sameEffectiveAgent = target === currentTarget.value.instanceId
    && selectedAgent.value === currentTarget.value.agent;
  if (sameEffectiveAgent) {
    selectedModel.value = currentTarget.value.model;
    selectedEffort.value = currentTarget.value.effort;
  }
  if (selectedAgent.value) await loadCapabilities(selectedAgent.value, !sameEffectiveAgent);
}

function apply(): void {
  if (loading.value || !selectedAgent.value) return;
  if (!changed.value) {
    if (props.pending) emit("cancel", props.pending.revision);
    closePanel(true);
    return;
  }
  emit("apply", completeExecutionTarget(selectedTarget.value, currentTarget.value));
  closePanel(true);
}

async function positionPanel(): Promise<void> {
  if (!open.value || mobile.value || !trigger.value || !panel.value) return;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(384, viewportWidth - 16);
  panelStyle.value = { left: "8px", top: "8px", width: `${width}px`, maxHeight: `${viewportHeight - 16}px`, visibility: "hidden" };
  await nextTick();
  const triggerRect = trigger.value.getBoundingClientRect();
  const measured = panel.value.getBoundingClientRect().height;
  const gap = 8;
  const edge = 8;
  const spaceBelow = viewportHeight - triggerRect.bottom - gap - edge;
  const spaceAbove = triggerRect.top - gap - edge;
  const placeBelow = spaceBelow >= Math.min(measured, 360) || spaceBelow >= spaceAbove;
  const available = Math.max(0, placeBelow ? spaceBelow : spaceAbove);
  const maxHeight = Math.max(96, Math.min(available, viewportHeight - edge * 2));
  const panelHeight = Math.min(measured, maxHeight);
  const naturalTop = placeBelow ? triggerRect.bottom + gap : triggerRect.top - gap - panelHeight;
  const top = Math.max(edge, Math.min(naturalTop, viewportHeight - edge - panelHeight));
  const preferredLeft = triggerRect.right - width;
  const left = Math.max(edge, Math.min(preferredLeft, viewportWidth - width - edge));
  panelStyle.value = { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${maxHeight}px`, visibility: "visible" };
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key !== "Tab" || !panel.value) return;
  const focusable = [...panel.value.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")]
    .filter((element) => element.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = document.activeElement;
  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  }
}

function ownsTarget(target: Element | null): boolean {
  return !!target && (!!trigger.value?.contains(target) || !!panel.value?.contains(target) || !!target.closest?.("[data-dd-panel]"));
}

function onPointerDown(event: PointerEvent): void {
  if (!open.value || mobile.value || ownsTarget(event.target as Element | null)) return;
  closePanel();
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value || mobile.value || event.key !== "Escape") return;
  // Child ModelPicker/SelectMenu dropdowns consume Escape in capture phase, so
  // this bubble handler only runs after the innermost layer has closed.
  event.preventDefault();
  closePanel(true);
}

function onFocusIn(event: FocusEvent): void {
  if (!open.value || mobile.value || ownsTarget(event.target as Element | null)) return;
  closePanel();
}

function onViewportChange(): void {
  void positionPanel();
}

watch(() => [props.instanceId, props.agent, props.workspace, props.botId, props.pending?.revision], () => {
  if (open.value) closePanel();
});

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("resize", onViewportChange);
  document.addEventListener("scroll", onViewportChange, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown, true);
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener("focusin", onFocusIn, true);
  window.removeEventListener("resize", onViewportChange);
  document.removeEventListener("scroll", onViewportChange, true);
});
</script>

<template>
  <div class="relative shrink-0">
    <button
      ref="trigger"
      type="button"
      data-test="seamless-switch-button"
      :aria-haspopup="true"
      :aria-expanded="open"
      :title="t('switch.title')"
      :aria-label="t('switch.title')"
      class="flex items-center gap-1.5 rounded-md border border-hairline bg-raised/70 font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50 dark:bg-white/[0.04]"
      :class="compact ? 'h-6 px-1.5 text-[11px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:justify-center' : 'px-2 py-0.5 text-xs'"
      :disabled="disabled || !instanceId || !agent || !workspace"
      @click="openPanel"
    >
      <SlidersHorizontal :size="compact ? 13 : 14" class="text-accent" aria-hidden="true" />
      <span v-if="!compact">{{ t("switch.short") }}</span>
      <ChevronDown :size="12" class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="open ? 'rotate-180' : ''" aria-hidden="true" />
    </button>

    <MobileSheet v-if="mobile && open" :title="t('switch.title')" test-id="seamless-switch-panel" @close="closePanel()">
      <SeamlessSwitchFields
        :agents="agents"
        :agent="selectedAgent"
        :model="selectedModel ?? ''"
        :effort="selectedEffort ?? ''"
        :state="capability"
        :loading="loading"
        test-prefix="seamless-switch"
        :owner-instance-id="instanceId ?? undefined"
        :execution-instance-id="selectedExecutionInstanceId"
        :agents-loading="agentsLoading"
        :agents-error="agentsError"
        @update:agent="onAgentChange"
        @update:model="selectedModel = $event || undefined"
        @update:effort="selectedEffort = $event || undefined"
        @update:execution-instance-id="onMachineChange"
        @fetch="loadCapabilities(selectedAgent, false)"
      />
      <button
        type="button"
        data-test="apply-seamless-switch"
        class="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-contrast transition-colors hover:bg-accent-hover disabled:opacity-50"
        :disabled="loading || agentsLoading || !selectedAgent || (!changed && !pending)"
        @click="apply"
      >
        <Check :size="15" aria-hidden="true" />
        {{ actionLabel }}
      </button>
    </MobileSheet>

    <Teleport v-else-if="open" to="body">
      <div
        ref="panel"
        data-test="seamless-switch-panel"
        role="dialog"
        aria-modal="false"
        :aria-label="t('switch.title')"
        class="fixed z-[80] overflow-y-auto rounded-lg border border-hairline bg-glass-strong p-3 shadow-glass-float thin-scroll backdrop-blur-glass backdrop-saturate-glass"
        :style="panelStyle"
        @keydown="onPanelKeydown"
      >
        <div class="mb-3 flex items-center justify-between gap-2">
          <p class="text-sm font-semibold text-fg">{{ t("switch.title") }}</p>
          <button type="button" class="grid h-8 w-8 place-items-center rounded-md text-fg-muted hover:bg-fill-hover hover:text-fg" :aria-label="t('common.close')" @click="closePanel(true)">
            <span aria-hidden="true" class="text-lg leading-none">×</span>
          </button>
        </div>
        <SeamlessSwitchFields
          :agents="agents"
          :agent="selectedAgent"
          :model="selectedModel ?? ''"
          :effort="selectedEffort ?? ''"
          :state="capability"
          :loading="loading"
          test-prefix="seamless-switch"
          :owner-instance-id="instanceId ?? undefined"
          :execution-instance-id="selectedExecutionInstanceId"
          :agents-loading="agentsLoading"
          :agents-error="agentsError"
          @update:agent="onAgentChange"
          @update:model="selectedModel = $event || undefined"
          @update:effort="selectedEffort = $event || undefined"
          @update:execution-instance-id="onMachineChange"
          @fetch="loadCapabilities(selectedAgent, false)"
        />
        <button
          type="button"
          data-test="apply-seamless-switch"
          class="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-contrast transition-colors hover:bg-accent-hover disabled:opacity-50"
          :disabled="loading || agentsLoading || !selectedAgent || (!changed && !pending)"
          @click="apply"
        >
          <Check :size="15" aria-hidden="true" />
          {{ actionLabel }}
        </button>
      </div>
    </Teleport>
  </div>
</template>
