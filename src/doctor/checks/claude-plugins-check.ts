import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { coreHomeDir } from "../../runtime/core-home";
import type { DoctorCheckResult } from "../doctor-types";

export interface ClaudePluginsCheckOptions {
  home?: string;
  /** xacpx state directory (usually `<home>/.xacpx`). */
  xacpxHome?: string;
  /** Test seam for read-only existence checks. */
  pathExists?: (path: string) => Promise<boolean>;
}

interface InstalledPluginLike {
  key?: unknown;
  name?: unknown;
  installPath?: unknown;
  riskAcknowledgedAt?: unknown;
  audit?: {
    riskLevel?: unknown;
    mod?: { hasPane?: unknown; present?: unknown };
  };
  bindings?: {
    instanceEnabled?: unknown;
    workspaces?: unknown;
    bots?: unknown;
    engines?: unknown;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function anyBindingEnabled(bindings: InstalledPluginLike["bindings"]): boolean {
  if (!isRecord(bindings)) return false;
  const record = bindings as Record<string, unknown>;
  if (record.instanceEnabled === true) return true;
  for (const field of ["workspaces", "bots", "engines"]) {
    const map = record[field];
    if (isRecord(map) && Object.values(map).some((value) => value === true)) return true;
  }
  return false;
}

async function readRegistryJson(
  path: string,
  kind: "installed" | "marketplaces",
  failures: string[],
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    failures.push(`cannot read ${kind} registry ${path}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  if (!text.trim()) {
    failures.push(`${kind} registry is empty: ${path}`);
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    failures.push(`${kind} registry is corrupt JSON (${path}): ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) {
    failures.push(`${kind} registry has an unsupported schema (${path})`);
    return undefined;
  }
  if (kind === "installed") {
    if (!isRecord(parsed.plugins)) {
      failures.push(`installed registry is missing a plugins object (${path})`);
      return undefined;
    }
    return parsed;
  }
  if (!isRecord(parsed.marketplaces)) {
    failures.push(`marketplaces registry is missing a marketplaces object (${path})`);
    return undefined;
  }
  return parsed;
}

export async function checkClaudePlugins(options: ClaudePluginsCheckOptions = {}): Promise<DoctorCheckResult> {
  const home = options.home ?? process.env.HOME ?? homedir();
  const rootDir = options.xacpxHome !== undefined
    ? join(options.xacpxHome, "claude-plugins")
    : join(coreHomeDir(home), "claude-plugins");
  const exists = options.pathExists ?? (async (path: string) => {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  });

  if (!(await exists(rootDir))) {
    return {
      id: "claude-plugins",
      label: "Claude plugins",
      severity: "pass",
      summary: "no Claude plugins configured",
      metadata: { rootDir, installedCount: 0 },
    };
  }

  const failures: string[] = [];
  const warnings: string[] = [];
  const suggestions = new Set<string>();
  const installedRegistry = await readRegistryJson(join(rootDir, "installed.json"), "installed", failures);
  await readRegistryJson(join(rootDir, "marketplaces.json"), "marketplaces", failures);

  let installedCount = 0;
  if (installedRegistry && isRecord(installedRegistry.plugins)) {
    for (const [key, raw] of Object.entries(installedRegistry.plugins)) {
      installedCount += 1;
      if (!isRecord(raw)) {
        failures.push(`${key}: installed plugin record is not an object`);
        continue;
      }
      const plugin = raw as InstalledPluginLike;
      const installPath = typeof plugin.installPath === "string" && plugin.installPath.length > 0
        ? plugin.installPath
        : undefined;
      if (!installPath) {
        failures.push(`${key}: installed plugin has no cache path`);
        continue;
      }
      let cacheExists = false;
      try {
        cacheExists = await exists(installPath);
      } catch (error) {
        failures.push(`${key}: cannot check cache path ${installPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!cacheExists) {
        failures.push(`${key}: cached plugin files are missing at ${installPath}`);
        suggestions.add(`reinstall ${key}: xacpx claude-plugin uninstall ${key} --purge-data && xacpx claude-plugin install <source>`);
      }
      const highRisk = plugin.audit?.riskLevel === "high";
      if (highRisk && !plugin.riskAcknowledgedAt) {
        warnings.push(`${key}: high-risk plugin has not been risk-acknowledged (will be skipped until acknowledged)`);
        suggestions.add(`review and enable with acknowledgement: xacpx claude-plugin inspect ${key} && xacpx claude-plugin enable ${key} --acknowledge-risk`);
      }
      const hasPane = plugin.audit?.mod?.hasPane === true;
      if (hasPane && anyBindingEnabled(plugin.bindings)) {
        warnings.push(`${key}: enabled Mod declares Pane UI (not supported by Claude-native clients)`);
        suggestions.add(`disable or scope it: xacpx claude-plugin disable ${key} --scope instance`);
      }
    }
  }

  const severity = failures.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "pass";
  const details = [...failures, ...warnings];
  const summary = failures.length > 0
    ? `${failures.length} Claude plugin error(s), ${warnings.length} warning(s)`
    : warnings.length > 0
      ? `${warnings.length} Claude plugin warning(s)`
      : `${installedCount} Claude plugin(s) healthy`;
  return {
    id: "claude-plugins",
    label: "Claude plugins",
    severity,
    summary,
    ...(details.length > 0 ? { details } : {}),
    ...(suggestions.size > 0 ? { suggestions: [...suggestions] } : {}),
    metadata: { rootDir, installedCount, errorCount: failures.length, warnCount: warnings.length },
  };
}
