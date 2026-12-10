import pg from "pg";

const { Pool } = pg;

function createPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is not set.");
  }

  const useSsl =
    process.env.NODE_ENV === "production" ||
    connectionString.includes("render.com") ||
    connectionString.includes("sslmode=require");

  return new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
}

let poolInstance = null;

export function getPool() {
  if (!poolInstance) {
    poolInstance = createPool();
    poolInstance.on("error", (err) => {
      console.error("Unexpected idle PostgreSQL client error (handled):", err.message);
    });
  }
  return poolInstance;
}

export async function query(text, params) {
  return getPool().query(text, params);
}
