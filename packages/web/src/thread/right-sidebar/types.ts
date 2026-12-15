import type { Component } from "vue";
import type { ThreadEngine, ThreadScope } from "../store";

/** Every tab surface the right sidebar can host. Wave 2/3 register the ones
 *  they own; Wave 1 ships `file-browser` and `terminal`. */
export type RightSidebarTabKind =
  | "file-browser"
  | "terminal"
  | "split-thread"
  | "collab"
  | "team"
  | "review"
  | "background-tasks"
  | "side-chat";

export interface RightSidebarTabState<T = Record<string, unknown>> {
  id: string;
  kind: RightSidebarTabKind;
  title?: string;
  state: T;
}

/**
 * The contract every tab body component accepts. Wave 2/3 bodies plug into
 * `RightSidebarShell`'s `#body` slot without the shell knowing their kind.
 */
export interface RightSidebarTabBodyProps {
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId: string;
  active: boolean;
  locale?: string;
  state?: Record<string, unknown>;
}

/** Emits every tab body may raise; the host decides what each one does. */
export interface RightSidebarTabBodyEmits {
  patchState: [patch: Record<string, unknown>];
  openScope: [scope: ThreadScope];
  openFile: [payload: { path: string; line?: number }];
  openDiff: [payload: { path: string; staged?: boolean }];
  titleChange: [title: string];
}

/** Registration metadata for one tab kind. `enabled: false` keeps a kind out
 *  of the add menu while still letting a body render it. */
export interface RightSidebarTabKindMeta {
  kind: RightSidebarTabKind;
  labelZh: string;
  labelEn: string;
  icon: Component;
  order: number;
  singleton: boolean;
  enabled: boolean;
  /** Needs a host conversation (`scope`): hidden from add entries while none is open. */
  requiresScope?: boolean;
  defaultState: () => Record<string, unknown>;
}
