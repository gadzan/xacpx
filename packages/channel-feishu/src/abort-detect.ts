import type { FeishuMessageEvent } from "./types.js";

export { isAbortTrigger, isLikelyAbortText } from "xacpx/plugin-api";

export function extractRawTextFromFeishuEvent(event: FeishuMessageEvent): string | undefined {
  if (!event.message || event.message.message_type !== "text") return undefined;
  try {
    const parsed = JSON.parse(event.message.content) as { text?: unknown };
    const text = typeof parsed.text === "string" ? parsed.text : undefined;
    if (!text) return undefined;
    const cleaned = text.replace(/@_user_\d+/g, "").trim();
    return cleaned || undefined;
  } catch {
    return undefined;
  }
}
