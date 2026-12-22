import { MAX_REMOTE_ID_LENGTH, MAX_REMOTE_SESSION_ID_LENGTH } from "./limits.js";
import { hasOnlyKeys, isBoundedStr, isObj } from "./validate-primitives.js";

/**
 * Shared wire contract for the same-account remote team narrow link.
 *
 * The hub only forwards this small, allow-listed surface between two instances
 * of the same account. It never interprets team state and never exposes these
 * frames to browser `/ws/rpc` sockets.
 */
export const TEAM_TUNNEL = {
  TEAM_OPEN: "instance.team.open",
  TEAM_CALL: "instance.team.call",
  TEAM_EVENT: "instance.team.event",
  TEAM_LINK_CLOSED: "instance.team.link.closed",
} as const;

export type TeamTunnelType = (typeof TEAM_TUNNEL)[keyof typeof TEAM_TUNNEL];

export const TEAM_REMOTE_CAPABILITY = "team.remote.v1";

export const TEAM_REMOTE_METHODS = [
  "catalog",
  "member.create",
  "member.attach",
  "member.detach",
  "dispatch",
  "member.read",
  "reconcile",
  "ack",
] as const;

export type TeamRemoteMethod = (typeof TEAM_REMOTE_METHODS)[number];

const TEAM_REMOTE_METHOD_SET: ReadonlySet<string> = new Set(TEAM_REMOTE_METHODS);

export const TEAM_TUNNEL_MAX_PAYLOAD_BYTES = 512 * 1024;
export const TEAM_LINK_IDLE_TTL_MS = 24 * 60 * 60_000;
export const TEAM_LINK_MAX_LINKS = 10_000;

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
  sendRequest<T = unknown>(
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<T>;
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

const utf8 = new TextEncoder();

export function isAllowedTeamRemoteMethod(value: unknown): value is TeamRemoteMethod {
  return typeof value === "string" && TEAM_REMOTE_METHOD_SET.has(value);
}

export function teamTunnelPayloadBytes(value: unknown): number {
  if (value === undefined) return 0;
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return Number.POSITIVE_INFINITY;
    return utf8.encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function isTeamTunnelPayloadWithinLimit(value: unknown): boolean {
  return teamTunnelPayloadBytes(value) <= TEAM_TUNNEL_MAX_PAYLOAD_BYTES;
}

const OPEN_KEYS = {
  linkId: true,
  leadThreadId: true,
  targetInstanceId: true,
  sourceInstanceId: true,
  sourceCoreVersion: true,
} as const;
const CALL_KEYS = { linkId: true, method: true, payload: true, sourceInstanceId: true } as const;
const EVENT_KEYS = { linkId: true, event: true, payload: true, sourceInstanceId: true } as const;
const LINK_CLOSED_KEYS = { linkId: true, reason: true } as const;

function optionalBounded(value: unknown, max: number): boolean {
  return value === undefined || isBoundedStr(value, max);
}

export function validateTeamOpenPayload(value: unknown): TeamOpenPayload | null {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, OPEN_KEYS)) return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH)
    || !isBoundedStr(o.leadThreadId, MAX_REMOTE_SESSION_ID_LENGTH)
    || !optionalBounded(o.targetInstanceId, MAX_REMOTE_ID_LENGTH)
    || !optionalBounded(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH)
    || !optionalBounded(o.sourceCoreVersion, 128)) return null;
  if (!isTeamTunnelPayloadWithinLimit(o)) return null;
  return o as unknown as TeamOpenPayload;
}

export function validateTeamCallPayload(value: unknown): TeamCallPayload | null {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, CALL_KEYS)) return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH)
    || !isBoundedStr(o.method, 128)
    || !optionalBounded(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH)) return null;
  if (!isTeamTunnelPayloadWithinLimit(o.payload)) return null;
  return o as unknown as TeamCallPayload;
}

export function validateTeamEventPayload(value: unknown): TeamEventPayload | null {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, EVENT_KEYS)) return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH)
    || !isBoundedStr(o.event, 128)
    || !optionalBounded(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH)) return null;
  if (!isTeamTunnelPayloadWithinLimit(o.payload)) return null;
  return o as unknown as TeamEventPayload;
}

export function validateTeamLinkClosedPayload(value: unknown): TeamLinkClosedPayload | null {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, LINK_CLOSED_KEYS)) return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(o.reason, 128)) return null;
  return o as unknown as TeamLinkClosedPayload;
}
