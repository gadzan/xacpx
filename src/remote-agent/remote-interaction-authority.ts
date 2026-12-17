import type {
  EvaluatedPermissionDecision,
  RuntimePermissionRequest,
} from "../bridge/engine/runtime/runtime-permission-resolver";
import {
  RuntimePermissionResolver,
  configFromRaw,
  readToolInputFromReq,
} from "../bridge/engine/runtime/runtime-permission-resolver";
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
  return new RuntimePermissionResolver().evaluate(
    configFromRaw(0, config),
    runtimePermissionRequest(request),
    { interactiveAvailable: Boolean(request.interactionId) },
  );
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
  try {
    return { outcome: (await input.broker.requestPermission(request)).outcome };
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
