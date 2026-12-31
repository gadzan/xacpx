/**
 * Runtime boundary for the Runtime ENGINE (plan §11, G13). Everything above it
 * consumes the xacpx-owned types in runtime-contract.ts; underneath sits the
 * native ACP base in src/acp/ (client, session store, agent registry), so this
 * module — and every other file in src/ — imports no third-party runtime
 * package.
 *
 * Responsibilities kept here and nowhere else:
 * - the permission/elicitation translation between ACP wire shapes and the
 *   xacpx-owned request/decision vocabulary the worker speaks;
 * - the plan-entry / turn-result normalization used by the event boundary.
 */
import type {
  NewSessionRequest,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from "@agentclientprotocol/sdk";

import { createNativeAcpRuntime, mapEvents, type AcpClientFactory, type ClaudeLocalPluginRef } from "../../../acp/native-acp-runtime";

export type { ClaudeLocalPluginRef };
import type { AcpClientOptions } from "../../../acp/acp-client";
import type { AcpProcessLifecycle } from "../../../acp/acp-process";
import type { TeamToolsHost } from "./team-tools";
import type {
  XacpxConfigSnapshot,
  XacpxNonInteractivePermissions,
  XacpxPermissionMode,
  XacpxRuntimeSessionHandle,
  XacpxTurnHandle,
  XacpxTurnResult,
} from "./runtime-contract";
import {
  readOfferedPermissionOptions,
  toUpstreamPermissionDecision,
  type UpstreamPermissionDecision,
} from "./runtime-permission-decision";

export type XacpxMcpServers = NewSessionRequest["mcpServers"];

/**
 * Permission request handed to the daemon. `raw` is the exact ACP
 * `session/request_permission` payload (`toolCall`, `options`), never a
 * reduced copy: the resolver reads the tool identity and title from it.
 */
export interface XacpxPermissionRequest {
  sessionId: string;
  raw: unknown;
  inferredKind?: string;
}

/** xacpx-owned decision, mapped onto the agent's own offered options. */
export type XacpxPermissionDecision = UpstreamPermissionDecision;

/**
 * ACP elicitation mode as advertised by the agent side. The adapter forwards
 * only what the daemon truthfully supports; an empty list advertises no
 * `elicitation` capability at all.
 */
export type XacpxElicitationMode = "form" | "url";

/**
 * The exact JSON-RPC id of the outer `elicitation/create` request, preserved
 * as-is (string | number | null) — never stringified, never regenerated.
 */
export type XacpxElicitationRequestId = string | number | null;

/** Exact context handed to the elicitation handler. */
export interface XacpxElicitationContext {
  requestId: XacpxElicitationRequestId;
  /** Aborts with the elicitation request itself or its owning prompt turn. */
  signal: AbortSignal;
}

/** Raw ACP `CreateElicitationRequest` — normalized above the adapter. */
export type XacpxElicitationRequest = unknown;

/**
 * xacpx-owned elicitation decision. Mirrors the three ACP actions exactly:
 * `decline` is a user choice, `cancel` is everything else (timeout, abort,
 * unsupported surface, malformed schema, plugin failure).
 */
export type XacpxElicitationResponse =
  | {
      action: "accept";
      content?: Record<string, string | number | boolean | string[]> | null;
    }
  | { action: "decline" }
  | { action: "cancel" };

export interface XacpxElicitationHandler {
  (
    request: XacpxElicitationRequest,
    context: XacpxElicitationContext,
  ): Promise<XacpxElicitationResponse>;
}

export interface CreateXacpxRuntimeAdapterOptions {
  /** xacpx-owned ACP session store directory. */
  stateDir: string;
  permissionMode: XacpxPermissionMode;
  /**
   * Policy for prompts that cannot reach a human. Applied by the worker's own
   * resolver; accepted here so the construction contract stays one shape.
   */
  nonInteractivePermissions?: XacpxNonInteractivePermissions;
  permissionPolicy?: unknown;
  /**
   * Narrow per-worker registry (plan §35): exact argv overrides for the agents
   * this worker launches, instead of syncing the whole xacpx agent config.
   */
  agentOverrides?: Record<string, string | string[]>;
  /**
   * Trusted child-only agent environment (plan B1). Snapshotted at
   * construction; applies to probes, first launch and reconnects alike. Never
   * persisted to the session record, never touches the worker's own process.env.
   */
  agentProcessEnv?: Record<string, string>;
  /**
   * Agent-child env allow/block lists. Omitted on both keeps the
   * inherit-everything default; an empty allowlist is meaningful (essentials
   * only). Explicit agentProcessEnv grants still apply on top.
   */
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  /**
   * Agent-root lifecycle observer (plan B2). Awaited admission boundary:
   * rejecting onBeforeSpawn/onSpawned aborts startup. Covers ACP agent roots
   * only — never terminal/descendant cleanup.
   */
  processLifecycle?: AcpProcessLifecycle;
  /** Host-side permission resolution (policy rules, modes, human UI). */
  onPermissionRequest?: (
    req: XacpxPermissionRequest,
    ctx: { signal: AbortSignal },
  ) => Promise<XacpxPermissionDecision | undefined>;
  /** Host-side session update observer, including advertisements during ensure. */
  onSessionUpdate?: AcpClientOptions["onSessionUpdate"];
  /**
   * ACP elicitation modes to advertise to the agent. Empty/undefined means NO
   * elicitation capability at all — the agent then never sends one instead of
   * routing into a pipeline that can only cancel.
   */
  elicitationModes?: readonly XacpxElicitationMode[];
  mcpServers?: NewSessionRequest["mcpServers"];
  /** Adapter-level Claude local plugins (CP-005); per-ensure input overrides when present. */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  /** Replaceable host Lead team-tools receiver; absent keeps team tools off. */
  teamToolsHost?: TeamToolsHost;
  /** Test seam: replaces the ACP client factory. */
  clientFactory?: AcpClientFactory;
}

export interface XacpxEnsureInput {
  sessionKey: string;
  agent: string;
  cwd?: string;
  resumeSessionId?: string;
  signal?: AbortSignal;
  sessionOptions?: {
    model?: string;
  };
  /** Driver discriminant (CP-005 R2, P1-1): runtime aliases hide the Claude driver. */
  driver?: string;
  /** Per-session Claude local plugins (CP-005); overrides adapter-level list when present. */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
}
export interface XacpxTurnAttachment {
  mediaType: string;
  data: string;
}
export interface XacpxStartTurnInput {
  handle: XacpxRuntimeSessionHandle;
  text: string;
  attachments?: XacpxTurnAttachment[];
  /**
   * Elicitation handler for this turn. The native runtime hands it the real
   * ACP request plus its exact requestId/signal; the xacpx response maps
   * explicitly onto the ACP action.
   */
  onElicitation?: XacpxElicitationHandler;
}

export interface XacpxRuntimeAdapter {
  ensure(input: XacpxEnsureInput): Promise<XacpxRuntimeSessionHandle>;
  startTurn(input: XacpxStartTurnInput): XacpxTurnHandle;
  setMode(handle: XacpxRuntimeSessionHandle, mode: string): Promise<void>;
  /** Applies a model through the agent's own set-model path (config fallback). */
  setModel(handle: XacpxRuntimeSessionHandle, model: string): Promise<void>;
  /**
   * Applies a config option and returns the agent-accepted snapshot (plan B3).
   * `undefined` when the agent reported no accepted state.
   */
  setConfigOption(
    handle: XacpxRuntimeSessionHandle,
    key: string,
    value: string,
  ): Promise<XacpxConfigSnapshot | undefined>;
  getStatus(handle: XacpxRuntimeSessionHandle): Promise<unknown>;
  cancel(handle: XacpxRuntimeSessionHandle): Promise<void>;
  close(
    handle: XacpxRuntimeSessionHandle,
    options?: { discardPersistentState?: boolean },
  ): Promise<void>;
  /**
   * Reconfigure the restricted team tools MCP server on a warm session between
   * turns by resuming the same ACP session id; never called while a turn runs.
   */
  syncTeamTools?(handle: XacpxRuntimeSessionHandle): Promise<void>;
  /** Agent-advertised session list (ACP `session/list`). */
  listSessions(
    handle: XacpxRuntimeSessionHandle,
    params?: { cursor?: string },
  ): Promise<{ sessions: Array<{ sessionId: string; cwd: string; title?: string | null }>; nextCursor?: string | null }>;
}

/** Preserve the ACP JSON-RPC id exactly; an id-less correlation stays null. */
function toXacpxRequestId(requestId: unknown): XacpxElicitationRequestId {
  if (typeof requestId === "string") return requestId;
  if (typeof requestId === "number" && Number.isFinite(requestId)) return requestId;
  return null;
}

/**
 * Translate an xacpx decision onto the ACP response shape. Kind-based outcomes
 * resolve against the agent's OWN offered options (exact kind, then its
 * sibling) and cancel when nothing matches — the same resolution the agent
 * applies to a bare kind.
 */
function toAcpPermissionResponse(
  decision: XacpxPermissionDecision | undefined,
  request: RequestPermissionRequest,
): RequestPermissionResponse {
  if (!decision) return { outcome: { outcome: "cancelled" } };
  if (decision.outcome === "selected") {
    return { outcome: { outcome: "selected", optionId: decision.optionId } };
  }
  const resolved = toUpstreamPermissionDecision(decision.outcome, readOfferedPermissionOptions(request));
  return resolved.outcome === "selected"
    ? { outcome: { outcome: "selected", optionId: resolved.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

export function createXacpxRuntimeAdapter(
  options: CreateXacpxRuntimeAdapterOptions,
): XacpxRuntimeAdapter {
  const permissionBridge: AcpClientOptions["onPermissionRequest"] | undefined = options.onPermissionRequest
    ? async (request, context) => {
        const decision = await options.onPermissionRequest!(
          {
            sessionId: request.sessionId,
            raw: request,
            ...(typeof request.toolCall?.kind === "string" ? { inferredKind: request.toolCall.kind } : {}),
          },
          { signal: context.signal },
        );
        return toAcpPermissionResponse(decision, request);
      }
    : undefined;

  const runtime = createNativeAcpRuntime({
    stateDir: options.stateDir,
    permissionMode: options.permissionMode,
    ...(options.nonInteractivePermissions
      ? { nonInteractivePermissions: options.nonInteractivePermissions }
      : {}),
    ...(options.agentOverrides ? { agentOverrides: options.agentOverrides } : {}),
    ...(options.agentProcessEnv ? { agentProcessEnv: options.agentProcessEnv } : {}),
    ...(options.agentProcessEnvAllow !== undefined
      ? { agentProcessEnvAllow: options.agentProcessEnvAllow }
      : {}),
    ...(options.agentProcessEnvBlock !== undefined
      ? { agentProcessEnvBlock: options.agentProcessEnvBlock }
      : {}),
    ...(options.processLifecycle ? { processLifecycle: options.processLifecycle } : {}),
    ...(options.elicitationModes ? { elicitationModes: [...options.elicitationModes] } : {}),
    ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
    ...(options.claudePlugins ? { claudePlugins: options.claudePlugins } : {}),
    ...(options.teamToolsHost ? { teamToolsHost: options.teamToolsHost } : {}),
    ...(options.clientFactory ? { clientFactory: options.clientFactory } : {}),
    ...(options.onSessionUpdate ? { onSessionUpdate: options.onSessionUpdate } : {}),
    ...(permissionBridge ? { onPermissionRequest: permissionBridge } : {}),
  });

  return {
    ensure: (input) => runtime.ensure(input),
    startTurn: (input) =>
      runtime.startTurn({
        ...input,
        ...(input.onElicitation
          ? {
              onElicitation: async (request, context) =>
                input.onElicitation!(request, {
                  requestId: toXacpxRequestId(context.requestId),
                  signal: context.signal,
                }),
            }
          : {}),
      }),
    setMode: (handle, mode) => runtime.setMode(handle, mode),
    setModel: (handle, model) => runtime.setModel(handle, model),
    setConfigOption: (handle, key, value) => runtime.setConfigOption(handle, key, value),
    getStatus: (handle) => runtime.getStatus(handle),
    cancel: (handle) => runtime.cancel(handle),
    close: (handle, closeOptions) => runtime.close(handle, closeOptions),
    ...(runtime.syncTeamTools ? { syncTeamTools: (handle) => runtime.syncTeamTools!(handle) } : {}),
    listSessions: (handle, params) => runtime.listSessions(handle, params),
  };
}

/**
 * Narrow the agent-accepted config response to the xacpx-owned snapshot (plan
 * B3). `void` stays `undefined` — no accepted state was reported. Only stable
 * id/currentValue cross this boundary; sibling-option changes the agent made
 * alongside are visible as entries, never as SDK objects.
 */
export function toConfigSnapshot(response: unknown): XacpxConfigSnapshot | undefined {
  if (!response || typeof response !== "object" || !("configOptions" in response)) return undefined;
  const rawOptions = response.configOptions;
  if (!Array.isArray(rawOptions)) return undefined;
  return {
    options: rawOptions.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || !("id" in entry)) return [];
      const id = entry.id;
      if (typeof id !== "string") return [];
      const current = "currentValue" in entry ? entry.currentValue : undefined;
      if (typeof current === "string") return [{ id, currentValue: current }];
      if (typeof current === "boolean") return [{ id, currentValue: String(current) }];
      return [{ id }];
    }),
  };
}

/** Re-exported so Runtime callers keep one import site for the event stream. */
export { mapEvents };

export async function mapResult(result: Promise<{
  status: "completed" | "cancelled" | "failed";
  stopReason?: string;
  _meta?: Record<string, unknown> | null;
  error?: { message: string; code?: string; detailCode?: string; retryable?: boolean };
}>): Promise<XacpxTurnResult> {
  const settled = await result;
  if (settled.status === "failed") {
    return { status: "failed", error: settled.error ?? { message: "runtime turn failed" } };
  }
  // Lossless opaque pass-through (plan B4): `_meta` becomes narrow `meta`.
  // Failed turns never carry meta, even if a producer attached one.
  const meta = settled._meta === undefined ? undefined : settled._meta;
  return settled.status === "cancelled"
    ? { status: "cancelled", ...(settled.stopReason ? { stopReason: settled.stopReason } : {}), ...(meta !== undefined ? { meta } : {}) }
    : { status: "completed", ...(settled.stopReason ? { stopReason: settled.stopReason } : {}), ...(meta !== undefined ? { meta } : {}) };
}
