/**
 * Pure model for the right-sidebar background-tasks tab.
 *
 * Three real sources feed one list:
 *  - conversation turns the engine is running or has queued (`ThreadPaneState`
 *    from the store),
 *  - collaboration envelopes (`plugin.collab.list`),
 *  - enabled scheduled jobs (`plugin.scheduler.list`).
 *
 * Everything here works on already-fetched data so the component only owns
 * fetching and rendering.
 */

export type BackgroundRowKind = "turn" | "queue" | "collab" | "schedule";

export type BackgroundRowStatus = "running" | "queued" | "sent" | "scheduled" | "completed" | "failed";

export interface BackgroundRow {
  /** Stable across refreshes so Vue keys and focus survive a reload. */
  id: string;
  kind: BackgroundRowKind;
  title: string;
  detail: string;
  status: BackgroundRowStatus;
  /** Epoch millis for scheduled rows, ISO string for everything else. */
  at?: number | string;
  instanceId?: string;
  threadId?: string;
  cancellable: boolean;
}

export type BackgroundFilter = "all" | "running" | "scheduled";

export interface CollabEnvelopeSummary {
  id: string;
  sourceThreadId: string;
  sourceTitle: string;
  targetThreadId: string;
  targetTitle: string;
  mode: string;
  status: "sent" | "running" | "completed" | "failed" | "cancelled";
  summary: string;
  updatedAt: string;
}

export interface ScheduledJobSummary {
  id: string;
  name: string;
  threadId: string;
  text: string;
  nextRunAt: number;
  enabled: boolean;
}

const RECENT_COMPLETED_MS = 30 * 60_000;

const KIND_ORDER: Record<BackgroundRowKind, number> = { turn: 0, queue: 1, collab: 2, schedule: 3 };
const STATUS_ORDER: Record<BackgroundRowStatus, number> = {
  running: 0,
  queued: 1,
  sent: 2,
  scheduled: 3,
  failed: 4,
  completed: 5,
};

export function filterRows(rows: readonly BackgroundRow[], filter: BackgroundFilter): BackgroundRow[] {
  if (filter === "all") return [...rows];
  if (filter === "running") return rows.filter((row) => row.status === "running" || row.status === "queued" || row.status === "sent");
  return rows.filter((row) => row.status === "scheduled");
}

/** Running first, then queued/sent, scheduled by soonest, then recent history. */
export function sortRows(rows: readonly BackgroundRow[]): BackgroundRow[] {
  return [...rows].sort((left, right) => {
    const byStatus = STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
    if (byStatus !== 0) return byStatus;
    const byKind = KIND_ORDER[left.kind] - KIND_ORDER[right.kind];
    if (byKind !== 0) return byKind;
    if (left.kind === "schedule" && typeof left.at === "number" && typeof right.at === "number") {
      return left.at - right.at;
    }
    return left.id.localeCompare(right.id);
  });
}

export function collabRows(
  envelopes: readonly CollabEnvelopeSummary[],
  options: { instanceId?: string; now?: number; recentMs?: number; zh?: boolean; titles?: Record<string, string> } = {},
): BackgroundRow[] {
  const now = options.now ?? Date.now();
  const recentMs = options.recentMs ?? RECENT_COMPLETED_MS;
  const zh = options.zh === true;
  const rows: BackgroundRow[] = [];
  for (const envelope of envelopes) {
    if (envelope.status === "completed" || envelope.status === "failed" || envelope.status === "cancelled") {
      const updated = Date.parse(envelope.updatedAt);
      if (Number.isFinite(updated) && now - updated > recentMs) continue;
    }
    const title = options.titles?.[envelope.targetThreadId] ?? envelope.targetTitle ?? envelope.targetThreadId;
    const modeLabel = modeText(envelope.mode, zh);
    const status = envelope.status === "cancelled" ? "failed" : envelope.status;
    rows.push({
      id: `collab:${envelope.id}`,
      kind: "collab",
      title,
      detail: envelope.summary.trim()
        ? `${modeLabel} · ${firstLine(envelope.summary)}`
        : modeLabel,
      status,
      at: envelope.updatedAt,
      ...(options.instanceId ? { instanceId: options.instanceId, threadId: envelope.targetThreadId } : {}),
      cancellable: false,
    });
  }
  return rows;
}

export function scheduleRows(
  jobs: readonly ScheduledJobSummary[],
  options: { instanceId?: string; zh?: boolean; titles?: Record<string, string> } = {},
): BackgroundRow[] {
  const zh = options.zh === true;
  return jobs.filter((job) => job.enabled).map((job) => ({
    id: `schedule:${job.id}`,
    kind: "schedule",
    title: job.name.trim() || firstLine(job.text) || job.id,
    detail: options.titles?.[job.threadId] ?? job.threadId,
    status: "scheduled" as const,
    at: job.nextRunAt,
    ...(options.instanceId ? { instanceId: options.instanceId, threadId: job.threadId } : {}),
    cancellable: false,
  }));
}

export function modeText(mode: string, zh: boolean): string {
  switch (mode) {
    case "delegate": return zh ? "委派" : "Delegated";
    case "handoff": return zh ? "交接" : "Handoff";
    case "review_request": return zh ? "评审请求" : "Review request";
    case "review_verdict": return zh ? "评审结论" : "Review verdict";
    case "broadcast": return zh ? "广播" : "Broadcast";
    default: return zh ? "消息" : "Message";
  }
}

export function firstLine(text: string, max = 90): string {
  const line = text.split("\n").map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** "in 4 min" / "4 分钟后" for a future epoch; negative values read as overdue. */
export function nextRunLabel(at: number, now: number, zh: boolean): string {
  const delta = at - now;
  const overdue = delta < 0;
  const minutes = Math.max(1, Math.round(Math.abs(delta) / 60_000));
  const text = minutes < 60
    ? (zh ? `${minutes} 分钟` : `${minutes} min`)
    : minutes < 1_440
      ? (zh ? `${Math.round(minutes / 60)} 小时` : `${Math.round(minutes / 60)} h`)
      : (zh ? `${Math.round(minutes / 1_440)} 天` : `${Math.round(minutes / 1_440)} d`);
  if (overdue) return zh ? `已到期 ${text}` : `overdue ${text}`;
  return zh ? `${text}后` : `in ${text}`;
}

export function emptyCopy(filter: BackgroundFilter, zh: boolean): { title: string; body: string } {
  if (filter === "scheduled") {
    return zh
      ? { title: "没有启用中的定时任务", body: "在定时任务面板里创建一次或周期任务后，会出现在这里。" }
      : { title: "No scheduled jobs are enabled", body: "Create a one-off or recurring job in the scheduled tasks panel and it will show up here." };
  }
  if (filter === "running") {
    return zh
      ? { title: "没有正在运行的任务", body: "运行中或排队中的轮次、协作委派会出现在这里。" }
      : { title: "Nothing is running right now", body: "Running or queued turns and collaboration delegations appear here." };
  }
  return zh
    ? { title: "没有后台任务", body: "运行中的轮次、协作委派和定时任务会汇总到这里。" }
    : { title: "No background tasks", body: "Running turns, collaboration delegations and scheduled jobs collect here." };
}
