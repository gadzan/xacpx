import { type Infer } from "./schema.js";
export declare const idSchema: import("./schema.js").StringSchema;
export declare const revisionSchema: import("./schema.js").NumberSchema;
export declare const seqSchema: import("./schema.js").NumberSchema;
export declare const timestampSchema: import("./schema.js").StringSchema;
export declare const limitSchema: import("./schema.js").NumberSchema;
export declare const cursorSchema: import("./schema.js").StringSchema;
export declare const threadKindSchema: import("./schema.js").Schema<"session" | "direct" | "group" | "topic">;
export type ThreadKind = Infer<typeof threadKindSchema>;
export declare const threadUsageSchema: import("./schema.js").Schema<"chat" | "team-internal">;
export type ThreadUsage = Infer<typeof threadUsageSchema>;
export declare const switchTargetSchema: import("./schema.js").Schema<{
    agent: string;
} & {
    model?: string | undefined;
    effort?: string | undefined;
    executionInstanceId?: string | undefined;
}>;
export type SwitchTarget = Infer<typeof switchTargetSchema>;
export declare const policySchema: import("./schema.js").Schema<{
    routing: "automatic" | "lead" | "manual";
    collaboration: "roundtable" | "dispatch" | "none";
    memory: "on" | "off";
    isolation: "shared" | "dedicated" | "worktree";
} & {}>;
export type Policy = Infer<typeof policySchema>;
export declare const teamMemberKindSchema: import("./schema.js").Schema<"worker" | "partner">;
export type TeamMemberKind = Infer<typeof teamMemberKindSchema>;
export declare const teamMemberSchema: import("./schema.js").Schema<{
    id: string;
    kind: "worker" | "partner";
    leadThreadId: string;
    instanceId: string;
    memberThreadId: string;
    label: string;
    createdAt: string;
    updatedAt: string;
} & {
    memberInstanceId?: string | undefined;
    roleTemplateId?: string | undefined;
    roleName?: string | undefined;
    readOnly?: boolean | undefined;
}>;
export type TeamMember = Infer<typeof teamMemberSchema>;
export declare const teamRoleTemplateSchema: import("./schema.js").Schema<{
    id: string;
    name: string;
    description: string;
    readOnly: boolean;
    prompt: string;
    builtin: boolean;
} & {
    createdAt?: string | undefined;
    updatedAt?: string | undefined;
    defaultAgent?: string | undefined;
    defaultModel?: string | undefined;
    defaultEffort?: string | undefined;
}>;
export type TeamRoleTemplate = Infer<typeof teamRoleTemplateSchema>;
export declare const teamPresetSlotSchema: import("./schema.js").Schema<{
    roleName: string;
    readOnly: boolean;
    rolePrompt: string;
} & {
    agent?: string | undefined;
    model?: string | undefined;
    effort?: string | undefined;
    memberInstanceId?: string | undefined;
    label?: string | undefined;
    roleTemplateId?: string | undefined;
}>;
export type TeamPresetSlot = Infer<typeof teamPresetSlotSchema>;
export declare const teamPresetSchema: import("./schema.js").Schema<{
    id: string;
    name: string;
    description: string;
    createdAt: string;
    updatedAt: string;
    slots: ({
        roleName: string;
        readOnly: boolean;
        rolePrompt: string;
    } & {
        agent?: string | undefined;
        model?: string | undefined;
        effort?: string | undefined;
        memberInstanceId?: string | undefined;
        label?: string | undefined;
        roleTemplateId?: string | undefined;
    })[];
} & {}>;
export type TeamPreset = Infer<typeof teamPresetSchema>;
export declare const teamDispatchStatusSchema: import("./schema.js").Schema<"failed" | "delivered" | "running" | "needs_approval" | "completed" | "stopped">;
export type TeamDispatchStatus = Infer<typeof teamDispatchStatusSchema>;
export declare const teamDispatchSourceSchema: import("./schema.js").Schema<"user_mention" | "lead_tool">;
export type TeamDispatchSource = Infer<typeof teamDispatchSourceSchema>;
export declare const teamDispatchSchema: import("./schema.js").Schema<{
    id: string;
    status: "failed" | "delivered" | "running" | "needs_approval" | "completed" | "stopped";
    leadThreadId: string;
    instanceId: string;
    memberThreadId: string;
    createdAt: string;
    updatedAt: string;
    source: "user_mention" | "lead_tool";
    deliveryRequestId: string;
    promptPreview: string;
} & {
    error?: string | undefined;
    memberInstanceId?: string | undefined;
    leadTurnId?: string | undefined;
    memberTurnId?: string | undefined;
    resultSummary?: string | undefined;
}>;
export type TeamDispatch = Infer<typeof teamDispatchSchema>;
export declare const threadSchema: import("./schema.js").Schema<{
    id: string;
    status: "active" | "archived" | "deleting" | "deleted";
    kind: "session" | "direct" | "group" | "topic";
    createdAt: string;
    updatedAt: string;
    clearEpoch: number;
    nextSeq: number;
    revision: number;
} & {
    title?: string | undefined;
    executionInstanceId?: string | undefined;
    usage?: "chat" | "team-internal" | undefined;
    parentThreadId?: string | undefined;
    profileId?: string | undefined;
    workspaceId?: string | undefined;
    policy?: ({
        routing: "automatic" | "lead" | "manual";
        collaboration: "roundtable" | "dispatch" | "none";
        memory: "on" | "off";
        isolation: "shared" | "dedicated" | "worktree";
    } & {}) | undefined;
    executionDriver?: string | undefined;
    switchTarget?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
    hasConversation?: boolean | undefined;
    settings?: unknown;
}>;
export type Thread = Infer<typeof threadSchema>;
export declare const profileSchema: import("./schema.js").Schema<{
    id: string;
    agent: string;
    kind: "agent" | "bot";
    name: string;
    createdAt: string;
    updatedAt: string;
    revision: number;
    removalPhase: "active" | "removing" | "removed";
} & {
    driver?: string | undefined;
    avatar?: import("./schema.js").JsonValue | undefined;
    instructions?: string | undefined;
    memoryCursor?: string | undefined;
}>;
export type Profile = Infer<typeof profileSchema>;
export declare const memberSchema: import("./schema.js").Schema<{
    id: string;
    role: "lead" | "member" | "observer";
    profileId: string;
    revision: number;
    threadId: string;
    enabled: boolean;
} & {
    memoryCursor?: string | undefined;
    runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
}>;
export type Member = Infer<typeof memberSchema>;
export declare const turnSchema: import("./schema.js").Schema<{
    id: string;
    requestId: string;
    state: "routing" | "running" | "accepted" | "waiting-human" | "paused" | "terminal";
    createdAt: string;
    updatedAt: string;
    source: "group" | "prompt" | "orchestration" | "schedule";
    threadId: string;
    routingGeneration: number;
} & {
    messageEventId?: string | undefined;
    target?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
}>;
export type Turn = Infer<typeof turnSchema>;
export declare const workItemSchema: import("./schema.js").Schema<{
    id: string;
    state: "running" | "terminal" | "queued" | "blocked";
    kind: "roundtable" | "assignment" | "member-turn";
    revision: number;
    threadId: string;
    turnId: string;
    dependsOn: string[];
    attempt: number;
} & {
    memberId?: string | undefined;
}>;
export type WorkItem = Infer<typeof workItemSchema>;
export declare const attemptSchema: import("./schema.js").Schema<{
    id: string;
    state: "pending" | "claimed" | "started" | "settled" | "indeterminate";
    generation: number;
    clearEpoch: number;
    revision: number;
    workItemId: string;
} & {
    owner?: string | undefined;
    leaseExpiresAt?: string | undefined;
}>;
export type Attempt = Infer<typeof attemptSchema>;
export declare const threadEventKindSchema: import("./schema.js").Schema<"message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle">;
export declare const threadEventSchema: import("./schema.js").Schema<{
    id: string;
    kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
    seq: number;
    payload: import("./schema.js").JsonValue;
    createdAt: string;
    threadId: string;
} & {
    turnId?: string | undefined;
    memberId?: string | undefined;
    workItemId?: string | undefined;
}>;
export type ThreadEvent = Infer<typeof threadEventSchema>;
export declare const workspaceSchema: import("./schema.js").Schema<{
    id: string;
    status: "active" | "archived" | "removing" | "removed";
    kind: "dedicated" | "worktree" | "registered";
    cwd: string;
    name: string;
    createdAt: string;
    updatedAt: string;
    revision: number;
} & {
    instanceId?: string | undefined;
    parentWorkspaceId?: string | undefined;
}>;
export type Workspace = Infer<typeof workspaceSchema>;
export declare const offeredPermissionOutcomeSchema: import("./schema.js").Schema<"allow_once" | "allow_always" | "reject_once" | "reject_always">;
export declare const interactionSchema: import("./schema.js").Schema<{
    id: string;
    status: "open" | "answered" | "cancelled" | "expired";
    kind: "question" | "permission" | "approval";
    instanceId: string;
    createdAt: string;
    prompt: string;
    threadId: string;
} & {
    expiresAt?: string | undefined;
    availableOutcomes?: ("allow_once" | "allow_always" | "reject_once" | "reject_always")[] | undefined;
    autoReviewReason?: string | undefined;
    autoReviewUnavailable?: true | undefined;
    autoReviewUnavailableReason?: "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable" | undefined;
    turnId?: string | undefined;
    workItemId?: string | undefined;
    answer?: import("./schema.js").JsonValue | undefined;
    teamMember?: boolean | undefined;
}>;
export type Interaction = Infer<typeof interactionSchema>;
export declare const runtimeStatusSchema: import("./schema.js").Schema<{
    instanceId: string;
    online: boolean;
    capabilities: string[];
} & {
    name?: string | undefined;
    driver?: string | undefined;
}>;
export type RuntimeStatus = Infer<typeof runtimeStatusSchema>;
export declare const pluginRpcManifestSchema: import("./schema.js").Schema<{
    name: string;
    input: import("./schema.js").JsonValue;
    output: import("./schema.js").JsonValue;
} & {}>;
export declare const pluginManifestSchema: import("./schema.js").Schema<{
    id: string;
    name: string;
    revision: number;
    enabled: boolean;
    version: string;
    rpcs: ({
        name: string;
        input: import("./schema.js").JsonValue;
        output: import("./schema.js").JsonValue;
    } & {})[];
} & {
    requires?: string[] | undefined;
    optionalRequires?: string[] | undefined;
    inheritedDisabled?: boolean | undefined;
}>;
export type PluginManifest = Infer<typeof pluginManifestSchema>;
