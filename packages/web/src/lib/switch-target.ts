import type { PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";

export type PendingSwitch = SwitchIntentDto | PendingTopicSwitchDto;

export interface SwitchLabelOptions {
  ownerInstanceId?: string;
  /** Human machine name for an instance id. Falls back to the id. */
  machineName?: (instanceId: string) => string;
  /** Include the machine when it differs from the owner. */
  includeMachine?: boolean;
}

export function switchTargetParts(target: SwitchTargetDto, options: SwitchLabelOptions = {}): string[] {
  const owner = options.ownerInstanceId;
  const execution = target.instanceId ?? owner;
  const showMachine = options.includeMachine === true && !!execution && execution !== owner;
  const machine = showMachine && execution ? (options.machineName?.(execution) ?? execution) : undefined;
  return [machine ? `@${machine}` : undefined, target.agent, target.model, target.effort]
    .filter((part): part is string => !!part);
}

export function switchTargetLabel(target: SwitchTargetDto, options: SwitchLabelOptions = {}): string {
  return switchTargetParts(target, options).join(" · ");
}
