import {
  MSG,
  errorPayload,
  isErrorPayload,
  parseRemoteExecCallPayload,
  parseRemoteSessionPayload,
  isRemoteSessionRequestType,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
  type RelayEnvelope,
} from "@ganglion/xacpx-relay-protocol";

/** Structural host contract: channel-relay never imports core src/ relatively. */
export interface RemoteAgentHost {
  setSender?(sender: RemoteAgentSender): void;
  handleRequest(request: {
    type: string;
    payload: unknown;
    sourceInstanceId: string;
  }): Promise<unknown>;
  onDisconnected?(): Promise<void> | void;
  dispose?(): Promise<void> | void;
}

export interface RemoteAgentSender {
  sendRequest<T = unknown>(type: string, payload: unknown, options?: { timeoutMs?: number }): Promise<T>;
  sendEvent(type: string, payload: unknown, onFlush?: (error?: Error) => void): void;
}

export interface RemoteAgentBridgeOptions {
  host?: RemoteAgentHost;
  getSender?: () => RemoteAgentSender | null;
  requestTimeoutMs?: number;
}

export type RemoteEventListener = (payload: RemoteSessionEventPayload) => void;
export type RemoteReverseCallListener = (payload: RemoteExecCallPayload) => Promise<unknown>;

/**
 * Pure Relay frame bridge for both roles:
 * - B: inbound remoteSession* -> injected host; host reverse calls/events -> Hub.
 * - A: outbound remoteSession* -> Hub; inbound remoteExecCall/events -> client.
 */
export class RemoteAgentBridge {
  private readonly options: RemoteAgentBridgeOptions;
  private readonly leases = new Set<string>();
  private readonly eventListeners = new Set<RemoteEventListener>();
  private readonly reverseListeners = new Set<RemoteReverseCallListener>();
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
    if (envelope.type === MSG.remoteExecCall) {
      const parsed = parseRemoteExecCallPayload(envelope.payload);
      if (!parsed) {
        respond(errorPayload("invalid-payload", `${MSG.remoteExecCall}: malformed payload`));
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
          for (const listener of this.reverseListeners) result = await listener(parsed);
          respond(result);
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
    this.leases.add(parsed.leaseId);
    void (async () => {
      try {
        respond(await host.handleRequest({
          type: envelope.type,
          payload: parsed,
          sourceInstanceId: parsed.sourceInstanceId ?? "",
        }));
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
    if (envelope.type !== MSG.remoteSessionEvent) return false;
    const payload = envelope.payload as RemoteSessionEventPayload | undefined;
    if (!payload || typeof payload.leaseId !== "string") return true;
    for (const listener of this.eventListeners) listener(payload);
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
    const result = await this.requireSender().sendRequest(MSG.remoteExecCall, payload, {
      timeoutMs: this.options.requestTimeoutMs ?? 120_000,
    });
    if (isErrorPayload(result)) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result;
  }

  sendRemoteEvent(payload: RemoteSessionEventPayload): void {
    this.leases.add(payload.leaseId);
    this.requireSender().sendEvent(MSG.remoteSessionEvent, payload);
  }

  onEvent(listener: RemoteEventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onReverseCall(listener: RemoteReverseCallListener): () => void {
    this.reverseListeners.add(listener);
    return () => this.reverseListeners.delete(listener);
  }

  /** Socket reconnect/stop: notify local runs, then reclaim every host lease. */
  async handleDisconnected(): Promise<void> {
    for (const leaseId of [...this.leases]) {
      const event: RemoteSessionEventPayload = {
        leaseId,
        runId: "hub",
        seq: 0,
        event: { type: "closed", reason: "peer-offline" },
      };
      for (const listener of this.eventListeners) listener(event);
    }
    this.leases.clear();
    await this.options.host?.onDisconnected?.();
  }

  async dispose(): Promise<void> {
    await this.handleDisconnected();
    this.eventListeners.clear();
    this.reverseListeners.clear();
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
