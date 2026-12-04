import {
  parseRealtimeEvent,
  RpcError,
  SchemaError,
  type RealtimeEvent,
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
  rpc: Pick<RpcRegistry, "dispatch">;
}

export interface RpcGateway {
  /** Dispatch or throw; used by in-process callers. */
  dispatch(name: string, input: unknown): Promise<unknown>;
  /** Wire-shaped request; never throws for a bad request or RPC failure. */
  handle(request: unknown): Promise<RpcGatewayResponse>;
  publish(event: unknown): RealtimeEvent | undefined;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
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
  };
}
