import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { query } from "../db/pool.js";
import {
  COOKIE_NAME,
  getCookieOptions,
  getJwtSecret,
  requireAuth
} from "../middleware/auth.js";
import { normalizeGitHubUsername } from "../services/github.js";

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS_PER_PAIR = 10;
const MAX_LOGIN_ATTEMPTS_PER_IP = 30;

export function createAuthRouter({ queryFn = query, authMiddleware = requireAuth } = {}) {
  const router = Router();
  const loginAttempts = new Map();

  function bumpRateBucket(key, limit, now) {
    const entry = loginAttempts.get(key);
    if (!entry || now > entry.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
      return true;
    }
    if (entry.count >= limit) {
      return false;
    }
    entry.count += 1;
    return true;
  }

  function isRateLimited(ip, username) {
    const now = Date.now();
    if (loginAttempts.size > 1000) {
      for (const [key, val] of loginAttempts.entries()) {
        if (now > val.resetAt) loginAttempts.delete(key);
      }
    }
    const ipEntry = loginAttempts.get(`ip:${ip}`);
    const pairEntry = loginAttempts.get(`pair:${ip}|${username || "*"}`);
    const ipBlocked = ipEntry && now <= ipEntry.resetAt && ipEntry.count >= MAX_LOGIN_ATTEMPTS_PER_IP;
    const pairBlocked =
      pairEntry && now <= pairEntry.resetAt && pairEntry.count >= MAX_LOGIN_ATTEMPTS_PER_PAIR;
    return Boolean(ipBlocked || pairBlocked);
  }

  function recordFailedLogin(ip, username) {
    const now = Date.now();
    bumpRateBucket(`ip:${ip}`, MAX_LOGIN_ATTEMPTS_PER_IP, now);
    bumpRateBucket(`pair:${ip}|${username || "*"}`, MAX_LOGIN_ATTEMPTS_PER_PAIR, now);
  }

  function clearFailedLogin(ip, username) {
    loginAttempts.delete(`pair:${ip}|${username || "*"}`);
  }

  router.post("/login", async (req, res) => {
    try {
      const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
      const username = String(req.body?.username || "").trim().toLowerCase();
      const password = String(req.body?.password || "");

      if (isRateLimited(clientIp, username)) {
        return res.status(429).json({ error: "Too many login attempts. Please wait 15 minutes." });
      }

      if (!username || !password) {
        return res.status(400).json({ error: "Username and password are required." });
      }

      const { rows } = await queryFn(
        `SELECT id, username, display_name, password_hash, role, badge_color,
                COALESCE(github_username, '') AS github_username,
                token_version, is_active
         FROM users
         WHERE username = $1`,
        [username]
      );

      const user = rows[0];
      if (!user) {
        recordFailedLogin(clientIp, username);
        return res.status(401).json({ error: "Invalid credentials." });
      }
      if (!user.is_active) {
        recordFailedLogin(clientIp, username);
        return res.status(403).json({ error: "Your account has been deactivated by an admin." });
      }

      const valid = await bcrypt.compare(password, user.password_hash);
      if (!valid) {
        recordFailedLogin(clientIp, username);
        return res.status(401).json({ error: "Invalid credentials." });
      }

      clearFailedLogin(clientIp, username);

      const token = jwt.sign(
        { userId: user.id, tv: Number(user.token_version) || 0 },
        getJwtSecret(),
        { expiresIn: "7d" }
      );
      res.cookie(COOKIE_NAME, token, getCookieOptions());

      res.json({
        user: {
          id: user.id,
          username: user.username,
          display_name: user.display_name,
          role: user.role,
          badge_color: user.badge_color,
          github_username: user.github_username || ""
        }
      });
    } catch (err) {
      console.error("Login error:", err);
      res.status(500).json({ error: "Failed to sign in." });
    }
  });

  router.post("/logout", async (req, res) => {
    try {
      const token = req.cookies?.[COOKIE_NAME];
      if (token) {
        const payload = jwt.verify(token, getJwtSecret());
        if (payload?.userId) {
          await queryFn(
            "UPDATE users SET token_version = token_version + 1 WHERE id = $1",
            [payload.userId]
          );
        }
      }
    } catch {
      // Ignore expired/invalid token on logout
    }
    res.clearCookie(COOKIE_NAME, getCookieOptions());
    res.json({ ok: true });
  });

  router.get("/me", authMiddleware, (req, res) => {
    res.json({ user: req.user });
  });

  router.patch("/profile", authMiddleware, async (req, res) => {
    try {
      const displayName =
        req.body?.display_name !== undefined
          ? String(req.body.display_name || "").trim()
          : req.user.display_name;
      const badgeColor =
        req.body?.badge_color !== undefined
          ? String(req.body.badge_color || "").trim()
          : req.user.badge_color;
      const currentPassword = String(req.body?.current_password || "");
      const newPassword = String(req.body?.new_password || "");

      if (!displayName) {
        return res.status(400).json({ error: "Display name cannot be empty." });
      }
      if (!/^#[0-9a-fA-F]{6}$/.test(badgeColor)) {
        return res.status(400).json({ error: "Invalid badge color format." });
      }

      let nextGitHubUsername = req.user.github_username || "";
      if (req.body?.github_username !== undefined) {
        const normalized = normalizeGitHubUsername(req.body.github_username);
        if (normalized.error) {
          return res.status(400).json({ error: normalized.error });
        }
        nextGitHubUsername = normalized.username;

        if (nextGitHubUsername) {
          const { rows: dupGh } = await queryFn(
            `SELECT id, username FROM users
             WHERE LOWER(github_username) = LOWER($1) AND id <> $2
             LIMIT 1`,
            [nextGitHubUsername, req.user.id]
          );
          if (dupGh.length > 0) {
            return res.status(409).json({
              error: `GitHub handle @${nextGitHubUsername} is already linked to @${dupGh[0].username}. Ask an admin if this needs reassignment.`
            });
          }
        }
      }

      if (newPassword) {
        if (newPassword.length < 4) {
          return res.status(400).json({ error: "New password must be at least 4 characters." });
        }
        if (!currentPassword) {
          return res.status(400).json({ error: "Current password is required to set a new password." });
        }
        const { rows: pwRows } = await queryFn("SELECT password_hash FROM users WHERE id = $1", [req.user.id]);
        const valid = pwRows[0] && (await bcrypt.compare(currentPassword, pwRows[0].password_hash));
        if (!valid) {
          return res.status(401).json({ error: "Current password is incorrect." });
        }
        const newHash = await bcrypt.hash(newPassword, 10);
        const { rows } = await queryFn(
          `UPDATE users
           SET display_name = $1,
               badge_color = $2,
               github_username = $3,
               password_hash = $4,
               token_version = token_version + 1
           WHERE id = $5
           RETURNING id, username, display_name, role, badge_color,
                     COALESCE(github_username, '') AS github_username,
                     token_version, is_active`,
          [displayName.slice(0, 40), badgeColor, nextGitHubUsername, newHash, req.user.id]
        );
        const updated = rows[0];
        const freshToken = jwt.sign(
          { userId: updated.id, tv: Number(updated.token_version) || 0 },
          getJwtSecret(),
          { expiresIn: "7d" }
        );
        res.cookie(COOKIE_NAME, freshToken, getCookieOptions());
        return res.json({
          user: {
            id: updated.id,
            username: updated.username,
            display_name: updated.display_name,
            role: updated.role,
            badge_color: updated.badge_color,
            github_username: updated.github_username,
            is_active: updated.is_active
          }
        });
      }

      const { rows } = await queryFn(
        `UPDATE users
         SET display_name = $1, badge_color = $2, github_username = $3
         WHERE id = $4
         RETURNING id, username, display_name, role, badge_color,
                   COALESCE(github_username, '') AS github_username, is_active`,
        [displayName.slice(0, 40), badgeColor, nextGitHubUsername, req.user.id]
      );

      res.json({ user: rows[0] });
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({ error: "That GitHub username is already linked to another teammate." });
      }
      console.error("Update profile error:", err);
      res.status(500).json({ error: "Failed to update profile." });
    }
  });

  return router;
}

export default createAuthRouter();
