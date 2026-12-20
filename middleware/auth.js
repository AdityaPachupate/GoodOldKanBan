import jwt from "jsonwebtoken";
import { query } from "../db/pool.js";

export const COOKIE_NAME = "gok_token";

export function getCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  };
}

export function getJwtSecret() {
  if (process.env.JWT_SECRET) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set in production.");
  }
  return "dev-insecure-secret-change-me";
}

function isAllowedOrigin(originStr, req) {
  let parsed;
  try {
    parsed = new URL(originStr);
  } catch {
    return false;
  }

  const reqHost = (req.get("host") || "").toLowerCase();
  if (reqHost && parsed.host.toLowerCase() === reqHost) {
    return true;
  }

  const externalRaw = (process.env.RENDER_EXTERNAL_URL || "").trim();
  if (externalRaw) {
    try {
      if (parsed.origin === new URL(externalRaw).origin) {
        return true;
      }
    } catch {
      // ignore invalid env URL
    }
  }

  if (process.env.NODE_ENV !== "production") {
    if (
      parsed.origin === "http://localhost:5173" ||
      parsed.origin === "http://127.0.0.1:5173"
    ) {
      return true;
    }
  }

  return false;
}

export function requireSameOriginCsrf(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  const origin = req.get("origin");
  if (origin && !isAllowedOrigin(origin, req)) {
    return res.status(403).json({ error: "Cross-origin request blocked." });
  }

  if (!origin) {
    const referer = req.get("referer");
    if (referer && !isAllowedOrigin(referer, req)) {
      return res.status(403).json({ error: "Cross-origin request blocked." });
    }
  }

  const hasCustomHeader = req.get("x-requested-with") === "GoodOldKanBan";
  const isJson = Boolean(req.is("application/json"));
  if (!hasCustomHeader && !isJson) {
    return res.status(403).json({ error: "Invalid request content type or CSRF header missing." });
  }

  next();
}

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const payload = jwt.verify(token, getJwtSecret());
    const { rows } = await query(
      `SELECT id, username, display_name, role, badge_color,
              COALESCE(github_username, '') AS github_username,
              token_version, is_active
       FROM users
       WHERE id = $1`,
      [payload.userId]
    );

    const user = rows[0];
    if (
      !user ||
      !user.is_active ||
      payload.tv === undefined ||
      Number(payload.tv) !== Number(user.token_version)
    ) {
      res.clearCookie(COOKIE_NAME, getCookieOptions());
      return res.status(401).json({ error: "Session is invalid or expired." });
    }

    req.user = {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      role: user.role,
      badge_color: user.badge_color,
      github_username: user.github_username
    };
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
