/** Pure helpers behind the Agent Net settings card (design baseline UX-013). */

export type AgentNetPath = "auto" | "direct-lan" | "webrtc-p2p" | "relay";

export interface TopologyLayout {
  width: number;
  height: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** Beyond this many peers a ring stops being readable; the view says how many it left out. */
export const TOPOLOGY_MAX_NODES = 6;

const MIN_CHORD = 34;
const BASE_RY = 74;
const COMPACT_HEIGHT = 100;
const MIN_WIDTH = 260;

/**
 * Scales the peer ring so neighbouring node rings (26px across) never touch and
 * every label keeps a readable gap, independent of the host width. The result is
 * a fixed viewBox the SVG scales into, so a narrow phone never scrolls sideways.
 */
export function topologyLayout(count: number): TopologyLayout {
  const nodes = Math.max(Math.floor(count), 1);
  const neighbour = nodes > 1 ? MIN_CHORD / (2 * Math.sin(Math.PI / nodes)) : 0;
  const ry = Math.max(BASE_RY, Math.ceil(neighbour) + 4);
  const rx = Math.round(ry * 1.6);
  const width = Math.max(rx * 2 + 30, MIN_WIDTH);
  return {
    width,
    height: ry * 2 + COMPACT_HEIGHT,
    cx: width / 2,
    cy: 50 + ry,
    rx,
    ry,
  };
}

export interface InvitationLike {
  expiresAt?: string | number;
  revokedAt?: string;
  revoked?: boolean;
}

export type InvitationExpiry =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "hours"; hours: number }
  | { kind: "date"; at: number };

function expiresAtMs(invitation: InvitationLike): number | null {
  const value = invitation.expiresAt;
  if (value === undefined || value === null || value === "") return null;
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

export function invitationExpiry(invitation: InvitationLike, now = Date.now()): InvitationExpiry {
  const at = expiresAtMs(invitation);
  if (at === null) return { kind: "none" };
  const remaining = at - now;
  if (remaining <= 0) return { kind: "expired" };
  if (remaining < 86_400_000) return { kind: "hours", hours: Math.max(1, Math.round(remaining / 3_600_000)) };
  return { kind: "date", at };
}

/** Revoked and expired codes drop out of the active list; only these can be copied or revoked. */
export function invitationActive(invitation: InvitationLike, now = Date.now()): boolean {
  if (invitation.revoked === true || invitation.revokedAt) return false;
  return invitationExpiry(invitation, now).kind !== "expired";
}
