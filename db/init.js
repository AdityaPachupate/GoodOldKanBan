import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import "dotenv/config";
import { getPool } from "./pool.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_COLUMNS = [
  { id: "col_todo", name: "To Do", position: 0, is_wip_tracked: false, is_done_col: false },
  { id: "col_working", name: "Working On", position: 1, is_wip_tracked: true, is_done_col: false },
  { id: "col_testing", name: "Testing", position: 2, is_wip_tracked: false, is_done_col: false },
  { id: "col_done", name: "Done", position: 3, is_wip_tracked: false, is_done_col: true }
];

const DEFAULT_TAGS = [
  { name: "Feature", color: "#ccffcc" },
  { name: "Bug", color: "#ffcccc" },
  { name: "Urgent", color: "#ffddaa" },
  { name: "Nice-to-have", color: "#ddeeff" },
  { name: "Custom", color: "#ffff99" }
];

export async function initDatabase() {
  const pool = getPool();
  const schemaSql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schemaSql);

  // Idempotent migrations for existing databases
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS github_username TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS github_repo TEXT NOT NULL DEFAULT '';
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS github_branch TEXT NOT NULL DEFAULT '';
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS github_stats JSONB;
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS github_synced_at TIMESTAMPTZ;
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS github_config_version BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS leaderboard_public BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE boards ADD COLUMN IF NOT EXISTS leaderboard_public_defaulted BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE boards ALTER COLUMN leaderboard_public SET DEFAULT true;
    UPDATE boards
    SET leaderboard_public = true, leaderboard_public_defaulted = true
    WHERE leaderboard_public_defaulted = false;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority INT;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_completed BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_by INT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS entered_done_at TIMESTAMPTZ;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS entered_done_by INT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS verified_by INT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS quality_override TEXT NOT NULL DEFAULT 'auto';
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS reopen_count INT NOT NULL DEFAULT 0;
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS task_title TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS from_column_name TEXT;
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS to_column_name TEXT;
    ALTER TABLE task_activity ALTER COLUMN task_id DROP NOT NULL;

    -- Backfill assignees
    INSERT INTO task_assignees (task_id, user_id)
    SELECT id, assigned_to FROM tasks
    WHERE assigned_to IS NOT NULL
    ON CONFLICT DO NOTHING;

    -- Deduplicate any case-insensitive duplicate github_username before creating unique index
    UPDATE users u
    SET github_username = ''
    WHERE u.github_username <> ''
      AND EXISTS (
        SELECT 1 FROM users u2
        WHERE LOWER(u2.github_username) = LOWER(u.github_username)
          AND u2.id < u.id
      );

    CREATE UNIQUE INDEX IF NOT EXISTS ux_users_github_username_lower
      ON users (LOWER(github_username))
      WHERE github_username <> '';

    CREATE INDEX IF NOT EXISTS idx_columns_board_pos
      ON columns (board_id, position ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_tasks_board_active_order
      ON tasks (board_id, priority ASC NULLS LAST, position ASC, created_at ASC)
      WHERE is_archived = false;
    CREATE INDEX IF NOT EXISTS idx_tasks_board_archived_at
      ON tasks (board_id, archived_at DESC NULLS LAST)
      WHERE is_archived = true;
    CREATE INDEX IF NOT EXISTS idx_tasks_board_completed
      ON tasks (board_id, column_id)
      WHERE is_completed = true;
    CREATE INDEX IF NOT EXISTS idx_subtasks_task_order
      ON subtasks (task_id, position ASC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_subtasks_done_assignee
      ON subtasks (assigned_to, task_id)
      WHERE is_done = true AND assigned_to IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_task_assignees_user_id
      ON task_assignees (user_id, task_id);
    CREATE INDEX IF NOT EXISTS idx_task_tags_tag_id
      ON task_tags (tag_id);
    CREATE INDEX IF NOT EXISTS idx_task_activity_created_id
      ON task_activity (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_task_activity_user_created
      ON task_activity (user_id, created_at DESC, id DESC)
      WHERE user_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_task_activity_action_created
      ON task_activity (action, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_board_notes_board_created
      ON board_notes (board_id, created_at DESC);
  `);

  // Ensure any existing Done column (is_done_col = true) stays strictly last (even on ties)
  // and backfill entered_done_at/entered_done_by for pre-migration Done/completed tasks.
  await pool.query(`
    WITH board_max AS (
      SELECT board_id, MAX(position) AS max_pos
      FROM columns
      GROUP BY board_id
    )
    UPDATE columns c
    SET position = bm.max_pos + 1
    FROM board_max bm
    WHERE c.board_id = bm.board_id
      AND c.is_done_col = true
      AND EXISTS (
        SELECT 1 FROM columns c2
        WHERE c2.board_id = c.board_id
          AND c2.id <> c.id
          AND c2.position >= c.position
      );

    UPDATE tasks t
    SET entered_done_at = COALESCE(t.completed_at, t.archived_at, t.updated_at),
        entered_done_by = COALESCE(t.completed_by, t.updated_by, t.created_by)
    WHERE t.entered_done_at IS NULL
      AND (
        t.is_completed = true
        OR EXISTS (
          SELECT 1 FROM columns c
          WHERE c.id = t.column_id AND c.is_done_col = true
        )
      );

    -- Ensure any previously completed tickets are archived cleanly
    UPDATE tasks
    SET is_archived = true,
        archived_at = COALESCE(archived_at, completed_at, entered_done_at, updated_at, NOW())
    WHERE is_completed = true AND is_archived = false;
  `);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: boardRows } = await client.query("SELECT id FROM boards LIMIT 1");
    if (boardRows.length === 0) {
      const { rows: insertedBoards } = await client.query(
        "INSERT INTO boards (title, wip_limit) VALUES ($1, $2) RETURNING id",
        ["GoodOld Kanban", 3]
      );
      const boardId = insertedBoards[0].id;

      for (const col of DEFAULT_COLUMNS) {
        await client.query(
          `INSERT INTO columns (id, board_id, name, position, is_wip_tracked, is_done_col)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO NOTHING`,
          [col.id, boardId, col.name, col.position, col.is_wip_tracked, col.is_done_col]
        );
      }

      for (const tag of DEFAULT_TAGS) {
        await client.query(
          `INSERT INTO tags (board_id, name, color)
           VALUES ($1, $2, $3)
           ON CONFLICT (board_id, name) DO NOTHING`,
          [boardId, tag.name, tag.color]
        );
      }
    }

    const { rows: userRows } = await client.query("SELECT id FROM users LIMIT 1");
    if (userRows.length === 0) {
      const username = (process.env.ADMIN_USERNAME || "admin").trim().toLowerCase();
      const displayName = (process.env.ADMIN_DISPLAY_NAME || "Admin").trim();
      const password = process.env.ADMIN_PASSWORD || "changeme123";
      const passwordHash = await bcrypt.hash(password, 10);

      await client.query(
        `INSERT INTO users (username, display_name, password_hash, role, badge_color)
         VALUES ($1, $2, $3, 'admin', '#ffddaa')`,
        [username, displayName, passwordHash]
      );
      console.log(`Seeded initial admin user: ${username}`);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  initDatabase()
    .then(() => {
      console.log("Database initialized successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Failed to initialize database:", err);
      process.exit(1);
    });
}
