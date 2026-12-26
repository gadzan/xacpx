export const common = {
  localeName: "English",
  // Chinese stop words are recognized in every locale: a user may type them
  // regardless of the configured display language. The zh catalog is the only
  // allowed home for those literals; the Channel Kit reads it directly instead
  // of going through the active locale.
  abortTriggers: () => [] as string[],
};

export const hints = {
  // listWeacpxCommandHints — /help description
  helpDescription: "View command help.",
};

export const shortcut = {
  // handleSessionShortcutCommand — no config
  noConfig: "No writable config is currently loaded.",

  // agent not registered
  agentNotRegistered: (agent: string, hint: string) => `Agent "${agent}" is not registered. ${hint}`,
  agentNotRegisteredAvailable: (names: string) => `Available: ${names}`,
  agentNotRegisteredNone: "No agents are registered yet. Run /agent add <template> first.",

  // reuse existing logical session
  reuseHeader: (display: string) => `Switched to session "${display}"`,
  reuseWorkspace: (name: string) => `- Reusing workspace: ${name}`,
  reuseSession: (display: string) => `- Reusing session: ${display}`,

  // new session created
  createdHeader: (display: string) => `Created and switched to session "${display}"`,
  createdNewWorkspace: (name: string, cwd: string) => `- New workspace: ${name} -> ${cwd}`,
  createdReusedWorkspace: (name: string) => `- Reusing workspace: ${name}`,
  createdNewSession: (display: string) => `- New session: ${display}`,

  // renderShortcutSessionCreationError
  creationFailed: (alias: string) => `Session "${alias}" creation failed.`,
  creationFailedNewWorkspace: (name: string, cwd: string) => `- Workspace added: ${name} -> ${cwd}`,
  creationFailedReusedWorkspace: (name: string) => `- Reusing workspace: ${name}`,
  creationFailedSession: "- Session was not created. Please retry.",

  // resolveShortcutWorkspace — workspace errors
  workspaceNotRegistered: (workspace: string, hint: string) => `Workspace "${workspace}" is not registered. ${hint}`,
  workspaceAvailable: (names: string) => `Available: ${names}`,
  workspaceNone: "No workspaces are registered yet. Run /ws new <name> -d <path> first.",
  workspacePathNotFound: (cwd: string) => `Workspace path does not exist: ${cwd}`,
  workspaceNameUnderivable: (cwd: string) => `Cannot derive a workspace name from directory ${cwd}: its name has no letters or digits. Rename the directory or add a named workspace first.`,
};

export const permission = {
  // permissionHelp metadata
  helpSummary: "View and modify the transport permission policy.",
  helpCmdShow: "/pm or /permission",
  helpCmdShowDesc: "View the current permission mode",
  helpCmdSet: "/pm set <allow|read|deny>",
  helpCmdSetDesc: "Set the approval level",
  helpCmdAuto: "/pm auto",
  helpCmdAutoDesc: "View the current non-interactive policy",
  helpCmdAutoSet: "/pm auto <deny|fail>",
  helpCmdAutoSetDesc: "Set the non-interactive policy",

  // handlePermissionModeSet / handlePermissionAutoSet — no writable config
  noWritableConfig: "No writable config is currently loaded.",

  // renderPermissionStatus — title variants (passed as title parameter)
  statusTitleCurrent: "Current permission mode:",
  statusTitleAutoStatus: "Current non-interactive policy:",
  statusTitleModeUpdated: "Permission mode updated:",
  statusTitleAutoUpdated: "Non-interactive policy updated:",

  // auto-review-notice — Tier-2 unavailability copy (AUTO-002 §6)
  autoReviewUnavailableQuota: "An automatic review provider has exhausted its quota. Check its usage or billing, or customize an auxiliary model in Settings on the computer running the Agent. Actions that need review still require your confirmation.",
  autoReviewUnavailableNoModel: "No automatic review model is available. Enable an available model on the computer running the Agent, or customize an auxiliary model in Settings. Actions that need review still require your confirmation.",
  autoReviewUnavailableTimeout: "Auto-review didn't finish. Confirm whether to allow this action.",
  autoReviewUnavailableConfig: "Auto-review configuration is unavailable. Confirm whether to allow this action.",
  autoReviewUnavailableWeixin: "Auto-review is currently unavailable, so actions that need review now need your confirmation. Personal WeChat sessions may not support Full access. Confirm this action directly only if a request is pending and you want to allow it.",
  autoReviewFullAccessHint: "Switch to Full access to skip these prompts, but that mode is higher risk.",
  autoReviewImAskPrefix: "Auto-review needs your decision",
  autoReviewImReceiptAllowOnce: "✅ Allowed once",
  autoReviewImReceiptReject: "❌ Rejected",
  autoReviewImReceiptExpired: "⌛ This confirmation has expired",
  permissionTruncationMarker: "… (truncated)",
  permissionUnserializablePlaceholder: "<unserializable>",
};

export const router = {
  // ensureTransportSession — auto-install progress
  depMissing: (pkg: string) => `📦 Missing dependency \`${pkg}\` detected, installing automatically…`,
  depInstallVerifying: "🔄 Installation complete, verifying session startup…",

  // createProgressHandler — heartbeat / spawn / initializing
  agentHeartbeat: (agent: string, elapsed: number) => `⏳ \`${agent}\` is still starting up… (waited ${elapsed}s)`,
  agentSpawning: (agent: string) => `🚀 Starting \`${agent}\`…`,
  agentInitializing: (agent: string, elapsed: number) => `🔧 \`${agent}\` initializing… (waited ${elapsed}s)`,

  // createProgressHandler — acpx note with elapsed
  noteElapsed: (note: string, elapsed: number) => `${note} (waited ${elapsed}s)`,
};

export const render = {
  // render-text: renderTaskProgress
  taskProgress: (taskId: string, targetAgent: string, summary: string) =>
    `⏳ Task "${taskId}" (${targetAgent}): ${summary}`,

  // render-text: renderTaskHeartbeat
  taskHeartbeat: (taskId: string, minutes: number) =>
    `⏳ Task "${taskId}" has been running for ${minutes} minute(s), waiting...`,
};
