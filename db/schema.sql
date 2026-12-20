CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  badge_color TEXT NOT NULL DEFAULT '#cce0ff',
  github_username TEXT NOT NULL DEFAULT '',
  token_version INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_users_github_username_lower
  ON users (LOWER(github_username))
  WHERE github_username <> '';

CREATE TABLE IF NOT EXISTS boards (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'GoodOld Kanban',
  wip_limit INT NOT NULL DEFAULT 3,
  github_repo TEXT NOT NULL DEFAULT '',
  github_branch TEXT NOT NULL DEFAULT '',
  github_stats JSONB,
  github_synced_at TIMESTAMPTZ,
  github_config_version BIGINT NOT NULL DEFAULT 0,
  leaderboard_public BOOLEAN NOT NULL DEFAULT true,
  leaderboard_public_defaulted BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS columns (
  id TEXT PRIMARY KEY,
  board_id INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  is_wip_tracked BOOLEAN NOT NULL DEFAULT false,
  is_done_col BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_columns_board_pos
  ON columns (board_id, position ASC, id ASC);

CREATE TABLE IF NOT EXISTS tags (
  id SERIAL PRIMARY KEY,
  board_id INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#ffff99',
  UNIQUE(board_id, name)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  board_id INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  column_id TEXT REFERENCES columns(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  priority INT CHECK (priority IS NULL OR priority >= 1),
  is_completed BOOLEAN NOT NULL DEFAULT false,
  completed_at TIMESTAMPTZ,
  completed_by INT REFERENCES users(id) ON DELETE SET NULL,
  entered_done_at TIMESTAMPTZ,
  entered_done_by INT REFERENCES users(id) ON DELETE SET NULL,
  is_verified BOOLEAN NOT NULL DEFAULT false,
  verified_by INT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  quality_override TEXT NOT NULL DEFAULT 'auto' CHECK (quality_override IN ('auto', 'verified', 'low')),
  reopen_count INT NOT NULL DEFAULT 0,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  assigned_to INT REFERENCES users(id) ON DELETE SET NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tasks_board_active_order
  ON tasks (board_id, priority ASC NULLS LAST, position ASC, created_at ASC)
  WHERE is_archived = false;

CREATE INDEX IF NOT EXISTS idx_tasks_board_archived_at
  ON tasks (board_id, archived_at DESC NULLS LAST)
  WHERE is_archived = true;

CREATE INDEX IF NOT EXISTS idx_tasks_board_completed
  ON tasks (board_id, column_id)
  WHERE is_completed = true;

CREATE TABLE IF NOT EXISTS task_assignees (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (task_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_task_assignees_user_id
  ON task_assignees (user_id, task_id);

CREATE TABLE IF NOT EXISTS task_tags (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id INT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_task_tags_tag_id
  ON task_tags (tag_id);

CREATE TABLE IF NOT EXISTS subtasks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  is_done BOOLEAN NOT NULL DEFAULT false,
  position INT NOT NULL DEFAULT 0,
  assigned_to INT REFERENCES users(id) ON DELETE SET NULL,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  updated_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_subtasks_task_order
  ON subtasks (task_id, position ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_subtasks_done_assignee
  ON subtasks (assigned_to, task_id)
  WHERE is_done = true AND assigned_to IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_activity (
  id SERIAL PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  task_title TEXT NOT NULL DEFAULT '',
  from_column_name TEXT,
  to_column_name TEXT,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_task_activity_created_at ON task_activity (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_activity_created_id ON task_activity (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_task_activity_user_created ON task_activity (user_id, created_at DESC, id DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_task_activity_action_created ON task_activity (action, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS board_notes (
  id TEXT PRIMARY KEY,
  board_id INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  tag TEXT NOT NULL DEFAULT 'information' CHECK (tag IN ('warning', 'alert', 'information')),
  content TEXT NOT NULL,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_board_notes_created_at ON board_notes (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_board_notes_board_created ON board_notes (board_id, created_at DESC);

CREATE TABLE IF NOT EXISTS board_note_reads (
  note_id TEXT NOT NULL REFERENCES board_notes(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (note_id, user_id)
);

CREATE TABLE IF NOT EXISTS github_repo_requests (
  id SERIAL PRIMARY KEY,
  board_id INT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  repo_url TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by INT REFERENCES users(id) ON DELETE SET NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by INT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_github_repo_requests_board_status
  ON github_repo_requests (board_id, status, requested_at DESC);
