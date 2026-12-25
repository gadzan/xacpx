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
  /**
   * Hard dependencies. Enabling this plugin requires every id here to be both
   * registered and enabled; disabling one of them is refused unless the caller
   * explicitly cascades.
   */
  requires?: readonly string[];
  /**
   * Soft dependencies. A missing or disabled entry degrades this plugin but
   * never blocks it, and disabling one is not refused.
   */
  optionalRequires?: readonly string[];
  /** Wave 4A: disabled only through a legacy fragment alias (see builtin state v2). */
  inheritedDisabled?: boolean;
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
  requires: readonly string[];
  optionalRequires: readonly string[];
  inheritedDisabled?: boolean;
  enabled: boolean;
  revision: number;
}

const isComponent = (value: unknown): value is Component =>
  typeof value === "function"
  || (typeof value === "object" && value !== null && typeof (value as { apply?: unknown }).apply === "function");

/** Validate, de-duplicate and reject self-references in a declared dependency list. */
function dependencyList(
  ownerId: string,
  list: readonly string[] | undefined,
  field: "requires" | "optionalRequires",
): readonly string[] {
  if (list === undefined) return [];
  const seen = new Set<string>();
  for (const id of list) {
    if (typeof id !== "string" || id === ownerId) {
      throw new RpcError("invalid-plugin-dependency", `plugin "${ownerId}" declares an invalid ${field} entry: ${String(id)}`);
    }
    try {
      assertPluginId(id);
    } catch (error) {
      throw new RpcError("invalid-plugin-dependency", `plugin "${ownerId}" declares an invalid ${field} entry: ${error instanceof Error ? error.message : String(error)}`);
    }
    seen.add(id);
  }
  return [...seen];
}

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
      plugin: await this.set(input.pluginId, input.enabled, input.config, input.cascade === true ? { cascade: true } : undefined),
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
      requires: dependencyList(definition.id, definition.requires, "requires"),
      optionalRequires: dependencyList(definition.id, definition.optionalRequires, "optionalRequires"),
      ...(definition.inheritedDisabled === true ? { inheritedDisabled: true } : {}),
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

  async set(
    id: string,
    enabled: boolean,
    config?: unknown,
    options?: { cascade?: boolean },
  ): Promise<PluginManifest> {
    const entry = this.entries.get(id);
    if (!entry) throw new RpcError("unknown-plugin", `plugin not registered: ${id}`);
    if (enabled) {
      this.assertHardDependenciesEnabled(entry);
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
    } else {
      const dependents = this.enabledHardDependents(id);
      if (dependents.length > 0 && options?.cascade !== true) {
        throw new RpcError(
          "plugin-dependency-active",
          `plugin "${id}" is required by active plugins: ${dependents.join(", ")}`,
        );
      }
      if (options?.cascade === true) {
        for (const dependent of dependents) await this.stopCascaded(dependent);
      }
      if (entry.fiber || entry.storage) {
        await this.stopEntry(entry);
      }
    }
    if (config !== undefined) entry.config = config;
    entry.enabled = enabled;
    entry.revision += 1;
    const manifest = this.manifest(entry);
    await this.changeListener?.(manifest, entry.config);
    return manifest;
  }

  /**
   * Topological enable order for `ids`: every hard dependency comes before the
   * plugin that requires it. Missing or unregistered ids are rejected (their
   * own `set` would reject them anyway); cycles throw `plugin-dependency-cycle`.
   */
  resolveEnableOrder(ids: readonly string[]): string[] {
    const order: string[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (id: string, stack: readonly string[]): void => {
      const mark = state.get(id);
      if (mark === "done") return;
      if (mark === "visiting") {
        const loop = [...stack.slice(stack.indexOf(id)), id];
        throw new RpcError("plugin-dependency-cycle", `plugin dependency cycle: ${loop.join(" -> ")}`);
      }
      const entry = this.entries.get(id);
      if (!entry) throw new RpcError("unknown-plugin", `plugin not registered: ${id}`);
      state.set(id, "visiting");
      for (const dependency of entry.requires) {
        if (this.entries.has(dependency)) visit(dependency, [...stack, id]);
      }
      state.set(id, "done");
      order.push(id);
    };
    for (const id of ids) visit(id, []);
    return order;
  }

  /**
   * Enable a set of plugins in dependency order. Every id is checked for a
   * complete hard-dependency closure before the first plugin starts, so a
   * failure never leaves a half-enabled batch behind.
   */
  async enableMany(ids: readonly string[]): Promise<PluginManifest[]> {
    const order = this.resolveEnableOrder(ids);
    const pending = new Set(order);
    for (const id of order) {
      const entry = this.entries.get(id)!;
      const missing = entry.requires.filter((dependency) => !this.entries.get(dependency)?.enabled && !pending.has(dependency));
      if (missing.length > 0) {
        throw new RpcError(
          "plugin-dependency-unsatisfied",
          `plugin "${id}" requires missing or disabled plugins: ${missing.join(", ")}`,
        );
      }
    }
    const manifests: PluginManifest[] = [];
    for (const id of order) {
      if (this.entries.get(id)!.enabled) continue;
      manifests.push(await this.set(id, true));
    }
    return manifests;
  }

  private assertHardDependenciesEnabled(entry: Entry): void {
    const missing = entry.requires.filter((dependency) => !this.entries.get(dependency)?.enabled);
    if (missing.length > 0) {
      throw new RpcError(
        "plugin-dependency-unsatisfied",
        `plugin "${entry.id}" requires missing or disabled plugins: ${missing.join(", ")}`,
      );
    }
  }

  /** Enabled plugins whose hard `requires` closure includes `id`, deepest dependents first. */
  private enabledHardDependents(id: string): string[] {
    const result: string[] = [];
    const visited = new Set<string>([id]);
    const walk = (target: string): void => {
      for (const entry of this.entries.values()) {
        if (!entry.enabled || visited.has(entry.id) || !entry.requires.includes(target)) continue;
        visited.add(entry.id);
        walk(entry.id);
        result.push(entry.id);
      }
    };
    walk(id);
    return result;
  }

  private async stopCascaded(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || !entry.enabled) return;
    if (entry.fiber || entry.storage) await this.stopEntry(entry);
    entry.enabled = false;
    entry.revision += 1;
    const manifest = this.manifest(entry);
    await this.changeListener?.(manifest, entry.config);
    // A cascaded stop is not the caller's `plugins.set` reply, so it needs its
    // own notification or a subscriber would keep showing the plugin as active.
    this.ctx.emit("plugins.changed", manifest);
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
    if (definition.requires !== undefined) entry.requires = dependencyList(id, definition.requires, "requires");
    if (definition.optionalRequires !== undefined) entry.optionalRequires = dependencyList(id, definition.optionalRequires, "optionalRequires");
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
      // Omitted when empty so existing manifests keep their exact wire shape.
      ...(entry.requires.length > 0 ? { requires: [...entry.requires] } : {}),
      ...(entry.optionalRequires.length > 0 ? { optionalRequires: [...entry.optionalRequires] } : {}),
      ...(entry.inheritedDisabled === true && !entry.enabled ? { inheritedDisabled: true } : {}),
    };
  }
}
