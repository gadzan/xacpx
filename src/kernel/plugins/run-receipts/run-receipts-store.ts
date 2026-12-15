import type { PluginSqliteDb } from "../../plugin-storage.js";
import type { RunReceipt, RunReport, RunReceiptStatus } from "./ids.js";

interface ReceiptRow {
  id: string;
  instance_id: string;
  goal_id: string;
  step_key: string;
  workspace_id: string;
  head: string | null;
  dirty: number;
  status: string;
  exit_code: number | null;
  reason: string | null;
  report_id: string | null;
  started_at: string;
  finished_at: string;
}

interface ReportRow {
  id: string;
  run_id: string;
  instance_id: string;
  goal_id: string;
  name: string;
  content: string;
  truncated: number;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS run_receipts (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  head TEXT,
  dirty INTEGER NOT NULL,
  status TEXT NOT NULL,
  exit_code INTEGER,
  reason TEXT,
  report_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_receipts_goal ON run_receipts(instance_id, goal_id, started_at);
CREATE TABLE IF NOT EXISTS run_reports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, name)
);
CREATE INDEX IF NOT EXISTS idx_run_reports_run ON run_reports(instance_id, run_id);
`;

function toReceipt(row: ReceiptRow): RunReceipt {
  return {
    id: row.id,
    instanceId: row.instance_id,
    goalId: row.goal_id,
    stepKey: row.step_key,
    workspaceId: row.workspace_id,
    ...(row.head ? { head: row.head } : {}),
    dirty: row.dirty === 1,
    status: row.status as RunReceiptStatus,
    ...(row.exit_code !== null ? { exitCode: row.exit_code } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.report_id ? { reportId: row.report_id } : {}),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toReport(row: ReportRow): RunReport {
  return {
    id: row.id,
    runId: row.run_id,
    instanceId: row.instance_id,
    goalId: row.goal_id,
    name: row.name,
    content: row.content,
    truncated: row.truncated === 1,
    createdAt: row.created_at,
  };
}

export class RunReceiptStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
  }

  insert(receipt: RunReceipt, report: RunReport | undefined): void {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO run_receipts(id, instance_id, goal_id, step_key, workspace_id, head, dirty, status, exit_code, reason, report_id, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          receipt.id,
          receipt.instanceId,
          receipt.goalId,
          receipt.stepKey,
          receipt.workspaceId,
          receipt.head ?? null,
          receipt.dirty ? 1 : 0,
          receipt.status,
          receipt.exitCode ?? null,
          receipt.reason ?? null,
          receipt.reportId ?? null,
          receipt.startedAt,
          receipt.finishedAt,
        ],
      );
      if (report) {
        this.db.run(
          `INSERT INTO run_reports(id, run_id, instance_id, goal_id, name, content, truncated, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            report.id,
            report.runId,
            report.instanceId,
            report.goalId,
            report.name,
            report.content,
            report.truncated ? 1 : 0,
            report.createdAt,
          ],
        );
      }
    });
  }

  get(instanceId: string, runId: string): RunReceipt | undefined {
    const row = this.db.get<ReceiptRow>(
      "SELECT * FROM run_receipts WHERE instance_id = ? AND id = ?",
      [instanceId, runId],
    );
    return row ? toReceipt(row) : undefined;
  }

  list(instanceId: string, goalId: string, stepKey: string | undefined, limit: number): RunReceipt[] {
    const rows = stepKey
      ? this.db.all<ReceiptRow>(
        "SELECT * FROM run_receipts WHERE instance_id = ? AND goal_id = ? AND step_key = ? ORDER BY started_at DESC, id DESC LIMIT ?",
        [instanceId, goalId, stepKey, limit],
      )
      : this.db.all<ReceiptRow>(
        "SELECT * FROM run_receipts WHERE instance_id = ? AND goal_id = ? ORDER BY started_at DESC, id DESC LIMIT ?",
        [instanceId, goalId, limit],
      );
    return rows.map(toReceipt);
  }

  reports(instanceId: string, runId: string, name?: string): RunReport[] {
    const rows = name
      ? this.db.all<ReportRow>(
        "SELECT * FROM run_reports WHERE instance_id = ? AND run_id = ? AND name = ? ORDER BY created_at, id",
        [instanceId, runId, name],
      )
      : this.db.all<ReportRow>(
        "SELECT * FROM run_reports WHERE instance_id = ? AND run_id = ? ORDER BY created_at, id",
        [instanceId, runId],
      );
    return rows.map(toReport);
  }
}
