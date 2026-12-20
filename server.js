import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";
import "dotenv/config";
import { initDatabase } from "./db/init.js";
import { requireSameOriginCsrf } from "./middleware/auth.js";
import authRoutes from "./routes/auth.js";
import userRoutes from "./routes/users.js";
import boardRoutes from "./routes/board.js";
import leaderboardRoutes, { publicLeaderboardRouter } from "./routes/leaderboard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});
app.use(express.json());
app.use(cookieParser());
app.use("/api", requireSameOriginCsrf);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, version: "v1.2.0" });
});

app.get(["/ping", "/api/ping"], (_req, res) => {
  res.status(200).json({ ok: true, status: "awake", timestamp: new Date().toISOString() });
});

app.use("/api/public", publicLeaderboardRouter);
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api", boardRoutes);
app.use("/api", leaderboardRoutes);

const distDir = path.join(__dirname, "dist");
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(distDir, "index.html"));
  });
}

const KEEP_AWAKE_INTERVAL_MS = 14 * 60 * 1000;

function resolveKeepAwakeUrl() {
  const raw = (process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL || "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/\/+$/, "");
  if (/\/(ping|api\/ping|api\/health)$/.test(normalized)) {
    return normalized;
  }
  return `${normalized}/ping`;
}

function startKeepAwakePing() {
  const targetUrl = resolveKeepAwakeUrl();
  if (!targetUrl) return;

  const ping = async () => {
    try {
      const res = await fetch(targetUrl, {
        method: "GET",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        console.warn(`Keep-awake ping returned ${res.status} from ${targetUrl}`);
      }
    } catch (err) {
      console.warn(`Keep-awake ping failed for ${targetUrl}:`, err.message);
    }
  };

  console.log(`Keep-awake ping enabled: ${targetUrl} every 14m`);
  setInterval(ping, KEEP_AWAKE_INTERVAL_MS).unref();
}

async function start() {
  if (!process.env.DATABASE_URL) {
    console.error("ERROR: DATABASE_URL is not set. Copy .env.example to .env and configure PostgreSQL.");
    process.exit(1);
  }

  if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16)) {
    console.error("ERROR: JWT_SECRET must be set to at least 16 characters in production.");
    process.exit(1);
  }
  await initDatabase();
  app.listen(PORT, () => {
    console.log(`GoodOld Kanban server listening on port ${PORT}`);
    startKeepAwakePing();
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
