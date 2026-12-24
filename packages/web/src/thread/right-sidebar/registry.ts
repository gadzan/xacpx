import { FileDiff, Files, Home, ListChecks, MessagesSquare, TerminalSquare, UsersRound } from "lucide-vue-next";
import type { RightSidebarTabKind, RightSidebarTabKindMeta } from "./types";
import { PLUGIN_ID } from "../plugin-gate";

/** Backend plugin ids that own sidebar surfaces, aliased from the one gate table. */
export const RSB_PLUGIN_FILES = PLUGIN_ID.files;
export const RSB_PLUGIN_TERMINAL = PLUGIN_ID.terminal;
export const RSB_PLUGIN_SCHEDULER = PLUGIN_ID.scheduler;
export const RSB_PLUGIN_TEAM = PLUGIN_ID.team;

const kinds = new Map<RightSidebarTabKind, RightSidebarTabKindMeta>();

/** Register (or replace) one tab kind. Wave 2/3 call this at module load with
 *  their own metadata; nothing else in the shell needs to change. */
export function registerTabKind(meta: RightSidebarTabKindMeta): void {
  kinds.set(meta.kind, meta);
}

export function unregisterTabKind(kind: RightSidebarTabKind): void {
  kinds.delete(kind);
}

export function getTabKind(kind: RightSidebarTabKind): RightSidebarTabKindMeta | undefined {
  return kinds.get(kind);
}

/** Enabled kinds in menu order — the add menu and the empty state. */
export function listTabKinds(): RightSidebarTabKindMeta[] {
  return [...kinds.values()].filter((meta) => meta.enabled).sort((a, b) => a.order - b.order);
}

/** Every registered kind, including the ones the add menu never offers. Gating
 *  has to see those too: an already-open member tab still has to be released
 *  when `plugin-team` goes away. */
export function listAllTabKinds(): RightSidebarTabKindMeta[] {
  return [...kinds.values()].sort((a, b) => a.order - b.order);
}

registerTabKind({
  kind: "file-browser",
  labelZh: "文件",
  labelEn: "Files",
  icon: Files,
  order: 10,
  singleton: true,
  enabled: true,
  category: "tool",
  pluginId: RSB_PLUGIN_FILES,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "review",
  labelZh: "审查",
  labelEn: "Review",
  icon: FileDiff,
  order: 20,
  singleton: true,
  enabled: true,
  category: "tool",
  requiresScope: true,
  // Kernel-resident: a review reads the conversation itself, so the microkernel
  // keeps it in the E0 empty shell. Declared explicitly rather than omitted.
  pluginId: undefined,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "terminal",
  labelZh: "终端",
  labelEn: "Terminal",
  icon: TerminalSquare,
  order: 30,
  // One tab per conversation's terminal: several may be open side by side.
  singleton: false,
  enabled: true,
  category: "tool",
  pluginId: RSB_PLUGIN_TERMINAL,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "background-tasks",
  labelZh: "后台任务",
  labelEn: "Tasks",
  icon: ListChecks,
  order: 40,
  singleton: true,
  enabled: true,
  category: "tool",
  requiresScope: true,
  pluginId: RSB_PLUGIN_SCHEDULER,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "side-chat",
  labelZh: "侧边追问",
  labelEn: "Side chat",
  icon: MessagesSquare,
  order: 50,
  singleton: false,
  enabled: true,
  category: "tool",
  requiresScope: true,
  // Kernel-resident: side chat forks the conversation, no plugin owns it.
  pluginId: undefined,
  defaultState: () => ({}),
});

// Member tabs are created through the member actions (new Worker / picker /
// reopen), never as a generic tool row; the metadata still gives persisted
// tabs their icon, fallback label and default state.
registerTabKind({
  kind: "team-host",
  labelZh: "主持",
  labelEn: "Host",
  icon: Home,
  order: 1,
  singleton: true,
  enabled: false,
  category: "member",
  requiresScope: true,
  pluginId: RSB_PLUGIN_TEAM,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "team-member",
  labelZh: "成员",
  labelEn: "Member",
  icon: UsersRound,
  order: 5,
  singleton: false,
  enabled: false,
  category: "member",
  requiresScope: true,
  pluginId: RSB_PLUGIN_TEAM,
  defaultState: () => ({}),
});
