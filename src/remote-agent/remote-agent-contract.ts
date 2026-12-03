import type {
  RemoteExecCallPayload,
  RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";

/** Relay-facing sender contract supplied by a connected channel. */
export interface RemoteAgentSender {
  sendRequest<T = unknown>(
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<T>;
  sendEvent(type: string, payload: unknown, onFlush?: (error?: Error) => void): void;
}

/** B-side host contract consumed by channel plugins. */
export interface RemoteAgentHost {
  setSender?(sender: RemoteAgentSender): void;
  handleRequest(request: {
    type: string;
    payload: unknown;
    sourceInstanceId: string;
  }): Promise<unknown>;
  onDisconnected?(): Promise<void> | void;
  onSourceDisconnected?(identity: { leaseId?: string; sourceInstanceId: string }): Promise<void> | void;
  dispose?(): Promise<void> | void;
}

/** A-side transport contract used by core remote sessions. */
export interface RemoteSessionTransport {
  request<T>(type: string, payload: unknown): Promise<T>;
  onEvent(listener: (payload: RemoteSessionEventPayload) => void): () => void;
  onReverseCall(listener: (payload: RemoteExecCallPayload) => Promise<unknown>): () => void;
  /** Socket lifecycle notification; clients drop cached leases and may reconnect. */
  onDisconnect?(listener: () => void): () => void;
}
