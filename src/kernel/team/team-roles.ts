import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { EngineSessionInput } from "../../bridge/engine/runtime-engine-contract";
import type { DbSession } from "../../threads/db";

/** Exact permission tuple used for read-only roles; it never widens deny-all. */
export const READ_ONLY_PERMISSION = {
  permissionMode: "approve-reads" as const,
  permissionPolicy: {
    autoApprove: ["read", "search"],
    defaultAction: "deny" as const,
  },
};

export interface TeamRoleDefinition {
  id: string;
  name: string;
  description: string;
  prompt: string;
  readOnly: boolean;
  builtin: boolean;
  defaultAgent?: string;
  defaultModel?: string;
  defaultEffort?: string;
  createdAt?: string;
  updatedAt?: string;
}

export const BUILTIN_TEAM_ROLES: readonly TeamRoleDefinition[] = [
  {
    id: "developer",
    name: "Developer",
    description: "Reads the code first, makes the smallest coherent change, and verifies it.",
    prompt: "Read the relevant code before editing. Make the smallest self-consistent change that solves the task, and leave unrelated code untouched. Do not overwrite another member's work. Run the relevant checks yourself, then report changed files, verification results, and any remaining limitations. When a blocking ambiguity remains, state the assumption you chose and why.",
    readOnly: false,
    builtin: true,
  },
  {
    id: "reviewer",
    name: "Reviewer",
    description: "Strictly read-only review focused on concrete defects and missing evidence.",
    prompt: "Act strictly read-only: do not edit files or run commands that change state. Inspect the work for concrete defects first, especially correctness, regressions, security issues, and missing evidence. Cite file paths and line numbers. Separate blocking findings from suggestions. Do not approve anything you could not verify, and say clearly what remains unverified.",
    readOnly: true,
    builtin: true,
  },
  {
    id: "tester",
    name: "Tester",
    description: "Reproduces and verifies behavior on real user paths, then adds focused tests.",
    prompt: "Verify behavior on the real user path rather than only against mocks. Reproduce a failure before fixing or extending tests. Keep changes focused on tests and verification evidence. Report the commands you ran, actual results, and any unverified boundaries. Never change product behavior just to make a test suite green. Distinguish observed facts from assumptions.",
    readOnly: false,
    builtin: true,
  },
  {
    id: "designer",
    name: "Designer",
    description: "Designs restrained, coherent interface details from user goals and the existing visual system.",
    prompt: "Start from the user's goal and the existing visual system. Reduce choices and dead states rather than adding decoration. Keep visuals restrained: a unified palette, few shadows, and colors reserved for meaningful focus. Verify responsive behavior, keyboard use, and motion preferences. Deliver either a concrete implementation or an annotated specification with acceptance criteria.",
    readOnly: false,
    builtin: true,
  },
  {
    id: "researcher",
    name: "Researcher",
    description: "Strictly read-only evidence gathering with sources, tradeoffs, and open questions.",
    prompt: "Act strictly read-only and do not modify files or state. Gather evidence from the repository, documentation, and authoritative sources. Separate facts from inferences and cite paths or URLs for each material claim. Compare options and their tradeoffs. Finish with a concise decision summary and the specific questions that still need a decision.",
    readOnly: true,
    builtin: true,
  },
];

const BUILTIN_BY_ID = new Map(BUILTIN_TEAM_ROLES.map((role) => [role.id, role]));
const BUILTIN_NAMES = new Set(BUILTIN_TEAM_ROLES.map((role) => role.name.trim().toLowerCase()));

export interface RoleTemplateRow {
  id: string;
  name: string;
  description: string;
  prompt: string;
  read_only: number;
  default_agent: string | null;
  default_model: string | null;
  default_effort: string | null;
  created_at: string;
  updated_at: string;
}

export interface TeamRoleResolutionInput {
  roleTemplateId?: string;
  roleName?: string;
  rolePrompt?: string;
  readOnly?: boolean;
}

export interface TeamRoleSnapshot {
  templateId: string | null;
  name: string;
  prompt: string;
  readOnly: boolean;
  defaultAgent?: string;
  defaultModel?: string;
  defaultEffort?: string;
}

export function builtinTeamRole(id: string): TeamRoleDefinition | undefined {
  return BUILTIN_BY_ID.get(id);
}

export function builtinTeamRoleIds(): string[] {
  return BUILTIN_TEAM_ROLES.map((role) => role.id);
}

export function builtinTeamRoleNames(): string[] {
  return [...BUILTIN_NAMES];
}

export function roleTemplateFromRow(row: RoleTemplateRow): TeamRoleDefinition {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    prompt: row.prompt,
    readOnly: row.read_only === 1,
    builtin: false,
    ...(row.default_agent ? { defaultAgent: row.default_agent } : {}),
    ...(row.default_model ? { defaultModel: row.default_model } : {}),
    ...(row.default_effort ? { defaultEffort: row.default_effort } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validName(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length < 1 || trimmed.length > 100) {
    throw new RpcError("team-role-invalid", "role name must be 1..100 characters after trimming");
  }
  return trimmed;
}

function validPrompt(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length < 1 || trimmed.length > 8_000) {
    throw new RpcError("team-role-invalid", "role prompt must be 1..8000 characters after trimming");
  }
  return trimmed;
}

function normalizeOptionalText(value: unknown, max: number, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new RpcError("team-role-invalid", `${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) {
    throw new RpcError("team-role-invalid", `${field} must be 1..${max} characters after trimming`);
  }
  return trimmed;
}

/**
 * Resolve a role template or inline overrides into the immutable snapshot
 * stored on a member row. No role fields means a free blank worker.
 */
export function resolveRoleSnapshot(
  db: DbSession,
  input: TeamRoleResolutionInput,
  options: { includeLiveDefaultsForInline?: boolean } = {},
): TeamRoleSnapshot | null {
  const hasInline = input.roleName !== undefined || input.rolePrompt !== undefined || input.readOnly !== undefined;
  const hasCompleteInline = (input.roleName?.trim().length ?? 0) > 0 && (input.rolePrompt?.trim().length ?? 0) > 0;
  if (input.roleTemplateId !== undefined) {
    const templateId = input.roleTemplateId.trim();
    if (!templateId) throw new RpcError("team-role-invalid", "roleTemplateId must not be blank");
    const builtin = builtinTeamRole(templateId);
    const row = builtin ? undefined : db.get<RoleTemplateRow>(
      "SELECT * FROM team_role_templates WHERE id = ?",
      [templateId],
    );
    if (builtin && builtin.readOnly && input.readOnly === false) {
      throw new RpcError("team-role-builtin-immutable", `built-in read-only role cannot be downgraded: ${templateId}`);
    }
    if (builtin || row) {
      const baseName = builtin ? builtin.name : row!.name;
      const basePrompt = builtin ? builtin.prompt : row!.prompt;
      const baseReadOnly = builtin ? builtin.readOnly : row!.read_only === 1;
      const name = input.roleName !== undefined ? validName(input.roleName) : baseName;
      const prompt = input.rolePrompt !== undefined ? validPrompt(input.rolePrompt) : basePrompt;
      const readOnly = input.readOnly !== undefined ? input.readOnly : baseReadOnly;
      if (hasCompleteInline && !options.includeLiveDefaultsForInline) {
        // A saved preset carries a complete inline role snapshot. Never read
        // live template defaults for it: editing the source template must not
        // drift a preset that was already saved.
        return { templateId, name, prompt, readOnly };
      }
      const defaultAgent = builtin ? builtin.defaultAgent : row!.default_agent ?? undefined;
      const defaultModel = builtin ? builtin.defaultModel : row!.default_model ?? undefined;
      const defaultEffort = builtin ? builtin.defaultEffort : row!.default_effort ?? undefined;
      return {
        templateId,
        name,
        prompt,
        readOnly,
        ...(defaultAgent ? { defaultAgent } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
      };
    }
    if (!hasCompleteInline) {
      throw new RpcError("team-role-template-not-found", `role template not found: ${templateId}`);
    }
    return {
      templateId,
      name: validName(input.roleName),
      prompt: validPrompt(input.rolePrompt),
      readOnly: input.readOnly === true,
    };
  }
  if (!hasInline) return null;
  const name = validName(input.roleName);
  const prompt = validPrompt(input.rolePrompt);
  return {
    templateId: null,
    name,
    prompt,
    readOnly: input.readOnly === true,
  };
}

/** Wave 2B: team tables live in plugin-team's SQLite file, not the core
 *  database. Callers holding a core session (the turn scheduler's
 *  permission path) must degrade to "not a team member" instead of
 *  throwing `no such table` when plugin-team is absent; plugin-team
 *  registers a live provider for the enabled path. */
function safeTeamGet<T>(read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function roleRowForThread(db: DbSession, threadId: string): {
  role_template_id: string | null;
  role_name: string | null;
  role_prompt: string | null;
  role_read_only: number;
} | undefined {
  type RoleRow = {
    role_template_id: string | null;
    role_name: string | null;
    role_prompt: string | null;
    role_read_only: number;
  };
  return safeTeamGet(() => db.get<RoleRow>(
    `SELECT role_template_id, role_name, role_prompt, role_read_only
     FROM team_members WHERE member_thread_id = ? LIMIT 1`,
    [threadId],
  )) ?? safeTeamGet(() => db.get<RoleRow>(
    `SELECT role_template_id, role_name, role_prompt, role_read_only
     FROM team_remote_links WHERE member_thread_id = ? LIMIT 1`,
    [threadId],
  ));
}

export function resolveRoleSnapshotForThread(db: DbSession, threadId: string): TeamRoleSnapshot | null {
  const row = roleRowForThread(db, threadId);
  if (!row) return null;
  const name = row.role_name?.trim() ?? "";
  const prompt = row.role_prompt?.trim() ?? "";
  if (!name || !prompt) return null;
  return {
    templateId: row.role_template_id ?? null,
    name,
    prompt,
    readOnly: row.role_read_only === 1,
  };
}

function runtimePermissionMode(
  runtimeConfig: { permissionMode?: string } | string | undefined,
): string | undefined {
  if (typeof runtimeConfig === "string") return runtimeConfig;
  return runtimeConfig?.permissionMode;
}

/**
 * Enforce the read-only host tuple for read-only roles. Never widens deny-all;
 * every other explicit or default mode is replaced by the exact plan tuple.
 */
export function applyTeamRolePermission(
  db: DbSession,
  threadId: string,
  permissionOverride: Pick<EngineSessionInput, "permissionMode" | "permissionPolicy" | "threadPermissionMode"> | undefined,
  runtimeConfig?: { permissionMode?: string } | string,
): Pick<EngineSessionInput, "permissionMode" | "permissionPolicy" | "threadPermissionMode"> | undefined {
  const row = safeTeamGet(() => db.get<{ role_read_only: number }>(
    "SELECT role_read_only FROM team_members WHERE member_thread_id = ? LIMIT 1",
    [threadId],
  )) ?? safeTeamGet(() => db.get<{ role_read_only: number }>(
    "SELECT role_read_only FROM team_remote_links WHERE member_thread_id = ? LIMIT 1",
    [threadId],
  ));
  if (!row || row.role_read_only !== 1) return permissionOverride;
  if (permissionOverride?.permissionMode === "deny-all") return permissionOverride;
  if (runtimePermissionMode(runtimeConfig) === "deny-all") {
    return { permissionMode: "deny-all" };
  }
  return {
    permissionMode: READ_ONLY_PERMISSION.permissionMode,
    permissionPolicy: {
      autoApprove: [...READ_ONLY_PERMISSION.permissionPolicy.autoApprove],
      defaultAction: READ_ONLY_PERMISSION.permissionPolicy.defaultAction,
    },
  };
}

export function normalizeRoleOptionalText(value: unknown, max: number, field: string): string | undefined {
  return normalizeOptionalText(value, max, field);
}
