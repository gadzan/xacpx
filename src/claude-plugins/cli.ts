import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import { getLocale } from "../i18n/index.js";
import {
  ClaudePluginError,
  ClaudePluginStore,
  assertWithinRoot,
  resolveMarketplacePluginDir,
  scanLocalClaudeConfig,
  type ClaudePluginRunCommand,
  type InstalledClaudePlugin,
  type LocalClaudeImportResult,
  type PluginCapabilityAudit,
} from "./index.js";

export interface ClaudePluginCliDeps {
  store?: ClaudePluginStore;
  homeDir?: string;
  xacpxHome?: string;
  claudeConfigDir?: string;
  cwd?: string;
  runCommand?: ClaudePluginRunCommand;
  now?: () => Date;
  scanLocalClaudeConfig?: typeof scanLocalClaudeConfig;
  scanLocalClaudePlugins?: typeof scanLocalClaudeConfig;
  print?: (line: string) => void;
  locale?: "zh" | "en";
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "name",
  "id",
  "marketplace",
  "market",
  "plugin",
  "scope",
  "workspace-id",
  "bot-id",
  "target",
  "dir",
  "local",
  "path",
  "preset",
  "source",
  "search",
  "component",
]);

const BOOLEAN_FLAGS = new Set([
  "json",
  "acknowledge-risk",
  "ack-risk",
  "enable",
  "sync",
  "purge-data",
  "installed",
  "yes",
  "help",
]);

function parseArgs(args: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const rawName = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (eq >= 0) {
      flags[rawName] = arg.slice(eq + 1);
      continue;
    }
    if (VALUE_FLAGS.has(rawName)) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        flags[rawName] = true;
      } else {
        flags[rawName] = value;
        index += 1;
      }
      continue;
    }
    if (BOOLEAN_FLAGS.has(rawName) || rawName.startsWith("no-")) {
      flags[rawName] = true;
      continue;
    }
    flags[rawName] = true;
  }
  return { positionals, flags };
}

function flagString(parsed: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = parsed.flags[name];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function hasFlag(parsed: ParsedArgs, ...names: string[]): boolean {
  return names.some((name) => parsed.flags[name] === true);
}

function pathLikeOrExisting(target: string, cwd: string): boolean {
  if (
    target === "." || target.startsWith("./") || target.startsWith("../")
    || target.startsWith("/") || target.startsWith("~") || /^[A-Za-z]:[\\/]/.test(target)
  ) return true;
  try {
    const full = resolve(cwd, target);
    return Boolean(requireStat(full));
  } catch {
    return false;
  }
}

function requireStat(path: string): { isDirectory(): boolean } | undefined {
  // Sync stat keeps CLI target detection simple and avoids creating anything.
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function resolveInputPath(target: string, cwd: string): string {
  if (target === "~") return target;
  if (target.startsWith("~/")) return resolve(process.env.HOME ?? "", target.slice(2));
  return resolve(cwd, target);
}

function splitPluginKey(key: string): { name: string; marketplaceId: string } {
  const at = key.lastIndexOf("@");
  if (at <= 0 || at === key.length - 1) return { name: key, marketplaceId: "local" };
  return { name: key.slice(0, at), marketplaceId: key.slice(at + 1) };
}

function parseScope(raw: string | undefined, parsed: ParsedArgs): {
  scope: "instance" | "workspace" | "bot";
  targetId?: string;
} {
  const explicitTarget = flagString(parsed, "workspace-id", "bot-id", "target");
  const value = raw ?? (explicitTarget ? (parsed.flags["workspace-id"] ? `workspace:${explicitTarget}` : parsed.flags["bot-id"] ? `bot:${explicitTarget}` : undefined) : undefined);
  if (!value || value === "instance") return { scope: "instance" };
  if (value.startsWith("workspace:")) {
    const id = value.slice("workspace:".length);
    if (!id) throw new ClaudePluginError("invalid-binding-scope", "workspace scope requires workspace:<id>");
    return { scope: "workspace", targetId: id };
  }
  if (value.startsWith("bot:")) {
    const id = value.slice("bot:".length);
    if (!id) throw new ClaudePluginError("invalid-binding-scope", "bot scope requires bot:<id>");
    return { scope: "bot", targetId: id };
  }
  if (explicitTarget) {
    if (parsed.flags["workspace-id"]) return { scope: "workspace", targetId: explicitTarget };
    if (parsed.flags["bot-id"]) return { scope: "bot", targetId: explicitTarget };
  }
  throw new ClaudePluginError("invalid-binding-scope", `invalid scope "${value}"; use instance, workspace:<id>, or bot:<id>`);
}

const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };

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

function createStore(deps: ClaudePluginCliDeps): ClaudePluginStore {
  if (deps.store) return deps.store;
  return new ClaudePluginStore({
    ...(deps.xacpxHome !== undefined ? { xacpxHome: deps.xacpxHome } : {}),
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    ...(deps.runCommand !== undefined ? { runCommand: deps.runCommand } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  });
}

async function inspectMarketplaceEntry(store: ClaudePluginStore, marketplaceId: string, pluginName: string) {
  const record = await store.getMarketplace(marketplaceId);
  if (!record) throw new ClaudePluginError("marketplace-not-found", `marketplace not found: ${marketplaceId}`);
  const entry = record.plugins.find((candidate) => candidate.name === pluginName);
  if (!entry) throw new ClaudePluginError("plugin-not-found", `plugin not found in marketplace: ${pluginName}@${marketplaceId}`);
  const root = record.rootPath ?? (record.source.source === "local" ? record.source.path : undefined);
  if (!root) throw new ClaudePluginError("marketplace-not-synced", `marketplace has not been synced: ${marketplaceId}`);
  if (entry.source.source !== "relative-path" && entry.source.source !== "local") {
    throw new ClaudePluginError("marketplace-not-synced", `plugin source cannot be inspected in place: ${pluginName}@${marketplaceId}`);
  }
  const dir = resolveMarketplacePluginDir(root, entry, record.metadata);
  const absoluteLocal = entry.source.source === "local"
    && (entry.source.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry.source.path));
  if (!absoluteLocal) await assertWithinRoot(root, dir);
  const inspection = await store.inspectPluginDir(dir);
  return { inspection };
}

async function augmentScanResult(
  store: ClaudePluginStore,
  result: LocalClaudeImportResult,
): Promise<LocalClaudeImportResult> {
  const warnings = [...result.warnings];
  const plugins = [];
  for (const plugin of result.plugins) {
    if (!plugin.installPath) {
      plugins.push({ ...plugin });
      continue;
    }
    try {
      const info = await stat(plugin.installPath);
      if (!info.isDirectory()) {
        plugins.push({ ...plugin });
        continue;
      }
    } catch {
      plugins.push({ ...plugin });
      continue;
    }
    try {
      const inspection = await store.inspectPluginDir(plugin.installPath);
      plugins.push({
        ...plugin,
        riskLevel: inspection.audit.riskLevel,
        hasMod: inspection.audit.mod.present,
        hasPane: inspection.audit.mod.hasPane,
      });
    } catch (error) {
      warnings.push(`cannot inspect ${plugin.key}: ${error instanceof Error ? error.message : String(error)}`);
      plugins.push({ ...plugin });
    }
  }
  return { ...result, plugins, warnings };
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function describeError(error: unknown): string {
  if (error instanceof ClaudePluginError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export async function handleClaudePluginCli(args: string[], deps: ClaudePluginCliDeps = {}): Promise<number | null> {
  const zh = (deps.locale ?? (getLocale() === "zh" ? "zh" : "en")) === "zh";
  const print = deps.print ?? ((line: string) => console.log(line));
  const cwd = deps.cwd ?? process.cwd();
  const store = createStore(deps);
  const parsed = parseArgs(args);
  const json = hasFlag(parsed, "json");
  const [command, ...rest] = parsed.positionals;

  const l = (en: string, chinese: string): string => (zh ? chinese : en);
  const fail = (error: unknown): number => {
    print(l(`Error: ${describeError(error)}`, `错误：${describeError(error)}`));
    return 1;
  };
  const output = (value: unknown, human: () => void): number => {
    if (json) print(formatJson(value));
    else human();
    return 0;
  };

  if (hasFlag(parsed, "help") || !command) return null;

  try {
    if (command === "marketplace" || command === "market") {
      const action = rest[0];
      if (!action) return null;
      if (action === "list") {
        if (rest.length > 1) return null;
        const marketplaces = await store.listMarketplaces();
        return output(marketplaces, () => {
          if (marketplaces.length === 0) {
            print(l("No marketplaces configured.", "尚未配置插件市场。"));
            return;
          }
          print(l("Marketplaces:", "插件市场："));
          for (const record of marketplaces) {
            print(`- ${record.id} | ${record.name} | ${record.source.source} | ${record.plugins.length} plugin(s)`);
          }
        });
      }
      if (action === "add") {
        const sourceFlag = flagString(parsed, "source", "path", "local");
        const preset = flagString(parsed, "preset");
        const sourceArg = sourceFlag ?? rest[1];
        if (!sourceArg && preset !== "official") return null;
        if (rest.length > 2) return null;
        const source = sourceArg
          ? /^https?:\/\//.test(sourceArg) || /^git@/.test(sourceArg) || sourceArg.startsWith("github:")
            ? sourceArg.startsWith("github:")
              ? { source: "github" as const, repo: sourceArg.slice("github:".length) }
              : sourceArg
            : resolveInputPath(sourceArg, cwd)
          : undefined;
        const name = flagString(parsed, "name");
        const id = flagString(parsed, "id");
        const record = await store.addMarketplace({
          ...(source !== undefined ? { source } : {}),
          ...(name ? { name } : {}),
          ...(id ? { id } : {}),
          ...(preset === "official" ? { preset: "official" as const } : {}),
          ...(hasFlag(parsed, "sync") ? { sync: true } : {}),
        });
        return output(record, () => {
          print(l(`Marketplace added: ${record.id} (${record.name})`, `已添加插件市场：${record.id}（${record.name}）`));
        });
      }
      if (action === "sync") {
        const id = rest[1] ?? flagString(parsed, "id", "marketplace", "market");
        if (!id || rest.length > 2) return null;
        const record = await store.syncMarketplace(id);
        return output(record, () => {
          print(l(`Marketplace synced: ${record.id} (${record.plugins.length} plugin(s))`, `已同步插件市场：${record.id}（${record.plugins.length} 个插件）`));
        });
      }
      if (action === "remove" || action === "rm" || action === "delete") {
        const id = rest[1] ?? flagString(parsed, "id", "marketplace", "market");
        if (!id || rest.length > 2) return null;
        const record = await store.removeMarketplace(id);
        return output(record, () => {
          print(l(`Marketplace removed: ${record.id}`, `已移除插件市场：${record.id}`));
        });
      }
      return null;
    }

    if (command === "catalog" || command === "search") {
      const searchArg = command === "search" ? rest[0] : flagString(parsed, "search");
      if (command === "search" && !searchArg) return null;
      if (rest.length > (command === "search" ? 1 : 0)) return null;
      const entries = await store.catalog({
        ...(searchArg ? { search: searchArg } : {}),
        ...(flagString(parsed, "marketplace", "market") ? { marketplaceId: flagString(parsed, "marketplace", "market")! } : {}),
        ...(flagString(parsed, "component") ? { component: flagString(parsed, "component")! } : {}),
        ...(hasFlag(parsed, "installed") ? { installed: true } : {}),
      });
      return output(entries, () => {
        if (entries.length === 0) {
          print(l("No matching plugins in catalog.", "目录中没有匹配的插件。"));
          return;
        }
        for (const entry of entries) {
          const state = entry.installed ? l("installed", "已安装") : l("available", "可安装");
          const risk = entry.riskLevel ?? "unknown";
          print(`- ${entry.key} | ${state} | risk:${risk}${entry.description ? ` | ${entry.description}` : ""}`);
        }
      });
    }

    if (command === "inspect") {
      const target = rest[0] ?? flagString(parsed, "local");
      const localFlag = flagString(parsed, "local", "dir", "path");
      const marketplaceId = flagString(parsed, "marketplace", "market");
      if (rest.length > 1) return null;
      if (!target && !localFlag && !(marketplaceId && flagString(parsed, "plugin"))) return null;
      if (localFlag || (target && pathLikeOrExisting(target, cwd) && !marketplaceId)) {
        const path = resolveInputPath(localFlag ?? target!, cwd);
        const inspection = await store.inspectPluginDir(path);
        return output({ ...inspection, inspection }, () => {
          print(`dir: ${inspection.dir}`);
          print(`name: ${inspection.manifest.manifest.name}@${inspection.manifest.manifest.version}`);
          print(`risk: ${inspection.riskLevel}`);
          print(`sha256: ${inspection.contentSha256}`);
        });
      }
      if (marketplaceId) {
        const pluginName = flagString(parsed, "plugin") ?? target;
        if (!pluginName) return null;
        const { inspection } = await inspectMarketplaceEntry(store, marketplaceId, pluginName);
        return output({ ...inspection, inspection }, () => {
          print(`dir: ${inspection.dir}`);
          print(`name: ${inspection.manifest.manifest.name}@${inspection.manifest.manifest.version}`);
          print(`risk: ${inspection.riskLevel}`);
          print(`sha256: ${inspection.contentSha256}`);
        });
      }
      const key = target!;
      const installed = await store.getInstalledPlugin(key);
      if (installed) {
        const inspection = await store.inspectPluginDir(installed.installPath);
        return output({ ...inspection, inspection, key: installed.key, plugin: installed }, () => {
          print(`key: ${installed.key}`);
          print(`name: ${inspection.manifest.manifest.name}@${inspection.manifest.manifest.version}`);
          print(`risk: ${inspection.riskLevel}`);
          print(`sha256: ${inspection.contentSha256}`);
          print(`bindings: instance=${installed.bindings.instanceEnabled}`);
        });
      }
      if (key.includes("@")) {
        const { name, marketplaceId: market } = splitPluginKey(key);
        const { inspection } = await inspectMarketplaceEntry(store, market, name);
        return output({ ...inspection, inspection }, () => {
          print(`dir: ${inspection.dir}`);
          print(`name: ${inspection.manifest.manifest.name}@${inspection.manifest.manifest.version}`);
          print(`risk: ${inspection.riskLevel}`);
          print(`sha256: ${inspection.contentSha256}`);
        });
      }
      throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
    }

    if (command === "install") {
      const target = rest[0];
      const localFlag = flagString(parsed, "local", "dir", "path");
      const marketplaceId = flagString(parsed, "marketplace", "market");
      const pluginNameFlag = flagString(parsed, "plugin", "name");
      if (rest.length > 1) return null;
      const acknowledge = hasFlag(parsed, "acknowledge-risk", "ack-risk");
      const scope = parseScope(flagString(parsed, "scope"), parsed);
      const enable = hasFlag(parsed, "enable") || scope.scope !== "instance" || Boolean(flagString(parsed, "scope"));
      const isLocal = Boolean(localFlag) || (!marketplaceId && target !== undefined && pathLikeOrExisting(target, cwd));
      let plugin: InstalledClaudePlugin;
      if (isLocal) {
        const dir = resolveInputPath(localFlag ?? target!, cwd);
        plugin = await store.installFromLocalDir(dir, {
          ...(acknowledge ? { acknowledgeRisk: true } : {}),
          ...(enable && scope.scope === "instance" ? { instanceEnabled: true } : {}),
        });
      } else {
        let market = marketplaceId;
        let pluginName = pluginNameFlag ?? target;
        if (target && target.includes("@") && !market) {
          const split = splitPluginKey(target);
          pluginName = pluginNameFlag ?? split.name;
          market = split.marketplaceId;
        }
        if (!pluginName) return null;
        if (!market) {
          const matches: Array<{ marketplaceId: string; name: string }> = [];
          for (const record of await store.listMarketplaces()) {
            const entry = record.plugins.find((candidate) => candidate.name === pluginName);
            if (entry) matches.push({ marketplaceId: record.id, name: entry.name });
          }
          if (matches.length === 0) {
            throw new ClaudePluginError("marketplace-not-found", `no marketplace contains plugin: ${pluginName}; pass --marketplace <id>`);
          }
          if (matches.length > 1) {
            throw new ClaudePluginError("marketplace-conflict", `plugin ${pluginName} exists in multiple marketplaces; pass --marketplace <id>`);
          }
          market = matches[0]!.marketplaceId;
        }
        plugin = await store.installFromMarketplace(market, pluginName, {
          ...(acknowledge ? { acknowledgeRisk: true } : {}),
          ...(enable && scope.scope === "instance" ? { instanceEnabled: true } : {}),
        });
      }
      if (enable && scope.scope !== "instance") {
        plugin = await store.setBinding(plugin.key, {
          scope: scope.scope,
          enabled: true,
          ...(scope.targetId ? { targetId: scope.targetId } : {}),
          ...(acknowledge ? { acknowledgeRisk: true } : {}),
        });
      }
      return output(plugin, () => {
        print(l(`Installed: ${plugin.key} (${plugin.version}, risk:${plugin.audit.riskLevel})`, `已安装：${plugin.key}（${plugin.version}，风险：${plugin.audit.riskLevel}）`));
      });
    }

    if (command === "list") {
      if (rest.length > 0) return null;
      const plugins = await store.listInstalled();
      return output(plugins, () => {
        if (plugins.length === 0) {
          print(l("No Claude plugins installed.", "尚未安装 Claude 插件。"));
          return;
        }
        print(l("Installed Claude plugins:", "已安装的 Claude 插件："));
        for (const plugin of plugins) {
          print(`- ${plugin.key} | ${plugin.version} | risk:${plugin.audit.riskLevel} | instance=${plugin.bindings.instanceEnabled} | ack=${Boolean(plugin.riskAcknowledgedAt)}`);
        }
      });
    }

    if (command === "enable" || command === "disable") {
      const key = rest[0];
      if (!key || rest.length > 1) return null;
      const scope = parseScope(flagString(parsed, "scope"), parsed);
      const enabled = command === "enable";
      const plugin = await store.setBinding(key, {
        scope: scope.scope,
        enabled,
        ...(scope.targetId ? { targetId: scope.targetId } : {}),
        ...(hasFlag(parsed, "acknowledge-risk", "ack-risk") ? { acknowledgeRisk: true } : {}),
      });
      return output(plugin, () => {
        const scopeLabel = scope.targetId ? `${scope.scope}:${scope.targetId}` : scope.scope;
        print(l(
          `Plugin ${key} ${enabled ? "enabled" : "disabled"} for ${scopeLabel}`,
          `插件 ${key} 已在 ${scopeLabel} ${enabled ? "启用" : "禁用"}`,
        ));
      });
    }

    if (command === "update") {
      const key = rest[0];
      if (!key || rest.length > 1) return null;
      const before = await store.getInstalledPlugin(key);
      if (!before) throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
      const dirFlag = flagString(parsed, "dir", "local", "path");
      const acknowledge = hasFlag(parsed, "acknowledge-risk", "ack-risk");
      const plugin = await store.updatePlugin(key, {
        ...(dirFlag ? { dir: resolveInputPath(dirFlag, cwd) } : {}),
        ...(acknowledge ? { acknowledgeRisk: true } : {}),
      });
      const escalated = riskEscalated(before, plugin);
      return output({ plugin, riskEscalated: escalated }, () => {
        print(l(`Updated: ${plugin.key} (${plugin.version}, risk:${plugin.audit.riskLevel})`, `已更新：${plugin.key}（${plugin.version}，风险：${plugin.audit.riskLevel}）`));
        if (escalated) {
          print(l(
            "Warning: risk increased; risk acknowledgement was cleared and bindings were paused. Review and re-enable with --acknowledge-risk.",
            "警告：风险升高，已清空风险确认并暂停启用；请复核后使用 --acknowledge-risk 重新启用。",
          ));
        }
      });
    }

    if (command === "uninstall" || command === "remove" || command === "rm") {
      const key = rest[0];
      if (!key || rest.length > 1) return null;
      const result = await store.uninstallPlugin(key, {
        ...(hasFlag(parsed, "purge-data") ? { purgeData: true } : {}),
      });
      return output(result, () => {
        print(l(
          `Uninstalled: ${result.key}${result.purgedData ? " (data purged)" : ""}`,
          `已卸载：${result.key}${result.purgedData ? "（数据已清除）" : ""}`,
        ));
      });
    }

    if (command === "scan-local") {
      if (rest.length > 0) return null;
      const scan = deps.scanLocalClaudeConfig ?? deps.scanLocalClaudePlugins ?? scanLocalClaudeConfig;
      const result = await scan({
        ...(deps.claudeConfigDir ? { claudeConfigDir: deps.claudeConfigDir } : {}),
        ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
      });
      const augmented = await augmentScanResult(store, result);
      return output(augmented, () => {
        if (augmented.plugins.length === 0) {
          print(l("No local Claude plugins found.", "未发现本地 Claude 插件。"));
        } else {
          print(l("Local Claude plugins (read-only):", "本地 Claude 插件（只读扫描）："));
          for (const plugin of augmented.plugins as Array<typeof augmented.plugins[number] & {
            riskLevel?: string; hasMod?: boolean; hasPane?: boolean;
          }>) {
            print(`- ${plugin.key} | ${plugin.version ?? "unknown"} | ${plugin.enabled ? "enabled" : "disabled"} | risk:${plugin.riskLevel ?? "unknown"}${plugin.hasPane ? " | pane-ui" : ""}${plugin.hasMod ? " | mod" : ""}`);
          }
        }
        for (const warning of augmented.warnings) print(`warning: ${warning}`);
      });
    }

    return null;
  } catch (error) {
    return fail(error);
  }
}
