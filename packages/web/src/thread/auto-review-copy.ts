/**
 * AUTO-017 (PR-3) auto-review copy — the single source of truth for every
 * user-visible automatic-approval string in the Web workbench.
 *
 * Wording is pinned verbatim to AUTO-002 §3.2/§3.6/§4/§5.3 (bilingual).
 * Unit tests assert exact equality, the three-element `auto` description,
 * and the forbidden-promise-word scan, so copy drift cannot ship silently.
 * The backend IM copy in `src/bridge/engine/runtime/auto-review-notice.ts`
 * mirrors §6; this module owns the Web surfaces (§3 selector, §3.6 confirm,
 * §4 card, §5 settings card).
 */
import type { ThreadLocale } from "./text";

export type AutoReviewUnavailableReason =
  | "no_available_model"
  | "quota_exhausted"
  | "timeout"
  | "configuration_unavailable";

export const AUTO_REVIEW_UNAVAILABLE_REASONS: readonly AutoReviewUnavailableReason[] = [
  "no_available_model",
  "quota_exhausted",
  "timeout",
  "configuration_unavailable",
];

export function isAutoReviewUnavailableReason(value: unknown): value is AutoReviewUnavailableReason {
  return typeof value === "string" && (AUTO_REVIEW_UNAVAILABLE_REASONS as readonly string[]).includes(value);
}

interface Localized { en: string; zh: string }

function pick(locale: ThreadLocale, copy: Localized): string {
  return locale === "zh" ? copy.zh : copy.en;
}

/** §3.2 five-gear titles/descriptions (verbatim). */
export const PERMISSION_GEAR_COPY: Record<string, { label: Localized; desc: Localized }> = {
  default: {
    label: { en: "Default permissions", zh: "默认权限" },
    desc: { en: "Reads go through automatically; you confirm writes and commands before they run.", zh: "读取自动放行；写文件与执行命令前由你确认。" },
  },
  acceptEdits: {
    label: { en: "Accept edits", zh: "允许编辑" },
    desc: { en: "Agent edits files directly; ask you to confirm other permission requests.", zh: "Agent 直接修改文件；其他请求权限的操作由你确认。" },
  },
  plan: {
    label: { en: "Plan mode", zh: "计划模式" },
    desc: { en: "Agent analyzes and plans only, without modifying files.", zh: "Agent 只分析和制定计划，不修改文件。" },
  },
  auto: {
    label: { en: "Auto-review", zh: "自动审批" },
    desc: { en: "Permission requests are reviewed by an AI model, which may take extra time; you confirm when needed.", zh: "权限请求由 AI 模型审批，可能需要额外等待；必要时由你确认。" },
  },
  bypassPermissions: {
    label: { en: "Full access", zh: "完全访问" },
    desc: { en: "Automatically allow all Agent permission requests.", zh: "Agent 请求的权限一律自动允许。" },
  },
};

export function permissionGearLabel(locale: ThreadLocale, id: string): string {
  const copy = PERMISSION_GEAR_COPY[id];
  return copy ? pick(locale, copy.label) : id;
}

export function permissionGearDesc(locale: ThreadLocale, id: string): string {
  const copy = PERMISSION_GEAR_COPY[id];
  return copy ? pick(locale, copy.desc) : id;
}

/** §3.4 inherited-state wording (new-session default = `auto`). */
export const AUTO_REVIEW_INHERITED_COPY: { label: Localized; description: Localized } = {
  label: { en: "Auto-review (default)", zh: "自动审批（跟随默认）" },
  description: {
    en: "No override for this session; the new-session default applies.",
    zh: "本会话未单独设置，按新会话默认权限执行。",
  },
};

export function autoReviewInheritedLabel(locale: ThreadLocale): string {
  return pick(locale, AUTO_REVIEW_INHERITED_COPY.label);
}

/** §3.6 Full-access confirmation (verbatim). */
export const FULL_ACCESS_CONFIRM_COPY = {
  title: { en: "Enable Full access?", zh: "开启完全访问？" } as Localized,
  description: {
    en: "Full access disables the workspace sandbox and skips routine approvals. The agent can then, without asking:",
    zh: "开启后会关闭工作区沙箱并跳过常规审批，Agent 无需询问即可：",
  } as Localized,
  footnote: {
    en: "Built-in high-risk operations (such as deleting files outside the workspace or reading credentials) will still require confirmation.",
    zh: "内置高风险操作（如删除工作区外文件、读取凭据）仍会要求确认。",
  } as Localized,
  confirmLabel: { en: "Enable Full access", zh: "开启完全访问" } as Localized,
  cancelLabel: { en: "Cancel", zh: "取消" } as Localized,
  switchFailed: { en: "Switch failed. Try again.", zh: "切换失败，请重试。" } as Localized,
  rows: [
    { title: { en: "Files and folders", zh: "文件与文件夹" }, desc: { en: "Read and modify files outside the workspace", zh: "读取和修改工作区外文件" } },
    { title: { en: "Terminal commands", zh: "终端命令" }, desc: { en: "Run terminal commands and scripts directly", zh: "直接执行终端命令与脚本" } },
    { title: { en: "Network access", zh: "网络访问" }, desc: { en: "Run networked commands and reach network resources", zh: "执行联网命令、访问网络资源" } },
  ] as ReadonlyArray<{ title: Localized; desc: Localized }>,
};

export function fullAccessConfirmCopy(locale: ThreadLocale) {
  return {
    title: pick(locale, FULL_ACCESS_CONFIRM_COPY.title),
    description: pick(locale, FULL_ACCESS_CONFIRM_COPY.description),
    footnote: pick(locale, FULL_ACCESS_CONFIRM_COPY.footnote),
    confirmLabel: pick(locale, FULL_ACCESS_CONFIRM_COPY.confirmLabel),
    cancelLabel: pick(locale, FULL_ACCESS_CONFIRM_COPY.cancelLabel),
    switchFailed: pick(locale, FULL_ACCESS_CONFIRM_COPY.switchFailed),
    rows: FULL_ACCESS_CONFIRM_COPY.rows.map((row) => ({ title: pick(locale, row.title), desc: pick(locale, row.desc) })),
  };
}

/** True only when `next` entering Full access needs the §3.6 confirmation. */
export function requiresFullAccessConfirmation(current: string | undefined, next: string): boolean {
  return next === "bypassPermissions" && current !== "bypassPermissions";
}

/** §4 ask/review/unavailable card copy (verbatim). */
export const AUTO_REVIEW_CARD_COPY = {
  needsDecision: { en: "Auto-review needs your decision", zh: "自动审批需要你决定" } as Localized,
  reviewing: { en: "Reviewing…", zh: "评审中…" } as Localized,
  unavailableGeneric: { en: "Auto-review didn't finish. Confirm whether to allow this action.", zh: "自动审批没完成，请确认要不要允许这次操作。" } as Localized,
  unavailableQuota: {
    en: "An automatic review provider has exhausted its quota. Actions that need review still require your confirmation. Check usage or customize an auxiliary model in Settings on the machine running the Agent.",
    zh: "自动审批模型的配额已耗尽。需要审批的操作仍需由你确认；在运行 Agent 的这台机器的设置中检查用量或自定义辅助模型。",
  } as Localized,
  unavailableNoModel: {
    en: "No automatic review model is available. Actions that need review still require your confirmation. Configure an auxiliary model in Settings on the machine running the Agent, or confirm a review-capable Agent is configured on this machine.",
    zh: "没有可用的自动审批模型。需要审批的操作仍由你确认；可在运行 Agent 的这台机器的设置中配置辅助模型，或确认本机已配置评审用的 Agent。",
  } as Localized,
  unavailableConfig: { en: "Auto-review configuration is unavailable. Confirm whether to allow this action.", zh: "自动审批配置不可用，请确认要不要允许这次操作。" } as Localized,
  goToSettings: { en: "Configure in Settings", zh: "去设置配置辅助模型" } as Localized,
  switchToFullAccess: { en: "Switch to Full access…", zh: "切到完全访问…" } as Localized,
  fullAccessRiskHint: { en: "Skips routine approvals — higher risk", zh: "会跳过常规审批，风险更高" } as Localized,
  allowOnceHint: { en: "Allow once applies to this action only.", zh: "「允许一次」仅对本次操作生效。" } as Localized,
  blockedLine: { en: "Blocked by auto-review", zh: "自动审批已拦截" } as Localized,
  viewReason: { en: "View reason", zh: "查看原因" } as Localized,
  hideReason: { en: "Hide reason", zh: "收起原因" } as Localized,
};

export function autoReviewNeedsDecisionText(locale: ThreadLocale, reason: string): string {
  const prefix = pick(locale, AUTO_REVIEW_CARD_COPY.needsDecision);
  return locale === "zh" ? `${prefix}：${reason}` : `${prefix}: ${reason}`;
}

export function autoReviewUnavailableText(locale: ThreadLocale, reason: AutoReviewUnavailableReason | undefined): string {
  switch (reason) {
    case "quota_exhausted": return pick(locale, AUTO_REVIEW_CARD_COPY.unavailableQuota);
    case "no_available_model": return pick(locale, AUTO_REVIEW_CARD_COPY.unavailableNoModel);
    case "configuration_unavailable": return pick(locale, AUTO_REVIEW_CARD_COPY.unavailableConfig);
    case "timeout":
    default: return pick(locale, AUTO_REVIEW_CARD_COPY.unavailableGeneric);
  }
}

export function autoReviewCardCopy(locale: ThreadLocale) {
  return {
    reviewing: pick(locale, AUTO_REVIEW_CARD_COPY.reviewing),
    goToSettings: pick(locale, AUTO_REVIEW_CARD_COPY.goToSettings),
    switchToFullAccess: pick(locale, AUTO_REVIEW_CARD_COPY.switchToFullAccess),
    fullAccessRiskHint: pick(locale, AUTO_REVIEW_CARD_COPY.fullAccessRiskHint),
    allowOnceHint: pick(locale, AUTO_REVIEW_CARD_COPY.allowOnceHint),
    blockedLine: pick(locale, AUTO_REVIEW_CARD_COPY.blockedLine),
    viewReason: pick(locale, AUTO_REVIEW_CARD_COPY.viewReason),
    hideReason: pick(locale, AUTO_REVIEW_CARD_COPY.hideReason),
  };
}

/** §5.3 settings error copy (verbatim). */
export const AUTO_REVIEW_SETTINGS_ERROR_COPY = {
  invalidBaseUrl: { en: "Invalid address. Enter a full https:// URL, or leave it blank for the default.", zh: "地址格式不正确，请填写完整的 https:// 地址（或留空使用默认）。" } as Localized,
  missingApiKey: { en: "Enter an API key, or turn off the direct model to use a local Agent.", zh: "请填写 API Key，或关闭直连改用本机 Agent 评审。" } as Localized,
  missingModel: { en: "Enter a model name, or turn off the direct model to use a local Agent.", zh: "请填写模型名，或关闭直连改用本机 Agent 评审。" } as Localized,
  probeAuthFailed: { en: "Authentication failed. Check the API key and that it belongs to the selected provider.", zh: "无法通过鉴权，请检查 API Key 是否正确、是否属于所选 Provider。" } as Localized,
  probeNetworkError: { en: "Could not reach that address. Check the Base URL and network, or try again later. A local Agent will be used meanwhile.", zh: "连不上该地址，请检查 Base URL 与网络，或稍后重试；已自动回退时由本机 Agent 评审。" } as Localized,
  probeModelUnavailable: { en: "That model is unavailable. Check the model name (case-sensitive).", zh: "该模型不可用，请确认模型名是否正确（区分大小写）。" } as Localized,
  probeOk: { en: "Connected — the review model is reachable.", zh: "连接成功，评审模型可达。" } as Localized,
  saveFailed: { en: "Could not save. Try again — your entries are kept.", zh: "保存失败，请重试；已填写的内容未丢失。" } as Localized,
};

export function autoReviewSettingsErrorText(locale: ThreadLocale, key: keyof typeof AUTO_REVIEW_SETTINGS_ERROR_COPY): string {
  return pick(locale, AUTO_REVIEW_SETTINGS_ERROR_COPY[key]);
}

/** §5 settings-card chrome copy (verbatim where §5 pins wording). */
export const AUTO_REVIEW_SETTINGS_COPY = {
  title: { en: "Auto-review", zh: "自动审批" } as Localized,
  subtitle: {
    en: "Leave blank to automatically use a configured local Agent for read-only review. A direct model returns decisions faster and reduces load on your main model.",
    zh: "留空时自动使用本机已配置的 Agent 做只读评审；填写直连模型可提速（通常更快返回）并降低主模型消耗。",
  } as Localized,
  currentDirect: { en: "Current review route: Direct model", zh: "当前评审方式：直连模型" } as Localized,
  currentLocalAgent: { en: "Current review route: Local Agent (read-only review)", zh: "当前评审方式：本机 Agent 只读评审" } as Localized,
  currentUnavailable: { en: "Current review route: Unavailable — you will confirm", zh: "当前评审方式：暂不可用，将由你确认" } as Localized,
  useDirect: { en: "Use a direct auxiliary review model", zh: "使用直连辅助评审模型" } as Localized,
  useDirectHint: {
    en: "When on, the direct model below is used first; otherwise the configured local Agent reviews read-only.",
    zh: "开启后优先使用下方直连模型；关闭、留空或不可用时，自动改用本机已配置的 Agent 只读评审。",
  } as Localized,
  provider: { en: "Provider", zh: "Provider" } as Localized,
  providerOpenAi: { en: "OpenAI-compatible", zh: "OpenAI-compatible" } as Localized,
  providerAnthropic: { en: "Anthropic", zh: "Anthropic" } as Localized,
  baseUrl: { en: "Base URL", zh: "Base URL" } as Localized,
  apiKey: { en: "API Key", zh: "API Key" } as Localized,
  apiKeyConfigured: { en: "Configured", zh: "已配置" } as Localized,
  apiKeyPlaceholderConfigured: { en: "Configured — leave blank to keep", zh: "已配置 — 留空保持不变" } as Localized,
  model: { en: "Model", zh: "Model" } as Localized,
  modelHintOpenAi: { en: "Suggest a fast model, e.g. gpt-4o-mini", zh: "建议使用响应快的模型，如 gpt-4o-mini" } as Localized,
  modelHintAnthropic: { en: "Suggest a fast model, e.g. claude-haiku-4-5", zh: "建议使用响应快的模型，如 claude-haiku-4-5" } as Localized,
  testConnection: { en: "Test connection", zh: "测试连接" } as Localized,
  testing: { en: "Testing…", zh: "测试中…" } as Localized,
  save: { en: "Save", zh: "保存" } as Localized,
  saved: { en: "Saved", zh: "已保存" } as Localized,
  restoreDefaults: { en: "Restore defaults (clear direct model)", zh: "恢复默认（清除直连配置）" } as Localized,
  restoreConfirm: { en: "Clearing switches back to the local Agent. Confirm?", zh: "清除后自动改用本机 Agent 评审，确定吗？" } as Localized,
  restoreConfirmAction: { en: "Clear", zh: "清除" } as Localized,
  cancel: { en: "Cancel", zh: "取消" } as Localized,
  offline: { en: "This machine is offline — auto-review settings are unavailable for now.", zh: "这台机器离线，暂时无法读取或修改自动审批配置。" } as Localized,
  unavailableHint: {
    en: "Fix the fields below, or turn off the direct model to use the local Agent.",
    zh: "请修正下方字段，或关闭直连改用本机 Agent 评审。",
  } as Localized,
};

export function autoReviewSettingsCopy(locale: ThreadLocale) {
  const keys = Object.keys(AUTO_REVIEW_SETTINGS_COPY) as Array<keyof typeof AUTO_REVIEW_SETTINGS_COPY>;
  const out = {} as Record<keyof typeof AUTO_REVIEW_SETTINGS_COPY, string>;
  for (const key of keys) out[key] = pick(locale, AUTO_REVIEW_SETTINGS_COPY[key]);
  return out;
}

/**
 * Unavailable-toast sent-once scope (D-U3): Thread + instance dimension.
 * The same scope string never toasts twice for the life of the page;
 * a different thread or instance may toast again.
 */
export function autoReviewToastScope(threadId: string, instanceId: string): string {
  return `${instanceId}:${threadId}`;
}
