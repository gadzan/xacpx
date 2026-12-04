export const session = {
  // Shared / guard
  noCurrent: "No session is currently selected. Run /session new ... or /use <alias> first.",

  // handleSessions
  noSessions: "No sessions yet.",
  crossChannelHint:
    "Hint: sessions from other channels were detected. Sessions are isolated per channel — please create or attach one in the current channel.",
  createSessionHint: "Create a session: /ss <agent> -d /path/to/the/project",
  createSessionExample: "Example: /ss claude -d /path/to/the/project",
  sessionListHeader: "Sessions:",
  currentLabel: "[current]",
  sessionListItem: (alias: string, agent: string, workspace: string) =>
    `- ${alias} (${agent} @ ${workspace})`,

  // handleSessionNew / handleSessionAttach
  sessionCreated: (alias: string) => `Session "${alias}" created and switched.`,
  sessionAlreadyExists: (alias: string, agent: string, workspace: string) =>
    [
      `Session "${alias}" already exists (${agent} @ ${workspace}).`,
      `Switch to it with /use ${alias}, or remove it first with /session rm ${alias}.`,
    ].join("\n"),
  sessionAliasCollided: (desiredAlias: string, finalAlias: string) =>
    `The requested name "${desiredAlias}" is already in use (by an archived session). Creating the new session as "${finalAlias}" instead.`,
  sessionAttachNotFound: (alias: string, agent: string, workspace: string) =>
    [
      "No existing session found to attach.",
      `Check the session name and retry: /session attach ${alias} --agent ${agent} --ws ${workspace} --name <session-name>`,
    ].join("\n"),
  sessionAttached: (alias: string) => `Session "${alias}" attached and switched.`,
  sessionLifecycleBusy: (alias: string) =>
    `Session "${alias}" is being changed by another operation. Retry after it finishes.`,

  // renderSwitched / appendSwitchBackContext
  switched: (alias: string, agent: string, workspace: string) =>
    `Switched to ${alias} · ${agent} · ${workspace}`,
  switchedWithPrev: (alias: string, agent: string, workspace: string, previousAlias: string) =>
    `Switched to ${alias} · ${agent} · ${workspace} (previous: ${previousAlias})`,
  stillRunning: (alias: string) => `⏳ ${alias} is still running…`,

  // handleSessionUse / handleSessionUsePrevious / handleCancel
  noMatchingSession: (input: string) =>
    `No session matching "${input}". Send /sessions to see all.`,
  ambiguousSession: (input: string) =>
    `"${input}" matches multiple sessions, please specify:`,
  noPreviousSession: "No previous session yet. Send /sessions to see all.",

  // handleModeShow / handleModeSet
  modeHeader: "Current mode:",
  modeSessionLabel: (alias: string) => `- Session: ${alias}`,
  modeModeLabel: (modeId: string) => `- mode: ${modeId}`,
  modeNotSet: "not set",
  modeSet: (modeId: string) => `Current session mode set to: ${modeId}`,

  modelHeader: "Current model:",
  modelSessionLabel: (alias: string) => `- Session: ${alias}`,
  modelModelLabel: (modelId: string) => `- model: ${modelId}`,
  modelNotSet: "not set (using agent default)",
  modelAvailableLabel: (models: string) => `- available: ${models}`,
  modelSet: (modelId: string) => `Current session model switched to: ${modelId}`,
  modelSetFailed: (modelId: string, detail: string) => `Failed to switch model: ${modelId}\n${detail}`,
  modelCatalogFailed: (detail: string) => `Could not fetch the current model list: ${detail}`,
  modelSelectionHint: "Choose explicitly with /model <id>. This keeps the session history and does not resend any message.",
  modelSavedUnavailable: "The saved model is not in the current model list. Choose a replacement explicitly.",
  modelRecoverySet: (modelId: string) => `Current session model switched to: ${modelId}\nThe original message has not been resent.`,

  // handleReplyModeShow / handleReplyModeSet / handleReplyModeReset
  replyModeHeader: "Current reply mode:",
  replyModeSessionLabel: (alias: string) => `- Session: ${alias}`,
  replyModeGlobalDefault: (value: string) => `- Global default: ${value}`,
  replyModeChannelDefault: (value: string) => `- Channel default: ${value}`,
  replyModeSessionOverride: (value: string) => `- Session override: ${value}`,
  replyModeEffective: (value: string) => `- Effective: ${value}`,
  replyModeSet: (replyMode: string) => `Current session reply mode set to: ${replyMode}`,
  replyModeReset: (effective: string) =>
    `Session reply mode reset. Now effective: ${effective}`,

  // handleStatus
  statusHeader: "Current session:",
  statusNameLabel: (alias: string) => `- Name: ${alias}`,
  statusAgentLabel: (agent: string) => `- Agent: ${agent}`,
  statusWorkspaceLabel: (workspace: string) => `- Workspace: ${workspace}`,

  // promptWithSession — orchestration route error
  orchestrationRouteError:
    "Unable to record session route context. This request has been cancelled.",
  orchestrationRouteRetry:
    "Please retry later. If the issue persists, check the xacpx runtime log and state.json write permissions.",

  // handleSessionRemove
  sessionNotFound: (alias: string) => `Session "${alias}" does not exist.`,
  sessionHiddenOwned: (alias: string) =>
    `Session "${alias}" is owned by a Bot conversation and cannot be changed with ordinary session commands.`,
  sessionBlockedByTasks: (alias: string, count: number) =>
    `Session "${alias}" has ${count} unfinished task(s). Cancel or wait for them to complete first.`,
  sessionBlockedByTasksHint:
    "Use /tasks to list tasks, or /task cancel <id> to cancel one.",
  sessionRemoved: (alias: string) => `Session "${alias}" removed.`,
  sessionArchived: (alias: string) => `Archived session "${alias}". Send a message to restore it.`,
  sessionRemovedWasActive:
    "This was the active session. Its chat context has been cleared.",
  sessionRemovedWasActivePromoted: (alias: string) =>
    `This was the active session. Switched back to the previous session "${alias}".`,
  sessionTransportShared: (transportSession: string, count: number) =>
    `Note: backend session "${transportSession}" is still referenced by ${count} other session(s) and was not closed.`,
  sessionOrchestrationPurgeFailed: (warning: string) =>
    `Note: failed to purge orchestration references (${warning}). Run /tasks clean manually to clean up.`,
  sessionTransportTeardownFailed: (warning: string) =>
    `Note: backend session could not be closed automatically (${warning}). Run acpx sessions close manually if needed.`,

  // sessionHelp metadata
  sessionHelpSummary: "Create, reuse, switch, and reset xacpx logical sessions.",
  sessionHelpCmdSsList: "/sessions",
  sessionHelpCmdSsListDesc: "List current sessions",
  sessionHelpCmdSsOrSlash: "/session or /ss",
  sessionHelpCmdSsOrSlashDesc: "List sessions",
  sessionHelpCmdSsQuick: "/ss <agent> (-d <path> | --ws <name>)",
  sessionHelpCmdSsQuickDesc: "Quickly create or reuse a session",
  sessionHelpCmdSsNew: "/ss new <agent> (-d <path> | --ws <name>)",
  sessionHelpCmdSsNewDesc: "Force-create a new session",
  sessionHelpCmdSsNewAlias: "/ss new <alias> -a <name> --ws <name>",
  sessionHelpCmdSsNewAliasDesc: "Create a session with explicit config",
  sessionHelpCmdSsAttach: "/ss attach <alias> -a <name> --ws <name> --name <transport-session>",
  sessionHelpCmdSsAttachDesc: "Attach to an existing session",
  sessionHelpCmdSsn: "/ssn or /help ssn",
  sessionHelpCmdSsnDesc: "Attach to a local native session (Codex and other agent-native sessions)",
  sessionHelpCmdTail: "/session tail [N]",
  sessionHelpCmdTailDesc: "Pull session history output (default 50 lines)",
  sessionHelpCmdRm: "/session rm <alias>",
  sessionHelpCmdRmDesc: "Remove a logical session",
  sessionHelpCmdUse: "/use <alias>",
  sessionHelpCmdUseDesc: "Switch to a session",
  sessionHelpCmdUseFuzzy: "/use <fragment>",
  sessionHelpCmdUseFuzzyDesc: "Switch by alias fragment (exact > prefix > substring; lists candidates on multiple matches)",
  sessionHelpCmdUsePrev: "/use -",
  sessionHelpCmdUsePrevDesc: "Switch back to the previous session (like shell cd -)",
  sessionHelpCmdReset: "/session reset or /clear",
  sessionHelpCmdResetDesc: "Reset the current session context",

  // nativeSessionHelp metadata
  nativeHelpSummary: "Attach to local native sessions of Codex and other agents.",
  nativeHelpCmdSsn: "/ssn",
  nativeHelpCmdSsnDesc: "List local native sessions using the current xacpx session context",
  nativeHelpCmdSsnAgentWs: "/ssn <agent> --ws <workspace>",
  nativeHelpCmdSsnAgentWsDesc: "Query native sessions for a workspace; auto-attach when only one candidate",
  nativeHelpCmdSsnAgentDir: "/ssn <agent> -d <path>",
  nativeHelpCmdSsnAgentDirDesc: "Query by absolute path; auto-attach when only one candidate",
  nativeHelpCmdSsnAgentAll: "/ssn <agent> --ws <workspace> --all",
  nativeHelpCmdSsnAgentAllDesc: "List all native sessions for the agent across working directories",
  nativeHelpCmdSsnNumber: "/ssn 1",
  nativeHelpCmdSsnNumberDesc: "Attach to or switch to the 1st candidate from the last listing",
  nativeHelpCmdSsnNumberAlias: "/ssn 1 -a <alias>",
  nativeHelpCmdSsnNumberAliasDesc: "Attach to the 1st candidate with an explicit xacpx alias (recommended, no full sessionId needed)",
  nativeHelpCmdSsnAttach: "/ssn attach <sessionId> -a <alias>",
  nativeHelpCmdSsnAttachDesc: "Attach by native sessionId (use when you know the full id) and assign an xacpx alias",
  nativeHelpCmdSsnAttachLong: "/ss attach native <sessionId> -a <alias>",
  nativeHelpCmdSsnAttachLongDesc: "Long form of /ssn attach",
  nativeHelpNote1:
    "/ss manages xacpx logical sessions; /ssn only queries and attaches to agent-native sessions.",
  nativeHelpNote2:
    "After attaching, subsequent messages continue the same agent-native session rather than cloning a new context.",
  nativeHelpNote3:
    "If the current acpx or agent does not support native sessions, keep using /ss.",
  nativeHelpNote4: "Full documentation at docs/native-sessions.md.",

  // modeHelp metadata
  modeHelpSummary: "View or set the mode for the current session.",
  modeHelpCmdShow: "/mode",
  modeHelpCmdShowDesc: "Show the saved mode of the current session",
  modeHelpCmdSet: "/mode <id>",
  modeHelpCmdSetDesc: "Set the current session mode",

  // modelHelp metadata
  modelHelpSummary: "View or switch the LLM model for the current session.",
  modelHelpCmdShow: "/model",
  modelHelpCmdShowDesc: "Show the current session model and the available ones",
  modelHelpCmdSet: "/model <id>",
  modelHelpCmdSetDesc: "Switch the current session model (e.g. gpt-5.2[high])",

  // replyModeHelp metadata
  replyModeHelpSummary: "View or set the reply output mode for the current logical session.",
  replyModeHelpCmdShow: "/replymode",
  replyModeHelpCmdShowDesc: "Show global default, current override, and effective value",
  replyModeHelpCmdStream: "/replymode stream",
  replyModeHelpCmdStreamDesc: "Use streaming replies for the current session",
  replyModeHelpCmdVerbose: "/replymode verbose",
  replyModeHelpCmdVerboseDesc: "Streaming replies with tool-call visibility for the current session",
  replyModeHelpCmdFinal: "/replymode final",
  replyModeHelpCmdFinalDesc: "Send only the final text for the current session",
  replyModeHelpCmdReset: "/replymode reset",
  replyModeHelpCmdResetDesc: "Clear the session override and revert to the global default",

  // statusHelp metadata
  statusHelpSummary: "View the status of the currently selected session.",
  statusHelpCmdShow: "/status",
  statusHelpCmdShowDesc: "Show the current session status",

  // cancelHelp metadata
  cancelHelpSummary: "Cancel the in-progress task in a session.",
  cancelHelpCmdCancel: "/cancel",
  cancelHelpCmdCancelDesc: "Cancel the current foreground session task",
  cancelHelpCmdCancelAlias: "/cancel <alias>",
  cancelHelpCmdCancelAliasDesc: "Cancel the task in the specified (including background) session",
  cancelHelpCmdStop: "/stop",
  cancelHelpCmdStopDesc: "Cancel the current task (alias for /cancel)",
  cancelHelpCmdStopAlias: "/stop <alias>",
  cancelHelpCmdStopAliasDesc: "Cancel the task in the specified session (alias for /cancel <alias>)",
};

export const nativeSession = {
  // handleNativeSessionList — unsupported transport
  transportNotSupported: "The current transport does not support listing local sessions. Keep using /ss.\nHelp: /help ssn",

  // handleNativeSessionList — no sessions found
  noSessionsFound: (agentDisplayName: string, workspaceLabel: string) =>
    `No local ${agentDisplayName} sessions found (${workspaceLabel}).`,
  noSessionsFoundHint: "Try again later, or keep your current logical session with /ss.",

  // handleNativeSessionSelect
  selectPrompt: "Please specify the native session number or sessionId to switch to.\nHelp: /help ssn",
  noCachedList: "No cached native session list available. Run /ssn first, then select.\nHelp: /help ssn",
  indexOutOfRange: "Index out of range. Run /ssn again to refresh the list.",

  // attachNativeSession
  attachNotSupported: "The current transport does not support attaching to local sessions. Keep using /ss.",
  alreadySwitched: (agentDisplayName: string, displayAlias: string) =>
    `Switched to already-attached local session: ${agentDisplayName} · ${displayAlias}`,
  attachVerificationFailed: (agentDisplayName: string) =>
    `Local ${agentDisplayName} session attach failed: no resumed backend session detected.`,
  attachedAndSwitched: (agentDisplayName: string, displayAlias: string) =>
    `Attached to local ${agentDisplayName} session and switched: ${displayAlias}`,

  // resolveNativeTarget / resolveNativeWorkspace
  noContextHint: "Please select a context first, e.g.:\n/ssn codex --ws project\n/ssn codex -d /Users/me/project\nHelp: /help ssn",
  agentNotRegistered: (agent: string) => `Agent "${agent}" is not registered.`,
  workspaceNotRegistered: (workspace: string) => `Workspace "${workspace}" is not registered.`,
  workspacePathNotFound: (cwd: string) => `Workspace path does not exist: ${cwd}`,
  workspaceNameUnderivable: (cwd: string) => `Cannot derive a workspace name from directory ${cwd}: its name has no letters or digits. Rename the directory or add a named workspace first.`,
  noWritableConfig: "No writable config is loaded. Cannot create a workspace from a path.",

  // renderNativeSessionTableList
  tableHeader: (agentDisplayName: string, workspaceLabel: string) =>
    `Local ${agentDisplayName} sessions (${workspaceLabel}):`,
  tableColNum: "#",
  tableColTitle: "Title",
  tableColUpdatedAt: "Updated",
  tableColId: "ID",
  tableAttachedLabel: (displayAlias: string) => `attached: ${displayAlias}`,
  tableAttachedCurrent: " [current]",
  tableActions: "Actions:",
  tableActionAttach: "Attach: /ssn 1",
  tableActionAlias: "With alias: /ssn 1 -a fix-ci",
  tableActionHelp: "Help: /help ssn",
  tableMore: (cmd: string) => `More: ${cmd}`,

  // renderNativeSessionCardList
  cardHeader: (agentDisplayName: string, workspaceLabel: string) =>
    `Local ${agentDisplayName} sessions (${workspaceLabel}):`,
  cardReplyHint: "Reply with a number to attach. The ID suffix distinguishes sessions.",
  cardTimeLabel: (updatedAt: string) => `Updated: ${updatedAt}`,
  cardIdLabel: (idTail: string) => `ID: ${idTail}`,
  cardAttachedLabel: (displayAlias: string) => `attached: ${displayAlias}`,
  cardAttachedCurrent: " [current]",
  cardActions: "Actions:",
  cardActionAttach: "Attach: /ssn 1",
  cardActionAlias: "With alias: /ssn 1 -a fix-ci",
  cardActionHelp: "Help: /help ssn",
  cardMore: (cmd: string) => `More: ${cmd}`,

  // renderNativeListError / renderNativeResumeError
  listError: (agentDisplayName: string, errorMessage: string) =>
    `Local ${agentDisplayName} session listing failed: ${errorMessage}`,
  listErrorHint: "Confirm that acpx/Agent supports native session listing, or keep using /ss.",
  listErrorHelp: "Help: /help ssn",
  resumeError: (agentDisplayName: string, errorMessage: string) =>
    `Local ${agentDisplayName} session attach failed: ${errorMessage}`,
  resumeErrorHint: "Confirm that acpx/Agent supports native session resume, or keep using /ss.",
  resumeErrorHelp: "Help: /help ssn",
};

export const recovery = {
  adapterRegistryE404: (registry: string, officialRegistry: string) =>
    `npm registry ${registry} returned E404 for the managed adapter. Run \`xacpx adapter registry set ${officialRegistry}\` and \`xacpx restart\`, or ask your registry administrator to proxy/allowlist the @agentclientprotocol scope.`,
  // renderTransportError — transient session
  transientSessionFailed: "The scheduled task's temporary session failed to start; this run was not executed.",
  transientSessionHint: "Temporary sessions are created automatically at run time — no manual action needed. To reschedule, use /lt.",

  // renderTransportError — normal session unavailable
  sessionUnavailable: (alias: string) => `Current session "${alias}" is temporarily unavailable.`,
  sessionUnavailableRenewHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `Re-create it: /session new ${alias} --agent ${agent} --ws ${quotedWorkspace}`,
  sessionUnavailableAttachHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `Or attach an existing session: /session attach ${alias} --agent ${agent} --ws ${quotedWorkspace} --name <session-name>`,
  modelRestoreFailed: "OMP could not restore this session's saved model.",
  modelRestoreHint: "Use /model to fetch current choices, then /model <id> to choose a replacement. This keeps the session history; no new session is created and your original message is not resent.",

  // renderTransportError — partial output
  sessionInterrupted: (alias: string) => `Session "${alias}" was interrupted; no final reply received.`,
  sessionInterruptedHint: "Retry directly. If the session remains unresponsive, send /cancel first, then retry.",
  sessionInterruptedError: (summary: string) => `Error: ${summary}`,

  // renderTransportError — queue overflow (toast-only on relay-web; silent elsewhere)
  queueOverflowWarning: "",
  queueOverflowHint: "Reply was truncated for size — you can continue.",
  queueOverflowUnconfirmedHint: "Output was large and cleanup wasn't confirmed — send /cancel, then continue.",

  // renderSessionCreationError (AutoInstallFailedError)
  autoInstallHeadlineFixed: "⚠️ Auto-install ran but could not fix the session startup problem",
  autoInstallHeadlineFailed: "❌ Auto-install failed",
  autoInstallOriginalError: "Original error:",
  autoInstallStepVerifyFailed: (label: string) =>
    `Install ran but verification failed (${label}): session still throws a missing-dependency error`,
  autoInstallStepError: (label: string, stderrTail: string) => `Install error (${label}):\n${stderrTail}`,
  autoInstallManual: (pkg: string) => `Run manually: npm install -g ${pkg}`,
  autoInstallLog: (logPath: string) => `Detailed log: ${logPath}`,
  autoInstallScopePrecise: (manager?: string, path?: string) => {
    const parts = ["precise"];
    if (manager) parts.push(manager);
    if (path) parts.push(path);
    return parts.join(" / ");
  },
  autoInstallScopeGlobal: "global",

  // renderSessionCreationFailure / renderSessionCreationVerificationError
  sessionCreationFailed: "Session creation failed.",
  sessionCreationVerificationDetail: "No usable backend session detected.",
  sessionCreationError: (summary: string) => `Error: ${summary}`,
  sessionCreationAttachHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `To attach an existing session instead: /session attach ${alias} --agent ${agent} --ws ${quotedWorkspace} --name <session-name>`,
};
