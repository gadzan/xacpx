import type { Messages } from "../../types";

export const workspace = {
  // render-text: renderWorkspaces
  workspacesEmpty: "还没有注册任何工作区。",
  workspacesHeader: "已注册的工作区：",

  // handleWorkspaceCreate — no config
  noWritableConfig: "当前没有加载可写入的配置。",

  // handleWorkspaceCreate — path not found
  pathNotFound: (cwd: string) => `工作区路径不存在：${cwd}`,

  // handleWorkspaceCreate — name sanitization notice
  nameSanitized: (original: string, saved: string) =>
    `名称 ${JSON.stringify(original)} 含有特殊字符，已保存为「${saved}」。如需保留原名请加 --raw。`,
  nameUnderivable: (original: string) =>
    `名称 ${JSON.stringify(original)} 不含字母或数字，无法据此生成工作区名称。请使用含字母或数字的名称，或加 --raw 保留原名。`,
  dedicatedConflict: (name: string) =>
    `工作区「${name}」为其 Bot 专属，不能被覆盖。`,

  // handleWorkspaceCreate — saved confirmation
  saved: (name: string) => `工作区「${name}」已保存`,

  // handleWorkspaceRemove — removed confirmation
  removed: (name: string) => `工作区「${name}」已删除`,

  // handleWorkspaceRemove — still referenced by persisted sessions
  stillReferenced: (name: string, aliases: string) =>
    `工作区「${name}」仍被以下会话使用：${aliases}。请先删除这些会话。`,
  dedicatedRemove: (name: string) =>
    `工作区「${name}」为其 Bot 专属。请改为删除对应 Bot（可选同时删除其工作区）。`,

  // workspaceHelp metadata
  helpSummary: "管理已注册的工作区。",
  helpCmdList: "/workspaces",
  helpCmdListDesc: "查看当前已注册的工作区",
  helpCmdListOrAlias: "/workspace 或 /ws",
  helpCmdListOrAliasDesc: "查看工作区列表",
  helpCmdNew: "/ws new <name> -d <path> [--raw]",
  helpCmdNewDesc: "添加工作区；含特殊字符的名称会被自动规范化，--raw 保留原名",
  helpCmdRm: "/workspace rm <name>",
  helpCmdRmDesc: "删除工作区",
} satisfies Messages["workspace"];

export const agent = {
  // render-text: renderAgents
  agentsEmpty: "还没有注册任何 Agent。",
  agentsHeader: "已注册的 Agent：",

  // handleAgentAdd / handleAgentRemove — no config
  noWritableConfig: "当前没有加载可写入的配置。",

  // handleAgentAdd — unsupported template
  unsupportedTemplate: (available: string) => `暂不支持这个 Agent 模板。当前可用：${available}`,

  // handleAgentAdd — already exists (identical)
  alreadyExists: (name: string) => `Agent「${name}」已存在`,

  // handleAgentAdd — already exists (different config)
  alreadyExistsDifferent: (name: string) => `Agent「${name}」已存在且配置不同。请先执行 /agent rm ${name}`,

  // handleAgentAdd — saved confirmation
  saved: (name: string) => `Agent「${name}」已保存`,

  // handleAgentRemove — not found
  notFound: "没有找到这个 Agent。",

  // handleAgentRemove — removed confirmation
  removed: (name: string) => `Agent「${name}」已删除`,

  // handleAgentRemove — still referenced by persisted sessions
  stillReferenced: (name: string, aliases: string) =>
    `Agent「${name}」仍被以下会话使用：${aliases}。请先删除这些会话。`,

  // agentHelp metadata
  helpSummary: "管理已注册的 Agent。",
  helpCmdList: "/agents",
  helpCmdListDesc: "查看当前已注册的 Agent",
  helpCmdAdd: (templates: string) => `/agent add <${templates}>`,
  helpCmdAddDesc: "添加内置 Agent 模板",
  helpCmdRm: "/agent rm <name>",
  helpCmdRmDesc: "删除一个 Agent",
} satisfies Messages["agent"];

export const config = {
  // configHelp metadata
  helpSummary: "查看和修改受支持的配置字段。",
  helpCmdShow: "/config",
  helpCmdShowDesc: "查看当前支持修改的配置路径",
  helpCmdSet: "/config set <path> <value>",
  helpCmdSetDesc: "修改一个受支持的配置值",

  // handleConfigShow — section headers
  showSupportedHeader: "支持修改的配置字段：",
  showLegacyHeader: "兼容旧配置：",
  showExamplesHeader: "示例：",

  // handleConfigShow — legacy path display strings (full display entry including path identifier)
  legacyChannelType: "channel.type（已禁用写入；请使用 xacpx channel ... 管理 channels[]）",
  legacyChannels: "channels[]（多频道运行配置，请编辑 JSON）",

  // handleConfigSet — no writable config
  noWritableConfig: "当前没有加载可写入的配置。",

  // handleConfigSet — success
  updated: (path: string, value: string) => `配置已更新：${path} = ${value}`,

  // handleConfigSet — restart-required topology change
  restartRequired: (path: string, value: string) => `配置已保存：${path} = ${value}。传输拓扑变更需要重启 daemon 才能生效；当前运行的 daemon 继续使用之前的传输配置。`,

  // applySupportedConfigUpdate — language
  languageInvalid: "language 只支持：en、zh",

  // applySupportedConfigUpdate — transport.type
  transportTypeInvalid: "transport.type 只支持：acpx-bridge",

  // applySupportedConfigUpdate — transport.permissionMode
  transportPermissionModeInvalid: "transport.permissionMode 只支持：approve-all、approve-reads、deny-all",

  // applySupportedConfigUpdate — transport.nonInteractivePermissions
  transportNonInteractiveInvalid: "transport.nonInteractivePermissions 只支持：deny、fail",

  // applySupportedConfigUpdate — transport.permissionPolicy
  transportPermissionPolicyEmpty: "transport.permissionPolicy 不能为空。",

  // applySupportedConfigUpdate — logging.level
  loggingLevelInvalid: "logging.level 只支持：error、info、debug",

  // applySupportedConfigUpdate — positive number validation
  mustBePositiveNumber: (path: string) => `${path} 必须是正数。`,

  // applySupportedConfigUpdate — channel.type (legacy, write disabled)
  channelTypeDisabled:
    "channel.type 是旧单频道字段，/config set 已禁用写入；请使用 `xacpx channel ...` 管理 channels[]，然后重启 xacpx。",

  // applySupportedConfigUpdate — channel.replyMode
  channelReplyModeInvalid: "channel.replyMode 只支持：stream、final、verbose",

  // applySupportedConfigUpdate — channels.<id>.replyMode (per-channel default)
  channelRuntimeNotFound: (id: string) => `频道「${id}」不存在；请先用 \`xacpx channel add ${id}\` 添加。`,
  channelRuntimeReplyModeInvalid: (id: string) => `channels.${id}.replyMode 只支持：stream、final、verbose`,

  // applySupportedConfigUpdate — dynamic path: agent not found
  agentNotFound: (name: string) => `Agent「${name}」不存在，请先创建。`,

  // applySupportedConfigUpdate — dynamic path: field cannot be empty
  fieldEmpty: (path: string) => `${path} 不能为空。`,

  // applySupportedConfigUpdate — dynamic path: workspace not found
  workspaceNotFound: (name: string) => `工作区「${name}」不存在，请先创建。`,

  // applySupportedConfigUpdate — unsupported path
  pathNotSupported: (path: string) => `不支持修改这个配置路径：${path}`,
} satisfies Messages["config"];
