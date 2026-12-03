import type { PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";

export type PendingSwitch = SwitchIntentDto | PendingTopicSwitchDto;

export function switchTargetParts(target: SwitchTargetDto): string[] {
  return [...(target.instanceId ? [`@${target.instanceId}`] : []), target.agent, target.model, target.effort].filter((part): part is string => !!part);
}

export function switchTargetLabel(target: SwitchTargetDto): string {
  return switchTargetParts(target).join(" · ");
}
