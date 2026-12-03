import type { SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";

/** Resolved execution identity. `instanceId` is never optional here: the owner
 *  machine is explicit, so comparing or keying a target can never mistake an
 *  omitted id for "any machine". */
export interface EffectiveExecutionTarget {
  instanceId: string;
  agent: string;
  model?: string;
  effort?: string;
}

export function normalizeExecutionInstanceId(value: string | undefined, ownerInstanceId: string): string {
  return value || ownerInstanceId;
}

export function sameExecutionTarget(left: EffectiveExecutionTarget, right: EffectiveExecutionTarget): boolean {
  return left.instanceId === right.instanceId
    && left.agent === right.agent
    && (left.model ?? "") === (right.model ?? "")
    && (left.effort ?? "") === (right.effort ?? "");
}

export function executionTargetKey(target: EffectiveExecutionTarget): string {
  return JSON.stringify([target.instanceId, target.agent, target.model ?? null, target.effort ?? null]);
}

/**
 * Build the wire target without ever sending an empty model/effort string.
 * Omitted fields preserve on the same agent; explicitly returning to the
 * adapter default uses `resetModel` / `resetEffort`. An agent change omits the
 * field so the new agent's default applies.
 */
export function completeExecutionTarget(target: EffectiveExecutionTarget, current: EffectiveExecutionTarget): SwitchTargetDto {
  const result: SwitchTargetDto = { instanceId: target.instanceId, agent: target.agent };
  const sameAgent = target.agent === current.agent;
  if (target.model !== undefined) result.model = target.model;
  else if (sameAgent && current.model !== undefined) result.resetModel = true;
  if (target.effort !== undefined) result.effort = target.effort;
  else if (sameAgent && current.effort !== undefined) result.resetEffort = true;
  return result;
}
