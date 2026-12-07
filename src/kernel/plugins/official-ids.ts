import { OFFICIAL_BOT_PLUGIN_IDS } from "./bot-lego/ids.js";
import { OFFICIAL_CAPABILITY_PLUGIN_IDS } from "./capabilities/ids.js";
import { OFFICIAL_WAVE3_PLUGIN_IDS } from "./wave3/ids.js";
import { OFFICIAL_WAVE4_PLUGIN_IDS } from "./wave4/ids.js";

/** Every built-in block that is protected from market install/uninstall and persists its enabled flag. */
export const OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...OFFICIAL_BOT_PLUGIN_IDS,
  ...OFFICIAL_CAPABILITY_PLUGIN_IDS,
  ...OFFICIAL_WAVE3_PLUGIN_IDS,
  ...OFFICIAL_WAVE4_PLUGIN_IDS,
]);
