import type {
  ClaudeCapabilityAudit,
  ClaudeCatalogComponents,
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

type CatalogItemOverrides = Omit<Partial<ClaudeCatalogItem>, "components" | "key" | "name"> & {
  key: string;
  name: string;
  components?: Partial<ClaudeCatalogComponents>;
};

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
    sourceKind: "local",
    installPath: `/managed/claude-plugins/${key}`,
    contentSha256: "sha256-fixture",
    audit: makeAuditLow(),
    bindings: { instanceEnabled: false, workspaces: {}, bots: {} },
    ...rest,
  };
}

export function makeCatalogItem(overrides: CatalogItemOverrides): ClaudeCatalogItem {
  const { key, name, components, ...rest } = overrides;
  return {
    key,
    name,
    marketplaceId: key.includes("@") ? key.split("@")[1]! : "official",
    version: "1.0.0",
    source: { source: "github", repo: "org/example" },
    tags: [],
    installed: false,
    riskLevel: "low",
    components: {
      skills: ["code-review"],
      commands: [],
      agents: [],
      hooks: false,
      mod: false,
      mcpServers: [],
      lspServers: [],
      ...components,
    },
    ...rest,
  };
}

export function catalogPayload(items: ClaudeCatalogItem[]): { entries: ClaudeCatalogItem[]; plugins: ClaudeCatalogItem[] } {
  return { entries: items, plugins: items };
}

export function inspectionResult(dir: string, name: string, audit: ClaudeCapabilityAudit | null, extra: Record<string, unknown> = {}) {
  return {
    dir,
    manifest: {
      manifest: { name, version: "1.0.0" },
      defaulted: false,
      hasPluginJson: true,
      root: dir,
    },
    audit,
    contentSha256: "sha256-fixture",
    riskLevel: audit?.riskLevel ?? "high",
    inspection: {
      dir,
      audit,
      contentSha256: "sha256-fixture",
      riskLevel: audit?.riskLevel ?? "high",
    },
    ...extra,
  };
}

export function defaultPluginHandlers(options: PluginHandlersOptions = {}): Record<string, (input: unknown, routing?: { instanceId?: string }) => unknown> {
  const marketplaces = [...(options.marketplaces ?? [])];
  const catalog = options.catalog ?? [];
  const installed: Record<string, InstalledClaudePlugin> = { ...(options.installed ?? {}) };
  const audits = options.audits ?? {};
  const inspectByPath = options.inspectByPath ?? {};
  const localScan: ClaudeLocalScan = {
    claudeConfigDir: "/home/tester/.claude",
    plugins: [],
    enabledPlugins: {},
    extraKnownMarketplaces: {},
    marketplaces: [],
    warnings: [],
    ...options.localScan,
  };

  return {
    "plugin.claude_plugins.marketplaces.list": () => ({ marketplaces }),
    "plugin.claude_plugins.marketplaces.add": (input) => {
      const record = input as { id?: string; source?: unknown };
      const added: ClaudeMarketplaceRecord = {
        id: record.id ?? "added",
        name: record.id ?? "added",
        source: record.source,
        plugins: [],
        addedAt: "2026-12-31T00:00:00.000Z",
      };
      marketplaces.push(added);
      return { marketplace: added };
    },
    "plugin.claude_plugins.marketplaces.sync": (input) => {
      const id = (input as { id?: string; marketplaceId?: string }).id ?? (input as { marketplaceId?: string }).marketplaceId;
      const record = marketplaces.find((entry) => entry.id === id);
      if (!record) throw new Error(`marketplace not found: ${String(id)}`);
      record.lastSyncedAt = "2026-12-31T00:00:00.000Z";
      return { marketplace: record };
    },
    "plugin.claude_plugins.marketplaces.remove": (input) => {
      const id = (input as { id?: string; marketplaceId?: string }).id ?? (input as { marketplaceId?: string }).marketplaceId;
      const index = marketplaces.findIndex((record) => record.id === id);
      if (index < 0) throw new Error(`marketplace not found: ${String(id)}`);
      const [removed] = marketplaces.splice(index, 1);
      return { ok: true, id, marketplace: removed };
    },
    "plugin.claude_plugins.catalog": () => catalogPayload(catalog),
    "plugin.claude_plugins.local_claude.scan": () => localScan,
    "plugin.claude_plugins.inspect": (input) => {
      const record = input as { key?: string; localPath?: string; marketplaceId?: string; pluginName?: string };
      if (record.localPath && record.localPath in inspectByPath) {
        const audit = inspectByPath[record.localPath] ?? null;
        return inspectionResult(record.localPath, "Local plugin", audit);
      }
      if (record.key) {
        const plugin = installed[record.key];
        if (!plugin) throw new Error(`plugin not installed: ${record.key}`);
        return inspectionResult(
          plugin.installPath ?? `/managed/claude-plugins/${plugin.key}`,
          plugin.name,
          plugin.audit,
          { key: plugin.key, plugin },
        );
      }
      if (record.marketplaceId && record.pluginName) {
        const entry = catalog.find((item) => item.marketplaceId === record.marketplaceId && item.name === record.pluginName);
        if (!entry) throw new Error(`plugin not found: ${record.pluginName}@${record.marketplaceId}`);
        const audit = entry.key in audits ? audits[entry.key] ?? null : makeAuditLow();
        return inspectionResult(`/tmp/marketplaces/${record.marketplaceId}/${entry.name}`, entry.name, audit);
      }
      throw new Error("inspect requires key, localPath, or marketplaceId + pluginName");
    },
    "plugin.claude_plugins.install": (input) => {
      const record = input as {
        key?: string;
        localPath?: string;
        marketplaceId?: string;
        pluginName?: string;
        enable?: boolean;
        acknowledgeRisk?: boolean;
      };
      let plugin: InstalledClaudePlugin;
      if (record.localPath) {
        const name = record.localPath.split("/").filter(Boolean).at(-1) ?? "plugin";
        const key = `${name}@local`;
        const audit = inspectByPath[record.localPath] ?? makeAuditLow();
        plugin = makeInstalledPlugin({
          key,
          name,
          marketplaceId: "local",
          audit,
          ...(record.acknowledgeRisk === true ? { riskAcknowledgedAt: "2026-12-31T00:00:00.000Z" } : {}),
          bindings: { instanceEnabled: record.enable === true, workspaces: {}, bots: {} },
        });
        installed[key] = plugin;
        return { plugin };
      }
      const marketplaceId = record.marketplaceId ?? record.key?.split("@").at(1);
      const pluginName = record.pluginName ?? record.key?.split("@").slice(0, -1).join("@");
      if (!marketplaceId || !pluginName) throw new Error("install requires localPath or marketplaceId + pluginName");
      const entry = catalog.find((item) => item.marketplaceId === marketplaceId && item.name === pluginName);
      if (!entry) throw new Error(`plugin not found: ${pluginName}@${marketplaceId}`);
      const key = entry.key;
      const audit = key in audits ? audits[key] ?? makeAuditLow() : makeAuditLow();
      plugin = makeInstalledPlugin({
        key,
        name: entry.name,
        marketplaceId,
        version: entry.version ?? "1.0.0",
        audit,
        ...(record.acknowledgeRisk === true ? { riskAcknowledgedAt: "2026-12-31T00:00:00.000Z" } : {}),
        bindings: { instanceEnabled: record.enable === true, workspaces: {}, bots: {} },
      });
      installed[key] = plugin;
      return { plugin };
    },
    "plugin.claude_plugins.update": () => {
      if (options.updateResult) return options.updateResult;
      const first = Object.values(installed)[0];
      return { plugin: first ?? null, riskEscalated: false };
    },
    "plugin.claude_plugins.uninstall": (input) => {
      const key = (input as { key?: string }).key ?? "";
      delete installed[key];
      return { key, uninstalled: true, purgedData: (input as { purgeData?: boolean }).purgeData === true };
    },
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
