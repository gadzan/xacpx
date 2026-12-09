<script setup lang="ts">
import type { BotAvatarConfig } from "../../lib/bot-avatar/types";
import type { BotAvatarState } from "../../lib/bot-avatar-state";
import BotAvatarEditor from "../BotAvatarEditor.vue";
import { botSettingsText } from "./labels";

const props = defineProps<{
  driver?: string | null;
  locale?: string;
  nameError?: boolean;
  previewState: BotAvatarState;
}>();
const name = defineModel<string>("name", { required: true });
const persona = defineModel<string>("persona", { required: true });
const avatar = defineModel<BotAvatarConfig | undefined>("avatar");
const emit = defineEmits<{
  text: [];
  instant: [];
  blur: [];
  composing: [active: boolean];
  "update:previewState": [value: BotAvatarState];
}>();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);

function onCompositionEnd(): void {
  emit("composing", false);
  emit("text");
}
</script>

<template>
  <div class="bot-settings-subpage" data-test="bot-settings-profile">
    <div class="bot-settings-avatar" data-test="bot-edit-avatar">
      <BotAvatarEditor
        v-model="avatar"
        :driver="driver"
        :name="name"
        :preview-state="previewState"
        @update:model-value="emit('instant')"
        @update:preview-state="emit('update:previewState', $event)"
      />
    </div>
    <label class="bot-settings-field">
      <span>{{ text("profile") }}</span>
      <input
        v-model="name"
        data-test="bot-edit-name"
        maxlength="500"
        :aria-invalid="nameError || undefined"
        :placeholder="text('profile')"
        @input="emit('text')"
        @blur="emit('blur')"
        @compositionstart="emit('composing', true)"
        @compositionend="onCompositionEnd"
      />
      <small :class="{ 'is-error': nameError }" :role="nameError ? 'alert' : undefined" data-test="bot-edit-name-error">
        {{ nameError ? text("nameRequired") : text("nameHint") }}
      </small>
    </label>
    <label class="bot-settings-field">
      <span>{{ text("profileSummary") }}</span>
      <textarea
        v-model="persona"
        data-test="bot-edit-persona"
        rows="3"
        @input="emit('text')"
        @blur="emit('blur')"
        @compositionstart="emit('composing', true)"
        @compositionend="onCompositionEnd"
      />
      <small>{{ text("descriptionHint") }}</small>
    </label>
  </div>
</template>
