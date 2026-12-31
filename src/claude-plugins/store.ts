import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";

import { coreHomeDir } from "../runtime/core-home.js";
import { auditPluginDirectory } from "./audit.js";
import {
  PLUGIN_NAME_PATTERN,
  parseMarketplaceManifest,
  parseMarketplaceSource,
  readMarketplaceManifest,
  readPluginManifest,
  resolveMarketplacePluginDir,
} from "./manifest.js";
import {
  assertSafeRelativePath,
  assertWithinRoot,
  buildSafeGitCloneArgs,
  hashDirectory,
  runSafeExecFile,
} from "./safety.js";
import {
  ClaudePluginError,
  type AddMarketplaceInput,
  type CatalogComponents,
  type CatalogEntry,
  type CatalogQuery,
  type EffectiveClaudePluginsResult,
  type InspectPluginResult,
  type InstallFromMarketplaceOptions,
  type InstalledClaudePlugin,
  type InstalledPluginsRegistry,
  type InstallPluginOptions,
  type MarketplaceMetadata,
  type MarketplaceOwner,
  type MarketplacePluginEntry,
  type MarketplaceRecord,
  type MarketplaceRegistry,
  type MarketplaceSource,
  type ParsedMarketplaceManifest,
  type PluginBindings,
  type PluginCapabilityAudit,
  type PluginKey,
  type PluginSourceSpec,
  type SetBindingInput,
  type UninstallPluginOptions,
  type UpdatePluginOptions,
} from "./types.js";
import { resolveEffectiveClaudePlugins } from "./resolver.js";
import type { ResolveEffectiveClaudePluginsQuery } from "./resolver.js";

export interface ClaudePluginCommandOptions {
  cwd: string;
}

export type ClaudePluginCommandResult = { stdout?: string; stderr?: string } | void;

export type ClaudePluginRunCommand = (
  command: string,
  args: string[],
  options: ClaudePluginCommandOptions,
) => Promise<ClaudePluginCommandResult>;

export interface ClaudePluginStoreOptions {
  /** User home directory; the store lives under `<xacpxHome>/claude-plugins`. */
  homeDir?: string;
  /** Explicit xacpx state directory override (takes precedence over homeDir). */
  xacpxHome?: string;
  runCommand?: ClaudePluginRunCommand;
  now?: () => Date;
}

export interface MarketplacePreset {
  id: string;
  name: string;
  source: MarketplaceSource;
  official: true;
}

/** Optional preset definition; adding it never touches the network by itself. */
export const OFFICIAL_MARKETPLACE: MarketplacePreset = {
  id: "claude-plugins-official",
  name: "claude-plugins-official",
  source: { source: "github", repo: "anthropics/claude-plugins-official", ref: "main" },
  official: true,
};

export const OFFICIAL_CLAUDE_MARKETPLACE = OFFICIAL_MARKETPLACE;
export const PRESET_MARKETPLACES: readonly MarketplacePreset[] = [OFFICIAL_MARKETPLACE];
export const DEFAULT_MARKETPLACE_PRESETS = PRESET_MARKETPLACES;

const EMPTY_MARKETPLACES = (): MarketplaceRegistry => ({ schemaVersion: 1, marketplaces: {} });
const EMPTY_INSTALLED = (): InstalledPluginsRegistry => ({ schemaVersion: 1, plugins: {} });
const LOCK_RETRIES = { retries: 20, factor: 1, minTimeout: 50, maxTimeout: 500 } as const;
const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };
const COMPONENT_ALIASES: Record<string, keyof CatalogComponents> = {
  skill: "skills",
  skills: "skills",
  command: "commands",
  commands: "commands",
  agent: "agents",
  agents: "agents",
  hook: "hooks",
  hooks: "hooks",
  mod: "mod",
  mods: "mod",
  mcp: "mcpServers",
  mcps: "mcpServers",
  mcpserver: "mcpServers",
  mcpservers: "mcpServers",
  lsp: "lspServers",
  lsps: "lspServers",
  lspserver: "lspServers",
  lspservers: "lspServers",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeStorageSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._@-]/g, "_");
  return cleaned || "plugin";
}

function pluginKey(name: string, marketplaceId: string): PluginKey {
  return `${name}@${marketplaceId}`;
}

function splitKey(key: string): { name: string; marketplaceId: string } {
  const at = key.lastIndexOf("@");
  if (at <= 0 || at === key.length - 1) return { name: key, marketplaceId: "local" };
  return { name: key.slice(0, at), marketplaceId: key.slice(at + 1) };
}

function validatePluginNameForInstall(name: string): string {
  if (!PLUGIN_NAME_PATTERN.test(name) || name.includes("..")) {
    throw new ClaudePluginError("invalid-plugin-manifest", `invalid plugin name: ${name}`);
  }
  return name;
}

function validateMarketplaceId(id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\u0000") || id.includes("..")) {
    throw new ClaudePluginError("invalid-marketplace-source", `invalid marketplace id: ${id}`);
  }
  return id;
}

function cloneBindings(bindings: PluginBindings): PluginBindings {
  return {
    instanceEnabled: bindings.instanceEnabled,
    workspaces: { ...bindings.workspaces },
    bots: { ...bindings.bots },
    ...(bindings.engines ? { engines: { ...bindings.engines } } : {}),
  };
}

function defaultBindings(instanceEnabled: boolean): PluginBindings {
  return { instanceEnabled, workspaces: {}, bots: {} };
}

function timestamp(now: () => Date): string {
  return now().toISOString();
}

function isHighRisk(riskLevel: string): boolean {
  return riskLevel === "high";
}

function auditFingerprintItems(audit: PluginCapabilityAudit): {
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

function hasNewHighRiskItems(oldAudit: PluginCapabilityAudit, newAudit: PluginCapabilityAudit): boolean {
  const before = auditFingerprintItems(oldAudit);
  const after = auditFingerprintItems(newAudit);
  for (const item of after.hooks) if (!before.hooks.has(item)) return true;
  for (const item of after.mcp) if (!before.mcp.has(item)) return true;
  if (newAudit.mod.present && !oldAudit.mod.present) return true;
  for (const item of after.modModules) if (!before.modModules.has(item)) return true;
  for (const item of after.renderSites) if (!before.renderSites.has(item)) return true;
  for (const item of after.specialElements) if (!before.specialElements.has(item)) return true;
  if (newAudit.mod.hasUiRender && !oldAudit.mod.hasUiRender) return true;
  if (newAudit.mod.hasPane && !oldAudit.mod.hasPane) return true;
  return false;
}

function riskEscalated(oldRisk: string, newRisk: string): boolean {
  return (RISK_RANK[newRisk] ?? 0) > (RISK_RANK[oldRisk] ?? 0);
}

function componentsFromAudit(audit: PluginCapabilityAudit): CatalogComponents {
  return {
    skills: audit.skills.map((skill) => skill.name),
    commands: audit.commands.map((command) => command.name),
    agents: audit.agents.map((agent) => agent.name),
    hooks: audit.hooks.length > 0,
    mod: audit.mod.present,
    mcpServers: audit.mcpServers.map((server) => server.name),
    lspServers: audit.lspServers.map((server) => server.name),
  };
}

function hasComponent(components: CatalogComponents | undefined, component: string): boolean {
  if (!components) return false;
  const key = component.toLowerCase().replace(/[^a-z]/g, "");
  const canonical = COMPONENT_ALIASES[key];
  if (!canonical) return false;
  if (canonical === "hooks" || canonical === "mod") return components[canonical];
  return components[canonical].length > 0;
}

function containsPath(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

export class ClaudePluginStore {
  readonly rootDir: string;
  readonly layoutVersion = "1";
  private readonly homeDir: string;
  private readonly runCommand: ClaudePluginRunCommand;
  private readonly now: () => Date;

  constructor(options: ClaudePluginStoreOptions = {}) {
    this.homeDir = options.homeDir ?? homedir();
    this.rootDir = options.xacpxHome !== undefined
      ? join(resolve(options.xacpxHome), "claude-plugins")
      : join(coreHomeDir(this.homeDir), "claude-plugins");
    this.runCommand = options.runCommand ?? ((command, args, opts) => runSafeExecFile(command, args, { cwd: opts.cwd }));
    this.now = options.now ?? (() => new Date());
  }

  get marketplacesRegistryPath(): string { return join(this.rootDir, "marketplaces.json"); }
  get installedRegistryPath(): string { return join(this.rootDir, "installed.json"); }
  get marketplacesDir(): string { return join(this.rootDir, "marketplaces"); }
  get cacheDir(): string { return join(this.rootDir, "cache"); }
  get dataDir(): string { return join(this.rootDir, "data"); }
  get storeDir(): string { return join(this.rootDir, "store"); }

  async ensureLayout(): Promise<void> {
    await Promise.all([
      mkdir(this.rootDir, { recursive: true, mode: 0o700 }),
      mkdir(this.marketplacesDir, { recursive: true, mode: 0o700 }),
      mkdir(this.cacheDir, { recursive: true, mode: 0o700 }),
      mkdir(this.dataDir, { recursive: true, mode: 0o700 }),
      mkdir(this.storeDir, { recursive: true, mode: 0o700 }),
    ]);
  }

  private async withFileLock<T>(file: string, initial: string, fn: () => Promise<T>): Promise<T> {
    await this.ensureLayout();
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    try {
      await writeFile(file, initial, { flag: "wx", mode: 0o600 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") throw error;
    }
    const release = await lockfile.lock(file, { realpath: false, retries: LOCK_RETRIES });
    try {
      return await fn();
    } finally {
      await release();
    }
  }

  private async writeRegistry<T>(path: string, value: T): Promise<void> {
    await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }

  private async readJsonRegistryFile<T>(path: string, empty: T, validate: (raw: unknown) => T): Promise<T> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") return empty;
      throw new ClaudePluginError("invalid-registry", `cannot read registry ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!text.trim()) return empty;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ClaudePluginError("invalid-registry", `registry ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    return validate(parsed);
  }

  private async readMarketplacesRegistry(): Promise<MarketplaceRegistry> {
    return await this.readJsonRegistryFile(this.marketplacesRegistryPath, EMPTY_MARKETPLACES(), (raw) => {
      if (!isRecord(raw) || raw.schemaVersion !== 1 || !isRecord(raw.marketplaces)) {
        throw new ClaudePluginError("invalid-registry", "marketplaces.json must contain schemaVersion 1 and a marketplaces object");
      }
      return { schemaVersion: 1, marketplaces: raw.marketplaces as Record<string, MarketplaceRecord> };
    });
  }

  private async readInstalledRegistry(): Promise<InstalledPluginsRegistry> {
    return await this.readJsonRegistryFile(this.installedRegistryPath, EMPTY_INSTALLED(), (raw) => {
      if (!isRecord(raw) || raw.schemaVersion !== 1 || !isRecord(raw.plugins)) {
        throw new ClaudePluginError("invalid-registry", "installed.json must contain schemaVersion 1 and a plugins object");
      }
      return { schemaVersion: 1, plugins: raw.plugins as Record<PluginKey, InstalledClaudePlugin> };
    });
  }

  async listMarketplaces(): Promise<MarketplaceRecord[]> {
    const registry = await this.readMarketplacesRegistry();
    return Object.values(registry.marketplaces).sort((a, b) => a.id.localeCompare(b.id));
  }

  async getMarketplace(id: string): Promise<MarketplaceRecord | undefined> {
    const registry = await this.readMarketplacesRegistry();
    return registry.marketplaces[id];
  }

  async listInstalled(): Promise<InstalledClaudePlugin[]> {
    const registry = await this.readInstalledRegistry();
    return Object.values(registry.plugins).sort((a, b) => a.key.localeCompare(b.key));
  }

  async getInstalledPlugin(key: PluginKey): Promise<InstalledClaudePlugin | undefined> {
    const registry = await this.readInstalledRegistry();
    return registry.plugins[key];
  }

  async getInstalledRegistry(): Promise<InstalledPluginsRegistry> {
    return await this.readInstalledRegistry();
  }

  async resolveEffective(query: ResolveEffectiveClaudePluginsQuery = {}): Promise<EffectiveClaudePluginsResult> {
    return resolveEffectiveClaudePlugins(await this.readInstalledRegistry(), query);
  }

  private resolveLocalInputPath(path: string): string {
    const trimmed = path.trim();
    if (trimmed === "~") return this.homeDir;
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return join(this.homeDir, trimmed.slice(2));
    }
    return resolve(trimmed);
  }

  private marketplaceSourceLocalPath(source: MarketplaceSource): string | undefined {
    if (source.source === "local") return this.resolveLocalInputPath(source.path);
    return undefined;
  }

  private deriveMarketplaceId(input: AddMarketplaceInput, source: MarketplaceSource, manifestName?: string): string {
    if (input.id) return validateMarketplaceId(input.id);
    if (manifestName) return validateMarketplaceId(manifestName);
    if (input.name) return validateMarketplaceId(input.name);
    if (source.source === "local") {
      const base = basename(this.resolveLocalInputPath(source.path));
      return validateMarketplaceId(base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "") || "marketplace");
    }
    if (source.source === "github") {
      return validateMarketplaceId(source.repo.split("/")[1]!.toLowerCase());
    }
    try {
      const url = new URL(source.url);
      const segment = url.pathname.split("/").filter(Boolean).pop() ?? "marketplace";
      return validateMarketplaceId(segment.replace(/\.git$/, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-") || "marketplace");
    } catch {
      throw new ClaudePluginError("invalid-marketplace-source", "cannot derive a marketplace id from the source");
    }
  }

  private parseOptionalManifest(raw: unknown): ParsedMarketplaceManifest | undefined {
    if (raw === undefined) return undefined;
    return parseMarketplaceManifest(raw);
  }

  async addMarketplace(input: AddMarketplaceInput | MarketplaceSource | string): Promise<MarketplaceRecord> {
    let normalizedInput: AddMarketplaceInput;
    if (typeof input === "string") {
      normalizedInput = { source: input };
    } else if (
      isRecord(input)
      && typeof input.source === "string"
      && ["github", "git", "local"].includes(input.source)
      && ("repo" in input || "url" in input || "path" in input)
    ) {
      const {
        name, id, manifest, sync, official, preset, ...sourceFields
      } = input as Record<string, unknown>;
      normalizedInput = {
        ...(name !== undefined ? { name: String(name) } : {}),
        ...(id !== undefined ? { id: String(id) } : {}),
        ...(manifest !== undefined ? { manifest: manifest as AddMarketplaceInput["manifest"] } : {}),
        ...(sync !== undefined ? { sync: Boolean(sync) } : {}),
        ...(official !== undefined ? { official: Boolean(official) } : {}),
        ...(preset === "official" ? { preset: "official" as const } : {}),
        source: sourceFields as MarketplaceSource,
      };
    } else {
      normalizedInput = input as AddMarketplaceInput;
    }
    input = normalizedInput;
    const preset = input.preset === "official" ? OFFICIAL_MARKETPLACE : undefined;
    if (!input.source && !preset) {
      throw new ClaudePluginError("invalid-marketplace-source", "marketplace source is required");
    }
    const source = input.source !== undefined
      ? parseMarketplaceSource(input.source)
      : parseMarketplaceSource(preset!.source);
    let manifest = this.parseOptionalManifest(input.manifest);
    let rootPath: string | undefined;
    let lastSyncedAt: string | undefined;
    if (source.source === "local") {
      rootPath = this.resolveLocalInputPath(source.path);
      if (!manifest) manifest = await readMarketplaceManifest(rootPath);
      lastSyncedAt = timestamp(this.now);
    }
    const id = preset?.id ?? this.deriveMarketplaceId(input, source, manifest?.name);
    const name = manifest?.name ?? input.name ?? preset?.name ?? id;
    const record: MarketplaceRecord = {
      id,
      name,
      source,
      plugins: manifest?.plugins ?? [],
      ...(manifest?.owner !== undefined ? { owner: manifest.owner } : {}),
      ...(manifest?.metadata !== undefined ? { metadata: manifest.metadata } : {}),
      ...(rootPath !== undefined ? { rootPath } : {}),
      ...(input.official === true || preset ? { official: true } : {}),
      ...(lastSyncedAt !== undefined ? { addedAt: lastSyncedAt, lastSyncedAt } : { addedAt: timestamp(this.now) }),
    };
    await this.withFileLock(this.marketplacesRegistryPath, `${JSON.stringify(EMPTY_MARKETPLACES(), null, 2)}\n`, async () => {
      const registry = await this.readMarketplacesRegistry();
      if (registry.marketplaces[id]) {
        throw new ClaudePluginError("marketplace-conflict", `marketplace already exists: ${id}`);
      }
      registry.marketplaces[id] = record;
      await this.writeRegistry(this.marketplacesRegistryPath, registry);
    });
    if (input.sync === true && source.source !== "local") {
      return await this.syncMarketplace(id);
    }
    return record;
  }

  private async cloneMarketplaceSource(record: MarketplaceRecord, destination: string): Promise<string | undefined> {
    const source = record.source;
    let url: string;
    let ref: string | undefined;
    let sha: string | undefined;
    if (source.source === "github") {
      url = `https://github.com/${source.repo}.git`;
      ref = source.ref;
      sha = source.sha;
    } else if (source.source === "git") {
      url = source.url;
      ref = source.ref;
      sha = source.sha;
    } else {
      throw new ClaudePluginError("unsupported-source", "local marketplaces are read in place");
    }
    await rm(destination, { recursive: true, force: true });
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await this.runCommand("git", buildSafeGitCloneArgs({ url, destination, ref }), { cwd: this.rootDir });
    if (sha) {
      await this.runCommand("git", ["-C", destination, "checkout", "--detach", sha], { cwd: this.rootDir });
    }
    return sha;
  }

  async syncMarketplace(id: string): Promise<MarketplaceRecord> {
    return await this.withFileLock(this.marketplacesRegistryPath, `${JSON.stringify(EMPTY_MARKETPLACES(), null, 2)}\n`, async () => {
      const registry = await this.readMarketplacesRegistry();
      const record = registry.marketplaces[id];
      if (!record) throw new ClaudePluginError("marketplace-not-found", `marketplace not found: ${id}`);
      if (record.source.source === "local") {
        const rootPath = this.resolveLocalInputPath(record.source.path);
        const manifest = await readMarketplaceManifest(rootPath);
        const updated: MarketplaceRecord = {
          ...record,
          name: manifest.name,
          plugins: manifest.plugins,
          ...(manifest.owner !== undefined ? { owner: manifest.owner } : {}),
          ...(manifest.metadata !== undefined ? { metadata: manifest.metadata } : {}),
          rootPath,
          lastSyncedAt: timestamp(this.now),
        };
        registry.marketplaces[id] = updated;
        await this.writeRegistry(this.marketplacesRegistryPath, registry);
        return updated;
      }
      const destination = join(this.marketplacesDir, safeStorageSegment(id));
      let commit: string | undefined;
      try {
        commit = await this.cloneMarketplaceSource(record, destination);
        const manifest = await readMarketplaceManifest(destination);
        const updated: MarketplaceRecord = {
          ...record,
          name: manifest.name,
          plugins: manifest.plugins,
          ...(manifest.owner !== undefined ? { owner: manifest.owner } : {}),
          ...(manifest.metadata !== undefined ? { metadata: manifest.metadata } : {}),
          rootPath: destination,
          ...(commit !== undefined ? { commit } : {}),
          lastSyncedAt: timestamp(this.now),
        };
        registry.marketplaces[id] = updated;
        await this.writeRegistry(this.marketplacesRegistryPath, registry);
        return updated;
      } catch (error) {
        await rm(destination, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    });
  }

  async removeMarketplace(id: string): Promise<MarketplaceRecord> {
    return await this.withFileLock(this.marketplacesRegistryPath, `${JSON.stringify(EMPTY_MARKETPLACES(), null, 2)}\n`, async () => {
      const registry = await this.readMarketplacesRegistry();
      const record = registry.marketplaces[id];
      if (!record) throw new ClaudePluginError("marketplace-not-found", `marketplace not found: ${id}`);
      delete registry.marketplaces[id];
      await this.writeRegistry(this.marketplacesRegistryPath, registry);
      const clonePath = join(this.marketplacesDir, safeStorageSegment(id));
      if (record.source.source !== "local") {
        await rm(clonePath, { recursive: true, force: true });
      }
      return record;
    });
  }

  async inspectPluginDir(pluginDir: string): Promise<InspectPluginResult> {
    const dir = resolve(pluginDir);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(dir);
    } catch (error) {
      throw new ClaudePluginError("invalid-plugin-dir", `cannot inspect plugin directory ${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!info.isDirectory()) {
      throw new ClaudePluginError("invalid-plugin-dir", `plugin path is not a directory: ${dir}`);
    }
    const hash = await hashDirectory(dir);
    const manifest = await readPluginManifest(dir);
    const audit = await auditPluginDirectory(dir, { manifest });
    return {
      dir,
      manifest,
      audit,
      contentSha256: hash.sha256,
      riskLevel: audit.riskLevel,
    };
  }

  private async copyIntoCache(key: PluginKey, contentSha256: string, sourceDir: string): Promise<string> {
    const keyDir = join(this.cacheDir, safeStorageSegment(key));
    const destination = join(keyDir, contentSha256);
    await mkdir(keyDir, { recursive: true, mode: 0o700 });
    try {
      await readFile(join(destination, ".claude-plugin", "plugin.json"));
      return destination;
    } catch {
      // not yet copied (or a plugin without plugin.json)
    }
    await rm(destination, { recursive: true, force: true });
    await cp(sourceDir, destination, { recursive: true, force: true, dereference: false });
    return destination;
  }

  private async ensurePluginDataDirs(key: PluginKey): Promise<void> {
    const segment = safeStorageSegment(key);
    await Promise.all([
      mkdir(join(this.dataDir, segment), { recursive: true, mode: 0o700 }),
      mkdir(join(this.storeDir, segment), { recursive: true, mode: 0o700 }),
    ]);
  }

  private async resolveRemotePluginSource(
    spec: PluginSourceSpec,
    key: PluginKey,
    marketplaceRecord?: MarketplaceRecord,
  ): Promise<{ dir: string; resolvedCommit?: string }> {
    const keyDir = join(this.cacheDir, safeStorageSegment(key));
    if (spec.source === "github" || spec.source === "url" || spec.source === "git" || spec.source === "git-subdir") {
      const url = spec.source === "github" ? `https://github.com/${spec.repo}.git` : spec.url;
      const destination = join(keyDir, ".source");
      await rm(destination, { recursive: true, force: true });
      await mkdir(keyDir, { recursive: true, mode: 0o700 });
      const ref = "ref" in spec ? spec.ref : undefined;
      const sha = spec.sha;
      await this.runCommand("git", buildSafeGitCloneArgs({ url, destination, ref }), { cwd: this.rootDir });
      if (sha) {
        await this.runCommand("git", ["-C", destination, "checkout", "--detach", sha], { cwd: this.rootDir });
      }
      let dir = destination;
      if (spec.source === "git-subdir") {
        dir = join(destination, assertSafeRelativePath(spec.path));
        await assertWithinRoot(destination, dir);
      } else if (spec.source === "github" && spec.path) {
        dir = join(destination, assertSafeRelativePath(spec.path));
        await assertWithinRoot(destination, dir);
      }
      return { dir, ...(sha ? { resolvedCommit: sha } : {}) };
    }
    if (spec.source === "npm") {
      const prefix = join(keyDir, "npm");
      await rm(prefix, { recursive: true, force: true });
      await mkdir(prefix, { recursive: true, mode: 0o700 });
      const packageSpec = spec.version ? `${spec.package}@${spec.version}` : spec.package;
      const args = ["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund"];
      if (spec.registry) args.push("--registry", spec.registry);
      args.push(packageSpec);
      await this.runCommand("npm", args, { cwd: this.rootDir });
      const dir = join(prefix, "node_modules", ...spec.package.split("/"));
      return { dir };
    }
    if (spec.source === "local") {
      const base = marketplaceRecord?.rootPath ?? (marketplaceRecord?.source.source === "local" ? this.resolveLocalInputPath(marketplaceRecord.source.path) : undefined);
      const dir = resolve(dirname(marketplaceRecord?.rootPath ?? process.cwd()), spec.path);
      const candidate = spec.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(spec.path)
        ? resolve(spec.path)
        : base !== undefined ? join(base, assertSafeRelativePath(spec.path)) : dir;
      return { dir: candidate };
    }
    throw new ClaudePluginError("unsupported-source", `unsupported plugin source: ${(spec as { source?: string }).source ?? "unknown"}`);
  }

  private async resolveMarketplaceEntry(
    record: MarketplaceRecord,
    entry: MarketplacePluginEntry,
    key: PluginKey,
  ): Promise<{ dir: string; resolvedCommit?: string }> {
    if (entry.source.source === "relative-path") {
      const root = record.rootPath
        ?? (record.source.source === "local" ? this.resolveLocalInputPath(record.source.path) : undefined);
      if (!root) throw new ClaudePluginError("marketplace-not-synced", `marketplace has not been synced: ${record.id}`);
      const dir = resolveMarketplacePluginDir(root, entry, record.metadata);
      await assertWithinRoot(root, dir);
      return { dir, ...(record.commit ? { resolvedCommit: record.commit } : {}) };
    }
    if (entry.source.source === "local") {
      const root = record.rootPath
        ?? (record.source.source === "local" ? this.resolveLocalInputPath(record.source.path) : undefined);
      const dir = entry.source.path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry.source.path)
        ? resolve(entry.source.path)
        : root !== undefined ? resolveMarketplacePluginDir(root, entry, record.metadata) : resolve(entry.source.path);
      if (root && !entry.source.path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(entry.source.path)) {
        await assertWithinRoot(root, dir);
      }
      return { dir };
    }
    return await this.resolveRemotePluginSource(entry.source, key, record);
  }

  private async prepareInstallRecord(input: {
    sourceDir: string;
    name: string;
    marketplaceId: string;
    key: PluginKey;
    sourceKind: InstalledClaudePlugin["sourceKind"];
    versionFallback?: string;
    resolvedCommit?: string;
    options: InstallPluginOptions;
    existing?: InstalledClaudePlugin;
  }): Promise<{ record: InstalledClaudePlugin; inspected: InspectPluginResult; installPath: string; oldInstallPath?: string }> {
    const inspected = await this.inspectPluginDir(input.sourceDir);
    const manifestName = validatePluginNameForInstall(inspected.manifest.manifest.name);
    if (manifestName !== input.name) {
      throw new ClaudePluginError("plugin-name-mismatch", `plugin manifest name ${manifestName} does not match ${input.name}`);
    }
    const enable = input.options.instanceEnabled === true || input.options.enable === true;
    const acknowledge = input.options.acknowledgeRisk === true;
    const existing = input.existing;
    const highRisk = isHighRisk(inspected.audit.riskLevel);
    if (enable && highRisk && !acknowledge && !existing?.riskAcknowledgedAt) {
      throw new ClaudePluginError("risk-acknowledgement-required", `high-risk plugin requires acknowledgeRisk: true before enabling: ${input.key}`);
    }
    const installPath = await this.copyIntoCache(input.key, inspected.contentSha256, input.sourceDir);
    await this.ensurePluginDataDirs(input.key);
    const nowIso = timestamp(this.now);
    const escalated = existing !== undefined
      && (riskEscalated(existing.audit.riskLevel, inspected.audit.riskLevel)
        || hasNewHighRiskItems(existing.audit, inspected.audit));
    let bindings = existing ? cloneBindings(existing.bindings) : defaultBindings(false);
    if (existing) {
      if (escalated) {
        bindings = {
          instanceEnabled: false,
          workspaces: Object.fromEntries(Object.keys(bindings.workspaces).map((id) => [id, false])),
          bots: Object.fromEntries(Object.keys(bindings.bots).map((id) => [id, false])),
          ...(bindings.engines ? { engines: Object.fromEntries(Object.keys(bindings.engines).map((id) => [id, false])) } : {}),
        };
      } else if (enable) {
        bindings = { ...bindings, instanceEnabled: true };
      }
    } else if (enable) {
      bindings = defaultBindings(true);
    }
    const riskAcknowledgedAt = escalated
      ? undefined
      : existing
        ? existing.riskAcknowledgedAt ?? (acknowledge ? nowIso : undefined)
        : acknowledge ? nowIso : undefined;
    const record: InstalledClaudePlugin = {
      key: input.key,
      name: input.name,
      marketplaceId: input.marketplaceId,
      version: inspected.manifest.manifest.version || input.versionFallback || "0.0.0",
      ...(input.resolvedCommit ? { resolvedCommit: input.resolvedCommit } : {}),
      sourceKind: input.sourceKind,
      installPath,
      contentSha256: inspected.contentSha256,
      audit: inspected.audit,
      ...(riskAcknowledgedAt ? { riskAcknowledgedAt } : {}),
      bindings,
    };
    return { record, inspected, installPath, ...(existing?.installPath ? { oldInstallPath: existing.installPath } : {}) };
  }

  async installFromLocalDir(
    input: string | (InstallPluginOptions & { dir?: string; path?: string; sourceDir?: string; fromDir?: string }),
    options: InstallPluginOptions = {},
  ): Promise<InstalledClaudePlugin> {
    const parsed = typeof input === "string"
      ? { dir: input, ...options }
      : { ...input, ...options };
    const sourceDirRaw = parsed.dir ?? parsed.path ?? parsed.sourceDir ?? parsed.fromDir;
    if (!sourceDirRaw) {
      throw new ClaudePluginError("invalid-plugin-dir", "installFromLocalDir requires a directory");
    }
    const sourceDir = resolve(sourceDirRaw);
    const manifest = await readPluginManifest(sourceDir);
    const name = validatePluginNameForInstall(parsed.name ?? manifest.manifest.name);
    const marketplaceId = parsed.marketplaceId ?? "local";
    validateMarketplaceId(marketplaceId);
    const key = pluginKey(name, marketplaceId);
    return await this.withFileLock(this.installedRegistryPath, `${JSON.stringify(EMPTY_INSTALLED(), null, 2)}\n`, async () => {
      const registry = await this.readInstalledRegistry();
      if (registry.plugins[key]) {
        throw new ClaudePluginError("plugin-already-installed", `plugin already installed: ${key}`);
      }
      const prepared = await this.prepareInstallRecord({
        sourceDir,
        name,
        marketplaceId,
        key,
        sourceKind: "local",
        options: parsed,
      });
      registry.plugins[key] = prepared.record;
      await this.writeRegistry(this.installedRegistryPath, registry);
      return prepared.record;
    });
  }

  async installFromMarketplace(
    marketplaceIdOrInput: string | InstallFromMarketplaceOptions,
    pluginNameOrOptions?: string | InstallFromMarketplaceOptions,
    maybeOptions: InstallFromMarketplaceOptions = {},
  ): Promise<InstalledClaudePlugin> {
    let marketplaceId: string;
    let pluginName: string;
    let options: InstallFromMarketplaceOptions;
    if (typeof marketplaceIdOrInput === "string") {
      marketplaceId = marketplaceIdOrInput;
      if (typeof pluginNameOrOptions === "string") {
        pluginName = pluginNameOrOptions;
        options = maybeOptions;
      } else {
        options = pluginNameOrOptions ?? {};
        pluginName = options.pluginName ?? options.name ?? "";
      }
    } else {
      options = Object.assign({}, marketplaceIdOrInput);
      marketplaceId = options.marketplaceId ?? options.marketplace ?? "";
      pluginName = options.pluginName ?? options.name ?? "";
    }
    if (!marketplaceId) throw new ClaudePluginError("marketplace-not-found", "marketplaceId is required");
    if (!pluginName) throw new ClaudePluginError("plugin-not-found", "pluginName is required");
    const registry = await this.readMarketplacesRegistry();
    const record = registry.marketplaces[marketplaceId];
    if (!record) throw new ClaudePluginError("marketplace-not-found", `marketplace not found: ${marketplaceId}`);
    const entry = record.plugins.find((plugin) => plugin.name === pluginName);
    if (!entry) throw new ClaudePluginError("plugin-not-found", `plugin not found in marketplace: ${pluginName}@${marketplaceId}`);
    const name = validatePluginNameForInstall(entry.name);
    const key = pluginKey(name, marketplaceId);
    const resolved = await this.resolveMarketplaceEntry(record, entry, key);
    return await this.withFileLock(this.installedRegistryPath, `${JSON.stringify(EMPTY_INSTALLED(), null, 2)}\n`, async () => {
      const installed = await this.readInstalledRegistry();
      if (installed.plugins[key]) {
        throw new ClaudePluginError("plugin-already-installed", `plugin already installed: ${key}`);
      }
      const prepared = await this.prepareInstallRecord({
        sourceDir: resolved.dir,
        name,
        marketplaceId,
        key,
        sourceKind: entry.source.source,
        ...(entry.version ? { versionFallback: entry.version } : {}),
        ...(resolved.resolvedCommit ? { resolvedCommit: resolved.resolvedCommit } : {}),
        options,
      });
      installed.plugins[key] = prepared.record;
      await this.writeRegistry(this.installedRegistryPath, installed);
      return prepared.record;
    });
  }

  async updatePlugin(key: PluginKey, optionsInput: UpdatePluginOptions | string = {}): Promise<InstalledClaudePlugin> {
    const options: UpdatePluginOptions = typeof optionsInput === "string" ? { dir: optionsInput } : optionsInput;
    const registryNow = await this.readInstalledRegistry();
    const existing = registryNow.plugins[key];
    if (!existing) throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
    const explicitDir = options.dir ?? options.path ?? options.fromDir ?? options.sourceDir;
    let sourceDir: string;
    let sourceKind = existing.sourceKind;
    let resolvedCommit = existing.resolvedCommit;
    let versionFallback: string | undefined;
    if (explicitDir) {
      sourceDir = resolve(explicitDir);
    } else {
      const marketplaces = await this.readMarketplacesRegistry();
      const record = marketplaces.marketplaces[existing.marketplaceId];
      if (!record) {
        throw new ClaudePluginError("update-source-required", `plugin ${key} has no update source; pass a directory or sync its marketplace`);
      }
      const entry = record.plugins.find((plugin) => plugin.name === existing.name);
      if (!entry) throw new ClaudePluginError("plugin-not-found", `plugin not found in marketplace: ${key}`);
      const resolved = await this.resolveMarketplaceEntry(record, entry, key);
      sourceDir = resolved.dir;
      sourceKind = entry.source.source;
      if (resolved.resolvedCommit !== undefined) resolvedCommit = resolved.resolvedCommit;
      versionFallback = entry.version;
    }
    return await this.withFileLock(this.installedRegistryPath, `${JSON.stringify(EMPTY_INSTALLED(), null, 2)}\n`, async () => {
      const registry = await this.readInstalledRegistry();
      const current = registry.plugins[key];
      if (!current) throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
      const prepared = await this.prepareInstallRecord({
        sourceDir,
        name: current.name,
        marketplaceId: current.marketplaceId,
        key,
        sourceKind,
        ...(versionFallback ? { versionFallback } : {}),
        ...(resolvedCommit ? { resolvedCommit } : {}),
        options,
        existing: current,
      });
      registry.plugins[key] = prepared.record;
      await this.writeRegistry(this.installedRegistryPath, registry);
      if (prepared.oldInstallPath && prepared.oldInstallPath !== prepared.installPath && containsPath(this.cacheDir, prepared.oldInstallPath)) {
        await rm(prepared.oldInstallPath, { recursive: true, force: true }).catch(() => {});
      }
      return prepared.record;
    });
  }

  async uninstallPlugin(
    key: PluginKey,
    optionsInput: UninstallPluginOptions | boolean = {},
  ): Promise<{ key: PluginKey; uninstalled: true; purgedData: boolean }> {
    const options: UninstallPluginOptions = typeof optionsInput === "boolean" ? { purgeData: optionsInput } : optionsInput;
    return await this.withFileLock(this.installedRegistryPath, `${JSON.stringify(EMPTY_INSTALLED(), null, 2)}\n`, async () => {
      const registry = await this.readInstalledRegistry();
      const existing = registry.plugins[key];
      if (!existing) throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
      delete registry.plugins[key];
      await this.writeRegistry(this.installedRegistryPath, registry);
      if (containsPath(this.cacheDir, existing.installPath)) {
        await rm(existing.installPath, { recursive: true, force: true }).catch(() => {});
      }
      const segment = safeStorageSegment(key);
      const purge = options.purgeData === true;
      if (purge) {
        await Promise.all([
          rm(join(this.dataDir, segment), { recursive: true, force: true }),
          rm(join(this.storeDir, segment), { recursive: true, force: true }),
        ]);
      }
      return { key, uninstalled: true, purgedData: purge };
    });
  }

  async setBinding(key: PluginKey, input: SetBindingInput): Promise<InstalledClaudePlugin> {
    return await this.withFileLock(this.installedRegistryPath, `${JSON.stringify(EMPTY_INSTALLED(), null, 2)}\n`, async () => {
      const registry = await this.readInstalledRegistry();
      const plugin = registry.plugins[key];
      if (!plugin) throw new ClaudePluginError("plugin-not-installed", `plugin not installed: ${key}`);
      if (input.scope !== "instance" && input.scope !== "workspace" && input.scope !== "bot") {
        throw new ClaudePluginError("invalid-binding-scope", `unsupported binding scope: ${String(input.scope)}`);
      }
      const enabled = input.enabled === true;
      if (enabled && isHighRisk(plugin.audit.riskLevel) && !plugin.riskAcknowledgedAt && input.acknowledgeRisk !== true) {
        throw new ClaudePluginError("risk-acknowledgement-required", `high-risk plugin requires acknowledgeRisk: true before enabling: ${key}`);
      }
      if (input.acknowledgeRisk === true) {
        plugin.riskAcknowledgedAt = timestamp(this.now);
      }
      if (input.scope === "instance") {
        plugin.bindings.instanceEnabled = enabled;
      } else {
        const target = input.workspaceId ?? input.botId ?? input.targetId ?? input.id;
        if (!target) {
          throw new ClaudePluginError("invalid-binding-scope", `${input.scope} binding requires a target id`);
        }
        if (input.scope === "workspace") {
          plugin.bindings.workspaces = { ...plugin.bindings.workspaces, [target]: enabled };
        } else {
          plugin.bindings.bots = { ...plugin.bindings.bots, [target]: enabled };
        }
      }
      registry.plugins[key] = plugin;
      await this.writeRegistry(this.installedRegistryPath, registry);
      return plugin;
    });
  }

  private async inspectEntryForCatalog(record: MarketplaceRecord, entry: MarketplacePluginEntry, key: PluginKey): Promise<InspectPluginResult | undefined> {
    if (entry.source.source !== "relative-path" && entry.source.source !== "local") return undefined;
    try {
      const root = record.rootPath
        ?? (record.source.source === "local" ? this.resolveLocalInputPath(record.source.path) : undefined);
      if (!root) return undefined;
      const dir = resolveMarketplacePluginDir(root, entry, record.metadata);
      const localPath = entry.source.source === "local" ? entry.source.path : undefined;
      if (!(localPath && (localPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(localPath)))) {
        await assertWithinRoot(root, dir);
      }
      return await this.inspectPluginDir(dir);
    } catch {
      return undefined;
    }
  }

  async catalog(query: CatalogQuery = {}): Promise<CatalogEntry[]> {
    const marketplaces = await this.readMarketplacesRegistry();
    const installed = await this.readInstalledRegistry();
    const entries: CatalogEntry[] = [];
    const search = query.search?.trim().toLowerCase();
    const marketplaceFilter = query.marketplaceId ?? query.marketplace;
    const installedFilter = typeof query.installed === "boolean" ? query.installed : undefined;
    const rawComponents = query.components ?? query.component;
    const componentsFilter = (Array.isArray(rawComponents) ? rawComponents : rawComponents ? [rawComponents] : [])
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    const marketplaceKeys = new Set<string>();
    for (const record of Object.values(marketplaces.marketplaces)) {
      for (const entry of record.plugins) marketplaceKeys.add(pluginKey(entry.name, record.id));
    }
    for (const record of Object.values(marketplaces.marketplaces).sort((a, b) => a.id.localeCompare(b.id))) {
      if (marketplaceFilter && record.id !== marketplaceFilter) continue;
      for (const entry of record.plugins) {
        const key = pluginKey(entry.name, record.id);
        const installedPlugin = installed.plugins[key];
        const installedFlag = installedPlugin !== undefined;
        if (installedFilter !== undefined && installedFlag !== installedFilter) continue;
        const inspect = installedPlugin ? undefined : await this.inspectEntryForCatalog(record, entry, key);
        const components = installedPlugin
          ? componentsFromAudit(installedPlugin.audit)
          : inspect ? componentsFromAudit(inspect.audit) : undefined;
        if (componentsFilter.length > 0 && componentsFilter.some((component) => !hasComponent(components, component))) {
          continue;
        }
        const item: CatalogEntry = {
          key,
          name: entry.name,
          marketplaceId: record.id,
          ...(entry.description !== undefined ? { description: entry.description } : {}),
          ...(entry.version !== undefined ? { version: entry.version } : {}),
          source: entry.source,
          tags: entry.tags ?? [],
          installed: installedFlag,
          ...(installedPlugin ? { enabled: installedPlugin.bindings.instanceEnabled } : {}),
          ...(installedPlugin ? { riskLevel: installedPlugin.audit.riskLevel } : inspect ? { riskLevel: inspect.audit.riskLevel } : {}),
          ...(components ? { components } : {}),
        };
        if (search) {
          const haystack = [
            item.key,
            item.name,
            item.description ?? "",
            item.marketplaceId,
            record.name,
            item.tags.join(" "),
          ].join(" ").toLowerCase();
          if (!haystack.includes(search)) continue;
        }
        entries.push(item);
      }
    }
    for (const installedPlugin of Object.values(installed.plugins).sort((a, b) => a.key.localeCompare(b.key))) {
      if (marketplaceKeys.has(installedPlugin.key)) continue;
      if (marketplaceFilter && installedPlugin.marketplaceId !== marketplaceFilter) continue;
      if (installedFilter !== undefined && installedFilter !== true) continue;
      const components = componentsFromAudit(installedPlugin.audit);
      if (componentsFilter.length > 0 && componentsFilter.some((component) => !hasComponent(components, component))) {
        continue;
      }
      const item: CatalogEntry = {
        key: installedPlugin.key,
        name: installedPlugin.name,
        marketplaceId: installedPlugin.marketplaceId,
        version: installedPlugin.version,
        source: { source: "local", path: installedPlugin.installPath },
        tags: [],
        installed: true,
        enabled: installedPlugin.bindings.instanceEnabled,
        riskLevel: installedPlugin.audit.riskLevel,
        components,
      };
      if (search) {
        const haystack = [item.key, item.name, item.marketplaceId, installedPlugin.version].join(" ").toLowerCase();
        if (!haystack.includes(search)) continue;
      }
      entries.push(item);
    }
    return entries.sort((a, b) => a.key.localeCompare(b.key));
  }
}

export type { AddMarketplaceInput };
