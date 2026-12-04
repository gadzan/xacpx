import { isDirectConversationChatKey, parseDirectConversationChatKey } from "../domain/ids.js";
import { resolveTurnInteractionRoute } from "../permissions/permission-turn-route.js";
import type { PermissionInteractionOrigin, TurnInteractionContext } from "../permissions/permission-types.js";
import type { ChatRequestMetadata } from "../channels/chat-agent.js";
export interface ElicitationRouteInput {
  isolationChatKey: string;
  origin?: PermissionInteractionOrigin;
  metadata?: ChatRequestMetadata;
  accountId?: string;
  ingressChatKey?: string;
  senderId?: string;
  senderName?: string;
  isOwner?: boolean;
}
export function resolveElicitationTurnRoute(input: ElicitationRouteInput): Omit<TurnInteractionContext, "interactionId"> | undefined {
  if (!isDirectConversationChatKey(input.isolationChatKey)) {
    return undefined;
  }
  const parsed = parseDirectConversationChatKey(input.isolationChatKey);
  if (!parsed) return undefined;
  const base = resolveTurnInteractionRoute({
    isolationChatKey: input.isolationChatKey,
    ...(input.origin !== undefined ? { origin: input.origin } : {}),
    metadata: {
      ...Object.fromEntries(Object.entries(input.metadata ?? {}).filter(([k]) => k !== "permissionChatKey")),
      ...(input.senderId !== undefined ? { senderId: input.senderId } : {}),
      ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
      ...(input.isOwner !== undefined ? { isOwner: input.isOwner } : {}),
    } as ChatRequestMetadata,
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    acceptDirectConversationKeys: true,
  });
  if (!base) return undefined;
  if (!base.senderId) {
    return undefined;
  }
  const ingressFromMetadata = input.metadata?.permissionChatKey;
  const ingressChatKey = input.ingressChatKey ?? (typeof ingressFromMetadata === "string" && ingressFromMetadata !== "" ? ingressFromMetadata : undefined);
  return {
    ...base,
    ...(ingressChatKey !== undefined ? { replyContextToken: ingressChatKey } : {}),
  };
}
export function resolveSessionElicitationTurnRoute(input: ElicitationRouteInput): Omit<TurnInteractionContext, "interactionId"> | undefined {
  if (isDirectConversationChatKey(input.isolationChatKey)) return undefined;
  if (input.metadata?.chatType !== "direct") return undefined;
  const base = resolveTurnInteractionRoute({
    isolationChatKey: input.isolationChatKey,
    ...(input.origin !== undefined ? { origin: input.origin } : {}),
    metadata: {
      ...(input.metadata ?? {}),
      ...(input.senderId !== undefined ? { senderId: input.senderId } : {}),
      ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
      ...(input.isOwner !== undefined ? { isOwner: input.isOwner } : {}),
    } as ChatRequestMetadata,
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    acceptDirectConversationKeys: false,
  });
  if (!base?.senderId) return undefined;
  const ingressFromMetadata = input.metadata?.permissionChatKey;
  const ingressChatKey = input.ingressChatKey ?? (typeof ingressFromMetadata === "string" && ingressFromMetadata !== "" ? ingressFromMetadata : undefined);
  return {
    ...base,
    ...(ingressChatKey !== undefined ? { replyContextToken: ingressChatKey } : {}),
  };
}
