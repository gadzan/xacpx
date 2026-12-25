import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";

/** A Cordis component function with its declared dependency list. */
export type KernelPlugin<T> = ((ctx: Context, config: T) => void | Promise<void>) & {
  inject?: readonly string[];
};

/** A plugin runs on one instance; a mismatched target must not touch local state. */
export function assertLocalInstance(actual: string | undefined, local: string | undefined): void {
  if (actual !== undefined && local !== undefined && actual !== local) {
    throw new RpcError("instance-mismatch", `RPC targets instance "${actual}", this kernel serves "${local}"`);
  }
}

/**
 * Resolve the instance a block currently serves. Capability blocks accept a
 * live `getInstanceId` so relay pairing re-targets them in place; reinstalling
 * their Fiber would close every active PTY/desktop stream. The live getter
 * wins whenever present; a static `localInstanceId` is only the fallback
 * for isolated unit mounts that never pair (CR-016 P3-1).
 */
export function resolveLocalInstance(
  options: { localInstanceId?: string; getInstanceId?: () => string | undefined },
): string | undefined {
  return options.getInstanceId?.() ?? options.localInstanceId;
}
