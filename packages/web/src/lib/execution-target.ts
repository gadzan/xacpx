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

/** Merge a sparse authoritative effective target with the last known one.
 *  Omitted model/effort preserve only for the same agent; an omitted machine
 *  is the authoritative local machine and therefore clears a remote id. */
export function mergeEffectiveTarget(current: SwitchTargetDto | undefined, incoming: SwitchTargetDto): SwitchTargetDto {
  const sameAgent = current?.agent === incoming.agent;
  const merged: SwitchTargetDto = { ...current, agent: incoming.agent };
  if (!sameAgent) {
    delete merged.model;
    delete merged.effort;
    delete merged.resetModel;
    delete merged.resetEffort;
  }
  Object.assign(merged, incoming);
  delete merged.instanceId;
  if (incoming.instanceId !== undefined) merged.instanceId = incoming.instanceId;
  if (incoming.model === undefined && !incoming.resetModel && sameAgent && current?.model !== undefined) merged.model = current.model;
  if (incoming.resetModel === true) delete merged.model;
  else if (incoming.model !== undefined) delete merged.resetModel;
  if (incoming.effort === undefined && !incoming.resetEffort && sameAgent && current?.effort !== undefined) merged.effort = current.effort;
  if (incoming.resetEffort === true) delete merged.effort;
  else if (incoming.effort !== undefined) delete merged.resetEffort;
  return merged;
}
