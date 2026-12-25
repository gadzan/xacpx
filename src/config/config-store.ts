import { readFile } from "node:fs/promises";
import { withPrivateFileLock } from "../util/private-file.js";
import { isSamePath } from "../util/path.js";
import { loadConfig, parseConfig } from "./load-config";
import { WorkspaceRemovalRefusedError } from "./workspace-removal.js";
import type { AdapterVersionOverrides } from "../adapters/adapter-catalog";
import type { AgentConfig, AppConfig, ChannelRuntimeConfig, ConversationRouterConfigPatch, PluginConfig } from "./types";
export type RawConfigPathSegment =
  | string
  | {
      id: string;
      createWith?: Record<string, unknown>;
    };
export type RawConfigPath = readonly RawConfigPathSegment[];
export type RawConfigLookup = { present: true; value: unknown } | { present: false };
type RawConfig = Record<string, unknown>;
export class ConfigStore {
  constructor(private readonly path: string) {}
  async load(): Promise<AppConfig> {
    return await loadConfig(this.path);
  }
  async getRawValue(path: RawConfigPath): Promise<RawConfigLookup> {
    return readRawConfigValue((await this.readRaw()).raw, path);
  }
  async setRawValue(path: RawConfigPath, value: unknown): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      setRawConfigValue(raw, path, value);
    });
  }
  async unsetRawValue(path: RawConfigPath): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      unsetRawConfigValue(raw, path);
    });
  }
  async upsertWorkspace(name: string, cwd: string, description?: string, options?: { dedicated?: boolean }): Promise<AppConfig> {
    assertSafeConfigKey(name);
    return await this.patchRaw((raw) => {
      const workspaces = ensureRecordAt(raw, "workspaces");
      workspaces[name] = {
        cwd,
        ...(description ? { description } : {}),
        ...(options?.dedicated ? { dedicated: true } : {}),
      };
    });
  }
  async removeWorkspace(name: string, expectedCwd?: string): Promise<AppConfig> {
    assertSafeConfigKey(name);
    return await this.patchRaw((raw) => {
      if (expectedCwd !== undefined) {
        const workspaces = raw.workspaces;
        const hasEntry = isPlainRecord(workspaces) && Object.hasOwn(workspaces, name);
        if (hasEntry) {
          const entry = workspaces[name];
          const cwd = isPlainRecord(entry) && typeof entry.cwd === "string" ? entry.cwd : undefined;
          if (cwd === undefined || !isSamePath(cwd, expectedCwd)) {
            throw new WorkspaceRemovalRefusedError("cwd_mismatch", name, `workspace "${name}" no longer points at the expected directory; leaving it alone`);
          }
        }
      }
      deleteRecordEntry(raw, "workspaces", name);
    });
  }
  async upsertAgent(name: string, agent: AgentConfig): Promise<AppConfig> {
    assertSafeConfigKey(name);
    return await this.patchRaw((raw) => {
      const agents = ensureRecordAt(raw, "agents");
      agents[name] = {
        driver: agent.driver,
        ...(agent.command ? { command: agent.command } : {}),
        ...(agent.argv ? { argv: [...agent.argv] } : {}),
        ...(agent.env && Object.keys(agent.env).length > 0 ? { env: { ...agent.env } } : {}),
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.modelCandidates && agent.modelCandidates.length > 0 ? { modelCandidates: [...agent.modelCandidates] } : {}),
        ...(agent.settingsPolicy ? { settingsPolicy: agent.settingsPolicy } : {}),
      };
    });
  }
  async removeAgent(name: string): Promise<AppConfig> {
    assertSafeConfigKey(name);
    return await this.patchRaw((raw) => {
      deleteRecordEntry(raw, "agents", name);
    });
  }
  async updateTransport(patch: Partial<AppConfig["transport"]>): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      applyRecordPatch(ensureRecordAt(raw, "transport"), patch);
    });
  }
  async replaceAdapterVersions(versions: AdapterVersionOverrides): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      const transport = ensureRecordAt(raw, "transport");
      if (Object.keys(versions).length === 0) {
        delete transport.adapterVersions;
      } else {
        transport.adapterVersions = clonePlain(versions);
      }
    });
  }
  async updateAutoUpdate(patch: Partial<NonNullable<AppConfig["autoUpdate"]>>): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      applyRecordPatch(ensureRecordAt(raw, "autoUpdate"), patch);
    });
  }
  async updateChannel(patch: Partial<AppConfig["channel"]>): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      applyRecordPatch(ensureRecordAt(raw, "channel"), patch);
    });
  }
  async updateConversationRouter(patch: ConversationRouterConfigPatch): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      applyConversationRouterPatch(ensureRecordAt(ensureRecordAt(raw, "conversations"), "router"), patch);
    });
  }
  async replacePlugins(plugins: PluginConfig[]): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      raw.plugins = clonePlain(plugins);
    });
  }
  async replaceChannels(channels: ChannelRuntimeConfig[]): Promise<AppConfig> {
    return await this.patchRaw((raw) => {
      raw.channels = clonePlain(channels);
    });
  }
  /**
   * Runs `mutate` inside the existing config file lock (reusing that lock, never
   * nesting a second one), reads the latest file contents before calling it,
   * validates the resulting document, and writes atomically only when
   * `changed` is true. Callers must not call other ConfigStore write/read
   * helpers that take the lock from inside `mutate`.
   */
  async updateRawConfig<T>(
    mutate: (raw: Record<string, unknown>) => { changed: boolean; result: T },
  ): Promise<T> {
    const { result } = await this.runRawMutation(mutate);
    return result;
  }
  private async patchRaw(mutate: (raw: RawConfig) => void): Promise<AppConfig> {
    const { parsed } = await this.runRawMutation((raw) => {
      mutate(raw);
      return { changed: true, result: undefined };
    });
    return parsed;
  }
  private async runRawMutation<T>(
    mutate: (raw: RawConfig) => { changed: boolean; result: T },
  ): Promise<{ parsed: AppConfig; result: T }> {
    return await withPrivateFileLock(this.path, async (writeLocked) => {
      const { raw, existed } = await this.readRaw();
      const doc: RawConfig = existed ? raw : { transport: {}, agents: {}, workspaces: {} };
      const { changed, result } = mutate(doc);
      const parsed = parseConfig({ transport: {}, agents: {}, workspaces: {}, ...doc });
      if (changed) await writeLocked(serializeRawConfig(doc));
      return { parsed, result };
    });
  }
  private async readRaw(): Promise<{ raw: RawConfig; existed: boolean }> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return { raw: {}, existed: false };
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`refusing to modify ${this.path}: it is not valid JSON (${error instanceof Error ? error.message : String(error)}); fix the file and retry`);
    }
    if (!isPlainRecord(parsed)) {
      throw new Error(`refusing to modify ${this.path}: the top level must be a JSON object`);
    }
    return { raw: parsed, existed: true };
  }
}
export function serializeRawConfig(raw: Record<string, unknown>): string {
  return `${JSON.stringify(raw, null, 2)}\n`;
}
export function readRawConfigValue(root: Record<string, unknown>, path: RawConfigPath): RawConfigLookup {
  const lastKey = requireObjectKeyTail(path);
  let container: unknown = root;
  for (const segment of path.slice(0, -1)) {
    const next = descendForRead(container, segment);
    if (!next.ok) {
      return { present: false };
    }
    container = next.value;
  }
  if (!isPlainRecord(container) || !Object.hasOwn(container, lastKey)) {
    return { present: false };
  }
  return { present: true, value: container[lastKey] };
}
export function setRawConfigValue(root: Record<string, unknown>, path: RawConfigPath, value: unknown): void {
  const lastKey = requireObjectKeyTail(path);
  let container: unknown = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index]!;
    const nextSegment = path[index + 1]!;
    container = descendForWrite(container, segment, typeof nextSegment !== "string", path);
  }
  if (!isPlainRecord(container)) {
    throw new Error(`config path "${describeRawConfigPath(path)}" does not address an object`);
  }
  container[lastKey] = value;
}
export function unsetRawConfigValue(root: Record<string, unknown>, path: RawConfigPath): void {
  const lastKey = requireObjectKeyTail(path);
  let container: unknown = root;
  for (const segment of path.slice(0, -1)) {
    const next = descendForRead(container, segment);
    if (!next.ok) {
      return;
    }
    container = next.value;
  }
  if (isPlainRecord(container)) {
    delete container[lastKey];
  }
}
function descendForRead(container: unknown, segment: RawConfigPathSegment): { ok: true; value: unknown } | { ok: false } {
  if (typeof segment === "string") {
    assertSafeConfigKey(segment);
    if (!isPlainRecord(container) || !Object.hasOwn(container, segment)) {
      return { ok: false };
    }
    return { ok: true, value: container[segment] };
  }
  if (!Array.isArray(container)) {
    return { ok: false };
  }
  const entry = container.find((item) => isPlainRecord(item) && item.id === segment.id);
  return entry === undefined ? { ok: false } : { ok: true, value: entry };
}
function descendForWrite(container: unknown, segment: RawConfigPathSegment, nextIsArrayEntry: boolean, path: RawConfigPath): unknown {
  if (typeof segment === "string") {
    assertSafeConfigKey(segment);
    if (!isPlainRecord(container)) {
      throw new Error(`config path "${describeRawConfigPath(path)}" does not address an object at "${segment}"`);
    }
    let existing = container[segment];
    if (existing === undefined) {
      existing = nextIsArrayEntry ? [] : {};
      container[segment] = existing;
    }
    if (!isPlainRecord(existing) && !Array.isArray(existing)) {
      throw new Error(`refusing to overwrite config key "${segment}" (path "${describeRawConfigPath(path)}"): it is not an object`);
    }
    return existing;
  }
  if (!Array.isArray(container)) {
    throw new Error(`config path "${describeRawConfigPath(path)}" expects an array before [id=${segment.id}]`);
  }
  const entry = container.find((item) => isPlainRecord(item) && item.id === segment.id);
  if (entry !== undefined) {
    return entry;
  }
  if (!segment.createWith) {
    throw new Error(`config path "${describeRawConfigPath(path)}" has no entry with id "${segment.id}"`);
  }
  const created = clonePlain(segment.createWith);
  container.push(created);
  return created;
}
function requireObjectKeyTail(path: RawConfigPath): string {
  const last = path[path.length - 1];
  if (typeof last !== "string") {
    throw new Error("raw config path must end with an object key");
  }
  assertSafeConfigKey(last);
  return last;
}
const PROTOTYPE_POLLUTING_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export function assertSafeConfigKey(key: string): void {
  if (PROTOTYPE_POLLUTING_KEYS.has(key)) {
    throw new Error(`refusing to use unsafe config key "${key}"`);
  }
}
function describeRawConfigPath(path: RawConfigPath): string {
  return path.map((segment) => (typeof segment === "string" ? segment : `[id=${segment.id}]`)).join(".");
}
function ensureRecordAt(raw: RawConfig, key: string): RawConfig {
  const existing = raw[key];
  if (existing === undefined) {
    const created: RawConfig = {};
    raw[key] = created;
    return created;
  }
  if (!isPlainRecord(existing)) {
    throw new Error(`refusing to overwrite config key "${key}": it is not a JSON object`);
  }
  return existing;
}
function deleteRecordEntry(raw: RawConfig, section: string, name: string): void {
  const record = raw[section];
  if (isPlainRecord(record)) {
    delete record[name];
  }
}
function applyRecordPatch(target: RawConfig, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }
}
const CONVERSATION_ROUTER_PATCH_KEYS = ["enabled", "command", "authEnv"] as const;
function applyConversationRouterPatch(target: RawConfig, patch: ConversationRouterConfigPatch): void {
  for (const key of CONVERSATION_ROUTER_PATCH_KEYS) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (value === null || value === undefined) {
      delete target[key];
    } else {
      target[key] = value;
    }
  }
}
function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
