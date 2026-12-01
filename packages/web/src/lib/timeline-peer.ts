import type {
  ConversationTimelineEntryDto,
  PeerMessageHistoryEntry,
} from "@ganglion/xacpx-relay-protocol";
import { peerReceiptToHistoryEntry } from "./peer-receipt";

function sameTurn(
  left: { runId?: string; memberTurnId?: string },
  right: { runId?: string; memberTurnId?: string },
): boolean {
  if (!left.runId || left.runId !== right.runId) return false;
  return !left.memberTurnId || !right.memberTurnId || left.memberTurnId === right.memberTurnId;
}

/** Public peer receipts indexed by the turn that produced or consumed them. */
export function peerMessagesByTurn(
  entries: readonly ConversationTimelineEntryDto[],
  runId: string | undefined,
  memberTurnId?: string,
): { sent: PeerMessageHistoryEntry[]; received: PeerMessageHistoryEntry[] } {
  const sent: PeerMessageHistoryEntry[] = [];
  const received: PeerMessageHistoryEntry[] = [];
  for (const entry of entries) {
    if (entry.kind !== "message" || !entry.message.peerReceipt) continue;
    const receipt = entry.message.peerReceipt;
    if (!sameTurn(
      { runId: entry.runId ?? entry.message.runId ?? receipt.runId, memberTurnId: entry.memberTurnId ?? entry.message.memberTurnId ?? receipt.memberTurnId },
      { runId, memberTurnId },
    )) continue;
    const message = peerReceiptToHistoryEntry({ conversationId: entry.message.conversationId, peerReceipt: receipt });
    if (receipt.direction === "sent") sent.push(message);
    else received.push(message);
  }
  return { sent, received };
}

/** Map each peer receipt's messageId to the ONE public reply that owns its
 *  compact capsule. Suppressed evidence is not speech, so a sent-only turn
 *  keeps its standalone card. */
export function peerCapsuleOwner(
  entries: readonly ConversationTimelineEntryDto[],
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== "message" || entry.message.role !== "bot") continue;
    if (entry.message.handoff || entry.message.content.trim() === "" || (entry.message.attachments?.length ?? 0) > 0) continue;
    const peers = peerMessagesByTurn(entries, entry.runId ?? entry.message.runId, entry.memberTurnId ?? entry.message.memberTurnId);
    // One reply owns the turn's capsule: repeating the same peers on every
    // message of a multi-bubble turn reads as duplicate activity.
    for (const peer of [...peers.sent, ...peers.received]) {
      if (!owners.has(peer.messageId)) owners.set(peer.messageId, entry.message.id);
    }
  }
  return owners;
}
