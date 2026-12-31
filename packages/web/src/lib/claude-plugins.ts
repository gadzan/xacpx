import type { ThreadEngine, ThreadScope } from "../thread/store";
import type { RpcRouting } from "../thread/transport";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

export type ClaudePluginScope = "instance" | "workspace" | "bot";

export type ClaudePluginRiskLevel = "low" | "medium" | "high";

export interface ClaudePluginHookAudit {
  event: string;
  matcher?: string;
  command?: string;
  file: string;
}

export interface ClaudeModAudit {
  present: boolean;
  modules: string[];
  hasUiRender: boolean;
  hasPane: boolean;
  renderSites: string[];
  specialElements: string[];
}

export interface ClaudeMcpServerAudit {
  name: string;
  transport: string;
  commandOrUrl: string;
  envKeys: string[];
}

export interface ClaudeLspServerAudit {
  name: string;
  command?: string;
  args?: string[];
  envKeys: string[];
}

export interface ClaudeCapabilityAudit {
  skills: Array<{ name: string; description?: string; path: string }>;
  commands: Array<{ name: string; description?: string; path: string }>;
  agents: Array<{ name: string; description?: string; path: string }>;
  hooks: ClaudePluginHookAudit[];
  mod: ClaudeModAudit;
  mcpServers: ClaudeMcpServerAudit[];
  lspServers: ClaudeLspServerAudit[];
  riskLevel: ClaudePluginRiskLevel;
  compatibility: { claude: "native" | "native-no-pane-ui"; others: "none" | "partial" | "full" };
}

export interface ClaudePluginBindings {
  instanceEnabled: boolean;
  workspaces: Record<string, boolean>;
  bots: Record<string, boolean>;
}

export interface InstalledClaudePlugin {
  key: string;
  name: string;
  marketplaceId: string;
  version: string;
  resolvedCommit?: string;
  sourceKind?: string;
  installPath?: string;
  contentSha256?: string;
  audit: ClaudeCapabilityAudit | null;
  riskAcknowledgedAt?: string;
  bindings: ClaudePluginBindings;
}

export interface ClaudeCatalogComponents {
  skills: string[];
  commands: string[];
  agents: string[];
  hooks: boolean;
  mod: boolean;
  mcpServers: string[];
  lspServers: string[];
}

export interface ClaudeCatalogItem {
  key: string;
  name: string;
  marketplaceId: string;
  description?: string;
  version?: string;
  source?: unknown;
  tags: string[];
  installed: boolean;
  enabled?: boolean;
  riskLevel?: ClaudePluginRiskLevel;
  components?: ClaudeCatalogComponents;
}

export interface ClaudeMarketplaceRecord {
  id: string;
  name?: string;
  source: unknown;
  owner?: { name?: string };
  metadata?: { description?: string; version?: string };
  plugins?: unknown[];
  rootPath?: string;
  official?: boolean;
  addedAt?: string;
  commit?: string;
  lastSyncedAt?: string;
}

export interface ClaudeLocalPluginItem {
  key: string;
  name: string;
  marketplaceId?: string;
  version?: string;
  installPath?: string;
  gitCommitSha?: string;
  enabled?: boolean;
}

export interface ClaudeLocalScan {
  claudeConfigDir?: string;
  marketplaces: Array<{ id: string; source?: unknown; autoUpdate?: boolean }>;
  plugins: ClaudeLocalPluginItem[];
  warnings: string[];
  enabledPlugins?: Record<string, boolean>;
  extraKnownMarketplaces?: Record<string, unknown>;
}

export interface ClaudeLocalImportRow {
  item: ClaudeLocalPluginItem;
  audit: ClaudeCapabilityAudit | null;
  checked: boolean;
}

export interface ClaudeInspectResult {
  audit: ClaudeCapabilityAudit | null;
  manifest?: { name?: string; version?: string };
  plugin?: InstalledClaudePlugin | null;
}

export interface ClaudeMcpToolItem {
  id: string;
  title: string;
  detail: string;
  group: "hooks" | "mcp" | "mod" | "risk";
}

export type ClaudePluginCompatibility = "native" | "pane-ui" | "all-engines";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

export function claudePluginRoute(relay: boolean | undefined, instanceId: string | undefined): RpcRouting | null | undefined {
  if (!relay) return undefined;
  const id = instanceId?.trim();
  return id ? { instanceId: id } : null;
}

export function normalizeClaudeAudit(raw: unknown): ClaudeCapabilityAudit | null {
  if (!isRecord(raw)) return null;
  const riskLevel = raw.riskLevel;
  if (riskLevel !== "low" && riskLevel !== "medium" && riskLevel !== "high") return null;
  if (!isRecord(raw.compatibility)) return null;
  const claudeCompat = raw.compatibility.claude;
  const othersCompat = raw.compatibility.others;
  if (claudeCompat !== "native" && claudeCompat !== "native-no-pane-ui") return null;
  if (othersCompat !== "none" && othersCompat !== "partial" && othersCompat !== "full") return null;
  if (!Array.isArray(raw.skills) || !Array.isArray(raw.commands) || !Array.isArray(raw.agents)
    || !Array.isArray(raw.hooks) || !Array.isArray(raw.mcpServers) || !Array.isArray(raw.lspServers)) {
    return null;
  }
  if (!isRecord(raw.mod)) return null;
  const modRaw = raw.mod;
  if (typeof modRaw.present !== "boolean" || typeof modRaw.hasUiRender !== "boolean" || typeof modRaw.hasPane !== "boolean") {
    return null;
  }
  if (!Array.isArray(modRaw.modules) || !Array.isArray(modRaw.renderSites) || !Array.isArray(modRaw.specialElements)) {
    return null;
  }
  const skills = raw.skills.filter(isRecord).map((entry) => ({
    name: asString(entry.name),
    ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    path: asString(entry.path),
  }));
  const commands = raw.commands.filter(isRecord).map((entry) => ({
    name: asString(entry.name),
    ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    path: asString(entry.path),
  }));
  const agents = raw.agents.filter(isRecord).map((entry) => ({
    name: asString(entry.name),
    ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    path: asString(entry.path),
  }));
  const hooks = raw.hooks.filter(isRecord).map((entry) => ({
    event: asString(entry.event),
    ...(typeof entry.matcher === "string" ? { matcher: entry.matcher } : {}),
    ...(typeof entry.command === "string" ? { command: entry.command } : {}),
    file: asString(entry.file),
  }));
  const mcpServers = raw.mcpServers.filter(isRecord).map((entry) => ({
    name: asString(entry.name),
    transport: asString(entry.transport),
    commandOrUrl: asString(entry.commandOrUrl),
    envKeys: asStringArray(entry.envKeys),
  }));
  const lspServers = raw.lspServers.filter(isRecord).map((entry) => ({
    name: asString(entry.name),
    ...(typeof entry.command === "string" ? { command: entry.command } : {}),
    ...(Array.isArray(entry.args) ? { args: asStringArray(entry.args) } : {}),
    envKeys: asStringArray(entry.envKeys),
  }));
  return {
    skills,
    commands,
    agents,
    hooks,
    mod: {
      present: modRaw.present,
      modules: asStringArray(modRaw.modules),
      hasUiRender: modRaw.hasUiRender,
      hasPane: modRaw.hasPane,
      renderSites: asStringArray(modRaw.renderSites),
      specialElements: asStringArray(modRaw.specialElements),
    },
    mcpServers,
    lspServers,
    riskLevel,
    compatibility: { claude: claudeCompat, others: othersCompat },
  };
}

export function normalizeBindings(raw: unknown): ClaudePluginBindings {
  if (!isRecord(raw)) return { instanceEnabled: false, workspaces: {}, bots: {} };
  const boolMap = (value: unknown): Record<string, boolean> => {
    if (!isRecord(value)) return {};
    const entries = Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean");
    return Object.fromEntries(entries);
  };
  return {
    instanceEnabled: raw.instanceEnabled === true,
    workspaces: boolMap(raw.workspaces),
    bots: boolMap(raw.bots),
  };
}

export function normalizeInstalledPlugin(raw: unknown): InstalledClaudePlugin | null {
  if (!isRecord(raw) || typeof raw.key !== "string" || !raw.key) return null;
  const audit = normalizeClaudeAudit(raw.audit);
  return {
    key: raw.key,
    name: asString(raw.name, raw.key),
    marketplaceId: asString(raw.marketplaceId, "local"),
    version: asString(raw.version),
    ...(typeof raw.resolvedCommit === "string" ? { resolvedCommit: raw.resolvedCommit } : {}),
    ...(typeof raw.sourceKind === "string" ? { sourceKind: raw.sourceKind } : {}),
    ...(typeof raw.installPath === "string" ? { installPath: raw.installPath } : {}),
    ...(typeof raw.contentSha256 === "string" ? { contentSha256: raw.contentSha256 } : {}),
    audit,
    ...(typeof raw.riskAcknowledgedAt === "string" ? { riskAcknowledgedAt: raw.riskAcknowledgedAt } : {}),
    bindings: normalizeBindings(raw.bindings),
  };
}

function normalizeCatalogComponents(raw: unknown): ClaudeCatalogComponents | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    skills: asStringArray(raw.skills),
    commands: asStringArray(raw.commands),
    agents: asStringArray(raw.agents),
    hooks: raw.hooks === true,
    mod: raw.mod === true,
    mcpServers: asStringArray(raw.mcpServers),
    lspServers: asStringArray(raw.lspServers),
  };
}

export function catalogEntriesFromResponse(raw: unknown): unknown[] {
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.entries)) return raw.entries;
  if (Array.isArray(raw.plugins)) return raw.plugins;
  return [];
}

export function normalizeCatalogItem(raw: unknown): ClaudeCatalogItem | null {
  if (!isRecord(raw) || typeof raw.key !== "string" || !raw.key) return null;
  const components = normalizeCatalogComponents(raw.components);
  return {
    key: raw.key,
    name: asString(raw.name, raw.key),
    marketplaceId: asString(raw.marketplaceId, "local"),
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(typeof raw.version === "string" ? { version: raw.version } : {}),
    ...(raw.source !== undefined ? { source: raw.source } : {}),
    tags: asStringArray(raw.tags),
    installed: raw.installed === true,
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(raw.riskLevel === "low" || raw.riskLevel === "medium" || raw.riskLevel === "high" ? { riskLevel: raw.riskLevel } : {}),
    ...(components ? { components } : {}),
  };
}

export function auditNeedsConfirmation(audit: ClaudeCapabilityAudit | null): boolean {
  if (!audit) return true;
  if (audit.riskLevel !== "low") return true;
  return audit.hooks.length > 0
    || audit.mcpServers.length > 0
    || audit.mod.present
    || audit.mod.hasUiRender
    || audit.mod.hasPane;
}

export function auditChecklist(audit: ClaudeCapabilityAudit): ClaudeMcpToolItem[] {
  const items: ClaudeMcpToolItem[] = [];
  audit.hooks.forEach((hook, index) => {
    const matcher = hook.matcher ? ` (${hook.matcher})` : "";
    items.push({
      id: `hook-${index}`,
      group: "hooks",
      title: `${hook.event}${matcher}`,
      detail: hook.command || hook.file,
    });
  });
  audit.mcpServers.forEach((server, index) => {
    const env = server.envKeys.length ? ` · ${server.envKeys.map((key) => `\${${key}}`).join(", ")}` : "";
    items.push({
      id: `mcp-${index}`,
      group: "mcp",
      title: `${server.name} · ${server.transport}`,
      detail: `${server.commandOrUrl}${env}`,
    });
  });
  if (audit.mod.present || audit.mod.modules.length > 0 || audit.mod.hasUiRender || audit.mod.hasPane) {
    const parts: string[] = [];
    if (audit.mod.modules.length) parts.push(audit.mod.modules.join(", "));
    if (audit.mod.renderSites.length) parts.push(audit.mod.renderSites.join(", "));
    if (audit.mod.hasPane) parts.push("Pane UI");
    if (audit.mod.hasUiRender) parts.push("ui.render");
    if (!parts.length) parts.push("Mod register.js");
    items.push({
      id: "mod",
      group: "mod",
      title: "Mod",
      detail: parts.join(" · "),
    });
  }
  if (items.length === 0 && audit.riskLevel !== "low") {
    items.push({
      id: "risk",
      group: "risk",
      title: "Risk acknowledgment",
      detail: audit.riskLevel,
    });
  }
  return items;
}

export function compatibilityBadge(
  audit: ClaudeCapabilityAudit | null,
  components?: ClaudeCatalogComponents,
): ClaudePluginCompatibility {
  if (audit) {
    if (audit.compatibility.others === "full" || audit.compatibility.others === "partial") return "all-engines";
    return audit.compatibility.claude === "native-no-pane-ui" ? "pane-ui" : "native";
  }
  if (components?.mod) return "pane-ui";
  return "native";
}

export interface ClaudeBindingResolution {
  explicit: boolean;
  effective: boolean;
  source: ClaudePluginScope;
}

export function resolvePluginBinding(
  bindings: ClaudePluginBindings,
  scope: ClaudePluginScope,
  targetId?: string,
  workspaceId?: string,
): ClaudeBindingResolution {
  if (scope === "workspace") {
    const explicit = targetId ? bindings.workspaces[targetId] : undefined;
    if (typeof explicit === "boolean") return { explicit: true, effective: explicit, source: "workspace" };
    return { explicit: false, effective: bindings.instanceEnabled, source: "instance" };
  }
  if (scope === "bot") {
    const explicitBot = targetId ? bindings.bots[targetId] : undefined;
    if (typeof explicitBot === "boolean") return { explicit: true, effective: explicitBot, source: "bot" };
    const explicitWorkspace = workspaceId ? bindings.workspaces[workspaceId] : undefined;
    if (typeof explicitWorkspace === "boolean") return { explicit: false, effective: explicitWorkspace, source: "workspace" };
    return { explicit: false, effective: bindings.instanceEnabled, source: "instance" };
  }
  return { explicit: true, effective: bindings.instanceEnabled, source: "instance" };
}

export function normalizeLocalScan(raw: unknown): ClaudeLocalScan {
  if (!isRecord(raw)) return { marketplaces: [], plugins: [], warnings: [] };
  const marketplaces = Array.isArray(raw.marketplaces)
    ? raw.marketplaces.filter(isRecord).filter((entry) => typeof entry.id === "string").map((entry) => ({
        id: entry.id as string,
        ...(entry.source !== undefined ? { source: entry.source } : {}),
        ...(typeof entry.autoUpdate === "boolean" ? { autoUpdate: entry.autoUpdate } : {}),
      }))
    : [];
  const plugins = Array.isArray(raw.plugins)
    ? raw.plugins.filter(isRecord).filter((entry) => typeof entry.key === "string").map((entry) => ({
        key: entry.key as string,
        name: asString(entry.name, entry.key as string),
        ...(typeof entry.marketplaceId === "string" ? { marketplaceId: entry.marketplaceId } : {}),
        ...(typeof entry.version === "string" ? { version: entry.version } : {}),
        ...(typeof entry.installPath === "string" ? { installPath: entry.installPath } : {}),
        ...(typeof entry.gitCommitSha === "string" ? { gitCommitSha: entry.gitCommitSha } : {}),
        ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
      }))
    : [];
  const enabledPlugins = isRecord(raw.enabledPlugins)
    ? Object.fromEntries(Object.entries(raw.enabledPlugins).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"))
    : {};
  const extraKnownMarketplaces = isRecord(raw.extraKnownMarketplaces) ? { ...raw.extraKnownMarketplaces } : {};
  return {
    ...(typeof raw.claudeConfigDir === "string" ? { claudeConfigDir: raw.claudeConfigDir } : {}),
    marketplaces,
    plugins,
    warnings: asStringArray(raw.warnings),
    enabledPlugins,
    extraKnownMarketplaces,
  };
}

export function isClaudeAgentName(name: string | undefined | null): boolean {
  return typeof name === "string" && name.toLowerCase().includes("claude");
}

export async function detectEnabledPaneMod(
  store: ThreadEngine,
  scope: ThreadScope,
  thread: Thread,
  relay: boolean,
): Promise<boolean> {
  const driver = thread.switchTarget?.agent ?? store.driverForThread(thread, scope.instanceId) ?? thread.executionDriver ?? "";
  if (!isClaudeAgentName(driver)) return false;
  const route = claudePluginRoute(relay, scope.instanceId);
  if (route === null) return false;
  try {
    const catalog = await store.rpc<{ entries?: unknown; plugins?: unknown }>("plugin.claude_plugins.catalog", { component: "Mod" }, route);
    for (const raw of catalogEntriesFromResponse(catalog)) {
      if (!isRecord(raw) || typeof raw.key !== "string") continue;
      if (raw.installed !== true) continue;
      if (isRecord(raw.components) && raw.components.mod === false) continue;
      try {
        const inspected = await store.rpc<{ plugin?: unknown }>("plugin.claude_plugins.inspect", { key: raw.key }, route);
        const installed = normalizeInstalledPlugin(inspected?.plugin);
        if (!installed || !installed.audit?.mod.hasPane) continue;
        if (installed.audit.riskLevel !== "low" && !installed.riskAcknowledgedAt) continue;
        const botId = thread.kind === "direct" || thread.kind === "topic" ? thread.id : undefined;
        const resolution = resolvePluginBinding(installed.bindings, "bot", botId, thread.workspaceId ?? undefined);
        if (resolution.effective) return true;
      } catch {
        // A single unreadable plugin must not trigger the takeover affordance.
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function parseMarketplaceSourceInput(raw: string, ref?: string): unknown {
  const value = raw.trim();
  const cleanRef = ref?.trim();
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    return { source: "github", repo: value, ...(cleanRef ? { ref: cleanRef } : {}) };
  }
  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/.test(value)) {
    return { source: "git", url: value, ...(cleanRef ? { ref: cleanRef } : {}) };
  }
  return { source: "local", path: value };
}

export function marketplaceSourceLabel(source: unknown): string {
  if (typeof source === "string") return source;
  if (!isRecord(source)) return "";
  if (source.source === "github") return asString(source.repo, "github");
  if (source.source === "git") return asString(source.url, "git");
  if (source.source === "local") return asString(source.path, "local");
  return "";
}
