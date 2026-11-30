import { paneKeyFor, type SplitColumn, type SplitPaneTarget } from "../stores/split-layout";

export interface SplitPickItem {
  key: string;
  kind: "session" | "bot";
  target: SplitPaneTarget;
  label: string;
  sub: string;
}

interface PickSessionRow {
  alias: string;
  displayName?: string | null;
  agent?: string | null;
}

interface PickInstance {
  id: string;
  name: string;
  online: boolean;
  sessions?: PickSessionRow[] | null;
}

interface PickBot {
  id: string;
  name: string;
  enabled: boolean;
  retired?: boolean | null;
}

/** The + split picker list and the mobile add-page sheet list the same targets:
 *  every online instance's sessions plus its enabled, non-retired Bots, minus
 *  whatever is already open. Pure over plain data so both call sites — and the
 *  unit test — share one ordering contract. */
export function buildSplitPickItems(
  instances: PickInstance[],
  botsByInstance: Record<string, PickBot[] | undefined>,
  taken: Set<string>,
): SplitPickItem[] {
  const items: SplitPickItem[] = [];
  for (const instance of instances) {
    if (!instance.online) continue;
    for (const session of instance.sessions ?? []) {
      const target: SplitPaneTarget = { kind: "session", instanceId: instance.id, sessionAlias: session.alias };
      if (taken.has(paneKeyFor(target))) continue;
      items.push({
        key: `session:${instance.id}:${session.alias}`,
        kind: "session",
        target,
        label: session.displayName || session.alias,
        sub: `${instance.name} · ${session.agent}`,
      });
    }
    for (const bot of botsByInstance[instance.id] ?? []) {
      if (!bot.enabled || bot.retired) continue;
      const target: SplitPaneTarget = { kind: "bot", instanceId: instance.id, botId: bot.id };
      if (taken.has(paneKeyFor(target))) continue;
      items.push({ key: `bot:${instance.id}:${bot.id}`, kind: "bot", target, label: bot.name, sub: instance.name });
    }
  }
  return items;
}

/** Pane keys of the columns already open in a layout — the picker's taken set. */
export function takenPaneKeys(columns: SplitColumn[]): Set<string> {
  return new Set(columns.map((column) => paneKeyFor(column.target)));
}
