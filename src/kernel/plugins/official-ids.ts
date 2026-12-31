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

/**
 * Wave 4A (ARCH-004 §2.1, ARCH-005 §4): the 33 pre-Wave-4A official fragments
 * consolidate into 11 capability domains. Nine keep their plugin id (the
 * Wave 3 frontend bindings, ARCH-005 §1); the bot fragments merge into the
 * new `plugin-bots` domain. Domain ids are what `plugins.list` reports and
 * what `builtin-plugins.json` v2 persists; fragment ids survive only as
 * conservative-disable aliases below.
 */
export const BOTS_PLUGIN_ID = "plugin-bots";

/** PRED-004: the 12th independent official domain (no legacy fragments). */
export const PROMPT_PREDICTION_PLUGIN_ID = "plugin-prompt-prediction";

/** CP-012: the 13th independent official domain (no legacy fragments). */
export const CLAUDE_PLUGINS_PLUGIN_ID = "plugin-claude-plugins";

export const OFFICIAL_DOMAIN_IDS: readonly string[] = [
  FILES_PLUGIN_ID,
  TERMINAL_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  WORKSPACES_PLUGIN_ID,
  REMOTE_PLUGIN_ID,
  TEAM_PLUGIN_ID,
  "plugin-agent-net",
  "plugin-remote-control",
  "plugin-usage",
  SCHEDULER_PLUGIN_ID,
  BOTS_PLUGIN_ID,
  PROMPT_PREDICTION_PLUGIN_ID,
  CLAUDE_PLUGINS_PLUGIN_ID,
];

/**
 * Legacy pre-Wave-4A fragment id -> domain id, for every fragment whose id
 * changed. Fragments absorbed under the same id (e.g. `plugin-git` into
 * `plugin-files` is NOT same-id: `plugin-git` -> `plugin-files`) are all
 * listed; kept ids map to themselves only implicitly (no entry needed).
 */
export const LEGACY_OFFICIAL_PLUGIN_ALIASES: Readonly<Record<string, string>> = {
  "plugin-router": BOTS_PLUGIN_ID,
  "plugin-persona-bot": BOTS_PLUGIN_ID,
  "plugin-memory": BOTS_PLUGIN_ID,
  "plugin-group": BOTS_PLUGIN_ID,
  "plugin-topic": BOTS_PLUGIN_ID,
  "official-bot-capabilities": BOTS_PLUGIN_ID,
  "plugin-bot-lifecycle": BOTS_PLUGIN_ID,
  "plugin-group-orchestrator": BOTS_PLUGIN_ID,
  "plugin-topic-manager": BOTS_PLUGIN_ID,
  "plugin-native-sessions": BOTS_PLUGIN_ID,
  "plugin-agent-lifecycle": BOTS_PLUGIN_ID,
  "plugin-attachments": FILES_PLUGIN_ID,
  "plugin-files-explorer": FILES_PLUGIN_ID,
  "plugin-git": FILES_PLUGIN_ID,
  "plugin-terminal-session": TERMINAL_PLUGIN_ID,
  "plugin-instance-admin": WORKSPACES_PLUGIN_ID,
  "plugin-worktree": WORKSPACES_PLUGIN_ID,
  "plugin-collab-bus": TEAM_PLUGIN_ID,
  "plugin-team-remote": TEAM_PLUGIN_ID,
  "plugin-seamless-switch": "plugin-agent-net",
  "plugin-desktop-stream": DESKTOP_PLUGIN_ID,
  "plugin-trace": "plugin-usage",
  "plugin-run-receipts": "plugin-usage",
};

/**
 * Every fragment id that existed before Wave 4A but no longer registers
 * (33 fragments minus the 10 kept domain ids = the 23 alias keys). Reserved
 * forever: the market guard refuses registration under these ids so a
 * third party cannot impersonate an official fragment (ARCH-004 §2.4-5).
 */
export const LEGACY_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set(
  Object.keys(LEGACY_OFFICIAL_PLUGIN_ALIASES),
);

/**
 * Wave 2B domain exports, kept for compatibility: `plugin-team` is now the
 * single team domain (it absorbed `plugin-team-remote`), so the set holds
 * exactly the domain id.
 */
export const OFFICIAL_TEAM_PLUGIN_IDS: ReadonlySet<string> = new Set([TEAM_PLUGIN_ID]);

export const OFFICIAL_CAPABILITY_BLOCK_IDS: ReadonlySet<string> = new Set([
  FILES_PLUGIN_ID,
  TERMINAL_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  WORKSPACES_PLUGIN_ID,
  REMOTE_PLUGIN_ID,
]);

/**
 * Every built-in capability domain protected from market install/uninstall
 * and persisting its enabled flag: the 11 Wave 4A domains, the 12th
 * `plugin-prompt-prediction` domain (PRED-004), and the 13th
 * `plugin-claude-plugins` domain (CP-012).
 */
export const OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set(OFFICIAL_DOMAIN_IDS);
