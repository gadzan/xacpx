<script setup lang="ts">
import { Plus, Trash2 } from "lucide-vue-next";
import { ref } from "vue";
import { botSettingsText } from "./labels";

const props = defineProps<{ locale?: string }>();
const instructions = defineModel<string>("instructions", { required: true });
const starters = defineModel<string[]>("starters", { required: true });
const emit = defineEmits<{
  text: [];
  instant: [];
  blur: [];
  composing: [active: boolean];
}>();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);
const draft = ref("");

function setStarter(index: number, value: string): void {
  const next = [...starters.value];
  next[index] = value;
  starters.value = next;
  emit("text");
}

function addStarter(): void {
  const value = draft.value.trim();
  if (!value || starters.value.length >= 6) return;
  starters.value = [...starters.value, value];
  draft.value = "";
  emit("instant");
}

function removeStarter(index: number): void {
  starters.value = starters.value.filter((_, current) => current !== index);
  emit("instant");
}

function onCompositionEnd(): void {
  emit("composing", false);
  emit("text");
}

function onDraftEnter(event: KeyboardEvent): void {
  if (event.isComposing) return;
  event.preventDefault();
  addStarter();
}
</script>

<template>
  <div class="bot-settings-subpage" data-test="bot-settings-personality">
    <label class="bot-settings-field">
      <span>{{ text("personality") }}</span>
      <textarea
        v-model="instructions"
        class="bot-settings-instructions"
        data-test="bot-edit-instructions"
        rows="8"
        @input="emit('text')"
        @blur="emit('blur')"
        @compositionstart="emit('composing', true)"
        @compositionend="onCompositionEnd"
      />
      <small>{{ text("instructionsHint") }}</small>
    </label>

    <section class="bot-settings-card" data-test="bot-edit-starters">
      <header>
        <h3>{{ text("starters") }}</h3>
        <span>{{ starters.length }}/6</span>
      </header>
      <p class="bot-settings-hint">{{ text("startersHint") }}</p>
      <div v-for="(_, index) in starters" :key="index" class="bot-settings-starter-row">
        <textarea
          :value="starters[index]"
          rows="2"
          :aria-label="`${text('starters')} ${index + 1}`"
          data-test="bot-starter-item"
          @input="setStarter(index, ($event.target as HTMLTextAreaElement).value)"
          @blur="emit('blur')"
          @compositionstart="emit('composing', true)"
          @compositionend="onCompositionEnd"
        />
        <button type="button" data-test="bot-starter-remove" :aria-label="text('removeStarter')" @click="removeStarter(index)">
          <Trash2 :size="15" aria-hidden="true" />
        </button>
      </div>
      <div v-if="starters.length < 6" class="bot-settings-starter-row is-new">
        <textarea
          v-model="draft"
          rows="2"
          :placeholder="text('starterPlaceholder')"
          :aria-label="text('addStarter')"
          data-test="bot-starter-new"
          @compositionstart="emit('composing', true)"
          @compositionend="onCompositionEnd"
          @keydown.enter.exact="onDraftEnter"
        />
        <button type="button" data-test="bot-starter-add" :disabled="!draft.trim()" :aria-label="text('addStarter')" @click="addStarter">
          <Plus :size="16" aria-hidden="true" />
        </button>
      </div>
      <p v-else class="bot-settings-hint">{{ text("starterLimit") }}</p>
    </section>
  </div>
</template>
