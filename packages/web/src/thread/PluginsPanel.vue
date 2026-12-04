<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { LoaderCircle, Puzzle, RefreshCw } from "lucide-vue-next";
import type { JsonValue, PluginManifest } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "./store";
import { useThreadStore } from "./store";
import {
  configFromSettings,
  pluginConfigFields,
  type PluginConfigField,
} from "./plugin-config";

const props = defineProps<{
  store?: ThreadEngine;
  instanceId?: string;
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const plugins = computed(() => store.data.plugins);
const loading = ref(false);
const error = ref<string | null>(null);
const savedId = ref<string | null>(null);
const busy = reactive<Record<string, boolean>>({});
const drafts = reactive<Record<string, Record<string, JsonValue>>>({});
const jsonDrafts = reactive<Record<string, string>>({});

function settingKey(plugin: PluginManifest): string {
  return `plugin.${plugin.id}`;
}

function jsonKey(plugin: PluginManifest, field: PluginConfigField): string {
  return `${plugin.id}:${field.key}`;
}

function ensureDraft(plugin: PluginManifest): Record<string, JsonValue> {
  drafts[plugin.id] ??= {};
  return drafts[plugin.id];
}

function fieldValue(plugin: PluginManifest, field: PluginConfigField): string | number | boolean {
  const value = ensureDraft(plugin)[field.key];
  if (field.type === "boolean") return Boolean(value);
  if (value === undefined || value === null) return "";
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : "";
}

function setField(plugin: PluginManifest, field: PluginConfigField, value: JsonValue): void {
  ensureDraft(plugin)[field.key] = value;
}

function fieldFromEvent(plugin: PluginManifest, field: PluginConfigField, event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  if (field.type === "boolean") {
    setField(plugin, field, (target as HTMLInputElement).checked);
  } else if (field.type === "number") {
    setField(plugin, field, target.value === "" ? null : Number(target.value));
  } else {
    setField(plugin, field, target.value);
  }
}

function setJsonDraft(plugin: PluginManifest, field: PluginConfigField, event: Event): void {
  jsonDrafts[jsonKey(plugin, field)] = (event.target as HTMLTextAreaElement).value;
}

function hydrateJsonDrafts(plugin: PluginManifest): void {
  const draft = ensureDraft(plugin);
  for (const field of pluginConfigFields(plugin)) {
    if (field.type !== "json") continue;
    const value = draft[field.key];
    jsonDrafts[jsonKey(plugin, field)] = value === undefined ? "" : JSON.stringify(value, null, 2);
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    const manifests = await store.listPlugins();
    for (const plugin of manifests) {
      ensureDraft(plugin);
      if (props.instanceId) {
        try {
          const value = await store.getSetting({
            scope: "instance",
            instanceId: props.instanceId,
            key: settingKey(plugin),
          });
          drafts[plugin.id] = configFromSettings(value);
        } catch {
          // An unset setting is the normal first-run state.
        }
      }
      hydrateJsonDrafts(plugin);
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}

async function toggle(plugin: PluginManifest): Promise<void> {
  busy[plugin.id] = true;
  error.value = null;
  try {
    await store.setPlugin(plugin.id, !plugin.enabled);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy[plugin.id] = false;
  }
}

function buildConfig(plugin: PluginManifest): JsonValue {
  const draft = ensureDraft(plugin);
  const config: Record<string, JsonValue> = {};
  for (const field of pluginConfigFields(plugin)) {
    if (field.type === "json") {
      const text = jsonDrafts[jsonKey(plugin, field)]?.trim() ?? "";
      config[field.key] = text ? JSON.parse(text) as JsonValue : null;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(draft, field.key)) {
      config[field.key] = draft[field.key];
    }
  }
  return config;
}

async function save(plugin: PluginManifest): Promise<void> {
  busy[plugin.id] = true;
  error.value = null;
  savedId.value = null;
  try {
    const config = buildConfig(plugin);
    await store.setPlugin(plugin.id, plugin.enabled, config);
    if (props.instanceId) {
      await store.updateSetting({
        scope: "instance",
        instanceId: props.instanceId,
        key: settingKey(plugin),
        value: config,
      });
    }
    savedId.value = plugin.id;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : JSON.stringify(cause);
  } finally {
    busy[plugin.id] = false;
  }
}

function extensionNames(plugin: PluginManifest): string[] {
  return plugin.rpcs
    .map((rpc) => rpc.name)
    .filter((name) => name.startsWith(`plugin.${plugin.id}.`));
}

onMounted(() => { void load(); });
</script>

<template>
  <section class="plugins-panel" data-test="plugins-panel">
    <header class="plugins-panel-header">
      <div>
        <p class="plugins-panel-eyebrow">Cordis Kernel</p>
        <h2 class="plugins-panel-title"><Puzzle :size="17" /> Building Blocks</h2>
      </div>
      <button type="button" class="plugins-panel-icon" data-test="plugins-refresh" aria-label="Refresh plugins" :disabled="loading" @click="load">
        <RefreshCw :size="16" :class="{ spinning: loading }" />
      </button>
    </header>

    <p v-if="error" class="plugins-panel-error" role="alert">{{ error }}</p>
    <p v-if="loading && plugins.length === 0" class="plugins-panel-empty">Loading plugins…</p>
    <p v-else-if="plugins.length === 0" class="plugins-panel-empty">No Cordis plugins loaded.</p>

    <article v-for="plugin in plugins" :key="plugin.id" class="plugin-card" :data-test="`plugin-card-${plugin.id}`">
      <header class="plugin-card-header">
        <div class="plugin-card-identity">
          <h3>{{ plugin.name }}</h3>
          <p><code>{{ plugin.id }}</code> · v{{ plugin.version }}</p>
        </div>
        <button
          type="button"
          role="switch"
          class="plugin-switch"
          :class="{ on: plugin.enabled }"
          :aria-checked="plugin.enabled"
          :aria-label="`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name}`"
          :data-test="`plugin-toggle-${plugin.id}`"
          :disabled="busy[plugin.id]"
          @click="toggle(plugin)"
        >
          <span />
        </button>
      </header>

      <div v-if="extensionNames(plugin).length" class="plugin-extensions" :data-test="`plugin-extensions-${plugin.id}`">
        <p>Registered capabilities</p>
        <ul>
          <li v-for="name in extensionNames(plugin)" :key="name"><code>{{ name }}</code></li>
        </ul>
      </div>

      <form v-if="pluginConfigFields(plugin).length" class="plugin-config" @submit.prevent="save(plugin)">
        <p class="plugin-config-title">Configuration</p>
        <label v-for="field in pluginConfigFields(plugin)" :key="field.key" class="plugin-field">
          <span>{{ field.label }}<em v-if="field.required">*</em></span>
          <template v-if="field.type === 'boolean'">
            <input
              type="checkbox"
              :checked="Boolean(fieldValue(plugin, field))"
              :data-test="`plugin-field-${plugin.id}-${field.key}`"
              @change="fieldFromEvent(plugin, field, $event)"
            />
          </template>
          <template v-else-if="field.type === 'enum'">
            <select :value="fieldValue(plugin, field)" :data-test="`plugin-field-${plugin.id}-${field.key}`" @change="fieldFromEvent(plugin, field, $event)">
              <option v-if="!field.required" value="">Default</option>
              <option v-for="option in field.options" :key="String(option)" :value="option">{{ option }}</option>
            </select>
          </template>
          <template v-else-if="field.type === 'number'">
            <input
              type="number"
              :value="fieldValue(plugin, field)"
              :data-test="`plugin-field-${plugin.id}-${field.key}`"
              @input="fieldFromEvent(plugin, field, $event)"
            />
          </template>
          <template v-else-if="field.type === 'json'">
            <textarea
              :value="jsonDrafts[jsonKey(plugin, field)]"
              rows="3"
              :data-test="`plugin-field-${plugin.id}-${field.key}`"
              placeholder="{ }"
              @input="setJsonDraft(plugin, field, $event)"
            />
          </template>
          <template v-else>
            <input
              type="text"
              :value="fieldValue(plugin, field)"
              :data-test="`plugin-field-${plugin.id}-${field.key}`"
              @input="fieldFromEvent(plugin, field, $event)"
            />
          </template>
          <small v-if="field.description">{{ field.description }}</small>
        </label>
        <div class="plugin-config-actions">
          <span v-if="savedId === plugin.id" class="plugin-saved" data-test="plugin-saved">Saved</span>
          <button type="submit" :data-test="`plugin-save-${plugin.id}`" :disabled="busy[plugin.id]">
            <LoaderCircle v-if="busy[plugin.id]" :size="14" class="spinning" />
            Save configuration
          </button>
        </div>
      </form>
      <p v-else class="plugin-no-config">This plugin declares no configuration schema.</p>
    </article>
  </section>
</template>

<style scoped>
.plugins-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding: 0.875rem;
  background: var(--surface);
}
.plugins-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.plugins-panel-eyebrow {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.plugins-panel-title {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0.0625rem 0 0;
  font-size: 1rem;
}
.plugins-panel-icon {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.plugins-panel-icon:hover {
  background: var(--bg);
  color: var(--fg);
}
.plugins-panel-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
  font-size: 0.75rem;
}
.plugins-panel-empty {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.plugin-card {
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  padding: 0.75rem;
}
.plugin-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.plugin-card-identity h3 {
  margin: 0;
  font-size: 0.875rem;
}
.plugin-card-identity p {
  margin: 0.125rem 0 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.plugin-switch {
  flex: none;
  position: relative;
  width: 2.125rem;
  height: 1.25rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  cursor: pointer;
  transition: background 160ms ease, border-color 160ms ease;
}
.plugin-switch span {
  position: absolute;
  top: 0.125rem;
  left: 0.125rem;
  width: 0.875rem;
  height: 0.875rem;
  border-radius: 999px;
  background: var(--fg-muted);
  transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), background 160ms ease;
}
.plugin-switch.on {
  background: var(--accent);
  border-color: var(--accent);
}
.plugin-switch.on span {
  transform: translateX(0.875rem);
  background: white;
}
.plugin-extensions {
  margin-top: 0.625rem;
  font-size: 0.6875rem;
  color: var(--fg-muted);
}
.plugin-extensions p {
  margin: 0 0 0.25rem;
}
.plugin-extensions ul {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  list-style: none;
  margin: 0;
  padding: 0;
}
.plugin-extensions li {
  border-radius: 0.25rem;
  background: var(--surface);
  padding: 0.0625rem 0.3125rem;
  color: var(--fg);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.plugin-config {
  display: grid;
  gap: 0.5rem;
  margin-top: 0.75rem;
  padding-top: 0.625rem;
  border-top: 1px solid var(--border);
}
.plugin-config-title {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.plugin-field {
  display: grid;
  gap: 0.1875rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.plugin-field > span {
  font-weight: 600;
}
.plugin-field em {
  margin-left: 0.125rem;
  color: var(--danger);
  font-style: normal;
}
.plugin-field input:not([type="checkbox"]),
.plugin-field select,
.plugin-field textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.3125rem 0.4375rem;
  font: inherit;
  font-size: 0.75rem;
}
.plugin-field textarea {
  resize: vertical;
  font-family: var(--font-mono, monospace);
}
.plugin-field input[type="checkbox"] {
  justify-self: start;
}
.plugin-field small {
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.plugin-config-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
}
.plugin-config-actions button {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.3125rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.plugin-config-actions button:disabled {
  cursor: wait;
  opacity: 0.6;
}
.plugin-saved {
  color: var(--success);
  font-size: 0.6875rem;
}
.plugin-no-config {
  margin: 0.625rem 0 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .plugin-switch, .plugin-switch span { transition: none; }
}
</style>
