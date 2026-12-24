import { channelStatusListRpc, type ChannelStatusSnapshot } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface ChannelStatusPluginOptions {
  /** Live snapshot provider bound to THIS instance by the host composition root. */
  snapshot: () => ChannelStatusSnapshot | Promise<ChannelStatusSnapshot>;
  localInstanceId?: string;
  getInstanceId?: () => string;
}

/**
 * Read-only IM channel status RPC (IM-008 B1), mounted by bootstrap only
 * when the host supplies a snapshot provider. Registered in the plugin RPC
 * namespace (`plugin.channel_status.*`) — not a CORE_RPC — and bound to the
 * local instance exactly like the market reads: a caller-supplied
 * `instanceId` naming another machine is rejected, never probed. Under Hub
 * routing the connection already selects the target instance under account
 * ownership before this handler runs.
 */
export async function channelStatusPlugin(ctx: Context, options: ChannelStatusPluginOptions): Promise<void> {
  ctx.rpc.register(channelStatusListRpc, async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    return await options.snapshot();
  });
}

channelStatusPlugin.inject = ["rpc"] as const;
