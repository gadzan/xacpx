import { type Infer } from "./schema.js";
export declare const idSchema: import("./schema.js").StringSchema;
export declare const revisionSchema: import("./schema.js").NumberSchema;
export declare const seqSchema: import("./schema.js").NumberSchema;
export declare const timestampSchema: import("./schema.js").StringSchema;
export declare const limitSchema: import("./schema.js").NumberSchema;
export declare const cursorSchema: import("./schema.js").StringSchema;
export declare const threadKindSchema: import("./schema.js").Schema<"session" | "topic" | "group" | "direct">;
export type ThreadKind = Infer<typeof threadKindSchema>;
export declare const switchTargetSchema: import("./schema.js").Schema<{
    agent: string;
} & {
    model?: string | undefined;
    effort?: string | undefined;
    executionInstanceId?: string | undefined;
}>;
export type SwitchTarget = Infer<typeof switchTargetSchema>;
export declare const policySchema: import("./schema.js").Schema<{
    isolation: "shared" | "worktree" | "dedicated";
    routing: "lead" | "automatic" | "manual";
    collaboration: "none" | "roundtable" | "dispatch";
    memory: "off" | "on";
} & {}>;
export type Policy = Infer<typeof policySchema>;
export declare const threadSchema: import("./schema.js").Schema<{
    status: "active" | "archived" | "deleting" | "deleted";
    id: string;
    kind: "session" | "topic" | "group" | "direct";
    createdAt: string;
    revision: number;
    clearEpoch: number;
    updatedAt: string;
    nextSeq: number;
} & {
    title?: string | undefined;
    executionInstanceId?: string | undefined;
    parentThreadId?: string | undefined;
    profileId?: string | undefined;
    workspaceId?: string | undefined;
    policy?: ({
        isolation: "shared" | "worktree" | "dedicated";
        routing: "lead" | "automatic" | "manual";
        collaboration: "none" | "roundtable" | "dispatch";
        memory: "off" | "on";
    } & {}) | undefined;
    executionDriver?: string | undefined;
    switchTarget?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
}>;
export type Thread = Infer<typeof threadSchema>;
export declare const profileSchema: import("./schema.js").Schema<{
    name: string;
    id: string;
    kind: "agent" | "bot";
    agent: string;
    createdAt: string;
    revision: number;
    updatedAt: string;
    removalPhase: "active" | "removing" | "removed";
} & {
    avatar?: import("./schema.js").JsonValue | undefined;
    driver?: string | undefined;
    instructions?: string | undefined;
    memoryCursor?: string | undefined;
}>;
export type Profile = Infer<typeof profileSchema>;
export declare const memberSchema: import("./schema.js").Schema<{
    id: string;
    revision: number;
    role: "lead" | "member" | "observer";
    enabled: boolean;
    profileId: string;
    threadId: string;
} & {
    memoryCursor?: string | undefined;
    runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
}>;
export type Member = Infer<typeof memberSchema>;
export declare const turnSchema: import("./schema.js").Schema<{
    source: "prompt" | "group" | "orchestration" | "schedule";
    id: string;
    createdAt: string;
    requestId: string;
    updatedAt: string;
    state: "running" | "waiting-human" | "paused" | "routing" | "terminal" | "accepted";
    threadId: string;
    routingGeneration: number;
} & {
    target?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
    messageEventId?: string | undefined;
}>;
export type Turn = Infer<typeof turnSchema>;
export declare const workItemSchema: import("./schema.js").Schema<{
    id: string;
    kind: "roundtable" | "assignment" | "member-turn";
    attempt: number;
    revision: number;
    state: "queued" | "running" | "terminal" | "blocked";
    dependsOn: string[];
    threadId: string;
    turnId: string;
} & {
    memberId?: string | undefined;
}>;
export type WorkItem = Infer<typeof workItemSchema>;
export declare const attemptSchema: import("./schema.js").Schema<{
    id: string;
    revision: number;
    clearEpoch: number;
    state: "pending" | "indeterminate" | "claimed" | "started" | "settled";
    generation: number;
    workItemId: string;
} & {
    owner?: string | undefined;
    leaseExpiresAt?: string | undefined;
}>;
export type Attempt = Infer<typeof attemptSchema>;
export declare const threadEventKindSchema: import("./schema.js").Schema<"message" | "handoff" | "interaction" | "trace" | "route" | "switch" | "lifecycle">;
export declare const threadEventSchema: import("./schema.js").Schema<{
    id: string;
    kind: "message" | "handoff" | "interaction" | "trace" | "route" | "switch" | "lifecycle";
    createdAt: string;
    seq: number;
    payload: import("./schema.js").JsonValue;
    threadId: string;
} & {
    turnId?: string | undefined;
    memberId?: string | undefined;
    workItemId?: string | undefined;
}>;
export type ThreadEvent = Infer<typeof threadEventSchema>;
export declare const workspaceSchema: import("./schema.js").Schema<{
    status: "active" | "archived" | "removing" | "removed";
    name: string;
    id: string;
    kind: "worktree" | "dedicated" | "registered";
    createdAt: string;
    cwd: string;
    revision: number;
    updatedAt: string;
} & {
    instanceId?: string | undefined;
    parentWorkspaceId?: string | undefined;
}>;
export type Workspace = Infer<typeof workspaceSchema>;
export declare const interactionSchema: import("./schema.js").Schema<{
    status: "cancelled" | "expired" | "open" | "answered";
    id: string;
    kind: "permission" | "question" | "approval";
    prompt: string;
    instanceId: string;
    createdAt: string;
    threadId: string;
} & {
    expiresAt?: string | undefined;
    turnId?: string | undefined;
    workItemId?: string | undefined;
    answer?: import("./schema.js").JsonValue | undefined;
}>;
export type Interaction = Infer<typeof interactionSchema>;
export declare const runtimeStatusSchema: import("./schema.js").Schema<{
    instanceId: string;
    online: boolean;
    capabilities: string[];
} & {
    driver?: string | undefined;
}>;
export type RuntimeStatus = Infer<typeof runtimeStatusSchema>;
export declare const pluginRpcManifestSchema: import("./schema.js").Schema<{
    name: string;
    output: import("./schema.js").JsonValue;
    input: import("./schema.js").JsonValue;
} & {}>;
export declare const pluginManifestSchema: import("./schema.js").Schema<{
    name: string;
    id: string;
    version: string;
    revision: number;
    enabled: boolean;
    rpcs: ({
        name: string;
        output: import("./schema.js").JsonValue;
        input: import("./schema.js").JsonValue;
    } & {})[];
} & {}>;
export type PluginManifest = Infer<typeof pluginManifestSchema>;
