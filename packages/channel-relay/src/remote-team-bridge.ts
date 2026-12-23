import {
  TEAM_TUNNEL,
  isAllowedTeamRemoteMethod,
  isTeamTunnelPayloadWithinLimit,
  validateTeamCallPayload,
  validateTeamEventPayload,
  validateTeamLinkClosedPayload,
  validateTeamOpenPayload,
  type TeamCallInput,
  type TeamEventInput,
  type TeamOpenLinkInput,
  type TeamRemoteEventRequest,
  type TeamRemoteHost,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteSender,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import {
  errorPayload,
  isErrorPayload,
  type RelayEnvelope,
} from "./tunnel.js";

export interface RemoteTeamBridgeOptions {
  host?: TeamRemoteHost;
  enabled?: boolean;
  getSender?: () => TeamRemoteSender | null;
  requestTimeoutMs?: number;
}

export type TeamRemoteEventListener = (event: TeamRemoteEventRequest) => void;
export type TeamRemoteLinkClosedListener = (event: TeamRemoteLinkClosedEvent) => void;

interface LocalTeamLink {
  role: "source" | "target";
  peerInstanceId?: string;
  leadThreadId?: string;
}

function codedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message || code) as Error & { code: string };
  error.code = code;
  return error;
}

function errorFromThrown(error: unknown, fallbackCode: string): ErrorPayloadLike {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : fallbackCode;
  return errorPayload(code, error instanceof Error ? error.message : String(error));
}

type ErrorPayloadLike = ReturnType<typeof errorPayload>;

/**
 * Pure Relay frame bridge for the same-account team narrow link.
 *
 * - Outbound: openLink/call/sendEvent travel upward through the authenticated
 *   RelayClient; inbound remote team requests/events dispatch to the injected
 *   TeamRemoteHost and transport listeners.
 * - The Hub owns link authorization and sourceInstanceId stamping; this bridge
 *   still enforces the method allow-list and payload cap before sending and
 *   fails closed when no host is injected.
 */
export class RemoteTeamBridge implements TeamRemoteTransport {
  private readonly options: RemoteTeamBridgeOptions;
  private readonly enabled: boolean;
  private readonly links = new Map<string, LocalTeamLink>();
  private readonly eventListeners = new Set<TeamRemoteEventListener>();
  private readonly linkClosedListeners = new Set<TeamRemoteLinkClosedListener>();
  private readonly disconnectListeners = new Set<() => void>();
  private boundSender: TeamRemoteSender | null = null;

  constructor(options: RemoteTeamBridgeOptions = {}) {
    this.options = options;
    this.enabled = options.enabled ?? true;
  }

  bindSender(sender: TeamRemoteSender): void {
    this.boundSender = sender;
    this.options.host?.setSender?.(sender);
  }

  /** Returns true when the frame belongs to the team narrow link. */
  handleRequest(envelope: RelayEnvelope, respond: (payload: unknown) => void): boolean {
    if (envelope.type === TEAM_TUNNEL.TEAM_OPEN) {
      if (!this.enabled) {
        respond(errorPayload("team-remote-disabled", "Remote team link is disabled on this instance"));
        return true;
      }
      const parsed = validateTeamOpenPayload(envelope.payload);
      if (!parsed || !parsed.sourceInstanceId) {
        respond(errorPayload("invalid-payload", `${TEAM_TUNNEL.TEAM_OPEN}: malformed payload`));
        return true;
      }
      const host = this.options.host;
      if (!host || typeof host.handleOpen !== "function") {
        respond(errorPayload("team-remote-disabled", "Remote team host is not enabled on this instance"));
        return true;
      }
      void (async () => {
        try {
          const result = await host.handleOpen!({
            linkId: parsed.linkId,
            leadThreadId: parsed.leadThreadId,
            sourceInstanceId: parsed.sourceInstanceId!,
            ...(parsed.sourceCoreVersion ? { sourceCoreVersion: parsed.sourceCoreVersion } : {}),
            ...(parsed.targetInstanceId ? { targetInstanceId: parsed.targetInstanceId } : {}),
          });
          if (isErrorPayload(result)) {
            respond(result);
            return;
          }
          this.links.set(parsed.linkId, {
            role: "target",
            peerInstanceId: parsed.sourceInstanceId,
            leadThreadId: parsed.leadThreadId,
          });
          respond(result === undefined ? { ok: true } : result);
        } catch (error) {
          respond(errorFromThrown(error, "team-remote-failed"));
        }
      })();
      return true;
    }

    if (envelope.type === TEAM_TUNNEL.TEAM_CALL) {
      if (!this.enabled) {
        respond(errorPayload("team-remote-disabled", "Remote team link is disabled on this instance"));
        return true;
      }
      const parsed = validateTeamCallPayload(envelope.payload);
      if (!parsed) {
        const candidate = envelope.payload && typeof envelope.payload === "object"
          ? envelope.payload as Record<string, unknown>
          : null;
        if (candidate && typeof candidate.method === "string" && "payload" in candidate
          && !isTeamTunnelPayloadWithinLimit(candidate.payload)) {
          if (!isAllowedTeamRemoteMethod(candidate.method)) {
            respond(errorPayload("team-remote-method-denied", `team remote method is not allowed: ${candidate.method}`));
            return true;
          }
          respond(errorPayload("team-remote-payload-too-large", "team remote call payload exceeds the size limit"));
          return true;
        }
        respond(errorPayload("invalid-payload", `${TEAM_TUNNEL.TEAM_CALL}: malformed payload`));
        return true;
      }
      if (!parsed.sourceInstanceId) {
        respond(errorPayload("invalid-payload", `${TEAM_TUNNEL.TEAM_CALL}: malformed payload`));
        return true;
      }
      if (!isAllowedTeamRemoteMethod(parsed.method)) {
        respond(errorPayload("team-remote-method-denied", `team remote method is not allowed: ${parsed.method}`));
        return true;
      }
      const host = this.options.host;
      if (!host || typeof host.handleCall !== "function") {
        respond(errorPayload("team-remote-disabled", "Remote team host is not enabled on this instance"));
        return true;
      }
      void (async () => {
        try {
          const result = await host.handleCall!({
            linkId: parsed.linkId,
            method: parsed.method as Parameters<NonNullable<TeamRemoteHost["handleCall"]>>[0]["method"],
            payload: parsed.payload,
            sourceInstanceId: parsed.sourceInstanceId!,
          });
          respond(result === undefined ? { ok: true } : result);
        } catch (error) {
          respond(errorFromThrown(error, "team-remote-failed"));
        }
      })();
      return true;
    }

    return false;
  }

  handleEvent(envelope: RelayEnvelope): boolean {
    if (envelope.type === TEAM_TUNNEL.TEAM_EVENT) {
      if (!this.enabled) return true;
      const parsed = validateTeamEventPayload(envelope.payload);
      if (!parsed || !parsed.sourceInstanceId) return true;
      const request: TeamRemoteEventRequest = {
        linkId: parsed.linkId,
        event: parsed.event,
        payload: parsed.payload,
        sourceInstanceId: parsed.sourceInstanceId,
      };
      for (const listener of [...this.eventListeners]) {
        try {
          listener(request);
        } catch {
          // A broken listener must not take down the relay socket.
        }
      }
      const host = this.options.host;
      if (host && typeof host.handleEvent === "function") {
        try {
          void Promise.resolve(host.handleEvent(request)).catch(() => {});
        } catch {
          // Host event handlers are best-effort; Hub/outbox reconcile owns retry.
        }
      }
      return true;
    }

    if (envelope.type === TEAM_TUNNEL.TEAM_LINK_CLOSED) {
      if (!this.enabled) return true;
      const parsed = validateTeamLinkClosedPayload(envelope.payload);
      if (!parsed) return true;
      this.links.delete(parsed.linkId);
      this.notifyLinkClosed({ linkId: parsed.linkId, reason: parsed.reason });
      return true;
    }

    return false;
  }

  async openLink(input: TeamOpenLinkInput): Promise<unknown> {
    if (!this.enabled) throw codedError("team-remote-disabled", "Remote team link is disabled on this instance");
    const payload = {
      linkId: input.linkId,
      leadThreadId: input.leadThreadId,
      targetInstanceId: input.targetInstanceId,
      ...(input.sourceCoreVersion !== undefined ? { sourceCoreVersion: input.sourceCoreVersion } : {}),
    };
    if (!validateTeamOpenPayload(payload)) {
      throw codedError("invalid-payload", `${TEAM_TUNNEL.TEAM_OPEN}: malformed payload`);
    }
    const sender = this.requireSender();
    const result = await sender.sendRequest(TEAM_TUNNEL.TEAM_OPEN, payload, {
      timeoutMs: this.options.requestTimeoutMs ?? 30_000,
    });
    if (isErrorPayload(result)) throw codedError(result.error.code, result.error.message);
    this.links.set(input.linkId, {
      role: "source",
      peerInstanceId: input.targetInstanceId,
      leadThreadId: input.leadThreadId,
    });
    return result;
  }

  async call<T = unknown>(input: TeamCallInput): Promise<T> {
    if (!this.enabled) throw codedError("team-remote-disabled", "Remote team link is disabled on this instance");
    if (!isAllowedTeamRemoteMethod(input.method)) {
      throw codedError("team-remote-method-denied", `team remote method is not allowed: ${String(input.method)}`);
    }
    if (!isTeamTunnelPayloadWithinLimit(input.payload)) {
      throw codedError("team-remote-payload-too-large", "team remote call payload exceeds the size limit");
    }
    const payload = {
      linkId: input.linkId,
      method: input.method,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
    };
    if (!validateTeamCallPayload(payload)) {
      throw codedError("invalid-payload", `${TEAM_TUNNEL.TEAM_CALL}: malformed payload`);
    }
    const sender = this.requireSender();
    const result = await sender.sendRequest(TEAM_TUNNEL.TEAM_CALL, payload, {
      timeoutMs: this.options.requestTimeoutMs ?? 30_000,
    });
    if (isErrorPayload(result)) throw codedError(result.error.code, result.error.message);
    return result as T;
  }

  sendEvent(input: TeamEventInput): void {
    if (!this.enabled) throw codedError("team-remote-disabled", "Remote team link is disabled on this instance");
    if (!isTeamTunnelPayloadWithinLimit(input.payload)) {
      throw codedError("team-remote-payload-too-large", "team remote event payload exceeds the size limit");
    }
    const payload = {
      linkId: input.linkId,
      event: input.event,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
    };
    if (!validateTeamEventPayload(payload)) {
      throw codedError("invalid-payload", `${TEAM_TUNNEL.TEAM_EVENT}: malformed payload`);
    }
    const sender = this.requireSender();
    if (sender.isReady && !sender.isReady()) throw codedError("relay-offline", "relay-offline");
    sender.sendEvent(TEAM_TUNNEL.TEAM_EVENT, payload);
  }

  onEvent(listener: TeamRemoteEventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onLinkClosed(listener: TeamRemoteLinkClosedListener): () => void {
    this.linkClosedListeners.add(listener);
    return () => this.linkClosedListeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  isConnected(): boolean {
    const sender = this.boundSender ?? this.options.getSender?.();
    if (!sender) return false;
    return sender.isReady ? sender.isReady() : true;
  }

  /** Socket reconnect/stop: clear local link state and notify upper layers. */
  async handleDisconnected(): Promise<void> {
    const linkIds = [...this.links.keys()];
    this.links.clear();
    for (const listener of [...this.disconnectListeners]) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
    for (const linkId of linkIds) {
      this.notifyLinkClosed({ linkId, reason: "disconnected" });
    }
    await this.options.host?.onDisconnected?.();
  }

  async dispose(): Promise<void> {
    await this.handleDisconnected();
    this.eventListeners.clear();
    this.linkClosedListeners.clear();
    this.disconnectListeners.clear();
    await this.options.host?.dispose?.();
  }

  activeLinks(): number {
    return this.links.size;
  }

  private notifyLinkClosed(event: TeamRemoteLinkClosedEvent): void {
    for (const listener of [...this.linkClosedListeners]) {
      try {
        listener(event);
      } catch {
        // ignore
      }
    }
    const host = this.options.host;
    if (host && typeof host.onLinkClosed === "function") {
      try {
        void Promise.resolve(host.onLinkClosed(event)).catch(() => {});
      } catch {
        // ignore
      }
    }
  }

  private requireSender(): TeamRemoteSender {
    const sender = this.boundSender ?? this.options.getSender?.();
    if (!sender) throw codedError("relay-offline", "relay-offline");
    return sender;
  }
}
