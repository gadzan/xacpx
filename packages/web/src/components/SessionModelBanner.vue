<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, Cpu, Gauge, Server } from "lucide-vue-next";

const props = defineProps<{
  agent?: string;
  driver?: string | null;
  model?: string;
  effort?: string;
  instanceName?: string;
  threadTitle?: string;
}>();
const { t } = useI18n();
const modelLabel = computed(() => props.model || t("capability.defaultModel"));
const agentLabel = computed(() => props.agent || props.driver || t("session.thisAgent"));
</script>

<template>
  <div class="session-model-banner" data-test="session-model-banner">
    <span v-if="threadTitle" class="session-model-title" :title="threadTitle">{{ threadTitle }}</span>
    <span class="session-model-pill" data-test="session-model-agent"><Bot :size="11" />{{ agentLabel }}</span>
    <span v-if="driver && driver !== agentLabel" class="session-model-pill" data-test="session-model-driver"><Cpu :size="11" />{{ driver }}</span>
    <span class="session-model-pill" data-test="session-model-model"><Gauge :size="11" />{{ modelLabel }}</span>
    <span v-if="effort" class="session-model-pill" data-test="session-model-effort">{{ effort }}</span>
    <span v-if="instanceName" class="session-model-pill" data-test="session-model-machine"><Server :size="11" />{{ instanceName }}</span>
  </div>
</template>

<style scoped>
.session-model-banner { display: flex; min-width: 0; align-items: center; gap: .375rem; overflow-x: auto; padding: .375rem .75rem 0; color: var(--fg-muted); font-size: .6875rem; scrollbar-width: none; }
.session-model-banner::-webkit-scrollbar { display: none; }
.session-model-title { min-width: 0; max-width: 14rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); font-weight: 600; }
.session-model-pill { display: inline-flex; flex: none; align-items: center; gap: .25rem; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: rgb(var(--c-bg) / .6); padding: .125rem .45rem; white-space: nowrap; }
@media (max-width: 767px) { .session-model-banner { padding-inline: .5rem; } .session-model-title { max-width: 9rem; } }
</style>
