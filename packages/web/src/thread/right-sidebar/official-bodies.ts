import BackgroundTasksTabBody from "./tabs/BackgroundTasksTabBody.vue";
import TeamMemberTabBody from "./tabs/TeamMemberTabBody.vue";
import FilesPanel from "../../components/FilesPanel.vue";
import { registerRightSidebarBody } from "./bodies";
import { RSB_PLUGIN_FILES, RSB_PLUGIN_SCHEDULER, RSB_PLUGIN_TEAM } from "./registry";

/**
 * The official bodies for plugin-owned tab kinds.
 *
 * They are registered once at module load, exactly like the tab-kind metadata,
 * so `WorkbenchShell.vue` can render any of them through the registry instead
 * of importing each component and keeping a `v-if` chain in sync with the
 * plugin catalogue. When Wave 3 turns a surface into a real marketplace plugin,
 * only its `registerRightSidebarBody` call has to move.
 *
 * Kernel-resident kinds (`review`, `side-chat`) are deliberately absent: they
 * are imported directly by the shell and never gated.
 */
registerRightSidebarBody({ kind: "file-browser", component: FilesPanel });
registerRightSidebarBody({ kind: "background-tasks", component: BackgroundTasksTabBody });
registerRightSidebarBody({ kind: "team-member", component: TeamMemberTabBody });

/** Plugin id each registered kind answers to, for tests and the slot guard. */
export const OFFICIAL_BODY_PLUGIN_IDS: Readonly<Partial<Record<string, string>>> = {
  "file-browser": RSB_PLUGIN_FILES,
  "background-tasks": RSB_PLUGIN_SCHEDULER,
  "team-member": RSB_PLUGIN_TEAM,
};
