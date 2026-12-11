<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from "vue";
import { ChevronDown } from "lucide-vue-next";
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
  /** Folded card: one header row (name + live status), body only after expanding. */
  collapsible?: boolean;
  /** Live status line shown under the name while folded. */
  summary?: string;
  /** When provided, the parent owns open state (single-open accordion). */
  open?: boolean;
}>();

const emit = defineEmits<{ "update:open": [value: boolean] }>();

const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const mountEl = shallowRef<HTMLElement | null>(null) as Ref<HTMLElement | null>;
let stop: (() => void) | undefined;
// Mounted-then-hidden: the body mounts on first open and is only hidden
// (v-show) afterwards, so unsubmitted input inside it survives folding.
// It is never rendered before the first open, keeping first paint light.
const hasMounted = ref(false);

function render(force = false): void {
  if (props.collapsible && !hasMounted.value && !isOpen.value) return;
  if (hasMounted.value && !force) return;
  stop?.();
  stop = undefined;
  const el = mountEl.value;
  if (!host || !el) return;
  stop = host.renderSettingsSection(props.section, el, props.context);
  hasMounted.value = true;
}

const localOpen = ref(false);
const isOpen = computed(() => (props.collapsible ? (props.open ?? localOpen.value) : true));
function toggle(): void {
  const next = !isOpen.value;
  localOpen.value = next;
  emit("update:open", next);
}

onMounted(() => render());

// First open mounts; closing after that only hides (handled by v-show in
// the template) — render() is a no-op for an already-mounted body.
watch(isOpen, () => { void render(); });

watch(
  () => [props.section, props.contextKey, host?.revision.value] as const,
  () => render(true),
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
    <template v-if="collapsible">
      <button
        type="button"
        class="settings-fold-head"
        :data-test="`settings-section-${section.id}-toggle`"
        :aria-expanded="isOpen"
        :aria-controls="`settings-section-${section.id}-body`"
        @click="toggle"
      >
        <span class="min-w-0 flex-1 text-left">
          <span class="block truncate text-sm font-semibold text-fg" :title="section.label">{{ section.label }}</span>
          <span
            v-if="summary"
            class="mt-0.5 block truncate text-xs text-fg-muted"
            :data-test="`settings-section-${section.id}-summary`"
          >{{ summary }}</span>
        </span>
        <ChevronDown :size="16" class="settings-fold-chevron" :class="{ open: isOpen }" aria-hidden="true" />
      </button>
      <div
        v-show="isOpen"
        :id="`settings-section-${section.id}-body`"
        class="settings-fold-body"
      >
        <p v-if="section.description" class="px-4 pb-1 pt-3 text-xs text-fg-muted">{{ section.description }}</p>
        <div ref="mountEl" class="settings-section-mount" />
      </div>
    </template>
    <template v-else>
      <div class="px-4 pb-1 pt-3">
        <h2 class="truncate text-sm font-semibold text-fg" :title="section.label">{{ section.label }}</h2>
        <p v-if="section.description" class="mt-0.5 text-xs text-fg-muted">{{ section.description }}</p>
      </div>
      <div ref="mountEl" class="settings-section-mount" />
    </template>
  </section>
</template>

<style scoped>
.settings-fold-head {
  display: flex; width: 100%; min-width: 0; align-items: center; gap: 0.75rem;
  padding: 0.75rem 1rem; border: 0; background: transparent; color: inherit;
  font: inherit; text-align: left; cursor: pointer;
}
.settings-fold-head:hover { background: var(--fill-hover); }
.settings-fold-head:focus-visible { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; }
.settings-fold-chevron { flex: none; color: var(--fg-muted); transition: transform var(--dur-fast, 120ms) var(--ease, ease); }
.settings-fold-chevron.open { transform: rotate(180deg); }
.settings-fold-body { min-width: 0; animation: settings-fold-in var(--dur-fast, 120ms) var(--ease, ease); }
@keyframes settings-fold-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
@media (pointer: coarse) {
  .settings-fold-head { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .settings-fold-chevron { transition: none; }
  .settings-fold-body { animation: none; }
}
</style>
