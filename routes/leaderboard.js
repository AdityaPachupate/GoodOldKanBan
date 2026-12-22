import { Router } from "express";
import { query } from "../db/pool.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import {
  fetchGitHubCommitStats,
  GitHubApiError,
  parseGitHubRepoUrl,
  recomputeRollingCommitWindows
} from "../services/github.js";

const SYNC_COOLDOWN_MS = 15 * 1000;
const MAX_PG_INT = 2147483647;

async function defaultGetBoardWithGitHub(queryFn) {
  const { rows } = await queryFn(
    `SELECT id, title, wip_limit,
            COALESCE(github_repo, '') AS github_repo,
            COALESCE(github_branch, '') AS github_branch,
            github_stats,
            github_synced_at,
            COALESCE(github_config_version, 0) AS github_config_version,
            COALESCE(leaderboard_public, true) AS leaderboard_public
     FROM boards
     ORDER BY id ASC
     LIMIT 1`
  );
  if (rows.length === 0) {
    throw new Error("Board not initialized.");
  }
  return rows[0];
}

async function fetchPendingRepoRequests(queryFn, boardId) {
  const { rows } = await queryFn(
    `SELECT
       r.id, r.repo_url, r.branch, r.status, r.requested_at,
       u.id AS req_user_id, u.username AS req_username,
       u.display_name AS req_display_name, u.badge_color AS req_badge_color
     FROM github_repo_requests r
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.board_id = $1 AND r.status = 'pending'
     ORDER BY r.requested_at DESC, r.id DESC`,
    [boardId]
  );
  return rows.map((r) => ({
    id: r.id,
    repo_url: r.repo_url,
    branch: r.branch || "",
    status: r.status,
    requested_at: r.requested_at,
    requested_by: r.req_user_id
      ? {
          id: r.req_user_id,
          username: r.req_username,
          display_name: r.req_display_name,
          badge_color: r.req_badge_color
        }
      : null
  }));
}

function normalizeCreditedUserShares(creditedUsers) {
  if (!Array.isArray(creditedUsers) || creditedUsers.length === 0) {
    return [];
  }

  const hasExactShares = creditedUsers.every(
    (u) => u && u.exact_share !== undefined && u.exact_share !== null && Number.isFinite(Number(u.exact_share))
  );

  if (!hasExactShares) {
    return creditedUsers.map((u) => {
      if (!u || typeof u !== "object") return u;
      const { exact_share: _omitExact, ...rest } = u;
      return rest;
    });
  }

  const items = creditedUsers.map((u, index) => {
    const raw = Math.max(0, Number(u.exact_share) * 100);
    const base = Math.floor(raw + 1e-12);
    const remainder = Math.max(0, raw - base);
    const { exact_share: _omitExact, ...rest } = u;
    return { index, raw, base, remainder, rest };
  });

  const hasPositiveShare = items.some((item) => item.raw > 0);
  const sum = items.reduce((acc, item) => acc + item.base, 0);

  if (hasPositiveShare && sum !== 100) {
    if (sum < 100) {
      const byDescRem = [...items].sort(
        (a, b) => b.remainder - a.remainder || a.index - b.index
      );
      let deficit = 100 - sum;
      for (let i = 0; i < byDescRem.length && deficit > 0; i += 1) {
        byDescRem[i].base += 1;
        deficit -= 1;
      }
    } else {
      const byAscRem = [...items].sort(
        (a, b) => a.remainder - b.remainder || b.index - a.index
      );
      let surplus = sum - 100;
      for (let i = 0; i < byAscRem.length && surplus > 0; i += 1) {
        if (byAscRem[i].base > 0) {
          byAscRem[i].base -= 1;
          surplus -= 1;
        }
      }
    }
  }

  items.sort(
    (a, b) =>
      b.base - a.base ||
      String(a.rest.display_name || "").localeCompare(String(b.rest.display_name || ""))
  );

  return items.map((item) => ({
    ...item.rest,
    share_pct: item.base
  }));
}

async function fetchLeaderboardSnapshot(queryFn, boardId, { includeAudit = true } = {}) {
  const { rows } = await queryFn(
    `WITH completed_raw AS (
       SELECT
         t.id,
         t.title,
         t.priority,
         t.created_at,
         t.created_by,
         t.assigned_to,
         t.completed_by,
         COALESCE(t.completed_at, t.entered_done_at, t.archived_at) AS done_at,
         (
           SELECT COUNT(*)::int FROM subtasks s
           WHERE s.task_id = t.id AND s.is_done = true
         ) AS subtasks_done_on_task,
         (
           EXISTS (
             SELECT 1 FROM task_assignees ta
             WHERE ta.task_id = t.id AND (t.created_by IS NULL OR ta.user_id <> t.created_by)
           )
           OR (t.assigned_to IS NOT NULL AND t.created_by IS NOT NULL AND t.assigned_to <> t.created_by)
           OR EXISTS (
             SELECT 1 FROM subtasks s
             WHERE s.task_id = t.id AND s.is_done = true AND s.assigned_to IS NOT NULL
               AND (t.created_by IS NULL OR s.assigned_to <> t.created_by)
           )
         ) AS has_collab
       FROM tasks t
       LEFT JOIN columns c ON c.id = t.column_id
       WHERE t.board_id = $1
         AND (t.is_completed = true OR c.is_done_col = true)
     ),
     completed_tasks AS (
       SELECT
         cr.*,
         CASE
           WHEN cr.done_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (cr.done_at - cr.created_at))::int)
           ELSE NULL
         END AS duration_seconds,
         (
           LENGTH(REGEXP_REPLACE(TRIM(cr.title), '[^a-zA-Z0-9]', '', 'g')) < 4
           OR LOWER(TRIM(cr.title)) ~ '^(test|testing|tmp|temp|wip|fix|asdf|qwerty|demo|dummy|check|update|bug|task|ticket)[0-9\\s._-]*$'
         ) AS is_trivial_title,
         (
           cr.created_by IS NOT NULL
           AND cr.done_at IS NOT NULL
           AND EXTRACT(EPOCH FROM (cr.done_at - cr.created_at)) < 120
           AND cr.subtasks_done_on_task = 0
           AND NOT cr.has_collab
         ) AS is_quick_self_close,
         (
           cr.assigned_to IS NULL
           AND NOT EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = cr.id)
           AND NOT EXISTS (
             SELECT 1 FROM subtasks s
             WHERE s.task_id = cr.id AND s.is_done = true AND s.assigned_to IS NOT NULL
           )
         ) AS is_unattributed
       FROM completed_raw cr
     ),
     scored_tasks AS (
       SELECT
         ct.*,
         CASE
           WHEN ct.is_trivial_title OR ct.is_quick_self_close THEN 'low'
           ELSE 'valuable'
         END AS effective_quality,
         CASE
           WHEN ct.is_trivial_title OR ct.is_quick_self_close THEN 0
           ELSE (
             CASE ct.priority WHEN 1 THEN 5 WHEN 2 THEN 3 WHEN 3 THEN 2 ELSE 1 END
             + CASE WHEN ct.subtasks_done_on_task >= 4 THEN 2 WHEN ct.subtasks_done_on_task >= 2 THEN 1 ELSE 0 END
           )
         END AS quality_points,
         CASE
           WHEN ct.is_trivial_title THEN 'Short/generic title'
           WHEN ct.is_quick_self_close THEN 'Self-closed in <2m with 0 subtasks'
           ELSE CONCAT(
             CASE WHEN ct.priority IS NOT NULL THEN CONCAT('P', ct.priority) ELSE 'Standard' END,
             CASE WHEN ct.subtasks_done_on_task > 0 THEN CONCAT(' + ', ct.subtasks_done_on_task, ' subtask(s)') ELSE '' END
           )
         END AS quality_reason
       FROM completed_tasks ct
     ),
     card_assignee_rows AS (
       SELECT DISTINCT st.id AS task_id, ta.user_id
       FROM scored_tasks st
       JOIN task_assignees ta ON ta.task_id = st.id
       UNION
       SELECT DISTINCT st.id AS task_id, st.assigned_to AS user_id
       FROM scored_tasks st
       WHERE st.assigned_to IS NOT NULL
     ),
     subtask_worker_rows AS (
       SELECT s.task_id, s.assigned_to AS user_id, COUNT(*)::int AS done_subtask_cnt
       FROM subtasks s
       JOIN scored_tasks st ON st.id = s.task_id
       WHERE s.is_done = true AND s.assigned_to IS NOT NULL
       GROUP BY s.task_id, s.assigned_to
     ),
     worker_union AS (
       SELECT task_id, user_id FROM card_assignee_rows
       UNION
       SELECT task_id, user_id FROM subtask_worker_rows
     ),
     worker_weights AS (
       SELECT
         wu.task_id,
         wu.user_id,
         CASE WHEN ca.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_card_assignee,
         COALESCE(sw.done_subtask_cnt, 0) AS done_subtask_cnt,
         ((CASE WHEN ca.user_id IS NOT NULL THEN 1 ELSE 0 END) + COALESCE(sw.done_subtask_cnt, 0))::int AS weight
       FROM worker_union wu
       LEFT JOIN card_assignee_rows ca ON ca.task_id = wu.task_id AND ca.user_id = wu.user_id
       LEFT JOIN subtask_worker_rows sw ON sw.task_id = wu.task_id AND sw.user_id = wu.user_id
     ),
     task_weight_totals AS (
       SELECT
         task_id,
         COUNT(*)::int AS contributor_count,
         SUM(weight)::int AS total_weight
       FROM worker_weights
       GROUP BY task_id
     ),
     -- Credit strictly goes to people working on the ticket (card assignees & completed subtask owners),
     -- split proportionally when multiple people completed the ticket, never to whoever clicked complete.
     task_credit AS (
       SELECT
         ww.task_id,
         ww.user_id,
         ww.is_card_assignee,
         ww.done_subtask_cnt,
         twt.contributor_count,
         (ww.weight::float8 / NULLIF(twt.total_weight, 0)::float8) AS credit_share,
         st.done_at,
         st.effective_quality,
         (st.quality_points::float8 * (ww.weight::float8 / NULLIF(twt.total_weight, 0)::float8)) AS points_share
       FROM worker_weights ww
       JOIN task_weight_totals twt ON twt.task_id = ww.task_id
       JOIN scored_tasks st ON st.id = ww.task_id
     ),
     active_assigned AS (
       SELECT user_id, COUNT(DISTINCT task_id)::int AS cnt
       FROM (
         SELECT t.id AS task_id, ta.user_id
         FROM tasks t
         LEFT JOIN columns c ON c.id = t.column_id
         JOIN task_assignees ta ON ta.task_id = t.id
         WHERE t.board_id = $1
           AND t.is_archived = false
           AND t.is_completed = false
           AND COALESCE(c.is_done_col, false) = false
         UNION
         SELECT t.id AS task_id, t.assigned_to AS user_id
         FROM tasks t
         LEFT JOIN columns c ON c.id = t.column_id
         WHERE t.board_id = $1
           AND t.is_archived = false
           AND t.is_completed = false
           AND COALESCE(c.is_done_col, false) = false
           AND t.assigned_to IS NOT NULL
       ) aa
       GROUP BY user_id
     ),
     subtasks_completed AS (
       SELECT s.assigned_to AS user_id, COUNT(*)::int AS cnt
       FROM subtasks s
       JOIN tasks t ON t.id = s.task_id
       WHERE t.board_id = $1 AND s.is_done = true AND s.assigned_to IS NOT NULL
       GROUP BY s.assigned_to
     ),
     user_completed AS (
       SELECT
         user_id,
         ROUND(COALESCE(SUM(credit_share), 0)::numeric, 2)::float8 AS completed_all,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE done_at >= NOW() - INTERVAL '30 days'), 0)::numeric, 2)::float8 AS completed_30d,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE done_at >= NOW() - INTERVAL '7 days'), 0)::numeric, 2)::float8 AS completed_7d,
         COUNT(DISTINCT task_id)::int AS participated_all,
         COUNT(DISTINCT task_id) FILTER (WHERE done_at >= NOW() - INTERVAL '30 days')::int AS participated_30d,
         COUNT(DISTINCT task_id) FILTER (WHERE done_at >= NOW() - INTERVAL '7 days')::int AS participated_7d,
         COUNT(DISTINCT task_id) FILTER (WHERE contributor_count > 1)::int AS shared_all,
         COUNT(DISTINCT task_id) FILTER (WHERE contributor_count > 1 AND done_at >= NOW() - INTERVAL '30 days')::int AS shared_30d,
         COUNT(DISTINCT task_id) FILTER (WHERE contributor_count > 1 AND done_at >= NOW() - INTERVAL '7 days')::int AS shared_7d,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'valuable'), 0)::numeric, 2)::float8 AS valuable_all,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'valuable' AND done_at >= NOW() - INTERVAL '30 days'), 0)::numeric, 2)::float8 AS valuable_30d,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'valuable' AND done_at >= NOW() - INTERVAL '7 days'), 0)::numeric, 2)::float8 AS valuable_7d,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'low'), 0)::numeric, 2)::float8 AS low_signal_all,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'low' AND done_at >= NOW() - INTERVAL '30 days'), 0)::numeric, 2)::float8 AS low_signal_30d,
         ROUND(COALESCE(SUM(credit_share) FILTER (WHERE effective_quality = 'low' AND done_at >= NOW() - INTERVAL '7 days'), 0)::numeric, 2)::float8 AS low_signal_7d,
         ROUND(COALESCE(SUM(points_share), 0)::numeric, 1)::float8 AS quality_points_all,
         ROUND(COALESCE(SUM(points_share) FILTER (WHERE done_at >= NOW() - INTERVAL '30 days'), 0)::numeric, 1)::float8 AS quality_points_30d,
         ROUND(COALESCE(SUM(points_share) FILTER (WHERE done_at >= NOW() - INTERVAL '7 days'), 0)::numeric, 1)::float8 AS quality_points_7d,
         MAX(done_at) AS last_completed_at
       FROM task_credit
       GROUP BY user_id
     ),
     teammates_rows AS (
       SELECT
         u.id,
         u.username,
         u.display_name,
         u.badge_color,
         u.role,
         u.is_active,
         COALESCE(u.github_username, '') AS github_username,
         COALESCE(uc.completed_all, 0) AS completed_all,
         COALESCE(uc.completed_30d, 0) AS completed_30d,
         COALESCE(uc.completed_7d, 0) AS completed_7d,
         COALESCE(uc.participated_all, 0) AS participated_all,
         COALESCE(uc.participated_30d, 0) AS participated_30d,
         COALESCE(uc.participated_7d, 0) AS participated_7d,
         COALESCE(uc.shared_all, 0) AS shared_all,
         COALESCE(uc.shared_30d, 0) AS shared_30d,
         COALESCE(uc.shared_7d, 0) AS shared_7d,
         COALESCE(uc.valuable_all, 0) AS valuable_all,
         COALESCE(uc.valuable_30d, 0) AS valuable_30d,
         COALESCE(uc.valuable_7d, 0) AS valuable_7d,
         COALESCE(uc.low_signal_all, 0) AS low_signal_all,
         COALESCE(uc.low_signal_30d, 0) AS low_signal_30d,
         COALESCE(uc.low_signal_7d, 0) AS low_signal_7d,
         COALESCE(uc.quality_points_all, 0) AS quality_points_all,
         COALESCE(uc.quality_points_30d, 0) AS quality_points_30d,
         COALESCE(uc.quality_points_7d, 0) AS quality_points_7d,
         COALESCE(aa.cnt, 0) AS active_assigned,
         COALESCE(sc.cnt, 0) AS subtasks_done,
         uc.last_completed_at
       FROM users u
       LEFT JOIN user_completed uc ON uc.user_id = u.id
       LEFT JOIN active_assigned aa ON aa.user_id = u.id
       LEFT JOIN subtasks_completed sc ON sc.user_id = u.id
       WHERE u.is_active = true OR COALESCE(uc.completed_all, 0) > 0
       ORDER BY COALESCE(uc.quality_points_all, 0) DESC, COALESCE(uc.completed_all, 0) DESC, u.display_name ASC
     ),
     summary_row AS (
       SELECT
         COUNT(DISTINCT id)::int AS total_completed_all,
         COUNT(DISTINCT id) FILTER (WHERE done_at >= NOW() - INTERVAL '30 days')::int AS total_completed_30d,
         COUNT(DISTINCT id) FILTER (WHERE done_at >= NOW() - INTERVAL '7 days')::int AS total_completed_7d,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'valuable')::int AS total_valuable_all,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'valuable' AND done_at >= NOW() - INTERVAL '30 days')::int AS total_valuable_30d,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'valuable' AND done_at >= NOW() - INTERVAL '7 days')::int AS total_valuable_7d,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'low')::int AS total_low_signal_all,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'low' AND done_at >= NOW() - INTERVAL '30 days')::int AS total_low_signal_30d,
         COUNT(DISTINCT id) FILTER (WHERE effective_quality = 'low' AND done_at >= NOW() - INTERVAL '7 days')::int AS total_low_signal_7d,
         COUNT(DISTINCT id) FILTER (WHERE is_unattributed)::int AS unattributed_completed_all,
         COUNT(DISTINCT id) FILTER (WHERE is_unattributed AND done_at >= NOW() - INTERVAL '30 days')::int AS unattributed_completed_30d,
         COUNT(DISTINCT id) FILTER (WHERE is_unattributed AND done_at >= NOW() - INTERVAL '7 days')::int AS unattributed_completed_7d
       FROM scored_tasks
     ),
     recent_completed_rows AS (
       SELECT
         st.id,
         st.title,
         st.priority,
         st.done_at,
         st.duration_seconds,
         st.subtasks_done_on_task AS subtasks_done,
         st.effective_quality,
         st.quality_points,
         st.quality_reason,
         CASE
           WHEN mcb.id IS NOT NULL THEN json_build_object(
             'id', mcb.id,
             'username', mcb.username,
             'display_name', mcb.display_name,
             'badge_color', mcb.badge_color
           )
           ELSE NULL
         END AS marked_complete_by,
         (
           SELECT COALESCE(
             json_agg(
               json_build_object(
                 'id', u2.id,
                 'username', u2.username,
                 'display_name', u2.display_name,
                 'badge_color', u2.badge_color,
                 'share_pct', u2.share_pct,
                 'exact_share', u2.exact_share,
                 'done_subtasks', u2.done_subtask_cnt,
                 'is_card_assignee', u2.is_card_assignee
               )
               ORDER BY u2.exact_share DESC, u2.display_name ASC
             ),
             '[]'::json
           )
           FROM (
             SELECT
               u.id,
               u.username,
               u.display_name,
               u.badge_color,
               ROUND((tc.credit_share * 100)::numeric)::int AS share_pct,
               tc.credit_share AS exact_share,
               tc.done_subtask_cnt,
               (tc.is_card_assignee = 1) AS is_card_assignee
             FROM task_credit tc
             JOIN users u ON u.id = tc.user_id
             WHERE tc.task_id = st.id
           ) u2
         ) AS credited_users
       FROM scored_tasks st
       LEFT JOIN users mcb ON mcb.id = st.completed_by
       ORDER BY st.done_at DESC NULLS LAST, st.created_at DESC
       LIMIT 15
     )
     SELECT
       COALESCE((SELECT json_agg(t) FROM teammates_rows t), '[]'::json) AS teammates,
       (SELECT row_to_json(s) FROM summary_row s) AS summary,
       COALESCE((SELECT json_agg(rc) FROM recent_completed_rows rc), '[]'::json) AS recent_completed`,
    [boardId]
  );

  const row = rows[0] || {};
  return {
    teammates: Array.isArray(row.teammates) ? row.teammates : [],
    summary: row.summary || {
      total_completed_all: 0,
      total_completed_30d: 0,
      total_completed_7d: 0,
      total_valuable_all: 0,
      total_valuable_30d: 0,
      total_valuable_7d: 0,
      total_verified_all: 0,
      total_verified_30d: 0,
      total_verified_7d: 0,
      total_low_signal_all: 0,
      total_low_signal_30d: 0,
      total_low_signal_7d: 0,
      unattributed_completed_all: 0,
      unattributed_completed_30d: 0,
      unattributed_completed_7d: 0
    },
    ...(includeAudit
      ? {
          recent_completed: Array.isArray(row.recent_completed)
            ? row.recent_completed.map((rc) => ({
                ...rc,
                credited_users: normalizeCreditedUserShares(rc.credited_users)
              }))
            : []
        }
      : {})
  };
}

function stripInternalGitHubFields(stats) {
  if (!stats) return null;
  const rolled = recomputeRollingCommitWindows(stats);
  const { commit_details_cache: _omitCache, _meta: _omitMeta, ...publicSafe } = rolled;
  return publicSafe;
}

function formatGitHubResponse(board) {
  return {
    repo_url: board.github_repo || "",
    branch: board.github_branch || "",
    synced_at: board.github_synced_at || null,
    stats: stripInternalGitHubFields(board.github_stats)
  };
}

export async function fetchBoardLeaders(queryFn, board) {
  const snapshot = await fetchLeaderboardSnapshot(queryFn, board.id, { includeAudit: false });
  const teammates = snapshot.teammates || [];

  const maxTicketScore = teammates.reduce(
    (max, tm) => Math.max(max, Number(tm.quality_points_all) || 0),
    0
  );
  const ticketLeaders =
    maxTicketScore > 0
      ? teammates
          .filter((tm) => (Number(tm.quality_points_all) || 0) === maxTicketScore)
          .sort((a, b) =>
            String(a.display_name || a.username || "").localeCompare(
              String(b.display_name || b.username || "")
            )
          )
          .map((tm) => ({
            id: tm.id,
            username: tm.username,
            display_name: tm.display_name,
            badge_color: tm.badge_color,
            score: maxTicketScore,
            completed: tm.completed_all ?? 0
          }))
      : [];

  const teammateByGitHub = new Map();
  for (const tm of teammates) {
    if (tm.github_username) {
      teammateByGitHub.set(String(tm.github_username).toLowerCase(), tm);
    }
  }

  let commitLeaders = [];
  const safeStats = stripInternalGitHubFields(board.github_stats);
  if (safeStats && Array.isArray(safeStats.contributors)) {
    const humans = safeStats.contributors.filter((c) => !c.is_bot);
    const maxCommitScore = humans.reduce(
      (max, c) => Math.max(max, Number(c.quality_score_all ?? c.commits) || 0),
      0
    );
    if (maxCommitScore > 0) {
      commitLeaders = humans
        .filter((c) => (Number(c.quality_score_all ?? c.commits) || 0) === maxCommitScore)
        .sort((a, b) =>
          String(a.name || a.login || "").localeCompare(String(b.name || b.login || ""))
        )
        .map((c) => {
          const linked = c.login
            ? teammateByGitHub.get(String(c.login).toLowerCase()) || null
            : null;
          return {
            key: c.key,
            login: c.login || "",
            name: c.name || "",
            display_name:
              linked?.display_name || c.name || (c.login ? `@${c.login}` : "Contributor"),
            badge_color: linked?.badge_color || "#ddeeff",
            score: maxCommitScore,
            commits: c.commits || 0
          };
        });
    }
  }

  return {
    tickets: ticketLeaders,
    commits: commitLeaders
  };
}

function formatPublicGitHubResponse(board) {
  const full = formatGitHubResponse(board);
  if (!full.stats || !full.stats.repo) {
    return { repo_url: "", branch: "", synced_at: null, stats: null };
  }
  if (full.stats.repo.is_private) {
    return {
      repo_url: "",
      branch: "",
      synced_at: full.synced_at,
      stats: {
        hidden_private: true,
        total_commits: full.stats.total_commits || 0
      }
    };
  }
  return {
    repo_url: full.repo_url,
    branch: full.branch,
    synced_at: full.synced_at,
    stats: {
      repo: {
        full_name: full.stats.repo.full_name,
        html_url: full.stats.repo.html_url,
        tracked_branch: full.stats.repo.tracked_branch,
        stargazers_count: full.stats.repo.stargazers_count
      },
      contributors: (full.stats.contributors || []).map((c) => ({
        key: c.key,
        login: c.login,
        name: c.name,
        avatar_url: c.avatar_url,
        html_url: c.html_url,
        type: c.type,
        is_bot: Boolean(c.is_bot),
        commits: c.commits,
        commits_30d: c.commits_30d,
        commits_7d: c.commits_7d,
        valuable_commits: c.valuable_commits || 0,
        valuable_commits_30d: c.valuable_commits_30d || 0,
        valuable_commits_7d: c.valuable_commits_7d || 0,
        low_signal_commits: c.low_signal_commits || 0,
        low_signal_commits_30d: c.low_signal_commits_30d || 0,
        low_signal_commits_7d: c.low_signal_commits_7d || 0,
        merged_prs: c.merged_prs || 0,
        merged_prs_30d: c.merged_prs_30d || 0,
        merged_prs_7d: c.merged_prs_7d || 0,
        active_days_30d: c.active_days_30d || 0,
        active_days_7d: c.active_days_7d || 0,
        code_additions: c.code_additions || 0,
        code_deletions: c.code_deletions || 0,
        quality_score_all: c.quality_score_all ?? c.commits,
        quality_score_30d: c.quality_score_30d ?? c.commits_30d,
        quality_score_7d: c.quality_score_7d ?? c.commits_7d
      })),
      total_commits: full.stats.total_commits,
      total_commits_human: full.stats.total_commits_human,
      contributors_truncated: Boolean(full.stats.contributors_truncated),
      commits_window_capped: Boolean(full.stats.commits_window_capped),
      branch_commits_capped: Boolean(full.stats.branch_commits_capped)
    }
  };
}

export function createPublicLeaderboardRouter({
  queryFn = query,
  cacheTtlMs = 15_000
} = {}) {
  const router = Router();
  let cachedPublicResponse = null;
  let cachedKey = "";
  let cachedAt = 0;

  router.get("/leaderboard/status", async (_req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      const enabled = Boolean(board.leaderboard_public);
      res.json({
        enabled,
        ...(enabled ? { boardTitle: board.title } : {})
      });
    } catch (err) {
      console.error("Public leaderboard status error:", err);
      res.status(500).json({ error: "Failed to check public leaderboard status." });
    }
  });

  router.get("/leaderboard", async (_req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      if (!board.leaderboard_public) {
        cachedPublicResponse = null;
        cachedKey = "";
        return res.status(403).json({
          error: "Public leaderboard is disabled. Please sign in to view the team leaderboard."
        });
      }

      const syncStamp = board.github_synced_at ? new Date(board.github_synced_at).getTime() : 0;
      const nextCacheKey = `${board.github_config_version}:${syncStamp}:${board.title}`;
      const now = Date.now();
      if (cachedPublicResponse && cachedKey === nextCacheKey && now - cachedAt < cacheTtlMs) {
        return res.json(cachedPublicResponse);
      }

      const snapshot = await fetchLeaderboardSnapshot(queryFn, board.id, { includeAudit: false });
      const redactedTeammates = snapshot.teammates.map((tm) => ({
        id: tm.id,
        display_name: tm.display_name,
        badge_color: tm.badge_color,
        is_active: tm.is_active,
        completed_all: tm.completed_all,
        completed_30d: tm.completed_30d,
        completed_7d: tm.completed_7d,
        participated_all: tm.participated_all ?? tm.completed_all,
        participated_30d: tm.participated_30d ?? tm.completed_30d,
        participated_7d: tm.participated_7d ?? tm.completed_7d,
        shared_all: tm.shared_all ?? 0,
        shared_30d: tm.shared_30d ?? 0,
        shared_7d: tm.shared_7d ?? 0,
        valuable_all: tm.valuable_all,
        valuable_30d: tm.valuable_30d,
        valuable_7d: tm.valuable_7d,
        low_signal_all: tm.low_signal_all,
        low_signal_30d: tm.low_signal_30d,
        low_signal_7d: tm.low_signal_7d,
        quality_points_all: tm.quality_points_all,
        quality_points_30d: tm.quality_points_30d,
        quality_points_7d: tm.quality_points_7d,
        subtasks_done: tm.subtasks_done
      }));

      const payload = {
        boardTitle: board.title,
        tickets: {
          teammates: redactedTeammates,
          summary: {
            total_completed_all: snapshot.summary.total_completed_all,
            total_completed_30d: snapshot.summary.total_completed_30d,
            total_completed_7d: snapshot.summary.total_completed_7d,
            total_valuable_all: snapshot.summary.total_valuable_all,
            total_valuable_30d: snapshot.summary.total_valuable_30d,
            total_valuable_7d: snapshot.summary.total_valuable_7d,
            total_low_signal_all: snapshot.summary.total_low_signal_all,
            total_low_signal_30d: snapshot.summary.total_low_signal_30d,
            total_low_signal_7d: snapshot.summary.total_low_signal_7d
          }
        },
        github: formatPublicGitHubResponse(board)
      };

      cachedPublicResponse = payload;
      cachedKey = nextCacheKey;
      cachedAt = now;
      res.json(payload);
    } catch (err) {
      console.error("Public leaderboard error:", err);
      res.status(500).json({ error: "Failed to load public leaderboard." });
    }
  });

  return router;
}

export function createLeaderboardRouter({
  queryFn = query,
  fetchStatsFn = fetchGitHubCommitStats,
  authMiddleware = requireAuth,
  adminMiddleware = requireAdmin,
  syncCooldownMs = SYNC_COOLDOWN_MS
} = {}) {
  const router = Router();
  router.use(authMiddleware);

  const inFlightSyncs = new Map();

  function coalescedFetch(key, params) {
    if (inFlightSyncs.has(key)) {
      return inFlightSyncs.get(key);
    }
    const promise = Promise.resolve()
      .then(() => fetchStatsFn(params))
      .finally(() => {
        inFlightSyncs.delete(key);
      });
    inFlightSyncs.set(key, promise);
    return promise;
  }

  async function applyAndSyncGitHubRepo({ board, owner, repo, branch, canonicalUrl }) {
    const expectedVersion = Number(board.github_config_version || 0);
    const sameRepo =
      board.github_repo === canonicalUrl && (board.github_branch || "") === branch;
    const existingDetailsCache = sameRepo ? board.github_stats?.commit_details_cache || {} : {};
    const existingStats = sameRepo ? board.github_stats || null : null;

    const key = `cfg:${board.id}:${owner}/${repo}:${branch}:${expectedVersion}`;
    const stats = await coalescedFetch(key, {
      owner,
      repo,
      branch,
      existingDetailsCache,
      existingStats
    });

    const { rows } = await queryFn(
      `UPDATE boards
       SET github_repo = $1,
           github_branch = $2,
           github_stats = $3::jsonb,
           github_synced_at = NOW(),
           github_config_version = github_config_version + 1,
           updated_at = NOW()
       WHERE id = $4 AND COALESCE(github_config_version, 0) = $5
       RETURNING COALESCE(github_repo, '') AS github_repo,
                 COALESCE(github_branch, '') AS github_branch,
                 github_stats,
                 github_synced_at`,
      [canonicalUrl, branch, JSON.stringify(stats), board.id, expectedVersion]
    );
    return rows;
  }

  router.get("/leaderboard", async (_req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      const [snapshot, pendingRequests] = await Promise.all([
        fetchLeaderboardSnapshot(queryFn, board.id, { includeAudit: true }),
        fetchPendingRepoRequests(queryFn, board.id)
      ]);

      res.json({
        leaderboard_public: Boolean(board.leaderboard_public),
        tickets: snapshot,
        github: formatGitHubResponse(board),
        pending_requests: pendingRequests
      });
    } catch (err) {
      console.error("Get leaderboard error:", err);
      res.status(500).json({ error: "Failed to load leaderboard." });
    }
  });

  router.patch("/leaderboard/visibility", adminMiddleware, async (req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      const isPublic = Boolean(req.body?.leaderboard_public);

      const { rows } = await queryFn(
        `UPDATE boards
         SET leaderboard_public = $1, leaderboard_public_defaulted = true, updated_at = NOW()
         WHERE id = $2
         RETURNING COALESCE(leaderboard_public, true) AS leaderboard_public`,
        [isPublic, board.id]
      );

      res.json({ leaderboard_public: Boolean(rows[0]?.leaderboard_public) });
    } catch (err) {
      console.error("Update leaderboard visibility error:", err);
      res.status(500).json({ error: "Failed to update leaderboard visibility." });
    }
  });

  // Any teammate can submit a GitHub repo link request (requires admin approval to activate unless caller is admin)
  router.post("/leaderboard/github/requests", async (req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      const rawRepoUrl = String(req.body?.repoUrl ?? "").trim();
      const rawBranch = String(req.body?.branch ?? "").trim();

      const parsed = parseGitHubRepoUrl(rawRepoUrl, rawBranch);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
      }

      if (
        board.github_repo &&
        board.github_repo.toLowerCase() === parsed.canonicalUrl.toLowerCase() &&
        (board.github_branch || "") === parsed.branch
      ) {
        return res.status(409).json({
          error: "This GitHub repository & branch is already active on the leaderboard."
        });
      }

      const { rows: dupPending } = await queryFn(
        `SELECT id FROM github_repo_requests
         WHERE board_id = $1 AND status = 'pending'
           AND LOWER(repo_url) = LOWER($2) AND branch = $3
         LIMIT 1`,
        [board.id, parsed.canonicalUrl, parsed.branch]
      );
      if (dupPending.length > 0) {
        return res.status(409).json({
          error: "A pending approval request for this GitHub repository already exists."
        });
      }

      const { rows: pendingCountRows } = await queryFn(
        `SELECT COUNT(*)::int AS cnt FROM github_repo_requests
         WHERE board_id = $1 AND status = 'pending'`,
        [board.id]
      );
      if ((pendingCountRows[0]?.cnt ?? 0) >= 5) {
        return res.status(429).json({
          error: "Too many pending GitHub repository requests. Wait for an admin to review existing ones."
        });
      }

      const { rows: inserted } = await queryFn(
        `INSERT INTO github_repo_requests (board_id, repo_url, branch, status, requested_by)
         VALUES ($1, $2, $3, 'pending', $4)
         RETURNING id`,
        [board.id, parsed.canonicalUrl, parsed.branch, req.user.id]
      );

      const pendingRequests = await fetchPendingRepoRequests(queryFn, board.id);
      res.status(201).json({
        requestId: inserted[0]?.id,
        pending_requests: pendingRequests
      });
    } catch (err) {
      console.error("Create GitHub repo request error:", err);
      res.status(500).json({ error: "Failed to submit GitHub repository request." });
    }
  });

  router.post("/leaderboard/github/requests/:id/approve", adminMiddleware, async (req, res) => {
    try {
      const reqId = Number(req.params.id);
      if (!Number.isInteger(reqId) || reqId < 1 || reqId > MAX_PG_INT) {
        return res.status(400).json({ error: "Invalid request ID." });
      }

      const board = await defaultGetBoardWithGitHub(queryFn);
      const { rows: reqRows } = await queryFn(
        `SELECT id, repo_url, branch, status
         FROM github_repo_requests
         WHERE id = $1 AND board_id = $2`,
        [reqId, board.id]
      );
      if (reqRows.length === 0) {
        return res.status(404).json({ error: "Repository request not found." });
      }
      if (reqRows[0].status !== "pending") {
        return res.status(409).json({ error: `Request was already ${reqRows[0].status}.` });
      }

      const parsed = parseGitHubRepoUrl(reqRows[0].repo_url, reqRows[0].branch);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
      }

      const updatedBoards = await applyAndSyncGitHubRepo({
        board,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: parsed.branch,
        canonicalUrl: parsed.canonicalUrl
      });

      if (updatedBoards.length === 0) {
        return res.status(409).json({
          error: "GitHub configuration was updated by another admin while syncing. Please refresh."
        });
      }

      await queryFn(
        `UPDATE github_repo_requests
         SET status = 'approved',
             reviewed_by = $1,
             reviewed_at = NOW()
         WHERE id = $2 AND status = 'pending'`,
        [req.user.id, reqId]
      );

      const pendingRequests = await fetchPendingRepoRequests(queryFn, board.id);
      res.json({
        github: formatGitHubResponse(updatedBoards[0]),
        pending_requests: pendingRequests
      });
    } catch (err) {
      if (err instanceof GitHubApiError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error("Approve GitHub repo request error:", err);
      res.status(500).json({ error: "Failed to approve and sync GitHub repository." });
    }
  });

  router.post("/leaderboard/github/requests/:id/reject", adminMiddleware, async (req, res) => {
    try {
      const reqId = Number(req.params.id);
      if (!Number.isInteger(reqId) || reqId < 1 || reqId > MAX_PG_INT) {
        return res.status(400).json({ error: "Invalid request ID." });
      }
      const board = await defaultGetBoardWithGitHub(queryFn);
      const note = String(req.body?.note || "").trim().slice(0, 160);

      const { rows } = await queryFn(
        `UPDATE github_repo_requests
         SET status = 'rejected',
             reviewed_by = $1,
             reviewed_at = NOW(),
             review_note = $2
         WHERE id = $3 AND board_id = $4 AND status = 'pending'
         RETURNING id`,
        [req.user.id, note, reqId, board.id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: "Pending repository request not found." });
      }

      const pendingRequests = await fetchPendingRepoRequests(queryFn, board.id);
      res.json({ pending_requests: pendingRequests });
    } catch (err) {
      console.error("Reject GitHub repo request error:", err);
      res.status(500).json({ error: "Failed to reject GitHub repository request." });
    }
  });

  router.delete("/leaderboard/github/requests/:id", async (req, res) => {
    try {
      const reqId = Number(req.params.id);
      if (!Number.isInteger(reqId) || reqId < 1 || reqId > MAX_PG_INT) {
        return res.status(400).json({ error: "Invalid request ID." });
      }
      const board = await defaultGetBoardWithGitHub(queryFn);

      const { rows } = await queryFn(
        `SELECT id, requested_by, status
         FROM github_repo_requests
         WHERE id = $1 AND board_id = $2`,
        [reqId, board.id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: "Repository request not found." });
      }
      if (rows[0].status !== "pending") {
        return res.status(400).json({ error: "Only pending requests can be withdrawn." });
      }
      if (req.user.role !== "admin" && rows[0].requested_by !== req.user.id) {
        return res.status(403).json({ error: "Only the requester or an admin can cancel this request." });
      }

      await queryFn(
        "DELETE FROM github_repo_requests WHERE id = $1 AND board_id = $2 AND status = 'pending'",
        [reqId, board.id]
      );
      const pendingRequests = await fetchPendingRepoRequests(queryFn, board.id);
      res.json({ pending_requests: pendingRequests });
    } catch (err) {
      console.error("Cancel GitHub repo request error:", err);
      res.status(500).json({ error: "Failed to cancel repository request." });
    }
  });

  router.post("/leaderboard/github", adminMiddleware, async (req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      const expectedVersion = Number(board.github_config_version || 0);
      const rawRepoUrl = String(req.body?.repoUrl ?? "").trim();
      const rawBranch = String(req.body?.branch ?? "").trim();

      if (!rawRepoUrl) {
        const { rows } = await queryFn(
          `UPDATE boards
           SET github_repo = '',
               github_branch = '',
               github_stats = NULL,
               github_synced_at = NULL,
               github_config_version = github_config_version + 1,
               updated_at = NOW()
           WHERE id = $1 AND COALESCE(github_config_version, 0) = $2
           RETURNING COALESCE(github_repo, '') AS github_repo,
                     COALESCE(github_branch, '') AS github_branch,
                     github_stats,
                     github_synced_at`,
          [board.id, expectedVersion]
        );
        if (rows.length === 0) {
          return res.status(409).json({
            error: "GitHub configuration was modified concurrently. Please refresh and try again."
          });
        }
        return res.json({ github: formatGitHubResponse(rows[0]) });
      }

      const parsed = parseGitHubRepoUrl(rawRepoUrl, rawBranch);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
      }

      const rows = await applyAndSyncGitHubRepo({
        board,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: parsed.branch,
        canonicalUrl: parsed.canonicalUrl
      });

      if (rows.length === 0) {
        return res.status(409).json({
          error: "GitHub configuration was updated by another admin while syncing. Please refresh."
        });
      }

      res.json({ github: formatGitHubResponse(rows[0]) });
    } catch (err) {
      if (err instanceof GitHubApiError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error("Save GitHub leaderboard repo error:", err);
      res.status(500).json({ error: "Failed to sync GitHub repository." });
    }
  });

  router.post("/leaderboard/github/sync", async (req, res) => {
    try {
      const board = await defaultGetBoardWithGitHub(queryFn);
      if (!board.github_repo) {
        return res.status(400).json({ error: "No GitHub repository link is configured yet." });
      }

      const isAutoSync = req.body?.auto === true;
      const effectiveCooldownMs = isAutoSync ? Math.max(syncCooldownMs, 60 * 1000) : syncCooldownMs;

      const hasModernStats =
        board.github_stats &&
        Array.isArray(board.github_stats.contributors) &&
        board.github_stats.contributors.every((c) => c.quality_score_all !== undefined);

      if (board.github_synced_at && hasModernStats) {
        const elapsedMs = Date.now() - new Date(board.github_synced_at).getTime();
        if (elapsedMs >= 0 && elapsedMs < effectiveCooldownMs) {
          return res.json({ github: formatGitHubResponse(board), cached: true });
        }
      }

      const parsed = parseGitHubRepoUrl(board.github_repo, board.github_branch);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error });
      }

      const expectedVersion = Number(board.github_config_version || 0);
      const existingDetailsCache = board.github_stats?.commit_details_cache || {};
      const key = `sync:${board.id}:${parsed.owner}/${parsed.repo}:${parsed.branch}:${expectedVersion}`;
      const stats = await coalescedFetch(key, {
        owner: parsed.owner,
        repo: parsed.repo,
        branch: parsed.branch,
        existingDetailsCache,
        existingStats: board.github_stats || null
      });

      const { rows } = await queryFn(
        `UPDATE boards
         SET github_stats = $1::jsonb,
             github_synced_at = NOW(),
             updated_at = NOW()
         WHERE id = $2
           AND COALESCE(github_repo, '') = $3
           AND COALESCE(github_branch, '') = $4
           AND COALESCE(github_config_version, 0) = $5
         RETURNING COALESCE(github_repo, '') AS github_repo,
                   COALESCE(github_branch, '') AS github_branch,
                   github_stats,
                   github_synced_at`,
        [JSON.stringify(stats), board.id, board.github_repo, board.github_branch, expectedVersion]
      );

      if (rows.length === 0) {
        return res.status(409).json({
          error: "GitHub repository configuration changed while syncing. Please refresh."
        });
      }

      res.json({ github: formatGitHubResponse(rows[0]) });
    } catch (err) {
      if (err instanceof GitHubApiError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      console.error("Sync GitHub commits error:", err);
      res.status(500).json({ error: "Failed to sync GitHub commits." });
    }
  });

  return router;
}

export default createLeaderboardRouter();
export const publicLeaderboardRouter = createPublicLeaderboardRouter();
