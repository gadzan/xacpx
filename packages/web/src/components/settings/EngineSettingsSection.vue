<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check } from "lucide-vue-next";
import { useLocaleStore } from "../../stores/locale";
import { useRuntimeStore } from "../../stores/runtime";
import type { ThreadEngine } from "../../thread/store";
import AgentIcon from "../AgentIcon.vue";
import UiButton from "../UiButton.vue";

const props = defineProps<{ store: ThreadEngine; instanceId?: string }>();
const emit = defineEmits<{ "open-agents": [instanceId: string] }>();
const locale = useLocaleStore();
const runtime = useRuntimeStore();
const zh = computed(() => locale.locale.startsWith("zh"));

const copy = computed(() => ({
  title: zh.value ? "智能体引擎" : "Engines",
  hint: zh.value
    ? "当前机器已配置的引擎与驱动；状态不可用时只展示已知信息。"
    : "Engines and drivers configured on the active machine; known details only.",
  manageHint: zh.value ? "点击「打开智能体管理」添加、编辑或移除引擎。" : "Click Open Agents to add, edit, or remove engines.",
  openAgents: zh.value ? "打开智能体管理" : "Open Agents",
  loading: zh.value ? "加载中…" : "Loading…",
  failed: zh.value ? "无法加载引擎列表。" : "Could not load the engine list.",
  retry: zh.value ? "重试" : "Retry",
  empty: zh.value ? "还没有可用的引擎。" : "No engines are available yet.",
  offline: zh.value ? "机器离线，暂时无法读取。" : "Machine offline — details unavailable.",
  available: zh.value ? "可用" : "Available",
  unknown: zh.value ? "状态未知" : "Availability unknown",
  notInstalled: zh.value ? "未安装" : "Not installed",
  configured: zh.value ? "已配置" : "Configured",
  driver: zh.value ? "驱动" : "Driver",
}));

let disposed = false;
let epoch = 0;
const loading = ref(false);
const failed = ref(false);
const attempted = ref(false);

const instanceId = computed(() => props.instanceId?.trim() || props.store.data.remoteInstances[0]?.instanceId || runtime.config.defaultInstanceId || "local");
const engines = computed(() => (instanceId.value ? props.store.remoteAgentsFor(instanceId.value) : []));
const hasEngines = computed(() => engines.value.length > 0);

function agentState(agent: (typeof engines.value)[number]): string {
  if (agent.installed === "builtin" || agent.installed === "yes") return copy.value.available;
  if (agent.installed === "unknown") return copy.value.unknown;
  if (agent.configured === false) return copy.value.notInstalled;
  return copy.value.available;
}

async function load(): Promise<void> {
  const target = instanceId.value;
  if (!target) return;
  const current = ++epoch;
  loading.value = true;
  failed.value = false;
  try {
    const generated = await props.store.loadRemoteAgents(target);
    if (disposed || current !== epoch) return;
    props.store.data.remoteAgents[target] = generated;
  } catch {
    if (!disposed && current === epoch) failed.value = true;
  } finally {
    if (!disposed && current === epoch) {
      loading.value = false;
      attempted.value = true;
    }
  }
}

onMounted(() => { void load(); });
watch(engines, (next) => { if (next.length) attempted.value = true; }, { immediate: true });
watch(instanceId, (next, previous) => {
  if (disposed || !next) return;
  if (next === previous) return;
  void load();
});
onBeforeUnmount(() => { disposed = true; epoch += 1; });
</script>

<template>
  <section class="settings-card" data-test="engines-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="engines-manage" @click="emit('open-agents', instanceId)">{{ copy.openAgents }}</UiButton>
    </div>
    <p v-if="loading && !hasEngines" class="settings-note" data-test="engines-loading">{{ copy.loading }}</p>
    <ul v-else-if="hasEngines" class="settings-list engine-grid">
      <li v-for="agent in engines" :key="agent.name" class="settings-row" :data-test="`engine-row-${agent.name}`">
        <span class="flex min-w-0 items-center gap-2">
          <AgentIcon :driver="agent.driver || agent.name" :size="18" class="shrink-0" />
          <span class="min-w-0">
            <span class="block truncate text-sm text-fg" :title="agent.name">{{ agent.name }}</span>
            <span class="block truncate text-[11px] text-fg-muted">{{ copy.driver }} · {{ agent.driver || agent.name }}</span>
          </span>
        </span>
        <span class="flex shrink-0 whitespace-nowrap items-center gap-1.5 text-xs text-fg-muted">
          <Check v-if="agentState(agent) === copy.available" :size="13" class="text-accent-text" />
          {{ agentState(agent) }}
        </span>
      </li>
    </ul>
    <div v-else-if="failed" class="settings-inline-error" role="alert" data-test="engines-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="engines-retry" :disabled="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <p v-else-if="attempted" class="settings-note" data-test="engines-empty">{{ copy.empty }}</p>
    <p v-else class="settings-note">{{ copy.manageHint }}</p>
  </section>
</template>

<style scoped>
/* UI-076: compact card grid inside the settings card. The inner cards sit
   one surface step below the raised outer card (never nested framing), and
   stay static read-only surfaces — no pointer cursor, no hover repaint. */
.settings-list.engine-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
  padding: 12px 16px 16px;
  border-top: 1px solid var(--hairline);
}
.settings-list.engine-grid .settings-row {
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: none;
  padding: 10px 12px;
}
@media (max-width: 640px) {
  .settings-list.engine-grid {
    grid-template-columns: 1fr;
    gap: 8px;
    padding: 10px 12px 12px;
  }
}
</style>
