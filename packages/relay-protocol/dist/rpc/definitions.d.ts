import { type Infer, type Schema } from "./schema.js";
import { type ThreadKind } from "./entities.js";
export interface RpcDefinition<I extends Schema<any> = Schema<any>, O extends Schema<any> = Schema<any>> {
    readonly name: string;
    readonly domain: string;
    readonly input: I;
    readonly output: O;
}
export declare function defineRpc<I extends Schema<any>, O extends Schema<any>>(name: string, domain: string, input: I, output: O): RpcDefinition<I, O>;
export declare const CORE_RPCS: {
    readonly "threads.list": RpcDefinition<Schema<{} & {
        kind?: "session" | "topic" | "group" | "direct" | undefined;
        instanceId?: string | undefined;
        limit?: number | undefined;
        cursor?: string | undefined;
    }>, Schema<{
        items: any[];
    } & {
        nextCursor?: string | undefined;
    }>>;
    readonly "threads.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.create": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.update": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.archive": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.delete": RpcDefinition<Schema<{
        instanceId: string;
        mode: "delete" | "detach";
        threadId: string;
    } & {
        expectedRevision?: number | undefined;
    }>, Schema<{
        ok: true;
    } & {}>>;
    readonly "threads.fork": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.switch.set": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.switch.cancel": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "threads.timeline.get": RpcDefinition<Schema<{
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
    }>>;
    readonly "turns.send": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "turns.cancel": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "turns.queue.list": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "turns.queue.cancel": RpcDefinition<Schema<{
        instanceId: string;
        queueItemId: string;
        threadId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "turns.runs.list": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {
        limit?: number | undefined;
        cursor?: string | undefined;
    }>, Schema<{
        items: any[];
    } & {
        nextCursor?: string | undefined;
    }>>;
    readonly "turns.runs.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "turns.trace.get": RpcDefinition<Schema<{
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
    }>>;
    readonly "interactions.list": RpcDefinition<Schema<{} & {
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
    } & {}>>;
    readonly "interactions.respond": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "runtime.models.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "runtime.capabilities.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "runtime.health.get": RpcDefinition<Schema<{
        instanceId: string;
    } & {}>, Schema<{
        status: {
            instanceId: string;
            online: boolean;
            capabilities: string[];
        } & {
            driver?: string | undefined;
        };
    } & {}>>;
    readonly "remote.instances.list": RpcDefinition<Schema<{} & {
        includeOffline?: boolean | undefined;
    }>, Schema<{
        instances: ({
            instanceId: string;
            online: boolean;
            capabilities: string[];
        } & {
            driver?: string | undefined;
        })[];
    } & {}>>;
    readonly "remote.agents.list": RpcDefinition<Schema<{
        executionInstanceId: string;
    } & {}>, Schema<{
        agents: ({
            name: string;
            driver: string;
        } & {
            workspaces?: string[] | undefined;
        })[];
    } & {}>>;
    readonly "workspaces.list": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "workspaces.mutate": RpcDefinition<Schema<({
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
    } & {}>>;
    readonly "participants.list": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "participants.mutate": RpcDefinition<Schema<({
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
    } & {}>>;
    readonly "participants.remove": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
        participantId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "policies.get": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {}>, Schema<{
        policy: {
            isolation: "shared" | "worktree" | "dedicated";
            routing: "lead" | "automatic" | "manual";
            collaboration: "none" | "roundtable" | "dispatch";
            memory: "off" | "on";
        } & {};
    } & {}>>;
    readonly "policies.update": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "files.read": RpcDefinition<Schema<{
        path: string;
        instanceId: string;
    } & {
        executionInstanceId?: string | undefined;
    }>, Schema<{
        content: string;
        path: string;
    } & {
        revision?: number | undefined;
    }>>;
    readonly "files.write": RpcDefinition<Schema<{
        content: string;
        path: string;
        instanceId: string;
    } & {
        executionInstanceId?: string | undefined;
        expectedRevision?: number | undefined;
    }>, Schema<{
        path: string;
        revision: number;
    } & {}>>;
    readonly "files.diff": RpcDefinition<Schema<{
        instanceId: string;
        workspace: string;
    } & {
        executionInstanceId?: string | undefined;
    }>, Schema<{
        diff: import("./schema.js").JsonValue;
    } & {}>>;
    readonly "terminal.open": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "terminal.input": RpcDefinition<Schema<{
        terminalId: string;
        instanceId: string;
        dataBase64: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "terminal.resize": RpcDefinition<Schema<{
        terminalId: string;
        instanceId: string;
        cols: number;
        rows: number;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "terminal.close": RpcDefinition<Schema<{
        terminalId: string;
        instanceId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "desktop.open": RpcDefinition<Schema<{
        instanceId: string;
    } & {}>, Schema<{
        expiresAt: number;
        streamId: string;
        wsPath: string;
        security: "none" | "password" | "token";
    } & {}>>;
    readonly "desktop.close": RpcDefinition<Schema<{
        instanceId: string;
        streamId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "plugins.list": RpcDefinition<Schema<{} & {}>, Schema<{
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
    } & {}>>;
    readonly "plugins.set": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "settings.get": RpcDefinition<Schema<{
        scope: "user" | "instance";
    } & {
        instanceId?: string | undefined;
        key?: string | undefined;
    }>, Schema<{
        value: import("./schema.js").JsonValue;
    } & {}>>;
    readonly "settings.update": RpcDefinition<Schema<{
        value: import("./schema.js").JsonValue;
        key: string;
        scope: "user" | "instance";
    } & {
        instanceId?: string | undefined;
        expectedRevision?: number | undefined;
    }>, Schema<{
        revision: number;
    } & {}>>;
};
export type CoreRpcName = keyof typeof CORE_RPCS;
export type CoreRpcMap = {
    [K in CoreRpcName]: (typeof CORE_RPCS)[K];
};
export declare const CORE_RPC_NAMES: CoreRpcName[];
export type CoreRpcInput<K extends CoreRpcName> = Infer<(typeof CORE_RPCS)[K]["input"]>;
export type CoreRpcOutput<K extends CoreRpcName> = Infer<(typeof CORE_RPCS)[K]["output"]>;
export type { ThreadKind };
