<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, SlidersHorizontal } from "lucide-vue-next";
import type { AgentCapabilityState, AgentDto, PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";
import { useDropdown, useIsMobile } from "../lib/use-dropdown";
import { useInstancesStore } from "../stores/instances";
import MobileSheet from "./MobileSheet.vue";
import SeamlessSwitchFields from "./SeamlessSwitchFields.vue";

const props = defineProps<{
  instanceId: string | null;
  agent: string;
  workspace: string;
  model?: string;
  effort?: string;
  botId?: string;
  pending?: SwitchIntentDto | PendingTopicSwitchDto;
  compact?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  apply: [target: SwitchTargetDto];
  fetched: [];
}>();
const { t } = useI18n();
const instances = useInstancesStore();
const dd = useDropdown();
const mobile = useIsMobile();
const selectedAgent = ref(props.agent);
const selectedModel = ref(props.pending?.target.model ?? props.model ?? "");
const selectedEffort = ref(props.pending?.target.effort ?? props.effort ?? "");
const capability = ref<{ status: "loading" } | AgentCapabilityState>({ status: "loading" });
const loading = ref(false);
let capabilityRevision = 0;
let loadedScope = "";
let loadingScope = "";

const agents = computed<AgentDto[]>(() => instances.byId(props.instanceId ?? "")?.agents ?? []);
const changed = computed(() => selectedAgent.value !== props.agent
  || selectedModel.value !== (props.pending?.target.model ?? props.model ?? "")
  || selectedEffort.value !== (props.pending?.target.effort ?? props.effort ?? ""));

async function loadCapabilities(agent: string, resetForAgent: boolean): Promise<void> {
  const scope = `${props.instanceId ?? ""}\u0000${props.workspace}\u0000${props.botId ?? ""}\u0000${agent}`;
  if (!props.instanceId || !props.workspace || !agent || loadingScope === scope) return;
  const revision = ++capabilityRevision;
  loadingScope = scope;
  loading.value = true;
  capability.value = { status: "loading" };
  const state = await instances.getAgentCapabilities(props.instanceId, {
    agent,
    workspace: props.workspace,
    ...(props.botId ? { botId: props.botId } : {}),
  });
  if (revision !== capabilityRevision) return;
  loadingScope = "";
  capability.value = state;
  loading.value = false;
  loadedScope = scope;
  if (resetForAgent) {
    selectedModel.value = state.status === "ready" ? state.appliedModelId ?? "" : "";
    selectedEffort.value = "";
  }
}

function seed(): void {
  selectedAgent.value = props.pending?.target.agent ?? props.agent;
  selectedModel.value = props.pending?.target.model ?? props.model ?? "";
  selectedEffort.value = props.pending?.target.effort ?? props.effort ?? "";
}

async function open(): Promise<void> {
  if (mobile.value) {
    seed();
    dd.openMenu();
    await loadCapabilities(selectedAgent.value, false);
    return;
  }
  if (!dd.open) seed();
  dd.openMenu();
  await nextTick();
  if (loadedScope !== `${props.instanceId ?? ""}\u0000${props.workspace}\u0000${props.botId ?? ""}\u0000${selectedAgent.value}` || capability.value.status === "loading") {
    await loadCapabilities(selectedAgent.value, false);
  }
}

watch(selectedAgent, (agent, previous) => {
  if (agent !== previous) void loadCapabilities(agent, true);
});

function apply(): void {
  if (!changed.value || loading.value) return;
  emit("apply", {
    agent: selectedAgent.value,
    ...(selectedModel.value ? { model: selectedModel.value } : {}),
    ...(selectedEffort.value ? { effort: selectedEffort.value } : {}),
  });
  dd.closeMenu();
}
</script>

<template>
  <div class="relative shrink-0">
    <button
      type="button"
      :ref="(el) => (dd.trigger = el as HTMLElement | null)"
      data-test="seamless-switch-button"
      :aria-haspopup="true"
      :aria-expanded="dd.open"
      :title="t('switch.title')"
      :aria-label="t('switch.title')"
      class="flex items-center gap-1.5 rounded-md border border-hairline bg-raised/70 font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50 dark:bg-white/[0.04]"
      :class="compact ? 'h-6 px-1.5 text-[11px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:justify-center' : 'px-2 py-0.5 text-xs'"
      :disabled="disabled || !instanceId || !agent || !workspace"
      @click="open"
    >
      <SlidersHorizontal :size="compact ? 13 : 14" class="text-accent" aria-hidden="true" />
      <span v-if="!compact">{{ t("switch.short") }}</span>
      <ChevronDown :size="12" class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="dd.open ? 'rotate-180' : ''" aria-hidden="true" />
    </button>

    <MobileSheet v-if="mobile && dd.open" :title="t('switch.title')" test-id="seamless-switch-panel" dd-panel @close="dd.closeMenu()">
      <SeamlessSwitchFields
        :agents="agents"
        :agent="selectedAgent"
        :model="selectedModel"
        :effort="selectedEffort"
        :state="capability"
        :loading="loading"
        test-prefix="seamless-switch"
        @update:agent="selectedAgent = $event"
        @update:model="selectedModel = $event"
        @update:effort="selectedEffort = $event"
        @fetch="loadCapabilities(selectedAgent, false)"
      />
      <button
        type="button"
        data-test="apply-seamless-switch"
        class="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-contrast transition-colors hover:bg-accent-hover disabled:opacity-50"
        :disabled="!changed || loading"
        @click="apply"
      >
        <Check :size="15" aria-hidden="true" />
        {{ t("switch.apply") }}
      </button>
    </MobileSheet>

    <div
      v-else-if="dd.open"
      data-test="seamless-switch-panel"
      data-dd-panel
      class="absolute bottom-full right-0 z-40 mb-2 max-h-[min(34rem,70vh)] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-hairline bg-glass-strong p-3 shadow-glass-float thin-scroll backdrop-blur-glass backdrop-saturate-glass"
    >
      <div class="mb-3 flex items-center justify-between gap-2">
        <p class="text-sm font-semibold text-fg">{{ t("switch.title") }}</p>
        <button type="button" class="grid h-8 w-8 place-items-center rounded-md text-fg-muted hover:bg-fill-hover hover:text-fg" :aria-label="t('common.close')" @click="dd.closeMenu()">
          <span aria-hidden="true" class="text-lg leading-none">×</span>
        </button>
      </div>
      <SeamlessSwitchFields
        :agents="agents"
        :agent="selectedAgent"
        :model="selectedModel"
        :effort="selectedEffort"
        :state="capability"
        :loading="loading"
        test-prefix="seamless-switch"
        @update:agent="selectedAgent = $event"
        @update:model="selectedModel = $event"
        @update:effort="selectedEffort = $event"
        @fetch="loadCapabilities(selectedAgent, false)"
      />
      <button
        type="button"
        data-test="apply-seamless-switch"
        class="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-contrast transition-colors hover:bg-accent-hover disabled:opacity-50"
        :disabled="!changed || loading"
        @click="apply"
      >
        <Check :size="15" aria-hidden="true" />
        {{ t("switch.apply") }}
      </button>
    </div>
  </div>
</template>
