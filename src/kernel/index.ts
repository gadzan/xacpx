import { Context, type XacpxKernel } from "./context.js";
import { PluginHostService } from "./plugin-host.js";
import { RpcService } from "./rpc-service.js";
import { RuntimeService, type RuntimeServiceOptions } from "./runtime-service.js";

export interface CreateXacpxKernelOptions {
  runtime?: RuntimeServiceOptions;
  /** Extra kernel blocks; runs on the root context after the core services. */
  setup?: (ctx: Context) => void | Promise<void>;
}

/** Create the root Cordis context and install the three core kernel services. */
export async function createXacpxKernel(options: CreateXacpxKernelOptions = {}): Promise<XacpxKernel> {
  const ctx = new Context();
  try {
    await ctx.plugin(RpcService);
    await ctx.plugin(RuntimeService, options.runtime);
    await ctx.plugin(PluginHostService);
    await options.setup?.(ctx);
  } catch (error) {
    await ctx.fiber.dispose().catch(() => {});
    throw error;
  }

  let stopping: Promise<void> | undefined;
  Object.defineProperty(ctx, "stop", {
    configurable: true,
    value: () => (stopping ??= ctx.fiber.dispose()),
  });
  return ctx as XacpxKernel;
}

export * from "./plugins/index.js";
export * from "./ports/index.js";
export * from "./channel-bridge.js";
export * from "./commands-plugin.js";
export * from "./bootstrap.js";
