import jwt from "jsonwebtoken";
import { query } from "../db/pool.js";

export const COOKIE_NAME = "gok_token";

export function getJwtSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set in production.");
  }
  return "dev-insecure-secret-change-me";
}

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const payload = jwt.verify(token, getJwtSecret());
    const { rows } = await query(
      `SELECT id, username, display_name, role, badge_color, is_active
       FROM users
       WHERE id = $1`,
      [payload.userId]
    );

    const user = rows[0];
    if (!user || !user.is_active) {
      res.clearCookie(COOKIE_NAME);
      return res.status(401).json({ error: "Account is inactive or not found." });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired session." });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ error: "Admin access required." });
  }
  next();
}
