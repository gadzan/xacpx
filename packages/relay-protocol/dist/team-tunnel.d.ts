/**
 * Shared wire contract for the same-account remote team narrow link.
 *
 * The hub only forwards this small, allow-listed surface between two instances
 * of the same account. It never interprets team state and never exposes these
 * frames to browser `/ws/rpc` sockets.
 */
export declare const TEAM_TUNNEL: {
    readonly TEAM_OPEN: "instance.team.open";
    readonly TEAM_CALL: "instance.team.call";
    readonly TEAM_EVENT: "instance.team.event";
    readonly TEAM_LINK_CLOSED: "instance.team.link.closed";
};
export type TeamTunnelType = (typeof TEAM_TUNNEL)[keyof typeof TEAM_TUNNEL];
export declare const TEAM_REMOTE_CAPABILITY = "team.remote.v1";
export declare const TEAM_REMOTE_METHODS: readonly ["catalog", "member.create", "member.attach", "member.detach", "dispatch", "member.read", "reconcile", "ack"];
export type TeamRemoteMethod = (typeof TEAM_REMOTE_METHODS)[number];
export declare const TEAM_TUNNEL_MAX_PAYLOAD_BYTES: number;
export declare const TEAM_LINK_IDLE_TTL_MS: number;
export declare const TEAM_LINK_MAX_LINKS = 10000;
export interface TeamOpenPayload {
    linkId: string;
    leadThreadId: string;
    /** Required on source -> hub; omitted by the hub on the forward to target. */
    targetInstanceId?: string;
    /** Hub-stamped on forward; caller-supplied values are ignored. */
    sourceInstanceId?: string;
    sourceCoreVersion?: string;
}
export interface TeamCallPayload {
    linkId: string;
    method: string;
    payload?: unknown;
    /** Hub-stamped on forward; caller-supplied values are ignored. */
    sourceInstanceId?: string;
}
export interface TeamEventPayload {
    linkId: string;
    event: string;
    payload?: unknown;
    /** Hub-stamped on forward; caller-supplied values are ignored. */
    sourceInstanceId?: string;
}
export interface TeamLinkClosedPayload {
    linkId: string;
    reason: string;
}
export interface TeamRemoteOpenRequest {
    linkId: string;
    leadThreadId: string;
    sourceInstanceId: string;
    sourceCoreVersion?: string;
    targetInstanceId?: string;
}
export interface TeamRemoteCallRequest {
    linkId: string;
    method: TeamRemoteMethod;
    payload: unknown;
    sourceInstanceId: string;
}
export interface TeamRemoteEventRequest {
    linkId: string;
    event: string;
    payload: unknown;
    sourceInstanceId: string;
}
export interface TeamRemoteLinkClosedEvent {
    linkId: string;
    reason: string;
}
export interface TeamOpenLinkInput {
    linkId: string;
    leadThreadId: string;
    targetInstanceId: string;
    sourceCoreVersion?: string;
}
export interface TeamCallInput {
    linkId: string;
    method: TeamRemoteMethod | string;
    payload?: unknown;
}
export interface TeamEventInput {
    linkId: string;
    event: string;
    payload?: unknown;
}
export interface TeamRemoteSender {
    sendRequest<T = unknown>(type: string, payload: unknown, options?: {
        timeoutMs?: number;
    }): Promise<T>;
    sendEvent(type: string, payload: unknown, onFlush?: (error?: Error) => void): void;
    isReady?(): boolean;
}
/** B-side/peer host contract consumed by the channel's team bridge. */
export interface TeamRemoteHost {
    setSender?(sender: TeamRemoteSender): void;
    handleOpen?(request: TeamRemoteOpenRequest): Promise<unknown> | unknown;
    handleCall?(request: TeamRemoteCallRequest): Promise<unknown> | unknown;
    handleEvent?(request: TeamRemoteEventRequest): void | Promise<void>;
    onLinkClosed?(event: TeamRemoteLinkClosedEvent): void | Promise<void>;
    onDisconnected?(): void | Promise<void>;
    dispose?(): void | Promise<void>;
}
/** A-side/both-sides transport contract consumed by P2-B TeamService. */
export interface TeamRemoteTransport {
    openLink(input: TeamOpenLinkInput): Promise<unknown>;
    call<T = unknown>(input: TeamCallInput): Promise<T>;
    sendEvent(input: TeamEventInput): void;
    onEvent(listener: (event: TeamRemoteEventRequest) => void): () => void;
    onLinkClosed(listener: (event: TeamRemoteLinkClosedEvent) => void): () => void;
    isConnected(): boolean;
}
export declare function isAllowedTeamRemoteMethod(value: unknown): value is TeamRemoteMethod;
export declare function teamTunnelPayloadBytes(value: unknown): number;
export declare function isTeamTunnelPayloadWithinLimit(value: unknown): boolean;
export declare function validateTeamOpenPayload(value: unknown): TeamOpenPayload | null;
export declare function validateTeamCallPayload(value: unknown): TeamCallPayload | null;
export declare function validateTeamEventPayload(value: unknown): TeamEventPayload | null;
export declare function validateTeamLinkClosedPayload(value: unknown): TeamLinkClosedPayload | null;
