import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";

const PERIOD_OPTIONS = [
  { key: "all", label: "All Time" },
  { key: "30d", label: "Last 30 Days" },
  { key: "7d", label: "Last 7 Days" }
];

const RANK_MODES = [
  { key: "quality", label: "Quality Score" },
  { key: "raw", label: "Raw Count" }
];

function safeHttpsHref(rawUrl) {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(String(rawUrl));
    return parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function formatShortDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  } catch {
    return "—";
  }
}

function formatSyncTime(iso) {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "—";
  }
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function formatMetric(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  return Number(num.toFixed(2)).toString();
}

function finiteOrFallback(raw, fallback) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function assignCompetitionRanks(items, getScore) {
  let prevScore = null;
  let prevRank = 0;
  return items.map((item, idx) => {
    const score = getScore(item);
    if (score <= 0) {
      return { item, score, rank: null };
    }
    const rank = prevScore === score ? prevRank : idx + 1;
    prevScore = score;
    prevRank = rank;
    return { item, score, rank };
  });
}

function renderRankCell(rank, index) {
  if (!rank) {
    return <span style={{ color: "#888" }}>#{index + 1}</span>;
  }
  if (rank === 1) return <span className="lb-rank lb-rank-1">🥇 #1</span>;
  if (rank === 2) return <span className="lb-rank lb-rank-2">🥈 #2</span>;
  if (rank === 3) return <span className="lb-rank lb-rank-3">🥉 #3</span>;
  return <span className="lb-rank">#{rank}</span>;
}

export default function LeaderboardView({
  currentUser = null,
  isPublicMode = false,
  openTick = 0,
  onProfileUpdated,
  onBack,
  showModal,
  setStatus
}) {
  const isAdmin = !isPublicMode && currentUser?.role === "admin";
  const canSelfLinkGitHub = !isPublicMode && Boolean(currentUser);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [period, setPeriod] = useState("all");
  const [rankMode, setRankMode] = useState("quality");
  const [showBots, setShowBots] = useState(false);
  const [showRecentCommits, setShowRecentCommits] = useState(false);
  const [showTicketAudit, setShowTicketAudit] = useState(false);

  const [boardTitle, setBoardTitle] = useState("");
  const [leaderboardPublic, setLeaderboardPublic] = useState(true);
  const [togglingVisibility, setTogglingVisibility] = useState(false);

  const [ticketsData, setTicketsData] = useState({
    teammates: [],
    summary: {
      total_completed_all: 0,
      total_completed_30d: 0,
      total_completed_7d: 0,
      total_valuable_all: 0,
      total_valuable_30d: 0,
      total_valuable_7d: 0,
      total_low_signal_all: 0,
      total_low_signal_30d: 0,
      total_low_signal_7d: 0,
      unattributed_completed_all: 0,
      unattributed_completed_30d: 0,
      unattributed_completed_7d: 0
    },
    recent_completed: []
  });
  const [githubData, setGithubData] = useState({
    repo_url: "",
    branch: "",
    synced_at: null,
    stats: null
  });
  const [pendingRequests, setPendingRequests] = useState([]);

  const [repoInput, setRepoInput] = useState("");
  const [branchInput, setBranchInput] = useState("");
  const [savingRepo, setSavingRepo] = useState(false);
  const [syncingRepo, setSyncingRepo] = useState(false);
  const [autoSyncNotice, setAutoSyncNotice] = useState("");
  const [ghError, setGhError] = useState("");
  const [staleBackendWarning, setStaleBackendWarning] = useState(false);
  const [linkingLogin, setLinkingLogin] = useState("");
  const [reviewingReqId, setReviewingReqId] = useState(null);

  const syncGitHubNow = useCallback(
    async ({ silentOnRateLimit = false } = {}) => {
      if (isPublicMode) return;
      setSyncingRepo(true);
      setAutoSyncNotice("");
      if (!silentOnRateLimit) setGhError("");
      try {
        const res = await api.syncLeaderboardGitHub({ auto: silentOnRateLimit });
        setGithubData(res.github);
        setGhError("");
        if (!silentOnRateLimit) {
          setStatus?.(
            res.cached
              ? "GitHub commits are up to date."
              : `Synced commits from ${res.github.stats?.repo?.full_name || "GitHub"}.`
          );
        } else if (!res.cached) {
          setStatus?.(
            `Auto-synced commits from ${res.github.stats?.repo?.full_name || "GitHub"}.`
          );
        }
      } catch (err) {
        if (silentOnRateLimit) {
          setAutoSyncNotice(err.message || "Could not refresh latest commits from GitHub.");
        } else {
          setGhError(err.message);
        }
      } finally {
        setSyncingRepo(false);
      }
    },
    [isPublicMode, setStatus]
  );

  const loadLeaderboard = useCallback(
    async ({ syncInputs = true, autoSyncGitHub = false, silent = false } = {}) => {
      if (!silent) {
        setLoading(true);
        setAutoSyncNotice("");
      }
      setError("");
      try {
        const data = isPublicMode
          ? await api.getPublicLeaderboard()
          : await api.getLeaderboard();

        if (data.boardTitle) setBoardTitle(data.boardTitle);
        if (!isPublicMode) {
          setLeaderboardPublic(Boolean(data.leaderboard_public));
          setPendingRequests(data.pending_requests || []);
        }

        const loadedTickets = data.tickets || {
          teammates: [],
          summary: {},
          recent_completed: []
        };
        setTicketsData(loadedTickets);
        const gh = data.github || { repo_url: "", branch: "", synced_at: null, stats: null };
        setGithubData(gh);

        const missingTicketQuality =
          !isPublicMode &&
          Array.isArray(loadedTickets.teammates) &&
          loadedTickets.teammates.length > 0 &&
          loadedTickets.teammates[0].quality_points_all === undefined;
        const missingCommitQuality =
          !isPublicMode &&
          Array.isArray(gh.stats?.contributors) &&
          gh.stats.contributors.some((c) => c.quality_score_all === undefined);
        setStaleBackendWarning(Boolean(missingTicketQuality || missingCommitQuality));
        if (syncInputs && !isPublicMode && isAdmin) {
          setRepoInput(gh.repo_url || "");
          setBranchInput(gh.branch || "");
        }

        if (autoSyncGitHub && !isPublicMode && gh.repo_url) {
          syncGitHubNow({ silentOnRateLimit: true });
        }
      } catch (err) {
        setError(err.message || "Failed to load leaderboard.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isPublicMode, isAdmin, syncGitHubNow]
  );

  // Reload & auto-sync GitHub repo every time the Leaderboard tab is opened/clicked
  useEffect(() => {
    loadLeaderboard({ syncInputs: true, autoSyncGitHub: !isPublicMode });
  }, [loadLeaderboard, openTick, isPublicMode]);

  const getTicketRaw = useCallback(
    (tm) => {
      if (period === "30d") return Number(tm.completed_30d) || 0;
      if (period === "7d") return Number(tm.completed_7d) || 0;
      return Number(tm.completed_all) || 0;
    },
    [period]
  );

  const getTicketValuable = useCallback(
    (tm) => {
      if (tm.valuable_all === undefined) return getTicketRaw(tm);
      if (period === "30d") return finiteOrFallback(tm.valuable_30d, getTicketRaw(tm));
      if (period === "7d") return finiteOrFallback(tm.valuable_7d, getTicketRaw(tm));
      return finiteOrFallback(tm.valuable_all, getTicketRaw(tm));
    },
    [period, getTicketRaw]
  );

  const getTicketParticipated = useCallback(
    (tm) => {
      if (period === "30d") return Number(tm.participated_30d ?? tm.completed_30d) || 0;
      if (period === "7d") return Number(tm.participated_7d ?? tm.completed_7d) || 0;
      return Number(tm.participated_all ?? tm.completed_all) || 0;
    },
    [period]
  );

  const getTicketShared = useCallback(
    (tm) => {
      const raw =
        period === "30d" ? tm.shared_30d : period === "7d" ? tm.shared_7d : tm.shared_all;
      if (raw === null || raw === undefined || raw === "") return undefined;
      const num = Number(raw);
      return Number.isFinite(num) ? num : undefined;
    },
    [period]
  );

  const getTicketLow = useCallback(
    (tm) => {
      if (period === "30d") return finiteOrFallback(tm.low_signal_30d, 0);
      if (period === "7d") return finiteOrFallback(tm.low_signal_7d, 0);
      return finiteOrFallback(tm.low_signal_all, 0);
    },
    [period]
  );

  const getTicketQualityPoints = useCallback(
    (tm) => {
      if (tm.quality_points_all === undefined) return getTicketRaw(tm);
      if (period === "30d") return finiteOrFallback(tm.quality_points_30d, getTicketRaw(tm));
      if (period === "7d") return finiteOrFallback(tm.quality_points_7d, getTicketRaw(tm));
      return finiteOrFallback(tm.quality_points_all, getTicketRaw(tm));
    },
    [period, getTicketRaw]
  );

  const getTicketPrimaryScore = useCallback(
    (tm) => (rankMode === "raw" ? getTicketRaw(tm) : getTicketQualityPoints(tm)),
    [rankMode, getTicketRaw, getTicketQualityPoints]
  );

  const rankedTeammates = useMemo(() => {
    const sorted = [...(ticketsData.teammates || [])].sort((a, b) => {
      const diff = getTicketPrimaryScore(b) - getTicketPrimaryScore(a);
      if (diff !== 0) return diff;
      const valDiff = getTicketValuable(b) - getTicketValuable(a);
      if (valDiff !== 0) return valDiff;
      const rawDiff = getTicketRaw(b) - getTicketRaw(a);
      if (rawDiff !== 0) return rawDiff;
      if ((b.subtasks_done || 0) !== (a.subtasks_done || 0)) {
        return (b.subtasks_done || 0) - (a.subtasks_done || 0);
      }
      return String(a.display_name || a.username || "").localeCompare(
        String(b.display_name || b.username || "")
      );
    });
    return assignCompetitionRanks(sorted, getTicketPrimaryScore);
  }, [ticketsData.teammates, getTicketPrimaryScore, getTicketValuable, getTicketRaw]);

  const maxTicketScore = useMemo(
    () => rankedTeammates.reduce((max, row) => Math.max(max, row.score), 0),
    [rankedTeammates]
  );

  const totalCompletedForPeriod = useMemo(() => {
    const s = ticketsData.summary || {};
    if (period === "30d") return Number(s.total_completed_30d) || 0;
    if (period === "7d") return Number(s.total_completed_7d) || 0;
    return Number(s.total_completed_all) || 0;
  }, [ticketsData.summary, period]);

  const totalValuableTicketsForPeriod = useMemo(() => {
    const s = ticketsData.summary || {};
    if (period === "30d") return Number(s.total_valuable_30d) || 0;
    if (period === "7d") return Number(s.total_valuable_7d) || 0;
    return Number(s.total_valuable_all) || 0;
  }, [ticketsData.summary, period]);

  const totalLowTicketsForPeriod = useMemo(() => {
    const s = ticketsData.summary || {};
    if (period === "30d") return Number(s.total_low_signal_30d) || 0;
    if (period === "7d") return Number(s.total_low_signal_7d) || 0;
    return Number(s.total_low_signal_all) || 0;
  }, [ticketsData.summary, period]);

  const unattributedForPeriod = useMemo(() => {
    const s = ticketsData.summary || {};
    if (period === "30d") return Number(s.unattributed_completed_30d) || 0;
    if (period === "7d") return Number(s.unattributed_completed_7d) || 0;
    return Number(s.unattributed_completed_all) || 0;
  }, [ticketsData.summary, period]);

  const teammateByGitHub = useMemo(() => {
    const map = new Map();
    if (isPublicMode) return map;
    for (const tm of ticketsData.teammates || []) {
      if (tm.github_username) {
        map.set(tm.github_username.toLowerCase(), tm);
      }
    }
    return map;
  }, [ticketsData.teammates, isPublicMode]);

  const getCommitRaw = useCallback(
    (c) => {
      if (period === "30d") return Number(c.commits_30d) || 0;
      if (period === "7d") return Number(c.commits_7d) || 0;
      return Number(c.commits) || 0;
    },
    [period]
  );

  const getCommitValuable = useCallback(
    (c) => {
      if (c.valuable_commits === undefined) return getCommitRaw(c);
      if (period === "30d") return finiteOrFallback(c.valuable_commits_30d, getCommitRaw(c));
      if (period === "7d") return finiteOrFallback(c.valuable_commits_7d, getCommitRaw(c));
      return finiteOrFallback(c.valuable_commits, getCommitRaw(c));
    },
    [period, getCommitRaw]
  );

  const getCommitLow = useCallback(
    (c) => {
      if (period === "30d") return finiteOrFallback(c.low_signal_commits_30d, 0);
      if (period === "7d") return finiteOrFallback(c.low_signal_commits_7d, 0);
      return finiteOrFallback(c.low_signal_commits, 0);
    },
    [period]
  );

  const getCommitMergedPrs = useCallback(
    (c) => {
      if (period === "30d") return finiteOrFallback(c.merged_prs_30d, 0);
      if (period === "7d") return finiteOrFallback(c.merged_prs_7d, 0);
      return finiteOrFallback(c.merged_prs, 0);
    },
    [period]
  );

  const getCommitQualityScore = useCallback(
    (c) => {
      if (period === "30d") return finiteOrFallback(c.quality_score_30d, getCommitRaw(c));
      if (period === "7d") return finiteOrFallback(c.quality_score_7d, getCommitRaw(c));
      return finiteOrFallback(c.quality_score_all, getCommitRaw(c));
    },
    [period, getCommitRaw]
  );

  const getCommitPrimaryScore = useCallback(
    (c) => (rankMode === "raw" ? getCommitRaw(c) : getCommitQualityScore(c)),
    [rankMode, getCommitRaw, getCommitQualityScore]
  );

  const botCount = useMemo(() => {
    const list = githubData.stats?.contributors || [];
    return list.filter((c) => c.is_bot).length;
  }, [githubData.stats]);

  const rankedContributors = useMemo(() => {
    const list = githubData.stats?.contributors || [];
    const filtered = showBots ? list : list.filter((c) => !c.is_bot);
    const sorted = [...filtered].sort((a, b) => {
      const diff = getCommitPrimaryScore(b) - getCommitPrimaryScore(a);
      if (diff !== 0) return diff;
      const valDiff = getCommitValuable(b) - getCommitValuable(a);
      if (valDiff !== 0) return valDiff;
      const rawDiff = getCommitRaw(b) - getCommitRaw(a);
      if (rawDiff !== 0) return rawDiff;
      return String(a.name || a.login || "").localeCompare(String(b.name || b.login || ""));
    });
    return assignCompetitionRanks(sorted, getCommitPrimaryScore);
  }, [githubData.stats, showBots, getCommitPrimaryScore, getCommitValuable, getCommitRaw]);

  const totalCommitsForPeriod = useMemo(
    () => rankedContributors.reduce((sum, row) => sum + getCommitRaw(row.item), 0),
    [rankedContributors, getCommitRaw]
  );

  const totalValuableCommitsForPeriod = useMemo(
    () => rankedContributors.reduce((sum, row) => sum + getCommitValuable(row.item), 0),
    [rankedContributors, getCommitValuable]
  );

  const totalPrimaryCommitsScore = useMemo(
    () => rankedContributors.reduce((sum, row) => sum + row.score, 0),
    [rankedContributors]
  );

  const maxCommitScore = useMemo(
    () => rankedContributors.reduce((max, row) => Math.max(max, row.score), 0),
    [rankedContributors]
  );

  const commitCountByLogin = useMemo(() => {
    const map = new Map();
    for (const row of rankedContributors) {
      if (row.item.login) {
        map.set(row.item.login.toLowerCase(), getCommitRaw(row.item));
      }
    }
    return map;
  }, [rankedContributors, getCommitRaw]);

  const topTicketLeader = rankedTeammates[0]?.score > 0 ? rankedTeammates[0] : null;
  const topCommitLeader = rankedContributors[0]?.score > 0 ? rankedContributors[0] : null;

  async function handleSaveOrRequestRepo(e) {
    e.preventDefault();
    const trimmed = repoInput.trim();
    if (!trimmed) {
      setGhError("Please enter a GitHub repository URL (e.g. https://github.com/owner/repo).");
      return;
    }
    setGhError("");
    setSavingRepo(true);
    try {
      if (isAdmin) {
        const res = await api.saveLeaderboardGitHub(trimmed, branchInput.trim());
        setGithubData(res.github);
        setAutoSyncNotice("");
        setRepoInput(res.github.repo_url || "");
        setBranchInput(res.github.branch || "");
        setStatus?.(`Synced commits from ${res.github.stats?.repo?.full_name || trimmed}.`);
      } else {
        const res = await api.requestLeaderboardGitHub(trimmed, branchInput.trim());
        setPendingRequests(res.pending_requests || []);
        setRepoInput("");
        setBranchInput("");
        setStatus?.("Submitted GitHub repository link for admin approval.");
      }
    } catch (err) {
      setGhError(err.message);
    } finally {
      setSavingRepo(false);
    }
  }

  async function handleApproveRequest(reqId) {
    if (!isAdmin || reviewingReqId) return;
    setGhError("");
    setReviewingReqId(reqId);
    try {
      const res = await api.approveLeaderboardGitHubRequest(reqId);
      setGithubData(res.github);
      setAutoSyncNotice("");
      setPendingRequests(res.pending_requests || []);
      setRepoInput(res.github.repo_url || "");
      setBranchInput(res.github.branch || "");
      setStatus?.(
        `Approved and synced ${res.github.stats?.repo?.full_name || res.github.repo_url}.`
      );
    } catch (err) {
      setGhError(err.message);
    } finally {
      setReviewingReqId(null);
    }
  }

  async function handleRejectRequest(reqId) {
    if (!isAdmin || reviewingReqId) return;
    setGhError("");
    setReviewingReqId(reqId);
    try {
      const res = await api.rejectLeaderboardGitHubRequest(reqId);
      setPendingRequests(res.pending_requests || []);
      setStatus?.("Rejected GitHub repository request.");
    } catch (err) {
      setGhError(err.message);
    } finally {
      setReviewingReqId(null);
    }
  }

  async function handleCancelRequest(reqId) {
    if (reviewingReqId) return;
    setGhError("");
    setReviewingReqId(reqId);
    try {
      const res = await api.cancelLeaderboardGitHubRequest(reqId);
      setPendingRequests(res.pending_requests || []);
      setStatus?.("Withdrew GitHub repository request.");
    } catch (err) {
      setGhError(err.message);
    } finally {
      setReviewingReqId(null);
    }
  }

  function handleClearRepo() {
    if (!isAdmin) return;
    showModal(
      "Unlink GitHub Repository",
      "Remove the linked GitHub repository and commit stats from the leaderboard?",
      async () => {
        setGhError("");
        setSavingRepo(true);
        try {
          const res = await api.saveLeaderboardGitHub("", "");
          setGithubData(res.github);
          setAutoSyncNotice("");
          setRepoInput("");
          setBranchInput("");
          setStatus?.("GitHub repository unlinked from leaderboard.");
        } catch (err) {
          setGhError(err.message);
        } finally {
          setSavingRepo(false);
        }
      },
      null,
      true
    );
  }

  async function handleToggleVisibility(nextPublic) {
    if (!isAdmin || togglingVisibility) return;
    setTogglingVisibility(true);
    try {
      const res = await api.setLeaderboardVisibility(nextPublic);
      setLeaderboardPublic(Boolean(res.leaderboard_public));
      setStatus?.(
        res.leaderboard_public
          ? "Public leaderboard enabled (visible to everyone at #public-leaderboard)."
          : "Public leaderboard disabled (team login required)."
      );
    } catch (err) {
      showModal?.("Error", err.message);
    } finally {
      setTogglingVisibility(false);
    }
  }

  async function handleLinkMyGitHub(login) {
    if (!canSelfLinkGitHub || linkingLogin) return;
    setLinkingLogin(login || "__unlinking__");
    try {
      const res = await api.updateProfile({ github_username: login || "" });
      if (onProfileUpdated) onProfileUpdated(res.user);
      await loadLeaderboard({ syncInputs: false, autoSyncGitHub: false, silent: true });
      setStatus?.(
        login ? `Linked your profile to GitHub @${login}.` : "Unlinked your GitHub handle."
      );
    } catch (err) {
      showModal?.("Error", err.message);
    } finally {
      setLinkingLogin("");
    }
  }

  const periodLabel = PERIOD_OPTIONS.find((p) => p.key === period)?.label || "All Time";
  const repoInfo = githubData.stats?.repo;
  const recentCommits = githubData.stats?.recent_commits || [];
  const recentCompleted = ticketsData.recent_completed || [];
  const commitsAreCapped =
    Boolean(githubData.stats?.branch_commits_capped) ||
    (period !== "all" && Boolean(githubData.stats?.commits_window_capped)) ||
    (period === "all" && Boolean(githubData.stats?.contributors_truncated));

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 1000 }}>
        {/* HEADER */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "2px solid #336699",
            marginBottom: 12,
            paddingBottom: 6,
            flexWrap: "wrap",
            gap: 8
          }}
        >
          <h2 style={{ border: "none", margin: 0, padding: 0 }}>
            🏆 {isPublicMode && boardTitle ? `${boardTitle} — ` : ""}Team Leaderboard
          </h2>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <div className="lb-period-group" role="group" aria-label="Ranking mode">
              {RANK_MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  className={`note-filter-btn${rankMode === m.key ? " active" : ""}`}
                  onClick={() => setRankMode(m.key)}
                  title={
                    m.key === "quality"
                      ? "Rank by substantive work (filters out trivial/lame commits & quick dummy tickets)"
                      : "Rank by raw counts"
                  }
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="lb-period-group" role="group" aria-label="Timeframe filter">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`note-filter-btn${period === opt.key ? " active" : ""}`}
                  onClick={() => setPeriod(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => loadLeaderboard({ syncInputs: false, autoSyncGitHub: !isPublicMode })}
              disabled={loading || syncingRepo}
            >
              {syncingRepo ? "Syncing..." : "↻ Refresh"}
            </button>
            <button type="button" className="btn btn-blue" onClick={onBack}>
              {isPublicMode ? "🔐 Sign In" : "Back to Board"}
            </button>
          </div>
        </div>

        {/* PUBLIC ACCESS BAR (ADMIN CONTROL) */}
        {isAdmin && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
              background: "#f6f6f6",
              border: "1px solid #cccccc",
              padding: "6px 8px",
              marginBottom: 12,
              fontSize: 12
            }}
          >
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={leaderboardPublic}
                disabled={togglingVisibility}
                onChange={(e) => handleToggleVisibility(e.target.checked)}
              />
              <span>
                <strong>🌐 Visible to everyone</strong> (public read-only leaderboard without login;
                hides login IDs, workload &amp; private repo details)
              </span>
            </label>
            {leaderboardPublic && (
              <span style={{ fontSize: 11, color: "#003366" }}>
                Public share path: <code>/#public-leaderboard</code>
              </span>
            )}
          </div>
        )}

        {syncingRepo && (
          <div className="lb-sync-banner">
            ↻ Auto-syncing latest commits &amp; pull requests from GitHub...
          </div>
        )}
        {staleBackendWarning && (
          <div className="lb-pending-box" style={{ marginBottom: 10 }}>
            <strong>⚠ Backend server restart needed:</strong> The running backend returned older
            cached leaderboard fields. Restart the Node server (<code>node server.js</code>) and
            click <strong>↻ Sync Now</strong> to populate live Quality Scores, Code Diffs, PRs, and
            Ticket Verification.
          </div>
        )}
        {autoSyncNotice && (
          <div className="lb-sync-banner">
            ⚠ GitHub auto-sync notice: {autoSyncNotice}
            {githubData.synced_at ? " (showing cached commits below)" : ""}
          </div>
        )}
        {error && <div className="error-box">{error}</div>}

        {loading ? (
          <div style={{ textAlign: "center", padding: 24, color: "#666" }}>
            Loading leaderboard...
          </div>
        ) : error && isPublicMode ? null : (
          <>
            {/* SUMMARY STRIP */}
            <div className="lb-summary-grid">
              <div className="lb-stat-box">
                <div className="lb-stat-label">🎫 Valuable Tickets ({periodLabel})</div>
                <div className="lb-stat-value">
                  {totalValuableTicketsForPeriod}{" "}
                  <span style={{ fontSize: 12, color: "#666", fontWeight: "normal" }}>
                    / {totalCompletedForPeriod} total
                  </span>
                </div>
                {totalLowTicketsForPeriod > 0 && (
                  <div style={{ fontSize: 10, color: "#883300", marginTop: 2 }}>
                    {totalLowTicketsForPeriod} flagged low-signal
                  </div>
                )}
              </div>
              <div className="lb-stat-box">
                <div className="lb-stat-label">🥇 Top Ticket Finisher</div>
                <div className="lb-stat-value" style={{ fontSize: 14 }}>
                  {topTicketLeader ? (
                    <>
                      <span
                        className="user-badge"
                        style={{ backgroundColor: topTicketLeader.item.badge_color || "#cce0ff" }}
                      >
                        {isPublicMode
                          ? topTicketLeader.item.display_name
                          : `@${topTicketLeader.item.username}`}
                      </span>{" "}
                      <span>
                        ({formatMetric(topTicketLeader.score)}
                        {rankMode === "quality" ? " pts" : ""})
                      </span>
                    </>
                  ) : (
                    <span style={{ color: "#777", fontWeight: "normal", fontSize: 12 }}>
                      No valuable tickets yet
                    </span>
                  )}
                </div>
              </div>
              <div className="lb-stat-box">
                <div className="lb-stat-label">💻 Repo Commits ({periodLabel})</div>
                <div className="lb-stat-value">
                  {githubData.stats?.hidden_private ? (
                    <span style={{ color: "#777", fontWeight: "normal", fontSize: 12 }}>
                      Private repo
                    </span>
                  ) : repoInfo ? (
                    <>
                      {totalCommitsForPeriod}
                      {commitsAreCapped ? "+" : ""}
                      {totalValuableCommitsForPeriod > 0 && (
                        <span style={{ fontSize: 11, color: "#115511", fontWeight: "normal" }}>
                          {" "}
                          ({totalValuableCommitsForPeriod} valuable)
                        </span>
                      )}
                    </>
                  ) : (
                    <span style={{ color: "#777", fontWeight: "normal", fontSize: 12 }}>
                      No repo linked
                    </span>
                  )}
                </div>
              </div>
              <div className="lb-stat-box">
                <div className="lb-stat-label">🚀 Top Committer</div>
                <div className="lb-stat-value" style={{ fontSize: 14 }}>
                  {topCommitLeader ? (
                    <>
                      <strong>
                        {topCommitLeader.item.login
                          ? `@${topCommitLeader.item.login}`
                          : topCommitLeader.item.name}
                      </strong>{" "}
                      <span>
                        ({topCommitLeader.score}
                        {rankMode === "quality" ? " pts" : ""})
                      </span>
                    </>
                  ) : (
                    <span style={{ color: "#777", fontWeight: "normal", fontSize: 12 }}>—</span>
                  )}
                </div>
              </div>
            </div>

            {/* SECTION 1: TICKETS COMPLETED LEADERBOARD */}
            <div className="sidebar-section" style={{ marginBottom: 16 }}>
              <div
                className="sidebar-title"
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
              >
                <span>
                  🎫 Tickets Completed — Teammates ({periodLabel} &bull;{" "}
                  {rankMode === "quality" ? "Quality Score" : "Raw Count"})
                </span>
                <span style={{ fontSize: 11, fontWeight: "normal", textTransform: "none" }}>
                  {rankedTeammates.length} teammate(s)
                </span>
              </div>
              <div className="sidebar-body" style={{ padding: 10 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    marginBottom: 8
                  }}
                >
                  <div style={{ fontSize: 12, color: "#555", flex: 1 }}>
                    <strong>Worker Credit &amp; Quality Score:</strong> Credit goes strictly to{" "}
                    <strong>ticket assignees</strong> &amp; <strong>completed subtask owners</strong>{" "}
                    (never to whoever clicks Complete). When multiple people finish one ticket,
                    credit splits proportionally (1 weight per card assignment + 1 per done
                    subtask). Quality weights priority (P1=5, P2=3, P3=2, Std=1) and done subtasks
                    (+1–2); quick &lt;2m self-closes and generic titles score <strong>0 pts</strong>.
                    {unattributedForPeriod > 0 && (
                      <span> ({unattributedForPeriod} unattributed ticket(s) omitted.)</span>
                    )}
                  </div>
                  {!isPublicMode && recentCompleted.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11, padding: "1px 6px" }}
                      onClick={() => setShowTicketAudit((v) => !v)}
                    >
                      {showTicketAudit
                        ? "Hide Ticket Audit"
                        : `Inspect Completed Tickets (${recentCompleted.length})`}
                    </button>
                  )}
                </div>

                {rankedTeammates.length === 0 ? (
                  <div style={{ textAlign: "center", padding: 16, color: "#666" }}>
                    No teammates found.
                  </div>
                ) : (
                  <div style={{ overflowX: "auto" }}>
                    <table className="retro-table">
                      <thead>
                        <tr>
                          <th style={{ width: 64 }}>Rank</th>
                          <th>Teammate</th>
                          <th style={{ width: 205 }}>
                            {rankMode === "quality" ? "Quality Score" : "Tickets Completed"}
                          </th>
                          <th
                            style={{ width: 155 }}
                            title="Valuable / Total ticket credit shares (shared tickets split proportionally by card assignment + done subtasks)"
                          >
                            Valuable / Total
                          </th>
                          {!isPublicMode && (
                            <th style={{ width: 85, textAlign: "center" }}>Open</th>
                          )}
                          <th
                            style={{ width: 95, textAlign: "center" }}
                            title="All-time completed subtasks assigned to teammate"
                          >
                            Subtasks
                          </th>
                          {!isPublicMode && <th style={{ width: 105 }}>Last Done</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {rankedTeammates.map(({ item: tm, score, rank }, idx) => {
                          const isMe = !isPublicMode && currentUser && tm.id === currentUser.id;
                          const pct =
                            maxTicketScore > 0 ? Math.round((score / maxTicketScore) * 100) : 0;
                          const ghHandle = !isPublicMode ? tm.github_username || "" : "";
                          const ghCommits = ghHandle
                            ? commitCountByLogin.get(ghHandle.toLowerCase())
                            : undefined;
                          const rawCount = getTicketRaw(tm);
                          const participatedCount = getTicketParticipated(tm);
                          const sharedCount = getTicketShared(tm);
                          const soloCount =
                            sharedCount !== undefined
                              ? Math.max(0, participatedCount - sharedCount)
                              : undefined;
                          const valuableCount = getTicketValuable(tm);
                          const lowCount = getTicketLow(tm);

                          return (
                            <tr
                              key={tm.id}
                              style={{
                                background: isMe ? "#f3f9ff" : undefined,
                                opacity: tm.is_active ? 1 : 0.72
                              }}
                            >
                              <td style={{ whiteSpace: "nowrap" }}>{renderRankCell(rank, idx)}</td>
                              <td>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  {!isPublicMode && tm.username && (
                                    <span
                                      className="user-badge"
                                      style={{ backgroundColor: tm.badge_color || "#cce0ff" }}
                                    >
                                      @{tm.username}
                                    </span>
                                  )}
                                  {isPublicMode ? (
                                    <span
                                      className="user-badge"
                                      style={{ backgroundColor: tm.badge_color || "#cce0ff" }}
                                    >
                                      {tm.display_name}
                                    </span>
                                  ) : (
                                    <strong>{tm.display_name}</strong>
                                  )}
                                  {isMe && (
                                    <span style={{ fontSize: 11, color: "#003366", fontWeight: "bold" }}>
                                      (you)
                                    </span>
                                  )}
                                  {!tm.is_active && (
                                    <span style={{ fontSize: 11, color: "#990000" }}>(inactive)</span>
                                  )}
                                  {ghHandle && (
                                    <span
                                      className="lb-gh-tag"
                                      title={`Linked GitHub handle: @${ghHandle}`}
                                    >
                                      GH: @{ghHandle}
                                      {ghCommits !== undefined ? ` (${ghCommits})` : ""}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <div className="lb-score-cell">
                                  <strong className="lb-score-num">
                                    {formatMetric(score)}
                                    {rankMode === "quality" ? "p" : ""}
                                  </strong>
                                  <div className="lb-bar-track" title={`${formatMetric(score)}`}>
                                    <div
                                      className="lb-bar-fill lb-bar-tickets"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </div>
                              </td>
                              <td style={{ fontSize: 12 }}>
                                <strong>{formatMetric(valuableCount)}</strong> / {formatMetric(rawCount)}
                                {sharedCount !== undefined && sharedCount > 0 ? (
                                  <span
                                    style={{ fontSize: 10, color: "#555", marginLeft: 4 }}
                                    title={`Participated in ${participatedCount} ticket(s): ${soloCount} solo + ${sharedCount} shared (credit split proportionally)`}
                                  >
                                    {soloCount > 0
                                      ? `(${soloCount} solo, ${sharedCount} shared)`
                                      : `(${sharedCount} shared)`}
                                  </span>
                                ) : (
                                  sharedCount === undefined &&
                                  participatedCount > rawCount && (
                                    <span
                                      style={{ fontSize: 10, color: "#555", marginLeft: 4 }}
                                      title={`Participated across ${participatedCount} tickets (credit split proportionally)`}
                                    >
                                      {`(${participatedCount} tickets)`}
                                    </span>
                                  )
                                )}
                                {lowCount > 0 && (
                                  <span
                                    className="lb-quality-pill lb-q-low"
                                    style={{ marginLeft: 4 }}
                                    title="Low-signal / quick self-closed / trivial title"
                                  >
                                    ⚠ {formatMetric(lowCount)}
                                  </span>
                                )}
                              </td>
                              {!isPublicMode && (
                                <td style={{ textAlign: "center" }}>{tm.active_assigned}</td>
                              )}
                              <td style={{ textAlign: "center" }}>{tm.subtasks_done}</td>
                              {!isPublicMode && (
                                <td style={{ fontSize: 12, color: "#555", whiteSpace: "nowrap" }}>
                                  {formatShortDate(tm.last_completed_at)}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* TICKET QUALITY AUDIT (TEAM ONLY) */}
                {!isPublicMode && showTicketAudit && recentCompleted.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontWeight: "bold", fontSize: 12, color: "#003366", marginBottom: 4 }}>
                      🔍 Completed Tickets Quality Audit (Latest {recentCompleted.length})
                    </div>
                    <div style={{ overflowX: "auto" }}>
                      <table className="retro-table">
                        <thead>
                          <tr>
                            <th>Ticket</th>
                            <th style={{ width: 130 }}>Credited</th>
                            <th style={{ width: 70, textAlign: "center" }}>Time</th>
                            <th style={{ width: 100 }}>Verdict</th>
                            <th>Signal Reason</th>
                            <th style={{ width: 55, textAlign: "center" }}>Pts</th>
                          </tr>
                        </thead>
                        <tbody>
                          {recentCompleted.map((rt) => (
                            <tr key={rt.id}>
                              <td style={{ fontSize: 12 }}>
                                {rt.priority != null && (
                                  <span
                                    className={`priority-badge priority-${Math.min(rt.priority, 4)}`}
                                    style={{ marginRight: 4 }}
                                  >
                                    P{rt.priority}
                                  </span>
                                )}
                                <strong>{rt.title}</strong>
                              </td>
                              <td style={{ fontSize: 11 }}>
                                {(rt.credited_users || []).length > 0 ? (
                                  <div>
                                    {rt.credited_users.map((u) => (
                                      <span
                                        key={u.id}
                                        className="user-badge"
                                        style={{
                                          backgroundColor: u.badge_color || "#cce0ff",
                                          marginRight: 2,
                                          marginBottom: 2
                                        }}
                                        title={
                                          u.share_pct
                                            ? `${u.share_pct}% credit share${u.done_subtasks ? ` (${u.done_subtasks} done subtasks)` : ""}`
                                            : undefined
                                        }
                                      >
                                        @{u.username}
                                        {rt.credited_users.length > 1 && u.share_pct
                                          ? ` ${u.share_pct}%`
                                          : ""}
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span style={{ color: "#888" }}>Unattributed</span>
                                )}
                                {rt.marked_complete_by &&
                                  !(
                                    (rt.credited_users || []).length === 1 &&
                                    rt.credited_users[0].id === rt.marked_complete_by.id
                                  ) && (
                                    <div style={{ fontSize: 10, color: "#666", marginTop: 2 }}>
                                      closed by @{rt.marked_complete_by.username} (0 credit)
                                    </div>
                                  )}
                              </td>
                              <td style={{ fontSize: 11, textAlign: "center", color: "#555" }}>
                                {formatDuration(rt.duration_seconds)}
                              </td>
                              <td>
                                {rt.effective_quality === "low" ? (
                                  <span className="lb-quality-pill lb-q-low">⚠ LOW SIGNAL</span>
                                ) : (
                                  <span className="lb-quality-pill lb-q-valuable">✓ VALUABLE</span>
                                )}
                              </td>
                              <td style={{ fontSize: 11, color: "#444" }}>{rt.quality_reason}</td>
                              <td style={{ textAlign: "center", fontWeight: "bold", color: "#003366" }}>
                                {rt.quality_points}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* SECTION 2: GITHUB COMMITS LEADERBOARD */}
            <div className="sidebar-section">
              <div
                className="sidebar-title"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6
                }}
              >
                <span>
                  💻 GitHub Repo Commits Leaderboard ({periodLabel} &bull;{" "}
                  {rankMode === "quality" ? "Quality Score" : "Raw Commits"})
                </span>
                {repoInfo && (
                  <span style={{ fontSize: 11, fontWeight: "normal", textTransform: "none" }}>
                    Synced: {formatSyncTime(githubData.synced_at)}
                  </span>
                )}
              </div>

              <div className="sidebar-body" style={{ padding: 10 }}>
                {/* REPO LINK BAR: Admin sets directly; Members submit for admin approval */}
                {!isPublicMode && (
                  <form className="lb-repo-form" onSubmit={handleSaveOrRequestRepo}>
                    <div style={{ flex: "2 1 260px" }}>
                      <label style={{ display: "block", fontSize: 12, fontWeight: "bold", marginBottom: 2 }}>
                        {isAdmin
                          ? "GitHub Repository Link (Admin):"
                          : "Suggest GitHub Repository Link (Requires Admin Approval):"}
                      </label>
                      <input
                        type="text"
                        className="retro-input"
                        value={repoInput}
                        onChange={(e) => setRepoInput(e.target.value)}
                        placeholder="https://github.com/owner/repo or owner/repo"
                      />
                    </div>
                    <div style={{ flex: "1 1 175px", maxWidth: 220 }}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 6,
                          marginBottom: 2
                        }}
                      >
                        <label
                          htmlFor="lb-branch-input"
                          style={{ fontSize: 12, fontWeight: "bold" }}
                        >
                          Branch (optional):
                        </label>
                        <label
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            fontSize: 11,
                            color: "#333",
                            cursor: "pointer",
                            whiteSpace: "nowrap"
                          }}
                          title="Track commits across all branches (*)"
                        >
                          <input
                            type="checkbox"
                            checked={branchInput.trim() === "*"}
                            onChange={(e) => setBranchInput(e.target.checked ? "*" : "")}
                            disabled={savingRepo || syncingRepo}
                          />
                          All branches
                        </label>
                      </div>
                      <input
                        id="lb-branch-input"
                        type="text"
                        className="retro-input"
                        value={branchInput}
                        onChange={(e) => setBranchInput(e.target.value)}
                        placeholder="Default branch (* = all)"
                        title="Leave blank for repo default branch, enter a branch name, or enter * to track all branches"
                      />
                    </div>
                    <div style={{ display: "flex", gap: 4, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <button
                        type="submit"
                        className="btn btn-green"
                        disabled={savingRepo || syncingRepo}
                      >
                        {savingRepo
                          ? isAdmin
                            ? "Syncing..."
                            : "Submitting..."
                          : isAdmin
                            ? "Save & Sync"
                            : "Submit for Approval"}
                      </button>
                      {githubData.repo_url && (
                        <button
                          type="button"
                          className="btn btn-blue"
                          onClick={() => syncGitHubNow({ silentOnRateLimit: false })}
                          disabled={syncingRepo || savingRepo}
                          title="Fetch latest commit counts from GitHub"
                        >
                          {syncingRepo ? "Syncing..." : "↻ Sync Now"}
                        </button>
                      )}
                      {isAdmin && githubData.repo_url && (
                        <button
                          type="button"
                          className="btn btn-red"
                          onClick={handleClearRepo}
                          disabled={savingRepo || syncingRepo}
                          title="Remove linked GitHub repository"
                        >
                          Unlink
                        </button>
                      )}
                    </div>
                  </form>
                )}

                {/* PENDING ADMIN APPROVAL REQUESTS */}
                {!isPublicMode && pendingRequests.length > 0 && (
                  <div className="lb-pending-box">
                    <div style={{ fontWeight: "bold", color: "#664400" }}>
                      ⏳ Pending GitHub Repository Request(s) ({pendingRequests.length})
                    </div>
                    {pendingRequests.map((reqItem) => {
                      const canCancel =
                        isAdmin ||
                        (currentUser &&
                          reqItem.requested_by &&
                          reqItem.requested_by.id === currentUser.id);
                      const safeReqUrl = safeHttpsHref(reqItem.repo_url);
                      return (
                        <div key={reqItem.id} className="lb-pending-row">
                          <div>
                            {safeReqUrl ? (
                              <a href={safeReqUrl} target="_blank" rel="noreferrer">
                                <strong>{reqItem.repo_url}</strong>
                              </a>
                            ) : (
                              <strong>{reqItem.repo_url}</strong>
                            )}
                            {reqItem.branch && (
                              <span>
                                {" "}
                                {reqItem.branch === "*"
                                  ? "(all branches)"
                                  : `(branch: ${reqItem.branch})`}
                              </span>
                            )}{" "}
                            <span style={{ color: "#555" }}>
                              &bull; requested by{" "}
                              {reqItem.requested_by
                                ? `@${reqItem.requested_by.username}`
                                : "teammate"}{" "}
                              on {formatSyncTime(reqItem.requested_at)}
                            </span>
                          </div>
                          <div style={{ display: "flex", gap: 4 }}>
                            {isAdmin && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-green"
                                  style={{ fontSize: 11, padding: "1px 6px" }}
                                  disabled={reviewingReqId === reqItem.id}
                                  onClick={() => handleApproveRequest(reqItem.id)}
                                >
                                  {reviewingReqId === reqItem.id ? "Approving..." : "✓ Approve & Sync"}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-red"
                                  style={{ fontSize: 11, padding: "1px 6px" }}
                                  disabled={reviewingReqId === reqItem.id}
                                  onClick={() => handleRejectRequest(reqItem.id)}
                                >
                                  ✗ Reject
                                </button>
                              </>
                            )}
                            {!isAdmin && canCancel && (
                              <button
                                type="button"
                                className="btn"
                                style={{ fontSize: 11, padding: "1px 6px" }}
                                disabled={reviewingReqId === reqItem.id}
                                onClick={() => handleCancelRequest(reqItem.id)}
                              >
                                Withdraw
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {ghError && <div className="error-box">{ghError}</div>}
                {autoSyncNotice && (
                  <div className="lb-sync-warning">
                    <strong>⚠ Could not refresh latest commits:</strong> {autoSyncNotice}
                    {githubData.synced_at
                      ? ` — showing cached commits from ${formatSyncTime(githubData.synced_at)}.`
                      : "."}
                  </div>
                )}
                {!githubData.stats?.hidden_private && githubData.stats?.sync_warning && (
                  <div className="lb-sync-warning">
                    <strong>⚠ Partial GitHub sync:</strong> {githubData.stats.sync_warning}
                  </div>
                )}

                {githubData.stats?.hidden_private ? (
                  <div
                    style={{
                      background: "#f9f9f9",
                      border: "1px dashed #aaa",
                      padding: 16,
                      textAlign: "center",
                      fontSize: 13,
                      color: "#555"
                    }}
                  >
                    Repository commit details are hidden on the public leaderboard because the linked
                    repository is private. Sign in to view team details.
                  </div>
                ) : !repoInfo ? (
                  <div
                    style={{
                      background: "#f9f9f9",
                      border: "1px dashed #aaa",
                      padding: 16,
                      textAlign: "center",
                      fontSize: 13,
                      color: "#555"
                    }}
                  >
                    {isPublicMode
                      ? "No public GitHub repository has been linked yet."
                      : isAdmin
                        ? "Paste your team's GitHub repository URL above and click Save & Sync to track commits."
                        : "No GitHub repository is active yet. Submit a GitHub link above for admin approval."}
                  </div>
                ) : (
                  <>
                    {/* REPO META BAR */}
                    <div className="lb-repo-meta">
                      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                        <span>
                          <strong>Repo:</strong>{" "}
                          {safeHttpsHref(repoInfo.html_url) ? (
                            <a href={safeHttpsHref(repoInfo.html_url)} target="_blank" rel="noreferrer">
                              {repoInfo.full_name}
                            </a>
                          ) : (
                            <span>{repoInfo.full_name}</span>
                          )}
                        </span>
                        <span className="lb-meta-pill">
                          branch: <strong>{repoInfo.tracked_branch}</strong>
                        </span>
                        <span className="lb-meta-pill">★ {repoInfo.stargazers_count}</span>
                        <span className="lb-meta-pill">
                          {rankedContributors.length} contributor(s)
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        {botCount > 0 && (
                          <label style={{ fontSize: 12, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <input
                              type="checkbox"
                              checked={showBots}
                              onChange={(e) => setShowBots(e.target.checked)}
                            />
                            Show bots ({botCount})
                          </label>
                        )}
                        {!isPublicMode && recentCommits.length > 0 && (
                          <button
                            type="button"
                            className="btn"
                            style={{ fontSize: 11, padding: "1px 6px" }}
                            onClick={() => setShowRecentCommits((v) => !v)}
                          >
                            {showRecentCommits
                              ? "Hide Commit Quality Log"
                              : `Inspect Commit Quality (${recentCommits.length})`}
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ fontSize: 12, color: "#555", marginBottom: 8 }}>
                      <strong>Quality Score:</strong> Valuable commits (&times;3) + Merged PRs
                      (&times;5) + Active coding days (&times;2). Excludes merge commits, trivial
                      messages (<code>wip</code>, <code>fix</code>, <code>test</code>), tiny diffs
                      (&lt;5 code lines), lockfile-only commits, and rapid burst splits.
                    </div>

                    {githubData.stats?.stats_computing && (
                      <div style={{ fontSize: 11, color: "#885500", marginBottom: 6 }}>
                        Note: GitHub is still computing all-time contributor stats (202); showing
                        recent branch commits until next sync.
                      </div>
                    )}
                    {githubData.stats?.contributors_fallback && (
                      <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>
                        Note: Repository contributor list is too large for GitHub&apos;s summary
                        endpoint; tallied from recent commits.
                      </div>
                    )}
                    {period !== "all" && githubData.stats?.commits_window_capped && (
                      <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>
                        Note: {periodLabel} counts are tallied from the latest 300 commits on{" "}
                        <code>{repoInfo.tracked_branch}</code>.
                      </div>
                    )}
                    {githubData.stats?.branch_commits_capped && (
                      <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>
                        {repoInfo.tracked_branch === "all branches" ? (
                          "Note: Multi-branch commit counts are tallied across recent branch commits."
                        ) : (
                          <>
                            Note: Non-default branch counts are tallied from the latest 500 commits on{" "}
                            <code>{repoInfo.tracked_branch}</code>.
                          </>
                        )}
                      </div>
                    )}
                    {githubData.stats?.contributors_truncated && period === "all" && (
                      <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>
                        Note: Showing top contributors stored for this repository.
                      </div>
                    )}

                    {rankedContributors.length === 0 ? (
                      <div style={{ textAlign: "center", padding: 16, color: "#666" }}>
                        No commits found on <code>{repoInfo.tracked_branch}</code>
                        {period !== "all" ? ` in ${periodLabel.toLowerCase()}` : ""}.
                      </div>
                    ) : (
                      <div style={{ overflowX: "auto" }}>
                        <table className="retro-table">
                          <thead>
                            <tr>
                              <th style={{ width: 64 }}>Rank</th>
                              <th>
                                {isPublicMode
                                  ? "GitHub Contributor"
                                  : "GitHub Contributor & Teammate"}
                              </th>
                              <th style={{ width: 195 }}>
                                {rankMode === "quality" ? "Quality Score" : "Commits"}
                              </th>
                              <th style={{ width: 145 }}>Valuable / Raw</th>
                              <th style={{ width: 65, textAlign: "center" }}>PRs</th>
                              <th style={{ width: 105, textAlign: "center" }}>Code Diff</th>
                              <th
                                style={{ width: 70, textAlign: "center" }}
                                title={`Active coding days (last ${period === "7d" ? "7d" : "30d"})`}
                              >
                                Days
                              </th>
                              {!isPublicMode && <th style={{ width: 165 }}>Latest Commit</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {rankedContributors.map(({ item: c, score, rank }, idx) => {
                              const pct =
                                maxCommitScore > 0 ? Math.round((score / maxCommitScore) * 100) : 0;
                              const share =
                                totalPrimaryCommitsScore > 0
                                  ? Math.round((score / totalPrimaryCommitsScore) * 100)
                                  : 0;
                              const rawCommits = getCommitRaw(c);
                              const valuableCommits = getCommitValuable(c);
                              const lowCommits = getCommitLow(c);
                              const prs = getCommitMergedPrs(c);
                              const days =
                                period === "7d"
                                  ? c.active_days_7d || 0
                                  : c.active_days_30d || 0;

                              const linkedTeammate = c.login
                                ? teammateByGitHub.get(c.login.toLowerCase())
                                : null;
                              const isMyRow = Boolean(
                                !isPublicMode &&
                                  currentUser &&
                                  linkedTeammate &&
                                  linkedTeammate.id === currentUser.id
                              );
                              const safeAvatar = safeHttpsHref(c.avatar_url);
                              const safeProfile = safeHttpsHref(c.html_url);

                              return (
                                <tr
                                  key={c.key}
                                  style={{ background: isMyRow ? "#f3f9ff" : undefined }}
                                >
                                  <td style={{ whiteSpace: "nowrap" }}>{renderRankCell(rank, idx)}</td>
                                  <td>
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 6,
                                        flexWrap: "wrap"
                                      }}
                                    >
                                      {safeAvatar ? (
                                        <img
                                          src={safeAvatar}
                                          alt={c.login || c.name}
                                          className="lb-avatar"
                                        />
                                      ) : (
                                        <span className="lb-avatar-fallback">👤</span>
                                      )}

                                      {c.login && safeProfile ? (
                                        <a
                                          href={safeProfile}
                                          target="_blank"
                                          rel="noreferrer"
                                          style={{ fontWeight: "bold", color: "#0033cc" }}
                                        >
                                          @{c.login}
                                        </a>
                                      ) : (
                                        <strong>{c.login ? `@${c.login}` : c.name}</strong>
                                      )}

                                      {c.name && c.login && c.name.toLowerCase() !== c.login.toLowerCase() && (
                                        <span style={{ fontSize: 12, color: "#555" }}>({c.name})</span>
                                      )}

                                      {c.is_bot && <span className="lb-bot-pill">BOT</span>}
                                      {c.type === "Anonymous" && (
                                        <span
                                          style={{ fontSize: 11, color: "#777" }}
                                          title={
                                            isPublicMode
                                              ? "Commit email is not linked to a GitHub account"
                                              : "Commit email is not linked to a GitHub account, so [this is me] is unavailable"
                                          }
                                        >
                                          (git author)
                                        </span>
                                      )}

                                      {!isPublicMode && (
                                        linkedTeammate ? (
                                          <>
                                            <span
                                              className="user-badge"
                                              style={{
                                                backgroundColor:
                                                  linkedTeammate.badge_color || "#cce0ff"
                                              }}
                                              title={`Teammate: ${linkedTeammate.display_name}`}
                                            >
                                              @{linkedTeammate.username}
                                            </span>
                                            {isMyRow && (
                                              <span className="lb-you-pill">(you)</span>
                                            )}
                                            {canSelfLinkGitHub && isMyRow && (
                                              <button
                                                type="button"
                                                className="task-delete"
                                                style={{ fontSize: 10 }}
                                                disabled={Boolean(linkingLogin)}
                                                onClick={() => handleLinkMyGitHub("")}
                                                title="Unlink your GitHub username"
                                              >
                                                [unlink]
                                              </button>
                                            )}
                                          </>
                                        ) : (
                                          canSelfLinkGitHub &&
                                          c.login &&
                                          !c.is_bot && (
                                            <button
                                              type="button"
                                              className="task-edit-link"
                                              style={{ fontSize: 10 }}
                                              disabled={Boolean(linkingLogin)}
                                              onClick={() => handleLinkMyGitHub(c.login)}
                                              title={
                                                currentUser?.github_username
                                                  ? `Switch your linked GitHub account from @${currentUser.github_username} to @${c.login}`
                                                  : `Pair @${c.login} with your GoodOld Kanban account`
                                              }
                                            >
                                              {linkingLogin === c.login ? "linking..." : "[this is me]"}
                                            </button>
                                          )
                                        )
                                      )}
                                    </div>
                                  </td>
                                  <td>
                                    <div className="lb-score-cell">
                                      <strong className="lb-score-num">
                                        {score}
                                        {rankMode === "quality" ? "p" : ""}
                                      </strong>
                                      <div className="lb-bar-track" title={`${score} (${share}%)`}>
                                        <div
                                          className="lb-bar-fill lb-bar-commits"
                                          style={{ width: `${pct}%` }}
                                        />
                                      </div>
                                      <span style={{ fontSize: 11, color: "#666", minWidth: 28, textAlign: "right" }}>
                                        {share}%
                                      </span>
                                    </div>
                                  </td>
                                  <td
                                    style={{ fontSize: 12 }}
                                    title={`${valuableCommits} valuable, ${lowCommits} low-signal${
                                      period === "all" && c.merge_commits
                                        ? `, ${c.merge_commits} merge`
                                        : ""
                                    } out of ${rawCommits} commit(s)`}
                                  >
                                    <strong>{valuableCommits}</strong> / {rawCommits}
                                    {lowCommits > 0 && (
                                      <span
                                        className="lb-quality-pill lb-q-low"
                                        style={{ marginLeft: 4 }}
                                        title="Low-signal / trivial / tiny / burst commits"
                                      >
                                        ⚠ {lowCommits}
                                      </span>
                                    )}
                                  </td>
                                  <td style={{ textAlign: "center", fontWeight: "bold", color: "#003366" }}>
                                    {prs}
                                  </td>
                                  <td style={{ textAlign: "center", fontSize: 11, whiteSpace: "nowrap" }}>
                                    <span style={{ color: "#116611", fontWeight: "bold" }}>
                                      +{c.code_additions || 0}
                                    </span>{" "}
                                    /{" "}
                                    <span style={{ color: "#990000" }}>
                                      -{c.code_deletions || 0}
                                    </span>
                                  </td>
                                  <td style={{ textAlign: "center", fontSize: 12 }}>{days}</td>
                                  {!isPublicMode && (
                                    <td style={{ fontSize: 12 }}>
                                      {c.last_commit_at ? (
                                        <div>
                                          <span style={{ color: "#555", whiteSpace: "nowrap" }}>
                                            {formatShortDate(c.last_commit_at)}
                                          </span>
                                          {c.last_commit_message && (
                                            <div
                                              className="lb-commit-msg"
                                              style={{ maxWidth: 160 }}
                                              title={c.last_commit_message}
                                            >
                                              {c.last_commit_message}
                                            </div>
                                          )}
                                        </div>
                                      ) : (
                                        <span style={{ color: "#888" }}>—</span>
                                      )}
                                    </td>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* RECENT COMMITS QUALITY BREAKDOWN (TEAM ONLY) */}
                    {!isPublicMode && showRecentCommits && recentCommits.length > 0 && (
                      <div style={{ marginTop: 12 }}>
                        <div style={{ fontWeight: "bold", fontSize: 12, color: "#003366", marginBottom: 4 }}>
                          🕒 Commit Quality Breakdown on {repoInfo.tracked_branch}
                        </div>
                        <div style={{ overflowX: "auto" }}>
                          <table className="retro-table">
                            <thead>
                              <tr>
                                <th style={{ width: 70 }}>Commit</th>
                                <th style={{ width: 130 }}>Author</th>
                                <th>Message</th>
                                <th style={{ width: 105 }}>Quality</th>
                                <th style={{ width: 205 }}>Reason / Diff</th>
                                <th style={{ width: 115 }}>Date</th>
                              </tr>
                            </thead>
                            <tbody>
                              {recentCommits.map((rc, idx) => {
                                const safeCommitHref = safeHttpsHref(rc.html_url);
                                return (
                                  <tr key={`${rc.sha}-${idx}`}>
                                    <td style={{ fontFamily: "monospace", fontSize: 12 }}>
                                      {safeCommitHref ? (
                                        <a href={safeCommitHref} target="_blank" rel="noreferrer">
                                          {rc.sha}
                                        </a>
                                      ) : (
                                        rc.sha
                                      )}
                                    </td>
                                    <td style={{ fontSize: 12 }}>
                                      {rc.author_login ? `@${rc.author_login}` : rc.author_name}
                                    </td>
                                    <td style={{ fontSize: 12 }}>{rc.message}</td>
                                    <td>
                                      {rc.quality === "merge" ? (
                                        <span className="lb-quality-pill lb-q-merge">MERGE</span>
                                      ) : rc.quality === "low" ? (
                                        <span className="lb-quality-pill lb-q-low">⚠ LOW SIGNAL</span>
                                      ) : (
                                        <span className="lb-quality-pill lb-q-valuable">✓ VALUABLE</span>
                                      )}
                                    </td>
                                    <td style={{ fontSize: 11, color: "#444" }}>
                                      {rc.quality_reason || "—"}
                                    </td>
                                    <td style={{ fontSize: 11, color: "#555", whiteSpace: "nowrap" }}>
                                      {formatSyncTime(rc.date)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
