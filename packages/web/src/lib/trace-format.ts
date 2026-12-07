export function formatDuration(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "";
  if (value < 1_000) return `${Math.round(value)} ms`;
  const seconds = value / 1_000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

export function formatTime(value: string | undefined, locale: "en" | "zh"): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export interface UsageChip {
  label: string;
  value: string;
}

function numberAt(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function numberLabel(value: number): string {
  return value >= 10_000 ? `${(value / 1_000).toFixed(1)}k` : value.toLocaleString();
}

/** Trace usage is an optional JsonValue; only known numeric fields become chips. */
export function usageChips(value: unknown, locale: "en" | "zh"): UsageChip[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const labels = locale === "zh"
    ? { input: "输入", output: "输出", total: "总计", cached: "缓存", context: "上下文" }
    : { input: "Input", output: "Output", total: "Total", cached: "Cached", context: "Context" };
  const chips: UsageChip[] = [];
  const input = numberAt(record, "inputTokens");
  const output = numberAt(record, "outputTokens");
  const total = numberAt(record, "totalTokens");
  const cached = numberAt(record, "cachedReadTokens") ?? numberAt(record, "cachedTokens");
  const context = numberAt(record, "contextTokens");
  if (input !== undefined) chips.push({ label: labels.input, value: numberLabel(input) });
  if (output !== undefined) chips.push({ label: labels.output, value: numberLabel(output) });
  if (total !== undefined) chips.push({ label: labels.total, value: numberLabel(total) });
  if (cached !== undefined) chips.push({ label: labels.cached, value: numberLabel(cached) });
  if (context !== undefined) chips.push({ label: labels.context, value: numberLabel(context) });
  return chips;
}
