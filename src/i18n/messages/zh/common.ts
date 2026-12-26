import type { Messages } from "../../types";

export const common = {
  localeName: "中文",
  abortTriggers: () => ["停止", "停下", "中断", "取消", "暂停", "停一下"],
} satisfies Messages["common"];

export const hints = {
  // listWeacpxCommandHints — /help description
  helpDescription: "查看命令帮助。",
} satisfies Messages["hints"];

export const shortcut = {
  // handleSessionShortcutCommand — no config
  noConfig: "当前没有加载可写入的配置。",

  // agent not registered
  agentNotRegistered: (agent: string, hint: string) => `Agent「${agent}」未注册。${hint}`,
  agentNotRegisteredAvailable: (names: string) => `当前可用：${names}`,
  agentNotRegisteredNone: "当前没有已注册的 Agent，请先执行 /agent add <模板>",

  // reuse existing logical session
  reuseHeader: (display: string) => `已切换到会话「${display}」`,
  reuseWorkspace: (name: string) => `- 复用工作区：${name}`,
  reuseSession: (display: string) => `- 复用会话：${display}`,

  // new session created
  createdHeader: (display: string) => `已创建并切换到会话「${display}」`,
  createdNewWorkspace: (name: string, cwd: string) => `- 新增工作区：${name} -> ${cwd}`,
  createdReusedWorkspace: (name: string) => `- 复用工作区：${name}`,
  createdNewSession: (display: string) => `- 新增会话：${display}`,

  // renderShortcutSessionCreationError
  creationFailed: (alias: string) => `会话「${alias}」创建失败。`,
  creationFailedNewWorkspace: (name: string, cwd: string) => `- 已新增工作区：${name} -> ${cwd}`,
  creationFailedReusedWorkspace: (name: string) => `- 复用工作区：${name}`,
  creationFailedSession: "- 会话未创建，请重试。",

  // resolveShortcutWorkspace — workspace errors
  workspaceNotRegistered: (workspace: string, hint: string) => `工作区「${workspace}」未注册。${hint}`,
  workspaceAvailable: (names: string) => `当前可用：${names}`,
  workspaceNone: "当前没有已注册的工作区，请先执行 /ws new <名称> -d <路径>",
  workspacePathNotFound: (cwd: string) => `工作区路径不存在：${cwd}`,
  workspaceNameUnderivable: (cwd: string) => `无法从目录 ${cwd} 推导工作区名称：目录名不含字母或数字。请重命名目录，或先添加一个命名工作区。`,
} satisfies Messages["shortcut"];

export const permission = {
  // permissionHelp metadata
  helpSummary: "查看和修改 transport 权限策略。",
  helpCmdShow: "/pm 或 /permission",
  helpCmdShowDesc: "查看当前权限模式",
  helpCmdSet: "/pm set <allow|read|deny>",
  helpCmdSetDesc: "设置审批级别",
  helpCmdAuto: "/pm auto",
  helpCmdAutoDesc: "查看当前非交互策略",
  helpCmdAutoSet: "/pm auto <deny|fail>",
  helpCmdAutoSetDesc: "设置非交互策略",

  // handlePermissionModeSet / handlePermissionAutoSet — no writable config
  noWritableConfig: "当前没有加载可写入的配置。",

  // renderPermissionStatus — title variants (passed as title parameter)
  statusTitleCurrent: "当前权限模式：",
  statusTitleAutoStatus: "当前非交互策略：",
  statusTitleModeUpdated: "权限模式已更新：",
  statusTitleAutoUpdated: "非交互策略已更新：",

  // auto-review-notice — Tier-2 不可用文案（AUTO-002 §6）
  autoReviewUnavailableQuota: "自动审批模型的配额已耗尽。在运行 Agent 的电脑上检查用量或计费，或在设置中自定义辅助模型。需要审批的操作仍需由你确认。",
  autoReviewUnavailableNoModel: "没有可用的自动审批模型。请在运行 Agent 的电脑上启用可用模型，或在设置中自定义「辅助模型」。需要审批的操作仍需由你确认。",
  autoReviewUnavailableTimeout: "自动审批没完成，请确认要不要允许这次操作。",
  autoReviewUnavailableConfig: "自动审批配置不可用，请确认要不要允许这次操作。",
  autoReviewUnavailableWeixin: "当前无法自动审批，需要审批的操作改为由你确认。个人微信任务不一定支持「完全访问」。如有待处理的请求，请直接确认是否允许该操作。",
  autoReviewFullAccessHint: "想少被打断，可把任务切到「完全访问」，但风险更高。",
  autoReviewImAskPrefix: "自动审批需要你决定",
  autoReviewImReceiptAllowOnce: "✅ 已允许（仅本次）",
  autoReviewImReceiptReject: "❌ 已拒绝",
  autoReviewImReceiptExpired: "⌛ 本次确认已失效",
  permissionTruncationMarker: "…（已截断）",
  permissionUnserializablePlaceholder: "<无法序列化>",
} satisfies Messages["permission"];

export const router = {
  // ensureTransportSession — auto-install progress
  depMissing: (pkg: string) => `📦 检测到缺失依赖 \`${pkg}\`，正在自动安装…`,
  depInstallVerifying: "🔄 安装完成，正在验证会话启动…",

  // createProgressHandler — heartbeat / spawn / initializing
  agentHeartbeat: (agent: string, elapsed: number) => `⏳ \`${agent}\` 仍在准备中…（已等待 ${elapsed}s）`,
  agentSpawning: (agent: string) => `🚀 正在启动 \`${agent}\`…`,
  agentInitializing: (agent: string, elapsed: number) => `🔧 \`${agent}\` 初始化中…（已等待 ${elapsed}s）`,

  // createProgressHandler — acpx note with elapsed
  noteElapsed: (note: string, elapsed: number) => `${note}（已等待 ${elapsed}s）`,
} satisfies Messages["router"];

export const render = {
  // render-text: renderTaskProgress
  taskProgress: (taskId: string, targetAgent: string, summary: string) =>
    `⏳ 任务「${taskId}」（${targetAgent}）：${summary}`,

  // render-text: renderTaskHeartbeat
  taskHeartbeat: (taskId: string, minutes: number) =>
    `⏳ 任务「${taskId}」已运行 ${minutes} 分钟，等待中...`,
} satisfies Messages["render"];
