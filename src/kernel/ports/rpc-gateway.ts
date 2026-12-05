import {
  parseRealtimeEvent,
  RpcError,
  SchemaError,
  type RealtimeEvent,
} from "@ganglion/xacpx-relay-protocol";

export interface PluginWebAsset {
  body: Uint8Array;
  contentType: string;
}

export interface KernelRpcGateway {
  dispatch(name: string, input: unknown): Promise<unknown>;
  handle(request: unknown): Promise<{ ok: true; data: unknown } | { ok: false; error: string; code: string }>;
  publish(event: unknown): RealtimeEvent | undefined;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  resolvePluginWebAsset(pluginId: string, relPath: string): Promise<PluginWebAsset>;
}

/** The same wire shape as packages/control-bridge's gateway, without a package dependency. */
export function createKernelRpcGateway(
  rpc: { dispatch(name: string, input: unknown): Promise<unknown> },
  resolvePluginWebAsset?: (pluginId: string, relPath: string) => Promise<PluginWebAsset>,
): KernelRpcGateway {
  const listeners = new Set<(event: RealtimeEvent) => void>();

  return {
    dispatch: (name, input) => rpc.dispatch(name, input),

    async handle(request) {
      if (typeof request !== "object" || request === null || typeof (request as { name?: unknown }).name !== "string") {
        return { ok: false, error: "expected { name, input }", code: "invalid-request" };
      }
      const { name, input } = request as { name: string; input?: unknown };
      try {
        return { ok: true, data: await rpc.dispatch(name, input) };
      } catch (error) {
        const code = error instanceof RpcError ? error.code
          : error instanceof SchemaError ? "schema-error" : "rpc-failed";
        return { ok: false, error: error instanceof Error ? error.message : String(error), code };
      }
    },

    publish(event) {
      let parsed: RealtimeEvent;
      try {
        parsed = parseRealtimeEvent(event);
      } catch {
        return undefined;
      }
      for (const listener of listeners) listener(parsed);
      return parsed;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async resolvePluginWebAsset(pluginId, relPath) {
      if (!resolvePluginWebAsset) throw new RpcError("plugin-assets-unavailable", "plugin web assets are not configured");
      return await resolvePluginWebAsset(pluginId, relPath);
    },
  };
}
