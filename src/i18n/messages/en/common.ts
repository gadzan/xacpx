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
