/**
 * Day-level date helpers for the timeline: divider labels, full
 * timestamp tooltips, and the divider placement rule.
 *
 * Everything is computed in the *local* timezone from calendar fields
 * (getFullYear/getMonth/getDate), never by dividing epoch milliseconds
 * by 86400000 — DST days are 23/25 hours long and millisecond math
 * would misclassify "yesterday" around the switch.
 */

function parseDate(createdAt: string | number | Date | undefined): Date | null {
  if (createdAt === undefined) return null;
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local calendar day as `YYYY-MM-DD`, or null for missing/invalid input. */
export function localDayKey(createdAt: string | number | undefined): string | null {
  const date = parseDate(createdAt);
  if (!date) return null;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Whole local days from `from` to `to` (negative when `to` is earlier),
 *  computed from UTC-normalized calendar fields so DST cannot skew it. */
function localDayDiff(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86_400_000);
}

function dayKeyOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Divider capsule text for a day: 今天/Today, 昨天/Yesterday, same-year
 * `12月12日`/`Dec 12`, or with the year `2025年11月3日`/`Nov 3, 2025`.
 */
export function formatDayDividerLabel(dayKey: string, locale: "zh" | "en", now: Date = new Date()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  // Calendar read-back: rejects overflow dates such as 2026-02-31,
  // which the Date constructor would otherwise roll into March.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return "";
  const diff = localDayDiff(date, now);
  if (diff === 0) return locale === "zh" ? "今天" : "Today";
  if (diff === 1) return locale === "zh" ? "昨天" : "Yesterday";
  const sameYear = year === now.getFullYear();
  if (locale === "zh") {
    return sameYear ? `${month}月${day}日` : `${year}年${month}月${day}日`;
  }
  const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
  return sameYear ? short : `${short}, ${year}`;
}

/** Full local timestamp (date + hh:mm:ss) for `<time :title>`; undefined when invalid. */
export function formatFullTimestamp(
  createdAt: string | number | undefined,
  locale: "zh" | "en",
): string | undefined {
  const date = parseDate(createdAt);
  if (!date) return undefined;
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(date);
}

/**
 * Divider placement for a visible row list. Returns rowIndex → label.
 *
 * Rule (locked by tests): a divider appears at the first valid-dated row
 * only when the loaded conversation spans ≥2 distinct days OR its first
 * valid date is not today — an all-today session stays divider-free so
 * a fresh chat never gains a stray "Today" capsule. After that, every
 * day change gets its own divider. Rows without a valid date neither
 * break the current day nor emit dividers, so interleaved undated rows
 * cannot duplicate a capsule.
 */
export function computeDayDividers(
  items: readonly { createdAt?: string | number }[],
  locale: "zh" | "en",
  now: Date = new Date(),
): Map<number, string> {
  const keys = items.map((item) => localDayKey(item.createdAt));
  const distinct = new Set(keys.filter((key): key is string => key !== null));
  const dividers = new Map<number, string>();
  if (distinct.size === 0) return dividers;
  const firstValid = keys.find((key): key is string => key !== null)!;
  const showFirst = distinct.size >= 2 || firstValid !== dayKeyOf(now);
  let previous: string | null = null;
  keys.forEach((key, index) => {
    if (key === null) return;
    if (previous === null) {
      if (showFirst) dividers.set(index, formatDayDividerLabel(key, locale, now));
    } else if (key !== previous) {
      dividers.set(index, formatDayDividerLabel(key, locale, now));
    }
    previous = key;
  });
  return dividers;
}
