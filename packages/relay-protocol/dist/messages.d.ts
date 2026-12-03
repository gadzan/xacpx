import type { BotAvatarConfig } from "./bot-avatar.js";
import type { AgentMention } from "./agent-mentions.js";
import type { AgentAddressDto, AgentCatalogEntryDto, AgentCommandDto, AgentDto, AgentMessageCompletionMode, AgentMessageCompletionStatus, ControlEventDto, FsDiffFileDto, FsEntryDto, FsSearchHitDto, InteractionRequestDto, InteractionResponseDto, InteractionWithdrawDto, OrchestrationTaskDto, PublishedAgentEndpointDto, ScheduledOriginDto, ScheduledTaskDto, SessionDto, SwitchIntentDto, SwitchTargetDto, PendingTopicSwitchDto, ToolStepDto, TurnPartDto, UsageBreakdownDto, UsageCostDto, WorkspaceDto, BotDetailDto, BotRemovalPreviewDto, BotSummaryDto, LifecycleOperationDto, ConversationDetailDto, ConversationHistoryResponseDto, ConversationPromptResponseDto, ConversationTargetDto, ConversationRunDetailDto, ConversationRunHistoryDetailDto, ConversationRunTraceDto, ConversationRunDto, ConversationSummaryDto, ConversationTimelineDto, ConversationTurnCorrelationDto, GroupDetailDto, GroupSummaryDto, GroupTopicCreateTargetDto, TopicImpactDto, TopicSummaryDto } from "./dtos.js";
import type { JevSettingsDto, JevTestResult } from "./jev-settings.js";
export declare const MSG: {
    readonly instanceRegister: "instance.register";
    readonly instanceAuth: "instance.auth";
    readonly instanceEvent: "instance.event";
    readonly instanceStateSync: "instance.state.sync";
    /** Hub → connector: the persisted `recoveryId`s from a just-committed
     *  `instance.state.sync` (or a live `turn-finished`). The connector retires its
     *  finished-offline FIFO entries ONLY on this ack — a ws flush callback only
     *  proves the frame left the process, not that the hub committed the rows, so
     *  confirming on flush would drop entries when the hub dies before the SQLite
     *  commit (a permanent history hole on the next reconnect). */
    readonly instanceRecoveryAck: "instance.recovery.ack";
    readonly instanceNotice: "instance.notice";
    readonly sessionsList: "control.sessions.list";
    readonly sessionsCreate: "control.sessions.create";
    readonly sessionsNativeList: "control.sessions.native.list";
    /**
     * Recover an ordinary session's prior transcript from the agent's own on-disk
     * record.
     *
     * The dashboard keeps a client-side cache, but that cache is only a speed-up:
     * the daemon is the source of truth. Without this request a session opened on a
     * fresh browser (or after the in-memory transcript was lost) has no way back to
     * history the daemon can still read.
     */
    readonly sessionsHistory: "control.sessions.history";
    readonly sessionsRemove: "control.sessions.remove";
    readonly sessionsArchive: "control.sessions.archive";
    readonly sessionsUnarchive: "control.sessions.unarchive";
    readonly sessionsRename: "control.sessions.rename";
    readonly sessionsFork: "control.sessions.fork";
    readonly sessionsClear: "control.sessions.clear";
    readonly agentsList: "control.agents.list";
    readonly workspacesList: "control.workspaces.list";
    readonly workspacesCreate: "control.workspaces.create";
    readonly agentsCatalog: "control.agents.catalog";
    readonly agentsCreate: "control.agents.create";
    readonly agentsRemove: "control.agents.remove";
    readonly workspacesRemove: "control.workspaces.remove";
    readonly prompt: "control.prompt";
    readonly promptCancel: "control.prompt.cancel";
    readonly queueCancel: "control.queue.cancel";
    readonly commandExecute: "control.command.execute";
    readonly scheduledList: "control.scheduled.list";
    readonly scheduledCreate: "control.scheduled.create";
    readonly scheduledCancel: "control.scheduled.cancel";
    readonly orchestrationList: "control.orchestration.list";
    readonly orchestrationGet: "control.orchestration.get";
    readonly orchestrationCancel: "control.orchestration.cancel";
    readonly fsList: "control.fs.list";
    readonly fsBrowse: "control.fs.browse";
    readonly fsRead: "control.fs.read";
    readonly fsDiff: "control.fs.diff";
    readonly fsSearch: "control.fs.search";
    readonly fsCreate: "control.fs.create";
    readonly fsRename: "control.fs.rename";
    readonly fsDelete: "control.fs.delete";
    readonly fsCopy: "control.fs.copy";
    readonly fsDownload: "control.fs.download";
    readonly fsWrite: "control.fs.write";
    readonly gitStatus: "control.git.status";
    readonly gitStage: "control.git.stage";
    readonly gitUnstage: "control.git.unstage";
    readonly gitUntrack: "control.git.untrack";
    readonly gitDiscard: "control.git.discard";
    readonly gitCommit: "control.git.commit";
    readonly gitFetch: "control.git.fetch";
    readonly gitPull: "control.git.pull";
    readonly gitPush: "control.git.push";
    readonly gitCheckout: "control.git.checkout";
    readonly gitWorktreeCreate: "control.git.worktree.create";
    readonly upload: "control.upload";
    readonly sessionModelGet: "control.session.model.get";
    readonly sessionSwitchSet: "control.session.switch.set";
    readonly sessionSwitchCancel: "control.session.switch.cancel";
    readonly agentsCapabilitiesGet: "control.agents.capabilities.get";
    readonly conversationRouterGet: "control.conversations.router.get";
    readonly conversationRouterSet: "control.conversations.router.set";
    readonly conversationRouterUpdate: "control.conversations.router.update";
    readonly jevGet: "control.jev.get";
    readonly jevUpdate: "control.jev.update";
    readonly jevTest: "control.jev.test";
    readonly sessionModelSet: "control.session.model.set";
    readonly sessionEffortGet: "control.session.effort.get";
    readonly sessionEffortSet: "control.session.effort.set";
    readonly terminalCreate: "control.terminal.create";
    readonly terminalAttach: "control.terminal.attach";
    /** Legacy live-PTY input AND recoverable RMUX input share this wire name; payload shape differs by capability path. */
    readonly terminalInput: "instance.terminal.input";
    /** Legacy live-PTY resize AND recoverable RMUX resize share this wire name; payload shape differs by capability path. */
    readonly terminalResize: "instance.terminal.resize";
    readonly terminalClose: "instance.terminal.close";
    readonly terminalOpen: "instance.terminal.open";
    readonly terminalTakeControl: "instance.terminal.take-control";
    readonly terminalResync: "instance.terminal.resync";
    readonly terminalTerminate: "instance.terminal.terminate";
    readonly terminalStreamStart: "instance.terminal.stream-start";
    readonly terminalHeartbeat: "instance.terminal.heartbeat";
    readonly terminalDetach: "instance.terminal.detach";
    readonly terminalViewerEvent: "instance.terminal.viewer-event";
    readonly terminalResourceExit: "instance.terminal.resource-exit";
    readonly terminalSettingsGet: "control.terminal.settings.get";
    readonly terminalSettingsUpdate: "control.terminal.settings.update";
    readonly filesSettingsGet: "control.files.settings.get";
    readonly filesSettingsUpdate: "control.files.settings.update";
    readonly desktopPrepare: "instance.desktop.prepare";
    readonly desktopCancel: "instance.desktop.cancel";
    readonly instanceAgentEndpointsSync: "instance.agent-endpoints.sync";
    readonly agentMessageRoute: "instance.agent-message.route";
    readonly agentMessageDeliver: "instance.agent-message.deliver";
    readonly agentMessageCompletion: "instance.agent-message.completion";
    readonly agentDirectorySnapshot: "instance.agent-directory.snapshot";
    readonly agentDirectoryQuery: "instance.agent-directory.query";
    readonly botsList: "control.bots.list";
    readonly botsGet: "control.bots.get";
    readonly botsCreate: "control.bots.create";
    readonly botsUpdate: "control.bots.update";
    readonly botsDelete: "control.bots.delete";
    readonly botsRemovePreview: "control.bots.remove.preview";
    readonly botsRemove: "control.bots.remove";
    readonly lifecycleOperationsGet: "control.lifecycle.operations.get";
    readonly conversationsList: "control.conversations.list";
    readonly conversationsGet: "control.conversations.get";
    readonly topicsList: "control.topics.list";
    readonly topicsCreate: "control.topics.create";
    readonly topicsUpdate: "control.topics.update";
    readonly topicsArchive: "control.topics.archive";
    readonly topicsRestore: "control.topics.restore";
    readonly topicsTeardown: "control.topics.teardown";
    readonly topicsClear: "control.topics.clear";
    readonly topicsPreview: "control.topics.preview";
    readonly topicsSwitchSet: "control.topics.switch.set";
    readonly topicsSwitchCancel: "control.topics.switch.cancel";
    readonly groupsCreate: "control.groups.create";
    readonly groupsUpdate: "control.groups.update";
    readonly groupsDelete: "control.groups.delete";
    readonly groupsGet: "control.groups.get";
    readonly groupsList: "control.groups.list";
    readonly groupTopicsCreate: "control.group.topics.create";
    readonly groupTopicsSetIsolation: "control.group.topics.set-isolation";
    readonly groupTopicsArchive: "control.group.topics.archive";
    readonly groupTopicsTeardown: "control.group.topics.teardown";
    readonly groupTopicsFork: "control.group.topics.fork";
    /**
     * Direct fork (design §4.1): a Direct Bot Topic gets a bounded one-time
     * prompt handoff instead of copied rows, because a Direct turn rebuilds
     * nothing from message rows. Additive to `control.group.topics.fork`.
     */
    readonly directTopicsFork: "control.direct.topics.fork";
    readonly conversationCompletionsGet: "control.conversation.completions.get";
    readonly conversationPrompt: "control.conversation.prompt";
    readonly conversationPromptWithPolicy: "control.conversation.prompt-with-policy";
    readonly conversationWorktree: "control.conversation.worktree";
    readonly conversationBindingsList: "control.conversation.bindings.list";
    readonly conversationBindingsSet: "control.conversation.bindings.set";
    readonly conversationBindingsDelete: "control.conversation.bindings.delete";
    readonly conversationHistory: "control.conversation.history";
    /**
     * The single Conversation read model (design §9.3): one page of messages plus
     * the runs and member turns needed to render ownership, activity and round
     * status. Additive; old connectors answer `unknown-type`, so the Web gates it
     * on `conversationTimelineV1`. `control.conversation.history` is unchanged.
     */
    readonly conversationTimeline: "control.conversation.timeline";
    readonly runsGet: "control.runs.get";
    readonly runsDetailsBatch: "control.runs.details.batch";
    readonly runsTraceGet: "control.runs.trace.get";
    readonly runsList: "control.runs.list";
    readonly runsCancel: "control.runs.cancel";
    readonly runsCancelMember: "control.runs.cancelMember";
    readonly runsPause: "control.runs.pause";
    readonly runsResume: "control.runs.resume";
    readonly runsAbandon: "control.runs.abandon";
    /**
     * Connector -> hub: OPEN one interaction. Core's broker is the only production
     * caller (`RelayChannel.requestElicitation`), so the direction is dial-out:
     * the connector that owns the agent turn asks the hub to put the form in front
     * of its authenticated human. The hub validates, creates the pending
     * interaction, broadcasts `interaction-opened`, and resolves THIS call with
     * the human's decision — so there is no second downlink queue to reconcile.
     *
     * Long-lived by nature: a human interaction window is measured in minutes, so
     * this type is exempt from the connector's 60s RPC default and bounded by the
     * payload's own `expiresAt`.
     */
    readonly interactionRequest: "control.interaction.request";
    /**
     * Browser -> hub: ANSWER an interaction that this hub already opened. The
     * same frame is forwarded to the still-pending `interactionRequest` call, so
     * the answer is that call's RPC result.
     *
     * The authoritative responder identity is STAMPED BY THE HUB from the
     * authenticated session before the frame reaches the connector — the browser
     * payload carries no identity field at all, so there is nothing to forge.
     */
    readonly interactionRespond: "control.interaction.respond";
    /**
     * Connector -> hub: WITHDRAW an interaction that is still open.
     *
     * This is what makes an abort actually stop collecting input. The core
     * `request.signal` fires when the agent withdraws the elicitation or the turn
     * is disposed; without this message the connector could only stop waiting
     * locally, and the hub would keep the pending interaction alive — leaving a
     * form on the human's screen that accepts answers for a turn that no longer
     * exists.
     *
     * Idempotent: withdrawing a requestId that is already closed is a success, so
     * a withdrawal racing the human's own answer cannot produce an error the
     * connector would have to interpret.
     */
    readonly interactionWithdraw: "control.interaction.withdraw";
    readonly remoteSessionOpen: "instance.remote-session.open";
    readonly remoteSessionPrompt: "instance.remote-session.prompt";
    readonly remoteSessionCancel: "instance.remote-session.cancel";
    readonly remoteSessionClose: "instance.remote-session.close";
    readonly remoteSessionSetModel: "instance.remote-session.set-model";
    readonly remoteSessionSetEffort: "instance.remote-session.set-effort";
    readonly remoteModelCatalogRead: "instance.remote-model-catalog.read";
    readonly remoteAgentsList: "instance.remote-agents.list";
    readonly remoteSessionNativeHistory: "instance.remote-session.native-history";
    readonly remoteExecCall: "instance.remote-exec.call";
    readonly remoteSessionEvent: "instance.remote-session.event";
};
export type MessageType = (typeof MSG)[keyof typeof MSG];
export interface ErrorPayload {
    error: {
        code: string;
        message: string;
    };
}
export declare function errorPayload(code: string, message: string): ErrorPayload;
export declare function isErrorPayload(payload: unknown): payload is ErrorPayload;
export interface InstanceRegisterPayload {
    pairingToken: string;
    name?: string;
    coreVersion?: string;
    /** Confirmed connector capability snapshot; omit/undefined → hub normalizes to []. */
    capabilities?: string[];
}
export interface InstanceRegisterResult {
    instanceId: string;
    credential: string;
}
export interface InstanceAuthPayload {
    instanceId: string;
    credential: string;
    coreVersion?: string;
    /** Confirmed connector capability snapshot; omit/undefined → hub normalizes to []. */
    capabilities?: string[];
}
export interface InstanceAuthResult {
    ok: true;
}
export { MAX_CAPABILITIES, MAX_CAPABILITY_LENGTH } from "./limits.js";
/** Common lease binding. `sourceInstanceId` is optional on input and ALWAYS
 *  overwritten by the Hub from the authenticated control socket. */
export interface RemoteLeaseIdentity {
    leaseId: string;
    targetInstanceId: string;
    sourceInstanceId?: string;
}
export type RemotePermissionMode = "approve-all" | "approve-reads" | "deny-all";
export interface RemoteSessionOpenPayload extends RemoteLeaseIdentity {
    agent: string;
    model?: string;
    effort?: string;
    workspace?: string;
    agentSessionId?: string;
    handoff?: string;
    permissionMode?: RemotePermissionMode;
}
export interface RemoteSessionPromptPayload extends RemoteLeaseIdentity {
    sessionId: string;
    text: string;
    attachments?: Array<{
        name: string;
        mediaType?: string;
        size?: number;
    }>;
    /** Exact human turn whose permission/elicitation route owns this turn. */
    interactionId?: string;
    permissionMode?: RemotePermissionMode;
}
export interface RemoteSessionCancelPayload extends RemoteLeaseIdentity {
    sessionId: string;
    runId?: string;
}
export interface RemoteSessionClosePayload extends RemoteLeaseIdentity {
    sessionId: string;
    /** Release the lease without discarding native session state. Older hosts ignore it. */
    release?: true;
}
export interface RemoteSessionSetModelPayload extends RemoteLeaseIdentity {
    sessionId: string;
    model: string;
}
export interface RemoteSessionSetEffortPayload extends RemoteLeaseIdentity {
    sessionId: string;
    effort: string;
}
export interface RemoteAgentsListPayload {
    targetInstanceId: string;
    /** Hub-stamped authenticated source; callers must not rely on their own value. */
    sourceInstanceId?: string;
}
export interface RemoteAgentsListResult {
    agents: Array<{
        name: string;
        driver?: string;
    }>;
}
export interface RemoteModelCatalogReadPayload extends RemoteLeaseIdentity {
    /** Lease-free discovery probe; the target still enforces its agent allowlist. */
    probe?: true;
    agent: string;
}
export interface RemoteSessionNativeHistoryPayload extends RemoteLeaseIdentity {
    sessionId: string;
    limit?: number;
}
export interface RemoteSessionOpenResult {
    sessionId: string;
    agent: string;
    model?: string;
    effort?: string;
}
export interface RemoteSessionPromptResult {
    accepted: true;
    runId: string;
}
export interface RemoteModelCatalogResult {
    models: Array<{
        id: string;
        name?: string;
    }>;
    efforts?: string[];
    currentEffort?: string;
}
export interface RemoteSessionNativeHistoryResult {
    messages: Array<{
        role: "user" | "agent";
        text: string;
        parts?: Array<{
            kind: string;
            text?: string;
        }>;
    }>;
}
export type RemoteSessionEventKind = "text" | "tool_call" | "status" | "done" | "error" | "closed";
/** Incremental B -> A output. `seq` is monotonic within (leaseId, runId). */
export interface RemoteSessionEventPayload {
    leaseId: string;
    runId: string;
    seq: number;
    event: {
        type: RemoteSessionEventKind;
        text?: string;
        toolCallId?: string;
        toolName?: string;
        machineToolName?: string;
        status?: string;
        stopReason?: string;
        reason?: string;
        error?: {
            code: string;
            message: string;
        };
    };
}
/** Reverse ACP filesystem/terminal/permission request from B to A. */
export interface RemoteExecCallPayload {
    leaseId: string;
    callId: string;
    runId?: string;
    method: string;
    params: Record<string, unknown>;
}
export type RemoteSessionRequestPayload = RemoteSessionOpenPayload | RemoteSessionPromptPayload | RemoteSessionCancelPayload | RemoteSessionClosePayload | RemoteSessionSetModelPayload | RemoteSessionSetEffortPayload | RemoteModelCatalogReadPayload | RemoteAgentsListPayload | RemoteSessionNativeHistoryPayload;
/**
 * Normalize a connector-advertised capability list for persistence and dashboard DTO.
 * Missing/invalid → []; drops empty/overlong; dedupes (order-preserving); caps count.
 * Unknown strings are retained for forward-compat but are not interpreted by this version.
 */
export declare function normalizeCapabilities(raw: unknown): string[];
export interface InstanceEventPayload {
    event: ControlEventDto;
}
/** Full mirror of the instance-scoped in-memory hub state (turn buffers / usage /
 *  commands), pushed by the connector right after every (re-)auth. The hub replaces
 *  its in-memory state for that instance with this snapshot — additive protocol, so
 *  old hubs (unknown message type) and old connectors (never sent) degrade to the
 *  pre-sync behavior. */
export interface InstanceStateSyncPayload {
    turns: Array<{
        sessionAlias: string;
        prompt?: string;
        scheduled?: ScheduledOriginDto;
        queueItemId?: string;
        /** Hub-issued pre-write correlation (see PromptPayload.promptRequestId); lets the
         *  hub tie this turn's prompt back to its pre-written inbound row. */
        promptRequestId?: string;
        /** The core's durable prompt-turn identity (see `turn-started.nodeId`);
         *  lets a hub that restarted mid-turn still stamp the inbound row. */
        nodeId?: string;
        /** Peer message id this turn answered (`turn-started.peerOrigin`). Additive;
         *  lets a hub that restarted mid-turn restore the live bubble's slot. */
        peerTriggerMessageId?: string;
        /** The connector's stable id for this running turn (mirrors the recoveryId it
         *  stamps on the eventual `turn-finished`), so the hub can tell a running turn
         *  apart from a finished-offline entry of the same session. */
        recoveryId?: string;
        /** ms epoch captured by the connector at the ORIGINAL turn start (HUD telemetry). */
        startedAt: number;
        /** Connector-local per-session seq at the original turn-start (receive order). */
        startedAfterSeq?: number;
        /**
         * Exact Conversation/Run/MemberTurn join identity. Additive; old hubs ignore.
         * Presence means this turn is product-owned: reconnect recovery must keep it
         * even when the hidden session alias is absent from ordinary Sessions list.
         */
        conversation?: ConversationTurnCorrelationDto;
        text: string;
        reasoning: string;
        steps: ToolStepDto[];
        /** Ordered activity stream. Optional for connectors predating ordered recovery. */
        parts?: TurnPartDto[];
        /** true = connector capped the mirror; content after that point is lost. */
        truncated?: boolean;
    }>;
    usage: Array<{
        sessionAlias: string;
        used: number;
        size: number;
        cost?: UsageCostDto;
        breakdown?: UsageBreakdownDto;
    }>;
    commands: Array<{
        sessionAlias: string;
        commands: AgentCommandDto[];
    }>;
    /**
     * Adapter slash advertisements for product-owned Bot runtimes.
     * Keyed by conversation, topic, and bot. Absent on older connectors.
     * These rows are not ordinary Session commands and must not be keyed by alias.
     */
    conversationCommands?: Array<{
        conversationId: string;
        topicId: string;
        botId: string;
        commands: AgentCommandDto[];
    }>;
    /** Turns that finished and are still awaiting the hub's persistence ack — this
     *  includes turns that finished while the hub was unreachable AND live turns that
     *  finished moments ago (the connector forwards the live `turn-finished` and keeps
     *  the entry until the hub acks it). Hub must persist them.
     *  `prompt` backfills the turn's `in` row when the turn STARTED during the outage
     *  too, so the recovered answer never appears as an orphan in history; `queueItemId`
     *  (and `scheduled`) let the hub reconcile the queued `in` row the same way the live
     *  path does, instead of appending a duplicate.
     *  `recoveryId` is the connector's stable id for this turn: the hub writes a
     *  receipt once the rows are committed and acks the id back so the connector can
     *  drop the entry; a redelivery is deduped by the receipt (never re-appended).
     *  `truncated` marks a reply the connector capped at STATE_SYNC_TEXT_CAP — the
     *  persisted row must say so instead of masquerading as a complete reply. */
    finishedOffline: Array<{
        sessionAlias: string;
        ok: boolean;
        errorMessage?: string;
        cancelled?: boolean;
        text?: string;
        prompt?: string;
        queueItemId?: string;
        scheduled?: ScheduledOriginDto;
        promptRequestId?: string;
        /** Mirrors the running turn's `nodeId` so a turn that finished during the
         *  outage still backfills a forkable inbound row. */
        nodeId?: string;
        /** Peer message id this turn answered (`turn-started.peerOrigin`). Additive; an
         *  old hub ignores it, and absence means the old mid-turn card placement. */
        peerTriggerMessageId?: string;
        recoveryId?: string;
        truncated?: boolean;
        /** Connector-local epoch ms at the original turn-start (HUD telemetry only). */
        startedAt?: number;
        /** Connector-local per-session seq at the original turn-start (receive order). */
        startedAfterSeq?: number;
        /**
         * Exact Conversation/Run/MemberTurn join identity carried off the running
         * mirror at finish. Additive; old hubs ignore. Required so reconnect can
         * restore a Conversation Run that finished while the hub was offline.
         */
        conversation?: ConversationTurnCorrelationDto;
    }>;
}
export interface InstanceNoticePayload {
    kind: "task-completion" | "task-progress" | "coordinator-message" | "queue-overflow";
    text: string;
    taskId?: string;
    chatKey?: string;
}
/** Recovery ids acked by the hub AFTER their rows (messages + receipt) committed to
 *  SQLite. The connector confirms (drops) the corresponding finished-offline entries
 *  only on receipt of this event — see MSG.instanceRecoveryAck. */
export interface InstanceRecoveryAckPayload {
    recoveryIds: string[];
}
export interface SessionsListPayload {
    /** Server-stamped `relay:<accountId>`; scopes the listing to that channel. */
    chatKey: string;
    /** Zero-based page offset for the relay-web sidebar. */
    offset?: number;
    /** Maximum number of active sessions to return. */
    limit?: number;
    /** Include sleeping sessions for explicit recovery/cache reconciliation queries. */
    includeArchived?: boolean;
    /** Restrict the listing to sleeping (archived) sessions; wins over includeArchived. */
    archivedOnly?: boolean;
    /** Exact-match workspace filter (empty string matches sessions without a workspace). */
    workspace?: string;
    /** Exact-match agent filter (empty string matches sessions without an agent). */
    agent?: string;
}
export interface SessionsListResult {
    sessions: SessionDto[];
    hasMore?: boolean;
    nextOffset?: number;
}
export interface SessionsCreatePayload {
    /** Server-stamped `relay:<accountId>`; scopes the new session to that channel. */
    chatKey: string;
    alias: string;
    agent: string;
    workspace: string;
    /** When set, resume this existing agent-native session instead of creating a fresh one. */
    agentSessionId?: string;
    /** Optional per-session model override (e.g. `gpt-5.2[high]`). Omitted/empty means
     *  "use the agent's default model" — the web form's `default` choice. */
    model?: string;
    /** Optional remote execution target; omitted means this instance's machine. */
    executionInstanceId?: string;
}
export type SessionsCreateResult = SessionDto;
/** An agent-native (acpx-owned) session offered in the web add-session "native" picker. */
export interface NativeSessionDto {
    sessionId: string;
    title?: string | null;
    updatedAt?: string;
    cwd?: string;
}
export interface SessionsNativeListPayload {
    /** Server-stamped `relay:<accountId>`. */
    chatKey: string;
    agent: string;
    workspace: string;
}
export interface SessionsNativeListResult {
    sessions: NativeSessionDto[];
}
/** One recovered turn, shaped for rendering. */
export interface SessionHistoryMessageDto {
    direction: "in" | "out";
    text: string;
    /** Ordered transcript for agent turns; absent when only flat text is known. */
    parts?: Array<{
        kind: string;
        text?: string;
    }>;
}
export interface SessionsHistoryPayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    sessionAlias: string;
    /** Return at most this many of the most recent messages. */
    limit?: number;
}
export interface SessionsHistoryResult {
    messages: SessionHistoryMessageDto[];
    /** True when older messages exist beyond `limit`. */
    hasMore: boolean;
}
export interface SessionsRemovePayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    alias: string;
}
export interface SessionsRemoveResult {
    wasActive: boolean;
}
/** Start a fresh context for one session without removing it: the alias survives,
 *  the transport session is replaced. Backed by the same reset the `/clear` command runs. */
export interface SessionsClearPayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    alias: string;
}
export interface SessionsClearResult {
    /** Human-readable confirmation from the reset, for surfacing in the UI. */
    output: string;
}
export interface SessionsArchivePayload {
    chatKey: string;
    alias: string;
}
export interface SessionsUnarchivePayload {
    chatKey: string;
    alias: string;
}
export interface SessionsRenamePayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    alias: string;
    /** New display label; empty string clears the override (UI falls back to alias). */
    displayName: string;
}
export interface SessionsRenameResult {
    ok: true;
}
/** Where an ordinary-session fork cuts the source transcript: the latest stable
 *  head, or one recorded prompt turn. `nodeId` is minted by the core when the
 *  turn starts and carried on that turn's inbound row. */
export type SessionForkSourcePointDto = {
    type: "latest_stable";
} | {
    type: "node";
    nodeId: string;
};
export interface SessionsForkPayload {
    /** Server-stamped `relay:<accountId>`; scopes both aliases to that channel. */
    chatKey: string;
    /** The stable ordinary session whose recorded history is handed off. */
    sourceAlias: string;
    /** The new logical + transport session's alias. */
    targetAlias: string;
    /** Client-minted and reused across retries: the idempotency key. */
    requestId: string;
    /** Absent forks the latest stable head. A `node` point is only accepted when
     *  the connector advertises `session.fork.message.v1`. */
    sourcePoint?: SessionForkSourcePointDto;
    /** Optional switch target: a configured agent name that runs the new session.
     *  Absent (or equal to the source agent) keeps the source agent. Only sent
     *  when the connector advertises `session.fork.agent.v1`; older connectors
     *  reject the shape, so the Web hides the entry without the capability. */
    targetAgent?: string;
}
export type SessionsForkResult = SessionDto;
/** Register or replace a Session switch intent without interrupting its active turn. */
export interface SessionSwitchSetPayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    sessionAlias: string;
    /** Complete target for the next send boundary. */
    target: SwitchTargetDto;
    /** Backward-compatible alias for target.instanceId. */
    targetInstanceId?: string;
    reason?: string;
}
export interface SessionSwitchSetResult {
    pending?: SwitchIntentDto;
}
/** Cancel a Session switch intent, optionally only if its revision is unchanged. */
export interface SessionSwitchCancelPayload {
    /** Server-stamped `relay:<accountId>`; scopes the alias to that channel. */
    chatKey: string;
    sessionAlias: string;
    /** CAS token for the pending intent. */
    controlRevision?: number;
    /** Alternative CAS token name accepted on the wire. */
    expectedRevision?: number;
}
export interface SessionSwitchCancelResult {
    cancelled: boolean;
    pending?: SwitchIntentDto;
}
export interface AgentsListResult {
    agents: AgentDto[];
}
export interface WorkspacesListResult {
    workspaces: WorkspaceDto[];
}
export interface WorkspacesCreatePayload {
    name: string;
    cwd: string;
    description?: string;
}
export interface WorkspacesCreateResult {
    workspace: WorkspaceDto;
}
export interface AgentsCatalogResult {
    agents: AgentCatalogEntryDto[];
}
export interface AgentsCreatePayload {
    name: string;
    driver: string;
}
export interface AgentsCreateResult {
    agent: AgentDto;
}
export interface AgentsRemovePayload {
    name: string;
}
export interface WorkspacesRemovePayload {
    name: string;
}
export interface BotsListResult {
    bots: BotSummaryDto[];
}
export interface BotsGetPayload {
    id: string;
}
export interface BotsGetResult {
    bot: BotDetailDto;
}
export interface BotsCreatePayload {
    name: string;
    avatar?: BotAvatarConfig;
    role?: string;
    instructions?: string;
    agent: string;
    /** Omit to auto-create a dedicated default workspace under ~/.xacpx/bots/. */
    workspace?: string;
    model?: string;
    effort?: string;
    executionInstanceId?: string;
    enabled?: boolean;
}
export interface BotsCreateResult {
    bot: BotDetailDto;
}
export interface BotsUpdatePayload {
    id: string;
    name?: string;
    avatar?: BotAvatarConfig | null;
    role?: string | null;
    instructions?: string | null;
    agent?: string;
    workspace?: string;
    /** Ask the daemon to allocate a fresh dedicated workspace for this Bot
     *  instead of naming one. Mutually exclusive with `workspace`. */
    dedicatedWorkspace?: boolean;
    model?: string | null;
    effort?: string | null;
    executionInstanceId?: string | null;
    enabled?: boolean | null;
}
export interface BotsUpdateResult {
    bot: BotDetailDto;
}
export interface BotsDeletePayload {
    id: string;
}
export interface BotsRemovePreviewPayload {
    id: string;
}
export interface BotsRemovePreviewResult {
    impact: BotRemovalPreviewDto;
}
export interface BotsRemovePayload {
    id: string;
    requestId: string;
    previewRevision: string;
    clearDirectHistory?: boolean;
    releaseDirectBindings?: boolean;
    deleteDedicatedWorkspace?: boolean;
}
export interface BotsRemoveResult {
    operation: LifecycleOperationDto;
}
export interface LifecycleOperationsGetPayload {
    id: string;
}
export interface LifecycleOperationsGetResult {
    operation: LifecycleOperationDto;
}
export interface ConversationsListPayload {
    botId?: string;
}
export interface ConversationsListResult {
    conversations: ConversationSummaryDto[];
}
export interface ConversationsGetPayload {
    conversationId: string;
}
export interface ConversationsGetResult {
    conversation: ConversationDetailDto;
}
export interface TopicsListPayload {
    conversationId: string;
}
export interface TopicsListResult {
    topics: TopicSummaryDto[];
}
export interface TopicsCreatePayload {
    maxConcurrentMemberTurns?: number;
    conversationId: string;
    title: string;
}
export interface TopicsCreateResult {
    topic: TopicSummaryDto;
}
export interface TopicsUpdatePayload {
    conversationId: string;
    topicId: string;
    title: string;
}
export interface TopicsUpdateResult {
    topic: TopicSummaryDto;
}
export interface TopicsArchivePayload {
    conversationId: string;
    topicId: string;
}
export interface TopicsArchiveResult {
    topic: TopicSummaryDto;
}
export interface TopicsRestorePayload {
    conversationId: string;
    topicId: string;
}
export interface TopicsRestoreResult {
    topic: TopicSummaryDto;
}
export interface TopicsTeardownPayload {
    conversationId: string;
    topicId: string;
    requestId: string;
    releaseBindings?: boolean;
}
export interface TopicsTeardownResult {
    ok: true;
    requestId: string;
}
export interface TopicsClearPayload {
    conversationId: string;
    topicId: string;
    requestId: string;
    confirm: true;
    releaseBindings?: boolean;
}
export interface TopicsClearResult {
    ok: true;
    requestId: string;
    contextGeneration: number;
    topic: TopicSummaryDto;
}
export interface TopicsPreviewPayload {
    conversationId: string;
    topicId: string;
}
export interface TopicsPreviewResult {
    impact: TopicImpactDto;
}
/** Register or replace a Conversation Topic switch intent without interrupting its active turn. */
export interface TopicsSwitchSetPayload {
    conversationId: string;
    topicId: string;
    /** Omitted targets are rejected by dispatch; kept optional at the wire-shape boundary. */
    /** Complete target for the next send boundary. */
    target: SwitchTargetDto;
    /** Backward-compatible alias for target.instanceId. */
    targetInstanceId?: string;
    reason?: string;
}
export type TopicsSwitchSetResult = PendingTopicSwitchDto;
export interface TopicsSwitchCancelResult {
    cancelled: boolean;
    pending?: PendingTopicSwitchDto;
}
/** Cancel a Conversation Topic switch intent, optionally only if its revision is unchanged. */
export interface TopicsSwitchCancelPayload {
    conversationId: string;
    topicId: string;
    /** CAS token for the pending intent. */
    controlRevision?: number;
    /** Alternative CAS token name accepted on the wire. */
    expectedRevision?: number;
}
export interface TopicsSwitchCancelResult {
    cancelled: boolean;
    pending?: PendingTopicSwitchDto;
}
export interface GroupsCreatePayload {
    title: string;
    description?: string;
    botIds: string[];
    leadBotId?: string;
    /** Public-memory projection. Omitted means `on`. */
    publicMemoryProjection?: "on" | "off";
    /** Default send behavior for plain messages. Omitted means `lead`. */
    defaultRouting?: "lead" | "automatic";
    /** Fixed at creation; omitted means `shared`. */
    workspaceMode?: "shared" | "per-member";
    /** Handoff task-text projection; omitted means `off`. */
    handoffMemory?: "off" | "summary";
}
export interface GroupsCreateResult {
    group: GroupSummaryDto;
}
export interface GroupsUpdatePayload {
    id: string;
    title?: string;
    description?: string | null;
    botIds?: string[];
    leadBotId?: string | null;
    /** `off` clears back to the default. */
    handoffMemory?: "off" | "summary";
    /** Public-memory projection. Never null: `on` is an explicit choice. */
    publicMemoryProjection?: "on" | "off";
    /** Default send behavior for plain messages. Never null: `lead` is an
     *  explicit choice, not the absence of one. */
    defaultRouting?: "lead" | "automatic";
}
export interface GroupsUpdateResult {
    group: GroupSummaryDto;
}
export interface GroupsDeletePayload {
    id: string;
}
export interface GroupsGetPayload {
    id: string;
}
export interface GroupsGetResult {
    group: GroupDetailDto;
}
export interface GroupsListResult {
    groups: GroupSummaryDto[];
}
export interface GroupTopicsCreatePayload {
    maxConcurrentMemberTurns?: number;
    conversationId: string;
    title: string;
    /** Required for a `shared` Group, refused for a `per-member` one. */
    target?: GroupTopicCreateTargetDto;
}
export interface GroupTopicsSetIsolationPayload {
    conversationId: string;
    topicId: string;
    isolation: GroupTopicCreateTargetDto["isolation"];
}
export interface GroupTopicsArchivePayload {
    conversationId: string;
    topicId: string;
}
export interface GroupTopicsTeardownPayload {
    conversationId: string;
    topicId: string;
}
/** Where a fork cuts the source Topic's history: the latest settled Run, one
 *  named Run, or one named message. A message boundary cuts at that message's
 *  `seq`, no matter which Run (if any) owns it. */
export type ThreadForkSourcePointDto = {
    type: "latest_stable";
} | {
    type: "run";
    runId: string;
} | {
    type: "message";
    messageId: string;
};
export interface GroupTopicsForkPayload {
    conversationId: string;
    sourceTopicId: string;
    /** Client-minted and reused across retries; together with `requestId` it is
     *  the idempotency key. */
    targetTopicId: string;
    requestId: string;
    sourcePoint?: ThreadForkSourcePointDto;
    title?: string;
}
/** `control.direct.topics.fork` carries the Group fork shape: one source
 *  point, one client-minted target, one idempotency key. The distinct type
 *  name keeps the two capabilities independently advertised. */
export type DirectTopicsForkPayload = GroupTopicsForkPayload;
export interface ConversationPromptPayload {
    agentMentions?: AgentMention[];
    conversationId: string;
    topicId: string;
    requestId: string;
    text: string;
    /**
     * Executable upload refs (daemon paths). Empty/absent means text-only;
     * durable accept persists them verbatim and execution re-derives from the
     * durable request. Display metadata is projected separately and never
     * carries filePath.
     */
    media?: PromptAttachmentRef[];
    target?: ConversationTargetDto;
}
export type ConversationPromptResult = ConversationPromptResponseDto;
export interface ConversationPolicyPromptPayload extends ConversationPromptPayload {
    memberPolicies: {
        botId: string;
        filesystem: "read-only" | "read-write";
    }[];
}
export type ConversationPolicyPromptResult = ConversationPromptResponseDto;
export interface ConversationHistoryPayload {
    conversationId: string;
    topicId: string;
    afterSeq?: number;
    beforeSeq?: number;
    limit?: number;
    direction?: "oldest-first" | "newest-first";
}
export type ConversationHistoryResult = ConversationHistoryResponseDto;
/**
 * Cursor shape matches `control.conversation.history`: `beforeSeq` / `afterSeq`
 * select which side of the topic the page covers and `direction` is
 * initial-page-only, so it is never combined with a cursor. Non-terminal Runs
 * are returned regardless of the message window.
 */
export interface ConversationTimelinePayload {
    conversationId: string;
    topicId: string;
    afterSeq?: number;
    beforeSeq?: number;
    limit?: number;
    direction?: "oldest-first" | "newest-first";
}
export type ConversationTimelineResult = ConversationTimelineDto;
export interface RunsGetPayload {
    runId: string;
}
export interface RunsGetResult {
    run: ConversationRunDetailDto;
}
export interface RunsDetailsBatchPayload {
    conversationId: string;
    topicId: string;
    runIds: string[];
    /** Optional history compat flag: true only when the caller understands the
     *  roundtable Run/MemberTurn fields (`conversations.roundtable.v1`). Absent
     *  keeps the legacy projection so a strict older client validator accepts
     *  the response unchanged. */
    roundtableV1?: boolean;
}
export interface RunsDetailsBatchResult {
    runs: ConversationRunHistoryDetailDto[];
    missingRunIds?: string[];
}
export interface RunsTraceGetPayload {
    conversationId: string;
    topicId: string;
    runId: string;
    memberTurnId: string;
    attempt: number;
    afterSeq?: number;
    limit?: number;
}
export type RunsTraceGetResult = ConversationRunTraceDto;
export interface RunsListPayload {
    conversationId: string;
    topicId: string;
    limit?: number;
}
export interface RunsListResult {
    conversationId: string;
    topicId: string;
    runs: ConversationRunDto[];
    activeRunId?: string;
    activeRun?: ConversationRunDto;
}
export interface RunsCancelPayload {
    runId: string;
}
export interface RunsCancelResult {
    run: ConversationRunDetailDto;
}
export interface RunsCancelMemberPayload {
    runId: string;
    memberTurnId: string;
}
export interface RunsCancelMemberResult {
    run: ConversationRunDetailDto;
}
/**
 * Authenticated abandonment of a sealed `indeterminate` Run. No CAS token and
 * no request id: the Run has no competing state machine left, and the decision
 * is idempotent per Run, so a retry is a no-op. The Run stays `indeterminate`;
 * it only stops blocking topic teardown.
 */
export interface RunsAbandonPayload {
    runId: string;
}
/**
 * Authenticated Run pause/resume. `requestId` makes a retried call idempotent
 * (one durable state change, one revision bump) and `controlRevision` is the
 * CAS token read from the Run: a mismatch is `stale_control_revision`, never a
 * silent success.
 */
export interface RunsPausePayload {
    runId: string;
    requestId: string;
    controlRevision: number;
    reason?: string;
}
export interface RunsResumePayload {
    runId: string;
    requestId: string;
    controlRevision: number;
}
export interface RunsControlResult {
    /** False when the call was a replay/no-op. */
    changed: boolean;
    run: ConversationRunDetailDto;
}
export type RunsPauseResult = RunsControlResult;
export type RunsResumeResult = RunsControlResult;
export interface OkResult {
    ok: true;
}
export interface PromptAttachmentRef {
    /** Stable id from the upload step; used as a message id for the channel media source. */
    id: string;
    /** Absolute path on the daemon host (returned by control.upload). */
    filePath: string;
    fileName: string;
    mimeType: string;
    kind: "image" | "file";
    size: number;
    /** Downscaled data URL for images; carried so the hub can persist a preview. Omitted for files. */
    previewUrl?: string;
}
export interface UploadPayload {
    filename: string;
    /** base64-encoded file bytes (no data-URL prefix). */
    content: string;
    mimeType: string;
}
export interface UploadResult {
    id: string;
    /** Absolute path on the daemon host where the bytes were written. */
    path: string;
    filename: string;
    mimeType: string;
    size: number;
}
/**
 * Opened an interaction: `InteractionRequestDto` down to the human,
 * `InteractionResult` back up with the decision. See dtos.ts for shapes.
 */
export type InteractionRequestPayload = InteractionRequestDto;
export type InteractionResponsePayload = InteractionResponseDto;
export type InteractionWithdrawPayload = InteractionWithdrawDto;
/**
 * The RPC result of an opened interaction.
 *
 * `responded: false` means the interaction never reached a decision inside the
 * window — the hub or connector closed it, the turn went away, or the client is
 * too old to answer. It is deliberately distinct from a user's `cancel`, which
 * the human chose: an infrastructure close is not a user action, and collapsing
 * the two would report a decision nobody made.
 */
export interface InteractionResult {
    responded: boolean;
    /** Present iff `responded`. Responder identity is stamped by the HUB. */
    response?: InteractionResponseDto;
    /** Bounded reason when not responded; never contains answer content. */
    reason?: "timeout" | "aborted" | "shutdown" | "unsupported" | "channel-missing";
}
/**
 * Upward notice that an interaction is open, so every connected browser for the
 * account sees it without having opened it. Mirrors how a live turn is pushed to
 * other tabs.
 */
export interface InteractionOpenedNotice {
    request: InteractionRequestDto;
}
export interface PromptPayload {
    chatKey: string;
    sessionAlias: string;
    text: string;
    senderId: string;
    isOwner?: boolean;
    media?: PromptAttachmentRef[];
    agentMentions?: Array<{
        range: [number, number];
        handle: string;
    }>;
    /** Hub-issued stable id generated when the inbound row is PRE-WRITTEN (before the
     *  RPC), so a queued-response loss (hub restart / dropped response) can still
     *  correlate the connector's queue item back to that exact prompt row on recovery —
     *  text matching cannot distinguish a redelivery from a user sending the identical
     *  prompt twice. New connectors carry it through the queue item into turn-started
     *  and the state sync. */
    promptRequestId?: string;
}
export interface PromptResult {
    ok: boolean;
    text?: string;
    errorMessage?: string;
    /** True when the prompt was enqueued behind a running turn instead of dispatched
     *  immediately; `queueItemId` identifies the queued entry for later cancellation. */
    queued?: boolean;
    queueItemId?: string;
}
export interface PromptCancelPayload {
    chatKey: string;
    sessionAlias: string;
}
export interface PromptCancelResult {
    cancelled: boolean;
}
export interface QueueCancelPayload {
    chatKey: string;
    sessionAlias: string;
    itemId: string;
}
export interface QueueCancelResult {
    cancelled: boolean;
}
export interface CommandExecutePayload {
    chatKey: string;
    text: string;
    senderId: string;
    isOwner?: boolean;
}
export interface CommandExecuteResult {
    output: string;
}
export interface ScheduledListPayload {
    chatKey: string;
}
export interface ScheduledListResult {
    tasks: ScheduledTaskDto[];
}
export interface ScheduledCreatePayload {
    chatKey: string;
    sessionAlias: string;
    /** ISO timestamp. */
    executeAt: string;
    message: string;
}
export type ScheduledCreateResult = ScheduledTaskDto;
export interface ScheduledCancelPayload {
    id: string;
    chatKey: string;
}
export interface ScheduledCancelResult {
    cancelled: boolean;
}
export interface OrchestrationListResult {
    tasks: OrchestrationTaskDto[];
}
export interface OrchestrationGetPayload {
    taskId: string;
}
export interface OrchestrationGetResult {
    task: OrchestrationTaskDto | null;
}
export interface OrchestrationCancelPayload {
    taskId: string;
}
export type OrchestrationCancelResult = OrchestrationTaskDto;
export interface FsListPayload {
    /** Configured workspace name. */
    workspace: string;
    /** Directory path relative to the workspace root; defaults to the root. */
    path?: string;
}
export interface FsListResult {
    workspace: string;
    /** Normalized path relative to the workspace root ("" = root). */
    path: string;
    entries: FsEntryDto[];
    /** Absolute realpath'd workspace root on the connector host. */
    root: string;
    /** Host path separator. */
    sep: "/" | "\\";
}
export interface FsBrowsePayload {
    /** Absolute directory path on the instance host. Empty/omitted = home; `~` and
     *  `~/` expand to home; relative paths resolve against home. */
    path?: string;
}
export interface FsBrowseEntry {
    name: string;
    /** Absolute path of this directory. */
    path: string;
}
export interface FsBrowseResult {
    /** Normalized absolute path (no trailing separator; roots are "/" or "C:\"). */
    path: string;
    /** Host path separator. */
    sep: "/" | "\\";
    /** Parent absolute path; null at a filesystem root (POSIX "/", Windows drive root). */
    parent: string | null;
    /** Instance user home directory (for the "home" shortcut). */
    home: string;
    /** Subdirectories including hidden ones (client filters display); sorted
     *  locale-independently by name. */
    dirs: FsBrowseEntry[];
    /** True when the directory count hit the cap and the list was truncated. */
    truncated: boolean;
}
export interface FsReadPayload {
    workspace: string;
    /** File path relative to the workspace root. */
    path: string;
}
export interface FsReadResult {
    workspace: string;
    path: string;
    /** UTF-8 content (possibly truncated). Empty when `binary` is true. */
    content: string;
    /** Total file size in bytes. */
    size: number;
    /** Filesystem mtime in ms; paired with `size` as a stale-write token for editing. */
    mtimeMs: number;
    /** True when the file exceeded the read cap and `content` is a prefix. */
    truncated: boolean;
    /** True when the file looks binary; `content` is then empty. */
    binary: boolean;
}
export interface FsDiffPayload {
    workspace: string;
    /** Optional file path (relative) to scope the diff; defaults to the whole tree. */
    path?: string;
}
export interface FsDiffResult {
    workspace: string;
    /** Changed files from `git status` (includes untracked). */
    files: FsDiffFileDto[];
    /** Unified diff text vs HEAD (possibly truncated). */
    diff: string;
    truncated: boolean;
    /** Symbolic branch name (abbrev-ref HEAD); omitted when HEAD is detached. */
    branch?: string;
    /** True when HEAD is detached (no branch). */
    detached?: boolean;
    /** Working-tree context: top-level root, and whether it's a linked (non-primary) worktree. */
    worktree?: {
        root: string;
        linked: boolean;
    };
}
export interface GitStatusPayload {
    workspace: string;
}
export interface GitBranchDto {
    name: string;
    current: boolean;
    worktreePath?: string;
}
export interface GitWorktreeDto {
    path: string;
    branch?: string;
    detached?: boolean;
    current: boolean;
    linked: boolean;
}
export interface GitStatusResult {
    workspace: string;
    branch?: string;
    detached: boolean;
    upstream?: string;
    ahead: number;
    behind: number;
    worktree: {
        root: string;
        linked: boolean;
    };
    files: FsDiffFileDto[];
    branches: GitBranchDto[];
    worktrees: GitWorktreeDto[];
}
export interface GitPathsPayload {
    workspace: string;
    paths: string[];
}
export interface GitCommitPayload {
    workspace: string;
    message: string;
}
export interface GitCommitResult {
    hash: string;
    shortHash: string;
    summary: string;
}
export interface GitFetchPayload {
    workspace: string;
    remote?: string;
}
export interface GitPullPayload {
    workspace: string;
}
export interface GitPushPayload {
    workspace: string;
    setUpstream?: boolean;
    remote?: string;
}
export interface GitCheckoutPayload {
    workspace: string;
    branch: string;
    create?: boolean;
    startPoint?: string;
}
export interface GitWorktreeCreatePayload {
    workspace: string;
    workspaceName: string;
    branch: string;
    createBranch?: boolean;
    startPoint?: string;
}
export interface GitWorktreeCreateResult {
    worktree: {
        path: string;
        branch: string;
        linked: true;
    };
    workspace: WorkspaceDto;
}
export interface FsSearchPayload {
    workspace: string;
    /** Case-insensitive substring matched against each file's relative path (name mode)
     *  or file content (content mode). */
    query: string;
    /** Search target; defaults to "name" when omitted. */
    mode?: "name" | "content";
    matchCase?: boolean;
    wholeWord?: boolean;
    regex?: boolean;
    /** Glob to restrict matches (relative to workspace root). */
    include?: string;
    /** Glob to drop matches. */
    exclude?: string;
    /** Base directory (relative) to scope the search. */
    path?: string;
}
export interface FsSearchResult {
    workspace: string;
    query: string;
    /** Matching file paths relative to the workspace root (name mode). */
    matches: string[];
    /** Content matches (content mode). */
    hits: FsSearchHitDto[];
    /** True when the result cap was hit. */
    truncated: boolean;
}
export interface FsCreatePayload {
    workspace: string;
    path: string;
    kind: "file" | "dir";
}
export interface FsRenamePayload {
    workspace: string;
    path: string;
    newName: string;
}
export interface FsDeletePayload {
    workspace: string;
    path: string;
}
export interface FsCopyPayload {
    workspace: string;
    path: string;
}
export interface FsDownloadPayload {
    workspace: string;
    path: string;
}
export interface FsMutateResult {
    path: string;
}
export interface FsDownloadResult {
    path: string;
    base64: string;
    size: number;
    mimeType: string;
}
export interface FsWritePayload {
    workspace: string;
    path: string;
    /** Full new UTF-8 file content. */
    content: string;
    /** Stale-write token captured at read time; the write is rejected if disk no longer matches. */
    expected: {
        mtimeMs: number;
        size: number;
    };
}
export interface FsWriteResult {
    path: string;
    mtimeMs: number;
    size: number;
}
export interface SessionModelGetPayload {
    chatKey: string;
    sessionAlias: string;
    /**
     * When true, bypass the native-session read and re-probe the agent's exact
     * launch for a verified-fresh catalog (used when the native session cannot
     * be restored or the current catalog is known stale).
     */
    refresh?: boolean;
}
/** Configured agent and workspace, plus an optional product bot id. No session alias. */
export interface AgentsCapabilitiesGetPayload {
    agent: string;
    workspace: string;
    botId?: string;
    probe?: boolean;
    /** Optional remote instance whose catalog should be probed. */
    instanceId?: string;
}
export interface AgentsListPayload {
    /** Optional remote instance to query for its public agent allowlist. */
    instanceId?: string;
}
/** Empty read. The instance returns its startup router availability. */
export interface ConversationRouterGetPayload {
    readonly __empty?: never;
}
/**
 * Flip the automatic-collaboration switch. The instance persists
 * `conversations.router.enabled`, re-resolves availability (running the
 * capability probe when turning on), and returns the resulting state — the
 * same four-status shape `.get` returns, never a boolean. `command` /
 * `authEnv` stay config-file concerns; enabling without a command resolves to
 * `failed` with `command-missing`.
 */
export interface ConversationRouterSetPayload {
    enabled: boolean;
}
/**
 * Patch the router configuration section. An empty payload is a pure read; a
 * non-empty payload is one locked config write (`null` removes the key), then a
 * re-resolve, and the resulting `ConversationRouterState`. Only the keys named
 * here are touched, so a hand-added key inside `conversations.router` survives.
 *
 * This validator bounds `command` / `authEnv` length only. Blank, newline, NUL,
 * and the environment-name pattern stay in `parseConversationsConfig`, the
 * single semantic authority.
 */
export interface ConversationRouterUpdatePayload {
    enabled?: boolean;
    /** Absolute command path. `null` removes the key. */
    command?: string | null;
    /** Environment variable that must be non-empty before the probe. `null` removes the key. */
    authEnv?: string | null;
}
/** Empty read. The instance returns its Jev settings with the key masked. */
export interface JevGetPayload {
    readonly __empty?: never;
}
/**
 * Patch the instance's Jev settings. An empty payload is a pure read. Omitted
 * keys keep their stored value; `apiKey: null` clears the key; `proxyUrl: null`
 * clears the proxy override (falling back to the daemon process env).
 *
 * URL scheme (http/https) and emptiness stay daemon-side semantic checks; the
 * wire bounds length only.
 */
export interface JevUpdatePayload {
    endpoint?: string;
    proxyUrl?: string | null;
    apiKey?: string | null;
}
/**
 * Live connection test. `apiKey` tests a key the caller just typed but has not
 * saved yet; omitted uses the stored key.
 */
export interface JevTestPayload {
    apiKey?: string;
}
/** The `control.jev.get` / `control.jev.update` answer. */
export type JevSettingsResult = JevSettingsDto;
/** The `control.jev.test` answer. */
export type JevTestAnswer = JevTestResult;
export interface SessionModelSetPayload {
    chatKey: string;
    sessionAlias: string;
    modelId: string;
}
export interface SessionModelSetResult {
    /** Whether the requested model was observed after the operation settled. */
    ok: boolean;
    /** Authoritative transport model after timeout reconciliation, if known. */
    current?: string | null;
    /** The write timed out and the daemon is reconciling in the background; the
     *  requested model is not confirmed yet. Clients should not report failure. */
    pending?: boolean;
}
export interface SessionModelResult {
    /** The session's current model id, if known. */
    current?: string;
    /** Agent-advertised model ids the session can switch to (may be empty). */
    available: string[];
}
export interface SessionEffortGetPayload {
    chatKey: string;
    sessionAlias: string;
}
export interface SessionEffortSetPayload {
    chatKey: string;
    sessionAlias: string;
    effort: string;
}
export interface SessionEffortSetResult {
    ok: boolean;
    current?: string | null;
}
export interface SessionEffortResult {
    current?: string;
    available: string[];
}
export interface TerminalCreatePayload {
    chatKey: string;
    sessionAlias: string;
    cols?: number;
    rows?: number;
}
export interface TerminalAttachPayload {
    terminalId: string;
}
/** Empty read. The instance returns its relay RMUX terminal settings. */
export interface TerminalSettingsGetPayload {
    readonly __empty?: never;
}
/**
 * Flip the relay RMUX terminal switch. The instance persists
 * `channels[id=relay].options.terminal.enabled` and returns the resulting
 * settings. The RMUX bootstrap and capability snapshot are created only at
 * startup, so the answer always carries `restartRequired: true` — the switch
 * is never a hot toggle.
 */
export interface TerminalSettingsUpdatePayload {
    enabled: boolean;
}
/** The `control.terminal.settings.get` / `control.terminal.settings.update` answer. */
export interface TerminalSettingsDto {
    enabled: boolean;
    /** Always true: the relay channel's RMUX bootstrap and capability snapshot are
     *  created at startup, so a persisted change takes effect only after restart. */
    restartRequired: true;
}
/** Empty read. The instance returns its file write settings. */
export interface FilesSettingsGetPayload {
    readonly __empty?: never;
}
/**
 * Flip the file write switch. The instance persists `files.writeEnabled` and
 * hot-applies it to the live config, so the next fs/Git mutation sees the new
 * value without a restart. The answer carries `restartRequired: false`.
 */
export interface FilesSettingsUpdatePayload {
    enabled: boolean;
}
/** The `control.files.settings.get` / `control.files.settings.update` answer. */
export interface FilesSettingsDto {
    enabled: boolean;
    /** Always false: the switch hot-applies to the live config, no restart needed. */
    restartRequired: false;
}
/** Capability strings a connector may advertise during register/auth. */
export declare const RELAY_CAPABILITIES: {
    readonly terminalRmuxRecoveryV1: "terminal.rmux.recovery.v1";
    readonly terminalMultiViewV1: "terminal.multi-view.v1";
    readonly desktopRfbV1: "desktop.rfb.v1";
    readonly desktopArdAuthV1: "desktop.ard-auth.v1";
    /** This side can open an ACP form elicitation for a human and carry the
     *  decision back. Both halves (hub and web) must declare it: a hub without it
     *  never asks, so an old hub simply produces no interaction rather than a
     *  frame the web cannot interpret. */
    readonly interactionElicitationFormV1: "interaction.elicitation.form.v1";
    /** `control.bots.create` accepts an omitted `workspace` and allocates a
     *  dedicated Bot workspace. Advertised only when both the connector's
     *  validator and the core accept it, so the web keeps requiring a workspace
     *  for instances whose core predates dedicated Bot workspaces. */
    readonly botsDedicatedWorkspaceV1: "bots.dedicated-workspace.v1";
    /** `control.bots.update` accepts `dedicatedWorkspace: true` and allocates a
     *  fresh dedicated Bot workspace for an existing Bot. Advertised only when
     *  the connector's validator and the core both accept it, so the edit dialog
     *  never offers the option against an instance that would reject it. */
    readonly botsDedicatedWorkspaceUpdateV1: "bots.dedicated-workspace-update.v1";
    /** `control.bots.remove` accepts `deleteDedicatedWorkspace` and deletes the
     *  Bot's daemon-allocated workspace directory. Advertised only when both the
     *  connector's validator and the core accept it, so the web never offers
     *  the option against an instance that would reject the payload. */
    readonly botsDedicatedWorkspaceCleanupV1: "bots.dedicated-workspace-cleanup.v1";
    /** Scoped MemberTurn cancellation, advertised only when the connector and
     *  core both support `control.runs.cancelMember`. */
    readonly runsCancelMemberV1: "runs.cancel-member.v1";
    /** Durable Run pause/resume, advertised only when the connector and core
     *  both support `control.runs.pause` / `control.runs.resume`. An older core
     *  answers `unsupported-rpc`, which is not an actionable answer, so the Web
     *  must not offer the action at all. */
    readonly runsPauseV1: "runs.pause.v1";
    /** `control.group.topics.set-isolation` exists on both ends, so the web may
     *  offer the Group topic isolation switch. An older core has no such RPC and
     *  would answer `unknown-type`, which is not a failure a user can act on. */
    readonly groupTopicIsolationV1: "group.topics.isolation.v1";
    /** `control.group.topics.fork` exists on both ends: the core snapshots a
     *  source Topic into an independent Topic and the connector validator
     *  accepts the request. An older core answers `unsupported-rpc`, so the Web
     *  hides every fork entry until this is advertised. */
    readonly groupTopicForkV1: "group.topics.fork.v1";
    /** `control.group.topics.fork` with a message boundary: the connector
     *  validator accepts `sourcePoint: { type: "message", messageId }` end to
     *  end. Older payload checks reject the shape with `invalid-payload`, so
     *  the Web shows only the Run-level entries until this is advertised. */
    readonly groupTopicForkMessageV1: "group.topics.fork.message.v1";
    /** `control.direct.topics.fork` exists on both ends: the core renders a
     *  bounded handoff for a new Direct Topic and the connector validator
     *  accepts the request. An older core answers `unsupported-rpc`, so the Web
     *  hides the Direct fork entry until this is advertised. */
    readonly directTopicForkV1: "direct.topics.fork.v1";
    /** `control.direct.topics.fork` with a message boundary: the connector
     *  validator accepts `sourcePoint: { type: "message", messageId }` end to
     *  end. Older payload checks reject the shape with `invalid-payload`, so
     *  the Web shows only the Run-level entries until this is advertised. */
    readonly directTopicForkMessageV1: "direct.topics.fork.message.v1";
    /** `control.sessions.fork` exists on both ends: the core persists a fork
     *  record, renders a bounded one-time handoff, and the connector validator
     *  accepts the payload. Without it the Web hides the ordinary-session fork
     *  entry rather than offering an RPC an older core cannot answer. */
    readonly sessionForkHandoffV1: "session.fork.handoff.v1";
    /** `control.sessions.fork` with a node boundary: the connector validator
     *  accepts `sourcePoint: { type: "node", nodeId }` end to end and the core
     *  records a node id on every prompt turn. Older payload checks reject the
     *  shape with `invalid-payload`, so the Web keeps only the session-menu head
     *  fork until this is advertised. Additive to `session.fork.handoff.v1`,
     *  whose semantics stay exactly the latest-stable head. */
    readonly sessionForkMessageV1: "session.fork.message.v1";
    /** `control.sessions.fork` with an optional `targetAgent`: the core creates
     *  the target session under a different configured agent in the same
     *  workspace and hands off the same bounded history. Additive to
     *  `session.fork.handoff.v1`; old connectors reject the shape, so the Web
     *  hides the switch entry without this capability. */
    readonly sessionForkAgentV1: "session.fork.agent.v1";
    /** A Group Roundtable target (`mode: "roundtable"`) is accepted end to end:
     *  the connector validator and the core both implement pre-generated
     *  sequential discussion. The Web hides the "discuss" entry when absent. */
    readonly roundtableV1: "conversations.roundtable.v1";
    /** `control.conversation.timeline` exists on both ends: the core projects the
     *  single read model and the connector validator accepts the request. The Web
     *  keeps the legacy transcript until an instance advertises this, so an old
     *  daemon (or old connector) never receives a new RPC it cannot answer. */
    readonly conversationTimelineV1: "conversations.timeline.v1";
    /** `control.groups.create` accepts `workspaceMode` and `control.group.topics.create`
     *  accepts an omitted `target` for a `per-member` Group. Advertised only when
     *  the connector's validator and the core both accept it, so the web never
     *  offers a mode an instance would silently downgrade to `shared`. */
    readonly groupWorkspaceModeV1: "groups.workspace-mode.v1";
    /** `control.groups.create` / `control.groups.update` accept `handoffMemory`
     *  (`off` | `summary`). Advertised only when the connector's validator and
     *  the core both accept it, so the web never offers an opt-in an instance
     *  would silently ignore. */
    readonly handoffMemorySummaryV1: "groups.handoff-memory-summary.v1";
    /** `control.groups.create` / `control.groups.update` accept
     *  `publicMemoryProjection` and every Group summary carries the resolved
     *  value. Advertised only when the connector's validator and the core both
     *  store it, so the Web never shows a Group settings switch an older core
     *  would silently drop. */
    readonly groupPublicMemorySwitchV1: "groups.public-memory-switch.v1";
    /** `control.groups.create` / `control.groups.update` accept `defaultRouting`
     *  and every Group summary carries the resolved value. Advertised only when
     *  the connector's validator and the core both store it, so the Web never
     *  shows a Group settings choice an older core would silently drop. */
    readonly groupDefaultRoutingV1: "groups.default-routing.v1";
};
/**
 * Grace an interaction RPC gets beyond its own `expiresAt`.
 *
 * The window closes at `expiresAt`, but a decision made just inside it still has
 * to reach the connector. Shared by the hub and the connector so both ends bound
 * the same RPC identically: if they disagreed, one side would consider the call
 * alive while the other had already abandoned it, and the answer would be lost
 * with neither treating it as a failure.
 */
export declare const RELAY_INTERACTION_RESPONSE_RESERVE_MS = 5000;
export type RelayCapability = (typeof RELAY_CAPABILITIES)[keyof typeof RELAY_CAPABILITIES];
/** Stable browser-facing terminal error codes (i18n by code, not message text). */
export declare const TERMINAL_ERROR_CODES: readonly ["terminal-disabled", "terminal-rmux-unavailable", "terminal-session-not-found", "terminal-session-archived", "terminal-capacity-exceeded", "terminal-viewer-capacity-exceeded", "terminal-terminating", "terminal-attachment-not-found", "terminal-generation-mismatch", "terminal-not-controller", "terminal-recovery-too-large", "terminal-protocol-error", "terminal-timeout", "instance-offline"];
export type TerminalErrorCode = (typeof TERMINAL_ERROR_CODES)[number];
export type TerminalRole = "controller" | "spectator";
export interface TerminalOpenPayload {
    chatKey: string;
    sessionAlias: string;
    /** Hub-stamped viewer identity; browser must not supply this. */
    viewerId: string;
    cols: number;
    rows: number;
}
export interface TerminalOpenResult {
    terminalId: string;
    generation: string;
    attachmentId: string;
    role: TerminalRole;
    viewerCount: number;
}
export interface TerminalTakeControlPayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
}
export interface TerminalRoleResult {
    terminalId: string;
    generation: string;
    attachmentId: string;
    role: "controller";
    viewerCount: number;
}
export interface TerminalResyncPayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
}
export interface TerminalResyncResult {
    ok: true;
}
export interface TerminalTerminatePayload {
    terminalId: string;
    generation: string;
}
export type TerminalTerminateResult = {
    status: "terminated";
} | {
    status: "cleanup-pending";
};
export interface TerminalStreamStartPayload {
    attachmentId: string;
    viewerId: string;
}
export interface TerminalInputPayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
    dataBase64: string;
}
export interface TerminalResizePayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
    cols: number;
    rows: number;
}
export interface TerminalHeartbeatPayload {
    attachmentId: string;
    viewerId: string;
}
export interface TerminalDetachPayload {
    attachmentId: string;
    viewerId: string;
}
/** Connector → hub targeted recovery/role/failure event for one viewer attachment. */
export type TerminalViewerEventInner = {
    kind: "terminal-rebase-start";
    generation: string;
    epoch: number;
    nextSequence: number;
    cols: number;
    rows: number;
    alternate: boolean;
    totalBytes: number;
    chunkCount: number;
} | {
    kind: "terminal-rebase-chunk";
    generation: string;
    epoch: number;
    index: number;
    dataBase64: string;
} | {
    kind: "terminal-rebase-end";
    generation: string;
    epoch: number;
} | {
    kind: "terminal-bytes";
    generation: string;
    epoch: number;
    sequence: number;
    dataBase64: string;
} | {
    kind: "terminal-role-changed";
    terminalId: string;
    role: TerminalRole;
    viewerCount: number;
} | {
    kind: "terminal-request-failed";
    requestId?: string;
    code: string;
    message: string;
} | {
    kind: "terminal-recovery-failed";
    generation: string;
    code: string;
    message: string;
};
export interface TerminalViewerEventPayload {
    viewerId: string;
    attachmentId: string;
    event: TerminalViewerEventInner;
}
export interface TerminalResourceExitPayload {
    terminalId: string;
    generation: string;
    reason: string;
    code?: number;
}
/**
 * The one inner RFB security type noVNC may negotiate, per stream kind. On `vnc-auth`
 * noVNC runs VncAuth (2) against the real server. On `ard` the connector has already
 * signed in to macOS and plays an RFB None (1) greeting, so the connector's script and
 * relay-web's guard read the same number.
 */
export declare const DESKTOP_INNER_RFB_SCHEME: {
    readonly "vnc-auth": 2;
    readonly ard: 1;
};
export type DesktopSecurityKind = keyof typeof DESKTOP_INNER_RFB_SCHEME;
export declare function isDesktopSecurityKind(value: unknown): value is DesktopSecurityKind;
export type DesktopCredential = {
    kind: "ard";
    username: string;
    password: string;
};
/** Hub → connector `instance.desktop.prepare` request. Carries stream identity
 *  only — never a target host/port. The connector always dials its own frozen
 *  desktop config (loopback + configured port). */
export interface DesktopPreparePayload {
    streamId: string;
    /** Single-use connector ticket for the `/desktop/instance` binary upgrade. */
    ticket: string;
    /** Epoch ms when the ticket/stream reservation expires. */
    expiresAt: number;
    credential?: DesktopCredential;
}
export interface DesktopPrepareResult {
    streamId: string;
    security: DesktopSecurityKind;
}
/** Hub → connector `instance.desktop.cancel` event (fire-and-forget). */
export interface DesktopCancelPayload {
    streamId: string;
}
/** Stable browser-facing desktop error codes (i18n by code, not message text). */
export declare const DESKTOP_ERROR_CODES: readonly ["desktop-disabled", "desktop-busy", "desktop-rfb-unavailable", "desktop-not-rfb", "desktop-auth-unsupported", "desktop-stream-timeout", "desktop-instance-offline", "desktop-protocol-error", "desktop-credentials-required", "desktop-credentials-rejected", "desktop-permission-denied"];
export type DesktopErrorCode = (typeof DESKTOP_ERROR_CODES)[number];
export interface InstanceAgentEndpointsSyncPayload {
    endpoints: PublishedAgentEndpointDto[];
}
export interface AgentMessageRoutePayload {
    sourceNodeId: string;
    sourceEndpointId: string;
    targetNodeId: string;
    targetEndpointId: string;
    messageId: string;
    conversationId?: string;
    depth?: number;
    content: string;
    requestedMode: string;
    replyTo?: string;
    completion?: AgentMessageCompletionMode;
}
export interface AgentDirectorySnapshotPayload {
    endpoints: PublishedAgentEndpointDto[];
}
export interface AgentMessageDeliverPayload {
    sourceNodeId: string;
    sourceEndpointId: string;
    targetEndpointId: string;
    messageId: string;
    conversationId?: string;
    depth?: number;
    content: string;
    requestedMode: string;
    replyTo?: string;
    replyable: boolean;
    completion?: AgentMessageCompletionMode;
}
export interface AgentMessageRouteResult {
    messageId: string;
    status: "injected" | "queued" | "failed";
    modeUsed?: "steer" | "queue" | "interrupt" | "prompt";
    targetState?: "idle" | "running";
    errorCode?: string;
    /** True when the destination had already delivered this messageId (ACK-loss retry). */
    deduplicated?: boolean;
}
export interface AgentMessageCompletionPayload {
    requestMessageId: string;
    source: AgentAddressDto;
    target: AgentAddressDto;
    status: AgentMessageCompletionStatus;
    result?: string;
    error?: string;
    completedAt: number;
}
export interface AgentMessageCompletionResult {
    ok: boolean;
    deduplicated?: boolean;
    error?: string;
}
