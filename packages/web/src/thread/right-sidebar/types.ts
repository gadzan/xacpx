import type { Component } from "vue";
import type { BotAvatarConfig } from "../../lib/bot-avatar/types";
import type { ThreadEngine, ThreadScope } from "../store";
import type { TeamMember, TeamMemberKind, TeamMemberState } from "../team-client";

/** Every tab surface the right sidebar can host. */
export type RightSidebarTabKind =
  | "file-browser"
  | "terminal"
  | "review"
  | "background-tasks"
  | "side-chat"
  | "team-member"
  /** The Lead conversation parked in the sidebar while a member takes the main pane. */
  | "team-host"
  /** Legacy runtime kinds kept only until the host workbench moves to
   *  `team-member`; they are never registered, listed or restored. */
  | "team"
  | "split-thread";

export interface RightSidebarTabState<T = Record<string, unknown>> {
  id: string;
  kind: RightSidebarTabKind;
  title?: string;
  state: T;
}

/** The persisted and runtime identity of one right-sidebar member tab. */
export interface TeamMemberTabState {
  leadThreadId: string;
  memberThreadId: string;
  instanceId: string;
  kind: TeamMemberKind;
  label: string;
}

/** Extra live presentation data a host can hand to the tab bar. */
export interface TeamMemberTabInfo extends TeamMemberTabState {
  /** Lead/team instance that owns the membership row. */
  teamInstanceId?: string;
  status?: TeamMemberState;
  avatar?: BotAvatarConfig;
  driver?: string | null;
  /** Neutral machine info, only present while multi-machine mode is active. */
  machineName?: string;
  machineOnline?: boolean;
}

export interface TeamMemberDetachedPayload {
  member: TeamMember;
  leadScope: ThreadScope;
  memberScope: ThreadScope;
  /** Reattaches the member and resolves with the server's authoritative row. */
  undo: () => Promise<TeamMember>;
}

/**
 * The contract every tab body component accepts. Bodies plug into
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
  /** Add-menu grouping: member tabs are created from the team picker/worker
   *  flow, tools from the generic tab list. */
  category?: "member" | "tool";
  /** Needs a host conversation (`scope`): hidden from add entries while none is open. */
  requiresScope?: boolean;
  defaultState: () => Record<string, unknown>;
  /**
   * Backend plugin that owns this tab kind. `undefined` marks a kernel-resident
   * kind (review, side chat) that is never gated: the microkernel keeps it even
   * in the E0 empty shell.
   */
  pluginId?: string;
}
