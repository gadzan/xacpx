import {
  CORE_RPCS,
  RpcError,
  type JsonValue,
  type PluginManifest,
} from "@ganglion/xacpx-relay-protocol";
import { Service, type Fiber } from "cordis";

import type { Component, Context } from "./context.js";

export interface KernelPluginDefinition {
  id: string;
  name?: string;
  version?: string;
  component?: Component;
  apply?: Component;
  service?: Component;
  channels?: readonly unknown[];
  config?: unknown;
}

interface Entry {
  id: string;
  name: string;
  version: string;
  component: Component;
  config?: unknown;
  fiber?: Fiber;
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

  constructor(ctx: Context) {
    super(ctx, "plugins");
    this.ctx.rpc.register(CORE_RPCS["plugins.list"], () => ({ plugins: this.list() }));
    this.ctx.rpc.register(CORE_RPCS["plugins.set"], async (input) => ({
      plugin: await this.set(input.pluginId, input.enabled, input.config),
    }));
  }

  register(definition: KernelPluginDefinition): PluginManifest {
    if (this.entries.has(definition.id)) {
      throw new RpcError("duplicate-plugin", `plugin already registered: ${definition.id}`);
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
      if (entry.fiber) {
        if (config !== undefined) await entry.fiber.update(config);
      } else {
        const fiber = this.ctx.plugin(entry.component, config ?? entry.config ?? {}) as Fiber;
        entry.fiber = fiber;
        try {
          await fiber;
        } catch (error) {
          entry.fiber = undefined;
          await fiber.dispose().catch(() => {});
          throw error;
        }
      }
    } else if (entry.fiber) {
      const fiber = entry.fiber;
      entry.fiber = undefined;
      await fiber.dispose();
    }
    if (config !== undefined) entry.config = config;
    entry.enabled = enabled;
    entry.revision += 1;
    return this.manifest(entry);
  }

  async replace(id: string, component: Component): Promise<PluginManifest> {
    const entry = this.entries.get(id);
    if (!entry) throw new RpcError("unknown-plugin", `plugin not registered: ${id}`);
    const previous = entry.component;
    entry.component = component;
    if (entry.fiber) {
      const fibers = this.ctx.registry.replace(previous, component);
      await Promise.all(fibers.map((fiber) => fiber.await()));
    }
    entry.revision += 1;
    return this.manifest(entry);
  }

  private manifest(entry: Entry): PluginManifest {
    const prefix = `plugin.${entry.id}.`;
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      enabled: entry.enabled,
      revision: entry.revision,
      rpcs: this.ctx.rpc.listManifest()
        .filter((rpc) => rpc.name.startsWith(prefix))
        .map((rpc) => ({
          name: rpc.name,
          input: rpc.input as JsonValue,
          output: rpc.output as JsonValue,
        })),
    };
  }
}
