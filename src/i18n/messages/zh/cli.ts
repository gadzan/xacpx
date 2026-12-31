import type { Messages } from "../../types";

export const cli = {
  // HELP_LINES — usage text printed by --help and on unknown commands
  helpLines: [
    "用法：",
    "xacpx run    - 前台运行",
    "xacpx start  - 后台启动",
    "xacpx status - 查看状态",
    "xacpx stop   - 停止服务",
    "xacpx restart - 重启后台服务",
    "xacpx update [--all|<name>] - 更新 xacpx 和已安装插件",
    "xacpx auto-update status|enable|disable [--window HH:00+Hh] - 管理守护进程闲时自动更新",
    "xacpx channel|ch list|show|add|rm|enable|disable|login|logout [--account <id>] - 管理消息频道（多 bot 用 --account）",
    "xacpx plugin list|add|install|update|remove|uninstall|enable|disable|doctor|known - 管理插件",
    "xacpx claude-plugin marketplace|catalog|search|inspect|install|list|enable|disable|update|uninstall|scan-local - 管理 Claude Code 插件（离线）",
    "xacpx web status|use|preview|reset|scaffold - 管理可替换 Web Shell（离线可用）",
    "xacpx doctor - 运行诊断",
    "xacpx version - 查看版本",
    "xacpx agent|agents list|add|rm|templates - 管理本机 Agent",
    "xacpx adapter list|check [name]|update (<name>|--all)|set <name> <version>|reset <name>|uninstall <name> <release> - 管理 ACP adapter",
    "xacpx adapter registry [set <url>|reset] - 管理 ACP adapter npm registry",
    "xacpx workspace list|add [name] [--raw]|rm <name> - 管理本机工作区（别名：ws）",
    "xacpx later|lt list|cancel <id> - 管理本机待执行定时任务",
    "xacpx mcp-stdio [--coordinator-session <session>] [--source-handle <handle>] [--workspace <name>] - 启动 MCP stdio 服务",
  ],

  localWebReady: (url: string, tokenRequired: boolean) =>
    `本地 Web 工作台：${url}${tokenRequired ? "（需要访问令牌）" : ""}`,

  // start command
  alreadyRunning: "xacpx 已在后台运行",
  started: "xacpx 已在后台启动",
  startFailed: (detail: string) => `xacpx 启动失败：${detail}`,

  // status command
  running: "xacpx 正在运行",
  notRunning: "xacpx 未运行",
  indeterminate: "xacpx 进程仍在运行，但 daemon 元数据不完整或不一致",

  // stop command
  stopped: "xacpx 已停止",

  // restart command
  restarting: "xacpx 正在重启...",
  restartNotRunning: "xacpx 未运行，正在启动...",
  restartFailed: (detail: string) => `xacpx 重启失败：${detail}`,
  restartIndeterminate: "xacpx 进程仍在运行，但 daemon 元数据不完整或不一致",
  restartIndeterminateHint: "请先核对上方 PID 并停止该进程；进程仍存活时不要删除 runtime 元数据。",

  // daemon log hints
  checkAppLog: (path: string) => `请查看 App Log: ${path}`,
  checkStderrLog: (path: string) => `请查看 Stderr: ${path}`,

  // workspace commands
  workspaceEmpty: "还没有工作区。",
  workspaceListHeader: "工作区列表：",
  workspaceNameEmpty: "工作区名称不能为空。",
  workspaceNameUnderivable: (input: string) =>
    `工作区名称 ${JSON.stringify(input)} 不含字母或数字，无法生成有效名称。请使用含字母或数字的名称，或加 --raw 保留原名。`,
  workspaceNameSanitized: (sourceLabel: string, original: string, saved: string) =>
    `${sourceLabel} ${JSON.stringify(original)} 含有特殊字符，已保存为「${saved}」。如需保留原名请加 --raw。`,
  workspaceSourceLabelDir: "目录名",
  workspaceSourceLabelName: "名称",
  workspaceAlreadyExists: (name: string, cwd: string) => `工作区「${name}」已存在：${cwd}`,
  workspaceConflictPath: (name: string, cwd: string) => `工作区「${name}」已存在，但路径不同：${cwd}`,
  workspaceDedicatedConflict: (name: string) => `工作区「${name}」为其 Bot 专属，不能被覆盖`,
  workspaceConflictHint: (name: string) => `请换一个名称，或先执行：xacpx workspace rm ${name}`,
  workspaceSaved: (name: string, cwd: string) => `工作区「${name}」已保存：${cwd}`,
  workspaceNotFound: (name: string) => `没有找到工作区「${name}」。`,
  workspaceDedicatedRemove: (name: string) => `工作区「${name}」为其 Bot 专属。请改为删除对应 Bot（可选同时删除其工作区）。`,
  workspaceRemoved: (name: string) => `工作区「${name}」已删除`,
  workspaceRemoveDaemonRunning:
    "daemon 运行中（或状态不确定）时无法删除工作区：daemon 持有自己的配置快照和会话绑定，直接修改 config.json 会与进行中的委派竞态。请在控制台使用 /workspace rm 或调用 Control API，或先执行 `xacpx stop`。",
  workspaceRemoveDaemonStatusFailed: (message: string) =>
    `无法确认 xacpx daemon 是否在运行，已拒绝修改 config.json：${message}`,
  workspaceRemoveStillReferenced: (name: string, references: string) =>
    `无法删除工作区「${name}」：仍被 ${references} 引用。请先移除这些 session/binding（启动 daemon 后使用 /session rm 或 /workspace rm）。`,
  workspaceRemoveStateReadFailed: (message: string) =>
    `无法读取 state.json 检查工作区引用，已拒绝修改 config.json：${message}`,

  // agent commands
  agentEmpty: "还没有 Agent。",
  agentListHeader: "Agent 列表：",
  agentTemplatesHeader: "可用 Agent 模板：",
  agentNameEmpty: "Agent 名称不能为空。",
  agentUnsupportedTemplate: (templates: string[]) => `暂不支持这个 Agent 模板。当前可用：${templates.join("、")}`,
  agentAlreadyExists: (name: string) => `Agent「${name}」已存在`,
  agentAlreadyExistsDifferent: (name: string) => `Agent「${name}」已存在且配置不同。请先执行：xacpx agent rm ${name}`,
  agentSaved: (name: string) => `Agent「${name}」已保存`,
  agentNotFound: (name: string) => `没有找到 Agent「${name}」。`,
  agentRemoved: (name: string) => `Agent「${name}」已删除`,

  // adapter commands
  adapterListHeader: "受管 ACP adapter：",
  adapterListRow: (id: string, effective: string, defaultVersion: string, source: string) =>
    `${id}：生效=${effective} 默认=${defaultVersion} 来源=${source}`,
  adapterSourceDefault: "xacpx 默认",
  adapterSourceConfigured: "本机配置",
  adapterUnsupported: (id: string) => `不支持受管 adapter「${id}」。可用：codex、claude`,
  adapterInvalidVersion: (version: string) => `Adapter 版本必须是精确 semver：${version}`,
  adapterVersionUnavailable: (id: string, version: string) => `npm 未发布 ${id} adapter 版本 ${version}。`,
  adapterLatestUnavailable: (id: string) => `无法从 npm 获取 ${id} adapter 的最新版本。`,
  adapterCheckRow: (id: string, effective: string, latest: string) => `${id}：生效=${effective} 最新=${latest}`,
  adapterAlreadyLatest: (id: string, version: string) => `${id} 已使用最新 adapter 版本 ${version}。`,
  adapterVerifying: (id: string, version: string) => `正在通过 ACP initialize 验证 ${id} adapter ${version}…`,
  adapterSaved: (id: string, version: string) => `${id} adapter 版本已设置为 ${version}。`,
  adapterReset: (id: string, version: string) => `${id} adapter 本机覆盖已删除；当前生效版本为 ${version}。`,
  adapterFailed: (id: string, detail: string) => `${id} adapter 更新失败：${detail}`,
  adapterRestartRequired: "请重启 xacpx daemon 后再使用新的 adapter 配置。",
  adapterRegistryCurrent: (registry: string, source: string) => `Adapter registry：${registry}（来源=${source}）`,
  adapterRegistrySaved: (registry: string) => `Adapter registry 已设置为 ${registry}。`,
  adapterRegistryReset: (registry: string) => `Adapter registry 本机覆盖已删除；当前使用 ${registry}。`,
  adapterInvalidRegistry: (detail: string) => `Adapter registry 无效：${detail}`,
  adapterInstalledHeader: "已安装的受管 adapter release：",
  adapterInstalledRow: (id: string, releaseId: string, active: boolean) => `${id}：${releaseId}${active ? "（当前）" : ""}`,
  adapterPreinstalled: (id: string, version: string, releaseId: string) => `已预安装 ${id} adapter ${version}（${releaseId}）。`,
  adapterUninstalled: (id: string, releaseId: string, alreadyMissing: boolean) => alreadyMissing
    ? `${id} adapter release ${releaseId} 已不存在。`
    : `已卸载 ${id} adapter release ${releaseId}。`,
  adapterUninstallProtected: (id: string, releaseId: string, reason: string) =>
    `拒绝卸载 ${id} adapter release ${releaseId}：${reason}。`,

  // later commands
  laterIdEmpty: "定时任务 ID 不能为空。",
  laterNotFound: (id: string) => `未找到待执行的定时任务 #${id}。`,
  laterNotFoundHint: "可以用 xacpx later list 查看当前待执行任务。",
  laterCancelled: (id: string) => `已取消定时任务 #${id}`,
  laterUsage: "用法：xacpx later list | cancel <id>",
  webUsage: "用法：xacpx web status | use <dir|builtin> | preview <dir> | reset | scaffold <name> [--template minimal|blank] [--activate]",
} satisfies Messages["cli"];

export const cliUpdate = {
  // handleUpdateCli — listing header
  updatesAvailable: "可更新项：",

  // handleUpdateCli — unavailable / abort
  unavailableAborted: (names: string) => `以下项目无法检查最新版本，已取消更新：${names}`,

  // handleUpdateCli — nothing to do
  nothingToUpdate: "没有需要更新的项目。",

  // handleUpdateCli — non-interactive self-update confirmation required
  selfUpdateNeedsConfirmNonInteractive: (name: string) =>
    `更新 ${name} 本体需要确认；非交互模式请使用 \`${name} update --all\` 或 \`${name} update ${name}\`。`,
  renameNeedsConfirmNonInteractive: (successor: string) =>
    `weacpx 已更名为 ${successor}；非交互模式请使用 \`weacpx update --all\` 或 \`weacpx update weacpx\` 确认迁移。`,

  // handleUpdateCli — interactive self-update confirmation prompt
  selfUpdateConfirmPrompt: (name: string) => `确认更新 ${name} 本体？[y/N] `,
  renameConfirmPrompt: (successor: string) => `weacpx 已更名为 ${successor}，确认迁移到 ${successor}？[y/N] `,

  // handleUpdateCli — confirmation declined
  selfUpdateCancelled: (name: string) => `已取消更新 ${name} 本体。`,
  renameCancelled: (successor: string) => `已取消迁移到 ${successor}。`,

  // handleUpdateCli — success messages
  selfUpdated: (name: string, version: string) => `${name} 已更新：${version}`,
  renameMigrated: (successor: string, version: string) =>
    `weacpx 已更名为 ${successor}，已迁移至 ${successor} ${version}。今后请使用 \`${successor}\` 命令；若此前在后台运行，请用 \`${successor} start\` 重新启动。`,
  pluginUpdated: (name: string, version: string) => `插件 ${name} 已更新：${version}`,
  pluginRollbackFailed: (name: string, version: string, error: string) => `回滚 ${name} 到 ${version} 失败：${error}`,
  pluginNotInConfig: (name: string) => `配置中没有找到插件 ${name}`,
  updateFailed: (name: string, error: string) => `${name} 更新失败：${error}`,

  // selectTargets — no target found
  targetNotFound: (name: string) => `没有找到更新项：${name}`,
  targetVersionUnknown: (name: string) => `${name} 无法检查最新版本，已跳过。`,

  // selectTargets — non-interactive multi-target
  multiTargetNonInteractive: "检测到已安装插件；非交互模式请使用 `xacpx update --all` 或 `xacpx update <name>`。",

  // selectTargets — interactive selection prompt
  selectionPrompt: "请选择要更新的项目（数字，逗号分隔，a=全部，回车取消）：",
  selectionInvalid: (part: string) => `无效选择：${part}`,

  // formatTarget
  formatSelf: (name: string, current: string, latest: string) => `${name} (${current} -> ${latest})`,
  formatRename: (successor: string, current: string, latest: string) => `weacpx → ${successor} (${current} -> ${latest}，改名)`,
  formatPlugin: (name: string, current: string, latest: string) => `插件 ${name} (${current} -> ${latest})`,
  versionUnlocked: "未锁定",
  versionUnknown: "无法检查",
} satisfies Messages["cliUpdate"];

export const channelCli = {
  // listChannels
  noChannels: "还没有配置消息频道。",
  channelListHeader: "消息频道：",
  channelStatusHeader: "频道状态：",

  // showChannel / showChannelAccount
  channelNotFound: (type: string) => `没有找到频道：${type}`,
  channelLoginUnsupported: (type: string) => `频道 ${type} 不支持交互式登录。`,
  channelLoginFailed: (type: string, error: string) => `频道 ${type} 登录失败：${error}`,
  channelLogoutFailed: (type: string, error: string) => `频道 ${type} 退出登录失败：${error}`,
  channelHeader: (id: string) => `频道 ${id}:`,
  channelNoMultiAccount: (type: string) => `频道 ${type} 不支持 --account（多账号 CLI）。`,
  channelAccountNotFound: (type: string, accountId: string) => `频道 ${type} 的账号 ${accountId} 不存在。`,
  channelAccountHeader: (id: string, accountId: string) => `频道 ${id} / 账号 ${accountId}:`,

  // addChannel
  missingRequiredFlags: (flags: string) => `缺少必填参数：${flags}`,
  channelAlreadyExistsSame: (type: string) => `频道 ${type} 已存在，配置相同。`,
  channelAlreadyExistsDifferent: (type: string) => `频道 ${type} 已存在但配置不同；请先执行：xacpx channel rm ${type}，然后重新 add。`,
  channelAdded: (type: string) => `频道 ${type} 已添加`,

  // removeChannel
  cannotRemoveLastEnabled: "不能删除最后一个启用的频道。",
  channelRemoved: (id: string) => `频道 ${id} 已删除`,
  channelRetirementFailed: (id: string, error: string) => `频道 ${id} 退役清理失败：${error}`,
  channelCredentialsCleared: (id: string) => `已移除频道 ${id} 的存储凭证`,
  channelCredentialsClearFailed: (id: string, error: string) => `频道 ${id} 已删除，但清除其存储凭证失败：${error}`,
  channelCredentialsKept: (id: string) => `已保留频道 ${id} 的存储凭证（--keep-credentials）`,

  // setChannelEnabled
  cannotDisableLastEnabled: "不能禁用最后一个启用的频道。",
  channelEnabledToggled: (id: string, enabled: boolean) => `频道 ${id} 已${enabled ? "启用" : "禁用"}`,
  channelReplyModeSet: (id: string, mode: string) => `频道 ${id} 的默认 reply mode 已设置为：${mode}`,
  channelReplyModeInvalid: (mode: string) => `reply mode 只支持 stream / final / verbose，收到：${mode}`,

  // addChannelAccount
  channelAccountAlreadyExists: (type: string, accountId: string) => `频道 ${type} 的账号 ${accountId} 已存在；先 xacpx channel rm ${type} --account ${accountId}`,
  channelAccountAdded: (type: string, accountId: string) => `频道 ${type} 账号 ${accountId} 已添加`,
  channelReEnabled: (type: string) => `频道 ${type} 此前是 disabled 状态，已自动启用。`,

  // removeChannelAccount
  channelAccountRemoveBlockedLast: (accountId: string, type: string) => `账号 ${accountId} 是频道 ${type} 的最后一个账号；删除会导致频道空配置。请改用 xacpx channel rm ${type}（先确认还有别的启用频道）。`,
  channelAccountRemovedWithChannel: (type: string, accountId: string) => `频道 ${type} 的账号 ${accountId} 已移除；该账号是最后一个，频道 ${type} 也已删除。`,
  channelAccountRemoveBlockedAllDisabled: (type: string, accountId: string, remainingIds: string) => `不能移除 ${type} 的 ${accountId}：剩余账号 (${remainingIds}) 都已 disabled。先 xacpx channel enable ${type} --account <id> 一个，或 xacpx channel disable ${type} 整个频道。`,
  channelAccountDefaultSwitched: (newDefault: string) => `默认账号已切换到 ${newDefault}`,
  channelAccountRemoved: (type: string, accountId: string) => `频道 ${type} 账号 ${accountId} 已移除`,

  // setChannelAccountEnabled
  channelAccountIncomplete: (accountId: string, issues: string) => `账号 ${accountId} 配置不完整：${issues}`,
  channelAccountCannotDisableLast: (type: string) => `不能禁用 ${type} 的最后一个启用账号。`,
  channelAccountEnabledToggled: (type: string, accountId: string, enabled: boolean) => `频道 ${type} 账号 ${accountId} 已${enabled ? "启用" : "禁用"}`,

  // unknownChannelType
  unknownChannelType: (type: string) => `未知频道类型：${type}`,
  supportedBuiltinChannels: (types: string) => `支持的内置频道：${types}`,

  // maybeRestartAfterMutation
  savedNoRestart: "配置已保存；变更会在下次 `xacpx restart` 后生效。",
  savedDaemonIndeterminate: "配置已保存；daemon 状态异常，已跳过自动重启。请先处理 stale PID/status。",
  savedDaemonRunning: "配置已保存；daemon 正在运行，请执行 `xacpx restart` 使变更生效。",
  restartPrompt: "现在重启 xacpx 使变更生效？[y/N] ",
  savedRestartPending: "配置已保存；变更会在下次 `xacpx restart` 后生效。",
  savedDaemonStopped: "配置已保存；daemon 未运行，变更会在下次 `xacpx start` 后生效。",

  // runRestart
  savedRestartFailed: (message: string) => `配置已保存，但重启失败：${message}`,
  checkLog: (path: string) => `请查看日志：${path}`,
  orRunLater: "也可以稍后执行：xacpx start",
} satisfies Messages["channelCli"];

export const pluginCli = {
  // listPlugins
  noPlugins: "还没有安装插件。",
  pluginListHeader: "插件：",

  // addPlugin
  unrecognizedArgs: (args: string) => `未识别的参数：${args}`,
  pluginSpecHasDoubleQuote: (spec: string) => `非法插件 spec ${spec}：npm 包 spec 不允许包含双引号 (")。`,
  pluginSpecHasPercentOnWindows: (spec: string) => `非法插件 spec ${spec}：Windows 上 cmd.exe 会展开 %，无法安全传递。请改用 npm 直接安装该包。`,
  pluginInstallFailed: (packageSpec: string, error: string) => `插件 ${packageSpec} 安装失败：${error}`,
  pluginValidateFailed: (recordedName: string, error: string) => `插件 ${recordedName} 校验失败：${error}`,
  pluginInstalled: (recordedName: string) => `插件 ${recordedName} 已安装`,
  providesChannels: (channels: string) => `提供频道：${channels}`,

  // removePlugin
  pluginNotFound: (packageName: string) => `没有找到插件：${packageName}`,
  pluginUninstallFailed: (packageName: string, error: string) => `插件 ${packageName} 卸载失败：${error}`,
  pluginRemoved: (packageName: string) => `插件 ${packageName} 已移除`,
  pluginHotSyncFailed: (pluginId: string) => `插件 ${pluginId} 已保存到本机，但守护进程热同步失败`,

  // updatePlugins
  pluginUpdateFailed: (name: string, error: string) => `插件 ${name} 更新失败：${error}`,
  pluginUpdateValidateFailed: (name: string, message: string) => `插件 ${name} 更新后校验失败：${message}`,
  pluginRolledBack: (version: string) => `已回滚到 ${version}`,
  pluginRollbackFailed: (name: string, version: string, message: string) => `回滚 ${name} 到 ${version} 失败：${message}`,
  pluginRollbackUnavailable: (name: string) => `无法自动回滚（${name} 未锁定先前版本）；请手动 xacpx plugin add ${name} 重装。`,
  pluginUpdated: (name: string) => `插件 ${name} 已更新`,

  // setPluginEnabled
  pluginEnabledToggled: (packageName: string, enabled: boolean) => `插件 ${packageName} 已${enabled ? "启用" : "禁用"}`,

  // dependencyGuard
  dependencyGuardBlocked: (ids: string) => `存在依赖该插件的频道：${ids}。请先执行 xacpx channel rm <id>（或 channel disable）后再操作。`,
  dependencyGuardBlockedUnknown: (pluginName: string, ids: string) => `无法确定插件 ${pluginName} 提供的频道类型，且当前仍配置了非内置频道：${ids}。请先 xacpx channel rm 它们或修复插件后再试。`,

  // doctorPlugins
  pluginDoctorOk: "插件检查通过。",

  // knownPlugins
  noKnownPlugins: "当前版本没有官方插件。",
  knownPluginsHeader: "官方插件：",
  knownPluginsInstallLabel: "安装：",
  knownPluginsInstallCmd: "  xacpx plugin add <package>",

  // resolveLocalPluginName
  cannotResolveLocalPluginName: (installSpec: string) => `无法识别本地插件包名：${installSpec}`,

  // maybeRestartAfterMutation
  savedNoRestart: "配置已保存；变更会在下次 `xacpx restart` 后生效。",
  savedDaemonIndeterminate: "配置已保存；daemon 状态异常，已跳过自动重启。请先处理 stale PID/status。",
  savedDaemonRunning: "配置已保存；daemon 正在运行，请执行 `xacpx restart` 使变更生效。",
  restartPrompt: "现在重启 xacpx 使变更生效？[y/N] ",
  savedRestartPending: "配置已保存；变更会在下次 `xacpx restart` 后生效。",
  savedDaemonStopped: "配置已保存；daemon 未运行，变更会在下次 `xacpx start` 后生效。",

  // runRestart
  savedRestartFailed: (message: string) => `配置已保存，但重启失败：${message}`,
  checkLog: (path: string) => `请查看日志：${path}`,
  orRunLater: "也可以稍后执行：xacpx start",

  // validateWeacpxPlugin (validate-plugin.ts)
  pluginNoDefaultExport: (packageName: string) => `插件 ${packageName} 没有默认导出 xacpx plugin definition`,
  pluginNameMismatch: (packageName: string, name: string) => `插件 ${packageName} 声明的 name 与安装包名不一致：${name}`,
  pluginChannelsNotArray: (packageName: string) => `插件 ${packageName} 的 channels 必须是数组`,
  pluginIllegalChannelType: (packageName: string, type: string) => `插件 ${packageName} 注册了非法频道类型：${type}`,
  pluginIllegalChannelTypeNoType: (packageName: string) => `插件 ${packageName} 注册了非法频道类型`,
  pluginDuplicateChannelType: (packageName: string, type: string) => `插件 ${packageName} 重复注册频道类型：${type}`,
  pluginMissingFactory: (packageName: string, type: string) => `插件 ${packageName} 的频道 ${type} 缺少 factory`,
  pluginInvalidCliProvider: (packageName: string, type: string) => `插件 ${packageName} 的频道 ${type} cliProvider.type 必须等于频道 type`,

  // validatePluginCompatibility (compatibility.ts)
  compatMissingApiVersion: (packageName: string) => `插件 ${packageName} 缺少必需字段 apiVersion`,
  compatUnsupportedApiVersion: (packageName: string, apiVersion: number, supported: string) =>
    `插件 ${packageName} 使用不支持的 apiVersion ${apiVersion}; supported: ${supported}; 请安装与当前 xacpx 兼容的插件版本 (install a compatible plugin)`,
  compatInvalidMinVersion: (packageName: string, field: string) => `插件 ${packageName} 元数据非法：${field} 必须是字符串 (invalid plugin metadata)`,
  compatInvalidMinVersionDetail: (packageName: string, field: string, detail: string) => `插件 ${packageName} 元数据非法：${field} (${detail}) (invalid plugin metadata)`,
  compatMinVersionNotSatisfied: (packageName: string, minVersion: string, currentVersion: string) =>
    `插件 ${packageName} requires xacpx >=${minVersion}; current is ${currentVersion}; upgrade xacpx`,
  compatInvalidCompatibleVersions: (packageName: string, field: string) => `插件 ${packageName} 元数据非法：${field} 必须是字符串 (invalid plugin metadata)`,
  compatInvalidCompatibleVersionsDetail: (packageName: string, field: string, detail: string) => `插件 ${packageName} 元数据非法：${field} (${detail}) (invalid plugin metadata)`,
  compatCompatibleVersionsNotSatisfied: (packageName: string, requirement: string, currentVersion: string) =>
    `插件 ${packageName} requires xacpx ${requirement}; current is ${currentVersion}; upgrade xacpx`,

  claudePluginCli: {

    errorPrefix: (detail: string) => `错误：${detail}`,
    noMarketplaces: "尚未配置插件市场。",
    marketplacesHeader: "插件市场：",
    marketplaceRow: (id: string, name: string, source: string, count: number) =>
      `- ${id} | ${name} | ${source} | ${count} 个插件`,
    marketplaceAdded: (id: string, name: string) => `已添加插件市场：${id}（${name}）`,
    marketplaceSynced: (id: string, count: number) => `已同步插件市场：${id}（${count} 个插件）`,
    marketplaceRemoved: (id: string) => `已移除插件市场：${id}`,
    catalogEmpty: "目录中没有匹配的插件。",
    installedState: "已安装",
    availableState: "可安装",
    installed: (key: string, version: string, risk: string) =>
      `已安装：${key}（${version}，风险：${risk}）`,
    installedListEmpty: "尚未安装 Claude 插件。",
    installedListHeader: "已安装的 Claude 插件：",
    pluginToggled: (key: string, scope: string, enabled: boolean) =>
      `插件 ${key} 已在 ${scope} ${enabled ? "启用" : "禁用"}`,
    updated: (key: string, version: string, risk: string) =>
      `已更新：${key}（${version}，风险：${risk}）`,
    updateRiskWarning: "警告：风险升高，已清空风险确认并暂停启用；请复核后使用 --acknowledge-risk 重新启用。",
    uninstalled: (key: string, purged: boolean) =>
      `已卸载：${key}${purged ? "（数据已清除）" : ""}`,
    scanEmpty: "未发现本地 Claude 插件。",
    scanHeader: "本地 Claude 插件（只读扫描）：",
    scanRow: (key: string, version: string, enabled: boolean, risk: string, hasPane: boolean, hasMod: boolean) =>
      `- ${key} | ${version} | ${enabled ? "已启用" : "已禁用"} | 风险:${risk}${hasPane ? " | pane-ui" : ""}${hasMod ? " | mod" : ""}`,
    warningLine: (warning: string) => `警告：${warning}`,
  },
} satisfies Messages["pluginCli"];

export const migrate = {
  // migrateCoreHome — legacy daemon still alive
  daemonRunning: (pid: number, legacy: string, primary: string) =>
    `检测到运行中的旧守护进程 (pid ${pid})，暂不迁移 ${legacy} → ${primary}；` +
    `请先停止守护进程（weacpx stop / xacpx stop）后重试，期间仍使用旧目录。`,

  // migrateCoreHome — copy succeeded
  copied: (legacy: string, primary: string) =>
    `已将状态目录从 ${legacy} 复制到 ${primary}（旧目录保留为备份，可手动删除）。`,

  // migrateCoreHome — copy failed
  failed: (legacy: string, primary: string, detail: string) =>
    `迁移状态目录 ${legacy} → ${primary} 失败，继续使用旧目录：${detail}`,

  // supplementMissingCoreFiles — per-file supplement copy failed
  supplementFailed: (from: string, to: string, detail: string) =>
    `补迁移 ${from} → ${to} 失败，已跳过：${detail}`,

  // supplementMissingCoreFiles — supplemented missing files from legacy dir
  supplemented: (files: string, primary: string) =>
    `已从旧目录补迁移 ${files} 到 ${primary}（未覆盖任何现有文件）。`,
} satisfies Messages["migrate"];

export const misc = {
  // console-agent: empty message guard
  emptyMessage: "消息内容为空。",

  // config/default-workspace: default workspace description
  defaultHomeWorkspaceDescription: "用户主目录",

  // plugins/known-plugins: channel descriptions
  pluginChannelWeixin: "微信频道",
  pluginChannelFeishu: "飞书频道",
  pluginChannelYuanbao: "腾讯元宝频道",
  pluginChannelDiscord: "Discord 频道",
  pluginChannelRelay: "Relay hub 连接器（从自托管 relay hub 遥控这台实例）",
  pluginChannelWeb: "本机网页控制台（不经 relay hub，直接在浏览器里打开这台机器）",
  pluginChannelInstallHint: (channelType: string, packageName: string) =>
    `频道 ${channelType} 需要安装插件：xacpx plugin add ${packageName}`,

  // doctor/orchestration-health: suggestions
  orchestrationSuggestion1: "查看 /tasks --stuck 定位卡住的任务",
  orchestrationSuggestion2: "/task <id> 可看完整时间线定位错误点",
  orchestrationSuggestion3: "必要时用 /task cancel 或 /tasks clean 恢复",
  orchestrationSuggestionMissingWorkspace:
    "有会话或 worker binding 引用了已缺失的 workspace：请在 config.json 恢复该 workspace，或移除受影响的会话/binding",

  // cli/startup-wait-ui
  startupWaitLine: (frame: string, elapsed: number, timeout: number) =>
    `${frame} 正在创建初始会话 ${elapsed}s / ${timeout}s，按 Ctrl+B 跳过等待`,
  startupWaitLineFirstBoot: (frame: string, elapsed: number, timeout: number) =>
    `${frame} 正在创建初始会话，首次启动可能需要准备依赖和运行环境 ${elapsed}s / ${timeout}s，按 Ctrl+B 跳过等待`,

  // sessions/session-service: validation errors (Error messages surfaced to user)
  workspaceNotRegistered: (workspace: string) =>
    `工作区「${workspace}」未注册`,
  workspaceDedicated: (workspace: string) =>
    `工作区「${workspace}」为其 Bot 专属，不能被选用`,
  agentNotRegistered: (agent: string) =>
    `Agent「${agent}」未注册`,

  // transport/session-spawn-failure: a spawn ENOENT whose cause is a missing launch path
  workspaceCwdMissing: (workspace: string, cwd: string) =>
    `工作区「${workspace}」指向的路径不存在：${cwd}。请修正工作区路径（config.json 中的 workspaces.${workspace}.cwd，或该 worker 绑定的 cwd），或先创建该目录后重试。`,
  agentLaunchPathMissing: (agent: string, path: string) =>
    `Agent「${agent}」无法启动，启动路径不存在：${path}。请修正 config.json 中的 agents.${agent}.command 或 agents.${agent}.argv；若该路径属于 xacpx 自带组件，请重新安装 xacpx 后重试。`,

  // transport/quota-gated-reply-sink: heads-up text and overflow summary
  quotaHeadsUp: "—\n⏳ 推送已达上限。回复 /jx 续看进度，或等待最终结果。",
  quotaOverflowSummary: (count: number) =>
    `（因消息次数限制省略 ${count} 条进度，请继续查看下方最终结果）`,

  // onboarding
  onboardingFirstUsePrompt: (workspaceName: string) =>
    `检测到首次使用 xacpx。是否将当前目录创建为工作区「${workspaceName}」？[Y/n] `,
  onboardingWorkspaceNameUnderivable: (cwd: string) =>
    `已跳过首次使用引导：无法从 ${cwd} 推导工作区名称（目录名不含字母或数字）。请使用 "xacpx workspace add <名称>" 手动添加工作区。`,
  onboardingSelectAgent: "请选择要添加并创建初始会话的 Agent：",
  onboardingEnterChoice: "输入数字或名称（默认 1）：",
  onboardingNoValidAgent: "未选择有效 Agent，已跳过首次初始化。",
  onboardingCreatedWorkspace: (workspaceName: string, alias: string) =>
    `已创建工作区「${workspaceName}」，正在创建初始会话「${alias}」...`,

  // orchestration/render-human-question-package
  humanQuestionQueued: (count: number) =>
    `\n\n（另外还有 ${count} 个新问题已排队，等这一轮处理完再继续。）`,
  humanQuestionResumed: (taskId: string, summary: string) =>
    `${taskId}：已恢复（${summary}）`,
  humanQuestionUnresolved: (taskId: string, summary: string) =>
    `${taskId}：仍待补充（${summary}）`,
  humanQuestionQueuedLine: (count: number) =>
    `还有 ${count} 个新问题已排队，等这一轮处理完再继续。`,

  // orchestration/render-delegate-question-package: instructions (coordinator-facing)
  delegateQPackageInstr1: "先判断哪些问题你能直接回答",
  delegateQPackageInstr2: "不能直接回答的，整理成一个面向 human 的问题包",
  delegateQPackageInstr3: "不要直接把 human 原话转发给 worker",

  // commands/command-policy
  commandAccessDeniedSuffix: " 仅限群创建者/频道 owner 使用。",
  commandAccessDeniedHint: "如果需要执行控制类操作，请由 owner 在群内发送，或改用私聊。",
  commandAccessDeniedChatTypeMissingSuffix: " 已被拦截：该频道未上报会话类型（直聊/群聊），控制类命令在此暂不可用。",
  commandAccessDeniedChatTypeMissingHint: "只读命令与普通对话不受影响。这是频道元数据问题，请升级或反馈该频道插件。",
  commandLabelThisMessage: "该消息",

  // commands/handlers/session-reset-handler
  sessionResetNoCurrentSession: "当前还没有选中的会话。请先执行 /session new ... 或 /use <alias>。",
  sessionResetFailed: (alias: string) =>
    `会话「${alias}」重置失败。\n新的后端会话未创建成功，请稍后重试。`,
  sessionResetTurnActive: (alias: string) =>
    `会话「${alias}」仍有正在执行的任务；请先停止后再重置。`,
  sessionResetSuccess: (alias: string) => `会话「${alias}」已重置`,

  // scheduled/scheduled-dispatch: notice texts
  scheduledDispatchNoticeBound: (taskId: string, sessionDisplay: string, preview: string) =>
    `执行定时任务 #${taskId}\n会话：${sessionDisplay}\n内容：${preview}`,
  scheduledDispatchNoticeTemp: (taskId: string, workspace: string, agent: string, preview: string) =>
    `执行定时任务 #${taskId}\n会话：临时会话（${workspace} · ${agent}）\n内容：${preview}`,
} satisfies Messages["misc"];
