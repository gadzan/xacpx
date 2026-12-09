<script setup lang="ts">
import type { ThreadRuntimeModels } from "../../thread/store";
import { useI18n } from "vue-i18n";
import AgentPicker, { type AgentOption } from "../AgentPicker.vue";
import ModelPicker from "../ModelPicker.vue";
import { botSettingsText } from "./labels";

const props = defineProps<{
  agents: AgentOption[];
  models: ThreadRuntimeModels;
  efforts: string[];
  loadingAgents: boolean;
  loadingModels: boolean;
  refreshing: boolean;
  locale?: string;
}>();
const agent = defineModel<string>("agent", { required: true });
const model = defineModel<string>("model", { required: true });
const effort = defineModel<string>("effort", { required: true });
const emit = defineEmits<{
  agent: [];
  change: [];
  refresh: [];
}>();
const { t } = useI18n();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);
</script>

<template>
  <div class="bot-settings-subpage" data-test="bot-settings-model">
    <div class="bot-settings-field">
      <span>{{ text("modelSummary") }}</span>
      <AgentPicker
        v-model="agent"
        :agents="agents"
        :loading="loadingAgents"
        data-test="bot-edit-agent"
        :locale="locale"
        @update:model-value="emit('agent')"
      />
    </div>
    <div class="bot-settings-field">
      <span>{{ t("bot.fields.model") }}</span>
      <ModelPicker
        v-model="model"
        :models="models"
        :loading="loadingModels"
        :refreshing="refreshing"
        :disabled="!agent"
        data-test="bot-edit-model"
        :locale="locale"
        @update:model-value="emit('change')"
        @refresh="emit('refresh')"
      />
    </div>
    <label v-if="efforts.length" class="bot-settings-field">
      <span>{{ t("bot.fields.effort") }}</span>
      <select v-model="effort" data-test="bot-edit-effort" @change="emit('change')">
        <option value="">{{ t("bot.fields.effortDefault") }}</option>
        <option v-for="value in efforts" :key="value" :value="value">{{ value }}</option>
      </select>
    </label>
  </div>
</template>
