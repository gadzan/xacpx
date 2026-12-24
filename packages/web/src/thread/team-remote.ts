import { TEAM_REMOTE_CAPABILITY, type RuntimeStatus, type Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "./store";
import { isZhLocale } from "./team-role-templates";


export type TeamMachineDisabledReason = "offline" | "unsupported" | "disabled" | "";

export interface TeamMachineChoice {
  instanceId: string;
  name: string;
  isLocal: boolean;
  online: boolean;
  supported: boolean;
  disabled: boolean;
  reason: TeamMachineDisabledReason;
}

/** A store double may expose the machine list directly instead of the gate. */
interface StoreWithRemoteList extends ThreadEngine {
  remoteInstances?: (() => RuntimeStatus[]) | RuntimeStatus[];
}

/**
 * The machine list every device surface reads.
 *
 * On a real store this is already gated by `plugin-remote`, so turning that
 * block off collapses the switcher, the pickers and the per-member machine
 * labels in one place. A test double without the helper keeps the raw list.
 */
export function teamRemoteInstances(store: ThreadEngine, leadInstanceId?: string | null): RuntimeStatus[] {
  if (typeof store.deviceInstances === "function") return store.deviceInstances(leadInstanceId) ?? [];
  const scoped = (store as StoreWithRemoteList);
  const source = scoped.remoteInstances;
  if (typeof source === "function") return source() ?? [];
  if (Array.isArray(source)) return source;
  return store.data?.remoteInstances ?? [];
}

function instanceNameFor(store: ThreadEngine, instanceId: string): string {
  try {
    const name = store.instanceNameFor?.(instanceId)?.trim();
    if (name) return name;
  } catch {
    // A partial test store may not implement the name lookup.
  }
  return instanceId;
}

/** True only when Relay is confirmed and at least two same-account instances
 * are online (counting the Lead's own machine). This is the hard gate for all
 * device UI: single-machine mode must stay completely device-free. */
export function isTeamMultiMachine(store: ThreadEngine, leadInstanceId: string): boolean {
  if (!leadInstanceId) return false;
  if (store.isConfirmedRelay?.() !== true) return false;
  const online = new Set<string>([leadInstanceId]);
  for (const instance of teamRemoteInstances(store, leadInstanceId)) {
    if (!instance || typeof instance.instanceId !== "string" || !instance.instanceId.trim()) continue;
    if (instance.online === true) online.add(instance.instanceId);
  }
  return online.size > 1;
}

export function teamMachineChoices(
  store: ThreadEngine,
  leadInstanceId: string,
  locale: string | undefined,
): TeamMachineChoice[] {
  const instances = teamRemoteInstances(store, leadInstanceId);
  const seen = new Set<string>();
  if (leadInstanceId) seen.add(leadInstanceId);
  const localEntry = instances.find((entry) => entry.instanceId === leadInstanceId);
  const localName = localEntry?.name?.trim() || instanceNameFor(store, leadInstanceId);
  const choices: TeamMachineChoice[] = leadInstanceId
    ? [{
        instanceId: leadInstanceId,
        name: localName,
        isLocal: true,
        online: true,
        supported: true,
        disabled: false,
        reason: "",
      }]
    : [];
  for (const instance of instances) {
    if (!instance || typeof instance.instanceId !== "string" || !instance.instanceId.trim()) continue;
    if (seen.has(instance.instanceId)) continue;
    seen.add(instance.instanceId);
    const online = instance.online === true;
    const capabilities = Array.isArray(instance.capabilities) ? instance.capabilities : [];
    const supported = capabilities.includes(TEAM_REMOTE_CAPABILITY);
    let reason: TeamMachineDisabledReason = "";
    if (!online) reason = "offline";
    else if (!supported) reason = "unsupported";
    choices.push({
      instanceId: instance.instanceId,
      name: instance.name?.trim() || instanceNameFor(store, instance.instanceId),
      isLocal: false,
      online,
      supported,
      disabled: reason !== "",
      reason,
    });
  }
  // `locale` is accepted so callers keep one signature; labels are localized
  // by the component through `machineDisplayName`.
  void locale;
  return choices;
}

export function teamMachineChoice(
  store: ThreadEngine,
  leadInstanceId: string,
  instanceId: string,
  locale: string | undefined,
): TeamMachineChoice | undefined {
  const choices = teamMachineChoices(store, leadInstanceId, locale);
  return choices.find((choice) => choice.instanceId === instanceId);
}

export function machineDisplayName(choice: TeamMachineChoice | undefined, instanceId: string, locale: string | undefined): string {
  const name = choice?.name || instanceId;
  if (!choice?.isLocal) return name;
  return isZhLocale(locale) ? `${name}（本机）` : `${name} (This machine)`;
}

export function teamRemoteReasonText(reason: TeamMachineDisabledReason, locale: string | undefined): string {
  const zh = isZhLocale(locale);
  if (reason === "offline") return zh ? "离线" : "Offline";
  if (reason === "disabled") return zh ? "未启用跨设备团队" : "Cross-device teams disabled";
  if (reason === "unsupported") {
    return zh ? "未启用跨设备团队或版本不支持" : "Cross-device team disabled or update required";
  }
  return "";
}

export interface LeadWorkspaceRef {
  id?: string;
  name?: string;
}

/** Auto-preselect only when the choice is forced: exactly one workspace, or a
 * unique id/name match with the Lead workspace. Never pick arbitrarily. */
export function resolveRemoteWorkspaceSelection(
  workspaces: readonly Workspace[],
  leadWorkspace?: LeadWorkspaceRef | null,
): string {
  const list = workspaces.filter((workspace) => workspace && typeof workspace.id === "string" && workspace.id);
  if (list.length === 1) return list[0]!.id;
  if (list.length === 0) return "";
  const leadId = leadWorkspace?.id?.trim().toLowerCase() ?? "";
  const leadName = leadWorkspace?.name?.trim().toLowerCase() ?? "";
  const matches = list.filter((workspace) => {
    const id = workspace.id.trim().toLowerCase();
    const name = workspace.name?.trim().toLowerCase() ?? "";
    return (leadId && id === leadId) || (leadName && name === leadName);
  });
  return matches.length === 1 ? matches[0]!.id : "";
}

export function remoteWorkspaceErrorMessage(
  store: ThreadEngine,
  leadInstanceId: string,
  targetInstanceId: string,
  locale: string | undefined,
): string {
  const choice = teamMachineChoice(store, leadInstanceId, targetInstanceId, locale);
  const zh = isZhLocale(locale);
  if (!choice) return zh ? "目标机器不可用。" : "The target machine is unavailable.";
  if (choice.reason === "offline") return zh ? "目标机器离线，无法创建成员。" : "The target machine is offline; the member cannot be created.";
  if (choice.reason === "disabled") return zh ? "目标机器未启用跨设备团队。" : "Cross-device teams are disabled on the target machine.";
  if (choice.reason === "unsupported") {
    return zh
      ? "目标机器未启用跨设备团队或版本不支持。"
      : "Cross-device team disabled or update required on the target machine.";
  }
  return "";
}
