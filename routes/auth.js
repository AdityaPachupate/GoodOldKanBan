import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { query } from "../db/pool.js";
import { COOKIE_NAME, getJwtSecret, requireAuth } from "../middleware/auth.js";

const router = Router();
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 15;

function checkLoginRateLimit(ip) {
  const now = Date.now();
  if (loginAttempts.size > 500) {
    for (const [key, val] of loginAttempts.entries()) {
      if (now > val.resetAt) loginAttempts.delete(key);
    }
  }
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_LOGIN_ATTEMPTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

function getCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  };
}

router.post("/login", async (req, res) => {
  try {
    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    if (!checkLoginRateLimit(clientIp)) {
      return res.status(429).json({ error: "Too many login attempts. Please wait 15 minutes." });
    }

    const username = String(req.body?.username || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required." });
    }

    const { rows } = await query(
      `SELECT id, username, display_name, password_hash, role, badge_color, is_active
       FROM users
       WHERE username = $1`,
      [username]
    );

    const user = rows[0];
    if (!user) {
      return res.status(401).json({ error: "Invalid credentials." });
    }
    if (!user.is_active) {
      return res.status(403).json({ error: "Your account has been deactivated by an admin." });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid credentials." });
    }

    const token = jwt.sign({ userId: user.id }, getJwtSecret(), { expiresIn: "7d" });
    res.cookie(COOKIE_NAME, token, getCookieOptions());

    res.json({
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        badge_color: user.badge_color
      }
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Failed to sign in." });
  }
});

router.post("/logout", (_req, res) => {
  res.clearCookie(COOKIE_NAME, getCookieOptions());
  res.json({ ok: true });
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

router.patch("/profile", requireAuth, async (req, res) => {
  try {
    const displayName = String(req.body?.display_name || "").trim();
    const badgeColor = String(req.body?.badge_color || "").trim();
    const currentPassword = String(req.body?.current_password || "");
    const newPassword = String(req.body?.new_password || "");

    if (!displayName) {
      return res.status(400).json({ error: "Display name cannot be empty." });
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(badgeColor)) {
      return res.status(400).json({ error: "Invalid badge color format." });
    }

    if (newPassword) {
      if (newPassword.length < 4) {
        return res.status(400).json({ error: "New password must be at least 4 characters." });
      }
      if (!currentPassword) {
        return res.status(400).json({ error: "Current password is required to set a new password." });
      }
      const { rows: pwRows } = await query("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
      const valid = pwRows[0] && (await bcrypt.compare(currentPassword, pwRows[0].password_hash));
      if (!valid) {
        return res.status(401).json({ error: "Current password is incorrect." });
      }
      const newHash = await bcrypt.hash(newPassword, 10);
      const { rows } = await query(
        `UPDATE users
         SET display_name = $1, badge_color = $2, password_hash = $3
         WHERE id = $4
         RETURNING id, username, display_name, role, badge_color, is_active`,
        [displayName.slice(0, 40), badgeColor, newHash, req.user.id]
      );
      return res.json({ user: rows[0] });
    }

    const { rows } = await query(
      `UPDATE users
       SET display_name = $1, badge_color = $2
       WHERE id = $3
       RETURNING id, username, display_name, role, badge_color, is_active`,
      [displayName.slice(0, 40), badgeColor, req.user.id]
    );

    res.json({ user: rows[0] });
  } catch (err) {
    console.error("Update profile error:", err);
    res.status(500).json({ error: "Failed to update profile." });
  }
});

export default router;
