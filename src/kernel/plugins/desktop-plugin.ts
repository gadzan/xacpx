import { CORE_RPCS, RpcError } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface DesktopStream {
  streamId: string;
  wsPath: string;
  expiresAt: number;
  security: "none" | "password" | "token";
}

export interface DesktopHost {
  open(instanceId: string): Promise<DesktopStream> | DesktopStream;
  close(streamId: string): Promise<void>;
  /** Whole-runtime teardown when the host owns more than one stream. */
  closeAll?: () => Promise<void> | void;
}

export interface DesktopPluginOptions {
  localInstanceId?: string;
  /** Resolve the current identity after relay pairing without a Fiber reinstall. */
  getInstanceId?: () => string | undefined;
  host: DesktopHost;
}

/** Desktop streams are owned by the plugin fiber; unload closes every live stream. */
export const desktopPlugin: KernelPlugin<DesktopPluginOptions> = (ctx, options) => {
  const active = new Set<string>();

  ctx.rpc.register(CORE_RPCS["desktop.open"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const stream = await options.host.open(input.instanceId);
    active.add(stream.streamId);
    return stream;
  });

  ctx.rpc.register(CORE_RPCS["desktop.close"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (!active.has(input.streamId)) throw new RpcError("unknown-desktop-stream", "desktop stream is not open");
    await options.host.close(input.streamId);
    active.delete(input.streamId);
    return { ok: true as const };
  });

  ctx.effect(() => async () => {
    const streams = [...active];
    active.clear();
    if (options.host.closeAll) {
      await options.host.closeAll();
      return;
    }
    await Promise.allSettled(streams.map((streamId) => options.host.close(streamId)));
  }, "desktop-plugin");
};
desktopPlugin.inject = ["rpc"];
