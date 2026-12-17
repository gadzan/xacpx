import { type Infer, type Schema } from "./schema.js";
import { type CoreRpcMap, type RpcDefinition } from "./definitions.js";
export type RpcHandler<I, O> = (input: I) => O | Promise<O>;
export type RpcTransport = (name: string, input: unknown) => Promise<unknown>;
export interface RpcManifest {
    name: string;
    domain: string;
    input: Record<string, unknown>;
    output: Record<string, unknown>;
}
export declare class RpcError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export declare class RpcRegistry {
    private readonly entries;
    register<I extends Schema<any>, O extends Schema<any>>(def: RpcDefinition<I, O>, handler: RpcHandler<I, O>): () => void;
    dispatch(name: string, payload: unknown): Promise<unknown>;
    has(name: string): boolean;
    listManifest(): RpcManifest[];
}
export type RpcClient<M extends Record<string, RpcDefinition> = CoreRpcMap> = {
    [K in keyof M]: (input: Infer<M[K]["input"]>) => Promise<Infer<M[K]["output"]>>;
};
export declare function createRpcClient<M extends Record<string, RpcDefinition> = CoreRpcMap>(transport: RpcTransport): RpcClient<M>;
export declare const realtimeEventSchema: Schema<({
    event: {
        id: string;
        kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
        seq: number;
        createdAt: string;
        threadId: string;
        payload: import("./schema.js").JsonValue;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    };
    type: "thread.event";
    seq: number;
    threadId: string;
    instanceId: string;
} & {}) | ({
    type: "interaction.updated";
    interaction: {
        id: string;
        status: "open" | "answered" | "cancelled" | "expired";
        kind: "question" | "permission" | "approval";
        createdAt: string;
        threadId: string;
        prompt: string;
        instanceId: string;
    } & {
        expiresAt?: string | undefined;
        availableOutcomes?: ("allow_once" | "allow_always" | "reject_once" | "reject_always")[] | undefined;
        turnId?: string | undefined;
        workItemId?: string | undefined;
        answer?: import("./schema.js").JsonValue | undefined;
    };
} & {}) | ({
    status: {
        instanceId: string;
        online: boolean;
        capabilities: string[];
    } & {
        name?: string | undefined;
        driver?: string | undefined;
    };
    type: "runtime.status";
} & {}) | ({
    type: "terminal.output";
    generation: string;
    terminalId: string;
    epoch: number;
    dataBase64: string;
    sequence: number;
    instanceId: string;
} & {}) | ({
    type: "plugin.changed";
    revision: number;
    enabled: boolean;
    pluginId: string;
} & {})>;
export type RealtimeEvent = Infer<typeof realtimeEventSchema>;
export declare const parseRealtimeEvent: (value: unknown) => RealtimeEvent;
export declare const coreRpcDefinitions: (RpcDefinition<Schema<{} & {
    kind?: "session" | "direct" | "group" | "topic" | undefined;
    limit?: number | undefined;
    usage?: "chat" | "team-internal" | undefined;
    instanceId?: string | undefined;
    cursor?: string | undefined;
}>, Schema<{
    items: any[];
} & {
    nextCursor?: string | undefined;
}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    kind: "session" | "direct" | "group" | "topic";
    instanceId: string;
} & {
    botId?: string | undefined;
    agent?: string | undefined;
    workspace?: string | undefined;
    title?: string | undefined;
    executionInstanceId?: string | undefined;
    parentThreadId?: string | undefined;
    target?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
    groupId?: string | undefined;
}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    title?: string | undefined;
    settings?: Record<string, import("./schema.js").JsonValue> | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    archived: boolean;
    threadId: string;
    instanceId: string;
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
    mode: "detach" | "delete";
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
    atMessageId?: string | undefined;
    atRunId?: string | undefined;
    targetAgent?: string | undefined;
    handoffMode?: "none" | "summary" | "full" | undefined;
}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    target: {
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    };
    instanceId: string;
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    revision: number;
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    thread: {
        id: string;
        status: "active" | "archived" | "deleting" | "deleted";
        kind: "session" | "direct" | "group" | "topic";
        clearEpoch: number;
        nextSeq: number;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
        parentThreadId?: string | undefined;
        profileId?: string | undefined;
        workspaceId?: string | undefined;
        policy?: ({
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "none" | "dispatch";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    limit?: number | undefined;
    beforeSeq?: number | undefined;
    afterSeq?: number | undefined;
}>, Schema<{
    clearEpoch: number;
    revision: number;
    events: ({
        id: string;
        kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
        seq: number;
        createdAt: string;
        threadId: string;
        payload: import("./schema.js").JsonValue;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    })[];
    hasMore: boolean;
} & {
    nextSeq?: number | undefined;
}>> | RpcDefinition<Schema<{
    requestId: string;
    text: string;
    threadId: string;
    instanceId: string;
} & {
    attachments?: ({
        id: string;
        kind: "image" | "file" | "audio" | "video";
        size: number;
        filename: string;
        mimeType: string;
    } & {
        filePath?: string | undefined;
    })[] | undefined;
    target?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
    mentions?: ({
        range: number[];
        handle: string;
    } & {})[] | undefined;
}>, Schema<{
    event: {
        id: string;
        kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
        seq: number;
        createdAt: string;
        threadId: string;
        payload: import("./schema.js").JsonValue;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    };
    turn: {
        id: string;
        requestId: string;
        state: "routing" | "accepted" | "running" | "waiting-human" | "paused" | "terminal";
        createdAt: string;
        updatedAt: string;
        threadId: string;
        source: "group" | "prompt" | "orchestration" | "schedule";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    requestId?: string | undefined;
    runId?: string | undefined;
}>, Schema<{
    turn: {
        id: string;
        requestId: string;
        state: "routing" | "accepted" | "running" | "waiting-human" | "paused" | "terminal";
        createdAt: string;
        updatedAt: string;
        threadId: string;
        source: "group" | "prompt" | "orchestration" | "schedule";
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
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    compacted: true;
} & {
    usage?: ({
        contextTokens: number;
        contextWindow: number;
    } & {
        percent?: number | undefined;
    }) | undefined;
}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    available: boolean;
} & {
    reason?: "thread-unavailable" | "remote-unavailable" | "runtime-busy" | "pending-switch" | "ambiguous-target" | "no-warm-session" | "compact-unsupported" | undefined;
}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    items: ({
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
    })[];
} & {
    paused?: boolean | undefined;
}>> | RpcDefinition<Schema<{
    threadId: string;
    paused: boolean;
    instanceId: string;
} & {}>, Schema<{
    items: ({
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
    })[];
    paused: boolean;
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
    queueItemId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
    queueItemId: string;
    targetIndex: number;
} & {}>, Schema<{
    items: ({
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
    })[];
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
    queueItemIds: string[];
} & {}>, Schema<{
    text: string;
    items: ({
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
    })[];
    revision: number;
    keptQueueItemId: string;
    keptTurnId: string;
} & {}>> | RpcDefinition<Schema<{
    text: string;
    threadId: string;
    instanceId: string;
    queueItemId: string;
} & {
    requestId?: string | undefined;
}>, Schema<{
    text: string;
    revision: number;
    turnId: string;
    queueItemId: string;
    ok: true;
} & {
    event?: ({
        id: string;
        kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
        seq: number;
        createdAt: string;
        threadId: string;
        payload: import("./schema.js").JsonValue;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    }) | undefined;
}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    limit?: number | undefined;
    cursor?: string | undefined;
}>, Schema<{
    items: any[];
} & {
    nextCursor?: string | undefined;
}>> | RpcDefinition<Schema<{
    runId: string;
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    turn: {
        id: string;
        requestId: string;
        state: "routing" | "accepted" | "running" | "waiting-human" | "paused" | "terminal";
        createdAt: string;
        updatedAt: string;
        threadId: string;
        source: "group" | "prompt" | "orchestration" | "schedule";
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
    };
    workItems: ({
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
    })[];
    attempts: ({
        id: string;
        state: "pending" | "claimed" | "started" | "settled" | "indeterminate";
        generation: number;
        clearEpoch: number;
        revision: number;
        workItemId: string;
    } & {
        owner?: string | undefined;
        leaseExpiresAt?: string | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    runId: string;
    threadId: string;
    instanceId: string;
} & {
    limit?: number | undefined;
    attempt?: number | undefined;
    cursor?: number | undefined;
    memberTurnId?: string | undefined;
}>, Schema<{
    events: ({
        id: string;
        kind: "message" | "handoff" | "trace" | "route" | "switch" | "interaction" | "lifecycle";
        seq: number;
        createdAt: string;
        threadId: string;
        payload: import("./schema.js").JsonValue;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    })[];
    hasMore: boolean;
    recordingState: "recording" | "complete" | "interrupted" | "unavailable";
} & {
    nextSeq?: number | undefined;
    completenessReason?: string | undefined;
}>> | RpcDefinition<Schema<{} & {
    limit?: number | undefined;
    instanceId?: string | undefined;
}>, Schema<{
    interactions: ({
        id: string;
        status: "open" | "answered" | "cancelled" | "expired";
        kind: "question" | "permission" | "approval";
        createdAt: string;
        threadId: string;
        prompt: string;
        instanceId: string;
    } & {
        expiresAt?: string | undefined;
        availableOutcomes?: ("allow_once" | "allow_always" | "reject_once" | "reject_always")[] | undefined;
        turnId?: string | undefined;
        workItemId?: string | undefined;
        answer?: import("./schema.js").JsonValue | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    interactionId: string;
    instanceId: string;
    answer: string | Record<string, import("./schema.js").JsonValue>;
} & {
    requestId?: string | undefined;
}>, Schema<{
    interaction: {
        id: string;
        status: "open" | "answered" | "cancelled" | "expired";
        kind: "question" | "permission" | "approval";
        createdAt: string;
        threadId: string;
        prompt: string;
        instanceId: string;
    } & {
        expiresAt?: string | undefined;
        availableOutcomes?: ("allow_once" | "allow_always" | "reject_once" | "reject_always")[] | undefined;
        turnId?: string | undefined;
        workItemId?: string | undefined;
        answer?: import("./schema.js").JsonValue | undefined;
    };
} & {}>> | RpcDefinition<Schema<{
    agent: string;
    workspace: string;
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
    refresh?: boolean | undefined;
}>, Schema<{
    models: ({
        modelId: string;
    } & {
        name?: string | undefined;
        source?: string | undefined;
        capabilities?: string[] | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    agent: string;
    workspace: string;
    instanceId: string;
} & {
    botId?: string | undefined;
    executionInstanceId?: string | undefined;
    refresh?: boolean | undefined;
}>, Schema<{
    models: ({
        modelId: string;
    } & {
        name?: string | undefined;
        source?: string | undefined;
        capabilities?: string[] | undefined;
    })[];
    efforts: Record<string, import("./schema.js").JsonValue>;
    commands: Record<string, import("./schema.js").JsonValue>;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {}>, Schema<{
    status: {
        instanceId: string;
        online: boolean;
        capabilities: string[];
    } & {
        name?: string | undefined;
        driver?: string | undefined;
    };
} & {}>> | RpcDefinition<Schema<{} & {
    includeOffline?: boolean | undefined;
}>, Schema<{
    instances: ({
        instanceId: string;
        online: boolean;
        capabilities: string[];
    } & {
        name?: string | undefined;
        driver?: string | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    executionInstanceId: string;
} & {}>, Schema<{
    agents: ({
        name: string;
        driver: string;
    } & {
        workspaces?: string[] | undefined;
        configured?: boolean | undefined;
        installed?: "unknown" | "builtin" | "yes" | undefined;
        modelCandidates?: string[] | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    workspaces: ({
        id: string;
        status: "active" | "archived" | "removing" | "removed";
        kind: "dedicated" | "worktree" | "registered";
        cwd: string;
        name: string;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        instanceId?: string | undefined;
        parentWorkspaceId?: string | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<({
    cwd: string;
    name: string;
    instanceId: string;
    action: "create";
} & {
    executionInstanceId?: string | undefined;
}) | ({
    workspaceId: string;
    instanceId: string;
    action: "remove";
} & {
    executionInstanceId?: string | undefined;
}) | ({
    name: string;
    workspaceId: string;
    instanceId: string;
    action: "rename";
} & {
    executionInstanceId?: string | undefined;
})>, Schema<{
    workspace: {
        id: string;
        status: "active" | "archived" | "removing" | "removed";
        kind: "dedicated" | "worktree" | "registered";
        cwd: string;
        name: string;
        revision: number;
        createdAt: string;
        updatedAt: string;
    } & {
        instanceId?: string | undefined;
        parentWorkspaceId?: string | undefined;
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    members: ({
        id: string;
        role: "lead" | "member" | "observer";
        profileId: string;
        revision: number;
        threadId: string;
        enabled: boolean;
    } & {
        memoryCursor?: string | undefined;
        runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<({
    botId: string;
    threadId: string;
    instanceId: string;
    action: "add";
} & {
    role?: "lead" | "member" | "observer" | undefined;
}) | ({
    threadId: string;
    instanceId: string;
    action: "update";
    participantId: string;
} & {
    role?: "lead" | "member" | "observer" | undefined;
    enabled?: boolean | undefined;
})>, Schema<{
    member: {
        id: string;
        role: "lead" | "member" | "observer";
        profileId: string;
        revision: number;
        threadId: string;
        enabled: boolean;
    } & {
        memoryCursor?: string | undefined;
        runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
    };
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
    participantId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {}>, Schema<{
    policy: {
        routing: "automatic" | "lead" | "manual";
        collaboration: "roundtable" | "none" | "dispatch";
        memory: "on" | "off";
        isolation: "shared" | "dedicated" | "worktree";
    } & {};
} & {}>> | RpcDefinition<Schema<{
    threadId: string;
    instanceId: string;
} & {
    routing?: "automatic" | "lead" | "manual" | undefined;
    collaboration?: "roundtable" | "none" | "dispatch" | undefined;
    memory?: "on" | "off" | undefined;
    isolation?: "shared" | "dedicated" | "worktree" | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    policy: {
        routing: "automatic" | "lead" | "manual";
        collaboration: "roundtable" | "none" | "dispatch";
        memory: "on" | "off";
        isolation: "shared" | "dedicated" | "worktree";
    } & {};
    revision: number;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    path: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    content: string;
    path: string;
} & {
    revision?: number | undefined;
}>> | RpcDefinition<Schema<{
    content: string;
    instanceId: string;
    path: string;
} & {
    executionInstanceId?: string | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    revision: number;
    path: string;
} & {}>> | RpcDefinition<Schema<{
    workspace: string;
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    diff: import("./schema.js").JsonValue;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {
    cols?: number | undefined;
    rows?: number | undefined;
    threadId?: string | undefined;
    exclusive?: boolean | undefined;
}>, Schema<{
    cols: number;
    rows: number;
    generation: string;
    terminalId: string;
} & {}>> | RpcDefinition<Schema<{
    terminalId: string;
    dataBase64: string;
    instanceId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    cols: number;
    rows: number;
    terminalId: string;
    instanceId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    terminalId: string;
    instanceId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {}>, Schema<{
    streamId: string;
    expiresAt: number;
    wsPath: string;
    security: "password" | "token" | "none";
} & {}>> | RpcDefinition<Schema<{
    streamId: string;
    instanceId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{} & {}>, Schema<{
    plugins: ({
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
    } & {})[];
} & {}>> | RpcDefinition<Schema<{
    enabled: boolean;
    pluginId: string;
} & {
    config?: import("./schema.js").JsonValue | undefined;
}>, Schema<{
    plugin: {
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
    } & {};
} & {}>> | RpcDefinition<Schema<{
    scope: "user" | "instance";
} & {
    key?: string | undefined;
    instanceId?: string | undefined;
}>, Schema<{
    value: import("./schema.js").JsonValue;
} & {}>> | RpcDefinition<Schema<{
    key: string;
    value: import("./schema.js").JsonValue;
    scope: "user" | "instance";
} & {
    instanceId?: string | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    revision: number;
} & {}>>)[];
