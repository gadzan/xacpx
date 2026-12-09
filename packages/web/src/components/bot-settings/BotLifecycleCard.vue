<script setup lang="ts">
import { Power, Trash2 } from "lucide-vue-next";
import { botSettingsText } from "./labels";

const props = defineProps<{ disabled: boolean; busy: boolean; locale?: string }>();
const emit = defineEmits<{ toggle: []; remove: [] }>();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);
</script>

<template>
  <section class="bot-settings-card bot-settings-lifecycle" data-test="bot-settings-lifecycle">
    <header><h3>{{ text("lifecycle") }}</h3></header>
    <p class="bot-settings-hint">{{ text("lifecycleHint") }}</p>
    <button type="button" class="bot-settings-button" data-test="bot-edit-disable" :disabled="busy" @click="emit('toggle')">
      <Power :size="15" aria-hidden="true" />{{ disabled ? text("enable") : text("disable") }}
    </button>
    <button type="button" class="bot-settings-button is-danger" data-test="bot-edit-remove" :disabled="busy" @click="emit('remove')">
      <Trash2 :size="15" aria-hidden="true" />{{ text("delete") }}
    </button>
  </section>
</template>
