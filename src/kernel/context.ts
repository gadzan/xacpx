import type { Component, Context as CordisContext, Fiber } from "cordis";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";

import type { PluginHostService } from "./plugin-host.js";
import type { CommandsPlugin } from "./commands-plugin.js";
import type { RpcService } from "./rpc-service.js";
import type { RuntimeService } from "./runtime-service.js";
import type { PluginTurnScope, ThreadAfterTurnEvent, ThreadRouteDecision, ThreadRouteEvent, ThreadTurnBeforeEvent } from "../threads/types.js";
import type { PluginStorage } from "./plugin-storage.js";
import type { TeamPlanCoordinator } from "./team-plan-host.js";

export type {
  PluginTurnScope,
  ThreadAfterTurnEvent,
  ThreadRouteDecision,
  ThreadRouteEvent,
  ThreadTurnBeforeEvent,
} from "../threads/types.js";

/** Cordis' effect scope for one plugin incarnation. */
export type ForkScope = Fiber;
/** A Cordis component: function / constructor / `{ apply }` object. */
export type Plugin<T = unknown> = Component<T>;

declare module "cordis" {
  interface Context {
    db: import("cordis").Service;
    threads: import("cordis").Service;
    channels: import("cordis").Service;
    settings: import("cordis").Service;
    rpc: RpcService;
    runtimeEngine: RuntimeService;
    plugins: PluginHostService;
    kernelExtensions: import("./extensions.js").KernelExtensionRegistry;
    teamPlanCoordinator?: TeamPlanCoordinator;
    commands: CommandsPlugin;
    /** Present only inside a plugin-owned scoped context. */
    storage?: PluginStorage;
  }

  interface Events {
    "thread/turn.before"(event: ThreadTurnBeforeEvent): void | Promise<void>;
    "thread/route"(event: ThreadRouteEvent): ThreadRouteDecision | void | Promise<ThreadRouteDecision | void>;
    "thread/after-turn"(event: ThreadAfterTurnEvent): void | Promise<void>;
    "thread/work-item.settled"(event: import("../threads/types.js").ThreadWorkItemSettledEvent): void | Promise<void>;
    /** Bridge for legacy data-shaped channel plugins until Wave 2B wires them. */
    "channel/register"(channels: readonly unknown[]): void;
    "plugins.changed"(plugin: PluginManifest): void;
    "web-shell.changed"(status: import("../web-shell/web-shell.js").WebShellStatus): void;
  }
}

export { Context, Service, Fiber, Inject, symbols } from "cordis";
export type { Component } from "cordis";

/** A kernel is a root Cordis context with an owned shutdown boundary. */
export interface XacpxKernel extends CordisContext {
  readonly stop: () => Promise<void>;
}
