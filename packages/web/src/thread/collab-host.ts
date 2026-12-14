import type { InjectionKey } from "vue";
import type { ThreadScope } from "./store";

/**
 * Host hook for the collaboration workspace. A workbench shell that can show
 * it in a right-sidebar tab provides this; returning `true` means the host
 * opened it, so the pane must not also open its own drawer. Returning `false`
 * (mobile, or a pane embedded outside the shell's panes) keeps the drawer.
 */
export type OpenCollabInHost = (scope: ThreadScope) => boolean;

export const COLLAB_HOST_KEY: InjectionKey<OpenCollabInHost> = Symbol("xacpx.collab-host");
