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
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority INT;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_completed BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_by INT REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS task_title TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS from_column_name TEXT;
    ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS to_column_name TEXT;
    ALTER TABLE task_activity ALTER COLUMN task_id DROP NOT NULL;
    INSERT INTO task_assignees (task_id, user_id)
    SELECT id, assigned_to FROM tasks
    WHERE assigned_to IS NOT NULL
    ON CONFLICT DO NOTHING;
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
