import crypto from "node:crypto";
import { Router } from "express";
import { getPool, query } from "../db/pool.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";

const router = Router();
router.use(requireAuth);

function genId(prefix = "id") {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

async function getBoard() {
  const { rows } = await query("SELECT id, title, wip_limit FROM boards ORDER BY id ASC LIMIT 1");
  if (rows.length === 0) {
    throw new Error("Board not initialized.");
  }
  return rows[0];
}

async function syncTaskAssignees(client, taskId, userIds) {
  await client.query("DELETE FROM task_assignees WHERE task_id = $1", [taskId]);
  if (!Array.isArray(userIds) || userIds.length === 0) return;
  for (const uid of userIds) {
    await client.query(
      "INSERT INTO task_assignees (task_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [taskId, uid]
    );
  }
}

function parseAssigneeIds(body) {
  if (Array.isArray(body?.assignee_ids)) {
    const unique = [];
    const seen = new Set();
    for (const raw of body.assignee_ids) {
      const num = Number(raw);
      if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
        seen.add(num);
        unique.push(num);
      }
    }
    return unique;
  }
  if (body?.assigned_to !== undefined) {
    const num = body.assigned_to ? Number(body.assigned_to) : null;
    return Number.isInteger(num) && num > 0 ? [num] : [];
  }
  return undefined;
}

async function syncTaskTags(client, boardId, taskId, tagNames) {
  await client.query("DELETE FROM task_tags WHERE task_id = $1", [taskId]);
  if (!Array.isArray(tagNames) || tagNames.length === 0) return;

  const { rows: tagRows } = await client.query(
    "SELECT id, name FROM tags WHERE board_id = $1 AND name = ANY($2::text[])",
    [boardId, tagNames]
  );

  for (const tag of tagRows) {
    await client.query(
      "INSERT INTO task_tags (task_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [taskId, tag.id]
    );
  }
}

function mapUserSummary(prefix, row) {
  if (!row[`${prefix}_id`]) return null;
  return {
    id: row[`${prefix}_id`],
    username: row[`${prefix}_username`],
    display_name: row[`${prefix}_display_name`],
    badge_color: row[`${prefix}_badge_color`]
  };
}

function parsePriority(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1) {
    return { error: "Priority must be a positive whole number (1, 2, 3, ...)." };
  }
  return num;
}

function formatTaskRow(row, subtasks = [], assignees = []) {
  const primaryAssignee = assignees[0] || mapUserSummary("ab", row);
  const normalizedAssignees = assignees.length > 0 ? assignees : (primaryAssignee ? [primaryAssignee] : []);
  return {
    id: row.id,
    column_id: row.column_id,
    title: row.title,
    position: row.position,
    priority: row.priority ?? null,
    is_completed: Boolean(row.is_completed),
    completed_at: row.completed_at || null,
    completed_by: mapUserSummary("compb", row),
    is_archived: row.is_archived,
    archived_at: row.archived_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    tags: Array.isArray(row.tags) ? row.tags.filter(Boolean) : [],
    subtasks,
    assignees: normalizedAssignees,
    created_by: mapUserSummary("cb", row),
    assigned_to: primaryAssignee,
    updated_by: mapUserSummary("ub", row)
  };
}

async function logActivity(runner, { taskId = null, taskTitle = "", fromColName = null, toColName = null, userId = null, action, details = null }) {
  await runner.query(
    `INSERT INTO task_activity (task_id, task_title, from_column_name, to_column_name, user_id, action, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [taskId, taskTitle, fromColName, toColName, userId, action, details]
  );
}

async function fetchSubtasksMap(taskIds) {
  const map = new Map();
  if (!taskIds || taskIds.length === 0) return map;
  const { rows } = await query(
    `SELECT
       s.id, s.task_id, s.title, s.is_done, s.position, s.created_at, s.updated_at,
       u.id AS assigned_id, u.username AS assigned_username,
       u.display_name AS assigned_display_name, u.badge_color AS assigned_badge_color
     FROM subtasks s
     LEFT JOIN users u ON u.id = s.assigned_to
     WHERE s.task_id = ANY($1::text[])
     ORDER BY s.position ASC, s.created_at ASC`,
    [taskIds]
  );
  for (const r of rows) {
    if (!map.has(r.task_id)) map.set(r.task_id, []);
    map.get(r.task_id).push({
      id: r.id,
      task_id: r.task_id,
      title: r.title,
      is_done: r.is_done,
      position: r.position,
      assigned_to: r.assigned_id
        ? {
            id: r.assigned_id,
            username: r.assigned_username,
            display_name: r.assigned_display_name,
            badge_color: r.assigned_badge_color
          }
        : null
    });
  }
  return map;
}

async function fetchAssigneesMap(taskIds) {
  const map = new Map();
  if (!taskIds || taskIds.length === 0) return map;
  const { rows } = await query(
    `SELECT
       ta.task_id,
       u.id, u.username, u.display_name, u.badge_color
     FROM task_assignees ta
     JOIN users u ON u.id = ta.user_id
     WHERE ta.task_id = ANY($1::text[])
     ORDER BY ta.assigned_at ASC, u.display_name ASC`,
    [taskIds]
  );
  for (const r of rows) {
    if (!map.has(r.task_id)) map.set(r.task_id, []);
    map.get(r.task_id).push({
      id: r.id,
      username: r.username,
      display_name: r.display_name,
      badge_color: r.badge_color
    });
  }
  return map;
}

async function formatTasksWithSubtasks(rows) {
  const taskIds = rows.map((r) => r.id);
  const [subMap, assigneeMap] = await Promise.all([
    fetchSubtasksMap(taskIds),
    fetchAssigneesMap(taskIds)
  ]);
  return rows.map((r) => formatTaskRow(r, subMap.get(r.id) || [], assigneeMap.get(r.id) || []));
}

async function fetchNoteReadsMap(noteIds, runner = { query }) {
  const map = new Map();
  if (!noteIds || noteIds.length === 0) return map;
  const { rows } = await runner.query(
    `SELECT
       r.note_id,
       u.id, u.username, u.display_name, u.badge_color
     FROM board_note_reads r
     JOIN users u ON u.id = r.user_id
     WHERE r.note_id = ANY($1::text[]) AND u.is_active = true
     ORDER BY r.read_at ASC`,
    [noteIds]
  );
  for (const r of rows) {
    if (!map.has(r.note_id)) map.set(r.note_id, []);
    map.get(r.note_id).push({
      id: r.id,
      username: r.username,
      display_name: r.display_name,
      badge_color: r.badge_color
    });
  }
  return map;
}

const TASK_SELECT_SQL = `
  SELECT
    t.id, t.column_id, t.title, t.position, t.priority, t.is_completed, t.completed_at, t.is_archived, t.archived_at,
    t.created_at, t.updated_at,
    cb.id AS cb_id, cb.username AS cb_username, cb.display_name AS cb_display_name, cb.badge_color AS cb_badge_color,
    ab.id AS ab_id, ab.username AS ab_username, ab.display_name AS ab_display_name, ab.badge_color AS ab_badge_color,
    ub.id AS ub_id, ub.username AS ub_username, ub.display_name AS ub_display_name, ub.badge_color AS ub_badge_color,
    compb.id AS compb_id, compb.username AS compb_username, compb.display_name AS compb_display_name, compb.badge_color AS compb_badge_color,
    COALESCE(
      ARRAY_AGG(tg.name ORDER BY tg.id) FILTER (WHERE tg.name IS NOT NULL),
      '{}'::text[]
    ) AS tags
  FROM tasks t
  LEFT JOIN users cb ON cb.id = t.created_by
  LEFT JOIN users ab ON ab.id = t.assigned_to
  LEFT JOIN users ub ON ub.id = t.updated_by
  LEFT JOIN users compb ON compb.id = t.completed_by
  LEFT JOIN task_tags tt ON tt.task_id = t.id
  LEFT JOIN tags tg ON tg.id = tt.tag_id
`;

// ============================================================
//  BOARD BOOTSTRAP
// ============================================================
router.get("/board", async (_req, res) => {
  try {
    const board = await getBoard();

    const [colRes, taskRes, tagRes, userRes, noteRes] = await Promise.all([
      query(
        `SELECT id, name, position, is_wip_tracked, is_done_col
         FROM columns
         WHERE board_id = $1
         ORDER BY position ASC, id ASC`,
        [board.id]
      ),
      query(
        `${TASK_SELECT_SQL}
         WHERE t.board_id = $1 AND t.is_archived = false
         GROUP BY t.id, cb.id, ab.id, ub.id, compb.id
         ORDER BY t.priority ASC NULLS LAST, t.position ASC, t.created_at ASC`,
        [board.id]
      ),
      query(
        `SELECT id, name, color
         FROM tags
         WHERE board_id = $1
         ORDER BY id ASC`,
        [board.id]
      ),
      query(
        `SELECT id, username, display_name, badge_color, role
         FROM users
         WHERE is_active = true
         ORDER BY display_name ASC`
      ),
      query(
        `SELECT
           n.id, n.tag, n.content, n.created_at,
           u.id AS cb_id, u.username AS cb_username,
           u.display_name AS cb_display_name, u.badge_color AS cb_badge_color
         FROM board_notes n
         LEFT JOIN users u ON u.id = n.created_by
         WHERE n.board_id = $1
         ORDER BY n.created_at DESC`,
        [board.id]
      )
    ]);

    const tasks = await formatTasksWithSubtasks(taskRes.rows);
    const noteReadsMap = await fetchNoteReadsMap(noteRes.rows.map((r) => r.id));
    const notes = noteRes.rows.map((r) => ({
      id: r.id,
      tag: r.tag,
      content: r.content,
      created_at: r.created_at,
      created_by: mapUserSummary("cb", r),
      read_by: noteReadsMap.get(r.id) || []
    }));

    res.json({
      settings: {
        boardTitle: board.title,
        wipLimit: board.wip_limit
      },
      columns: colRes.rows,
      tasks,
      tags: tagRes.rows,
      users: userRes.rows,
      notes
    });
  } catch (err) {
    console.error("Get board error:", err);
    res.status(500).json({ error: "Failed to load board." });
  }
});

// ============================================================
//  COLUMNS
// ============================================================
router.post("/columns", async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    if (!name) {
      return res.status(400).json({ error: "Column name is required." });
    }

    const board = await getBoard();
    const { rows: maxRows } = await query(
      "SELECT COALESCE(MAX(position), -1) AS max_pos FROM columns WHERE board_id = $1",
      [board.id]
    );
    const nextPos = Number(maxRows[0].max_pos) + 1;
    const id = genId("col");

    const { rows } = await query(
      `INSERT INTO columns (id, board_id, name, position)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, position, is_wip_tracked, is_done_col`,
      [id, board.id, name.slice(0, 40), nextPos]
    );

    res.status(201).json({ column: rows[0] });
  } catch (err) {
    console.error("Add column error:", err);
    res.status(500).json({ error: "Failed to add column." });
  }
});

router.patch("/columns/:id", async (req, res) => {
  try {
    const colId = req.params.id;
    const name = String(req.body?.name || "").trim();
    if (!name) {
      return res.status(400).json({ error: "Column name cannot be empty." });
    }

    const { rows } = await query(
      `UPDATE columns SET name = $1 WHERE id = $2
       RETURNING id, name, position, is_wip_tracked, is_done_col`,
      [name.slice(0, 40), colId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Column not found." });
    }
    res.json({ column: rows[0] });
  } catch (err) {
    console.error("Rename column error:", err);
    res.status(500).json({ error: "Failed to rename column." });
  }
});

router.delete("/columns/:id", async (req, res) => {
  try {
    const colId = req.params.id;
    const { rows: colRows } = await query(
      "SELECT id, is_wip_tracked, is_done_col FROM columns WHERE id = $1",
      [colId]
    );
    if (colRows.length === 0) {
      return res.status(404).json({ error: "Column not found." });
    }
    if (colRows[0].is_wip_tracked || colRows[0].is_done_col) {
      return res.status(400).json({
        error: "Cannot remove a system-tracked column (WIP or Done)."
      });
    }

    const { rows: activeTasks } = await query(
      "SELECT id FROM tasks WHERE column_id = $1 AND is_archived = false LIMIT 1",
      [colId]
    );
    if (activeTasks.length > 0) {
      return res.status(400).json({ error: "Cannot remove a column that still has tasks." });
    }

    await query("DELETE FROM columns WHERE id = $1", [colId]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete column error:", err);
    res.status(500).json({ error: "Failed to remove column." });
  }
});

// ============================================================
//  TASKS & ATTRIBUTION
// ============================================================
router.post("/tasks", async (req, res) => {
  const client = await getPool().connect();
  try {
    const title = String(req.body?.title || "").trim();
    const columnId = String(req.body?.column_id || "").trim();
    const tags = Array.isArray(req.body?.tags) ? req.body.tags : [];
    const assigneeIds = parseAssigneeIds(req.body) || [];
    const assignedTo = assigneeIds[0] || null;
    const parsedPriority = parsePriority(req.body?.priority);
    if (parsedPriority && typeof parsedPriority === "object" && parsedPriority.error) {
      return res.status(400).json({ error: parsedPriority.error });
    }

    if (!title) {
      return res.status(400).json({ error: "Task title is required." });
    }
    if (!columnId) {
      return res.status(400).json({ error: "Column ID is required." });
    }

    const { rows: colRows } = await client.query("SELECT name FROM columns WHERE id = $1", [columnId]);
    if (colRows.length === 0) {
      return res.status(404).json({ error: "Column not found." });
    }
    const colName = colRows[0].name;

    if (assigneeIds.length > 0) {
      const { rows: assigneeRows } = await client.query(
        "SELECT id FROM users WHERE id = ANY($1::int[]) AND is_active = true",
        [assigneeIds]
      );
      if (assigneeRows.length !== assigneeIds.length) {
        return res.status(400).json({ error: "One or more selected assignees are not active team members." });
      }
    }

    const board = await getBoard();
    const { rows: maxRows } = await client.query(
      "SELECT COALESCE(MAX(position), -1) AS max_pos FROM tasks WHERE column_id = $1 AND is_archived = false",
      [columnId]
    );
    const nextPos = Number(maxRows[0].max_pos) + 1;
    const taskId = genId("task");

    await client.query("BEGIN");
    await client.query(
      `INSERT INTO tasks (id, board_id, column_id, title, position, priority, created_by, assigned_to, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [taskId, board.id, columnId, title.slice(0, 120), nextPos, parsedPriority, req.user.id, assignedTo, req.user.id]
    );
    await syncTaskAssignees(client, taskId, assigneeIds);
    await syncTaskTags(client, board.id, taskId, tags);
    await logActivity(client, {
      taskId,
      taskTitle: title.slice(0, 120),
      toColName: colName,
      userId: req.user.id,
      action: "created"
    });
    await client.query("COMMIT");

    const { rows } = await query(
      `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
      [taskId]
    );
    const [formatted] = await formatTasksWithSubtasks(rows);
    res.status(201).json({ task: formatted });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Create task error:", err);
    res.status(500).json({ error: "Failed to create task." });
  } finally {
    client.release();
  }
});

router.patch("/tasks/:id", async (req, res) => {
  const client = await getPool().connect();
  try {
    const taskId = req.params.id;
    const board = await getBoard();

    const { rows: existingRows } = await client.query(
      "SELECT id, column_id, title, assigned_to, priority, is_completed, completed_at, completed_by FROM tasks WHERE id = $1 AND is_archived = false",
      [taskId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: "Task not found." });
    }

    const existing = existingRows[0];
    const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : existing.title;
    if (!nextTitle) {
      return res.status(400).json({ error: "Task title cannot be empty." });
    }

    let nextPriority = existing.priority ?? null;
    if (req.body?.priority !== undefined) {
      const parsedPriority = parsePriority(req.body.priority);
      if (parsedPriority && typeof parsedPriority === "object" && parsedPriority.error) {
        return res.status(400).json({ error: parsedPriority.error });
      }
      nextPriority = parsedPriority;
    }

    const nextColumnId = req.body?.column_id !== undefined ? String(req.body.column_id) : existing.column_id;
    const requestedAssigneeIds = parseAssigneeIds(req.body);

    if (nextColumnId !== existing.column_id) {
      const { rows: colCheck } = await client.query("SELECT id FROM columns WHERE id = $1", [nextColumnId]);
      if (colCheck.length === 0) {
        return res.status(404).json({ error: "Target column not found." });
      }
    }

    let nextAssignedTo = existing.assigned_to;
    if (requestedAssigneeIds !== undefined) {
      if (requestedAssigneeIds.length > 0) {
        const { rows: currentAssignees } = await client.query(
          "SELECT user_id FROM task_assignees WHERE task_id = $1",
          [taskId]
        );
        const existingIdSet = new Set(currentAssignees.map((r) => r.user_id));
        if (existing.assigned_to) existingIdSet.add(existing.assigned_to);
        const newlyAddedIds = requestedAssigneeIds.filter((id) => !existingIdSet.has(id));
        if (newlyAddedIds.length > 0) {
          const { rows: activeRows } = await client.query(
            "SELECT id FROM users WHERE id = ANY($1::int[]) AND is_active = true",
            [newlyAddedIds]
          );
          if (activeRows.length !== newlyAddedIds.length) {
            return res.status(400).json({ error: "One or more selected assignees are not active team members." });
          }
        }
      }
      nextAssignedTo = requestedAssigneeIds[0] || null;
    }

    const nextCompleted =
      req.body?.is_completed !== undefined ? Boolean(req.body.is_completed) : Boolean(existing.is_completed);
    const completionChanged = nextCompleted !== Boolean(existing.is_completed);
    const nextCompletedAt = completionChanged
      ? nextCompleted
        ? new Date()
        : null
      : existing.completed_at;
    const nextCompletedBy = completionChanged
      ? nextCompleted
        ? req.user.id
        : null
      : existing.completed_by;
    const shouldArchive = completionChanged && nextCompleted;

    await client.query("BEGIN");
    await client.query(
      `UPDATE tasks
       SET title = $1, column_id = $2, assigned_to = $3, priority = $4,
           is_completed = $5, completed_at = $6, completed_by = $7,
           is_archived = CASE WHEN $8 THEN true ELSE is_archived END,
           archived_at = CASE WHEN $8 THEN NOW() ELSE archived_at END,
           updated_by = $9, updated_at = NOW()
       WHERE id = $10`,
      [
        nextTitle.slice(0, 120),
        nextColumnId,
        nextAssignedTo,
        nextPriority,
        nextCompleted,
        nextCompletedAt,
        nextCompletedBy,
        shouldArchive,
        req.user.id,
        taskId
      ]
    );

    if (requestedAssigneeIds !== undefined) {
      await syncTaskAssignees(client, taskId, requestedAssigneeIds);
    }

    if (Array.isArray(req.body?.tags)) {
      await syncTaskTags(client, board.id, taskId, req.body.tags);
    }

    if (nextColumnId !== existing.column_id) {
      const { rows: colNames } = await client.query(
        "SELECT id, name FROM columns WHERE id = ANY($1::text[])",
        [[existing.column_id, nextColumnId].filter(Boolean)]
      );
      const colMap = new Map(colNames.map((c) => [c.id, c.name]));
      await logActivity(client, {
        taskId,
        taskTitle: nextTitle.slice(0, 120),
        fromColName: colMap.get(existing.column_id) || null,
        toColName: colMap.get(nextColumnId) || null,
        userId: req.user.id,
        action: "moved"
      });
    } else if (!completionChanged) {
      await logActivity(client, {
        taskId,
        taskTitle: nextTitle.slice(0, 120),
        userId: req.user.id,
        action: "edited"
      });
    }

    if (completionChanged) {
      let fromColName = null;
      if (shouldArchive) {
        const { rows: colRows } = await client.query("SELECT name FROM columns WHERE id = $1", [nextColumnId]);
        fromColName = colRows[0]?.name || null;
      }
      await logActivity(client, {
        taskId,
        taskTitle: nextTitle.slice(0, 120),
        fromColName,
        toColName: shouldArchive ? "Archive" : null,
        userId: req.user.id,
        action: nextCompleted ? "completed" : "reopened"
      });
    }
    await client.query("COMMIT");

    const { rows } = await query(
      `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
      [taskId]
    );
    const [formatted] = await formatTasksWithSubtasks(rows);
    res.json({ task: formatted });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Update task error:", err);
    res.status(500).json({ error: "Failed to update task." });
  } finally {
    client.release();
  }
});

router.post("/tasks/:id/take", async (req, res) => {
  try {
    const taskId = req.params.id;
    const { rows: updatedRows } = await query(
      `UPDATE tasks
       SET assigned_to = COALESCE(assigned_to, $1), updated_by = $1, updated_at = NOW()
       WHERE id = $2 AND is_archived = false
       RETURNING title`,
      [req.user.id, taskId]
    );
    if (updatedRows.length === 0) {
      return res.status(404).json({ error: "Task not found." });
    }

    await query(
      "INSERT INTO task_assignees (task_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [taskId, req.user.id]
    );

    await logActivity(
      { query },
      {
        taskId,
        taskTitle: updatedRows[0].title,
        userId: req.user.id,
        action: "taken"
      }
    );

    const { rows } = await query(
      `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
      [taskId]
    );
    const [formatted] = await formatTasksWithSubtasks(rows);
    res.json({ task: formatted });
  } catch (err) {
    console.error("Take task error:", err);
    res.status(500).json({ error: "Failed to take task." });
  }
});

router.post("/tasks/:id/complete", async (req, res) => {
  try {
    const taskId = req.params.id;
    const { rows: existingRows } = await query(
      `SELECT t.id, t.title, t.is_completed, c.name AS column_name
       FROM tasks t
       LEFT JOIN columns c ON c.id = t.column_id
       WHERE t.id = $1 AND t.is_archived = false`,
      [taskId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: "Task not found." });
    }

    const existing = existingRows[0];
    const nextCompleted =
      req.body?.is_completed !== undefined
        ? Boolean(req.body.is_completed)
        : !Boolean(existing.is_completed);

    await query(
      `UPDATE tasks
       SET is_completed = $1,
           completed_at = CASE WHEN $1 THEN NOW() ELSE NULL END,
           completed_by = CASE WHEN $1 THEN $2::int ELSE NULL END,
           is_archived = CASE WHEN $1 THEN true ELSE false END,
           archived_at = CASE WHEN $1 THEN NOW() ELSE NULL END,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [nextCompleted, req.user.id, taskId]
    );

    await logActivity(
      { query },
      {
        taskId,
        taskTitle: existing.title,
        fromColName: nextCompleted ? (existing.column_name || null) : null,
        toColName: nextCompleted ? "Archive" : null,
        userId: req.user.id,
        action: nextCompleted ? "completed" : "reopened"
      }
    );

    const { rows } = await query(
      `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
      [taskId]
    );
    const [formatted] = await formatTasksWithSubtasks(rows);
    res.json({ task: formatted });
  } catch (err) {
    console.error("Complete task error:", err);
    res.status(500).json({ error: "Failed to update ticket completion." });
  }
});

router.patch("/tasks/:id/move", async (req, res) => {
  const client = await getPool().connect();
  try {
    const taskId = req.params.id;
    const targetColumnId = String(req.body?.target_column_id || "").trim();
    const hasTargetPos = req.body?.target_position !== undefined && req.body?.target_position !== null;
    const rawTargetPos = hasTargetPos ? Number(req.body.target_position) : null;

    if (!targetColumnId) {
      return res.status(400).json({ error: "target_column_id is required." });
    }
    if (hasTargetPos && (!Number.isInteger(rawTargetPos) || rawTargetPos < 0)) {
      return res.status(400).json({ error: "target_position must be a non-negative integer." });
    }

    const { rows: curRows } = await client.query(
      `SELECT t.title, t.column_id, c.name AS from_col_name
       FROM tasks t
       LEFT JOIN columns c ON c.id = t.column_id
       WHERE t.id = $1 AND t.is_archived = false`,
      [taskId]
    );
    if (curRows.length === 0) {
      return res.status(404).json({ error: "Task not found." });
    }

    const cur = curRows[0];
    const isSameColumn = cur.column_id === targetColumnId;
    if (isSameColumn && !hasTargetPos) {
      const { rows } = await query(
        `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
        [taskId]
      );
      const [formatted] = await formatTasksWithSubtasks(rows);
      return res.json({ task: formatted });
    }

    const { rows: tgtRows } = await client.query("SELECT name FROM columns WHERE id = $1", [targetColumnId]);
    if (tgtRows.length === 0) {
      return res.status(404).json({ error: "Target column not found." });
    }

    await client.query("BEGIN");

    const { rows: colTaskRows } = await client.query(
      `SELECT id FROM tasks
       WHERE column_id = $1 AND is_archived = false AND id <> $2
       ORDER BY priority ASC NULLS LAST, position ASC, created_at ASC`,
      [targetColumnId, taskId]
    );

    const orderedIds = colTaskRows.map((r) => r.id);
    const insertIndex = hasTargetPos
      ? Math.max(0, Math.min(rawTargetPos, orderedIds.length))
      : orderedIds.length;
    orderedIds.splice(insertIndex, 0, taskId);

    await client.query(
      `UPDATE tasks
       SET column_id = $1, position = $2, updated_by = $3, updated_at = NOW()
       WHERE id = $4 AND is_archived = false`,
      [targetColumnId, insertIndex, req.user.id, taskId]
    );

    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      await client.query("UPDATE tasks SET position = $1 WHERE id = $2", [idx, orderedIds[idx]]);
    }

    if (!isSameColumn) {
      await logActivity(client, {
        taskId,
        taskTitle: cur.title,
        fromColName: cur.from_col_name || null,
        toColName: tgtRows[0].name,
        userId: req.user.id,
        action: "moved"
      });
    }

    await client.query("COMMIT");

    const { rows } = await query(
      `${TASK_SELECT_SQL} WHERE t.id = $1 GROUP BY t.id, cb.id, ab.id, ub.id, compb.id`,
      [taskId]
    );
    const [formatted] = await formatTasksWithSubtasks(rows);
    res.json({ task: formatted });
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Move task error:", err);
    res.status(500).json({ error: "Failed to move task." });
  } finally {
    client.release();
  }
});

router.delete("/tasks/:id", async (req, res) => {
  try {
    const { rowCount } = await query("DELETE FROM tasks WHERE id = $1", [req.params.id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: "Task not found." });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete task error:", err);
    res.status(500).json({ error: "Failed to delete task." });
  }
});

// ============================================================
//  SUBTASKS
// ============================================================
router.post("/tasks/:taskId/subtasks", async (req, res) => {
  try {
    const { taskId } = req.params;
    const title = String(req.body?.title || "").trim();
    const assignedTo = req.body?.assigned_to ? Number(req.body.assigned_to) : null;

    if (!title) {
      return res.status(400).json({ error: "Subtask title is required." });
    }

    const { rows: taskRows } = await query(
      "SELECT id, title FROM tasks WHERE id = $1 AND is_archived = false",
      [taskId]
    );
    if (taskRows.length === 0) {
      return res.status(404).json({ error: "Parent task not found." });
    }

    if (assignedTo !== null) {
      const { rows: assigneeRows } = await query(
        "SELECT id FROM users WHERE id = $1 AND is_active = true",
        [assignedTo]
      );
      if (assigneeRows.length === 0) {
        return res.status(400).json({ error: "Selected assignee is not an active team member." });
      }
    }

    const { rows: maxRows } = await query(
      "SELECT COALESCE(MAX(position), -1) AS max_pos FROM subtasks WHERE task_id = $1",
      [taskId]
    );
    const nextPos = Number(maxRows[0].max_pos) + 1;
    const subId = genId("sub");

    await query(
      `INSERT INTO subtasks (id, task_id, title, position, assigned_to, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $6)`,
      [subId, taskId, title.slice(0, 120), nextPos, assignedTo, req.user.id]
    );
    await query("UPDATE tasks SET updated_by = $1, updated_at = NOW() WHERE id = $2", [req.user.id, taskId]);
    await logActivity(
      { query },
      {
        taskId,
        taskTitle: taskRows[0].title,
        userId: req.user.id,
        action: "subtask_added",
        details: title.slice(0, 120)
      }
    );

    const subMap = await fetchSubtasksMap([taskId]);
    res.status(201).json({ subtasks: subMap.get(taskId) || [] });
  } catch (err) {
    console.error("Create subtask error:", err);
    res.status(500).json({ error: "Failed to create subtask." });
  }
});

router.patch("/subtasks/:id", async (req, res) => {
  try {
    const subId = req.params.id;
    const { rows: existingRows } = await query(
      `SELECT s.id, s.task_id, s.title, s.is_done, s.assigned_to, t.title AS parent_title, t.is_archived
       FROM subtasks s
       JOIN tasks t ON t.id = s.task_id
       WHERE s.id = $1`,
      [subId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: "Subtask not found." });
    }

    const cur = existingRows[0];
    if (cur.is_archived) {
      return res.status(400).json({ error: "Cannot modify subtasks of an archived task." });
    }
    const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : cur.title;
    if (!nextTitle) {
      return res.status(400).json({ error: "Subtask title cannot be empty." });
    }
    const nextDone = req.body?.is_done !== undefined ? Boolean(req.body.is_done) : cur.is_done;
    const nextAssigned =
      req.body?.assigned_to !== undefined
        ? (req.body.assigned_to ? Number(req.body.assigned_to) : null)
        : cur.assigned_to;

    if (nextAssigned !== null && nextAssigned !== cur.assigned_to) {
      const { rows: assigneeRows } = await query(
        "SELECT id FROM users WHERE id = $1 AND is_active = true",
        [nextAssigned]
      );
      if (assigneeRows.length === 0) {
        return res.status(400).json({ error: "Selected assignee is not an active team member." });
      }
    }

    await query(
      `UPDATE subtasks
       SET title = $1, is_done = $2, assigned_to = $3, updated_by = $4, updated_at = NOW()
       WHERE id = $5`,
      [nextTitle.slice(0, 120), nextDone, nextAssigned, req.user.id, subId]
    );
    await query("UPDATE tasks SET updated_by = $1, updated_at = NOW() WHERE id = $2", [req.user.id, cur.task_id]);

    if (req.body?.is_done !== undefined && nextDone !== cur.is_done) {
      await logActivity(
        { query },
        {
          taskId: cur.task_id,
          taskTitle: cur.parent_title,
          userId: req.user.id,
          action: "subtask_toggled",
          details: `${nextDone ? "Completed" : "Reopened"}: ${nextTitle}`
        }
      );
    }

    const subMap = await fetchSubtasksMap([cur.task_id]);
    res.json({ subtasks: subMap.get(cur.task_id) || [] });
  } catch (err) {
    console.error("Update subtask error:", err);
    res.status(500).json({ error: "Failed to update subtask." });
  }
});

router.delete("/subtasks/:id", async (req, res) => {
  try {
    const { rows: checkRows } = await query(
      `SELECT s.id, s.task_id, t.is_archived
       FROM subtasks s
       JOIN tasks t ON t.id = s.task_id
       WHERE s.id = $1`,
      [req.params.id]
    );
    if (checkRows.length === 0) {
      return res.status(404).json({ error: "Subtask not found." });
    }
    if (checkRows[0].is_archived) {
      return res.status(400).json({ error: "Cannot delete subtasks of an archived task." });
    }
    const taskId = checkRows[0].task_id;
    await query("DELETE FROM subtasks WHERE id = $1", [req.params.id]);
    await query("UPDATE tasks SET updated_by = $1, updated_at = NOW() WHERE id = $2", [req.user.id, taskId]);
    const subMap = await fetchSubtasksMap([taskId]);
    res.json({ subtasks: subMap.get(taskId) || [] });
  } catch (err) {
    console.error("Delete subtask error:", err);
    res.status(500).json({ error: "Failed to delete subtask." });
  }
});

// ============================================================
//  TIMELINE
// ============================================================
router.get("/timeline", async (req, res) => {
  try {
    const userId = req.query.userId ? Number(req.query.userId) : null;
    const action = req.query.action ? String(req.query.action).trim() : null;
    const rawLimit = Number(req.query.limit) || 100;
    const limit = Math.min(Math.max(rawLimit, 1), 250);

    const conditions = [];
    const params = [];
    let idx = 1;

    if (userId && Number.isInteger(userId)) {
      conditions.push(`a.user_id = $${idx++}`);
      params.push(userId);
    }
    if (action) {
      conditions.push(`a.action = $${idx++}`);
      params.push(action);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    params.push(limit);

    const { rows } = await query(
      `SELECT
         a.id, a.task_id, a.task_title, a.from_column_name, a.to_column_name,
         a.action, a.details, a.created_at,
         u.id AS user_id, u.username, u.display_name, u.badge_color
       FROM task_activity a
       LEFT JOIN users u ON u.id = a.user_id
       ${whereClause}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${idx}`,
      params
    );

    res.json({ events: rows });
  } catch (err) {
    console.error("Get timeline error:", err);
    res.status(500).json({ error: "Failed to load timeline." });
  }
});

// ============================================================
//  ARCHIVE
// ============================================================
router.post("/board/clear-done", async (req, res) => {
  try {
    const board = await getBoard();
    const { rows: archivedRows } = await query(
      `UPDATE tasks t
       SET is_archived = true, archived_at = NOW(), updated_by = $1, updated_at = NOW()
       FROM columns c
       WHERE t.column_id = c.id
         AND t.board_id = $2
         AND t.is_archived = false
         AND c.is_done_col = true
       RETURNING t.id, t.title, c.name AS col_name`,
      [req.user.id, board.id]
    );
    for (const r of archivedRows) {
      await logActivity(
        { query },
        {
          taskId: r.id,
          taskTitle: r.title,
          fromColName: r.col_name,
          toColName: "Archive",
          userId: req.user.id,
          action: "archived"
        }
      );
    }
    res.json({ archivedCount: archivedRows.length });
  } catch (err) {
    console.error("Clear done error:", err);
    res.status(500).json({ error: "Failed to clear done tasks." });
  }
});

router.get("/archive", async (_req, res) => {
  try {
    const board = await getBoard();
    const { rows } = await query(
      `${TASK_SELECT_SQL}
       WHERE t.board_id = $1 AND t.is_archived = true
       GROUP BY t.id, cb.id, ab.id, ub.id, compb.id
       ORDER BY t.archived_at DESC NULLS LAST`,
      [board.id]
    );
    res.json({ archive: await formatTasksWithSubtasks(rows) });
  } catch (err) {
    console.error("Get archive error:", err);
    res.status(500).json({ error: "Failed to load archive." });
  }
});

router.post("/archive/:id/restore", async (req, res) => {
  try {
    const taskId = req.params.id;
    const board = await getBoard();
    const { rows: taskRows } = await query(
      "SELECT id, title, column_id FROM tasks WHERE id = $1 AND is_archived = true",
      [taskId]
    );
    if (taskRows.length === 0) {
      return res.status(404).json({ error: "Archived task not found." });
    }

    let targetColId = taskRows[0].column_id;
    let targetColName = null;
    if (targetColId) {
      const { rows: colRows } = await query("SELECT id, name FROM columns WHERE id = $1", [targetColId]);
      if (colRows.length > 0) {
        targetColName = colRows[0].name;
      } else {
        targetColId = null;
      }
    }
    if (!targetColId) {
      const { rows: fallbackCols } = await query(
        "SELECT id, name FROM columns WHERE board_id = $1 ORDER BY position ASC LIMIT 1",
        [board.id]
      );
      if (fallbackCols.length === 0) {
        return res.status(400).json({ error: "No columns exist to restore this task into." });
      }
      targetColId = fallbackCols[0].id;
      targetColName = fallbackCols[0].name;
    }

    await query(
      `UPDATE tasks
       SET is_archived = false,
           archived_at = NULL,
           is_completed = false,
           completed_at = NULL,
           completed_by = NULL,
           column_id = $1,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [targetColId, req.user.id, taskId]
    );
    await logActivity(
      { query },
      {
        taskId,
        taskTitle: taskRows[0].title,
        fromColName: "Archive",
        toColName: targetColName,
        userId: req.user.id,
        action: "moved"
      }
    );

    res.json({ ok: true, columnName: targetColName });
  } catch (err) {
    console.error("Restore archive item error:", err);
    res.status(500).json({ error: "Failed to restore archived task." });
  }
});

router.delete("/archive/:id", async (req, res) => {
  try {
    await query("DELETE FROM tasks WHERE id = $1 AND is_archived = true", [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete archive item error:", err);
    res.status(500).json({ error: "Failed to delete archived task." });
  }
});

router.delete("/archive", requireAdmin, async (_req, res) => {
  try {
    const board = await getBoard();
    await query("DELETE FROM tasks WHERE board_id = $1 AND is_archived = true", [board.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Clear archive error:", err);
    res.status(500).json({ error: "Failed to clear archive." });
  }
});

// ============================================================
//  TAGS
// ============================================================
router.post("/tags", async (req, res) => {
  try {
    const name = String(req.body?.name || "").trim();
    const color = String(req.body?.color || "#ffff99").trim();
    if (!name) {
      return res.status(400).json({ error: "Tag name is required." });
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      return res.status(400).json({ error: "Tag color must be a valid hex color (e.g. #ffff99)." });
    }
    const board = await getBoard();
    const { rows: dupRows } = await query(
      "SELECT id FROM tags WHERE board_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1",
      [board.id, name.slice(0, 20)]
    );
    if (dupRows.length > 0) {
      return res.status(409).json({ error: "A tag with that name already exists." });
    }
    const { rows } = await query(
      `INSERT INTO tags (board_id, name, color)
       VALUES ($1, $2, $3)
       RETURNING id, name, color`,
      [board.id, name.slice(0, 20), color]
    );
    res.status(201).json({ tag: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "This tag name already exists." });
    }
    console.error("Add tag error:", err);
    res.status(500).json({ error: "Failed to add tag." });
  }
});

router.delete("/tags/:id", async (req, res) => {
  try {
    const tagId = Number(req.params.id);
    if (!Number.isInteger(tagId)) {
      return res.status(400).json({ error: "Invalid tag ID." });
    }
    await query("DELETE FROM tags WHERE id = $1", [tagId]);
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete tag error:", err);
    res.status(500).json({ error: "Failed to delete tag." });
  }
});

// ============================================================
//  SETTINGS
// ============================================================
router.patch("/settings", async (req, res) => {
  try {
    const boardTitle = String(req.body?.boardTitle || "").trim();
    const wipLimit = Number(req.body?.wipLimit);

    if (!boardTitle) {
      return res.status(400).json({ error: "Please enter a board title." });
    }
    if (!Number.isInteger(wipLimit) || wipLimit < 1 || wipLimit > 50) {
      return res.status(400).json({ error: "WIP limit must be between 1 and 50." });
    }

    const board = await getBoard();
    await query(
      "UPDATE boards SET title = $1, wip_limit = $2, updated_at = NOW() WHERE id = $3",
      [boardTitle.slice(0, 60), wipLimit, board.id]
    );
    res.json({ settings: { boardTitle: boardTitle.slice(0, 60), wipLimit } });
  } catch (err) {
    console.error("Update settings error:", err);
    res.status(500).json({ error: "Failed to update settings." });
  }
});

// ============================================================
//  TEAM NOTE BOARD (PINNED NOTES)
// ============================================================
const VALID_NOTE_TAGS = new Set(["warning", "alert", "information"]);

router.post("/notes", async (req, res) => {
  try {
    const content = String(req.body?.content || "").trim();
    const rawTag = String(req.body?.tag || "information").trim().toLowerCase();
    const tag = VALID_NOTE_TAGS.has(rawTag) ? rawTag : null;

    if (!content) {
      return res.status(400).json({ error: "Note text is required." });
    }
    if (!tag) {
      return res.status(400).json({ error: "Note tag must be warning, alert, or information." });
    }

    const board = await getBoard();
    const noteId = genId("note");
    const clipped = content.slice(0, 280);

    await query(
      `INSERT INTO board_notes (id, board_id, tag, content, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [noteId, board.id, tag, clipped, req.user.id]
    );

    await logActivity(
      { query },
      {
        taskTitle: clipped.slice(0, 80),
        userId: req.user.id,
        action: "note_pinned",
        details: `[${tag}] ${clipped}`
      }
    );

    const { rows } = await query(
      `SELECT
         n.id, n.tag, n.content, n.created_at,
         u.id AS cb_id, u.username AS cb_username,
         u.display_name AS cb_display_name, u.badge_color AS cb_badge_color
       FROM board_notes n
       LEFT JOIN users u ON u.id = n.created_by
       WHERE n.id = $1`,
      [noteId]
    );

    const r = rows[0];
    res.status(201).json({
      note: {
        id: r.id,
        tag: r.tag,
        content: r.content,
        created_at: r.created_at,
        created_by: mapUserSummary("cb", r),
        read_by: []
      }
    });
  } catch (err) {
    console.error("Create note error:", err);
    res.status(500).json({ error: "Failed to pin note." });
  }
});

router.post("/notes/:id/read", async (req, res) => {
  const client = await getPool().connect();
  try {
    const noteId = req.params.id;
    await client.query("BEGIN");

    const { rows: noteRows } = await client.query(
      "SELECT id, tag, content FROM board_notes WHERE id = $1",
      [noteId]
    );
    if (noteRows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Note not found." });
    }
    const note = noteRows[0];

    await client.query(
      `INSERT INTO board_note_reads (note_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (note_id, user_id) DO NOTHING`,
      [noteId, req.user.id]
    );

    const { rows: unreadRows } = await client.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM users u
       WHERE u.is_active = true
         AND NOT EXISTS (
           SELECT 1 FROM board_note_reads r
           WHERE r.note_id = $1 AND r.user_id = u.id
         )`,
      [noteId]
    );

    const unreadCount = unreadRows[0]?.unread_count ?? 0;
    if (unreadCount === 0) {
      await client.query("DELETE FROM board_notes WHERE id = $1", [noteId]);
      await logActivity(client, {
        taskTitle: note.content.slice(0, 80),
        userId: req.user.id,
        action: "note_auto_removed",
        details: `[${note.tag}] ${note.content} (read by everyone)`
      });
      await client.query("COMMIT");
      return res.json({ ok: true, removed: true });
    }

    const noteReadsMap = await fetchNoteReadsMap([noteId], client);
    await client.query("COMMIT");
    res.json({ ok: true, removed: false, read_by: noteReadsMap.get(noteId) || [] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Mark note read error:", err);
    res.status(500).json({ error: "Failed to mark note as read." });
  } finally {
    client.release();
  }
});

router.delete("/notes/:id", async (req, res) => {
  try {
    const noteId = req.params.id;
    const { rows } = await query(
      "SELECT id, tag, content, created_by FROM board_notes WHERE id = $1",
      [noteId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Note not found." });
    }

    const note = rows[0];
    if (note.created_by !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Only the note author or an admin can unpin this note." });
    }

    await query("DELETE FROM board_notes WHERE id = $1", [noteId]);
    await logActivity(
      { query },
      {
        taskTitle: note.content.slice(0, 80),
        userId: req.user.id,
        action: "note_unpinned",
        details: `[${note.tag}] ${note.content}`
      }
    );

    res.json({ ok: true });
  } catch (err) {
    console.error("Delete note error:", err);
    res.status(500).json({ error: "Failed to unpin note." });
  }
});

export default router;
