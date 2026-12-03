import type {
  EvaluatedPermissionDecision,
  RuntimePermissionRequest,
} from "../bridge/engine/runtime/runtime-permission-resolver";
import {
  RuntimePermissionResolver,
  configFromRaw,
} from "../bridge/engine/runtime/runtime-permission-resolver";
import type { ElicitationInteractionBroker, ElicitationResult, RuntimeElicitationRequest } from "../interactions/elicitation-interaction-broker";
import type { PermissionInteractionBroker } from "../permissions/permission-interaction-broker";
import type { PermissionOutcome, RuntimePermissionInteractionRequest } from "../permissions/permission-types";

/** The live transport permission tuple A publishes through `replaceRuntimeConfig`. */
export interface RemotePermissionPolicyConfig {
  permissionMode: "approve-all" | "approve-reads" | "deny-all";
  nonInteractivePermissions: "deny" | "fail";
  permissionPolicy?: string;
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
  const raw: RuntimePermissionRequest = {
    sessionId: request.sessionKey ?? request.logicalSessionId ?? "",
    inferredKind: request.kind,
    raw: {
      toolCall: {
        title: request.title,
        kind: request.kind,
        name: request.title?.split(":")[0],
        input: request.rawInput,
      },
    },
  };
  return new RuntimePermissionResolver().evaluate(
    configFromRaw(0, config),
    raw,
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
  request: RuntimePermissionInteractionRequest;
}): Promise<{ outcome: PermissionOutcome }> {
  let decision: EvaluatedPermissionDecision;
  try {
    decision = evaluateRemotePermission(input.config, input.request);
  } catch {
    return { outcome: "reject_once" };
  }
  if (decision.outcome === "allow_once") return { outcome: "allow_once" };
  if (decision.outcome === "reject_once") return { outcome: "reject_once" };
  try {
    return { outcome: (await input.broker.requestPermission(input.request)).outcome };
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
