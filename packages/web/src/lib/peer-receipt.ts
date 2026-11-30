import type {
  ConversationMessageDto,
  DirectPeerReceiptDto,
  PeerMessageHistoryEntry,
} from "@ganglion/xacpx-relay-protocol";

/**
 * Map a Direct peer notice (a role:"system" timeline message carrying a
 * peerReceipt) onto the same AgentMessageCard entry sessions render. The
 * receipt is V1 one-way: completion is always none and the direction decides
 * the persisted status.
 */
export function peerReceiptToHistoryEntry(
  message: Pick<ConversationMessageDto, "conversationId"> & { peerReceipt: DirectPeerReceiptDto },
): PeerMessageHistoryEntry {
  const receipt = message.peerReceipt;
  return {
    kind: "agent_message",
    direction: receipt.direction,
    messageId: receipt.messageId,
    conversationId: message.conversationId,
    ...(receipt.replyTo ? { replyTo: receipt.replyTo } : {}),
    peer: { ...receipt.peer },
    content: receipt.content,
    createdAt: Date.parse(receipt.createdAt),
    status: receipt.direction === "sent" ? "sent" : "delivered",
    completion: "none",
  };
}
