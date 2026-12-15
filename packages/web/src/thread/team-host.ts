import type { InjectionKey } from "vue";
import type { ThreadScope } from "./store";

/** Host hook for the conversation-level Team surface. When the workbench can
 *  host it beside the chat (desktop right sidebar) or in the mobile sheet it
 *  returns true; a standalone pane falls back to its own entry behavior. */
export type OpenTeamInHost = (scope: ThreadScope) => boolean;

export const TEAM_HOST_KEY: InjectionKey<OpenTeamInHost> = Symbol("xacpx.team-host");
