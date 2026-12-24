import type { PluginSqliteDb } from "../plugin-storage";
import type { DbResult, DbService, DbSession } from "../../threads/db";

/**
 * Wave 2B (ARCH-003 D8 + D-M1): the seven team capability tables live in
 * plugin-team's own SQLite file (`ctx.storage.openSqlite("team")` →
 * `<coreHome>/plugin-data/plugin-team/team.sqlite`), never in the core
 * `xacpx.sqlite`. The schema below is the old core DDL minus the
 * `REFERENCES threads(id)` clauses: a cross-file foreign key cannot exist,
 * so thread-lifetime cleanup is enforced by the lifecycle hooks instead
 * (see TeamService/TeamRemoteHost.beforeThreadDelete).
 *
 * The dispatch listed seven tables ending in `team_remote_inbox`; the live
 * schema actually has eight `team_*` tables (there is no inbox table:
 * `team_remote_dispatches` is the B-side dispatch ledger and
 * `team_remote_cleanup` the A-side cleanup outbox). All eight migrate.
 */
export const TEAM_TABLES = [
  "team_members",
  "team_role_templates",
  "team_presets",
  "team_dispatches",
  "team_remote_links",
  "team_remote_dispatches",
  "team_remote_outbox",
  "team_remote_cleanup",
] as const;

export const TEAM_META_TABLE = "team_meta";
export const TEAM_MIGRATION_MARKER = "legacy_core_migrated";
export const TEAM_PLUGIN_USER_VERSION = 1;

export const TEAM_PLUGIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  member_instance_id TEXT NOT NULL DEFAULT '',
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('worker', 'partner')),
  label TEXT NOT NULL,
  role_template_id TEXT,
  role_name TEXT,
  role_prompt TEXT,
  role_read_only INTEGER NOT NULL DEFAULT 0,
  request_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(member_instance_id, member_thread_id),
  UNIQUE(lead_thread_id, member_thread_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_lead ON team_members(lead_thread_id, created_at, id);

CREATE TABLE IF NOT EXISTS team_role_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  read_only INTEGER NOT NULL DEFAULT 0,
  default_agent TEXT,
  default_model TEXT,
  default_effort TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  slots_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_dispatches (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  member_instance_id TEXT NOT NULL DEFAULT '',
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('user_mention', 'lead_tool')),
  lead_turn_id TEXT,
  member_turn_id TEXT,
  request_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  delivery_request_id TEXT NOT NULL UNIQUE,
  prompt_preview TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('delivered', 'running', 'needs_approval', 'completed', 'failed', 'stopped')),
  result_summary TEXT,
  error TEXT,
  reply_delivered_at TEXT,
  remote_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(lead_thread_id, request_id, member_thread_id)
);
CREATE INDEX IF NOT EXISTS idx_team_dispatches_lead ON team_dispatches(lead_thread_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_team_dispatches_member_turn ON team_dispatches(member_turn_id);
CREATE INDEX IF NOT EXISTS idx_team_dispatches_member_thread ON team_dispatches(member_thread_id);

CREATE TABLE IF NOT EXISTS team_remote_links (
  id TEXT PRIMARY KEY,
  source_instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('worker', 'partner')),
  label TEXT NOT NULL,
  role_template_id TEXT,
  role_name TEXT,
  role_prompt TEXT,
  role_read_only INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(source_instance_id, lead_thread_id, member_thread_id),
  UNIQUE(member_thread_id)
);
CREATE INDEX IF NOT EXISTS idx_team_remote_links_source ON team_remote_links(source_instance_id, lead_thread_id);

CREATE TABLE IF NOT EXISTS team_remote_dispatches (
  dispatch_id TEXT PRIMARY KEY,
  source_instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  delivery_request_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('user_mention', 'lead_tool')),
  member_turn_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('delivered', 'running', 'needs_approval', 'completed', 'failed', 'stopped')),
  result_summary TEXT,
  error TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(source_instance_id, delivery_request_id),
  UNIQUE(source_instance_id, lead_thread_id, request_id, member_thread_id)
);
CREATE INDEX IF NOT EXISTS idx_team_remote_dispatches_member ON team_remote_dispatches(member_thread_id);

CREATE TABLE IF NOT EXISTS team_remote_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('dispatch.status', 'member.unavailable')),
  dispatch_id TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  acked_at TEXT,
  UNIQUE(dispatch_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_team_remote_outbox_pending ON team_remote_outbox(source_instance_id, acked_at, next_attempt_at);

CREATE TABLE IF NOT EXISTS team_remote_cleanup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('member.detach')),
  stop_active_turn INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  acked_at TEXT,
  UNIQUE(target_instance_id, lead_thread_id, member_thread_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_team_remote_cleanup_pending ON team_remote_cleanup(acked_at, next_attempt_at);

CREATE TABLE IF NOT EXISTS team_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const TEAM_SQL = new RegExp(`\\b(${[...TEAM_TABLES, TEAM_META_TABLE].join("|")})\\b`);

function isTeamSql(sql: string): boolean {
  return TEAM_SQL.test(sql);
}

type SqlParams = ReadonlyArray<string | number | bigint | null>;

/**
 * A DbSession that routes each statement to the connection that owns its
 * table: `team_*` statements go to the plugin SQLite file, everything else
 * (threads/workspaces/members/turns/...) stays on the core connection.
 * TeamService and TeamRemoteHost were written against a single shared
 * connection; this router lets every existing call site keep working
 * unchanged across the split. Statements must stay single-domain: the one
 * historical cross-domain JOIN (team_dispatches × turns) was rewritten as
 * two statements at its call site.
 */
/**
 * Read-only session that never opens a transaction. The kernel invokes
 * the team provider INSIDE its own core transaction (execution-context
 * assembly); routing those reads through RoutedTeamDbService.transaction
 * would nest a second core BEGIN and throw. This session executes
 * statements directly on each connection instead — the OLD single-
 * connection code read the same rows inside that outer transaction.
 */
export class DirectTeamSession implements DbSession {
  constructor(private readonly team: PluginSqliteDb) {}

  exec(sql: string): void {
    this.team.exec(sql);
  }

  run(sql: string, params: SqlParams = []): DbResult {
    this.team.run(sql, params as never);
    const counts = this.team.get<{ changes: number; rowid: number }>(
      "SELECT changes() AS changes, last_insert_rowid() AS rowid",
    );
    return { changes: counts?.changes ?? 0, lastInsertRowid: counts?.rowid ?? 0 };
  }

  get<T>(sql: string, params: SqlParams = []): T | undefined {
    return this.team.get<T>(sql, params as never);
  }

  all<T>(sql: string, params: SqlParams = []): T[] {
    return this.team.all<T>(sql, params as never);
  }
}

class RoutedTeamSession implements DbSession {
  constructor(
    private readonly core: DbSession,
    private readonly team: PluginSqliteDb,
  ) {}

  exec(sql: string): void {
    if (isTeamSql(sql)) this.team.exec(sql);
    else this.core.exec(sql);
  }

  run(sql: string, params: SqlParams = []): DbResult {
    if (!isTeamSql(sql)) return this.core.run(sql, params);
    this.team.run(sql, params as never);
    const counts = this.team.get<{ changes: number; rowid: number }>(
      "SELECT changes() AS changes, last_insert_rowid() AS rowid",
    );
    return { changes: counts?.changes ?? 0, lastInsertRowid: counts?.rowid ?? 0 };
  }

  get<T>(sql: string, params: SqlParams = []): T | undefined {
    if (!isTeamSql(sql)) return this.core.get<T>(sql, params);
    return this.team.get<T>(sql, params as never);
  }

  all<T>(sql: string, params: SqlParams = []): T[] {
    if (!isTeamSql(sql)) return this.core.all<T>(sql, params);
    return this.team.all<T>(sql, params as never);
  }
}

/**
 * DbService facade spanning both connections. The transaction opens the
 * core transaction (immediate/deferred as requested) and the plugin-file
 * transaction (PluginSqliteDb always BEGIN IMMEDIATE) around the same
 * callback, rolling back both on failure — the same atomicity the shared
 * connection provided, minus the impossible cross-file guarantee.
 */
export class RoutedTeamDbService implements DbService {
  constructor(
    private readonly core: DbService,
    private readonly team: PluginSqliteDb,
  ) {}

  open(_path: string): void {
    // The facade owns no file; both underlying connections are already open.
  }

  close(): void {
    // Lifecycle belongs to the plugin fiber / core DbService owner.
  }

  transaction<T>(fn: (db: DbSession) => T, mode: "deferred" | "immediate" = "immediate"): T {
    return this.core.transaction(
      (coreSession) => this.team.transaction(() => fn(new RoutedTeamSession(coreSession, this.team))),
      mode,
    );
  }
}

export function createRoutedTeamDb(core: DbService, team: PluginSqliteDb): DbService {
  return new RoutedTeamDbService(core, team);
}

/** Create/refresh plugin-team's own tables and stamp its user_version. */
export function ensureTeamPluginSchema(teamDb: PluginSqliteDb): void {
  teamDb.exec(TEAM_PLUGIN_SCHEMA);
  const version = teamDb.get<{ user_version: number }>("PRAGMA user_version");
  if ((version?.user_version ?? 0) === 0) {
    teamDb.exec(`PRAGMA user_version = ${TEAM_PLUGIN_USER_VERSION}`);
  }
}

export type TeamMigrationResult = "already-migrated" | "copied" | "nothing-to-copy" | "plugin-nonempty";

/**
 * Lossless one-time搬迁: when the plugin database has no migration marker
 * and the core database still carries the legacy `team_*` tables, copy
 * every row into the plugin file inside one transaction and stamp the
 * marker. The core tables are read-only here and are NEVER dropped or
 * altered, so rolling back to a pre-Wave-2B binary keeps its data intact
 * in the core file. Column sets are intersected (legacy shapes predating
 * Phase-2 columns get the DDL defaults for the missing columns), and
 * legacy-local member rows whose lead/member thread no longer exists are
 * skipped — the same pruning the old core migration performed at open.
 * Idempotent: the marker (or a non-empty plugin file) short-circuits.
 */
export function migrateLegacyTeamTables(core: DbService, teamDb: PluginSqliteDb): TeamMigrationResult {
  ensureTeamPluginSchema(teamDb);
  const marker = teamDb.get<{ value: string }>("SELECT value FROM team_meta WHERE key = ?", [TEAM_MIGRATION_MARKER]);
  if (marker) return "already-migrated";

  const snapshot = core.transaction((session) => {
    const present = new Set(
      session.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name),
    );
    const threadIds = new Set(session.all<{ id: string }>("SELECT id FROM threads").map((row) => row.id));
    const tables = new Map<string, { columns: string[]; rows: Array<Record<string, unknown>> }>();
    for (const table of TEAM_TABLES) {
      if (!present.has(table)) continue;
      const columns = session.all<{ name: string }>(`PRAGMA table_info(${table})`).map((row) => row.name);
      const rows = session.all<Record<string, unknown>>(`SELECT * FROM ${table}`);
      tables.set(table, { columns, rows });
    }
    return { tables, threadIds };
  }, "deferred");

  const stampMarker = (): void => {
    teamDb.run(
      "INSERT INTO team_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [TEAM_MIGRATION_MARKER, new Date().toISOString()],
    );
  };

  return teamDb.transaction(() => {
    for (const table of TEAM_TABLES) {
      const count = teamDb.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)?.count ?? 0;
      if (count > 0) {
        stampMarker();
        return "plugin-nonempty" as TeamMigrationResult;
      }
    }
    if (snapshot.tables.size === 0) {
      stampMarker();
      return "nothing-to-copy" as TeamMigrationResult;
    }
    for (const table of TEAM_TABLES) {
      const source = snapshot.tables.get(table);
      if (!source) continue;
      const targetColumns = teamDb.all<{ name: string }>(`PRAGMA table_info(${table})`).map((row) => row.name);
      const columns = targetColumns.filter((column) => source.columns.includes(column));
      if (columns.length === 0) continue;
      const placeholders = columns.map(() => "?").join(", ");
      const insertSql = `INSERT INTO ${table}(${columns.join(", ")}) VALUES (${placeholders})`;
      for (const row of source.rows) {
        if (table === "team_members") {
          const leadThreadId = row.lead_thread_id as string;
          const memberThreadId = row.member_thread_id as string;
          const memberInstanceId = (row.member_instance_id as string | undefined) ?? "";
          if (!snapshot.threadIds.has(leadThreadId)) continue;
          if ((memberInstanceId === "" || memberInstanceId === "local") && !snapshot.threadIds.has(memberThreadId)) continue;
        }
        // CR-017 P3-1: dispatch ledgers whose Lead thread is gone from the
        // core DB are orphans; never carry them into the plugin file.
        if (
          (table === "team_dispatches" || table === "team_remote_dispatches"
            || table === "team_remote_outbox" || table === "team_remote_cleanup"
            || table === "team_remote_links")
          && typeof row.lead_thread_id === "string"
          && !snapshot.threadIds.has(row.lead_thread_id)
        ) continue;
        teamDb.run(insertSql, columns.map((column) => (row[column] ?? null)) as never);
      }
    }
    stampMarker();
    return "copied" as TeamMigrationResult;
  });
}
