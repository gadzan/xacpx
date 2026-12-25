<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { AlertTriangle, CheckCircle2, Code2, Download, ExternalLink, FolderOpen, Globe2, LoaderCircle, Power, Puzzle, RefreshCw, RotateCcw, RotateCw, Search, Sparkles, Trash2, X } from "lucide-vue-next";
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
// Wave 4A: the 11 official capability domains. The pre-merge bot-lego
// fragment ids (plugin-router et al.) no longer register and are gone.
const BUILTIN_PLUGIN_IDS = new Set([
  "plugin-files",
  "plugin-terminal",
  "plugin-desktop",
  "plugin-workspaces",
  "plugin-remote",
  "plugin-team",
  "plugin-agent-net",
  "plugin-remote-control",
  "plugin-usage",
  "plugin-scheduler",
  "plugin-bots",
]);
function isBuiltinPlugin(pluginId: string): boolean { return BUILTIN_PLUGIN_IDS.has(pluginId); }
const emit = defineEmits<{ createWithAgent: []; createWebShellWithAgent: [] }>();
const store: ThreadEngine = props.store ?? useThreadStore();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
// Rows come from this panel's confirmed instance cell when routed;
// a late list for another instance writes only its own cell and so
// can never flip these rows (or the next toggle's target). Unscoped
// (direct-local) panels keep the legacy global table.
const plugins = computed(() => (
  props.instanceId
    ? store.pluginsForInstance(props.instanceId) as WebPluginManifest[]
    : store.data.plugins as WebPluginManifest[]
));
const tab = ref<"installed" | "market" | "local" | "web-shell">("installed");
const loading = ref(false);
const catalogLoading = ref(false);
const error = ref<string | null>(null);
const savedId = ref<string | null>(null);
const busy = reactive<Record<string, boolean>>({});
const rowErrors = reactive<Record<string, string>>({});
const rowRetry = reactive<Record<string, PluginRowAction>>({});
const searchQuery = ref("");
const appliedQuery = ref("");
const searchComposing = ref(false);
const statusFilter = ref<StatusFilter>("all");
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
let epoch = 0;
let disposed = false;
let started = false;

type PluginStatus = "enabled" | "disabled" | "error";
type StatusFilter = "all" | PluginStatus;
type PluginRowAction = "toggle" | "save" | "reload" | "uninstall" | "refresh";

const zh = computed(() => String(i18n.global.locale.value).startsWith("zh"));
const labels = computed(() => zh.value
  ? {
      searchPlaceholder: "搜索插件名称、ID 或能力…", clear: "清除筛选", all: "全部", enabled: "已启用",
      disabled: "已停用", error: "错误", enabledGroup: "已启用", disabledGroup: "已停用",
      errorGroup: "需要处理", noPlugins: "还没有加载 Cordis 插件。",
      noMatch: "没有匹配的插件。", retry: "重试", builtinSource: "内核内置", webSource: "Web UI",
      externalSource: "外部插件", builtinDescription: "随 Cordis 内核内置，无需安装。",
      webDescription: "带有自定义 Web UI 的 Cordis 插件。", externalDescription: "通过 Cordis 市场或本地目录安装。",
      capability: "项能力", statusEnabled: "已启用", statusDisabled: "已停用", statusError: "加载失败",
      refresh: "刷新插件", reload: "重新加载插件", uninstall: "卸载插件",
      saving: "正在保存配置", retrying: "正在重试", inheritedDisabled: "旧版部分禁用已继承，开启整域即恢复全部",
    }
  : {
      searchPlaceholder: "Search plugin name, ID, or capability…", clear: "Clear filters", all: "All", enabled: "Enabled",
      disabled: "Disabled", error: "Error", enabledGroup: "Enabled", disabledGroup: "Disabled",
      errorGroup: "Needs attention", noPlugins: "No Cordis plugins loaded.",
      noMatch: "No plugins match these filters.", retry: "Retry", builtinSource: "Built-in", webSource: "Web UI",
      externalSource: "External", builtinDescription: "Bundled with the Cordis kernel.",
      webDescription: "A Cordis plugin with its own Web UI.", externalDescription: "Installed from the market or a local directory.",
      capability: "capabilities", statusEnabled: "Enabled", statusDisabled: "Disabled", statusError: "Load failed",
      refresh: "Refresh plugins", reload: "Reload plugin", uninstall: "Uninstall plugin",
      saving: "Saving configuration", retrying: "Retrying", inheritedDisabled: "Partly disabled in an older version; enabling the whole domain restores everything",
    });

function stale(token: number): boolean { return disposed || token !== epoch; }
function pluginStatus(plugin: PluginManifest): PluginStatus {
  if ((plugin as WebPluginManifest).loadError) return "error";
  return plugin.enabled ? "enabled" : "disabled";
}
function statusLabel(status: PluginStatus): string {
  if (status === "error") return labels.value.statusError;
  return status === "enabled" ? labels.value.statusEnabled : labels.value.statusDisabled;
}
function sourceLabel(plugin: PluginManifest): string {
  if (isBuiltinPlugin(plugin.id)) return labels.value.builtinSource;
  return (plugin as WebPluginManifest).webAssetUrl ? labels.value.webSource : labels.value.externalSource;
}
function pluginDescription(plugin: PluginManifest): string {
  if (isBuiltinPlugin(plugin.id)) return labels.value.builtinDescription;
  return (plugin as WebPluginManifest).webAssetUrl ? labels.value.webDescription : labels.value.externalDescription;
}
function capabilityCount(plugin: PluginManifest): number { return extensionNames(plugin).length; }
const counts = computed<Record<StatusFilter, number>>(() => {
  const result = { all: plugins.value.length, enabled: 0, disabled: 0, error: 0 };
  for (const plugin of plugins.value) result[pluginStatus(plugin)] += 1;
  return result;
});
const filterOptions = computed(() => [
  { key: "all" as const, label: labels.value.all, count: counts.value.all },
  { key: "enabled" as const, label: labels.value.enabled, count: counts.value.enabled },
  { key: "disabled" as const, label: labels.value.disabled, count: counts.value.disabled },
  { key: "error" as const, label: labels.value.error, count: counts.value.error },
]);
const visibleGroups = computed(() => {
  const query = appliedQuery.value.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const rows = plugins.value.filter((plugin) => {
    if (statusFilter.value !== "all" && pluginStatus(plugin) !== statusFilter.value) return false;
    if (!terms.length) return true;
    const haystack = `${plugin.name} ${plugin.id} ${plugin.version} ${sourceLabel(plugin)} ${extensionNames(plugin).join(" ")}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const groups: Array<{ key: PluginStatus; label: string; rows: WebPluginManifest[] }> = [
    { key: "error", label: labels.value.errorGroup, rows: rows.filter((plugin) => pluginStatus(plugin) === "error") },
    { key: "enabled", label: labels.value.enabledGroup, rows: rows.filter((plugin) => pluginStatus(plugin) === "enabled") },
    { key: "disabled", label: labels.value.disabledGroup, rows: rows.filter((plugin) => pluginStatus(plugin) === "disabled") },
  ];
  return groups.filter((group) => group.rows.length > 0);
});
const hasActiveFilter = computed(() => Boolean(appliedQuery.value.trim()) || statusFilter.value !== "all");
const emptyFilterLabel = computed(() => appliedQuery.value.trim()
  ? `${labels.value.noMatch} “${appliedQuery.value.trim()}”`
  : labels.value.noMatch);
function clearFilters(): void { searchQuery.value = ""; appliedQuery.value = ""; statusFilter.value = "all"; searchComposing.value = false; }
function onSearchInput(event: Event): void {
  if (searchComposing.value) return;
  appliedQuery.value = (event.target as HTMLInputElement).value;
}
function onSearchBlur(event: FocusEvent): void {
  if (!searchComposing.value) return;
  // Losing focus mid-composition must not leave the filter stuck ignoring input.
  searchComposing.value = false;
  appliedQuery.value = (event.target as HTMLInputElement).value;
}
function onCompositionEnd(event: CompositionEvent): void {
  searchComposing.value = false;
  appliedQuery.value = (event.target as HTMLInputElement).value;
}
function resetRowState(): void {
  for (const key of Object.keys(rowErrors)) delete rowErrors[key];
  for (const key of Object.keys(rowRetry)) delete rowRetry[key];
  for (const key of Object.keys(busy)) delete busy[key];
}
function beginRow(plugin: PluginManifest): void {
  busy[plugin.id] = true;
  delete rowErrors[plugin.id];
  delete rowRetry[plugin.id];
  savedId.value = null;
}
function failRow(plugin: PluginManifest, action: PluginRowAction, cause: unknown): void {
  rowErrors[plugin.id] = cause instanceof Error ? cause.message : String(cause);
  rowRetry[plugin.id] = action;
}
function finishRow(plugin: PluginManifest, token: number): void {
  if (!stale(token)) busy[plugin.id] = false;
}
function retryRow(plugin: PluginManifest): void {
  const action = rowRetry[plugin.id];
  if (!action || busy[plugin.id]) return;
  if (action === "toggle") void toggle(plugin);
  else if (action === "save") void save(plugin);
  else if (action === "reload") void reload(plugin);
  else if (action === "uninstall") void uninstall(plugin);
  else void retryRefresh(plugin);
}
async function retryRefresh(plugin: PluginManifest): Promise<void> {
  const token = epoch;
  beginRow(plugin);
  try {
    await refreshHost();
    if (!stale(token)) { delete rowErrors[plugin.id]; delete rowRetry[plugin.id]; }
  } catch (cause) {
    if (!stale(token)) failRow(plugin, "refresh", cause);
  } finally { finishRow(plugin, token); }
}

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
async function loadCatalog(token: number): Promise<void> {
  catalogLoading.value = true;
  try {
    // Same instance as `plugins.list`: a hub-local catalog call without an
    // instance is rejected, and the assets it rewrites are per instance.
    const routing = props.instanceId ? { instanceId: props.instanceId } : undefined;
    const result = await store.rpc<{ plugins?: typeof catalog.value; catalog?: typeof catalog.value } | typeof catalog.value>("plugin.market.catalog", {}, routing);
    if (stale(token)) return;
    catalog.value = Array.isArray(result) ? result : result.plugins ?? result.catalog ?? [];
  } catch {
    if (!stale(token)) catalog.value = [];
  } finally {
    if (!stale(token)) catalogLoading.value = false;
  }
}
async function load(): Promise<void> {
  await store.ensureHostMode();
  const token = epoch;
  loading.value = true;
  error.value = null;
  savedId.value = null;
  for (const key of Object.keys(drafts)) delete drafts[key];
  for (const key of Object.keys(jsonDrafts)) delete jsonDrafts[key];
  try {
    const manifests = await store.listPlugins(props.instanceId ? { instanceId: props.instanceId } : undefined);
    if (stale(token)) return;
    for (const plugin of manifests) {
      ensureDraft(plugin);
      if (props.instanceId) {
        try {
          const instanceId = props.instanceId;
          const value = await store.getSetting({ scope: "instance", instanceId, key: settingKey(plugin) });
          if (stale(token)) return;
          drafts[plugin.id] = configFromSettings(value);
        } catch { /* An unset setting is the normal first-run state. */ }
      }
      if (stale(token)) return;
      hydrateJsonDrafts(plugin);
    }
    if (stale(token)) return;
    await loadCatalog(token);
  } catch (cause) {
    if (!stale(token)) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!stale(token)) loading.value = false;
  }
}
async function refreshHost(): Promise<void> { await host?.refresh(); }
/** Same confirmed instance as the list/catalog reads: installs and removals are per instance. */
function instanceRouting(): { instanceId: string } | undefined {
  return props.instanceId ? { instanceId: props.instanceId } : undefined;
}
async function toggle(plugin: PluginManifest): Promise<void> {
  if (busy[plugin.id]) return;
  const token = epoch;
  const previous = plugin.enabled;
  beginRow(plugin);
  let applied = false;
  try {
    await store.setPlugin(plugin.id, !previous, undefined, props.instanceId ? { instanceId: props.instanceId } : undefined);
    applied = true;
    if (stale(token)) return;
    try {
      await refreshHost();
    } catch (cause) {
      if (!stale(token)) failRow(plugin, "refresh", cause);
    }
  } catch (cause) {
    if (stale(token)) return;
    if (!applied) plugin.enabled = previous;
    failRow(plugin, "toggle", cause);
  } finally { finishRow(plugin, token); }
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
  if (busy[plugin.id]) return;
  const token = epoch;
  beginRow(plugin);
  try {
    const config = buildConfig(plugin);
    await store.setPlugin(plugin.id, plugin.enabled, config, props.instanceId ? { instanceId: props.instanceId } : undefined);
    if (stale(token)) return;
    if (props.instanceId) {
      const instanceId = props.instanceId;
      await store.updateSetting({ scope: "instance", instanceId, key: settingKey(plugin), value: config });
    }
    if (stale(token)) return;
    savedId.value = plugin.id;
    try {
      await refreshHost();
    } catch (cause) {
      if (!stale(token)) failRow(plugin, "refresh", cause);
    }
  } catch (cause) {
    if (!stale(token)) failRow(plugin, "save", cause);
  } finally { finishRow(plugin, token); }
}
async function reload(plugin: PluginManifest): Promise<void> {
  if (busy[plugin.id]) return;
  const token = epoch;
  beginRow(plugin);
  try {
    await store.rpc("plugin.market.reload", { pluginId: plugin.id }, instanceRouting());
    if (stale(token)) return;
    await load();
    if (stale(token)) return;
    await refreshHost();
  } catch (cause) {
    if (!stale(token)) failRow(plugin, "reload", cause);
  } finally { finishRow(plugin, token); }
}
async function uninstall(plugin: PluginManifest): Promise<void> {
  if (busy[plugin.id]) return;
  const token = epoch;
  beginRow(plugin);
  try {
    await store.rpc("plugin.market.uninstall", { pluginId: plugin.id }, instanceRouting());
    if (stale(token)) return;
    await load();
    if (stale(token)) return;
    await refreshHost();
  } catch (cause) {
    if (!stale(token)) failRow(plugin, "uninstall", cause);
  } finally { finishRow(plugin, token); }
}
async function installNpm(spec: string): Promise<void> {
  const value = spec.trim();
  if (!value) return;
  const token = epoch;
  busy.market = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.install", { kind: "npm", spec: value }, instanceRouting());
    if (stale(token)) return;
    npmSpec.value = "";
    await load();
    if (stale(token)) return;
    await refreshHost();
  } catch (cause) { if (!stale(token)) error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) busy.market = false; }
}
async function installLocal(): Promise<void> {
  const path = localPath.value.trim();
  if (!path) return;
  const token = epoch;
  busy.local = true;
  error.value = null;
  try {
    await store.rpc("plugin.market.install", { kind: "local", path }, instanceRouting());
    if (stale(token)) return;
    localPath.value = "";
    await load();
    if (stale(token)) return;
    await refreshHost();
  } catch (cause) { if (!stale(token)) error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) busy.local = false; }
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
  const token = epoch;
  shellLoading.value = true;
  shellError.value = null;
  shellClient ??= createXacpxClient({ instanceId: props.instanceId, token: props.authToken });
  try {
    const config = await shellClient.config();
    if (stale(token)) return;
    shellHostMode.value = config.hostMode;
    if (config.hostMode === "relay") {
      const [status, listed] = await Promise.all([shellClient.webShell.relayStatus(), shellClient.instances()]);
      if (stale(token)) return;
      shellStatus.value = status;
      shellInstances.value = listed.instances.filter((instance) => instance.online !== false);
      shellInstanceId.value = status.instanceId || shellInstanceId.value || shellInstances.value[0]?.id || "";
    } else {
      const status = await shellClient.webShell.status();
      if (stale(token)) return;
      shellInstances.value = [];
      shellStatus.value = status;
    }
  } catch (cause) {
    if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!stale(token)) shellLoading.value = false;
  }
}
async function activateShell(): Promise<void> {
  const token = epoch;
  const dir = shellDir.value.trim() || shellDirectory();
  if (!dir || !shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    await shellClient.webShell.activate(dir);
    if (!stale(token)) await loadWebShell();
  } catch (cause) { if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) shellBusy.value = false; }
}
async function scaffoldShell(): Promise<void> {
  const token = epoch;
  if (!shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    const base = shellDir.value.trim().split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    const name = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "custom-web";
    const result = await shellClient.webShell.scaffold({ name, template: "minimal" }) as { dir?: string };
    if (stale(token)) return;
    shellDir.value = result.dir ?? shellDir.value;
    await loadWebShell();
  } catch (cause) { if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) shellBusy.value = false; }
}
async function previewShell(): Promise<void> {
  const token = epoch;
  shellBusy.value = true;
  shellError.value = null;
  let pendingPreview: Window | null = null;
  try {
    if (shellHostMode.value === "local" && shellClient) {
      const dir = shellDir.value.trim() || shellDirectory();
      if (dir) await shellClient.webShell.preview(dir);
      if (stale(token)) return;
      window.open("/__preview/", "_blank", "noopener,noreferrer");
      return;
    }

    const previewMode = shellStatus.value?.previewMode;
    const needsPreviewTarget = shellHostMode.value === "relay"
      && (previewMode === undefined || previewMode === "none" || previewMode === "");
    if (!needsPreviewTarget) {
      if (stale(token)) return;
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
    if (stale(token)) { previewWindow?.close(); return; }
    await loadWebShell();
    if (stale(token)) { previewWindow?.close(); return; }
    if (previewWindow) previewWindow.location.href = "/__preview/";
    else window.open("/__preview/", "_blank", "noopener,noreferrer");
    pendingPreview = null;
  } catch (cause) {
    pendingPreview?.close();
    if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause);
  }
  finally { if (!stale(token)) shellBusy.value = false; }
}
async function resetShell(): Promise<void> {
  const token = epoch;
  if (!shellClient) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    if (shellHostMode.value === "relay") await shellClient.webShell.resetRelay();
    else await shellClient.webShell.reset();
    if (!stale(token)) await loadWebShell();
  } catch (cause) { if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) shellBusy.value = false; }
}
async function selectShellInstance(): Promise<void> {
  const token = epoch;
  if (!shellClient || !shellInstanceId.value) return;
  shellBusy.value = true;
  shellError.value = null;
  try {
    await shellClient.webShell.setRelayMode({ mode: "instance", instanceId: shellInstanceId.value });
    if (!stale(token)) await loadWebShell();
  } catch (cause) { if (!stale(token)) shellError.value = cause instanceof Error ? cause.message : String(cause); }
  finally { if (!stale(token)) shellBusy.value = false; }
}
function resetShellState(): void {
  shellClient?.dispose();
  shellClient = null;
  shellStatus.value = null;
  shellDir.value = "";
  shellInstances.value = [];
  shellInstanceId.value = props.instanceId ?? "";
  shellError.value = null;
  shellLoading.value = false;
  shellBusy.value = false;
}
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
  resetShellState();
});
onMounted(() => { started = true; void load(); });
watch(() => props.instanceId, () => {
  epoch += 1;
  resetRowState();
  resetShellState();
  searchQuery.value = "";
  appliedQuery.value = "";
  statusFilter.value = "all";
  error.value = null;
  savedId.value = null;
  loading.value = false;
  if (started) void load();
});
watch(() => props.authToken, () => {
  epoch += 1;
  resetRowState();
  resetShellState();
  if (started) {
    void load();
    if (tab.value === "web-shell") void loadWebShell();
  }
});
</script>

<template>
  <section class="plugins-panel" data-test="plugins-panel">
    <header class="plugins-panel-header">
      <div>
        <p class="plugins-panel-eyebrow">Cordis Kernel</p>
        <h2 class="plugins-panel-title"><Puzzle :size="17" /> Plugin Center</h2>
      </div>
      <button type="button" class="plugins-panel-icon" data-test="plugins-refresh" :aria-label="labels.refresh" :disabled="loading" @click="load"><RefreshCw :size="16" :class="{ spinning: loading }" /></button>
    </header>

    <nav class="plugins-tabs" :class="{ 'has-web-shell': webShellEnabled }" aria-label="Plugin center sections">
      <button type="button" data-test="plugins-tab-installed" :class="{ active: tab === 'installed' }" @click="tab = 'installed'">Installed</button>
      <button type="button" data-test="plugins-tab-market" :class="{ active: tab === 'market' }" @click="tab = 'market'">Marketplace</button>
      <button type="button" data-test="plugins-tab-local" :class="{ active: tab === 'local' }" @click="tab = 'local'">Local private</button>
      <button v-if="webShellEnabled" type="button" data-test="plugins-tab-web-shell" :class="{ active: tab === 'web-shell' }" @click="tab = 'web-shell'; loadWebShell()">Web Shell</button>
    </nav>

    <p v-if="error" class="plugins-panel-error" role="alert">{{ error }}</p>

    <template v-if="tab === 'installed'">
      <p v-if="loading && plugins.length === 0" class="plugins-panel-empty">{{ zh ? "正在加载插件…" : "Loading plugins…" }}</p>
      <p v-else-if="plugins.length === 0" class="plugins-panel-empty">{{ labels.noPlugins }}</p>
      <div v-if="plugins.length > 0" class="plugin-toolbar">
        <div class="plugin-search" data-test="plugin-search-row">
          <Search :size="15" />
          <input
            v-model="searchQuery"
            type="search"
            data-test="plugin-search"
            data-ring="container"
            :aria-label="labels.searchPlaceholder"
            :placeholder="labels.searchPlaceholder"
            @input="onSearchInput"
            @compositionstart="searchComposing = true"
            @compositionend="onCompositionEnd"
            @blur="onSearchBlur"
          />
          <button v-if="hasActiveFilter" type="button" class="plugin-search-clear" data-test="plugin-filter-clear" :aria-label="labels.clear" @click="clearFilters"><X :size="14" /></button>
        </div>
        <div class="plugin-status-overview" role="group" :aria-label="zh ? '插件状态' : 'Plugin status'">
          <button
            v-for="option in filterOptions"
            :key="option.key"
            type="button"
            class="plugin-status-filter"
            :class="[`is-${option.key}`, { active: statusFilter === option.key }]"
            :aria-pressed="statusFilter === option.key"
            :data-test="`plugin-filter-${option.key}`"
            @click="statusFilter = option.key"
          ><span class="plugin-status-dot" aria-hidden="true" />{{ option.label }}<span class="plugin-status-count">{{ option.count }}</span></button>
        </div>
      </div>
      <section v-for="group in visibleGroups" :key="group.key" class="plugin-group" :data-test="`plugin-group-${group.key}`">
        <header class="plugin-group-head">
          <h3>{{ group.label }}</h3>
          <span>{{ group.rows.length }}</span>
        </header>
        <article
          v-for="plugin in group.rows"
          :key="plugin.id"
          class="plugin-card"
          :class="[`is-${pluginStatus(plugin)}`, { 'is-busy': busy[plugin.id] }]"
          :aria-busy="busy[plugin.id]"
          :data-test="`plugin-card-${plugin.id}`"
        >
          <header class="plugin-card-header">
            <span class="plugin-card-glyph" aria-hidden="true"><Puzzle :size="17" /></span>
            <div class="plugin-card-identity">
              <div class="plugin-card-title-line">
                <h3>{{ plugin.name }} <span v-if="isBuiltinPlugin(plugin.id)" class="plugin-badge plugin-badge-builtin" data-test="plugin-builtin-badge">Built-in</span><span v-if="plugin.webAssetUrl" class="plugin-badge" data-test="plugin-web-ui-badge">Web UI</span></h3>
                <span class="plugin-status" :class="`is-${pluginStatus(plugin)}`" :data-test="`plugin-status-${plugin.id}`">
                  <AlertTriangle v-if="pluginStatus(plugin) === 'error'" :size="11" /><CheckCircle2 v-else-if="pluginStatus(plugin) === 'enabled'" :size="11" /><Power v-else :size="11" />{{ statusLabel(pluginStatus(plugin)) }}
                </span>
              </div>
              <p class="plugin-card-meta"><code>{{ plugin.id }}</code><span>·</span><span>v{{ plugin.version }}</span><span v-if="!plugin.webAssetUrl && !isBuiltinPlugin(plugin.id)">·</span><span v-if="!plugin.webAssetUrl && !isBuiltinPlugin(plugin.id)" :data-test="`plugin-source-${plugin.id}`">{{ sourceLabel(plugin) }}</span></p>
              <p class="plugin-card-description">{{ pluginDescription(plugin) }}<template v-if="capabilityCount(plugin)"> · {{ capabilityCount(plugin) }} {{ labels.capability }}</template></p>
              <p v-if="!plugin.enabled && plugin.inheritedDisabled" class="plugin-inherited-note" data-test="plugin-inherited-note">
                {{ labels.inheritedDisabled }}
              </p>
            </div>
            <div class="plugin-card-tools">
              <button v-if="!isBuiltinPlugin(plugin.id)" type="button" class="plugins-panel-icon" :data-test="`plugin-reload-${plugin.id}`" :aria-label="labels.reload" :disabled="busy[plugin.id]" @click="reload(plugin)"><RotateCw :size="15" /></button>
              <button v-if="!isBuiltinPlugin(plugin.id)" type="button" class="plugins-panel-icon danger" :data-test="`plugin-uninstall-${plugin.id}`" :aria-label="labels.uninstall" :disabled="busy[plugin.id]" @click="uninstall(plugin)"><Trash2 :size="15" /></button>
              <button type="button" role="switch" class="plugin-switch" :class="{ on: plugin.enabled, loading: busy[plugin.id] }" :aria-checked="plugin.enabled" :aria-busy="busy[plugin.id]" :aria-label="`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name}`" :data-test="`plugin-toggle-${plugin.id}`" :disabled="busy[plugin.id]" @click="toggle(plugin)"><span /></button>
            </div>
          </header>
          <p v-if="plugin.loadError" class="plugin-load-error" role="alert" :data-test="`plugin-load-error-${plugin.id}`">{{ plugin.loadError }}</p>
          <div v-if="rowErrors[plugin.id]" class="plugin-row-error" role="alert" :data-test="`plugin-row-error-${plugin.id}`">
            <AlertTriangle :size="14" />
            <p>{{ rowErrors[plugin.id] }}</p>
            <button type="button" :data-test="`plugin-retry-${plugin.id}`" :disabled="busy[plugin.id]" @click="retryRow(plugin)"><LoaderCircle v-if="busy[plugin.id]" :size="13" class="spinning" />{{ labels.retry }}</button>
          </div>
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
              <span v-if="savedId === plugin.id" class="plugin-saved" data-test="plugin-saved">{{ zh ? "已保存" : "Saved" }}</span>
              <button type="submit" :data-test="`plugin-save-${plugin.id}`" :disabled="busy[plugin.id] || loading"><LoaderCircle v-if="busy[plugin.id]" :size="14" class="spinning" />{{ zh ? "保存配置" : "Save configuration" }}</button>
            </div>
          </form>
          <p v-else class="plugin-no-config">This plugin declares no configuration schema.</p>
        </article>
      </section>
      <div v-if="plugins.length > 0 && visibleGroups.length === 0" class="plugins-panel-empty plugin-filter-empty" data-test="plugin-filter-empty">
        <p>{{ emptyFilterLabel }}</p>
        <button type="button" data-test="plugin-filter-empty-clear" @click="clearFilters">{{ labels.clear }}</button>
      </div>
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
.plugins-panel { display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; min-height: 0; height: 100%; overflow-y: auto; overflow-x: hidden; padding: 0.875rem; background: var(--surface); }
.plugins-panel-header, .plugin-card-header { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 0.75rem; }
.plugins-panel-eyebrow { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.08em; text-transform: uppercase; }
.plugins-panel-title { display: flex; align-items: center; gap: 0.375rem; margin: 0.0625rem 0 0; font-size: 1rem; }
.plugins-panel-icon { display: inline-grid; place-items: center; width: 1.75rem; height: 1.75rem; flex: none; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.plugins-panel-icon:hover { background: var(--bg); color: var(--fg); }
.plugins-panel-icon.danger:hover { color: var(--danger); }
.plugins-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.25rem; padding: 0.1875rem; border-radius: 0.5rem; background: var(--bg); }
.plugins-tabs.has-web-shell { display: flex; overflow-x: auto; scrollbar-width: none; }
.plugins-tabs.has-web-shell button { flex: 1 0 auto; padding-inline: 0.5rem; white-space: nowrap; }
.plugins-tabs button { border: 0; border-radius: 0.375rem; background: transparent; color: var(--fg-muted); padding: 0.375rem 0.25rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugins-tabs button.active { background: var(--surface); color: var(--fg); box-shadow: 0 1px 3px color-mix(in srgb, black 12%, transparent); }
.plugin-toolbar { display: grid; flex: none; gap: 0.5rem; }
.plugin-search { display: flex; min-width: 0; align-items: center; gap: 0.4375rem; min-height: 2.5rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); color: var(--fg-muted); transition: border-color var(--dur-base) var(--ease); }
.plugin-search:focus-within { border-color: color-mix(in srgb, var(--fg) 28%, var(--border)); }
.plugin-search input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.plugin-search-clear { display: inline-grid; width: 1.75rem; height: 1.75rem; flex: none; place-items: center; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--fg-muted) 12%, transparent); color: var(--fg-muted); cursor: pointer; }
.plugin-search-clear:hover { color: var(--fg); background: color-mix(in srgb, var(--fg-muted) 20%, transparent); }
.plugin-status-overview { display: flex; min-width: 0; gap: 0.25rem; overflow-x: auto; scrollbar-width: none; }
.plugin-status-overview::-webkit-scrollbar { display: none; }
.plugin-status-filter { display: inline-flex; min-height: 2rem; flex: none; align-items: center; gap: 0.25rem; padding: 0 0.5rem; border: 1px solid transparent; border-radius: 999px; background: transparent; color: var(--fg-muted); font: inherit; font-size: 0.6875rem; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
.plugin-status-filter:hover { background: var(--bg); color: var(--fg); }
.plugin-status-filter.active { border-color: var(--border); background: var(--surface); color: var(--fg); }
.plugin-status-count { min-width: 1rem; border-radius: 999px; background: color-mix(in srgb, var(--fg-muted) 12%, transparent); padding: 0.0625rem 0.3125rem; color: var(--fg-muted); font-variant-numeric: tabular-nums; text-align: center; }
.plugin-status-filter.active .plugin-status-count { background: color-mix(in srgb, var(--fg) 9%, transparent); color: var(--fg); }
.plugin-status-dot { width: 0.375rem; height: 0.375rem; border-radius: 999px; background: var(--fg-muted); }
.plugin-status-filter.is-enabled .plugin-status-dot, .plugin-status.is-enabled .plugin-status-dot { background: var(--success); }
.plugin-status-filter.is-error .plugin-status-dot, .plugin-status.is-error .plugin-status-dot { background: var(--danger); }
.plugin-status-filter.is-disabled .plugin-status-dot, .plugin-status.is-disabled .plugin-status-dot { background: var(--fg-muted); }
.plugin-group { display: grid; min-width: 0; gap: 0.375rem; }
.plugin-group-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.25rem 0.125rem 0; }
.plugin-group-head h3 { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.plugin-group-head span { min-width: 1.125rem; border-radius: 999px; background: var(--bg); padding: 0.0625rem 0.3125rem; color: var(--fg-muted); font-size: 0.625rem; font-variant-numeric: tabular-nums; text-align: center; }

.plugins-panel-error, .plugin-load-error { margin: 0; padding: 0.5rem 0.625rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); font-size: 0.75rem; }
.plugins-panel-empty, .plugin-no-config, .plugin-local-copy, .plugin-cli-hint { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.plugin-card { display: grid; min-width: 0; gap: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 0.875rem; background: color-mix(in srgb, var(--surface) 64%, var(--bg)); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--fg) 4%, transparent); padding: 0.75rem; }
.plugin-card.is-error { border-color: color-mix(in srgb, var(--danger) 34%, var(--border)); }
.plugin-card.is-busy { background: color-mix(in srgb, var(--surface) 78%, var(--bg)); }
.plugin-card-glyph { display: grid; width: 2rem; height: 2rem; flex: none; place-items: center; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--surface); color: var(--fg-muted); }
.plugin-card-header { align-items: flex-start; }
.plugin-card-identity { min-width: 0; flex: 1; }
.plugin-card-title-line { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.plugin-card-identity h3 { min-width: 0; margin: 0; overflow-wrap: anywhere; font-size: 0.875rem; }
.plugin-card-meta { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.25rem; margin: 0.1875rem 0 0; color: var(--fg-muted); font-size: 0.6875rem; }
.plugin-card-meta code, .plugin-card-meta span { overflow-wrap: anywhere; }
.plugin-card-description { margin: 0.25rem 0 0; overflow-wrap: anywhere; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; }
.plugin-inherited-note { margin: 0.25rem 0 0; overflow-wrap: anywhere; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; }
.plugin-status { display: inline-flex; flex: none; align-items: center; gap: 0.1875rem; border-radius: 999px; padding: 0.125rem 0.375rem; font-size: 0.625rem; font-weight: 600; }
.plugin-status .plugin-status-dot { display: none; }
.plugin-status.is-enabled { background: color-mix(in srgb, var(--success) 12%, transparent); color: var(--success); }
.plugin-status.is-disabled { background: color-mix(in srgb, var(--fg-muted) 10%, transparent); color: var(--fg-muted); }
.plugin-status.is-error { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.plugin-badge { display: inline-block; margin-left: 0.25rem; border-radius: 999px; background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent); padding: 0.0625rem 0.375rem; font-size: 0.625rem; vertical-align: middle; }
.plugin-badge-builtin { background: var(--surface); color: var(--fg-muted); }
.plugin-card-tools { display: flex; flex: none; align-items: center; gap: 0.125rem; }
.plugin-switch { flex: none; position: relative; width: 2.125rem; height: 1.25rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); cursor: pointer; transition: background 160ms ease, border-color 160ms ease; }
.plugin-switch::before { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; }
.plugin-switch span { position: absolute; top: 0.125rem; left: 0.125rem; width: 0.875rem; height: 0.875rem; border-radius: 999px; background: var(--fg-muted); transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), background 160ms ease; }
.plugin-switch.on { background: var(--accent); border-color: var(--accent); }
.plugin-switch.on::before { background: var(--accent); }
.plugin-switch.on span { transform: translateX(0.875rem); background: white; }
.plugin-switch.loading { opacity: 0.6; }
.plugin-row-error { display: flex; min-width: 0; align-items: center; gap: 0.4375rem; margin-top: 0.625rem; border: 1px solid color-mix(in srgb, var(--danger) 22%, var(--border)); border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 8%, transparent); padding: 0.5rem 0.625rem; color: var(--danger); font-size: 0.6875rem; }
.plugin-row-error p { min-width: 0; flex: 1; margin: 0; overflow-wrap: anywhere; }
.plugin-row-error button { display: inline-flex; flex: none; min-height: 1.75rem; align-items: center; gap: 0.25rem; border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border)); border-radius: 0.375rem; background: var(--surface); color: var(--danger); padding: 0 0.5rem; font: inherit; font-size: 0.6875rem; font-weight: 600; cursor: pointer; }
.plugin-row-error button:disabled { cursor: default; opacity: 0.55; }
.plugin-filter-empty { display: grid; justify-items: center; gap: 0.5rem; border: 1px dashed var(--border); border-radius: 0.75rem; padding: 1.25rem 0.75rem; text-align: center; }
.plugin-filter-empty p { margin: 0; overflow-wrap: anywhere; }
.plugin-filter-empty button { border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.3125rem 0.625rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugin-extensions { margin-top: 0.625rem; min-width: 0; font-size: 0.6875rem; color: var(--fg-muted); }
.plugin-extensions p { margin: 0 0 0.25rem; }
.plugin-extensions ul { display: flex; min-width: 0; flex-wrap: wrap; gap: 0.25rem; list-style: none; margin: 0; padding: 0; }
.plugin-extensions li { min-width: 0; max-width: 100%; overflow: hidden; border-radius: 0.25rem; background: var(--surface); padding: 0.0625rem 0.3125rem; color: var(--fg); text-overflow: ellipsis; }
.plugin-extensions code { overflow-wrap: anywhere; }
.plugin-config { display: grid; min-width: 0; gap: 0.5rem; margin-top: 0.75rem; padding-top: 0.625rem; border-top: 1px solid var(--border); }
.plugin-config-title { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.plugin-field { display: grid; min-width: 0; gap: 0.1875rem; color: var(--fg-muted); font-size: 0.6875rem; }
.plugin-field > span { min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.plugin-field em { margin-left: 0.125rem; color: var(--danger); font-style: normal; }
.plugin-field input:not([type="checkbox"]), .plugin-field select, .plugin-field textarea, .plugin-install-row input { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.3125rem 0.4375rem; font: inherit; font-size: 0.75rem; }
.plugin-field textarea { resize: vertical; overflow-wrap: anywhere; word-break: break-word; white-space: pre-wrap; font-family: var(--font-mono, monospace); }
.plugin-field input[type="checkbox"] { justify-self: start; }
.plugin-field small { min-width: 0; overflow-wrap: anywhere; color: var(--fg-muted); font-size: 0.625rem; }
.plugin-config-actions { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0.5rem; }
.plugin-config-actions button, .plugin-install-button, .plugin-install-row button { display: inline-flex; min-width: 0; min-height: 1.875rem; align-items: center; justify-content: center; gap: 0.3125rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.3125rem 0.5rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugin-config-actions button:disabled, .plugin-install-button:disabled, .plugin-install-row button:disabled { cursor: default; opacity: 0.55; }
.plugin-saved { color: var(--success); font-size: 0.6875rem; }
.plugin-install-row { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr) auto; gap: 0.375rem; }
.plugin-market, .plugin-local { display: grid; min-width: 0; gap: 0.625rem; }
.plugin-agent-button { display: inline-flex; min-height: 2.5rem; align-items: center; justify-content: center; gap: 0.375rem; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border)); border-radius: 0.625rem; background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--fg); padding: 0.625rem; font: inherit; font-size: 0.8125rem; font-weight: 600; cursor: pointer; }
.plugin-local-copy { line-height: 1.5; overflow-wrap: anywhere; }
.plugin-web-shell { display: grid; gap: 0.75rem; }
.web-shell-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.web-shell-head > div { display: flex; align-items: center; gap: 0.375rem; }
.web-shell-head h3 { margin: 0; font-size: 0.9375rem; }
.web-shell-copy { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.55; }
.web-shell-status { display: grid; min-width: 0; gap: 0.25rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.web-shell-status span { color: var(--fg-muted); font-size: 0.6875rem; }
.web-shell-status strong { min-width: 0; overflow-wrap: anywhere; font-size: 0.875rem; }
.web-shell-status code { min-width: 0; overflow-wrap: anywhere; word-break: break-word; white-space: normal; color: var(--fg-muted); font-size: 0.6875rem; }
.web-shell-field { display: grid; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; }
.web-shell-field input, .web-shell-field select { width: 100%; box-sizing: border-box; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.4375rem 0.5rem; font: inherit; font-size: 0.75rem; }
.web-shell-actions { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.web-shell-actions button { display: inline-flex; align-items: center; justify-content: center; gap: 0.3125rem; min-height: 2rem; padding: 0.3125rem 0.5rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); font: inherit; font-size: 0.75rem; cursor: pointer; }
.web-shell-actions button:hover:not(:disabled) { border-color: var(--fg-muted); }
.web-shell-actions button.danger { color: var(--danger); }
.web-shell-actions button:disabled { cursor: default; opacity: 0.55; }
.plugin-cli-hint { margin-top: auto; padding-top: 0.5rem; border-top: 1px solid var(--border); line-height: 1.6; overflow-wrap: anywhere; }
.plugin-cli-hint code { overflow-wrap: anywhere; }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 1023px), (pointer: coarse) {
  .plugins-panel-icon { width: 2.75rem; height: 2.75rem; }
  .plugin-search { min-height: 2.75rem; }
  .plugin-search-clear { width: 2.375rem; height: 2.375rem; }
  .plugin-status-filter { min-height: 2.75rem; }
  .plugin-config-actions button, .plugin-install-button, .plugin-install-row button, .plugin-agent-button, .plugin-row-error button, .plugin-filter-empty button, .web-shell-actions button, .plugins-tabs button { min-height: 2.75rem; }
  .plugin-switch { width: 2.75rem; height: 2.75rem; border: 0; background: transparent; }
  .plugin-switch::before { inset: 0.75rem 0.3125rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); }
  .plugin-switch.on { background: transparent; border-color: transparent; }
  .plugin-switch.on::before { background: var(--accent); border-color: var(--accent); }
  .plugin-switch span { top: 50%; left: 0.4375rem; transform: translateY(-50%); }
  .plugin-switch.on span { transform: translate(1.125rem, -50%); background: white; }
}
@media (max-width: 390px) {
  .plugin-card-header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 0.5rem; }
  .plugin-card-glyph { width: 1.5rem; height: 1.5rem; border-radius: 0.4375rem; }
  .plugin-card-identity { min-width: 0; }
  .plugin-card-tools { width: auto; justify-content: flex-end; gap: 0; }
  .plugin-card-tools .plugin-switch { margin-left: 0.125rem; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .plugin-switch, .plugin-switch span, .plugin-status-filter { transition: none; }
}
</style>
