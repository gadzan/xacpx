/**
 * PRED-008 prompt-prediction settings copy (the `PromptPredictionSettingsSection`
 * strings) plus the composer ghost chrome strings. Bilingual en/zh;
 * dictionaries stay in lock-step so a missing key is a type error.
 *
 * Probe wording mirrors the backend four-state outcome exactly
 * (`ok` / `auth_failed` / `network_error` / `model_unavailable`): the
 * backend never splits a quota state out of `auth_failed`, so the UI
 * must not invent one either (PRED-006 probe alignment note).
 */
import type { ThreadLocale } from "./text";

interface Localized { en: string; zh: string }

function pick(locale: ThreadLocale, copy: Localized): string {
  return locale === "zh" ? copy.zh : copy.en;
}

export const PROMPT_PREDICTION_SETTINGS_COPY = {
  title: { en: "Next-message suggestions", zh: "下一条消息建议" } as Localized,
  subtitle: {
    en: "After the Agent replies, a one-line suggestion for your next message appears in the composer. Press Tab to insert it for editing, or Enter to send it directly.",
    zh: "Agent 回复后，输入框会给出一行下一条消息建议。按 Tab 填入继续编辑，按回车直接发送。",
  } as Localized,
  currentFollow: { en: "Current route: follows auto-review", zh: "当前方式：跟随自动审批" } as Localized,
  currentDirect: { en: "Current route: independent model", zh: "当前方式：独立模型" } as Localized,
  enable: { en: "Suggest my next message", zh: "建议我下一条消息" } as Localized,
  enableHint: {
    en: "When on, the composer may show a suggestion after each reply. Nothing is generated while you are typing or streaming.",
    zh: "开启后，每次回复结束后输入框可能出现一条建议；你正在输入或流式输出时不会生成。",
  } as Localized,
  source: { en: "Model source", zh: "模型来源" } as Localized,
  sourceFollow: { en: "Follow auto-review", zh: "跟随自动审批" } as Localized,
  sourceDirect: { en: "Independent model", zh: "独立配置" } as Localized,
  sourceFollowHint: {
    en: "Uses the same direct model as auto-review, when one is configured; otherwise suggestions stay off.",
    zh: "使用与自动审批相同的直连模型（若已配置）；未配置时不生成建议。",
  } as Localized,
  provider: { en: "Provider", zh: "Provider" } as Localized,
  providerOpenAi: { en: "OpenAI-compatible", zh: "OpenAI-compatible" } as Localized,
  providerAnthropic: { en: "Anthropic", zh: "Anthropic" } as Localized,
  baseUrl: { en: "Base URL", zh: "Base URL" } as Localized,
  apiKey: { en: "API Key", zh: "API Key" } as Localized,
  apiKeyConfigured: { en: "Configured", zh: "已配置" } as Localized,
  apiKeyPlaceholderConfigured: { en: "Configured — leave blank to keep", zh: "已配置 — 留空保持不变" } as Localized,
  model: { en: "Model", zh: "Model" } as Localized,
  allowLoopbackHttp: { en: "Allow local http:// addresses (testing)", zh: "允许本机 http:// 地址（测试）" } as Localized,
  testConnection: { en: "Test connection", zh: "测试连接" } as Localized,
  testing: { en: "Testing…", zh: "测试中…" } as Localized,
  save: { en: "Save", zh: "保存" } as Localized,
  saved: { en: "Saved", zh: "已保存" } as Localized,
  restoreDefaults: { en: "Restore defaults", zh: "恢复默认" } as Localized,
  restoreConfirm: { en: "Clearing returns to defaults. Confirm?", zh: "清除后恢复默认设置，确定吗？" } as Localized,
  restoreConfirmAction: { en: "Clear", zh: "清除" } as Localized,
  cancel: { en: "Cancel", zh: "取消" } as Localized,
  offline: { en: "This machine is offline — suggestion settings are unavailable for now.", zh: "这台机器离线，暂时无法读取或修改建议设置。" } as Localized,
};

export function promptPredictionSettingsCopy(locale: ThreadLocale) {
  const keys = Object.keys(PROMPT_PREDICTION_SETTINGS_COPY) as Array<keyof typeof PROMPT_PREDICTION_SETTINGS_COPY>;
  const out = {} as Record<keyof typeof PROMPT_PREDICTION_SETTINGS_COPY, string>;
  for (const key of keys) out[key] = pick(locale, PROMPT_PREDICTION_SETTINGS_COPY[key]);
  return out;
}

export const PROMPT_PREDICTION_SETTINGS_ERROR_COPY = {
  invalidBaseUrl: { en: "Invalid address. Enter a full https:// URL, or leave it blank for the default.", zh: "地址格式不正确，请填写完整的 https:// 地址（或留空使用默认）。" } as Localized,
  loopbackHint: { en: "Local http:// addresses need the testing switch below.", zh: "本机 http:// 地址需要打开下方测试开关。" } as Localized,
  missingApiKey: { en: "Enter an API key, or switch the model source back to auto-review.", zh: "请填写 API Key，或将模型来源切回自动审批。" } as Localized,
  missingModel: { en: "Enter a model name, or switch the model source back to auto-review.", zh: "请填写模型名，或将模型来源切回自动审批。" } as Localized,
  probeOk: { en: "Connected — the suggestion model is reachable.", zh: "连接成功，建议模型可达。" } as Localized,
  probeAuthFailed: { en: "Authentication failed. Check the API key and that it belongs to the selected provider.", zh: "无法通过鉴权，请检查 API Key 是否正确、是否属于所选 Provider。" } as Localized,
  probeNetworkError: { en: "Could not reach that address. Check the Base URL and network, or try again later.", zh: "连不上该地址，请检查 Base URL 与网络，或稍后重试。" } as Localized,
  probeModelUnavailable: { en: "That model is unavailable. Check the model name (case-sensitive).", zh: "该模型不可用，请确认模型名是否正确（区分大小写）。" } as Localized,
  saveFailed: { en: "Could not save. Try again — your entries are kept.", zh: "保存失败，请重试；已填写的内容未丢失。" } as Localized,
};

export function promptPredictionSettingsErrorText(
  locale: ThreadLocale,
  key: keyof typeof PROMPT_PREDICTION_SETTINGS_ERROR_COPY,
): string {
  return pick(locale, PROMPT_PREDICTION_SETTINGS_ERROR_COPY[key]);
}

/** The backend probe's four states; anything else collapses to network_error. */
export type PromptPredictionProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";

export function promptPredictionProbeErrorKey(
  outcome: string,
): Exclude<keyof typeof PROMPT_PREDICTION_SETTINGS_ERROR_COPY, "probeOk"> {
  if (outcome === "auth_failed") return "probeAuthFailed";
  if (outcome === "model_unavailable") return "probeModelUnavailable";
  return "probeNetworkError";
}
