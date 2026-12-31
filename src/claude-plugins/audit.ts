import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { assertSafeRelativePath, assertWithinRoot } from "./safety.js";
import { readPluginManifest } from "./manifest.js";
import {
  ClaudePluginError,
  type LspServerAudit,
  type McpServerAudit,
  type ModCapabilityAudit,
  type ParsedPluginManifest,
  type PluginCapabilityAudit,
  type PluginDocumentAudit,
  type PluginHookAudit,
  type PluginSkillAudit,
  type RiskLevel,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  return value;
}

function parseYamlScalar(raw: string): unknown {
  const value = raw.trim();
  if (!value) return "";
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return unquoteYamlScalar(value);
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((entry) => parseYamlScalar(entry));
  }
  return value;
}

/** Parse a small YAML frontmatter block without adding a runtime dependency. */
export function parseMarkdownFrontmatter(markdown: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const text = markdown.startsWith("\uFEFF") ? markdown.slice(1) : markdown;
  if (!text.startsWith("---")) return { frontmatter: {}, body: text };
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { frontmatter: {}, body: text };
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === "---") {
      end = index;
      break;
    }
  }
  if (end < 0) return { frontmatter: {}, body: text };
  const frontmatter: Record<string, unknown> = {};
  let currentKey: string | undefined;
  let blockLines: string[] = [];
  let blockStyle: "|" | ">" | undefined;
  const flushBlock = () => {
    if (currentKey && blockStyle) {
      frontmatter[currentKey] = blockStyle === ">" ? blockLines.join(" ").trim() : blockLines.join("\n").trimEnd();
    }
    blockLines = [];
    blockStyle = undefined;
  };
  for (let index = 1; index < end; index += 1) {
    const line = lines[index] ?? "";
    if (blockStyle) {
      if (/^\s+/.test(line) || !line.trim()) {
        blockLines.push(line.trim());
        continue;
      }
      flushBlock();
    }
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const rawValue = match[2] ?? "";
    if (rawValue === "|" || rawValue === "|-" || rawValue === ">") {
      currentKey = key;
      blockStyle = rawValue.startsWith(">") ? ">" : "|";
      blockLines = [];
      continue;
    }
    frontmatter[key] = parseYamlScalar(rawValue);
    currentKey = key;
  }
  flushBlock();
  return { frontmatter, body: lines.slice(end + 1).join("\n") };
}

async function readTextIfExists(root: string, relativePath: string): Promise<{ text?: string; exists: boolean }> {
  const full = join(root, relativePath);
  try {
    await lstat(full);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { exists: false };
    throw error;
  }
  await assertWithinRoot(root, full);
  const text = await readFile(full, "utf8");
  return { exists: true, text };
}

async function listRelativeFiles(
  root: string,
  baseRelative: string,
  extensions: string[],
  recursive: boolean,
): Promise<string[]> {
  const base = join(root, baseRelative);
  let info;
  try {
    await assertWithinRoot(root, base);
    info = await lstat(base);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  if (info.isFile()) {
    return extensions.some((ext) => baseRelative.endsWith(ext)) ? [baseRelative] : [];
  }
  if (!info.isDirectory()) return [];
  const found: string[] = [];
  const walk = async (relativeDir: string): Promise<void> => {
    const absoluteDir = join(root, relativeDir);
    const entries = (await readdir(absoluteDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childRelative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const childAbsolute = join(root, childRelative);
      if (entry.isSymbolicLink()) {
        await assertWithinRoot(root, childAbsolute);
        const target = await lstat(childAbsolute);
        if (target.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) found.push(childRelative);
        continue;
      }
      if (entry.isDirectory()) {
        if (recursive) await walk(childRelative);
        continue;
      }
      if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) found.push(childRelative);
    }
  };
  await walk(baseRelative);
  return found.sort();
}

function manifestBases(value: string | string[] | undefined, fallback: string): string[] {
  if (value === undefined) return [fallback];
  return Array.isArray(value) ? value : [value];
}

async function collectSkills(root: string, manifest: ParsedPluginManifest): Promise<PluginSkillAudit[]> {
  const skills: PluginSkillAudit[] = [];
  const seen = new Set<string>();
  for (const baseRaw of manifestBases(manifest.manifest.skills, "skills")) {
    const base = assertSafeRelativePath(baseRaw);
    const skillFiles = await listRelativeFiles(root, base, ["SKILL.md"], true);
    for (const file of skillFiles) {
      if (seen.has(file)) continue;
      seen.add(file);
      const text = (await readTextIfExists(root, file)).text ?? "";
      const { frontmatter } = parseMarkdownFrontmatter(text);
      const dirName = file.split("/").slice(-2, -1)[0] ?? file;
      const name = typeof frontmatter.name === "string" && frontmatter.name.trim()
        ? frontmatter.name.trim()
        : dirName;
      const description = typeof frontmatter.description === "string" && frontmatter.description.trim()
        ? frontmatter.description.trim()
        : undefined;
      skills.push({
        name,
        ...(description ? { description } : {}),
        path: file,
        frontmatter,
      });
    }
  }
  return skills.sort((a, b) => a.path.localeCompare(b.path));
}

async function collectDocuments(
  root: string,
  bases: string | string[] | undefined,
  fallback: string,
): Promise<PluginDocumentAudit[]> {
  const docs: PluginDocumentAudit[] = [];
  const seen = new Set<string>();
  for (const baseRaw of manifestBases(bases, fallback)) {
    const base = assertSafeRelativePath(baseRaw);
    const files = await listRelativeFiles(root, base, [".md"], true);
    for (const file of files) {
      if (seen.has(file)) continue;
      seen.add(file);
      const text = (await readTextIfExists(root, file)).text ?? "";
      const { frontmatter } = parseMarkdownFrontmatter(text);
      const stem = file.replace(/^.*\//, "").replace(/\.md$/, "");
      const name = typeof frontmatter.name === "string" && frontmatter.name.trim()
        ? frontmatter.name.trim()
        : stem;
      const description = typeof frontmatter.description === "string" && frontmatter.description.trim()
        ? frontmatter.description.trim()
        : undefined;
      docs.push({
        name,
        ...(description ? { description } : {}),
        path: file,
      });
    }
  }
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

function extractHooks(
  raw: unknown,
  file: string,
  sink: PluginHookAudit[],
): void {
  if (!isRecord(raw)) throw new ClaudePluginError("invalid-hooks-config", `hooks configuration must be an object (${file})`);
  const events = isRecord(raw.hooks) ? raw.hooks : raw;
  for (const [event, groupsRaw] of Object.entries(events)) {
    if (event === "description" || !Array.isArray(groupsRaw)) continue;
    for (const groupRaw of groupsRaw) {
      if (!isRecord(groupRaw)) continue;
      const matcher = typeof groupRaw.matcher === "string" ? groupRaw.matcher : undefined;
      const hooksRaw = Array.isArray(groupRaw.hooks) ? groupRaw.hooks : [groupRaw];
      for (const hookRaw of hooksRaw) {
        if (!isRecord(hookRaw)) continue;
        const command = typeof hookRaw.command === "string"
          ? hookRaw.command
          : typeof hookRaw.prompt === "string" ? undefined : undefined;
        if (!command && typeof hookRaw.type !== "string" && !Array.isArray(groupRaw.hooks)) continue;
        sink.push({
          event,
          ...(matcher !== undefined ? { matcher } : {}),
          ...(command !== undefined ? { command } : {}),
          file,
        });
      }
    }
  }
}

async function collectHooks(root: string, manifest: ParsedPluginManifest): Promise<{ hooks: PluginHookAudit[]; present: boolean }> {
  const hooks: PluginHookAudit[] = [];
  let present = false;
  const declared = manifest.manifest.hooks;
  if (typeof declared === "string") {
    present = true;
    const result = await readTextIfExists(root, assertSafeRelativePath(declared));
    if (result.exists) {
      try {
        extractHooks(JSON.parse(result.text ?? ""), declared, hooks);
      } catch (error) {
        if (error instanceof ClaudePluginError) throw error;
        throw new ClaudePluginError("invalid-hooks-config", `hooks file is not valid JSON: ${declared}`);
      }
    } else {
      throw new ClaudePluginError("invalid-hooks-config", `hooks file not found: ${declared}`);
    }
  } else if (isRecord(declared)) {
    present = true;
    extractHooks(declared, ".claude-plugin/plugin.json", hooks);
  }
  const defaultPath = "hooks/hooks.json";
  if (declared !== defaultPath) {
    const result = await readTextIfExists(root, defaultPath);
    if (result.exists) {
      present = true;
      try {
        extractHooks(JSON.parse(result.text ?? ""), defaultPath, hooks);
      } catch (error) {
        if (error instanceof ClaudePluginError) throw error;
        throw new ClaudePluginError("invalid-hooks-config", "hooks/hooks.json is not valid JSON");
      }
    }
  }
  return { hooks, present };
}

function collectVarNames(value: unknown, sink: Set<string>, depth = 0): void {
  if (depth > 8) return;
  if (typeof value === "string") {
    for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
      sink.add(match[1]!);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectVarNames(entry, sink, depth + 1);
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "env" || key === "environment") continue;
      collectVarNames(entry, sink, depth + 1);
    }
  }
}

function collectEnvKeys(server: Record<string, unknown>): string[] {
  const keys = new Set<string>();
  for (const field of ["env", "environment"]) {
    const env = server[field];
    if (isRecord(env)) {
      for (const [key, value] of Object.entries(env)) {
        keys.add(key);
        collectVarNames(value, keys);
      }
    }
  }
  collectVarNames(server, keys);
  return [...keys].sort();
}

function parseMcpServersObject(raw: unknown, file: string, direct: boolean): McpServerAudit[] {
  if (!isRecord(raw)) throw new ClaudePluginError("invalid-mcp-config", `MCP configuration must be an object (${file})`);
  const serverMap = direct
    ? raw
    : isRecord(raw.mcpServers) ? raw.mcpServers : {};
  const servers: McpServerAudit[] = [];
  for (const [name, serverRaw] of Object.entries(serverMap)) {
    if (!isRecord(serverRaw)) {
      throw new ClaudePluginError("invalid-mcp-config", `MCP server ${name} must be an object (${file})`);
    }
    const configuredType = typeof serverRaw.type === "string"
      ? serverRaw.type
      : typeof serverRaw.transport === "string" ? serverRaw.transport : undefined;
    const command = typeof serverRaw.command === "string" ? serverRaw.command : undefined;
    const url = typeof serverRaw.url === "string" ? serverRaw.url : undefined;
    const transport = configuredType ?? (command ? "stdio" : url ? "http" : "unknown");
    servers.push({
      name,
      transport,
      commandOrUrl: command ?? url ?? "",
      envKeys: collectEnvKeys(serverRaw),
    });
  }
  return servers.sort((a, b) => a.name.localeCompare(b.name));
}

async function collectMcp(root: string, manifest: ParsedPluginManifest): Promise<{ servers: McpServerAudit[]; present: boolean }> {
  let present = false;
  let servers: McpServerAudit[] = [];
  const declared = manifest.manifest.mcpServers;
  if (typeof declared === "string") {
    present = true;
    const relative = assertSafeRelativePath(declared);
    const result = await readTextIfExists(root, relative);
    if (!result.exists) throw new ClaudePluginError("invalid-mcp-config", `MCP configuration file not found: ${relative}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text ?? "");
    } catch {
      throw new ClaudePluginError("invalid-mcp-config", `MCP configuration is not valid JSON: ${relative}`);
    }
    servers = parseMcpServersObject(parsed, relative, false);
  } else if (isRecord(declared)) {
    present = true;
    servers = parseMcpServersObject(declared, ".claude-plugin/plugin.json", true);
  }
  const defaultPath = ".mcp.json";
  if (declared !== defaultPath) {
    const result = await readTextIfExists(root, defaultPath);
    if (result.exists) {
      present = true;
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.text ?? "");
      } catch {
        throw new ClaudePluginError("invalid-mcp-config", ".mcp.json is not valid JSON");
      }
      servers = parseMcpServersObject(parsed, defaultPath, false);
    }
  }
  return { servers, present };
}

function parseLspServersObject(raw: unknown, file: string, direct: boolean): LspServerAudit[] {
  if (!isRecord(raw)) throw new ClaudePluginError("invalid-lsp-config", `LSP configuration must be an object (${file})`);
  const serverMap = direct
    ? raw
    : isRecord(raw.lspServers) ? raw.lspServers : {};
  const servers: LspServerAudit[] = [];
  for (const [name, serverRaw] of Object.entries(serverMap)) {
    if (!isRecord(serverRaw)) continue;
    const command = typeof serverRaw.command === "string" ? serverRaw.command : undefined;
    const args = Array.isArray(serverRaw.args) && serverRaw.args.every((entry) => typeof entry === "string")
      ? serverRaw.args as string[]
      : undefined;
    const envKeys = new Set<string>();
    for (const field of ["env", "environment"]) {
      const env = serverRaw[field];
      if (isRecord(env)) {
        for (const key of Object.keys(env)) envKeys.add(key);
      }
    }
    collectVarNames(serverRaw, envKeys);
    servers.push({
      name,
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      envKeys: [...envKeys].sort(),
    });
  }
  return servers.sort((a, b) => a.name.localeCompare(b.name));
}

async function collectLsp(root: string, manifest: ParsedPluginManifest): Promise<{ servers: LspServerAudit[]; present: boolean }> {
  let present = false;
  let servers: LspServerAudit[] = [];
  const declared = manifest.manifest.lspServers;
  if (typeof declared === "string") {
    present = true;
    const relative = assertSafeRelativePath(declared);
    const result = await readTextIfExists(root, relative);
    if (!result.exists) throw new ClaudePluginError("invalid-lsp-config", `LSP configuration file not found: ${relative}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text ?? "");
    } catch {
      throw new ClaudePluginError("invalid-lsp-config", `LSP configuration is not valid JSON: ${relative}`);
    }
    servers = parseLspServersObject(parsed, relative, false);
  } else if (isRecord(declared)) {
    present = true;
    servers = parseLspServersObject(declared, ".claude-plugin/plugin.json", true);
  }
  const defaultPath = ".lsp.json";
  if (declared !== defaultPath) {
    const result = await readTextIfExists(root, defaultPath);
    if (result.exists) {
      present = true;
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.text ?? "");
      } catch {
        throw new ClaudePluginError("invalid-lsp-config", ".lsp.json is not valid JSON");
      }
      servers = parseLspServersObject(parsed, defaultPath, false);
    }
  }
  return { servers, present };
}

function declaredModPaths(manifest: ParsedPluginManifest): { paths: string[]; declared: boolean } {
  const raw = manifest.manifest.mod;
  if (raw === undefined || raw === false) return { paths: [], declared: false };
  if (raw === true) return { paths: ["mod"], declared: true };
  if (typeof raw === "string") return { paths: [assertSafeRelativePath(raw)], declared: true };
  if (Array.isArray(raw)) return { paths: raw.map((entry) => assertSafeRelativePath(entry)), declared: true };
  if (isRecord(raw)) {
    const paths: string[] = [];
    for (const key of ["entry", "entrypoint", "main", "root", "dir", "path"]) {
      const value = raw[key];
      if (typeof value === "string") paths.push(assertSafeRelativePath(value));
    }
    for (const key of ["files", "modules"]) {
      const value = raw[key];
      if (typeof value === "string") paths.push(assertSafeRelativePath(value));
      else if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === "string") paths.push(assertSafeRelativePath(entry));
        }
      }
    }
    if (paths.length === 0) paths.push("mod");
    return { paths, declared: true };
  }
  return { paths: [], declared: true };
}

const MOD_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"];

async function collectMod(root: string, manifest: ParsedPluginManifest): Promise<ModCapabilityAudit> {
  const declared = declaredModPaths(manifest);
  const paths = new Set<string>();
  for (const candidate of declared.paths) {
    const files = await listRelativeFiles(root, candidate, MOD_EXTENSIONS, true);
    for (const file of files) paths.add(file);
  }
  if (manifest.manifest.mod === undefined) {
    for (const file of await listRelativeFiles(root, "mod", MOD_EXTENSIONS, true)) paths.add(file);
    if (await readTextIfExists(root, "mod.js").then((entry) => entry.exists).catch(() => false)) paths.add("mod.js");
  }
  const modules = [...paths].sort();
  const renderSites: string[] = [];
  const specialElements = new Set<string>();
  let hasUiRender = false;
  for (const relative of modules) {
    const result = await readTextIfExists(root, relative);
    if (!result.exists || !result.text) continue;
    const lines = result.text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      for (const match of line.matchAll(/\bui\s*\.\s*render\b/g)) {
        hasUiRender = true;
        renderSites.push(`${relative}:${index + 1}:${match[0]}`);
      }
      for (const match of line.matchAll(/\$\.ui\s*\.\s*open\b/g)) {
        hasUiRender = true;
        renderSites.push(`${relative}:${index + 1}:${match[0]}`);
      }
      for (const match of line.matchAll(/\b(Pane|AbovePrompt|BesidePrompt|Client|Shader|Raster)\b/g)) {
        specialElements.add(match[1]!);
      }
    }
  }
  const sortedSpecials = [...specialElements].sort();
  return {
    present: declared.declared || modules.length > 0,
    modules,
    hasUiRender,
    hasPane: sortedSpecials.some((token) => token === "Pane" || token === "AbovePrompt" || token === "BesidePrompt"),
    renderSites: [...new Set(renderSites)].sort(),
    specialElements: sortedSpecials,
  };
}

function riskFor(
  hooks: PluginHookAudit[],
  hooksPresent: boolean,
  mcpServers: McpServerAudit[],
  mcpPresent: boolean,
  lspServers: LspServerAudit[],
  lspPresent: boolean,
  mod: ModCapabilityAudit,
): RiskLevel {
  if (hooks.length > 0 || hooksPresent || mcpServers.length > 0 || mcpPresent || mod.present) return "high";
  if (lspServers.length > 0 || lspPresent) return "medium";
  return "low";
}

/** Statically audit a plugin directory without executing any plugin code. */
export async function auditPluginDirectory(
  pluginDir: string,
  options: { manifest?: ParsedPluginManifest } = {},
): Promise<PluginCapabilityAudit> {
  const root = resolve(pluginDir);
  const parsedManifest = options.manifest ?? await readPluginManifest(root);
  const rootInfo = await lstat(root).catch(() => undefined);
  if (!rootInfo || !rootInfo.isDirectory()) {
    throw new ClaudePluginError("invalid-plugin-dir", `plugin directory does not exist: ${root}`);
  }
  const skills = await collectSkills(root, parsedManifest);
  const commands = await collectDocuments(root, parsedManifest.manifest.commands, "commands");
  const agents = await collectDocuments(root, parsedManifest.manifest.agents, "agents");
  const { hooks, present: hooksPresent } = await collectHooks(root, parsedManifest);
  const { servers: mcpServers, present: mcpPresent } = await collectMcp(root, parsedManifest);
  const { servers: lspServers, present: lspPresent } = await collectLsp(root, parsedManifest);
  const mod = await collectMod(root, parsedManifest);
  const riskLevel = riskFor(hooks, hooksPresent, mcpServers, mcpPresent, lspServers, lspPresent, mod);
  return {
    skills,
    commands,
    agents,
    hooks,
    mod,
    mcpServers,
    lspServers,
    riskLevel,
    compatibility: {
      claude: mod.hasPane ? "native-no-pane-ui" : "native",
      others: "none",
    },
  };
}
