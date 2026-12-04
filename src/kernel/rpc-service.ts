import type { Infer, RpcDefinition, RpcManifest, Schema } from "@ganglion/xacpx-relay-protocol";
import { RpcRegistry } from "@ganglion/xacpx-relay-protocol";
import { Service, symbols } from "cordis";

import type { Context } from "./context.js";

/**
 * `ctx.rpc` is the kernel's single RPC registry. `register()` is scoped to the
 * CALLING context, so a plugin's RPCs are unregistered by the same effect that
 * owns the plugin. No plugin needs a manual teardown list.
 */
export class RpcService extends Service {
  readonly registry = new RpcRegistry();

  constructor(ctx: Context) {
    super(ctx, "rpc");
  }

  register<I extends Schema<any>, O extends Schema<any>>(
    def: RpcDefinition<I, O>,
    handler: (input: Infer<I>) => Infer<O> | Promise<Infer<O>>,
  ): () => void {
    const caller = ((this as unknown as Record<symbol, Context>)[symbols.caller] ?? this.ctx) as Context;
    let dispose: (() => void) | undefined;
    const effect = caller.effect(() => {
      dispose = this.registry.register(def, handler as never);
      return () => {
        dispose?.();
        dispose = undefined;
      };
    }, `rpc:${def.name}`);
    return () => {
      dispose?.();
      dispose = undefined;
      void effect();
    };
  }

  dispatch(name: string, input: unknown): Promise<unknown> {
    return this.registry.dispatch(name, input);
  }

  has(name: string): boolean {
    return this.registry.has(name);
  }

  listManifest(): RpcManifest[] {
    return this.registry.listManifest();
  }
}
