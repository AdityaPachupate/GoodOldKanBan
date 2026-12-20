import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  createLeaderboardRouter,
  createPublicLeaderboardRouter,
  fetchBoardLeaders
} from "../routes/leaderboard.js";
import { GitHubApiError } from "../services/github.js";

function startTestServer({ teamRouter, publicRouter }) {
  const app = express();
  app.use(express.json());
  app.use("/api/public", publicRouter);
  app.use("/api", teamRouter);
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

test("leaderboard defaults to public, supports teammate repo requests with admin approval, and enforces redaction", async () => {
  const boardState = {
    id: 1,
    title: "GoodOld Kanban",
    wip_limit: 3,
    github_repo: "",
    github_branch: "",
    github_stats: null,
    github_synced_at: null,
    github_config_version: 0,
    leaderboard_public: true
  };

  let nextReqId = 1;
  const repoRequests = [];
  let currentUser = { id: 2, username: "rahul", role: "member" };

  const queryFn = async (sql, params = []) => {
    if (sql.includes("FROM boards")) {
      return { rows: [{ ...boardState }] };
    }
    if (sql.includes("FROM github_repo_requests r")) {
      return {
        rows: repoRequests
          .filter((r) => r.status === "pending")
          .map((r) => ({
            id: r.id,
            repo_url: r.repo_url,
            branch: r.branch,
            status: r.status,
            requested_at: r.requested_at,
            req_user_id: r.requested_by,
            req_username: r.requested_by === 2 ? "rahul" : "aditya",
            req_display_name: r.requested_by === 2 ? "Rahul" : "Aditya",
            req_badge_color: "#cce0ff"
          }))
      };
    }
    if (sql.includes("FROM github_repo_requests") && sql.includes("LOWER(repo_url)")) {
      const match = repoRequests.filter(
        (r) => r.status === "pending" && r.repo_url.toLowerCase() === params[1].toLowerCase() && r.branch === params[2]
      );
      return { rows: match };
    }
    if (sql.includes("COUNT(*)::int AS cnt FROM github_repo_requests")) {
      return { rows: [{ cnt: repoRequests.filter((r) => r.status === "pending").length }] };
    }
    if (sql.includes("INSERT INTO github_repo_requests")) {
      const row = {
        id: nextReqId++,
        board_id: params[0],
        repo_url: params[1],
        branch: params[2],
        status: "pending",
        requested_by: params[3],
        requested_at: new Date().toISOString()
      };
      repoRequests.push(row);
      return { rows: [{ id: row.id }] };
    }
    if (sql.includes("SELECT id, repo_url, branch, status") && sql.includes("FROM github_repo_requests")) {
      const found = repoRequests.find((r) => r.id === params[0]);
      return { rows: found ? [found] : [] };
    }
    if (sql.includes("SELECT id, requested_by, status") && sql.includes("FROM github_repo_requests")) {
      const found = repoRequests.find((r) => r.id === params[0]);
      return { rows: found ? [found] : [] };
    }
    if (sql.includes("UPDATE github_repo_requests") && sql.includes("status = 'approved'")) {
      const found = repoRequests.find((r) => r.id === params[1] && r.status === "pending");
      if (found) found.status = "approved";
      return { rows: found ? [found] : [] };
    }
    if (sql.includes("UPDATE github_repo_requests") && sql.includes("status = 'rejected'")) {
      const found = repoRequests.find((r) => r.id === params[2] && r.status === "pending");
      if (found) found.status = "rejected";
      return { rows: found ? [{ id: found.id }] : [] };
    }
    if (sql.includes("DELETE FROM github_repo_requests")) {
      const idx = repoRequests.findIndex((r) => r.id === params[0]);
      if (idx >= 0) repoRequests.splice(idx, 1);
      return { rows: [] };
    }
    if (sql.includes("WITH completed_raw AS")) {
      assert.equal(params[0], 1);
      // Attribution must rely strictly on card assignees and done subtask workers, never fallback completed_by
      assert.match(sql, /subtask_worker_rows AS/i);
      assert.match(sql, /credit_share/i);
      assert.doesNotMatch(sql, /fallback_user_id/i);
      return {
        rows: [
          {
            teammates: [
              {
                id: 1,
                username: "aditya",
                display_name: "Aditya",
                badge_color: "#ffddaa",
                role: "admin",
                is_active: true,
                github_username: "AdityaPachupate",
                completed_all: 6.5,
                completed_30d: 4.5,
                completed_7d: 2,
                participated_all: 7,
                participated_30d: 5,
                participated_7d: 2,
                shared_all: 1,
                valuable_all: 5.5,
                valuable_30d: 3.5,
                valuable_7d: 2,
                low_signal_all: 1,
                low_signal_30d: 1,
                low_signal_7d: 0,
                quality_points_all: 22.5,
                quality_points_30d: 15.5,
                quality_points_7d: 8,
                active_assigned: 2,
                subtasks_done: 4,
                last_completed_at: "2026-12-20T10:00:00.000Z"
              }
            ],
            summary: {
              total_completed_all: 7,
              total_completed_30d: 5,
              total_completed_7d: 2,
              total_valuable_all: 6,
              total_valuable_30d: 4,
              total_valuable_7d: 2,
              total_low_signal_all: 1,
              total_low_signal_30d: 1,
              total_low_signal_7d: 0,
              unattributed_completed_all: 0,
              unattributed_completed_30d: 0,
              unattributed_completed_7d: 0
            },
            recent_completed: [
              {
                id: "task_1",
                title: "Build auth",
                effective_quality: "valuable",
                quality_points: 5,
                quality_reason: "P1 + 1 subtask(s)",
                marked_complete_by: { id: 2, username: "rahul", display_name: "Rahul" },
                credited_users: [
                  { id: 1, username: "aditya", display_name: "Aditya", share_pct: 50, done_subtasks: 1 },
                  { id: 3, username: "neha", display_name: "Neha", share_pct: 50, done_subtasks: 2 }
                ]
              }
            ]
          }
        ]
      };
    }
    if (sql.includes("SET leaderboard_public = $1")) {
      boardState.leaderboard_public = Boolean(params[0]);
      return { rows: [{ leaderboard_public: boardState.leaderboard_public }] };
    }
    if (sql.includes("UPDATE boards") && sql.includes("github_stats = NULL")) {
      if (Number(boardState.github_config_version) !== Number(params[1])) return { rows: [] };
      boardState.github_repo = "";
      boardState.github_branch = "";
      boardState.github_stats = null;
      boardState.github_synced_at = null;
      boardState.github_config_version += 1;
      return { rows: [{ ...boardState }] };
    }
    if (sql.includes("UPDATE boards") && sql.includes("github_repo = $1")) {
      if (Number(boardState.github_config_version) !== Number(params[4])) return { rows: [] };
      boardState.github_repo = params[0];
      boardState.github_branch = params[1];
      boardState.github_stats = JSON.parse(params[2]);
      boardState.github_synced_at = new Date().toISOString();
      boardState.github_config_version += 1;
      return { rows: [{ ...boardState }] };
    }
    if (sql.includes("UPDATE boards") && sql.includes("SET github_stats = $1::jsonb")) {
      if (
        boardState.github_repo !== params[2] ||
        boardState.github_branch !== params[3] ||
        Number(boardState.github_config_version) !== Number(params[4])
      ) {
        return { rows: [] };
      }
      boardState.github_stats = JSON.parse(params[0]);
      boardState.github_synced_at = new Date().toISOString();
      return { rows: [{ ...boardState }] };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  };

  let syncCalls = 0;
  const fetchStatsFn = async ({ owner, repo, branch }) => {
    syncCalls += 1;
    if (owner === "bad" && repo === "private") {
      throw new GitHubApiError("Not found", 404);
    }
    return {
      repo: {
        full_name: `${owner}/${repo}`,
        html_url: `https://github.com/${owner}/${repo}`,
        is_private: owner === "secret",
        default_branch: "main",
        tracked_branch: branch || "main",
        stargazers_count: 5
      },
      contributors: [
        {
          key: "user:adityapachupate",
          login: "AdityaPachupate",
          name: "Aditya",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
          html_url: "https://github.com/AdityaPachupate",
          commits: 10 + syncCalls,
          commits_30d: 10,
          commits_7d: 3,
          valuable_commits: 9,
          low_signal_commits: 1,
          merged_prs: 2,
          active_days_30d: 4,
          quality_score_all: 45,
          is_bot: false,
          last_commit_message: "sensitive commit title"
        }
      ],
      recent_commits: [
        { sha: "1234567", message: "internal secret message", author_login: "AdityaPachupate", quality: "valuable" }
      ],
      commit_details_cache: { fullsha1: { code_additions: 10, code_deletions: 2 } },
      total_commits: 10 + syncCalls,
      total_commits_human: 10 + syncCalls
    };
  };

  const authMiddleware = (req, _res, next) => {
    req.user = currentUser;
    next();
  };
  const adminMiddleware = (req, res, next) => {
    if (req.user?.role !== "admin") {
      return res.status(403).json({ error: "Admin access required." });
    }
    next();
  };

  const srv = await startTestServer({
    teamRouter: createLeaderboardRouter({
      queryFn,
      fetchStatsFn,
      authMiddleware,
      adminMiddleware,
      syncCooldownMs: 15_000
    }),
    publicRouter: createPublicLeaderboardRouter({ queryFn })
  });

  try {
    // 1. Public leaderboard is visible to all by default (with redacted DTO)
    const statusDefault = await fetch(`${srv.baseUrl}/api/public/leaderboard/status`);
    assert.equal(statusDefault.status, 200);
    assert.equal((await statusDefault.json()).enabled, true);

    const pubRes = await fetch(`${srv.baseUrl}/api/public/leaderboard`);
    assert.equal(pubRes.status, 200);
    const pubJson = await pubRes.json();
    const pubTm = pubJson.tickets.teammates[0];
    assert.equal(pubTm.display_name, "Aditya");
    assert.equal(pubTm.quality_points_all, 22.5);
    assert.equal(pubTm.participated_all, 7);
    assert.equal(pubTm.shared_all, 1);
    assert.equal("username" in pubTm, false);
    assert.equal("recent_completed" in pubJson.tickets, false);

    // 2. Member can submit a GitHub repo request (does NOT activate until admin approves)
    const reqRes = await fetch(`${srv.baseUrl}/api/leaderboard/github/requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl: "https://github.com/AdityaPachupate/GoodOldKanBan" })
    });
    assert.equal(reqRes.status, 201);
    const reqJson = await reqRes.json();
    assert.equal(reqJson.pending_requests.length, 1);
    assert.equal(boardState.github_repo, "");

    // Member CANNOT self-approve or directly set repo
    const memberApprove = await fetch(
      `${srv.baseUrl}/api/leaderboard/github/requests/${reqJson.requestId}/approve`,
      { method: "POST" }
    );
    assert.equal(memberApprove.status, 403);

    const memberDirect = await fetch(`${srv.baseUrl}/api/leaderboard/github`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl: "https://github.com/AdityaPachupate/GoodOldKanBan" })
    });
    assert.equal(memberDirect.status, 403);

    // 3. Switch to admin -> approve & sync request
    currentUser = { id: 1, username: "aditya", role: "admin" };
    const approveRes = await fetch(
      `${srv.baseUrl}/api/leaderboard/github/requests/${reqJson.requestId}/approve`,
      { method: "POST" }
    );
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.github.repo_url, "https://github.com/AdityaPachupate/GoodOldKanBan");
    assert.equal(approved.pending_requests.length, 0);
    assert.equal("commit_details_cache" in approved.github.stats, false);

    // 4. Team leaderboard returns quality signals & audit list; sync hits 15s cooldown
    const lbRes = await fetch(`${srv.baseUrl}/api/leaderboard`);
    assert.equal(lbRes.status, 200);
    const lbData = await lbRes.json();
    assert.equal(lbData.tickets.recent_completed[0].effective_quality, "valuable");
    assert.equal(lbData.tickets.recent_completed[0].credited_users.length, 2);
    assert.equal(lbData.tickets.recent_completed[0].marked_complete_by.username, "rahul");

    const syncRes = await fetch(`${srv.baseUrl}/api/leaderboard/github/sync`, { method: "POST" });
    assert.equal(syncRes.status, 200);
    assert.equal((await syncRes.json()).cached, true);

    // 5. Private repo is hidden on public view
    await fetch(`${srv.baseUrl}/api/leaderboard/github`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl: "secret/private-repo" })
    });
    const pubPrivate = await fetch(`${srv.baseUrl}/api/public/leaderboard`);
    const pubPrivateData = await pubPrivate.json();
    assert.equal(pubPrivateData.github.stats.hidden_private, true);

    // 6. Admin can toggle public visibility off -> hides boardTitle on status and returns 403 on public endpoint
    const visOff = await fetch(`${srv.baseUrl}/api/leaderboard/visibility`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ leaderboard_public: false })
    });
    assert.equal(visOff.status, 200);
    const statusOff = await (await fetch(`${srv.baseUrl}/api/public/leaderboard/status`)).json();
    assert.equal(statusOff.enabled, false);
    assert.equal("boardTitle" in statusOff, false);
    assert.equal((await fetch(`${srv.baseUrl}/api/public/leaderboard`)).status, 403);
  } finally {
    await srv.close();
  }
});

test("fetchBoardLeaders returns tied #1 ticket leaders and human commit leaders with display names", async () => {
  const mockQuery = async () => ({
    rows: [
      {
        teammates: [
          {
            id: 1,
            username: "aditya",
            display_name: "Aditya",
            badge_color: "#ffddaa",
            github_username: "aditya-gh",
            completed_all: 4,
            quality_points_all: 12
          },
          {
            id: 2,
            username: "neha",
            display_name: "Neha",
            badge_color: "#ccffcc",
            github_username: "",
            completed_all: 3,
            quality_points_all: 12
          },
          {
            id: 3,
            username: "rahul",
            display_name: "Rahul",
            badge_color: "#cce0ff",
            github_username: "rahul-dev",
            completed_all: 2,
            quality_points_all: 6
          }
        ],
        summary: {}
      }
    ]
  });

  const boardWithTie = {
    id: 1,
    github_stats: {
      contributors: [
        { key: "bot:dependabot", login: "dependabot[bot]", name: "Dependabot", is_bot: true, commits: 50, quality_score_all: 99 },
        { key: "user:aditya-gh", login: "aditya-gh", name: "Aditya P", commits: 8, quality_score_all: 20 },
        { key: "user:rahul-dev", login: "rahul-dev", name: "Rahul Dev", commits: 12, quality_score_all: 35 }
      ]
    }
  };

  const leaders = await fetchBoardLeaders(mockQuery, boardWithTie);
  assert.deepEqual(
    leaders.tickets.map((t) => [t.display_name, t.score]),
    [["Aditya", 12], ["Neha", 12]]
  );
  assert.equal(leaders.commits.length, 1);
  assert.equal(leaders.commits[0].display_name, "Rahul");
  assert.equal(leaders.commits[0].badge_color, "#cce0ff");
  assert.equal(leaders.commits[0].score, 35);

  const zeroQuery = async () => ({
    rows: [{ teammates: [{ id: 1, username: "a", display_name: "A", quality_points_all: 0 }], summary: {} }]
  });
  const emptyLeaders = await fetchBoardLeaders(zeroQuery, { id: 1, github_stats: null });
  assert.deepEqual(emptyLeaders, { tickets: [], commits: [] });
});
