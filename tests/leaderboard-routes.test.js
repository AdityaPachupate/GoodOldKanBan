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

function makeGitHubStatsFixture({
  commits = 10,
  qualityScoreAll = 45,
  cursor = "cursor-1",
  syncWarning = "Partial commit history due to GitHub rate limit."
} = {}) {
  return {
    repo: {
      full_name: "AdityaPachupate/GoodOldKanBan",
      html_url: "https://github.com/AdityaPachupate/GoodOldKanBan",
      is_private: false,
      default_branch: "main",
      tracked_branch: "main",
      stargazers_count: 12
    },
    contributors: [
      {
        key: "user:adityapachupate",
        login: "AdityaPachupate",
        name: "Aditya",
        avatar_url: "https://avatars.githubusercontent.com/u/1",
        html_url: "https://github.com/AdityaPachupate",
        type: "User",
        is_bot: false,
        commits,
        commits_30d: commits,
        commits_7d: 3,
        valuable_commits: commits - 1,
        valuable_commits_30d: commits - 1,
        valuable_commits_7d: 3,
        low_signal_commits: 1,
        low_signal_commits_30d: 1,
        low_signal_commits_7d: 0,
        merged_prs: 2,
        merged_prs_30d: 2,
        merged_prs_7d: 1,
        active_days_30d: 4,
        active_days_7d: 2,
        code_additions: 120,
        code_deletions: 30,
        quality_score_all: qualityScoreAll,
        quality_score_30d: qualityScoreAll,
        quality_score_7d: 18,
        last_commit_message: "sensitive commit message"
      }
    ],
    recent_commits: [
      {
        sha: "abc1234",
        message: "internal commit message",
        author_login: "AdityaPachupate",
        quality: "valuable"
      }
    ],
    commit_details_cache: {
      abc1234def567890: { code_additions: 120, code_deletions: 30, is_low_signal: false }
    },
    _meta: {
      schema_version: 3,
      cursor
    },
    sync_warning: syncWarning,
    total_commits: commits,
    total_commits_human: commits,
    contributors_truncated: false,
    commits_window_capped: false,
    branch_commits_capped: false
  };
}

function createMockBoardServer({
  boardOverrides = {},
  snapshotRow = { teammates: [], summary: {}, recent_completed: [] },
  fetchStatsFn = async () => makeGitHubStatsFixture(),
  syncCooldownMs = 15_000,
  onSnapshotSql
} = {}) {
  const boardState = {
    id: 1,
    title: "GoodOld Kanban",
    wip_limit: 3,
    github_repo: "",
    github_branch: "",
    github_stats: null,
    github_synced_at: null,
    github_config_version: 0,
    leaderboard_public: true,
    ...boardOverrides
  };

  const queryFn = async (sql, params = []) => {
    if (sql.includes("FROM boards")) {
      return { rows: [{ ...boardState }] };
    }
    if (sql.includes("FROM github_repo_requests r")) {
      return { rows: [] };
    }
    if (sql.includes("WITH completed_raw AS")) {
      if (onSnapshotSql) onSnapshotSql(sql, params);
      return { rows: [snapshotRow] };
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

  const authMiddleware = (req, _res, next) => {
    req.user = { id: 1, username: "aditya", role: "admin" };
    next();
  };
  const adminMiddleware = (req, res, next) => {
    if (req.user?.role !== "admin") {
      return res.status(403).json({ error: "Admin access required." });
    }
    next();
  };

  return {
    boardState,
    start: () =>
      startTestServer({
        teamRouter: createLeaderboardRouter({
          queryFn,
          fetchStatsFn,
          authMiddleware,
          adminMiddleware,
          syncCooldownMs
        }),
        publicRouter: createPublicLeaderboardRouter({ queryFn })
      })
  };
}

test("propagates shared_30d and shared_7d on team and public leaderboards and normalizes 3-way credited_users share_pct", async () => {
  let capturedSnapshotSql = "";
  const snapshotRow = {
    teammates: [
      {
        id: 1,
        username: "aditya",
        display_name: "Aditya",
        badge_color: "#ffddaa",
        role: "admin",
        is_active: true,
        github_username: "AdityaPachupate",
        completed_all: 6,
        completed_30d: 4,
        completed_7d: 2,
        participated_all: 7,
        participated_30d: 5,
        participated_7d: 3,
        shared_all: 3,
        shared_30d: 2,
        shared_7d: 1,
        valuable_all: 5,
        valuable_30d: 3,
        valuable_7d: 2,
        low_signal_all: 1,
        low_signal_30d: 1,
        low_signal_7d: 0,
        quality_points_all: 20,
        quality_points_30d: 14,
        quality_points_7d: 8,
        active_assigned: 1,
        subtasks_done: 3,
        last_completed_at: "2026-12-20T10:00:00.000Z"
      },
      {
        id: 2,
        username: "neha",
        display_name: "Neha",
        badge_color: "#ccffcc",
        role: "member",
        is_active: true,
        github_username: "",
        completed_all: 3,
        completed_30d: 2,
        completed_7d: 0,
        participated_all: 4,
        participated_30d: 2,
        participated_7d: 0,
        shared_all: 2,
        shared_30d: 1,
        shared_7d: 0,
        valuable_all: 3,
        valuable_30d: 2,
        valuable_7d: 0,
        low_signal_all: 0,
        low_signal_30d: 0,
        low_signal_7d: 0,
        quality_points_all: 12,
        quality_points_30d: 8,
        quality_points_7d: 0,
        active_assigned: 0,
        subtasks_done: 1,
        last_completed_at: "2026-12-05T10:00:00.000Z"
      }
    ],
    summary: {
      total_completed_all: 9,
      total_completed_30d: 6,
      total_completed_7d: 2,
      total_valuable_all: 8,
      total_valuable_30d: 5,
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
        id: 101,
        title: "Ship 3-way collaborative endpoint",
        effective_quality: "valuable",
        quality_points: 5,
        quality_reason: "P1",
        marked_complete_by: { id: 1, username: "aditya", display_name: "Aditya" },
        credited_users: [
          {
            id: 1,
            username: "aditya",
            display_name: "Aditya",
            badge_color: "#ffddaa",
            share_pct: 33,
            exact_share: 1 / 3,
            done_subtasks: 0,
            is_card_assignee: true
          },
          {
            id: 2,
            username: "neha",
            display_name: "Neha",
            badge_color: "#ccffcc",
            share_pct: 33,
            exact_share: 1 / 3,
            done_subtasks: 0,
            is_card_assignee: true
          },
          {
            id: 3,
            username: "rahul",
            display_name: "Rahul",
            badge_color: "#cce0ff",
            share_pct: 33,
            exact_share: 1 / 3,
            done_subtasks: 0,
            is_card_assignee: true
          }
        ]
      }
    ]
  };

  const harness = createMockBoardServer({
    snapshotRow,
    onSnapshotSql: (sql) => {
      capturedSnapshotSql = sql;
    }
  });
  const srv = await harness.start();

  try {
    const teamRes = await fetch(`${srv.baseUrl}/api/leaderboard`);
    assert.equal(teamRes.status, 200);
    const teamData = await teamRes.json();

    assert.match(capturedSnapshotSql, /\bshared_30d\b/i);
    assert.match(capturedSnapshotSql, /\bshared_7d\b/i);

    assert.equal(teamData.tickets.teammates[0].shared_all, 3);
    assert.equal(teamData.tickets.teammates[0].shared_30d, 2);
    assert.equal(teamData.tickets.teammates[0].shared_7d, 1);
    assert.equal(teamData.tickets.teammates[1].shared_30d, 1);
    assert.equal(teamData.tickets.teammates[1].shared_7d, 0);

    const credited = teamData.tickets.recent_completed[0].credited_users;
    assert.equal(credited.length, 3);
    for (const contributor of credited) {
      assert.equal("exact_share" in contributor, false);
    }
    assert.deepEqual(
      credited.map((c) => c.share_pct),
      [34, 33, 33]
    );
    assert.equal(
      credited.reduce((sum, c) => sum + c.share_pct, 0),
      100
    );

    const pubRes = await fetch(`${srv.baseUrl}/api/public/leaderboard`);
    assert.equal(pubRes.status, 200);
    const pubData = await pubRes.json();

    assert.equal(pubData.tickets.teammates[0].shared_all, 3);
    assert.equal(pubData.tickets.teammates[0].shared_30d, 2);
    assert.equal(pubData.tickets.teammates[0].shared_7d, 1);
    assert.equal(pubData.tickets.teammates[1].shared_30d, 1);
    assert.equal(pubData.tickets.teammates[1].shared_7d, 0);
    assert.equal("username" in pubData.tickets.teammates[0], false);
    assert.equal("recent_completed" in pubData.tickets, false);
  } finally {
    await srv.close();
  }
});

test("strips _meta and commit_details_cache on /api/leaderboard and strips _meta and sync_warning on /api/public/leaderboard", async () => {
  const harness = createMockBoardServer({
    boardOverrides: {
      github_repo: "https://github.com/AdityaPachupate/GoodOldKanBan",
      github_branch: "main",
      github_stats: makeGitHubStatsFixture({
        commits: 14,
        qualityScoreAll: 52,
        cursor: "secret-cursor",
        syncWarning: "Internal sync warning for team view only"
      }),
      github_synced_at: new Date().toISOString(),
      github_config_version: 2,
      leaderboard_public: true
    }
  });
  const srv = await harness.start();

  try {
    const teamRes = await fetch(`${srv.baseUrl}/api/leaderboard`);
    assert.equal(teamRes.status, 200);
    const teamData = await teamRes.json();

    assert.equal("_meta" in teamData.github.stats, false);
    assert.equal("commit_details_cache" in teamData.github.stats, false);
    assert.equal(teamData.github.stats.sync_warning, "Internal sync warning for team view only");
    assert.equal(teamData.github.stats.total_commits, 14);

    const pubRes = await fetch(`${srv.baseUrl}/api/public/leaderboard`);
    assert.equal(pubRes.status, 200);
    const pubData = await pubRes.json();

    assert.equal("_meta" in pubData.github.stats, false);
    assert.equal("commit_details_cache" in pubData.github.stats, false);
    assert.equal("sync_warning" in pubData.github.stats, false);
    assert.equal("recent_commits" in pubData.github.stats, false);
    assert.equal("last_commit_message" in pubData.github.stats.contributors[0], false);
    assert.equal(pubData.github.stats.total_commits, 14);
  } finally {
    await srv.close();
  }
});

test("POST /api/leaderboard/github/sync passes existingStats on re-sync and enforces manual vs 60s minimum auto cooldown", async () => {
  async function postSync(baseUrl, body) {
    const res = await fetch(`${baseUrl}/api/leaderboard/github/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  }

  async function withSyncServer({ syncCooldownMs = 15_000, syncedAgeMs = 20_000, initialStats, onFetch }, run) {
    const fetchCalls = [];
    const harness = createMockBoardServer({
      syncCooldownMs,
      boardOverrides: {
        github_repo: "https://github.com/AdityaPachupate/GoodOldKanBan",
        github_branch: "main",
        github_stats: initialStats,
        github_synced_at: new Date(Date.now() - syncedAgeMs).toISOString(),
        github_config_version: 1
      },
      fetchStatsFn: async (params) => {
        fetchCalls.push(params);
        return onFetch(fetchCalls.length, params);
      }
    });
    const srv = await harness.start();
    try {
      await run({ baseUrl: srv.baseUrl, fetchCalls, boardState: harness.boardState });
    } finally {
      await srv.close();
    }
  }

  // 1. Fresh router with 20s-old sync & 15s syncCooldownMs:
  //    { auto: true } hits 60s minimum cooldown -> cached: true without calling fetchStatsFn;
  //    { auto: false } exceeds 15s cooldown -> calls fetchStatsFn with existingStats and updates stats;
  //    immediate {} hits 15s manual cooldown -> cached: true;
  //    subsequent re-sync after cooldown passes updated stats as existingStats.
  {
    const initialStats = makeGitHubStatsFixture({ commits: 10, qualityScoreAll: 45, cursor: "cursor-1" });
    const updatedStats = makeGitHubStatsFixture({ commits: 18, qualityScoreAll: 62, cursor: "cursor-2" });
    const thirdStats = makeGitHubStatsFixture({ commits: 21, qualityScoreAll: 70, cursor: "cursor-3" });

    await withSyncServer(
      {
        syncCooldownMs: 15_000,
        syncedAgeMs: 20_000,
        initialStats,
        onFetch: (callNum) => (callNum === 1 ? updatedStats : thirdStats)
      },
      async ({ baseUrl, fetchCalls, boardState }) => {
        const autoRes = await postSync(baseUrl, { auto: true });
        assert.equal(autoRes.status, 200);
        assert.equal(autoRes.data.cached, true);
        assert.equal(fetchCalls.length, 0);
        assert.equal(autoRes.data.github.stats.total_commits, 10);

        const manualRes = await postSync(baseUrl, { auto: false });
        assert.equal(manualRes.status, 200);
        assert.equal("cached" in manualRes.data, false);
        assert.equal(fetchCalls.length, 1);
        assert.equal(fetchCalls[0].owner, "AdityaPachupate");
        assert.equal(fetchCalls[0].repo, "GoodOldKanBan");
        assert.equal(fetchCalls[0].branch, "main");
        assert.deepEqual(fetchCalls[0].existingStats, initialStats);
        assert.deepEqual(fetchCalls[0].existingDetailsCache, initialStats.commit_details_cache);
        assert.equal(manualRes.data.github.stats.total_commits, 18);
        assert.equal(manualRes.data.github.stats.contributors[0].quality_score_all, 62);
        assert.equal("_meta" in manualRes.data.github.stats, false);
        assert.equal("commit_details_cache" in manualRes.data.github.stats, false);

        const immediateEmptyRes = await postSync(baseUrl, {});
        assert.equal(immediateEmptyRes.status, 200);
        assert.equal(immediateEmptyRes.data.cached, true);
        assert.equal(fetchCalls.length, 1);

        // Simulate 20s passing after the first sync -> consecutive re-sync passes updatedStats as existingStats
        boardState.github_synced_at = new Date(Date.now() - 20_000).toISOString();
        const secondManualRes = await postSync(baseUrl, { auto: false });
        assert.equal(secondManualRes.status, 200);
        assert.equal("cached" in secondManualRes.data, false);
        assert.equal(fetchCalls.length, 2);
        assert.deepEqual(fetchCalls[1].existingStats, updatedStats);
        assert.equal(secondManualRes.data.github.stats.total_commits, 21);
      }
    );
  }

  // 2. Fresh router with 20s-old sync & 15s syncCooldownMs:
  //    {} (empty body) uses 15s manual syncCooldownMs -> calls fetchStatsFn with existingStats.
  {
    const initialStats = makeGitHubStatsFixture({ commits: 11, qualityScoreAll: 47, cursor: "cursor-a" });
    const nextStats = makeGitHubStatsFixture({ commits: 19, qualityScoreAll: 65, cursor: "cursor-b" });

    await withSyncServer(
      {
        syncCooldownMs: 15_000,
        syncedAgeMs: 20_000,
        initialStats,
        onFetch: () => nextStats
      },
      async ({ baseUrl, fetchCalls }) => {
        const emptyBodyRes = await postSync(baseUrl, {});
        assert.equal(emptyBodyRes.status, 200);
        assert.equal("cached" in emptyBodyRes.data, false);
        assert.equal(fetchCalls.length, 1);
        assert.deepEqual(fetchCalls[0].existingStats, initialStats);
        assert.equal(emptyBodyRes.data.github.stats.total_commits, 19);

        const immediateManualFalse = await postSync(baseUrl, { auto: false });
        assert.equal(immediateManualFalse.status, 200);
        assert.equal(immediateManualFalse.data.cached, true);
        assert.equal(fetchCalls.length, 1);
      }
    );
  }

  // 3. Fresh router with 20s-old sync & 5s syncCooldownMs:
  //    { auto: true } still enforces 60s minimum floor -> cached: true without calling fetchStatsFn.
  {
    const initialStats = makeGitHubStatsFixture({ commits: 7, qualityScoreAll: 30 });

    await withSyncServer(
      {
        syncCooldownMs: 5_000,
        syncedAgeMs: 20_000,
        initialStats,
        onFetch: () => initialStats
      },
      async ({ baseUrl, fetchCalls }) => {
        const autoFloorRes = await postSync(baseUrl, { auto: true });
        assert.equal(autoFloorRes.status, 200);
        assert.equal(autoFloorRes.data.cached, true);
        assert.equal(fetchCalls.length, 0);
      }
    );
  }

  // 4. Fresh router with 30s-old sync & 15s syncCooldownMs:
  //    { auto: true } triggers 60s auto-sync cooldown floor -> cached: true;
  //    { auto: "false" } (non-boolean string) does NOT trigger 60s floor -> uses 15s manual cooldown and syncs.
  {
    const initialStats = makeGitHubStatsFixture({ commits: 12, qualityScoreAll: 48, cursor: "cursor-str-1" });
    const updatedStats = makeGitHubStatsFixture({ commits: 20, qualityScoreAll: 66, cursor: "cursor-str-2" });

    await withSyncServer(
      {
        syncCooldownMs: 15_000,
        syncedAgeMs: 30_000,
        initialStats,
        onFetch: () => updatedStats
      },
      async ({ baseUrl, fetchCalls }) => {
        const autoTrueRes = await postSync(baseUrl, { auto: true });
        assert.equal(autoTrueRes.status, 200);
        assert.equal(autoTrueRes.data.cached, true);
        assert.equal(fetchCalls.length, 0);

        const autoStringFalseRes = await postSync(baseUrl, { auto: "false" });
        assert.equal(autoStringFalseRes.status, 200);
        assert.equal("cached" in autoStringFalseRes.data, false);
        assert.equal(fetchCalls.length, 1);
        assert.deepEqual(fetchCalls[0].existingStats, initialStats);
        assert.equal(autoStringFalseRes.data.github.stats.total_commits, 20);
      }
    );
  }
});
