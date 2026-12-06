import {
  parseRealtimeEvent,
  realtimeEventSchema,
  RpcError,
  SchemaError,
  type RealtimeEvent,
  type RpcManifest,
  type RpcRegistry,
} from "@ganglion/xacpx-relay-protocol";

export interface RpcGatewayRequest {
  name: string;
  input?: unknown;
}

export type RpcGatewayResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: string; code: string };

export interface RpcGatewayOptions {
  /** The Cordis RPC registry (or any object with the same dispatch shape). */
  rpc: Pick<RpcRegistry, "dispatch"> & Partial<Pick<RpcRegistry, "listManifest">>;
  resolveWebShellAsset?: (target: "active" | "preview", relPath: string) => Promise<WebShellAsset>;
  getWebShellStatus?: () => Promise<WebShellStatus>;
}

export interface WebShellAsset { body: Uint8Array; contentType: string }
export interface WebShellStatus { mode: "builtin" | "custom"; activeDir: string | null; previewDir: string | null; webHome: string; updatedAt: string | null }
export interface RpcSchemaResponse { version: 1; rpcs: RpcManifest[]; realtimeEvents: Record<string, unknown> }

export interface RpcGateway {
  /** Dispatch or throw; used by in-process callers. */
  dispatch(name: string, input: unknown): Promise<unknown>;
  /** Wire-shaped request; never throws for a bad request or RPC failure. */
  handle(request: unknown): Promise<RpcGatewayResponse>;
  publish(event: unknown): RealtimeEvent | undefined;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  listRpcSchema(): RpcSchemaResponse;
  resolveWebShellAsset(target: "active" | "preview", relPath: string): Promise<WebShellAsset>;
  getWebShellStatus(): Promise<WebShellStatus>;
}

function isRequest(value: unknown): value is RpcGatewayRequest {
  return typeof value === "object"
    && value !== null
    && typeof (value as { name?: unknown }).name === "string";
}

/**
 * One thin gateway for every RPC, including plugin.<id>.<method>: there is no
 * route table to update when a plugin is installed or removed.
 */
export function createRpcGateway(options: RpcGatewayOptions): RpcGateway {
  const listeners = new Set<(event: RealtimeEvent) => void>();

  return {
    async dispatch(name, input) {
      return await options.rpc.dispatch(name, input);
    },

    async handle(request) {
      if (!isRequest(request)) {
        return { ok: false, error: "expected { name, input }", code: "invalid-request" };
      }
      try {
        return { ok: true, data: await options.rpc.dispatch(request.name, request.input) };
      } catch (error) {
        const code = error instanceof RpcError
          ? error.code
          : error instanceof SchemaError
            ? "schema-error"
            : "rpc-failed";
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message, code };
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

    listRpcSchema() {
      return { version: 1, rpcs: options.rpc.listManifest?.() ?? [], realtimeEvents: realtimeEventSchema.toJsonSchema() as Record<string, unknown> };
    },

    async resolveWebShellAsset(target, relPath) {
      if (!options.resolveWebShellAsset) throw new RpcError("web-shell-unavailable", "web shell assets are not configured");
      return await options.resolveWebShellAsset(target, relPath);
    },

    async getWebShellStatus() {
      if (!options.getWebShellStatus) throw new RpcError("web-shell-unavailable", "web shell is not configured");
      return await options.getWebShellStatus();
    },
  };
}
