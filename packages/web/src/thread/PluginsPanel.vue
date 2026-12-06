<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { Code2, Download, ExternalLink, FolderOpen, Globe2, LoaderCircle, Puzzle, RefreshCw, RotateCcw, RotateCw, Sparkles, Trash2 } from "lucide-vue-next";
import type { JsonValue, PluginManifest } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "./store";
import { useThreadStore } from "./store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WebPluginManifest } from "./plugin-ui";
import { configFromSettings, pluginConfigFields, type PluginConfigField } from "./plugin-config";
import { createXacpxClient, type XacpxClient, type XacpxInstance, type XacpxWebShellStatus } from "../sdk/xacpx-client";
import { i18n } from "../i18n";

const props = defineProps<{
  store?: ThreadEngine;
  instanceId?: string;
  webShellEnabled?: boolean;
  hostMode?: "local" | "relay";
  authToken?: string;
}>();
const BUILTIN_PLUGIN_IDS = new Set([
  "plugin-router",
  "plugin-persona-bot",
  "plugin-memory",
  "plugin-group",
  "plugin-topic",
]);
function isBuiltinPlugin(pluginId: string): boolean { return BUILTIN_PLUGIN_IDS.has(pluginId); }
const emit = defineEmits<{ createWithAgent: []; createWebShellWithAgent: [] }>();
const store: ThreadEngine = props.store ?? useThreadStore();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const plugins = computed(() => store.data.plugins as WebPluginManifest[]);
const tab = ref<"installed" | "market" | "local" | "web-shell">("installed");
const loading = ref(false);
const catalogLoading = ref(false);
const error = ref<string | null>(null);
const savedId = ref<string | null>(null);
const busy = reactive<Record<string, boolean>>({});
const drafts = reactive<Record<string, Record<string, JsonValue>>>({});
const jsonDrafts = reactive<Record<string, string>>({});
const npmSpec = ref("");
const localPath = ref("");
const catalog = ref<Array<{ id?: string; name?: string; description?: string; version?: string; spec?: string }>>([]);
const shellLoading = ref(false);
const shellError = ref<string | null>(null);
const shellStatus = ref<XacpxWebShellStatus | null>(null);
const shellHostMode = ref<"local" | "relay">(props.hostMode ?? "local");
const shellDir = ref("");
const shellInstances = ref<XacpxInstance[]>([]);
const shellInstanceId = ref(props.instanceId ?? "");
const shellBusy = ref(false);
let shellClient: XacpxClient | null = null;

function settingKey(plugin: PluginManifest): string { return `plugin.${plugin.id}`; }
function jsonKey(plugin: PluginManifest, field: PluginConfigField): string { return `${plugin.id}:${field.key}`; }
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
function setField(plugin: PluginManifest, field: PluginConfigField, value: JsonValue): void { ensureDraft(plugin)[field.key] = value; }
function fieldFromEvent(plugin: PluginManifest, field: PluginConfigField, event: Event): void {
  const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  if (field.type === "boolean") setField(plugin, field, (target as HTMLInputElement).checked);
  else if (field.type === "number") setField(plugin, field, target.value === "" ? null : Number(target.value));
  else setField(plugin, field, target.value);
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
async function loadCatalog(): Promise<void> {
  catalogLoading.value = true;
  try {
    const result = await store.rpc<{ plugins?: typeof catalog.value; catalog?: typeof catalog.value } | typeof catalog.value>("plugin.market.catalog", {});
    catalog.value = Array.isArray(result) ? result : result.plugins ?? result.catalog ?? [];
  } catch {
    catalog.value = [];
  } finally {
    catalogLoading.value = false;
  }
}
async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  savedId.value = null;
  for (const key of Object.keys(drafts)) delete drafts[key];
  for (const key of Object.keys(jsonDrafts)) delete jsonDrafts[key];
  try {
    const manifests = await store.listPlugins();
    for (const plugin of manifests) {
      ensureDraft(plugin);
      if (props.instanceId) {
        try {
          const value = await store.getSetting({ scope: "instance", instanceId: props.instanceId, key: settingKey(plugin) });
          drafts[plugin.id] = configFromSettings(value);
        } catch { /* An unset setting is the normal first-run state. */ }
      }
      hydrateJsonDrafts(plugin);
    }
    await loadCatalog();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}
async function refreshHost(): Promise<void> { await host?.refresh(); }
async function toggle(plugin: PluginManifest): Promise<void> {
  busy[plugin.id] = true;
  error.value = null;
  try {
    await store.setPlugin(plugin.id, !plugin.enabled);
    await refreshHost();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally { busy[plugin.id] = false; }
}
function buildConfig(plugin: PluginManifest): JsonValue {
  const draft = ensureDraft(plugin);
  const config: Record<string, JsonValue> = {};
  for (const field of pluginConfigFields(plugin)) {
    if (field.type === "json") {
      if (!Object.prototype.hasOwnProperty.call(draft, field.key)) continue;
      const text = jsonDrafts[jsonKey(plugin, field)]?.trim() ?? "";
      config[field.key] = text ? JSON.parse(text) as JsonValue : null;
    } else if (Object.prototype.hasOwnProperty.call(draft, field.key)) {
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
    if (props.instanceId) await store.updateSetting({ scope: "instance", instanceId: props.instanceId, key: settingKey(plugin), value: config });
    savedId.value = plugin.id;
    await refreshHost();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : JSON.stringify(cause);
  } finally { busy[plugin.id] = false; }
}
async function reload(plugin: PluginManifest): Promise<void> {
  busy[plugin.id] = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.reload", { pluginId: plugin.id });
    await load();
    await refreshHost();
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy[plugin.id] = false; }
}
async function uninstall(plugin: PluginManifest): Promise<void> {
  busy[plugin.id] = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.uninstall", { pluginId: plugin.id });
    await load();
    await refreshHost();
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy[plugin.id] = false; }
}
async function installNpm(spec: string): Promise<void> {
  const value = spec.trim();
  if (!value) return;
  busy.market = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.install", { kind: "npm", spec: value });
    npmSpec.value = "";
    await load();
    await refreshHost();
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.market = false; }
}
async function installLocal(): Promise<void> {
  const path = localPath.value.trim();
  if (!path) return;
  busy.local = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.install", { kind: "local", path });
    localPath.value = "";
    await load();
    await refreshHost();
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.local = false; }
}
function extensionNames(plugin: PluginManifest): string[] {
  return plugin.rpcs.map((rpc) => rpc.name).filter((name) => name.startsWith(`plugin.${plugin.id}.`));
}
function marketSpec(entry: typeof catalog.value[number]): string { return entry.spec ?? entry.id ?? entry.name ?? ""; }
function installed(entry: typeof catalog.value[number]): boolean {
  const spec = marketSpec(entry);
  return plugins.value.some((plugin) => plugin.id === entry.id || plugin.id === spec);
}
function shellText(key: string): string { return i18n.global.t(`webShell.${key}`); }
function shellDirectory(): string {
  const status = shellStatus.value;
  return status?.activeDir ?? status?.previewDir ?? status?.directory ?? status?.dir ?? status?.path ?? status?.sourcePath ?? "";
}
function shellModeLabel(): string {
  const mode = shellStatus.value?.mode ?? "builtin";
  if (mode === "custom" || mode === "directory" || mode === "local") return shellText("customDirectory");
  if (mode === "instance") return shellText("boundInstance");
  if (mode === "bundle" || mode === "uploaded") return shellText("personalBundle");
  return shellText("builtin");
}
async function loadWebShell(): Promise<void> {
  shellLoading.value = true;
  shellError.value = null;
  shellClient ??= createXacpxClient({ instanceId: props.instanceId, token: props.authToken });
  try {
    const config = await shellClient.config();
    shellHostMode.value = config.hostMode;
    if (config.hostMode === "relay") {
      const [status, listed] = await Promise.all([shellClient.webShell.relayStatus(), shellClient.instances()]);
      shellStatus.value = status;
      shellInstances.value = listed.instances.filter((instance) => instance.online !== false);
      shellInstanceId.value = status.instanceId || shellInstanceId.value || shellInstances.value[0]?.id || "";
    } else {
      shellInstances.value = [];
      shellStatus.value = await shellClient.webShell.status();
    }
  } catch (cause) {
    shellError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    shellLoading.value = false;
  }
}
async function activateShell(): Promise<void> {
  const dir = shellDir.value.trim() || shellDirectory();
  if (!dir || !shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    await shellClient.webShell.activate(dir);
    await loadWebShell();
  } catch (cause) { shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { shellBusy.value = false; }
}
async function scaffoldShell(): Promise<void> {
  if (!shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    const base = shellDir.value.trim().split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    const name = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "custom-web";
    const result = await shellClient.webShell.scaffold({ name, template: "minimal" }) as { dir?: string };
    shellDir.value = result.dir ?? shellDir.value;
    await loadWebShell();
  } catch (cause) { shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { shellBusy.value = false; }
}
async function previewShell(): Promise<void> {
  shellBusy.value = true;
  shellError.value = null;
  let pendingPreview: Window | null = null;
  try {
    if (shellHostMode.value === "local" && shellClient) {
      const dir = shellDir.value.trim() || shellDirectory();
      if (dir) await shellClient.webShell.preview(dir);
      window.open("/__preview/", "_blank", "noopener,noreferrer");
      return;
    }

    const previewMode = shellStatus.value?.previewMode;
    const needsPreviewTarget = shellHostMode.value === "relay"
      && (previewMode === undefined || previewMode === "none" || previewMode === "");
    if (!needsPreviewTarget) {
      window.open("/__preview/", "_blank", "noopener,noreferrer");
      return;
    }
    if (!shellClient) throw new Error("Web Shell is still loading");

    const instanceId = shellInstanceId.value.trim();
    const hasBundle = typeof shellStatus.value?.bundleFiles === "number" && shellStatus.value.bundleFiles > 0;
    if (!instanceId && !hasBundle) throw new Error("Select an online instance before previewing");

    // Open during the click gesture, then navigate after the account target is
    // configured. Browsers otherwise block the delayed window.open().
    const previewWindow = window.open("about:blank", "_blank");
    pendingPreview = previewWindow;
    if (previewWindow) previewWindow.opener = null;
    await shellClient.webShell.setRelayMode(hasBundle && !instanceId
      ? { previewMode: "bundle" }
      : { previewMode: "instance", previewInstanceId: instanceId });
    await loadWebShell();
    if (previewWindow) previewWindow.location.href = "/__preview/";
    else window.open("/__preview/", "_blank", "noopener,noreferrer");
    pendingPreview = null;
  } catch (cause) {
    pendingPreview?.close();
    shellError.value = cause instanceof Error ? cause.message : String(cause);
  }
  finally { shellBusy.value = false; }
}
async function resetShell(): Promise<void> {
  if (!shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    if (shellHostMode.value === "relay") await shellClient.webShell.resetRelay();
    else await shellClient.webShell.reset();
    await loadWebShell();
  } catch (cause) { shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { shellBusy.value = false; }
}
async function selectShellInstance(): Promise<void> {
  if (!shellClient || !shellInstanceId.value) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    await shellClient.webShell.setRelayMode({ mode: "instance", instanceId: shellInstanceId.value });
    await loadWebShell();
  } catch (cause) { shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { shellBusy.value = false; }
}
onBeforeUnmount(() => shellClient?.dispose());
onMounted(() => { void load(); });
watch(() => props.instanceId, () => {
  shellClient?.dispose();
  shellClient = null;
  shellStatus.value = null;
  shellDir.value = "";
  shellInstances.value = [];
  shellInstanceId.value = props.instanceId ?? "";
  shellError.value = null;
  void load();
});
watch(() => props.authToken, () => {
  shellClient?.dispose();
  shellClient = null;
  if (tab.value === "web-shell") void loadWebShell();
});
</script>

<template>
  <section class="plugins-panel" data-test="plugins-panel">
    <header class="plugins-panel-header">
      <div>
        <p class="plugins-panel-eyebrow">Cordis Kernel</p>
        <h2 class="plugins-panel-title"><Puzzle :size="17" /> Plugin Center</h2>
      </div>
      <button type="button" class="plugins-panel-icon" data-test="plugins-refresh" aria-label="Refresh plugins" :disabled="loading" @click="load"><RefreshCw :size="16" :class="{ spinning: loading }" /></button>
    </header>

    <nav class="plugins-tabs" :class="{ 'has-web-shell': webShellEnabled }" aria-label="Plugin center sections">
      <button type="button" data-test="plugins-tab-installed" :class="{ active: tab === 'installed' }" @click="tab = 'installed'">Installed</button>
      <button type="button" data-test="plugins-tab-market" :class="{ active: tab === 'market' }" @click="tab = 'market'">Marketplace</button>
      <button type="button" data-test="plugins-tab-local" :class="{ active: tab === 'local' }" @click="tab = 'local'">Local private</button>
      <button v-if="webShellEnabled" type="button" data-test="plugins-tab-web-shell" :class="{ active: tab === 'web-shell' }" @click="tab = 'web-shell'; loadWebShell()">Web Shell</button>
    </nav>

    <p v-if="error" class="plugins-panel-error" role="alert">{{ error }}</p>

    <template v-if="tab === 'installed'">
      <p v-if="loading && plugins.length === 0" class="plugins-panel-empty">Loading plugins…</p>
      <p v-else-if="plugins.length === 0" class="plugins-panel-empty">No Cordis plugins loaded.</p>
      <article v-for="plugin in plugins" :key="plugin.id" class="plugin-card" :data-test="`plugin-card-${plugin.id}`">
        <header class="plugin-card-header">
          <div class="plugin-card-identity">
            <h3>{{ plugin.name }} <span v-if="isBuiltinPlugin(plugin.id)" class="plugin-badge plugin-badge-builtin" data-test="plugin-builtin-badge">Built-in</span><span v-if="plugin.webAssetUrl" class="plugin-badge" data-test="plugin-web-ui-badge">Web UI</span></h3>
            <p><code>{{ plugin.id }}</code> · v{{ plugin.version }}</p>
          </div>
          <div class="plugin-card-tools">
            <button v-if="!isBuiltinPlugin(plugin.id)" type="button" class="plugins-panel-icon" :data-test="`plugin-reload-${plugin.id}`" aria-label="Reload plugin" :disabled="busy[plugin.id]" @click="reload(plugin)"><RotateCw :size="15" /></button>
            <button v-if="!isBuiltinPlugin(plugin.id)" type="button" class="plugins-panel-icon danger" :data-test="`plugin-uninstall-${plugin.id}`" aria-label="Uninstall plugin" :disabled="busy[plugin.id]" @click="uninstall(plugin)"><Trash2 :size="15" /></button>
            <button type="button" role="switch" class="plugin-switch" :class="{ on: plugin.enabled }" :aria-checked="plugin.enabled" :aria-label="`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name}`" :data-test="`plugin-toggle-${plugin.id}`" :disabled="busy[plugin.id]" @click="toggle(plugin)"><span /></button>
          </div>
        </header>
        <p v-if="plugin.loadError" class="plugin-load-error" role="alert" :data-test="`plugin-load-error-${plugin.id}`">{{ plugin.loadError }}</p>
        <div v-if="extensionNames(plugin).length" class="plugin-extensions" :data-test="`plugin-extensions-${plugin.id}`">
          <p>Registered capabilities</p>
          <ul><li v-for="name in extensionNames(plugin)" :key="name"><code>{{ name }}</code></li></ul>
        </div>
        <form v-if="pluginConfigFields(plugin).length" class="plugin-config" @submit.prevent="save(plugin)">
          <p class="plugin-config-title">Configuration</p>
          <label v-for="field in pluginConfigFields(plugin)" :key="field.key" class="plugin-field">
            <span>{{ field.label }}<em v-if="field.required">*</em></span>
            <input v-if="field.type === 'boolean'" type="checkbox" :checked="Boolean(fieldValue(plugin, field))" :data-test="`plugin-field-${plugin.id}-${field.key}`" @change="fieldFromEvent(plugin, field, $event)" />
            <select v-else-if="field.type === 'enum'" :value="fieldValue(plugin, field)" :data-test="`plugin-field-${plugin.id}-${field.key}`" @change="fieldFromEvent(plugin, field, $event)">
              <option v-if="!field.required" value="">Default</option><option v-for="option in field.options" :key="String(option)" :value="option">{{ option }}</option>
            </select>
            <input v-else-if="field.type === 'number'" type="number" :value="fieldValue(plugin, field)" :data-test="`plugin-field-${plugin.id}-${field.key}`" @input="fieldFromEvent(plugin, field, $event)" />
            <textarea v-else-if="field.type === 'json'" :value="jsonDrafts[jsonKey(plugin, field)]" rows="3" :data-test="`plugin-field-${plugin.id}-${field.key}`" placeholder="{ }" @input="setJsonDraft(plugin, field, $event)" />
            <input v-else type="text" :value="fieldValue(plugin, field)" :data-test="`plugin-field-${plugin.id}-${field.key}`" @input="fieldFromEvent(plugin, field, $event)" />
            <small v-if="field.description">{{ field.description }}</small>
          </label>
          <div class="plugin-config-actions">
            <span v-if="savedId === plugin.id" class="plugin-saved" data-test="plugin-saved">Saved</span>
            <button type="submit" :data-test="`plugin-save-${plugin.id}`" :disabled="busy[plugin.id] || loading"><LoaderCircle v-if="busy[plugin.id]" :size="14" class="spinning" />Save configuration</button>
          </div>
        </form>
        <p v-else class="plugin-no-config">This plugin declares no configuration schema.</p>
      </article>
      <p class="plugin-cli-hint" data-test="plugin-cli-recovery">CLI recovery: <code>xacpx plugin remove &lt;id&gt;</code> · <code>xacpx plugin disable &lt;id&gt;</code></p>
    </template>

    <div v-else-if="tab === 'market'" class="plugin-market" data-test="plugin-market">
      <form class="plugin-install-row" @submit.prevent="installNpm(npmSpec)">
        <input v-model="npmSpec" data-test="market-npm-spec" aria-label="npm package spec" placeholder="@scope/xacpx-plugin or package@version" />
        <button type="submit" data-test="market-install-custom" :disabled="busy.market || !npmSpec.trim()"><Download :size="14" /> Install npm</button>
      </form>
      <p v-if="catalogLoading" class="plugins-panel-empty">Loading marketplace…</p>
      <p v-else-if="!catalog.length" class="plugins-panel-empty">Marketplace catalog is unavailable.</p>
      <article v-for="entry in catalog" :key="marketSpec(entry)" class="plugin-card">
        <header class="plugin-card-header">
          <div class="plugin-card-identity"><h3>{{ entry.name ?? entry.id }}</h3><p>{{ entry.description ?? entry.spec ?? entry.id }}</p></div>
          <button type="button" class="plugin-install-button" :data-test="`market-install-${entry.id ?? marketSpec(entry)}`" :disabled="busy.market || installed(entry)" @click="installNpm(marketSpec(entry))"><Download :size="14" /> {{ installed(entry) ? 'Installed' : 'Install' }}</button>
        </header>
      </article>
    </div>

    <div v-else-if="tab === 'local'" class="plugin-local" data-test="plugin-local">
      <button type="button" class="plugin-agent-button" data-test="plugin-create-with-agent" @click="emit('createWithAgent')"><Sparkles :size="16" /> Create a plugin with Agent</button>
      <p class="plugin-local-copy">The Agent will read <code>plugin_sdk_docs</code>, scaffold with <code>plugin_scaffold</code>, write the code, and hot-install it with <code>plugin_install_local</code>.</p>
      <form class="plugin-install-row" @submit.prevent="installLocal">
        <input v-model="localPath" data-test="local-plugin-path" aria-label="Local plugin directory" placeholder="D:/path/to/my-plugin" />
        <button type="submit" data-test="local-plugin-install" :disabled="busy.local || !localPath.trim()"><FolderOpen :size="14" /> Install local</button>
      </form>
    </div>

    <div v-else-if="tab === 'web-shell'" class="plugin-web-shell" data-test="web-shell-panel">
      <header class="web-shell-head">
        <div><Globe2 :size="17" /><h3>{{ shellText('title') }}</h3></div>
        <button type="button" class="plugins-panel-icon" data-test="web-shell-refresh" :aria-label="shellText('refresh')" :disabled="shellLoading" @click="loadWebShell"><RefreshCw :size="15" :class="{ spinning: shellLoading }" /></button>
      </header>
      <p class="web-shell-copy">{{ shellHostMode === 'relay' ? shellText('relayCopy') : shellText('localCopy') }}</p>
      <p v-if="shellLoading" class="plugins-panel-empty">{{ shellText('loading') }}</p>
      <p v-if="shellError" class="plugins-panel-error" role="alert" data-test="web-shell-error">{{ shellError }}</p>
      <div v-if="shellStatus" class="web-shell-status" data-test="web-shell-status">
        <span>{{ shellText('currentMode') }}</span>
        <strong data-test="web-shell-mode">{{ shellModeLabel() }}</strong>
        <code v-if="shellDirectory()" data-test="web-shell-directory">{{ shellDirectory() }}</code>
      </div>

      <template v-if="shellHostMode === 'local'">
        <label class="web-shell-field">
          <span>{{ shellText('directory') }}</span>
          <input v-model="shellDir" data-test="web-shell-directory-input" :placeholder="shellDirectory() || shellText('directoryPlaceholder')" />
        </label>
        <div class="web-shell-actions">
          <button type="button" data-test="web-shell-activate" :disabled="shellBusy || !(shellDir.trim() || shellDirectory())" @click="activateShell"><Code2 :size="14" /> {{ shellText('activate') }}</button>
          <button type="button" data-test="web-shell-scaffold" :disabled="shellBusy" @click="scaffoldShell"><Sparkles :size="14" /> {{ shellText('scaffold') }}</button>
        </div>
      </template>

      <template v-else>
        <label class="web-shell-field">
          <span>{{ shellText('onlineInstance') }}</span>
          <select v-model="shellInstanceId" data-test="web-shell-instance" :disabled="shellBusy || !shellInstances.length" @change="selectShellInstance">
            <option v-for="instance in shellInstances" :key="instance.id" :value="instance.id">{{ instance.name ?? instance.id }}</option>
          </select>
        </label>
        <p v-if="!shellInstances.length" class="plugins-panel-empty">{{ shellText('noInstances') }}</p>
      </template>

      <div class="web-shell-actions">
        <button type="button" data-test="web-shell-preview" :disabled="shellBusy" @click="previewShell"><ExternalLink :size="14" /> {{ shellText('preview') }}</button>
        <button type="button" class="danger" data-test="web-shell-reset" :disabled="shellBusy" @click="resetShell"><RotateCcw :size="14" /> {{ shellText('reset') }}</button>
      </div>
      <button type="button" class="plugin-agent-button" data-test="web-shell-create-with-agent" @click="emit('createWebShellWithAgent')"><Sparkles :size="16" /> {{ shellText('agent') }}</button>
    </div>
  </section>
</template>

<style scoped>
.plugins-panel { display: flex; flex-direction: column; gap: 0.75rem; min-height: 0; height: 100%; overflow-y: auto; padding: 0.875rem; background: var(--surface); }
.plugins-panel-header, .plugin-card-header { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.plugins-panel-eyebrow { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.08em; text-transform: uppercase; }
.plugins-panel-title { display: flex; align-items: center; gap: 0.375rem; margin: 0.0625rem 0 0; font-size: 1rem; }
.plugins-panel-icon { display: inline-grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.plugins-panel-icon:hover { background: var(--bg); color: var(--fg); }
.plugins-panel-icon.danger:hover { color: var(--danger); }
.plugins-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.25rem; padding: 0.1875rem; border-radius: 0.5rem; background: var(--bg); }
.plugins-tabs.has-web-shell { display: flex; overflow-x: auto; scrollbar-width: none; }
.plugins-tabs.has-web-shell button { flex: 1 0 auto; padding-inline: 0.5rem; white-space: nowrap; }
.plugins-tabs button { border: 0; border-radius: 0.375rem; background: transparent; color: var(--fg-muted); padding: 0.375rem 0.25rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugins-tabs button.active { background: var(--surface); color: var(--fg); box-shadow: 0 1px 3px color-mix(in srgb, black 12%, transparent); }
.plugins-panel-error, .plugin-load-error { margin: 0; padding: 0.5rem 0.625rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); font-size: 0.75rem; }
.plugins-panel-empty, .plugin-no-config, .plugin-local-copy, .plugin-cli-hint { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.plugin-card { border: 1px solid var(--border); border-radius: 0.75rem; background: var(--bg); padding: 0.75rem; }
.plugin-card-identity h3 { margin: 0; font-size: 0.875rem; }
.plugin-card-identity p { margin: 0.125rem 0 0; color: var(--fg-muted); font-size: 0.6875rem; }
.plugin-badge { display: inline-block; margin-left: 0.25rem; border-radius: 999px; background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent); padding: 0.0625rem 0.375rem; font-size: 0.625rem; vertical-align: middle; }
.plugin-badge-builtin { background: var(--surface); color: var(--fg-muted); }
.plugin-card-tools { display: flex; align-items: center; gap: 0.125rem; }
.plugin-switch { flex: none; position: relative; width: 2.125rem; height: 1.25rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); cursor: pointer; transition: background 160ms ease, border-color 160ms ease; }
.plugin-switch span { position: absolute; top: 0.125rem; left: 0.125rem; width: 0.875rem; height: 0.875rem; border-radius: 999px; background: var(--fg-muted); transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), background 160ms ease; }
.plugin-switch.on { background: var(--accent); border-color: var(--accent); }
.plugin-switch.on span { transform: translateX(0.875rem); background: white; }
.plugin-extensions { margin-top: 0.625rem; font-size: 0.6875rem; color: var(--fg-muted); }
.plugin-extensions p { margin: 0 0 0.25rem; }
.plugin-extensions ul { display: flex; flex-wrap: wrap; gap: 0.25rem; list-style: none; margin: 0; padding: 0; }
.plugin-extensions li { border-radius: 0.25rem; background: var(--surface); padding: 0.0625rem 0.3125rem; color: var(--fg); max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.plugin-config { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding-top: 0.625rem; border-top: 1px solid var(--border); }
.plugin-config-title { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.plugin-field { display: grid; gap: 0.1875rem; color: var(--fg-muted); font-size: 0.6875rem; }
.plugin-field > span { font-weight: 600; }
.plugin-field em { margin-left: 0.125rem; color: var(--danger); font-style: normal; }
.plugin-field input:not([type="checkbox"]), .plugin-field select, .plugin-field textarea, .plugin-install-row input { width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.3125rem 0.4375rem; font: inherit; font-size: 0.75rem; }
.plugin-field textarea { resize: vertical; font-family: var(--font-mono, monospace); }
.plugin-field input[type="checkbox"] { justify-self: start; }
.plugin-field small { color: var(--fg-muted); font-size: 0.625rem; }
.plugin-config-actions { display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem; }
.plugin-config-actions button, .plugin-install-button, .plugin-install-row button { display: inline-flex; align-items: center; justify-content: center; gap: 0.3125rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.3125rem 0.5rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugin-config-actions button:disabled, .plugin-install-button:disabled, .plugin-install-row button:disabled { cursor: default; opacity: 0.55; }
.plugin-saved { color: var(--success); font-size: 0.6875rem; }
.plugin-install-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.375rem; }
.plugin-market, .plugin-local { display: grid; gap: 0.625rem; }
.plugin-agent-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border)); border-radius: 0.625rem; background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--fg); padding: 0.625rem; font: inherit; font-size: 0.8125rem; font-weight: 600; cursor: pointer; }
.plugin-local-copy { line-height: 1.5; }
.plugin-web-shell { display: grid; gap: 0.75rem; }
.web-shell-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.web-shell-head > div { display: flex; align-items: center; gap: 0.375rem; }
.web-shell-head h3 { margin: 0; font-size: 0.9375rem; }
.web-shell-copy { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.55; }
.web-shell-status { display: grid; gap: 0.25rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.web-shell-status span { color: var(--fg-muted); font-size: 0.6875rem; }
.web-shell-status strong { font-size: 0.875rem; }
.web-shell-status code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); font-size: 0.6875rem; }
.web-shell-field { display: grid; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; }
.web-shell-field input, .web-shell-field select { width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.4375rem 0.5rem; font: inherit; font-size: 0.75rem; }
.web-shell-actions { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.web-shell-actions button { display: inline-flex; align-items: center; justify-content: center; gap: 0.3125rem; min-height: 2rem; padding: 0.3125rem 0.5rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); font: inherit; font-size: 0.75rem; cursor: pointer; }
.web-shell-actions button:hover:not(:disabled) { border-color: var(--fg-muted); }
.web-shell-actions button.danger { color: var(--danger); }
.web-shell-actions button:disabled { cursor: default; opacity: 0.55; }
.plugin-cli-hint { margin-top: auto; padding-top: 0.5rem; border-top: 1px solid var(--border); line-height: 1.6; }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .plugin-switch, .plugin-switch span { transition: none; }
}
</style>
