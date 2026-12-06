import { readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

import type { AppConfig, PluginConfig } from "../config/types.js";
import { isProcessAlive, resolveRuntimeConsumerLockPath } from "../daemon/daemon-files.js";
import { coreHomeDisplayPath } from "../runtime/core-home.js";
import { ensurePluginHome, resolvePluginHome } from "./plugin-home.js";
import { installPluginPackage, removePluginPackage, updatePluginPackage } from "./package-manager.js";
import { importPluginFromHome } from "./plugin-loader.js";
import { validateWeacpxPlugin } from "./validate-plugin.js";
import { inspectPlugins, type PluginDoctorIssue } from "./plugin-doctor.js";
import { listKnownPlugins } from "./known-plugins.js";
import { normalizePluginPackageName } from "./plugin-renames.js";
import { localWebAddress, resolveLocalWebChannel } from "../channels/local-web-default.js";
import {
  findRegistryEntry,
  installRegistryEntry,
  readPluginRegistry,
  updatePluginRegistry,
  type InstalledPluginRecord,
  type PluginInstallSource,
} from "../kernel/plugins/market-plugin.js";
import { t } from "../i18n";
import {
  assertPluginId,
  defaultPluginDataRoot,
  inspectPluginStorage,
  purgePluginStorage,
} from "../kernel/plugin-storage.js";

// User-supplied install specs reach the package manager through cmd.exe on
// win32 (shellSpawnPlan in package-manager.ts wraps args in bare double
// quotes), so reject what that wrapper cannot carry safely: `"` escapes the
// wrapper (and is never valid in an npm spec anywhere), and `%VAR%` is
// expanded by cmd.exe even inside quotes.
export function findPluginSpecViolation(
  spec: string,
  platform: NodeJS.Platform,
): "double-quote" | "percent-on-windows" | null {
  if (spec.includes('"')) return "double-quote";
  if (platform === "win32" && spec.includes("%")) return "percent-on-windows";
  return null;
}

function invalidSpecMessage(specs: Array<string | undefined>, platform: NodeJS.Platform): string | null {
  for (const spec of specs) {
    if (!spec) continue;
    const violation = findPluginSpecViolation(spec, platform);
    if (violation === "double-quote") return t().pluginCli.pluginSpecHasDoubleQuote(spec);
    if (violation === "percent-on-windows") return t().pluginCli.pluginSpecHasPercentOnWindows(spec);
  }
  return null;
}

export function looksLikePath(spec: string): boolean {
  return (
    spec === "." ||
    // POSIX-style relative / absolute
    spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/") ||
    // Windows-style relative / UNC (backslash forms cmd/PowerShell produce)
    spec.startsWith(".\\") || spec.startsWith("..\\") || spec.startsWith("\\") ||
    // Windows drive-absolute, e.g. C:\path or C:/path
    /^[a-zA-Z]:[\\/]/.test(spec) ||
    isAbsolute(spec)
  );
}

async function readDependencyEntries(pluginHome: string): Promise<Record<string, string>> {
  try {
    const raw = await readFile(join(pluginHome, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { dependencies?: Record<string, unknown> };
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed.dependencies ?? {})) {
      if (typeof value === "string") out[name] = value;
    }
    return out;
  } catch {
    return {};
  }
}

async function readDependencyNames(pluginHome: string): Promise<Set<string>> {
  return new Set(Object.keys(await readDependencyEntries(pluginHome)));
}

async function resolveLocalPluginName(installSpec: string, pluginHome: string, namesBeforeInstall: Set<string>): Promise<string> {
  const entriesAfter = await readDependencyEntries(pluginHome);
  // First-install case: pick the new dep that didn't exist before.
  for (const name of Object.keys(entriesAfter)) {
    if (!namesBeforeInstall.has(name)) return name;
  }
  // Reinstall case: match by dep value (path/tarball spec) recorded in pluginHome/package.json.
  for (const [name, value] of Object.entries(entriesAfter)) {
    if (value === installSpec || value.includes(installSpec)) return name;
  }
  // Fallback: try reading package.json from the spec when it's a directory.
  try {
    const raw = await readFile(join(installSpec, "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { name?: unknown };
    if (typeof parsed.name === "string" && parsed.name.trim()) return parsed.name.trim();
  } catch {
    // not a directory or no package.json — fall through
  }
  throw new Error(t().pluginCli.cannotResolveLocalPluginName(installSpec));
}

type RestartChoice = "restart" | "no-restart" | "ask";

type DaemonStatusForPluginCli =
  | { state: "stopped"; stale?: boolean }
  | { state: "running"; pid: number }
  | { state: "indeterminate"; pid: number; reason: string };

export interface PluginCliDeps {
  loadConfig: () => Promise<AppConfig>;
  /** Persists only the plugins[] subtree — never the whole parsed config. */
  savePlugins: (plugins: PluginConfig[]) => Promise<void>;
  getDaemonStatus: () => Promise<DaemonStatusForPluginCli>;
  restartDaemon: () => Promise<number>;
  print: (line: string) => void;
  isInteractive: () => boolean;
  promptText: (message: string) => Promise<string>;
  pluginHome?: string;
  /** Offline plugin data root; defaults to <coreHome>/plugin-data. */
  pluginDataRoot?: string;
  installPackage?: (input: { packageName: string; version?: string }) => Promise<void>;
  updatePackage?: (input: { packageName: string; version?: string }) => Promise<void>;
  removePackage?: (packageName: string) => Promise<void>;
  validateInstalledPlugin?: (packageName: string) => Promise<{ name: string; channels: string[] }>;
  inspectPlugins?: (input: { config: AppConfig; pluginHome: string; pluginName?: string }) => Promise<PluginDoctorIssue[]>;
  installMarketPlugin?: (input: { source: PluginInstallSource; pluginHome: string; enable?: boolean }) => Promise<InstalledPluginRecord>;
  notifyPluginMarket?: (input: { action: "reload" | "uninstall"; pluginId: string; purgeFiles?: boolean }) => Promise<void | boolean>;
  /** Test seam: spec validation depends on the target shell (cmd.exe on win32). */
  platform?: NodeJS.Platform;
}

export async function handlePluginCli(args: string[], deps: PluginCliDeps): Promise<number | null> {
  const subcommand = args[0];
  switch (subcommand) {
    case "list":
      if (args.length !== 1) return null;
      return await listPlugins(deps);
    case "add":
      if (args.length < 2 || !args[1]) return null;
      return await addPlugin(args[1], args.slice(2), deps);
    case "install":
      if (args.length < 2 || !args[1]) return null;
      return await installMarketPlugin(args[1], args.slice(2), deps);
    case "rm":
    case "remove":
    case "uninstall":
      if (args.length < 2 || !args[1]) return null;
      return await removePlugin(args[1], args.slice(2), deps);
    case "update":
      if (args.length < 2 || !args[1]) return null;
      return await updatePlugins(args.slice(1), deps);
    case "enable":
      if (args.length < 2 || !args[1]) return null;
      return await setPluginEnabled(args[1], true, args.slice(2), deps);
    case "disable":
      if (args.length < 2 || !args[1]) return null;
      return await setPluginEnabled(args[1], false, args.slice(2), deps);
    case "doctor":
      if (args.length > 2) return null;
      return await doctorPlugins(args[1], deps);
    case "data":
      if (args.length !== 2 || !args[1]) return null;
      return await pluginData(args[1], deps);
    case "known":
      return await knownPlugins(args.slice(1), deps);
    default:
      return null;
  }
}

function parseRestartAndVersionFlags(args: string[]): { ok: true; rest: string[]; restart: RestartChoice; version?: string } | { ok: false; message: string } {
  let restart = false;
  let noRestart = false;
  let version: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--restart") restart = true;
    else if (arg === "--no-restart") noRestart = true;
    else if (arg === "--version") {
      const value = args[i + 1];
      if (!value || value.startsWith("--")) return { ok: false, message: "--version requires a value" };
      version = value;
      i += 1;
    } else if (arg !== undefined) rest.push(arg);
  }
  if (restart && noRestart) return { ok: false, message: "--restart and --no-restart cannot be used together" };
  return { ok: true, rest, restart: restart ? "restart" : noRestart ? "no-restart" : "ask", ...(version ? { version } : {}) };
}

function findPlugin(plugins: PluginConfig[], name: string): PluginConfig | undefined {
  const normalizedName = normalizePluginPackageName(name);
  return plugins.find((plugin) => normalizePluginPackageName(plugin.name) === normalizedName);
}

async function validateInstalledPluginDefault(packageName: string, pluginHome: string): Promise<{ name: string; channels: string[] }> {
  const moduleValue = await importPluginFromHome(packageName, pluginHome);
  const plugin = validateWeacpxPlugin(moduleValue, packageName);
  return { name: plugin.name ?? packageName, channels: (plugin.channels ?? []).map((channel) => channel.type) };
}

function ensurePluginsArray(config: AppConfig): asserts config is AppConfig & { plugins: PluginConfig[] } {
  if (!config.plugins) config.plugins = [];
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function activeChannels(config: AppConfig): Array<{ id: string; type: string }> {
  return (config.channels ?? [])
    .filter((channel) => channel.enabled !== false)
    .map((channel) => ({ id: channel.id, type: channel.type }));
}

interface DependencyGuardOutcome {
  allow: boolean;
  reason?: string;
}

async function dependencyGuard(
  pluginName: string,
  config: AppConfig,
  validate: (name: string) => Promise<{ name: string; channels: string[] }>,
): Promise<DependencyGuardOutcome> {
  let providedTypes: string[] | null;
  try {
    const summary = await validate(pluginName);
    providedTypes = summary.channels;
  } catch {
    providedTypes = null;
  }

  const channels = activeChannels(config);

  if (providedTypes !== null) {
    const provided = new Set(providedTypes);
    const blocking = channels.filter((channel) => provided.has(channel.type));
    if (blocking.length === 0) return { allow: true };
    const ids = blocking.map((channel) => channel.id).join(", ");
    return {
      allow: false,
      reason: t().pluginCli.dependencyGuardBlocked(ids),
    };
  }

  // Validation failed: we cannot determine which channel types this plugin
  // provides. Block when any non-builtin channel might depend on it.
  const unknownDependents = channels;
  if (unknownDependents.length === 0) return { allow: true };
  const ids = unknownDependents.map((channel) => `${channel.id}(${channel.type})`).join(", ");
  return {
    allow: false,
    reason: t().pluginCli.dependencyGuardBlockedUnknown(pluginName, ids),
  };
}

async function listPlugins(deps: PluginCliDeps): Promise<number> {
  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  const registry = await readPluginRegistry(pluginHome);
  const records = Object.values(registry.plugins).sort((a, b) => a.id.localeCompare(b.id));
  const configured = config.plugins.filter((plugin) =>
    !records.some((record) => record.id === plugin.name || record.packageName === plugin.name),
  );
  if (records.length === 0 && configured.length === 0) {
    deps.print(t().pluginCli.noPlugins);
    return 0;
  }
  deps.print(t().pluginCli.pluginListHeader);
  for (const record of records) {
    const state = record.loadError ? "error" : record.enabled ? "enabled" : "disabled";
    const web = record.manifest.web ? " | web-ui" : "";
    deps.print(`- ${record.id} | ${record.name}@${record.version} (${state})${web}`);
    if (record.loadError) deps.print(`  ${record.loadError}`);
  }
  for (const plugin of configured) {
    const versionLabel = plugin.version ? `@${plugin.version}` : "";
    const enabledLabel = plugin.enabled ? "enabled" : "disabled";
    deps.print(`- ${plugin.name}${versionLabel} (${enabledLabel})`);
  }
  return 0;
}

async function installMarketPlugin(packageSpec: string, rawArgs: string[], deps: PluginCliDeps): Promise<number> {
  const flags = parseRestartAndVersionFlags(rawArgs);
  if (!flags.ok) {
    deps.print(flags.message);
    return 1;
  }
  if (flags.rest.length > 0) {
    deps.print(t().pluginCli.unrecognizedArgs(flags.rest.join(" ")));
    return 1;
  }
  const invalidSpec = invalidSpecMessage([packageSpec, flags.version], deps.platform ?? process.platform);
  if (invalidSpec) {
    deps.print(invalidSpec);
    return 1;
  }
  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  const source: PluginInstallSource = looksLikePath(packageSpec)
    ? { kind: "local", path: resolve(process.cwd(), packageSpec) }
    : { kind: "npm", spec: flags.version ? `${packageSpec}@${flags.version}` : packageSpec };
  try {
    const record = await (deps.installMarketPlugin ?? installRegistryEntry)({ source, pluginHome, enable: true });
    deps.print(t().pluginCli.pluginInstalled(record.name));
    if (record.manifest.web) deps.print(`web-ui: ${record.manifest.web}`);
    await notifyPluginMarket(deps, "reload", record.id);
    return 0;
  } catch (error) {
    deps.print(t().pluginCli.pluginInstallFailed(packageSpec, describeError(error)));
    return 1;
  }
}

async function addPlugin(packageSpec: string, rawArgs: string[], deps: PluginCliDeps): Promise<number> {
  const flags = parseRestartAndVersionFlags(rawArgs);
  if (!flags.ok) {
    deps.print(flags.message);
    return 1;
  }
  if (flags.rest.length > 0) {
    deps.print(t().pluginCli.unrecognizedArgs(flags.rest.join(" ")));
    return 1;
  }
  const invalidSpec = invalidSpecMessage([packageSpec, flags.version], deps.platform ?? process.platform);
  if (invalidSpec) {
    deps.print(invalidSpec);
    return 1;
  }

  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  await ensurePluginHome(pluginHome);

  const installSpec = looksLikePath(packageSpec) && !isAbsolute(packageSpec)
    ? resolve(process.cwd(), packageSpec)
    : packageSpec;
  const installInput = flags.version ? { packageName: installSpec, version: flags.version } : { packageName: installSpec };
  const namesBeforeInstall = looksLikePath(packageSpec) ? await readDependencyNames(pluginHome) : new Set<string>();
  const install = deps.installPackage ?? (async (input) => {
    await installPluginPackage({ ...input, pluginHome });
  });
  try {
    await install(installInput);
    // npm may prune our synthetic node_modules/xacpx and node_modules/weacpx
    // plugin-api shims as extraneous during install. Refresh them before
    // importing the just-installed plugin for validation.
    await ensurePluginHome(pluginHome);
  } catch (error) {
    deps.print(t().pluginCli.pluginInstallFailed(packageSpec, describeError(error)));
    return 1;
  }

  const recordedName = normalizePluginPackageName(looksLikePath(packageSpec)
    ? await resolveLocalPluginName(installSpec, pluginHome, namesBeforeInstall)
    : packageSpec);

  const validate = deps.validateInstalledPlugin ?? ((name: string) => validateInstalledPluginDefault(name, pluginHome));
  let summary: { name: string; channels: string[] };
  try {
    summary = await validate(recordedName);
  } catch (error) {
    deps.print(t().pluginCli.pluginValidateFailed(recordedName, describeError(error)));
    return 1;
  }

  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const existing = findPlugin(config.plugins, recordedName);
  const next: PluginConfig = {
    name: recordedName,
    ...(flags.version ? { version: flags.version } : {}),
    enabled: true,
  };
  if (existing) {
    config.plugins = config.plugins
      .filter((entry) => normalizePluginPackageName(entry.name) !== recordedName)
      .concat(next);
  } else {
    config.plugins = [...config.plugins, next];
  }
  await deps.savePlugins(config.plugins);

  deps.print(t().pluginCli.pluginInstalled(recordedName));
  if (summary.channels.length > 0) {
    deps.print(t().pluginCli.providesChannels(summary.channels.join(", ")));
  }
  return await maybeRestartAfterMutation(flags.restart, deps);
}

async function pluginData(pluginId: string, deps: PluginCliDeps): Promise<number> {
  try {
    assertPluginId(pluginId);
    const root = deps.pluginDataRoot ?? defaultPluginDataRoot();
    const info = await inspectPluginStorage(root, pluginId);
    deps.print(`Data directory: ${info.dataDir}`);
    deps.print(`Exists: ${info.exists ? "yes" : "no"}`);
    deps.print(`Files: ${info.files}`);
    deps.print(`Bytes: ${info.bytes}`);
    return 0;
  } catch (error) {
    deps.print(describeError(error));
    return 1;
  }
}

async function purgePluginData(pluginId: string, deps: PluginCliDeps): Promise<number> {
  try {
    assertPluginId(pluginId);
    await purgePluginStorage(deps.pluginDataRoot ?? defaultPluginDataRoot(), pluginId);
    return 0;
  } catch (error) {
    deps.print(`Failed to purge plugin data: ${describeError(error)}`);
    return 1;
  }
}

async function removePlugin(packageName: string, rawArgs: string[], deps: PluginCliDeps): Promise<number> {
  const purgeData = rawArgs.includes("--purge-data");
  const purge = rawArgs.includes("--purge");
  const flags = parseRestartAndVersionFlags(rawArgs.filter((arg) => arg !== "--purge" && arg !== "--purge-data"));
  if (!flags.ok) {
    deps.print(flags.message);
    return 1;
  }
  if (flags.rest.length > 0) {
    deps.print(t().pluginCli.unrecognizedArgs(flags.rest.join(" ")));
    return 1;
  }

  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  const registry = await readPluginRegistry(pluginHome);
  const registered = findRegistryEntry(registry, packageName);
  if (registered) {
    const synced = await notifyPluginMarket(deps, "uninstall", registered.id, purge);
    if (!synced) {
      deps.print("Plugin registry and data were kept because the daemon could not be confirmed stopped or could not unload the plugin. Confirm the daemon is stopped (or run `xacpx stop`), then retry the same remove command.");
      return 1;
    }
    const afterSync = await readPluginRegistry(pluginHome);
    const stillRegistered = afterSync.plugins[registered.id];
    await updatePluginRegistry(pluginHome, (next) => { delete next.plugins[registered.id]; });
    if (stillRegistered) {
      try {
        if (registered.packageName) {
          await removePluginPackage({ packageName: registered.packageName, pluginHome });
        } else if (purge) {
          await rm(registered.sourcePath, { recursive: true, force: true });
        }
      } catch (error) {
        deps.print(t().pluginCli.pluginUninstallFailed(registered.id, describeError(error)));
      }
    }
    deps.print(t().pluginCli.pluginRemoved(registered.id));
    if (!purgeData) return 0;
    return await purgePluginData(registered.id, deps);
  }

  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const existing = findPlugin(config.plugins, packageName);
  if (!existing) {
    deps.print(t().pluginCli.pluginNotFound(packageName));
    return 1;
  }

  const validate = deps.validateInstalledPlugin ?? ((name: string) => validateInstalledPluginDefault(name, pluginHome));
  // Guard and uninstall must target the installed (normalized) package name,
  // not the raw user input: a legacy alias makes `npm uninstall` a silent
  // no-op (orphan package) and `bun remove` a hard failure.
  const guard = await dependencyGuard(existing.name, config, validate);
  if (!guard.allow) {
    if (guard.reason) deps.print(guard.reason);
    return 1;
  }

  const remove = deps.removePackage ?? (async (name: string) => {
    await removePluginPackage({ packageName: name, pluginHome });
  });
  try {
    await remove(existing.name);
  } catch (error) {
    deps.print(t().pluginCli.pluginUninstallFailed(existing.name, describeError(error)));
    return 1;
  }

  config.plugins = config.plugins.filter((entry) => entry.name !== existing.name);
  await deps.savePlugins(config.plugins);
  deps.print(t().pluginCli.pluginRemoved(existing.name));
  const restartCode = await maybeRestartAfterMutation(flags.restart, deps);
  return purgeData ? await purgePluginData(existing.name, deps) : restartCode;
}

async function updatePlugins(args: string[], deps: PluginCliDeps): Promise<number> {
  const target = args[0];
  if (!target) return 1;
  const flags = parseRestartAndVersionFlags(args.slice(1));
  if (!flags.ok) {
    deps.print(flags.message);
    return 1;
  }
  if (flags.rest.length > 0) {
    deps.print(t().pluginCli.unrecognizedArgs(flags.rest.join(" ")));
    return 1;
  }
  if (target === "--all" && flags.version) {
    deps.print("--all cannot be combined with --version");
    return 1;
  }
  const invalidSpec = invalidSpecMessage([flags.version], deps.platform ?? process.platform);
  if (invalidSpec) {
    deps.print(invalidSpec);
    return 1;
  }

  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  await ensurePluginHome(pluginHome);
  const update = deps.updatePackage ?? (async (input) => {
    await updatePluginPackage({ ...input, pluginHome });
  });
  const validate = deps.validateInstalledPlugin ?? ((name: string) => validateInstalledPluginDefault(name, pluginHome));

  const targets = target === "--all"
    ? [...config.plugins]
    : (() => {
        const existing = findPlugin(config.plugins, target);
        return existing ? [existing] : [];
      })();

  if (targets.length === 0) {
    deps.print(t().pluginCli.pluginNotFound(target));
    return 1;
  }

  for (const existing of targets) {
    const nextVersion = flags.version ?? existing.version;
    const updateInput = nextVersion ? { packageName: existing.name, version: nextVersion } : { packageName: existing.name };
    try {
      await update(updateInput);
      // Package managers can prune the plugin-api shim during update too.
      await ensurePluginHome(pluginHome);
    } catch (error) {
      deps.print(t().pluginCli.pluginUpdateFailed(existing.name, describeError(error)));
      return 1;
    }
    let summary: { name: string; channels: string[] };
    try {
      summary = await validate(existing.name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.print(t().pluginCli.pluginUpdateValidateFailed(existing.name, message));
      // Roll back the npm install to the version recorded in config so that
      // the on-disk package matches plugins[].version. If we never had a
      // pinned version, there is no clean rollback target.
      if (existing.version && existing.version !== nextVersion) {
        try {
          await update({ packageName: existing.name, version: existing.version });
          deps.print(t().pluginCli.pluginRolledBack(existing.version));
        } catch (rollbackError) {
          const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          deps.print(t().pluginCli.pluginRollbackFailed(existing.name, existing.version, rollbackMessage));
        }
      } else if (!existing.version) {
        deps.print(t().pluginCli.pluginRollbackUnavailable(existing.name));
      }
      return 1;
    }
    const next: PluginConfig = {
      name: existing.name,
      ...(nextVersion ? { version: nextVersion } : {}),
      enabled: existing.enabled,
    };
    config.plugins = config.plugins.map((entry) => (entry.name === existing.name ? next : entry));
    deps.print(t().pluginCli.pluginUpdated(existing.name));
    if (summary.channels.length > 0) {
      deps.print(t().pluginCli.providesChannels(summary.channels.join(", ")));
    }
  }

  await deps.savePlugins(config.plugins);
  return await maybeRestartAfterMutation(flags.restart, deps);
}

async function setPluginEnabled(packageName: string, enabled: boolean, rawArgs: string[], deps: PluginCliDeps): Promise<number> {
  const flags = parseRestartAndVersionFlags(rawArgs);
  if (!flags.ok) {
    deps.print(flags.message);
    return 1;
  }
  if (flags.rest.length > 0) {
    deps.print(t().pluginCli.unrecognizedArgs(flags.rest.join(" ")));
    return 1;
  }
  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  const registry = await readPluginRegistry(pluginHome);
  const registered = findRegistryEntry(registry, packageName);
  if (registered) {
    registered.enabled = enabled;
    delete registered.loadError;
    await updatePluginRegistry(pluginHome, (next) => { next.plugins[registered.id] = registered; });
    deps.print(t().pluginCli.pluginEnabledToggled(registered.id, enabled));
    await notifyPluginMarket(deps, "reload", registered.id);
    return 0;
  }
  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const existing = findPlugin(config.plugins, packageName);
  if (!existing) {
    deps.print(t().pluginCli.pluginNotFound(packageName));
    return 1;
  }

  if (!enabled) {
    const validate = deps.validateInstalledPlugin ?? ((name: string) => validateInstalledPluginDefault(name, pluginHome));
    const guard = await dependencyGuard(packageName, config, validate);
    if (!guard.allow) {
      if (guard.reason) deps.print(guard.reason);
      return 1;
    }
  }

  existing.enabled = enabled;
  await deps.savePlugins(config.plugins);
  deps.print(t().pluginCli.pluginEnabledToggled(packageName, enabled));
  return await maybeRestartAfterMutation(flags.restart, deps);
}

function formatDoctorIssue(issue: PluginDoctorIssue): string {
  const level = issue.level.toUpperCase();
  return issue.plugin ? `${level} ${issue.plugin}: ${issue.message}` : `${level}: ${issue.message}`;
}

async function doctorPlugins(pluginName: string | undefined, deps: PluginCliDeps): Promise<number> {
  const config = await deps.loadConfig();
  ensurePluginsArray(config);
  const pluginHome = deps.pluginHome ?? resolvePluginHome();
  const inspect = deps.inspectPlugins ?? inspectPlugins;
  const issues = await inspect({ config, pluginHome, ...(pluginName ? { pluginName } : {}) });
  if (issues.length === 0) {
    deps.print(t().pluginCli.pluginDoctorOk);
    return 0;
  }
  for (const issue of issues) deps.print(formatDoctorIssue(issue));
  return issues.some((issue) => issue.level === "error") ? 1 : 0;
}

async function knownPlugins(rawArgs: string[], deps: PluginCliDeps): Promise<number> {
  let json = false;
  for (const arg of rawArgs) {
    if (arg === "--json") {
      json = true;
      continue;
    }
    deps.print(t().pluginCli.unrecognizedArgs(arg));
    return 1;
  }

  const plugins = listKnownPlugins();
  if (json) {
    deps.print(JSON.stringify(plugins.map((plugin) => ({
      packageName: plugin.packageName,
      channels: plugin.channels,
      description: plugin.description,
      official: plugin.official,
    }))));
    return 0;
  }

  if (plugins.length === 0) {
    deps.print(t().pluginCli.noKnownPlugins);
    return 0;
  }

  const channelWidth = Math.max(...plugins.map((plugin) => plugin.channels.join(",").length));
  const packageWidth = Math.max(...plugins.map((plugin) => plugin.packageName.length));
  deps.print(t().pluginCli.knownPluginsHeader);
  for (const plugin of plugins) {
    const channelLabel = plugin.channels.join(",").padEnd(channelWidth, " ");
    const packageLabel = plugin.packageName.padEnd(packageWidth, " ");
    deps.print(`- ${channelLabel}  ${packageLabel}  ${plugin.description}`);
  }
  deps.print("");
  deps.print(t().pluginCli.knownPluginsInstallLabel);
  deps.print(t().pluginCli.knownPluginsInstallCmd);
  return 0;
}

async function notifyPluginMarket(
  deps: PluginCliDeps,
  action: "reload" | "uninstall",
  pluginId: string,
  purgeFiles?: boolean,
): Promise<boolean> {
  try {
    if (deps.notifyPluginMarket) {
      const result = await deps.notifyPluginMarket({ action, pluginId, ...(purgeFiles !== undefined ? { purgeFiles } : {}) });
      return result !== false;
    }
    const status = await deps.getDaemonStatus();
    if (status.state === "stopped" && !(await runtimeConsumerLockHeld(deps))) return true;
    if (status.state === "indeterminate") return false;
    const config = await deps.loadConfig();
    const explicit = (config.channels ?? []).find((channel) =>
      (channel.type === "web" || channel.id === "web") && channel.enabled !== false,
    );
    const web = resolveLocalWebChannel(config)?.channel ?? explicit;
    if (!web) return false;
    const { url: base } = localWebAddress(web);
    const token = typeof web.options?.token === "string" ? web.options.token : undefined;
    let cookie: string | undefined;
    if (token) {
      const login = await fetch(`${base}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(3_000),
      });
      if (!login.ok) throw new Error(`login failed: ${login.status}`);
      cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    }
    const response = await fetch(`${base}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({
        name: action === "reload" ? "plugin.market.reload" : "plugin.market.uninstall",
        input: { pluginId, ...(purgeFiles !== undefined ? { purgeFiles } : {}) },
      }),
      signal: AbortSignal.timeout(3_000),
    });
    const result = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
    if (!response.ok || result.ok !== true) throw new Error(result.error ?? `rpc failed: ${response.status}`);
    return true;
  } catch (error) {
    deps.print(`${t().pluginCli.pluginHotSyncFailed(pluginId)}: ${describeError(error)}`);
    return false;
  }
}

async function runtimeConsumerLockHeld(deps: PluginCliDeps): Promise<boolean> {
  if (!deps.pluginDataRoot) return false;
  // Background daemons write pid/status files; a foreground `xacpx run` only owns
  // this lock, so an apparently stopped daemon may still hold live plugin state.
  // pluginDataRoot is <config dir>/plugin-data, so its parent owns runtime/.
  const lockPath = resolveRuntimeConsumerLockPath(join(dirname(deps.pluginDataRoot), "runtime"));
  let raw: string;
  try {
    raw = await readFile(lockPath, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (!Number.isSafeInteger(parsed.pid) || Number(parsed.pid) <= 0) return true;
    return isProcessAlive(Number(parsed.pid));
  } catch {
    // A half-written lock file may belong to a live foreground instance.
    return true;
  }
}

async function maybeRestartAfterMutation(choice: RestartChoice, deps: PluginCliDeps): Promise<number> {
  if (choice === "no-restart") {
    deps.print(t().pluginCli.savedNoRestart);
    return 0;
  }
  const status = await deps.getDaemonStatus();
  if (choice === "restart") {
    if (status.state === "indeterminate") {
      deps.print(t().pluginCli.savedDaemonIndeterminate);
      return 0;
    }
    return await runRestart(deps);
  }
  if (status.state === "running") {
    if (!deps.isInteractive()) {
      deps.print(t().pluginCli.savedDaemonRunning);
      return 0;
    }
    const answer = (await deps.promptText(t().pluginCli.restartPrompt)).trim().toLowerCase();
    if (answer === "y" || answer === "yes") return await runRestart(deps);
    deps.print(t().pluginCli.savedRestartPending);
    return 0;
  }
  if (status.state === "indeterminate") {
    deps.print(t().pluginCli.savedDaemonIndeterminate);
    return 0;
  }
  deps.print(t().pluginCli.savedDaemonStopped);
  return 0;
}

async function runRestart(deps: PluginCliDeps): Promise<number> {
  try {
    return await deps.restartDaemon();
  } catch (error) {
    deps.print(t().pluginCli.savedRestartFailed(describeError(error)));
    deps.print(t().pluginCli.checkLog(coreHomeDisplayPath("runtime", "stderr.log")));
    deps.print(t().pluginCli.orRunLater);
    return 1;
  }
}
