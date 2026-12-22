export const THREAD_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  branch TEXT,
  execution_instance_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  usage TEXT NOT NULL DEFAULT 'chat',
  parent_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  archived INTEGER NOT NULL DEFAULT 0,
  queue_paused INTEGER NOT NULL DEFAULT 0,
  clear_epoch INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  policy_json TEXT NOT NULL DEFAULT '{}',
  execution_instance_id TEXT,
  execution_driver TEXT,
  switch_target_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_parent ON threads(parent_thread_id);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  agent TEXT NOT NULL,
  driver TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  persona TEXT,
  instructions TEXT,
  avatar TEXT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  removal_phase TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES profiles(id),
  role TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  memory_cursor INTEGER NOT NULL DEFAULT 0,
  runtime_binding_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_members_thread ON members(thread_id);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  request_id TEXT NOT NULL,
  directed_member_id TEXT,
  clear_epoch INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  budget_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_thread_status ON turns(thread_id, status);

CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  status TEXT NOT NULL,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  round INTEGER NOT NULL DEFAULT 1,
  queue_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_work_items_turn ON work_items(turn_id, status);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  owner_id TEXT,
  lease_expires_at TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  side_effect_class TEXT NOT NULL DEFAULT 'unknown',
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON attempts(status, lease_expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_one_live ON attempts(work_item_id)
  WHERE status IN ('pending', 'claimed', 'started');

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  seq INTEGER NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
  work_item_id TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(thread_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_events_turn ON events(turn_id, seq);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  member_instance_id TEXT NOT NULL DEFAULT '',
  lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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
  lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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

-- B-side: one local member thread bound to a remote Lead. The member_thread_id
-- FK cascades when the B user deletes the local thread; deletion hooks snapshot
-- the link first so the A side is notified through the durable outbox.
CREATE TABLE IF NOT EXISTS team_remote_links (
  id TEXT PRIMARY KEY,
  source_instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  member_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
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

-- A-side: cleanup intents for remote members captured before a Lead thread is
-- deleted (the members/dispatches cascade with the Lead, the cleanup survives).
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

CREATE TABLE IF NOT EXISTS receipts (
  scope TEXT NOT NULL,
  source TEXT NOT NULL,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_ref TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(scope, source, request_id)
);
`;
