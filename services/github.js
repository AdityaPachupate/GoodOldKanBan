import crypto from "node:crypto";

const GITHUB_API_BASE = "https://api.github.com";
const OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const BRANCH_RE = /^[^\s?#\\]+$/;
const MAX_STORED_CONTRIBUTORS = 150;
const MAX_STORED_RECENT_COMMITS = 25;
const MAX_DETAILS_CACHE_SHAS = 100;
const STATS_SCHEMA_VERSION = 2;

const etagCache = new Map();

const TRIVIAL_MSG_RE =
  /^(wip|test|testing|tmp|temp|fix|fixed|fixes|update|updated|updates|cleanup|clean up|typo|typos|misc|minor|changes|change|asdf|qwerty|commit|save|saved|push|check|stuff|oops|ok|done|revert|lint|format|formatting|refactor|debug|init|initial commit|update readme(\.md)?|readme|bump|test commit)[\s.!?\-0-9]*$/i;

const NON_CODE_FILE_PATTERNS = [
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|gemfile\.lock|cargo\.lock|composer\.lock|poetry\.lock|pipfile\.lock|go\.sum)$/i,
  /(^|\/)(dist|build|out|coverage|\.next|\.nuxt)\//i,
  /\.(min\.js|min\.css|map|snap|lock|png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|pdf|zip|gz|tar)$/i
];

export class GitHubApiError extends Error {
  constructor(message, statusCode = 502) {
    super(message);
    this.name = "GitHubApiError";
    this.statusCode = statusCode;
  }
}

export function sanitizeHttpsUrl(rawUrl, allowedHosts = null) {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol !== "https:") return "";
    if (Array.isArray(allowedHosts) && !allowedHosts.includes(parsed.hostname.toLowerCase())) {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

export function normalizeGitHubUsername(rawInput) {
  let val = String(rawInput ?? "").trim();
  if (!val) {
    return { username: "" };
  }
  val = val.replace(/^https?:\/\/(?:www\.)?github\.com\//i, "");
  val = val.replace(/^@+/, "");
  val = val.split(/[/?#]/)[0].trim();

  if (!USERNAME_RE.test(val)) {
    return {
      error: "GitHub username must be 1-39 alphanumeric characters or single internal hyphens."
    };
  }
  return { username: val };
}

export function isGitHubOwnerAllowed(owner) {
  const rawList = (process.env.ALLOWED_GITHUB_OWNERS || "").trim();
  if (!rawList) return true;
  const allowed = new Set(
    rawList
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  return allowed.size === 0 || allowed.has(String(owner || "").toLowerCase());
}

export function parseGitHubRepoUrl(rawInput, explicitBranch = "") {
  const input = String(rawInput ?? "").trim();
  if (!input) {
    return { error: "GitHub repository URL is required." };
  }

  let owner = "";
  let repo = "";
  let branchFromUrl = "";

  const sshMatch = input.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (sshMatch) {
    owner = sshMatch[1];
    repo = sshMatch[2];
  } else if (/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(input)) {
    const parts = input.split("/");
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, "");
  } else {
    let urlString = input;
    if (/^(?:www\.)?github\.com\//i.test(urlString)) {
      urlString = `https://${urlString}`;
    }

    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return {
        error: "Please enter a valid GitHub repository URL (e.g. https://github.com/owner/repo) or owner/repo."
      };
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { error: "Only http/https GitHub repository URLs are supported." };
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      return { error: "URL must point to github.com (e.g. https://github.com/owner/repo)." };
    }

    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      return { error: "GitHub URL must include both owner and repository name (github.com/owner/repo)." };
    }

    owner = segments[0];
    repo = segments[1].replace(/\.git$/i, "");

    if (segments.length >= 4 && (segments[2] === "tree" || segments[2] === "commits")) {
      try {
        branchFromUrl = decodeURIComponent(segments.slice(3).join("/"));
      } catch {
        return { error: "Invalid URL encoding in GitHub branch path." };
      }
    }
  }

  if (!OWNER_RE.test(owner)) {
    return { error: "Invalid GitHub owner/organization name." };
  }
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") {
    return { error: "Invalid GitHub repository name." };
  }
  if (!isGitHubOwnerAllowed(owner)) {
    return { error: `GitHub owner "${owner}" is not in ALLOWED_GITHUB_OWNERS.` };
  }

  const branch = String(explicitBranch || branchFromUrl || "").trim();
  if (branch && (!BRANCH_RE.test(branch) || branch.includes("..") || branch.length > 120)) {
    return { error: "Invalid GitHub branch name." };
  }

  return {
    owner,
    repo,
    branch,
    canonicalUrl: `https://github.com/${owner}/${repo}`
  };
}

export function isNonCodeOrGeneratedFile(filename) {
  const f = String(filename || "").trim();
  if (!f) return true;
  return NON_CODE_FILE_PATTERNS.some((re) => re.test(f));
}

export function isTrivialCommitMessage(message) {
  const line = firstLine(message);
  if (!line) return true;
  const withoutPrefix = line.replace(/^[a-z]+(?:\([^)]*\))?:\s*/i, "").trim();
  if (TRIVIAL_MSG_RE.test(line) || TRIVIAL_MSG_RE.test(withoutPrefix)) {
    return true;
  }
  const alphaLen = withoutPrefix.replace(/[^a-z0-9]/gi, "").length;
  return alphaLen < 6;
}

export function classifyCommit({
  message = "",
  parentsCount = 1,
  detail = null,
  isBurst = false,
  isDuplicateMsg = false
}) {
  const line = firstLine(message);
  const isMerge =
    Number(parentsCount) > 1 ||
    /^merge\s+(pull\s+request|branch|remote-tracking|tag)\b/i.test(line);

  if (isMerge) {
    return { quality: "merge", reason: "Merge commit" };
  }

  const trivialMsg = isTrivialCommitMessage(line);

  if (detail) {
    const codeLines = (Number(detail.code_additions) || 0) + (Number(detail.code_deletions) || 0);
    const codeFiles = Number(detail.code_files) || 0;
    const totalFiles = Number(detail.total_files) || 0;

    if (totalFiles > 0 && codeFiles === 0) {
      return { quality: "low", reason: "Lockfile / generated assets only" };
    }
    if (codeLines < 5 && trivialMsg) {
      return { quality: "low", reason: `Trivial message & tiny diff (${codeLines} lines)` };
    }
    if (codeLines < 5) {
      return { quality: "low", reason: `Tiny code change (${codeLines} line${codeLines === 1 ? "" : "s"})` };
    }
    if (trivialMsg) {
      return { quality: "low", reason: "Vague/trivial commit message" };
    }
    if (isDuplicateMsg) {
      return { quality: "low", reason: "Repeated commit message" };
    }
    if (isBurst && codeLines < 15) {
      return { quality: "low", reason: "Rapid small burst commit (<10m)" };
    }
    return {
      quality: "valuable",
      reason: `+${detail.code_additions}/-${detail.code_deletions} across ${codeFiles} code file${codeFiles === 1 ? "" : "s"}`
    };
  }

  if (trivialMsg) {
    return { quality: "low", reason: "Vague/trivial commit message" };
  }
  if (isDuplicateMsg) {
    return { quality: "low", reason: "Repeated commit message" };
  }
  if (isBurst) {
    return { quality: "low", reason: "Rapid burst commit (<10m)" };
  }
  return { quality: "valuable", reason: "Descriptive authored commit" };
}

function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (!match) continue;
    try {
      const parsed = new URL(match[1]);
      if (parsed.origin === GITHUB_API_BASE) {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed link header
    }
  }
  return null;
}

function buildGitHubHeaders(extraHeaders = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "GoodOldKanBan-Leaderboard",
    "X-GitHub-Api-Version": "2022-11-28",
    ...extraHeaders
  };
  const token = (process.env.GITHUB_TOKEN || "").trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function githubRequest(
  url,
  fetchImpl,
  { allow403TooLarge = false, allowPrUnavailable = false, useEtag = false, persistedEtag = "" } = {}
) {
  let currentUrl = url;
  let res;
  const cachedEntry = useEtag ? etagCache.get(url) : null;
  const requestEtag = cachedEntry?.etag || persistedEtag || "";

  for (let hop = 0; hop <= 3; hop += 1) {
    const extra = requestEtag && hop === 0 ? { "If-None-Match": requestEtag } : {};
    try {
      res = await fetchImpl(currentUrl, {
        method: "GET",
        headers: buildGitHubHeaders(extra),
        redirect: "manual",
        signal: AbortSignal.timeout(12_000)
      });
    } catch (err) {
      throw new GitHubApiError(`Failed to reach GitHub API: ${err.message}`, 502);
    }

    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers?.get?.("location");
      if (!loc || hop === 3) {
        throw new GitHubApiError("GitHub API redirect limit exceeded.", 502);
      }
      let nextTarget;
      try {
        nextTarget = new URL(loc, currentUrl);
      } catch {
        throw new GitHubApiError("Invalid redirect target from GitHub API.", 502);
      }
      if (nextTarget.origin !== GITHUB_API_BASE) {
        throw new GitHubApiError("Blocked cross-origin redirect from GitHub API.", 502);
      }
      currentUrl = nextTarget.toString();
      continue;
    }
    break;
  }

  const remainingHeader = res.headers?.get?.("x-ratelimit-remaining");
  const rateLimitRemaining =
    remainingHeader !== null && remainingHeader !== undefined && remainingHeader !== ""
      ? Number(remainingHeader)
      : null;

  if (res.status === 304 && cachedEntry) {
    return {
      status: 304,
      data: cachedEntry.data,
      nextUrl: cachedEntry.nextUrl,
      rateLimitRemaining,
      etag: cachedEntry.etag
    };
  }
  if (res.status === 304 && persistedEtag) {
    return {
      status: 304,
      data: null,
      nextUrl: null,
      rateLimitRemaining,
      etag: res.headers?.get?.("etag") || persistedEtag,
      fromPersistedEtag: true
    };
  }

  if (res.status === 202) {
    return { status: 202, data: null, nextUrl: null, rateLimitRemaining, etag: "" };
  }

  if (res.status === 204 || res.status === 409) {
    return { status: res.status, data: [], nextUrl: null, rateLimitRemaining, etag: "" };
  }

  const body = await res.json().catch(() => null);

  if (!res.ok) {
    const resetHeader = res.headers?.get?.("x-ratelimit-reset");
    const retryAfter = res.headers?.get?.("retry-after");
    const isRateLimit =
      res.status === 429 ||
      (res.status === 403 &&
        (remainingHeader === "0" || Boolean(retryAfter) || /rate limit/i.test(body?.message || "")));

    if (allow403TooLarge && res.status === 403 && /too large/i.test(body?.message || "")) {
      return { status: 403, tooLarge: true, data: [], nextUrl: null, rateLimitRemaining, etag: "" };
    }
    if (allowPrUnavailable && (res.status === 404 || res.status === 410 || res.status === 403)) {
      if (!isRateLimit) {
        return { status: res.status, data: [], nextUrl: null, rateLimitRemaining, etag: "" };
      }
    }

    if (isRateLimit) {
      const resetSeconds = resetHeader ? Number(resetHeader) : NaN;
      const resetHint =
        Number.isFinite(resetSeconds) && resetSeconds > 0
          ? ` Resets at ${new Date(resetSeconds * 1000).toLocaleTimeString("en-US")}.`
          : retryAfter
            ? ` Retry after ${retryAfter}s.`
            : "";
      throw new GitHubApiError(
        `GitHub API rate limit reached.${resetHint} Configure GITHUB_TOKEN on the server for higher limits.`,
        429
      );
    }
    if (res.status === 401) {
      throw new GitHubApiError("GitHub API authentication failed. Check server GITHUB_TOKEN.", 502);
    }
    if (res.status === 404) {
      throw new GitHubApiError(
        body?.message || "GitHub repository or branch not found (or repository is private).",
        404
      );
    }
    throw new GitHubApiError(
      body?.message || `GitHub API returned status ${res.status}.`,
      res.status >= 400 && res.status < 500 ? res.status : 502
    );
  }

  const nextUrl = parseNextLink(res.headers?.get?.("link"));
  const etag = res.headers?.get?.("etag") || "";
  if (useEtag && etag && body !== null) {
    if (etagCache.size >= 250) {
      const firstKey = etagCache.keys().next().value;
      etagCache.delete(firstKey);
    }
    etagCache.set(url, { etag, data: body, nextUrl });
  }

  return {
    status: res.status,
    data: body,
    nextUrl,
    rateLimitRemaining,
    etag: etag || cachedEntry?.etag || persistedEtag || ""
  };
}

function hashAnonKey(name, email) {
  const digest = crypto
    .createHash("sha256")
    .update(`${String(name || "").toLowerCase()}|${String(email || "").toLowerCase()}`)
    .digest("hex")
    .slice(0, 12);
  return `anon:${digest}`;
}

function isBotLogin(login, type) {
  if (type === "Bot") return true;
  return typeof login === "string" && login.toLowerCase().endsWith("[bot]");
}

function firstLine(message) {
  return String(message || "").split(/\r?\n/)[0].trim().slice(0, 160);
}

function toUtcDayKey(dateMs) {
  return new Date(dateMs).toISOString().slice(0, 10);
}

function getCommitDateIso(commit) {
  return commit?.commit?.author?.date || commit?.commit?.committer?.date || null;
}

function getCommitDateMs(commit) {
  const dateIso = getCommitDateIso(commit);
  return dateIso ? Date.parse(dateIso) : NaN;
}

function summarizeCommitDetails(commitPayload) {
  const files = Array.isArray(commitPayload?.files) ? commitPayload.files : [];
  let codeAdditions = 0;
  let codeDeletions = 0;
  let codeFiles = 0;
  for (const f of files) {
    if (!isNonCodeOrGeneratedFile(f?.filename)) {
      codeFiles += 1;
      codeAdditions += Number(f?.additions) || 0;
      codeDeletions += Number(f?.deletions) || 0;
    }
  }
  return {
    code_additions: codeAdditions,
    code_deletions: codeDeletions,
    code_files: codeFiles,
    total_files: files.length
  };
}

function computeQualityScore({
  totalCommits = 0,
  analyzedCommits = 0,
  valuableCommits = 0,
  mergedPrs = 0,
  activeDays = 0,
  forWindow = false
}) {
  const unanalyzed = forWindow ? 0 : Math.max(0, totalCommits - analyzedCommits);
  return valuableCommits * 3 + mergedPrs * 5 + activeDays * 2 + unanalyzed;
}

function summarizeRecentCommits(commits, nowMs, detailsCache = {}, mergedPrs = []) {
  const ms7d = 7 * 24 * 60 * 60 * 1000;
  const ms30d = 30 * 24 * 60 * 60 * 1000;
  const maxFutureSkewMs = 5 * 60 * 1000;
  const byLogin = new Map();
  const byAnon = new Map();
  const recentCommits = [];

  // Pre-compute per-author burst and duplicate-message markers
  const authorHistory = new Map();
  const parsedCommits = commits.map((c) => {
    const login = c?.author?.login || "";
    const commitAuthorName = c?.commit?.author?.name || login || "Unknown";
    const commitAuthorEmail = c?.commit?.author?.email || "";
    const dateIso = getCommitDateIso(c);
    const dateMs = dateIso ? Date.parse(dateIso) : NaN;
    const msg = firstLine(c?.commit?.message);
    const bucketKey = login
      ? `u:${login.toLowerCase()}`
      : `a:${commitAuthorName.toLowerCase()}|${commitAuthorEmail.toLowerCase()}`;
    const parentsCount = Array.isArray(c?.parents) ? c.parents.length : 1;
    const isMerge =
      parentsCount > 1 || /^merge\s+(pull\s+request|branch|remote-tracking|tag)\b/i.test(msg);

    if (!isMerge && !Number.isNaN(dateMs)) {
      if (!authorHistory.has(bucketKey)) authorHistory.set(bucketKey, []);
      authorHistory.get(bucketKey).push({ sha: c?.sha, dateMs, msgKey: msg.toLowerCase() });
    }
    return { c, login, commitAuthorName, commitAuthorEmail, dateIso, dateMs, msg, bucketKey, parentsCount };
  });

  const burstShas = new Set();
  const duplicateMsgShas = new Set();
  for (const list of authorHistory.values()) {
    list.sort((a, b) => a.dateMs - b.dateMs);
    let prevNonMerge = null;
    const seenMsgs = new Map();
    for (const item of list) {
      if (prevNonMerge && item.dateMs - prevNonMerge.dateMs < 10 * 60 * 1000) {
        burstShas.add(item.sha);
      }
      prevNonMerge = item;

      const lastSameMsgMs = seenMsgs.get(item.msgKey);
      if (lastSameMsgMs !== undefined && item.dateMs - lastSameMsgMs < 24 * 60 * 60 * 1000) {
        duplicateMsgShas.add(item.sha);
      }
      seenMsgs.set(item.msgKey, item.dateMs);
    }
  }

  for (const item of parsedCommits) {
    const { c, login, commitAuthorName, commitAuthorEmail, dateIso, dateMs, msg, parentsCount } = item;
    const sha = String(c?.sha || "");
    const detail = sha && detailsCache[sha] ? detailsCache[sha] : null;
    const verdict = classifyCommit({
      message: msg,
      parentsCount,
      detail,
      isBurst: burstShas.has(sha),
      isDuplicateMsg: duplicateMsgShas.has(sha)
    });

    if (recentCommits.length < MAX_STORED_RECENT_COMMITS) {
      recentCommits.push({
        sha: sha.slice(0, 7),
        full_sha: sha,
        html_url: sanitizeHttpsUrl(c?.html_url, ["github.com", "www.github.com"]),
        message: msg || "(no message)",
        author_login: login || null,
        author_name: commitAuthorName,
        author_avatar_url: sanitizeHttpsUrl(c?.author?.avatar_url, ["avatars.githubusercontent.com"]),
        date: dateIso,
        quality: verdict.quality,
        quality_reason: verdict.reason,
        code_additions: detail ? detail.code_additions : null,
        code_deletions: detail ? detail.code_deletions : null,
        code_files: detail ? detail.code_files : null
      });
    }

    const mapKey = login
      ? login.toLowerCase()
      : `${commitAuthorName.toLowerCase()}|${commitAuthorEmail.toLowerCase()}`;
    const targetMap = login ? byLogin : byAnon;
    let entry = targetMap.get(mapKey);
    if (!entry) {
      entry = {
        login: login || null,
        name: commitAuthorName,
        email: commitAuthorEmail,
        avatar_url: sanitizeHttpsUrl(c?.author?.avatar_url, ["avatars.githubusercontent.com"]),
        html_url: sanitizeHttpsUrl(c?.author?.html_url, ["github.com", "www.github.com"]),
        type: c?.author?.type || (login ? "User" : "Anonymous"),
        count: 0,
        commits_7d: 0,
        commits_30d: 0,
        valuable_commits: 0,
        valuable_commits_7d: 0,
        valuable_commits_30d: 0,
        low_signal_commits: 0,
        low_signal_commits_7d: 0,
        low_signal_commits_30d: 0,
        merge_commits: 0,
        code_additions: 0,
        code_deletions: 0,
        active_days_set: new Set(),
        daily_counts_30d: {},
        daily_prs_30d: {},
        merged_prs: 0,
        merged_prs_30d: 0,
        merged_prs_7d: 0,
        last_commit_ms: -Infinity,
        last_commit_at: null,
        last_commit_message: ""
      };
      targetMap.set(mapKey, entry);
    }

    entry.count += 1;
    if (verdict.quality === "merge") {
      entry.merge_commits += 1;
    } else if (verdict.quality === "low") {
      entry.low_signal_commits += 1;
    } else {
      entry.valuable_commits += 1;
    }

    if (detail) {
      entry.code_additions += detail.code_additions || 0;
      entry.code_deletions += detail.code_deletions || 0;
    }

    if (!Number.isNaN(dateMs)) {
      if (dateMs > entry.last_commit_ms && dateMs <= nowMs + maxFutureSkewMs) {
        entry.last_commit_ms = dateMs;
        entry.last_commit_at = dateIso;
        entry.last_commit_message = msg;
      }
      const age = nowMs - dateMs;
      if (age >= -maxFutureSkewMs && age <= ms30d) {
        const dayKey = toUtcDayKey(Math.min(dateMs, nowMs));
        if (verdict.quality !== "merge") {
          entry.active_days_set.add(dayKey);
        }

        if (!entry.daily_counts_30d[dayKey]) {
          entry.daily_counts_30d[dayKey] = { total: 0, valuable: 0, low: 0, merge: 0 };
        }
        entry.daily_counts_30d[dayKey].total += 1;
        if (verdict.quality === "merge") entry.daily_counts_30d[dayKey].merge += 1;
        else if (verdict.quality === "low") entry.daily_counts_30d[dayKey].low += 1;
        else entry.daily_counts_30d[dayKey].valuable += 1;

        entry.commits_30d += 1;
        if (verdict.quality === "valuable") entry.valuable_commits_30d += 1;
        if (verdict.quality === "low") entry.low_signal_commits_30d += 1;
      }
      if (age >= -maxFutureSkewMs && age <= ms7d) {
        entry.commits_7d += 1;
        if (verdict.quality === "valuable") entry.valuable_commits_7d += 1;
        if (verdict.quality === "low") entry.low_signal_commits_7d += 1;
      }
    }
  }

  for (const pr of mergedPrs) {
    if (!pr?.merged_at || !pr?.user?.login) continue;
    const prLogin = pr.user.login;
    const mapKey = prLogin.toLowerCase();
    let entry = byLogin.get(mapKey);
    if (!entry) {
      entry = {
        login: prLogin,
        name: prLogin,
        email: "",
        avatar_url: sanitizeHttpsUrl(pr.user.avatar_url, ["avatars.githubusercontent.com"]),
        html_url: sanitizeHttpsUrl(pr.user.html_url, ["github.com", "www.github.com"]),
        type: pr.user.type || "User",
        count: 0,
        commits_7d: 0,
        commits_30d: 0,
        valuable_commits: 0,
        valuable_commits_7d: 0,
        valuable_commits_30d: 0,
        low_signal_commits: 0,
        low_signal_commits_7d: 0,
        low_signal_commits_30d: 0,
        merge_commits: 0,
        code_additions: 0,
        code_deletions: 0,
        active_days_set: new Set(),
        daily_counts_30d: {},
        daily_prs_30d: {},
        merged_prs: 0,
        merged_prs_30d: 0,
        merged_prs_7d: 0,
        last_commit_ms: -Infinity,
        last_commit_at: null,
        last_commit_message: ""
      };
      byLogin.set(mapKey, entry);
    }

    entry.merged_prs += 1;
    const mergedMs = Date.parse(pr.merged_at);
    if (!Number.isNaN(mergedMs)) {
      const age = nowMs - mergedMs;
      if (age >= -maxFutureSkewMs && age <= ms30d) {
        entry.merged_prs_30d += 1;
        const dayKey = toUtcDayKey(Math.min(mergedMs, nowMs));
        entry.daily_prs_30d[dayKey] = (entry.daily_prs_30d[dayKey] || 0) + 1;
      }
      if (age >= -maxFutureSkewMs && age <= ms7d) {
        entry.merged_prs_7d += 1;
      }
    }
  }

  return { byLogin, byAnon, recentCommits };
}

export function recomputeRollingCommitWindows(stats, nowMs = Date.now()) {
  if (!stats || !Array.isArray(stats.contributors)) return stats;
  const ms7d = 7 * 24 * 60 * 60 * 1000;
  const ms30d = 30 * 24 * 60 * 60 * 1000;
  const cutoff7dDay = toUtcDayKey(nowMs - ms7d);
  const cutoff30dDay = toUtcDayKey(nowMs - ms30d);

  const contributors = stats.contributors.map((c) => {
    if (!c.daily_counts_30d || typeof c.daily_counts_30d !== "object") {
      const commitsAll = Number(c.commits) || 0;
      const commits30d = Number(c.commits_30d) || 0;
      const commits7d = Number(c.commits_7d) || 0;
      return {
        ...c,
        valuable_commits: c.valuable_commits ?? commitsAll,
        valuable_commits_30d: c.valuable_commits_30d ?? commits30d,
        valuable_commits_7d: c.valuable_commits_7d ?? commits7d,
        low_signal_commits: c.low_signal_commits ?? 0,
        low_signal_commits_30d: c.low_signal_commits_30d ?? 0,
        low_signal_commits_7d: c.low_signal_commits_7d ?? 0,
        merged_prs: c.merged_prs ?? 0,
        merged_prs_30d: c.merged_prs_30d ?? 0,
        merged_prs_7d: c.merged_prs_7d ?? 0,
        active_days_30d: c.active_days_30d ?? 0,
        active_days_7d: c.active_days_7d ?? 0,
        code_additions: c.code_additions ?? 0,
        code_deletions: c.code_deletions ?? 0,
        quality_score_all: c.quality_score_all ?? commitsAll,
        quality_score_30d: c.quality_score_30d ?? commits30d,
        quality_score_7d: c.quality_score_7d ?? commits7d
      };
    }
    let c7 = 0;
    let c30 = 0;
    let v7 = 0;
    let v30 = 0;
    let l7 = 0;
    let l30 = 0;
    let days7 = 0;
    let days30 = 0;

    for (const [day, rawBucket] of Object.entries(c.daily_counts_30d)) {
      const bucket =
        typeof rawBucket === "number"
          ? { total: rawBucket, valuable: rawBucket, low: 0, merge: 0 }
          : rawBucket || {};
      const tot = Number(bucket.total) || 0;
      const val = Number(bucket.valuable) || 0;
      const low = Number(bucket.low) || 0;
      const mrg = Number(bucket.merge) || 0;
      const hasNonMerge = tot - mrg > 0;

      if (day >= cutoff30dDay) {
        c30 += tot;
        v30 += val;
        l30 += low;
        if (hasNonMerge) days30 += 1;
      }
      if (day >= cutoff7dDay) {
        c7 += tot;
        v7 += val;
        l7 += low;
        if (hasNonMerge) days7 += 1;
      }
    }

    let prs7 = 0;
    let prs30 = 0;
    if (c.daily_prs_30d && typeof c.daily_prs_30d === "object") {
      for (const [day, count] of Object.entries(c.daily_prs_30d)) {
        const n = Number(count) || 0;
        if (day >= cutoff30dDay) prs30 += n;
        if (day >= cutoff7dDay) prs7 += n;
      }
    } else {
      prs7 = Number(c.merged_prs_7d) || 0;
      prs30 = Number(c.merged_prs_30d) || 0;
    }

    const totalCommits = Number(c.commits) || 0;
    const analyzedCommits = Number(c.analyzed_commits) || 0;
    const valuableAll = Number(c.valuable_commits) || 0;
    const mergedPrsAll = Number(c.merged_prs) || 0;

    return {
      ...c,
      commits_7d: c7,
      commits_30d: c30,
      valuable_commits_7d: v7,
      valuable_commits_30d: v30,
      low_signal_commits_7d: l7,
      low_signal_commits_30d: l30,
      merged_prs_7d: prs7,
      merged_prs_30d: prs30,
      active_days_30d: days30,
      active_days_7d: days7,
      quality_score_all: computeQualityScore({
        totalCommits,
        analyzedCommits,
        valuableCommits: valuableAll,
        mergedPrs: mergedPrsAll,
        activeDays: days30,
        forWindow: false
      }),
      quality_score_30d: computeQualityScore({
        valuableCommits: v30,
        mergedPrs: prs30,
        activeDays: days30,
        forWindow: true
      }),
      quality_score_7d: computeQualityScore({
        valuableCommits: v7,
        mergedPrs: prs7,
        activeDays: days7,
        forWindow: true
      })
    };
  });

  return { ...stats, contributors };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildContributorOutput({
  key,
  login,
  name,
  avatar_url,
  html_url,
  type,
  is_bot,
  totalCommits,
  recentMatch
}) {
  const analyzedCommits = recentMatch ? recentMatch.count : 0;
  const valuableCommits = recentMatch ? recentMatch.valuable_commits : 0;
  const mergedPrs = recentMatch ? recentMatch.merged_prs : 0;
  const activeDays30 = recentMatch ? recentMatch.active_days_set.size : 0;

  return {
    key,
    login,
    name,
    avatar_url,
    html_url,
    type,
    is_bot,
    commits: totalCommits,
    commits_30d: recentMatch ? recentMatch.commits_30d : 0,
    commits_7d: recentMatch ? recentMatch.commits_7d : 0,
    analyzed_commits: analyzedCommits,
    valuable_commits: valuableCommits,
    valuable_commits_30d: recentMatch ? recentMatch.valuable_commits_30d : 0,
    valuable_commits_7d: recentMatch ? recentMatch.valuable_commits_7d : 0,
    low_signal_commits: recentMatch ? recentMatch.low_signal_commits : 0,
    low_signal_commits_30d: recentMatch ? recentMatch.low_signal_commits_30d : 0,
    low_signal_commits_7d: recentMatch ? recentMatch.low_signal_commits_7d : 0,
    merge_commits: recentMatch ? recentMatch.merge_commits : 0,
    merged_prs: mergedPrs,
    merged_prs_30d: recentMatch ? recentMatch.merged_prs_30d : 0,
    merged_prs_7d: recentMatch ? recentMatch.merged_prs_7d : 0,
    active_days_30d: activeDays30,
    code_additions: recentMatch ? recentMatch.code_additions : 0,
    code_deletions: recentMatch ? recentMatch.code_deletions : 0,
    quality_score_all: computeQualityScore({
      totalCommits,
      analyzedCommits,
      valuableCommits,
      mergedPrs,
      activeDays: activeDays30,
      forWindow: false
    }),
    quality_score_30d: computeQualityScore({
      valuableCommits: recentMatch ? recentMatch.valuable_commits_30d : 0,
      mergedPrs: recentMatch ? recentMatch.merged_prs_30d : 0,
      activeDays: activeDays30,
      forWindow: true
    }),
    quality_score_7d: computeQualityScore({
      valuableCommits: recentMatch ? recentMatch.valuable_commits_7d : 0,
      mergedPrs: recentMatch ? recentMatch.merged_prs_7d : 0,
      activeDays: 0,
      forWindow: true
    }),
    daily_counts_30d: recentMatch ? recentMatch.daily_counts_30d : {},
    daily_prs_30d: recentMatch ? recentMatch.daily_prs_30d : {},
    last_commit_at: recentMatch ? recentMatch.last_commit_at : null,
    last_commit_message: recentMatch ? recentMatch.last_commit_message : ""
  };
}

export async function fetchGitHubCommitStats({
  owner,
  repo,
  branch = "",
  existingDetailsCache = {},
  existingStats = null,
  fetchImpl = fetch,
  sleepFn = defaultSleep,
  nowMs = Date.now()
}) {
  const useEtag = fetchImpl === fetch;
  const repoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const sameRepoForEtag =
    !existingStats?.repo?.full_name ||
    existingStats.repo.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase();
  const persistedRepoEtag =
    existingStats?.repo && sameRepoForEtag ? existingStats?._meta?.repo_etag || "" : "";

  const repoResp = await githubRequest(repoUrl, fetchImpl, {
    useEtag,
    persistedEtag: persistedRepoEtag
  });
  const rawRepoData = repoResp.data;
  let lastRemaining = repoResp.rateLimitRemaining;

  const resolvedOwner =
    rawRepoData?.owner?.login ||
    existingStats?.repo?.full_name?.split("/")?.[0] ||
    owner;
  if (!isGitHubOwnerAllowed(resolvedOwner)) {
    throw new GitHubApiError(
      `GitHub owner "${resolvedOwner}" is not in ALLOWED_GITHUB_OWNERS.`,
      403
    );
  }

  const allBranchesMode = branch === "*";
  const expectedDefaultBranch =
    rawRepoData?.default_branch || existingStats?.repo?.default_branch || "main";
  const expectedTrackedBranch = allBranchesMode
    ? "all branches"
    : branch || expectedDefaultBranch;

  const hasValidExistingStats =
    existingStats &&
    Array.isArray(existingStats.contributors) &&
    existingStats._meta?.schema_version === STATS_SCHEMA_VERSION &&
    !existingStats.stats_computing &&
    !existingStats.sync_warning &&
    existingStats.contributors.every((c) => c.quality_score_all !== undefined);

  const isSameTrackedBranch =
    expectedTrackedBranch === existingStats?.repo?.tracked_branch;
  const isSameRepoStats =
    !existingStats?.repo?.full_name ||
    existingStats.repo.full_name.toLowerCase() ===
      (rawRepoData?.full_name || `${owner}/${repo}`).toLowerCase();

  const canShortCircuit =
    Boolean(hasValidExistingStats) &&
    isSameRepoStats &&
    isSameTrackedBranch &&
    ((repoResp.status === 304 && Boolean(repoResp.fromPersistedEtag)) ||
      (repoResp.status === 304 && Boolean(rawRepoData)) ||
      (Boolean(rawRepoData?.pushed_at) &&
        existingStats?.repo?.pushed_at === rawRepoData.pushed_at));

  if (canShortCircuit) {
    const refreshedRepo = rawRepoData
      ? {
          full_name: rawRepoData.full_name || existingStats.repo?.full_name || `${owner}/${repo}`,
          html_url: sanitizeHttpsUrl(
            rawRepoData.html_url || existingStats.repo?.html_url || `https://github.com/${owner}/${repo}`,
            ["github.com", "www.github.com"]
          ),
          description: rawRepoData.description || "",
          is_private: Boolean(rawRepoData.private),
          default_branch: rawRepoData.default_branch || expectedDefaultBranch,
          tracked_branch: expectedTrackedBranch,
          stargazers_count: Number(rawRepoData.stargazers_count) || 0,
          open_issues_count: Number(rawRepoData.open_issues_count) || 0,
          pushed_at: rawRepoData.pushed_at || existingStats.repo?.pushed_at || null
        }
      : {
          ...(existingStats.repo || {}),
          tracked_branch: expectedTrackedBranch
        };

    const refreshedStats = {
      ...existingStats,
      repo: refreshedRepo,
      sync_warning: "",
      _meta: {
        schema_version: STATS_SCHEMA_VERSION,
        repo_etag: repoResp.etag || existingStats._meta?.repo_etag || ""
      }
    };
    return recomputeRollingCommitWindows(refreshedStats, nowMs);
  }

  const repoData = rawRepoData || {
    ...(existingStats?.repo || {}),
    private: Boolean(existingStats?.repo?.is_private ?? existingStats?.repo?.private),
    owner: { login: resolvedOwner }
  };

  const defaultBranch = repoData.default_branch || "main";
  const trackedBranch = allBranchesMode ? "all branches" : branch || defaultBranch;
  const usingDefaultBranch = !allBranchesMode && trackedBranch === defaultBranch;

  const ms30d = 30 * 24 * 60 * 60 * 1000;
  const cutoff30dMs = nowMs - ms30d;
  const hasToken = Boolean((process.env.GITHUB_TOKEN || "").trim());
  const maxInspect = hasToken ? 25 : 12;
  const minSafeQuota = hasToken ? 100 : 18;

  let rawContributors = [];
  let contributorsTruncated = false;
  let statsComputing = false;
  let contributorsFallback = false;
  let commitsList = [];
  let commitsWindowCapped = false;
  let branchCommitsCapped = false;
  const syncWarnings = [];

  if (allBranchesMode) {
    const branchesResp = await githubRequest(
      `${repoUrl}/branches?per_page=30`,
      fetchImpl,
      { useEtag }
    );
    lastRemaining = branchesResp.rateLimitRemaining ?? lastRemaining;
    const rawBranches = Array.isArray(branchesResp.data) ? branchesResp.data : [];

    const orderedBranches = [];
    const seenBranchNames = new Set();
    if (rawBranches.length > 0 && defaultBranch) {
      orderedBranches.push(defaultBranch);
      seenBranchNames.add(defaultBranch);
    }
    for (const b of rawBranches) {
      const name = b?.name;
      if (name && !seenBranchNames.has(name)) {
        orderedBranches.push(name);
        seenBranchNames.add(name);
      }
      if (orderedBranches.length >= 10) break;
    }

    if (rawBranches.length > 10 || branchesResp.nextUrl) {
      branchCommitsCapped = true;
    }

    const seenShas = new Set();
    const dedupedCommits = [];
    let fetchedBranches = 0;
    for (const bName of orderedBranches) {
      if (lastRemaining !== null && lastRemaining <= minSafeQuota) {
        if (dedupedCommits.length > 0) {
          branchCommitsCapped = true;
          syncWarnings.push("Some branches skipped to conserve GitHub API quota");
          break;
        }
        if (fetchedBranches > 0 && orderedBranches.length > fetchedBranches) {
          throw new GitHubApiError(
            "GitHub API quota too low to inspect remaining branches. Try again later or configure GITHUB_TOKEN.",
            429
          );
        }
      }
      try {
        const page = await githubRequest(
          `${repoUrl}/commits?sha=${encodeURIComponent(bName)}&per_page=100`,
          fetchImpl,
          { useEtag }
        );
        lastRemaining = page.rateLimitRemaining ?? lastRemaining;
        fetchedBranches += 1;
        if (page.nextUrl) {
          branchCommitsCapped = true;
        }
        const batch = Array.isArray(page.data) ? page.data : [];
        for (const c of batch) {
          const sha = String(c?.sha || "");
          if (sha) {
            if (seenShas.has(sha)) continue;
            seenShas.add(sha);
          }
          dedupedCommits.push(c);
        }
      } catch (err) {
        if (err instanceof GitHubApiError && err.statusCode === 429 && dedupedCommits.length > 0) {
          branchCommitsCapped = true;
          syncWarnings.push("Some branches skipped (GitHub API rate limit reached)");
          break;
        }
        throw err;
      }
    }

    dedupedCommits.sort((a, b) => {
      const msA = getCommitDateMs(a);
      const msB = getCommitDateMs(b);
      return (Number.isNaN(msB) ? -Infinity : msB) - (Number.isNaN(msA) ? -Infinity : msA);
    });
    commitsList = dedupedCommits;

    if (lastRemaining === null || lastRemaining > minSafeQuota) {
      try {
        const contribPage = await githubRequest(
          `${repoUrl}/contributors?per_page=100&anon=1`,
          fetchImpl,
          { allow403TooLarge: true, useEtag }
        );
        lastRemaining = contribPage.rateLimitRemaining ?? lastRemaining;
        if (contribPage.status !== 202 && !contribPage.tooLarge && Array.isArray(contribPage.data)) {
          rawContributors = contribPage.data;
          if (contribPage.nextUrl) {
            contributorsTruncated = true;
          }
        }
      } catch (err) {
        if (!(err instanceof GitHubApiError && err.statusCode === 429)) {
          throw err;
        }
        syncWarnings.push("All-time contributor totals skipped (GitHub API rate limit reached)");
      }
    }
  } else if (usingDefaultBranch) {
    let nextContribUrl = `${repoUrl}/contributors?per_page=100&anon=1`;
    let contribPageCount = 0;
    while (nextContribUrl && contribPageCount < 3) {
      let page = await githubRequest(nextContribUrl, fetchImpl, {
        allow403TooLarge: true,
        useEtag
      });
      lastRemaining = page.rateLimitRemaining ?? lastRemaining;
      if (page.status === 202 && contribPageCount === 0) {
        await sleepFn(1200);
        page = await githubRequest(nextContribUrl, fetchImpl, {
          allow403TooLarge: true,
          useEtag
        });
        lastRemaining = page.rateLimitRemaining ?? lastRemaining;
      }
      if (page.status === 202) {
        statsComputing = true;
        rawContributors = [];
        break;
      }
      if (page.tooLarge) {
        contributorsFallback = true;
        rawContributors = [];
        break;
      }
      if (Array.isArray(page.data)) {
        rawContributors = rawContributors.concat(page.data);
      }
      nextContribUrl = page.nextUrl;
      contribPageCount += 1;
    }
    if (nextContribUrl && !statsComputing && !contributorsFallback) {
      contributorsTruncated = true;
    }

    let allFetchedCommits = [];
    let nextCommitUrl = `${repoUrl}/commits?sha=${encodeURIComponent(trackedBranch)}&per_page=100`;
    let commitPageCount = 0;
    let reachedOlderThan30d = false;
    while (nextCommitUrl && commitPageCount < 3) {
      const page = await githubRequest(nextCommitUrl, fetchImpl, { useEtag });
      lastRemaining = page.rateLimitRemaining ?? lastRemaining;
      const batch = Array.isArray(page.data) ? page.data : [];
      allFetchedCommits = allFetchedCommits.concat(batch);
      nextCommitUrl = page.nextUrl;
      commitPageCount += 1;
      if (batch.length === 0) break;

      const lastCommitDateMs = getCommitDateMs(batch[batch.length - 1]);
      if (!Number.isNaN(lastCommitDateMs) && lastCommitDateMs < cutoff30dMs) {
        reachedOlderThan30d = true;
        break;
      }
    }

    const recentCommits30d = allFetchedCommits.filter((c) => {
      const dateMs = getCommitDateMs(c);
      return Number.isNaN(dateMs) || dateMs >= cutoff30dMs;
    });
    commitsList =
      recentCommits30d.length > 0 ? recentCommits30d : allFetchedCommits.slice(0, 25);
    commitsWindowCapped = Boolean(nextCommitUrl && !reachedOlderThan30d);
  } else {
    let nextCommitUrl = `${repoUrl}/commits?sha=${encodeURIComponent(trackedBranch)}&per_page=100`;
    let commitPageCount = 0;
    while (nextCommitUrl && commitPageCount < 5) {
      const page = await githubRequest(nextCommitUrl, fetchImpl, { useEtag });
      lastRemaining = page.rateLimitRemaining ?? lastRemaining;
      const batch = Array.isArray(page.data) ? page.data : [];
      commitsList = commitsList.concat(batch);
      nextCommitUrl = page.nextUrl;
      commitPageCount += 1;
      if (batch.length === 0) break;
    }
    if (nextCommitUrl) {
      branchCommitsCapped = true;
    }
  }

  // Fetch recent closed/merged PRs (1 request) to identify reviewed/landed PR work
  let mergedPrs = [];
  if (commitsList.length > 0) {
    try {
      const prPage = await githubRequest(
        `${repoUrl}/pulls?state=closed&sort=updated&direction=desc&per_page=50`,
        fetchImpl,
        { allowPrUnavailable: true, useEtag }
      );
      lastRemaining = prPage.rateLimitRemaining ?? lastRemaining;
      if (Array.isArray(prPage.data)) {
        mergedPrs = prPage.data.filter((pr) => Boolean(pr?.merged_at));
      }
    } catch (err) {
      if (err instanceof GitHubApiError && err.statusCode === 429) {
        syncWarnings.push("Merged PR stats skipped (GitHub API rate limit reached)");
      } else {
        syncWarnings.push("Merged PR stats temporarily unavailable from GitHub");
      }
      mergedPrs = [];
    }
  }

  // Budget-aware diff inspection for latest non-merge commits (cached by immutable SHA)
  const initialCacheSource =
    existingDetailsCache && Object.keys(existingDetailsCache).length > 0
      ? existingDetailsCache
      : existingStats?.commit_details_cache || {};
  const detailsCache = { ...initialCacheSource };
  let inspectedNow = 0;
  let skippedDiffsForQuota = false;
  let skippedDiffsForRateLimit = false;
  let skippedDiffsForError = false;

  for (const c of commitsList.slice(0, maxInspect)) {
    const sha = String(c?.sha || "");
    if (!sha || detailsCache[sha]) continue;
    const isMerge = Array.isArray(c?.parents) && c.parents.length > 1;
    if (isMerge) continue;
    if (lastRemaining !== null && lastRemaining <= minSafeQuota) {
      skippedDiffsForQuota = true;
      break;
    }
    if (inspectedNow >= maxInspect) break;

    try {
      const detailResp = await githubRequest(
        `${repoUrl}/commits/${encodeURIComponent(sha)}`,
        fetchImpl,
        { useEtag: false }
      );
      lastRemaining = detailResp.rateLimitRemaining ?? lastRemaining;
      if (detailResp.data && typeof detailResp.data === "object") {
        detailsCache[sha] = summarizeCommitDetails(detailResp.data);
      }
      inspectedNow += 1;
    } catch (err) {
      if (err instanceof GitHubApiError && err.statusCode === 429) {
        skippedDiffsForRateLimit = true;
        break;
      }
      skippedDiffsForError = true;
    }
  }

  if (skippedDiffsForRateLimit) {
    syncWarnings.push("Some commit code diffs skipped (GitHub API rate limit reached)");
  } else if (skippedDiffsForQuota) {
    syncWarnings.push("Some commit code diffs skipped to conserve GitHub API quota");
  } else if (skippedDiffsForError) {
    syncWarnings.push("Some commit code diffs could not be fetched from GitHub");
  }

  // Keep commit_details_cache bounded to latest SHAs
  const trimmedCache = {};
  for (const c of commitsList.slice(0, MAX_DETAILS_CACHE_SHAS)) {
    const sha = String(c?.sha || "");
    if (sha && detailsCache[sha]) {
      trimmedCache[sha] = detailsCache[sha];
    }
  }

  const { byLogin, byAnon, recentCommits } = summarizeRecentCommits(
    commitsList,
    nowMs,
    trimmedCache,
    mergedPrs
  );

  let contributors = [];
  const seenLogins = new Set();
  const seenAnonKeys = new Set();

  if ((usingDefaultBranch || allBranchesMode) && rawContributors.length > 0) {
    contributors = rawContributors.map((c) => {
      if (c.type === "Anonymous") {
        const anonName = c.name || "Unknown Author";
        const anonEmail = c.email || "";
        const anonKey = hashAnonKey(anonName, anonEmail);
        seenAnonKeys.add(anonKey);

        const exactAnonMatch = byAnon.get(
          `${anonName.toLowerCase()}|${anonEmail.toLowerCase()}`
        );

        return buildContributorOutput({
          key: anonKey,
          login: null,
          name: anonName,
          avatar_url: "",
          html_url: "",
          type: "Anonymous",
          is_bot: false,
          totalCommits: Math.max(Number(c.contributions) || 0, exactAnonMatch?.count || 0),
          recentMatch: exactAnonMatch
        });
      }

      const login = c.login || "";
      if (login) seenLogins.add(login.toLowerCase());
      const recentMatch = login ? byLogin.get(login.toLowerCase()) : null;
      const bot = isBotLogin(login, c.type);

      return buildContributorOutput({
        key: `user:${login.toLowerCase()}`,
        login,
        name: recentMatch?.name || login,
        avatar_url: sanitizeHttpsUrl(c.avatar_url, ["avatars.githubusercontent.com"]),
        html_url: sanitizeHttpsUrl(
          c.html_url || (login ? `https://github.com/${login}` : ""),
          ["github.com", "www.github.com"]
        ),
        type: c.type || "User",
        is_bot: bot,
        totalCommits: Math.max(Number(c.contributions) || 0, recentMatch?.count || 0),
        recentMatch
      });
    });

    // Include contributors seen in recent commits/PRs who were missing or truncated in /contributors
    for (const entry of byLogin.values()) {
      if (!seenLogins.has(entry.login.toLowerCase())) {
        contributors.push(
          buildContributorOutput({
            key: `user:${entry.login.toLowerCase()}`,
            login: entry.login,
            name: entry.name || entry.login,
            avatar_url: entry.avatar_url,
            html_url: entry.html_url || sanitizeHttpsUrl(`https://github.com/${entry.login}`, ["github.com"]),
            type: entry.type || "User",
            is_bot: isBotLogin(entry.login, entry.type),
            totalCommits: entry.count,
            recentMatch: entry
          })
        );
      }
    }
    for (const entry of byAnon.values()) {
      const anonKey = hashAnonKey(entry.name, entry.email);
      if (!seenAnonKeys.has(anonKey)) {
        seenAnonKeys.add(anonKey);
        contributors.push(
          buildContributorOutput({
            key: anonKey,
            login: null,
            name: entry.name,
            avatar_url: "",
            html_url: "",
            type: "Anonymous",
            is_bot: false,
            totalCommits: entry.count,
            recentMatch: entry
          })
        );
      }
    }
  } else {
    for (const entry of byLogin.values()) {
      contributors.push(
        buildContributorOutput({
          key: `user:${entry.login.toLowerCase()}`,
          login: entry.login,
          name: entry.name || entry.login,
          avatar_url: entry.avatar_url,
          html_url: entry.html_url || sanitizeHttpsUrl(`https://github.com/${entry.login}`, ["github.com"]),
          type: entry.type || "User",
          is_bot: isBotLogin(entry.login, entry.type),
          totalCommits: entry.count,
          recentMatch: entry
        })
      );
    }
    for (const entry of byAnon.values()) {
      contributors.push(
        buildContributorOutput({
          key: hashAnonKey(entry.name, entry.email),
          login: null,
          name: entry.name,
          avatar_url: "",
          html_url: "",
          type: "Anonymous",
          is_bot: false,
          totalCommits: entry.count,
          recentMatch: entry
        })
      );
    }
  }

  contributors.sort((a, b) => {
    if (b.commits !== a.commits) return b.commits - a.commits;
    if (b.quality_score_all !== a.quality_score_all) return b.quality_score_all - a.quality_score_all;
    return String(a.name || a.login || "").localeCompare(String(b.name || b.login || ""));
  });

  const totalCommits = contributors.reduce((sum, c) => sum + c.commits, 0);
  const totalCommitsHuman = contributors
    .filter((c) => !c.is_bot)
    .reduce((sum, c) => sum + c.commits, 0);

  const rawStats = {
    repo: {
      full_name: repoData.full_name || `${owner}/${repo}`,
      html_url: sanitizeHttpsUrl(
        repoData.html_url || `https://github.com/${owner}/${repo}`,
        ["github.com", "www.github.com"]
      ),
      description: repoData.description || "",
      is_private: Boolean(repoData.private),
      default_branch: defaultBranch,
      tracked_branch: trackedBranch,
      stargazers_count: Number(repoData.stargazers_count) || 0,
      open_issues_count: Number(repoData.open_issues_count) || 0,
      pushed_at: repoData.pushed_at || null
    },
    contributors: contributors.slice(0, MAX_STORED_CONTRIBUTORS),
    recent_commits: recentCommits,
    commit_details_cache: trimmedCache,
    total_commits: totalCommits,
    total_commits_human: totalCommitsHuman,
    analyzed_commits_count: commitsList.length,
    merged_prs_count: mergedPrs.length,
    contributors_truncated: contributorsTruncated || contributors.length > MAX_STORED_CONTRIBUTORS,
    commits_window_capped: commitsWindowCapped,
    branch_commits_capped: branchCommitsCapped,
    stats_computing: statsComputing,
    contributors_fallback: contributorsFallback,
    sync_warning: [...new Set(syncWarnings)].join(" · "),
    _meta: {
      schema_version: STATS_SCHEMA_VERSION,
      repo_etag: repoResp.etag || ""
    }
  };

  return recomputeRollingCommitWindows(rawStats, nowMs);
}
