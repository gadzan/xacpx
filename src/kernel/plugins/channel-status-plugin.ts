import {
  channelStatusCancelRpc,
  channelStatusListRpc,
  channelStatusSaveCredentialsRpc,
  channelStatusSetEnabledRpc,
  channelStatusVerifyRpc,
  type ChannelSaveCredentialsErrorCode,
  type ChannelSetEnabledErrorCode,
  type ChannelStatusSnapshot,
  type ChannelVerifyCancelResult,
  type ChannelVerifyResult,
} from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface ChannelVerifyRequestInput {
  type: string;
  accountId?: string;
  operationId?: string;
}

export interface ChannelStatusPluginOptions {
  /** Live snapshot provider bound to THIS instance by the host composition root. */
  snapshot: () => ChannelStatusSnapshot | Promise<ChannelStatusSnapshot>;
  /**
   * Explicit auth-verification service bound to THIS instance (IM-018).
   * When present, bootstrap also registers `plugin.channel_status.verify`;
   * omitted = verify stays unregistered (same host-gating as the read).
   * The kernel dispatch carries no AbortSignal and Relay forwards no
   * client-disconnect, so dropping the verify request cannot stop the
   * probe. Cancellation is explicit and module-scoped instead: the host
   * service owns an in-flight registry (see `createChannelVerifyRegistry`)
   * and `cancel` aborts one live probe by (type, accountId, operationId)
   * on this instance only. `plugin.channel_status.cancel` is registered
   * ONLY when the host also supplies `cancelVerify` — a verify-only host
   * advertises no cancel at all, so frontends can show only capabilities
   * that really exist (never a declared-but-inert cancel).
   */
  verify?: (
    request: ChannelVerifyRequestInput,
    opts: { signal?: AbortSignal },
  ) => Promise<ChannelVerifyResult>;
  /** Explicit probe cancellation bound to THIS instance; see `verify`. */
  cancelVerify?: (request: {
    type: string;
    accountId?: string;
    operationId: string;
  }) => boolean | Promise<boolean>;
  /**
   * Sparse credential save bound to THIS instance (IM-043). When present,
   * bootstrap also registers `plugin.channel_status.save_credentials`;
   * omitted = the write RPC is not registered at all (capability-shaped,
   * same rule as verify/cancel). Unlike verify, the request carries
   * credential values by design; the result echoes none of them — only
   * booleans or a desensitized error code.
   */
  saveCredentials?: (request: {
    type: string;
    accountId?: string;
    credentials: Record<string, string | null>;
  }) => Promise<
    | { ok: true; changed: boolean; channelCreated: boolean; accountCreated: boolean }
    | { ok: false; errorCode: ChannelSaveCredentialsErrorCode }
  >;
  /**
   * Channel/account enable-disable switch bound to THIS instance (IM-051).
   * When present, bootstrap also registers
   * `plugin.channel_status.set_enabled`; omitted = the switch RPC is not
   * registered at all (capability-shaped, same rule as verify/save). The
   * host service flips config switches only — it never starts/stops a
   * runtime or deletes credentials; the result echoes only booleans or a
   * desensitized error code.
   */
  setEnabled?: (request: {
    type: string;
    enabled: boolean;
    accountId?: string;
  }) => Promise<
    | { ok: true; changed: boolean }
    | { ok: false; errorCode: ChannelSetEnabledErrorCode }
  >;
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
      return await verify({
        type: input.type,
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        ...(input.operationId !== undefined ? { operationId: input.operationId } : {}),
      }, {});
    });
    const cancelVerify = options.cancelVerify;
    if (cancelVerify) {
      ctx.rpc.register(channelStatusCancelRpc, async (input): Promise<ChannelVerifyCancelResult> => {
        assertLocalInstance(input.instanceId, resolveLocalInstance(options));
        const cancelled = await cancelVerify({
          type: input.type,
          ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
          operationId: input.operationId,
        });
      return {
        type: input.type,
        accountId: input.accountId ?? null,
        operationId: input.operationId,
        cancelled,
        };
      });
    }
  }
  if (options.saveCredentials) {
    const saveCredentials = options.saveCredentials;
    ctx.rpc.register(channelStatusSaveCredentialsRpc, async (input) => {
      assertLocalInstance(input.instanceId, resolveLocalInstance(options));
      return await saveCredentials({
        type: input.type,
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        credentials: input.credentials,
      });
    });
  }
  if (options.setEnabled) {
    const setEnabled = options.setEnabled;
    ctx.rpc.register(channelStatusSetEnabledRpc, async (input) => {
      assertLocalInstance(input.instanceId, resolveLocalInstance(options));
      return await setEnabled({
        type: input.type,
        enabled: input.enabled,
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      });
    });
  }
}

channelStatusPlugin.inject = ["rpc"] as const;
