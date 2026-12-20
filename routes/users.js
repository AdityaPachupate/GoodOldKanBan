import { Router } from "express";
import bcrypt from "bcryptjs";
import { getPool, query } from "../db/pool.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { normalizeGitHubUsername } from "../services/github.js";

const router = Router();
const MAX_PG_INT = 2147483647;

router.use(requireAuth);

router.get("/", async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, username, display_name, role, badge_color,
              COALESCE(github_username, '') AS github_username, is_active, created_at
       FROM users
       ORDER BY role ASC, username ASC`
    );
    res.json({ users: rows });
  } catch (err) {
    console.error("List users error:", err);
    res.status(500).json({ error: "Failed to load team members." });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim().toLowerCase();
    const displayName = (String(req.body?.display_name || "").trim() || username).slice(0, 40);
    const password = String(req.body?.password || "");
    const role = req.body?.role === "admin" ? "admin" : "member";
    const badgeColor = String(req.body?.badge_color || "#cce0ff").trim();
    const ghNorm = normalizeGitHubUsername(req.body?.github_username || "");
    if (ghNorm.error) {
      return res.status(400).json({ error: ghNorm.error });
    }

    if (!username || !/^[a-z0-9._-]{2,32}$/.test(username)) {
      return res.status(400).json({
        error: "Username must be 2-32 characters (letters, numbers, ., _, -)."
      });
    }
    if (password.length < 4) {
      return res.status(400).json({ error: "Password must be at least 4 characters." });
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(badgeColor)) {
      return res.status(400).json({ error: "Badge color must be a valid hex color (e.g. #cce0ff)." });
    }

    if (ghNorm.username) {
      const { rows: dupGh } = await query(
        "SELECT id, username FROM users WHERE LOWER(github_username) = LOWER($1) LIMIT 1",
        [ghNorm.username]
      );
      if (dupGh.length > 0) {
        return res.status(409).json({
          error: `GitHub handle @${ghNorm.username} is already linked to @${dupGh[0].username}.`
        });
      }
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await query(
      `INSERT INTO users (username, display_name, password_hash, role, badge_color, github_username)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, username, display_name, role, badge_color,
                 COALESCE(github_username, '') AS github_username, is_active, created_at`,
      [username, displayName, passwordHash, role, badgeColor, ghNorm.username]
    );

    res.status(201).json({ user: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "That username or GitHub handle already exists." });
    }
    console.error("Create user error:", err);
    res.status(500).json({ error: "Failed to create team member." });
  }
});

router.patch("/:id", requireAdmin, async (req, res) => {
  const client = await getPool().connect();
  let inTx = false;
  try {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId < 1 || targetId > MAX_PG_INT) {
      return res.status(400).json({ error: "Invalid user ID." });
    }

    const { rows: existingRows } = await client.query(
      "SELECT id, role, is_active FROM users WHERE id = $1",
      [targetId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: "User not found." });
    }

    const updates = [];
    const values = [];
    let idx = 1;
    let shouldBumpTokenVersion = false;

    if (req.body?.display_name !== undefined) {
      const displayName = String(req.body.display_name).trim();
      if (!displayName) {
        return res.status(400).json({ error: "Display name cannot be empty." });
      }
      updates.push(`display_name = $${idx++}`);
      values.push(displayName.slice(0, 40));
    }

    if (req.body?.badge_color !== undefined) {
      const nextColor = String(req.body.badge_color).trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(nextColor)) {
        return res.status(400).json({ error: "Badge color must be a valid hex color (e.g. #cce0ff)." });
      }
      updates.push(`badge_color = $${idx++}`);
      values.push(nextColor);
    }

    if (req.body?.github_username !== undefined) {
      const ghNorm = normalizeGitHubUsername(req.body.github_username);
      if (ghNorm.error) {
        return res.status(400).json({ error: ghNorm.error });
      }
      if (ghNorm.username) {
        const { rows: dupGh } = await client.query(
          "SELECT id, username FROM users WHERE LOWER(github_username) = LOWER($1) AND id <> $2 LIMIT 1",
          [ghNorm.username, targetId]
        );
        if (dupGh.length > 0) {
          return res.status(409).json({
            error: `GitHub handle @${ghNorm.username} is already linked to @${dupGh[0].username}.`
          });
        }
      }
      updates.push(`github_username = $${idx++}`);
      values.push(ghNorm.username);
    }

    if (req.body?.role !== undefined) {
      const nextRole = req.body.role === "admin" ? "admin" : "member";
      if (targetId === req.user.id && nextRole !== "admin") {
        return res.status(400).json({ error: "You cannot demote your own admin account." });
      }
      updates.push(`role = $${idx++}`);
      values.push(nextRole);
    }

    if (req.body?.is_active !== undefined) {
      const nextActive = Boolean(req.body.is_active);
      if (targetId === req.user.id && !nextActive) {
        return res.status(400).json({ error: "You cannot deactivate your own account." });
      }
      updates.push(`is_active = $${idx++}`);
      values.push(nextActive);
      if (!nextActive) {
        shouldBumpTokenVersion = true;
      }
    }

    if (req.body?.password !== undefined && String(req.body.password).length > 0) {
      const password = String(req.body.password);
      if (password.length < 4) {
        return res.status(400).json({ error: "Password must be at least 4 characters." });
      }
      const passwordHash = await bcrypt.hash(password, 10);
      updates.push(`password_hash = $${idx++}`);
      values.push(passwordHash);
      shouldBumpTokenVersion = true;
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: "No valid fields to update." });
    }

    if (shouldBumpTokenVersion) {
      updates.push("token_version = token_version + 1");
    }

    await client.query("BEGIN");
    inTx = true;

    values.push(targetId);
    const { rows } = await client.query(
      `UPDATE users SET ${updates.join(", ")} WHERE id = $${idx}
       RETURNING id, username, display_name, role, badge_color,
                 COALESCE(github_username, '') AS github_username, is_active, created_at`,
      values
    );

    // If a user was deactivated, atomically remove notes that all remaining active users have read and log it.
    if (req.body?.is_active !== undefined && !Boolean(req.body.is_active)) {
      const { rows: removedNotes } = await client.query(
        `DELETE FROM board_notes n
         WHERE EXISTS (SELECT 1 FROM users u WHERE u.is_active = true)
           AND NOT EXISTS (
             SELECT 1 FROM users u
             WHERE u.is_active = true
               AND NOT EXISTS (
                 SELECT 1 FROM board_note_reads r
                 WHERE r.note_id = n.id AND r.user_id = u.id
               )
           )
         RETURNING n.id, n.tag, n.content`
      );
      for (const note of removedNotes) {
        await client.query(
          `INSERT INTO task_activity (task_title, user_id, action, details)
           VALUES ($1, $2, 'note_auto_removed', $3)`,
          [
            note.content.slice(0, 80),
            req.user.id,
            `[${note.tag}] ${note.content} (read by all remaining active users)`
          ]
        );
      }
    }

    await client.query("COMMIT");
    inTx = false;
    res.json({ user: rows[0] });
  } catch (err) {
    if (inTx) {
      await client.query("ROLLBACK").catch(() => {});
    }
    if (err.code === "23505") {
      return res.status(409).json({ error: "That GitHub username is already linked to another teammate." });
    }
    console.error("Update user error:", err);
    res.status(500).json({ error: "Failed to update team member." });
  } finally {
    client.release();
  }
});

export default router;
