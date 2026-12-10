<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from "vue";
import {
  PLUGIN_UI_HOST_KEY,
  type PluginRenderContext,
  type PluginUIHost,
  type SettingsSectionEntry,
} from "../../thread/plugin-ui";
import { inject } from "vue";

const props = defineProps<{
  section: SettingsSectionEntry;
  context: PluginRenderContext;
  contextKey?: string;
}>();

const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const mountEl = shallowRef<HTMLElement | null>(null) as Ref<HTMLElement | null>;
let stop: (() => void) | undefined;

function render(): void {
  stop?.();
  stop = undefined;
  const el = mountEl.value;
  if (!host || !el) return;
  stop = host.renderSettingsSection(props.section, el, props.context);
}

onMounted(render);

watch(
  () => [props.section, props.contextKey, host?.revision.value] as const,
  render,
  { flush: "post" },
);

onBeforeUnmount(() => {
  stop?.();
  stop = undefined;
});
</script>

<template>
  <section
    class="settings-card"
    :data-test="`settings-section-${section.id}`"
    :data-plugin="section.pluginId"
  >
    <div class="px-4 pb-1 pt-3">
      <h2 class="truncate text-sm font-semibold text-fg" :title="section.label">{{ section.label }}</h2>
      <p v-if="section.description" class="mt-0.5 text-xs text-fg-muted">{{ section.description }}</p>
    </div>
    <div ref="mountEl" class="settings-section-mount" />
  </section>
</template>
