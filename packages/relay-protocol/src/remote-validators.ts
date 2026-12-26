import {
  MAX_REMOTE_AGENT_LENGTH,
  MAX_REMOTE_EVENT_TEXT_CHARS,
  MAX_REMOTE_HANDOFF_CHARS,
  MAX_REMOTE_ID_LENGTH,
  MAX_REMOTE_MODEL_LENGTH,
  MAX_REMOTE_PARAMS_BYTES,
  MAX_REMOTE_PROMPT_CHARS,
  MAX_REMOTE_SEQ,
  MAX_REMOTE_SESSION_ID_LENGTH,
} from "./limits.js";
import {
  MSG,
  type RemoteExecCallPayload,
  type RemoteAgentsListPayload,
  type RemoteAgentsListResult,
  type RemoteModelCatalogReadPayload,
  type RemoteSessionCancelPayload,
  type RemoteSessionClosePayload,
  type RemoteSessionEventPayload,
  type RemoteSessionNativeHistoryPayload,
  type RemoteSessionOpenPayload,
  type RemoteSessionPromptPayload,
  type RemoteSessionRequestPayload,
  type RemoteSessionSetEffortPayload,
  type RemoteSessionSetModelPayload,
} from "./messages.js";
import { hasOnlyKeys, isBoundedStr, isIntInRange, isNonNegInt, isObj } from "./validate-primitives.js";

/** Remote wire frames are instance-scoped (not browser ControlRpcType). */
export type RemoteSessionRequestType =
  | typeof MSG.remoteSessionOpen
  | typeof MSG.remoteSessionPrompt
  | typeof MSG.remoteSessionCancel
  | typeof MSG.remoteSessionClose
  | typeof MSG.remoteSessionSetModel
  | typeof MSG.remoteSessionSetEffort
  | typeof MSG.remoteModelCatalogRead
  | typeof MSG.remoteAgentsList
  | typeof MSG.remoteSessionNativeHistory;

export type RemoteReverseType = typeof MSG.remoteExecCall | typeof MSG.remoteSessionEvent;

const LEASE_KEYS = { leaseId: true, targetInstanceId: true, sourceInstanceId: true } as const;
const OPEN_KEYS = { ...LEASE_KEYS, agent: true, model: true, effort: true, workspace: true, agentSessionId: true, handoff: true } as const;
const PROMPT_KEYS = { ...LEASE_KEYS, sessionId: true, text: true, attachments: true, interactionId: true } as const;
const CANCEL_KEYS = { ...LEASE_KEYS, sessionId: true, runId: true } as const;
const CLOSE_KEYS = { ...LEASE_KEYS, sessionId: true, release: true } as const;
const SET_MODEL_KEYS = { ...LEASE_KEYS, sessionId: true, model: true } as const;
const SET_EFFORT_KEYS = { ...LEASE_KEYS, sessionId: true, effort: true } as const;
const CATALOG_KEYS = { ...LEASE_KEYS, agent: true, probe: true } as const;
const AGENTS_LIST_KEYS = { targetInstanceId: true, sourceInstanceId: true } as const;
const HISTORY_KEYS = { ...LEASE_KEYS, sessionId: true, limit: true } as const;
const REMOTE_PERMISSION_PARAM_KEYS = {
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
  // PR-2 Tier-2 metadata keys (values bounded at the RPC schema layer).
  autoReviewReason: true,
  autoReviewUnavailable: true,
  autoReviewUnavailableReason: true,
} as const;
const EVENT_KEYS = {
  type: true, text: true, toolCallId: true, toolName: true, machineToolName: true,
  status: true, stopReason: true, reason: true, error: true,
} as const;
const EVENT_TYPES = new Set(["text", "tool_call", "status", "done", "error", "closed"]);
const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  "apikey", "api_key", "token", "accesstoken", "refreshtoken", "credential", "credentials",
  "password", "secret", "authorization", "authheader", "env", "environment",
]);

function optionalBounded(value: unknown, max: number): boolean {
  return value === undefined || isBoundedStr(value, max);
}

function optionalText(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === "string" && value.length <= max);
}

function leaseFields(value: Record<string, unknown>): boolean {
  return isBoundedStr(value.leaseId, MAX_REMOTE_ID_LENGTH)
    && isBoundedStr(value.targetInstanceId, MAX_REMOTE_ID_LENGTH)
    && optionalBounded(value.sourceInstanceId, MAX_REMOTE_ID_LENGTH);
}

/**
 * Reject credential-shaped fields at every depth of caller-owned params/event
 * data. Model credentials stay on B; the wire may carry model IDs, never keys.
 * Depth/node caps bound validation itself on hostile in-memory input.
 */
function containsCredentialField(value: unknown, depth = 0, budget = { nodes: 0 }): boolean {
  if (depth > 12 || ++budget.nodes > 2_000 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((entry) => containsCredentialField(entry, depth + 1, budget));
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase().replace(/[-_]/gu, ""))) return true;
    if (containsCredentialField(child, depth + 1, budget)) return true;
  }
  return false;
}

function boundedParams(value: unknown): value is Record<string, unknown> {
  return isObj(value) && !Array.isArray(value)
    && JSON.stringify(value).length <= MAX_REMOTE_PARAMS_BYTES
    && !containsCredentialField(value);
}

function validAttachments(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length <= 16 && value.every((entry) => {
    if (!isObj(entry) || !hasOnlyKeys(entry, { name: true, mediaType: true, size: true })) return false;
    return isBoundedStr(entry.name, 1024) && optionalBounded(entry.mediaType, 256)
      && (entry.size === undefined || (isNonNegInt(entry.size) && entry.size <= 100 * 1024 * 1024));
  }));
}

const validateOpen: (value: unknown) => RemoteSessionOpenPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, OPEN_KEYS) && leaseFields(o) && isBoundedStr(o.agent, MAX_REMOTE_AGENT_LENGTH)
    && optionalBounded(o.model, MAX_REMOTE_MODEL_LENGTH) && optionalBounded(o.effort, 128)
    && optionalText(o.workspace, 4096) && optionalText(o.agentSessionId, MAX_REMOTE_SESSION_ID_LENGTH)
    && optionalText(o.handoff, MAX_REMOTE_HANDOFF_CHARS)
    ? o as unknown as RemoteSessionOpenPayload : null;
};

const validatePrompt: (value: unknown) => RemoteSessionPromptPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, PROMPT_KEYS) && leaseFields(o)
    && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH)
    && typeof o.text === "string" && o.text.length <= MAX_REMOTE_PROMPT_CHARS && validAttachments(o.attachments)
    && optionalBounded(o.interactionId, MAX_REMOTE_ID_LENGTH)
    ? o as unknown as RemoteSessionPromptPayload : null;
};

const validateCancel: (value: unknown) => RemoteSessionCancelPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CANCEL_KEYS) && leaseFields(o)
    && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && optionalBounded(o.runId, MAX_REMOTE_ID_LENGTH)
    ? o as unknown as RemoteSessionCancelPayload : null;
};

const validateClose: (value: unknown) => RemoteSessionClosePayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CLOSE_KEYS) && leaseFields(o) && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH)
    && (o.release === undefined || o.release === true)
    ? o as unknown as RemoteSessionClosePayload : null;
};

const validateSetModel: (value: unknown) => RemoteSessionSetModelPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, SET_MODEL_KEYS) && leaseFields(o)
    && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && isBoundedStr(o.model, MAX_REMOTE_MODEL_LENGTH)
    ? o as unknown as RemoteSessionSetModelPayload : null;
};

const validateSetEffort: (value: unknown) => RemoteSessionSetEffortPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, SET_EFFORT_KEYS) && leaseFields(o)
    && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH) && isBoundedStr(o.effort, 128)
    ? o as unknown as RemoteSessionSetEffortPayload : null;
};

const validateCatalog: (value: unknown) => RemoteModelCatalogReadPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, CATALOG_KEYS) && leaseFields(o) && isBoundedStr(o.agent, MAX_REMOTE_AGENT_LENGTH)
    && (o.probe === undefined || o.probe === true)
    ? o as unknown as RemoteModelCatalogReadPayload : null;
};

const validateAgentsList: (value: unknown) => RemoteAgentsListPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, AGENTS_LIST_KEYS) && isBoundedStr(o.targetInstanceId, MAX_REMOTE_ID_LENGTH)
    && optionalBounded(o.sourceInstanceId, MAX_REMOTE_ID_LENGTH)
    ? o as unknown as RemoteAgentsListPayload : null;
};

/** Validate the B-side directory result without guessing a driver when omitted. */
export function parseRemoteAgentsListResult(value: unknown): RemoteAgentsListResult | null {
  const root = isObj(value) ? value : null;
  if (!root || !hasOnlyKeys(root, { agents: true }) || !Array.isArray(root.agents)) return null;
  const agents: RemoteAgentsListResult["agents"] = [];
  for (const entry of root.agents) {
    const agent = isObj(entry) ? entry : null;
    if (!agent || !hasOnlyKeys(agent, { name: true, driver: true })
      || !isBoundedStr(agent.name, MAX_REMOTE_AGENT_LENGTH)
      || (agent.driver !== undefined && !isBoundedStr(agent.driver, MAX_REMOTE_AGENT_LENGTH))) return null;
    agents.push({ name: agent.name, driver: agent.driver });
  }
  return { agents };
}

const validateHistory: (value: unknown) => RemoteSessionNativeHistoryPayload | null = (value) => {
  const o = isObj(value) ? value : null;
  return o && hasOnlyKeys(o, HISTORY_KEYS) && leaseFields(o)
    && isBoundedStr(o.sessionId, MAX_REMOTE_SESSION_ID_LENGTH)
    && (o.limit === undefined || isIntInRange(o.limit, 1, 1000))
    ? o as unknown as RemoteSessionNativeHistoryPayload : null;
};

const REMOTE_SESSION_VALIDATORS = {
  [MSG.remoteSessionOpen]: validateOpen,
  [MSG.remoteSessionPrompt]: validatePrompt,
  [MSG.remoteSessionCancel]: validateCancel,
  [MSG.remoteSessionClose]: validateClose,
  [MSG.remoteSessionSetModel]: validateSetModel,
  [MSG.remoteSessionSetEffort]: validateSetEffort,
  [MSG.remoteModelCatalogRead]: validateCatalog,
  [MSG.remoteAgentsList]: validateAgentsList,
  [MSG.remoteSessionNativeHistory]: validateHistory,
} satisfies Record<RemoteSessionRequestType, (value: unknown) => RemoteSessionRequestPayload | null>;

export function parseRemoteSessionPayload(
  type: RemoteSessionRequestType,
  payload: unknown,
): RemoteSessionRequestPayload | null {
  return REMOTE_SESSION_VALIDATORS[type](payload);
}

export function isRemoteSessionRequestType(type: string): type is RemoteSessionRequestType {
  return Object.hasOwn(REMOTE_SESSION_VALIDATORS, type);
}

export function parseRemoteExecCallPayload(payload: unknown): RemoteExecCallPayload | null {
  if (!isObj(payload) || !hasOnlyKeys(payload, { leaseId: true, callId: true, runId: true, method: true, params: true })) return null;
  if (!isBoundedStr(payload.leaseId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.callId, MAX_REMOTE_ID_LENGTH)
    || !optionalBounded(payload.runId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.method, 256)
    || !boundedParams(payload.params)) return null;
  if (payload.method === "resolvePermissionRequest" && !hasOnlyKeys(payload.params, REMOTE_PERMISSION_PARAM_KEYS)) return null;
  return payload as unknown as RemoteExecCallPayload;
}

export function parseRemoteSessionEventPayload(payload: unknown): RemoteSessionEventPayload | null {
  if (!isObj(payload) || !hasOnlyKeys(payload, { leaseId: true, runId: true, seq: true, event: true })) return null;
  if (!isBoundedStr(payload.leaseId, MAX_REMOTE_ID_LENGTH) || !isBoundedStr(payload.runId, MAX_REMOTE_ID_LENGTH)
    || !isNonNegInt(payload.seq) || payload.seq > MAX_REMOTE_SEQ || !isObj(payload.event)) return null;
  const event = payload.event;
  if (!hasOnlyKeys(event, EVENT_KEYS) || typeof event.type !== "string" || !EVENT_TYPES.has(event.type)) return null;
  if (!optionalText(event.text, MAX_REMOTE_EVENT_TEXT_CHARS)
    || !optionalBounded(event.toolCallId, MAX_REMOTE_ID_LENGTH)
    || !optionalBounded(event.toolName, 256) || !optionalBounded(event.machineToolName, 256)
    || !optionalBounded(event.status, 128) || !optionalBounded(event.stopReason, 128)
    || !optionalBounded(event.reason, 512)) return null;
  if (event.error !== undefined) {
    if (!isObj(event.error) || !hasOnlyKeys(event.error, { code: true, message: true })
      || !isBoundedStr(event.error.code, 128) || !isBoundedStr(event.error.message, 2048)) return null;
  }
  return payload as unknown as RemoteSessionEventPayload;
}
