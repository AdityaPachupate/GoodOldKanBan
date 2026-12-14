import { Router } from "express";
import bcrypt from "bcryptjs";
import { query } from "../db/pool.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";

const router = Router();

router.use(requireAuth);

router.get("/", async (_req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, username, display_name, role, badge_color, is_active, created_at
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
    const displayName = String(req.body?.display_name || "").trim() || username;
    const password = String(req.body?.password || "");
    const role = req.body?.role === "admin" ? "admin" : "member";
    const badgeColor = String(req.body?.badge_color || "#cce0ff").trim();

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

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await query(
      `INSERT INTO users (username, display_name, password_hash, role, badge_color)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, username, display_name, role, badge_color, is_active, created_at`,
      [username, displayName, passwordHash, role, badgeColor]
    );

    res.status(201).json({ user: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "That username already exists." });
    }
    console.error("Create user error:", err);
    res.status(500).json({ error: "Failed to create team member." });
  }
});

router.patch("/:id", requireAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId)) {
      return res.status(400).json({ error: "Invalid user ID." });
    }

    const { rows: existingRows } = await query(
      "SELECT id, role, is_active FROM users WHERE id = $1",
      [targetId]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: "User not found." });
    }

    const updates = [];
    const values = [];
    let idx = 1;

    if (req.body?.display_name !== undefined) {
      const displayName = String(req.body.display_name).trim();
      if (!displayName) {
        return res.status(400).json({ error: "Display name cannot be empty." });
      }
      updates.push(`display_name = $${idx++}`);
      values.push(displayName);
    }

    if (req.body?.badge_color !== undefined) {
      const nextColor = String(req.body.badge_color).trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(nextColor)) {
        return res.status(400).json({ error: "Badge color must be a valid hex color (e.g. #cce0ff)." });
      }
      updates.push(`badge_color = $${idx++}`);
      values.push(nextColor);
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
    }

    if (req.body?.password !== undefined && String(req.body.password).length > 0) {
      const password = String(req.body.password);
      if (password.length < 4) {
        return res.status(400).json({ error: "Password must be at least 4 characters." });
      }
      const passwordHash = await bcrypt.hash(password, 10);
      updates.push(`password_hash = $${idx++}`);
      values.push(passwordHash);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: "No valid fields to update." });
    }

    values.push(targetId);
    const { rows } = await query(
      `UPDATE users SET ${updates.join(", ")} WHERE id = $${idx}
       RETURNING id, username, display_name, role, badge_color, is_active, created_at`,
      values
    );

    // If a user was deactivated, remove any notes that all remaining active users have read.
    if (req.body?.is_active !== undefined && !Boolean(req.body.is_active)) {
      await query(
        `DELETE FROM board_notes n
         WHERE EXISTS (SELECT 1 FROM users u WHERE u.is_active = true)
           AND NOT EXISTS (
             SELECT 1 FROM users u
             WHERE u.is_active = true
               AND NOT EXISTS (
                 SELECT 1 FROM board_note_reads r
                 WHERE r.note_id = n.id AND r.user_id = u.id
               )
           )`
      );
    }

    res.json({ user: rows[0] });
  } catch (err) {
    console.error("Update user error:", err);
    res.status(500).json({ error: "Failed to update team member." });
  }
});

export default router;
