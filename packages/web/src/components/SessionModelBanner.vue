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
    <span class="session-model-pill" data-test="session-model-agent" :title="agentLabel"><Bot :size="12" aria-hidden="true" /><span>{{ agentLabel }}</span></span>
    <span v-if="driver && driver !== agentLabel" class="session-model-pill" data-test="session-model-driver" :title="driver"><Cpu :size="12" aria-hidden="true" /><span>{{ driver }}</span></span>
    <span class="session-model-pill is-model" data-test="session-model-model" :title="modelLabel"><Gauge :size="12" aria-hidden="true" /><span>{{ modelLabel }}</span></span>
    <span v-if="effort" class="session-model-pill" data-test="session-model-effort" :title="effort"><span>{{ effort }}</span></span>
    <span v-if="instanceName" class="session-model-pill" data-test="session-model-machine" :title="instanceName"><Server :size="12" aria-hidden="true" /><span>{{ instanceName }}</span></span>
  </div>
</template>

<style scoped>
.session-model-banner { display: flex; flex-wrap: wrap; min-width: 0; align-items: center; gap: .25rem .375rem; padding: .375rem .75rem 0; color: var(--fg-muted); font-size: .6875rem; }
.session-model-title { min-width: 0; max-width: min(100%, 14rem); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); font-weight: 600; }
.session-model-pill { display: inline-flex; min-width: 0; max-width: min(100%, 20rem); align-items: center; gap: .25rem; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: var(--fill-track); padding: .1875rem .5rem; }
.session-model-pill > svg { flex: none; }
.session-model-pill > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-model-pill.is-model { background: var(--accent-soft); color: rgb(var(--c-accent-text)); }
@media (max-width: 767px) { .session-model-banner { padding-inline: .5rem; } }
</style>
