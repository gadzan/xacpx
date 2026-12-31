import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { assertSafeRelativePath } from "./safety.js";
import {
  ClaudePluginError,
  type MarketplaceMetadata,
  type MarketplaceOwner,
  type MarketplacePluginEntry,
  type MarketplaceSource,
  type ParsedMarketplaceManifest,
  type ParsedPluginManifest,
  type PluginManifest,
  type PluginSourceSpec,
} from "./types.js";

export const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
export const MARKETPLACE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string, code: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ClaudePluginError(code, `${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown, field: string, code: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ClaudePluginError(code, `${field} must be a string`);
  }
  return value;
}

function validatePluginName(value: unknown, field: string, code: string): string {
  const name = requireString(value, field, code).trim();
  if (!PLUGIN_NAME_PATTERN.test(name) || name.includes("..")) {
    throw new ClaudePluginError(code, `${field} must be a lowercase plugin name: ${name}`);
  }
  return name;
}

function validateMarketplaceName(value: unknown, field: string): string {
  const name = requireString(value, field, "invalid-marketplace-manifest").trim();
  if (!MARKETPLACE_NAME_PATTERN.test(name)) {
    throw new ClaudePluginError("invalid-marketplace-manifest", `${field} must be a lowercase marketplace name: ${name}`);
  }
  return name;
}

function parseOwner(raw: unknown, field: string, code: string): MarketplaceOwner {
  if (typeof raw === "string") {
    return { name: requireString(raw, field, code).trim() };
  }
  if (!isRecord(raw)) {
    throw new ClaudePluginError(code, `${field} must be an object or string`);
  }
  const name = requireString(raw.name, `${field}.name`, code).trim();
  const email = optionalString(raw.email, `${field}.email`, code);
  const url = optionalString(raw.url, `${field}.url`, code);
  return {
    name,
    ...(email !== undefined ? { email } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

function validateRef(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.includes("\u0000")) {
    throw new ClaudePluginError("invalid-plugin-source", `${field} must be a non-empty string without NUL bytes`);
  }
  return value.trim();
}

function validateGitUrl(value: unknown, field: string): string {
  const url = requireString(value, field, "invalid-plugin-source").trim();
  if (url.includes("\u0000") || /\s/.test(url)) {
    throw new ClaudePluginError("invalid-plugin-source", `${field} must be a safe git URL`);
  }
  if (/^git@[A-Za-z0-9._-]+:[A-Za-z0-9._/-]+$/.test(url)) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ClaudePluginError("invalid-plugin-source", `${field} must be a git URL`);
  }
  if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) {
    throw new ClaudePluginError("invalid-plugin-source", `${field} uses an unsupported git protocol: ${parsed.protocol}`);
  }
  return url;
}

function parsePathList(raw: unknown, field: string, code: string): string | string[] | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") return assertSafeRelativePath(raw);
  if (Array.isArray(raw)) {
    if (raw.some((entry) => typeof entry !== "string")) {
      throw new ClaudePluginError(code, `${field} entries must be strings`);
    }
    return raw.map((entry) => assertSafeRelativePath(entry as string));
  }
  throw new ClaudePluginError(code, `${field} must be a relative path or array of relative paths`);
}

function parseRecordOrPath(raw: unknown, field: string, code: string): string | Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") return assertSafeRelativePath(raw);
  if (isRecord(raw)) return raw;
  throw new ClaudePluginError(code, `${field} must be a relative path or object`);
}

/** Parse a marketplace plugin source (relative path or source object). */
export function parsePluginSourceSpec(raw: unknown): PluginSourceSpec {
  const code = "invalid-plugin-source";
  if (typeof raw === "string") {
    const value = raw.trim();
    if (/^https?:\/\//.test(value)) {
      return { source: "url", url: validateGitUrl(value, "source") };
    }
    return { source: "relative-path", path: assertSafeRelativePath(value) };
  }
  if (!isRecord(raw)) {
    throw new ClaudePluginError(code, "plugin source must be a relative path or source object");
  }
  const kind = requireString(raw.source, "source.source", code);
  if (kind === "relative-path") {
    return { source: "relative-path", path: assertSafeRelativePath(requireString(raw.path, "source.path", code)) };
  }
  if (kind === "github") {
    const repo = requireString(raw.repo, "source.repo", code).trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new ClaudePluginError(code, `source.repo must be owner/repo: ${repo}`);
    }
    const ref = validateRef(raw.ref, "source.ref");
    const sha = validateRef(raw.sha, "source.sha");
    const path = raw.path !== undefined ? assertSafeRelativePath(requireString(raw.path, "source.path", code)) : undefined;
    return {
      source: "github",
      repo,
      ...(ref !== undefined ? { ref } : {}),
      ...(sha !== undefined ? { sha } : {}),
      ...(path !== undefined ? { path } : {}),
    };
  }
  if (kind === "url" || kind === "git") {
    const url = validateGitUrl(raw.url, "source.url");
    const ref = validateRef(raw.ref, "source.ref");
    const sha = validateRef(raw.sha, "source.sha");
    return {
      source: kind,
      url,
      ...(ref !== undefined ? { ref } : {}),
      ...(sha !== undefined ? { sha } : {}),
    };
  }
  if (kind === "git-subdir") {
    const url = validateGitUrl(raw.url, "source.url");
    const path = assertSafeRelativePath(requireString(raw.path, "source.path", code));
    const ref = validateRef(raw.ref, "source.ref");
    const sha = validateRef(raw.sha, "source.sha");
    return {
      source: "git-subdir",
      url,
      path,
      ...(ref !== undefined ? { ref } : {}),
      ...(sha !== undefined ? { sha } : {}),
    };
  }
  if (kind === "npm") {
    const pkg = requireString(raw.package, "source.package", code).trim();
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(pkg)) {
      throw new ClaudePluginError(code, `source.package is not a valid npm package name: ${pkg}`);
    }
    const version = optionalString(raw.version, "source.version", code);
    const registry = raw.registry !== undefined ? validateGitUrl(raw.registry, "source.registry") : undefined;
    if (registry) {
      const parsed = new URL(registry);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new ClaudePluginError(code, "source.registry must be an http(s) URL");
      }
    }
    return {
      source: "npm",
      package: pkg,
      ...(version !== undefined ? { version } : {}),
      ...(registry !== undefined ? { registry } : {}),
    };
  }
  if (kind === "local") {
    const localPath = requireString(raw.path, "source.path", code).trim();
    if (localPath.includes("\u0000")) throw new ClaudePluginError(code, "source.path must not contain NUL bytes");
    return { source: "local", path: localPath };
  }
  throw new ClaudePluginError(code, `unsupported plugin source: ${kind}`);
}

/** Parse a marketplace location (github / git / local). */
export function parseMarketplaceSource(raw: unknown): MarketplaceSource {
  const code = "invalid-marketplace-source";
  if (typeof raw === "string") {
    const value = raw.trim();
    if (/^https?:\/\//.test(value)) {
      return { source: "git", url: validateGitUrl(value, "source") };
    }
    if (!value || value.includes("\u0000")) {
      throw new ClaudePluginError(code, "marketplace source must not be empty or contain NUL bytes");
    }
    return { source: "local", path: value };
  }
  if (!isRecord(raw)) {
    throw new ClaudePluginError(code, "marketplace source must be an object or path");
  }
  const kind = requireString(raw.source, "source.source", code);
  if (kind === "github") {
    const repo = requireString(raw.repo, "source.repo", code).trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new ClaudePluginError(code, `source.repo must be owner/repo: ${repo}`);
    }
    const ref = validateRef(raw.ref, "source.ref");
    const sha = validateRef(raw.sha, "source.sha");
    return {
      source: "github",
      repo,
      ...(ref !== undefined ? { ref } : {}),
      ...(sha !== undefined ? { sha } : {}),
    };
  }
  if (kind === "git") {
    const url = validateGitUrl(raw.url, "source.url");
    const ref = validateRef(raw.ref, "source.ref");
    const sha = validateRef(raw.sha, "source.sha");
    return {
      source: "git",
      url,
      ...(ref !== undefined ? { ref } : {}),
      ...(sha !== undefined ? { sha } : {}),
    };
  }
  if (kind === "local") {
    const localPath = requireString(raw.path, "source.path", code).trim();
    if (localPath.includes("\u0000")) throw new ClaudePluginError(code, "source.path must not contain NUL bytes");
    return { source: "local", path: localPath };
  }
  throw new ClaudePluginError(code, `unsupported marketplace source: ${kind}`);
}

function parsePluginManifestObject(raw: unknown, fallbackName?: string): PluginManifest {
  const code = "invalid-plugin-manifest";
  if (!isRecord(raw)) {
    throw new ClaudePluginError(code, "plugin.json must be a JSON object");
  }
  const rawName = raw.name ?? fallbackName;
  if (rawName === undefined) {
    throw new ClaudePluginError(code, "plugin.json requires a name");
  }
  const name = validatePluginName(rawName, "name", code);
  const version = raw.version === undefined
    ? "0.0.0"
    : requireString(raw.version, "version", code).trim();
  const description = optionalString(raw.description, "description", code);
  const homepage = optionalString(raw.homepage, "homepage", code);
  const repository = optionalString(raw.repository, "repository", code);
  const license = optionalString(raw.license, "license", code);
  const author = raw.author !== undefined ? parseOwner(raw.author, "author", code) : undefined;
  let keywords: string[] | undefined;
  if (raw.keywords !== undefined) {
    if (!Array.isArray(raw.keywords) || raw.keywords.some((entry) => typeof entry !== "string")) {
      throw new ClaudePluginError(code, "keywords must be an array of strings");
    }
    keywords = raw.keywords.map((entry) => entry as string);
  }
  const skills = parsePathList(raw.skills, "skills", code);
  const commands = parsePathList(raw.commands, "commands", code);
  const agents = parsePathList(raw.agents, "agents", code);
  const outputStyles = parsePathList(raw.outputStyles, "outputStyles", code);
  const hooks = parseRecordOrPath(raw.hooks, "hooks", code);
  const mcpServers = parseRecordOrPath(raw.mcpServers, "mcpServers", code);
  const lspServers = parseRecordOrPath(raw.lspServers, "lspServers", code);
  let mod: PluginManifest["mod"];
  if (typeof raw.mod === "string") mod = assertSafeRelativePath(raw.mod);
  else if (Array.isArray(raw.mod)) mod = raw.mod.map((entry) => assertSafeRelativePath(requireString(entry, "mod", code)));
  else if (typeof raw.mod === "boolean" || isRecord(raw.mod)) mod = raw.mod as boolean | Record<string, unknown>;
  else if (raw.mod !== undefined) throw new ClaudePluginError(code, "mod must be a relative path, array, boolean or object");
  return {
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(homepage !== undefined ? { homepage } : {}),
    ...(repository !== undefined ? { repository } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(keywords !== undefined ? { keywords } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(commands !== undefined ? { commands } : {}),
    ...(agents !== undefined ? { agents } : {}),
    ...(hooks !== undefined ? { hooks } : {}),
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(lspServers !== undefined ? { lspServers } : {}),
    ...(mod !== undefined ? { mod } : {}),
    ...(outputStyles !== undefined ? { outputStyles } : {}),
  };
}

/** Parse a parsed `.claude-plugin/plugin.json` object. */
export function parsePluginManifest(raw: unknown, options: { fallbackName?: string } = {}): PluginManifest {
  return parsePluginManifestObject(raw, options.fallbackName);
}

export function derivePluginNameFromDir(pluginDir: string): string {
  const base = resolve(pluginDir).split(/[\\/]/).filter(Boolean).pop() ?? "";
  const normalized = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[^a-z0-9]+$/, "");
  return normalized && PLUGIN_NAME_PATTERN.test(normalized) && !normalized.includes("..") ? normalized : "plugin";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function hasStandardPluginLayout(pluginDir: string): Promise<boolean> {
  for (const entry of ["skills", "commands", "agents", "hooks", "mod", ".mcp.json", ".lsp.json"]) {
    if (await pathExists(join(pluginDir, entry))) return true;
  }
  return false;
}

/** Read `.claude-plugin/plugin.json`, falling back to standard-dir conventions. */
export async function readPluginManifest(pluginDir: string): Promise<ParsedPluginManifest> {
  const root = resolve(pluginDir);
  const manifestPath = join(root, ".claude-plugin", "plugin.json");
  let rawText: string | undefined;
  try {
    rawText = await readFile(manifestPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      throw new ClaudePluginError("invalid-plugin-manifest", `cannot read plugin.json: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (rawText !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      throw new ClaudePluginError("invalid-plugin-manifest", `plugin.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const manifest = parsePluginManifestObject(parsed);
    return { manifest, defaulted: false, hasPluginJson: true, root };
  }
  if (!(await hasStandardPluginLayout(root))) {
    throw new ClaudePluginError("invalid-plugin-manifest", `plugin directory has neither .claude-plugin/plugin.json nor standard plugin directories: ${root}`);
  }
  const manifest = parsePluginManifestObject({
    name: derivePluginNameFromDir(root),
    version: "0.0.0",
  });
  return { manifest, defaulted: true, hasPluginJson: false, root };
}

function parseMarketplaceMetadata(raw: unknown): MarketplaceMetadata | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new ClaudePluginError("invalid-marketplace-manifest", "metadata must be an object");
  const description = optionalString(raw.description, "metadata.description", "invalid-marketplace-manifest");
  const version = optionalString(raw.version, "metadata.version", "invalid-marketplace-manifest");
  const pluginRoot = raw.pluginRoot !== undefined
    ? assertSafeRelativePath(requireString(raw.pluginRoot, "metadata.pluginRoot", "invalid-marketplace-manifest"))
    : undefined;
  return {
    ...(description !== undefined ? { description } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(pluginRoot !== undefined ? { pluginRoot } : {}),
  };
}

/** Parse `.claude-plugin/marketplace.json`. */
export function parseMarketplaceManifest(raw: unknown): ParsedMarketplaceManifest {
  const code = "invalid-marketplace-manifest";
  if (!isRecord(raw)) throw new ClaudePluginError(code, "marketplace.json must be a JSON object");
  const name = validateMarketplaceName(raw.name, "name");
  const owner = raw.owner !== undefined ? parseOwner(raw.owner, "owner", code) : undefined;
  const metadata = parseMarketplaceMetadata(raw.metadata);
  if (!Array.isArray(raw.plugins)) {
    throw new ClaudePluginError(code, "plugins must be an array");
  }
  const plugins: MarketplacePluginEntry[] = [];
  const seen = new Set<string>();
  for (const entryRaw of raw.plugins) {
    if (!isRecord(entryRaw)) throw new ClaudePluginError(code, "each plugin entry must be an object");
    const pluginName = validatePluginName(entryRaw.name, "plugins[].name", code);
    if (seen.has(pluginName)) {
      throw new ClaudePluginError(code, `duplicate plugin name in marketplace: ${pluginName}`);
    }
    seen.add(pluginName);
    const source = parsePluginSourceSpec(entryRaw.source);
    const description = optionalString(entryRaw.description, "plugins[].description", code);
    const version = optionalString(entryRaw.version, "plugins[].version", code);
    const author = entryRaw.author !== undefined ? parseOwner(entryRaw.author, "plugins[].author", code) : undefined;
    const homepage = optionalString(entryRaw.homepage, "plugins[].homepage", code);
    let tags: string[] | undefined;
    if (entryRaw.tags !== undefined) {
      if (!Array.isArray(entryRaw.tags) || entryRaw.tags.some((tag) => typeof tag !== "string")) {
        throw new ClaudePluginError(code, "plugins[].tags must be an array of strings");
      }
      tags = entryRaw.tags.map((tag) => tag as string);
    }
    plugins.push({
      name: pluginName,
      source,
      ...(description !== undefined ? { description } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(author !== undefined ? { author } : {}),
      ...(homepage !== undefined ? { homepage } : {}),
      ...(tags !== undefined ? { tags } : {}),
    });
  }
  return {
    name,
    ...(owner !== undefined ? { owner } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    plugins,
  };
}

/** Read `.claude-plugin/marketplace.json` from a marketplace root directory. */
export async function readMarketplaceManifest(rootDir: string): Promise<ParsedMarketplaceManifest> {
  const root = resolve(rootDir);
  const candidates = [join(root, ".claude-plugin", "marketplace.json"), join(root, "marketplace.json")];
  let rawText: string | undefined;
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      rawText = await readFile(candidate, "utf8");
      break;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT") {
        throw new ClaudePluginError("invalid-marketplace-manifest", `cannot read marketplace.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  if (rawText === undefined) {
    const detail = lastError instanceof Error ? lastError.message : "not found";
    throw new ClaudePluginError("invalid-marketplace-manifest", `marketplace.json not found in ${root}: ${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new ClaudePluginError("invalid-marketplace-manifest", `marketplace.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseMarketplaceManifest(parsed);
}

/** Resolve a relative plugin path against a marketplace root with containment check. */
export function resolveMarketplacePluginDir(
  marketplaceRoot: string,
  entry: MarketplacePluginEntry,
  metadata?: MarketplaceMetadata,
): string {
  const base = metadata?.pluginRoot
    ? join(marketplaceRoot, assertSafeRelativePath(metadata.pluginRoot))
    : marketplaceRoot;
  if (entry.source.source === "relative-path") {
    return join(base, assertSafeRelativePath(entry.source.path));
  }
  if (entry.source.source === "local") {
    const localPath = entry.source.path;
    if (localPath.includes("\u0000")) throw new ClaudePluginError("invalid-plugin-source", "local source path is invalid");
    return isAbsolute(localPath) ? resolve(localPath) : join(base, assertSafeRelativePath(localPath));
  }
  throw new ClaudePluginError("unsupported-source", `source ${entry.source.source} is not a local directory source`);
}
