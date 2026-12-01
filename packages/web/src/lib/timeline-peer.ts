import type {
  ConversationTimelineEntryDto,
  PeerMessageHistoryEntry,
} from "@ganglion/xacpx-relay-protocol";
import { peerReceiptToHistoryEntry } from "./peer-receipt";
import { isSuppressedEvidence } from "./room-view";

function sameTurn(
  left: { runId?: string; memberTurnId?: string },
  right: { runId?: string; memberTurnId?: string },
  strictMember: boolean,
): boolean {
  if (!left.runId || left.runId !== right.runId) return false;
  if (!right.memberTurnId) return true;
  if (strictMember) return left.memberTurnId === right.memberTurnId;
  return !left.memberTurnId || left.memberTurnId === right.memberTurnId;
}

/** Public peer receipts indexed by the turn that produced or consumed them.
 *  `strictSentMember` is for member-scoped drawers: sent receipts must prove the
 *  selected member id, while received triggers keep legacy run-level matching. */
export function peerMessagesByTurn(
  entries: readonly ConversationTimelineEntryDto[],
  runId: string | undefined,
  memberTurnId?: string,
  options: { strictSentMember?: boolean } = {},
): { sent: PeerMessageHistoryEntry[]; received: PeerMessageHistoryEntry[] } {
  const sent: PeerMessageHistoryEntry[] = [];
  const received: PeerMessageHistoryEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== "message" || !entry.message.peerReceipt) continue;
    const receipt = entry.message.peerReceipt;
    if (!sameTurn(
      { runId: entry.runId ?? entry.message.runId ?? receipt.runId, memberTurnId: entry.memberTurnId ?? entry.message.memberTurnId ?? receipt.memberTurnId },
      { runId, memberTurnId },
      options.strictSentMember === true && receipt.direction === "sent",
    )) continue;
    const message = peerReceiptToHistoryEntry({ conversationId: entry.message.conversationId, peerReceipt: receipt });
    if (receipt.direction === "sent") sent.push(message);
    else received.push(message);
  }
  return { sent, received };
}

/** The render row that currently owns a turn's compact peer capsule. */
export interface PeerCapsuleActivity {
  key: string;
  runId: string;
  memberTurnId: string;
  state: "queued" | "dispatched" | "running" | "completed" | "failed" | "cancelled" | "indeterminate";
  live?: boolean;
}

function isActiveActivity(activity: PeerCapsuleActivity): boolean {
  return activity.state === "running"
    || activity.state === "dispatched"
    || (activity.state === "queued" && activity.live === true);
}

function turnKey(runId: string | undefined, memberTurnId: string | undefined): string {
  return `${runId ?? ""}\0${memberTurnId ?? ""}`;
}

/** Map each peer receipt's messageId to the ONE visible row that owns its
 *  compact capsule. A public Bot reply wins; while it is still being composed,
 *  an active activity row owns the capsule instead. Terminal failed/cancelled
 *  activity is not active, so sent-only/failed turns keep their standalone
 *  cards. Suppressed evidence is not speech (including attachment-only replies,
 *  which ARE visible and may own a capsule). */
export function peerCapsuleOwner(
  entries: readonly ConversationTimelineEntryDto[],
  activities: readonly PeerCapsuleActivity[] = [],
): Map<string, string> {
  const owners = new Map<string, string>();
  const repliedTurns = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "message" || entry.message.role !== "bot") continue;
    if (entry.message.handoff || isSuppressedEvidence(entry.message)) continue;
    const runId = entry.runId ?? entry.message.runId;
    const memberTurnId = entry.memberTurnId ?? entry.message.memberTurnId;
    repliedTurns.add(turnKey(runId, memberTurnId));
    const peers = peerMessagesByTurn(entries, runId, memberTurnId);
    // One reply owns the turn's capsule: repeating the same peers on every
    // message of a multi-bubble turn reads as duplicate activity.
    for (const peer of [...peers.sent, ...peers.received]) {
      if (!owners.has(peer.messageId)) owners.set(peer.messageId, entry.key);
    }
  }
  for (const activity of activities) {
    if (!isActiveActivity(activity) || repliedTurns.has(turnKey(activity.runId, activity.memberTurnId))) continue;
    const peers = peerMessagesByTurn(entries, activity.runId, activity.memberTurnId);
    for (const peer of [...peers.sent, ...peers.received]) {
      if (!owners.has(peer.messageId)) owners.set(peer.messageId, activity.key);
    }
  }
  return owners;
}
