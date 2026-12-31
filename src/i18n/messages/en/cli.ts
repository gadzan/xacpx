export const cli = {
  // HELP_LINES — usage text printed by --help and on unknown commands
  helpLines: [
    "Usage:",
    "xacpx run    - Run in the foreground",
    "xacpx start  - Start in the background",
    "xacpx status - Check daemon status",
    "xacpx stop   - Stop the daemon",
    "xacpx restart - Restart the background daemon",
    "xacpx update [--all|<name>] - Update xacpx and installed plugins",
    "xacpx auto-update status|enable|disable [--window HH:00+Hh] - Manage daemon idle auto-update",
    "xacpx channel|ch list|show|add|rm|enable|disable|login|logout [--account <id>] - Manage message channels (use --account for multi-bot)",
    "xacpx plugin list|add|install|update|remove|uninstall|enable|disable|doctor|known - Manage plugins",
    "xacpx claude-plugin marketplace|catalog|search|inspect|install|list|enable|disable|update|uninstall|scan-local - Manage Claude Code plugins (offline)",
    "xacpx web status|use|preview|reset|scaffold - Manage the replaceable Web Shell (offline-safe)",
    "xacpx doctor - Run diagnostics",
    "xacpx version - Show version",
    "xacpx agent|agents list|add|rm|templates - Manage local agents",
    "xacpx adapter list|check [name]|update (<name>|--all)|set <name> <version>|reset <name>|uninstall <name> <release> - Manage ACP adapters",
    "xacpx adapter registry [set <url>|reset] - Manage the ACP adapter npm registry",
    "xacpx workspace list|add [name] [--raw]|rm <name> - Manage local workspaces (alias: ws)",
    "xacpx later|lt list|cancel <id> - Manage local scheduled tasks",
    "xacpx mcp-stdio [--coordinator-session <session>] [--source-handle <handle>] [--workspace <name>] - Start MCP stdio service",
  ],

  localWebReady: (url: string, tokenRequired: boolean) =>
    `Local web workbench: ${url}${tokenRequired ? " (access token required)" : ""}`,

  // start command
  alreadyRunning: "xacpx is already running in the background",
  started: "xacpx started in the background",
  startFailed: (detail: string) => `xacpx failed to start: ${detail}`,

  // status command
  running: "xacpx is running",
  notRunning: "xacpx is not running",
  indeterminate: "xacpx process is still running but daemon metadata is incomplete or inconsistent",

  // stop command
  stopped: "xacpx stopped",

  // restart command
  restarting: "xacpx restarting...",
  restartNotRunning: "xacpx is not running, starting...",
  restartFailed: (detail: string) => `xacpx failed to restart: ${detail}`,
  restartIndeterminate: "xacpx process is still running but daemon metadata is incomplete or inconsistent",
  restartIndeterminateHint: "Verify the PID shown above and stop that process before retrying; do not delete runtime metadata while it is still alive.",

  // daemon log hints
  checkAppLog: (path: string) => `Check App Log: ${path}`,
  checkStderrLog: (path: string) => `Check Stderr: ${path}`,

  // workspace commands
  workspaceEmpty: "No workspaces yet.",
  workspaceListHeader: "Workspaces:",
  workspaceNameEmpty: "Workspace name cannot be empty.",
  workspaceNameUnderivable: (input: string) =>
    `Workspace name ${JSON.stringify(input)} has no letters or digits, so no valid name can be derived from it. Use a name with letters or digits, or pass --raw to keep it as is.`,
  workspaceNameSanitized: (sourceLabel: string, original: string, saved: string) =>
    `${sourceLabel} ${JSON.stringify(original)} contains special characters and was saved as "${saved}". Add --raw to keep the original name.`,
  workspaceSourceLabelDir: "Directory name",
  workspaceSourceLabelName: "Name",
  workspaceAlreadyExists: (name: string, cwd: string) => `Workspace "${name}" already exists: ${cwd}`,
  workspaceConflictPath: (name: string, cwd: string) => `Workspace "${name}" already exists with a different path: ${cwd}`,
  workspaceDedicatedConflict: (name: string) => `Workspace "${name}" is reserved for its Bot and cannot be replaced`,
  workspaceConflictHint: (name: string) => `Choose a different name, or run: xacpx workspace rm ${name}`,
  workspaceSaved: (name: string, cwd: string) => `Workspace "${name}" saved: ${cwd}`,
  workspaceNotFound: (name: string) => `Workspace "${name}" not found.`,
  workspaceDedicatedRemove: (name: string) => `Workspace "${name}" is reserved for its Bot. Remove the Bot (optionally deleting its workspace) instead.`,
  workspaceRemoved: (name: string) => `Workspace "${name}" removed`,
  workspaceRemoveDaemonRunning:
    "Cannot remove a workspace while the xacpx daemon is running (or its state is indeterminate): the daemon keeps its own config snapshot and session bindings, so editing config.json behind it can race a live delegation. Use /workspace rm in the console or the Control API, or run `xacpx stop` first.",
  workspaceRemoveDaemonStatusFailed: (message: string) =>
    `Cannot determine whether the xacpx daemon is running; refusing to edit config.json: ${message}`,
  workspaceRemoveStillReferenced: (name: string, references: string) =>
    `Cannot remove workspace "${name}": it is still referenced by ${references}. Remove those sessions/bindings first (start the daemon and use /session rm or /workspace rm).`,
  workspaceRemoveStateReadFailed: (message: string) =>
    `Cannot read state.json to check workspace references; refusing to edit config.json: ${message}`,

  // agent commands
  agentEmpty: "No agents yet.",
  agentListHeader: "Agent list:",
  agentTemplatesHeader: "Available agent templates:",
  agentNameEmpty: "Agent name cannot be empty.",
  agentUnsupportedTemplate: (templates: string[]) => `This agent template is not supported. Available: ${templates.join(", ")}`,
  agentAlreadyExists: (name: string) => `Agent "${name}" already exists`,
  agentAlreadyExistsDifferent: (name: string) => `Agent "${name}" already exists with a different configuration. Run: xacpx agent rm ${name}`,
  agentSaved: (name: string) => `Agent "${name}" saved`,
  agentNotFound: (name: string) => `Agent "${name}" not found.`,
  agentRemoved: (name: string) => `Agent "${name}" removed`,

  // adapter commands
  adapterListHeader: "Managed ACP adapters:",
  adapterListRow: (id: string, effective: string, defaultVersion: string, source: string) =>
    `${id}: effective=${effective} default=${defaultVersion} source=${source}`,
  adapterSourceDefault: "xacpx-default",
  adapterSourceConfigured: "configured",
  adapterUnsupported: (id: string) => `Unsupported managed adapter "${id}". Available: codex, claude`,
  adapterInvalidVersion: (version: string) => `Adapter version must be an exact semver value: ${version}`,
  adapterVersionUnavailable: (id: string, version: string) => `${id} adapter version ${version} is not published by npm.`,
  adapterLatestUnavailable: (id: string) => `Could not resolve the latest ${id} adapter version from npm.`,
  adapterCheckRow: (id: string, effective: string, latest: string) => `${id}: effective=${effective} latest=${latest}`,
  adapterAlreadyLatest: (id: string, version: string) => `${id} already uses the latest adapter version ${version}.`,
  adapterVerifying: (id: string, version: string) => `Verifying ${id} adapter ${version} with ACP initialize...`,
  adapterSaved: (id: string, version: string) => `${id} adapter version set to ${version}.`,
  adapterReset: (id: string, version: string) => `${id} adapter override removed; effective version is ${version}.`,
  adapterFailed: (id: string, detail: string) => `Failed to update ${id} adapter: ${detail}`,
  adapterRestartRequired: "Restart the xacpx daemon before using the new adapter settings.",
  adapterRegistryCurrent: (registry: string, source: string) => `Adapter registry: ${registry} (source=${source})`,
  adapterRegistrySaved: (registry: string) => `Adapter registry set to ${registry}.`,
  adapterRegistryReset: (registry: string) => `Adapter registry override removed; using ${registry}.`,
  adapterInvalidRegistry: (detail: string) => `Invalid adapter registry: ${detail}`,
  adapterInstalledHeader: "Installed managed adapter releases:",
  adapterInstalledRow: (id: string, releaseId: string, active: boolean) => `${id}: ${releaseId}${active ? " (active)" : ""}`,
  adapterPreinstalled: (id: string, version: string, releaseId: string) => `Preinstalled ${id} adapter ${version} as ${releaseId}.`,
  adapterUninstalled: (id: string, releaseId: string, alreadyMissing: boolean) => alreadyMissing
    ? `${id} adapter release ${releaseId} is already absent.`
    : `Uninstalled ${id} adapter release ${releaseId}.`,
  adapterUninstallProtected: (id: string, releaseId: string, reason: string) =>
    `Refused to uninstall ${id} adapter release ${releaseId}: ${reason}.`,

  // later commands
  laterIdEmpty: "Scheduled task ID cannot be empty.",
  laterNotFound: (id: string) => `Pending scheduled task #${id} not found.`,
  laterNotFoundHint: "Run xacpx later list to see current pending tasks.",
  laterCancelled: (id: string) => `Scheduled task #${id} cancelled`,
  laterUsage: "Usage: xacpx later list | cancel <id>",
  webUsage: "Usage: xacpx web status | use <dir|builtin> | preview <dir> | reset | scaffold <name> [--template minimal|blank] [--activate]",
};

export const cliUpdate = {
  // handleUpdateCli — listing header
  updatesAvailable: "Available updates:",

  // handleUpdateCli — unavailable / abort
  unavailableAborted: (names: string) => `Cannot check the latest version for the following items; update cancelled: ${names}`,

  // handleUpdateCli — nothing to do
  nothingToUpdate: "Nothing to update.",

  // handleUpdateCli — non-interactive self-update confirmation required
  selfUpdateNeedsConfirmNonInteractive: (name: string) =>
    `Updating the ${name} core requires confirmation; in non-interactive mode use \`${name} update --all\` or \`${name} update ${name}\`.`,
  renameNeedsConfirmNonInteractive: (successor: string) =>
    `weacpx has been renamed to ${successor}; in non-interactive mode use \`weacpx update --all\` or \`weacpx update weacpx\` to confirm the migration.`,

  // handleUpdateCli — interactive self-update confirmation prompt
  selfUpdateConfirmPrompt: (name: string) => `Confirm update of ${name} core? [y/N] `,
  renameConfirmPrompt: (successor: string) => `weacpx has been renamed to ${successor}. Confirm migration to ${successor}? [y/N] `,

  // handleUpdateCli — confirmation declined
  selfUpdateCancelled: (name: string) => `Update of ${name} core cancelled.`,
  renameCancelled: (successor: string) => `Migration to ${successor} cancelled.`,

  // handleUpdateCli — success messages
  selfUpdated: (name: string, version: string) => `${name} updated: ${version}`,
  renameMigrated: (successor: string, version: string) =>
    `weacpx has been renamed to ${successor}. Migrated to ${successor} ${version}. Use the \`${successor}\` command going forward; if it was running in the background, restart with \`${successor} start\`.`,
  pluginUpdated: (name: string, version: string) => `Plugin ${name} updated: ${version}`,
  pluginRollbackFailed: (name: string, version: string, error: string) => `Failed to roll back ${name} to ${version}: ${error}`,
  pluginNotInConfig: (name: string) => `Plugin ${name} not found in config`,
  updateFailed: (name: string, error: string) => `${name} update failed: ${error}`,

  // selectTargets — no target found
  targetNotFound: (name: string) => `Update target not found: ${name}`,
  targetVersionUnknown: (name: string) => `${name}: cannot check latest version; skipped.`,

  // selectTargets — non-interactive multi-target
  multiTargetNonInteractive: "Installed plugins detected; in non-interactive mode use `xacpx update --all` or `xacpx update <name>`.",

  // selectTargets — interactive selection prompt
  selectionPrompt: "Select items to update (numbers, comma-separated; a=all; Enter to cancel): ",
  selectionInvalid: (part: string) => `Invalid selection: ${part}`,

  // formatTarget
  formatSelf: (name: string, current: string, latest: string) => `${name} (${current} -> ${latest})`,
  formatRename: (successor: string, current: string, latest: string) => `weacpx → ${successor} (${current} -> ${latest}, rename)`,
  formatPlugin: (name: string, current: string, latest: string) => `Plugin ${name} (${current} -> ${latest})`,
  versionUnlocked: "unpinned",
  versionUnknown: "unknown",
};

export const channelCli = {
  // listChannels
  noChannels: "No message channels configured yet.",
  channelListHeader: "Message channels:",
  channelStatusHeader: "Channel status:",

  // showChannel / showChannelAccount
  channelNotFound: (type: string) => `Channel not found: ${type}`,
  channelLoginUnsupported: (type: string) => `Channel ${type} does not support interactive login.`,
  channelLoginFailed: (type: string, error: string) => `Channel ${type} login failed: ${error}`,
  channelLogoutFailed: (type: string, error: string) => `Channel ${type} logout failed: ${error}`,
  channelHeader: (id: string) => `Channel ${id}:`,
  channelNoMultiAccount: (type: string) => `Channel ${type} does not support --account (multi-account CLI).`,
  channelAccountNotFound: (type: string, accountId: string) => `Account ${accountId} does not exist on channel ${type}.`,
  channelAccountHeader: (id: string, accountId: string) => `Channel ${id} / account ${accountId}:`,

  // addChannel
  missingRequiredFlags: (flags: string) => `Missing required flags: ${flags}`,
  channelAlreadyExistsSame: (type: string) => `Channel ${type} already exists with the same config.`,
  channelAlreadyExistsDifferent: (type: string) => `Channel ${type} already exists with a different config; run: xacpx channel rm ${type}, then re-add.`,
  channelAdded: (type: string) => `Channel ${type} added`,

  // removeChannel
  cannotRemoveLastEnabled: "Cannot remove the last enabled channel.",
  channelRemoved: (id: string) => `Channel ${id} removed`,
  channelRetirementFailed: (id: string, error: string) => `Channel ${id} retirement cleanup failed: ${error}`,
  channelCredentialsCleared: (id: string) => `Removed stored credentials for channel ${id}`,
  channelCredentialsClearFailed: (id: string, error: string) => `Channel ${id} removed, but clearing its stored credentials failed: ${error}`,
  channelCredentialsKept: (id: string) => `Kept stored credentials for channel ${id} (--keep-credentials)`,

  // setChannelEnabled
  cannotDisableLastEnabled: "Cannot disable the last enabled channel.",
  channelEnabledToggled: (id: string, enabled: boolean) => `Channel ${id} ${enabled ? "enabled" : "disabled"}`,
  channelReplyModeSet: (id: string, mode: string) => `Channel ${id} default reply mode set to: ${mode}`,
  channelReplyModeInvalid: (mode: string) => `reply mode must be stream / final / verbose, got: ${mode}`,

  // addChannelAccount
  channelAccountAlreadyExists: (type: string, accountId: string) => `Account ${accountId} already exists on channel ${type}; run xacpx channel rm ${type} --account ${accountId} first`,
  channelAccountAdded: (type: string, accountId: string) => `Channel ${type} account ${accountId} added`,
  channelReEnabled: (type: string) => `Channel ${type} was disabled; it has been automatically re-enabled.`,

  // removeChannelAccount
  channelAccountRemoveBlockedLast: (accountId: string, type: string) => `Account ${accountId} is the last account on channel ${type}; removing it would leave the channel empty. Use xacpx channel rm ${type} instead (make sure another enabled channel exists).`,
  channelAccountRemovedWithChannel: (type: string, accountId: string) => `Account ${accountId} removed from channel ${type}; it was the last account, so channel ${type} was also removed.`,
  channelAccountRemoveBlockedAllDisabled: (type: string, accountId: string, remainingIds: string) => `Cannot remove ${accountId} from ${type}: remaining accounts (${remainingIds}) are all disabled. First enable one with xacpx channel enable ${type} --account <id>, or disable the whole channel with xacpx channel disable ${type}.`,
  channelAccountDefaultSwitched: (newDefault: string) => `Default account switched to ${newDefault}`,
  channelAccountRemoved: (type: string, accountId: string) => `Channel ${type} account ${accountId} removed`,

  // setChannelAccountEnabled
  channelAccountIncomplete: (accountId: string, issues: string) => `Account ${accountId} config is incomplete: ${issues}`,
  channelAccountCannotDisableLast: (type: string) => `Cannot disable the last enabled account on ${type}.`,
  channelAccountEnabledToggled: (type: string, accountId: string, enabled: boolean) => `Channel ${type} account ${accountId} ${enabled ? "enabled" : "disabled"}`,

  // unknownChannelType
  unknownChannelType: (type: string) => `Unknown channel type: ${type}`,
  supportedBuiltinChannels: (types: string) => `Supported built-in channels: ${types}`,

  // maybeRestartAfterMutation
  savedNoRestart: "Config saved; changes will take effect after the next `xacpx restart`.",
  savedDaemonIndeterminate: "Config saved; daemon state is indeterminate, skipped auto-restart. Resolve the stale PID/status first.",
  savedDaemonRunning: "Config saved; daemon is running, run `xacpx restart` to apply changes.",
  restartPrompt: "Restart xacpx now to apply changes? [y/N] ",
  savedRestartPending: "Config saved; changes will take effect after the next `xacpx restart`.",
  savedDaemonStopped: "Config saved; daemon is not running, changes will take effect after the next `xacpx start`.",

  // runRestart
  savedRestartFailed: (message: string) => `Config saved, but restart failed: ${message}`,
  checkLog: (path: string) => `Check the log: ${path}`,
  orRunLater: "Or run later: xacpx start",
};

export const pluginCli = {
  // listPlugins
  noPlugins: "No plugins installed yet.",
  pluginListHeader: "Plugins:",

  // addPlugin
  unrecognizedArgs: (args: string) => `Unrecognized arguments: ${args}`,
  pluginSpecHasDoubleQuote: (spec: string) => `Invalid plugin spec ${spec}: double quotes (") are never valid in an npm package spec.`,
  pluginSpecHasPercentOnWindows: (spec: string) => `Invalid plugin spec ${spec}: "%" would be mangled by cmd.exe on Windows. Install the package with npm directly instead.`,
  pluginInstallFailed: (packageSpec: string, error: string) => `Plugin ${packageSpec} install failed: ${error}`,
  pluginValidateFailed: (recordedName: string, error: string) => `Plugin ${recordedName} validation failed: ${error}`,
  pluginInstalled: (recordedName: string) => `Plugin ${recordedName} installed`,
  providesChannels: (channels: string) => `Provides channels: ${channels}`,

  // removePlugin
  pluginNotFound: (packageName: string) => `Plugin not found: ${packageName}`,
  pluginUninstallFailed: (packageName: string, error: string) => `Plugin ${packageName} uninstall failed: ${error}`,
  pluginRemoved: (packageName: string) => `Plugin ${packageName} removed`,
  pluginHotSyncFailed: (pluginId: string) => `Plugin ${pluginId} saved locally; daemon hot-sync failed`,

  // updatePlugins
  pluginUpdateFailed: (name: string, error: string) => `Plugin ${name} update failed: ${error}`,
  pluginUpdateValidateFailed: (name: string, message: string) => `Plugin ${name} validation failed after update: ${message}`,
  pluginRolledBack: (version: string) => `Rolled back to ${version}`,
  pluginRollbackFailed: (name: string, version: string, message: string) => `Rollback of ${name} to ${version} failed: ${message}`,
  pluginRollbackUnavailable: (name: string) => `Cannot auto-rollback (${name} has no pinned previous version); manually run xacpx plugin add ${name} to reinstall.`,
  pluginUpdated: (name: string) => `Plugin ${name} updated`,

  // setPluginEnabled
  pluginEnabledToggled: (packageName: string, enabled: boolean) => `Plugin ${packageName} ${enabled ? "enabled" : "disabled"}`,

  // dependencyGuard
  dependencyGuardBlocked: (ids: string) => `Channels depending on this plugin: ${ids}. Run xacpx channel rm <id> (or channel disable) first.`,
  dependencyGuardBlockedUnknown: (pluginName: string, ids: string) => `Cannot determine the channel types provided by plugin ${pluginName}, and non-built-in channels are still configured: ${ids}. Run xacpx channel rm on them or fix the plugin first.`,

  // doctorPlugins
  pluginDoctorOk: "All plugins OK.",

  // knownPlugins
  noKnownPlugins: "No official plugins in this version.",
  knownPluginsHeader: "Official plugins:",
  knownPluginsInstallLabel: "Install:",
  knownPluginsInstallCmd: "  xacpx plugin add <package>",

  // resolveLocalPluginName
  cannotResolveLocalPluginName: (installSpec: string) => `Cannot resolve local plugin package name: ${installSpec}`,

  // maybeRestartAfterMutation
  savedNoRestart: "Config saved; changes will take effect after the next `xacpx restart`.",
  savedDaemonIndeterminate: "Config saved; daemon state is indeterminate, skipped auto-restart. Resolve the stale PID/status first.",
  savedDaemonRunning: "Config saved; daemon is running, run `xacpx restart` to apply changes.",
  restartPrompt: "Restart xacpx now to apply changes? [y/N] ",
  savedRestartPending: "Config saved; changes will take effect after the next `xacpx restart`.",
  savedDaemonStopped: "Config saved; daemon is not running, changes will take effect after the next `xacpx start`.",

  // runRestart
  savedRestartFailed: (message: string) => `Config saved, but restart failed: ${message}`,
  checkLog: (path: string) => `Check the log: ${path}`,
  orRunLater: "Or run later: xacpx start",

  // validateWeacpxPlugin (validate-plugin.ts)
  pluginNoDefaultExport: (packageName: string) => `Plugin ${packageName} has no default export as an xacpx plugin definition`,
  pluginNameMismatch: (packageName: string, name: string) => `Plugin ${packageName} declared name does not match the installed package name: ${name}`,
  pluginChannelsNotArray: (packageName: string) => `Plugin ${packageName} channels must be an array`,
  pluginIllegalChannelType: (packageName: string, type: string) => `Plugin ${packageName} registered an illegal channel type: ${type}`,
  pluginIllegalChannelTypeNoType: (packageName: string) => `Plugin ${packageName} registered an illegal channel type`,
  pluginDuplicateChannelType: (packageName: string, type: string) => `Plugin ${packageName} registered duplicate channel type: ${type}`,
  pluginMissingFactory: (packageName: string, type: string) => `Plugin ${packageName} channel ${type} is missing a factory`,
  pluginInvalidCliProvider: (packageName: string, type: string) => `Plugin ${packageName} channel ${type} cliProvider.type must equal the channel type`,

  // validatePluginCompatibility (compatibility.ts)
  compatMissingApiVersion: (packageName: string) => `Plugin ${packageName} is missing the required apiVersion field`,
  compatUnsupportedApiVersion: (packageName: string, apiVersion: number, supported: string) =>
    `Plugin ${packageName} uses unsupported apiVersion ${apiVersion}; supported: ${supported}; install a compatible plugin version`,
  compatInvalidMinVersion: (packageName: string, field: string) => `Plugin ${packageName} invalid metadata: ${field} must be a string (invalid plugin metadata)`,
  compatInvalidMinVersionDetail: (packageName: string, field: string, detail: string) => `Plugin ${packageName} invalid metadata: ${field} (${detail}) (invalid plugin metadata)`,
  compatMinVersionNotSatisfied: (packageName: string, minVersion: string, currentVersion: string) =>
    `Plugin ${packageName} requires xacpx >=${minVersion}; current is ${currentVersion}; upgrade xacpx`,
  compatInvalidCompatibleVersions: (packageName: string, field: string) => `Plugin ${packageName} invalid metadata: ${field} must be a string (invalid plugin metadata)`,
  compatInvalidCompatibleVersionsDetail: (packageName: string, field: string, detail: string) => `Plugin ${packageName} invalid metadata: ${field} (${detail}) (invalid plugin metadata)`,
  compatCompatibleVersionsNotSatisfied: (packageName: string, requirement: string, currentVersion: string) =>
    `Plugin ${packageName} requires xacpx ${requirement}; current is ${currentVersion}; upgrade xacpx`,

  claudePluginCli: {

    errorPrefix: (detail: string) => `Error: ${detail}`,
    noMarketplaces: "No marketplaces configured.",
    marketplacesHeader: "Marketplaces:",
    marketplaceRow: (id: string, name: string, source: string, count: number) =>
      `- ${id} | ${name} | ${source} | ${count} plugin(s)`,
    marketplaceAdded: (id: string, name: string) => `Marketplace added: ${id} (${name})`,
    marketplaceSynced: (id: string, count: number) => `Marketplace synced: ${id} (${count} plugin(s))`,
    marketplaceRemoved: (id: string) => `Marketplace removed: ${id}`,
    catalogEmpty: "No matching plugins in catalog.",
    installedState: "installed",
    availableState: "available",
    installed: (key: string, version: string, risk: string) =>
      `Installed: ${key} (${version}, risk:${risk})`,
    installedListEmpty: "No Claude plugins installed.",
    installedListHeader: "Installed Claude plugins:",
    pluginToggled: (key: string, scope: string, enabled: boolean) =>
      `Plugin ${key} ${enabled ? "enabled" : "disabled"} for ${scope}`,
    updated: (key: string, version: string, risk: string) =>
      `Updated: ${key} (${version}, risk:${risk})`,
    updateRiskWarning:
      "Warning: risk increased; risk acknowledgement was cleared and bindings were paused. Review and re-enable with --acknowledge-risk.",
    uninstalled: (key: string, purged: boolean) =>
      `Uninstalled: ${key}${purged ? " (data purged)" : ""}`,
    scanEmpty: "No local Claude plugins found.",
    scanHeader: "Local Claude plugins (read-only):",
    scanRow: (key: string, version: string, enabled: boolean, risk: string, hasPane: boolean, hasMod: boolean) =>
      `- ${key} | ${version} | ${enabled ? "enabled" : "disabled"} | risk:${risk}${hasPane ? " | pane-ui" : ""}${hasMod ? " | mod" : ""}`,
    warningLine: (warning: string) => `warning: ${warning}`,
  },
};

export const migrate = {
  // migrateCoreHome — legacy daemon still alive
  daemonRunning: (pid: number, legacy: string, primary: string) =>
    `A legacy daemon is still running (pid ${pid}). Skipping migration ${legacy} → ${primary}. ` +
    `Stop the daemon first (weacpx stop / xacpx stop) and retry. The legacy directory will be used in the meantime.`,

  // migrateCoreHome — copy succeeded
  copied: (legacy: string, primary: string) =>
    `State directory copied from ${legacy} to ${primary} (the old directory is kept as a backup and can be deleted manually).`,

  // migrateCoreHome — copy failed
  failed: (legacy: string, primary: string, detail: string) =>
    `Failed to migrate state directory ${legacy} → ${primary}. Continuing with the old directory: ${detail}`,

  // supplementMissingCoreFiles — per-file supplement copy failed
  supplementFailed: (from: string, to: string, detail: string) =>
    `Failed to supplement ${from} → ${to}; skipped: ${detail}`,

  // supplementMissingCoreFiles — supplemented missing files from legacy dir
  supplemented: (files: string, primary: string) =>
    `Supplemented ${files} from the old directory into ${primary} (no existing files were overwritten).`,
};

export const misc = {
  // console-agent: empty message guard
  emptyMessage: "Message is empty.",

  // config/default-workspace: default workspace description
  defaultHomeWorkspaceDescription: "Home directory",

  // plugins/known-plugins: channel descriptions
  pluginChannelWeixin: "WeChat channel",
  pluginChannelFeishu: "Feishu channel",
  pluginChannelYuanbao: "Tencent Yuanbao channel",
  pluginChannelDiscord: "Discord channel",
  pluginChannelRelay: "Relay hub connector (drive this instance from a self-hosted relay hub)",
  pluginChannelWeb: "Local web console (open this machine in a browser without a relay hub)",
  pluginChannelInstallHint: (channelType: string, packageName: string) =>
    `Channel ${channelType} requires a plugin: xacpx plugin add ${packageName}`,

  // doctor/orchestration-health: suggestions
  orchestrationSuggestion1: "Run /tasks --stuck to locate stuck tasks",
  orchestrationSuggestion2: "/task <id> shows the full timeline to locate errors",
  orchestrationSuggestion3: "Use /task cancel or /tasks clean to recover",
  orchestrationSuggestionMissingWorkspace:
    "A session or worker binding references a missing workspace: restore the workspace in config.json or remove the affected sessions/bindings",

  // cli/startup-wait-ui
  startupWaitLine: (frame: string, elapsed: number, timeout: number) =>
    `${frame} Creating initial session... ${elapsed}s / ${timeout}s, press Ctrl+B to skip`,
  startupWaitLineFirstBoot: (frame: string, elapsed: number, timeout: number) =>
    `${frame} Creating initial session (first boot may need to prepare dependencies) ${elapsed}s / ${timeout}s, press Ctrl+B to skip`,

  // sessions/session-service: validation errors (Error messages surfaced to user)
  workspaceNotRegistered: (workspace: string) =>
    `Workspace "${workspace}" is not registered`,
  workspaceDedicated: (workspace: string) =>
    `Workspace "${workspace}" is reserved for its Bot and cannot be selected`,
  agentNotRegistered: (agent: string) =>
    `Agent "${agent}" is not registered`,

  // transport/session-spawn-failure: a spawn ENOENT whose cause is a missing launch path
  workspaceCwdMissing: (workspace: string, cwd: string) =>
    `Workspace "${workspace}" points at a path that does not exist: ${cwd}. Fix the workspace path (workspaces.${workspace}.cwd, or the worker binding's cwd) or create the directory, then retry.`,
  agentLaunchPathMissing: (agent: string, path: string) =>
    `Agent "${agent}" cannot start because this launch path does not exist: ${path}. Fix agents.${agent}.command or agents.${agent}.argv in config.json, or reinstall xacpx if the path belongs to a bundled helper, then retry.`,

  // transport/quota-gated-reply-sink: heads-up text and overflow summary
  quotaHeadsUp: "—\n⏳ Push limit reached. Reply /jx to continue watching, or wait for the final result.",
  quotaOverflowSummary: (count: number) =>
    `(${count} progress updates omitted due to message limit; see final result below)`,

  // onboarding
  onboardingFirstUsePrompt: (workspaceName: string) =>
    `First use detected. Create current directory as workspace "${workspaceName}"? [Y/n] `,
  onboardingWorkspaceNameUnderivable: (cwd: string) =>
    `Skipping first-use setup: cannot derive a workspace name from ${cwd} (its name has no letters or digits). Add a workspace manually with "xacpx workspace add <name>".`,
  onboardingSelectAgent: "Select an agent to add and create the initial session:",
  onboardingEnterChoice: "Enter number or name (default 1): ",
  onboardingNoValidAgent: "No valid agent selected, skipping first-time setup.",
  onboardingCreatedWorkspace: (workspaceName: string, alias: string) =>
    `Created workspace "${workspaceName}", creating initial session "${alias}"...`,

  // orchestration/render-human-question-package
  humanQuestionQueued: (count: number) =>
    `\n\n(${count} more new questions have been queued; they will be handled after this round.)`,
  humanQuestionResumed: (taskId: string, summary: string) =>
    `${taskId}: resumed (${summary})`,
  humanQuestionUnresolved: (taskId: string, summary: string) =>
    `${taskId}: still pending (${summary})`,
  humanQuestionQueuedLine: (count: number) =>
    `${count} more new questions queued; they will be handled after this round.`,

  // orchestration/render-delegate-question-package: instructions (coordinator-facing)
  delegateQPackageInstr1: "First assess which questions you can answer directly",
  delegateQPackageInstr2: "For those you cannot answer, compile them into a human question package",
  delegateQPackageInstr3: "Do not forward the human's exact words to the worker",

  // commands/command-policy
  commandAccessDeniedSuffix: " is restricted to group owner only.",
  commandAccessDeniedHint: "To perform control operations, have the owner send them in the group, or use a private chat.",
  commandAccessDeniedChatTypeMissingSuffix:
    " was blocked: this channel did not report the chat type (direct or group), so control commands are disabled here.",
  commandAccessDeniedChatTypeMissingHint:
    "Read-only commands and prompts still work. This is a channel metadata issue — update or report the channel plugin.",
  commandLabelThisMessage: "This message",

  // commands/handlers/session-reset-handler
  sessionResetNoCurrentSession: "No session is currently selected. Run /session new ... or /use <alias> first.",
  sessionResetFailed: (alias: string) =>
    `Session "${alias}" reset failed. The new backend session was not created, please try again later.`,
  sessionResetTurnActive: (alias: string) =>
    `Session "${alias}" has a running turn; stop it before resetting.`,
  sessionResetSuccess: (alias: string) => `Session "${alias}" has been reset`,

  // scheduled/scheduled-dispatch: notice texts
  scheduledDispatchNoticeBound: (taskId: string, sessionDisplay: string, preview: string) =>
    `Running scheduled task #${taskId}\nSession: ${sessionDisplay}\nContent: ${preview}`,
  scheduledDispatchNoticeTemp: (taskId: string, workspace: string, agent: string, preview: string) =>
    `Running scheduled task #${taskId}\nSession: temporary (${workspace} · ${agent})\nContent: ${preview}`,
};
