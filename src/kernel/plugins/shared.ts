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
