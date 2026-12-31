import { createHash } from "node:crypto";

import type {
  EffectiveClaudePluginsResult,
  InstalledClaudePlugin,
  InstalledPluginsRegistry,
  ResolvedClaudePlugin,
} from "./types.js";

export interface ResolveEffectiveClaudePluginsQuery {
  workspaceId?: string;
  botId?: string;
  readOnly?: boolean;
}

function own(map: Record<string, boolean> | undefined, key: string | undefined): boolean | undefined {
  if (!key || !map) return undefined;
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] === true : undefined;
}

function isEnabledForQuery(plugin: InstalledClaudePlugin, query: ResolveEffectiveClaudePluginsQuery): boolean {
  const bot = own(plugin.bindings.bots, query.botId);
  if (bot !== undefined) return bot;
  const workspace = own(plugin.bindings.workspaces, query.workspaceId);
  if (workspace !== undefined) return workspace;
  return plugin.bindings.instanceEnabled === true;
}

function isHighRiskUnacknowledged(plugin: InstalledClaudePlugin): boolean {
  return plugin.audit.riskLevel === "high" && !plugin.riskAcknowledgedAt;
}

/** Deterministic SHA-256 fingerprint for a resolved effective plugin list. */
export function fingerprintResolvedPlugins(plugins: readonly ResolvedClaudePlugin[]): string {
  const canonical = [...plugins]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((plugin) => ({
      key: plugin.key,
      name: plugin.name,
      installPath: plugin.installPath,
      contentSha256: plugin.contentSha256,
      hasMod: plugin.hasMod,
      hasPane: plugin.hasPane,
    }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Resolve the effective Claude plugin set for one execution context.
 *
 * Binding precedence is `bot > workspace > instance`. Read-only execution
 * always fails closed with an empty list and an empty fingerprint. High-risk
 * plugins without a stored acknowledgement are skipped with a reason.
 */
export function resolveEffectiveClaudePlugins(
  registry: InstalledPluginsRegistry | undefined,
  query: ResolveEffectiveClaudePluginsQuery = {},
): EffectiveClaudePluginsResult {
  if (query.readOnly === true) {
    return { plugins: [], fingerprint: "", skippedReasons: [] };
  }
  if (!registry || registry.schemaVersion !== 1 || !registry.plugins) {
    return { plugins: [], fingerprint: "", skippedReasons: [] };
  }
  const plugins: ResolvedClaudePlugin[] = [];
  const skippedReasons: string[] = [];
  const entries = Object.values(registry.plugins).sort((a, b) => a.key.localeCompare(b.key));
  for (const plugin of entries) {
    if (!isEnabledForQuery(plugin, query)) continue;
    if (isHighRiskUnacknowledged(plugin)) {
      skippedReasons.push(`${plugin.key}: high-risk plugin requires risk acknowledgement`);
      continue;
    }
    plugins.push({
      key: plugin.key,
      name: plugin.name,
      installPath: plugin.installPath,
      contentSha256: plugin.contentSha256,
      hasMod: plugin.audit.mod.present,
      hasPane: plugin.audit.mod.hasPane,
    });
  }
  plugins.sort((a, b) => a.key.localeCompare(b.key));
  skippedReasons.sort();
  return {
    plugins,
    fingerprint: fingerprintResolvedPlugins(plugins),
    skippedReasons,
  };
}
