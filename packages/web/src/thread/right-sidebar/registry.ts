import { Files, TerminalSquare } from "lucide-vue-next";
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
  kind: "terminal",
  labelZh: "终端",
  labelEn: "Terminal",
  icon: TerminalSquare,
  order: 20,
  // One tab per conversation's terminal: several may be open side by side.
  singleton: false,
  enabled: true,
  defaultState: () => ({}),
});
