import { useDirectBotsStore } from "../stores/direct-bots";
import { useFilesStore } from "../stores/files";
import { useInstancesStore } from "../stores/instances";
import type { SplitPaneTarget } from "../stores/split-layout";

/**
 * How a split pane names and describes itself. Column headers, the drag pill,
 * mobile page bars and the mobile page sheets all say the same thing about the
 * same pane, so the wording lives here once instead of drifting per call site.
 * Reads the stores lazily so callers stay plain (they are all components of the
 * dashboard, where the pinia instance is already active).
 */
export function splitTargetName(target: SplitPaneTarget): string {
  if (target.kind === "session") {
    return useInstancesStore().findSessionRow(target.instanceId, target.sessionAlias)?.displayName
      || target.sessionAlias;
  }
  return (useDirectBotsStore().botsByInstance[target.instanceId] ?? []).find((bot) => bot.id === target.botId)?.name
    || target.botId;
}

/** The second line: "instance · agent" for a session, the instance for a Bot. */
export function splitTargetSub(target: SplitPaneTarget): string {
  const instances = useInstancesStore();
  const instanceName = instances.byId(target.instanceId)?.name ?? target.instanceId;
  if (target.kind === "bot") return instanceName;
  const agent = instances.findSessionRow(target.instanceId, target.sessionAlias)?.agent;
  return agent ? `${instanceName} · ${agent}` : instanceName;
}

/** The agent driver behind a session pane, for its glyph. */
export function splitTargetDriver(target: SplitPaneTarget): string | null | undefined {
  if (target.kind !== "session") return undefined;
  const instances = useInstancesStore();
  const row = instances.findSessionRow(target.instanceId, target.sessionAlias);
  return row?.driver ?? instances.byId(target.instanceId)?.agents.find((agent) => agent.name === row?.agent)?.driver;
}

/** A Bot's own driver, for its avatar glyph. */
export function splitBotDriver(target: SplitPaneTarget, botAgent: string | null | undefined): string | null | undefined {
  if (!botAgent) return undefined;
  return useInstancesStore().byId(target.instanceId)?.agents.find((agent) => agent.name === botAgent)?.driver;
}

/** A session pane's branch, shown on its mobile page bar. */
export function splitTargetBranch(target: SplitPaneTarget): string | null {
  if (target.kind !== "session") return null;
  const instances = useInstancesStore();
  const workspace = instances.findSessionRow(target.instanceId, target.sessionAlias)?.workspace;
  return useFilesStore().gitSummaryFor(target.instanceId, workspace)?.branch ?? null;
}
