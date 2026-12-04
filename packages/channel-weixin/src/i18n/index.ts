import { getLocale, type Locale } from "xacpx/plugin-api";

const en = {
  login: {
    qrReady: "QR code is ready. Please scan it with WeChat.",
    qrScanToConnect: "Scan the QR code below with WeChat to complete the connection.",
    noActiveLogin: "No login in progress. Please initiate login first.",
    qrExpiredBeforeStart: "QR code has expired. Please generate a new one.",
    loginTimeoutTooManyExpiries: "Login timed out: the QR code expired too many times. Please restart the login flow.",
    newQrGenerated: "🔄 New QR code generated. Please scan again.\n\n",
    qrBrowserFallback: "If the QR code is not displayed correctly, open the following link in a browser to scan:\n",
    qrLoadFailed: "QR code failed to load. Open the following link in a browser to scan:\n",
    qrRefreshFailed: (detail: string) => `Failed to refresh QR code: ${detail}`,
    scanned: "\n👀 QR code scanned. Continue in WeChat...\n",
    qrExpiringRefresh: (current: number, max: number) => `\n⏳ QR code expired, refreshing... (${current}/${max})\n`,
    verifyCodeMismatch: "❌ The number you entered does not match. Please try again: ",
    verifyCodePrompt: "Enter the number shown on your WeChat mobile app to continue: ",
    verifyCodeNoTty: "A pairing code is required but no interactive terminal is available. Run `xacpx channel login weixin` in the foreground to complete login.",
    verifyCodeBlocked: "\n⛔ Too many incorrect attempts. Please try again later.\n",
    verifyCodeBlockedStop: "Too many incorrect attempts. The connection flow has been stopped. Please try again later.",
    loginMissingBotId: "Login failed: the server did not return ilink_bot_id.",
    loginSuccess: "✅ Connected to WeChat successfully!",
    loginTimeout: "Login timed out. Please try again.",
    startingLogin: "Starting WeChat QR code login...",
    scanInstruction: "\nScan the QR code below with WeChat to complete the connection:\n",
    qrLinkFallback: (url: string) => `QR code URL: ${url}`,
    waitingForScan: "\nWaiting for scan...\n",
    loginSuccessLine: "\n✅ Connected to WeChat successfully!",
    noAccountsLoggedIn: "No accounts are currently logged in.",
    logoutSuccess: "✅ Logged out.",
    noAccountsError: "No logged-in accounts. Please run `xacpx channel login weixin` first.",
    accountNotConfigured: (accountId: string) => `Account ${accountId} is not configured (missing token). Please run \`xacpx channel login weixin\` first.`,
  },
  weixin: {
    echoTimingHeader: "⏱ Channel latency",
    echoTimingEventTime: (iso: string) => `├ Event time: ${iso}`,
    echoTimingPlatformDelay: (delay: string) => `├ Platform→plugin: ${delay}`,
    echoTimingPluginDelay: (ms: number) => `└ Plugin processing: ${ms}ms`,
    debugEnabled: "Debug mode enabled",
    debugDisabled: "Debug mode disabled",
    sessionCleared: "✅ Session cleared. Starting a fresh conversation.",
    commandFailed: (detail: string) => `❌ Command failed: ${detail}`,
  },
  misc: {
    weixinNoCredentials: "[xacpx] No login credentials detected, starting QR code login...",
    weixinMultipleAccounts: (accountId: string) => `[weixin] Multiple accounts detected, using first: ${accountId}`,
    weixinBotStarting: (accountId: string) => `[weixin] Starting bot, account=${accountId}`,
    bgSessionDone: (display: string) => `✅ ${display} finished, /use ${display} to view result`,
    bgSessionError: (display: string) => `⚠️ ${display} failed, /use ${display} to view details`,
    finalHeadsUp: (total: number, sentSoFar: number, remaining: number) => `—\n📄 Result: ${total} parts total, ${sentSoFar} sent. Reply /jx to see the next ${remaining} parts.`,
    finalAllParked: (count: number) => `📄 Message limit reached: the result (${count} parts) is parked. Reply /jx to receive it.`,
    executionError: (message: string) => `⚠️ Execution error: ${message}`,
    quotedMessagePrefix: (parts: string) => `[Quote: ${parts}]`,
    scheduledTaskFailed: (message: string) => `Scheduled task failed: ${message}`,
    workerUnassigned: "unassigned",
    orchestrationTaskCompleted: (taskId: string, workerSession: string, result: string) => `Delegation task "${taskId}" completed\n- worker: ${workerSession}\n- result: ${result}`,
    orchestrationTaskFailed: (taskId: string, workerSession: string, reason: string) => `Delegation task "${taskId}" failed\n- worker: ${workerSession}\n- reason: ${reason}`,
  },
};

const zh: typeof en = {
  login: {
    qrReady: "二维码已就绪，请用微信扫码。",
    qrScanToConnect: "请用微信扫描下方二维码完成连接。",
    noActiveLogin: "当前没有登录流程，请先发起登录。",
    qrExpiredBeforeStart: "二维码已过期，请重新生成。",
    loginTimeoutTooManyExpiries: "登录超时：二维码过期次数过多，请重新发起登录。",
    newQrGenerated: "🔄 已生成新二维码，请重新扫码。\n\n",
    qrBrowserFallback: "如果二维码显示异常，请在浏览器中打开以下链接扫码：\n",
    qrLoadFailed: "二维码加载失败，请在浏览器中打开以下链接扫码：\n",
    qrRefreshFailed: (detail: string) => `刷新二维码失败：${detail}`,
    scanned: "\n👀 已扫码，请在微信中确认。\n",
    qrExpiringRefresh: (current: number, max: number) => `\n⏳ 二维码已过期，正在刷新...（${current}/${max}）\n`,
    verifyCodeMismatch: "❌ 输入的数字不匹配，请重试：",
    verifyCodePrompt: "请输入微信手机端显示的数字以继续：",
    verifyCodeNoTty: "需要配对码，但当前没有交互式终端。请在前台运行 `xacpx channel login weixin` 完成登录。",
    verifyCodeBlocked: "\n⛔ 错误次数过多，请稍后重试。\n",
    verifyCodeBlockedStop: "错误次数过多，连接流程已停止，请稍后重试。",
    loginMissingBotId: "登录失败：服务端未返回 ilink_bot_id。",
    loginSuccess: "✅ 已成功连接微信！",
    loginTimeout: "登录超时，请重试。",
    startingLogin: "正在启动微信扫码登录...",
    scanInstruction: "\n请用微信扫描下方二维码完成连接：\n",
    qrLinkFallback: (url: string) => `二维码链接：${url}`,
    waitingForScan: "\n等待扫码...\n",
    loginSuccessLine: "\n✅ 已成功连接微信！",
    noAccountsLoggedIn: "当前没有已登录账号。",
    logoutSuccess: "✅ 已退出登录。",
    noAccountsError: "没有已登录账号，请先运行 `xacpx channel login weixin`。",
    accountNotConfigured: (accountId: string) => `账号 ${accountId} 未配置（缺少 token），请先运行 \`xacpx channel login weixin\`。`,
  },
  weixin: {
    echoTimingHeader: "⏱ 频道延迟",
    echoTimingEventTime: (iso: string) => `├ 事件时间：${iso}`,
    echoTimingPlatformDelay: (delay: string) => `├ 平台→插件：${delay}`,
    echoTimingPluginDelay: (ms: number) => `└ 插件处理：${ms}ms`,
    debugEnabled: "调试模式已开启",
    debugDisabled: "调试模式已关闭",
    sessionCleared: "✅ 会话已清除，开始新对话。",
    commandFailed: (detail: string) => `❌ 命令执行失败：${detail}`,
  },
  misc: {
    weixinNoCredentials: "[xacpx] 未检测到登录凭证，正在启动扫码登录...",
    weixinMultipleAccounts: (accountId: string) => `[weixin] 检测到多个账号，使用首个：${accountId}`,
    weixinBotStarting: (accountId: string) => `[weixin] 正在启动机器人，账号=${accountId}`,
    bgSessionDone: (display: string) => `✅ ${display} 已完成，/use ${display} 查看结果`,
    bgSessionError: (display: string) => `⚠️ ${display} 失败，/use ${display} 查看详情`,
    finalHeadsUp: (total: number, sentSoFar: number, remaining: number) => `—\n📄 结果共 ${total} 段，已发 ${sentSoFar} 段。回复 /jx 续看后 ${remaining} 段。`,
    finalAllParked: (count: number) => `📄 已达消息上限：结果共 ${count} 段已暂存。回复 /jx 接收。`,
    executionError: (message: string) => `⚠️ 执行出错：${message}`,
    quotedMessagePrefix: (parts: string) => `[引用: ${parts}]`,
    scheduledTaskFailed: (message: string) => `定时任务执行失败：${message}`,
    workerUnassigned: "未分配",
    orchestrationTaskCompleted: (taskId: string, workerSession: string, result: string) => `委派任务「${taskId}」已完成\n- worker：${workerSession}\n- 结果：${result}`,
    orchestrationTaskFailed: (taskId: string, workerSession: string, reason: string) => `委派任务「${taskId}」执行失败\n- worker：${workerSession}\n- 原因：${reason}`,
  },
};

let activeLocale: Locale | null = null;

/** Called by the channel at start() with ChannelStartInput.locale. */
export function setChannelLocale(locale: Locale): void {
  activeLocale = locale;
}

export function getChannelLocale(): Locale {
  return activeLocale ?? getLocale();
}

export function t(): typeof en {
  return getChannelLocale() === "zh" ? zh : en;
}
