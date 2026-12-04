import type { Messages } from "../../types";

export const session = {
  // Shared / guard
  noCurrent: "当前还没有选中的会话。请先执行 /session new ... 或 /use <alias>。",

  // handleSessions
  noSessions: "还没有会话。",
  crossChannelHint: "提示：检测到其他渠道已有会话记录；不同渠道的会话相互隔离，请在当前渠道重新创建或绑定。",
  createSessionHint: "创建会话：/ss <agent> -d /path/to/the/project",
  createSessionExample: "例如：/ss claude -d /path/to/the/project",
  sessionListHeader: "会话列表：",
  currentLabel: "[当前]",
  sessionListItem: (alias: string, agent: string, workspace: string) =>
    `- ${alias} (${agent} @ ${workspace})`,

  // handleSessionNew / handleSessionAttach
  sessionCreated: (alias: string) => `会话「${alias}」已创建并切换`,
  sessionAlreadyExists: (alias: string, agent: string, workspace: string) =>
    [
      `会话「${alias}」已存在（${agent} @ ${workspace}）。`,
      `发送 /use ${alias} 切换到它，或先执行 /session rm ${alias} 删除后再创建。`,
    ].join("\n"),
  sessionAliasCollided: (desiredAlias: string, finalAlias: string) =>
    `你指定的会话名「${desiredAlias}」已被其他会话（含已睡眠/归档）占用，已自动改为「${finalAlias}」创建。`,
  sessionAttachNotFound: (alias: string, agent: string, workspace: string) =>
    [
      "没有找到可绑定的已有会话。",
      `请确认会话名是否正确，然后重新执行：/session attach ${alias} --agent ${agent} --ws ${workspace} --name <会话名>`,
    ].join("\n"),
  sessionAttached: (alias: string) => `会话「${alias}」已绑定并切换`,
  sessionLifecycleBusy: (alias: string) => `会话「${alias}」正在执行另一项变更，请完成后重试。`,

  // renderSwitched / appendSwitchBackContext
  switched: (alias: string, agent: string, workspace: string) =>
    `已切到 ${alias} · ${agent} · ${workspace}`,
  switchedWithPrev: (alias: string, agent: string, workspace: string, previousAlias: string) =>
    `已切到 ${alias} · ${agent} · ${workspace}（上一个：${previousAlias}）`,
  stillRunning: (alias: string) => `⏳ ${alias} 仍在执行中…`,

  // handleSessionUse / handleSessionUsePrevious / handleCancel
  noMatchingSession: (input: string) => `没有匹配「${input}」的会话。发 /sessions 看看有哪些。`,
  ambiguousSession: (input: string) => `「${input}」匹配到多个会话，请指定：`,
  noPreviousSession: "还没有上一个会话，发 /sessions 看看有哪些。",

  // handleModeShow / handleModeSet
  modeHeader: "当前 mode：",
  modeSessionLabel: (alias: string) => `- 会话：${alias}`,
  modeModeLabel: (modeId: string) => `- mode：${modeId}`,
  modeNotSet: "未设置",
  modeSet: (modeId: string) => `已设置当前会话 mode：${modeId}`,

  modelHeader: "当前 model：",
  modelSessionLabel: (alias: string) => `- 会话：${alias}`,
  modelModelLabel: (modelId: string) => `- model：${modelId}`,
  modelNotSet: "未设置（使用 agent 默认）",
  modelAvailableLabel: (models: string) => `- 可选：${models}`,
  modelSet: (modelId: string) => `已切换当前会话 model：${modelId}`,
  modelSetFailed: (modelId: string, detail: string) => `切换 model 失败：${modelId}\n${detail}`,
  modelCatalogFailed: (detail: string) => `无法获取当前模型列表：${detail}`,
  modelSelectionHint: "请用 /model <id> 明确选择模型。会话历史将保留，消息不会自动重发。",
  modelSavedUnavailable: "保存的模型不在当前模型列表中，请明确选择替代模型。",
  modelRecoverySet: (modelId: string) => `已切换当前会话 model：${modelId}\n原消息尚未重新发送。`,

  // handleReplyModeShow / handleReplyModeSet / handleReplyModeReset
  replyModeHeader: "当前 reply mode：",
  replyModeSessionLabel: (alias: string) => `- 会话：${alias}`,
  replyModeGlobalDefault: (value: string) => `- 全局默认：${value}`,
  replyModeChannelDefault: (value: string) => `- 频道默认：${value}`,
  replyModeSessionOverride: (value: string) => `- 当前会话覆盖：${value}`,
  replyModeEffective: (value: string) => `- 当前生效：${value}`,
  replyModeSet: (replyMode: string) => `已设置当前会话 reply mode：${replyMode}`,
  replyModeReset: (effective: string) =>
    `已重置当前会话 reply mode，当前生效：${effective}`,

  // handleStatus
  statusHeader: "当前会话：",
  statusNameLabel: (alias: string) => `- 名称：${alias}`,
  statusAgentLabel: (agent: string) => `- Agent：${agent}`,
  statusWorkspaceLabel: (workspace: string) => `- 工作区：${workspace}`,

  // promptWithSession — orchestration route error
  orchestrationRouteError: "无法记录当前会话路由，已取消本次发送。",
  orchestrationRouteRetry: "请稍后重试；如果问题持续存在，请检查 xacpx 运行日志和 state.json 写入权限。",

  // handleSessionRemove
  sessionNotFound: (alias: string) => `会话「${alias}」不存在。`,
  sessionHiddenOwned: (alias: string) =>
    `会话「${alias}」由 Bot 会话持有，不能通过普通会话命令操作。`,
  sessionBlockedByTasks: (alias: string, count: number) =>
    `会话「${alias}」下还有 ${count} 个未结束的任务，请先取消或等待完成。`,
  sessionBlockedByTasksHint: "使用 /tasks 查看任务列表，或 /task cancel <id> 取消任务。",
  sessionRemoved: (alias: string) => `已删除会话「${alias}」。`,
  sessionArchived: (alias: string) => `已归档会话「${alias}」。发送消息即可恢复。`,
  sessionRemovedWasActive: "该会话是当前活跃会话，已自动清除相关聊天上下文。",
  sessionRemovedWasActivePromoted: (alias: string) =>
    `该会话是当前活跃会话，已切换回上一个会话「${alias}」。`,
  sessionTransportShared: (transportSession: string, count: number) =>
    `提示：后端会话「${transportSession}」仍被其他 ${count} 个会话引用，未关闭。`,
  sessionOrchestrationPurgeFailed: (warning: string) =>
    `提示：清理任务编排引用失败（${warning}），请稍后执行 /tasks clean 手动清理。`,
  sessionTransportTeardownFailed: (warning: string) =>
    `提示：后端会话未能自动关闭（${warning}），如有残留请手动执行 acpx sessions close。`,

  // sessionHelp metadata
  sessionHelpSummary: "创建、复用、切换和重置 xacpx 逻辑会话。",
  sessionHelpCmdSsList: "/sessions",
  sessionHelpCmdSsListDesc: "查看当前会话列表",
  sessionHelpCmdSsOrSlash: "/session 或 /ss",
  sessionHelpCmdSsOrSlashDesc: "查看会话列表",
  sessionHelpCmdSsQuick: "/ss <agent> (-d <path> | --ws <name>)",
  sessionHelpCmdSsQuickDesc: "快速新建或复用一个会话",
  sessionHelpCmdSsNew: "/ss new <agent> (-d <path> | --ws <name>)",
  sessionHelpCmdSsNewDesc: "强制新建会话",
  sessionHelpCmdSsNewAlias: "/ss new <alias> -a <name> --ws <name>",
  sessionHelpCmdSsNewAliasDesc: "按指定配置新建会话",
  sessionHelpCmdSsAttach: "/ss attach <alias> -a <name> --ws <name> --name <transport-session>",
  sessionHelpCmdSsAttachDesc: "绑定已有会话",
  sessionHelpCmdSsn: "/ssn 或 /help ssn",
  sessionHelpCmdSsnDesc: "接入本地 native 会话（Codex 等 Agent 原生会话）",
  sessionHelpCmdTail: "/session tail [N]",
  sessionHelpCmdTailDesc: "补拉当前会话的历史输出（默认 50 行）",
  sessionHelpCmdRm: "/session rm <alias>",
  sessionHelpCmdRmDesc: "删除逻辑会话",
  sessionHelpCmdUse: "/use <alias>",
  sessionHelpCmdUseDesc: "切换当前会话",
  sessionHelpCmdUseFuzzy: "/use <片段>",
  sessionHelpCmdUseFuzzyDesc: "按别名片段切换（精确>前缀>子串；多命中会列候选）",
  sessionHelpCmdUsePrev: "/use -",
  sessionHelpCmdUsePrevDesc: "切回上一个会话（像 shell 的 cd -）",
  sessionHelpCmdReset: "/session reset 或 /clear",
  sessionHelpCmdResetDesc: "重置当前会话上下文",

  // nativeSessionHelp metadata
  nativeHelpSummary: "接入 Codex 等 Agent 的本地原生会话。",
  nativeHelpCmdSsn: "/ssn",
  nativeHelpCmdSsnDesc: "按当前 xacpx 会话上下文查看本地 native 会话",
  nativeHelpCmdSsnAgentWs: "/ssn <agent> --ws <workspace>",
  nativeHelpCmdSsnAgentWsDesc: "查询指定工作区的本地 native 会话；只有一个候选时自动接入",
  nativeHelpCmdSsnAgentDir: "/ssn <agent> -d <path>",
  nativeHelpCmdSsnAgentDirDesc: "按本机绝对路径查询；只有一个候选时自动接入",
  nativeHelpCmdSsnAgentAll: "/ssn <agent> --ws <workspace> --all",
  nativeHelpCmdSsnAgentAllDesc: "跨 cwd 查看该 agent 的 native 会话",
  nativeHelpCmdSsnNumber: "/ssn 1",
  nativeHelpCmdSsnNumberDesc: "接入或切换到最近一次列表里的第 1 个候选",
  nativeHelpCmdSsnNumberAlias: "/ssn 1 -a <alias>",
  nativeHelpCmdSsnNumberAliasDesc: "接入第 1 个候选并指定 xacpx 别名（推荐，无需完整 sessionId）",
  nativeHelpCmdSsnAttach: "/ssn attach <sessionId> -a <alias>",
  nativeHelpCmdSsnAttachDesc: "按原生 sessionId 接入（适合已知完整 id），并指定 xacpx 别名",
  nativeHelpCmdSsnAttachLong: "/ss attach native <sessionId> -a <alias>",
  nativeHelpCmdSsnAttachLongDesc: "/ssn attach 的长写法",
  nativeHelpNote1: "/ss 管 xacpx 逻辑会话；/ssn 只负责查询和接入 Agent 原生会话。",
  nativeHelpNote2: "接入后继续发普通消息，会继续同一个 Agent 原生会话，不是复制一份新上下文。",
  nativeHelpNote3: "如果当前 acpx 或 Agent 不支持 native 会话，请继续使用 /ss。",
  nativeHelpNote4: "完整说明见 docs/native-sessions.md。",

  // modeHelp metadata
  modeHelpSummary: "查看或设置当前会话 mode。",
  modeHelpCmdShow: "/mode",
  modeHelpCmdShowDesc: "查看当前会话已保存的 mode",
  modeHelpCmdSet: "/mode <id>",
  modeHelpCmdSetDesc: "设置当前会话 mode",

  // modelHelp metadata
  modelHelpSummary: "查看或切换当前会话的 LLM model。",
  modelHelpCmdShow: "/model",
  modelHelpCmdShowDesc: "查看当前会话 model 及可选项",
  modelHelpCmdSet: "/model <id>",
  modelHelpCmdSetDesc: "切换当前会话 model（如 gpt-5.2[high]）",

  // replyModeHelp metadata
  replyModeHelpSummary: "查看或设置当前逻辑会话的回复输出模式。",
  replyModeHelpCmdShow: "/replymode",
  replyModeHelpCmdShowDesc: "查看全局默认、当前覆盖和实际生效值",
  replyModeHelpCmdStream: "/replymode stream",
  replyModeHelpCmdStreamDesc: "当前会话使用流式回复",
  replyModeHelpCmdVerbose: "/replymode verbose",
  replyModeHelpCmdVerboseDesc: "当前会话流式回复并显示工具调用",
  replyModeHelpCmdFinal: "/replymode final",
  replyModeHelpCmdFinalDesc: "当前会话只发送最终文本",
  replyModeHelpCmdReset: "/replymode reset",
  replyModeHelpCmdResetDesc: "清除当前会话覆盖并回退到全局默认",

  // statusHelp metadata
  statusHelpSummary: "查看当前选中会话的状态。",
  statusHelpCmdShow: "/status",
  statusHelpCmdShowDesc: "查看当前会话状态",

  // cancelHelp metadata
  cancelHelpSummary: "取消会话里正在执行的任务。",
  cancelHelpCmdCancel: "/cancel",
  cancelHelpCmdCancelDesc: "取消当前前台会话的任务",
  cancelHelpCmdCancelAlias: "/cancel <alias>",
  cancelHelpCmdCancelAliasDesc: "取消指定（含后台）会话的任务",
  cancelHelpCmdStop: "/stop",
  cancelHelpCmdStopDesc: "取消当前任务（/cancel 别名）",
  cancelHelpCmdStopAlias: "/stop <alias>",
  cancelHelpCmdStopAliasDesc: "取消指定会话的任务（/cancel <alias> 别名）",
} satisfies Messages["session"];

export const nativeSession = {
  // handleNativeSessionList — unsupported transport
  transportNotSupported: "当前 transport 不支持列出本地会话，请继续使用 /ss。\n说明：/help ssn",

  // handleNativeSessionList — no sessions found
  noSessionsFound: (agentDisplayName: string, workspaceLabel: string) =>
    `没有找到本地 ${agentDisplayName} 会话（${workspaceLabel}）。`,
  noSessionsFoundHint: "你可以稍后再试，或先通过 /ss 保持当前逻辑会话。",

  // handleNativeSessionSelect
  selectPrompt: "请选择要切换的 native 会话编号或 sessionId。\n说明：/help ssn",
  noCachedList: "当前没有可用的 native 会话列表，请先执行 /ssn 再选择。\n说明：/help ssn",
  indexOutOfRange: "编号超出范围，请先执行 /ssn 重新获取列表。",

  // attachNativeSession
  attachNotSupported: "当前 transport 不支持接入本地会话，请继续使用 /ss。",
  alreadySwitched: (agentDisplayName: string, displayAlias: string) =>
    `已切换到已接入的本地会话：${agentDisplayName} · ${displayAlias}`,
  attachVerificationFailed: (agentDisplayName: string) =>
    `本地 ${agentDisplayName} 会话接入失败：未检测到已恢复的后端会话。`,
  attachedAndSwitched: (agentDisplayName: string, displayAlias: string) =>
    `已接入本地 ${agentDisplayName} 会话并切换：${displayAlias}`,

  // resolveNativeTarget / resolveNativeWorkspace
  noContextHint: "请先选择上下文，例如：\n/ssn codex --ws project\n/ssn codex -d /Users/me/project\n说明：/help ssn",
  agentNotRegistered: (agent: string) => `Agent「${agent}」未注册。`,
  workspaceNotRegistered: (workspace: string) => `工作区「${workspace}」未注册。`,
  workspacePathNotFound: (cwd: string) => `工作区路径不存在：${cwd}`,
  workspaceNameUnderivable: (cwd: string) => `无法从目录 ${cwd} 推导工作区名称：目录名不含字母或数字。请重命名目录，或先添加一个命名工作区。`,
  noWritableConfig: "当前没有加载可写入的配置，无法根据路径创建工作区。",

  // renderNativeSessionTableList
  tableHeader: (agentDisplayName: string, workspaceLabel: string) =>
    `本地 ${agentDisplayName} 会话（${workspaceLabel}）：`,
  tableColNum: "#",
  tableColTitle: "标题",
  tableColUpdatedAt: "更新时间",
  tableColId: "ID",
  tableAttachedLabel: (displayAlias: string) => `已接入：${displayAlias}`,
  tableAttachedCurrent: " [当前]",
  tableActions: "操作：",
  tableActionAttach: "接入：/ssn 1",
  tableActionAlias: "指定别名：/ssn 1 -a fix-ci",
  tableActionHelp: "说明：/help ssn",
  tableMore: (cmd: string) => `更多：${cmd}`,

  // renderNativeSessionCardList
  cardHeader: (agentDisplayName: string, workspaceLabel: string) =>
    `本地 ${agentDisplayName} 会话（${workspaceLabel}）：`,
  cardReplyHint: "回复编号接入，ID 尾号用于区分。",
  cardTimeLabel: (updatedAt: string) => `时间：${updatedAt}`,
  cardIdLabel: (idTail: string) => `ID：${idTail}`,
  cardAttachedLabel: (displayAlias: string) => `已接入：${displayAlias}`,
  cardAttachedCurrent: " [当前]",
  cardActions: "操作：",
  cardActionAttach: "接入：/ssn 1",
  cardActionAlias: "指定别名：/ssn 1 -a fix-ci",
  cardActionHelp: "说明：/help ssn",
  cardMore: (cmd: string) => `更多：${cmd}`,

  // renderNativeListError / renderNativeResumeError
  listError: (agentDisplayName: string, errorMessage: string) =>
    `本地 ${agentDisplayName} 会话查询失败：${errorMessage}`,
  listErrorHint: "请确认 acpx/Agent 支持 native 会话查询，或继续使用 /ss。",
  listErrorHelp: "说明：/help ssn",
  resumeError: (agentDisplayName: string, errorMessage: string) =>
    `本地 ${agentDisplayName} 会话接入失败：${errorMessage}`,
  resumeErrorHint: "请确认 acpx/Agent 支持 native 会话恢复，或继续使用 /ss。",
  resumeErrorHelp: "说明：/help ssn",
} satisfies Messages["nativeSession"];

export const recovery = {
  adapterRegistryE404: (registry: string, officialRegistry: string) =>
    `npm registry ${registry} 返回了 managed adapter E404。请执行 \`xacpx adapter registry set ${officialRegistry}\` 和 \`xacpx restart\`，或让私源管理员代理/放行 @agentclientprotocol scope。`,
  // renderTransportError — transient session
  transientSessionFailed: "定时任务的临时会话启动失败，本次任务未能执行。",
  transientSessionHint: "临时会话由系统在执行时自动创建，无需手动操作；如需重排，请用 /lt 重新安排。",

  // renderTransportError — normal session unavailable
  sessionUnavailable: (alias: string) => `当前会话「${alias}」暂时不可用。`,
  sessionUnavailableRenewHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `请先在微信里重新执行：/session new ${alias} --agent ${agent} --ws ${quotedWorkspace}`,
  sessionUnavailableAttachHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `如果你要绑定一个已有会话，再执行：/session attach ${alias} --agent ${agent} --ws ${quotedWorkspace} --name <会话名>`,
  modelRestoreFailed: "OMP 无法恢复此会话保存的模型。",
  modelRestoreHint: "请先用 /model 获取当前可选模型，再用 /model <id> 选择替代模型。会话历史将保留，不会新建会话，也不会自动重发原消息。",

  // renderTransportError — partial output
  sessionInterrupted: (alias: string) => `当前会话「${alias}」执行中断，未收到最终回复。`,
  sessionInterruptedHint: "请直接重试；如果长时间无响应，可先发送 /cancel 后再重试。",
  sessionInterruptedError: (summary: string) => `错误信息：${summary}`,

  // renderTransportError — queue overflow (toast-only on relay-web; silent elsewhere)
  queueOverflowWarning: "",
  queueOverflowHint: "部分回复因过长已收束，可直接继续。",
  queueOverflowUnconfirmedHint: "输出过长且清理未确认，请先发 /cancel 再继续。",
  // renderSessionCreationError (AutoInstallFailedError)
  autoInstallHeadlineFixed: "⚠️ 自动安装已执行但未能修复会话启动问题",
  autoInstallHeadlineFailed: "❌ 自动安装失败",
  autoInstallOriginalError: "原始错误：",
  autoInstallStepVerifyFailed: (label: string) =>
    `安装已执行但验证失败（${label}）：会话仍抛出缺失依赖错误`,
  autoInstallStepError: (label: string, stderrTail: string) => `安装错误（${label}）：\n${stderrTail}`,
  autoInstallManual: (pkg: string) => `请手动执行：npm install -g ${pkg}`,
  autoInstallLog: (logPath: string) => `详细日志：${logPath}`,
  autoInstallScopePrecise: (manager?: string, path?: string) => {
    const parts = ["精确"];
    if (manager) parts.push(manager);
    if (path) parts.push(path);
    return parts.join(" / ");
  },
  autoInstallScopeGlobal: "全局",

  // renderSessionCreationFailure / renderSessionCreationVerificationError
  sessionCreationFailed: "会话创建失败。",
  sessionCreationVerificationDetail: "未检测到可用的后端会话。",
  sessionCreationError: (summary: string) => `错误信息：${summary}`,
  sessionCreationAttachHint: (alias: string, agent: string, quotedWorkspace: string) =>
    `如果你要先绑定一个已有会话，可以执行：/session attach ${alias} --agent ${agent} --ws ${quotedWorkspace} --name <会话名>`,
} satisfies Messages["recovery"];
