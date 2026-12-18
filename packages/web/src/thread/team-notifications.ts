/**
 * Team batch notification attribution carried by host-approved directed turns.
 * Only the settlement event's `metadata.team` is read; text and task state are
 * never inferred from titles or message contents.
 */
export interface TeamTaskMarker {
  kind: "task";
  goalId: string;
  batchSeq: number;
  leadThreadId: string;
}

export interface TeamReportMarker {
  kind: "report";
  goalId: string;
  batchSeq: number;
  leadThreadId: string;
  title: string;
  outcome: "completed" | "failed";
  taskCount: number;
  succeeded: number;
  failed: number;
  blocked: number;
}

export type TeamTurnMarker = TeamTaskMarker | TeamReportMarker;

/**
 * `present: false` means this is an ordinary turn. Once the `team` key is
 * present, invalid or incomplete metadata is still team-owned and returns a
 * null marker so it can never fall back to an ordinary completion toast.
 */
export type TeamMarkerRead =
  | { present: false }
  | { present: true; marker: TeamTurnMarker | null };

const reportOutcomes = new Set(["completed", "failed"]);

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function integerAtLeast(value: unknown, minimum: number): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum ? value : undefined;
}

export function readTeamTurnMarker(payload: unknown): TeamMarkerRead {
  const metadata = record(record(payload).metadata);
  if (!Object.prototype.hasOwnProperty.call(metadata, "team")) return { present: false };
  const team = record(metadata.team);
  const goalId = nonEmpty(team.goalId);
  const leadThreadId = nonEmpty(team.leadThreadId);
  const batchSeq = integerAtLeast(team.batchSeq, 1);
  if (!goalId || !leadThreadId || batchSeq === undefined) return { present: true, marker: null };
  if (team.kind === "task") {
    return { present: true, marker: { kind: "task", goalId, batchSeq, leadThreadId } };
  }
  if (team.kind !== "report") return { present: true, marker: null };
  const title = nonEmpty(team.title);
  const outcome = typeof team.outcome === "string" && reportOutcomes.has(team.outcome)
    ? team.outcome as TeamReportMarker["outcome"]
    : undefined;
  const taskCount = integerAtLeast(team.taskCount, 1);
  const succeeded = integerAtLeast(team.succeeded, 0);
  const failed = integerAtLeast(team.failed, 0);
  const blocked = integerAtLeast(team.blocked, 0);
  if (!title || !outcome || taskCount === undefined || succeeded === undefined
    || failed === undefined || blocked === undefined || succeeded + failed + blocked !== taskCount) {
    return { present: true, marker: null };
  }
  return {
    present: true,
    marker: { kind: "report", goalId, batchSeq, leadThreadId, title, outcome, taskCount, succeeded, failed, blocked },
  };
}

export function teamBatchToastMessage(marker: TeamReportMarker, zh: boolean): string {
  const title = marker.title.trim() || marker.goalId;
  if (marker.outcome === "completed") {
    return zh
      ? `${title} · ${marker.taskCount} 个任务完成`
      : `${title} · ${marker.taskCount} ${marker.taskCount === 1 ? "task" : "tasks"} completed`;
  }
  const parts = zh
    ? [
      marker.succeeded ? `${marker.succeeded} 完成` : "",
      marker.failed ? `${marker.failed} 失败` : "",
      marker.blocked ? `${marker.blocked} 受阻` : "",
    ]
    : [
      marker.succeeded ? `${marker.succeeded} completed` : "",
      marker.failed ? `${marker.failed} failed` : "",
      marker.blocked ? `${marker.blocked} blocked` : "",
    ];
  return zh
    ? `${title} · ${marker.taskCount} 个任务：${parts.filter(Boolean).join("，")}`
    : `${title} · ${marker.taskCount} ${marker.taskCount === 1 ? "task" : "tasks"}: ${parts.filter(Boolean).join(", ")}`;
}

/** One visible summary per goal; a later batch replaces the earlier one. */
export function teamBatchToastKey(instanceId: string, marker: TeamReportMarker): string {
  return `team-batch:${instanceId}:${marker.goalId}`;
}

/** Delivery dedupe is per batch so a repeated frame can never notify twice. */
export function teamBatchSeenKey(instanceId: string, marker: TeamReportMarker): string {
  return `${teamBatchToastKey(instanceId, marker)}:${marker.batchSeq}`;
}
