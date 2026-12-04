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
        kind: "message" | "handoff" | "interaction" | "trace" | "route" | "switch" | "lifecycle";
        createdAt: string;
        seq: number;
        payload: import("./schema.js").JsonValue;
        threadId: string;
    } & {
        turnId?: string | undefined;
        memberId?: string | undefined;
        workItemId?: string | undefined;
    };
    type: "thread.event";
    instanceId: string;
    seq: number;
    threadId: string;
} & {}) | ({
    type: "interaction.updated";
    interaction: {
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
    };
} & {}) | ({
    status: {
        instanceId: string;
        online: boolean;
        capabilities: string[];
    } & {
        driver?: string | undefined;
    };
    type: "runtime.status";
} & {}) | ({
    type: "terminal.output";
    terminalId: string;
    instanceId: string;
    generation: string;
    epoch: number;
    dataBase64: string;
    sequence: number;
} & {}) | ({
    type: "plugin.changed";
    revision: number;
    enabled: boolean;
    pluginId: string;
} & {})>;
export type RealtimeEvent = Infer<typeof realtimeEventSchema>;
export declare const parseRealtimeEvent: (value: unknown) => RealtimeEvent;
export declare const coreRpcDefinitions: (RpcDefinition<Schema<{} & {
    kind?: "session" | "topic" | "group" | "direct" | undefined;
    instanceId?: string | undefined;
    limit?: number | undefined;
    cursor?: string | undefined;
}>, Schema<{
    items: any[];
} & {
    nextCursor?: string | undefined;
}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    kind: "session" | "topic" | "group" | "direct";
    instanceId: string;
} & {
    agent?: string | undefined;
    title?: string | undefined;
    botId?: string | undefined;
    workspace?: string | undefined;
    executionInstanceId?: string | undefined;
    parentThreadId?: string | undefined;
    groupId?: string | undefined;
}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    title?: string | undefined;
    expectedRevision?: number | undefined;
    settings?: Record<string, import("./schema.js").JsonValue> | undefined;
}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    archived: boolean;
    threadId: string;
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    mode: "delete" | "detach";
    threadId: string;
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    handoffMode?: "summary" | "none" | "full" | undefined;
    executionInstanceId?: string | undefined;
    targetAgent?: string | undefined;
    atMessageId?: string | undefined;
    atRunId?: string | undefined;
}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    target: {
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    };
    threadId: string;
} & {
    expectedRevision?: number | undefined;
}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    revision: number;
    threadId: string;
} & {}>, Schema<{
    thread: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    limit?: number | undefined;
    afterSeq?: number | undefined;
    beforeSeq?: number | undefined;
}>, Schema<{
    revision: number;
    clearEpoch: number;
    events: ({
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
    })[];
    hasMore: boolean;
} & {
    nextSeq?: number | undefined;
}>> | RpcDefinition<Schema<{
    text: string;
    instanceId: string;
    requestId: string;
    threadId: string;
} & {
    target?: ({
        agent: string;
    } & {
        model?: string | undefined;
        effort?: string | undefined;
        executionInstanceId?: string | undefined;
    }) | undefined;
    attachments?: ({
        id: string;
        kind: "image" | "file" | "audio" | "video";
        size: number;
        filename: string;
        mimeType: string;
    } & {
        filePath?: string | undefined;
    })[] | undefined;
    mentions?: ({
        handle: string;
        range: number[];
    } & {})[] | undefined;
}>, Schema<{
    event: {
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
    };
    turn: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    runId?: string | undefined;
    requestId?: string | undefined;
}>, Schema<{
    turn: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {}>, Schema<{
    items: ({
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
    })[];
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    queueItemId: string;
    threadId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    limit?: number | undefined;
    cursor?: string | undefined;
}>, Schema<{
    items: any[];
} & {
    nextCursor?: string | undefined;
}>> | RpcDefinition<Schema<{
    instanceId: string;
    runId: string;
    threadId: string;
} & {}>, Schema<{
    attempts: ({
        id: string;
        revision: number;
        clearEpoch: number;
        state: "pending" | "indeterminate" | "claimed" | "started" | "settled";
        generation: number;
        workItemId: string;
    } & {
        owner?: string | undefined;
        leaseExpiresAt?: string | undefined;
    })[];
    turn: {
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
    };
    workItems: ({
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
    })[];
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    runId: string;
    threadId: string;
} & {
    memberTurnId?: string | undefined;
    attempt?: number | undefined;
    limit?: number | undefined;
    cursor?: number | undefined;
}>, Schema<{
    recordingState: "unavailable" | "recording" | "complete" | "interrupted";
    events: ({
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
    })[];
    hasMore: boolean;
} & {
    completenessReason?: string | undefined;
    nextSeq?: number | undefined;
}>> | RpcDefinition<Schema<{} & {
    instanceId?: string | undefined;
    limit?: number | undefined;
}>, Schema<{
    interactions: ({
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
    })[];
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    interactionId: string;
    answer: string | Record<string, import("./schema.js").JsonValue>;
} & {
    requestId?: string | undefined;
}>, Schema<{
    interaction: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    agent: string;
    instanceId: string;
    workspace: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    models: ({
        modelId: string;
    } & {
        source?: string | undefined;
        name?: string | undefined;
        capabilities?: string[] | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<{
    agent: string;
    instanceId: string;
    workspace: string;
} & {
    botId?: string | undefined;
    executionInstanceId?: string | undefined;
}>, Schema<{
    efforts: Record<string, import("./schema.js").JsonValue>;
    models: ({
        modelId: string;
    } & {
        source?: string | undefined;
        name?: string | undefined;
        capabilities?: string[] | undefined;
    })[];
    commands: Record<string, import("./schema.js").JsonValue>;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {}>, Schema<{
    status: {
        instanceId: string;
        online: boolean;
        capabilities: string[];
    } & {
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
    })[];
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    workspaces: ({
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
    })[];
} & {}>> | RpcDefinition<Schema<({
    name: string;
    instanceId: string;
    cwd: string;
    action: "create";
} & {
    executionInstanceId?: string | undefined;
}) | ({
    instanceId: string;
    action: "remove";
    workspaceId: string;
} & {
    executionInstanceId?: string | undefined;
}) | ({
    name: string;
    instanceId: string;
    action: "rename";
    workspaceId: string;
} & {
    executionInstanceId?: string | undefined;
})>, Schema<{
    workspace: {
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
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {}>, Schema<{
    members: ({
        id: string;
        revision: number;
        role: "lead" | "member" | "observer";
        enabled: boolean;
        profileId: string;
        threadId: string;
    } & {
        memoryCursor?: string | undefined;
        runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
    })[];
} & {}>> | RpcDefinition<Schema<({
    instanceId: string;
    botId: string;
    action: "add";
    threadId: string;
} & {
    role?: "lead" | "member" | "observer" | undefined;
}) | ({
    instanceId: string;
    action: "update";
    threadId: string;
    participantId: string;
} & {
    role?: "lead" | "member" | "observer" | undefined;
    enabled?: boolean | undefined;
})>, Schema<{
    member: {
        id: string;
        revision: number;
        role: "lead" | "member" | "observer";
        enabled: boolean;
        profileId: string;
        threadId: string;
    } & {
        memoryCursor?: string | undefined;
        runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
    };
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
    participantId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {}>, Schema<{
    policy: {
        isolation: "shared" | "worktree" | "dedicated";
        routing: "lead" | "automatic" | "manual";
        collaboration: "none" | "roundtable" | "dispatch";
        memory: "off" | "on";
    } & {};
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    threadId: string;
} & {
    isolation?: "shared" | "worktree" | "dedicated" | undefined;
    routing?: "lead" | "automatic" | "manual" | undefined;
    expectedRevision?: number | undefined;
    collaboration?: "none" | "roundtable" | "dispatch" | undefined;
    memory?: "off" | "on" | undefined;
}>, Schema<{
    revision: number;
    policy: {
        isolation: "shared" | "worktree" | "dedicated";
        routing: "lead" | "automatic" | "manual";
        collaboration: "none" | "roundtable" | "dispatch";
        memory: "off" | "on";
    } & {};
} & {}>> | RpcDefinition<Schema<{
    path: string;
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
}>, Schema<{
    content: string;
    path: string;
} & {
    revision?: number | undefined;
}>> | RpcDefinition<Schema<{
    content: string;
    path: string;
    instanceId: string;
} & {
    executionInstanceId?: string | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    path: string;
    revision: number;
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    workspace: string;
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
}>, Schema<{
    terminalId: string;
    generation: string;
    cols: number;
    rows: number;
} & {}>> | RpcDefinition<Schema<{
    terminalId: string;
    instanceId: string;
    dataBase64: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{
    terminalId: string;
    instanceId: string;
    cols: number;
    rows: number;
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
    expiresAt: number;
    streamId: string;
    wsPath: string;
    security: "none" | "password" | "token";
} & {}>> | RpcDefinition<Schema<{
    instanceId: string;
    streamId: string;
} & {}>, Schema<{
    ok: true;
} & {}>> | RpcDefinition<Schema<{} & {}>, Schema<{
    plugins: ({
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
    } & {})[];
} & {}>> | RpcDefinition<Schema<{
    enabled: boolean;
    pluginId: string;
} & {
    config?: import("./schema.js").JsonValue | undefined;
}>, Schema<{
    plugin: {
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
    } & {};
} & {}>> | RpcDefinition<Schema<{
    scope: "user" | "instance";
} & {
    instanceId?: string | undefined;
    key?: string | undefined;
}>, Schema<{
    value: import("./schema.js").JsonValue;
} & {}>> | RpcDefinition<Schema<{
    value: import("./schema.js").JsonValue;
    key: string;
    scope: "user" | "instance";
} & {
    instanceId?: string | undefined;
    expectedRevision?: number | undefined;
}>, Schema<{
    revision: number;
} & {}>>)[];
