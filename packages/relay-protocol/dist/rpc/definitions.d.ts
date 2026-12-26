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
        kind?: "session" | "direct" | "group" | "topic" | undefined;
        limit?: number | undefined;
        instanceId?: string | undefined;
        usage?: "chat" | "team-internal" | undefined;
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
        };
    } & {}>>;
    readonly "threads.create": RpcDefinition<Schema<{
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
        };
    } & {}>>;
    readonly "threads.update": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {
        title?: string | undefined;
        settings?: Record<string, import("./schema.js").JsonValue> | undefined;
        expectedRevision?: number | undefined;
    }>, Schema<{
        thread: {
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
        };
    } & {}>>;
    readonly "threads.delete": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
        mode: "detach" | "delete";
    } & {
        expectedRevision?: number | undefined;
    }>, Schema<{
        ok: true;
    } & {}>>;
    readonly "threads.fork": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {
        title?: string | undefined;
        executionInstanceId?: string | undefined;
        atMessageId?: string | undefined;
        atRunId?: string | undefined;
        targetAgent?: string | undefined;
        targetKind?: "session" | undefined;
        handoffMode?: "none" | "summary" | "full" | undefined;
        detachParent?: boolean | undefined;
    }>, Schema<{
        thread: {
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
        };
    } & {}>>;
    readonly "threads.switch.set": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
        target: {
            agent: string;
        } & {
            model?: string | undefined;
            effort?: string | undefined;
            executionInstanceId?: string | undefined;
        };
    } & {
        expectedRevision?: number | undefined;
    }>, Schema<{
        thread: {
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
        };
    } & {}>>;
    readonly "threads.switch.cancel": RpcDefinition<Schema<{
        instanceId: string;
        revision: number;
        threadId: string;
    } & {}>, Schema<{
        thread: {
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
        };
    } & {}>>;
    readonly "threads.timeline.get": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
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
            payload: import("./schema.js").JsonValue;
            createdAt: string;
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
        requestId: string;
        text: string;
        instanceId: string;
        threadId: string;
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
            payload: import("./schema.js").JsonValue;
            createdAt: string;
            threadId: string;
        } & {
            turnId?: string | undefined;
            memberId?: string | undefined;
            workItemId?: string | undefined;
        };
        turn: {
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
        };
    } & {}>>;
    readonly "turns.cancel": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {
        requestId?: string | undefined;
        runId?: string | undefined;
    }>, Schema<{
        turn: {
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
        };
    } & {}>>;
    readonly "turns.compact": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {}>, Schema<{
        compacted: true;
    } & {
        usage?: ({
            contextTokens: number;
            contextWindow: number;
        } & {
            percent?: number | undefined;
        }) | undefined;
    }>>;
    readonly "turns.compact.status": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {}>, Schema<{
        available: boolean;
    } & {
        reason?: "thread-unavailable" | "remote-unavailable" | "runtime-busy" | "pending-switch" | "ambiguous-target" | "no-warm-session" | "compact-unsupported" | undefined;
    }>>;
    readonly "turns.queue.list": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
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
    }>>;
    readonly "turns.queue.pause": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
        paused: boolean;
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
    } & {}>>;
    readonly "turns.queue.cancel": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
        queueItemId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "turns.queue.move": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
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
    } & {}>>;
    readonly "turns.queue.merge": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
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
    } & {}>>;
    readonly "turns.queue.edit": RpcDefinition<Schema<{
        text: string;
        instanceId: string;
        threadId: string;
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
            payload: import("./schema.js").JsonValue;
            createdAt: string;
            threadId: string;
        } & {
            turnId?: string | undefined;
            memberId?: string | undefined;
            workItemId?: string | undefined;
        }) | undefined;
    }>>;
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
        runId: string;
        instanceId: string;
        threadId: string;
    } & {}>, Schema<{
        turn: {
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
    } & {}>>;
    readonly "turns.trace.get": RpcDefinition<Schema<{
        runId: string;
        instanceId: string;
        threadId: string;
    } & {
        limit?: number | undefined;
        memberTurnId?: string | undefined;
        attempt?: number | undefined;
        cursor?: number | undefined;
    }>, Schema<{
        events: ({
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
        })[];
        hasMore: boolean;
        recordingState: "recording" | "complete" | "interrupted" | "unavailable";
    } & {
        nextSeq?: number | undefined;
        completenessReason?: string | undefined;
    }>>;
    readonly "interactions.list": RpcDefinition<Schema<{} & {
        limit?: number | undefined;
        instanceId?: string | undefined;
    }>, Schema<{
        interactions: ({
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
        })[];
    } & {}>>;
    readonly "interactions.respond": RpcDefinition<Schema<{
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
        };
    } & {}>>;
    readonly "runtime.models.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "runtime.capabilities.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "runtime.health.get": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "remote.instances.list": RpcDefinition<Schema<{} & {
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
    } & {}>>;
    readonly "remote.agents.list": RpcDefinition<Schema<{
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
    } & {}>>;
    readonly "workspaces.list": RpcDefinition<Schema<{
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
            createdAt: string;
            updatedAt: string;
            revision: number;
        } & {
            instanceId?: string | undefined;
            parentWorkspaceId?: string | undefined;
        })[];
    } & {}>>;
    readonly "workspaces.mutate": RpcDefinition<Schema<({
        cwd: string;
        name: string;
        instanceId: string;
        action: "create";
    } & {
        executionInstanceId?: string | undefined;
    }) | ({
        instanceId: string;
        workspaceId: string;
        action: "remove";
    } & {
        executionInstanceId?: string | undefined;
    }) | ({
        name: string;
        instanceId: string;
        workspaceId: string;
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
            createdAt: string;
            updatedAt: string;
            revision: number;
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
            role: "lead" | "member" | "observer";
            profileId: string;
            revision: number;
            threadId: string;
            enabled: boolean;
        } & {
            memoryCursor?: string | undefined;
            runtimeBinding?: Record<string, import("./schema.js").JsonValue> | undefined;
        })[];
    } & {}>>;
    readonly "participants.mutate": RpcDefinition<Schema<({
        botId: string;
        instanceId: string;
        threadId: string;
        action: "add";
    } & {
        role?: "lead" | "member" | "observer" | undefined;
    }) | ({
        instanceId: string;
        threadId: string;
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
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "dispatch" | "none";
            memory: "on" | "off";
            isolation: "shared" | "dedicated" | "worktree";
        } & {};
    } & {}>>;
    readonly "policies.update": RpcDefinition<Schema<{
        instanceId: string;
        threadId: string;
    } & {
        routing?: "automatic" | "lead" | "manual" | undefined;
        collaboration?: "roundtable" | "dispatch" | "none" | undefined;
        memory?: "on" | "off" | undefined;
        isolation?: "shared" | "dedicated" | "worktree" | undefined;
        expectedRevision?: number | undefined;
    }>, Schema<{
        policy: {
            routing: "automatic" | "lead" | "manual";
            collaboration: "roundtable" | "dispatch" | "none";
            memory: "on" | "off";
            isolation: "shared" | "dedicated" | "worktree";
        } & {};
        revision: number;
    } & {}>>;
    readonly "files.read": RpcDefinition<Schema<{
        instanceId: string;
        path: string;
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
        instanceId: string;
        path: string;
    } & {
        executionInstanceId?: string | undefined;
        expectedRevision?: number | undefined;
    }>, Schema<{
        revision: number;
        path: string;
    } & {}>>;
    readonly "files.diff": RpcDefinition<Schema<{
        workspace: string;
        instanceId: string;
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
        exclusive?: boolean | undefined;
    }>, Schema<{
        cols: number;
        rows: number;
        generation: string;
        terminalId: string;
    } & {}>>;
    readonly "terminal.input": RpcDefinition<Schema<{
        terminalId: string;
        dataBase64: string;
        instanceId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "terminal.resize": RpcDefinition<Schema<{
        cols: number;
        rows: number;
        terminalId: string;
        instanceId: string;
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
        streamId: string;
        expiresAt: number;
        wsPath: string;
        security: "password" | "token" | "none";
    } & {}>>;
    readonly "desktop.close": RpcDefinition<Schema<{
        streamId: string;
        instanceId: string;
    } & {}>, Schema<{
        ok: true;
    } & {}>>;
    readonly "team.members.list": RpcDefinition<Schema<{
        leadThreadId: string;
        instanceId: string;
    } & {}>, Schema<{
        members: ({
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
        })[];
        dispatches: ({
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
        })[];
    } & {}>>;
    readonly "team.members.create": RpcDefinition<Schema<{
        leadThreadId: string;
        instanceId: string;
    } & {
        requestId?: string | undefined;
        agent?: string | undefined;
        model?: string | undefined;
        effort?: string | undefined;
        memberInstanceId?: string | undefined;
        label?: string | undefined;
        roleTemplateId?: string | undefined;
        roleName?: string | undefined;
        readOnly?: boolean | undefined;
        rolePrompt?: string | undefined;
        workspaceId?: string | undefined;
    }>, Schema<{
        member: {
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
        };
        thread: {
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
        };
    } & {}>>;
    readonly "team.members.attach": RpcDefinition<Schema<{
        leadThreadId: string;
        instanceId: string;
        memberThreadId: string;
    } & {
        memberInstanceId?: string | undefined;
        label?: string | undefined;
        roleTemplateId?: string | undefined;
        roleName?: string | undefined;
        readOnly?: boolean | undefined;
        rolePrompt?: string | undefined;
    }>, Schema<{
        member: {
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
        };
        alreadyMember: boolean;
    } & {}>>;
    readonly "team.members.detach": RpcDefinition<Schema<{
        leadThreadId: string;
        instanceId: string;
        memberThreadId: string;
    } & {
        stopActiveTurn?: boolean | undefined;
    }>, Schema<{
        detached: boolean;
    } & {
        stoppedTurnId?: string | undefined;
    }>>;
    readonly "team.members.dispatch": RpcDefinition<Schema<{
        requestId: string;
        text: string;
        leadThreadId: string;
        instanceId: string;
        memberThreadIds: string[];
    } & {}>, Schema<{
        dispatches: ({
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
        })[];
    } & {}>>;
    readonly "team.dispatches.list": RpcDefinition<Schema<{
        leadThreadId: string;
        instanceId: string;
    } & {
        limit?: number | undefined;
    }>, Schema<{
        dispatches: ({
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
        })[];
    } & {}>>;
    readonly "team.templates.list": RpcDefinition<Schema<{
        instanceId: string;
    } & {}>, Schema<{
        roles: ({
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
        })[];
        presets: ({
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
        } & {})[];
    } & {}>>;
    readonly "team.templates.mutate": RpcDefinition<Schema<({
        kind: "role";
        name: string;
        instanceId: string;
        readOnly: boolean;
        prompt: string;
    } & {
        id?: string | undefined;
        description?: string | undefined;
        defaultAgent?: string | undefined;
        defaultModel?: string | undefined;
        defaultEffort?: string | undefined;
    }) | ({
        kind: "preset";
        name: string;
        instanceId: string;
        slots: ({} & {
            agent?: string | undefined;
            model?: string | undefined;
            effort?: string | undefined;
            memberInstanceId?: string | undefined;
            label?: string | undefined;
            roleTemplateId?: string | undefined;
            roleName?: string | undefined;
            readOnly?: boolean | undefined;
            rolePrompt?: string | undefined;
        })[];
    } & {
        id?: string | undefined;
        description?: string | undefined;
    })>, Schema<{} & {
        role?: ({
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
        }) | undefined;
        preset?: ({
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
        } & {}) | undefined;
    }>>;
    readonly "team.templates.remove": RpcDefinition<Schema<{
        id: string;
        kind: "role" | "preset";
        instanceId: string;
    } & {}>, Schema<{
        removed: boolean;
    } & {}>>;
    readonly "plugins.list": RpcDefinition<Schema<{} & {}>, Schema<{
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
        } & {
            requires?: string[] | undefined;
            optionalRequires?: string[] | undefined;
            inheritedDisabled?: boolean | undefined;
        })[];
    } & {}>>;
    readonly "plugins.set": RpcDefinition<Schema<{
        enabled: boolean;
        pluginId: string;
    } & {
        config?: import("./schema.js").JsonValue | undefined;
        cascade?: boolean | undefined;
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
        } & {
            requires?: string[] | undefined;
            optionalRequires?: string[] | undefined;
            inheritedDisabled?: boolean | undefined;
        };
    } & {}>>;
    readonly "settings.get": RpcDefinition<Schema<{
        scope: "user" | "instance";
    } & {
        key?: string | undefined;
        instanceId?: string | undefined;
    }>, Schema<{
        value: import("./schema.js").JsonValue;
    } & {}>>;
    readonly "settings.update": RpcDefinition<Schema<{
        key: string;
        value: import("./schema.js").JsonValue;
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
