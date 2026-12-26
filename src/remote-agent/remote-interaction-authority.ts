import type {
  EvaluatedPermissionDecision,
  RuntimePermissionRequest,
} from "../bridge/engine/runtime/runtime-permission-resolver";
import {
  RuntimePermissionResolver,
  configFromRaw,
  readToolInputFromReq,
} from "../bridge/engine/runtime/runtime-permission-resolver";
import { normalizeToolCallForAutoReview } from "../acp/auto-review-normalize";
import type { ThreadPermissionModeId } from "../bridge/engine/runtime-engine-contract";
import {
  buildInteractionElicitationRequest,
  isAgentInteractionQuestion,
  readInteractionAnswerOptionId,
} from "../bridge/engine/runtime/agent-interaction-question";
import type { ElicitationInteractionBroker, ElicitationResult, RuntimeElicitationRequest } from "../interactions/elicitation-interaction-broker";
import type { PermissionInteractionBroker } from "../permissions/permission-interaction-broker";
import type { PermissionOutcome, RuntimePermissionInteractionRequest } from "../permissions/permission-types";

/** The live transport permission tuple A publishes through `replaceRuntimeConfig`. */
export interface RemotePermissionPolicyConfig {
  permissionMode: "approve-all" | "approve-reads" | "deny-all";
  nonInteractivePermissions: "deny" | "fail";
  permissionPolicy?: unknown;
  threadPermissionMode?: ThreadPermissionModeId;
}

/** A tool decision, or the exact answer chosen for an interaction question. */
export type RemotePermissionResolution =
  | { outcome: PermissionOutcome }
  | { outcome: "selected"; optionId: string };

function runtimePermissionRequest(request: RuntimePermissionInteractionRequest): RuntimePermissionRequest {
  return {
    sessionId: request.sessionKey ?? request.logicalSessionId ?? "",
    inferredKind: request.inferredKind ?? request.kind,
    // Remote hosts forward the complete ACP request whenever possible. The
    // flattened fallback keeps older peers working without synthesizing away
    // input/content/subject/description carriers.
    raw: request.raw ?? {
      toolCall: {
        toolCallId: request.toolCallId,
        title: request.title,
        kind: request.kind,
        input: request.input ?? request.rawInput,
        content: request.content,
      },
      subject: request.subject,
      description: request.description,
      inferredKind: request.inferredKind,
    },
  };
}

function normalizeRemotePermissionRequest(request: RuntimePermissionInteractionRequest): RuntimePermissionInteractionRequest {
  const rawInput = readToolInputFromReq(runtimePermissionRequest(request));
  return {
    ...request,
    ...(request.inferredKind ?? request.kind ? { kind: request.inferredKind ?? request.kind } : {}),
    ...(rawInput !== undefined ? { rawInput } : {}),
  };
}

/**
 * Evaluate a B-side request with the exact same resolver A uses for local
 * sessions. This is the authority: B must never widen `approve-all` past
 * `autoDeny` / `escalate` / `defaultAction`, and must never self-approve
 * before the human route is known.
 */
export function evaluateRemotePermission(
  config: RemotePermissionPolicyConfig,
  request: RuntimePermissionInteractionRequest,
): EvaluatedPermissionDecision {
  const cfg = configFromRaw(0, config);
  const req = runtimePermissionRequest(request);
  const interactiveAvailable = Boolean(request.interactionId);
  // A host tuple that already decides (deny-all / approve-all) stays
  // authoritative under `auto`: Tier-1 inserts below the policy levels
  // and above the mode tuple only for reads-baseline sessions, matching
  // the local resolver. Without this a deny-all owner would silently
  // widen reverse reads/writes the moment a remote thread defaults to
  // `auto` (AUTO-012 CI regression).
  if (cfg.threadPermissionMode === "auto" && cfg.permissionMode === "approve-reads") {
    // A-side authority for remote execution: normalize lexically only.
    // B-side paths are never resolved against A's filesystem, so exec
    // actions carry `destructivePathResolution: "unavailable"` and any
    // gray-zone verdict escalates to a human — B never self-approves.
    const action = normalizeToolCallForAutoReview(
      { raw: req.raw, inferredKind: req.inferredKind },
      { cwd: "", workspaceRoots: [], writableRoots: [], deviceHosted: true },
    );
    return new RuntimePermissionResolver().evaluate(cfg, req, {
      interactiveAvailable,
      autoReviewAction: action,
      workspaceRoots: [],
    });
  }
  return new RuntimePermissionResolver().evaluate(cfg, req, { interactiveAvailable });
}

/**
 * Resolve a B permission request on A. Policy decisions are final; anything
 * that needs a human goes through the real exact-turn broker, which fails
 * closed when no route exists.
 */
export async function resolveRemotePermissionRequest(input: {
  config: RemotePermissionPolicyConfig;
  broker: PermissionInteractionBroker;
  elicitationBroker?: ElicitationInteractionBroker;
  request: RuntimePermissionInteractionRequest;
}): Promise<RemotePermissionResolution> {
  const request = normalizeRemotePermissionRequest(input.request);
  // A question is not a tool approval: its offered options are answers, so
  // the tool policy must never see it (approve-all would pick an answer and
  // deny-all would reject the question). Reuse the local question bridge,
  // which renders the agent's options as a form and maps the chosen id back.
  if (isAgentInteractionQuestion(request.raw)) {
    if (!input.elicitationBroker) return { outcome: "cancel" };
    const synthesized = buildInteractionElicitationRequest(request.raw);
    if (!synthesized.ok) return { outcome: "cancel" };
    try {
      const result = await input.elicitationBroker.resolveElicitation({
        promptRequestId: request.requestId,
        elicitationRequestId: `question-${request.requestId}`,
        ...(request.interactionId ? { interactionId: request.interactionId } : {}),
        ...(request.agentName ? { agentName: request.agentName } : {}),
        request: synthesized.request,
      });
      if (result.action !== "accept") return { outcome: "cancel" };
      const optionId = readInteractionAnswerOptionId(result.content);
      return optionId === undefined ? { outcome: "cancel" } : { outcome: "selected", optionId };
    } catch {
      return { outcome: "cancel" };
    }
  }
  let decision: EvaluatedPermissionDecision;
  try {
    decision = evaluateRemotePermission(input.config, request);
  } catch {
    return { outcome: "reject_once" };
  }
  if (decision.outcome === "allow_once") return { outcome: "allow_once" };
  if (decision.outcome === "reject_once") return { outcome: "reject_once" };
  // Red-line verdicts are confirmed every time: strip `allow_always`
  // from the offered set before the human card is minted.
  const brokerRequest =
    decision.outcome === "needs_interaction" &&
    decision.autoReviewVerdict === "prompt-each-time" &&
    request.availableOutcomes
      ? { ...request, availableOutcomes: request.availableOutcomes.filter((o) => o !== "allow_always") }
      : request;
  try {
    return { outcome: (await input.broker.requestPermission(brokerRequest)).outcome };
  } catch {
    return { outcome: "reject_once" };
  }
}

/** Elicitation is a separate interaction surface and is never gated by tool permissions. */
export async function resolveRemoteElicitationRequest(input: {
  broker?: ElicitationInteractionBroker;
  request: RuntimeElicitationRequest;
  signal?: AbortSignal;
}): Promise<ElicitationResult> {
  if (!input.broker) return { action: "cancel" };
  try {
    return await input.broker.resolveElicitation(input.request, input.signal);
  } catch {
    return { action: "cancel" };
  }
}
