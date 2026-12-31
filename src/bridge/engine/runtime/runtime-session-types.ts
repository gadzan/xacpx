import type { XacpxPermissionMode } from "./runtime-contract";
import type { ThreadPermissionModeId } from "../runtime-engine-contract";
import type { ClaudeLocalPluginRef } from "../../../acp/native-acp-runtime";

/** In-process Runtime session payloads. No wire encoding belongs here. */
export interface RuntimeSessionEnsureParams {
  logicalSessionId?: string;
  sessionKey: string;
  agent: string;
  cwd?: string;
  stateDir: string;
  permissionMode: XacpxPermissionMode;
  nonInteractivePermissions?: "deny" | "fail";
  permissionPolicy?: unknown;
  threadPermissionMode?: ThreadPermissionModeId;
  /** PR-2 pooled read-only auto-review session marker (see EngineSessionInput). */
  autoReviewSession?: boolean;
  agentOverrides?: Record<string, string | string[]>;
  resumeSessionId?: string;
  model?: string;
  effort?: string;
  permissionGeneration?: number;
  mcpCoordinatorSession?: string;
  mcpSourceHandle?: string;
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  workerGeneration?: string;
  elicitationModes?: readonly ("form" | "url")[];
  /** Claude local plugins for this session (CP-005); already stripped by the engine for read-only/restricted sessions. */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  /** Persistent root for Claude plugin state links (CP-005). */
  claudePluginStateRoot?: string;
  /** Precomputed plugin fingerprint carried into ensure params for the session-side mirror (CP-005 R2). */
  claudePluginsFingerprint?: string;
  /** Driver discriminant (CP-005 R2, P1-1): managed aliases like `xacpx-managed-claude-<hash>` must not hide the Claude driver. */
  driver?: string;
}

export function agentProcessEnvIdentityKey(
  env: Record<string, string> | undefined,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (env === undefined) return null;
  if (platform === "win32") {
    const folded = new Map<string, string>();
    for (const [key, value] of Object.entries(env)) folded.set(key.toUpperCase(), value);
    return JSON.stringify([...folded.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
  return JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function agentEnvListIdentityKey(list: readonly string[] | undefined): string | null {
  if (list === undefined) return null;
  return JSON.stringify([...list].sort());
}

/**
 * Canonical plugin-set identity (CP-005 R2, P1-2): the EFFECTIVE plugin
 * list decides first — stripped/empty means no identity key at all, so a
 * bare fingerprint left over from a stripped caller can never rotate a
 * read-only session. Only a non-empty list honors the explicit fingerprint.
 */
export function claudePluginsIdentityKey(
  plugins: readonly ClaudeLocalPluginRef[] | undefined,
  fingerprint: string | undefined,
): string | null {
  if (!plugins || plugins.length === 0) return null;
  if (fingerprint !== undefined && fingerprint !== "") return `fp:${fingerprint}`;
  const paths = [...new Set(plugins.map((plugin) => plugin.path))].sort();
  return JSON.stringify(paths);
}

export interface RuntimeSessionPromptParams {
  text: string;
  attachments?: Array<{ mediaType: string; data: string }>;
  interactionId?: string;
  requestingAgentName?: string;
  /** PR-2: daemon thread/turn identity for SQLite intent projection. */
  threadId?: string;
  turnId?: string;
  /** PR-2: requester authority context for Tier-2 review. */
  requesterAuthority?: "owner" | "guest" | "unknown";
  requesterSource?: "direct" | "group";
  /** PR-2: pooled reviewer turn marker (never re-enters Tier-2). */
  autoReviewSession?: boolean;
}

export interface RuntimeSessionPermissionUpdate {
  generation: number;
  permissionMode?: XacpxPermissionMode;
  nonInteractivePermissions?: "deny" | "fail";
  permissionPolicy?: unknown | null;
  threadPermissionMode?: ThreadPermissionModeId | null;
  clearPermissionPolicy?: boolean;
}

export interface RuntimeSessionPermissionRequestPayload {
  logicalSessionId: string;
  sessionKey: string;
  requestId: string;
  toolCallId: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  policyGeneration: number;
  workerGeneration: string;
  interactionId?: string;
  availableOutcomes?: Array<"allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel">;
  /** PR-2 Tier-2 metadata (optional, backward compatible). */
  autoReviewReason?: string;
  autoReviewUnavailable?: boolean;
  autoReviewUnavailableReason?: "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable";
}

export interface RuntimeSessionPermissionDecisionParams {
  requestId: string;
  toolCallId: string;
  policyGeneration: number;
  decision: { outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" };
}

export interface RuntimeSessionElicitationRequestPayload {
  logicalSessionId: string;
  sessionKey: string;
  promptRequestId: string;
  elicitationRequestId: string;
  interactionId?: string;
  agentName?: string;
  acpRequestId: string | number | null;
  request: unknown;
  workerGeneration: string;
}

export type RuntimeElicitationDecision =
  | { action: "accept"; content?: Record<string, string | number | boolean | string[]> | null }
  | { action: "decline" }
  | { action: "cancel" };

export interface RuntimeSessionElicitationDecisionParams {
  promptRequestId: string;
  elicitationRequestId: string;
  decision: RuntimeElicitationDecision;
}
