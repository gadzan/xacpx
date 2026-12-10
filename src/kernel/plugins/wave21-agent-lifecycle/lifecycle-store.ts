import type { PluginSqliteDb } from "../../plugin-storage.js";
import type {
  AgentLifecycleAction,
  AgentLifecycleJob,
  AgentLifecycleJobStatus,
  AgentLifecycleRecord,
} from "./ids.js";

interface ScanRow {
  driver: string;
  record_json: string;
  scanned_at: string;
}

interface ReleaseRow {
  driver: string;
  package_name: string;
  latest_version: string | null;
  checked_at: string;
  error: string | null;
}

interface JobRow {
  id: string;
  driver: string;
  action: string;
  status: string;
  command_json: string;
  from_version: string | null;
  to_version: string | null;
  output_tail: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_scan_cache (
  driver TEXT PRIMARY KEY,
  record_json TEXT NOT NULL,
  scanned_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_release_cache (
  driver TEXT PRIMARY KEY,
  package_name TEXT NOT NULL,
  latest_version TEXT,
  checked_at TEXT NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS agent_lifecycle_jobs (
  id TEXT PRIMARY KEY,
  driver TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  command_json TEXT NOT NULL,
  from_version TEXT,
  to_version TEXT,
  output_tail TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_lifecycle_jobs_driver ON agent_lifecycle_jobs(driver, started_at);
`;

function toJob(row: JobRow): AgentLifecycleJob {
  let command: string[] = [];
  try {
    const parsed = JSON.parse(row.command_json) as unknown;
    if (Array.isArray(parsed)) command = parsed.filter((part): part is string => typeof part === "string");
  } catch {
    command = [];
  }
  return {
    id: row.id,
    driver: row.driver,
    action: row.action as AgentLifecycleAction,
    status: row.status as AgentLifecycleJobStatus,
    command,
    ...(row.from_version ? { fromVersion: row.from_version } : {}),
    ...(row.to_version ? { toVersion: row.to_version } : {}),
    outputTail: row.output_tail,
    ...(row.error ? { error: row.error } : {}),
    startedAt: row.started_at,
    ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
  };
}

export interface ReleaseCacheEntry {
  driver: string;
  packageName: string;
  latestVersion?: string;
  checkedAt: string;
  error?: string;
}

/** Private SQLite store for agent lifecycle scans, releases, and jobs. */
export class AgentLifecycleStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
  }

  upsertScan(record: AgentLifecycleRecord): void {
    this.db.run(
      "INSERT INTO agent_scan_cache (driver, record_json, scanned_at) VALUES (?, ?, ?) ON CONFLICT(driver) DO UPDATE SET record_json = excluded.record_json, scanned_at = excluded.scanned_at",
      [record.driver, JSON.stringify(record), record.lastScannedAt],
    );
  }

  getScan(driver: string): AgentLifecycleRecord | undefined {
    const row = this.db.get<ScanRow>("SELECT * FROM agent_scan_cache WHERE driver = ?", [driver]);
    if (!row) return undefined;
    try {
      return JSON.parse(row.record_json) as AgentLifecycleRecord;
    } catch {
      return undefined;
    }
  }

  listScans(): AgentLifecycleRecord[] {
    return this.db.all<ScanRow>("SELECT * FROM agent_scan_cache ORDER BY driver ASC")
      .flatMap((row) => {
        try {
          return [JSON.parse(row.record_json) as AgentLifecycleRecord];
        } catch {
          return [];
        }
      });
  }

  getRelease(driver: string): ReleaseCacheEntry | undefined {
    const row = this.db.get<ReleaseRow>("SELECT * FROM agent_release_cache WHERE driver = ?", [driver]);
    if (!row) return undefined;
    return {
      driver: row.driver,
      packageName: row.package_name,
      ...(row.latest_version ? { latestVersion: row.latest_version } : {}),
      checkedAt: row.checked_at,
      ...(row.error ? { error: row.error } : {}),
    };
  }

  upsertRelease(entry: ReleaseCacheEntry): void {
    this.db.run(
      "INSERT INTO agent_release_cache (driver, package_name, latest_version, checked_at, error) VALUES (?, ?, ?, ?, ?) ON CONFLICT(driver) DO UPDATE SET package_name = excluded.package_name, latest_version = excluded.latest_version, checked_at = excluded.checked_at, error = excluded.error",
      [entry.driver, entry.packageName, entry.latestVersion ?? null, entry.checkedAt, entry.error ?? null],
    );
  }

  insertJob(job: AgentLifecycleJob): void {
    this.db.run(
      `INSERT INTO agent_lifecycle_jobs (
         id, driver, action, status, command_json, from_version, to_version,
         output_tail, error, started_at, finished_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        job.id,
        job.driver,
        job.action,
        job.status,
        JSON.stringify(job.command),
        job.fromVersion ?? null,
        job.toVersion ?? null,
        job.outputTail,
        job.error ?? null,
        job.startedAt,
        job.finishedAt ?? null,
      ],
    );
  }

  updateJob(job: AgentLifecycleJob): void {
    this.db.run(
      "UPDATE agent_lifecycle_jobs SET status = ?, from_version = ?, to_version = ?, output_tail = ?, error = ?, finished_at = ? WHERE id = ?",
      [
        job.status,
        job.fromVersion ?? null,
        job.toVersion ?? null,
        job.outputTail,
        job.error ?? null,
        job.finishedAt ?? null,
        job.id,
      ],
    );
  }

  getJob(id: string): AgentLifecycleJob | undefined {
    const row = this.db.get<JobRow>("SELECT * FROM agent_lifecycle_jobs WHERE id = ?", [id]);
    return row ? toJob(row) : undefined;
  }

  listJobs(driver?: string, limit = 50): AgentLifecycleJob[] {
    const capped = Math.min(200, Math.max(1, limit));
    const rows = driver
      ? this.db.all<JobRow>(
          "SELECT * FROM agent_lifecycle_jobs WHERE driver = ? ORDER BY started_at DESC, id DESC LIMIT ?",
          [driver, capped],
        )
      : this.db.all<JobRow>(
          "SELECT * FROM agent_lifecycle_jobs ORDER BY started_at DESC, id DESC LIMIT ?",
          [capped],
        );
    return rows.map(toJob);
  }

  listActiveJobs(): AgentLifecycleJob[] {
    return this.db.all<JobRow>(
      "SELECT * FROM agent_lifecycle_jobs WHERE status IN ('running', 'verifying') ORDER BY started_at ASC",
    ).map(toJob);
  }
}
