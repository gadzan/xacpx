import { OFFICIAL_BOT_PLUGIN_IDS } from "./bot-lego/ids.js";
import { OFFICIAL_CAPABILITY_PLUGIN_IDS } from "./capabilities/ids.js";
import { OFFICIAL_WAVE3_PLUGIN_IDS } from "./wave3/ids.js";
import { OFFICIAL_WAVE4_PLUGIN_IDS } from "./wave4/ids.js";
import { OFFICIAL_WAVE17_PLUGIN_IDS } from "./wave17/ids.js";
import { OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS } from "./run-receipts/ids.js";
import { OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS } from "./wave19-agent-net/ids.js";
import { OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS } from "./wave19-remote-control/ids.js";
import { OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS } from "./wave20-seamless-switch/ids.js";
import { OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS } from "./wave21-agent-lifecycle/ids.js";
import { OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS } from "./wave27-desktop-stream/ids.js";
import { SCHEDULER_PLUGIN_ID } from "./scheduler-plugin.js";

/** Wave 2A capability blocks promoted from kernel-builtin blocks to first-class official plugins. */
export const FILES_PLUGIN_ID = "plugin-files";
export const TERMINAL_PLUGIN_ID = "plugin-terminal";
export const DESKTOP_PLUGIN_ID = "plugin-desktop";
export const WORKSPACES_PLUGIN_ID = "plugin-workspaces";
export const REMOTE_PLUGIN_ID = "plugin-remote";

/** Wave 2B team blocks promoted from bootstrap direct mounts to first-class official plugins. */
export const TEAM_PLUGIN_ID = "plugin-team";
export const TEAM_REMOTE_PLUGIN_ID = "plugin-team-remote";

export const OFFICIAL_TEAM_PLUGIN_IDS: ReadonlySet<string> = new Set([
  TEAM_PLUGIN_ID,
  TEAM_REMOTE_PLUGIN_ID,
]);

export const OFFICIAL_CAPABILITY_BLOCK_IDS: ReadonlySet<string> = new Set([
  FILES_PLUGIN_ID,
  TERMINAL_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  WORKSPACES_PLUGIN_ID,
  REMOTE_PLUGIN_ID,
]);

/** Every built-in block that is protected from market install/uninstall and persists its enabled flag. */
export const OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...OFFICIAL_BOT_PLUGIN_IDS,
  ...OFFICIAL_CAPABILITY_PLUGIN_IDS,
  ...OFFICIAL_WAVE3_PLUGIN_IDS,
  ...OFFICIAL_WAVE4_PLUGIN_IDS,
  ...OFFICIAL_WAVE17_PLUGIN_IDS,
  ...OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS,
  ...OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS,
  ...OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS,
  ...OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS,
  ...OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS,
  ...OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS,
  SCHEDULER_PLUGIN_ID,
  ...OFFICIAL_CAPABILITY_BLOCK_IDS,
  ...OFFICIAL_TEAM_PLUGIN_IDS,
]);
