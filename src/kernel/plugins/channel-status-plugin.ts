import {
  channelStatusListRpc,
  channelStatusVerifyRpc,
  type ChannelStatusSnapshot,
  type ChannelVerifyResult,
} from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface ChannelVerifyRequestInput {
  type: string;
  accountId?: string;
}

export interface ChannelStatusPluginOptions {
  /** Live snapshot provider bound to THIS instance by the host composition root. */
  snapshot: () => ChannelStatusSnapshot | Promise<ChannelStatusSnapshot>;
  /**
   * Explicit auth-verification service bound to THIS instance (IM-018).
   * When present, bootstrap also registers `plugin.channel_status.verify`;
   * omitted = verify stays unregistered (same host-gating as the read).
   * The handler owns no AbortSignal of its own — cancellation arrives as
   * the caller dropping the request, which the host service surfaces as a
   * bounded probe timeout; `signal` is accepted for future transports
   * that propagate client cancellation into dispatch.
   */
  verify?: (
    request: ChannelVerifyRequestInput,
    opts: { signal?: AbortSignal },
  ) => Promise<ChannelVerifyResult>;
  localInstanceId?: string;
  getInstanceId?: () => string;
}

/**
 * IM channel status RPCs (read: IM-008 B1; explicit verify: IM-018 B2),
 * mounted by bootstrap only when the host supplies the matching provider.
 * Registered in the plugin RPC namespace (`plugin.channel_status.*`) — not
 * CORE_RPCs — and bound to the local instance exactly like the market
 * reads: a caller-supplied `instanceId` naming another machine is
 * rejected before any snapshot is sampled or any probe runs. Under Hub
 * routing the connection already selects the target instance under account
 * ownership before these handlers run.
 */
export async function channelStatusPlugin(ctx: Context, options: ChannelStatusPluginOptions): Promise<void> {
  ctx.rpc.register(channelStatusListRpc, async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    return await options.snapshot();
  });
  if (options.verify) {
    const verify = options.verify;
    ctx.rpc.register(channelStatusVerifyRpc, async (input) => {
      assertLocalInstance(input.instanceId, resolveLocalInstance(options));
      return await verify({ type: input.type, ...(input.accountId !== undefined ? { accountId: input.accountId } : {}) }, {});
    });
  }
}

channelStatusPlugin.inject = ["rpc"] as const;
