import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createAuthRouter } from "../routes/auth.js";

function startTestServer({ authRouter }) {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((res) => server.close(res))
      });
    });
  });
}

function createDefaultUsers() {
  return [
    {
      id: 1,
      username: "aditya",
      display_name: "Aditya",
      role: "admin",
      badge_color: "#ffddaa",
      github_username: "AdityaPachupate",
      is_active: true
    },
    {
      id: 2,
      username: "rahul",
      display_name: "Rahul",
      role: "member",
      badge_color: "#cce0ff",
      github_username: "",
      is_active: true
    },
    {
      id: 3,
      username: "neha",
      display_name: "Neha",
      role: "member",
      badge_color: "#ccffcc",
      github_username: "NehaCodes",
      is_active: true
    }
  ];
}

async function withAuthHarness({ users = createDefaultUsers(), initialUserId = 2, onUpdateUser = null } = {}, fn) {
  const userRows = users.map((u) => ({ ...u }));
  let currentUserId = initialUserId;
  const queryLog = [];

  const queryFn = async (sql, params = []) => {
    queryLog.push({ sql, params });

    if (sql.includes("SELECT id, username FROM users") && sql.includes("LOWER(github_username) = LOWER($1)")) {
      const [candidate, selfId] = params;
      const match = userRows.find(
        (u) => (u.github_username || "").toLowerCase() === String(candidate || "").toLowerCase() && u.id !== selfId
      );
      return { rows: match ? [{ id: match.id, username: match.username }] : [] };
    }

    if (sql.includes("UPDATE users") && sql.includes("SET display_name = $1, badge_color = $2, github_username = $3")) {
      if (onUpdateUser) {
        onUpdateUser({ sql, params, userRows });
      }
      const [displayName, badgeColor, githubUsername, userId] = params;
      const target = userRows.find((u) => u.id === userId);
      if (!target) {
        return { rows: [] };
      }
      target.display_name = displayName;
      target.badge_color = badgeColor;
      target.github_username = githubUsername;
      return {
        rows: [
          {
            id: target.id,
            username: target.username,
            display_name: target.display_name,
            role: target.role,
            badge_color: target.badge_color,
            github_username: target.github_username || "",
            is_active: target.is_active
          }
        ]
      };
    }

    throw new Error(`Unexpected SQL: ${sql}`);
  };

  const authMiddleware = (req, _res, next) => {
    const active = userRows.find((u) => u.id === currentUserId);
    req.user = active ? { ...active } : null;
    next();
  };

  const srv = await startTestServer({
    authRouter: createAuthRouter({ queryFn, authMiddleware })
  });

  const patchProfile = async (payload) => {
    const res = await fetch(`${srv.baseUrl}/api/auth/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    await fn({
      baseUrl: srv.baseUrl,
      users: userRows,
      queryLog,
      setCurrentUserId: (id) => {
        currentUserId = id;
      },
      patchProfile
    });
  } finally {
    await srv.close();
  }
}

test("non-admin member can link an unclaimed github_username with @handle and URL normalization", async () => {
  await withAuthHarness({ initialUserId: 2 }, async ({ users, setCurrentUserId, patchProfile }) => {
    // Plain unclaimed handle
    const plain = await patchProfile({ github_username: "rahul-dev" });
    assert.equal(plain.status, 200);
    assert.equal(plain.body.user.role, "member");
    assert.equal(plain.body.user.github_username, "rahul-dev");

    // @handle normalization
    const withAt = await patchProfile({ github_username: "@rahul-at" });
    assert.equal(withAt.status, 200);
    assert.equal(withAt.body.user.github_username, "rahul-at");

    // Full GitHub URL normalization (including trailing path/query and preserving case)
    const withUrl = await patchProfile({ github_username: "https://github.com/RahulGitHub/repos?tab=overview" });
    assert.equal(withUrl.status, 200);
    assert.equal(withUrl.body.user.github_username, "RahulGitHub");

    // Member can update their own handle casing without colliding with themselves
    const reCase = await patchProfile({ github_username: "@rahulgithub" });
    assert.equal(reCase.status, 200);
    assert.equal(reCase.body.user.github_username, "rahulgithub");

    // Updating display_name while omitting github_username preserves the linked handle
    const displayOnly = await patchProfile({ display_name: "Rahul K" });
    assert.equal(displayOnly.status, 200);
    assert.equal(displayOnly.body.user.display_name, "Rahul K");
    assert.equal(displayOnly.body.user.github_username, "rahulgithub");
    assert.equal(users.find((u) => u.id === 2).github_username, "rahulgithub");

    // Unrelated user (Neha) remains unaffected
    setCurrentUserId(3);
    assert.equal(users.find((u) => u.id === 3).github_username, "NehaCodes");
  });
});

test("non-admin member can unlink github_username and re-link another unclaimed handle", async () => {
  await withAuthHarness({ initialUserId: 2 }, async ({ users, queryLog, setCurrentUserId, patchProfile }) => {
    const first = await patchProfile({ github_username: "rahul-first" });
    assert.equal(first.status, 200);
    assert.equal(first.body.user.github_username, "rahul-first");

    // Unlink with empty string
    const queryCountBeforeUnlink = queryLog.length;
    const unlinked = await patchProfile({ github_username: "" });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.user.github_username, "");
    assert.equal(users.find((u) => u.id === 2).github_username, "");

    // Unlinking skips duplicate check and only runs UPDATE
    const unlinkQueries = queryLog.slice(queryCountBeforeUnlink);
    assert.equal(unlinkQueries.length, 1);
    assert.match(unlinkQueries[0].sql, /^UPDATE users/i);

    // Re-link another unclaimed handle
    const relinked = await patchProfile({ github_username: "https://www.github.com/rahul-second/" });
    assert.equal(relinked.status, 200);
    assert.equal(relinked.body.user.github_username, "rahul-second");

    // Previously unlinked handle is now free for another teammate to claim
    setCurrentUserId(3);
    const nehaClaim = await patchProfile({ github_username: "rahul-first" });
    assert.equal(nehaClaim.status, 200);
    assert.equal(nehaClaim.body.user.github_username, "rahul-first");
  });
});

test("linking a GitHub handle claimed by another user returns 409 Conflict case-insensitively", async () => {
  await withAuthHarness({ initialUserId: 2 }, async ({ users, queryLog, patchProfile }) => {
    const variants = ["adityapachupate", "@AdityaPachupate", "https://github.com/ADITYAPACHUPATE"];

    for (const candidate of variants) {
      const queriesBefore = queryLog.length;
      const res = await patchProfile({ github_username: candidate });
      assert.equal(res.status, 409);
      assert.match(res.body.error, /already linked/i);
      assert.match(res.body.error, /@aditya/i);
      assert.match(res.body.error, /admin/i);

      // Should fail on duplicate check without running UPDATE
      const newQueries = queryLog.slice(queriesBefore);
      assert.equal(newQueries.length, 1);
      assert.match(newQueries[0].sql, /SELECT id, username FROM users/i);
      assert.equal(users.find((u) => u.id === 2).github_username, "");
    }
  });
});

test("database unique violation (23505) during profile update maps to 409 Conflict", async () => {
  await withAuthHarness(
    {
      initialUserId: 2,
      onUpdateUser: () => {
        const err = new Error("duplicate key value violates unique constraint");
        err.code = "23505";
        throw err;
      }
    },
    async ({ patchProfile }) => {
      const res = await patchProfile({ github_username: "race-condition-handle" });
      assert.equal(res.status, 409);
      assert.match(res.body.error, /already linked to another teammate/i);
    }
  );
});

test("invalid GitHub handles return 400 Bad Request without mutating user record", async () => {
  await withAuthHarness({ initialUserId: 2 }, async ({ users, queryLog, patchProfile }) => {
    // Seed an existing valid handle first to confirm invalid updates don't overwrite it
    const initial = await patchProfile({ github_username: "rahul-valid" });
    assert.equal(initial.status, 200);

    const invalidHandles = [
      "-bad-handle",
      "bad-handle-",
      "bad--handle",
      "bad_handle",
      "a".repeat(40),
      "https://gitlab.com/someone"
    ];

    for (const bad of invalidHandles) {
      const queriesBefore = queryLog.length;
      const res = await patchProfile({ github_username: bad });
      assert.equal(res.status, 400, `Expected 400 for invalid handle "${bad}"`);
      assert.match(res.body.error, /GitHub username must be 1-39/i);
      assert.equal(queryLog.length, queriesBefore, "No DB queries should run on invalid handle");
      assert.equal(users.find((u) => u.id === 2).github_username, "rahul-valid");
    }
  });
});

test("admin can update their own github_username and cannot collide with another teammate's handle", async () => {
  await withAuthHarness({ initialUserId: 1 }, async ({ users, patchProfile }) => {
    // Admin updates their own handle
    const updated = await patchProfile({ github_username: "@aditya-updated" });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.user.role, "admin");
    assert.equal(updated.body.user.github_username, "aditya-updated");
    assert.equal(users.find((u) => u.id === 1).github_username, "aditya-updated");

    // Admin cannot collide with a teammate's handle (case-insensitive)
    const collision = await patchProfile({ github_username: "nehacodes" });
    assert.equal(collision.status, 409);
    assert.match(collision.body.error, /already linked/i);
    assert.match(collision.body.error, /@neha/i);
    assert.equal(users.find((u) => u.id === 1).github_username, "aditya-updated");

    // Admin can unlink their own handle
    const unlinked = await patchProfile({ github_username: "" });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.user.github_username, "");
  });
});
