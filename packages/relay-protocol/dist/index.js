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
  if (!isEnvelopeShape(raw)) {
    return { ok: false, error: "invalid-envelope" };
  }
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
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value;
  if (typeof candidate.protocolVersion !== "number" || !Number.isInteger(candidate.protocolVersion))
    return false;
  if (candidate.kind !== "req" && candidate.kind !== "res" && candidate.kind !== "event")
    return false;
  if (typeof candidate.type !== "string" || candidate.type.trim().length === 0)
    return false;
  if (candidate.id !== undefined && typeof candidate.id !== "string")
    return false;
  if (candidate.requestDeadlineAt !== undefined && (typeof candidate.requestDeadlineAt !== "number" || !Number.isFinite(candidate.requestDeadlineAt) || candidate.requestDeadlineAt <= 0))
    return false;
  if (candidate.requestBudgetMs !== undefined && (typeof candidate.requestBudgetMs !== "number" || !Number.isFinite(candidate.requestBudgetMs) || candidate.requestBudgetMs <= 0))
    return false;
  if ((candidate.kind === "req" || candidate.kind === "res") && (typeof candidate.id !== "string" || candidate.id.length === 0))
    return false;
  return true;
}
// packages/relay-protocol/src/limits.ts
var STATE_SYNC_TEXT_CAP = 256 * 1024;
var STATE_SYNC_PARTS_CAP = 1000;
var MAX_TOOL_STEPS = 200;
var MAX_GROUP_TARGET_MEMBERS = 64;
var MAX_ROUNDTABLE_ROUNDS = 3;
var MAX_ROUNDTABLE_MEMBER_TURNS = 24;
var MAX_BOT_ID_LENGTH = 128;
var REASONING_CAP = 16000;
var RECOVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
var MAX_TERMINAL_REQUEST_ID_LENGTH = 128;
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
var TERMINAL_HUB_REQUEST_TIMEOUT_MS = 45000;
var TERMINAL_RPC_TIMEOUT_MS = 60000;
var TERMINAL_KILL_CONFIRM_TIMEOUT_MS = 5000;
var MAX_CAPABILITIES = 32;
var MAX_CAPABILITY_LENGTH = 128;
var MAX_DESKTOP_REQUEST_ID_LENGTH = 128;
var MAX_DESKTOP_STREAM_ID_LENGTH = 128;
var MAX_DESKTOP_TICKET_LENGTH = 128;
var MAX_DESKTOP_WS_PATH_LENGTH = 512;
var MAX_DESKTOP_ERROR_MESSAGE_LENGTH = 512;
var MAX_DESKTOP_CREDENTIAL_FIELD_BYTES = 63;
var DESKTOP_TICKET_TTL_MS = 60000;
var DESKTOP_HUB_REQUEST_TIMEOUT_MS = 1e4;
var DESKTOP_RPC_TIMEOUT_MS = 15000;
var DESKTOP_MAX_STREAMS_PER_INSTANCE = 1;
var DESKTOP_MAX_STREAMS_PER_ACCOUNT = 8;
var DESKTOP_WS_MAX_PAYLOAD_BYTES = 1 * 1024 * 1024;
var DESKTOP_TCP_CHUNK_BYTES = 64 * 1024;
var DESKTOP_BUFFERED_SOFT_PAUSE_BYTES = 2 * 1024 * 1024;
var DESKTOP_BUFFERED_HARD_CLOSE_BYTES = 4 * 1024 * 1024;
var ROUTER_COMMAND_MAX_LENGTH = 4096;
var ROUTER_AUTH_ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
function maxBase64EncodedLength(maxDecodedBytes) {
  return 4 * Math.ceil(Math.max(0, maxDecodedBytes) / 3);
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
// packages/relay-protocol/src/messages.ts
var MSG = {
  instanceRegister: "instance.register",
  instanceAuth: "instance.auth",
  instanceEvent: "instance.event",
  instanceStateSync: "instance.state.sync",
  instanceRecoveryAck: "instance.recovery.ack",
  instanceNotice: "instance.notice",
  sessionsList: "control.sessions.list",
  sessionsCreate: "control.sessions.create",
  sessionsNativeList: "control.sessions.native.list",
  sessionsHistory: "control.sessions.history",
  sessionsRemove: "control.sessions.remove",
  sessionsArchive: "control.sessions.archive",
  sessionsUnarchive: "control.sessions.unarchive",
  sessionsRename: "control.sessions.rename",
  sessionsFork: "control.sessions.fork",
  sessionsClear: "control.sessions.clear",
  agentsList: "control.agents.list",
  workspacesList: "control.workspaces.list",
  workspacesCreate: "control.workspaces.create",
  agentsCatalog: "control.agents.catalog",
  agentsCreate: "control.agents.create",
  agentsRemove: "control.agents.remove",
  workspacesRemove: "control.workspaces.remove",
  prompt: "control.prompt",
  promptCancel: "control.prompt.cancel",
  queueCancel: "control.queue.cancel",
  commandExecute: "control.command.execute",
  scheduledList: "control.scheduled.list",
  scheduledCreate: "control.scheduled.create",
  scheduledCancel: "control.scheduled.cancel",
  orchestrationList: "control.orchestration.list",
  orchestrationGet: "control.orchestration.get",
  orchestrationCancel: "control.orchestration.cancel",
  fsList: "control.fs.list",
  fsBrowse: "control.fs.browse",
  fsRead: "control.fs.read",
  fsDiff: "control.fs.diff",
  fsSearch: "control.fs.search",
  fsCreate: "control.fs.create",
  fsRename: "control.fs.rename",
  fsDelete: "control.fs.delete",
  fsCopy: "control.fs.copy",
  fsDownload: "control.fs.download",
  fsWrite: "control.fs.write",
  gitStatus: "control.git.status",
  gitStage: "control.git.stage",
  gitUnstage: "control.git.unstage",
  gitUntrack: "control.git.untrack",
  gitDiscard: "control.git.discard",
  gitCommit: "control.git.commit",
  gitFetch: "control.git.fetch",
  gitPull: "control.git.pull",
  gitPush: "control.git.push",
  gitCheckout: "control.git.checkout",
  gitWorktreeCreate: "control.git.worktree.create",
  upload: "control.upload",
  sessionModelGet: "control.session.model.get",
  sessionSwitchSet: "control.session.switch.set",
  sessionSwitchCancel: "control.session.switch.cancel",
  agentsCapabilitiesGet: "control.agents.capabilities.get",
  conversationRouterGet: "control.conversations.router.get",
  conversationRouterSet: "control.conversations.router.set",
  conversationRouterUpdate: "control.conversations.router.update",
  jevGet: "control.jev.get",
  jevUpdate: "control.jev.update",
  jevTest: "control.jev.test",
  sessionModelSet: "control.session.model.set",
  sessionEffortGet: "control.session.effort.get",
  sessionEffortSet: "control.session.effort.set",
  terminalCreate: "control.terminal.create",
  terminalAttach: "control.terminal.attach",
  terminalInput: "instance.terminal.input",
  terminalResize: "instance.terminal.resize",
  terminalClose: "instance.terminal.close",
  terminalOpen: "instance.terminal.open",
  terminalTakeControl: "instance.terminal.take-control",
  terminalResync: "instance.terminal.resync",
  terminalTerminate: "instance.terminal.terminate",
  terminalStreamStart: "instance.terminal.stream-start",
  terminalHeartbeat: "instance.terminal.heartbeat",
  terminalDetach: "instance.terminal.detach",
  terminalViewerEvent: "instance.terminal.viewer-event",
  terminalResourceExit: "instance.terminal.resource-exit",
  terminalSettingsGet: "control.terminal.settings.get",
  terminalSettingsUpdate: "control.terminal.settings.update",
  filesSettingsGet: "control.files.settings.get",
  filesSettingsUpdate: "control.files.settings.update",
  desktopPrepare: "instance.desktop.prepare",
  desktopCancel: "instance.desktop.cancel",
  instanceAgentEndpointsSync: "instance.agent-endpoints.sync",
  agentMessageRoute: "instance.agent-message.route",
  agentMessageDeliver: "instance.agent-message.deliver",
  agentMessageCompletion: "instance.agent-message.completion",
  agentDirectorySnapshot: "instance.agent-directory.snapshot",
  agentDirectoryQuery: "instance.agent-directory.query",
  botsList: "control.bots.list",
  botsGet: "control.bots.get",
  botsCreate: "control.bots.create",
  botsUpdate: "control.bots.update",
  botsDelete: "control.bots.delete",
  botsRemovePreview: "control.bots.remove.preview",
  botsRemove: "control.bots.remove",
  lifecycleOperationsGet: "control.lifecycle.operations.get",
  conversationsList: "control.conversations.list",
  conversationsGet: "control.conversations.get",
  topicsList: "control.topics.list",
  topicsCreate: "control.topics.create",
  topicsUpdate: "control.topics.update",
  topicsArchive: "control.topics.archive",
  topicsRestore: "control.topics.restore",
  topicsTeardown: "control.topics.teardown",
  topicsClear: "control.topics.clear",
  topicsPreview: "control.topics.preview",
  topicsSwitchSet: "control.topics.switch.set",
  topicsSwitchCancel: "control.topics.switch.cancel",
  groupsCreate: "control.groups.create",
  groupsUpdate: "control.groups.update",
  groupsDelete: "control.groups.delete",
  groupsGet: "control.groups.get",
  groupsList: "control.groups.list",
  groupTopicsCreate: "control.group.topics.create",
  groupTopicsSetIsolation: "control.group.topics.set-isolation",
  groupTopicsArchive: "control.group.topics.archive",
  groupTopicsTeardown: "control.group.topics.teardown",
  groupTopicsFork: "control.group.topics.fork",
  directTopicsFork: "control.direct.topics.fork",
  conversationCompletionsGet: "control.conversation.completions.get",
  conversationPrompt: "control.conversation.prompt",
  conversationPromptWithPolicy: "control.conversation.prompt-with-policy",
  conversationWorktree: "control.conversation.worktree",
  conversationBindingsList: "control.conversation.bindings.list",
  conversationBindingsSet: "control.conversation.bindings.set",
  conversationBindingsDelete: "control.conversation.bindings.delete",
  conversationHistory: "control.conversation.history",
  conversationTimeline: "control.conversation.timeline",
  runsGet: "control.runs.get",
  runsDetailsBatch: "control.runs.details.batch",
  runsTraceGet: "control.runs.trace.get",
  runsList: "control.runs.list",
  runsCancel: "control.runs.cancel",
  runsCancelMember: "control.runs.cancelMember",
  runsPause: "control.runs.pause",
  runsResume: "control.runs.resume",
  runsAbandon: "control.runs.abandon",
  interactionRequest: "control.interaction.request",
  interactionRespond: "control.interaction.respond",
  interactionWithdraw: "control.interaction.withdraw",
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
function normalizeCapabilities(raw) {
  if (!Array.isArray(raw))
    return [];
  const out = [];
  const seen = new Set;
  for (const item of raw) {
    if (typeof item !== "string" || item.length === 0 || item.length > MAX_CAPABILITY_LENGTH)
      continue;
    if (seen.has(item))
      continue;
    seen.add(item);
    out.push(item);
    if (out.length >= MAX_CAPABILITIES)
      break;
  }
  return out;
}
var RELAY_CAPABILITIES = {
  terminalRmuxRecoveryV1: "terminal.rmux.recovery.v1",
  terminalMultiViewV1: "terminal.multi-view.v1",
  desktopRfbV1: "desktop.rfb.v1",
  desktopArdAuthV1: "desktop.ard-auth.v1",
  interactionElicitationFormV1: "interaction.elicitation.form.v1",
  botsDedicatedWorkspaceV1: "bots.dedicated-workspace.v1",
  botsDedicatedWorkspaceUpdateV1: "bots.dedicated-workspace-update.v1",
  botsDedicatedWorkspaceCleanupV1: "bots.dedicated-workspace-cleanup.v1",
  runsCancelMemberV1: "runs.cancel-member.v1",
  runsPauseV1: "runs.pause.v1",
  groupTopicIsolationV1: "group.topics.isolation.v1",
  groupTopicForkV1: "group.topics.fork.v1",
  groupTopicForkMessageV1: "group.topics.fork.message.v1",
  directTopicForkV1: "direct.topics.fork.v1",
  directTopicForkMessageV1: "direct.topics.fork.message.v1",
  sessionForkHandoffV1: "session.fork.handoff.v1",
  sessionForkMessageV1: "session.fork.message.v1",
  sessionForkAgentV1: "session.fork.agent.v1",
  roundtableV1: "conversations.roundtable.v1",
  conversationTimelineV1: "conversations.timeline.v1",
  groupWorkspaceModeV1: "groups.workspace-mode.v1",
  handoffMemorySummaryV1: "groups.handoff-memory-summary.v1",
  groupPublicMemorySwitchV1: "groups.public-memory-switch.v1",
  groupDefaultRoutingV1: "groups.default-routing.v1"
};
var RELAY_INTERACTION_RESPONSE_RESERVE_MS = 5000;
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
// packages/relay-protocol/src/agent-mentions.ts
var MAX_AGENT_MENTIONS = 16;
function validAgentMentions(text, value) {
  if (!Array.isArray(value) || value.length > MAX_AGENT_MENTIONS)
    return false;
  let end = -1;
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((key) => key !== "range" && key !== "handle"))
      return false;
    const { range, handle } = raw;
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger) || range[0] < 0 || range[0] >= range[1] || range[1] > text.length || range[0] < end || typeof handle !== "string" || !handle || handle.length > 2048 || handle.includes("\x00"))
      return false;
    end = range[1];
  }
  return true;
}
// packages/relay-protocol/src/bot-avatar.ts
var BOT_AVATAR_SHAPES = ["cercle", "galet", "squircle", "capsule", "triangle", "hexagone", "nuage", "goutte"];
var BOT_AVATAR_COLORS = ["encre", "brun", "rouge", "orange", "ambre", "vert", "turquoise", "bleu", "violet", "rose", "gris", "creme"];
var BOT_AVATAR_EXPRESSIONS = ["neutre", "attentif", "surpris", "excite", "heureux", "hilare", "colere", "triste", "effraye", "mefiant", "confus", "curieux", "fier", "timide", "blase", "somnolent"];
function isBotAvatarConfig(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return false;
  const avatar = value;
  if (avatar.version !== 1)
    return false;
  if (avatar.kind === "text") {
    return Object.keys(avatar).length === 3 && typeof avatar.value === "string" && avatar.value.trim().length > 0;
  }
  return avatar.kind === "character" && Object.keys(avatar).length === 6 && BOT_AVATAR_SHAPES.some((id) => id === avatar.shape) && BOT_AVATAR_COLORS.some((id) => id === avatar.color) && BOT_AVATAR_EXPRESSIONS.some((id) => id === avatar.expression) && (avatar.motion === "auto" || avatar.motion === "off");
}
function isBotAvatarWriteConfig(value) {
  return isBotAvatarConfig(value) && (value.kind === "character" || value.value.length <= 512);
}
function copyBotAvatar(avatar) {
  if (!avatar)
    return;
  return avatar.kind === "text" ? { version: 1, kind: "text", value: avatar.value } : { version: 1, kind: "character", shape: avatar.shape, color: avatar.color, expression: avatar.expression, motion: avatar.motion };
}
function parseStoredBotAvatar(value) {
  if (value === undefined || value === null)
    return;
  if (typeof value === "string") {
    if (!value.trim())
      return;
    return { version: 1, kind: "text", value };
  }
  return isBotAvatarConfig(value) ? copyBotAvatar(value) : null;
}
function sameBotAvatar(a, b) {
  if (a === b)
    return true;
  if (!a || !b || a.kind !== b.kind)
    return false;
  if (a.kind === "text")
    return b.kind === "text" && a.value === b.value;
  return b.kind === "character" && a.shape === b.shape && a.color === b.color && a.expression === b.expression && a.motion === b.motion;
}

// packages/relay-protocol/src/validate-primitives.ts
var isObj = (v) => typeof v === "object" && v !== null;
var hasOnlyKeys = (value, allowed) => Object.keys(value).every((key) => Object.hasOwn(allowed, key));
var isStr = (v) => typeof v === "string";
var optStr = (v) => v === undefined || typeof v === "string";
var optNum = (v) => v === undefined || typeof v === "number";
var optBool = (v) => v === undefined || typeof v === "boolean";
var isBoundedStr = (v, maxLen) => typeof v === "string" && v.length > 0 && v.length <= maxLen;
var isIntInRange = (v, min, max) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
var isNonNegInt = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0;
var optNonNegInt = (v) => v === undefined || isNonNegInt(v);
var optStrArr = (v) => v === undefined || Array.isArray(v) && v.every((entry) => typeof entry === "string");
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

// packages/relay-protocol/src/web-dtos.ts
var WEB_EVENT_TYPE = "web.event";
function webEventEnvelope(event) {
  return { protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: WEB_EVENT_TYPE, payload: event };
}
var WEB_EVENT_KINDS = new Set([
  "instance-status",
  "control-event",
  "state-snapshot",
  "interaction-snapshot",
  "notice",
  "turn-completion",
  "agent-directory",
  "terminal-opened",
  "terminal-request-failed",
  "terminal-recovery-failed",
  "terminal-rebase-start",
  "terminal-rebase-chunk",
  "terminal-rebase-end",
  "terminal-bytes",
  "terminal-role-changed",
  "terminal-exit",
  "desktop-opened",
  "desktop-request-failed"
]);
var CONTROL_EVENT_TYPE_MAP = {
  "turn-output": true,
  "turn-started": true,
  "tool-event": true,
  "turn-thought": true,
  plan: true,
  "turn-usage": true,
  "agent-commands": true,
  "turn-finished": true,
  "queue-updated": true,
  "sessions-changed": true,
  "workspaces-changed": true,
  "conversation-router-changed": true,
  "scheduled-changed": true,
  "session-history": true,
  "session-agent-switch": true,
  "orchestration-changed": true,
  "terminal-output": true,
  "terminal-exit": true,
  "agent-message": true,
  "agent-message-completion": true,
  "bots-changed": true,
  "conversations-changed": true,
  "conversation-topic-changed": true,
  "conversation-message": true,
  "conversation-run-changed": true,
  "member-turn-started": true,
  "member-turn-finished": true,
  "interaction-opened": true,
  "interaction-closed": true
};
var CONTROL_EVENT_TYPES = new Set(Object.keys(CONTROL_EVENT_TYPE_MAP));
var TOOL_STEP_KIND_MAP = {
  read: true,
  search: true,
  execute: true,
  edit: true,
  delete: true,
  move: true,
  fetch: true,
  think: true,
  other: true
};
var TOOL_STEP_KINDS = new Set(Object.keys(TOOL_STEP_KIND_MAP));
var TOOL_STEP_STATUS_MAP = {
  running: true,
  success: true,
  error: true
};
var TOOL_STEP_STATUSES = new Set(Object.keys(TOOL_STEP_STATUS_MAP));
var finiteNonNegative = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
function validUsageCost(value) {
  if (value === undefined)
    return true;
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return (c.amount === undefined || finiteNonNegative(c.amount)) && (c.currency === undefined || typeof c.currency === "string" && c.currency.length <= 32);
}
function validUsageBreakdown(value) {
  if (value === undefined)
    return true;
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens", "thoughtTokens", "totalTokens"].every((key) => c[key] === undefined || finiteNonNegative(c[key]));
}
function validAgentCommand(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.name === "string" && c.name.length > 0 && c.name.length <= 128 && (c.description === undefined || typeof c.description === "string" && c.description.length <= 4096) && (c.hasInput === undefined || typeof c.hasInput === "boolean") && (c.kind === undefined || c.kind === "command" || c.kind === "skill");
}
function validScheduledOrigin(s) {
  return s === undefined || typeof s === "object" && s !== null && isStr(s.taskId) && isStr(s.executeAt);
}
function validToolDetail(d) {
  switch (d.type) {
    case "diff":
      return isStr(d.path) && isStr(d.oldText) && isStr(d.newText) && optStr(d.instruction);
    case "read":
      return isStr(d.path) && optStr(d.lines) && optStr(d.preview);
    case "command":
      return isStr(d.command) && optStr(d.output) && optNum(d.exitCode) && optBool(d.truncated);
    case "search":
      return isStr(d.query) && optStr(d.output) && optNonNegInt(d.count) && optBool(d.truncated);
    case "text":
      return isStr(d.text) && optStr(d.output);
    case "fields":
      return Array.isArray(d.fields) && d.fields.every((f) => f !== null && typeof f === "object" && isStr(f.label) && isStr(f.value)) && optStr(d.output);
    default:
      return false;
  }
}
function validToolStep(s) {
  if (typeof s !== "object" || s === null)
    return false;
  const c = s;
  if (typeof c.toolCallId !== "string" || typeof c.toolName !== "string" || typeof c.title !== "string")
    return false;
  if (typeof c.kind !== "string" || !TOOL_STEP_KINDS.has(c.kind))
    return false;
  if (typeof c.status !== "string" || !TOOL_STEP_STATUSES.has(c.status))
    return false;
  if (!optStr(c.parentToolCallId) || c.isSubagent !== undefined && typeof c.isSubagent !== "boolean")
    return false;
  if (c.durationMs !== undefined && !finiteNonNegative(c.durationMs))
    return false;
  if (c.startedAt !== undefined && !finiteNonNegative(c.startedAt))
    return false;
  if (!optStr(c.error))
    return false;
  if (c.titleIsPath !== undefined && typeof c.titleIsPath !== "boolean")
    return false;
  if (!optStr(c.terminalId))
    return false;
  if (!optStr(c.agentMessageId))
    return false;
  if (c.detail !== undefined) {
    if (typeof c.detail !== "object" || c.detail === null)
      return false;
    if (!validToolDetail(c.detail))
      return false;
  }
  return true;
}
function validTurnPart(p) {
  if (typeof p !== "object" || p === null)
    return false;
  const c = p;
  if (c.type === "text" || c.type === "reasoning")
    return typeof c.text === "string";
  if (c.type === "tool")
    return validToolStep(c.step);
  return false;
}
function validStateSyncParts(parts) {
  if (parts.length > STATE_SYNC_PARTS_CAP || !parts.every(validTurnPart))
    return false;
  let textLength = 0;
  let reasoningLength = 0;
  const toolIds = new Set;
  for (const raw of parts) {
    const part = raw;
    if (part.type === "text")
      textLength += part.text.length;
    else if (part.type === "reasoning")
      reasoningLength += part.text.length;
    else
      toolIds.add(part.step.toolCallId);
  }
  return textLength <= STATE_SYNC_TEXT_CAP && reasoningLength <= REASONING_CAP && toolIds.size <= MAX_TOOL_STEPS;
}
function validStateSnapshot(candidate) {
  const instanceId = candidate.instanceId;
  if (typeof instanceId !== "string")
    return false;
  if (!Array.isArray(candidate.turns) || !candidate.turns.every((turn) => {
    if (typeof turn !== "object" || turn === null)
      return false;
    const c = turn;
    return c.instanceId === instanceId && typeof c.sessionAlias === "string" && Array.isArray(c.parts) && c.parts.every(validTurnPart) && (c.status === "working" || c.status === "streaming") && finiteNonNegative(c.startedAt) && optNonNegInt(c.slotAfterId) && optStr(c.peerTriggerMessageId) && (c.truncated === undefined || typeof c.truncated === "boolean");
  }))
    return false;
  if (!Array.isArray(candidate.usage) || !candidate.usage.every((usage) => {
    if (typeof usage !== "object" || usage === null)
      return false;
    const c = usage;
    return c.instanceId === instanceId && typeof c.sessionAlias === "string" && finiteNonNegative(c.used) && finiteNonNegative(c.size) && validUsageCost(c.cost) && validUsageBreakdown(c.breakdown);
  }))
    return false;
  if (!Array.isArray(candidate.commands) || !candidate.commands.every((entry) => {
    if (typeof entry !== "object" || entry === null)
      return false;
    const c = entry;
    return c.instanceId === instanceId && typeof c.sessionAlias === "string" && Array.isArray(c.commands) && c.commands.every(validAgentCommand);
  }))
    return false;
  if (candidate.conversationCommands === undefined)
    return true;
  return Array.isArray(candidate.conversationCommands) && candidate.conversationCommands.every((entry) => {
    if (typeof entry !== "object" || entry === null)
      return false;
    const c = entry;
    return c.instanceId === instanceId && typeof c.conversationId === "string" && typeof c.topicId === "string" && typeof c.botId === "string" && Array.isArray(c.commands) && c.commands.every(validAgentCommand);
  });
}
function validPeerMessageHistoryEntry(m) {
  if (typeof m !== "object" || m === null)
    return false;
  const entry = m;
  if (entry.kind !== "agent_message")
    return false;
  if (entry.direction !== "sent" && entry.direction !== "received")
    return false;
  if (typeof entry.messageId !== "string" || typeof entry.conversationId !== "string")
    return false;
  if (typeof entry.content !== "string" || typeof entry.createdAt !== "number")
    return false;
  if (!optStr(entry.replyTo))
    return false;
  if (typeof entry.peer !== "object" || entry.peer === null)
    return false;
  const peer = entry.peer;
  if (typeof peer.handle !== "string" || typeof peer.displayName !== "string" || typeof peer.agent !== "string")
    return false;
  if (!optStr(peer.workspace))
    return false;
  if (entry.status !== undefined && !["sending", "sent", "queued", "delivered", "failed"].includes(entry.status))
    return false;
  if (entry.completion !== undefined && !["none", "notify", "result"].includes(entry.completion))
    return false;
  if (entry.completionStatus !== undefined && !["pending", "completed", "failed", "cancelled"].includes(entry.completionStatus))
    return false;
  return true;
}
function validAgentAddress(a) {
  if (typeof a !== "object" || a === null)
    return false;
  const addr = a;
  return typeof addr.nodeId === "string" && typeof addr.endpointId === "string";
}
function validPeerTurnOrigin(o) {
  if (o === undefined)
    return true;
  if (typeof o !== "object" || o === null)
    return false;
  const origin = o;
  return typeof origin.requestMessageId === "string" && typeof origin.completion === "string" && ["none", "notify", "result"].includes(origin.completion) && validAgentAddress(origin.source) && validAgentAddress(origin.target);
}
function validConversationCorrelation(value) {
  if (value === undefined)
    return true;
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.conversationId === "string" && typeof c.topicId === "string" && typeof c.botId === "string" && typeof c.runId === "string" && typeof c.memberTurnId === "string" && (c.attempt === undefined || typeof c.attempt === "number" && Number.isSafeInteger(c.attempt) && c.attempt >= 1) && (c.sourceTurnId === undefined || typeof c.sourceTurnId === "string" && c.sourceTurnId.length > 0 && c.sourceTurnId.length <= 128);
}
function validExecutionTarget(value) {
  if (value === undefined)
    return true;
  if (typeof value !== "object" || value === null)
    return false;
  const t = value;
  return typeof t.workspace === "string" && (t.cwd === undefined || typeof t.cwd === "string") && (t.isolation === "shared" || t.isolation === "shared-single-writer" || t.isolation === "worktree-per-member");
}
function validTopicFork(value) {
  if (value === undefined)
    return true;
  if (typeof value !== "object" || value === null)
    return false;
  const f = value;
  return isBoundedStr(f.requestId, 128) && typeof f.sourceConversationId === "string" && typeof f.sourceTopicId === "string" && typeof f.sourceTitle === "string" && (f.mode === undefined || f.mode === "snapshot" || f.mode === "handoff") && (f.sourceMessageId === undefined || isBoundedStr(f.sourceMessageId, 128)) && (f.sourceRunId === undefined || typeof f.sourceRunId === "string") && isNonNegInt(f.throughSeq) && typeof f.rootTopicId === "string" && isNonNegInt(f.copiedMessages) && isNonNegInt(f.omittedMessages) && typeof f.createdAt === "string";
}
function validSwitchTarget(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const target = value;
  return Object.keys(target).every((key) => ["instanceId", "agent", "model", "effort", "resetModel", "resetEffort"].includes(key)) && typeof target.agent === "string" && optStr(target.instanceId) && optStr(target.model) && optStr(target.effort) && (target.resetModel === undefined || target.resetModel === true) && (target.resetEffort === undefined || target.resetEffort === true) && !(target.resetModel === true && target.model !== undefined) && !(target.resetEffort === true && target.effort !== undefined);
}
function validPendingTopicSwitch(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const intent = value;
  return Object.keys(intent).every((key) => ["topicId", "target", "revision", "clearEpoch", "requestedAt", "reason"].includes(key)) && typeof intent.topicId === "string" && validSwitchTarget(intent.target) && isNonNegInt(intent.revision) && isNonNegInt(intent.clearEpoch) && typeof intent.requestedAt === "string" && optStr(intent.reason);
}
function validConversationAgentSwitch(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const agentSwitch = value;
  return Object.keys(agentSwitch).every((key) => ["switchId", "fromTarget", "toTarget", "handoffMode", "clearEpoch", "resumeUsed"].includes(key)) && typeof agentSwitch.switchId === "string" && validSwitchTarget(agentSwitch.fromTarget) && validSwitchTarget(agentSwitch.toTarget) && (agentSwitch.handoffMode === "full" || agentSwitch.handoffMode === "delta") && isNonNegInt(agentSwitch.clearEpoch) && typeof agentSwitch.resumeUsed === "boolean";
}
function validTopicSummary(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.id === "string" && typeof c.conversationId === "string" && typeof c.title === "string" && (c.status === "active" || c.status === "archived" || c.status === "deleting") && typeof c.createdAt === "string" && typeof c.updatedAt === "string" && validExecutionTarget(c.executionTarget) && (c.maxConcurrentMemberTurns === undefined || typeof c.maxConcurrentMemberTurns === "number" && Number.isInteger(c.maxConcurrentMemberTurns) && c.maxConcurrentMemberTurns >= 1 && c.maxConcurrentMemberTurns <= 64) && (c.contextGeneration === undefined || typeof c.contextGeneration === "number" && Number.isInteger(c.contextGeneration) && c.contextGeneration >= 1) && validTopicFork(c.forkedFrom) && (c.defaultDirect === undefined || c.defaultDirect === true) && optStr(c.executionInstanceId) && (c.effectiveTarget === undefined || validSwitchTarget(c.effectiveTarget)) && (c.pendingSwitch === undefined || validPendingTopicSwitch(c.pendingSwitch));
}
function validDispatchedSession(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const d = value;
  if (!Object.keys(d).every((key) => ["sessionAlias", "displayName", "agent", "workspace", "taskPreview"].includes(key)))
    return false;
  if (typeof d.sessionAlias !== "string" || d.sessionAlias.length === 0 || d.sessionAlias.length > 256)
    return false;
  if (d.sessionAlias.startsWith("brt_"))
    return false;
  if (/[\0-\x1F\x7F]/.test(d.sessionAlias))
    return false;
  if (typeof d.agent !== "string" || d.agent.length > 128)
    return false;
  if (typeof d.workspace !== "string" || d.workspace.length > 256)
    return false;
  if (d.displayName !== undefined && (typeof d.displayName !== "string" || d.displayName.length > 256))
    return false;
  if (d.taskPreview !== undefined && (typeof d.taskPreview !== "string" || d.taskPreview.length > 2000))
    return false;
  return true;
}
function validDirectPeerReceipt(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const r = value;
  if (!Object.keys(r).every((key) => ["messageId", "direction", "peer", "content", "createdAt", "replyTo", "peerBotId", "peerSessionAlias", "runId", "memberTurnId"].includes(key)))
    return false;
  if (typeof r.messageId !== "string" || r.messageId.length === 0 || r.messageId.length > 256)
    return false;
  if (r.direction !== "sent" && r.direction !== "received")
    return false;
  const peer = r.peer;
  if (!peer || typeof peer !== "object" || Array.isArray(peer))
    return false;
  if (!Object.keys(peer).every((key) => ["handle", "displayName", "agent", "workspace"].includes(key)))
    return false;
  if (typeof peer.handle !== "string" || peer.handle.length === 0 || peer.handle.length > 2048)
    return false;
  if (typeof peer.displayName !== "string" || peer.displayName.length > 256)
    return false;
  if (typeof peer.agent !== "string" || peer.agent.length > 256)
    return false;
  if (peer.workspace !== undefined && (typeof peer.workspace !== "string" || peer.workspace.length > 256))
    return false;
  if (typeof r.content !== "string" || r.content.length > 16 * 1024)
    return false;
  if (typeof r.createdAt !== "string" || Number.isNaN(Date.parse(r.createdAt)))
    return false;
  if (r.replyTo !== undefined && (typeof r.replyTo !== "string" || r.replyTo.length === 0 || r.replyTo.length > 256))
    return false;
  if (r.peerBotId !== undefined && (typeof r.peerBotId !== "string" || r.peerBotId.length === 0 || r.peerBotId.length > 256))
    return false;
  if (r.peerSessionAlias !== undefined && (typeof r.peerSessionAlias !== "string" || r.peerSessionAlias.length === 0 || r.peerSessionAlias.length > 256))
    return false;
  if (r.peerSessionAlias !== undefined && r.peerSessionAlias.startsWith("brt_"))
    return false;
  if (r.runId !== undefined && (typeof r.runId !== "string" || r.runId.length === 0 || r.runId.length > 256))
    return false;
  if (r.memberTurnId !== undefined && (typeof r.memberTurnId !== "string" || r.memberTurnId.length === 0 || r.memberTurnId.length > 256))
    return false;
  return true;
}
function validConversationMessage(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.id === "string" && typeof c.conversationId === "string" && typeof c.topicId === "string" && typeof c.seq === "number" && (c.role === "human" || c.role === "bot" || c.role === "system") && typeof c.content === "string" && typeof c.createdAt === "string" && optStr(c.senderBotId) && optStr(c.replyTo) && optStr(c.runId) && optStr(c.promptRequestId) && optStr(c.forkedFromMessageId) && (c.handoff === undefined || c.role === "system" && typeof c.runId === "string" && typeof c.senderBotId === "string" && validPublicHandoff(c.handoff)) && (c.dispatchedSession === undefined || c.role === "system" && validDispatchedSession(c.dispatchedSession)) && (c.peerReceipt === undefined || c.role === "system" && validDirectPeerReceipt(c.peerReceipt)) && (c.agentSwitch === undefined || c.role === "system" && validConversationAgentSwitch(c.agentSwitch));
}
function validPublicHandoff(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return false;
  const h = value;
  return Object.keys(h).every((key) => ["senderMemberTurnId", "to", "assignmentId", "memberTurnId", "task", "expectedOutput"].includes(key)) && isBoundedStr(h.senderMemberTurnId, 128) && isBoundedStr(h.to, 128) && isBoundedStr(h.assignmentId, 128) && isBoundedStr(h.memberTurnId, 128) && isBoundedStr(h.task, 16000) && (h.expectedOutput === undefined || isBoundedStr(h.expectedOutput, 8000));
}
function optInteractionProductId(value) {
  return value === undefined || typeof value === "string" && value.length > 0;
}
function validInteractionRequest(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  if (!isBoundedStr(c.requestId, 128))
    return false;
  if (c.kind !== "permission" && c.kind !== "elicitation")
    return false;
  if (typeof c.expiresAt !== "number" || !Number.isFinite(c.expiresAt) || c.expiresAt <= 0)
    return false;
  if (c.sessionAlias !== undefined && (typeof c.sessionAlias !== "string" || c.sessionAlias.length === 0 || c.sessionAlias.length > 200))
    return false;
  if (c.conversation !== undefined) {
    if (typeof c.conversation !== "object" || c.conversation === null)
      return false;
    const conv = c.conversation;
    if (typeof conv.conversationId !== "string" || conv.conversationId.length === 0)
      return false;
    if (typeof conv.topicId !== "string" || conv.topicId.length === 0)
      return false;
    if (!optInteractionProductId(conv.botId))
      return false;
    if (!optInteractionProductId(conv.runId))
      return false;
    if (!optInteractionProductId(conv.memberTurnId))
      return false;
    if (!optInteractionProductId(conv.promptRequestId))
      return false;
    if (conv.attempt !== undefined && (typeof conv.attempt !== "number" || !Number.isSafeInteger(conv.attempt) || conv.attempt < 1))
      return false;
    if (conv.sourceTurnId !== undefined && (typeof conv.sourceTurnId !== "string" || !conv.sourceTurnId || conv.sourceTurnId.length > 128))
      return false;
    for (const item of Object.values(conv)) {
      if (typeof item === "string" && item.startsWith("brt_"))
        return false;
    }
  }
  if (c.kind === "elicitation") {
    const e = c.elicitation;
    if (typeof e !== "object" || e === null)
      return false;
    const elicitation = e;
    if (elicitation.mode !== "form")
      return false;
    if (!optStr(elicitation.message))
      return false;
    if (typeof elicitation.message === "string" && elicitation.message.length > 8000)
      return false;
    if (!optStr(elicitation.schemaTitle))
      return false;
    if (!Array.isArray(elicitation.fields))
      return false;
    if (elicitation.fields.length > 100)
      return false;
    return elicitation.fields.every(validInteractionField) && c.permission === undefined;
  }
  const perm = c.permission;
  if (typeof perm !== "object" || perm === null)
    return false;
  const permission = perm;
  if (!Array.isArray(permission.availableOutcomes))
    return false;
  return c.elicitation === undefined;
}
function validInteractionField(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const f = value;
  if (f.kind !== "text" && f.kind !== "single-select" && f.kind !== "number" && f.kind !== "boolean" && f.kind !== "multi-select")
    return false;
  if (!isBoundedStr(f.key, 64))
    return false;
  if (!isBoundedStr(f.title, 200))
    return false;
  if (typeof f.required !== "boolean")
    return false;
  if (!optStr(f.description))
    return false;
  const isSelect = f.kind === "single-select" || f.kind === "multi-select";
  if (isSelect) {
    const options = f.options;
    if (!Array.isArray(options) || options.length === 0 || options.length > 200)
      return false;
    for (const option of options) {
      if (typeof option !== "object" || option === null)
        return false;
      const o = option;
      if (!isBoundedStr(o.value, 200))
        return false;
      if (!isBoundedStr(o.label, 200))
        return false;
      if (!optStr(o.description))
        return false;
    }
  } else if (f.options !== undefined) {
    return false;
  }
  if (f.defaultValue !== undefined) {
    const d = f.defaultValue;
    const scalar = typeof d === "string" || typeof d === "number" || typeof d === "boolean";
    const array = Array.isArray(d) && d.every((item) => typeof item === "string");
    if (!scalar && !array)
      return false;
    if (typeof d === "string" && d.length > 8000)
      return false;
  }
  return true;
}
function validConversationRun(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.id === "string" && (c.worktree === undefined || isConversationWorktreeStatus(c.worktree)) && typeof c.conversationId === "string" && typeof c.topicId === "string" && typeof c.requestMessageId === "string" && typeof c.requestId === "string" && (c.mode === "explicit" || c.mode === "automatic") && (c.shape === undefined || c.shape === "single" || c.shape === "fanout" || c.shape === "roundtable") && (c.rounds === undefined || typeof c.rounds === "number" && Number.isSafeInteger(c.rounds) && c.rounds >= 1) && optStr(c.leadBotId) && (c.state === "queued" || c.state === "running" || c.state === "waiting-human" || c.state === "paused" || c.state === "completed" || c.state === "failed" || c.state === "cancelled" || c.state === "indeterminate") && typeof c.profileRevision === "number" && (c.maxMemberTurns === undefined || typeof c.maxMemberTurns === "number") && (c.budgetEpoch === undefined || typeof c.budgetEpoch === "number" && Number.isSafeInteger(c.budgetEpoch) && c.budgetEpoch >= 0) && (c.consumedMemberTurns === undefined || typeof c.consumedMemberTurns === "number") && (c.failedBotIds === undefined || Array.isArray(c.failedBotIds) && c.failedBotIds.every((entry) => typeof entry === "string")) && (c.unavailableBotIds === undefined || Array.isArray(c.unavailableBotIds) && c.unavailableBotIds.every((entry) => typeof entry === "string")) && (c.quarantinedBotIds === undefined || Array.isArray(c.quarantinedBotIds) && c.quarantinedBotIds.every((entry) => isBoundedStr(entry, 128))) && typeof c.createdAt === "string" && optStr(c.completionReason) && optStr(c.routingReason) && optStr(c.startedAt) && optStr(c.finishedAt) && optStr(c.abandonedAt) && optStr(c.pauseReason) && optStr(c.pauseRequestedAt) && optStr(c.pausedAt) && (c.controlRevision === undefined || typeof c.controlRevision === "number" && Number.isSafeInteger(c.controlRevision) && c.controlRevision >= 0) && (c.progressRevision === undefined || typeof c.progressRevision === "number" && Number.isSafeInteger(c.progressRevision) && c.progressRevision >= 0) && (c.waitingQuestion === undefined || c.mode === "automatic" && c.state === "waiting-human" && typeof c.waitingQuestion === "string" && c.waitingQuestion.trim().length > 0) && (c.activeBatch === undefined || typeof c.activeBatch === "number") && (c.routingState === undefined || c.routingState === "queued" || c.routingState === "routing" || c.routingState === "dispatching" || c.routingState === "done");
}
function isConversationWorktreeStatus(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const v = value;
  const str = (s) => typeof s === "string" && s.length <= 32768;
  const list = (s) => Array.isArray(s) && s.length <= 1e5 && s.every(str);
  const sha = (s) => typeof s === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(s);
  const object = (s) => typeof s === "object" && s !== null && !Array.isArray(s);
  if (!str(v.runId) || !sha(v.baseCommitSha) || !["pending", "integrated", "abandoned"].includes(v.disposition) || !Number.isSafeInteger(v.revision) || v.revision < 1 || !Array.isArray(v.resources) || v.resources.length > 256 || v.resources.some((r) => !object(r) || !["id", "botId", "worktreePath", "branchRef"].every((k) => str(r[k])) || !["member", "integration"].includes(r.kind) || !["planned", "provisioning", "ready", "active", "awaiting-integration", "integrated", "cleanup-pending", "cleaned", "provision-failed", "missing", "recovery-required", "cleanup-failed"].includes(r.state) || r.ownerToken !== undefined || r.gitDir !== undefined || r.snapshotSha !== undefined && !sha(r.snapshotSha) || r.lastError !== undefined && !str(r.lastError)))
    return false;
  if (v.preview !== undefined && (!object(v.preview) || !str(v.preview.id) || !str(v.preview.createdAt) || !Array.isArray(v.preview.members) || v.preview.members.length > 128 || v.preview.members.some((m) => !object(m) || !str(m.botId) || !str(m.worktreeId) || !sha(m.head) || !sha(m.tree) || !list(m.files) || !str(m.diff))))
    return false;
  const i = v.integration;
  if (v.orphanWorktreePaths !== undefined && !list(v.orphanWorktreePaths))
    return false;
  if (i !== undefined && (!object(i) || !["id", "requestId", "previewId", "resourceId", "createdAt", "updatedAt"].every((k) => str(i[k])) || !Number.isSafeInteger(i.generation) || i.generation < 1 || i.operationSource !== "control" || !["preparing", "integrating", "integrated", "conflicted", "failed", "recovery-required", "abandoned"].includes(i.state) || !list(i.orderedBotIds) || !Array.isArray(i.patches) || !i.patches.every(sha) || !sha(i.candidateCommitSha) || !Number.isInteger(i.nextIndex) || i.nextIndex < 0 || i.nextIndex > i.orderedBotIds.length || !list(i.conflictFiles) || i.expectedParent !== undefined && !sha(i.expectedParent) || i.lastError !== undefined && !str(i.lastError)))
    return false;
  return true;
}
function validMemberTurnSummary(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const c = value;
  return typeof c.id === "string" && typeof c.runId === "string" && typeof c.conversationId === "string" && typeof c.topicId === "string" && typeof c.botId === "string" && typeof c.batch === "number" && optNonNegInt(c.memberIndex) && (c.effect === undefined || c.effect === "unknown" || c.effect === "read-only" || c.effect === "mutating") && (c.effectProvenance === undefined || c.effect === "read-only" && c.effectProvenance === "declared-enforced") && typeof c.attempt === "number" && (c.origin === "human-explicit" || c.origin === "human" || c.origin === "router" || c.origin === "handoff" || c.origin === "followup" || c.origin === "retry" || c.origin === "recovery" || c.origin === "roundtable") && (c.state === "queued" || c.state === "dispatched" || c.state === "running" || c.state === "completed" || c.state === "failed" || c.state === "cancelled" || c.state === "indeterminate") && typeof c.createdAt === "string" && optStr(c.promptRequestId) && optStr(c.startedAt) && optStr(c.finishedAt) && optStr(c.assignmentId) && optStr(c.task) && optStr(c.expectedOutput) && optStrArr(c.dependsOn) && optStr(c.failureReason) && (c.blockedReason === undefined || c.blockedReason === "human-authority-required" || c.blockedReason === "human-authority-unknown") && (c.cancellationReason === undefined || c.cancellationReason === "human-cancelled") && optStr(c.followupSenderMemberTurnId) && (c.roundIndex === undefined || typeof c.roundIndex === "number" && Number.isSafeInteger(c.roundIndex) && c.roundIndex >= 1) && (c.speakerIndex === undefined || optNonNegInt(c.speakerIndex)) && (c.speechOutcome === undefined || c.speechOutcome === "message" || c.speechOutcome === "pass");
}
var historyObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var historyId = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;
var historyInt = (value, min = 0) => typeof value === "number" && Number.isSafeInteger(value) && value >= min;
var historyKeys = (value, allowed) => Object.keys(value).every((key) => allowed.includes(key));
function historyBytes(value, max) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= max;
  } catch {
    return false;
  }
}
function isPublicPlanEntryDto(value) {
  return historyObject(value) && historyKeys(value, ["content", "priority", "status"]) && typeof value.content === "string" && value.content.length <= 16000 && (value.priority === undefined || value.priority === "high" || value.priority === "medium" || value.priority === "low") && (value.status === "pending" || value.status === "in_progress" || value.status === "completed");
}
function isPublicPlanEntriesDto(value) {
  return Array.isArray(value) && value.length <= 200 && value.every(isPublicPlanEntryDto);
}
var historyRunKeys = [
  "id",
  "conversationId",
  "topicId",
  "requestMessageId",
  "requestId",
  "mode",
  "state",
  "completionReason",
  "profileRevision",
  "activeBatch",
  "maxMemberTurns",
  "budgetEpoch",
  "consumedMemberTurns",
  "failedBotIds",
  "shape",
  "rounds",
  "leadBotId",
  "unavailableBotIds",
  "quarantinedBotIds",
  "routingState",
  "routingReason",
  "waitingQuestion",
  "createdAt",
  "startedAt",
  "finishedAt",
  "abandonedAt",
  "controlRevision",
  "progressRevision",
  "pauseReason",
  "pauseRequestedAt",
  "pausedAt",
  "memberTurns",
  "profileSnapshot",
  "worktree"
];
var historyMemberKeys = [
  "id",
  "runId",
  "conversationId",
  "topicId",
  "botId",
  "batch",
  "memberIndex",
  "attempt",
  "origin",
  "state",
  "effect",
  "effectProvenance",
  "promptRequestId",
  "createdAt",
  "startedAt",
  "finishedAt",
  "assignmentId",
  "task",
  "expectedOutput",
  "dependsOn",
  "failureReason",
  "blockedReason",
  "cancellationReason",
  "roundIndex",
  "speakerIndex",
  "speechOutcome",
  "followupSenderMemberTurnId"
];
function historyWorktree(value, runId) {
  if (!isConversationWorktreeStatus(value) || !historyObject(value) || !historyKeys(value, ["runId", "baseCommitSha", "disposition", "revision", "resources", "preview", "integration", "orphanWorktreePaths"]) || value.runId !== runId)
    return false;
  if (!value.resources.every((resource) => historyKeys(resource, ["id", "botId", "kind", "state", "worktreePath", "branchRef", "snapshotSha", "lastError"])))
    return false;
  if (value.preview !== undefined && (!historyKeys(value.preview, ["id", "createdAt", "members"]) || !value.preview.members.every((member) => historyKeys(member, ["botId", "worktreeId", "head", "tree", "files", "diff"]))))
    return false;
  return value.integration === undefined || historyKeys(value.integration, [
    "id",
    "generation",
    "operationSource",
    "requestId",
    "previewId",
    "state",
    "resourceId",
    "orderedBotIds",
    "patches",
    "nextIndex",
    "candidateCommitSha",
    "expectedParent",
    "conflictFiles",
    "createdAt",
    "updatedAt",
    "lastError"
  ]);
}
function isRunsDetailsBatchResult(value) {
  if (!historyObject(value) || !historyKeys(value, ["runs", "missingRunIds"]) || !historyBytes(value, 1024 * 1024) || !Array.isArray(value.runs) || value.runs.length > 50)
    return false;
  const ids = new Set;
  const memberIds = new Set;
  let conversationId;
  let topicId;
  for (const run of value.runs) {
    if (!historyObject(run) || !historyKeys(run, historyRunKeys) || !validConversationRun(run) || !historyId(run.id) || ids.has(run.id) || !historyId(run.conversationId) || !historyId(run.topicId) || !historyId(run.requestMessageId) || !historyId(run.requestId) || !historyInt(run.profileRevision) || conversationId !== undefined && run.conversationId !== conversationId || topicId !== undefined && run.topicId !== topicId || ![run.activeBatch, run.maxMemberTurns, run.consumedMemberTurns].every((n) => n === undefined || historyInt(n)) || ![run.failedBotIds, run.unavailableBotIds, run.quarantinedBotIds].every((list) => list === undefined || Array.isArray(list) && list.every(historyId) && new Set(list).size === list.length) || run.worktree !== undefined && !historyWorktree(run.worktree, run.id) || !Array.isArray(run.memberTurns) || run.memberTurns.length > 1000)
      return false;
    ids.add(run.id);
    conversationId = run.conversationId;
    topicId = run.topicId;
    for (const member of run.memberTurns) {
      if (!historyObject(member) || !historyKeys(member, historyMemberKeys) || !validMemberTurnSummary(member) || !historyId(member.id) || memberIds.has(member.id) || !historyId(member.botId) || member.runId !== run.id || member.conversationId !== run.conversationId || member.topicId !== run.topicId || !historyInt(member.batch) || !historyInt(member.attempt, 1))
        return false;
      memberIds.add(member.id);
    }
    if (run.profileSnapshot !== undefined) {
      const snapshot = run.profileSnapshot;
      if (!historyObject(snapshot) || !historyKeys(snapshot, ["revision", "capturedAt", "presentation"]) || !historyInt(snapshot.revision, 1) || typeof snapshot.capturedAt !== "string" || !historyObject(snapshot.presentation) || !historyKeys(snapshot.presentation, ["name", "avatar", "role"]) || typeof snapshot.presentation.name !== "string" || !optStr(snapshot.presentation.role) || snapshot.presentation.avatar !== undefined && !isBotAvatarConfig(snapshot.presentation.avatar))
        return false;
    }
  }
  if (value.missingRunIds === undefined)
    return true;
  return Array.isArray(value.missingRunIds) && value.missingRunIds.length <= 50 && value.missingRunIds.every((id) => historyId(id) && !ids.has(id)) && new Set(value.missingRunIds).size === value.missingRunIds.length;
}
function isPublicToolStepDto(value) {
  if (!historyObject(value) || !validToolStep(value) || !historyKeys(value, [
    "toolCallId",
    "parentToolCallId",
    "isSubagent",
    "toolName",
    "kind",
    "title",
    "titleIsPath",
    "status",
    "detail",
    "terminalId",
    "durationMs",
    "startedAt",
    "error",
    "agentMessageId"
  ]) || typeof value.error === "string" && value.error.length > 4000)
    return false;
  if (value.detail === undefined)
    return true;
  const detail = value.detail;
  if (!historyObject(detail))
    return false;
  switch (detail.type) {
    case "diff":
      return historyKeys(detail, ["type", "path", "oldText", "newText", "instruction"]);
    case "read":
      return historyKeys(detail, ["type", "path", "lines", "preview"]);
    case "command":
      return historyKeys(detail, ["type", "command", "output", "exitCode", "truncated"]) && (detail.exitCode === undefined || typeof detail.exitCode === "number" && Number.isFinite(detail.exitCode));
    case "search":
      return historyKeys(detail, ["type", "query", "output", "count", "truncated"]);
    case "text":
      return historyKeys(detail, ["type", "text", "output"]);
    case "fields":
      return historyKeys(detail, ["type", "fields", "output"]) && Array.isArray(detail.fields) && detail.fields.every((field) => historyObject(field) && historyKeys(field, ["label", "value"]));
    default:
      return false;
  }
}
function isRunsTraceGetResult(value) {
  if (!historyObject(value) || !historyKeys(value, ["memberTurnId", "attempt", "recordingState", "completenessReason", "events", "nextSeq", "hasMore", "plan", "attempts"]) || !historyBytes(value, 512 * 1024))
    return false;
  const body = value;
  if (!historyId(body.memberTurnId) || !historyInt(body.attempt, 1) || !["recording", "complete", "interrupted", "unavailable"].includes(body.recordingState) || !optStr(body.completenessReason) || typeof body.completenessReason === "string" && body.completenessReason.length > 4000 || typeof body.hasMore !== "boolean" || body.nextSeq !== undefined && !historyInt(body.nextSeq) || body.plan !== undefined && !isPublicPlanEntriesDto(body.plan) || body.attempts !== undefined && (!Array.isArray(body.attempts) || body.attempts.length > 200 || !body.attempts.every((attempt) => historyInt(attempt, 1)) || new Set(body.attempts).size !== body.attempts.length))
    return false;
  if (!Array.isArray(body.events) || body.events.length > 100)
    return false;
  const events = body.events;
  let previous = 0;
  for (const event of events) {
    if (!historyObject(event) || !historyKeys(event, ["seq", "kind", "payload", "createdAt"]) || !historyInt(event.seq, 1) || event.seq <= previous || typeof event.createdAt !== "string" || !historyObject(event.payload) || !historyBytes(event, 128 * 1024))
      return false;
    previous = event.seq;
    const payload = event.payload;
    switch (event.kind) {
      case "text":
      case "reasoning":
        if (!historyKeys(payload, ["text"]) || typeof payload.text !== "string")
          return false;
        break;
      case "tool":
        if (!historyKeys(payload, ["step"]) || !isPublicToolStepDto(payload.step))
          return false;
        break;
      case "plan":
        if (!historyKeys(payload, ["entries"]) || !isPublicPlanEntriesDto(payload.entries))
          return false;
        break;
      case "terminal":
        if (!historyKeys(payload, ["ok", "cancelled", "errorMessage"]) || typeof payload.ok !== "boolean" || !optBool(payload.cancelled) || !optStr(payload.errorMessage) || typeof payload.errorMessage === "string" && payload.errorMessage.length > 4000)
          return false;
        break;
      default:
        return false;
    }
  }
  return (events.length === 0 || body.nextSeq === undefined || body.nextSeq === previous) && (!body.hasMore || events.length > 0 && body.nextSeq !== undefined);
}
function validInteractionOpenShape(c) {
  return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && validInteractionRequest(c.interaction);
}
function validControlEvent(e) {
  if (typeof e !== "object" || e === null)
    return false;
  const c = e;
  if (typeof c.type !== "string" || !CONTROL_EVENT_TYPES.has(c.type))
    return false;
  const type = c.type;
  switch (type) {
    case "turn-output":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.chunk === "string" && validConversationCorrelation(c.conversation);
    case "turn-finished":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.ok === "boolean" && optStr(c.text) && optStr(c.recoveryId) && optStr(c.errorMessage) && optBool(c.cancelled) && optBool(c.silent) && validPeerTurnOrigin(c.peerOrigin) && optNonNegInt(c.startedAfterSeq) && (c.startedAt === undefined || finiteNonNegative(c.startedAt)) && validConversationCorrelation(c.conversation);
    case "scheduled-changed":
      return typeof c.chatKey === "string";
    case "turn-started":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && optStr(c.prompt) && optStr(c.queueItemId) && optStr(c.promptRequestId) && optStr(c.nodeId) && optStr(c.recoveryId) && validScheduledOrigin(c.scheduled) && validPeerTurnOrigin(c.peerOrigin) && optNonNegInt(c.startedAfterSeq) && optNonNegInt(c.slotAfterId) && (c.startedAt === undefined || finiteNonNegative(c.startedAt)) && validConversationCorrelation(c.conversation);
    case "turn-thought":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.chunk === "string" && validConversationCorrelation(c.conversation);
    case "plan":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.entries) && validConversationCorrelation(c.conversation);
    case "turn-usage":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && finiteNonNegative(c.used) && finiteNonNegative(c.size) && validUsageCost(c.cost) && validUsageBreakdown(c.breakdown) && validConversationCorrelation(c.conversation);
    case "agent-commands":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.commands) && c.commands.every(validAgentCommand) && validConversationCorrelation(c.conversation);
    case "queue-updated":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.items);
    case "session-history":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && Array.isArray(c.messages) && c.messages.every((m) => m !== null && typeof m === "object" && (m.direction === "in" || m.direction === "out") && typeof m.text === "string");
    case "session-agent-switch":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.text === "string" && validConversationAgentSwitch(c.agentSwitch);
    case "tool-event":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && validToolStep(c.step) && validConversationCorrelation(c.conversation);
    case "terminal-output":
      return typeof c.terminalId === "string" && typeof c.seq === "number" && typeof c.data === "string";
    case "terminal-exit":
      return typeof c.terminalId === "string" && typeof c.code === "number";
    case "agent-message":
      return typeof c.sessionAlias === "string" && optStr(c.chatKey) && validPeerMessageHistoryEntry(c.message);
    case "agent-message-completion":
      return typeof c.sessionAlias === "string" && optStr(c.messageId) && (c.completionStatus === "completed" || c.completionStatus === "failed" || c.completionStatus === "cancelled");
    case "sessions-changed":
      return c.readySessionAlias === undefined && c.readyTransportSession === undefined || typeof c.readySessionAlias === "string" && c.readySessionAlias.length > 0 && typeof c.readyTransportSession === "string" && c.readyTransportSession.length > 0;
    case "workspaces-changed":
    case "conversation-router-changed":
    case "orchestration-changed":
    case "bots-changed":
    case "conversations-changed":
      return true;
    case "conversation-topic-changed":
      return validTopicSummary(c.topic);
    case "conversation-message":
      return validConversationMessage(c.message);
    case "conversation-run-changed":
      return validConversationRun(c.run);
    case "member-turn-started":
    case "member-turn-finished":
      return validConversationRun(c.run) && validMemberTurnSummary(c.memberTurn);
    case "interaction-opened":
      return validInteractionOpenShape(c);
    case "interaction-closed":
      return typeof c.chatKey === "string" && typeof c.sessionAlias === "string" && typeof c.requestId === "string" && c.requestId.length > 0 && (c.reason === "resolved" || c.reason === "withdrawn" || c.reason === "expired");
    default: {
      const _exhaustive = type;
      return _exhaustive;
    }
  }
}
var NOTICE_KINDS = new Set(["task-completion", "task-progress", "coordinator-message", "queue-overflow"]);
function validInstanceStateSync(p) {
  if (typeof p !== "object" || p === null)
    return false;
  const c = p;
  if (!Array.isArray(c.turns) || !c.turns.every((t) => {
    if (typeof t !== "object" || t === null)
      return false;
    const turn = t;
    return typeof turn.sessionAlias === "string" && optStr(turn.prompt) && optStr(turn.queueItemId) && optStr(turn.recoveryId) && optStr(turn.promptRequestId) && optStr(turn.nodeId) && optStr(turn.peerTriggerMessageId) && validScheduledOrigin(turn.scheduled) && finiteNonNegative(turn.startedAt) && optNonNegInt(turn.startedAfterSeq) && typeof turn.text === "string" && typeof turn.reasoning === "string" && Array.isArray(turn.steps) && turn.steps.every(validToolStep) && (turn.parts === undefined || Array.isArray(turn.parts) && validStateSyncParts(turn.parts)) && (turn.truncated === undefined || typeof turn.truncated === "boolean") && validConversationCorrelation(turn.conversation);
  }))
    return false;
  if (!Array.isArray(c.usage) || !c.usage.every((u) => {
    if (typeof u !== "object" || u === null)
      return false;
    const usage = u;
    return typeof usage.sessionAlias === "string" && finiteNonNegative(usage.used) && finiteNonNegative(usage.size) && validUsageCost(usage.cost) && validUsageBreakdown(usage.breakdown);
  }))
    return false;
  if (!Array.isArray(c.commands) || !c.commands.every((entry) => {
    if (typeof entry !== "object" || entry === null)
      return false;
    const commands = entry;
    return typeof commands.sessionAlias === "string" && Array.isArray(commands.commands) && commands.commands.every(validAgentCommand);
  }))
    return false;
  if (c.conversationCommands !== undefined && (!Array.isArray(c.conversationCommands) || !c.conversationCommands.every((entry) => {
    if (typeof entry !== "object" || entry === null)
      return false;
    const row = entry;
    return typeof row.conversationId === "string" && typeof row.topicId === "string" && typeof row.botId === "string" && Array.isArray(row.commands) && row.commands.every(validAgentCommand);
  })))
    return false;
  return Array.isArray(c.finishedOffline) && c.finishedOffline.every((f) => {
    if (typeof f !== "object" || f === null)
      return false;
    const finished = f;
    return typeof finished.sessionAlias === "string" && typeof finished.ok === "boolean" && optStr(finished.errorMessage) && optStr(finished.text) && optStr(finished.prompt) && optStr(finished.queueItemId) && optStr(finished.recoveryId) && optStr(finished.promptRequestId) && optStr(finished.nodeId) && validScheduledOrigin(finished.scheduled) && (finished.cancelled === undefined || typeof finished.cancelled === "boolean") && (finished.truncated === undefined || typeof finished.truncated === "boolean") && (finished.startedAt === undefined || finiteNonNegative(finished.startedAt)) && optNonNegInt(finished.startedAfterSeq) && optStr(finished.peerTriggerMessageId) && validConversationCorrelation(finished.conversation);
  });
}
function validNotice(n) {
  if (typeof n !== "object" || n === null)
    return false;
  const c = n;
  return typeof c.kind === "string" && NOTICE_KINDS.has(c.kind) && typeof c.text === "string";
}
function expectedRebaseChunkCount(totalBytes) {
  return totalBytes === 0 ? 0 : Math.ceil(totalBytes / TERMINAL_REBASE_CHUNK_BYTES);
}
function validTerminalRole(value) {
  return value === "controller" || value === "spectator";
}
function validTargetedTerminalEvent(candidate) {
  switch (candidate.kind) {
    case "terminal-opened":
      return isBoundedStr(candidate.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && validTerminalRole(candidate.role) && isNonNegInt(candidate.viewerCount);
    case "terminal-request-failed":
      return isBoundedStr(candidate.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(candidate.code, 128) && typeof candidate.message === "string" && candidate.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-recovery-failed":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(candidate.code, 128) && typeof candidate.message === "string" && candidate.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-rebase-start":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(candidate.epoch) && isNonNegInt(candidate.nextSequence) && isIntInRange(candidate.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(candidate.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && typeof candidate.alternate === "boolean" && isIntInRange(candidate.totalBytes, 0, MAX_TERMINAL_REBASE_TOTAL_BYTES) && isNonNegInt(candidate.chunkCount) && candidate.chunkCount === expectedRebaseChunkCount(candidate.totalBytes);
    case "terminal-rebase-chunk":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(candidate.epoch) && isNonNegInt(candidate.index) && parseCanonicalBase64(candidate.dataBase64, TERMINAL_REBASE_CHUNK_BYTES) !== null;
    case "terminal-rebase-end":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(candidate.epoch);
    case "terminal-bytes":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(candidate.epoch) && isNonNegInt(candidate.sequence) && parseCanonicalBase64(candidate.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null;
    case "terminal-role-changed":
      return isBoundedStr(candidate.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH) && validTerminalRole(candidate.role) && isNonNegInt(candidate.viewerCount);
    case "terminal-exit":
      return isBoundedStr(candidate.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(candidate.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(candidate.reason, 128) && optNum(candidate.code) && (candidate.code === undefined || Number.isInteger(candidate.code));
    default:
      return false;
  }
}
function validDesktopServerEvent(candidate) {
  switch (candidate.kind) {
    case "desktop-opened":
      return isBoundedStr(candidate.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH) && isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(candidate.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) && isBoundedStr(candidate.wsPath, MAX_DESKTOP_WS_PATH_LENGTH) && candidate.wsPath.startsWith("/desktop/observe?ticket=") && isNonNegInt(candidate.expiresAt) && isDesktopSecurityKind(candidate.security);
    case "desktop-request-failed":
      return isBoundedStr(candidate.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH) && isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(candidate.code, 128) && typeof candidate.message === "string" && candidate.message.length <= MAX_DESKTOP_ERROR_MESSAGE_LENGTH;
    default:
      return false;
  }
}
var AGENT_DIRECTORY_ENDPOINT_KINDS = new Set(["logical", "worker", "bot"]);
function validAgentDirectoryEndpoint(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const e = value;
  if (typeof e.nodeId !== "string" || typeof e.endpointId !== "string" || typeof e.agent !== "string")
    return false;
  if (e.endpointKind !== undefined && (typeof e.endpointKind !== "string" || !AGENT_DIRECTORY_ENDPOINT_KINDS.has(e.endpointKind)))
    return false;
  if (e.botId !== undefined && typeof e.botId !== "string")
    return false;
  if (typeof e.sessionAlias === "string" && e.sessionAlias.startsWith("brt_"))
    return false;
  return true;
}
function parseWebServerEvent(envelope) {
  if (envelope.kind !== "event" || envelope.type !== WEB_EVENT_TYPE)
    return null;
  const payload = envelope.payload;
  if (typeof payload !== "object" || payload === null)
    return null;
  const candidate = payload;
  if (typeof candidate.kind !== "string" || !WEB_EVENT_KINDS.has(candidate.kind))
    return null;
  if (candidate.kind === "agent-directory") {
    if (!Array.isArray(candidate.endpoints))
      return null;
    return candidate.endpoints.every(validAgentDirectoryEndpoint) ? payload : null;
  }
  if (typeof candidate.instanceId !== "string")
    return null;
  if (candidate.kind === "instance-status" && typeof candidate.online !== "boolean")
    return null;
  if (candidate.kind === "control-event" && !validControlEvent(candidate.event))
    return null;
  if (candidate.kind === "state-snapshot" && !validStateSnapshot(candidate))
    return null;
  if (candidate.kind === "interaction-snapshot") {
    const entries = candidate.interactions;
    if (!Array.isArray(entries))
      return null;
    return entries.every((entry) => {
      if (typeof entry !== "object" || entry === null)
        return false;
      return validInteractionOpenShape(entry);
    }) ? payload : null;
  }
  if (candidate.kind === "notice" && !validNotice(candidate.notice))
    return null;
  if (candidate.kind === "turn-completion") {
    return isBoundedStr(candidate.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && typeof candidate.sessionAlias === "string" && typeof candidate.notificationId === "string" && typeof candidate.ok === "boolean" && typeof candidate.text === "string" && (candidate.errorMessage === undefined || typeof candidate.errorMessage === "string") ? payload : null;
  }
  if (candidate.kind.startsWith("terminal-") && !validTargetedTerminalEvent(candidate))
    return null;
  if (candidate.kind.startsWith("desktop-") && !validDesktopServerEvent(candidate))
    return null;
  return payload;
}
var WEB_CLIENT_TYPE = "web.client";
var MAX_WEB_INSTANCE_ID_LENGTH = 128;
function webClientEnvelope(msg) {
  return { protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: WEB_CLIENT_TYPE, payload: msg };
}
var DESKTOP_OPEN_KEYS = { kind: true, requestId: true, instanceId: true, credential: true };
function rejectsBrowserStampedIdentity(c) {
  return c.viewerId !== undefined || c.cwd !== undefined;
}
function validLegacyTerminalInput(c) {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH) && typeof c.data === "string" && c.attachmentId === undefined && c.generation === undefined && c.dataBase64 === undefined && !rejectsBrowserStampedIdentity(c);
}
function validRecoverableTerminalInput(c) {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH) && parseCanonicalBase64(c.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null && c.terminalId === undefined && c.data === undefined && !rejectsBrowserStampedIdentity(c);
}
function validLegacyTerminalResize(c) {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH) && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && c.attachmentId === undefined && c.generation === undefined && !rejectsBrowserStampedIdentity(c);
}
function validRecoverableTerminalResize(c) {
  return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH) && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && c.terminalId === undefined && !rejectsBrowserStampedIdentity(c);
}
function parseWebClientMessage(envelope) {
  if (envelope.kind !== "event" || envelope.type !== WEB_CLIENT_TYPE)
    return null;
  const p = envelope.payload;
  if (typeof p !== "object" || p === null)
    return null;
  const c = p;
  if (c.kind === "subscribe") {
    return Array.isArray(c.instanceIds) && c.instanceIds.every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_WEB_INSTANCE_ID_LENGTH) ? p : null;
  }
  if (typeof c.kind !== "string" || !c.kind.startsWith("terminal-") && !c.kind.startsWith("desktop-"))
    return null;
  if (rejectsBrowserStampedIdentity(c))
    return null;
  switch (c.kind) {
    case "terminal-open":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.sessionAlias, MAX_TERMINAL_SESSION_ALIAS_LENGTH) && isIntInRange(c.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(c.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) ? p : null;
    case "terminal-stream-start":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) ? p : null;
    case "terminal-input":
      if (c.attachmentId !== undefined)
        return validRecoverableTerminalInput(c) ? p : null;
      return validLegacyTerminalInput(c) ? p : null;
    case "terminal-resize":
      if (c.attachmentId !== undefined)
        return validRecoverableTerminalResize(c) ? p : null;
      return validLegacyTerminalResize(c) ? p : null;
    case "terminal-heartbeat":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) ? p : null;
    case "terminal-take-control":
    case "terminal-resync":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH) ? p : null;
    case "terminal-terminate":
      return isBoundedStr(c.requestId, MAX_TERMINAL_REQUEST_ID_LENGTH) && isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(c.generation, MAX_TERMINAL_GENERATION_LENGTH) ? p : null;
    case "terminal-detach":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) ? p : null;
    case "terminal-close":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && isBoundedStr(c.terminalId, MAX_TERMINAL_ID_LENGTH) ? p : null;
    case "desktop-open": {
      if (!hasOnlyKeys(c, DESKTOP_OPEN_KEYS) || !isBoundedStr(c.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH) || !isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH))
        return null;
      const open = { kind: "desktop-open", requestId: c.requestId, instanceId: c.instanceId };
      if (c.credential === undefined)
        return open;
      const credential = parseDesktopCredential(c.credential);
      return credential ? { ...open, credential } : null;
    }
    case "desktop-close":
      return isBoundedStr(c.instanceId, MAX_WEB_INSTANCE_ID_LENGTH) && (isBoundedStr(c.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) && c.requestId === undefined || isBoundedStr(c.requestId, MAX_DESKTOP_REQUEST_ID_LENGTH) && c.streamId === undefined) ? p : null;
    default:
      return null;
  }
}
// packages/relay-protocol/src/type-guards.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// packages/relay-protocol/src/jev-settings.ts
var JEV_ENDPOINT_MAX_LENGTH = 2048;
var JEV_PROXY_URL_MAX_LENGTH = 2048;
var JEV_API_KEY_MAX_LENGTH = 512;
var JEV_TEST_MESSAGE_MAX_LENGTH = 500;
var JEV_KEY_MASK_PREFIX = 3;
var JEV_TEST_FAILURE_CODES = {
  "region-blocked": true,
  "bad-key": true,
  network: true,
  "http-error": true,
  "malformed-response": true,
  "no-key": true
};
var JEV_SETTINGS_KEYS = {
  endpoint: true,
  proxyUrl: true,
  model: true,
  keyConfigured: true,
  keyMasked: true
};
function parseJevSettings(value) {
  if (!isRecord(value))
    throw new Error("jev settings must be an object");
  if (typeof value.endpoint !== "string" || !value.endpoint) {
    throw new Error("jev settings endpoint must be a non-empty string");
  }
  if (typeof value.model !== "string" || !value.model) {
    throw new Error("jev settings model must be a non-empty string");
  }
  if (typeof value.keyConfigured !== "boolean") {
    throw new Error("jev settings keyConfigured must be a boolean");
  }
  if (value.proxyUrl !== undefined && typeof value.proxyUrl !== "string") {
    throw new Error("jev settings proxyUrl must be a string when present");
  }
  if (value.keyMasked !== null && typeof value.keyMasked !== "string") {
    throw new Error("jev settings keyMasked must be a string or null");
  }
  if (Object.keys(value).some((key) => !JEV_SETTINGS_KEYS[key])) {
    throw new Error("jev settings contains an unsupported field");
  }
  return {
    endpoint: value.endpoint,
    ...value.proxyUrl !== undefined ? { proxyUrl: value.proxyUrl } : {},
    model: value.model,
    keyConfigured: value.keyConfigured,
    keyMasked: value.keyMasked
  };
}
function parseJevTestResult(value) {
  if (!isRecord(value))
    throw new Error("jev test result must be an object");
  if (value.ok === true) {
    if (typeof value.latencyMs !== "number" || !Number.isFinite(value.latencyMs) || value.latencyMs < 0) {
      throw new Error("jev test result requires a non-negative latencyMs");
    }
    if (Object.keys(value).some((key) => key !== "ok" && key !== "latencyMs")) {
      throw new Error("jev test result contains an unsupported field");
    }
    return { ok: true, latencyMs: value.latencyMs };
  }
  if (value.ok === false) {
    if (typeof value.code !== "string" || !JEV_TEST_FAILURE_CODES[value.code]) {
      throw new Error("jev test result carries an unrecognized failure code");
    }
    if (typeof value.message !== "string" || !value.message.trim() || value.message.length > JEV_TEST_MESSAGE_MAX_LENGTH) {
      throw new Error("jev test result requires a bounded failure message");
    }
    if (Object.keys(value).some((key) => key !== "ok" && key !== "code" && key !== "message")) {
      throw new Error("jev test result contains an unsupported field");
    }
    return { ok: false, code: value.code, message: value.message };
  }
  throw new Error("jev test result must declare ok true or false");
}

// packages/relay-protocol/src/payload-validators.ts
var fields = (p) => isObj(p) ? p : null;
var isArr = (v) => Array.isArray(v);
var optArr = (v) => v === undefined || Array.isArray(v);
var isStrArr = (v) => Array.isArray(v) && v.every(isStr);
var optStrOrNull = (v) => v === undefined || v === null || typeof v === "string";
var optBoolOrNull = (v) => v === undefined || v === null || typeof v === "boolean";
var optProductId = (v) => v === undefined || typeof v === "string" && v.length > 0 && v.length <= 128;
var validateSessionsList = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && optNum(o.offset) && optNum(o.limit) && optBool(o.includeArchived) && optBool(o.archivedOnly) && optStr(o.workspace) && optStr(o.agent) ? o : null;
};
var validateSessionsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) && isStr(o.agent) && isStr(o.workspace) && optStr(o.agentSessionId) && optStr(o.model) && optStr(o.executionInstanceId) ? o : null;
};
var validateSessionsNativeList = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.agent) && isStr(o.workspace) ? o : null;
};
var validateSessionsHistory = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.chatKey) || !isStr(o.sessionAlias))
    return null;
  if (o.limit !== undefined && (typeof o.limit !== "number" || !Number.isInteger(o.limit) || o.limit <= 0))
    return null;
  return o;
};
var validateSessionsRemove = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) ? o : null;
};
var validateSessionsArchive = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) ? o : null;
};
var validateSessionsClear = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) ? o : null;
};
var validateSessionsUnarchive = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) ? o : null;
};
var validateSessionsRename = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.alias) && isStr(o.displayName) ? o : null;
};
var validateSessionsFork = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.chatKey) || !isStr(o.sourceAlias) || !isStr(o.targetAlias) || !isStr(o.requestId)) {
    return null;
  }
  const point = o.sourcePoint;
  if (point !== undefined && !(isObj(point) && (point.type === "latest_stable" || point.type === "node" && isStr(point.nodeId)))) {
    return null;
  }
  if (o.targetAgent !== undefined && !isStr(o.targetAgent))
    return null;
  return o;
};
var switchRevision = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
var validSwitchTarget2 = (v) => {
  if (!isObj(v) || isArr(v) || !hasOnlyKeys(v, { instanceId: true, agent: true, model: true, effort: true, resetModel: true, resetEffort: true })) {
    return false;
  }
  return isStr(v.agent) && optStr(v.instanceId) && optStr(v.model) && optStr(v.effort) && (v.resetModel === undefined || v.resetModel === true) && (v.resetEffort === undefined || v.resetEffort === true) && !(v.resetModel === true && v.model !== undefined) && !(v.resetEffort === true && v.effort !== undefined);
};
var consistentTargetInstance = (o) => o.targetInstanceId === undefined || !isObj(o.target) || o.target.instanceId === undefined || o.target.instanceId === o.targetInstanceId;
var validateSessionSwitchSet = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, { chatKey: true, sessionAlias: true, target: true, targetInstanceId: true, reason: true })) {
    return null;
  }
  return isStr(o.chatKey) && isStr(o.sessionAlias) && optStr(o.reason) && optStr(o.targetInstanceId) && consistentTargetInstance(o) && validSwitchTarget2(o.target) ? o : null;
};
var validateSessionSwitchCancel = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, { chatKey: true, sessionAlias: true, controlRevision: true, expectedRevision: true })) {
    return null;
  }
  return isStr(o.chatKey) && isStr(o.sessionAlias) && (o.controlRevision === undefined || switchRevision(o.controlRevision)) && (o.expectedRevision === undefined || switchRevision(o.expectedRevision)) ? o : null;
};
var validateWorkspacesCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.name) && isStr(o.cwd) && optStr(o.description) ? o : null;
};
var validateAgentsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.name) && isStr(o.driver) ? o : null;
};
var validateAgentsRemove = (p) => {
  const o = fields(p);
  return o && isStr(o.name) ? o : null;
};
var validateWorkspacesRemove = (p) => {
  const o = fields(p);
  return o && isStr(o.name) ? o : null;
};
var validatePrompt = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && isStr(o.text) && isStr(o.senderId) && optBool(o.isOwner) && optArr(o.media) && optArr(o.agentMentions) && optStr(o.promptRequestId) ? o : null;
};
var validatePromptCancel = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) ? o : null;
};
var validateQueueCancel = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && isStr(o.itemId) ? o : null;
};
var validateCommandExecute = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.text) && isStr(o.senderId) && optBool(o.isOwner) ? o : null;
};
var validateScheduledList = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) ? o : null;
};
var validateScheduledCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && isStr(o.executeAt) && isStr(o.message) ? o : null;
};
var validateScheduledCancel = (p) => {
  const o = fields(p);
  return o && isStr(o.id) && isStr(o.chatKey) ? o : null;
};
var validateOrchestrationGet = (p) => {
  const o = fields(p);
  return o && isStr(o.taskId) ? o : null;
};
var validateOrchestrationCancel = (p) => {
  const o = fields(p);
  return o && isStr(o.taskId) ? o : null;
};
var validateFsList = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && optStr(o.path) ? o : null;
};
var validateFsBrowse = (p) => {
  const o = fields(p);
  return o && optStr(o.path) ? o : null;
};
var validateFsRead = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) ? o : null;
};
var validateFsDiff = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && optStr(o.path) ? o : null;
};
var validateFsSearch = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.query) && (o.mode === undefined || o.mode === "name" || o.mode === "content") && optBool(o.matchCase) && optBool(o.wholeWord) && optBool(o.regex) && optStr(o.include) && optStr(o.exclude) && optStr(o.path) ? o : null;
};
var validateFsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) && (o.kind === "file" || o.kind === "dir") ? o : null;
};
var validateFsRename = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) && isStr(o.newName) ? o : null;
};
var validateFsDelete = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) ? o : null;
};
var validateFsCopy = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) ? o : null;
};
var validateFsDownload = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.path) ? o : null;
};
var validateFsWrite = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.workspace) || !isStr(o.path) || !isStr(o.content))
    return null;
  const exp = fields(o.expected);
  if (!exp || typeof exp.mtimeMs !== "number" || typeof exp.size !== "number")
    return null;
  return o;
};
var validateGitStatus = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) ? o : null;
};
var validateGitPaths = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStrArr(o.paths) ? o : null;
};
var validateGitCommit = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.message) ? o : null;
};
var validateGitFetch = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && optStr(o.remote) ? o : null;
};
var validateGitPull = validateGitStatus;
var validateGitPush = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && optBool(o.setUpstream) && optStr(o.remote) ? o : null;
};
var validateGitCheckout = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.branch) && optBool(o.create) && optStr(o.startPoint) ? o : null;
};
var validateGitWorktreeCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.workspace) && isStr(o.workspaceName) && isStr(o.branch) && optBool(o.createBranch) && optStr(o.startPoint) && o.path === undefined ? o : null;
};
var validateConversationRouterGet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 0)
    return null;
  return {};
};
var validateConversationRouterSet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 1 || typeof o.enabled !== "boolean")
    return null;
  return { enabled: o.enabled };
};
var ROUTER_AUTH_ENV_MAX_LENGTH = 128;
var ROUTER_UPDATE_KEYS = { enabled: true, command: true, authEnv: true };
var optRouterCommand = (v) => v === undefined || v === null || typeof v === "string" && v.length <= ROUTER_COMMAND_MAX_LENGTH;
var optRouterAuthEnv = (v) => v === undefined || v === null || typeof v === "string" && v.length <= ROUTER_AUTH_ENV_MAX_LENGTH;
var validateConversationRouterUpdate = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, ROUTER_UPDATE_KEYS))
    return null;
  if (o.enabled !== undefined && typeof o.enabled !== "boolean")
    return null;
  if (!optRouterCommand(o.command) || !optRouterAuthEnv(o.authEnv))
    return null;
  return o;
};
var validateJevGet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 0)
    return null;
  return {};
};
var JEV_UPDATE_KEYS = { endpoint: true, proxyUrl: true, apiKey: true };
var optJevUrl = (v, max) => v === undefined || v === null || typeof v === "string" && v.length <= max;
var validateJevUpdate = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, JEV_UPDATE_KEYS))
    return null;
  if (!optJevUrl(o.endpoint, JEV_ENDPOINT_MAX_LENGTH))
    return null;
  if (!optJevUrl(o.proxyUrl, JEV_PROXY_URL_MAX_LENGTH))
    return null;
  if (o.apiKey !== undefined && o.apiKey !== null && (typeof o.apiKey !== "string" || o.apiKey.length > JEV_API_KEY_MAX_LENGTH))
    return null;
  return o;
};
var validateJevTest = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, { apiKey: true }))
    return null;
  if (o.apiKey !== undefined && (typeof o.apiKey !== "string" || o.apiKey.length > JEV_API_KEY_MAX_LENGTH))
    return null;
  return o;
};
var validateTerminalSettingsGet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 0)
    return null;
  return {};
};
var validateTerminalSettingsUpdate = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 1 || typeof o.enabled !== "boolean")
    return null;
  return { enabled: o.enabled };
};
var validateFilesSettingsGet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 0)
    return null;
  return {};
};
var validateFilesSettingsUpdate = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).length !== 1 || typeof o.enabled !== "boolean")
    return null;
  return { enabled: o.enabled };
};
var validateAgentsList = (p) => {
  const o = fields(p);
  if (!o || o.instanceId !== undefined && !isBoundedStr(o.instanceId, 256))
    return null;
  return o.instanceId === undefined ? {} : { instanceId: o.instanceId };
};
var validateAgentsCapabilitiesGet = (p) => {
  const o = fields(p);
  if (!o || !isBoundedStr(o.agent, 128) || !isBoundedStr(o.workspace, 256))
    return null;
  if (o.botId !== undefined && !isBoundedStr(o.botId, 128))
    return null;
  if (o.probe !== undefined && typeof o.probe !== "boolean")
    return null;
  if (o.instanceId !== undefined && !isBoundedStr(o.instanceId, 256))
    return null;
  if ("sessionAlias" in o || "alias" in o || "transportSession" in o)
    return null;
  return {
    agent: o.agent,
    workspace: o.workspace,
    ...o.botId !== undefined ? { botId: o.botId } : {},
    ...o.probe !== undefined ? { probe: o.probe } : {},
    ...o.instanceId !== undefined ? { instanceId: o.instanceId } : {}
  };
};
var validateSessionModelGet = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.chatKey) || !isStr(o.sessionAlias))
    return null;
  if (o.refresh !== undefined && typeof o.refresh !== "boolean")
    return null;
  return o;
};
var validateSessionModelSet = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && isStr(o.modelId) ? o : null;
};
var validateSessionEffortGet = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) ? o : null;
};
var validateSessionEffortSet = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && isStr(o.effort) ? o : null;
};
var validateTerminalCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isStr(o.sessionAlias) && optNum(o.cols) && optNum(o.rows) ? o : null;
};
var validateTerminalAttach = (p) => {
  const o = fields(p);
  return o && isStr(o.terminalId) ? o : null;
};
var validateTerminalOpen = (p) => {
  const o = fields(p);
  return o && isStr(o.chatKey) && isBoundedStr(o.sessionAlias, MAX_TERMINAL_SESSION_ALIAS_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isIntInRange(o.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(o.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && o.cwd === undefined ? o : null;
};
var validateTerminalTakeControl = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? o : null;
};
var validateTerminalResync = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? o : null;
};
var validateTerminalTerminate = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) ? o : null;
};
var DESKTOP_PREPARE_KEYS = { streamId: true, ticket: true, expiresAt: true, credential: true };
var validateDesktopPrepare = (p) => {
  const o = fields(p);
  if (!o || !hasOnlyKeys(o, DESKTOP_PREPARE_KEYS))
    return null;
  if (!isBoundedStr(o.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) || !isBoundedStr(o.ticket, MAX_DESKTOP_TICKET_LENGTH) || !isNonNegInt(o.expiresAt))
    return null;
  const prepare = { streamId: o.streamId, ticket: o.ticket, expiresAt: o.expiresAt };
  if (o.credential === undefined)
    return prepare;
  const credential = parseDesktopCredential(o.credential);
  return credential ? { ...prepare, credential } : null;
};
var DESKTOP_PREPARE_RESULT_KEYS = { streamId: true, security: true };
function parseDesktopPrepareResult(payload) {
  const o = fields(payload);
  return o && hasOnlyKeys(o, DESKTOP_PREPARE_RESULT_KEYS) && isBoundedStr(o.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) && isDesktopSecurityKind(o.security) ? { streamId: o.streamId, security: o.security } : null;
}
var validateDesktopCancelEvent = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.streamId, MAX_DESKTOP_STREAM_ID_LENGTH) ? o : null;
};
var validateUpload = (p) => {
  const o = fields(p);
  return o && isStr(o.filename) && isStr(o.content) && isStr(o.mimeType) ? o : null;
};
var validateBotsGet = (p) => {
  const o = fields(p);
  return o && isStr(o.id) ? o : null;
};
var validateBotsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.name) && isStr(o.agent) && optStr(o.workspace) && (o.avatar === undefined || isBotAvatarWriteConfig(o.avatar)) && optStr(o.role) && optStr(o.instructions) && optStr(o.model) && optStr(o.effort) && optStr(o.executionInstanceId) && optBool(o.enabled) ? o : null;
};
var validateBotsUpdate = (p) => {
  const o = fields(p);
  return o && isStr(o.id) && optStr(o.name) && (o.avatar === undefined || o.avatar === null || isBotAvatarWriteConfig(o.avatar)) && optStrOrNull(o.role) && optStrOrNull(o.instructions) && optStr(o.agent) && optStr(o.workspace) && optBool(o.dedicatedWorkspace) && optStrOrNull(o.model) && optStrOrNull(o.effort) && optStrOrNull(o.executionInstanceId) && optBoolOrNull(o.enabled) ? o : null;
};
var validateBotsDelete = (p) => {
  const o = fields(p);
  return o && isStr(o.id) ? o : null;
};
var validateBotsRemovePreview = (p) => {
  const o = fields(p);
  return o && isStr(o.id) ? o : null;
};
var validateBotsRemove = (p) => {
  const o = fields(p);
  return o && isStr(o.id) && isBoundedStr(o.requestId, 128) && isBoundedStr(o.previewRevision, 64) && (o.clearDirectHistory === undefined || o.clearDirectHistory === true || o.clearDirectHistory === false) && (o.releaseDirectBindings === undefined || o.releaseDirectBindings === true || o.releaseDirectBindings === false) && (o.deleteDedicatedWorkspace === undefined || o.deleteDedicatedWorkspace === true || o.deleteDedicatedWorkspace === false) ? o : null;
};
var validateLifecycleOperationsGet = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.id, 220) ? o : null;
};
var validateConversationsList = (p) => {
  const o = fields(p);
  return o && optStr(o.botId) ? o : null;
};
var validateConversationsGet = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) ? o : null;
};
var validateTopicsList = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) ? o : null;
};
var validateTopicsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) && isStr(o.title) && validMemberConcurrency(o.maxConcurrentMemberTurns) ? o : null;
};
var validateTopicRef = (o) => !!o && isStr(o.conversationId) && isStr(o.topicId);
var validateConversationCompletionsGet = (p) => {
  const o = fields(p);
  return o && validateTopicRef(o) && isBoundedStr(o.conversationId, 128) && isBoundedStr(o.topicId, 128) && (o.query === undefined || typeof o.query === "string" && o.query.length <= 128) && (o.cursor === undefined || typeof o.cursor === "number" && Number.isSafeInteger(o.cursor) && o.cursor >= 0) && Object.keys(o).every((k) => ["conversationId", "topicId", "query", "cursor"].includes(k)) ? o : null;
};
var validateTopicsUpdate = (p) => {
  const o = fields(p);
  return o && validateTopicRef(o) && isBoundedStr(o.title, 200) ? o : null;
};
var validateTopicsArchive = (p) => {
  const o = fields(p);
  return validateTopicRef(o) ? o : null;
};
var validateTopicsRestore = (p) => {
  const o = fields(p);
  return validateTopicRef(o) ? o : null;
};
var validateTopicsTeardown = (p) => {
  const o = fields(p);
  return o && validateTopicRef(o) && isBoundedStr(o.requestId, 128) && (o.releaseBindings === undefined || o.releaseBindings === true || o.releaseBindings === false) ? o : null;
};
var validateTopicsClear = (p) => {
  const o = fields(p);
  return o && validateTopicRef(o) && isBoundedStr(o.requestId, 128) && o.confirm === true && (o.releaseBindings === undefined || o.releaseBindings === true || o.releaseBindings === false) ? o : null;
};
var validateTopicsPreview = (p) => {
  const o = fields(p);
  return validateTopicRef(o) ? o : null;
};
var validateTopicsSwitchSet = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, { conversationId: true, topicId: true, target: true, targetInstanceId: true, reason: true })) {
    return null;
  }
  return validateTopicRef(o) && optStr(o.reason) && optStr(o.targetInstanceId) && consistentTargetInstance(o) && validSwitchTarget2(o.target) ? o : null;
};
var validateTopicsSwitchCancel = (p) => {
  const o = fields(p);
  if (!o || isArr(o) || !hasOnlyKeys(o, { conversationId: true, topicId: true, controlRevision: true, expectedRevision: true })) {
    return null;
  }
  return validateTopicRef(o) && (o.controlRevision === undefined || switchRevision(o.controlRevision)) && (o.expectedRevision === undefined || switchRevision(o.expectedRevision)) ? o : null;
};
var validMemberConcurrency = (v) => v === undefined || typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 64;
var isCreateIsolation = (v) => v === "shared" || v === "shared-single-writer" || v === "worktree-per-member";
var isGroupWorkspaceMode = (v) => v === undefined || v === "shared" || v === "per-member";
var isHandoffMemory = (v) => v === undefined || v === "off" || v === "summary";
var validateGroupsCreate = (p) => {
  const o = fields(p);
  return o && isStr(o.title) && isStrArr(o.botIds) && (o.description === undefined || isStr(o.description)) && (o.leadBotId === undefined || isStr(o.leadBotId)) && (o.defaultRouting === undefined || o.defaultRouting === "lead" || o.defaultRouting === "automatic") && isGroupWorkspaceMode(o.workspaceMode) && isHandoffMemory(o.handoffMemory) && (o.publicMemoryProjection === undefined || o.publicMemoryProjection === "on" || o.publicMemoryProjection === "off") ? o : null;
};
var validateGroupsUpdate = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.id))
    return null;
  if (o.title !== undefined && !isStr(o.title))
    return null;
  if (o.description !== undefined && o.description !== null && !isStr(o.description))
    return null;
  if (o.botIds !== undefined && !isStrArr(o.botIds))
    return null;
  if (o.leadBotId !== undefined && o.leadBotId !== null && !isStr(o.leadBotId))
    return null;
  if (o.publicMemoryProjection !== undefined && o.publicMemoryProjection !== "on" && o.publicMemoryProjection !== "off")
    return null;
  if (o.defaultRouting !== undefined && o.defaultRouting !== "lead" && o.defaultRouting !== "automatic")
    return null;
  if (o.workspaceMode !== undefined)
    return null;
  if (!isHandoffMemory(o.handoffMemory))
    return null;
  return o;
};
var validateGroupsDelete = (p) => {
  const o = fields(p);
  return o && isStr(o.id) ? o : null;
};
var validateGroupsGet = (p) => {
  const o = fields(p);
  return o && isStr(o.id) ? o : null;
};
var validateGroupsList = (p) => {
  if (p !== undefined && !isObj(p))
    return null;
  return {};
};
var validateGroupTopicsCreate = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.conversationId) || !isStr(o.title) || !validMemberConcurrency(o.maxConcurrentMemberTurns))
    return null;
  const t = o.target;
  if (t === undefined) {
    return o;
  }
  if (!isObj(t) || !isStr(t.workspace) || t.cwd !== undefined && !isStr(t.cwd) || !isCreateIsolation(t.isolation)) {
    return null;
  }
  return o;
};
var validateGroupTopicsArchive = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) && isStr(o.topicId) ? o : null;
};
var validateGroupTopicsTeardown = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) && isStr(o.topicId) ? o : null;
};
var validateGroupTopicsFork = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.conversationId) || !isStr(o.sourceTopicId) || !isStr(o.targetTopicId) || !isStr(o.requestId)) {
    return null;
  }
  if (o.title !== undefined && !isStr(o.title))
    return null;
  const point = o.sourcePoint;
  if (point !== undefined && !(isObj(point) && (point.type === "latest_stable" || point.type === "run" && isStr(point.runId) || point.type === "message" && isStr(point.messageId)))) {
    return null;
  }
  return o;
};
var validateDirectTopicsFork = validateGroupTopicsFork;
var validateGroupTopicsSetIsolation = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) && isStr(o.topicId) && isCreateIsolation(o.isolation) ? o : null;
};
var MAX_CONVERSATION_ATTACHMENTS = 5;
var MAX_PROMPT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
function validPromptAttachments(media) {
  if (!Array.isArray(media) || media.length > MAX_CONVERSATION_ATTACHMENTS)
    return false;
  return media.every((entry) => {
    const ref = fields(entry);
    return !!ref && isBoundedStr(ref.id, 1024) && isBoundedStr(ref.filePath, 4096) && isBoundedStr(ref.fileName, 1024) && isBoundedStr(ref.mimeType, 256) && isNonNegInt(ref.size) && ref.size <= MAX_PROMPT_ATTACHMENT_BYTES && (ref.kind === "image" || ref.kind === "file") && (ref.previewUrl === undefined || typeof ref.previewUrl === "string" && ref.previewUrl.length <= 256 * 1024);
  });
}
var isConversationTarget = (v) => {
  if (!isObj(v))
    return false;
  const hasBotId = "botId" in v;
  const hasMode = "mode" in v;
  const hasBotIds = "botIds" in v;
  const hasDiscriminant = hasBotId || hasMode || hasBotIds;
  if (!hasDiscriminant)
    return false;
  const mixed = hasBotId && (hasMode || hasBotIds) || hasMode && hasBotIds && v.mode !== "members" && v.mode !== "roundtable";
  if (mixed)
    return false;
  if ("rounds" in v && v.mode !== "roundtable")
    return false;
  if (hasBotId) {
    const botId = v.botId;
    return typeof botId === "string" && botId.length > 0 && botId.length <= MAX_BOT_ID_LENGTH;
  }
  if (v.mode === "members") {
    return Array.isArray(v.botIds) && v.botIds.length > 0 && v.botIds.length <= MAX_GROUP_TARGET_MEMBERS && new Set(v.botIds).size === v.botIds.length && v.botIds.every((id) => isStr(id) && id.length > 0 && id.length <= MAX_BOT_ID_LENGTH);
  }
  if (v.mode === "roundtable") {
    return Array.isArray(v.botIds) && v.botIds.length >= 2 && v.botIds.length <= MAX_ROUNDTABLE_MEMBER_TURNS && new Set(v.botIds).size === v.botIds.length && v.botIds.every((id) => isStr(id) && id.length > 0 && id.length <= MAX_BOT_ID_LENGTH) && (v.rounds === undefined || typeof v.rounds === "number" && Number.isInteger(v.rounds) && v.rounds >= 1 && v.rounds <= MAX_ROUNDTABLE_ROUNDS) && v.botIds.length * (v.rounds === undefined ? 1 : v.rounds) <= MAX_ROUNDTABLE_MEMBER_TURNS;
  }
  return v.mode === "everyone" || v.mode === "automatic";
};
var validateConversationPrompt = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.conversationId) || !isStr(o.topicId) || !isStr(o.requestId) || !isStr(o.text)) {
    return null;
  }
  if (o.agentMentions !== undefined && !validAgentMentions(o.text, o.agentMentions))
    return null;
  if (o.target !== undefined && !isConversationTarget(o.target)) {
    return null;
  }
  if (o.media !== undefined && !validPromptAttachments(o.media))
    return null;
  return o;
};
var validateConversationBinding = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.chatKey, 2048) && isBoundedStr(o.conversationId, 2048) && (o.topicId === undefined || isBoundedStr(o.topicId, 2048)) ? {
    chatKey: o.chatKey,
    conversationId: o.conversationId,
    ...o.topicId !== undefined ? { topicId: o.topicId } : {}
  } : null;
};
var validateConversationPolicyPrompt = (p) => {
  const o = fields(p);
  if (!o || !validateConversationPrompt(p) || !Array.isArray(o.memberPolicies) || o.memberPolicies.length < 1 || o.memberPolicies.length > MAX_GROUP_TARGET_MEMBERS)
    return null;
  const ids = new Set;
  for (const entry of o.memberPolicies) {
    const policy = fields(entry);
    if (!policy || Object.keys(policy).length !== 2 || !isBoundedStr(policy.botId, MAX_BOT_ID_LENGTH) || ids.has(policy.botId) || policy.filesystem !== "read-only" && policy.filesystem !== "read-write")
      return null;
    ids.add(policy.botId);
  }
  if (o.effectProvenance !== undefined || o.trustedReadOnly !== undefined || o.effect !== undefined)
    return null;
  return o;
};
var validateConversationBindingDelete = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.chatKey, 2048) ? { chatKey: o.chatKey } : null;
};
var validateConversationBindingsList = (p) => fields(p) ? {} : null;
var validateConversationHistory = (p) => {
  const o = fields(p);
  if (!o)
    return null;
  const directionOk = o.direction === undefined || o.direction === "oldest-first" || o.direction === "newest-first";
  const cursorAndDirection = directionOk && o.direction !== undefined && (o.afterSeq !== undefined || o.beforeSeq !== undefined);
  if (cursorAndDirection)
    return null;
  return isStr(o.conversationId) && isStr(o.topicId) && optNum(o.afterSeq) && optNum(o.beforeSeq) && optNum(o.limit) && directionOk ? o : null;
};
var validateConversationTimeline = (p) => {
  const o = fields(p);
  if (!o)
    return null;
  const directionOk = o.direction === undefined || o.direction === "oldest-first" || o.direction === "newest-first";
  const cursorAndDirection = directionOk && o.direction !== undefined && (o.afterSeq !== undefined || o.beforeSeq !== undefined);
  if (cursorAndDirection)
    return null;
  return isStr(o.conversationId) && isStr(o.topicId) && optNum(o.afterSeq) && optNum(o.beforeSeq) && optNum(o.limit) && directionOk ? o : null;
};
var validateRunsGet = (p) => {
  const o = fields(p);
  return o && isStr(o.runId) ? o : null;
};
var traceProductId = (v) => typeof v === "string" && v.length > 0 && v.length <= 128;
var traceInteger = (v, min, max = Number.MAX_SAFE_INTEGER) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
var validateRunsDetailsBatch = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).some((k) => !["conversationId", "topicId", "runIds", "roundtableV1"].includes(k)))
    return null;
  return traceProductId(o.conversationId) && traceProductId(o.topicId) && (o.roundtableV1 === undefined || typeof o.roundtableV1 === "boolean") && Array.isArray(o.runIds) && o.runIds.length >= 1 && o.runIds.length <= 50 && o.runIds.every(traceProductId) && new Set(o.runIds).size === o.runIds.length ? o : null;
};
var validateRunsTraceGet = (p) => {
  const o = fields(p);
  if (!o || Object.keys(o).some((k) => !["conversationId", "topicId", "runId", "memberTurnId", "attempt", "afterSeq", "limit"].includes(k)))
    return null;
  return traceProductId(o.conversationId) && traceProductId(o.topicId) && traceProductId(o.runId) && traceProductId(o.memberTurnId) && traceInteger(o.attempt, 1) && (o.afterSeq === undefined || traceInteger(o.afterSeq, 0)) && (o.limit === undefined || traceInteger(o.limit, 1, 200)) ? o : null;
};
var validateConversationWorktree = (p) => {
  const o = fields(p);
  if (!o || !isStr(o.runId) || !o.runId || !isStr(o.action))
    return null;
  const keys = o.action === "preview" ? ["action", "runId", "botIds"] : o.action === "integrate" ? ["action", "runId", "requestId", "previewId", "snapshotUncommitted"] : ["action", "runId"];
  if (Object.keys(o).some((k) => !keys.includes(k)))
    return null;
  if (o.action === "preview")
    return Array.isArray(o.botIds) && o.botIds.every((v) => typeof v === "string" && !!v) && o.botIds.length > 0 && o.botIds.length <= 128 && new Set(o.botIds).size === o.botIds.length ? o : null;
  if (o.action === "integrate")
    return typeof o.requestId === "string" && !!o.requestId && o.requestId.length <= 128 && typeof o.previewId === "string" && !!o.previewId && o.snapshotUncommitted === true ? o : null;
  return ["continue", "recover", "abandon", "cleanup"].includes(o.action) ? o : null;
};
var validateRunsList = (p) => {
  const o = fields(p);
  return o && isStr(o.conversationId) && isStr(o.topicId) && optNum(o.limit) ? o : null;
};
var validateRunsCancel = (p) => {
  const o = fields(p);
  return o && isStr(o.runId) ? o : null;
};
var validateRunsCancelMember = (p) => {
  const o = fields(p);
  if (!o || !hasOnlyKeys(o, { runId: true, memberTurnId: true }))
    return null;
  return traceProductId(o.runId) && traceProductId(o.memberTurnId) ? o : null;
};
var controlRevision = (v) => traceInteger(v, 0);
var validateRunsPause = (p) => {
  const o = fields(p);
  if (!o || !hasOnlyKeys(o, { runId: true, requestId: true, controlRevision: true, reason: true }))
    return null;
  return traceProductId(o.runId) && traceProductId(o.requestId) && controlRevision(o.controlRevision) && (o.reason === undefined || typeof o.reason === "string" && o.reason.length > 0 && o.reason.length <= 128) ? o : null;
};
var validateRunsResume = (p) => {
  const o = fields(p);
  if (!o || !hasOnlyKeys(o, { runId: true, requestId: true, controlRevision: true }))
    return null;
  return traceProductId(o.runId) && traceProductId(o.requestId) && controlRevision(o.controlRevision) ? o : null;
};
var validateRunsAbandon = (p) => {
  const o = fields(p);
  if (!o || !hasOnlyKeys(o, { runId: true }))
    return null;
  return traceProductId(o.runId) ? o : null;
};
var optObj = (v) => v === undefined || isObj(v);
var isTimestamp = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
var INTERACTION_KINDS = ["permission", "elicitation"];
var INTERACTION_ACTIONS = [
  "accept",
  "decline",
  "cancel",
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always"
];
var FIELD_KINDS = ["text", "single-select", "number", "boolean", "multi-select"];
var INTERACTION_WIRE_LIMITS = {
  maxFieldKey: 128,
  maxTitle: 256,
  maxDescription: 1000,
  maxFields: 20,
  maxOptions: 100,
  maxOptionText: 256,
  maxDefaultText: 256,
  maxPattern: 512,
  maxFormat: 64,
  maxSchemaDescription: 1000,
  maxMessage: 8000
};
function validInteractionField2(v) {
  if (!isObj(v))
    return false;
  const kind = v.kind;
  if (typeof kind !== "string" || !FIELD_KINDS.includes(kind))
    return false;
  if (!isBoundedStr(v.key, INTERACTION_WIRE_LIMITS.maxFieldKey))
    return false;
  if (!isBoundedStr(v.title, INTERACTION_WIRE_LIMITS.maxTitle))
    return false;
  if (typeof v.required !== "boolean")
    return false;
  if (!optStrOrNull(v.description))
    return false;
  if (typeof v.description === "string" && v.description.length > INTERACTION_WIRE_LIMITS.maxDescription) {
    return false;
  }
  if (!optNum(v.minItems) || !optNum(v.maxItems))
    return false;
  if (!optNum(v.minLength) || !optNum(v.maxLength))
    return false;
  if (v.format !== undefined && !isBoundedStr(v.format, INTERACTION_WIRE_LIMITS.maxFormat))
    return false;
  if (v.pattern !== undefined && !isBoundedStr(v.pattern, INTERACTION_WIRE_LIMITS.maxPattern))
    return false;
  if (!optBoolOrNull(v.integer))
    return false;
  if (!optNum(v.minimum) || !optNum(v.maximum))
    return false;
  const isSelect = kind === "single-select" || kind === "multi-select";
  if (isSelect) {
    const options = v.options;
    if (!Array.isArray(options) || options.length === 0 || options.length > INTERACTION_WIRE_LIMITS.maxOptions) {
      return false;
    }
    for (const option of options) {
      if (!isObj(option))
        return false;
      if (!isBoundedStr(option.value, INTERACTION_WIRE_LIMITS.maxOptionText))
        return false;
      if (!isBoundedStr(option.label, INTERACTION_WIRE_LIMITS.maxOptionText))
        return false;
      if (!optStrOrNull(option.description))
        return false;
      if (typeof option.description === "string" && option.description.length > INTERACTION_WIRE_LIMITS.maxDescription) {
        return false;
      }
    }
  } else if (v.options !== undefined) {
    return false;
  }
  if (v.defaultValue !== undefined) {
    const d = v.defaultValue;
    const scalar = typeof d === "string" || typeof d === "number" || typeof d === "boolean";
    const items = Array.isArray(d) ? d : null;
    const legalArray = items !== null && items.every((item) => typeof item === "string");
    if (!scalar && !legalArray)
      return false;
    if (typeof d === "string" && d.length > INTERACTION_WIRE_LIMITS.maxDefaultText)
      return false;
    if (legalArray && items.some((item) => item.length > INTERACTION_WIRE_LIMITS.maxDefaultText)) {
      return false;
    }
  }
  return true;
}
var validateInteractionRequest = (p) => {
  const o = fields(p);
  if (!o)
    return null;
  if (!isBoundedStr(o.requestId, 128))
    return null;
  const kind = o.kind;
  if (typeof kind !== "string" || !INTERACTION_KINDS.includes(kind))
    return null;
  if (!isTimestamp(o.expiresAt))
    return null;
  if (o.sessionAlias !== undefined && !isBoundedStr(o.sessionAlias, 200))
    return null;
  if (!optObj(o.conversation))
    return null;
  if (o.conversation !== undefined) {
    const c = o.conversation;
    if (!isBoundedStr(c.conversationId, 128) || c.conversationId === "")
      return null;
    if (!isBoundedStr(c.topicId, 128) || c.topicId === "")
      return null;
    if (!optProductId(c.botId))
      return null;
    if (!optProductId(c.runId))
      return null;
    if (!optProductId(c.memberTurnId))
      return null;
    if (!optProductId(c.promptRequestId))
      return null;
    if (c.attempt !== undefined && !traceInteger(c.attempt, 1))
      return null;
    if (!optProductId(c.sourceTurnId))
      return null;
    for (const value of Object.values(c)) {
      if (typeof value === "string" && value.startsWith("brt_"))
        return null;
    }
  }
  if (kind === "elicitation") {
    const e = o.elicitation;
    if (!isObj(e))
      return null;
    const elicitation = e;
    if (elicitation.mode !== "form")
      return null;
    if (!optStrOrNull(elicitation.message))
      return null;
    if (typeof elicitation.message === "string" && elicitation.message.length > INTERACTION_WIRE_LIMITS.maxMessage) {
      return null;
    }
    if (!optStrOrNull(elicitation.schemaTitle))
      return null;
    if (typeof elicitation.schemaTitle === "string" && elicitation.schemaTitle.length > INTERACTION_WIRE_LIMITS.maxTitle) {
      return null;
    }
    if (!optStrOrNull(elicitation.schemaDescription))
      return null;
    if (typeof elicitation.schemaDescription === "string" && elicitation.schemaDescription.length > INTERACTION_WIRE_LIMITS.maxSchemaDescription) {
      return null;
    }
    if (!isObj(elicitation.agent))
      return null;
    const agent = elicitation.agent;
    if (!isBoundedStr(agent.name, 200) || agent.name === "")
      return null;
    if (!optStrOrNull(agent.sessionAlias))
      return null;
    const fieldsValue = elicitation.fields;
    if (!Array.isArray(fieldsValue))
      return null;
    if (fieldsValue.length > INTERACTION_WIRE_LIMITS.maxFields)
      return null;
    if (!fieldsValue.every(validInteractionField2))
      return null;
    if (o.permission !== undefined)
      return null;
    return o;
  }
  const perm = o.permission;
  if (!isObj(perm))
    return null;
  const permission = perm;
  if (!optStrOrNull(permission.title))
    return null;
  if (!optStrOrNull(permission.kind))
    return null;
  if (!optStrOrNull(permission.summary))
    return null;
  if (!isStrArr(permission.availableOutcomes))
    return null;
  if (o.elicitation !== undefined)
    return null;
  return o;
};
var validateInteractionResponse = (p) => {
  const o = fields(p);
  if (!o)
    return null;
  if (!isBoundedStr(o.requestId, 128))
    return null;
  const kind = o.kind;
  if (typeof kind !== "string" || !INTERACTION_KINDS.includes(kind))
    return null;
  const action = o.action;
  if (typeof action !== "string" || !INTERACTION_ACTIONS.includes(action))
    return null;
  if (o.responderId !== undefined || o.senderId !== undefined || o.userId !== undefined)
    return null;
  if (action === "accept") {
    if (o.content === null || o.content === undefined) {
      return o;
    }
    if (!isObj(o.content))
      return null;
    for (const value of Object.values(o.content)) {
      const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
      const array = isStrArr(value);
      if (!scalar && !array)
        return null;
      if (typeof value === "string" && value.length > 8000)
        return null;
    }
    return o;
  }
  if (o.content !== undefined && o.content !== null)
    return null;
  return o;
};
var validateInteractionWithdraw = (p) => {
  const o = fields(p);
  if (!o)
    return null;
  if (!isBoundedStr(o.requestId, 128))
    return null;
  return o;
};
var CONTROL_PAYLOAD_VALIDATORS = {
  [MSG.sessionsList]: validateSessionsList,
  [MSG.sessionsCreate]: validateSessionsCreate,
  [MSG.sessionsNativeList]: validateSessionsNativeList,
  [MSG.sessionsHistory]: validateSessionsHistory,
  [MSG.sessionsRemove]: validateSessionsRemove,
  [MSG.sessionsClear]: validateSessionsClear,
  [MSG.sessionSwitchSet]: validateSessionSwitchSet,
  [MSG.sessionSwitchCancel]: validateSessionSwitchCancel,
  [MSG.sessionsArchive]: validateSessionsArchive,
  [MSG.sessionsUnarchive]: validateSessionsUnarchive,
  [MSG.sessionsRename]: validateSessionsRename,
  [MSG.sessionsFork]: validateSessionsFork,
  [MSG.workspacesCreate]: validateWorkspacesCreate,
  [MSG.agentsCreate]: validateAgentsCreate,
  [MSG.agentsRemove]: validateAgentsRemove,
  [MSG.workspacesRemove]: validateWorkspacesRemove,
  [MSG.prompt]: validatePrompt,
  [MSG.promptCancel]: validatePromptCancel,
  [MSG.queueCancel]: validateQueueCancel,
  [MSG.commandExecute]: validateCommandExecute,
  [MSG.scheduledList]: validateScheduledList,
  [MSG.scheduledCreate]: validateScheduledCreate,
  [MSG.scheduledCancel]: validateScheduledCancel,
  [MSG.orchestrationGet]: validateOrchestrationGet,
  [MSG.orchestrationCancel]: validateOrchestrationCancel,
  [MSG.fsList]: validateFsList,
  [MSG.fsBrowse]: validateFsBrowse,
  [MSG.fsRead]: validateFsRead,
  [MSG.fsDiff]: validateFsDiff,
  [MSG.fsSearch]: validateFsSearch,
  [MSG.fsCreate]: validateFsCreate,
  [MSG.fsRename]: validateFsRename,
  [MSG.fsDelete]: validateFsDelete,
  [MSG.fsCopy]: validateFsCopy,
  [MSG.fsDownload]: validateFsDownload,
  [MSG.fsWrite]: validateFsWrite,
  [MSG.gitStatus]: validateGitStatus,
  [MSG.gitStage]: validateGitPaths,
  [MSG.gitUnstage]: validateGitPaths,
  [MSG.gitUntrack]: validateGitPaths,
  [MSG.gitDiscard]: validateGitPaths,
  [MSG.gitCommit]: validateGitCommit,
  [MSG.gitFetch]: validateGitFetch,
  [MSG.gitPull]: validateGitPull,
  [MSG.gitPush]: validateGitPush,
  [MSG.gitCheckout]: validateGitCheckout,
  [MSG.gitWorktreeCreate]: validateGitWorktreeCreate,
  [MSG.sessionModelGet]: validateSessionModelGet,
  [MSG.agentsList]: validateAgentsList,
  [MSG.agentsCapabilitiesGet]: validateAgentsCapabilitiesGet,
  [MSG.conversationCompletionsGet]: validateConversationCompletionsGet,
  [MSG.conversationRouterGet]: validateConversationRouterGet,
  [MSG.conversationRouterSet]: validateConversationRouterSet,
  [MSG.conversationRouterUpdate]: validateConversationRouterUpdate,
  [MSG.jevGet]: validateJevGet,
  [MSG.jevUpdate]: validateJevUpdate,
  [MSG.jevTest]: validateJevTest,
  [MSG.sessionModelSet]: validateSessionModelSet,
  [MSG.sessionEffortGet]: validateSessionEffortGet,
  [MSG.sessionEffortSet]: validateSessionEffortSet,
  [MSG.terminalCreate]: validateTerminalCreate,
  [MSG.terminalAttach]: validateTerminalAttach,
  [MSG.terminalOpen]: validateTerminalOpen,
  [MSG.terminalTakeControl]: validateTerminalTakeControl,
  [MSG.terminalResync]: validateTerminalResync,
  [MSG.terminalTerminate]: validateTerminalTerminate,
  [MSG.terminalSettingsGet]: validateTerminalSettingsGet,
  [MSG.terminalSettingsUpdate]: validateTerminalSettingsUpdate,
  [MSG.filesSettingsGet]: validateFilesSettingsGet,
  [MSG.filesSettingsUpdate]: validateFilesSettingsUpdate,
  [MSG.desktopPrepare]: validateDesktopPrepare,
  [MSG.upload]: validateUpload,
  [MSG.botsGet]: validateBotsGet,
  [MSG.botsCreate]: validateBotsCreate,
  [MSG.botsUpdate]: validateBotsUpdate,
  [MSG.botsDelete]: validateBotsDelete,
  [MSG.botsRemovePreview]: validateBotsRemovePreview,
  [MSG.botsRemove]: validateBotsRemove,
  [MSG.lifecycleOperationsGet]: validateLifecycleOperationsGet,
  [MSG.conversationsList]: validateConversationsList,
  [MSG.conversationsGet]: validateConversationsGet,
  [MSG.topicsList]: validateTopicsList,
  [MSG.topicsCreate]: validateTopicsCreate,
  [MSG.topicsUpdate]: validateTopicsUpdate,
  [MSG.topicsArchive]: validateTopicsArchive,
  [MSG.topicsRestore]: validateTopicsRestore,
  [MSG.topicsTeardown]: validateTopicsTeardown,
  [MSG.topicsClear]: validateTopicsClear,
  [MSG.topicsPreview]: validateTopicsPreview,
  [MSG.topicsSwitchSet]: validateTopicsSwitchSet,
  [MSG.topicsSwitchCancel]: validateTopicsSwitchCancel,
  [MSG.groupsCreate]: validateGroupsCreate,
  [MSG.groupsUpdate]: validateGroupsUpdate,
  [MSG.groupsDelete]: validateGroupsDelete,
  [MSG.groupsGet]: validateGroupsGet,
  [MSG.groupsList]: validateGroupsList,
  [MSG.groupTopicsCreate]: validateGroupTopicsCreate,
  [MSG.groupTopicsSetIsolation]: validateGroupTopicsSetIsolation,
  [MSG.groupTopicsArchive]: validateGroupTopicsArchive,
  [MSG.groupTopicsTeardown]: validateGroupTopicsTeardown,
  [MSG.groupTopicsFork]: validateGroupTopicsFork,
  [MSG.directTopicsFork]: validateDirectTopicsFork,
  [MSG.conversationPrompt]: validateConversationPrompt,
  [MSG.conversationPromptWithPolicy]: validateConversationPolicyPrompt,
  [MSG.conversationWorktree]: validateConversationWorktree,
  [MSG.conversationBindingsList]: validateConversationBindingsList,
  [MSG.conversationBindingsSet]: validateConversationBinding,
  [MSG.conversationBindingsDelete]: validateConversationBindingDelete,
  [MSG.conversationHistory]: validateConversationHistory,
  [MSG.conversationTimeline]: validateConversationTimeline,
  [MSG.runsGet]: validateRunsGet,
  [MSG.runsDetailsBatch]: validateRunsDetailsBatch,
  [MSG.runsTraceGet]: validateRunsTraceGet,
  [MSG.runsList]: validateRunsList,
  [MSG.runsCancel]: validateRunsCancel,
  [MSG.runsCancelMember]: validateRunsCancelMember,
  [MSG.runsPause]: validateRunsPause,
  [MSG.runsResume]: validateRunsResume,
  [MSG.runsAbandon]: validateRunsAbandon,
  [MSG.interactionRequest]: validateInteractionRequest,
  [MSG.interactionRespond]: validateInteractionResponse,
  [MSG.interactionWithdraw]: validateInteractionWithdraw
};
function parseControlPayload(type, payload) {
  const validate = CONTROL_PAYLOAD_VALIDATORS[type];
  return validate(payload);
}
function expectedRebaseChunkCount2(totalBytes) {
  return totalBytes === 0 ? 0 : Math.ceil(totalBytes / TERMINAL_REBASE_CHUNK_BYTES);
}
function validTerminalViewerEventInner(event) {
  if (!isObj(event) || typeof event.kind !== "string")
    return false;
  switch (event.kind) {
    case "terminal-rebase-start":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.nextSequence) && isIntInRange(event.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(event.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && typeof event.alternate === "boolean" && isIntInRange(event.totalBytes, 0, MAX_TERMINAL_REBASE_TOTAL_BYTES) && isNonNegInt(event.chunkCount) && event.chunkCount === expectedRebaseChunkCount2(event.totalBytes);
    case "terminal-rebase-chunk":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.index) && parseCanonicalBase64(event.dataBase64, TERMINAL_REBASE_CHUNK_BYTES) !== null;
    case "terminal-rebase-end":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch);
    case "terminal-bytes":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isNonNegInt(event.epoch) && isNonNegInt(event.sequence) && parseCanonicalBase64(event.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null;
    case "terminal-role-changed":
      return isBoundedStr(event.terminalId, MAX_TERMINAL_ID_LENGTH) && (event.role === "controller" || event.role === "spectator") && isNonNegInt(event.viewerCount);
    case "terminal-request-failed":
      return optStr(event.requestId) && (event.requestId === undefined || isBoundedStr(event.requestId, 128)) && isBoundedStr(event.code, 128) && typeof event.message === "string" && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-recovery-failed":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(event.code, 128) && typeof event.message === "string" && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    default:
      return false;
  }
}
var validateTerminalStreamStart = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? o : null;
};
var validateTerminalInputEvent = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && parseCanonicalBase64(o.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null && o.terminalId === undefined && o.data === undefined ? o : null;
};
var validateTerminalResizeEvent = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isIntInRange(o.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS) && isIntInRange(o.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS) && o.terminalId === undefined ? o : null;
};
var validateTerminalHeartbeat = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? o : null;
};
var validateTerminalDetach = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) ? o : null;
};
var validateTerminalViewerEvent = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH) && isBoundedStr(o.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH) && validTerminalViewerEventInner(o.event) ? o : null;
};
var validateTerminalResourceExit = (p) => {
  const o = fields(p);
  return o && isBoundedStr(o.terminalId, MAX_TERMINAL_ID_LENGTH) && isBoundedStr(o.generation, MAX_TERMINAL_GENERATION_LENGTH) && isBoundedStr(o.reason, 128) && optNum(o.code) && (o.code === undefined || Number.isInteger(o.code)) ? o : null;
};
var TERMINAL_EVENT_PAYLOAD_VALIDATORS = {
  [MSG.terminalStreamStart]: validateTerminalStreamStart,
  [MSG.terminalInput]: validateTerminalInputEvent,
  [MSG.terminalResize]: validateTerminalResizeEvent,
  [MSG.terminalHeartbeat]: validateTerminalHeartbeat,
  [MSG.terminalDetach]: validateTerminalDetach,
  [MSG.terminalViewerEvent]: validateTerminalViewerEvent,
  [MSG.terminalResourceExit]: validateTerminalResourceExit
};
function parseTerminalEventPayload(type, payload) {
  const validate = TERMINAL_EVENT_PAYLOAD_VALIDATORS[type];
  return validate(payload);
}
var DESKTOP_EVENT_PAYLOAD_VALIDATORS = {
  [MSG.desktopCancel]: validateDesktopCancelEvent
};
function parseDesktopEventPayload(type, payload) {
  const validate = DESKTOP_EVENT_PAYLOAD_VALIDATORS[type];
  return validate(payload);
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
  availableOutcomes: true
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
var validatePrompt2 = (value) => {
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
var validateAgentsList2 = (value) => {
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
  [MSG.remoteSessionPrompt]: validatePrompt2,
  [MSG.remoteSessionCancel]: validateCancel,
  [MSG.remoteSessionClose]: validateClose,
  [MSG.remoteSessionSetModel]: validateSetModel,
  [MSG.remoteSessionSetEffort]: validateSetEffort,
  [MSG.remoteModelCatalogRead]: validateCatalog,
  [MSG.remoteAgentsList]: validateAgentsList2,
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
// packages/relay-protocol/src/agent-capability.ts
var REASON_CODES = new Set([
  "adapter-cannot-enumerate",
  "probe-unavailable",
  "unauthenticated",
  "discovery-available",
  "timeout",
  "transport",
  "invalid-context",
  "cleanup",
  "stale-response"
]);
var FETCH_SOURCES = new Set(["runtime", "cache", "session", "probe"]);
function classifySelection(input) {
  const selected = normalizeOptional(input.selectedModelId);
  const applied = normalizeOptional(input.appliedModelId);
  const advertised = new Set(input.advertisedIds);
  if (!selected || selected.toLowerCase() === "default") {
    return applied ? { kind: "default", appliedModelId: applied } : { kind: "default" };
  }
  if (applied && applied === selected)
    return { kind: "in-effect", modelId: selected };
  if (applied && !advertised.has(selected)) {
    return { kind: "fell-back", selectedModelId: selected, appliedModelId: applied };
  }
  return {
    kind: "saved",
    modelId: selected,
    advertised: advertised.has(selected),
    ...applied ? { appliedModelId: applied } : {}
  };
}
function adapterModels(ids) {
  const seen = new Set;
  const models = [];
  for (const entry of ids) {
    const modelId = entry.modelId.trim();
    if (!modelId || seen.has(modelId))
      continue;
    seen.add(modelId);
    const name = entry.name?.trim();
    models.push({ modelId, name: name && name.length > 0 ? name : modelId, source: "adapter" });
  }
  return models;
}
function suggestionModels(ids) {
  const seen = new Set;
  const models = [];
  for (const raw of ids) {
    const modelId = raw.trim();
    if (!modelId || seen.has(modelId))
      continue;
    seen.add(modelId);
    models.push({ modelId, name: modelId, source: "suggestion" });
  }
  return models;
}
function knownEfforts(ids, current, forModelId) {
  const seen = new Set;
  const options = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id))
      continue;
    seen.add(id);
    options.push({ id, name: id, source: "adapter" });
  }
  const normalized = normalizeOptional(current);
  const scope = normalizeOptional(forModelId);
  return {
    status: "known",
    options,
    ...normalized && seen.has(normalized) ? { current: normalized } : {},
    ...scope ? { forModelId: scope } : {}
  };
}
function readyCapability(source, models, draft) {
  const adapter = adapterModels(models);
  const first = adapter[0];
  if (!first)
    throw new Error("ready capability requires at least one adapter model");
  const advertisedIds = adapter.map((model) => model.modelId);
  const appliedModelId = source === "runtime" ? normalizeOptional(draft.appliedModelId) : undefined;
  const selectedModelId = normalizeOptional(draft.selectedModelId);
  return {
    status: "ready",
    models: adapter,
    suggestions: suggestionModels(draft.suggestions ?? []).filter((model) => !advertisedIds.includes(model.modelId)),
    efforts: draft.efforts ?? { status: "unavailable" },
    fetchedAt: draft.fetchedAt,
    source,
    ...draft.reason ? { reason: { code: draft.reason.code, message: draft.reason.message } } : {},
    ...appliedModelId ? { appliedModelId } : {},
    ...draft.freshness ? { freshness: draft.freshness } : {},
    ...draft.refreshing !== undefined ? { refreshing: draft.refreshing } : {},
    ...draft.lastVerifiedAt ? { lastVerifiedAt: draft.lastVerifiedAt } : {},
    ...selectedModelId ? { selectedModelId } : {},
    ...normalizeOptional(draft.selectedEffort) ? { selectedEffort: draft.selectedEffort.trim() } : {},
    effect: classifySelection({ selectedModelId, appliedModelId, advertisedIds })
  };
}
function unsupportedCapability(reason, recovery, draft) {
  return {
    status: "unsupported",
    ...closedFailure(reason, recovery, draft)
  };
}
function needsSetupCapability(reason, recovery, draft) {
  return {
    status: "needs-setup",
    ...closedFailure(reason, recovery, draft)
  };
}
function emptyCapability(reason, recovery, draft) {
  assertReason(reason);
  if (!recovery.trim())
    throw new Error("capability empty requires a recovery hint");
  return {
    status: "empty",
    reason,
    recovery,
    fetchedAt: draft.fetchedAt,
    suggestions: suggestionModels(draft.suggestions ?? []),
    efforts: { status: "unavailable" }
  };
}
function errorCapability(reason, recovery, draft) {
  assertReason(reason);
  if (!recovery.trim())
    throw new Error("capability error requires a recovery hint");
  const selectedModelId = normalizeOptional(draft.selectedModelId);
  const selectedEffort = normalizeOptional(draft.selectedEffort);
  return {
    status: "error",
    reason,
    recovery,
    fetchedAt: draft.fetchedAt,
    ...selectedModelId ? { selectedModelId } : {},
    ...selectedEffort ? { selectedEffort } : {}
  };
}
var STALE_FETCHED_AT = "1970-01-01T00:00:00.000Z";
function parseAgentCapabilityState(value) {
  if (!isRecord2(value) || typeof value.status !== "string")
    return stale("capability response is missing a status");
  if (value.status === "ready")
    return parseReady(value);
  if (value.status === "unsupported" || value.status === "needs-setup")
    return parseClosed(value.status, value);
  if (value.status === "empty")
    return parseEmpty(value);
  if (value.status === "error")
    return parseError(value);
  return stale(`capability status "${value.status}" is not recognized`);
}
function parseReady(value) {
  if (!isFetchSource(value.source) || typeof value.fetchedAt !== "string")
    return stale("ready capability is missing source or fetchedAt");
  if (!Array.isArray(value.models) || value.models.length === 0)
    return stale("ready capability has no adapter models");
  const models = [];
  for (const entry of value.models) {
    if (!isRecord2(entry) || typeof entry.modelId !== "string" || entry.source !== "adapter") {
      return stale("ready capability contains a non-adapter model");
    }
    models.push({ modelId: entry.modelId, ...typeof entry.name === "string" ? { name: entry.name } : {} });
  }
  try {
    return readyCapability(value.source, models, {
      fetchedAt: value.fetchedAt,
      suggestions: stringIds(value.suggestions, "modelId"),
      selectedModelId: optionalString(value.selectedModelId),
      selectedEffort: optionalString(value.selectedEffort),
      appliedModelId: value.source === "runtime" ? optionalString(value.appliedModelId) : undefined,
      efforts: parseEfforts(value.efforts),
      reason: parseReason(value.reason),
      freshness: value.freshness === "fresh" || value.freshness === "stale" ? value.freshness : undefined,
      refreshing: typeof value.refreshing === "boolean" ? value.refreshing : undefined,
      lastVerifiedAt: optionalString(value.lastVerifiedAt)
    });
  } catch {
    return stale("ready capability could not be constructed");
  }
}
function parseClosed(status, value) {
  const reason = parseReason(value.reason);
  if (!reason || typeof value.recovery !== "string" || !value.recovery.trim() || typeof value.fetchedAt !== "string") {
    return stale(`${status} capability is missing a reason or recovery hint`);
  }
  const draft = {
    fetchedAt: value.fetchedAt,
    suggestions: stringIds(value.suggestions, "modelId"),
    selectedModelId: optionalString(value.selectedModelId),
    selectedEffort: optionalString(value.selectedEffort),
    efforts: parseEfforts(value.efforts)
  };
  return status === "unsupported" ? unsupportedCapability(reason, value.recovery, draft) : needsSetupCapability(reason, value.recovery, draft);
}
function parseEmpty(value) {
  const reason = parseReason(value.reason);
  if (!reason || typeof value.recovery !== "string" || !value.recovery.trim() || typeof value.fetchedAt !== "string") {
    return stale("empty capability is missing a reason or recovery hint");
  }
  try {
    return emptyCapability(reason, value.recovery, {
      fetchedAt: value.fetchedAt,
      suggestions: stringIds(value.suggestions, "modelId")
    });
  } catch {
    return stale("empty capability could not be constructed");
  }
}
function parseError(value) {
  const reason = parseReason(value.reason);
  if (!reason || typeof value.recovery !== "string" || !value.recovery.trim()) {
    return stale("error capability is missing a reason or recovery hint");
  }
  return errorCapability(reason, value.recovery, {
    fetchedAt: typeof value.fetchedAt === "string" ? value.fetchedAt : STALE_FETCHED_AT,
    selectedModelId: optionalString(value.selectedModelId),
    selectedEffort: optionalString(value.selectedEffort)
  });
}
function stale(message) {
  return errorCapability({ code: "stale-response", message }, "Reconnect a current connector, or fetch the model list again.", { fetchedAt: STALE_FETCHED_AT });
}
function closedFailure(reason, recovery, draft) {
  assertReason(reason);
  if (!recovery.trim())
    throw new Error("capability failure requires a recovery hint");
  const selectedModelId = normalizeOptional(draft.selectedModelId);
  const selectedEffort = normalizeOptional(draft.selectedEffort);
  const advertised = [];
  return {
    reason,
    recovery,
    fetchedAt: draft.fetchedAt,
    suggestions: suggestionModels(draft.suggestions ?? []),
    efforts: draft.efforts ?? { status: "unavailable" },
    ...selectedModelId ? { selectedModelId } : {},
    ...selectedEffort ? { selectedEffort } : {},
    effect: classifySelection({ selectedModelId, advertisedIds: advertised })
  };
}
function assertReason(reason) {
  if (!REASON_CODES.has(reason.code) || !reason.message.trim()) {
    throw new Error("capability reason requires a known code and a message");
  }
}
function parseReason(value) {
  if (!isRecord2(value) || typeof value.code !== "string" || typeof value.message !== "string")
    return;
  if (!REASON_CODES.has(value.code) || !value.message.trim())
    return;
  return { code: value.code, message: value.message };
}
function parseEfforts(value) {
  if (!isRecord2(value))
    return { status: "unavailable" };
  if (value.status === "unavailable")
    return { status: "unavailable" };
  if (value.status !== "known" || !Array.isArray(value.options))
    return { status: "unavailable" };
  if ("forModelId" in value) {
    if (typeof value.forModelId !== "string" || !value.forModelId.trim())
      return { status: "unavailable" };
  }
  const ids = [];
  for (const option of value.options) {
    if (!isRecord2(option) || typeof option.id !== "string" || option.source !== "adapter")
      continue;
    ids.push(option.id);
  }
  return knownEfforts(ids, optionalString(value.current), typeof value.forModelId === "string" ? value.forModelId : undefined);
}
function stringIds(value, key) {
  if (!Array.isArray(value))
    return [];
  return value.flatMap((entry) => isRecord2(entry) && typeof entry[key] === "string" ? [entry[key]] : []);
}
function optionalString(value) {
  return typeof value === "string" ? value : undefined;
}
function normalizeOptional(value) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
function isFetchSource(value) {
  return typeof value === "string" && FETCH_SOURCES.has(value);
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
// packages/relay-protocol/src/router-availability.ts
var ROUTER_CONFIG_PATH = "conversations.router";
var UNAVAILABLE = new Set(["restriction-unproven", "not-advertised"]);
var FAILED = new Set([
  "command-missing",
  "auth-missing",
  "probe-failed",
  "probe-timeout",
  "malformed-capabilities",
  "read-failed",
  "jev-not-configured"
]);
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readReason(value) {
  if (!isRecord3(value))
    return;
  if (typeof value.code !== "string" || typeof value.message !== "string")
    return;
  const message = value.message.trim();
  if (!message || message.length > 500)
    return;
  if (Object.keys(value).some((key) => key !== "code" && key !== "message"))
    return;
  return { code: value.code, message };
}
function parseRouterAvailability(value) {
  if (!isRecord3(value) || value.configPath !== ROUTER_CONFIG_PATH) {
    throw new Error("router availability is missing conversations.router");
  }
  const extra = Object.keys(value).filter((key) => key !== "status" && key !== "configPath" && key !== "reason");
  if (extra.length > 0)
    throw new Error("router availability contains an unsupported field");
  if (value.status === "ready") {
    if ("reason" in value)
      throw new Error("router availability ready has no reason");
    return { status: "ready", configPath: ROUTER_CONFIG_PATH };
  }
  const reason = readReason(value.reason);
  if (!reason)
    throw new Error("router availability reason is missing");
  if (value.status === "disabled-by-config" && reason.code === "disabled") {
    return { status: "disabled-by-config", configPath: ROUTER_CONFIG_PATH, reason: { code: "disabled", message: reason.message } };
  }
  if (value.status === "unsupported" && UNAVAILABLE.has(reason.code)) {
    return {
      status: "unsupported",
      configPath: ROUTER_CONFIG_PATH,
      reason: { code: reason.code, message: reason.message }
    };
  }
  if (value.status === "failed" && FAILED.has(reason.code)) {
    return {
      status: "failed",
      configPath: ROUTER_CONFIG_PATH,
      reason: { code: reason.code, message: reason.message }
    };
  }
  throw new Error("router availability status is not recognized");
}
function parseConversationRouterState(value) {
  if (!isRecord3(value))
    throw new Error("router state is missing");
  const extra = Object.keys(value).filter((key) => key !== "availability" && key !== "config");
  if (extra.length > 0)
    throw new Error("router state contains an unsupported field");
  const availability = parseRouterAvailability(value.availability);
  const config = value.config;
  if (!isRecord3(config))
    throw new Error("router state config is missing");
  if (typeof config.enabled !== "boolean")
    throw new Error("router state config.enabled must be a boolean");
  const configExtra = Object.keys(config).filter((key) => key !== "enabled" && key !== "command" && key !== "authEnv");
  if (configExtra.length > 0)
    throw new Error("router state config contains an unsupported field");
  if (config.command !== undefined && typeof config.command !== "string") {
    throw new Error("router state config.command must be a string");
  }
  if (config.authEnv !== undefined && typeof config.authEnv !== "string") {
    throw new Error("router state config.authEnv must be a string");
  }
  return {
    availability,
    config: {
      enabled: config.enabled,
      ...config.command !== undefined ? { command: config.command } : {},
      ...config.authEnv !== undefined ? { authEnv: config.authEnv } : {}
    }
  };
}
// packages/relay-protocol/src/tool-presentation.ts
var TEXT_CAP = 8000;
var DIFF_CAP = 4000;
var INSTRUCTION_CAP = 300;
var TRUNCATED_SUFFIX_MARK = `
…(truncated)`;
var TRUNCATED_PREFIX_MARK = `(truncated)…
`;
function cap(s, n = TEXT_CAP) {
  return s.length > n ? s.slice(0, n) + TRUNCATED_SUFFIX_MARK : s;
}
function capTail(s, n = TEXT_CAP) {
  return s.length > n ? TRUNCATED_PREFIX_MARK + s.slice(s.length - n) : s;
}
function asString(v) {
  if (typeof v === "string")
    return v;
  if (typeof v === "number" || typeof v === "boolean")
    return String(v);
  return;
}
function rec(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function toolInput(v) {
  const input = rec(v);
  const nested = rec(input.args);
  return Object.keys(nested).length > 0 ? nested : input;
}
function blocksOf(content) {
  if (Array.isArray(content))
    return content.filter((b) => b && typeof b === "object");
  if (content && typeof content === "object")
    return [content];
  return [];
}
function textFromContentBlock(cb) {
  switch (cb.type) {
    case "text":
      return asString(cb.text);
    case "resource_link":
      return asString(cb.title) ?? asString(cb.name) ?? asString(cb.uri);
    case "resource": {
      const r = rec(cb.resource);
      const text = asString(r.text);
      if (text)
        return text;
      const uri = asString(r.uri);
      return uri ? `[resource] ${uri}` : undefined;
    }
    case "terminal": {
      const terminalId = asString(cb.terminalId) ?? asString(cb.id);
      return terminalId ? `[terminal ${terminalId}]` : "[terminal]";
    }
    default:
      return;
  }
}
function textFromBlocks(blocks) {
  const parts = [];
  for (const b of blocks) {
    const t = b.type === "content" ? textFromContentBlock(rec(b.content)) : textFromContentBlock(b);
    if (t)
      parts.push(t);
  }
  return parts.length ? parts.join(`
`) : undefined;
}
function diffBlock(blocks) {
  return blocks.find((b) => b.type === "diff");
}
function terminalBlockId(blocks) {
  const block = blocks.find((b) => b.type === "terminal");
  if (!block)
    return;
  return asString(block.terminalId) ?? asString(block.id);
}
function parsedCmd0(input) {
  const pc = input.parsed_cmd;
  if (Array.isArray(pc) && pc[0] && typeof pc[0] === "object")
    return pc[0];
  return;
}
function locationPath(event) {
  const locs = event.locations;
  if (Array.isArray(locs) && locs[0] && typeof locs[0] === "object") {
    const l = locs[0];
    return asString(l.path) ?? asString(l.file);
  }
  return;
}
function readLines(input) {
  const { offset, limit } = input;
  if (typeof offset === "number" && typeof limit === "number")
    return `${offset}–${offset + limit}`;
  if (typeof limit === "number")
    return `first ${limit}`;
  return;
}
function isDegradedTitle(title, toolName) {
  const trimmed = (title ?? "").trim();
  if (trimmed.length === 0)
    return true;
  if (trimmed.toLowerCase() === toolName.trim().toLowerCase())
    return true;
  if (/^[^\s]*\|[^\s]*$/.test(trimmed))
    return true;
  return false;
}
var INTERNAL_INPUT_KEYS = new Set(["_toolName"]);
function primitiveFields(input) {
  const out = [];
  for (const [label, v] of Object.entries(input)) {
    if (INTERNAL_INPUT_KEYS.has(label))
      continue;
    const value = asString(v);
    if (value !== undefined)
      out.push({ label, value: cap(value) });
  }
  return out;
}
function firstPresent(input, keys) {
  for (const key of keys) {
    const value = asString(input[key]);
    if (value !== undefined)
      return { key, value };
  }
  return;
}
function countSummary(output) {
  const parts = [];
  if (typeof output.totalMatches === "number")
    parts.push(`${output.totalMatches} matches`);
  if (typeof output.totalFiles === "number")
    parts.push(`${output.totalFiles} files`);
  if (parts.length === 0)
    return;
  if (output.truncated === true)
    parts.push("truncated");
  return parts.join(" · ");
}
var AGENT_MSG_ID_RE = /^msg_[A-Za-z0-9_-]{1,124}$/;
var AGENT_RECEIPT_STATUSES = { injected: true, queued: true, failed: true };
function agentReceiptMessageId(v) {
  const r = rec(v);
  const messageId = typeof r.messageId === "string" ? r.messageId : undefined;
  if (!messageId || !AGENT_MSG_ID_RE.test(messageId))
    return;
  return typeof r.status === "string" && AGENT_RECEIPT_STATUSES[r.status] === true ? messageId : undefined;
}
var AGENT_SEND_RECEIPT_MARKER_RE = /xacpx-agent-send-receipt:v1 (\{[^\n]*\})/;
function extractAgentMessageId(event) {
  const output = rec(event.rawOutput);
  const direct = agentReceiptMessageId(output.structuredContent) ?? agentReceiptMessageId(output);
  if (direct)
    return direct;
  const result = rec(output.result);
  const enveloped = agentReceiptMessageId(result.structuredContent) ?? agentReceiptMessageId(result);
  if (enveloped)
    return enveloped;
  for (const content of [event.content, output.content, result.content]) {
    for (const block of blocksOf(content)) {
      const tb = textBlockOf(block);
      if (!tb)
        continue;
      const found = receiptFromText(tb.text);
      if (found)
        return found;
    }
  }
  const rawText = typeof event.rawOutput === "string" ? event.rawOutput : asString(output.output) ?? asString(output.text);
  if (rawText !== undefined) {
    const found = receiptFromText(rawText);
    if (found)
      return found;
  }
  return;
}
function textBlockOf(block) {
  const content = block.type === "content" ? rec(block.content) : block;
  return content.type === "text" && typeof content.text === "string" ? { text: content.text } : undefined;
}
function receiptFromText(text) {
  try {
    const direct = agentReceiptMessageId(JSON.parse(text));
    if (direct)
      return direct;
  } catch {}
  const marker = text.match(AGENT_SEND_RECEIPT_MARKER_RE);
  if (marker?.[1]) {
    try {
      return agentReceiptMessageId(JSON.parse(marker[1]));
    } catch {}
  }
  return;
}
function toolUseEventToStepDto(event) {
  const input = toolInput(event.rawInput);
  const blocks = blocksOf(event.content);
  const output = rec(event.rawOutput);
  const rawOutputText = asString(event.rawOutput);
  const terminalOut = asString(output.formatted_output);
  const pc = parsedCmd0(input);
  const fallbackTitle = event.summary ?? event.toolName;
  const terminalId = terminalBlockId(blocks);
  const meta = rec(output.metadata);
  const metaTruncated = typeof meta.truncated === "boolean" ? meta.truncated : undefined;
  const metaCount = typeof meta.count === "number" ? meta.count : typeof meta.matches === "number" ? meta.matches : typeof meta.totalMatches === "number" ? meta.totalMatches : undefined;
  const errMsg = event.status === "error" ? asString(output.error) ?? asString(output.message) ?? textFromBlocks(blocks) ?? asString(output.output) ?? asString(output.text) ?? terminalOut ?? rawOutputText : undefined;
  const toolIdentity = event.machineToolName ?? event.toolName;
  const agentMessageId = /(?:^|[_.:/-])agent_send$/.test(toolIdentity) ? extractAgentMessageId(event) : undefined;
  const base = {
    toolCallId: event.toolCallId,
    ...event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {},
    ...event.isSubagent ? { isSubagent: true } : {},
    toolName: event.toolName,
    kind: event.kind,
    status: event.status,
    ...event.durationMs !== undefined ? { durationMs: event.durationMs } : {},
    ...event.startedAt !== undefined ? { startedAt: event.startedAt } : {},
    ...errMsg ? { error: cap(errMsg, 2000) } : {},
    ...terminalId ? { terminalId } : {},
    ...agentMessageId ? { agentMessageId } : {}
  };
  if (event.isSubagent) {
    const prompt = asString(input.prompt) ?? asString(input.description) ?? asString(input.task) ?? asString(input.instructions) ?? event.summary ?? "";
    const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText;
    const detail = { type: "text", text: cap(prompt), ...out ? { output: capTail(out) } : {} };
    return { ...base, title: fallbackTitle, detail };
  }
  if (event.kind === "edit") {
    const diff = diffBlock(blocks);
    const sourcePath = asString(diff?.path) ?? locationPath(event) ?? asString(input.file_path) ?? asString(input.path);
    const path = sourcePath ?? fallbackTitle;
    const title = isDegradedTitle(fallbackTitle, event.toolName) ? path : fallbackTitle;
    const titleIsPath = sourcePath !== undefined && title === sourcePath;
    const oldText = asString(diff?.oldText) ?? asString(input.old_string) ?? asString(input.oldText);
    const newText = asString(diff?.newText) ?? asString(input.new_string) ?? asString(input.newText) ?? asString(input.content);
    const instruction = asString(input.instruction) ?? asString(input.description);
    if (diff || oldText !== undefined || newText !== undefined) {
      if ((oldText ?? "") === "" && (newText ?? "") === "" && !instruction) {
        return titleIsPath ? { ...base, title: path, titleIsPath } : { ...base, title: path };
      }
      const detail = {
        type: "diff",
        path,
        oldText: cap(oldText ?? "", DIFF_CAP),
        newText: cap(newText ?? "", DIFF_CAP),
        ...instruction ? { instruction: cap(instruction, INSTRUCTION_CAP) } : {}
      };
      return titleIsPath ? { ...base, title, titleIsPath, detail } : { ...base, title, detail };
    }
    const locPath = locationPath(event);
    const picked = locPath === undefined ? firstPresent(input, ["file_path", "path"]) : undefined;
    const fields = primitiveFields(input).filter((f) => f.label !== picked?.key);
    if (fields.length === 0)
      return { ...base, title };
    return { ...base, title, detail: { type: "fields", fields } };
  }
  if (event.kind === "read") {
    const sourcePath = asString(input.file_path) ?? asString(input.path) ?? asString(pc?.name) ?? locationPath(event);
    const path = sourcePath ?? fallbackTitle;
    const title = isDegradedTitle(fallbackTitle, event.toolName) ? path : fallbackTitle;
    const titleIsPath = sourcePath !== undefined && title === sourcePath;
    const lines = readLines(input);
    const preview = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? asString(output.content) ?? rawOutputText;
    if (!lines && !preview)
      return titleIsPath ? { ...base, title, titleIsPath } : { ...base, title };
    const detail = { type: "read", path, ...lines ? { lines } : {}, ...preview ? { preview: capTail(preview) } : {} };
    return titleIsPath ? { ...base, title, titleIsPath, detail } : { ...base, title, detail };
  }
  if (event.kind === "execute") {
    const command = asString(input.command) ?? asString(input.cmd) ?? asString(pc?.cmd) ?? fallbackTitle;
    const title = isDegradedTitle(fallbackTitle, event.toolName) ? command : fallbackTitle;
    const out = asString(output.stdout) ?? terminalOut ?? textFromBlocks(blocks) ?? asString(output.text) ?? rawOutputText;
    const exitCode = typeof output.exitCode === "number" ? output.exitCode : typeof output.exit_code === "number" ? output.exit_code : undefined;
    if (!out && exitCode === undefined)
      return { ...base, title };
    const detail = {
      type: "command",
      command,
      ...out ? { output: capTail(out) } : {},
      ...exitCode !== undefined ? { exitCode } : {},
      ...metaTruncated !== undefined ? { truncated: metaTruncated } : {}
    };
    return { ...base, title, detail };
  }
  if (event.kind === "search") {
    const globPattern = asString(input.glob_pattern);
    const targetDirectory = asString(input.target_directory);
    const scope = targetDirectory ?? asString(input.path);
    const pattern = asString(input.query) ?? asString(input.pattern) ?? asString(input.search) ?? asString(input.command) ?? asString(pc?.cmd);
    const query = globPattern ? scope ? `${globPattern} in ${scope}` : globPattern : pattern ? scope ? `${pattern} in ${scope}` : pattern : fallbackTitle;
    const title = isDegradedTitle(fallbackTitle, event.toolName) ? query : fallbackTitle;
    const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText ?? countSummary(output);
    if (!out && metaCount === undefined && metaTruncated === undefined)
      return { ...base, title };
    const detail = {
      type: "search",
      query,
      ...out ? { output: capTail(out) } : {},
      ...metaCount !== undefined ? { count: metaCount } : {},
      ...metaTruncated !== undefined ? { truncated: metaTruncated } : {}
    };
    return { ...base, title, detail };
  }
  if (event.kind === "think") {
    const mode = asString(input.target_mode_id) ?? asString(input.mode_id);
    const explanation = asString(input.explanation);
    const text = mode && explanation ? `${mode}: ${explanation}` : explanation ?? mode ?? asString(input.description) ?? asString(input.prompt) ?? textFromBlocks(blocks) ?? "";
    if (!text)
      return { ...base, title: fallbackTitle };
    return { ...base, title: fallbackTitle, detail: { type: "text", text: cap(text) } };
  }
  if (event.kind === "delete") {
    const picked = firstPresent(input, ["file_path", "path"]);
    const path = picked?.value ?? locationPath(event) ?? fallbackTitle;
    const fields = primitiveFields(input).filter((f) => f.label !== picked?.key);
    const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText;
    if (fields.length === 0 && !out)
      return { ...base, title: path };
    return { ...base, title: path, detail: { type: "fields", fields, ...out ? { output: cap(out) } : {} } };
  }
  if (event.kind === "move") {
    const fromPicked = firstPresent(input, ["from", "source", "src", "old_path", "oldPath"]);
    const toPicked = firstPresent(input, ["to", "destination", "dest", "new_path", "newPath"]);
    const from = fromPicked?.value;
    const to = toPicked?.value;
    const title = from && to ? `${from} → ${to}` : from ?? to ?? locationPath(event) ?? fallbackTitle;
    const fields = primitiveFields(input).filter((f) => f.label !== fromPicked?.key && f.label !== toPicked?.key);
    const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText;
    if (fields.length === 0 && !out)
      return { ...base, title };
    return { ...base, title, detail: { type: "fields", fields, ...out ? { output: cap(out) } : {} } };
  }
  if (event.kind === "fetch") {
    const picked = firstPresent(input, ["url", "uri", "href"]);
    const url = picked?.value ?? fallbackTitle;
    const fields = primitiveFields(input).filter((f) => f.label !== picked?.key);
    const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText;
    if (fields.length === 0 && !out)
      return { ...base, title: url };
    return { ...base, title: url, detail: { type: "fields", fields, ...out ? { output: cap(out) } : {} } };
  }
  const out = textFromBlocks(blocks) ?? asString(output.stdout) ?? terminalOut ?? asString(output.text) ?? rawOutputText;
  const fields = primitiveFields(input);
  if (fields.length === 0 && !out)
    return { ...base, title: fallbackTitle };
  return { ...base, title: fallbackTitle, detail: { type: "fields", fields, ...out ? { output: cap(out) } : {} } };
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
var threadSchema = s.object({
  id: idSchema,
  kind: threadKindSchema,
  parentThreadId: idSchema.optional(),
  title: s.string().max(500).optional(),
  status: s.enum("active", "archived", "deleting", "deleted"),
  profileId: idSchema.optional(),
  workspaceId: idSchema.optional(),
  policy: policySchema.optional(),
  clearEpoch: revisionSchema,
  nextSeq: seqSchema,
  revision: revisionSchema,
  executionInstanceId: idSchema.optional(),
  executionDriver: s.string().min(1).max(100).optional(),
  switchTarget: switchTargetSchema.optional(),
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
var interactionSchema = s.object({
  id: idSchema,
  instanceId: idSchema,
  threadId: idSchema,
  turnId: idSchema.optional(),
  workItemId: idSchema.optional(),
  kind: s.enum("question", "permission", "approval"),
  status: s.enum("open", "answered", "cancelled", "expired"),
  prompt: s.string().max(20000),
  answer: s.json().optional(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema.optional()
});
var runtimeStatusSchema = s.object({
  instanceId: idSchema,
  online: s.boolean(),
  capabilities: s.array(s.string().max(200)).max(200),
  driver: s.string().max(100).optional()
});
var pluginRpcManifestSchema = s.object({
  name: s.string().min(1).max(300),
  input: s.json(),
  output: s.json()
});
var pluginManifestSchema = s.object({
  id: s.string().min(1).max(100),
  name: s.string().min(1).max(200),
  version: s.string().min(1).max(100),
  enabled: s.boolean(),
  revision: revisionSchema,
  rpcs: s.array(pluginRpcManifestSchema).max(500)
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
  workspaces: s.array(s.string().max(500)).max(200).optional()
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
    executionInstanceId: idSchema.optional()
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
    executionInstanceId: idSchema.optional(),
    handoffMode: s.enum("none", "summary", "full").optional()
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
  "queue.list": threadScope,
  "queue.cancel": s.object({ instanceId: idSchema, threadId: idSchema, queueItemId: idSchema }),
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
var runtimeInput = {
  "models.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema
  }),
  "capabilities.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema,
    botId: idSchema.optional()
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
  "turns.queue.list": defineRpc("turns.queue.list", "turns", turnsInput["queue.list"], s.object({ items: s.array(workItemSchema).max(200) })),
  "turns.queue.cancel": defineRpc("turns.queue.cancel", "turns", turnsInput["queue.cancel"], ok()),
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
    rows: s.number().int().min(1).max(300).optional()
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
  "plugins.list": defineRpc("plugins.list", "plugins", s.object({}), s.object({ plugins: s.array(pluginManifestSchema).max(500) })),
  "plugins.set": defineRpc("plugins.set", "plugins", s.object({
    pluginId: pluginIdSchema,
    enabled: s.boolean(),
    config: s.json().optional()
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
// packages/relay-protocol/src/rpc/registry.ts
class RpcError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "RpcError";
  }
}
var pluginName = /^plugin\.[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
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
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EXPRESSIONS,
  BOT_AVATAR_SHAPES,
  CONTROL_PAYLOAD_VALIDATORS,
  CORE_RPCS,
  CORE_RPC_NAMES,
  DESKTOP_BUFFERED_HARD_CLOSE_BYTES,
  DESKTOP_BUFFERED_SOFT_PAUSE_BYTES,
  DESKTOP_ERROR_CODES,
  DESKTOP_EVENT_PAYLOAD_VALIDATORS,
  DESKTOP_HUB_REQUEST_TIMEOUT_MS,
  DESKTOP_INNER_RFB_SCHEME,
  DESKTOP_MAX_STREAMS_PER_ACCOUNT,
  DESKTOP_MAX_STREAMS_PER_INSTANCE,
  DESKTOP_RPC_TIMEOUT_MS,
  DESKTOP_TCP_CHUNK_BYTES,
  DESKTOP_TICKET_TTL_MS,
  DESKTOP_WS_MAX_PAYLOAD_BYTES,
  INTERACTION_WIRE_LIMITS,
  JEV_API_KEY_MAX_LENGTH,
  JEV_ENDPOINT_MAX_LENGTH,
  JEV_KEY_MASK_PREFIX,
  JEV_PROXY_URL_MAX_LENGTH,
  JEV_TEST_MESSAGE_MAX_LENGTH,
  MAX_AGENT_MENTIONS,
  MAX_BOT_ID_LENGTH,
  MAX_CAPABILITIES,
  MAX_CAPABILITY_LENGTH,
  MAX_DESKTOP_CREDENTIAL_FIELD_BYTES,
  MAX_DESKTOP_ERROR_MESSAGE_LENGTH,
  MAX_DESKTOP_REQUEST_ID_LENGTH,
  MAX_DESKTOP_STREAM_ID_LENGTH,
  MAX_DESKTOP_TICKET_LENGTH,
  MAX_DESKTOP_WS_PATH_LENGTH,
  MAX_GROUP_TARGET_MEMBERS,
  MAX_PROMPT_ATTACHMENT_BYTES,
  MAX_REMOTE_AGENT_LENGTH,
  MAX_REMOTE_EVENT_TEXT_CHARS,
  MAX_REMOTE_HANDOFF_CHARS,
  MAX_REMOTE_ID_LENGTH,
  MAX_REMOTE_MODEL_LENGTH,
  MAX_REMOTE_PARAMS_BYTES,
  MAX_REMOTE_PROMPT_CHARS,
  MAX_REMOTE_SEQ,
  MAX_REMOTE_SESSION_ID_LENGTH,
  MAX_ROUNDTABLE_MEMBER_TURNS,
  MAX_ROUNDTABLE_ROUNDS,
  MAX_TERMINAL_ATTACHMENT_ID_LENGTH,
  MAX_TERMINAL_ATTACHMENT_QUEUE_BYTES,
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ERROR_MESSAGE_LENGTH,
  MAX_TERMINAL_GENERATION_LENGTH,
  MAX_TERMINAL_ID_LENGTH,
  MAX_TERMINAL_INPUT_BYTES,
  MAX_TERMINAL_REBASE_TOTAL_BYTES,
  MAX_TERMINAL_REQUEST_ID_LENGTH,
  MAX_TERMINAL_ROWS,
  MAX_TERMINAL_SESSION_ALIAS_LENGTH,
  MAX_TERMINAL_VIEWER_ID_LENGTH,
  MAX_TOOL_STEPS,
  MAX_WEB_INSTANCE_ID_LENGTH,
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  MSG,
  REASONING_CAP,
  RECOVERY_RETENTION_MS,
  RELAY_CAPABILITIES,
  RELAY_INTERACTION_RESPONSE_RESERVE_MS,
  RELAY_PROTOCOL_VERSION,
  REMOTE_SESSION_LEASE_TTL_MS,
  REMOTE_SESSION_MAX_LEASES,
  ROUTER_AUTH_ENV_PATTERN,
  ROUTER_COMMAND_MAX_LENGTH,
  ROUTER_CONFIG_PATH,
  RpcError,
  RpcRegistry,
  STATE_SYNC_PARTS_CAP,
  STATE_SYNC_TEXT_CAP,
  SchemaError,
  TERMINAL_ERROR_CODES,
  TERMINAL_EVENT_PAYLOAD_VALIDATORS,
  TERMINAL_HUB_REQUEST_TIMEOUT_MS,
  TERMINAL_KILL_CONFIRM_TIMEOUT_MS,
  TERMINAL_REBASE_CHUNK_BYTES,
  TERMINAL_RPC_TIMEOUT_MS,
  TRUNCATED_PREFIX_MARK,
  TRUNCATED_SUFFIX_MARK,
  WEB_CLIENT_TYPE,
  WEB_EVENT_TYPE,
  adapterModels,
  attemptSchema,
  classifySelection,
  copyBotAvatar,
  coreRpcDefinitions,
  createRpcClient,
  cursorSchema,
  decodeEnvelope,
  defineRpc,
  emptyCapability,
  encodeEnvelope,
  errorCapability,
  errorPayload,
  hasOnlyKeys,
  hasWorkspaceNameChars,
  idSchema,
  interactionSchema,
  isBotAvatarConfig,
  isBotAvatarWriteConfig,
  isBoundedStr,
  isConversationWorktreeStatus,
  isDesktopSecurityKind,
  isErrorPayload,
  isIntInRange,
  isNonNegInt,
  isObj,
  isPublicPlanEntriesDto,
  isPublicPlanEntryDto,
  isPublicToolStepDto,
  isRecord,
  isRemoteSessionRequestType,
  isRunsDetailsBatchResult,
  isRunsTraceGetResult,
  isStr,
  knownEfforts,
  limitSchema,
  maxBase64EncodedLength,
  memberSchema,
  needsSetupCapability,
  normalizeCapabilities,
  optBool,
  optNonNegInt,
  optNum,
  optStr,
  optStrArr,
  parseAgentCapabilityState,
  parseCanonicalBase64,
  parseControlPayload,
  parseConversationRouterState,
  parseDesktopCredential,
  parseDesktopEventPayload,
  parseDesktopPrepareResult,
  parseJevSettings,
  parseJevTestResult,
  parseRealtimeEvent,
  parseRemoteAgentsListResult,
  parseRemoteExecCallPayload,
  parseRemoteSessionEventPayload,
  parseRemoteSessionPayload,
  parseRouterAvailability,
  parseStoredBotAvatar,
  parseTerminalEventPayload,
  parseWebClientMessage,
  parseWebServerEvent,
  pluginManifestSchema,
  pluginRpcManifestSchema,
  policySchema,
  profileSchema,
  readyCapability,
  realtimeEventSchema,
  revisionSchema,
  runtimeStatusSchema,
  s,
  sameBotAvatar,
  seqSchema,
  stableHash8,
  suggestionModels,
  switchTargetSchema,
  threadEventKindSchema,
  threadEventSchema,
  threadKindSchema,
  threadSchema,
  timestampSchema,
  toolUseEventToStepDto,
  turnSchema,
  unsupportedCapability,
  validAgentMentions,
  validControlEvent,
  validInstanceStateSync,
  validPromptAttachments,
  validateInteractionRequest,
  validateInteractionResponse,
  validateInteractionWithdraw,
  webClientEnvelope,
  webEventEnvelope,
  workItemSchema,
  workspaceNameFallback,
  workspaceSchema
};
