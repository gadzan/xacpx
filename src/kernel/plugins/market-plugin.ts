import { createRequire } from "node:module";
import { mkdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { defineRpc, RpcError, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";

import type { Component, Context } from "../context.js";
import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";
import type { PluginWebAsset } from "../ports/rpc-gateway.js";
import {
  installPluginPackage,
  removePluginPackage,
  type RunCommand,
} from "../../plugins/package-manager.js";
import { ensurePluginHome, resolvePluginHome } from "../../plugins/plugin-home.js";
import { listKnownPlugins } from "../../plugins/known-plugins.js";
import { resolveInstalledChannelTypes } from "../../channels/channel-status.js";
import { registerChannelPlugin, unregisterChannelPlugin } from "../../channels/plugin.js";
import { expandHome } from "../../util/path.js";
import {
  BUILTIN_PLUGIN_STATE_FILE,
  persistBuiltinPluginEnabled,
} from "./bot-lego/index.js";
import { LEGACY_OFFICIAL_PLUGIN_IDS, OFFICIAL_PLUGIN_IDS } from "./official-ids.js";

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const ASSET_EXTENSIONS = new Set([
  ".js", ".mjs", ".css", ".html", ".htm", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp",
  ".ico", ".woff", ".woff2", ".map",
]);
const MAX_ASSET_BYTES = 16 * 1024 * 1024;

export interface XacpxPluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  /** Module path relative to the plugin root. */
  server?: string;
  /** Browser entry path relative to the plugin root; assets are served from its web directory. */
  web?: string;
  /** Optional stylesheet path relative to the plugin root. */
  style?: string;
  configSchema?: JsonValue;
}

export interface InstalledPluginRecord {
  id: string;
  name: string;
  version: string;
  description?: string;
  kind: "official" | "local";
  packageName?: string;
  sourcePath: string;
  manifest: XacpxPluginManifest;
  enabled: boolean;
  config?: unknown;
  webRevision: number;
  installedAt: string;
  loadError?: string;
}

export interface PluginRegistry {
  schemaVersion: 1;
  plugins: Record<string, InstalledPluginRecord>;
}

export interface InstalledPluginInfo {
  id: string;
  name: string;
  description?: string;
  kind: "official" | "local";
  installed: boolean;
  enabled: boolean;
  version?: string;
  hasServer: boolean;
  hasWebUi: boolean;
  webAssetUrl?: string;
  styleAssetUrl?: string;
  webRevision?: number;
  sourcePath?: string;
  configSchema?: JsonValue;
  loadError?: string;
}

export interface PluginMarketItem extends InstalledPluginInfo {
  spec?: string;
  category: "channel" | "workbench" | "tool";
}

export type PluginInstallSource =
  | { kind: "npm"; spec: string }
  | { kind: "local"; path: string };

export interface PluginMarketPluginOptions {
  pluginHome?: string;
  localInstanceId?: string;
  persistBuiltinPlugins?: boolean;
  /**
   * Host-registered / built-in channel types — the same live sample
   * `plugin.channel_status.list` reports as `registeredTypes`. Built-in channels
   * such as `web`/`relay` live in the daemon and never under
   * `pluginHome/node_modules`, so directory evidence alone would report them
   * missing in the catalog.
   */
  registeredChannelTypes?: () => Iterable<string>;
  publish?: (event: unknown) => void;
  installPackage?: typeof installPluginPackage;
  removePackage?: typeof removePluginPackage;
  runCommand?: RunCommand;
  now?: () => Date;
  onApi?: (api: PluginMarketApi) => void;
}

export interface PluginMarketApi {
  catalog(): Promise<{ plugins: PluginMarketItem[] }>;
  install(source: PluginInstallSource, enable?: boolean): Promise<{ plugin: InstalledPluginInfo }>;
  reload(pluginId: string): Promise<{ plugin: InstalledPluginInfo }>;
  uninstall(pluginId: string, purgeFiles?: boolean): Promise<{ pluginId: string; uninstalled: true }>;
  resolveAsset(pluginId: string, relPath: string): Promise<PluginWebAsset>;
}

const installedInfoSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.string().optional(),
  kind: s.enum("official", "local"),
  installed: s.boolean(),
  enabled: s.boolean(),
  version: s.string().optional(),
  hasServer: s.boolean(),
  hasWebUi: s.boolean(),
  webAssetUrl: s.string().optional(),
  styleAssetUrl: s.string().optional(),
  webRevision: s.number().int().min(0).optional(),
  sourcePath: s.string().optional(),
  configSchema: s.json().optional(),
  loadError: s.string().optional(),
});

const itemSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.string().optional(),
  spec: s.string().optional(),
  kind: s.enum("official", "local"),
  category: s.enum("channel", "workbench", "tool"),
  installed: s.boolean(),
  enabled: s.boolean(),
  version: s.string().optional(),
  hasServer: s.boolean(),
  hasWebUi: s.boolean(),
  webAssetUrl: s.string().optional(),
  styleAssetUrl: s.string().optional(),
  webRevision: s.number().int().min(0).optional(),
  sourcePath: s.string().optional(),
  configSchema: s.json().optional(),
  loadError: s.string().optional(),
});

const catalogRpc = defineRpc(
  "plugin.market.catalog",
  "plugin-market",
  s.object({ instanceId: s.string().max(200).optional() }),
  s.object({ plugins: s.array(itemSchema).max(1000) }),
);
const installRpc = defineRpc(
  "plugin.market.install",
  "plugin-market",
  s.object({
    instanceId: s.string().max(200).optional(),
    kind: s.enum("npm", "local").optional(),
    spec: s.string().min(1).max(500).optional(),
    path: s.string().min(1).max(4096).optional(),
    source: s.union(
      s.object({ kind: s.literal("npm"), spec: s.string().min(1).max(500) }),
      s.object({ kind: s.literal("local"), path: s.string().min(1).max(4096) }),
    ).optional(),
    enable: s.boolean().optional(),
  }),
  s.object({ plugin: installedInfoSchema }),
);
const reloadRpc = defineRpc(
  "plugin.market.reload",
  "plugin-market",
  s.object({ instanceId: s.string().max(200).optional(), pluginId: s.string().min(1).max(100) }),
  s.object({ plugin: installedInfoSchema }),
);
const uninstallRpc = defineRpc(
  "plugin.market.uninstall",
  "plugin-market",
  s.object({
    instanceId: s.string().max(200).optional(),
    pluginId: s.string().min(1).max(100),
    purgeFiles: s.boolean().optional(),
  }),
  s.object({ pluginId: s.string(), uninstalled: s.literal(true) }),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isComponent(value: unknown): value is Component {
  return typeof value === "function"
    || (isRecord(value) && typeof value.apply === "function");
}

function formatError(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

function emptyRegistry(): PluginRegistry {
  return { schemaVersion: 1, plugins: {} };
}

export function pluginRegistryPath(pluginHome: string): string {
  return join(pluginHome, "registry.json");
}

export async function readPluginRegistry(pluginHome: string): Promise<PluginRegistry> {
  let raw: string;
  try {
    raw = await readFile(pluginRegistryPath(pluginHome), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyRegistry();
    throw error;
  }
  const parsed = JSON.parse(raw) as Partial<PluginRegistry>;
  if (parsed.schemaVersion !== 1 || !isRecord(parsed.plugins)) {
    throw new Error("invalid plugin registry: expected schemaVersion 1 and a plugins object");
  }
  return { schemaVersion: 1, plugins: parsed.plugins as Record<string, InstalledPluginRecord> };
}

export async function writePluginRegistry(pluginHome: string, registry: PluginRegistry): Promise<void> {
  await mkdir(pluginHome, { recursive: true, mode: 0o700 });
  await writeFileAtomic(
    pluginRegistryPath(pluginHome),
    `${JSON.stringify(registry, null, 2)}\n`,
    { mode: 0o600 },
  );
}

export async function updatePluginRegistry(
  pluginHome: string,
  update: (registry: PluginRegistry) => void | Promise<void>,
): Promise<void> {
  await mkdir(pluginHome, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(pluginRegistryPath(pluginHome), {
    realpath: false,
    retries: { retries: 20, factor: 1, minTimeout: 50, maxTimeout: 500 },
  });
  try {
    const registry = await readPluginRegistry(pluginHome);
    await update(registry);
    await writePluginRegistry(pluginHome, registry);
  } finally {
    await release();
  }
}

export function findRegistryEntry(
  registry: PluginRegistry,
  idOrPackage: string,
): InstalledPluginRecord | undefined {
  const direct = registry.plugins[idOrPackage];
  if (direct) return direct;
  return Object.values(registry.plugins).find((entry) => entry.packageName === idOrPackage);
}

function safeRelativePath(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed || isAbsolute(trimmed) || trimmed.includes("\\") || trimmed.includes("\u0000")) {
    throw new RpcError("invalid-plugin-manifest", `${field} must be a non-empty relative path`);
  }
  const parts = trimmed.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) {
    throw new RpcError("invalid-plugin-manifest", `${field} must not contain dot segments`);
  }
  return trimmed;
}

export function parsePluginManifest(value: unknown): XacpxPluginManifest {
  if (!isRecord(value)) throw new RpcError("invalid-plugin-manifest", "xacpx-plugin.json must contain an object");
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const version = typeof value.version === "string" ? value.version.trim() : "";
  if (!PLUGIN_ID_RE.test(id)) {
    throw new RpcError("invalid-plugin-manifest", "id must match ^[a-z0-9][a-z0-9-]{0,47}$");
  }
  if (!name || !version) throw new RpcError("invalid-plugin-manifest", "name and version are required");
  const optionalString = (field: string): string | undefined => {
    if (value[field] === undefined) return undefined;
    if (typeof value[field] !== "string" || !value[field].trim()) {
      throw new RpcError("invalid-plugin-manifest", `${field} must be a non-empty string`);
    }
    return value[field].trim();
  };
  const server = optionalString("server");
  const web = optionalString("web");
  const style = optionalString("style");
  const description = optionalString("description");
  return {
    id,
    name,
    version,
    ...(description ? { description } : {}),
    ...(server ? { server: safeRelativePath(server, "server") } : {}),
    ...(web ? { web: safeRelativePath(web, "web") } : {}),
    ...(style ? { style: safeRelativePath(style, "style") } : {}),
    ...(value.configSchema !== undefined
      ? { configSchema: JSON.parse(JSON.stringify(value.configSchema)) as JsonValue }
      : {}),
  };
}

async function readManifestIfPresent(root: string): Promise<XacpxPluginManifest | undefined> {
  try {
    return parsePluginManifest(JSON.parse(await readFile(join(root, "xacpx-plugin.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function parseNpmSpec(spec: string): { packageName: string; version?: string } {
  const trimmed = spec.trim();
  if (!trimmed || trimmed.includes('"') || (process.platform === "win32" && trimmed.includes("%"))) {
    throw new RpcError("invalid-plugin-spec", "invalid npm plugin spec");
  }
  const versionAt = trimmed.lastIndexOf("@");
  if (versionAt > 0) {
    const packageName = trimmed.slice(0, versionAt);
    const version = trimmed.slice(versionAt + 1);
    if (!packageName || !version) throw new RpcError("invalid-plugin-spec", "invalid npm plugin spec");
    return { packageName, version };
  }
  return { packageName: trimmed };
}

export function pluginIdFromPackageName(packageName: string): string {
  const channel = packageName.match(/(?:^|\/)xacpx-channel-([a-z0-9-]+)$/)?.[1];
  if (channel && PLUGIN_ID_RE.test(channel)) return channel;
  const id = packageName
    .replace(/^@/, "")
    .replace(/[^a-z0-9-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (!PLUGIN_ID_RE.test(id)) throw new RpcError("invalid-plugin-spec", `cannot derive a plugin id from ${packageName}`);
  return id;
}

export async function preparePluginRecord(input: {
  source: PluginInstallSource;
  pluginHome: string;
  enable?: boolean;
  installPackage?: typeof installPluginPackage;
  now?: () => Date;
}): Promise<InstalledPluginRecord> {
  await ensurePluginHome(input.pluginHome);
  const now = (input.now ?? (() => new Date()))().toISOString();
  if (input.source.kind === "local") {
    const sourcePath = await realpath(resolve(expandHome(input.source.path)));
    const manifest = await readManifestIfPresent(sourcePath);
    if (!manifest) throw new RpcError("invalid-plugin-manifest", `xacpx-plugin.json not found in ${sourcePath}`);
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      kind: "local",
      sourcePath,
      manifest,
      enabled: input.enable !== false,
      webRevision: 1,
      installedAt: now,
    };
  }

  const { packageName, version } = parseNpmSpec(input.source.spec);
  const install = input.installPackage ?? installPluginPackage;
  await install({ packageName, ...(version ? { version } : {}), pluginHome: input.pluginHome });
  // npm may prune the synthetic node_modules/xacpx and node_modules/weacpx
  // plugin-api shims as extraneous during install.
  await ensurePluginHome(input.pluginHome);
  const sourcePath = await realpath(join(input.pluginHome, "node_modules", packageName));
  const packageJson = JSON.parse(await readFile(join(sourcePath, "package.json"), "utf8")) as {
    name?: unknown;
    version?: unknown;
    description?: unknown;
  };
  const manifest = await readManifestIfPresent(sourcePath) ?? {
    id: pluginIdFromPackageName(packageName),
    name: typeof packageJson.name === "string" ? packageJson.name : packageName,
    version: typeof packageJson.version === "string" ? packageJson.version : "0.0.0",
    ...(typeof packageJson.description === "string" ? { description: packageJson.description } : {}),
  };
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description ? { description: manifest.description } : {}),
    kind: "local",
    packageName,
    sourcePath,
    manifest,
    enabled: input.enable !== false,
    webRevision: 1,
    installedAt: now,
  };
}

export async function installRegistryEntry(input: {
  source: PluginInstallSource;
  pluginHome: string;
  enable?: boolean;
  installPackage?: typeof installPluginPackage;
  now?: () => Date;
}): Promise<InstalledPluginRecord> {
  const record = await preparePluginRecord(input);
  await updatePluginRegistry(input.pluginHome, (registry) => {
    registry.plugins[record.id] = record;
  });
  return record;
}

async function importModule(entry: string, cacheBust: number): Promise<unknown> {
  const url = pathToFileURL(entry);
  url.searchParams.set("xacpxPluginRevision", String(cacheBust));
  return await import(url.href);
}

async function resolvePackageEntry(packageName: string, pluginHome: string): Promise<string> {
  const requireFromHome = createRequire(join(pluginHome, "package.json"));
  try {
    return requireFromHome.resolve(packageName);
  } catch (error) {
    try {
      return createRequire(import.meta.url).resolve(packageName);
    } catch {
      throw error;
    }
  }
}

function channelComponent(channels: readonly unknown[]): Component {
  return (ctx: Context) => {
    for (const channel of channels) {
      if (!isRecord(channel) || typeof channel.type !== "string" || typeof channel.factory !== "function") {
        throw new RpcError("invalid-plugin", "plugin channel definitions require type and factory");
      }
      registerChannelPlugin(channel as unknown as Parameters<typeof registerChannelPlugin>[0]);
    }
    ctx.effect(() => () => {
      for (const channel of channels) {
        if (isRecord(channel) && typeof channel.type === "string") unregisterChannelPlugin(channel.type);
      }
    }, "plugin-market-channels");
  };
}

export async function loadPluginComponent(
  record: InstalledPluginRecord,
  pluginHome: string,
  cacheBust = record.webRevision,
): Promise<Component> {
  let moduleValue: unknown;
  if (record.manifest.server) {
    moduleValue = await importModule(resolve(record.sourcePath, record.manifest.server), cacheBust);
  } else if (record.packageName) {
    moduleValue = await importModule(await resolvePackageEntry(record.packageName, pluginHome), cacheBust);
  } else {
    throw new RpcError("invalid-plugin", `plugin ${record.id} has no server module`);
  }
  const candidate = isRecord(moduleValue) && moduleValue.default !== undefined
    ? moduleValue.default
    : isRecord(moduleValue) && moduleValue.plugin !== undefined
      ? moduleValue.plugin
      : moduleValue;
  if (isComponent(candidate)) return candidate;
  if (isRecord(candidate) && Array.isArray(candidate.channels)) return channelComponent(candidate.channels);
  if (isRecord(moduleValue) && Array.isArray(moduleValue.channels)) return channelComponent(moduleValue.channels);
  throw new RpcError("invalid-plugin", `plugin ${record.id} does not export a Cordis component or channel plugin`);
}

function assetUrl(pluginId: string, path: string | undefined, revision: number): string | undefined {
  if (!path) return undefined;
  return `/api/plugins/${encodeURIComponent(pluginId)}/web/${path.split("/").map(encodeURIComponent).join("/")}?v=${revision}`;
}

function toInfo(record: InstalledPluginRecord): InstalledPluginInfo {
  const hasServer = Boolean(record.manifest.server || record.packageName);
  const hasWebUi = Boolean(record.manifest.web);
  return {
    id: record.id,
    name: record.name,
    ...(record.description ? { description: record.description } : {}),
    kind: record.kind,
    installed: true,
    enabled: record.enabled,
    version: record.version,
    hasServer,
    hasWebUi,
    ...(hasWebUi ? { webAssetUrl: assetUrl(record.id, record.manifest.web, record.webRevision) } : {}),
    ...(record.manifest.style ? { styleAssetUrl: assetUrl(record.id, record.manifest.style, record.webRevision) } : {}),
    webRevision: record.webRevision,
    sourcePath: record.sourcePath,
    ...(record.manifest.configSchema !== undefined ? { configSchema: record.manifest.configSchema } : {}),
    ...(record.loadError ? { loadError: record.loadError } : {}),
  };
}

/**
 * Read `version` from a channel package's own package.json when the package is
 * on disk but has no registry.json record. Best effort: a missing or unreadable
 * manifest omits the version instead of failing the whole catalog.
 */
async function readChannelPackageVersion(pluginHome: string, packageName: string): Promise<string | undefined> {
  const parts = packageName.split("/");
  const dir = parts.length === 2
    ? join(pluginHome, "node_modules", parts[0]!, parts[1]!)
    : join(pluginHome, "node_modules", packageName);
  try {
    const parsed = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

function categoryOf(record: InstalledPluginRecord): PluginMarketItem["category"] {
  if (record.manifest.web) return "workbench";
  if (record.packageName && listKnownPlugins().some((plugin) => plugin.packageName === record.packageName)) return "channel";
  return record.manifest.server || record.packageName ? "tool" : "workbench";
}

function contentTypeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".html":
    case ".htm": return "text/html; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".ico": return "image/x-icon";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".map": return "application/json; charset=utf-8";
    default: return "application/octet-stream";
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function validateAssetRelPath(relPath: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    throw new RpcError("invalid-plugin-asset", "invalid plugin asset path");
  }
  if (!decoded || decoded.includes("\u0000") || isAbsolute(decoded) || decoded.includes("\\")) {
    throw new RpcError("invalid-plugin-asset", "invalid plugin asset path");
  }
  const parts = decoded.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) {
    throw new RpcError("invalid-plugin-asset", "invalid plugin asset path");
  }
  return decoded;
}

function requiredInstallField(value: string | undefined, field: "spec" | "path"): string {
  if (!value) throw new RpcError("invalid-plugin-spec", `plugin.market.install requires ${field}`);
  return value;
}

export const pluginMarket: KernelPlugin<PluginMarketPluginOptions> = async (ctx, options = {}) => {
  const pluginHome = options.pluginHome ?? resolvePluginHome();
  const localInstanceId = options.localInstanceId ?? "local";
  const publish = options.publish ?? (() => {});
  const components = new Map<string, Component>();
  let active = true;

  const persist = async (update: (registry: PluginRegistry) => void | Promise<void>): Promise<void> => {
    await updatePluginRegistry(pluginHome, update);
  };

  const assertNotBuiltin = (pluginId: string): void => {
    if (OFFICIAL_PLUGIN_IDS.has(pluginId) || LEGACY_OFFICIAL_PLUGIN_IDS.has(pluginId)) {
      throw new RpcError("builtin-plugin-protected", `plugin ${pluginId} is a reserved official plugin id and cannot be installed or uninstalled through the market`);
    }
  };

  ctx.plugins.onChange(async (manifest, config) => {
    if (!active) return;
    if (OFFICIAL_PLUGIN_IDS.has(manifest.id)) {
      if (options.persistBuiltinPlugins !== false) {
        await persistBuiltinPluginEnabled(join(pluginHome, BUILTIN_PLUGIN_STATE_FILE), manifest.id, manifest.enabled);
      }
      return;
    }
    await persist((registry) => {
      const entry = registry.plugins[manifest.id];
      if (!entry) return;
      entry.enabled = manifest.enabled;
      if (config !== undefined) entry.config = config;
    });
  });

  const mount = async (record: InstalledPluginRecord, component: Component): Promise<void> => {
    assertNotBuiltin(record.id);
    const definition = {
      id: record.id,
      name: record.name,
      version: record.version,
      component,
      ...(record.config !== undefined ? { config: record.config } : {}),
    };
    if (ctx.plugins.has(record.id)) await ctx.plugins.replaceDefinition(record.id, definition);
    else ctx.plugins.register(definition);
    await ctx.plugins.set(record.id, record.enabled, record.config);
    components.set(record.id, component);
  };

  const restore = async (record: InstalledPluginRecord): Promise<void> => {
    assertNotBuiltin(record.id);
    const component = await loadPluginComponent(record, pluginHome, record.webRevision);
    await mount(record, component);
  };

  const catalog = async (): Promise<{ plugins: PluginMarketItem[] }> => {
    const registry = await readPluginRegistry(pluginHome);
    const installed = Object.values(registry.plugins);
    // A channel package can be installed without a registry.json record: a CLI
    // install only drops the package under pluginHome/node_modules, and built-in
    // channels (web/relay) live in the daemon with no directory at all. Both are
    // the evidence plugin.channel_status.list reports, so the two settings
    // surfaces agree on what is installed. Nothing is imported, started, or probed.
    const installedChannelTypes = new Set<string>([
      ...(await resolveInstalledChannelTypes({ pluginHome })),
      ...(options.registeredChannelTypes?.() ?? []),
    ]);
    const items: PluginMarketItem[] = [];
    for (const known of listKnownPlugins()) {
      const id = pluginIdFromPackageName(known.packageName);
      const record = installed.find((entry) => entry.id === id || entry.packageName === known.packageName);
      // A registry.json record is authoritative. Without one, a package present
      // on disk or registered by the host is installed — presence is not
      // enablement, so `enabled` stays false rather than claiming the host runs
      // it. A channel that failed to load is still installed (its failure is the
      // channel-status snapshot's `load_failed` fact, not a missing package).
      const presentOnHost = !record && known.channels.some((type) => installedChannelTypes.has(type));
      const version = record?.version
        ?? (presentOnHost ? await readChannelPackageVersion(pluginHome, known.packageName) : undefined);
      items.push({
        id,
        name: known.packageName,
        description: known.description,
        spec: `${known.packageName}@latest`,
        kind: "official",
        category: "channel",
        installed: Boolean(record) || presentOnHost,
        enabled: record?.enabled ?? false,
        version,
        hasServer: true,
        hasWebUi: record?.manifest.web !== undefined,
        ...(record ? toInfo(record) : {}),
      });
    }
    for (const record of installed) {
      if (items.some((item) => item.id === record.id)) continue;
      items.push({ ...toInfo(record), category: categoryOf(record) });
    }
    return { plugins: items.sort((a, b) => a.name.localeCompare(b.name)) };
  };

  const install = async (source: PluginInstallSource, enable = true): Promise<{ plugin: InstalledPluginInfo }> => {
    const registryBefore = await readPluginRegistry(pluginHome);
    if (source.kind === "local") {
      const manifest = await readManifestIfPresent(resolve(expandHome(source.path)));
      if (manifest) assertNotBuiltin(manifest.id);
    } else {
      const { packageName } = parseNpmSpec(source.spec);
      assertNotBuiltin(pluginIdFromPackageName(packageName));
    }
    const record = await preparePluginRecord({
      source,
      pluginHome,
      enable,
      ...(options.installPackage ? { installPackage: options.installPackage } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
    const previous = registryBefore.plugins[record.id];
    try {
      assertNotBuiltin(record.id);
    } catch (error) {
      if (!previous && record.packageName) {
        await (options.removePackage ?? removePluginPackage)({
          packageName: record.packageName,
          pluginHome,
          ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        }).catch(() => {});
      }
      throw error;
    }
    await persist((registry) => { registry.plugins[record.id] = record; });
    try {
      const component = await loadPluginComponent(record, pluginHome, record.webRevision);
      await mount(record, component);
      await persist((registry) => {
        const current = registry.plugins[record.id];
        if (current) delete current.loadError;
      });
      publish({ type: "plugin.changed", pluginId: record.id, enabled: record.enabled, revision: record.webRevision });
      return { plugin: toInfo({ ...record, ...(await readPluginRegistry(pluginHome)).plugins[record.id] }) };
    } catch (error) {
      if (ctx.plugins.has(record.id)) {
        await ctx.plugins.set(record.id, false).catch(() => {});
        await ctx.plugins.unregister(record.id).catch(() => {});
      }
      components.delete(record.id);
      await persist((registry) => {
        if (previous) registry.plugins[record.id] = previous;
        else delete registry.plugins[record.id];
      });
      if (previous) await restore(previous).catch(() => {});
      if (!previous && record.packageName) {
        await (options.removePackage ?? removePluginPackage)({
          packageName: record.packageName,
          pluginHome,
          ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        }).catch(() => {});
      }
      throw new RpcError("plugin-load-failed", formatError(error));
    }
  };

  const reload = async (pluginId: string): Promise<{ plugin: InstalledPluginInfo }> => {
    assertNotBuiltin(pluginId);
    const registry = await readPluginRegistry(pluginHome);
    const current = registry.plugins[pluginId];
    if (!current) throw new RpcError("unknown-plugin", `plugin not installed: ${pluginId}`);
    const previous = structuredClone(current);
    const freshManifest = await readManifestIfPresent(current.sourcePath);
    if (freshManifest) {
      if (freshManifest.id !== pluginId) {
        throw new RpcError("invalid-plugin-manifest", `manifest id changed to ${freshManifest.id}`);
      }
      current.manifest = freshManifest;
      current.name = freshManifest.name;
      current.version = freshManifest.version;
    }
    let component: Component;
    try {
      component = await loadPluginComponent(current, pluginHome, current.webRevision + 1);
    } catch (error) {
      previous.loadError = formatError(error);
      await persist((next) => { next.plugins[pluginId] = previous; });
      publish({ type: "plugin.changed", pluginId, enabled: previous.enabled, revision: previous.webRevision });
      throw new RpcError("plugin-load-failed", previous.loadError);
    }
    const next = { ...current, webRevision: current.webRevision + 1 };
    delete next.loadError;
    await persist((nextRegistry) => { nextRegistry.plugins[pluginId] = next; });
    try {
      if (ctx.plugins.has(pluginId)) await ctx.plugins.set(pluginId, false);
      await mount(next, component);
    } catch (error) {
      previous.loadError = formatError(error);
      await persist((nextRegistry) => { nextRegistry.plugins[pluginId] = previous; });
      if (ctx.plugins.has(pluginId)) {
        await ctx.plugins.set(pluginId, false).catch(() => {});
        await ctx.plugins.unregister(pluginId).catch(() => {});
      }
      await restore(previous).catch(() => {});
      throw new RpcError("plugin-load-failed", previous.loadError);
    }
    publish({ type: "plugin.changed", pluginId, enabled: next.enabled, revision: next.webRevision });
    return { plugin: toInfo(next) };
  };

  const uninstall = async (pluginId: string, purgeFiles = false): Promise<{ pluginId: string; uninstalled: true }> => {
    const registry = await readPluginRegistry(pluginHome);
    assertNotBuiltin(pluginId);
    const current = registry.plugins[pluginId];
    if (ctx.plugins.has(pluginId)) {
      await ctx.plugins.set(pluginId, false).catch(() => {});
      await ctx.plugins.unregister(pluginId);
    }
    components.delete(pluginId);
    let cleanupError: unknown;
    try {
      if (current?.packageName) {
        await (options.removePackage ?? removePluginPackage)({
          packageName: current.packageName,
          pluginHome,
          ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        });
      } else if (current && purgeFiles) {
        const root = await realpath(current.sourcePath);
        if (root !== await realpath(pluginHome)) await rm(root, { recursive: true, force: true });
      }
    } catch (error) {
      cleanupError = error;
    }
    if (cleanupError) throw new RpcError("plugin-cleanup-failed", formatError(cleanupError));
    await persist((next) => { delete next.plugins[pluginId]; });
    publish({ type: "plugin.changed", pluginId, enabled: false, revision: (current?.webRevision ?? 0) + 1 });
    return { pluginId, uninstalled: true };
  };

  const resolveAsset = async (pluginId: string, relPath: string): Promise<PluginWebAsset> => {
    const registry = await readPluginRegistry(pluginHome);
    const record = registry.plugins[pluginId];
    if (!record) throw new RpcError("unknown-plugin", `plugin not installed: ${pluginId}`);
    const safePath = validateAssetRelPath(relPath);
    if (!ASSET_EXTENSIONS.has(extname(safePath).toLowerCase())) {
      throw new RpcError("invalid-plugin-asset", "unsupported plugin asset extension");
    }
    const root = await realpath(record.sourcePath);
    let candidate: string;
    try {
      candidate = await realpath(resolve(root, safePath));
    } catch {
      throw new RpcError("plugin-asset-not-found", "plugin asset does not exist");
    }
    if (!isWithin(root, candidate)) throw new RpcError("invalid-plugin-asset", "plugin asset escapes its root");
    const webRoot = join(root, "web");
    const webEntry = record.manifest.web !== undefined
      ? await realpath(resolve(root, record.manifest.web))
      : undefined;
    const webEntryDir = webEntry ? dirname(webEntry) : undefined;
    const allowed = isWithin(webRoot, candidate)
      || candidate === webEntry
      || (webEntryDir !== undefined && webEntryDir !== root && isWithin(webEntryDir, candidate))
      || (record.manifest.style !== undefined && candidate === await realpath(resolve(root, record.manifest.style)));
    if (!allowed) throw new RpcError("invalid-plugin-asset", "plugin asset is not public");
    const info = await stat(candidate).catch(() => undefined);
    if (!info?.isFile()) throw new RpcError("plugin-asset-not-found", "plugin asset does not exist");
    if (info.size > MAX_ASSET_BYTES) throw new RpcError("plugin-asset-too-large", "plugin asset is too large");
    const body = await readFile(candidate);
    if (body.byteLength > MAX_ASSET_BYTES) throw new RpcError("plugin-asset-too-large", "plugin asset is too large");
    return { body: new Uint8Array(body), contentType: contentTypeFor(candidate) };
  };

  const api: PluginMarketApi = { catalog, install, reload, uninstall, resolveAsset };
  Object.defineProperty(ctx, "pluginMarket", { value: api, configurable: true });
  options.onApi?.(api);

  const startupRegistry = await readPluginRegistry(pluginHome);
  for (const record of Object.values(startupRegistry.plugins).sort((a, b) => a.id.localeCompare(b.id))) {
    try {
      assertNotBuiltin(record.id);
      const component = await loadPluginComponent(record, pluginHome, record.webRevision);
      await mount(record, component);
    } catch (error) {
      if (OFFICIAL_PLUGIN_IDS.has(record.id)) {
        ctx.logger.warn(`[plugin-market] refusing to restore reserved official plugin id "${record.id}"; keeping its data for migration`);
      }
      record.loadError = formatError(error);
      await persist((registry) => { registry.plugins[record.id] = record; });
    }
  }

  ctx.rpc.register(catalogRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await catalog();
  });
  ctx.rpc.register(installRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    const source: PluginInstallSource = input.source
      ?? (input.kind === "npm"
        ? { kind: "npm", spec: requiredInstallField(input.spec, "spec") }
        : { kind: "local", path: requiredInstallField(input.path, "path") });
    return await install(source, input.enable);
  });
  ctx.rpc.register(reloadRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await reload(input.pluginId);
  });
  ctx.rpc.register(uninstallRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId);
    return await uninstall(input.pluginId, input.purgeFiles);
  });

  ctx.effect(() => () => {
    active = false;
    components.clear();
  }, "plugin-market");
};
pluginMarket.inject = ["rpc", "plugins"];
