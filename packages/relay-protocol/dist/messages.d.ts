export declare const WEB_SHELL_ASSET_REQUEST_TYPE = "web_shell_asset_request";
export declare const RPC_SCHEMA_REQUEST_TYPE = "rpc_schema_request";
export declare const MSG: {
    readonly instanceRegister: "instance.register";
    readonly instanceAuth: "instance.auth";
    readonly instanceEvent: "instance.event";
    readonly agentDirectorySnapshot: "instance.agent-directory.snapshot";
    readonly terminalOpen: "instance.terminal.open";
    readonly terminalTakeControl: "instance.terminal.take-control";
    readonly terminalResync: "instance.terminal.resync";
    readonly terminalTerminate: "instance.terminal.terminate";
    readonly terminalStreamStart: "instance.terminal.stream-start";
    readonly terminalInput: "instance.terminal.input";
    readonly terminalResize: "instance.terminal.resize";
    readonly terminalHeartbeat: "instance.terminal.heartbeat";
    readonly terminalDetach: "instance.terminal.detach";
    readonly terminalViewerEvent: "instance.terminal.viewer-event";
    readonly terminalResourceExit: "instance.terminal.resource-exit";
    readonly desktopPrepare: "instance.desktop.prepare";
    readonly desktopCancel: "instance.desktop.cancel";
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
export interface ErrorPayload {
    error: {
        code: string;
        message: string;
    };
}
export declare function errorPayload(code: string, message: string): ErrorPayload;
export declare function isErrorPayload(payload: unknown): payload is ErrorPayload;
export interface UploadResult {
    id: string;
    path: string;
    filename: string;
    mimeType: string;
    size: number;
}
export interface RemoteLeaseIdentity {
    leaseId: string;
    targetInstanceId: string;
    sourceInstanceId?: string;
}
export interface RemoteSessionOpenPayload extends RemoteLeaseIdentity {
    agent: string;
    model?: string;
    effort?: string;
    workspace?: string;
    agentSessionId?: string;
    handoff?: string;
}
export interface RemoteSessionPromptPayload extends RemoteLeaseIdentity {
    sessionId: string;
    text: string;
    attachments?: Array<{
        name: string;
        mediaType?: string;
        size?: number;
    }>;
    interactionId?: string;
}
export interface RemoteSessionCancelPayload extends RemoteLeaseIdentity {
    sessionId: string;
    runId?: string;
}
export interface RemoteSessionClosePayload extends RemoteLeaseIdentity {
    sessionId: string;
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
    sourceInstanceId?: string;
}
export interface RemoteAgentsListResult {
    agents: Array<{
        name: string;
        driver?: string;
    }>;
}
export interface RemoteModelCatalogReadPayload extends RemoteLeaseIdentity {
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
export interface RemoteSessionEventPayload {
    leaseId: string;
    runId: string;
    seq: number;
    event: {
        type: "text" | "tool_call" | "status" | "done" | "error" | "closed";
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
export interface RemoteExecCallPayload {
    leaseId: string;
    callId: string;
    runId?: string;
    method: string;
    params: Record<string, unknown>;
}
export type RemoteSessionRequestPayload = RemoteSessionOpenPayload | RemoteSessionPromptPayload | RemoteSessionCancelPayload | RemoteSessionClosePayload | RemoteSessionSetModelPayload | RemoteSessionSetEffortPayload | RemoteModelCatalogReadPayload | RemoteAgentsListPayload | RemoteSessionNativeHistoryPayload;
export declare const TERMINAL_ERROR_CODES: readonly ["terminal-disabled", "terminal-rmux-unavailable", "terminal-session-not-found", "terminal-session-archived", "terminal-capacity-exceeded", "terminal-viewer-capacity-exceeded", "terminal-terminating", "terminal-attachment-not-found", "terminal-generation-mismatch", "terminal-not-controller", "terminal-recovery-too-large", "terminal-protocol-error", "terminal-timeout", "instance-offline"];
export type TerminalErrorCode = (typeof TERMINAL_ERROR_CODES)[number];
export type TerminalRole = "controller" | "spectator";
export interface TerminalOpenPayload {
    chatKey: string;
    sessionAlias: string;
    viewerId: string;
    cols: number;
    rows: number;
}
export interface TerminalTakeControlPayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
}
export interface TerminalResyncPayload {
    attachmentId: string;
    generation: string;
    viewerId: string;
}
export interface TerminalTerminatePayload {
    terminalId: string;
    generation: string;
}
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
export interface DesktopPreparePayload {
    streamId: string;
    ticket: string;
    expiresAt: number;
    credential?: DesktopCredential;
}
export interface DesktopPrepareResult {
    streamId: string;
    security: DesktopSecurityKind;
}
export interface DesktopCancelPayload {
    streamId: string;
}
export declare const DESKTOP_ERROR_CODES: readonly ["desktop-disabled", "desktop-busy", "desktop-rfb-unavailable", "desktop-not-rfb", "desktop-auth-unsupported", "desktop-stream-timeout", "desktop-instance-offline", "desktop-protocol-error", "desktop-credentials-required", "desktop-credentials-rejected", "desktop-permission-denied"];
export type DesktopErrorCode = (typeof DESKTOP_ERROR_CODES)[number];
