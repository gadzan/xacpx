import {
  REMOTE_SESSION_LEASE_TTL_MS,
  REMOTE_SESSION_MAX_LEASES,
  TEAM_LINK_IDLE_TTL_MS,
  TEAM_LINK_MAX_LINKS,
  TEAM_REMOTE_CAPABILITY,
  TEAM_TUNNEL,
  isAllowedTeamRemoteMethod,
  isTeamTunnelPayloadWithinLimit,
  isRemoteSessionRequestType,
  parseRemoteExecCallPayload,
  parseRemoteSessionEventPayload,
  parseRemoteSessionPayload,
  validateTeamCallPayload,
  validateTeamEventPayload,
  validateTeamOpenPayload,
  type RemoteModelCatalogReadPayload,
  type RemoteSessionEventPayload,
  type RemoteSessionRequestPayload,
} from "@ganglion/xacpx-relay-protocol";

import type { AccountStore } from "../stores/accounts.js";
import type { InstanceStore } from "../stores/instances.js";
import { createNoopRelayLogger, type RelayLogger } from "../logging.js";
import { startHeartbeat } from "./heartbeat.js";
import {
  RELAY_PROTOCOL_VERSION,
  TUNNEL,
  decodeEnvelope,
  encodeEnvelope,
  errorPayload,
  isErrorPayload,
  type RelayEnvelope,
} from "./protocol.js";

/** Single authoritative default for the gateway RPC timeout, shared by the server layer. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
export const REQUEST_RESPONSE_RESERVE_MS = 15_000;
const TEAM_REQUEST_TIMEOUT_MS = 15_000;

export interface GatewaySocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  terminate?(): void;
  on(event: "message", listener: (data: unknown) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "pong", listener: () => void): unknown;
}

export interface InstanceGatewayDeps {
  instances: Pick<
    InstanceStore,
    "redeemPairingToken" | "registerInstanceForAccount" | "verifyCredential" | "touch"
  > & {
    /** Optional ownership lookup so an offline target never leaks another account's existence. */
    getOwned?: (instanceId: string, accountId: string) => unknown;
  };
  accounts: Pick<AccountStore, "resolveLoginToken">;
  requestTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  onEvent?: (instanceId: string, accountId: string, envelope: RelayEnvelope) => void;
  onStatusChange?: (instanceId: string, accountId: string, online: boolean, capabilities: string[]) => void;
  /** Test seam: swallow one matching response to exercise retry paths. */
  dropRequestResponse?: (instanceId: string, type: string, payload: unknown) => boolean;
  /** Injectable clock for team-link TTL tests; defaults to Date.now. */
  now?: () => number;
  logger?: RelayLogger;
}

interface PendingRequest {
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  instanceId: string;
  socket: GatewaySocket;
  type: string;
}

interface RemoteLease {
  sourceInstanceId: string;
  targetInstanceId: string;
  accountId: string;
  createdAt: number;
}

interface TeamLink {
  sourceInstanceId: string;
  targetInstanceId: string;
  accountId: string;
  createdAt: number;
  lastUsedAt: number;
}

interface PendingTeamOpen {
  sourceInstanceId: string;
  targetInstanceId: string;
  accountId: string;
  sourceSocket: GatewaySocket;
}

interface ConnectionState {
  socket: GatewaySocket;
  accountId: string;
  capabilities: string[];
}

const REMOTE_REQUEST_TYPES = new Set<string>([
  TUNNEL.remoteSessionOpen,
  TUNNEL.remoteSessionPrompt,
  TUNNEL.remoteSessionCancel,
  TUNNEL.remoteSessionClose,
  TUNNEL.remoteSessionSetModel,
  TUNNEL.remoteSessionSetEffort,
  TUNNEL.remoteModelCatalogRead,
  TUNNEL.remoteAgentsList,
  TUNNEL.remoteSessionNativeHistory,
]);

export class InstanceGateway {
  private readonly connections = new Map<string, ConnectionState>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly remoteLeases = new Map<string, RemoteLease>();
  private readonly teamLinks = new Map<string, TeamLink>();
  private readonly pendingTeamOpens = new Map<string, PendingTeamOpen>();
  private readonly logger: RelayLogger;
  private readonly now: () => number;
  private seq = 0;

  constructor(private readonly deps: InstanceGatewayDeps) {
    this.logger = deps.logger ?? createNoopRelayLogger();
    this.now = deps.now ?? (() => Date.now());
  }

  isOnline(instanceId: string): boolean {
    return this.connections.has(instanceId);
  }

  /**
   * Public read-only activity counts for the idle auto-update gate
   * (Wave 29 phase 3). Counts only — never the maps themselves.
   * `pending` = in-flight forwarded RPCs awaiting a response;
   * `remoteLeases` = live cross-instance session leases (expired pruned).
   */
  activityCounts(): { pending: number; remoteLeases: number } {
    this.pruneRemoteLeases();
    this.pruneTeamLinks();
    return { pending: this.pending.size, remoteLeases: this.remoteLeases.size };
  }

  handleConnection(socket: GatewaySocket): void {
    let authed: { instanceId: string; accountId: string } | null = null;
    startHeartbeat(socket, this.deps.heartbeatIntervalMs, undefined, this.logger);

    socket.on("message", (data) => {
      try {
        this.handleMessage(socket, data, authed, (identity) => {
          authed = identity;
        });
      } catch (err) {
        this.logger.error("relay.instance.message_failed", "message handling failed", { error: String(err) });
      }
    });

    socket.on("close", () => {
      if (!authed) return;
      const current = this.connections.get(authed.instanceId);
      if (current?.socket !== socket) return;
      this.dropConnection(authed.instanceId, authed.accountId);
    });
  }

  private dropConnection(instanceId: string, accountId: string): void {
    const connection = this.connections.get(instanceId);
    this.connections.delete(instanceId);
    this.dropRemoteLeasesForInstance(instanceId);
    this.dropTeamStateForInstance(instanceId);
    this.deps.onStatusChange?.(instanceId, accountId, false, connection?.capabilities ?? []);
    this.logger.info("relay.instance.offline", "instance disconnected", { instanceId, accountId });
  }

  private handleMessage(
    socket: GatewaySocket,
    data: unknown,
    authed: { instanceId: string; accountId: string } | null,
    setAuthed: (identity: { instanceId: string; accountId: string }) => void,
  ): void {
    const decoded = decodeEnvelope(String(data));
    if (!decoded.ok) {
      socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION,
        kind: "event",
        type: "relay.protocol-error",
        payload: errorPayload(decoded.error, decoded.detail ?? "invalid envelope"),
      }));
      if (!authed) socket.close(4400, decoded.error);
      return;
    }
    const envelope = decoded.envelope;

    if (!authed) {
      const identity = this.handleHandshake(socket, envelope);
      if (!identity) return;
      setAuthed(identity);
      const existing = this.connections.get(identity.instanceId);
      this.connections.set(identity.instanceId, {
        socket,
        accountId: identity.accountId,
        capabilities: identity.capabilities,
      });
      if (existing && existing.socket !== socket) {
        this.rejectPendingForSocket(existing.socket, "instance-reconnected");
        this.dropTeamStateForInstance(identity.instanceId);
        try {
          existing.socket.close(4409, "superseded");
        } catch (err) {
          this.logger.error("relay.instance.superseded_close_failed", "closing superseded instance socket failed", {
            error: String(err),
          });
        }
      }
      this.deps.onStatusChange?.(identity.instanceId, identity.accountId, true, identity.capabilities);
      this.logger.info("relay.instance.online", "instance connected", identity);
      return;
    }

    const current = this.connections.get(authed.instanceId);
    if (current?.socket !== socket) return;

    if (envelope.kind === "res" && envelope.id) {
      const waiting = this.pending.get(envelope.id);
      if (!waiting
        || waiting.instanceId !== authed.instanceId
        || waiting.socket !== socket
        || waiting.type !== envelope.type) {
        this.logger.warn("relay.instance.response_mismatch", "dropped RPC response that does not match its request", {
          instanceId: authed.instanceId,
          envelopeType: envelope.type,
        });
        return;
      }
      if (this.deps.dropRequestResponse?.(authed.instanceId, envelope.type, envelope.payload)) {
        clearTimeout(waiting.timer);
        this.pending.delete(envelope.id);
        waiting.reject(new Error("timeout"));
        return;
      }
      clearTimeout(waiting.timer);
      this.pending.delete(envelope.id);
      waiting.resolve(envelope.payload);
      return;
    }

    if (envelope.kind === "event") {
      this.deps.instances.touch(authed.instanceId);
      if (this.handleRemoteReverseEvent(authed, envelope.type, envelope.payload)) return;
      this.deps.onEvent?.(authed.instanceId, authed.accountId, envelope);
      return;
    }

    if (envelope.kind === "req" && envelope.id) {
      const respond = (payload: unknown) => {
        if (socket === null) return;
        socket.send(encodeEnvelope({
          protocolVersion: RELAY_PROTOCOL_VERSION,
          kind: "res",
          id: envelope.id,
          type: envelope.type,
          payload,
        }));
      };
      if (this.handleRemoteRequest(authed, envelope.type, envelope.payload, respond)) return;
      respond(errorPayload("unknown-request", `unsupported request type: ${envelope.type}`));
    }
  }

  private handleRemoteRequest(
    authed: { instanceId: string; accountId: string },
    type: string,
    payload: unknown,
    respond: (payload: unknown) => void,
  ): boolean {
    if (this.handleTeamRequest(authed, type, payload, respond)) return true;
    if (type === TUNNEL.remoteExecCall) {
      const parsed = parseRemoteExecCallPayload(payload);
      if (!parsed) {
        respond(errorPayload("invalid-payload", `${type}: malformed payload`));
        return true;
      }
      const lease = this.authorizedRemoteLease(authed, parsed.leaseId, "target");
      if (!lease) {
        respond(errorPayload("DELIVERY_DENIED", "Reverse execution lease is not owned by this instance"));
        return true;
      }
      if (!this.remotePeerOnline(lease.sourceInstanceId, lease.accountId)) {
        respond(errorPayload("TARGET_OFFLINE", `Remote control instance ${lease.sourceInstanceId} is offline`));
        return true;
      }
      this.sendRequest(lease.sourceInstanceId, TUNNEL.remoteExecCall, parsed)
        .then(respond)
        .catch((error) => respond(this.failurePayload(error)));
      return true;
    }

    if (!REMOTE_REQUEST_TYPES.has(type)) return false;
    const parsed = parseRemoteSessionPayload(type as never, payload);
    if (!parsed) {
      respond(errorPayload("invalid-payload", `${type}: malformed payload`));
      return true;
    }
    const target = this.connections.get(parsed.targetInstanceId);
    if (!target) {
      respond(errorPayload("TARGET_OFFLINE", `Remote execution instance ${parsed.targetInstanceId} is offline`));
      return true;
    }
    if (target.accountId !== authed.accountId) {
      respond(errorPayload("DELIVERY_DENIED", "Remote execution target belongs to another account"));
      return true;
    }

    const forwarded = { ...parsed, sourceInstanceId: authed.instanceId } as RemoteSessionRequestPayload;
    const leaseParsed = parsed as Extract<RemoteSessionRequestPayload, { leaseId: string }>;

    if (type === TUNNEL.remoteSessionOpen) {
      this.pruneRemoteLeases();
      const existing = this.remoteLeases.get(leaseParsed.leaseId);
      if (existing && (existing.sourceInstanceId !== authed.instanceId
        || existing.targetInstanceId !== parsed.targetInstanceId
        || existing.accountId !== authed.accountId)) {
        respond(errorPayload("DELIVERY_DENIED", "Remote leaseId is already bound to different identities"));
        return true;
      }
      if (!existing && this.remoteLeases.size >= REMOTE_SESSION_MAX_LEASES) {
        respond(errorPayload("DELIVERY_DENIED", "Remote session lease capacity reached"));
        return true;
      }
      this.remoteLeases.set(leaseParsed.leaseId, {
        sourceInstanceId: authed.instanceId,
        targetInstanceId: parsed.targetInstanceId,
        accountId: authed.accountId,
        createdAt: Date.now(),
      });
      this.sendRequest(parsed.targetInstanceId, type, forwarded)
        .then((result) => {
          if (!existing && isErrorPayload(result)) this.remoteLeases.delete(leaseParsed.leaseId);
          respond(result);
        })
        .catch((error) => respond(this.failurePayload(error)));
      return true;
    }

    if (type === TUNNEL.remoteAgentsList
      || (type === TUNNEL.remoteModelCatalogRead && (parsed as RemoteModelCatalogReadPayload).probe === true)) {
      this.sendRequest(parsed.targetInstanceId, type, forwarded)
        .then(respond)
        .catch((error) => respond(this.failurePayload(error)));
      return true;
    }

    const lease = this.authorizedRemoteLease(authed, leaseParsed.leaseId, "source");
    if (!lease || lease.targetInstanceId !== parsed.targetInstanceId) {
      respond(errorPayload("DELIVERY_DENIED", "No remote session lease matches this source and target"));
      return true;
    }
    if (!this.remotePeerOnline(parsed.targetInstanceId, authed.accountId)) {
      respond(errorPayload("TARGET_OFFLINE", `Remote execution instance ${parsed.targetInstanceId} is offline`));
      return true;
    }
    this.sendRequest(parsed.targetInstanceId, type, forwarded)
      .then((result) => {
        if (type === TUNNEL.remoteSessionClose
          && !isErrorPayload(result)
          && (result as { ok?: unknown } | null)?.ok === true) {
          this.remoteLeases.delete(leaseParsed.leaseId);
        }
        respond(result);
      })
      .catch((error) => respond(this.failurePayload(error)));
    return true;
  }

  private handleRemoteReverseEvent(
    authed: { instanceId: string; accountId: string },
    type: string,
    payload: unknown,
  ): boolean {
    if (type === TEAM_TUNNEL.TEAM_EVENT) {
      const parsed = validateTeamEventPayload(payload);
      if (!parsed) return true;
      this.pruneTeamLinks();
      const link = this.teamLinks.get(parsed.linkId);
      if (!link
        || link.accountId !== authed.accountId
        || (authed.instanceId !== link.sourceInstanceId && authed.instanceId !== link.targetInstanceId)) {
        this.logger.warn("relay.team.event_denied", "dropped unauthorized remote team event", {
          instanceId: authed.instanceId,
          linkId: parsed.linkId,
        });
        return true;
      }
      const peer = authed.instanceId === link.sourceInstanceId ? link.targetInstanceId : link.sourceInstanceId;
      if (!this.remotePeerOnline(peer, link.accountId)) return true;
      link.lastUsedAt = this.now();
      this.sendEvent(peer, TEAM_TUNNEL.TEAM_EVENT, {
        linkId: parsed.linkId,
        event: parsed.event,
        ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
        sourceInstanceId: authed.instanceId,
      });
      return true;
    }
    if (type === TEAM_TUNNEL.TEAM_LINK_CLOSED) return true;
    if (type !== TUNNEL.remoteExecCall && type !== TUNNEL.remoteSessionEvent) return false;
    if (type === TUNNEL.remoteExecCall) {
      const parsed = parseRemoteExecCallPayload(payload);
      if (!parsed) return true;
      const lease = this.authorizedRemoteLease(authed, parsed.leaseId, "target");
      if (!lease || !this.remotePeerOnline(lease.sourceInstanceId, lease.accountId)) return true;
      this.sendEvent(lease.sourceInstanceId, TUNNEL.remoteExecCall, parsed);
      return true;
    }
    const parsed = parseRemoteSessionEventPayload(payload);
    if (!parsed) return true;
    const lease = this.authorizedRemoteLease(authed, parsed.leaseId, "target");
    if (!lease || !this.remotePeerOnline(lease.sourceInstanceId, lease.accountId)) {
      this.logger.warn("relay.remote.event_denied", "dropped unauthorized remote session event", {
        instanceId: authed.instanceId,
        leaseId: parsed.leaseId,
      });
      return true;
    }
    this.sendEvent(lease.sourceInstanceId, TUNNEL.remoteSessionEvent, parsed);
    return true;
  }

  private handleTeamRequest(
    authed: { instanceId: string; accountId: string },
    type: string,
    payload: unknown,
    respond: (payload: unknown) => void,
  ): boolean {
    if (type === TEAM_TUNNEL.TEAM_OPEN) {
      const parsed = validateTeamOpenPayload(payload);
      const targetInstanceId = parsed?.targetInstanceId;
      if (!parsed || !targetInstanceId) {
        respond(errorPayload("invalid-payload", `${type}: malformed payload`));
        return true;
      }
      const sourceInstanceId = authed.instanceId;
      const accountId = authed.accountId;
      const sourceSocket = this.connections.get(sourceInstanceId)?.socket;
      if (!sourceSocket) {
        respond(errorPayload("DELIVERY_DENIED", "Target instance unavailable"));
        return true;
      }
      if (targetInstanceId === sourceInstanceId) {
        respond(errorPayload("DELIVERY_DENIED", "Team link target must be another instance"));
        return true;
      }
      const target = this.connections.get(targetInstanceId);
      if (!target) {
        const owned = typeof this.deps.instances.getOwned === "function"
          ? this.deps.instances.getOwned(targetInstanceId, accountId)
          : undefined;
        if (owned) {
          respond(errorPayload("TARGET_OFFLINE", "Remote team instance is offline"));
          return true;
        }
        respond(errorPayload("DELIVERY_DENIED", "Target instance unavailable"));
        return true;
      }
      if (target.accountId !== accountId) {
        respond(errorPayload("DELIVERY_DENIED", "Target instance unavailable"));
        return true;
      }
      if (!target.capabilities.includes(TEAM_REMOTE_CAPABILITY)) {
        respond(errorPayload("team-remote-unsupported", "Remote team capability is not enabled on the target instance"));
        return true;
      }
      this.pruneTeamLinks();
      const existing = this.teamLinks.get(parsed.linkId);
      if (existing && (existing.sourceInstanceId !== sourceInstanceId
        || existing.targetInstanceId !== targetInstanceId
        || existing.accountId !== accountId)) {
        respond(errorPayload("DELIVERY_DENIED", "Team linkId is already bound to different identities"));
        return true;
      }
      const pending = this.pendingTeamOpens.get(parsed.linkId);
      if (pending) {
        if (pending.sourceInstanceId !== sourceInstanceId
          || pending.targetInstanceId !== targetInstanceId
          || pending.accountId !== accountId) {
          respond(errorPayload("DELIVERY_DENIED", "Team linkId is already bound to different identities"));
        } else {
          respond(errorPayload("DELIVERY_DENIED", "Team link open already in progress"));
        }
        return true;
      }
      if (!existing && this.teamLinks.size + this.pendingTeamOpens.size >= TEAM_LINK_MAX_LINKS) {
        respond(errorPayload("DELIVERY_DENIED", "Team link capacity reached"));
        return true;
      }
      const pendingEntry: PendingTeamOpen = {
        sourceInstanceId,
        targetInstanceId,
        accountId,
        sourceSocket,
      };
      this.pendingTeamOpens.set(parsed.linkId, pendingEntry);
      const forwarded = {
        linkId: parsed.linkId,
        leadThreadId: parsed.leadThreadId,
        sourceInstanceId,
        ...(parsed.sourceCoreVersion ? { sourceCoreVersion: parsed.sourceCoreVersion } : {}),
      };
      this.sendRequest(targetInstanceId, type, forwarded, { timeoutMs: TEAM_REQUEST_TIMEOUT_MS })
        .then((result) => {
          if (this.pendingTeamOpens.get(parsed.linkId) === pendingEntry) {
            this.pendingTeamOpens.delete(parsed.linkId);
          }
          if (isErrorPayload(result)) {
            respond(result);
            return;
          }
          const now = this.now();
          const sourceNow = this.connections.get(sourceInstanceId);
          const targetNow = this.connections.get(targetInstanceId);
          const sourceStillCurrent = sourceNow?.socket === sourceSocket && sourceNow.accountId === accountId;
          const targetStillOnline = targetNow?.accountId === accountId;
          if (!sourceStillCurrent || !targetStillOnline) {
            if (targetStillOnline && !this.teamLinks.has(parsed.linkId) && !this.pendingTeamOpens.has(parsed.linkId)) {
              this.sendEvent(targetInstanceId, TEAM_TUNNEL.TEAM_LINK_CLOSED, {
                linkId: parsed.linkId,
                reason: "peer_disconnected",
              });
            }
            respond(sourceStillCurrent
              ? errorPayload("TARGET_OFFLINE", "Remote team instance is offline")
              : errorPayload("DELIVERY_DENIED", "Target instance unavailable"));
            return;
          }
          const current = this.teamLinks.get(parsed.linkId);
          if (current && (current.sourceInstanceId !== sourceInstanceId
            || current.targetInstanceId !== targetInstanceId
            || current.accountId !== accountId)) {
            if (!this.pendingTeamOpens.has(parsed.linkId)) {
              this.sendEvent(targetInstanceId, TEAM_TUNNEL.TEAM_LINK_CLOSED, {
                linkId: parsed.linkId,
                reason: "peer_disconnected",
              });
            }
            respond(errorPayload("DELIVERY_DENIED", "Team linkId is already bound to different identities"));
            return;
          }
          const newerPending = this.pendingTeamOpens.get(parsed.linkId);
          if (newerPending && newerPending !== pendingEntry) {
            respond(errorPayload("DELIVERY_DENIED", "Team link open was superseded"));
            return;
          }
          this.teamLinks.set(parsed.linkId, {
            sourceInstanceId,
            targetInstanceId,
            accountId,
            createdAt: existing?.createdAt ?? now,
            lastUsedAt: now,
          });
          respond(result);
        })
        .catch((error) => respond(this.teamFailurePayload(error)))
        .finally(() => {
          if (this.pendingTeamOpens.get(parsed.linkId) === pendingEntry) {
            this.pendingTeamOpens.delete(parsed.linkId);
          }
        });
      return true;
    }

    if (type === TEAM_TUNNEL.TEAM_CALL) {
      const parsed = validateTeamCallPayload(payload);
      if (!parsed) {
        const candidate = payload && typeof payload === "object"
          ? payload as Record<string, unknown>
          : null;
        if (candidate && typeof candidate.linkId === "string" && typeof candidate.method === "string"
          && "payload" in candidate && !isTeamTunnelPayloadWithinLimit(candidate.payload)) {
          this.pruneTeamLinks();
          const link = this.teamLinks.get(candidate.linkId);
          if (!link
            || link.accountId !== authed.accountId
            || (authed.instanceId !== link.sourceInstanceId && authed.instanceId !== link.targetInstanceId)) {
            respond(errorPayload("DELIVERY_DENIED", "Team link is not owned by this instance"));
            return true;
          }
          if (!isAllowedTeamRemoteMethod(candidate.method)) {
            respond(errorPayload("team-remote-method-denied", `team remote method is not allowed: ${candidate.method}`));
            return true;
          }
          respond(errorPayload("team-remote-payload-too-large", "Team remote call payload exceeds the size limit"));
          return true;
        }
        respond(errorPayload("invalid-payload", `${type}: malformed payload`));
        return true;
      }
      this.pruneTeamLinks();
      const link = this.teamLinks.get(parsed.linkId);
      if (!link
        || link.accountId !== authed.accountId
        || (authed.instanceId !== link.sourceInstanceId && authed.instanceId !== link.targetInstanceId)) {
        respond(errorPayload("DELIVERY_DENIED", "Team link is not owned by this instance"));
        return true;
      }
      if (!isAllowedTeamRemoteMethod(parsed.method)) {
        respond(errorPayload("team-remote-method-denied", `team remote method is not allowed: ${parsed.method}`));
        return true;
      }
      const peer = authed.instanceId === link.sourceInstanceId ? link.targetInstanceId : link.sourceInstanceId;
      if (!this.remotePeerOnline(peer, link.accountId)) {
        respond(errorPayload("TARGET_OFFLINE", `Remote team instance ${peer} is offline`));
        return true;
      }
      link.lastUsedAt = this.now();
      const forwarded = {
        linkId: parsed.linkId,
        method: parsed.method,
        ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
        sourceInstanceId: authed.instanceId,
      };
      this.sendRequest(peer, type, forwarded, { timeoutMs: TEAM_REQUEST_TIMEOUT_MS })
        .then(respond)
        .catch((error) => respond(this.teamFailurePayload(error)));
      return true;
    }

    return false;
  }

  private teamFailurePayload(error: unknown): unknown {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "timeout") {
      return errorPayload("team-remote-timeout", "Remote team request timed out");
    }
    if (message === "instance-offline") {
      return errorPayload("TARGET_OFFLINE", "Remote team peer is offline");
    }
    return this.failurePayload(error);
  }

  private pruneTeamLinks(): void {
    const cutoff = this.now() - TEAM_LINK_IDLE_TTL_MS;
    for (const [linkId, link] of this.teamLinks) {
      if (link.lastUsedAt > cutoff) continue;
      this.teamLinks.delete(linkId);
      for (const endpoint of [link.sourceInstanceId, link.targetInstanceId]) {
        if (this.remotePeerOnline(endpoint, link.accountId)) {
          this.sendEvent(endpoint, TEAM_TUNNEL.TEAM_LINK_CLOSED, { linkId, reason: "expired" });
        }
      }
    }
  }

  private dropTeamStateForInstance(instanceId: string): void {
    for (const [linkId, pending] of this.pendingTeamOpens) {
      if (pending.sourceInstanceId === instanceId || pending.targetInstanceId === instanceId) {
        this.pendingTeamOpens.delete(linkId);
      }
    }
    this.dropTeamLinksForInstance(instanceId);
  }

  private dropTeamLinksForInstance(instanceId: string): void {
    for (const [linkId, link] of this.teamLinks) {
      if (link.sourceInstanceId !== instanceId && link.targetInstanceId !== instanceId) continue;
      this.teamLinks.delete(linkId);
      const peer = link.sourceInstanceId === instanceId ? link.targetInstanceId : link.sourceInstanceId;
      if (this.remotePeerOnline(peer, link.accountId)) {
        this.sendEvent(peer, TEAM_TUNNEL.TEAM_LINK_CLOSED, { linkId, reason: "peer_disconnected" });
      }
    }
  }

  private authorizedRemoteLease(
    authed: { instanceId: string; accountId: string },
    leaseId: string,
    side: "source" | "target",
  ): RemoteLease | undefined {
    const lease = this.remoteLeases.get(leaseId);
    if (!lease || lease.accountId !== authed.accountId) return undefined;
    if (side === "source" && lease.sourceInstanceId !== authed.instanceId) return undefined;
    if (side === "target" && lease.targetInstanceId !== authed.instanceId) return undefined;
    if (lease.createdAt + REMOTE_SESSION_LEASE_TTL_MS <= Date.now()) {
      this.remoteLeases.delete(leaseId);
      return undefined;
    }
    return lease;
  }

  private remotePeerOnline(instanceId: string, accountId: string): boolean {
    return this.connections.get(instanceId)?.accountId === accountId;
  }

  private pruneRemoteLeases(): void {
    const cutoff = Date.now() - REMOTE_SESSION_LEASE_TTL_MS;
    for (const [leaseId, lease] of this.remoteLeases) {
      if (lease.createdAt <= cutoff) this.remoteLeases.delete(leaseId);
    }
  }

  private dropRemoteLeasesForInstance(instanceId: string): void {
    for (const [leaseId, lease] of this.remoteLeases) {
      if (lease.sourceInstanceId !== instanceId && lease.targetInstanceId !== instanceId) continue;
      this.remoteLeases.delete(leaseId);
      const peer = lease.sourceInstanceId === instanceId ? lease.targetInstanceId : lease.sourceInstanceId;
      this.sendEvent(peer, TUNNEL.remoteSessionEvent, {
        leaseId,
        runId: "hub",
        seq: 0,
        event: { type: "closed", reason: "peer-offline" },
      } satisfies RemoteSessionEventPayload);
    }
  }

  private handleHandshake(
    socket: GatewaySocket,
    envelope: RelayEnvelope,
  ): { instanceId: string; accountId: string; capabilities: string[] } | null {
    const respond = (payload: unknown) => {
      socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION,
        kind: "res",
        id: envelope.id ?? "handshake",
        type: envelope.type,
        payload,
      }));
    };
    if (envelope.kind !== "req") {
      socket.close(4401, "unauthenticated");
      return null;
    }
    if (envelope.type === TUNNEL.instanceRegister) {
      const payload = envelope.payload as {
        pairingToken?: string;
        name?: string;
        coreVersion?: string;
        capabilities?: unknown;
      } | undefined;
      const presented = payload?.pairingToken ?? "";
      const viaLogin = this.deps.accounts.resolveLoginToken(presented);
      const result = viaLogin
        ? this.deps.instances.registerInstanceForAccount(viaLogin.account.id, payload?.name, payload?.coreVersion)
        : this.deps.instances.redeemPairingToken(presented, payload?.coreVersion);
      if (!result) {
        respond(errorPayload("pairing-failed", "token is invalid, expired, or already used"));
        return null;
      }
      respond({ instanceId: result.instanceId, credential: result.credential });
      const capabilities = normalizeCapabilities(payload?.capabilities);
      this.deps.instances.touch(result.instanceId, payload?.coreVersion, capabilities);
      return { instanceId: result.instanceId, accountId: result.accountId, capabilities };
    }
    if (envelope.type === TUNNEL.instanceAuth) {
      const payload = envelope.payload as {
        instanceId?: string;
        credential?: string;
        coreVersion?: string;
        capabilities?: unknown;
      } | undefined;
      const instance = this.deps.instances.verifyCredential(payload?.instanceId ?? "", payload?.credential ?? "");
      if (!instance) {
        respond(errorPayload("auth-failed", "unknown instance or bad credential"));
        socket.close(4403, "auth-failed");
        return null;
      }
      respond({ ok: true });
      const capabilities = normalizeCapabilities(payload?.capabilities);
      this.deps.instances.touch(instance.id, payload?.coreVersion, capabilities);
      return { instanceId: instance.id, accountId: instance.accountId, capabilities };
    }
    socket.close(4401, "unauthenticated");
    return null;
  }

  sendEvent(instanceId: string, type: string, payload: unknown): boolean {
    const connection = this.connections.get(instanceId);
    if (!connection) return false;
    connection.socket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "event",
      type,
      payload,
    }));
    return true;
  }

  disconnect(instanceId: string): void {
    const connection = this.connections.get(instanceId);
    if (!connection) return;
    this.rejectPendingForSocket(connection.socket, "instance-disconnected");
    this.dropConnection(instanceId, connection.accountId);
    try {
      connection.socket.close(4408, "disconnected");
    } catch (err) {
      this.logger.debug("relay.instance.disconnect_failed", "closing instance socket failed", {
        instanceId,
        error: String(err),
      });
    }
  }

  async sendRequest(
    instanceId: string,
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<unknown> {
    const connection = this.connections.get(instanceId);
    if (!connection) throw new Error("instance-offline");
    const id = `relay-${++this.seq}`;
    const timeoutMs = options?.timeoutMs ?? this.deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const requestBudgetMs = Math.max(timeoutMs - REQUEST_RESPONSE_RESERVE_MS, 1);
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("timeout"));
      }, timeoutMs);
      this.pending.set(id, {
        resolve,
        reject,
        timer,
        instanceId,
        socket: connection.socket,
        type,
      });
      connection.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION,
        kind: "req",
        id,
        type,
        payload,
        requestDeadlineAt: Date.now() + requestBudgetMs,
        requestBudgetMs,
      }));
    });
  }

  private rejectPendingForSocket(socket: GatewaySocket, reason: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.socket !== socket) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new Error(reason));
    }
  }

  private failurePayload(error: unknown): unknown {
    return errorPayload(
      (error as Error & { code?: string }).code ?? "DELIVERY_FAILED",
      error instanceof Error ? error.message : String(error),
    );
  }
}

function normalizeCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}
