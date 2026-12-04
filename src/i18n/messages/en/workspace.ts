export const workspace = {
  // render-text: renderWorkspaces
  workspacesEmpty: "No workspaces registered yet.",
  workspacesHeader: "Registered workspaces:",

  // handleWorkspaceCreate — no config
  noWritableConfig: "No writable config is currently loaded.",

  // handleWorkspaceCreate — path not found
  pathNotFound: (cwd: string) => `Workspace path does not exist: ${cwd}`,

  // handleWorkspaceCreate — name sanitization notice
  nameSanitized: (original: string, saved: string) =>
    `Name ${JSON.stringify(original)} contains special characters and has been saved as "${saved}". Add --raw to keep the original name.`,
  nameUnderivable: (original: string) =>
    `Name ${JSON.stringify(original)} has no letters or digits, so no workspace name can be derived from it. Use a name with letters or digits, or add --raw to keep it as is.`,
  dedicatedConflict: (name: string) =>
    `Workspace "${name}" is reserved for its Bot and cannot be replaced.`,

  // handleWorkspaceCreate — saved confirmation
  saved: (name: string) => `Workspace "${name}" saved.`,

  // handleWorkspaceRemove — removed confirmation
  removed: (name: string) => `Workspace "${name}" removed.`,

  // handleWorkspaceRemove — still referenced by persisted sessions
  stillReferenced: (name: string, aliases: string) =>
    `Workspace "${name}" is still used by sessions: ${aliases}. Remove those sessions first.`,
  dedicatedRemove: (name: string) =>
    `Workspace "${name}" is reserved for its Bot. Remove the Bot (optionally deleting its workspace) instead.`,

  // workspaceHelp metadata
  helpSummary: "Manage registered workspaces.",
  helpCmdList: "/workspaces",
  helpCmdListDesc: "List all registered workspaces",
  helpCmdListOrAlias: "/workspace or /ws",
  helpCmdListOrAliasDesc: "List workspaces",
  helpCmdNew: "/ws new <name> -d <path> [--raw]",
  helpCmdNewDesc: "Add a workspace; names with special characters are auto-sanitized, --raw keeps the original name",
  helpCmdRm: "/workspace rm <name>",
  helpCmdRmDesc: "Remove a workspace",
};

export const agent = {
  // render-text: renderAgents
  agentsEmpty: "No agents registered yet.",
  agentsHeader: "Registered agents:",

  // handleAgentAdd / handleAgentRemove — no config
  noWritableConfig: "No writable config is currently loaded.",

  // handleAgentAdd — unsupported template
  unsupportedTemplate: (available: string) => `This agent template is not supported. Available: ${available}`,

  // handleAgentAdd — already exists (identical)
  alreadyExists: (name: string) => `Agent "${name}" already exists.`,

  // handleAgentAdd — already exists (different config)
  alreadyExistsDifferent: (name: string) =>
    `Agent "${name}" already exists with a different configuration. Run /agent rm ${name} first.`,

  // handleAgentAdd — saved confirmation
  saved: (name: string) => `Agent "${name}" saved.`,

  // handleAgentRemove — not found
  notFound: "Agent not found.",

  // handleAgentRemove — removed confirmation
  removed: (name: string) => `Agent "${name}" removed.`,

  // handleAgentRemove — still referenced by persisted sessions
  stillReferenced: (name: string, aliases: string) =>
    `Agent "${name}" is still used by sessions: ${aliases}. Remove those sessions first.`,

  // agentHelp metadata
  helpSummary: "Manage registered agents.",
  helpCmdList: "/agents",
  helpCmdListDesc: "List all registered agents",
  helpCmdAdd: (templates: string) => `/agent add <${templates}>`,
  helpCmdAddDesc: "Add a built-in agent template",
  helpCmdRm: "/agent rm <name>",
  helpCmdRmDesc: "Remove an agent",
};

export const config = {
  // configHelp metadata
  helpSummary: "View and modify supported configuration fields.",
  helpCmdShow: "/config",
  helpCmdShowDesc: "View the list of supported config paths",
  helpCmdSet: "/config set <path> <value>",
  helpCmdSetDesc: "Modify a supported config value",

  // handleConfigShow — section headers
  showSupportedHeader: "Supported config fields:",
  showLegacyHeader: "Legacy config compatibility:",
  showExamplesHeader: "Examples:",

  // handleConfigShow — legacy path display strings (full display entry including path identifier)
  legacyChannelType: "channel.type (write disabled; use xacpx channel ... to manage channels[])",
  legacyChannels: "channels[] (multi-channel config, edit JSON directly)",

  // handleConfigSet — no writable config
  noWritableConfig: "No writable config is currently loaded.",

  // handleConfigSet — success
  updated: (path: string, value: string) => `Config updated: ${path} = ${value}`,

  // handleConfigSet — restart-required topology change
  restartRequired: (path: string, value: string) => `Config saved: ${path} = ${value}. Transport topology changes require a daemon restart to take effect; the running daemon keeps its previous transport.`,

  // applySupportedConfigUpdate — language
  languageInvalid: "language only supports: en, zh",

  // applySupportedConfigUpdate — transport.type
  transportTypeInvalid: "transport.type only supports: acpx-bridge",

  // applySupportedConfigUpdate — transport.permissionMode
  transportPermissionModeInvalid: "transport.permissionMode only supports: approve-all, approve-reads, deny-all",

  // applySupportedConfigUpdate — transport.nonInteractivePermissions
  transportNonInteractiveInvalid: "transport.nonInteractivePermissions only supports: deny, fail",

  // applySupportedConfigUpdate — transport.permissionPolicy
  transportPermissionPolicyEmpty: "transport.permissionPolicy cannot be empty.",

  // applySupportedConfigUpdate — logging.level
  loggingLevelInvalid: "logging.level only supports: error, info, debug",

  // applySupportedConfigUpdate — positive number validation
  mustBePositiveNumber: (path: string) => `${path} must be a positive number.`,

  // applySupportedConfigUpdate — channel.type (legacy, write disabled)
  channelTypeDisabled:
    "channel.type is a legacy single-channel field; /config set writes are disabled. Use `xacpx channel ...` to manage channels[], then restart xacpx.",

  // applySupportedConfigUpdate — channel.replyMode
  channelReplyModeInvalid: "channel.replyMode only supports: stream, final, verbose",

  // applySupportedConfigUpdate — channels.<id>.replyMode (per-channel default)
  channelRuntimeNotFound: (id: string) => `Channel "${id}" does not exist; add it first with \`xacpx channel add ${id}\`.`,
  channelRuntimeReplyModeInvalid: (id: string) => `channels.${id}.replyMode only supports: stream, final, verbose`,

  // applySupportedConfigUpdate — dynamic path: agent not found
  agentNotFound: (name: string) => `Agent "${name}" does not exist. Create it first.`,

  // applySupportedConfigUpdate — dynamic path: field cannot be empty
  fieldEmpty: (path: string) => `${path} cannot be empty.`,

  // applySupportedConfigUpdate — dynamic path: workspace not found
  workspaceNotFound: (name: string) => `Workspace "${name}" does not exist. Create it first.`,

  // applySupportedConfigUpdate — unsupported path
  pathNotSupported: (path: string) => `This config path is not supported: ${path}`,
};
