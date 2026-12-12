<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import { useLocaleStore } from "../../stores/locale";
import type { ThreadEngine } from "../../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { inject } from "vue";
import UiButton from "../UiButton.vue";
import UiSwitch from "../UiSwitch.vue";

const props = defineProps<{ store: ThreadEngine }>();
const locale = useLocaleStore();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const zh = computed(() => locale.locale.startsWith("zh"));

const copy = computed(() => ({
  title: zh.value ? "插件与扩展" : "Plugins & extensions",
  hint: zh.value
    ? "官方与三方插件平等管理：启停立即生效，失败自动回滚。"
    : "Official and third-party plugins share one registry: toggles apply instantly and roll back on failure.",
  loading: zh.value ? "加载中…" : "Loading…",
  failed: zh.value ? "无法加载插件列表。" : "Could not load plugins.",
  retry: zh.value ? "重试" : "Retry",
  empty: zh.value ? "还没有已安装的插件。" : "No plugins are installed yet.",
  enabled: zh.value ? "已启用" : "Enabled",
  disabled: zh.value ? "已停用" : "Disabled",
  loadFailed: zh.value ? "加载失败" : "Load failed",
  failedApply: zh.value ? "开关没有生效，请重试。" : "The toggle did not apply. Try again.",
  rpc: zh.value ? "项能力" : "capabilities",
  builtin: zh.value ? "内核内置" : "Built-in",
  web: zh.value ? "Web UI" : "Web UI",
  external: zh.value ? "外部插件" : "External",
  version: zh.value ? "版本" : "Version",
}));

const BUILTIN_PLUGIN_IDS = new Set([
  "plugin-router",
  "plugin-persona-bot",
  "plugin-memory",
  "plugin-group",
  "plugin-topic",
]);

let disposed = false;
let epoch = 0;
const loading = ref(false);
const failed = ref(false);
const busy = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});

const plugins = computed(() => [...(Array.isArray(props.store.data.plugins) ? props.store.data.plugins : [])].sort((a, b) =>
  a.enabled === b.enabled ? a.name.localeCompare(b.name) : a.enabled ? -1 : 1));

function sourceLabel(plugin: PluginManifest): string {
  if (BUILTIN_PLUGIN_IDS.has(plugin.id)) return copy.value.builtin;
  return (plugin as WebPluginManifest).webAssetUrl ? copy.value.web : copy.value.external;
}

function statusLabel(plugin: PluginManifest): string {
  if ((plugin as WebPluginManifest).loadError) return copy.value.loadFailed;
  return plugin.enabled ? copy.value.enabled : copy.value.disabled;
}

async function load(): Promise<void> {
  const current = ++epoch;
  loading.value = true;
  failed.value = false;
  try {
    await props.store.listPlugins();
  } catch {
    if (!disposed && current === epoch) failed.value = true;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

async function toggle(plugin: PluginManifest): Promise<void> {
  if (busy[plugin.id]) return;
  const previous = plugin.enabled;
  busy[plugin.id] = true;
  delete errors[plugin.id];
  try {
    const next = await props.store.setPlugin(plugin.id, !previous);
    if (disposed) return;
    if (next.enabled !== !previous) plugin.enabled = previous;
    try {
      await host?.refresh();
    } catch {
      // The toggle already applied; a stale web surface refreshes on reconnect.
    }
  } catch {
    if (disposed) return;
    plugin.enabled = previous;
    errors[plugin.id] = copy.value.failedApply;
  } finally {
    if (!disposed) busy[plugin.id] = false;
  }
}

onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
</script>

<template>
  <section class="settings-card" data-test="plugins-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="plugins-refresh" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <p v-if="loading && !plugins.length" class="settings-note" data-test="plugins-loading">{{ copy.loading }}</p>
    <!-- A failed manual refresh keeps the rows already on screen and
         says so in place: `failed` must render alongside the list, not
         only in the empty branch below, or a quiet list reads as a
         successful refresh. -->
    <div v-if="failed && plugins.length" class="settings-inline-error" role="alert" data-test="plugins-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="plugins-retry" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <ul v-if="plugins.length" class="settings-list">
      <li v-for="plugin in plugins" :key="plugin.id" class="settings-row" :data-test="`plugin-row-${plugin.id}`">
        <span class="min-w-0">
          <span class="block truncate text-sm text-fg" :title="plugin.name">{{ plugin.name }}</span>
          <span class="block truncate text-[11px] text-fg-muted">
            {{ sourceLabel(plugin) }} · {{ copy.version }} {{ plugin.version }} · {{ plugin.rpcs.length }} {{ copy.rpc }} · {{ statusLabel(plugin) }}
          </span>
          <span v-if="errors[plugin.id]" role="alert" class="mt-0.5 block text-xs text-danger-text" :data-test="`plugin-error-${plugin.id}`">{{ errors[plugin.id] }}</span>
        </span>
        <UiSwitch
          :test-id="`plugin-toggle-${plugin.id}`"
          :checked="plugin.enabled"
          :label="plugin.name"
          :busy="busy[plugin.id]"
          :disabled="busy[plugin.id] || Boolean((plugin as WebPluginManifest).loadError)"
          @toggle="toggle(plugin)"
        />
      </li>
    </ul>
    <div v-else-if="failed" class="settings-inline-error" role="alert" data-test="plugins-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="plugins-retry" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <p v-else class="settings-note" data-test="plugins-empty">{{ copy.empty }}</p>
  </section>
</template>
