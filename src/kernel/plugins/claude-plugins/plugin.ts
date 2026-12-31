/**
 * `plugin-claude-plugins` (CP-012, 13th official domain): typed RPC surface
 * over the hosted Claude plugin store. The domain is a thin kernel adapter:
 * all persistence, safety checks, audit and local-import rules stay in
 * `src/claude-plugins/`.
 */
import { stat } from "node:fs/promises";

import { defineRpc, RpcError, s } from "@ganglion/xacpx-relay-protocol";

import {
  ClaudePluginError,
  ClaudePluginStore,
  assertWithinRoot,
  resolveMarketplacePluginDir,
  scanLocalClaudeConfig,
  type AddMarketplaceInput,
  type ClaudePluginRunCommand,
  type ClaudePluginStoreOptions,
  type InstalledClaudePlugin,
  type LocalClaudeImportResult,
  type LocalClaudePluginImportItem,
  type PluginCapabilityAudit,
} from "../../../claude-plugins/index.js";
import type { KernelPlugin } from "../shared.js";
import { assertLocalInstance, resolveLocalInstance } from "../shared.js";

export const CLAUDE_PLUGINS_RPC_PREFIX = "plugin.claude_plugins.";

export type ClaudePluginsScanLocalFn = (
  options?: Parameters<typeof scanLocalClaudeConfig>[0],
) => Promise<LocalClaudeImportResult>;

export interface ClaudePluginsPluginOptions {
  store?: ClaudePluginStore;
  /** xacpx state dir used when `store` is omitted (maps to `<xacpxHome>/claude-plugins`). */
  stateDir?: string;
  /** User home used for local Claude config scans and store default path. */
  homeDir?: string;
  /** Explicit ~/.claude override for read-only local scans. */
  claudeConfigDir?: string;
  runCommand?: ClaudePluginRunCommand;
  now?: () => Date;
  localInstanceId?: string;
  getInstanceId?: () => string | undefined;
  scanLocalClaudeConfig?: ClaudePluginsScanLocalFn;
  /** Alias for callers using the `scanLocalClaudePlugins` name. */
  scanLocalClaudePlugins?: ClaudePluginsScanLocalFn;
  /** Test seam for the read-only inspection used by local_claude.scan. */
  inspectPluginDir?: (dir: string) => Promise<{
    dir: string;
    manifest: unknown;
    audit: PluginCapabilityAudit;
    contentSha256: string;
    riskLevel: "low" | "medium" | "high";
  }>;
  publish?: (event: unknown) => void;
}

const instanceIdField = s.string().min(1).max(200).optional();
const pluginKeyField = s.string().min(1).max(300);
const marketplaceIdField = s.string().min(1).max(300);
const pathField = s.string().min(1).max(4096);
const riskLevelSchema = s.enum("low", "medium", "high");

const listMarketplacesInput = s.object({ instanceId: instanceIdField });
const listMarketplacesOutput = s.object({
  marketplaces: s.array(s.json()).max(500),
});

const addMarketplaceInput = s.object({
  instanceId: instanceIdField,
  source: s.json().optional(),
  name: s.string().min(1).max(300).optional(),
  id: s.string().min(1).max(300).optional(),
  owner: s.json().optional(),
  metadata: s.json().optional(),
  manifest: s.json().optional(),
  preset: s.enum("official").optional(),
  official: s.boolean().optional(),
  sync: s.boolean().optional(),
  path: pathField.optional(),
  repo: s.string().min(1).max(300).optional(),
  url: s.string().min(1).max(2000).optional(),
  ref: s.string().min(1).max(300).optional(),
  sha: s.string().min(1).max(200).optional(),
});
const marketplaceOutput = s.object({ marketplace: s.json() });

const syncMarketplaceInput = s.object({
  instanceId: instanceIdField,
  id: marketplaceIdField.optional(),
  marketplaceId: marketplaceIdField.optional(),
});

const removeMarketplaceInput = s.object({
  instanceId: instanceIdField,
  id: marketplaceIdField.optional(),
  marketplaceId: marketplaceIdField.optional(),
});
const removeMarketplaceOutput = s.object({
  ok: s.literal(true),
  id: s.string(),
  marketplace: s.json(),
});

const catalogInput = s.object({
  instanceId: instanceIdField,
  search: s.string().max(500).optional(),
  marketplaceId: s.string().min(1).max(300).optional(),
  marketplace: s.string().min(1).max(300).optional(),
  component: s.string().min(1).max(100).optional(),
  components: s.union(s.string().min(1).max(100), s.array(s.string().min(1).max(100)).max(20)).optional(),
  installed: s.boolean().optional(),
});
const catalogOutput = s.object({
  entries: s.array(s.json()).max(2000),
  plugins: s.array(s.json()).max(2000),
});

const inspectInput = s.object({
  instanceId: instanceIdField,
  key: pluginKeyField.optional(),
  localPath: pathField.optional(),
  dir: pathField.optional(),
  path: pathField.optional(),
  marketplaceId: marketplaceIdField.optional(),
  marketplace: marketplaceIdField.optional(),
  pluginName: s.string().min(1).max(300).optional(),
  name: s.string().min(1).max(300).optional(),
});
const inspectOutput = s.object({
  dir: s.string(),
  manifest: s.json(),
  audit: s.json(),
  contentSha256: s.string(),
  riskLevel: riskLevelSchema,
  inspection: s.json(),
  key: s.string().optional(),
  plugin: s.json().optional(),
});

const installInput = s.object({
  instanceId: instanceIdField,
  key: s.string().min(1).max(300).optional(),
  localPath: pathField.optional(),
  dir: pathField.optional(),
  path: pathField.optional(),
  sourceDir: pathField.optional(),
  fromDir: pathField.optional(),
  source: s.json().optional(),
  marketplaceId: marketplaceIdField.optional(),
  marketplace: marketplaceIdField.optional(),
  pluginName: s.string().min(1).max(300).optional(),
  name: s.string().min(1).max(300).optional(),
  acknowledgeRisk: s.boolean().optional(),
  ack: s.boolean().optional(),
  instanceEnabled: s.boolean().optional(),
  enable: s.boolean().optional(),
});
const installOutput = s.object({ plugin: s.json() });

const updateInput = s.object({
  instanceId: instanceIdField,
  key: pluginKeyField,
  dir: pathField.optional(),
  localPath: pathField.optional(),
  path: pathField.optional(),
  sourceDir: pathField.optional(),
  fromDir: pathField.optional(),
  acknowledgeRisk: s.boolean().optional(),
  ack: s.boolean().optional(),
});
const updateOutput = s.object({
  plugin: s.json(),
  riskEscalated: s.boolean(),
});

const uninstallInput = s.object({
  instanceId: instanceIdField,
  key: pluginKeyField,
  purgeData: s.boolean().optional(),
});
const uninstallOutput = s.object({
  key: s.string(),
  uninstalled: s.literal(true),
  purgedData: s.boolean(),
});

const setBindingInput = s.object({
  instanceId: instanceIdField,
  key: pluginKeyField,
  scope: s.enum("instance", "workspace", "bot"),
  enabled: s.boolean(),
  acknowledgeRisk: s.boolean().optional(),
  ack: s.boolean().optional(),
  workspaceId: s.string().min(1).max(300).optional(),
  botId: s.string().min(1).max(300).optional(),
  targetId: s.string().min(1).max(300).optional(),
  id: s.string().min(1).max(300).optional(),
});
const bindingOutput = s.object({ plugin: s.json() });

const scanLocalInput = s.object({ instanceId: instanceIdField });
const scanLocalOutput = s.object({
  claudeConfigDir: s.string(),
  plugins: s.array(s.json()).max(2000),
  enabledPlugins: s.record(s.boolean()),
  extraKnownMarketplaces: s.record(s.json()),
  marketplaces: s.array(s.json()).max(500),
  warnings: s.array(s.string()).max(500),
});

export const claudePluginsMarketplacesListRpc = defineRpc(
  "plugin.claude_plugins.marketplaces.list",
  "claude-plugins",
  listMarketplacesInput,
  listMarketplacesOutput,
);
export const claudePluginsMarketplacesAddRpc = defineRpc(
  "plugin.claude_plugins.marketplaces.add",
  "claude-plugins",
  addMarketplaceInput,
  marketplaceOutput,
);
export const claudePluginsMarketplacesSyncRpc = defineRpc(
  "plugin.claude_plugins.marketplaces.sync",
  "claude-plugins",
  syncMarketplaceInput,
  marketplaceOutput,
);
export const claudePluginsMarketplacesRemoveRpc = defineRpc(
  "plugin.claude_plugins.marketplaces.remove",
  "claude-plugins",
  removeMarketplaceInput,
  removeMarketplaceOutput,
);
export const claudePluginsCatalogRpc = defineRpc(
  "plugin.claude_plugins.catalog",
  "claude-plugins",
  catalogInput,
  catalogOutput,
);
export const claudePluginsInspectRpc = defineRpc(
  "plugin.claude_plugins.inspect",
  "claude-plugins",
  inspectInput,
  inspectOutput,
);
export const claudePluginsInstallRpc = defineRpc(
  "plugin.claude_plugins.install",
  "claude-plugins",
  installInput,
  installOutput,
);
export const claudePluginsUpdateRpc = defineRpc(
  "plugin.claude_plugins.update",
  "claude-plugins",
  updateInput,
  updateOutput,
);
export const claudePluginsUninstallRpc = defineRpc(
  "plugin.claude_plugins.uninstall",
  "claude-plugins",
  uninstallInput,
  uninstallOutput,
);
export const claudePluginsBindingsSetRpc = defineRpc(
  "plugin.claude_plugins.bindings.set",
  "claude-plugins",
  setBindingInput,
  bindingOutput,
);
export const claudePluginsLocalClaudeScanRpc = defineRpc(
  "plugin.claude_plugins.local_claude.scan",
  "claude-plugins",
  scanLocalInput,
  scanLocalOutput,
);

const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function auditRiskItems(audit: PluginCapabilityAudit): {
  hooks: Set<string>;
  mcp: Set<string>;
  modModules: Set<string>;
  renderSites: Set<string>;
  specialElements: Set<string>;
} {
  return {
    hooks: new Set(audit.hooks.map((hook) => `${hook.event}\u0000${hook.matcher ?? ""}\u0000${hook.command ?? ""}`)),
    mcp: new Set(audit.mcpServers.map((server) => `${server.name}\u0000${server.transport}\u0000${server.commandOrUrl}\u0000${server.envKeys.join(",")}`)),
    modModules: new Set(audit.mod.modules),
    renderSites: new Set(audit.mod.renderSites),
    specialElements: new Set(audit.mod.specialElements),
  };
}

function addedHighRiskItems(before: PluginCapabilityAudit, after: PluginCapabilityAudit): boolean {
  const oldItems = auditRiskItems(before);
  const newItems = auditRiskItems(after);
  for (const item of newItems.hooks) if (!oldItems.hooks.has(item)) return true;
  for (const item of newItems.mcp) if (!oldItems.mcp.has(item)) return true;
  if (after.mod.present && !before.mod.present) return true;
  for (const item of newItems.modModules) if (!oldItems.modModules.has(item)) return true;
  for (const item of newItems.renderSites) if (!oldItems.renderSites.has(item)) return true;
  for (const item of newItems.specialElements) if (!oldItems.specialElements.has(item)) return true;
  if (after.mod.hasUiRender && !before.mod.hasUiRender) return true;
  if (after.mod.hasPane && !before.mod.hasPane) return true;
  return false;
}

function riskEscalated(before: InstalledClaudePlugin, after: InstalledClaudePlugin): boolean {
  if ((RISK_RANK[after.audit.riskLevel] ?? 0) > (RISK_RANK[before.audit.riskLevel] ?? 0)) return true;
  return addedHighRiskItems(before.audit, after.audit);
}

function toRpcError(error: unknown): unknown {
  if (error instanceof RpcError) return error;
  if (error instanceof ClaudePluginError) return new RpcError(error.code, error.message);
  return error;
}

async function callWithRpcErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toRpcError(error);
  }
}

function resolveStore(options: ClaudePluginsPluginOptions): ClaudePluginStore {
  if (options.store) return options.store;
  const storeOptions: ClaudePluginStoreOptions = {};
  if (options.stateDir !== undefined) storeOptions.xacpxHome = options.stateDir;
  if (options.homeDir !== undefined) storeOptions.homeDir = options.homeDir;
  if (options.runCommand !== undefined) storeOptions.runCommand = options.runCommand;
  if (options.now !== undefined) storeOptions.now = options.now;
  return new ClaudePluginStore(storeOptions);
}

function resolveMarketplaceId(input: { id?: string; marketplaceId?: string }): string {
  const id = input.id ?? input.marketplaceId;
  if (!id) throw new RpcError("invalid-argument", "marketplace id is required");
  return id;
}

function splitPluginKey(key: string): { name: string; marketplaceId: string } {
  const at = key.lastIndexOf("@");
  if (at <= 0 || at === key.length - 1) return { name: key, marketplaceId: "local" };
  return { name: key.slice(0, at), marketplaceId: key.slice(at + 1) };
}

function isPathLike(value: string): boolean {
  return value.startsWith("/") || value.startsWith("./") || value.startsWith("../")
    || value.startsWith("~") || /^[A-Za-z]:[\\/]/.test(value) || value === ".";
}

function installOptionsFromInput(input: {
  acknowledgeRisk?: boolean;
  ack?: boolean;
  instanceEnabled?: boolean;
  enable?: boolean;
  name?: string;
}) {
  const acknowledgeRisk = input.acknowledgeRisk === true || input.ack === true;
  const instanceEnabled = input.instanceEnabled === true || input.enable === true;
  return {
    ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
    ...(instanceEnabled ? { instanceEnabled: true } : {}),
  };
}

function augmentScannedPlugins(
  result: LocalClaudeImportResult,
  inspections: Map<string, { riskLevel: "low" | "medium" | "high"; hasMod: boolean; hasPane: boolean }>,
): LocalClaudeImportResult & { plugins: Array<LocalClaudePluginImportItem & Partial<{ riskLevel: "low" | "medium" | "high"; hasMod: boolean; hasPane: boolean }>> } {
  return {
    ...result,
    plugins: result.plugins.map((plugin) => {
      const summary = inspections.get(plugin.key);
      return summary ? { ...plugin, ...summary } : { ...plugin };
    }),
  };
}

export const claudePluginsPlugin: KernelPlugin<ClaudePluginsPluginOptions> = (ctx, options = {}) => {
  const store = resolveStore(options);
  const scopedLocal = (): string | undefined => resolveLocalInstance(options);
  const publish = options.publish ?? (() => {});
  let changeRevision = 0;

  const publishChanged = (): void => {
    changeRevision += 1;
    publish({
      type: "plugin.changed",
      pluginId: "plugin-claude-plugins",
      enabled: true,
      revision: changeRevision,
    });
  };

  const inspectDir = async (dir: string) => (
    options.inspectPluginDir ? await options.inspectPluginDir(dir) : await store.inspectPluginDir(dir)
  );

  ctx.rpc.register(claudePluginsMarketplacesListRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const marketplaces = await callWithRpcErrors(async () => await store.listMarketplaces());
    return { marketplaces } as never;
  });

  ctx.rpc.register(claudePluginsMarketplacesAddRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const { instanceId: _instanceId, ...raw } = input;
    const marketplace = await callWithRpcErrors(async () => await store.addMarketplace(raw as unknown as AddMarketplaceInput));
    publishChanged();
    return { marketplace } as never;
  });

  ctx.rpc.register(claudePluginsMarketplacesSyncRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const id = resolveMarketplaceId(input);
    const marketplace = await callWithRpcErrors(async () => await store.syncMarketplace(id));
    publishChanged();
    return { marketplace } as never;
  });

  ctx.rpc.register(claudePluginsMarketplacesRemoveRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const id = resolveMarketplaceId(input);
    const marketplace = await callWithRpcErrors(async () => await store.removeMarketplace(id));
    publishChanged();
    return { ok: true as const, id: marketplace.id, marketplace } as never;
  });

  ctx.rpc.register(claudePluginsCatalogRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const { instanceId: _instanceId, ...query } = input;
    const entries = await callWithRpcErrors(async () => await store.catalog(query));
    return { entries, plugins: entries } as never;
  });

  ctx.rpc.register(claudePluginsInspectRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const localPath = input.localPath ?? input.dir ?? input.path;
    if (localPath) {
      const inspection = await callWithRpcErrors(async () => await inspectDir(localPath));
      return { ...inspection, inspection } as never;
    }
    if (input.key) {
      const plugin = await callWithRpcErrors(async () => await store.getInstalledPlugin(input.key!));
      if (!plugin) throw new RpcError("plugin-not-installed", `plugin not installed: ${input.key}`);
      const inspection = await callWithRpcErrors(async () => await inspectDir(plugin.installPath));
      return { ...inspection, inspection, key: plugin.key, plugin } as never;
    }
    const marketplaceId = input.marketplaceId ?? input.marketplace;
    const pluginName = input.pluginName ?? input.name;
    if (marketplaceId && pluginName) {
      const result = await callWithRpcErrors(async () => {
        const record = await store.getMarketplace(marketplaceId);
        if (!record) throw new RpcError("marketplace-not-found", `marketplace not found: ${marketplaceId}`);
        const entry = record.plugins.find((candidate) => candidate.name === pluginName);
        if (!entry) throw new RpcError("plugin-not-found", `plugin not found in marketplace: ${pluginName}@${marketplaceId}`);
        const root = record.rootPath
          ?? (record.source.source === "local" && !record.source.path.startsWith("~") ? record.source.path : undefined);
        if (!root) throw new RpcError("marketplace-not-synced", `marketplace has not been synced: ${marketplaceId}`);
        if (entry.source.source !== "relative-path" && entry.source.source !== "local") {
          throw new RpcError("marketplace-not-synced", `plugin source cannot be inspected in place: ${pluginName}@${marketplaceId}`);
        }
        const dir = resolveMarketplacePluginDir(root, entry, record.metadata);
        if (!(entry.source.source === "local" && (entry.source.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry.source.path)))) {
          await assertWithinRoot(root, dir);
        }
        return await inspectDir(dir);
      });
      return { ...result, inspection: result } as never;
    }
    throw new RpcError("invalid-argument", "inspect requires key, localPath, or marketplaceId + pluginName");
  });

  ctx.rpc.register(claudePluginsInstallRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const localPath = input.localPath ?? input.dir ?? input.path ?? input.sourceDir ?? input.fromDir;
    const installOptions = installOptionsFromInput(input);
    const plugin = await callWithRpcErrors(async () => {
      if (localPath) {
        return await store.installFromLocalDir(localPath, installOptions);
      }
      if (isRecord(input.source) && input.source.source === "local" && typeof input.source.path === "string") {
        return await store.installFromLocalDir(input.source.path, installOptions);
      }
      if (typeof input.source === "string" && isPathLike(input.source)) {
        return await store.installFromLocalDir(input.source, installOptions);
      }
      let marketplaceId = input.marketplaceId ?? input.marketplace;
      let pluginName = input.pluginName ?? input.name;
      if (input.key) {
        const split = splitPluginKey(input.key);
        if (!marketplaceId || !pluginName) {
          if (!pluginName) pluginName = split.name;
          if (!marketplaceId) marketplaceId = split.marketplaceId;
        }
      }
      if (marketplaceId && pluginName) {
        return await store.installFromMarketplace(marketplaceId, pluginName, installOptions);
      }
      throw new RpcError("invalid-argument", "install requires localPath or marketplaceId + pluginName");
    });
    publishChanged();
    return { plugin } as never;
  });

  ctx.rpc.register(claudePluginsUpdateRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const before = await callWithRpcErrors(async () => await store.getInstalledPlugin(input.key));
    if (!before) throw new RpcError("plugin-not-installed", `plugin not installed: ${input.key}`);
    const dir = input.dir ?? input.localPath ?? input.path ?? input.sourceDir ?? input.fromDir;
    const acknowledgeRisk = input.acknowledgeRisk === true || input.ack === true;
    const plugin = await callWithRpcErrors(async () => await store.updatePlugin(input.key, {
      ...(dir ? { dir } : {}),
      ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
    }));
    const escalated = riskEscalated(before, plugin);
    publishChanged();
    return { plugin, riskEscalated: escalated } as never;
  });

  ctx.rpc.register(claudePluginsUninstallRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const result = await callWithRpcErrors(async () => await store.uninstallPlugin(input.key, {
      ...(input.purgeData !== undefined ? { purgeData: input.purgeData } : {}),
    }));
    publishChanged();
    return result;
  });

  ctx.rpc.register(claudePluginsBindingsSetRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const acknowledgeRisk = input.acknowledgeRisk === true || input.ack === true;
    const targetId = input.workspaceId ?? input.botId ?? input.targetId ?? input.id;
    const plugin = await callWithRpcErrors(async () => await store.setBinding(input.key, {
      scope: input.scope,
      enabled: input.enabled,
      ...(acknowledgeRisk ? { acknowledgeRisk: true } : {}),
      ...(targetId ? { targetId } : {}),
    }));
    publishChanged();
    return { plugin } as never;
  });

  ctx.rpc.register(claudePluginsLocalClaudeScanRpc, async (input) => {
    assertLocalInstance(input.instanceId, scopedLocal());
    const scan = options.scanLocalClaudeConfig ?? options.scanLocalClaudePlugins ?? scanLocalClaudeConfig;
    const result = await callWithRpcErrors(async () => await scan({
      ...(options.claudeConfigDir ? { claudeConfigDir: options.claudeConfigDir } : {}),
      ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    }));
    const warnings = [...result.warnings];
    const inspections = new Map<string, { riskLevel: "low" | "medium" | "high"; hasMod: boolean; hasPane: boolean }>();
    for (const plugin of result.plugins) {
      if (!plugin.installPath) continue;
      try {
        const info = await stat(plugin.installPath);
        if (!info.isDirectory()) continue;
      } catch {
        continue;
      }
      try {
        const inspection = await inspectDir(plugin.installPath);
        inspections.set(plugin.key, {
          riskLevel: inspection.audit.riskLevel,
          hasMod: inspection.audit.mod.present,
          hasPane: inspection.audit.mod.hasPane,
        });
      } catch (error) {
        warnings.push(`cannot inspect ${plugin.key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return augmentScannedPlugins({ ...result, warnings }, inspections) as never;
  });
};
claudePluginsPlugin.inject = ["rpc"] as const;
