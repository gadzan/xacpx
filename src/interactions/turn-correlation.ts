export interface ConversationTurnCorrelation {
  conversationId: string;
  topicId: string;
  botId: string;
  runId: string;
  memberTurnId: string;
  attempt?: number;
  sourceTurnId?: string;
}
