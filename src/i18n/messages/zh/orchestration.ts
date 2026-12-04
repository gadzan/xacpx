import type { Messages } from "../../types";

export const orchestration = {
  // handler guard — no current session
  noCurrentSession: "当前还没有选中的会话。请先执行 /session new ... 或 /use <alias>。",

  // handler guard — orchestration service not enabled
  serviceUnavailable: "当前未启用任务编排服务。",

  // handler — task/group not found
  taskNotFound: "没有找到对应任务。",
  groupNotFound: "没有找到对应任务组。",

  // render-text: renderDelegateSuccess
  delegateSuccessCreated: (taskId: string) => `已创建委派任务「${taskId}」`,
  delegateSuccessWorker: (workerSession: string) => `worker 会话：${workerSession}`,

  // render-text: renderGroupCreated
  groupCreatedId: (groupId: string) => `已创建任务组「${groupId}」`,
  groupCreatedTitle: (title: string) => `- 标题：${title}`,

  // render-text: renderGroupList
  groupListEmpty: "当前协调会话下还没有任务组。",
  groupListHeader: "当前协调会话的任务组：",

  // render-text: renderGroupSummary
  groupSummaryId: (groupId: string) => `任务组「${groupId}」`,
  groupSummaryTitle: (title: string) => `- 标题：${title}`,
  groupSummaryCoordinator: (coordinatorSession: string) => `- 协调会话：${coordinatorSession}`,
  groupSummaryTotal: (count: number) => `- 总任务数：${count}`,
  groupSummaryPending: (count: number) => `- 待确认：${count}`,
  groupSummaryRunning: (count: number) => `- 运行中：${count}`,
  groupSummaryCompleted: (count: number) => `- 已完成：${count}`,
  groupSummaryFailed: (count: number) => `- 已失败：${count}`,
  groupSummaryCancelled: (count: number) => `- 已取消：${count}`,
  groupSummaryTerminal: (isTerminal: boolean) => `- 是否终态：${isTerminal ? "是" : "否"}`,
  groupSummaryTerminalYes: "是",
  groupSummaryTerminalNo: "否",
  groupSummaryInjectionPending: (pending: boolean) => `- 注入待处理：${pending ? "是" : "否"}`,
  groupSummaryInjectionAppliedAt: (time: string) => `- 注入完成时间：${time}`,
  groupSummaryLastInjectionError: (error: string) => `- 最近注入错误：${error}`,
  groupSummaryMembersHeader: "- 成员：",

  // render-text: renderGroupCancelSuccess
  groupCancelSuccessId: (groupId: string) => `任务组「${groupId}」已发起取消`,
  groupCancelSuccessCancelledCount: (count: number) => `- 已请求取消：${count}`,
  groupCancelSuccessSkippedCount: (count: number) => `- 已跳过终态任务：${count}`,

  // render-text: renderTaskList
  taskListEmpty: "当前协调会话下还没有任务。",
  taskListHeader: "当前协调会话的任务：",

  // render-text: renderTaskSummary
  taskSummaryId: (taskId: string) => `任务「${taskId}」`,
  taskSummaryStatus: (status: string) => `- 状态：${status}`,
  taskSummaryCoordinator: (coordinatorSession: string) => `- 协调会话：${coordinatorSession}`,
  taskSummaryWorker: (workerSession: string) => `- worker 会话：${workerSession}`,
  taskSummaryWorkerUnassigned: "未分配",
  taskSummaryTargetAgent: (agent: string) => `- 目标 Agent：${agent}`,
  taskSummaryRole: (role: string) => `- 角色：${role}`,
  taskSummaryGroup: (groupId: string) => `- 任务组：${groupId}`,
  taskSummarySource: (sourceKind: string, sourceHandle: string, roleSuffix: string) =>
    `- 来源：${sourceKind} / ${sourceHandle}${roleSuffix}`,
  taskSummaryTask: (task: string) => `- 任务：${task}`,
  taskSummarySummary: (summary: string) => `- 摘要：${summary}`,
  taskSummaryLatestProgress: (progress: string) => `- 最新进展：${progress}`,
  taskSummaryResult: (result: string) => `- 结果：${result}`,
  taskSummaryTimelineHeader: "- 时间线：",

  // render-text: renderTaskCancelSuccess
  taskCancelAlreadyDone: (taskId: string) => `任务「${taskId}」已结束。`,
  taskCancelRequested: (taskId: string) => `已请求取消任务「${taskId}」。`,
  taskCancelled: (taskId: string) => `任务「${taskId}」已取消。`,
  taskCurrentStatus: (status: string) => `- 当前状态：${status}`,

  // render-text: renderTaskApprovalSuccess
  taskApproved: (taskId: string) => `已批准任务「${taskId}」。`,

  // render-text: renderTaskRejectSuccess
  taskRejected: (taskId: string) => `已拒绝任务「${taskId}」。`,

  // render-text: renderTaskConfirmationUnavailable
  taskConfirmationUnavailable: (taskId: string) => `任务「${taskId}」当前不是待确认状态。`,

  // render-text: renderTasksCleanResult
  tasksCleanEmpty: "当前协调会话下没有可清理的任务。",
  tasksCleanRemovedTasks: (count: number) => `已清理 ${count} 个已结束的任务。`,
  tasksCleanRemovedBindings: (count: number) => `已释放 ${count} 个无效的 worker 绑定。`,

  // render-text: renderTaskListItem (inline rendering)
  taskListItemGroup: (groupId: string) => `；组：${groupId}`,
  taskListItemSource: (sourceKind: string, sourceHandle: string, roleSuffix: string) =>
    `；来源：${sourceKind} / ${sourceHandle}${roleSuffix}`,
  taskListItemNoticePending: "通知待重试",
  taskListItemInjectionPending: "注入待重试",
  taskListItemCancelling: "取消中",

  // render-text: renderGroupListItem (inline rendering)
  groupListItemInjectionPending: "注入待重试",
  groupListItemTotal: (count: number) => `总计 ${count}`,
  groupListItemPending: (count: number) => `待确认 ${count}`,
  groupListItemRunning: (count: number) => `运行中 ${count}`,
  groupListItemCompleted: (count: number) => `完成 ${count}`,
  groupListItemFailed: (count: number) => `失败 ${count}`,
  groupListItemCancelled: (count: number) => `取消 ${count}`,

  // render-delegate-group-result: truncate
  truncatedResult: (taskId: string) => `\n... (结果已截断，完整内容请执行 /task ${taskId})`,

  // render-delegate-group-result: pickNextAction
  nextActionNoMembers: "本组没有任何成员，可忽略此聚合结果。",
  nextActionMixed: "优先分析 failures 段的失败原因，并决定是否基于 successes 结果继续推进。",
  nextActionAllFailed: "本组全部失败，请先诊断 failures 段后再决定下一步。",
  nextActionOtherOnly: "本组尚未产出结果，其余成员仍在进行或已取消。",
  nextActionMostlySuccess: "可基于 successes 段继续推进，其余成员仍在进行或已取消。",
  nextActionAllSuccess: "可基于 successes 段继续推进。",

  // orchestrationHelp metadata
  helpSummary: "委派子任务、组织任务组、查看任务状态，并处理待确认的编排请求。",
  helpCmdDg: "/dg <agent> <task>",
  helpCmdDgDesc: "把当前主线中的子任务快速委派给目标 agent",
  helpCmdDelegate: "/delegate <agent> <task>",
  helpCmdDelegateDesc: "把当前主线中的子任务委派给目标 agent",
  helpCmdDelegateRole: "/delegate <agent> --role <role> <task>",
  helpCmdDelegateRoleDesc: "按指定角色模板委派子任务",
  helpCmdDelegateGroup: "/delegate <agent> --group <groupId> <task>",
  helpCmdDelegateGroupDesc: "把委派任务附加到指定任务组",
  helpCmdGroupNew: "/group new <title>",
  helpCmdGroupNewDesc: "在当前主线下创建一个任务组",
  helpCmdGroupGet: "/group <id>",
  helpCmdGroupGetDesc: "查看单个任务组详情",
  helpCmdGroupAdd: "/group add <groupId> <agent> <task>",
  helpCmdGroupAddDesc: "把子任务加入已有任务组（等价于 /delegate --group）",
  helpCmdGroupAddRole: "/group add <groupId> <agent> --role <role> <task>",
  helpCmdGroupAddRoleDesc: "按角色模板把子任务加入已有任务组",
  helpCmdGroupCancel: "/group cancel <groupId>",
  helpCmdGroupCancelDesc: "取消指定任务组下所有未结束任务",
  helpCmdGroups: "/groups",
  helpCmdGroupsDesc: "查看当前主线下的任务组列表",
  helpCmdTasks: "/tasks",
  helpCmdTasksDesc: "查看当前主线下的任务列表",
  helpCmdTasksStatus: "/tasks --status <state>",
  helpCmdTasksStatusDesc: "按状态过滤任务（running/completed/failed/cancelled/needs_confirmation）",
  helpCmdTasksStuck: "/tasks --stuck",
  helpCmdTasksStuckDesc: "只看心跳超时的 running 任务",
  helpCmdTasksClean: "/tasks clean",
  helpCmdTasksCleanDesc: "清理当前主线下的已结束任务和无效绑定",
  helpCmdTaskGet: "/task <id>",
  helpCmdTaskGetDesc: "查看单个任务详情",
  helpCmdTaskApprove: "/task approve <id>",
  helpCmdTaskApproveDesc: "批准一个 needs_confirmation 任务并开始派发",
  helpCmdTaskReject: "/task reject <id>",
  helpCmdTaskRejectDesc: "拒绝一个 needs_confirmation 任务",
  helpCmdTaskCancel: "/task cancel <id>",
  helpCmdTaskCancelDesc: "取消当前主线下的任务",
  helpExample1: "/dg claude 审查当前方案的 3 个最高风险点",
  helpExample2: "/dg claude --group review-batch 审查接口设计",
  helpExample3: "/dg codex --role planner 把这个需求拆成最小实现步骤",
  helpExample4: "/group new parallel review",
  helpExample5: "/group add review-batch claude --role reviewer 审查接口设计",
  helpExample6: "/groups",
  helpExample7: "/group cancel review-batch",
  helpExample8: "/tasks",
  helpExample9: "/tasks clean",
  helpExample10: "/task approve task_123",
} satisfies Messages["orchestration"];

export const coordinatorPrompt = {
  // build-coordinator-prompt.ts — pending results section header
  pendingResultsHeader: "以下是自上次以来完成的委派任务结果，请先吸收这些结果再回答用户问题。",

  // build-coordinator-prompt.ts — human reply binding section
  humanReplyBindingHeader: "当前存在一个等待 human 回复的问题包，请先判断这条回复解决了哪些 task。",
  reopenedOutsideSnapshotLabel: "reopened_tasks_outside_snapshot: 以下 task 不属于当前待解释消息，只能作为后续 follow-up 参考，不要用本次 human 回复直接解决。",

  // build-coordinator-prompt.ts — active package still awaiting reply
  activePackageAwaitingReply: "当前仍有一个 active human package 等待回复。",

  // build-coordinator-prompt.ts — package not yet delivered
  packageNotDelivered: "当前问题包尚未成功送达 human，请先按普通主线对话处理，并提醒该问题包仍待送达或继续。",

  // build-coordinator-prompt.ts — active package not closed
  activePackageNotClosed: "当前 active human package 仍未收口，请先继续 follow-up，不要新开问题包。",
  recentHumanPackageLabel: "最近一次发给 human 的问题包：",

  // build-coordinator-prompt.ts — user message label
  userMessageLabel: "用户最新消息：",
} satisfies Messages["coordinatorPrompt"];

export const workerPrompt = {
  // worker-prompts.ts — buildWorkerTaskPrompt
  taskHeader: "这是来自 xacpx 的委派任务。",
  taskIdLabel: (taskId: string) => `任务 ID: ${taskId}`,
  taskWorkerSessionLabel: (workerSession: string) => `当前 worker 会话: ${workerSession}`,
  taskRoleLabel: (role: string) => `角色: ${role}`,
  taskInstruction: "请直接完成下面的任务；xacpx 会记录你的最终回复。",
  taskBlockerInstruction: "如果你因为关键上下文缺失、权限边界或业务决策而无法继续，请不要猜测；调用 worker_raise_question 提交 question / whyBlocked / whatIsNeeded，让 coordinator 决定下一步。",
  taskProgressInstruction: "当你完成一个重要步骤时，单独输出一行 [PROGRESS] 加简要进度说明，例如：[PROGRESS] 已完成代码审查。",
  taskProgressNote: "不需要每个动作都汇报，只在关键里程碑时输出。",
  taskContentLabel: (task: string) => `任务内容: ${task}`,

  // worker-prompts.ts — buildWorkerAnswerPrompt
  answerHeader: "以下是 coordinator 对你 blocker 的整理后答复，请基于这些明确指令继续当前任务。",
  answerInstruction: "不要把原始 human 对话当成上下文来源；只执行下面的答案。",
  answerLabel: "答案：",
} satisfies Messages["workerPrompt"];

export const later = {
  // command-router.ts — scheduled service not enabled
  serviceNotEnabled: "定时任务服务未启用。",

  // handleLaterCreate — flags mutually exclusive
  bindAndTempMutuallyExclusive: "定时任务的 --bind 与 --temp 不能同时使用。",

  // handleLaterCreate — no current session
  noSession: "当前没有会话，无法创建定时任务。",
  noSessionHint: "请先创建或切换到一个会话：",
  noSessionExampleNew: "- /ss codex --ws backend（新建并切换）",
  noSessionExampleUse: "- /use backend-codex（切换到已有会话）",

  // handleLaterCreate — slash-prefixed message rejected
  slashMessageRejected: "不支持延迟执行 / 开头的命令。",
  slashMessageHint: "如果需要让 agent 解释命令，可以用自然语言描述：",
  slashMessageExample: "例如：/lt in 1h 请解释 /status 的作用",

  // handleLaterCancel — success
  cancelSuccess: (id: string) => `已取消定时任务 #${id}`,

  // handleLaterCancel — not found
  cancelNotFound: (id: string) => `未找到待执行的定时任务 #${id}。`,
  cancelNotFoundHint: "可以用 /lt list 查看当前待执行任务。",

  // renderTimeParseError
  missingMessage: "定时任务需要消息内容，请在时间后附上要发送的内容。",
  tooSoon: "定时任务执行时间必须在 10 秒之后。",
  outOfRange: "定时任务执行时间不能超过 7 天。",
  pastTodayTime: (value: string) => `今天 ${value} 已经过了，请指定一个未来的时间，或使用「明天」。`,
  unrecognizedTime: "无法识别时间格式。",
  unrecognizedTimeFormats: "支持的格式：",
  unrecognizedTimeExample1: "- /lt in 2h 消息（2小时后）",
  unrecognizedTimeExample2: "- /lt 30分钟后 消息",
  unrecognizedTimeExample3: "- /lt tomorrow 09:00 消息",
  unrecognizedTimeExample4: "- /lt 周五 09:00 消息",

  // laterHelp metadata
  helpSummary: "定时任务：到点在临时会话执行（或 --bind 发到当前会话）",
  helpCmdCreate: "/lt <时间> <消息>",
  helpCmdCreateDesc: "创建定时任务",
  helpCmdBind: "/lt --bind <时间> <消息>",
  helpCmdBindDesc: "改为发送到当前会话",
  helpCmdTemp: "/lt --temp <时间> <消息>",
  helpCmdTempDesc: "强制使用临时会话",
  helpCmdList: "/lt list",
  helpCmdListDesc: "查看待执行定时任务",
  helpCmdCancel: "/lt cancel <id>",
  helpCmdCancelDesc: "取消定时任务",
  helpExample1: "/lt in 2h 检查 CI",
  helpExample2: "/lt 30分钟后 总结进展",
  helpExample3: "/lt tomorrow 09:00 看 PR",
  helpExample4: "/lt 今天 21:30 继续处理",
  helpExample5: "/lt 周五 09:00 继续处理",
  helpNote1: "只支持一次性任务，不支持重复执行",
  helpNote2: "时间必须在 10 秒之后、7 天之内",
  helpNote3: "默认在为本次任务新建的临时会话里执行，跑完即销毁",
  helpNote4: "加 --bind 改为发送到创建时绑定的当前会话（默认模式可用 later.defaultMode 配置）",
  helpNote5: "/lt list 只显示本聊天创建的待执行任务；群聊中只有群主可取消",
  helpNote6: "不支持延迟执行 / 开头的 xacpx 命令",
  helpNote7: "完整时间格式与说明见 docs/later-command.md",
} satisfies Messages["later"];

export const scheduledRender = {
  // sessionLabel
  tempSession: (workspace: string, agent: string) => `临时会话（${workspace} · ${agent}）`,
  boundSession: (displaySession: string) => `会话：${displaySession}`,

  // renderLaterHelp
  helpUsage: "定时任务用法：",
  helpCreate: "创建：",
  helpCreateEx1: "/lt in 2h 检查 CI",
  helpCreateEx2: "/lt 30分钟后 总结进展",
  helpCreateEx3: "/lt tomorrow 09:00 看 PR",
  helpCreateEx4: "/lt 周五 09:00 继续处理",
  helpView: "查看：",
  helpViewCmd: "/lt list",
  helpCancel: "取消：",
  helpCancelCmd: "/lt cancel <id>",
  helpNotes: "说明：",
  helpNote1: "- 只支持一次性任务",
  helpNote2: "- 时间必须在 10 秒之后、7 天之内",
  helpNote3: "- 默认在为本次任务新建的临时会话里执行（跑完即销毁）",
  helpNote4: "- 加 --bind 改为发送到创建时绑定的当前会话",
  helpNote5: "- 触发通知和 agent 回复复用现有频道路由；微信回复额度由现有路由控制",
  helpNote6: "- 不支持延迟执行 / 开头的 xacpx 命令",
  helpNote7: "- 完整时间格式与说明见 docs/later-command.md",

  // renderLaterUnsupportedChannel
  unsupportedChannel: "当前频道暂不支持定时任务，未创建任务。",
  unsupportedChannelReason: "原因：这个频道还没有实现定时消息投递能力，任务到点后无法把结果发回原聊天。",
  unsupportedChannelHint: "请切换到支持定时任务的频道后再使用 /lt。",

  // renderTaskCreated
  taskCreated: (id: string) => `已创建定时任务 #${id}`,
  taskExecuteAt: (datetime: string) => `执行时间：${datetime}`,
  taskContent: (preview: string) => `内容：${preview}`,

  // renderLaterList
  listEmpty: "当前没有待执行定时任务。",
  listHeader: "待执行定时任务：",

  // formatLocalDateTime — weekdays
  weekdaySun: "周日",
  weekdayMon: "周一",
  weekdayTue: "周二",
  weekdayWed: "周三",
  weekdayThu: "周四",
  weekdayFri: "周五",
  weekdaySat: "周六",
} satisfies Messages["scheduledRender"];
