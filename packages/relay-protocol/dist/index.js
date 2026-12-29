// packages/relay-protocol/src/envelope.ts
var RELAY_PROTOCOL_VERSION = 1;
function encodeEnvelope(envelope) {
  return JSON.stringify(envelope);
}
function decodeEnvelope(line) {
  let raw;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: "invalid-json" };
  }
  if (!isEnvelopeShape(raw))
    return { ok: false, error: "invalid-envelope" };
  if (raw.protocolVersion !== RELAY_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: "version-mismatch",
      detail: `expected protocolVersion ${RELAY_PROTOCOL_VERSION}, got ${raw.protocolVersion}`
    };
  }
  return { ok: true, envelope: raw };
}
function isEnvelopeShape(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const candidate = value;
  if (typeof candidate.protocolVersion !== "number" || !Number.isInteger(candidate.protocolVersion))
    return false;
  if (candidate.kind !== "req" && candidate.kind !== "res" && candidate.kind !== "event")
    return false;
  if (typeof candidate.type !== "string" || candidate.type.trim().length === 0)
    return false;
  if (candidate.id !== undefined && typeof candidate.id !== "string")
    return false;
  for (const key of ["requestDeadlineAt", "requestBudgetMs"]) {
    const bound = candidate[key];
    if (bound !== undefined && (typeof bound !== "number" || !Number.isFinite(bound) || bound <= 0))
      return false;
  }
  return candidate.kind === "event" || typeof candidate.id === "string" && candidate.id.length > 0;
}
// packages/relay-protocol/src/limits.ts
function maxBase64EncodedLength(maxDecodedBytes) {
  return Math.ceil(maxDecodedBytes / 3) * 4;
}
var MAX_REMOTE_ID_LENGTH = 256;
var MAX_REMOTE_SESSION_ID_LENGTH = 512;
var MAX_REMOTE_AGENT_LENGTH = 256;
var MAX_REMOTE_MODEL_LENGTH = 512;
var MAX_REMOTE_HANDOFF_CHARS = 1e5;
var MAX_REMOTE_PROMPT_CHARS = 256 * 1024;
var MAX_REMOTE_EVENT_TEXT_CHARS = 256 * 1024;
var MAX_REMOTE_PARAMS_BYTES = 256 * 1024;
var MAX_REMOTE_SEQ = Number.MAX_SAFE_INTEGER;
var REMOTE_SESSION_LEASE_TTL_MS = 24 * 60 * 60000;
var REMOTE_SESSION_MAX_LEASES = 1e4;
var MAX_TERMINAL_ID_LENGTH = 128;
var MAX_TERMINAL_ATTACHMENT_ID_LENGTH = 128;
var MAX_TERMINAL_GENERATION_LENGTH = 128;
var MAX_TERMINAL_SESSION_ALIAS_LENGTH = 256;
var MAX_TERMINAL_VIEWER_ID_LENGTH = 128;
var MAX_TERMINAL_ERROR_MESSAGE_LENGTH = 512;
var MIN_TERMINAL_COLS = 1;
var MAX_TERMINAL_COLS = 500;
var MIN_TERMINAL_ROWS = 1;
var MAX_TERMINAL_ROWS = 300;
var MAX_TERMINAL_INPUT_BYTES = 64 * 1024;
var TERMINAL_REBASE_CHUNK_BYTES = 48 * 1024;
var MAX_TERMINAL_REBASE_TOTAL_BYTES = 2 * 1024 * 1024;
var MAX_TERMINAL_ATTACHMENT_QUEUE_BYTES = 2 * 1024 * 1024;
var MAX_DESKTOP_STREAM_ID_LENGTH = 128;
var MAX_DESKTOP_TICKET_LENGTH = 128;
var MAX_DESKTOP_CREDENTIAL_FIELD_BYTES = 63;
var DESKTOP_TICKET_TTL_MS = 60000;
var DESKTOP_MAX_STREAMS_PER_INSTANCE = 1;
var DESKTOP_MAX_STREAMS_PER_ACCOUNT = 8;
var DESKTOP_WS_MAX_PAYLOAD_BYTES = 1 * 1024 * 1024;
var DESKTOP_TCP_CHUNK_BYTES = 64 * 1024;
var DESKTOP_BUFFERED_SOFT_PAUSE_BYTES = 2 * 1024 * 1024;
var DESKTOP_BUFFERED_HARD_CLOSE_BYTES = 4 * 1024 * 1024;
var ROUTER_COMMAND_MAX_LENGTH = 4096;
var ROUTER_AUTH_ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
// packages/relay-protocol/src/messages.ts
var WEB_SHELL_ASSET_REQUEST_TYPE = "web_shell_asset_request";
var RPC_SCHEMA_REQUEST_TYPE = "rpc_schema_request";
var MSG = {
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
  remoteSessionEvent: "instance.remote-session.event"
};
function errorPayload(code, message) {
  return { error: { code, message } };
}
function isErrorPayload(payload) {
  if (typeof payload !== "object" || payload === null)
    return false;
  const candidate = payload.error;
  if (typeof candidate !== "object" || candidate === null)
    return false;
  const error = candidate;
  return typeof error.code === "string" && typeof error.message === "string";
}
var TERMINAL_ERROR_CODES = [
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
  "instance-offline"
];
var DESKTOP_INNER_RFB_SCHEME = { "vnc-auth": 2, ard: 1 };
function isDesktopSecurityKind(value) {
  return typeof value === "string" && Object.hasOwn(DESKTOP_INNER_RFB_SCHEME, value);
}
var DESKTOP_ERROR_CODES = [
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
  "desktop-permission-denied"
];
// packages/relay-protocol/src/validate-primitives.ts
var isObj = (v) => typeof v === "object" && v !== null;
var hasOnlyKeys = (value, allowed) => Object.keys(value).every((key) => Object.hasOwn(allowed, key));
var isStr = (v) => typeof v === "string";
var optStr = (v) => v === undefined || typeof v === "string";
var optNum = (v) => v === undefined || typeof v === "number";
var isBoundedStr = (v, maxLen) => typeof v === "string" && v.length > 0 && v.length <= maxLen;
var isIntInRange = (v, min, max) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
var isNonNegInt = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0;
function decodeCanonicalBase64(encoded) {
  if (typeof globalThis.atob === "function" && typeof globalThis.btoa === "function") {
    const binary = globalThis.atob(encoded);
    if (globalThis.btoa(binary) !== encoded)
      return null;
    const decoded = new Uint8Array(binary.length);
    for (let i = 0;i < binary.length; i++) {
      decoded[i] = binary.charCodeAt(i) & 255;
    }
    return decoded;
  }
  const BufferCtor = globalThis.Buffer;
  if (!BufferCtor)
    return null;
  const decoded = BufferCtor.from(encoded, "base64");
  if (decoded.toString("base64") !== encoded)
    return null;
  return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
}
function parseCanonicalBase64(encoded, maxDecodedBytes) {
  if (typeof encoded !== "string")
    return null;
  if (encoded.length > maxBase64EncodedLength(maxDecodedBytes))
    return null;
  try {
    const decoded = decodeCanonicalBase64(encoded);
    if (!decoded || decoded.length > maxDecodedBytes)
      return null;
    return decoded;
  } catch {
    return null;
  }
}
// packages/relay-protocol/src/desktop-credential.ts
var CREDENTIAL_KEYS = { kind: true, username: true, password: true };
var utf8 = new TextEncoder;
function parseDesktopCredential(value) {
  if (!isObj(value) || !hasOnlyKeys(value, CREDENTIAL_KEYS))
    return null;
  if (value.kind !== "ard" || !isCredentialField(value.username) || !isCredentialField(value.password))
    return null;
  return { kind: "ard", username: value.username, password: value.password };
}
function isCredentialField(value) {
  return typeof value === "string" && value.length > 0 && !value.includes("\x00") && utf8.encode(value).byteLength <= MAX_DESKTOP_CREDENTIAL_FIELD_BYTES;
}

// packages/relay-protocol/src/payload-validators.ts
var validateTerminalOpen = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isStr(value.chatKey) && isBoundedStr(value.sessionAlias, MAX_TERMINAL_SESSION_ALIAS_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isIntInRange(value.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(value.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && value.cwd === undefined ? value : null;
};
var validateTerminalTakeControl = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? value : null;
};
var validateTerminalResync = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? value : null;
};
var validateTerminalTerminate = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) ? value : null;
};
var DESKTOP_PREPARE_KEYS = { streamId: true, ticket: true, expiresAt: true, credential: true };
var validateDesktopPrepare = (payload) => {
  const value = isObj(payload) ? payload : null;
  if (!value || !hasOnlyKeys(value, DESKTOP_PREPARE_KEYS))
    return null;
  if (!isBoundedStr(value.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) || !isBoundedStr(value.ticket, MAX_DESKTOP_TICKET_LENGTH) || !isNonNegInt(value.expiresAt))
    return null;
  const prepare = { streamId: value.streamId, ticket: value.ticket, expiresAt: value.expiresAt };
  if (value.credential === undefined)
    return prepare;
  const credential = parseDesktopCredential(value.credential);
  return credential ? { ...prepare, credential } : null;
};
var validateDesktopCancel = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) ? value : null;
};
var CONTROL_PAYLOAD_VALIDATORS = {
  [MSG.terminalOpen]: validateTerminalOpen,
  [MSG.terminalTakeControl]: validateTerminalTakeControl,
  [MSG.terminalResync]: validateTerminalResync,
  [MSG.terminalTerminate]: validateTerminalTerminate,
  [MSG.desktopPrepare]: validateDesktopPrepare
};
function parseControlPayload(type, payload) {
  return CONTROL_PAYLOAD_VALIDATORS[type](payload);
}
function validTerminalViewerEventInner(event) {
  if (!isObj(event) || typeof event.kind !== "string")
    return false;
  switch (event.kind) {
    case "terminal-rebase-start":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.nextSequence) && isIntInRange(event.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(event.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && typeof event.alternate === "boolean" && isIntInRange(event.totalBytes, 0, MAX_TERMINAL_REBASE_TOTAL_BYTES) && isNonNegInt(event.chunkCount) && event.chunkCount === (event.totalBytes === 0 ? 0 : Math.ceil(event.totalBytes / TERMINAL_REBASE_CHUNK_BYTES));
    case "terminal-rebase-chunk":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.index) && parseCanonicalBase64(event.dataBase64, TERMINAL_REBASE_CHUNK_BYTES) !== null;
    case "terminal-rebase-end":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch);
    case "terminal-bytes":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.sequence) && parseCanonicalBase64(event.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null;
    case "terminal-role-changed":
      return isBoundedStr(event.terminalId, MAX_TERMINAL_ID_LENGTH) && (event.role === "controller" || event.role === "spectator") && isNonNegInt(event.viewerCount);
    case "terminal-request-failed":
      return optStr(event.requestId) && (event.requestId === undefined || isBoundedStr(event.requestId, MAX_TERMINAL_ID_LENGTH)) && isBoundedStr(event.code, 128) && typeof event.message === "string" && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-recovery-failed":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(event.code, 128) && typeof event.message === "string" && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    default:
      return false;
  }
}
var validateTerminalStreamStart = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? value : null;
};
var validateTerminalInput = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && parseCanonicalBase64(value.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null && value.terminalId === undefined && value.data === undefined ? value : null;
};
var validateTerminalResize = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isIntInRange(value.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(value.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && value.terminalId === undefined ? value : null;
};
var validateTerminalHeartbeat = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? value : null;
};
var validateTerminalDetach = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? value : null;
};
var validateTerminalViewerEvent = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && validTerminalViewerEventInner(value.event) ? value : null;
};
var validateTerminalResourceExit = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(value.reason, 128) && optNum(value.code) && (value.code === undefined || Number.isInteger(value.code)) ? value : null;
};
var TERMINAL_EVENT_PAYLOAD_VALIDATORS = {
  [MSG.terminalStreamStart]: validateTerminalStreamStart,
  [MSG.terminalInput]: validateTerminalInput,
  [MSG.terminalResize]: validateTerminalResize,
  [MSG.terminalHeartbeat]: validateTerminalHeartbeat,
  [MSG.terminalDetach]: validateTerminalDetach,
  [MSG.terminalViewerEvent]: validateTerminalViewerEvent,
  [MSG.terminalResourceExit]: validateTerminalResourceExit
};
function parseTerminalEventPayload(type, payload) {
  return TERMINAL_EVENT_PAYLOAD_VALIDATORS[type](payload);
}
function parseDesktopEventPayload(_type, payload) {
  return validateDesktopCancel(payload);
}
// packages/relay-protocol/src/remote-validators.ts
var LEASE_KEYS = { leaseId: true, targetInstanceId: true, sourceInstanceId: true };
var OPEN_KEYS = { ...LEASE_KEYS, agent: true, model: true, effort: true, workspace: true, agentSessionId: true, handoff: true };
var PROMPT_KEYS = { ...LEASE_KEYS, sessionId: true, text: true, attachments: true, interactionId: true };
var CANCEL_KEYS = { ...LEASE_KEYS, sessionId: true, runId: true };
var CLOSE_KEYS = { ...LEASE_KEYS, sessionId: true, release: true };
var SET_MODEL_KEYS = { ...LEASE_KEYS, sessionId: true, model: true };
var SET_EFFORT_KEYS = { ...LEASE_KEYS, sessionId: true, effort: true };
var CATALOG_KEYS = { ...LEASE_KEYS, agent: true, probe: true };
var AGENTS_LIST_KEYS = { targetInstanceId: true, sourceInstanceId: true };
var HISTORY_KEYS = { ...LEASE_KEYS, sessionId: true, limit: true };
var REMOTE_PERMISSION_PARAM_KEYS = {
  logicalSessionId: true,
  sessionKey: true,
  requestId: true,
  toolCallId: true,
  title: true,
  kind: true,
  rawInput: true,
  raw: true,
  input: true,
  content: true,
  subject: true,
  description: true,
  inferredKind: true,
  agentName: true,
  policyGeneration: true,
  workerGeneration: true,
  interactionId: true,
  availableOutcomes: true,
  autoReviewReason: true,
  autoReviewUnavailable: true,
  autoReviewUnavailableReason: true
};
var EVENT_KEYS = {
  type: true,
  text: true,
  toolCallId: true,
  toolName: true,
  machineToolName: true,
  status: true,
  stopReason: true,
  reason: true,
  error: true
};
var EVENT_TYPES = new Set(["text", "tool_call", "status", "done", "error", "closed"]);
var FORBIDDEN_CREDENTIAL_KEYS = new Set([
  "apikey",
  "api_key",
  "token",
  "accesstoken",
  "refreshtoken",
  "credential",
  "credentials",
  "password",
  "secret",
  "authorization",
  "authheader",
  "env",
  "environment"
]);
function optionalBounded(value, max) {
  return value === undefined || isBoundedStr(value, max);
}
function optionalText(value, max) {
  return value === undefined || typeof value === "string" && value.length <= max;
}
function leaseFields(value) {
  return isBoundedStr(value.leaseId, MAX_REMOTE_ID_LENGTH) && isBoundedStr(value.targetInstanceId, MAX_REMOTE_ID_LENGTH) && optionalBounded(value.sourceInstanceId, MAX_REMOTE_ID_LENGTH);
}
function containsCredentialField(value, depth = 0, budget = { nodes: 0 }) {
  if (depth > 12 || ++budget.nodes > 2000 || value === null || typeof value !== "object")
    return false;
  if (Array.isArray(value))
    return value.some((entry) => containsCredentialField(entry, depth + 1, budget));
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase().replace(/[-_]/gu, "")))
      return true;
    if (containsCredentialField(child, depth + 1, budget))
      return true;
  }
  return false;
}
function boundedParams(value) {
  return isObj(value) && !Array.isArray(value) && JSON.stringify(value).length <= MAX_REMOTE_PARAMS_BYTES && !containsCredentialField(value);
}
function validAttachments(value) {
  return value === undefined || Array.isArray(value) && value.length <= 16 && value.every((entry) => {
    if (!isObj(entry) || !hasOnlyKeys(entry, { name: true, mediaType: true, size: true }))
      return false;
    return isBoundedStr(entry.name, 1024) && optionalBounded(entry.mediaType, 256) && (entry.size === undefined || isNonNegInt(entry.size) && entry.size <= 100 * 1024 * 1024);
  });
}
var validateOpen = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, OPEN_KEYS) && leaseFields(o) && isBoundedStr(o.agent, MAX_REMOTE_AGENT_LENGTH) && optionalBounded(o.model, MAX_REMOTE_MODEL_LENGTH) && optionalBounded(o.effort, 128) && optionalText(o.workspace, 4096) && optionalText(o.agentSessionId, MAX_REMOTE_SESSION_ID_LENGTH) && optionalText(o.handoff, MAX_REMOTE_HANDOFF_CHARS) ? o : null;
};
var validatePrompt = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, PROMPT_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && typeof o.text === "string" && o.text.length <= MAX_REMOTE_PROMPT_CHARS && validAttachments(o.attachments) && optionalBounded(o.interactionId, MAX_REMOTE_ID_LENGTH) ? o : null;
};
var validateCancel = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CANCEL_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && optionalBounded(o.runId, MAX_REMOTE_ID_LENGTH) ? o : null;
};
var validateClose = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CLOSE_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && (o.release === undefined || o.release === true) ? o : null;
};
var validateSetModel = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, SET_MODEL_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && isBoundedStr(o.model, MAX_REMOTE_MODEL_LENGTH) ? o : null;
};
var validateSetEffort = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, SET_EFFORT_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && isBoundedStr(o.effort, 128) ? o : null;
};
var validateCatalog = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CATALOG_KEYS) && leaseFields(o) && isBoundedStr(o.agent, MAX_REMOTE_AGENT_LENGTH) && (o.probe === undefined || o.probe === true) ? o : null;
};
var validateAgentsList = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, AGENTS_LIST_KEYS) && isBoundedStr(o.targetInstanceId, MAX_REMOTE_ID_LENGTH) && optionalBounded(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH) ? o : null;
};
function parseRemoteAgentsListResult(value) {
  const root = isObj(value) ? value : null;
  if (!root || !hasOnlyKeys(root, { agents: true }) || !Array.isArray(root.agents))
    return null;
  const agents = [];
  for (const entry of root.agents) {
    const agent = isObj(entry) ? entry : null;
    if (!agent || !hasOnlyKeys(agent, { name: true, driver: true }) || !isBoundedStr(agent.name, MAX_REMOTE_AGENT_LENGTH) || agent.driver !== undefined && !isBoundedStr(agent.driver, MAX_REMOTE_AGENT_LENGTH))
      return null;
    agents.push({ name: agent.name, driver: agent.driver });
  }
  return { agents };
}
var validateHistory = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, HISTORY_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && (o.limit === undefined || isIntInRange(o.limit, 1, 1000)) ? o : null;
};
var REMOTE_SESSION_VALIDATORS = {
  [MSG.remoteSessionOpen]: validateOpen,
  [MSG.remoteSessionPrompt]: validatePrompt,
  [MSG.remoteSessionCancel]: validateCancel,
  [MSG.remoteSessionClose]: validateClose,
  [MSG.remoteSessionSetModel]: validateSetModel,
  [MSG.remoteSessionSetEffort]: validateSetEffort,
  [MSG.remoteModelCatalogRead]: validateCatalog,
  [MSG.remoteAgentsList]: validateAgentsList,
  [MSG.remoteSessionNativeHistory]: validateHistory
};
function parseRemoteSessionPayload(type, payload) {
  return REMOTE_SESSION_VALIDATORS[type](payload);
}
function isRemoteSessionRequestType(type) {
  return Object.hasOwn(REMOTE_SESSION_VALIDATORS, type);
}
function parseRemoteExecCallPayload(payload) {
  if (!isObj(payload) || !hasOnlyKeys(payload, { leaseId: true, callId: true, runId: true, method: true, params: true }))
    return null;
  if (!isBoundedStr(payload.leaseId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.callId, MAX_REMOTE_ID_LENGTH) || !optionalBounded(payload.runId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.method, 256) || !boundedParams(payload.params))
    return null;
  if (payload.method === "resolvePermissionRequest" && !hasOnlyKeys(payload.params, REMOTE_PERMISSION_PARAM_KEYS))
    return null;
  return payload;
}
function parseRemoteSessionEventPayload(payload) {
  if (!isObj(payload) || !hasOnlyKeys(payload, { leaseId: true, runId: true, seq: true, event: true }))
    return null;
  if (!isBoundedStr(payload.leaseId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.runId, MAX_REMOTE_ID_LENGTH) || !isNonNegInt(payload.seq) || payload.seq > MAX_REMOTE_SEQ || !isObj(payload.event))
    return null;
  const event = payload.event;
  if (!hasOnlyKeys(event, EVENT_KEYS) || typeof event.type !== "string" || !EVENT_TYPES.has(event.type))
    return null;
  if (!optionalText(event.text, MAX_REMOTE_EVENT_TEXT_CHARS) || !optionalBounded(event.toolCallId, MAX_REMOTE_ID_LENGTH) || !optionalBounded(event.toolName, 256) || !optionalBounded(event.machineToolName, 256) || !optionalBounded(event.status, 128) || !optionalBounded(event.stopReason, 128) || !optionalBounded(event.reason, 512))
    return null;
  if (event.error !== undefined) {
    if (!isObj(event.error) || !hasOnlyKeys(event.error, { code: true, message: true }) || !isBoundedStr(event.error.code, 128) || !isBoundedStr(event.error.message, 2048))
      return null;
  }
  return payload;
}
// packages/relay-protocol/src/team-tunnel.ts
var TEAM_TUNNEL = {
  TEAM_OPEN: "instance.team.open",
  TEAM_CALL: "instance.team.call",
  TEAM_EVENT: "instance.team.event",
  TEAM_LINK_CLOSED: "instance.team.link.closed"
};
var TEAM_REMOTE_CAPABILITY = "team.remote.v1";
var TEAM_REMOTE_METHODS = [
  "catalog",
  "member.create",
  "member.attach",
  "member.detach",
  "dispatch",
  "member.read",
  "reconcile",
  "ack"
];
var TEAM_REMOTE_METHOD_SET = new Set(TEAM_REMOTE_METHODS);
var TEAM_TUNNEL_MAX_PAYLOAD_BYTES = 512 * 1024;
var TEAM_LINK_IDLE_TTL_MS = 24 * 60 * 60000;
var TEAM_LINK_MAX_LINKS = 1e4;
var utf82 = new TextEncoder;
function isAllowedTeamRemoteMethod(value) {
  return typeof value === "string" && TEAM_REMOTE_METHOD_SET.has(value);
}
function teamTunnelPayloadBytes(value) {
  if (value === undefined)
    return 0;
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined)
      return Number.POSITIVE_INFINITY;
    return utf82.encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
function isTeamTunnelPayloadWithinLimit(value) {
  return teamTunnelPayloadBytes(value) <= TEAM_TUNNEL_MAX_PAYLOAD_BYTES;
}
var OPEN_KEYS2 = {
  linkId: true,
  leadThreadId: true,
  targetInstanceId: true,
  sourceInstanceId: true,
  sourceCoreVersion: true
};
var CALL_KEYS = { linkId: true, method: true, payload: true, sourceInstanceId: true };
var EVENT_KEYS2 = { linkId: true, event: true, payload: true, sourceInstanceId: true };
var LINK_CLOSED_KEYS = { linkId: true, reason: true };
function optionalBounded2(value, max) {
  return value === undefined || isBoundedStr(value, max);
}
function validateTeamOpenPayload(value) {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, OPEN_KEYS2))
    return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(o.leadThreadId, MAX_REMOTE_SESSION_ID_LENGTH) || !optionalBounded2(o.targetInstanceId, MAX_REMOTE_ID_LENGTH) || !optionalBounded2(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH) || !optionalBounded2(o.sourceCoreVersion, 128))
    return null;
  if (!isTeamTunnelPayloadWithinLimit(o))
    return null;
  return o;
}
function validateTeamCallPayload(value) {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, CALL_KEYS))
    return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(o.method, 128) || !optionalBounded2(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH))
    return null;
  if (!isTeamTunnelPayloadWithinLimit(o.payload))
    return null;
  return o;
}
function validateTeamEventPayload(value) {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, EVENT_KEYS2))
    return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(o.event, 128) || !optionalBounded2(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH))
    return null;
  if (!isTeamTunnelPayloadWithinLimit(o.payload))
    return null;
  return o;
}
function validateTeamLinkClosedPayload(value) {
  const o = isObj(value) ? value : null;
  if (!o || !hasOnlyKeys(o, LINK_CLOSED_KEYS))
    return null;
  if (!isBoundedStr(o.linkId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(o.reason, 128))
    return null;
  return o;
}
// packages/relay-protocol/src/workspace-name.ts
function stableHash8(input) {
  let hash = 2166136261;
  for (let index = 0;index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
function hasWorkspaceNameChars(input) {
  return /[\p{L}\p{N}]/u.test(input);
}
function workspaceNameFallback(input, fallback = "workspace") {
  const prefix = fallback.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  return `${prefix}-${stableHash8(input.trim())}`;
}
// packages/relay-protocol/src/rpc/schema.ts
class SchemaError extends Error {
  path;
  constructor(path, message) {
    super(`${path.join(".") || "value"}: ${message}`);
    this.path = path;
    this.name = "SchemaError";
  }
}
var OPTIONAL = Symbol("rpc.optional");
var fail = (path, message) => {
  throw new SchemaError(path, message);
};
var make = (json, parse) => {
  const api = {
    parse: (value, path = []) => parse(value, path),
    toJsonSchema: () => typeof json === "function" ? json() : json,
    optional: () => optional(api),
    nullable: () => nullable(api),
    refine: (predicate, message) => refine(api, predicate, message)
  };
  return api;
};
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function string() {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  let pattern;
  const json = () => ({
    type: "string",
    ...min > 0 ? { minLength: min } : {},
    ...Number.isFinite(max) ? { maxLength: max } : {},
    ...pattern ? { pattern: pattern.source } : {}
  });
  const api = {
    ...make(json, (value, path) => {
      if (typeof value !== "string")
        return fail(path, "expected string");
      if (value.length < min || value.length > max)
        return fail(path, `length must be ${min}..${max}`);
      if (pattern && !pattern.test(value))
        return fail(path, "string does not match pattern");
      return value;
    }),
    min(value) {
      min = value;
      return api;
    },
    max(value) {
      max = value;
      return api;
    },
    pattern(value) {
      pattern = value;
      return api;
    }
  };
  return api;
}
function number() {
  let integer = false;
  let min = Number.NEGATIVE_INFINITY;
  let max = Number.POSITIVE_INFINITY;
  const json = () => ({
    type: integer ? "integer" : "number",
    ...Number.isFinite(min) ? { minimum: min } : {},
    ...Number.isFinite(max) ? { maximum: max } : {}
  });
  const api = {
    ...make(json, (value, path) => {
      if (typeof value !== "number" || !Number.isFinite(value))
        return fail(path, "expected finite number");
      if (integer && !Number.isInteger(value))
        return fail(path, "expected integer");
      if (value < min || value > max)
        return fail(path, `number must be ${min}..${max}`);
      return value;
    }),
    int() {
      integer = true;
      return api;
    },
    min(value) {
      min = value;
      return api;
    },
    max(value) {
      max = value;
      return api;
    }
  };
  return api;
}
function literal(value) {
  return make({ const: value }, (input, path) => input === value ? value : fail(path, `expected ${JSON.stringify(value)}`));
}
function enumValues(...values) {
  return make({ enum: [...values] }, (input, path) => typeof input === "string" && values.includes(input) ? input : fail(path, `expected one of ${values.join(", ")}`));
}
function array(item) {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  const json = () => ({
    type: "array",
    items: item.toJsonSchema(),
    ...min > 0 ? { minItems: min } : {},
    ...Number.isFinite(max) ? { maxItems: max } : {}
  });
  const api = {
    ...make(json, (value, path) => {
      if (!Array.isArray(value))
        return fail(path, "expected array");
      if (value.length < min || value.length > max)
        return fail(path, `length must be ${min}..${max}`);
      return value.map((entry, index) => item.parse(entry, [...path, index]));
    }),
    min(value) {
      min = value;
      return api;
    },
    max(value) {
      max = value;
      return api;
    }
  };
  return api;
}
function object(shape) {
  const keys = Object.keys(shape);
  const json = () => ({
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, shape[key].toJsonSchema()])),
    required: keys.filter((key) => !(OPTIONAL in shape[key])),
    additionalProperties: false
  });
  return make(json, (value, path) => {
    if (!isObject(value))
      return fail(path, "expected object");
    for (const key of Object.keys(value))
      if (!(key in shape))
        fail([...path, key], "unknown key");
    const output = {};
    for (const key of keys) {
      const schema = shape[key];
      if (!(key in value) || value[key] === undefined) {
        if (OPTIONAL in schema)
          continue;
        fail([...path, key], "required");
      }
      output[key] = schema.parse(value[key], [...path, key]);
    }
    return output;
  });
}
function record(valueSchema) {
  return make({ type: "object", additionalProperties: valueSchema.toJsonSchema() }, (value, path) => {
    if (!isObject(value))
      return fail(path, "expected object");
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, valueSchema.parse(entry, [...path, key])]));
  });
}
function union(...schemas) {
  return make({ anyOf: schemas.map((schema) => schema.toJsonSchema()) }, (value, path) => {
    for (const schema of schemas) {
      try {
        return schema.parse(value, path);
      } catch (error) {
        if (!(error instanceof SchemaError))
          throw error;
      }
    }
    return fail(path, "does not match any union member");
  });
}
function optional(schema) {
  return {
    ...make(schema.toJsonSchema(), (value, path) => value === undefined ? undefined : schema.parse(value, path)),
    [OPTIONAL]: true
  };
}
function nullable(schema) {
  return make({ anyOf: [schema.toJsonSchema(), { type: "null" }] }, (value, path) => value === null ? null : schema.parse(value, path));
}
function refine(schema, predicate, message) {
  return make(schema.toJsonSchema(), (value, path) => {
    const parsed = schema.parse(value, path);
    return predicate(parsed) ? parsed : fail(path, message);
  });
}
function json() {
  return make({}, (value, path) => {
    if (value === null || typeof value === "string" || typeof value === "boolean")
      return value;
    if (typeof value === "number" && Number.isFinite(value))
      return value;
    if (Array.isArray(value))
      return value.map((entry, index) => json().parse(entry, [...path, index]));
    if (isObject(value))
      return record(json()).parse(value, path);
    return fail(path, "expected JSON value");
  });
}
var s = {
  string,
  number,
  boolean: () => make({ type: "boolean" }, (value, path) => typeof value === "boolean" ? value : fail(path, "expected boolean")),
  literal,
  enum: enumValues,
  array,
  object,
  record,
  union,
  optional,
  nullable,
  refine,
  json
};
// packages/relay-protocol/src/rpc/entities.ts
var idSchema = s.string().min(1).max(200);
var revisionSchema = s.number().int().min(0);
var seqSchema = s.number().int().min(0);
var timestampSchema = s.string().min(1).max(64);
var limitSchema = s.number().int().min(1).max(200);
var cursorSchema = s.string().min(1).max(512);
var threadKindSchema = s.enum("session", "direct", "group", "topic");
var threadUsageSchema = s.enum("chat", "team-internal");
var switchTargetSchema = s.object({
  agent: idSchema,
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  executionInstanceId: idSchema.optional()
});
var policySchema = s.object({
  routing: s.enum("lead", "automatic", "manual"),
  collaboration: s.enum("none", "roundtable", "dispatch"),
  memory: s.enum("on", "off"),
  isolation: s.enum("shared", "dedicated", "worktree")
});
var teamMemberKindSchema = s.enum("worker", "partner");
var teamMemberSchema = s.object({
  id: idSchema,
  instanceId: idSchema,
  memberInstanceId: idSchema.optional(),
  leadThreadId: idSchema,
  memberThreadId: idSchema,
  kind: teamMemberKindSchema,
  label: s.string().min(1).max(500),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100).optional(),
  readOnly: s.boolean().optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var teamRoleTemplateSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(100),
  description: s.string().max(500),
  prompt: s.string().min(1).max(8000),
  readOnly: s.boolean(),
  builtin: s.boolean(),
  defaultAgent: idSchema.optional(),
  defaultModel: s.string().min(1).max(200).optional(),
  defaultEffort: s.string().min(1).max(100).optional(),
  createdAt: timestampSchema.optional(),
  updatedAt: timestampSchema.optional()
});
var teamPresetSlotSchema = s.object({
  label: s.string().max(500).optional(),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100),
  rolePrompt: s.string().min(1).max(8000),
  readOnly: s.boolean(),
  agent: idSchema.optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  memberInstanceId: idSchema.optional()
});
var teamPresetSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(100),
  description: s.string().max(500),
  slots: s.array(teamPresetSlotSchema).min(1).max(20),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var teamDispatchStatusSchema = s.enum("delivered", "running", "needs_approval", "completed", "failed", "stopped");
var teamDispatchSourceSchema = s.enum("user_mention", "lead_tool");
var teamDispatchSchema = s.object({
  id: idSchema,
  instanceId: idSchema,
  memberInstanceId: idSchema.optional(),
  leadThreadId: idSchema,
  memberThreadId: idSchema,
  source: teamDispatchSourceSchema,
  leadTurnId: idSchema.optional(),
  memberTurnId: idSchema.optional(),
  deliveryRequestId: idSchema,
  promptPreview: s.string().max(500),
  status: teamDispatchStatusSchema,
  resultSummary: s.string().max(4000).optional(),
  error: s.string().max(4000).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var threadSchema = s.object({
  id: idSchema,
  kind: threadKindSchema,
  usage: threadUsageSchema.optional(),
  parentThreadId: idSchema.optional(),
  title: s.string().max(500).optional(),
  status: s.enum("active", "archived", "deleting", "deleted"),
  profileId: idSchema.optional(),
  workspaceId: idSchema.optional(),
  policy: policySchema.optional(),
  settings: s.record(s.json()).optional(),
  clearEpoch: revisionSchema,
  nextSeq: seqSchema,
  revision: revisionSchema,
  executionInstanceId: idSchema.optional(),
  executionDriver: s.string().min(1).max(100).optional(),
  switchTarget: switchTargetSchema.optional(),
  hasConversation: s.boolean().optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var profileSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(200),
  kind: s.enum("bot", "agent"),
  agent: idSchema,
  driver: s.string().min(1).max(100).optional(),
  avatar: s.json().optional(),
  instructions: s.string().max(1e5).optional(),
  memoryCursor: s.string().max(500).optional(),
  removalPhase: s.enum("active", "removing", "removed"),
  revision: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var memberSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  profileId: idSchema,
  role: s.enum("lead", "member", "observer"),
  enabled: s.boolean(),
  memoryCursor: s.string().max(500).optional(),
  runtimeBinding: s.record(s.json()).optional(),
  revision: revisionSchema
});
var turnSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  state: s.enum("accepted", "routing", "running", "waiting-human", "paused", "terminal"),
  source: s.enum("prompt", "orchestration", "schedule", "group"),
  requestId: idSchema,
  messageEventId: idSchema.optional(),
  target: switchTargetSchema.optional(),
  routingGeneration: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var workItemSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  turnId: idSchema,
  memberId: idSchema.optional(),
  kind: s.enum("assignment", "member-turn", "roundtable"),
  state: s.enum("queued", "blocked", "running", "terminal"),
  dependsOn: s.array(idSchema).max(100),
  attempt: revisionSchema,
  revision: revisionSchema
});
var attemptSchema = s.object({
  id: idSchema,
  workItemId: idSchema,
  state: s.enum("pending", "claimed", "started", "settled", "indeterminate"),
  owner: s.string().max(200).optional(),
  leaseExpiresAt: timestampSchema.optional(),
  generation: revisionSchema,
  clearEpoch: revisionSchema,
  revision: revisionSchema
});
var threadEventKindSchema = s.enum("message", "trace", "route", "handoff", "switch", "interaction", "lifecycle");
var threadEventSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  seq: seqSchema,
  kind: threadEventKindSchema,
  payload: s.json(),
  turnId: idSchema.optional(),
  workItemId: idSchema.optional(),
  memberId: idSchema.optional(),
  createdAt: timestampSchema
});
var workspaceSchema = s.object({
  id: idSchema,
  instanceId: idSchema.optional(),
  name: s.string().min(1).max(200),
  cwd: s.string().min(1).max(4096),
  kind: s.enum("registered", "dedicated", "worktree"),
  parentWorkspaceId: idSchema.optional(),
  status: s.enum("active", "archived", "removing", "removed"),
  revision: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema
});
var offeredPermissionOutcomeSchema = s.enum("allow_once", "allow_always", "reject_once", "reject_always");
var interactionSchema = s.object({
  id: idSchema,
  instanceId: idSchema,
  threadId: idSchema,
  turnId: idSchema.optional(),
  workItemId: idSchema.optional(),
  kind: s.enum("question", "permission", "approval"),
  status: s.enum("open", "answered", "cancelled", "expired"),
  prompt: s.string().max(20000),
  availableOutcomes: s.array(offeredPermissionOutcomeSchema).max(4).optional(),
  autoReviewReason: s.string().max(240).optional(),
  autoReviewUnavailable: s.literal(true).optional(),
  autoReviewUnavailableReason: s.enum("no_available_model", "quota_exhausted", "timeout", "configuration_unavailable").optional(),
  answer: s.json().optional(),
  teamMember: s.boolean().optional(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema.optional()
});
var runtimeStatusSchema = s.object({
  instanceId: idSchema,
  name: s.string().max(200).optional(),
  online: s.boolean(),
  capabilities: s.array(s.string().max(200)).max(200),
  driver: s.string().max(100).optional()
});
var pluginRpcManifestSchema = s.object({
  name: s.string().min(1).max(300),
  input: s.json(),
  output: s.json()
});
var pluginRefSchema = s.string().min(1).max(100).pattern(/^[a-z][a-z0-9-]*$/);
var pluginManifestSchema = s.object({
  id: s.string().min(1).max(100),
  name: s.string().min(1).max(200),
  version: s.string().min(1).max(100),
  enabled: s.boolean(),
  revision: revisionSchema,
  rpcs: s.array(pluginRpcManifestSchema).max(500),
  requires: s.array(pluginRefSchema).max(64).optional(),
  optionalRequires: s.array(pluginRefSchema).max(64).optional(),
  inheritedDisabled: s.boolean().optional()
});
// packages/relay-protocol/src/rpc/definitions.ts
function defineRpc(name, domain, input, output) {
  return { name, domain, input, output };
}
var threadScope = s.object({ instanceId: idSchema, threadId: idSchema });
var page = (item) => s.object({
  items: s.array(item).max(200),
  nextCursor: cursorSchema.optional()
});
var ok = () => s.object({ ok: s.literal(true) });
var modelSchema = s.object({
  modelId: idSchema,
  name: s.string().max(200).optional(),
  source: s.string().max(100).optional(),
  capabilities: s.array(s.string().max(100)).max(100).optional()
});
var agentSchema = s.object({
  name: idSchema,
  driver: s.string().min(1).max(100),
  workspaces: s.array(s.string().max(500)).max(200).optional(),
  configured: s.boolean().optional(),
  installed: s.enum("builtin", "yes", "unknown").optional(),
  modelCandidates: s.array(s.string().max(200)).max(200).optional()
});
var attachmentSchema = s.object({
  id: idSchema,
  filename: s.string().min(1).max(500),
  mimeType: s.string().min(1).max(200),
  size: s.number().int().min(0),
  kind: s.enum("image", "file", "audio", "video"),
  filePath: s.string().max(4096).optional()
});
var mentionSchema = s.object({
  range: s.array(s.number().int().min(0)).min(2).max(2),
  handle: s.string().min(1).max(300)
});
var base64Schema = s.string().max(350000).refine((value) => value.length % 4 === 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value), "invalid base64");
var pluginIdSchema = s.string().min(1).max(100).pattern(/^[a-z][a-z0-9-]*$/);
var threadsInput = {
  list: s.object({
    instanceId: idSchema.optional(),
    kind: threadKindSchema.optional(),
    usage: threadUsageSchema.optional(),
    cursor: cursorSchema.optional(),
    limit: limitSchema.optional()
  }),
  get: threadScope,
  create: s.object({
    instanceId: idSchema,
    kind: threadKindSchema,
    parentThreadId: idSchema.optional(),
    agent: idSchema.optional(),
    botId: idSchema.optional(),
    groupId: idSchema.optional(),
    workspace: idSchema.optional(),
    title: s.string().max(500).optional(),
    executionInstanceId: idSchema.optional(),
    target: switchTargetSchema.optional()
  }),
  update: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    title: s.string().max(500).optional(),
    settings: s.record(s.json()).optional(),
    expectedRevision: revisionSchema.optional()
  }), (value) => value.title !== undefined || value.settings !== undefined, "update requires title or settings"),
  archive: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    archived: s.boolean(),
    expectedRevision: revisionSchema.optional()
  }),
  delete: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    mode: s.enum("detach", "delete"),
    expectedRevision: revisionSchema.optional()
  }),
  fork: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    atMessageId: idSchema.optional(),
    atRunId: idSchema.optional(),
    targetAgent: idSchema.optional(),
    targetKind: s.literal("session").optional(),
    executionInstanceId: idSchema.optional(),
    handoffMode: s.enum("none", "summary", "full").optional(),
    title: s.string().min(1).max(500).pattern(/\S/).optional(),
    detachParent: s.boolean().optional()
  }), (value) => value.atMessageId === undefined || value.atRunId === undefined, "fork boundary is ambiguous"),
  "switch.set": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    target: switchTargetSchema,
    expectedRevision: revisionSchema.optional()
  }),
  "switch.cancel": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    revision: revisionSchema
  }),
  "timeline.get": s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    beforeSeq: seqSchema.optional(),
    afterSeq: seqSchema.optional(),
    limit: limitSchema.optional()
  }), (value) => value.beforeSeq === undefined || value.afterSeq === undefined, "timeline cursor is ambiguous")
};
var turnsInput = {
  send: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    text: s.string().max(1e5),
    attachments: s.array(attachmentSchema).max(20).optional(),
    mentions: s.array(mentionSchema).max(32).optional(),
    target: switchTargetSchema.optional(),
    requestId: idSchema
  }),
  cancel: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    runId: idSchema.optional(),
    requestId: idSchema.optional()
  }), (value) => value.runId !== undefined || value.requestId !== undefined, "cancel requires runId or requestId"),
  compact: s.object({
    instanceId: idSchema,
    threadId: idSchema
  }),
  "queue.list": threadScope,
  "queue.pause": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    paused: s.boolean()
  }),
  "queue.cancel": s.object({ instanceId: idSchema, threadId: idSchema, queueItemId: idSchema }),
  "queue.move": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemId: idSchema,
    targetIndex: s.number().int().min(0).max(1e6)
  }),
  "queue.merge": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemIds: s.array(s.string().min(1)).min(2).max(20)
  }),
  "queue.edit": s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemId: idSchema,
    text: s.string().min(1).max(1e5),
    requestId: idSchema.optional()
  }), (value) => value.text.trim().length > 0, "text cannot be blank"),
  "runs.list": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    cursor: cursorSchema.optional(),
    limit: limitSchema.optional()
  }),
  "runs.get": s.object({ instanceId: idSchema, threadId: idSchema, runId: idSchema }),
  "trace.get": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    runId: idSchema,
    memberTurnId: idSchema.optional(),
    attempt: revisionSchema.optional(),
    cursor: seqSchema.optional(),
    limit: limitSchema.optional()
  })
};
var teamPresetSlotInputSchema = s.object({
  label: s.string().max(500).optional(),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100).optional(),
  rolePrompt: s.string().min(1).max(8000).optional(),
  readOnly: s.boolean().optional(),
  agent: idSchema.optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  memberInstanceId: idSchema.optional()
});
var teamTemplatesMutateInput = s.union(s.object({
  instanceId: idSchema,
  kind: s.literal("role"),
  id: idSchema.optional(),
  name: s.string().min(1).max(100),
  description: s.string().max(500).optional(),
  prompt: s.string().min(1).max(8000),
  readOnly: s.boolean(),
  defaultAgent: idSchema.optional(),
  defaultModel: s.string().min(1).max(200).optional(),
  defaultEffort: s.string().min(1).max(100).optional()
}), s.object({
  instanceId: idSchema,
  kind: s.literal("preset"),
  id: idSchema.optional(),
  name: s.string().min(1).max(100),
  description: s.string().max(500).optional(),
  slots: s.array(teamPresetSlotInputSchema).min(1).max(20)
}));
var teamInputs = {
  membersList: s.object({ instanceId: idSchema, leadThreadId: idSchema }),
  membersCreate: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberInstanceId: idSchema.optional(),
    workspaceId: idSchema.optional(),
    label: s.string().max(500).optional(),
    agent: idSchema.optional(),
    model: s.string().min(1).max(200).optional(),
    effort: s.string().min(1).max(100).optional(),
    roleTemplateId: idSchema.optional(),
    roleName: s.string().min(1).max(100).optional(),
    rolePrompt: s.string().min(1).max(8000).optional(),
    readOnly: s.boolean().optional(),
    requestId: idSchema.optional()
  }),
  membersAttach: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadId: idSchema,
    memberInstanceId: idSchema.optional(),
    label: s.string().max(500).optional(),
    roleTemplateId: idSchema.optional(),
    roleName: s.string().min(1).max(100).optional(),
    rolePrompt: s.string().min(1).max(8000).optional(),
    readOnly: s.boolean().optional()
  }),
  membersDetach: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadId: idSchema,
    stopActiveTurn: s.boolean().optional()
  }),
  membersDispatch: s.refine(s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadIds: s.array(idSchema).min(1).max(20),
    text: s.string().min(1).max(1e5),
    requestId: idSchema
  }), (value) => value.text.trim().length > 0 && new Set(value.memberThreadIds).size === value.memberThreadIds.length, "dispatch requires non-blank text and unique member threads"),
  dispatchesList: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    limit: limitSchema.optional()
  }),
  templatesList: s.object({ instanceId: idSchema }),
  templatesMutate: teamTemplatesMutateInput,
  templatesRemove: s.object({
    instanceId: idSchema,
    kind: s.enum("role", "preset"),
    id: idSchema
  })
};
var runtimeInput = {
  "models.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema,
    refresh: s.boolean().optional()
  }),
  "capabilities.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema,
    botId: idSchema.optional(),
    refresh: s.boolean().optional()
  }),
  "health.get": s.object({ instanceId: idSchema })
};
var workspaceMutate = s.union(s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("create"), name: s.string().min(1).max(200), cwd: s.string().min(1).max(4096) }), s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("remove"), workspaceId: idSchema }), s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("rename"), workspaceId: idSchema, name: s.string().min(1).max(200) }));
var participantMutate = s.union(s.object({ instanceId: idSchema, threadId: idSchema, action: s.literal("add"), botId: idSchema, role: s.enum("lead", "member", "observer").optional() }), s.refine(s.object({
  instanceId: idSchema,
  threadId: idSchema,
  action: s.literal("update"),
  participantId: idSchema,
  role: s.enum("lead", "member", "observer").optional(),
  enabled: s.boolean().optional()
}), (value) => value.role !== undefined || value.enabled !== undefined, "participant update is empty"));
var CORE_RPCS = {
  "threads.list": defineRpc("threads.list", "threads", threadsInput.list, page(threadSchema)),
  "threads.get": defineRpc("threads.get", "threads", threadsInput.get, s.object({ thread: threadSchema })),
  "threads.create": defineRpc("threads.create", "threads", threadsInput.create, s.object({ thread: threadSchema })),
  "threads.update": defineRpc("threads.update", "threads", threadsInput.update, s.object({ thread: threadSchema })),
  "threads.archive": defineRpc("threads.archive", "threads", threadsInput.archive, s.object({ thread: threadSchema })),
  "threads.delete": defineRpc("threads.delete", "threads", threadsInput.delete, ok()),
  "threads.fork": defineRpc("threads.fork", "threads", threadsInput.fork, s.object({ thread: threadSchema })),
  "threads.switch.set": defineRpc("threads.switch.set", "threads", threadsInput["switch.set"], s.object({ thread: threadSchema })),
  "threads.switch.cancel": defineRpc("threads.switch.cancel", "threads", threadsInput["switch.cancel"], s.object({ thread: threadSchema })),
  "threads.timeline.get": defineRpc("threads.timeline.get", "threads", threadsInput["timeline.get"], s.object({
    events: s.array(threadEventSchema).max(200),
    nextSeq: seqSchema.optional(),
    hasMore: s.boolean(),
    clearEpoch: revisionSchema,
    revision: revisionSchema
  })),
  "turns.send": defineRpc("turns.send", "turns", turnsInput.send, s.object({ turn: turnSchema, event: threadEventSchema })),
  "turns.cancel": defineRpc("turns.cancel", "turns", turnsInput.cancel, s.object({ turn: turnSchema })),
  "turns.compact": defineRpc("turns.compact", "turns", turnsInput.compact, s.object({
    compacted: s.literal(true),
    usage: s.object({
      contextTokens: s.number().int().min(0),
      contextWindow: s.number().int().min(1),
      percent: s.number().min(0).max(100).optional()
    }).optional()
  })),
  "turns.compact.status": defineRpc("turns.compact.status", "turns", turnsInput.compact, s.object({
    available: s.boolean(),
    reason: s.enum("thread-unavailable", "remote-unavailable", "runtime-busy", "pending-switch", "ambiguous-target", "no-warm-session", "compact-unsupported").optional()
  })),
  "turns.queue.list": defineRpc("turns.queue.list", "turns", turnsInput["queue.list"], s.object({ items: s.array(workItemSchema).max(200), paused: s.boolean().optional() })),
  "turns.queue.pause": defineRpc("turns.queue.pause", "turns", turnsInput["queue.pause"], s.object({ paused: s.boolean(), items: s.array(workItemSchema).max(200) })),
  "turns.queue.cancel": defineRpc("turns.queue.cancel", "turns", turnsInput["queue.cancel"], ok()),
  "turns.queue.move": defineRpc("turns.queue.move", "turns", turnsInput["queue.move"], s.object({ items: s.array(workItemSchema).max(200) })),
  "turns.queue.merge": defineRpc("turns.queue.merge", "turns", turnsInput["queue.merge"], s.object({
    keptQueueItemId: idSchema,
    keptTurnId: idSchema,
    text: s.string().max(2100000),
    revision: revisionSchema,
    items: s.array(workItemSchema).max(200)
  })),
  "turns.queue.edit": defineRpc("turns.queue.edit", "turns", turnsInput["queue.edit"], s.object({
    ok: s.literal(true),
    turnId: idSchema,
    queueItemId: idSchema,
    text: s.string().min(1).max(1e5),
    revision: revisionSchema,
    event: threadEventSchema.optional()
  })),
  "turns.runs.list": defineRpc("turns.runs.list", "turns", turnsInput["runs.list"], page(turnSchema)),
  "turns.runs.get": defineRpc("turns.runs.get", "turns", turnsInput["runs.get"], s.object({
    turn: turnSchema,
    workItems: s.array(workItemSchema).max(200),
    attempts: s.array(attemptSchema).max(500)
  })),
  "turns.trace.get": defineRpc("turns.trace.get", "turns", turnsInput["trace.get"], s.object({
    events: s.array(threadEventSchema).max(200),
    nextSeq: seqSchema.optional(),
    hasMore: s.boolean(),
    recordingState: s.enum("recording", "complete", "interrupted", "unavailable"),
    completenessReason: s.string().max(200).optional()
  })),
  "interactions.list": defineRpc("interactions.list", "interactions", s.object({
    instanceId: idSchema.optional(),
    limit: limitSchema.optional()
  }), s.object({ interactions: s.array(interactionSchema).max(200) })),
  "interactions.respond": defineRpc("interactions.respond", "interactions", s.object({
    instanceId: idSchema,
    interactionId: idSchema,
    answer: s.union(s.string().max(4000), s.record(s.json())),
    requestId: idSchema.optional()
  }), s.object({ interaction: interactionSchema })),
  "runtime.models.get": defineRpc("runtime.models.get", "runtime", runtimeInput["models.get"], s.object({ models: s.array(modelSchema).max(500) })),
  "runtime.capabilities.get": defineRpc("runtime.capabilities.get", "runtime", runtimeInput["capabilities.get"], s.object({
    models: s.array(modelSchema).max(500),
    efforts: s.record(s.json()),
    commands: s.record(s.json())
  })),
  "runtime.health.get": defineRpc("runtime.health.get", "runtime", runtimeInput["health.get"], s.object({ status: runtimeStatusSchema })),
  "remote.instances.list": defineRpc("remote.instances.list", "remote", s.object({ includeOffline: s.boolean().optional() }), s.object({
    instances: s.array(runtimeStatusSchema).max(500)
  })),
  "remote.agents.list": defineRpc("remote.agents.list", "remote", s.object({ executionInstanceId: idSchema }), s.object({
    agents: s.array(agentSchema).max(500)
  })),
  "workspaces.list": defineRpc("workspaces.list", "workspaces", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional()
  }), s.object({ workspaces: s.array(workspaceSchema).max(500) })),
  "workspaces.mutate": defineRpc("workspaces.mutate", "workspaces", workspaceMutate, s.object({ workspace: workspaceSchema })),
  "participants.list": defineRpc("participants.list", "participants", threadScope, s.object({ members: s.array(memberSchema).max(500) })),
  "participants.mutate": defineRpc("participants.mutate", "participants", participantMutate, s.object({ member: memberSchema })),
  "participants.remove": defineRpc("participants.remove", "participants", s.object({
    instanceId: idSchema,
    threadId: idSchema,
    participantId: idSchema
  }), ok()),
  "policies.get": defineRpc("policies.get", "policies", threadScope, s.object({ policy: policySchema })),
  "policies.update": defineRpc("policies.update", "policies", s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    routing: s.enum("lead", "automatic", "manual").optional(),
    collaboration: s.enum("none", "roundtable", "dispatch").optional(),
    memory: s.enum("on", "off").optional(),
    isolation: s.enum("shared", "dedicated", "worktree").optional(),
    expectedRevision: revisionSchema.optional()
  }), (value) => value.routing !== undefined || value.collaboration !== undefined || value.memory !== undefined || value.isolation !== undefined, "policy update is empty"), s.object({
    policy: policySchema,
    revision: revisionSchema
  })),
  "files.read": defineRpc("files.read", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    path: s.string().min(1).max(4096)
  }), s.object({ path: s.string().max(4096), content: s.string().max(2000000), revision: revisionSchema.optional() })),
  "files.write": defineRpc("files.write", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    path: s.string().min(1).max(4096),
    content: s.string().max(1e6),
    expectedRevision: revisionSchema.optional()
  }), s.object({ path: s.string().max(4096), revision: revisionSchema })),
  "files.diff": defineRpc("files.diff", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    workspace: idSchema
  }), s.object({ diff: s.json() })),
  "terminal.open": defineRpc("terminal.open", "terminal", s.object({
    instanceId: idSchema,
    threadId: idSchema.optional(),
    cols: s.number().int().min(2).max(500).optional(),
    rows: s.number().int().min(1).max(300).optional(),
    exclusive: s.boolean().optional()
  }), s.object({ terminalId: idSchema, generation: idSchema, cols: s.number().int().min(2).max(500), rows: s.number().int().min(1).max(300) })),
  "terminal.input": defineRpc("terminal.input", "terminal", s.object({
    instanceId: idSchema,
    terminalId: idSchema,
    dataBase64: base64Schema
  }), ok()),
  "terminal.resize": defineRpc("terminal.resize", "terminal", s.object({
    instanceId: idSchema,
    terminalId: idSchema,
    cols: s.number().int().min(2).max(500),
    rows: s.number().int().min(1).max(300)
  }), ok()),
  "terminal.close": defineRpc("terminal.close", "terminal", s.object({ instanceId: idSchema, terminalId: idSchema }), ok()),
  "desktop.open": defineRpc("desktop.open", "desktop", s.object({ instanceId: idSchema }), s.object({
    streamId: idSchema,
    wsPath: s.string().min(1).max(500),
    expiresAt: s.number().int().min(0),
    security: s.enum("none", "password", "token")
  })),
  "desktop.close": defineRpc("desktop.close", "desktop", s.object({ instanceId: idSchema, streamId: idSchema }), ok()),
  "team.members.list": defineRpc("team.members.list", "team", teamInputs.membersList, s.object({
    members: s.array(teamMemberSchema).max(200),
    dispatches: s.array(teamDispatchSchema).max(200)
  })),
  "team.members.create": defineRpc("team.members.create", "team", teamInputs.membersCreate, s.object({
    member: teamMemberSchema,
    thread: threadSchema
  })),
  "team.members.attach": defineRpc("team.members.attach", "team", teamInputs.membersAttach, s.object({
    member: teamMemberSchema,
    alreadyMember: s.boolean()
  })),
  "team.members.detach": defineRpc("team.members.detach", "team", teamInputs.membersDetach, s.object({
    detached: s.boolean(),
    stoppedTurnId: idSchema.optional()
  })),
  "team.members.dispatch": defineRpc("team.members.dispatch", "team", teamInputs.membersDispatch, s.object({
    dispatches: s.array(teamDispatchSchema).max(200)
  })),
  "team.dispatches.list": defineRpc("team.dispatches.list", "team", teamInputs.dispatchesList, s.object({
    dispatches: s.array(teamDispatchSchema).max(200)
  })),
  "team.templates.list": defineRpc("team.templates.list", "team", teamInputs.templatesList, s.object({
    roles: s.array(teamRoleTemplateSchema).max(205),
    presets: s.array(teamPresetSchema).max(200)
  })),
  "team.templates.mutate": defineRpc("team.templates.mutate", "team", teamInputs.templatesMutate, s.object({
    role: teamRoleTemplateSchema.optional(),
    preset: teamPresetSchema.optional()
  })),
  "team.templates.remove": defineRpc("team.templates.remove", "team", teamInputs.templatesRemove, s.object({
    removed: s.boolean()
  })),
  "plugins.list": defineRpc("plugins.list", "plugins", s.object({}), s.object({ plugins: s.array(pluginManifestSchema).max(500) })),
  "plugins.set": defineRpc("plugins.set", "plugins", s.object({
    pluginId: pluginIdSchema,
    enabled: s.boolean(),
    config: s.json().optional(),
    cascade: s.boolean().optional()
  }), s.object({ plugin: pluginManifestSchema })),
  "settings.get": defineRpc("settings.get", "settings", s.object({
    scope: s.enum("user", "instance"),
    instanceId: idSchema.optional(),
    key: s.string().max(200).optional()
  }).refine((value) => value.scope !== "instance" || value.instanceId !== undefined, "instance scope requires instanceId"), s.object({ value: s.json() })),
  "settings.update": defineRpc("settings.update", "settings", s.object({
    scope: s.enum("user", "instance"),
    instanceId: idSchema.optional(),
    key: s.string().min(1).max(200),
    value: s.json(),
    expectedRevision: revisionSchema.optional()
  }).refine((value) => value.scope !== "instance" || value.instanceId !== undefined, "instance scope requires instanceId"), s.object({ revision: revisionSchema }))
};
var CORE_RPC_NAMES = Object.keys(CORE_RPCS);
// packages/relay-protocol/src/rpc/channels.ts
var verificationSchema = s.union(s.object({ state: s.literal("unverified") }), s.object({ state: s.literal("verified"), verifiedAt: s.number().int().min(0) }), s.object({
  state: s.literal("failed"),
  verifiedAt: s.number().int().min(0),
  errorCode: s.string().min(1).max(100)
}));
var connectionSchema = s.union(s.object({ state: s.literal("unknown") }), s.object({
  state: s.enum("connected", "reconnecting", "disconnected", "conflict"),
  errorCode: s.string().min(1).max(100).optional(),
  retryAt: s.number().int().min(0).optional()
}));
var channelStatusRowSchema = s.object({
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).nullable(),
  installed: s.enum("installed", "not_installed", "load_failed"),
  enabled: s.boolean(),
  configured: s.boolean().nullable(),
  verification: verificationSchema,
  connection: connectionSchema
});
var channelErrorSchema = s.object({ code: s.string().min(1).max(100), at: s.number().int().min(0) });
var channelStatusListRpc = defineRpc("plugin.channel_status.list", "channel-status", s.object({ instanceId: s.string().max(200).optional() }), s.object({
  generatedAt: s.number().int().min(0),
  channels: s.array(channelStatusRowSchema).max(1000),
  channelErrors: s.record(channelErrorSchema)
}));
var channelVerifyOutcomeSchema = s.enum("verified", "auth_rejected", "timeout", "network_unreachable", "cancelled", "unsupported", "disabled", "not_configured", "account_required");
var channelStatusVerifyRpc = defineRpc("plugin.channel_status.verify", "channel-status", s.object({
  instanceId: s.string().max(200).optional(),
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).optional(),
  operationId: s.string().min(1).max(200).optional()
}), s.object({
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).nullable(),
  outcome: channelVerifyOutcomeSchema,
  operationId: s.string().min(1).max(200).optional(),
  verifiedAt: s.number().int().min(0).optional(),
  errorCode: s.string().min(1).max(100).optional()
}));
var channelStatusCancelRpc = defineRpc("plugin.channel_status.cancel", "channel-status", s.object({
  instanceId: s.string().max(200).optional(),
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).optional(),
  operationId: s.string().min(1).max(200)
}), s.object({
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).nullable(),
  operationId: s.string().min(1).max(200),
  cancelled: s.boolean()
}));
var channelSaveCredentialsValueSchema = s.union(s.string().max(4096), s.literal(null));
var channelSaveCredentialsRecordSchema = s.record(channelSaveCredentialsValueSchema).refine((credentials) => {
  const entries = Object.entries(credentials);
  return entries.length <= 32 && entries.every(([key]) => key.length >= 1 && key.length <= 100);
}, "credentials must have at most 32 entries with 1..100 character keys");
var channelSaveCredentialsErrorCodeSchema = s.enum("unsupported-channel", "invalid-account", "invalid-credentials", "invalid-config", "write-failed");
var channelStatusSaveCredentialsRpc = defineRpc("plugin.channel_status.save_credentials", "channel-status", s.object({
  instanceId: s.string().max(200).optional(),
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).optional(),
  credentials: channelSaveCredentialsRecordSchema
}), s.union(s.object({
  ok: s.literal(true),
  changed: s.boolean(),
  channelCreated: s.boolean(),
  accountCreated: s.boolean()
}), s.object({
  ok: s.literal(false),
  errorCode: channelSaveCredentialsErrorCodeSchema
})));
var channelSetEnabledErrorCodeSchema = s.enum("unsupported-channel", "channel-not-found", "invalid-account", "account-not-found", "not-configured", "invalid-config", "last-enabled-channel", "last-enabled-account", "write-failed");
var autoReviewProbeRpc = defineRpc("plugin.auto_review.probe", "auto-review", s.object({
  instanceId: s.string().max(200).optional(),
  transport: s.enum("openai-chat", "anthropic").optional(),
  baseUrl: s.string().max(2000).optional(),
  model: s.string().max(500).optional(),
  apiKey: s.string().max(2000).optional(),
  timeoutMs: s.number().int().min(1000).max(30000).optional(),
  allowLoopbackHttp: s.literal(true).optional()
}), s.object({
  outcome: s.enum("ok", "auth_failed", "network_error", "model_unavailable")
}));
var channelStatusSetEnabledRpc = defineRpc("plugin.channel_status.set_enabled", "channel-status", s.object({
  instanceId: s.string().max(200).optional(),
  type: s.string().min(1).max(100),
  enabled: s.boolean(),
  accountId: s.string().min(1).max(200).optional()
}), s.union(s.object({ ok: s.literal(true), changed: s.boolean() }), s.object({
  ok: s.literal(false),
  errorCode: channelSetEnabledErrorCodeSchema
})));
// packages/relay-protocol/src/rpc/prompt-prediction.ts
var predictionFingerprintSchema = {
  instanceId: s.string().min(1).max(200).optional(),
  threadId: s.string().min(1).max(128),
  revision: s.number().int().min(1),
  clearEpoch: s.number().int().min(0),
  agent: s.string().min(1).max(200)
};
var promptPredictionGetRpc = defineRpc("plugin.prompt_prediction.get", "prompt-prediction", s.object({
  ...predictionFingerprintSchema,
  workspaceId: s.string().min(1).max(200).optional(),
  turnGen: s.number().int().min(0).optional(),
  cacheOnly: s.boolean().optional()
}), s.object({
  prediction: s.string().max(200).nullable(),
  revision: s.number().int().min(1),
  retryable: s.boolean().optional()
}));
var promptPredictionCancelRpc = defineRpc("plugin.prompt_prediction.cancel", "prompt-prediction", s.object({
  instanceId: s.string().min(1).max(200).optional(),
  threadId: s.string().min(1).max(128),
  revision: s.number().int().min(1),
  clearEpoch: s.number().int().min(0)
}), s.object({ ok: s.literal(true) }));
var promptPredictionDismissRpc = defineRpc("plugin.prompt_prediction.dismiss", "prompt-prediction", s.object({
  instanceId: s.string().min(1).max(200).optional(),
  threadId: s.string().min(1).max(128),
  revision: s.number().int().min(1),
  clearEpoch: s.number().int().min(0)
}), s.object({ ok: s.literal(true) }));
var promptPredictionProbeRpc = defineRpc("plugin.prompt_prediction.probe", "prompt-prediction", s.object({
  instanceId: s.string().min(1).max(200).optional(),
  transport: s.enum("openai-chat", "anthropic").optional(),
  baseUrl: s.string().max(2000).optional(),
  model: s.string().max(500).optional(),
  apiKey: s.string().max(2000).optional(),
  timeoutMs: s.number().int().min(1000).max(12000).optional(),
  allowLoopbackHttp: s.literal(true).optional()
}), s.object({
  outcome: s.enum("ok", "auth_failed", "network_error", "model_unavailable")
}));
// packages/relay-protocol/src/rpc/registry.ts
class RpcError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "RpcError";
  }
}
var pluginName = /^plugin\.[a-z][a-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)+$/;
var coreNames = new Set(CORE_RPC_NAMES);
var assertName = (name) => {
  if (!coreNames.has(name) && !pluginName.test(name)) {
    throw new RpcError("invalid-rpc-name", `unsupported RPC name: ${name}`);
  }
};

class RpcRegistry {
  entries = new Map;
  register(def, handler) {
    assertName(def.name);
    if (this.entries.has(def.name))
      throw new RpcError("duplicate-rpc", `RPC already registered: ${def.name}`);
    const entry = { def, handler };
    this.entries.set(def.name, entry);
    let disposed = false;
    return () => {
      if (disposed)
        return;
      disposed = true;
      if (this.entries.get(def.name) === entry)
        this.entries.delete(def.name);
    };
  }
  async dispatch(name, payload) {
    const entry = this.entries.get(name);
    if (!entry)
      throw new RpcError("unknown-rpc", `RPC not registered: ${name}`);
    const input = entry.def.input.parse(payload);
    return entry.def.output.parse(await entry.handler(input));
  }
  has(name) {
    return this.entries.has(name);
  }
  listManifest() {
    return [...this.entries.values()].map(({ def }) => ({ name: def.name, domain: def.domain, input: def.input.toJsonSchema(), output: def.output.toJsonSchema() })).sort((a, b) => a.name.localeCompare(b.name));
  }
}
function createRpcClient(transport) {
  return new Proxy({}, {
    get(_target, property) {
      if (typeof property !== "string" || property === "then")
        return;
      return (input) => transport(property, input);
    }
  });
}
var realtimeEventSchema = s.union(s.object({
  type: s.literal("thread.event"),
  instanceId: idSchema,
  threadId: idSchema,
  seq: seqSchema,
  event: threadEventSchema
}), s.object({
  type: s.literal("interaction.updated"),
  interaction: interactionSchema
}), s.object({
  type: s.literal("runtime.status"),
  status: runtimeStatusSchema
}), s.object({
  type: s.literal("terminal.output"),
  instanceId: idSchema,
  terminalId: idSchema,
  generation: idSchema,
  epoch: revisionSchema,
  sequence: seqSchema,
  dataBase64: s.string().max(350000)
}), s.object({
  type: s.literal("plugin.changed"),
  pluginId: s.string().min(1).max(100),
  enabled: s.boolean(),
  revision: revisionSchema
}));
var parseRealtimeEvent = (value) => realtimeEventSchema.parse(value);
var coreRpcDefinitions = Object.values(CORE_RPCS);
export {
  CONTROL_PAYLOAD_VALIDATORS,
  CORE_RPCS,
  CORE_RPC_NAMES,
  DESKTOP_BUFFERED_HARD_CLOSE_BYTES,
  DESKTOP_BUFFERED_SOFT_PAUSE_BYTES,
  DESKTOP_ERROR_CODES,
  DESKTOP_INNER_RFB_SCHEME,
  DESKTOP_MAX_STREAMS_PER_ACCOUNT,
  DESKTOP_MAX_STREAMS_PER_INSTANCE,
  DESKTOP_TCP_CHUNK_BYTES,
  DESKTOP_TICKET_TTL_MS,
  DESKTOP_WS_MAX_PAYLOAD_BYTES,
  MAX_DESKTOP_CREDENTIAL_FIELD_BYTES,
  MAX_DESKTOP_STREAM_ID_LENGTH,
  MAX_DESKTOP_TICKET_LENGTH,
  MAX_REMOTE_AGENT_LENGTH,
  MAX_REMOTE_EVENT_TEXT_CHARS,
  MAX_REMOTE_HANDOFF_CHARS,
  MAX_REMOTE_ID_LENGTH,
  MAX_REMOTE_MODEL_LENGTH,
  MAX_REMOTE_PARAMS_BYTES,
  MAX_REMOTE_PROMPT_CHARS,
  MAX_REMOTE_SEQ,
  MAX_REMOTE_SESSION_ID_LENGTH,
  MAX_TERMINAL_ATTACHMENT_ID_LENGTH,
  MAX_TERMINAL_ATTACHMENT_QUEUE_BYTES,
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ERROR_MESSAGE_LENGTH,
  MAX_TERMINAL_GENERATION_LENGTH,
  MAX_TERMINAL_ID_LENGTH,
  MAX_TERMINAL_INPUT_BYTES,
  MAX_TERMINAL_REBASE_TOTAL_BYTES,
  MAX_TERMINAL_ROWS,
  MAX_TERMINAL_SESSION_ALIAS_LENGTH,
  MAX_TERMINAL_VIEWER_ID_LENGTH,
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  MSG,
  RELAY_PROTOCOL_VERSION,
  REMOTE_SESSION_LEASE_TTL_MS,
  REMOTE_SESSION_MAX_LEASES,
  ROUTER_AUTH_ENV_PATTERN,
  ROUTER_COMMAND_MAX_LENGTH,
  RPC_SCHEMA_REQUEST_TYPE,
  RpcError,
  RpcRegistry,
  SchemaError,
  TEAM_LINK_IDLE_TTL_MS,
  TEAM_LINK_MAX_LINKS,
  TEAM_REMOTE_CAPABILITY,
  TEAM_REMOTE_METHODS,
  TEAM_TUNNEL,
  TEAM_TUNNEL_MAX_PAYLOAD_BYTES,
  TERMINAL_ERROR_CODES,
  TERMINAL_EVENT_PAYLOAD_VALIDATORS,
  TERMINAL_REBASE_CHUNK_BYTES,
  WEB_SHELL_ASSET_REQUEST_TYPE,
  attemptSchema,
  autoReviewProbeRpc,
  channelStatusCancelRpc,
  channelStatusListRpc,
  channelStatusSaveCredentialsRpc,
  channelStatusSetEnabledRpc,
  channelStatusVerifyRpc,
  coreRpcDefinitions,
  createRpcClient,
  cursorSchema,
  decodeEnvelope,
  defineRpc,
  encodeEnvelope,
  errorPayload,
  hasOnlyKeys,
  hasWorkspaceNameChars,
  idSchema,
  interactionSchema,
  isAllowedTeamRemoteMethod,
  isBoundedStr,
  isDesktopSecurityKind,
  isErrorPayload,
  isIntInRange,
  isNonNegInt,
  isObj,
  isRemoteSessionRequestType,
  isStr,
  isTeamTunnelPayloadWithinLimit,
  limitSchema,
  maxBase64EncodedLength,
  memberSchema,
  offeredPermissionOutcomeSchema,
  optNum,
  optStr,
  parseCanonicalBase64,
  parseControlPayload,
  parseDesktopCredential,
  parseDesktopEventPayload,
  parseRealtimeEvent,
  parseRemoteAgentsListResult,
  parseRemoteExecCallPayload,
  parseRemoteSessionEventPayload,
  parseRemoteSessionPayload,
  parseTerminalEventPayload,
  pluginManifestSchema,
  pluginRpcManifestSchema,
  policySchema,
  profileSchema,
  promptPredictionCancelRpc,
  promptPredictionDismissRpc,
  promptPredictionGetRpc,
  promptPredictionProbeRpc,
  realtimeEventSchema,
  revisionSchema,
  runtimeStatusSchema,
  s,
  seqSchema,
  stableHash8,
  switchTargetSchema,
  teamDispatchSchema,
  teamDispatchSourceSchema,
  teamDispatchStatusSchema,
  teamMemberKindSchema,
  teamMemberSchema,
  teamPresetSchema,
  teamPresetSlotSchema,
  teamRoleTemplateSchema,
  teamTunnelPayloadBytes,
  threadEventKindSchema,
  threadEventSchema,
  threadKindSchema,
  threadSchema,
  threadUsageSchema,
  timestampSchema,
  turnSchema,
  validateTeamCallPayload,
  validateTeamEventPayload,
  validateTeamLinkClosedPayload,
  validateTeamOpenPayload,
  workItemSchema,
  workspaceNameFallback,
  workspaceSchema
};
