import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { requireSameOriginCsrf } from "../middleware/auth.js";

function startServer() {
  const app = express();
  app.use(express.json());
  app.use("/api", requireSameOriginCsrf);
  app.get("/api/ping", (_req, res) => res.json({ ok: true }));
  app.post("/api/action", (_req, res) => res.json({ ok: true }));
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise((res) => server.close(res))
      });
    });
  });
}

test("requireSameOriginCsrf blocks form CSRF and cross-origin POSTs while allowing JSON / custom-header requests", async () => {
  const srv = await startServer();
  try {
    // GET allowed
    const getRes = await fetch(`${srv.baseUrl}/api/ping`);
    assert.equal(getRes.status, 200);

    // Cross-origin POST blocked
    const crossOrigin = await fetch(`${srv.baseUrl}/api/action`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example.com",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({})
    });
    assert.equal(crossOrigin.status, 403);

    // Form POST without JSON or custom header blocked
    const formPost = await fetch(`${srv.baseUrl}/api/action`, {
      method: "POST",
      headers: {
        Origin: srv.baseUrl,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: "a=1"
    });
    assert.equal(formPost.status, 403);

    // Same-origin JSON POST with custom header allowed
    const validPost = await fetch(`${srv.baseUrl}/api/action`, {
      method: "POST",
      headers: {
        Origin: srv.baseUrl,
        "Content-Type": "application/json",
        "X-Requested-With": "GoodOldKanBan"
      },
      body: JSON.stringify({})
    });
    assert.equal(validPost.status, 200);
  } finally {
    await srv.close();
  }
});
