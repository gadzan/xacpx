import {
  CORE_RPCS,
  RpcError,
  type JsonValue,
  type PluginManifest,
} from "@ganglion/xacpx-relay-protocol";
import { Service, type Fiber } from "cordis";

import type { Component, Context } from "./context.js";
import { activationScope } from "./plugin-owner.js";
import {
  PluginStorageManager,
  assertPluginId,
  type PluginStorageHandle,
  type PluginStorageInspection,
  type PluginStorageOptions,
} from "./plugin-storage.js";

export interface KernelPluginDefinition {
  id: string;
  name?: string;
  version?: string;
  component?: Component;
  apply?: Component;
  service?: Component;
  channels?: readonly unknown[];
  config?: unknown;
  /** Extra RPC prefixes this plugin owns beyond `plugin.<id>.`. */
  rpcPrefixes?: readonly string[];
}

interface Entry {
  id: string;
  name: string;
  version: string;
  component: Component;
  config?: unknown;
  fiber?: Fiber;
  storage?: PluginStorageHandle;
  rpcPrefixes: readonly string[];
  enabled: boolean;
  revision: number;
}

const isComponent = (value: unknown): value is Component =>
  typeof value === "function"
  || (typeof value === "object" && value !== null && typeof (value as { apply?: unknown }).apply === "function");

function componentOf(input: KernelPluginDefinition): Component {
  const direct = input.component ?? input.apply ?? input.service;
  if (direct) return direct;
  if (input.channels) {
    return (ctx: Context) => {
      ctx.emit("channel/register", input.channels!);
    };
  }
  throw new RpcError("invalid-plugin", `plugin "${input.id}" has no component, apply, service, or channels`);
}

/**
 * `ctx.plugins` is the user-facing "compose blocks" host. It keeps a stable
 * manifest while Cordis owns the actual plugin fibers; enabling/disabling or
 * replacing a component never leaves RPCs or listeners behind.
 */
export class PluginHostService extends Service {
  static inject = ["rpc"] as const;

  private readonly entries = new Map<string, Entry>();
  private readonly storage: PluginStorageManager;
  private changeListener?: (plugin: PluginManifest, config?: unknown) => void | Promise<void>;

  constructor(ctx: Context, config: PluginStorageOptions = {}) {
    super(ctx, "plugins");
    this.storage = new PluginStorageManager(config);
    ctx.effect(() => () => this.storage.dispose(), "plugin-storage-root");
    this.ctx.rpc.register(CORE_RPCS["plugins.list"], () => ({ plugins: this.list() }));
    this.ctx.rpc.register(CORE_RPCS["plugins.set"], async (input) => ({
      plugin: await this.set(input.pluginId, input.enabled, input.config),
    }));
  }

  onChange(listener: (plugin: PluginManifest, config?: unknown) => void | Promise<void>): void {
    this.changeListener = listener;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  register(definition: KernelPluginDefinition): PluginManifest {
    if (this.entries.has(definition.id)) {
      throw new RpcError("duplicate-plugin", `plugin already registered: ${definition.id}`);
    }
    try {
      assertPluginId(definition.id);
    } catch (error) {
      throw new RpcError("invalid-plugin-id", error instanceof Error ? error.message : String(error));
    }
    const component = componentOf(definition);
    if (!isComponent(component)) {
      throw new RpcError("invalid-plugin", `plugin "${definition.id}" is not a Cordis component`);
    }
    const entry: Entry = {
      id: definition.id,
      name: definition.name ?? definition.id,
      version: definition.version ?? "0.0.0",
      component,
      ...(definition.config !== undefined ? { config: definition.config } : {}),
      rpcPrefixes: definition.rpcPrefixes ?? [],
      enabled: false,
      revision: 0,
    };
    this.entries.set(entry.id, entry);
    return this.manifest(entry);
  }

  list(): PluginManifest[] {
    return [...this.entries.values()]
      .map((entry) => this.manifest(entry))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async set(id: string, enabled: boolean, config?: unknown): Promise<PluginManifest> {
    const entry = this.entries.get(id);
    if (!entry) throw new RpcError("unknown-plugin", `plugin not registered: ${id}`);
    if (enabled) {
      if (entry.fiber && config !== undefined) {
        // A config update is a new incarnation: close old handles before the
        // component runs again instead of handing it a closed storage object.
        entry.config = config;
        await this.stopEntry(entry);
        entry.enabled = false;
        await this.startEntry(entry);
        entry.enabled = true;
      } else if (!entry.fiber) {
        await this.startEntry(entry, config);
      }
    } else if (entry.fiber || entry.storage) {
      await this.stopEntry(entry);
    }
    if (config !== undefined) entry.config = config;
    entry.enabled = enabled;
    entry.revision += 1;
    const manifest = this.manifest(entry);
    await this.changeListener?.(manifest, entry.config);
    return manifest;
  }

  async replace(id: string, component: Component): Promise<PluginManifest> {
    return await this.replaceDefinition(id, { id, component });
  }

  async replaceDefinition(id: string, definition: KernelPluginDefinition): Promise<PluginManifest> {
    const entry = this.entries.get(id);
    if (!entry) throw new RpcError("unknown-plugin", `plugin not registered: ${id}`);
    const component = componentOf(definition);
    if (!isComponent(component)) {
      throw new RpcError("invalid-plugin", `plugin "${definition.id}" is not a Cordis component`);
    }
    entry.component = component;
    entry.name = definition.name ?? entry.name;
    entry.version = definition.version ?? entry.version;
    if (definition.config !== undefined) entry.config = definition.config;
    if (definition.rpcPrefixes !== undefined) entry.rpcPrefixes = definition.rpcPrefixes;
    const wasEnabled = entry.enabled;
    if (entry.fiber || entry.storage) await this.stopEntry(entry);
    if (wasEnabled) {
      entry.enabled = false;
      await this.startEntry(entry);
      entry.enabled = true;
    }
    entry.revision += 1;
    const manifest = this.manifest(entry);
    await this.changeListener?.(manifest, entry.config);
    return manifest;
  }

  async unregister(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) return;
    await this.stopEntry(entry);
    this.entries.delete(id);
  }

  storageDir(pluginId: string): string {
    return this.storage.storageDir(pluginId);
  }

  inspectStorage(pluginId: string): Promise<PluginStorageInspection> {
    return this.storage.inspect(pluginId);
  }

  async purgeStorage(pluginId: string): Promise<void> {
    assertPluginId(pluginId);
    const entry = this.entries.get(pluginId);
    if (entry?.enabled || entry?.fiber) {
      throw new RpcError("plugin-storage-in-use", `disable plugin before purging its data: ${pluginId}`);
    }
    await this.storage.purge(pluginId);
  }

  private async startEntry(entry: Entry, config: unknown = entry.config): Promise<void> {
    const storage = this.storage.create(entry.id);
    entry.storage = storage;
    const scoped = this.ctx.extend({
      storage,
      ...activationScope(entry.id),
    } as never) as Context;
    const fiber = scoped.plugin(entry.component, config ?? {}) as Fiber;
    entry.fiber = fiber;
    try {
      await fiber;
      fiber.effect(() => () => storage.close(), "plugin-storage");
    } catch (error) {
      entry.fiber = undefined;
      entry.storage = undefined;
      await fiber.dispose().catch(() => {});
      storage.close();
      throw error;
    }
  }

  private async stopEntry(entry: Entry): Promise<void> {
    const fiber = entry.fiber;
    entry.fiber = undefined;
    if (fiber) await fiber.dispose();
    entry.storage?.close();
    entry.storage = undefined;
  }

  private manifest(entry: Entry): PluginManifest {
    const prefix = `plugin.${entry.id}.`;
    const prefixes = [prefix, ...entry.rpcPrefixes];
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      enabled: entry.enabled,
      revision: entry.revision,
      rpcs: this.ctx.rpc.listManifest()
        .filter((rpc) => prefixes.some((candidate) => rpc.name.startsWith(candidate)))
        .map((rpc) => ({
          name: rpc.name,
          input: rpc.input as JsonValue,
          output: rpc.output as JsonValue,
        })),
    };
  }
}
