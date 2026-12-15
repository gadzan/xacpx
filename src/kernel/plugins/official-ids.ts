import { OFFICIAL_BOT_PLUGIN_IDS } from "./bot-lego/ids.js";
import { OFFICIAL_CAPABILITY_PLUGIN_IDS } from "./capabilities/ids.js";
import { OFFICIAL_WAVE3_PLUGIN_IDS } from "./wave3/ids.js";
import { OFFICIAL_WAVE4_PLUGIN_IDS } from "./wave4/ids.js";
import { OFFICIAL_WAVE17_PLUGIN_IDS } from "./wave17/ids.js";
import { OFFICIAL_TEAM_PLUGIN_IDS } from "./team/ids.js";
import { OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS } from "./run-receipts/ids.js";
import { OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS } from "./wave19-agent-net/ids.js";
import { OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS } from "./wave19-remote-control/ids.js";
import { OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS } from "./wave20-seamless-switch/ids.js";
import { OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS } from "./wave21-agent-lifecycle/ids.js";
import { OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS } from "./wave27-desktop-stream/ids.js";
import { SCHEDULER_PLUGIN_ID } from "./scheduler-plugin.js";

/** Every built-in block that is protected from market install/uninstall and persists its enabled flag. */
export const OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...OFFICIAL_BOT_PLUGIN_IDS,
  ...OFFICIAL_CAPABILITY_PLUGIN_IDS,
  ...OFFICIAL_WAVE3_PLUGIN_IDS,
  ...OFFICIAL_WAVE4_PLUGIN_IDS,
  ...OFFICIAL_WAVE17_PLUGIN_IDS,
  ...OFFICIAL_TEAM_PLUGIN_IDS,
  ...OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS,
  ...OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS,
  ...OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS,
  ...OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS,
  ...OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS,
  ...OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS,
  SCHEDULER_PLUGIN_ID,
]);
