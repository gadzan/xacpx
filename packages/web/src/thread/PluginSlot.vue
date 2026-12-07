<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { PLUGIN_UI_HOST_KEY, type PluginRenderContext, type PluginUIHost, type WorkbenchState } from "./plugin-ui";
import type { ThreadScope } from "./store";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

type SlotContext = {
  scope?: ThreadScope;
  thread?: unknown;
  event?: ThreadEvent;
  state?: WorkbenchState;
  [key: string]: unknown;
};

const props = defineProps<{
  name: string;
  context?: SlotContext;
  /** Extra reactive signature. It is combined with the default context key. */
  contextKey?: string;
  message?: boolean;
  /** Hide the native fallback when a plugin overrides this slot. */
  replace?: boolean;
}>();

const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const native = ref<HTMLElement | null>(null);
const extensions = ref<HTMLElement | null>(null);
let stop: (() => void) | undefined;
const overridden = computed(() => {
  void host?.revision.value;
  return host?.hasOverride(props.name, props.message) ?? false;
});
const unmountFallbackWhenOverridden = computed(() => props.replace === true || props.name === "home.empty");
const autoContextKey = computed(() => {
  const context = props.context;
  return [
    context?.scope?.instanceId,
    context?.scope?.threadId,
    context?.event?.id,
    context?.state?.activeView,
    context?.state?.locale,
    context?.state?.theme,
    (context?.thread as { revision?: number } | undefined)?.revision,
    context?.disabled,
    context?.streaming,
  ].join(":");
});
const contextKey = computed(() => [autoContextKey.value, props.contextKey ?? ""].join("|"));
const renderContext = computed<PluginRenderContext>(() => ({
  ...(props.context ?? {}),
  state: props.context?.state ?? host?.getState() ?? {
    safeMode: false,
    activeScope: null,
    activeView: null,
    locale: "en",
    theme: "dark",
  },
}));

function render(): void {
  stop?.();
  stop = undefined;
  if (!host || !extensions.value) return;
  stop = host.render(props.message ? "message" : "slot", props.name, extensions.value, renderContext.value);
}

watch([() => host?.revision.value, () => props.name, () => props.message, contextKey], render, { immediate: true, flush: "post" });
onMounted(() => { void nextTick(render); });
onBeforeUnmount(() => { stop?.(); });
</script>

<template>
  <div class="plugin-slot" :data-plugin-slot="name">
    <div v-if="!unmountFallbackWhenOverridden || !overridden" ref="native" class="plugin-slot-native" v-show="!overridden"><slot /></div>
    <div ref="extensions" class="plugin-slot-extensions" />
  </div>
</template>

<style scoped>
.plugin-slot {
  display: contents;
}
.plugin-slot-native,
.plugin-slot-extensions {
  display: contents;
}
</style>

<style>
.plugin-slot[data-plugin-slot="home.empty"] > .plugin-slot-extensions > .xacpx-plugin-mount {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.xacpx-plugin-error {
  display: grid;
  gap: 0.375rem;
  max-width: 32rem;
  margin: 0.375rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid color-mix(in srgb, var(--danger) 45%, var(--border));
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
}
.xacpx-plugin-error details {
  color: var(--fg-muted);
}
.xacpx-plugin-error pre {
  max-height: 8rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.6875rem;
}
.xacpx-plugin-error > div {
  display: flex;
  gap: 0.375rem;
}
.xacpx-plugin-error button {
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.25rem 0.5rem;
  font: inherit;
  cursor: pointer;
}
</style>
