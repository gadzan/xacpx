<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { Blocks, RefreshCw, Search } from "lucide-vue-next";
import { useI18n } from "vue-i18n";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../../thread/store";
import type { RpcRouting } from "../../thread/transport";
import UiButton from "../UiButton.vue";
import UiSwitch from "../UiSwitch.vue";
import ClaudePluginAuditDialog from "./ClaudePluginAuditDialog.vue";
import ClaudeLocalImportDialog from "./ClaudeLocalImportDialog.vue";
import {
  auditNeedsConfirmation,
  catalogEntriesFromResponse,
  claudePluginRoute,
  compatibilityBadge,
  marketplaceSourceLabel,
  normalizeCatalogItem,
  normalizeClaudeAudit,
  normalizeInstalledPlugin,
  normalizeLocalScan,
  parseMarketplaceSourceInput,
  resolvePluginBinding,
  type ClaudeCatalogComponents,
  type ClaudeCatalogItem,
  type ClaudeCapabilityAudit,
  type ClaudeLocalImportRow,
  type ClaudeLocalScan,
  type ClaudeMarketplaceRecord,
  type ClaudePluginScope,
  type InstalledClaudePlugin,
} from "../../lib/claude-plugins";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId?: string;
  relay?: boolean;
  initialScope?: ClaudePluginScope;
  initialTarget?: string;
  initialWorkspaceId?: string;
  readOnly?: boolean;
}>(), { readOnly: false });

const { t } = useI18n();

type ClaudeView = "installed" | "discover";
type ComponentFilter = "all" | "skills" | "commands" | "agents" | "mcp" | "hooks" | "mod";
type AuditMode = "enable" | "install" | "update";

type ClaudeInstallTarget =
  | { kind: "marketplace"; marketplaceId: string; pluginName: string }
  | { kind: "local"; localPath: string };

type PendingAuditAction =
  | { kind: "enable"; pluginKey: string }
  | { kind: "install"; item: ClaudeCatalogItem; target: ClaudeInstallTarget }
  | { kind: "reenable"; pluginKey: string };

const view = ref<ClaudeView>("installed");
const scope = ref<ClaudePluginScope>(props.initialScope ?? "instance");
const scopeTarget = ref(props.initialTarget ?? "");
const scopeWorkspaceId = ref(props.initialWorkspaceId ?? "");
const componentFilter = ref<ComponentFilter>("all");
const search = ref("");

let disposed = false;
let epoch = 0;
let shownFor = "";

const loading = ref(false);
const failed = ref(false);
const marketplaces = ref<ClaudeMarketplaceRecord[]>([]);
const catalog = ref<ClaudeCatalogItem[]>([]);
const installedPlugins = ref<InstalledClaudePlugin[]>([]);
const localScan = ref<ClaudeLocalScan>({ marketplaces: [], plugins: [], warnings: [] });

const busy = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});
const escalatedKeys = reactive<Record<string, boolean>>({});
const confirmUninstallKey = ref("");
const purgeData = reactive<Record<string, boolean>>({});
const confirmMarketKey = ref("");

const marketplaceFormOpen = ref(false);
const marketplaceSourceInput = ref("");
const marketplaceId = ref("");
const marketplaceRef = ref("");
const marketplaceError = ref("");
const marketplaceNotice = ref("");
const scopeInstanceButton = ref<HTMLButtonElement | null>(null);
const scopeWorkspaceButton = ref<HTMLButtonElement | null>(null);
const scopeBotButton = ref<HTMLButtonElement | null>(null);

const auditOpen = ref(false);
const auditMode = ref<AuditMode>("enable");
const auditPluginName = ref("");
const auditData = ref<ClaudeCapabilityAudit | null>(null);
const auditRiskEscalated = ref(false);
const auditBusy = ref(false);
let pendingAuditAction: PendingAuditAction | null = null;

const importOpen = ref(false);
const importLoading = ref(false);
const importRows = ref<ClaudeLocalImportRow[]>([]);
const importBusy = ref(false);
const importError = ref("");

const route = computed<RpcRouting | null | undefined>(() => claudePluginRoute(props.relay, props.instanceId));
const needsMachine = computed(() => props.relay === true && !props.instanceId?.trim());
const targetKey = computed(() => route.value?.instanceId ?? "");
const locked = computed(() => props.readOnly === true);
const instanceKey = computed(() => props.instanceId?.trim() || "local");

const workspaceOptions = computed(() => {
  const list = (props.store.data.workspaces[instanceKey.value] ?? [])
    .filter((workspace) => workspace.kind !== "dedicated")
    .map((workspace) => ({ value: workspace.id, label: workspace.name || workspace.id }));
  if (scope.value === "workspace" && scopeTarget.value && !list.some((item) => item.value === scopeTarget.value)) {
    list.push({ value: scopeTarget.value, label: scopeTarget.value });
  }
  return list;
});
const botOptions = computed(() => {
  const list = props.store.threadsFor(instanceKey.value)
    .filter((thread) => thread.kind === "direct" || thread.kind === "session" || thread.kind === "topic")
    .map((thread) => ({ value: thread.id, label: thread.title || thread.id }));
  if (scope.value === "bot" && scopeTarget.value && !list.some((item) => item.value === scopeTarget.value)) {
    list.push({ value: scopeTarget.value, label: scopeTarget.value });
  }
  return list;
});
const botThread = computed<Thread | undefined>(() => {
  if (scope.value !== "bot" || !scopeTarget.value) return undefined;
  return props.store.threadById(instanceKey.value, scopeTarget.value)
    ?? props.store.threadsFor(instanceKey.value).find((thread) => thread.id === scopeTarget.value);
});
const activeTargetId = computed(() => (scope.value === "workspace" || scope.value === "bot" ? scopeTarget.value.trim() : undefined));
const activeWorkspaceId = computed(() => {
  if (scope.value === "workspace") return scopeTarget.value.trim();
  if (scope.value === "bot") return scopeWorkspaceId.value.trim() || botThread.value?.workspaceId || "";
  return "";
});
const scopeReady = computed(() => scope.value === "instance" || Boolean(scopeTarget.value.trim()));

const hasLocalImport = computed(() => localScan.value.plugins.length > 0 || localScan.value.marketplaces.length > 0);
const localImportGuideText = computed(() => t("claudePlugins.localImport.guide", {
  plugins: localScan.value.plugins.length,
  marketplaces: localScan.value.marketplaces.length,
}));

const filterOptions: Array<{ id: ComponentFilter; labelKey: string }> = [
  { id: "all", labelKey: "claudePlugins.filterAll" },
  { id: "skills", labelKey: "claudePlugins.filterSkills" },
  { id: "commands", labelKey: "claudePlugins.filterCommands" },
  { id: "agents", labelKey: "claudePlugins.filterAgents" },
  { id: "mcp", labelKey: "claudePlugins.filterMcp" },
  { id: "hooks", labelKey: "claudePlugins.filterHooks" },
  { id: "mod", labelKey: "claudePlugins.filterMod" },
];

function actionBusyKey(name: string): string {
  return `${targetKey.value}::${name}`;
}
function isBusy(name: string): boolean {
  return busy[actionBusyKey(name)] === true;
}
function errorFor(name: string): string | undefined {
  return errors[actionBusyKey(name)];
}
function setError(name: string, message: string): void {
  errors[actionBusyKey(name)] = message;
}
function clearError(name: string): void {
  delete errors[actionBusyKey(name)];
}

function call<T>(method: string, input: unknown = {}): Promise<T> {
  const routing = route.value;
  if (routing === null) return Promise.reject(new Error("no-machine"));
  return props.store.rpc<T>(method, input, routing);
}

function stale(current: number, target: string): boolean {
  return disposed || current !== epoch || target !== targetKey.value;
}

function resetMachineState(): void {
  marketplaces.value = [];
  catalog.value = [];
  installedPlugins.value = [];
  localScan.value = { marketplaces: [], plugins: [], warnings: [] };
  for (const key of Object.keys(busy)) delete busy[key];
  for (const key of Object.keys(errors)) delete errors[key];
  for (const key of Object.keys(escalatedKeys)) delete escalatedKeys[key];
  for (const key of Object.keys(purgeData)) delete purgeData[key];
  confirmUninstallKey.value = "";
  confirmMarketKey.value = "";
  marketplaceFormOpen.value = false;
  marketplaceError.value = "";
  marketplaceNotice.value = "";
  auditOpen.value = false;
  pendingAuditAction = null;
  importOpen.value = false;
  importRows.value = [];
  importError.value = "";
}

function normalizeMarketplaces(raw: unknown): ClaudeMarketplaceRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .filter((entry) => typeof entry.id === "string")
    .map((entry) => ({
      id: entry.id as string,
      ...(typeof entry.name === "string" ? { name: entry.name } : {}),
      source: entry.source,
      ...(typeof entry.owner === "object" && entry.owner !== null ? { owner: entry.owner as ClaudeMarketplaceRecord["owner"] } : {}),
      ...(typeof entry.metadata === "object" && entry.metadata !== null ? { metadata: entry.metadata as ClaudeMarketplaceRecord["metadata"] } : {}),
      ...(typeof entry.rootPath === "string" ? { rootPath: entry.rootPath } : {}),
      ...(entry.official === true ? { official: true } : {}),
      ...(typeof entry.lastSyncedAt === "string" ? { lastSyncedAt: entry.lastSyncedAt } : {}),
    }));
}

async function inspectInstalledItem(item: ClaudeCatalogItem, current: number, target: string): Promise<InstalledClaudePlugin | null> {
  try {
    const result = await call<{ plugin?: unknown }>("plugin.claude_plugins.inspect", { key: item.key });
    if (stale(current, target)) return null;
    const installed = normalizeInstalledPlugin(result?.plugin);
    if (!installed) {
      setError(item.key, t("claudePlugins.listFailed"));
      return null;
    }
    return installed;
  } catch {
    if (!stale(current, target)) setError(item.key, t("claudePlugins.listFailed"));
    return null;
  }
}

async function loadInstalled(items: ClaudeCatalogItem[], current: number, target: string): Promise<InstalledClaudePlugin[]> {
  const installedItems = items.filter((item) => item.installed === true);
  const results = await Promise.all(installedItems.map((item) => inspectInstalledItem(item, current, target)));
  if (stale(current, target)) return [];
  return results.filter((entry): entry is InstalledClaudePlugin => entry !== null);
}

async function load(): Promise<void> {
  const current = ++epoch;
  const routing = route.value;
  if (props.relay === true && routing === null) {
    resetMachineState();
    loading.value = false;
    failed.value = false;
    return;
  }
  const target = routing?.instanceId ?? "";
  if (target !== shownFor) {
    resetMachineState();
    shownFor = target;
  }
  loading.value = true;
  failed.value = false;
  try {
    const [marketResult, catalogResult, scanResult] = await Promise.all([
      call<{ marketplaces?: unknown }>("plugin.claude_plugins.marketplaces.list", {}),
      call<{ entries?: unknown; plugins?: unknown }>("plugin.claude_plugins.catalog", {}),
      call<{ marketplaces?: unknown; plugins?: unknown; warnings?: unknown }>("plugin.claude_plugins.local_claude.scan", {})
        .catch(() => ({ marketplaces: [], plugins: [], warnings: [] })),
    ]);
    if (stale(current, target)) return;
    const nextItems = catalogEntriesFromResponse(catalogResult)
      .map(normalizeCatalogItem)
      .filter((item): item is ClaudeCatalogItem => item !== null);
    const installed = await loadInstalled(nextItems, current, target);
    if (stale(current, target)) return;
    marketplaces.value = normalizeMarketplaces(marketResult?.marketplaces);
    catalog.value = nextItems;
    installedPlugins.value = installed;
    localScan.value = normalizeLocalScan(scanResult);
  } catch {
    if (!stale(current, target)) failed.value = true;
  } finally {
    if (!stale(current, target)) loading.value = false;
  }
}

watch(
  () => [props.relay === true, props.instanceId?.trim() ?? ""] as const,
  () => { void load(); },
  { immediate: true },
);
watch(
  () => [props.initialScope, props.initialTarget, props.initialWorkspaceId] as const,
  ([nextScope, nextTarget, nextWorkspace]) => {
    if (nextScope) scope.value = nextScope;
    if (nextTarget !== undefined) scopeTarget.value = nextTarget;
    if (nextWorkspace !== undefined) scopeWorkspaceId.value = nextWorkspace;
  },
);
watch(scope, (next) => {
  if (next === "workspace" && !scopeTarget.value.trim() && workspaceOptions.value[0]) {
    scopeTarget.value = workspaceOptions.value[0].value;
  }
  if (next === "bot" && !scopeTarget.value.trim() && botOptions.value[0]) {
    scopeTarget.value = botOptions.value[0].value;
  }
});

onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});

function setScope(next: ClaudePluginScope): void {
  scope.value = next;
}

function focusActiveScopeButton(): void {
  const active = scope.value === "workspace"
    ? scopeWorkspaceButton.value
    : scope.value === "bot" ? scopeBotButton.value : scopeInstanceButton.value;
  active?.focus({ preventScroll: true });
}

onMounted(async () => {
  const deepLinked = Boolean(props.initialScope || props.initialTarget?.trim() || props.initialWorkspaceId?.trim());
  if (!deepLinked) return;
  await nextTick();
  if (disposed) return;
  focusActiveScopeButton();
});

function updateInstalledPlugin(next: InstalledClaudePlugin): void {
  installedPlugins.value = installedPlugins.value.map((plugin) => plugin.key === next.key ? next : plugin);
}

function applyBindingFallback(key: string, enabled: boolean): void {
  installedPlugins.value = installedPlugins.value.map((plugin) => {
    if (plugin.key !== key) return plugin;
    const bindings = {
      ...plugin.bindings,
      workspaces: { ...plugin.bindings.workspaces },
      bots: { ...plugin.bindings.bots },
    };
    if (scope.value === "workspace" && activeTargetId.value) bindings.workspaces[activeTargetId.value] = enabled;
    else if (scope.value === "bot" && activeTargetId.value) bindings.bots[activeTargetId.value] = enabled;
    else bindings.instanceEnabled = enabled;
    return { ...plugin, bindings };
  });
}

function bindingFor(plugin: InstalledClaudePlugin) {
  if (!scopeReady.value) return { explicit: false, effective: false, source: "instance" as const };
  return resolvePluginBinding(plugin.bindings, scope.value, activeTargetId.value, activeWorkspaceId.value || undefined);
}

function effectiveLabel(plugin: InstalledClaudePlugin): string {
  const binding = bindingFor(plugin);
  if (!scopeReady.value) return t("claudePlugins.scopeNotSelected");
  const state = binding.effective ? t("claudePlugins.enabled") : t("claudePlugins.disabled");
  const source = binding.source === "bot"
    ? t("claudePlugins.effectiveSourceBot")
    : binding.source === "workspace"
      ? t("claudePlugins.effectiveSourceWorkspace")
      : t("claudePlugins.effectiveSourceInstance");
  return `${state} · ${source}`;
}

function compatibilityLabel(audit: ClaudeCapabilityAudit | null, components?: ClaudeCatalogComponents): string {
  const badge = compatibilityBadge(audit, components);
  if (badge === "pane-ui") return t("claudePlugins.compatibilityPane");
  if (badge === "all-engines") return t("claudePlugins.compatibilityAllEngines");
  return t("claudePlugins.compatibilityNative");
}

function riskLabel(level: string | undefined | null): string {
  if (level === "high") return t("claudePlugins.riskHigh");
  if (level === "medium") return t("claudePlugins.riskMedium");
  if (level === "low") return t("claudePlugins.riskLow");
  return t("claudePlugins.riskUnknown");
}

function pluginRisk(plugin: InstalledClaudePlugin): string {
  return riskLabel(plugin.audit?.riskLevel ?? null);
}

function needsAudit(plugin: InstalledClaudePlugin): boolean {
  return auditNeedsConfirmation(plugin.audit);
}

function isHighRisk(plugin: InstalledClaudePlugin): boolean {
  return !plugin.audit || auditNeedsConfirmation(plugin.audit);
}

function openAudit(
  mode: AuditMode,
  pluginName: string,
  audit: ClaudeCapabilityAudit | null,
  pending: PendingAuditAction,
  riskEscalated = false,
): void {
  auditMode.value = mode;
  auditPluginName.value = pluginName;
  auditData.value = audit;
  auditRiskEscalated.value = riskEscalated;
  pendingAuditAction = pending;
  auditOpen.value = true;
}

function closeAudit(): void {
  if (auditBusy.value) return;
  auditOpen.value = false;
  pendingAuditAction = null;
  auditRiskEscalated.value = false;
}

async function setBinding(key: string, enabled: boolean, acknowledgeRisk: boolean): Promise<boolean> {
  if (locked.value && enabled) return false;
  const routing = route.value;
  if (props.relay === true && routing === null) return false;
  if (!scopeReady.value) return false;
  const name = `toggle:${key}`;
  if (isBusy(name)) return false;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  clearError(key);
  try {
    const input: Record<string, unknown> = {
      key,
      scope: scope.value,
      enabled,
      ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
    };
    if (scope.value === "workspace" && activeTargetId.value) input.workspaceId = activeTargetId.value;
    if (scope.value === "bot" && activeTargetId.value) input.botId = activeTargetId.value;
    const result = await call<{ plugin?: unknown }>("plugin.claude_plugins.bindings.set", input);
    if (stale(current, target)) return false;
    const updated = normalizeInstalledPlugin(result?.plugin);
    if (updated) updateInstalledPlugin(updated);
    else applyBindingFallback(key, enabled);
    if (enabled) delete escalatedKeys[key];
    return true;
  } catch {
    if (!stale(current, target)) setError(key, t("claudePlugins.toggleFailed"));
    return false;
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function togglePlugin(plugin: InstalledClaudePlugin): Promise<void> {
  if (locked.value || !scopeReady.value) return;
  const binding = bindingFor(plugin);
  const next = !binding.effective;
  if (next && needsAudit(plugin)) {
    openAudit("enable", plugin.name, plugin.audit, { kind: "enable", pluginKey: plugin.key });
    return;
  }
  await setBinding(plugin.key, next, false);
}

function installInput(target: ClaudeInstallTarget, acknowledgeRisk: boolean): Record<string, unknown> {
  if (target.kind === "local") {
    return {
      localPath: target.localPath,
      enable: false,
      ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
    };
  }
  return {
    marketplaceId: target.marketplaceId,
    pluginName: target.pluginName,
    enable: false,
    ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
  };
}

async function performInstall(
  item: ClaudeCatalogItem,
  installTarget: ClaudeInstallTarget,
  acknowledgeRisk: boolean,
  current: number,
  target: string,
): Promise<boolean> {
  try {
    await call("plugin.claude_plugins.install", installInput(installTarget, acknowledgeRisk));
    if (stale(current, target)) return false;
    await load();
    return true;
  } catch {
    if (!stale(current, target)) setError(item.key, t("claudePlugins.installFailed"));
    return false;
  }
}

async function installPlugin(item: ClaudeCatalogItem, installTarget: ClaudeInstallTarget, acknowledgeRisk: boolean): Promise<boolean> {
  if (locked.value) return false;
  const name = `install:${item.key}`;
  if (isBusy(name)) return false;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  clearError(item.key);
  try {
    return await performInstall(item, installTarget, acknowledgeRisk, current, target);
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function startInstall(item: ClaudeCatalogItem): Promise<void> {
  if (locked.value) return;
  const name = `install:${item.key}`;
  if (isBusy(name)) return;
  clearError(item.key);
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  try {
    const inspectInput = item.installed
      ? { key: item.key }
      : { marketplaceId: item.marketplaceId, pluginName: item.name };
    const inspected = await call<{ audit?: unknown }>("plugin.claude_plugins.inspect", inspectInput);
    if (stale(current, target)) return;
    const audit = normalizeClaudeAudit(inspected?.audit);
    const installTarget: ClaudeInstallTarget = { kind: "marketplace", marketplaceId: item.marketplaceId, pluginName: item.name };
    if (audit && !auditNeedsConfirmation(audit)) {
      await performInstall(item, installTarget, false, current, target);
      return;
    }
    delete busy[busyKey];
    openAudit("install", item.name, audit, { kind: "install", item, target: installTarget });
  } catch {
    if (!stale(current, target)) setError(item.key, t("claudePlugins.installFailed"));
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function updatePlugin(plugin: InstalledClaudePlugin): Promise<void> {
  if (locked.value) return;
  const name = `update:${plugin.key}`;
  if (isBusy(name)) return;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  clearError(plugin.key);
  try {
    const result = await call<{ plugin?: unknown; riskEscalated?: boolean }>("plugin.claude_plugins.update", { key: plugin.key });
    if (stale(current, target)) return;
    const updated = normalizeInstalledPlugin(result?.plugin) ?? plugin;
    updateInstalledPlugin(updated);
    if (result?.riskEscalated === true) {
      escalatedKeys[plugin.key] = true;
      openAudit("update", updated.name, updated.audit, { kind: "reenable", pluginKey: updated.key }, true);
    } else {
      delete escalatedKeys[plugin.key];
    }
  } catch {
    if (!stale(current, target)) setError(plugin.key, t("claudePlugins.updateFailed"));
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function uninstallPlugin(plugin: InstalledClaudePlugin): Promise<void> {
  if (locked.value) return;
  if (confirmUninstallKey.value !== plugin.key) {
    confirmUninstallKey.value = plugin.key;
    return;
  }
  const name = `uninstall:${plugin.key}`;
  if (isBusy(name)) return;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  clearError(plugin.key);
  try {
    await call("plugin.claude_plugins.uninstall", { key: plugin.key, purgeData: purgeData[plugin.key] === true });
    if (stale(current, target)) return;
    installedPlugins.value = installedPlugins.value.filter((entry) => entry.key !== plugin.key);
    catalog.value = catalog.value.map((entry) => entry.key === plugin.key ? { ...entry, installed: false, enabled: false } : entry);
    confirmUninstallKey.value = "";
    delete purgeData[plugin.key];
  } catch {
    if (!stale(current, target)) setError(plugin.key, t("claudePlugins.uninstallFailed"));
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function onAuditConfirm(): Promise<void> {
  const pending = pendingAuditAction;
  if (!pending || auditBusy.value || auditData.value === null) return;
  auditBusy.value = true;
  let ok = false;
  try {
    if (pending.kind === "install") ok = await installPlugin(pending.item, pending.target, true);
    else ok = await setBinding(pending.pluginKey, true, true);
  } finally {
    auditBusy.value = false;
  }
  if (ok) {
    auditOpen.value = false;
    pendingAuditAction = null;
    auditRiskEscalated.value = false;
  }
}

function marketplaceName(record: ClaudeMarketplaceRecord): string {
  return record.name || record.id;
}

async function addMarketplace(): Promise<void> {
  const input = marketplaceSourceInput.value.trim();
  if (!input || isBusy("marketplace-add")) return;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey("marketplace-add");
  busy[busyKey] = true;
  marketplaceError.value = "";
  marketplaceNotice.value = "";
  try {
    const parsed = parseMarketplaceSourceInput(input, marketplaceRef.value);
    const cleanId = marketplaceId.value.trim();
    await call("plugin.claude_plugins.marketplaces.add", {
      source: parsed,
      ...(cleanId ? { id: cleanId } : {}),
    });
    if (stale(current, target)) return;
    marketplaceSourceInput.value = "";
    marketplaceId.value = "";
    marketplaceRef.value = "";
    marketplaceFormOpen.value = false;
    await load();
  } catch {
    if (!stale(current, target)) marketplaceError.value = t("claudePlugins.marketplaceFailed");
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function syncMarketplace(id?: string): Promise<void> {
  const ids = id ? [id] : marketplaces.value.map((record) => record.id);
  if (!ids.length) {
    marketplaceNotice.value = t("claudePlugins.marketplaceSynced", { count: 0 });
    return;
  }
  const name = id ? `sync:${id}` : "sync-all";
  if (isBusy(name)) return;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  marketplaceError.value = "";
  marketplaceNotice.value = "";
  try {
    let synced = 0;
    const failed: string[] = [];
    for (const marketId of ids) {
      if (stale(current, target)) return;
      try {
        const result = await call<{ marketplace?: unknown }>("plugin.claude_plugins.marketplaces.sync", { id: marketId });
        if (stale(current, target)) return;
        if (!result?.marketplace) throw new Error("marketplace sync returned no record");
        synced += 1;
      } catch {
        failed.push(marketId);
      }
    }
    if (stale(current, target)) return;
    if (failed.length) {
      marketplaceError.value = t("claudePlugins.marketplaceSyncSummary", {
        synced,
        failed: failed.length,
        errors: failed.join(", "),
      });
    } else {
      marketplaceNotice.value = t("claudePlugins.marketplaceSynced", { count: synced });
    }
    await load();
  } catch {
    if (!stale(current, target)) marketplaceError.value = t("claudePlugins.marketplaceFailed");
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function removeMarketplace(record: ClaudeMarketplaceRecord): Promise<void> {
  if (confirmMarketKey.value !== record.id) {
    confirmMarketKey.value = record.id;
    return;
  }
  const name = `market-remove:${record.id}`;
  if (isBusy(name)) return;
  const current = epoch;
  const target = targetKey.value;
  const busyKey = actionBusyKey(name);
  busy[busyKey] = true;
  marketplaceError.value = "";
  try {
    await call("plugin.claude_plugins.marketplaces.remove", { marketplaceId: record.id });
    if (stale(current, target)) return;
    confirmMarketKey.value = "";
    await load();
  } catch {
    if (!stale(current, target)) marketplaceError.value = t("claudePlugins.marketplaceFailed");
  } finally {
    if (!disposed) delete busy[busyKey];
  }
}

async function openLocalImport(): Promise<void> {
  importOpen.value = true;
  importLoading.value = true;
  importError.value = "";
  importRows.value = [];
  const current = epoch;
  const target = targetKey.value;
  const list = localScan.value.plugins;
  try {
    const rows = await Promise.all(list.map(async (item) => {
      let audit: ClaudeCapabilityAudit | null = null;
      try {
        const input = item.installPath ? { localPath: item.installPath } : { key: item.key };
        const result = await call<{ audit?: unknown }>("plugin.claude_plugins.inspect", input);
        audit = normalizeClaudeAudit(result?.audit);
      } catch {
        audit = null;
      }
      return { item, audit, checked: audit !== null && !auditNeedsConfirmation(audit) };
    }));
    if (stale(current, target)) return;
    importRows.value = rows;
  } finally {
    if (!stale(current, target)) importLoading.value = false;
  }
}

async function confirmLocalImport(keys: string[]): Promise<void> {
  if (importBusy.value) return;
  importBusy.value = true;
  importError.value = "";
  const current = epoch;
  const target = targetKey.value;
  const failures: string[] = [];
  const selected = importRows.value.filter((row) => keys.includes(row.item.key));
  try {
    for (const row of selected) {
      if (!row.audit) {
        failures.push(row.item.name);
        continue;
      }
      const path = row.item.installPath;
      if (!path) {
        failures.push(row.item.name);
        continue;
      }
      try {
        await call("plugin.claude_plugins.install", {
          localPath: path,
          enable: false,
          ...(auditNeedsConfirmation(row.audit) ? { acknowledgeRisk: true } : {}),
        });
      } catch {
        failures.push(row.item.name);
      }
    }
    if (stale(current, target)) return;
    if (failures.length) {
      importError.value = t("claudePlugins.localImport.failed", { errors: failures.join(", ") });
      return;
    }
    importOpen.value = false;
    importRows.value = [];
    await load();
  } finally {
    importBusy.value = false;
  }
}

function matchesComponentFilter(item: ClaudeCatalogItem, filter: ComponentFilter): boolean {
  if (filter === "all") return true;
  const components = item.components;
  if (!components) return false;
  if (filter === "skills") return components.skills.length > 0;
  if (filter === "commands") return components.commands.length > 0;
  if (filter === "agents") return components.agents.length > 0;
  if (filter === "mcp") return components.mcpServers.length > 0;
  if (filter === "hooks") return components.hooks;
  if (filter === "mod") return components.mod;
  return true;
}

const filteredCatalog = computed(() => {
  const query = search.value.trim().toLowerCase();
  return catalog.value.filter((item) => {
    if (!matchesComponentFilter(item, componentFilter.value)) return false;
    if (!query) return true;
    return `${item.name} ${item.marketplaceId} ${item.description ?? ""} ${(item.tags ?? []).join(" ")}`.toLowerCase().includes(query);
  });
});

const sortedInstalled = computed(() => [...installedPlugins.value].sort((left, right) => left.name.localeCompare(right.name)));

function marketplaceSource(record: ClaudeMarketplaceRecord): string {
  return marketplaceSourceLabel(record.source);
}
</script>

<template>
  <section class="claude-plugins-section" data-test="claude-plugin-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ t("claudePlugins.title") }}</h2>
        <p>{{ t("claudePlugins.hint") }}</p>
      </div>
      <UiButton
        variant="secondary"
        size="sm"
        data-test="claude-plugins-refresh"
        :disabled="loading || needsMachine"
        :busy="loading"
        @click="load"
      >{{ t("claudePlugins.refresh") }}</UiButton>
    </div>

    <p v-if="needsMachine" class="settings-note" data-test="claude-plugins-pick-machine" role="status">
      {{ t("claudePlugins.pickMachine") }}
    </p>
    <div
      v-else
      class="claude-plugins-toolbar"
      data-test="claude-plugins-toolbar"
    >
      <div class="claude-view-switch" role="tablist" :aria-label="t('claudePlugins.viewLabel')">
        <button
          type="button"
          role="tab"
          :aria-selected="view === 'installed'"
          :class="{ 'is-active': view === 'installed' }"
          data-test="claude-view-installed"
          @click="view = 'installed'"
        >{{ t("claudePlugins.viewInstalled") }}</button>
        <button
          type="button"
          role="tab"
          :aria-selected="view === 'discover'"
          :class="{ 'is-active': view === 'discover' }"
          data-test="claude-view-discover"
          @click="view = 'discover'"
        >{{ t("claudePlugins.viewDiscover") }}</button>
      </div>
    </div>

    <template v-if="!needsMachine">
      <div v-if="locked" class="claude-readonly" role="status" data-test="claude-readonly-notice">
        <strong>{{ t("claudePlugins.readOnlyTitle") }}</strong>
        <span>{{ t("claudePlugins.readOnlyNotice") }}</span>
      </div>

      <div v-if="failed" class="settings-inline-error" role="alert" data-test="claude-plugins-error">
        <span>{{ t("claudePlugins.failed") }}</span>
        <UiButton variant="secondary" size="sm" data-test="claude-plugins-retry" :disabled="loading" :busy="loading" @click="load">
          {{ t("claudePlugins.retry") }}
        </UiButton>
      </div>
      <p v-if="loading && !catalog.length && !installedPlugins.length" class="settings-note" data-test="claude-plugins-loading" role="status">
        {{ t("claudePlugins.loading") }}
      </p>

      <div v-if="hasLocalImport && !loading" class="claude-local-guide" data-test="claude-local-import-guide">
        <span>{{ localImportGuideText }}</span>
        <UiButton variant="secondary" size="sm" data-test="claude-local-import-open" @click="openLocalImport">
          {{ t("claudePlugins.localImport.openGuide") }}
        </UiButton>
      </div>

      <template v-if="view === 'installed'">
        <div class="claude-scope-bar" data-test="claude-scope-bar">
          <div class="claude-scope-tabs" role="group" :aria-label="t('claudePlugins.scopeLabel')">
            <button
              ref="scopeInstanceButton"
              type="button"
              :class="{ 'is-selected': scope === 'instance' }"
              :aria-pressed="scope === 'instance'"
              data-test="claude-scope-instance"
              @click="setScope('instance')"
            >{{ t("claudePlugins.scopeInstance") }}</button>
            <button
              ref="scopeWorkspaceButton"
              type="button"
              :class="{ 'is-selected': scope === 'workspace' }"
              :aria-pressed="scope === 'workspace'"
              data-test="claude-scope-workspace"
              @click="setScope('workspace')"
            >{{ t("claudePlugins.scopeWorkspace") }}</button>
            <button
              ref="scopeBotButton"
              type="button"
              :class="{ 'is-selected': scope === 'bot' }"
              :aria-pressed="scope === 'bot'"
              data-test="claude-scope-bot"
              @click="setScope('bot')"
            >{{ t("claudePlugins.scopeBot") }}</button>
          </div>
          <label v-if="scope !== 'instance'" class="claude-scope-target">
            <span>{{ t("claudePlugins.scopeTargetLabel") }}</span>
            <select
              v-if="(scope === 'workspace' ? workspaceOptions : botOptions).length"
              v-model="scopeTarget"
              data-test="claude-scope-target"
              :aria-label="t('claudePlugins.scopeTargetLabel')"
            >
              <option
                v-for="option in (scope === 'workspace' ? workspaceOptions : botOptions)"
                :key="option.value"
                :value="option.value"
              >{{ option.label }}</option>
            </select>
            <input
              v-else
              v-model="scopeTarget"
              type="text"
              data-test="claude-scope-target"
              :aria-label="t('claudePlugins.scopeTargetLabel')"
              :placeholder="scope === 'workspace' ? t('claudePlugins.scopeTargetWorkspacePlaceholder') : t('claudePlugins.scopeTargetBotPlaceholder')"
            />
          </label>
        </div>
        <p v-if="!scopeReady" class="settings-note" data-test="claude-scope-not-selected" role="status">
          {{ t("claudePlugins.scopeNotSelected") }}
        </p>

        <ul v-if="sortedInstalled.length" class="claude-plugin-grid" data-test="claude-installed-grid">
          <li
            v-for="plugin in sortedInstalled"
            :key="plugin.key"
            class="claude-plugin-card"
            :data-test="`claude-plugin-card-${plugin.key}`"
          >
            <div class="claude-card-head">
              <span class="claude-card-title-wrap">
                <span class="claude-card-icon" aria-hidden="true"><Blocks :size="15" /></span>
                <span class="min-w-0">
                  <strong class="claude-card-title" :title="plugin.name">{{ plugin.name }}</strong>
                  <small class="claude-card-sub" :title="`${plugin.version} · ${plugin.marketplaceId}`">
                    {{ plugin.version ? `v${plugin.version}` : plugin.marketplaceId }}{{ plugin.version ? ` · ${plugin.marketplaceId}` : "" }}
                  </small>
                </span>
              </span>
              <UiSwitch
                :test-id="`claude-plugin-toggle-${plugin.key}`"
                :checked="bindingFor(plugin).effective"
                :label="`${t('claudePlugins.enabled')} ${plugin.name}`"
                :busy="isBusy(`toggle:${plugin.key}`)"
                :disabled="locked || !scopeReady || isBusy(`toggle:${plugin.key}`)"
                @toggle="togglePlugin(plugin)"
              />
            </div>
            <div class="claude-card-badges">
              <span class="claude-badge" :data-test="`claude-compat-${plugin.key}`">{{ compatibilityLabel(plugin.audit) }}</span>
              <span class="claude-badge" :data-tone="plugin.audit?.riskLevel ?? 'unknown'" :data-test="`claude-risk-${plugin.key}`">
                {{ pluginRisk(plugin) }}
              </span>
              <span v-if="plugin.audit && auditNeedsConfirmation(plugin.audit) && !plugin.riskAcknowledgedAt" class="claude-badge" data-tone="warning">
                {{ t("claudePlugins.auditNotAcknowledged") }}
              </span>
            </div>
            <p class="claude-card-effective" :data-test="`claude-effective-${plugin.key}`">
              {{ t("claudePlugins.effectiveInSession") }}: {{ effectiveLabel(plugin) }}
            </p>
            <p v-if="escalatedKeys[plugin.key]" class="claude-card-escalated" role="status" data-test="claude-risk-escalated-notice">
              {{ t("claudePlugins.riskEscalatedNotice") }}
            </p>
            <p v-if="errorFor(plugin.key)" class="claude-card-error" role="alert" :data-test="`claude-plugin-error-${plugin.key}`">
              {{ errorFor(plugin.key) }}
            </p>
            <div class="claude-card-actions">
              <UiButton
                variant="secondary"
                size="sm"
                :data-test="`claude-plugin-update-${plugin.key}`"
                :disabled="locked || isBusy(`update:${plugin.key}`) || isBusy(`uninstall:${plugin.key}`)"
                :busy="isBusy(`update:${plugin.key}`)"
                @click="updatePlugin(plugin)"
              >{{ isBusy(`update:${plugin.key}`) ? t("claudePlugins.updating") : t("claudePlugins.update") }}</UiButton>
              <UiButton
                variant="danger-ghost"
                size="sm"
                :data-test="`claude-plugin-uninstall-${plugin.key}`"
                :disabled="locked || isBusy(`uninstall:${plugin.key}`) || isBusy(`update:${plugin.key}`)"
                :busy="isBusy(`uninstall:${plugin.key}`)"
                @click="uninstallPlugin(plugin)"
              >{{ isBusy(`uninstall:${plugin.key}`) ? t("claudePlugins.uninstalling") : confirmUninstallKey === plugin.key ? t("claudePlugins.confirmUninstall") : t("claudePlugins.uninstall") }}</UiButton>
              <UiButton
                v-if="confirmUninstallKey === plugin.key"
                variant="ghost"
                size="sm"
                data-test="claude-plugin-uninstall-cancel"
                :disabled="isBusy(`uninstall:${plugin.key}`)"
                @click="confirmUninstallKey = ''"
              >{{ t("claudePlugins.cancel") }}</UiButton>
            </div>
            <label v-if="confirmUninstallKey === plugin.key" class="claude-purge-toggle">
              <input v-model="purgeData[plugin.key]" type="checkbox" />
              <span>{{ t("claudePlugins.purgeData") }}</span>
            </label>
          </li>
        </ul>
        <p v-else-if="!loading && !failed" class="settings-note" data-test="claude-installed-empty" role="status">
          {{ t("claudePlugins.installedEmpty") }}
        </p>
      </template>

      <template v-else>
        <div class="claude-marketplaces" data-test="claude-marketplaces-bar">
          <div class="claude-marketplaces-head">
            <h3>{{ t("claudePlugins.marketplacesLabel") }}</h3>
            <div class="claude-marketplaces-actions">
              <UiButton
                variant="secondary"
                size="sm"
                data-test="claude-marketplace-sync-all"
                :disabled="locked || isBusy('sync-all') || !marketplaces.length"
                :busy="isBusy('sync-all')"
                @click="syncMarketplace()"
              >
                <RefreshCw :size="13" aria-hidden="true" />
                {{ isBusy('sync-all') ? t("claudePlugins.marketplaceSyncing") : t("claudePlugins.marketplaceSyncAll") }}
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                data-test="claude-marketplace-add-toggle"
                :disabled="locked"
                @click="marketplaceFormOpen = !marketplaceFormOpen"
              >{{ t("claudePlugins.marketplaceAdd") }}</UiButton>
            </div>
          </div>
          <p v-if="!marketplaces.length" class="claude-marketplaces-empty">{{ t("claudePlugins.marketplacesEmpty") }}</p>
          <ul v-else class="claude-marketplace-list">
            <li
              v-for="market in marketplaces"
              :key="market.id"
              class="claude-marketplace-row"
              :data-test="`claude-marketplace-${market.id}`"
            >
              <span class="min-w-0">
                <strong>{{ marketplaceName(market) }}</strong>
                <small>{{ marketplaceSource(market) }}</small>
              </span>
              <span class="claude-marketplace-row-actions">
                <UiButton
                  variant="ghost"
                  size="sm"
                  :data-test="`claude-marketplace-sync-${market.id}`"
                  :disabled="locked || isBusy(`sync:${market.id}`) || isBusy('sync-all')"
                  :busy="isBusy(`sync:${market.id}`)"
                  @click="syncMarketplace(market.id)"
                >{{ isBusy(`sync:${market.id}`) ? t("claudePlugins.marketplaceSyncing") : t("claudePlugins.marketplaceSync") }}</UiButton>
                <UiButton
                  variant="danger-ghost"
                  size="sm"
                  :data-test="`claude-marketplace-remove-${market.id}`"
                  :disabled="locked || isBusy(`market-remove:${market.id}`)"
                  @click="removeMarketplace(market)"
                >{{ confirmMarketKey === market.id ? t("claudePlugins.marketplaceRemoveConfirm") : t("claudePlugins.marketplaceRemove") }}</UiButton>
              </span>
            </li>
          </ul>
          <form v-if="marketplaceFormOpen" class="claude-marketplace-form" data-test="claude-marketplace-add-form" @submit.prevent="addMarketplace">
            <h4>{{ t("claudePlugins.marketplaceAddTitle") }}</h4>
            <div class="claude-form-grid">
              <label>
                <span>{{ t("claudePlugins.marketplaceSource") }}</span>
                <input
                  v-model="marketplaceSourceInput"
                  type="text"
                  data-test="claude-marketplace-add-source"
                  :placeholder="t('claudePlugins.marketplaceSourcePlaceholder')"
                />
              </label>
              <label>
                <span>{{ t("claudePlugins.marketplaceId") }}</span>
                <input
                  v-model="marketplaceId"
                  type="text"
                  data-test="claude-marketplace-add-id"
                  :placeholder="t('claudePlugins.marketplaceIdPlaceholder')"
                />
              </label>
              <label>
                <span>{{ t("claudePlugins.marketplaceRef") }}</span>
                <input
                  v-model="marketplaceRef"
                  type="text"
                  data-test="claude-marketplace-add-ref"
                  :placeholder="t('claudePlugins.marketplaceRefPlaceholder')"
                />
              </label>
            </div>
            <div class="claude-form-actions">
              <UiButton
                type="submit"
                size="sm"
                data-test="claude-marketplace-add-submit"
                :disabled="locked || !marketplaceSourceInput.trim() || isBusy('marketplace-add')"
                :busy="isBusy('marketplace-add')"
              >{{ isBusy('marketplace-add') ? t("claudePlugins.marketplaceAdding") : t("claudePlugins.marketplaceAddSubmit") }}</UiButton>
              <UiButton variant="secondary" size="sm" data-test="claude-marketplace-add-cancel" @click="marketplaceFormOpen = false">
                {{ t("claudePlugins.marketplaceCancel") }}
              </UiButton>
            </div>
          </form>
          <p v-if="marketplaceError" class="claude-marketplaces-error" role="alert" data-test="claude-marketplaces-error">
            {{ marketplaceError }}
          </p>
          <p v-if="marketplaceNotice" class="claude-marketplaces-notice" role="status" data-test="claude-marketplaces-notice">
            {{ marketplaceNotice }}
          </p>
        </div>

        <div class="claude-discovery-controls">
          <label class="claude-search-wrap">
            <Search :size="14" aria-hidden="true" />
            <input
              v-model="search"
              type="search"
              class="claude-search"
              data-test="claude-plugin-search"
              :aria-label="t('claudePlugins.searchLabel')"
              :placeholder="t('claudePlugins.searchPlaceholder')"
            />
          </label>
          <div class="claude-filter-pills" role="group" :aria-label="t('claudePlugins.filterLabel')">
            <button
              v-for="filter in filterOptions"
              :key="filter.id"
              type="button"
              :class="{ 'is-selected': componentFilter === filter.id }"
              :aria-pressed="componentFilter === filter.id"
              :data-test="`claude-filter-${filter.id}`"
              @click="componentFilter = filter.id"
            >{{ t(filter.labelKey) }}</button>
          </div>
        </div>

        <ul v-if="filteredCatalog.length" class="claude-plugin-grid" data-test="claude-catalog-grid">
          <li
            v-for="item in filteredCatalog"
            :key="item.key"
            class="claude-plugin-card"
            :data-test="`claude-catalog-card-${item.key}`"
          >
            <div class="claude-card-head">
              <span class="claude-card-title-wrap">
                <span class="claude-card-icon" aria-hidden="true"><Blocks :size="15" /></span>
                <span class="min-w-0">
                  <strong class="claude-card-title" :title="item.name">{{ item.name }}</strong>
                  <small class="claude-card-sub" :title="`${item.version ?? ''} · ${item.marketplaceId}`">
                    {{ item.version ? `v${item.version}` : item.marketplaceId }}{{ item.version ? ` · ${item.marketplaceId}` : "" }}
                  </small>
                </span>
              </span>
            </div>
            <p v-if="item.description" class="claude-card-desc">{{ item.description }}</p>
            <div class="claude-card-badges">
              <span class="claude-badge">{{ compatibilityLabel(null, item.components) }}</span>
              <span v-if="item.riskLevel" class="claude-badge" :data-tone="item.riskLevel">{{ riskLabel(item.riskLevel) }}</span>
              <span v-if="item.installed" class="claude-badge" data-tone="installed">{{ t("claudePlugins.installedBadge") }}</span>
            </div>
            <p v-if="errorFor(item.key)" class="claude-card-error" role="alert" :data-test="`claude-plugin-error-${item.key}`">
              {{ errorFor(item.key) }}
            </p>
            <div class="claude-card-actions">
              <span v-if="item.installed" class="claude-installed-note">{{ t("claudePlugins.installedBadge") }}</span>
              <UiButton
                v-else
                size="sm"
                :data-test="`claude-install-${item.key}`"
                :disabled="locked || isBusy(`install:${item.key}`)"
                :busy="isBusy(`install:${item.key}`)"
                @click="startInstall(item)"
              >{{ isBusy(`install:${item.key}`) ? t("claudePlugins.installing") : t("claudePlugins.install") }}</UiButton>
            </div>
          </li>
        </ul>
        <p v-else-if="!loading && !failed" class="settings-note" data-test="claude-catalog-empty" role="status">
          {{ t("claudePlugins.catalogEmpty") }}
        </p>
      </template>
    </template>

    <ClaudePluginAuditDialog
      :open="auditOpen"
      :mode="auditMode"
      :plugin-name="auditPluginName"
      :audit="auditData"
      :risk-escalated="auditRiskEscalated"
      :busy="auditBusy"
      @confirm="onAuditConfirm"
      @cancel="closeAudit"
    />
    <ClaudeLocalImportDialog
      :open="importOpen"
      :loading="importLoading"
      :rows="importRows"
      :marketplace-count="localScan.marketplaces.length"
      :busy="importBusy"
      :error="importError"
      @confirm="confirmLocalImport"
      @cancel="importOpen = false"
    />
  </section>
</template>

<style scoped>
.claude-plugins-section { min-width: 0; }
.claude-plugins-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 0.5rem 1rem 0.625rem;
}
.claude-view-switch,
.claude-scope-tabs,
.claude-filter-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.claude-view-switch button,
.claude-scope-tabs button,
.claude-filter-pills button {
  min-height: 2rem;
  padding: 0.25rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.claude-view-switch button:hover,
.claude-scope-tabs button:hover,
.claude-filter-pills button:hover { background: var(--fill-hover); color: var(--fg); }
.claude-view-switch button.is-active,
.claude-view-switch button[aria-selected="true"],
.claude-scope-tabs button.is-selected,
.claude-filter-pills button.is-selected {
  border-color: var(--border-hover);
  background: var(--fill-strong);
  color: var(--fg);
  font-weight: 600;
}
.claude-view-switch button:focus-visible,
.claude-scope-tabs button:focus-visible,
.claude-filter-pills button:focus-visible {
  outline: 2px solid var(--focus, var(--fg));
  outline-offset: 2px;
}
.claude-readonly {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.375rem;
  margin: 0 1rem 0.625rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  border-radius: 9px;
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
}
.claude-readonly strong { color: var(--fg); font-weight: 600; }
.claude-local-guide {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0 1rem 0.625rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 9px;
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
}
.claude-scope-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem 0.625rem;
  border-top: 1px solid var(--hairline);
}
.claude-scope-target {
  display: flex;
  min-width: 0;
  flex: 1 1 12rem;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.claude-scope-target > span { flex: 0 0 auto; }
.claude-scope-target select,
.claude-scope-target input {
  min-width: 0;
  min-height: 2rem;
  flex: 1 1 auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  padding: 0 0.5rem;
}
.claude-scope-target select:focus,
.claude-scope-target input:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: none;
}
.claude-plugin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
  margin: 0;
  padding: 12px 16px 16px;
  border-top: 1px solid var(--hairline);
  list-style: none;
}
.claude-plugin-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: none;
  padding: 10px 12px;
}
.claude-card-head {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
}
.claude-card-title-wrap {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  align-items: flex-start;
  gap: 0.5rem;
}
.claude-card-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 1px solid var(--hairline);
  border-radius: 7px;
  background: var(--raised);
  color: var(--fg-muted);
}
.claude-card-title {
  display: block;
  overflow: hidden;
  color: var(--fg);
  font-size: 0.8125rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.claude-card-sub {
  display: block;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.claude-card-desc {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
.claude-card-badges { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.claude-badge {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.625rem;
  white-space: nowrap;
}
.claude-badge[data-tone="high"] { border-color: color-mix(in srgb, var(--warning) 40%, var(--border)); color: var(--warning); }
.claude-badge[data-tone="medium"],
.claude-badge[data-tone="warning"] { color: var(--warning); }
.claude-badge[data-tone="unknown"] { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.claude-badge[data-tone="installed"] { border-color: var(--border-hover); background: var(--fill-strong); color: var(--fg); }
.claude-card-effective {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.claude-card-escalated {
  margin: 0;
  padding: 0.375rem 0.5rem;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--warning) 8%, transparent);
  color: var(--fg);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.claude-card-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.claude-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  margin-top: auto;
}
.claude-installed-note { color: var(--fg-muted); font-size: 0.6875rem; font-weight: 500; }
.claude-purge-toggle {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  cursor: pointer;
}
.claude-purge-toggle input { accent-color: var(--accent); }
.claude-marketplaces {
  display: grid;
  gap: 0.5rem;
  padding: 0.75rem 1rem 0.75rem;
  border-top: 1px solid var(--hairline);
}
.claude-marketplaces-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.claude-marketplaces-head h3 {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.claude-marketplaces-actions { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.claude-marketplaces-empty { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.claude-marketplace-list { display: grid; gap: 0.375rem; margin: 0; padding: 0; list-style: none; }
.claude-marketplace-row {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 9px;
  background: var(--surface);
}
.claude-marketplace-row strong { display: block; color: var(--fg); font-size: 0.75rem; font-weight: 600; overflow-wrap: anywhere; }
.claude-marketplace-row small { display: block; color: var(--fg-muted); font-size: 0.6875rem; overflow-wrap: anywhere; }
.claude-marketplace-row-actions { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.claude-marketplace-form {
  display: grid;
  gap: 0.5rem;
  padding: 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--surface);
}
.claude-marketplace-form h4 { margin: 0; font-size: 0.75rem; font-weight: 600; }
.claude-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.5rem; }
.claude-form-grid label { display: grid; min-width: 0; gap: 0.1875rem; color: var(--fg-muted); font-size: 0.6875rem; }
.claude-form-grid input {
  min-width: 0;
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  padding: 0 0.5rem;
}
.claude-form-grid input:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: none;
}
.claude-form-actions { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.claude-marketplaces-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.claude-marketplaces-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.claude-discovery-controls {
  display: grid;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}
.claude-search-wrap {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
}
.claude-search {
  min-width: 0;
  min-height: 2rem;
  flex: 1 1 auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  padding: 0 0.625rem;
}
.claude-search:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: none;
}
@media (max-width: 640px) {
  .claude-plugin-grid {
    grid-template-columns: 1fr;
    gap: 8px;
    padding: 10px 12px 12px;
  }
  .claude-plugin-card { padding: 10px 12px; }
  .claude-plugins-toolbar,
  .claude-scope-bar,
  .claude-marketplaces,
  .claude-discovery-controls { padding-left: 0.75rem; padding-right: 0.75rem; }
  .claude-readonly,
  .claude-local-guide { margin-left: 0.75rem; margin-right: 0.75rem; }
  .claude-view-switch button,
  .claude-scope-tabs button,
  .claude-filter-pills button,
  .claude-plugin-card :deep(button),
  .claude-marketplaces-actions :deep(button),
  .claude-marketplace-row-actions :deep(button),
  .claude-form-actions :deep(button) { min-height: 44px; min-width: 44px; }
  .claude-scope-target select,
  .claude-scope-target input,
  .claude-form-grid input,
  .claude-search { min-height: 44px; font-size: 16px; }
}
@media (pointer: coarse) {
  .claude-view-switch button,
  .claude-scope-tabs button,
  .claude-filter-pills button,
  .claude-plugin-card :deep(button),
  .claude-marketplaces-actions :deep(button),
  .claude-marketplace-row-actions :deep(button),
  .claude-form-actions :deep(button) { min-height: 44px; min-width: 44px; }
  .claude-scope-target select,
  .claude-scope-target input,
  .claude-form-grid input,
  .claude-search { min-height: 44px; font-size: 16px; }
  .claude-purge-toggle { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .claude-view-switch button,
  .claude-scope-tabs button,
  .claude-filter-pills button { transition: none; }
}
</style>
