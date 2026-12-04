export const orchestration = {
  // handler guard — no current session
  noCurrentSession: "No session is currently selected. Run /session new ... or /use <alias> first.",

  // handler guard — orchestration service not enabled
  serviceUnavailable: "Orchestration service is not enabled.",

  // handler — task/group not found
  taskNotFound: "No matching task found.",
  groupNotFound: "No matching task group found.",

  // render-text: renderDelegateSuccess
  delegateSuccessCreated: (taskId: string) => `Delegated task "${taskId}" created.`,
  delegateSuccessWorker: (workerSession: string) => `Worker session: ${workerSession}`,

  // render-text: renderGroupCreated
  groupCreatedId: (groupId: string) => `Task group "${groupId}" created.`,
  groupCreatedTitle: (title: string) => `- Title: ${title}`,

  // render-text: renderGroupList
  groupListEmpty: "No task groups under the current coordinator session.",
  groupListHeader: "Task groups for the current coordinator session:",

  // render-text: renderGroupSummary
  groupSummaryId: (groupId: string) => `Task group "${groupId}"`,
  groupSummaryTitle: (title: string) => `- Title: ${title}`,
  groupSummaryCoordinator: (coordinatorSession: string) => `- Coordinator session: ${coordinatorSession}`,
  groupSummaryTotal: (count: number) => `- Total tasks: ${count}`,
  groupSummaryPending: (count: number) => `- Pending approval: ${count}`,
  groupSummaryRunning: (count: number) => `- Running: ${count}`,
  groupSummaryCompleted: (count: number) => `- Completed: ${count}`,
  groupSummaryFailed: (count: number) => `- Failed: ${count}`,
  groupSummaryCancelled: (count: number) => `- Cancelled: ${count}`,
  groupSummaryTerminal: (isTerminal: boolean) => `- Terminal: ${isTerminal ? "yes" : "no"}`,
  groupSummaryTerminalYes: "yes",
  groupSummaryTerminalNo: "no",
  groupSummaryInjectionPending: (pending: boolean) => `- Injection pending: ${pending ? "yes" : "no"}`,
  groupSummaryInjectionAppliedAt: (time: string) => `- Injection applied at: ${time}`,
  groupSummaryLastInjectionError: (error: string) => `- Last injection error: ${error}`,
  groupSummaryMembersHeader: "- Members:",

  // render-text: renderGroupCancelSuccess
  groupCancelSuccessId: (groupId: string) => `Cancellation requested for task group "${groupId}".`,
  groupCancelSuccessCancelledCount: (count: number) => `- Cancellation requested: ${count}`,
  groupCancelSuccessSkippedCount: (count: number) => `- Skipped (already terminal): ${count}`,

  // render-text: renderTaskList
  taskListEmpty: "No tasks under the current coordinator session.",
  taskListHeader: "Tasks for the current coordinator session:",

  // render-text: renderTaskSummary
  taskSummaryId: (taskId: string) => `Task "${taskId}"`,
  taskSummaryStatus: (status: string) => `- Status: ${status}`,
  taskSummaryCoordinator: (coordinatorSession: string) => `- Coordinator session: ${coordinatorSession}`,
  taskSummaryWorker: (workerSession: string) => `- Worker session: ${workerSession}`,
  taskSummaryWorkerUnassigned: "unassigned",
  taskSummaryTargetAgent: (agent: string) => `- Target agent: ${agent}`,
  taskSummaryRole: (role: string) => `- Role: ${role}`,
  taskSummaryGroup: (groupId: string) => `- Group: ${groupId}`,
  taskSummarySource: (sourceKind: string, sourceHandle: string, roleSuffix: string) =>
    `- Source: ${sourceKind} / ${sourceHandle}${roleSuffix}`,
  taskSummaryTask: (task: string) => `- Task: ${task}`,
  taskSummarySummary: (summary: string) => `- Summary: ${summary}`,
  taskSummaryLatestProgress: (progress: string) => `- Latest progress: ${progress}`,
  taskSummaryResult: (result: string) => `- Result: ${result}`,
  taskSummaryTimelineHeader: "- Timeline:",

  // render-text: renderTaskCancelSuccess
  taskCancelAlreadyDone: (taskId: string) => `Task "${taskId}" has already finished.`,
  taskCancelRequested: (taskId: string) => `Cancellation requested for task "${taskId}".`,
  taskCancelled: (taskId: string) => `Task "${taskId}" cancelled.`,
  taskCurrentStatus: (status: string) => `- Current status: ${status}`,

  // render-text: renderTaskApprovalSuccess
  taskApproved: (taskId: string) => `Task "${taskId}" approved.`,

  // render-text: renderTaskRejectSuccess
  taskRejected: (taskId: string) => `Task "${taskId}" rejected.`,

  // render-text: renderTaskConfirmationUnavailable
  taskConfirmationUnavailable: (taskId: string) => `Task "${taskId}" is not in needs_confirmation state.`,

  // render-text: renderTasksCleanResult
  tasksCleanEmpty: "No tasks to clean under the current coordinator session.",
  tasksCleanRemovedTasks: (count: number) => `Cleaned ${count} finished task(s).`,
  tasksCleanRemovedBindings: (count: number) => `Released ${count} stale worker binding(s).`,

  // render-text: renderTaskListItem (inline rendering)
  taskListItemGroup: (groupId: string) => `; group: ${groupId}`,
  taskListItemSource: (sourceKind: string, sourceHandle: string, roleSuffix: string) =>
    `; source: ${sourceKind} / ${sourceHandle}${roleSuffix}`,
  taskListItemNoticePending: "notice retry pending",
  taskListItemInjectionPending: "injection retry pending",
  taskListItemCancelling: "cancelling",

  // render-text: renderGroupListItem (inline rendering)
  groupListItemInjectionPending: "injection retry pending",
  groupListItemTotal: (count: number) => `total ${count}`,
  groupListItemPending: (count: number) => `pending ${count}`,
  groupListItemRunning: (count: number) => `running ${count}`,
  groupListItemCompleted: (count: number) => `completed ${count}`,
  groupListItemFailed: (count: number) => `failed ${count}`,
  groupListItemCancelled: (count: number) => `cancelled ${count}`,

  // render-delegate-group-result: truncate
  truncatedResult: (taskId: string) => `\n... (result truncated — run /task ${taskId} for the full output)`,

  // render-delegate-group-result: pickNextAction
  nextActionNoMembers: "This group has no members; the aggregate result can be ignored.",
  nextActionMixed:
    "Prioritise analysing the failures section, then decide whether to continue based on the successes.",
  nextActionAllFailed:
    "All tasks failed. Diagnose the failures section before deciding on next steps.",
  nextActionOtherOnly:
    "No results yet — remaining members are still running or have been cancelled.",
  nextActionMostlySuccess:
    "You can proceed based on the successes section; other members are still running or cancelled.",
  nextActionAllSuccess: "You can proceed based on the successes section.",

  // orchestrationHelp metadata
  helpSummary:
    "Delegate subtasks, organise task groups, view task status, and handle pending orchestration confirmations.",
  helpCmdDg: "/dg <agent> <task>",
  helpCmdDgDesc: "Quickly delegate a subtask in the current mainline to the target agent",
  helpCmdDelegate: "/delegate <agent> <task>",
  helpCmdDelegateDesc: "Delegate a subtask in the current mainline to the target agent",
  helpCmdDelegateRole: "/delegate <agent> --role <role> <task>",
  helpCmdDelegateRoleDesc: "Delegate a subtask using the specified role template",
  helpCmdDelegateGroup: "/delegate <agent> --group <groupId> <task>",
  helpCmdDelegateGroupDesc: "Attach a delegated task to the specified task group",
  helpCmdGroupNew: "/group new <title>",
  helpCmdGroupNewDesc: "Create a task group under the current mainline",
  helpCmdGroupGet: "/group <id>",
  helpCmdGroupGetDesc: "View the details of a single task group",
  helpCmdGroupAdd: "/group add <groupId> <agent> <task>",
  helpCmdGroupAddDesc: "Add a subtask to an existing task group (equivalent to /delegate --group)",
  helpCmdGroupAddRole: "/group add <groupId> <agent> --role <role> <task>",
  helpCmdGroupAddRoleDesc: "Add a subtask to an existing task group using a role template",
  helpCmdGroupCancel: "/group cancel <groupId>",
  helpCmdGroupCancelDesc: "Cancel all unfinished tasks in the specified task group",
  helpCmdGroups: "/groups",
  helpCmdGroupsDesc: "List task groups under the current mainline",
  helpCmdTasks: "/tasks",
  helpCmdTasksDesc: "List tasks under the current mainline",
  helpCmdTasksStatus: "/tasks --status <state>",
  helpCmdTasksStatusDesc:
    "Filter tasks by status (running/completed/failed/cancelled/needs_confirmation)",
  helpCmdTasksStuck: "/tasks --stuck",
  helpCmdTasksStuckDesc: "Show only running tasks with a stale heartbeat",
  helpCmdTasksClean: "/tasks clean",
  helpCmdTasksCleanDesc: "Clean up finished tasks and stale bindings under the current mainline",
  helpCmdTaskGet: "/task <id>",
  helpCmdTaskGetDesc: "View the details of a single task",
  helpCmdTaskApprove: "/task approve <id>",
  helpCmdTaskApproveDesc: "Approve a needs_confirmation task and start dispatching it",
  helpCmdTaskReject: "/task reject <id>",
  helpCmdTaskRejectDesc: "Reject a needs_confirmation task",
  helpCmdTaskCancel: "/task cancel <id>",
  helpCmdTaskCancelDesc: "Cancel a task under the current mainline",
  helpExample1: "/dg claude Review the 3 highest-risk points in the current plan",
  helpExample2: "/dg claude --group review-batch Review the API design",
  helpExample3: "/dg codex --role planner Break this requirement into the smallest implementation steps",
  helpExample4: "/group new parallel review",
  helpExample5: "/group add review-batch claude --role reviewer Review the API design",
  helpExample6: "/groups",
  helpExample7: "/group cancel review-batch",
  helpExample8: "/tasks",
  helpExample9: "/tasks clean",
  helpExample10: "/task approve task_123",
};

export const coordinatorPrompt = {
  // build-coordinator-prompt.ts — pending results section header
  pendingResultsHeader: "The following are delegated task results completed since the last turn. Please absorb these results before answering the user's question.",

  // build-coordinator-prompt.ts — human reply binding section
  humanReplyBindingHeader: "There is currently a question package awaiting a human reply. Please first determine which tasks this reply resolves.",
  reopenedOutsideSnapshotLabel: "reopened_tasks_outside_snapshot: The following tasks are not part of the current awaited message and can only be used as follow-up reference — do not resolve them with this human reply.",

  // build-coordinator-prompt.ts — active package still awaiting reply
  activePackageAwaitingReply: "There is still an active human package awaiting a reply.",

  // build-coordinator-prompt.ts — package not yet delivered
  packageNotDelivered: "The current question package has not yet been successfully delivered to the human. Please handle this as a normal main-line conversation and remind that the question package is still pending delivery or continuation.",

  // build-coordinator-prompt.ts — active package not closed
  activePackageNotClosed: "The current active human package is still not closed. Please continue the follow-up first and do not open a new question package.",
  recentHumanPackageLabel: "Most recent question package sent to human:",

  // build-coordinator-prompt.ts — user message label
  userMessageLabel: "Latest user message:",
};

export const workerPrompt = {
  // worker-prompts.ts — buildWorkerTaskPrompt
  taskHeader: "This is a delegated task from xacpx.",
  taskIdLabel: (taskId: string) => `Task ID: ${taskId}`,
  taskWorkerSessionLabel: (workerSession: string) => `Current worker session: ${workerSession}`,
  taskRoleLabel: (role: string) => `Role: ${role}`,
  taskInstruction: "Please complete the task below directly; xacpx will record your final reply.",
  taskBlockerInstruction: "If you are unable to continue due to missing critical context, permission boundaries, or business decisions, do not guess; call worker_raise_question to submit a question / whyBlocked / whatIsNeeded and let the coordinator decide the next step.",
  taskProgressInstruction: "When you complete an important step, output a single line [PROGRESS] followed by a brief progress note, for example: [PROGRESS] Code review complete.",
  taskProgressNote: "You do not need to report every action — only output at key milestones.",
  taskContentLabel: (task: string) => `Task content: ${task}`,

  // worker-prompts.ts — buildWorkerAnswerPrompt
  answerHeader: "The following is the coordinator's organized reply to your blocker. Please continue the current task based on these explicit instructions.",
  answerInstruction: "Do not treat the original human conversation as a context source; only execute the answer below.",
  answerLabel: "Answer:",
};

export const later = {
  // command-router.ts — scheduled service not enabled
  serviceNotEnabled: "Scheduled task service is not enabled.",

  // handleLaterCreate — flags mutually exclusive
  bindAndTempMutuallyExclusive: "--bind and --temp cannot be used together.",

  // handleLaterCreate — no current session
  noSession: "No current session; cannot create a scheduled task.",
  noSessionHint: "Create or switch to a session first:",
  noSessionExampleNew: "- /ss codex --ws backend (create and switch)",
  noSessionExampleUse: "- /use backend-codex (switch to an existing session)",

  // handleLaterCreate — slash-prefixed message rejected
  slashMessageRejected: "Scheduling slash-prefixed commands is not supported.",
  slashMessageHint: "If you need the agent to explain a command, describe it in natural language:",
  slashMessageExample: "Example: /lt in 1h explain what /status does",

  // handleLaterCancel — success
  cancelSuccess: (id: string) => `Cancelled scheduled task #${id}`,

  // handleLaterCancel — not found
  cancelNotFound: (id: string) => `No pending scheduled task #${id} found.`,
  cancelNotFoundHint: "Use /lt list to view pending tasks.",

  // renderTimeParseError
  missingMessage: "A scheduled task requires a message. Please include the content after the time.",
  tooSoon: "Scheduled task time must be at least 10 seconds in the future.",
  outOfRange: "Scheduled task time cannot exceed 7 days from now.",
  pastTodayTime: (value: string) => `${value} today has already passed. Specify a future time or use "tomorrow".`,
  unrecognizedTime: "Unrecognized time format.",
  unrecognizedTimeFormats: "Supported formats:",
  unrecognizedTimeExample1: "- /lt in 2h message (2 hours from now)",
  unrecognizedTimeExample2: "- /lt in 30m message",
  unrecognizedTimeExample3: "- /lt tomorrow 09:00 message",
  unrecognizedTimeExample4: "- /lt friday 09:00 message",

  // laterHelp metadata
  helpSummary: "Scheduled tasks: run at a set time in a temp session (or --bind to the current session)",
  helpCmdCreate: "/lt <time> <message>",
  helpCmdCreateDesc: "Create a scheduled task",
  helpCmdBind: "/lt --bind <time> <message>",
  helpCmdBindDesc: "Send to the current session instead",
  helpCmdTemp: "/lt --temp <time> <message>",
  helpCmdTempDesc: "Force a temporary session",
  helpCmdList: "/lt list",
  helpCmdListDesc: "List pending scheduled tasks",
  helpCmdCancel: "/lt cancel <id>",
  helpCmdCancelDesc: "Cancel a scheduled task",
  helpExample1: "/lt in 2h check CI",
  helpExample2: "/lt in 30m summarize progress",
  helpExample3: "/lt tomorrow 09:00 review PR",
  helpExample4: "/lt today 21:30 continue work",
  helpExample5: "/lt friday 09:00 continue work",
  helpNote1: "One-shot tasks only; repeating schedules are not supported",
  helpNote2: "Time must be at least 10 seconds and at most 7 days away",
  helpNote3: "By default runs in a new temporary session that is destroyed after completion",
  helpNote4: "Use --bind to send to the session that was current when the task was created (configurable via later.defaultMode)",
  helpNote5: "/lt list shows only this chat's pending tasks; in group chats only the owner can cancel",
  helpNote6: "Scheduling slash-prefixed xacpx commands is not supported",
  helpNote7: "Full time format reference: docs/later-command.md",
};

export const scheduledRender = {
  // sessionLabel
  tempSession: (workspace: string, agent: string) => `Temp session (${workspace} · ${agent})`,
  boundSession: (displaySession: string) => `Session: ${displaySession}`,

  // renderLaterHelp
  helpUsage: "Scheduled task usage:",
  helpCreate: "Create:",
  helpCreateEx1: "/lt in 2h check CI",
  helpCreateEx2: "/lt in 30m summarize progress",
  helpCreateEx3: "/lt tomorrow 09:00 review PR",
  helpCreateEx4: "/lt friday 09:00 continue work",
  helpView: "View:",
  helpViewCmd: "/lt list",
  helpCancel: "Cancel:",
  helpCancelCmd: "/lt cancel <id>",
  helpNotes: "Notes:",
  helpNote1: "- One-shot tasks only",
  helpNote2: "- Time must be at least 10 seconds and at most 7 days away",
  helpNote3: "- By default runs in a new temporary session (destroyed after completion)",
  helpNote4: "- Use --bind to send to the session that was current when the task was created",
  helpNote5: "- Trigger notifications and agent replies reuse the existing channel route; WeChat reply quota is controlled by the existing route",
  helpNote6: "- Scheduling slash-prefixed xacpx commands is not supported",
  helpNote7: "- Full time format reference: docs/later-command.md",

  // renderLaterUnsupportedChannel
  unsupportedChannel: "This channel does not support scheduled tasks; no task was created.",
  unsupportedChannelReason: "Reason: this channel has not implemented scheduled message delivery, so the result cannot be sent back to this chat when the task fires.",
  unsupportedChannelHint: "Switch to a channel that supports scheduled tasks before using /lt.",

  // renderTaskCreated
  taskCreated: (id: string) => `Scheduled task #${id} created`,
  taskExecuteAt: (datetime: string) => `Execute at: ${datetime}`,
  taskContent: (preview: string) => `Message: ${preview}`,

  // renderLaterList
  listEmpty: "No pending scheduled tasks.",
  listHeader: "Pending scheduled tasks:",

  // formatLocalDateTime — weekdays
  weekdaySun: "Sun",
  weekdayMon: "Mon",
  weekdayTue: "Tue",
  weekdayWed: "Wed",
  weekdayThu: "Thu",
  weekdayFri: "Fri",
  weekdaySat: "Sat",
};
