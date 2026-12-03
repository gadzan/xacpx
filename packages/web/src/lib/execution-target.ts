import type { SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";

/** Execution identity used by switch comparisons. `instanceId` is reserved for
 *  the upcoming remote target picker; omitted means the current instance. */
export interface EffectiveExecutionTarget {
  instanceId?: string;
  agent: string;
  model?: string;
  effort?: string;
}

export function sameExecutionTarget(left: EffectiveExecutionTarget, right: EffectiveExecutionTarget): boolean {
  return (left.instanceId === undefined || right.instanceId === undefined || left.instanceId === right.instanceId)
    && left.agent === right.agent
    && (left.model ?? "") === (right.model ?? "")
    && (left.effort ?? "") === (right.effort ?? "");
}

export function executionTargetKey(target: EffectiveExecutionTarget): string {
  return JSON.stringify([target.instanceId ?? null, target.agent, target.model ?? null, target.effort ?? null]);
}

export function completeExecutionTarget(target: EffectiveExecutionTarget, current: EffectiveExecutionTarget): SwitchTargetDto {
  return {
    ...(target.instanceId ?? current.instanceId ? { instanceId: target.instanceId ?? current.instanceId } : {}),
    agent: target.agent,
    model: target.model ?? current.model ?? "",
    effort: target.effort ?? current.effort ?? "",
  };
}
