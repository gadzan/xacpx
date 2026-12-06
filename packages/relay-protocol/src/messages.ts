export const WEB_SHELL_ASSET_REQUEST_TYPE = "web_shell_asset_request";
export const RPC_SCHEMA_REQUEST_TYPE = "rpc_schema_request";

export const MSG = {
  instanceRegister: "instance.register",
  instanceAuth: "instance.auth",
  instanceEvent: "instance.event",
  agentDirectorySnapshot: "instance.agent-directory.snapshot",
  terminalOpen: "instance.terminal.open",
  terminalTakeControl: "instance.terminal.take-control",
  terminalResync: "instance.terminal.resync",
  terminalTerminate: "instance.terminal.terminate",
  terminalStreamStart: "instance.terminal.stream-start",
  terminalInput: "instance.terminal.input",
  terminalResize: "instance.terminal.resize",
  terminalHeartbeat: "instance.terminal.heartbeat",
  terminalDetach: "instance.terminal.detach",
  terminalViewerEvent: "instance.terminal.viewer-event",
  terminalResourceExit: "instance.terminal.resource-exit",
  desktopPrepare: "instance.desktop.prepare",
  desktopCancel: "instance.desktop.cancel",
  remoteSessionOpen: "instance.remote-session.open",
  remoteSessionPrompt: "instance.remote-session.prompt",
  remoteSessionCancel: "instance.remote-session.cancel",
  remoteSessionClose: "instance.remote-session.close",
  remoteSessionSetModel: "instance.remote-session.set-model",
  remoteSessionSetEffort: "instance.remote-session.set-effort",
  remoteModelCatalogRead: "instance.remote-model-catalog.read",
  remoteAgentsList: "instance.remote-agents.list",
  remoteSessionNativeHistory: "instance.remote-session.native-history",
  remoteExecCall: "instance.remote-exec.call",
  remoteSessionEvent: "instance.remote-session.event",
} as const;

export interface ErrorPayload {
  error: { code: string; message: string };
}

export function errorPayload(code: string, message: string): ErrorPayload {
  return { error: { code, message } };
}

export function isErrorPayload(payload: unknown): payload is ErrorPayload {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = (payload as Record<string, unknown>).error;
  if (typeof candidate !== "object" || candidate === null) return false;
  const error = candidate as Record<string, unknown>;
  return typeof error.code === "string" && typeof error.message === "string";
}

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
  attachments?: Array<{ name: string; mediaType?: string; size?: number }>;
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
  agents: Array<{ name: string; driver?: string }>;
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
  models: Array<{ id: string; name?: string }>;
  efforts?: string[];
  currentEffort?: string;
}

export interface RemoteSessionNativeHistoryResult {
  messages: Array<{
    role: "user" | "agent";
    text: string;
    parts?: Array<{ kind: string; text?: string }>;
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
    error?: { code: string; message: string };
  };
}

export interface RemoteExecCallPayload {
  leaseId: string;
  callId: string;
  runId?: string;
  method: string;
  params: Record<string, unknown>;
}

export type RemoteSessionRequestPayload =
  | RemoteSessionOpenPayload
  | RemoteSessionPromptPayload
  | RemoteSessionCancelPayload
  | RemoteSessionClosePayload
  | RemoteSessionSetModelPayload
  | RemoteSessionSetEffortPayload
  | RemoteModelCatalogReadPayload
  | RemoteAgentsListPayload
  | RemoteSessionNativeHistoryPayload;

export const TERMINAL_ERROR_CODES = [
  "terminal-disabled",
  "terminal-rmux-unavailable",
  "terminal-session-not-found",
  "terminal-session-archived",
  "terminal-capacity-exceeded",
  "terminal-viewer-capacity-exceeded",
  "terminal-terminating",
  "terminal-attachment-not-found",
  "terminal-generation-mismatch",
  "terminal-not-controller",
  "terminal-recovery-too-large",
  "terminal-protocol-error",
  "terminal-timeout",
  "instance-offline",
] as const;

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

export type TerminalViewerEventInner =
  | {
      kind: "terminal-rebase-start";
      generation: string;
      epoch: number;
      nextSequence: number;
      cols: number;
      rows: number;
      alternate: boolean;
      totalBytes: number;
      chunkCount: number;
    }
  | { kind: "terminal-rebase-chunk"; generation: string; epoch: number; index: number; dataBase64: string }
  | { kind: "terminal-rebase-end"; generation: string; epoch: number }
  | { kind: "terminal-bytes"; generation: string; epoch: number; sequence: number; dataBase64: string }
  | { kind: "terminal-role-changed"; terminalId: string; role: TerminalRole; viewerCount: number }
  | { kind: "terminal-request-failed"; requestId?: string; code: string; message: string }
  | { kind: "terminal-recovery-failed"; generation: string; code: string; message: string };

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

export const DESKTOP_INNER_RFB_SCHEME = { "vnc-auth": 2, ard: 1 } as const;
export type DesktopSecurityKind = keyof typeof DESKTOP_INNER_RFB_SCHEME;

export function isDesktopSecurityKind(value: unknown): value is DesktopSecurityKind {
  return typeof value === "string" && Object.hasOwn(DESKTOP_INNER_RFB_SCHEME, value);
}

export type DesktopCredential = { kind: "ard"; username: string; password: string };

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

export const DESKTOP_ERROR_CODES = [
  "desktop-disabled",
  "desktop-busy",
  "desktop-rfb-unavailable",
  "desktop-not-rfb",
  "desktop-auth-unsupported",
  "desktop-stream-timeout",
  "desktop-instance-offline",
  "desktop-protocol-error",
  "desktop-credentials-required",
  "desktop-credentials-rejected",
  "desktop-permission-denied",
] as const;

export type DesktopErrorCode = (typeof DESKTOP_ERROR_CODES)[number];
