import type { Context } from "../../context.js";
import { FALLBACK_ROUTE_PRIORITY } from "../../../threads/routing.js";
import { defaultRoute } from "../../../threads/plugin/default-router-plugin.js";
import type { ThreadsPlugin } from "../../../threads/plugin/threads-plugin.js";
import { ROUTER_PLUGIN_ID } from "./ids.js";

/** Official fallback router. Disabling it leaves Core's neutral member fallback. */
export function pluginRouter(ctx: Context): void {
  const threads = ctx.threads as unknown as ThreadsPlugin;
  const dispose = threads.routing.register((snapshot) => defaultRoute(snapshot), {
    priority: FALLBACK_ROUTE_PRIORITY,
    pluginId: ROUTER_PLUGIN_ID,
  });
  ctx.effect(() => () => dispose(), ROUTER_PLUGIN_ID);
}

pluginRouter.inject = ["threads"] as const;
