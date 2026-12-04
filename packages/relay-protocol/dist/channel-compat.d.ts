export interface PromptAttachmentRef {
    id: string;
    filePath: string;
    fileName: string;
    mimeType: string;
    kind: "image" | "file";
    size: number;
    previewUrl?: string;
}
export type ConversationTargetDto = {
    botId: string;
} | {
    mode: "members";
    botIds: string[];
} | {
    mode: "everyone";
} | {
    mode: "automatic";
} | {
    mode: "roundtable";
    botIds: string[];
    rounds?: number;
};
export interface ConversationPromptPayload {
    agentMentions?: Array<{
        range: [number, number];
        handle: string;
    }>;
    conversationId: string;
    topicId: string;
    requestId: string;
    text: string;
    media?: PromptAttachmentRef[];
    target?: ConversationTargetDto;
}
export interface ConversationPolicyPromptPayload extends ConversationPromptPayload {
    memberPolicies: Array<{
        botId: string;
        filesystem: "read-only" | "read-write";
    }>;
}
export interface ConversationRunCompat {
    id: string;
    conversationId: string;
    topicId: string;
    requestId: string;
    state: string;
    [key: string]: unknown;
}
export interface ConversationMessageCompat {
    id: string;
    conversationId: string;
    topicId: string;
    role: string;
    content: string;
    [key: string]: unknown;
}
export interface MemberTurnSummaryCompat {
    id: string;
    runId: string;
    conversationId: string;
    topicId: string;
    botId: string;
    state: string;
    [key: string]: unknown;
}
export interface ConversationPromptResponseDto {
    reused: boolean;
    conversationId: string;
    topicId: string;
    requestId: string;
    run: ConversationRunCompat;
    message: ConversationMessageCompat;
    memberTurn?: MemberTurnSummaryCompat;
    memberTurns?: MemberTurnSummaryCompat[];
    activeRunId?: string;
    activeRun?: ConversationRunCompat;
}
