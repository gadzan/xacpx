import type { CliMessages } from "../../types";

export const cli: CliMessages = {
  // HELP_LINES — usage text printed by --help and on unknown commands
  helpLines: [
    "Usage:",
    "xacpx run    - Run in the foreground",
    "xacpx start  - Start in the background",
    "xacpx status - Check daemon status",
    "xacpx stop   - Stop the daemon",
    "xacpx restart - Restart the background daemon",
    "xacpx update [--all|<name>] - Update xacpx and installed plugins",
    "xacpx channel|ch list|show|add|rm|enable|disable|login|logout [--account <id>] - Manage message channels (use --account for multi-bot)",
    "xacpx plugin list|add|update|remove|enable|disable|doctor|known - Manage plugins",
    "xacpx doctor - Run diagnostics",
    "xacpx version - Show version",
    "xacpx agent|agents list|add|rm|templates - Manage local agents",
    "xacpx adapter list|check [name]|update (<name>|--all)|set <name> <version>|reset <name>|uninstall <name> <release> - Manage ACP adapters",
    "xacpx adapter registry [set <url>|reset] - Manage the ACP adapter npm registry",
    "xacpx workspace list|add [name] [--raw]|rm <name> - Manage local workspaces (alias: ws)",
    "xacpx later|lt list|cancel <id> - Manage local scheduled tasks",
    "xacpx mcp-stdio [--coordinator-session <session>] [--source-handle <handle>] [--workspace <name>] - Start MCP stdio service",
    "xacpx session inspect <alias> | recover <alias> --expected-generation <gen> [--accept-legacy-orphan-risk] - Inspect or recover a stuck runtime session fence",
  ],

  localWebReady: (url, tokenRequired) =>
    `Local web workbench: ${url}${tokenRequired ? " (access token required)" : ""}`,

  // start command
  alreadyRunning: "xacpx is already running in the background",
  started: "xacpx started in the background",
  startFailed: (detail) => `xacpx failed to start: ${detail}`,

  // status command
  running: "xacpx is running",
  notRunning: "xacpx is not running",
  indeterminate: "xacpx process is still running but daemon metadata is incomplete or inconsistent",

  // stop command
  stopped: "xacpx stopped",

  // restart command
  restarting: "xacpx restarting...",
  restartNotRunning: "xacpx is not running, starting...",
  restartFailed: (detail) => `xacpx failed to restart: ${detail}`,
  restartIndeterminate: "xacpx process is still running but daemon metadata is incomplete or inconsistent",
  restartIndeterminateHint: "Verify the PID shown above and stop that process before retrying; do not delete runtime metadata while it is still alive.",

  // daemon log hints
  checkAppLog: (path) => `Check App Log: ${path}`,
  checkStderrLog: (path) => `Check Stderr: ${path}`,

  // workspace commands
  workspaceEmpty: "No workspaces yet.",
  workspaceListHeader: "Workspaces:",
  workspaceNameEmpty: "Workspace name cannot be empty.",
  workspaceNameUnderivable: (input) =>
    `Workspace name ${JSON.stringify(input)} has no letters or digits, so no valid name can be derived from it. Use a name with letters or digits, or pass --raw to keep it as is.`,
  workspaceNameSanitized: (sourceLabel, original, saved) =>
    `${sourceLabel} ${JSON.stringify(original)} contains special characters and was saved as "${saved}". Add --raw to keep the original name.`,
  workspaceSourceLabelDir: "Directory name",
  workspaceSourceLabelName: "Name",
  workspaceAlreadyExists: (name, cwd) => `Workspace "${name}" already exists: ${cwd}`,
  workspaceConflictPath: (name, cwd) => `Workspace "${name}" already exists with a different path: ${cwd}`,
  workspaceDedicatedConflict: (name) => `Workspace "${name}" is reserved for its Bot and cannot be replaced`,
  workspaceConflictHint: (name) => `Choose a different name, or run: xacpx workspace rm ${name}`,
  workspaceSaved: (name, cwd) => `Workspace "${name}" saved: ${cwd}`,
  workspaceNotFound: (name) => `Workspace "${name}" not found.`,
  workspaceDedicatedRemove: (name) => `Workspace "${name}" is reserved for its Bot. Remove the Bot (optionally deleting its workspace) instead.`,
  workspaceRemoved: (name) => `Workspace "${name}" removed`,
  workspaceRemoveDaemonRunning:
    "Cannot remove a workspace while the xacpx daemon is running (or its state is indeterminate): the daemon keeps its own config snapshot and session bindings, so editing config.json behind it can race a live delegation. Use /workspace rm in the console or the Control API, or run `xacpx stop` first.",
  workspaceRemoveDaemonStatusFailed: (message) =>
    `Cannot determine whether the xacpx daemon is running; refusing to edit config.json: ${message}`,
  workspaceRemoveStillReferenced: (name, references) =>
    `Cannot remove workspace "${name}": it is still referenced by ${references}. Remove those sessions/bindings first (start the daemon and use /session rm or /workspace rm).`,
  workspaceRemoveStateReadFailed: (message) =>
    `Cannot read state.json to check workspace references; refusing to edit config.json: ${message}`,

  // agent commands
  agentEmpty: "No agents yet.",
  agentListHeader: "Agent list:",
  agentTemplatesHeader: "Available agent templates:",
  agentNameEmpty: "Agent name cannot be empty.",
  agentUnsupportedTemplate: (templates) => `This agent template is not supported. Available: ${templates.join(", ")}`,
  agentAlreadyExists: (name) => `Agent "${name}" already exists`,
  agentAlreadyExistsDifferent: (name) => `Agent "${name}" already exists with a different configuration. Run: xacpx agent rm ${name}`,
  agentSaved: (name) => `Agent "${name}" saved`,
  agentNotFound: (name) => `Agent "${name}" not found.`,
  agentRemoved: (name) => `Agent "${name}" removed`,

  // adapter commands
  adapterListHeader: "Managed ACP adapters:",
  adapterListRow: (id, effective, defaultVersion, source) =>
    `${id}: effective=${effective} default=${defaultVersion} source=${source}`,
  adapterSourceDefault: "xacpx-default",
  adapterSourceConfigured: "configured",
  adapterUnsupported: (id) => `Unsupported managed adapter "${id}". Available: codex, claude`,
  adapterInvalidVersion: (version) => `Adapter version must be an exact semver value: ${version}`,
  adapterVersionUnavailable: (id, version) => `${id} adapter version ${version} is not published by npm.`,
  adapterLatestUnavailable: (id) => `Could not resolve the latest ${id} adapter version from npm.`,
  adapterCheckRow: (id, effective, latest) => `${id}: effective=${effective} latest=${latest}`,
  adapterAlreadyLatest: (id, version) => `${id} already uses the latest adapter version ${version}.`,
  adapterVerifying: (id, version) => `Verifying ${id} adapter ${version} with ACP initialize...`,
  adapterSaved: (id, version) => `${id} adapter version set to ${version}.`,
  adapterReset: (id, version) => `${id} adapter override removed; effective version is ${version}.`,
  adapterFailed: (id, detail) => `Failed to update ${id} adapter: ${detail}`,
  adapterRestartRequired: "Restart the xacpx daemon before using the new adapter settings.",
  adapterRegistryCurrent: (registry, source) => `Adapter registry: ${registry} (source=${source})`,
  adapterRegistrySaved: (registry) => `Adapter registry set to ${registry}.`,
  adapterRegistryReset: (registry) => `Adapter registry override removed; using ${registry}.`,
  adapterInvalidRegistry: (detail) => `Invalid adapter registry: ${detail}`,
  adapterInstalledHeader: "Installed managed adapter releases:",
  adapterInstalledRow: (id, releaseId, active) => `${id}: ${releaseId}${active ? " (active)" : ""}`,
  adapterPreinstalled: (id, version, releaseId) => `Preinstalled ${id} adapter ${version} as ${releaseId}.`,
  adapterUninstalled: (id, releaseId, alreadyMissing) => alreadyMissing
    ? `${id} adapter release ${releaseId} is already absent.`
    : `Uninstalled ${id} adapter release ${releaseId}.`,
  adapterUninstallProtected: (id, releaseId, reason) =>
    `Refused to uninstall ${id} adapter release ${releaseId}: ${reason}.`,

  // later commands
  laterIdEmpty: "Scheduled task ID cannot be empty.",
  laterNotFound: (id) => `Pending scheduled task #${id} not found.`,
  laterNotFoundHint: "Run xacpx later list to see current pending tasks.",
  laterCancelled: (id) => `Scheduled task #${id} cancelled`,

  // session fence recovery
  recoverLockBusy: "xacpx runtime is active; stop the daemon before recovery.",
  recoverLockBusyHint: "Run `xacpx stop` and retry, or review the active consumer lock.",
  recoverWindowsOnly: "session recovery requires Windows: it proves ownership through a generation-bound Job and Windows process identity.",
};
