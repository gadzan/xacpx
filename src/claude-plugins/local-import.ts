import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type {
  LocalClaudeImportResult,
  LocalClaudeMarketplaceImport,
  LocalClaudePluginImportItem,
} from "./types.js";

export interface ScanLocalClaudeConfigOptions {
  claudeConfigDir?: string;
  homeDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(
  path: string,
  warnings: string[],
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    warnings.push(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) {
      warnings.push(`${path} is not a JSON object`);
      return undefined;
    }
    return parsed;
  } catch (error) {
    warnings.push(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function splitPluginKey(key: string): { name: string; marketplaceId: string } {
  const at = key.lastIndexOf("@");
  if (at <= 0 || at === key.length - 1) return { name: key, marketplaceId: "local" };
  return { name: key.slice(0, at), marketplaceId: key.slice(at + 1) };
}

function stringField(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Scan a Claude Code config directory (default `~/.claude`) strictly read-only.
 * The returned manifest can later be imported by the store; this function
 * never creates, modifies or deletes anything inside `claudeConfigDir`.
 */
export async function scanLocalClaudeConfig(
  options: ScanLocalClaudeConfigOptions = {},
): Promise<LocalClaudeImportResult> {
  const home = options.homeDir ?? homedir();
  const configDir = resolve(options.claudeConfigDir ?? join(home, ".claude"));
  const warnings: string[] = [];
  const installedPath = join(configDir, "plugins", "installed_plugins.json");
  const settingsPath = join(configDir, "settings.json");
  const installed = await readJsonObject(installedPath, warnings);
  const settings = await readJsonObject(settingsPath, warnings);

  const rawEnabled = isRecord(settings?.enabledPlugins) ? settings.enabledPlugins : {};
  const enabledPlugins: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(rawEnabled)) {
    if (typeof value === "boolean") enabledPlugins[key] = value;
  }

  const rawExtra = isRecord(settings?.extraKnownMarketplaces) ? settings.extraKnownMarketplaces : {};
  const extraKnownMarketplaces: Record<string, unknown> = { ...rawExtra };
  const marketplaces: LocalClaudeMarketplaceImport[] = [];
  for (const [id, value] of Object.entries(rawExtra)) {
    if (isRecord(value)) {
      marketplaces.push({
        id,
        ...(value.source !== undefined ? { source: value.source } : {}),
        ...(typeof value.autoUpdate === "boolean" ? { autoUpdate: value.autoUpdate } : {}),
      });
    } else {
      marketplaces.push({ id, source: value });
    }
  }
  marketplaces.sort((a, b) => a.id.localeCompare(b.id));

  const plugins: LocalClaudePluginImportItem[] = [];
  const rawPlugins = isRecord(installed?.plugins) ? installed.plugins : {};
  for (const [key, rawEntry] of Object.entries(rawPlugins)) {
    const entries = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
    const chosen = [...entries]
      .filter(isRecord)
      .find((entry) => entry.scope === "user")
      ?? [...entries].reverse().find(isRecord);
    if (!chosen) continue;
    const { name, marketplaceId } = splitPluginKey(key);
    const version = stringField(chosen, "version");
    const installPath = stringField(chosen, "installPath");
    const gitCommitSha = stringField(chosen, "gitCommitSha");
    const installedAt = stringField(chosen, "installedAt");
    const lastUpdated = stringField(chosen, "lastUpdated");
    plugins.push({
      key,
      name,
      marketplaceId,
      ...(version !== undefined ? { version } : {}),
      ...(installPath !== undefined ? { installPath } : {}),
      ...(gitCommitSha !== undefined ? { gitCommitSha } : {}),
      ...(installedAt !== undefined ? { installedAt } : {}),
      ...(lastUpdated !== undefined ? { lastUpdated } : {}),
      enabled: enabledPlugins[key] === true,
    });
  }
  plugins.sort((a, b) => a.key.localeCompare(b.key));

  return {
    claudeConfigDir: configDir,
    plugins,
    enabledPlugins,
    extraKnownMarketplaces,
    marketplaces,
    warnings,
  };
}

/** Aliases for callers that describe the operation as reading/importing. */
export const readLocalClaudeConfig = scanLocalClaudeConfig;
export const inspectLocalClaudeConfig = scanLocalClaudeConfig;
export const scanLocalClaudePlugins = scanLocalClaudeConfig;
