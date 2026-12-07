<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Brain, ChevronDown, ChevronRight } from "lucide-vue-next";

const props = withDefaults(defineProps<{
  reasoning: string;
  defaultOpen?: boolean;
  streaming?: boolean;
  expanded?: boolean;
}>(), { defaultOpen: false, streaming: false, expanded: undefined });
const emit = defineEmits<{ toggle: [] }>();
const { t } = useI18n();
const localOpen = ref(props.defaultOpen);
const open = computed(() => props.expanded ?? localOpen.value);
function toggle(): void {
  if (props.expanded !== undefined) emit("toggle");
  else localOpen.value = !localOpen.value;
}
</script>

<template>
  <div class="text-xs">
    <button
      type="button"
      data-test="reasoning-toggle"
      class="group flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 -mx-1.5 text-left text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg"
      @click="toggle"
    >
      <Brain :size="13" class="shrink-0 transition-colors" :class="streaming ? 'text-accent' : 'text-fg-muted group-hover:text-fg'" />
      <span class="font-medium transition-colors" :class="streaming ? 'shimmer-text text-accent-text' : ''">{{ streaming ? t("reasoning.reasoningStreaming") : t("reasoning.reasoning") }}</span>
      <span v-if="streaming" data-test="reasoning-shimmer" class="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent motion-reduce:animate-none" aria-hidden="true" />
      <ChevronDown v-if="open" :size="12" class="ml-auto shrink-0 opacity-60" />
      <ChevronRight v-else :size="12" class="ml-auto shrink-0 opacity-40" />
    </button>
    <p v-if="open" data-test="reasoning-body" class="my-1 whitespace-pre-wrap border-l-2 border-hairline py-0.5 pl-3 text-ui leading-relaxed text-fg-muted">
      {{ reasoning }}
    </p>
  </div>
</template>
