import { FileDiff, Files, Home, ListChecks, MessagesSquare, TerminalSquare, UsersRound } from "lucide-vue-next";
import type { RightSidebarTabKind, RightSidebarTabKindMeta } from "./types";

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

registerTabKind({
  kind: "file-browser",
  labelZh: "文件",
  labelEn: "Files",
  icon: Files,
  order: 10,
  singleton: true,
  enabled: true,
  category: "tool",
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
  defaultState: () => ({}),
});
