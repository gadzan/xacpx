/**
 * The only host-provided structured tool a recognized local unrestricted Lead
 * session may receive. It is intentionally data-only: roles, assignments
 * (work division), and task dependencies. There is no command, prompt, target
 * session, caller, or turn field — the host owns caller identity, turn
 * attribution, permissions, routing, and execution policy; this tool only
 * submits structured plan data. The host may automatically dispatch the
 * recorded plan batch and return its report according to the conversation's
 * team execution policy.
 */
export const TEAM_PLAN_TOOL_NAME = "team.submit_plan" as const;

/** Mirrors the team role ceiling (8) without importing kernel implementation. */
export const TEAM_PLAN_ROLE_LIMIT = 8;
export const TEAM_PLAN_ASSIGNMENT_LIMIT = 64;
export const TEAM_PLAN_DEPENDENCY_LIMIT = 32;
export const TEAM_PLAN_STRING_LIMIT = 500;
export const TEAM_ROSTER_LIMIT = TEAM_PLAN_ROLE_LIMIT;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const TURN_MARKER_PATTERN = /^[A-Za-z0-9_-]{8,64}$/u;

export interface TeamPlanRole {
  id: string;
  title: string;
  responsibility: string;
}

export interface TeamPlanAssignment {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
}

export interface TeamPlan {
  roles: TeamPlanRole[];
  assignments: TeamPlanAssignment[];
}

/** Optional per-thread user-composed team roster entry; data only. */
export interface TeamRosterEntry {
  id: string;
  title: string;
  responsibility: string;
  templateId?: string;
  memberId?: string;
}

export type TeamRosterParseResult =
  | { ok: true; roster: TeamRosterEntry[] }
  | { ok: false; message: string };

/** Host-authoritative caller identity; never accepted from tool arguments. */
export interface TeamPlanCaller {
  readonly instanceId: string;
  readonly threadId: string;
  readonly memberId: string;
  readonly sessionId: string;
  readonly role: "lead";
}

/**
 * Host-authoritative turn/attempt attribution for the call currently being
 * made on this warm session; never accepted from tool arguments.
 */
export interface TeamPlanTurnContext {
  readonly turnId: string;
  readonly attemptId: string;
}

export type TeamPlanAuthorization =
  | { ok: true; caller: TeamPlanCaller; turn: TeamPlanTurnContext }
  | { ok: false; reason: string };

export interface TeamPlanReceiptInput {
  caller: TeamPlanCaller;
  plan: TeamPlan;
  bindingId: string;
  turn: TeamPlanTurnContext;
  /** Echoed per-attempt correlation marker; compared by equality at the real write boundary. */
  turnMarker: string;
}

/**
 * Replaceable host-side plan receiver plus the host's call-time execution
 * context check. The binding is stable for the ACP session across turns; it is
 * a host-owned handle, never a short-lived credential and never serialized.
 */
export interface TeamPlanSessionBinding {
  /** Stable host-owned session binding id; reused across warm turns. */
  readonly bindingId: string;
  /**
   * Called by the host boundary at every tool operation. The host re-checks
   * that this session is still the current local unrestricted Lead execution
   * context and returns the authoritative caller identity plus this turn's
   * turn/attempt attribution, or a denial reason.
   */
  authorize(): TeamPlanAuthorization | Promise<TeamPlanAuthorization>;
  /**
   * Host-issued ephemeral model context for the current attempt, containing a
   * short correlation marker (not an ID or credential). Absent for ordinary
   * sessions; called once before each prompt when this binding is delivered.
   */
  attemptContext?(): string | undefined;
  /** Replaceable host plan receiver. */
  receive(input: TeamPlanReceiptInput): Promise<unknown> | unknown;
}

export interface TeamPlanHost {
  /** Host resolution at ACP ensure; `undefined` keeps ordinary sessions untouched. */
  resolveSessionBinding(input: { sessionKey: string; agent: string }): TeamPlanSessionBinding | undefined;
  /**
   * Whether an existing warm binding is still opted in for this conversation.
   * Permission/plugin failures return true so calls keep failing closed at the
   * host boundary; turning conversation team mode off returns false to withdraw it.
   */
  sessionBindingRetained?(input: { sessionKey: string; agent: string }): boolean;
}

export const TEAM_PLAN_TOOL_DEFINITION = {
  name: TEAM_PLAN_TOOL_NAME,
  description:
    "Submit the Lead's structured work-division plan: roles, assignments, and task dependencies. Only call this tool for tasks that genuinely benefit from multi-role or multi-step decomposition; answer simple questions and single-step requests directly without calling this tool so ordinary conversation has no overhead. This tool only submits data to the host; it does not choose identity, permissions, or routing. The host's team execution policy automatically dispatches the recorded plan and returns its report. Echo the short turnMarker supplied in this turn's host context; never invent or reuse a prior turn's marker. Host supplies caller identity.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["turnMarker", "roles", "assignments"],
    properties: {
      turnMarker: {
        type: "string",
        pattern: TURN_MARKER_PATTERN.source,
        minLength: 8,
        maxLength: 64,
      },
      roles: {
        type: "array",
        minItems: 1,
        maxItems: TEAM_PLAN_ROLE_LIMIT,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "title", "responsibility"],
          properties: {
            id: { type: "string", pattern: ID_PATTERN.source, maxLength: 64 },
            title: { type: "string", minLength: 1, maxLength: 120 },
            responsibility: { type: "string", minLength: 1, maxLength: TEAM_PLAN_STRING_LIMIT },
          },
        },
      },
      assignments: {
        type: "array",
        minItems: 1,
        maxItems: TEAM_PLAN_ASSIGNMENT_LIMIT,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "title", "roleId", "dependsOn"],
          properties: {
            id: { type: "string", pattern: ID_PATTERN.source, maxLength: 64 },
            title: { type: "string", minLength: 1, maxLength: 200 },
            roleId: { type: "string", pattern: ID_PATTERN.source, maxLength: 64 },
            dependsOn: {
              type: "array",
              maxItems: TEAM_PLAN_DEPENDENCY_LIMIT,
              uniqueItems: true,
              items: { type: "string", pattern: ID_PATTERN.source, maxLength: 64 },
            },
          },
        },
      },
    },
  },
} as const;

export type TeamPlanParseResult =
  | { ok: true; plan: TeamPlan; turnMarker: string }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(value).find((key) => !allowed.includes(key));
}

function parseId(value: unknown, label: string): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    return { ok: false, message: `${label} must be a 1-64 char id (letters, digits, . _ -)` };
  }
  return { ok: true, value };
}

function parseText(value: unknown, label: string, maxLength: number): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof value !== "string") return { ok: false, message: `${label} must be a string` };
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: false, message: `${label} must not be blank` };
  if (trimmed.length > maxLength) return { ok: false, message: `${label} exceeds ${maxLength} characters` };
  return { ok: true, value: trimmed };
}

/**
 * Strict boundary validation for `team.submit_plan` input. Unknown properties
 * (including any self-reported caller/identity) are rejected, not ignored.
 */
/**
 * Strict validation for optional `thread.settings.teamRoster`: reuse the
 * team-plan id/text limits and data-only shape (unknown fields rejected).
 */
export function parseTeamRoster(raw: unknown): TeamRosterParseResult {
  if (raw === undefined || raw === null) return { ok: true, roster: [] };
  if (!Array.isArray(raw)) return { ok: false, message: "teamRoster must be an array" };
  if (raw.length > TEAM_ROSTER_LIMIT) {
    return { ok: false, message: `teamRoster must contain at most ${TEAM_ROSTER_LIMIT} entries` };
  }
  const roster: TeamRosterEntry[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return { ok: false, message: `teamRoster[${index}] must be an object` };
    const extra = unknownKeys(entry, ["id", "title", "responsibility", "templateId", "memberId"]);
    if (extra) return { ok: false, message: `teamRoster[${index}] has unknown field: ${extra}` };
    const id = parseId(entry.id, `teamRoster[${index}].id`);
    if (!id.ok) return id;
    if (ids.has(id.value)) return { ok: false, message: `duplicate teamRoster id: ${id.value}` };
    const title = parseText(entry.title, `teamRoster[${index}].title`, 120);
    if (!title.ok) return title;
    const responsibility = parseText(entry.responsibility, `teamRoster[${index}].responsibility`, TEAM_PLAN_STRING_LIMIT);
    if (!responsibility.ok) return responsibility;
    let templateId: string | undefined;
    if (entry.templateId !== undefined) {
      const parsed = parseId(entry.templateId, `teamRoster[${index}].templateId`);
      if (!parsed.ok) return parsed;
      templateId = parsed.value;
    }
    let memberId: string | undefined;
    if (entry.memberId !== undefined) {
      const parsed = parseId(entry.memberId, `teamRoster[${index}].memberId`);
      if (!parsed.ok) return parsed;
      memberId = parsed.value;
    }
    ids.add(id.value);
    roster.push({
      id: id.value,
      title: title.value,
      responsibility: responsibility.value,
      ...(templateId !== undefined ? { templateId } : {}),
      ...(memberId !== undefined ? { memberId } : {}),
    });
  }
  return { ok: true, roster };
}

export function parseTeamPlanInput(raw: unknown): TeamPlanParseResult {
  if (!isRecord(raw)) return { ok: false, message: "arguments must be an object" };
  const extra = unknownKeys(raw, ["turnMarker", "roles", "assignments"]);
  if (extra) return { ok: false, message: `unknown field: ${extra}` };
  if (typeof raw.turnMarker !== "string" || !TURN_MARKER_PATTERN.test(raw.turnMarker)) {
    return { ok: false, message: "turnMarker must be the 8-64 char marker supplied in this turn's host context" };
  }
  if (!Array.isArray(raw.roles)) return { ok: false, message: "roles must be an array" };
  if (!Array.isArray(raw.assignments)) return { ok: false, message: "assignments must be an array" };
  if (raw.roles.length < 1 || raw.roles.length > TEAM_PLAN_ROLE_LIMIT) {
    return { ok: false, message: `roles must contain 1-${TEAM_PLAN_ROLE_LIMIT} entries` };
  }
  if (raw.assignments.length < 1 || raw.assignments.length > TEAM_PLAN_ASSIGNMENT_LIMIT) {
    return { ok: false, message: `assignments must contain 1-${TEAM_PLAN_ASSIGNMENT_LIMIT} entries` };
  }

  const roles: TeamPlanRole[] = [];
  const roleIds = new Set<string>();
  for (const [index, entry] of raw.roles.entries()) {
    if (!isRecord(entry)) return { ok: false, message: `roles[${index}] must be an object` };
    const entryExtra = unknownKeys(entry, ["id", "title", "responsibility"]);
    if (entryExtra) return { ok: false, message: `roles[${index}] has unknown field: ${entryExtra}` };
    const id = parseId(entry.id, `roles[${index}].id`);
    if (!id.ok) return id;
    if (roleIds.has(id.value)) return { ok: false, message: `duplicate role id: ${id.value}` };
    const title = parseText(entry.title, `roles[${index}].title`, 120);
    if (!title.ok) return title;
    const responsibility = parseText(entry.responsibility, `roles[${index}].responsibility`, TEAM_PLAN_STRING_LIMIT);
    if (!responsibility.ok) return responsibility;
    roleIds.add(id.value);
    roles.push({ id: id.value, title: title.value, responsibility: responsibility.value });
  }

  const assignments: TeamPlanAssignment[] = [];
  const assignmentIds = new Set<string>();
  for (const [index, entry] of raw.assignments.entries()) {
    if (!isRecord(entry)) return { ok: false, message: `assignments[${index}] must be an object` };
    const entryExtra = unknownKeys(entry, ["id", "title", "roleId", "dependsOn"]);
    if (entryExtra) return { ok: false, message: `assignments[${index}] has unknown field: ${entryExtra}` };
    const id = parseId(entry.id, `assignments[${index}].id`);
    if (!id.ok) return id;
    if (assignmentIds.has(id.value)) return { ok: false, message: `duplicate assignment id: ${id.value}` };
    const title = parseText(entry.title, `assignments[${index}].title`, 200);
    if (!title.ok) return title;
    const roleId = parseId(entry.roleId, `assignments[${index}].roleId`);
    if (!roleId.ok) return roleId;
    if (!roleIds.has(roleId.value)) return { ok: false, message: `assignments[${index}].roleId references unknown role: ${roleId.value}` };
    if (!Array.isArray(entry.dependsOn)) return { ok: false, message: `assignments[${index}].dependsOn must be an array` };
    if (entry.dependsOn.length > TEAM_PLAN_DEPENDENCY_LIMIT) {
      return { ok: false, message: `assignments[${index}].dependsOn exceeds ${TEAM_PLAN_DEPENDENCY_LIMIT} entries` };
    }
    const dependsOn: string[] = [];
    for (const [depIndex, dep] of entry.dependsOn.entries()) {
      const idValue = parseId(dep, `assignments[${index}].dependsOn[${depIndex}]`);
      if (!idValue.ok) return idValue;
      if (idValue.value === id.value) return { ok: false, message: `assignments[${index}] cannot depend on itself` };
      if (dependsOn.includes(idValue.value)) return { ok: false, message: `assignments[${index}].dependsOn has duplicate id: ${idValue.value}` };
      dependsOn.push(idValue.value);
    }
    assignmentIds.add(id.value);
    assignments.push({ id: id.value, title: title.value, roleId: roleId.value, dependsOn });
  }

  const dependencies = new Map<string, string[]>();
  for (const assignment of assignments) {
    for (const dep of assignment.dependsOn) {
      if (!assignmentIds.has(dep)) {
        return { ok: false, message: `assignment ${assignment.id} depends on unknown task: ${dep}` };
      }
    }
    dependencies.set(assignment.id, assignment.dependsOn);
  }
  // Kahn's algorithm: reject cycles in the task dependency graph.
  const indegree = new Map<string, number>();
  for (const assignment of assignments) indegree.set(assignment.id, assignment.dependsOn.length);
  const queue = assignments.filter((assignment) => assignment.dependsOn.length === 0).map((assignment) => assignment.id);
  let visited = 0;
  while (queue.length > 0) {
    const id = queue.shift()!;
    visited += 1;
    for (const assignment of assignments) {
      if (!assignment.dependsOn.includes(id)) continue;
      const next = (indegree.get(assignment.id) ?? 0) - 1;
      indegree.set(assignment.id, next);
      if (next === 0) queue.push(assignment.id);
    }
  }
  if (visited !== assignments.length) return { ok: false, message: "task dependencies contain a cycle" };

  return { ok: true, plan: { roles, assignments }, turnMarker: raw.turnMarker };
}

function isCallerIdentity(value: unknown): value is TeamPlanCaller {
  if (!isRecord(value)) return false;
  return (
    typeof value.instanceId === "string" && value.instanceId.length > 0
    && typeof value.threadId === "string" && value.threadId.length > 0
    && typeof value.memberId === "string" && value.memberId.length > 0
    && typeof value.sessionId === "string" && value.sessionId.length > 0
    && typeof value.role === "string"
  );
}

function isTurnContext(value: unknown): value is TeamPlanTurnContext {
  if (!isRecord(value)) return false;
  return typeof value.turnId === "string" && value.turnId.length > 0
    && typeof value.attemptId === "string" && value.attemptId.length > 0;
}

function deny(code: number, message: string): TeamPlanMcpResponse {
  return { error: { code, message } };
}

const MCP_METHOD_NOT_FOUND = -32601;
const MCP_INVALID_PARAMS = -32602;
const MCP_INTERNAL_ERROR = -32603;
const MCP_DENIED = -32001;

function toolOk(receipt: unknown): TeamPlanMcpResponse {
  return {
    result: {
      content: [{ type: "text", text: JSON.stringify(receipt ?? { accepted: true }) }],
      isError: false,
    },
  };
}

export interface TeamPlanMcpRequest {
  method: string;
  params?: Record<string, unknown> | null;
}

export type TeamPlanMcpResponse =
  | { result: unknown }
  | { error: { code: number; message: string } };

export interface HandleTeamPlanMcpInput {
  request: TeamPlanMcpRequest;
  sessionKey: string;
  binding: TeamPlanSessionBinding;
  isActive: () => boolean;
  signal?: AbortSignal;
}

/**
 * Minimal restricted MCP handler for `team.submit_plan`, transport-neutral so
 * the same structured contract can be served over any supported MCP carrier.
 * Every operation re-checks the live execution context through
 * `binding.authorize()` and rejects caller/turn fields from tool arguments.
 */
export async function handleTeamPlanMcpMessage(input: HandleTeamPlanMcpInput): Promise<TeamPlanMcpResponse> {
  const { request, sessionKey, binding, isActive, signal } = input;
  if (!isActive() || signal?.aborted) {
    return deny(MCP_DENIED, "team_plan_denied: session context is not active");
  }
  const method = request.method;
  if (method.startsWith("notifications/")) return { result: {} };

  let authorization: TeamPlanAuthorization;
  try {
    authorization = await binding.authorize();
  } catch {
    return deny(MCP_DENIED, "team_plan_denied: context check failed");
  }
  if (!isActive() || signal?.aborted) {
    return deny(MCP_DENIED, "team_plan_denied: session ended while checking authorization");
  }
  if (!authorization.ok) {
    return deny(MCP_DENIED, `team_plan_denied: ${authorization.reason || "context invalid"}`);
  }
  if (!isCallerIdentity(authorization.caller)) {
    return deny(MCP_DENIED, "team_plan_denied: invalid host caller identity");
  }
  if (authorization.caller.role !== "lead") {
    return deny(MCP_DENIED, "team_plan_denied: caller is not the Lead");
  }
  if (authorization.caller.sessionId !== sessionKey) {
    return deny(MCP_DENIED, "team_plan_denied: caller does not match this session binding");
  }
  if (!isTurnContext(authorization.turn)) {
    return deny(MCP_DENIED, "team_plan_denied: invalid host turn context");
  }
  const caller: TeamPlanCaller = {
    instanceId: authorization.caller.instanceId,
    threadId: authorization.caller.threadId,
    memberId: authorization.caller.memberId,
    sessionId: authorization.caller.sessionId,
    role: "lead",
  };
  const turn: TeamPlanTurnContext = {
    turnId: authorization.turn.turnId,
    attemptId: authorization.turn.attemptId,
  };

  if (method === "initialize") {
    const protocolVersion = typeof request.params?.protocolVersion === "string"
      ? request.params.protocolVersion
      : "2024-11-05";
    return {
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "xacpx-team-plan", version: "1.0.0" },
      },
    };
  }
  if (method === "ping") return { result: {} };
  if (method === "tools/list") {
    return { result: { tools: [TEAM_PLAN_TOOL_DEFINITION] } };
  }
  if (method === "tools/call") {
    if (request.params?.name !== TEAM_PLAN_TOOL_NAME) {
      return deny(MCP_INVALID_PARAMS, `unknown tool: ${String(request.params?.name ?? "")}`);
    }
    const parsed = parseTeamPlanInput(request.params.arguments);
    if (!parsed.ok) return deny(MCP_INVALID_PARAMS, parsed.message);
    try {
      const receipt = await binding.receive({
        caller,
        plan: parsed.plan,
        bindingId: binding.bindingId,
        turn,
        turnMarker: parsed.turnMarker,
      });
      return toolOk(receipt);
    } catch (error) {
      return deny(MCP_INTERNAL_ERROR, `team_plan_receiver_failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return deny(MCP_METHOD_NOT_FOUND, `method not found: ${method}`);
}

/** Exported for tests to assert fail-closed tool errors without duplicating shapes. */
export const TEAM_PLAN_MCP_DENIED_CODE = MCP_DENIED;
export const TEAM_PLAN_MCP_INVALID_PARAMS_CODE = MCP_INVALID_PARAMS;
export const TEAM_PLAN_MCP_INTERNAL_ERROR_CODE = MCP_INTERNAL_ERROR;
export const TEAM_PLAN_MCP_METHOD_NOT_FOUND_CODE = MCP_METHOD_NOT_FOUND;
