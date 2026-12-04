import {
  TUNNEL,
  errorPayload,
  isErrorPayload,
  type RelayEnvelope,
} from "./tunnel.js";
import {
  parseRemoteExecCallPayload,
  parseRemoteSessionPayload,
  isRemoteSessionRequestType,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";

import type { RemoteAgentHost, RemoteAgentSender } from "xacpx/plugin-api";

export type { RemoteAgentHost, RemoteAgentSender } from "xacpx/plugin-api";

export interface RemoteAgentBridgeOptions {
  host?: RemoteAgentHost;
  getSender?: () => RemoteAgentSender | null;
  requestTimeoutMs?: number;
}

export type RemoteEventListener = (payload: RemoteSessionEventPayload) => boolean | void;
export type RemoteReverseCallListener = (payload: RemoteExecCallPayload) => Promise<unknown>;

/**
 * Pure Relay frame bridge for both roles:
 * - B: inbound remoteSession* -> injected host; host reverse calls/events -> Hub.
 * - A: outbound remoteSession* -> Hub; inbound remoteExecCall/events -> client.
 */
export class RemoteAgentBridge {
  private readonly options: RemoteAgentBridgeOptions;
  private readonly leases = new Set<string>();
  private readonly leaseSources = new Map<string, string>();
  private readonly eventListeners = new Set<RemoteEventListener>();
  private readonly reverseListeners = new Set<RemoteReverseCallListener>();
  private readonly disconnectListeners = new Set<() => void>();
  private boundSender: RemoteAgentSender | null = null;

  constructor(options: RemoteAgentBridgeOptions) {
    this.options = options;
  }

  /** Channel lifecycle rebinds the current authenticated RelayClient. */
  bindSender(sender: RemoteAgentSender): void {
    this.boundSender = sender;
    this.options.host?.setSender?.(sender);
  }

  /** Returns true when the frame belongs to remote execution. */
  handleRequest(envelope: RelayEnvelope, respond: (payload: unknown) => void): boolean {
    if (envelope.type === TUNNEL.remoteExecCall) {
      const parsed = parseRemoteExecCallPayload(envelope.payload);
      if (!parsed) {
        respond(errorPayload("invalid-payload", `${TUNNEL.remoteExecCall}: malformed payload`));
        return true;
      }
      this.leases.add(parsed.leaseId);
      if (this.reverseListeners.size === 0) {
        respond(errorPayload("REMOTE_AGENT_DISABLED", "No control-side remote handler is registered"));
        return true;
      }
      void (async () => {
        try {
          let result: unknown;
          for (const listener of this.reverseListeners) {
            result = await listener(parsed);
            if (result !== undefined) {
              respond(result);
              return;
            }
          }
          respond(errorPayload("DELIVERY_DENIED", "No control-side remote handler owns this lease"));
        } catch (error) {
          respond(errorPayload("REMOTE_EXEC_FAILED", error instanceof Error ? error.message : String(error)));
        }
      })();
      return true;
    }
    if (!isRemoteSessionRequestType(envelope.type)) return false;
    const parsed = parseRemoteSessionPayload(envelope.type, envelope.payload);
    if (!parsed) {
      respond(errorPayload("invalid-payload", `${envelope.type}: malformed payload`));
      return true;
    }
    const host = this.options.host;
    if (!host) {
      respond(errorPayload("REMOTE_AGENT_DISABLED", "Remote agent host is not enabled on this instance"));
      return true;
    }
    const sender = this.requireSender();
    host.setSender?.(sender);
    const leaseId = "leaseId" in parsed ? parsed.leaseId : undefined;
    if (leaseId) this.leases.add(leaseId);
    if (leaseId && parsed.sourceInstanceId) this.leaseSources.set(leaseId, parsed.sourceInstanceId);
    void (async () => {
      try {
        const result = await host.handleRequest({
          type: envelope.type,
          payload: parsed,
          sourceInstanceId: parsed.sourceInstanceId ?? "",
        });
        if (envelope.type === TUNNEL.remoteSessionClose
          && result && typeof result === "object" && (result as { ok?: unknown }).ok === true) {
          if (leaseId) {
            this.leases.delete(leaseId);
            this.leaseSources.delete(leaseId);
          }
        }
        respond(result);
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "REMOTE_HOST_FAILED";
        respond(errorPayload(code, error instanceof Error ? error.message : String(error)));
      }
    })();
    return true;
  }

  handleEvent(envelope: RelayEnvelope): boolean {
    if (envelope.type !== TUNNEL.remoteSessionEvent) return false;
    const payload = envelope.payload as RemoteSessionEventPayload | undefined;
    if (!payload || typeof payload.leaseId !== "string") return true;
    for (const listener of this.eventListeners) {
      if (listener(payload) !== false) break;
    }
    if (payload.event.type === "closed" && payload.event.reason === "peer-offline") {
      const sourceInstanceId = this.leaseSources.get(payload.leaseId);
      if (sourceInstanceId) {
        void this.options.host?.onSourceDisconnected?.({ leaseId: payload.leaseId, sourceInstanceId });
      }
    }
    return true;
  }

  /** A-side forward request entry (also usable by tests/custom control callers). */
  async request<T = unknown>(type: string, payload: unknown): Promise<T> {
    if (isRemoteSessionRequestType(type) && payload && typeof payload === "object" && "leaseId" in payload) {
      this.leases.add(String((payload as { leaseId: unknown }).leaseId));
    }
    return await this.requireSender().sendRequest<T>(type, payload, {
      timeoutMs: this.options.requestTimeoutMs ?? 120_000,
    });
  }

  async sendRemoteCall(payload: RemoteExecCallPayload): Promise<unknown> {
    this.leases.add(payload.leaseId);
    const result = await this.requireSender().sendRequest(TUNNEL.remoteExecCall, payload, {
      timeoutMs: this.options.requestTimeoutMs ?? 120_000,
    });
    if (isErrorPayload(result)) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result;
  }

  sendRemoteEvent(payload: RemoteSessionEventPayload): void {
    this.leases.add(payload.leaseId);
    this.requireSender().sendEvent(TUNNEL.remoteSessionEvent, payload);
  }

  onEvent(listener: RemoteEventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onReverseCall(listener: RemoteReverseCallListener): () => void {
    this.reverseListeners.add(listener);
    return () => this.reverseListeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  /** Socket reconnect/stop: notify local runs, then reclaim every host lease. */
  async handleDisconnected(): Promise<void> {
    for (const listener of [...this.disconnectListeners]) listener();
    for (const leaseId of [...this.leases]) {
      const event: RemoteSessionEventPayload = {
        leaseId,
        runId: "hub",
        seq: Number.MAX_SAFE_INTEGER,
        event: { type: "closed", reason: "peer-offline" },
      };
      for (const listener of this.eventListeners) listener(event);
    }
    this.leases.clear();
    this.leaseSources.clear();
    await this.options.host?.onDisconnected?.();
  }

  async dispose(): Promise<void> {
    await this.handleDisconnected();
    this.eventListeners.clear();
    this.reverseListeners.clear();
    this.disconnectListeners.clear();
    await this.options.host?.dispose?.();
  }

  activeLeases(): number {
    return this.leases.size;
  }

  private requireSender(): RemoteAgentSender {
    const sender = this.boundSender ?? this.options.getSender?.();
    if (!sender) throw new Error("relay-offline");
    return sender;
  }
}
