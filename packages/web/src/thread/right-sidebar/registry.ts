import { Columns2, FileDiff, Files, ListChecks, MessagesSquare, TerminalSquare, Users, UsersRound } from "lucide-vue-next";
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
  requiresScope: true,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "collab",
  labelZh: "协作",
  labelEn: "Collab",
  icon: Users,
  order: 60,
  singleton: true,
  enabled: true,
  requiresScope: true,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "team",
  labelZh: "团队",
  labelEn: "Team",
  icon: UsersRound,
  order: 65,
  singleton: true,
  enabled: true,
  requiresScope: true,
  defaultState: () => ({}),
});

registerTabKind({
  kind: "split-thread",
  labelZh: "分栏会话",
  labelEn: "Split thread",
  icon: Columns2,
  order: 70,
  // Each split tab binds its own conversation.
  singleton: false,
  enabled: true,
  requiresScope: true,
  defaultState: () => ({}),
});
