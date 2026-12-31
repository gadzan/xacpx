import type {
  ClaudeCapabilityAudit,
  ClaudeCatalogItem,
  ClaudeLocalScan,
  ClaudeMarketplaceRecord,
  InstalledClaudePlugin,
} from "../../lib/claude-plugins";

export interface PluginHandlersOptions {
  marketplaces?: ClaudeMarketplaceRecord[];
  catalog?: ClaudeCatalogItem[];
  installed?: Record<string, InstalledClaudePlugin>;
  audits?: Record<string, ClaudeCapabilityAudit | null>;
  inspectByPath?: Record<string, ClaudeCapabilityAudit | null>;
  localScan?: ClaudeLocalScan;
  updateResult?: { plugin: InstalledClaudePlugin; riskEscalated: boolean };
}

export function makeAuditLow(overrides: Partial<ClaudeCapabilityAudit> = {}): ClaudeCapabilityAudit {
  return {
    skills: [{ name: "code-review", description: "Review a change", path: "skills/code-review/SKILL.md" }],
    commands: [],
    agents: [],
    hooks: [],
    mod: {
      present: false,
      modules: [],
      hasUiRender: false,
      hasPane: false,
      renderSites: [],
      specialElements: [],
    },
    mcpServers: [],
    lspServers: [],
    riskLevel: "low",
    compatibility: { claude: "native", others: "none" },
    ...overrides,
  };
}

export function makeAuditHigh(overrides: Partial<ClaudeCapabilityAudit> = {}): ClaudeCapabilityAudit {
  return {
    skills: [],
    commands: [],
    agents: [],
    hooks: [{
      event: "PreToolUse",
      matcher: "Bash",
      command: "node hooks/register.js",
      file: "hooks/hooks.json",
    }],
    mod: {
      present: true,
      modules: ["hooks/register.js"],
      hasUiRender: true,
      hasPane: true,
      renderSites: ["hooks/register.js:12"],
      specialElements: ["Pane"],
    },
    mcpServers: [{
      name: "docs",
      transport: "stdio",
      commandOrUrl: "npx docs-server",
      envKeys: ["API_TOKEN"],
    }],
    lspServers: [],
    riskLevel: "high",
    compatibility: { claude: "native-no-pane-ui", others: "none" },
    ...overrides,
  };
}

export function makeInstalledPlugin(overrides: Partial<InstalledClaudePlugin> & { key: string; name: string }): InstalledClaudePlugin {
  const { key, name, ...rest } = overrides;
  return {
    key,
    name,
    marketplaceId: key.includes("@") ? key.split("@")[1]! : "local",
    version: "1.0.0",
    audit: makeAuditLow(),
    bindings: { instanceEnabled: false, workspaces: {}, bots: {} },
    ...rest,
  };
}

export function makeCatalogItem(overrides: Partial<ClaudeCatalogItem> & { key: string; name: string }): ClaudeCatalogItem {
  const { key, name, ...rest } = overrides;
  return {
    key,
    name,
    marketplaceId: key.includes("@") ? key.split("@")[1]! : "official",
    version: "1.0.0",
    source: { source: "github", repo: "org/example" },
    installed: false,
    riskLevel: "low",
    components: { skills: ["code-review"], commands: [], agents: [], hooks: false, mod: false, mcpServers: [] },
    ...rest,
  };
}

export function defaultPluginHandlers(options: PluginHandlersOptions = {}): Record<string, (input: unknown, routing?: { instanceId?: string }) => unknown> {
  const marketplaces = [...(options.marketplaces ?? [])];
  const catalog = options.catalog ?? [];
  const installed: Record<string, InstalledClaudePlugin> = { ...(options.installed ?? {}) };
  const audits = options.audits ?? {};
  const inspectByPath = options.inspectByPath ?? {};
  const localScan: ClaudeLocalScan = options.localScan ?? { marketplaces: [], plugins: [], warnings: [] };

  return {
    "plugin.claude_plugins.marketplaces.list": () => ({ marketplaces }),
    "plugin.claude_plugins.marketplaces.add": (input) => {
      const record = input as { id?: string; source?: unknown; ref?: string };
      const added: ClaudeMarketplaceRecord = {
        id: record.id ?? "added",
        name: record.id ?? "added",
        source: record.source,
      };
      marketplaces.push(added);
      return { marketplace: added };
    },
    "plugin.claude_plugins.marketplaces.sync": () => ({ synced: marketplaces.length, errors: [] }),
    "plugin.claude_plugins.marketplaces.remove": (input) => {
      const id = (input as { marketplaceId?: string }).marketplaceId;
      const index = marketplaces.findIndex((record) => record.id === id);
      if (index >= 0) marketplaces.splice(index, 1);
      return { removed: true };
    },
    "plugin.claude_plugins.catalog": () => ({ items: catalog }),
    "plugin.claude_plugins.local_claude.scan": () => localScan,
    "plugin.claude_plugins.inspect": (input) => {
      const record = input as { key?: string; localPath?: string };
      if (record.localPath && record.localPath in inspectByPath) {
        return { audit: inspectByPath[record.localPath] };
      }
      const key = record.key ?? "";
      const plugin = installed[key];
      return {
        audit: key in audits ? audits[key] : plugin?.audit ?? null,
        manifest: plugin ? { name: plugin.name, version: plugin.version } : undefined,
        installed: plugin ?? null,
      };
    },
    "plugin.claude_plugins.install": (input) => {
      const record = input as { source?: { repo?: string; path?: string } };
      const name = record.source?.repo?.split("/").at(-1) ?? record.source?.path?.split("/").at(-1) ?? "plugin";
      const key = `${name}@local`;
      const plugin = makeInstalledPlugin({
        key,
        name,
        audit: audits[key] ?? makeAuditLow(),
      });
      installed[key] = plugin;
      return { plugin };
    },
    "plugin.claude_plugins.update": () => {
      if (options.updateResult) return options.updateResult;
      const first = Object.values(installed)[0];
      return { plugin: first ?? null, riskEscalated: false };
    },
    "plugin.claude_plugins.uninstall": () => ({ removed: true }),
    "plugin.claude_plugins.bindings.set": (input) => {
      const record = input as { key?: string; scope?: string; enabled?: boolean; workspaceId?: string; botId?: string };
      const key = record.key ?? "";
      const current = installed[key];
      if (!current) return { plugin: null };
      const bindings = {
        instanceEnabled: current.bindings.instanceEnabled,
        workspaces: { ...current.bindings.workspaces },
        bots: { ...current.bindings.bots },
      };
      const enabled = record.enabled === true;
      if (record.scope === "instance") bindings.instanceEnabled = enabled;
      if (record.scope === "workspace" && record.workspaceId) bindings.workspaces[record.workspaceId] = enabled;
      if (record.scope === "bot" && record.botId) bindings.bots[record.botId] = enabled;
      const updated = { ...current, bindings };
      installed[key] = updated;
      return { plugin: updated };
    },
  };
}
