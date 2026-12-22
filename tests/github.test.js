import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyCommit,
  fetchGitHubCommitStats,
  GitHubApiError,
  isNonCodeOrGeneratedFile,
  isTrivialCommitMessage,
  normalizeGitHubUsername,
  parseGitHubRepoUrl,
  recomputeRollingCommitWindows,
  sanitizeHttpsUrl
} from "../services/github.js";

test("normalizeGitHubUsername normalizes handles and rejects invalid GitHub usernames", () => {
  assert.deepEqual(normalizeGitHubUsername(""), { username: "" });
  assert.deepEqual(normalizeGitHubUsername("  @AdityaPachupate "), { username: "AdityaPachupate" });
  assert.deepEqual(normalizeGitHubUsername("https://github.com/octo-cat/"), { username: "octo-cat" });
  assert.ok(normalizeGitHubUsername("-bad-leading-hyphen").error);
  assert.ok(normalizeGitHubUsername("bad-trailing-").error);
  assert.ok(normalizeGitHubUsername("bad--double").error);
});

test("sanitizeHttpsUrl allows only valid https URLs and allowed hosts", () => {
  assert.equal(sanitizeHttpsUrl("https://github.com/org/repo", ["github.com"]), "https://github.com/org/repo");
  assert.equal(sanitizeHttpsUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeHttpsUrl("http://github.com/org/repo", ["github.com"]), "");
  assert.equal(sanitizeHttpsUrl("https://evil.com/org/repo", ["github.com"]), "");
});

test("isNonCodeOrGeneratedFile, isTrivialCommitMessage, and classifyCommit detect lame vs valuable commits", () => {
  assert.equal(isNonCodeOrGeneratedFile("package-lock.json"), true);
  assert.equal(isNonCodeOrGeneratedFile("dist/assets/index.js"), true);
  assert.equal(isNonCodeOrGeneratedFile("routes/leaderboard.js"), false);

  assert.equal(isTrivialCommitMessage("wip"), true);
  assert.equal(isTrivialCommitMessage("fix"), true);
  assert.equal(isTrivialCommitMessage("update readme.md"), true);
  assert.equal(isTrivialCommitMessage("feat: add repo approval queue"), false);

  assert.equal(
    classifyCommit({ message: "Merge pull request #12 from org/feat", parentsCount: 2 }).quality,
    "merge"
  );
  assert.equal(
    classifyCommit({
      message: "feat: update dependencies",
      parentsCount: 1,
      detail: { code_additions: 0, code_deletions: 0, code_files: 0, total_files: 1 }
    }).quality,
    "low"
  );
  assert.equal(
    classifyCommit({
      message: "feat: tweak margin",
      parentsCount: 1,
      detail: { code_additions: 1, code_deletions: 1, code_files: 1, total_files: 1 }
    }).quality,
    "low"
  );
  assert.equal(
    classifyCommit({
      message: "feat: implement repo approval and quality scoring",
      parentsCount: 1,
      detail: { code_additions: 45, code_deletions: 12, code_files: 3, total_files: 4 }
    }).quality,
    "valuable"
  );
});

test("parseGitHubRepoUrl accepts standard GitHub formats and rejects unsafe URLs & disallowed owners", () => {
  assert.deepEqual(parseGitHubRepoUrl("https://github.com/AdityaPachupate/GoodOldKanBan"), {
    owner: "AdityaPachupate",
    repo: "GoodOldKanBan",
    branch: "",
    canonicalUrl: "https://github.com/AdityaPachupate/GoodOldKanBan"
  });

  assert.deepEqual(parseGitHubRepoUrl("https://github.com/org/my-repo.git/"), {
    owner: "org",
    repo: "my-repo",
    branch: "",
    canonicalUrl: "https://github.com/org/my-repo"
  });

  assert.deepEqual(parseGitHubRepoUrl("git@github.com:org/my-repo.git"), {
    owner: "org",
    repo: "my-repo",
    branch: "",
    canonicalUrl: "https://github.com/org/my-repo"
  });

  assert.deepEqual(parseGitHubRepoUrl("org/my-repo"), {
    owner: "org",
    repo: "my-repo",
    branch: "",
    canonicalUrl: "https://github.com/org/my-repo"
  });

  assert.deepEqual(parseGitHubRepoUrl("https://github.com/org/my-repo/tree/feature/lb"), {
    owner: "org",
    repo: "my-repo",
    branch: "feature/lb",
    canonicalUrl: "https://github.com/org/my-repo"
  });

  assert.ok(parseGitHubRepoUrl("").error);
  assert.ok(parseGitHubRepoUrl("https://gitlab.com/org/repo").error);
  assert.ok(parseGitHubRepoUrl("http://127.0.0.1:3000/org/repo").error);
  assert.ok(parseGitHubRepoUrl("https://github.com/onlyowner").error);
  assert.ok(parseGitHubRepoUrl("javascript:alert(1)").error);

  process.env.ALLOWED_GITHUB_OWNERS = "AdityaPachupate,my-org";
  try {
    assert.ok(parseGitHubRepoUrl("other-org/repo").error);
    assert.equal(parseGitHubRepoUrl("my-org/repo").owner, "my-org");
  } finally {
    delete process.env.ALLOWED_GITHUB_OWNERS;
  }
});

function makeJsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(key) {
        return headers[key.toLowerCase()] ?? null;
      }
    },
    async json() {
      return body;
    }
  };
}

test("fetchGitHubCommitStats blocks transferred repositories whose resolved owner is disallowed", async () => {
  process.env.ALLOWED_GITHUB_OWNERS = "allowed-org";
  try {
    await assert.rejects(
      () =>
        fetchGitHubCommitStats({
          owner: "allowed-org",
          repo: "transferred",
          fetchImpl: async () =>
            makeJsonResponse(200, {
              full_name: "disallowed-org/transferred",
              owner: { login: "disallowed-org" },
              default_branch: "main"
            }),
          sleepFn: async () => {}
        }),
      (err) => err instanceof GitHubApiError && err.statusCode === 403
    );
  } finally {
    delete process.env.ALLOWED_GITHUB_OWNERS;
  }
});

test("fetchGitHubCommitStats evaluates commit quality, merged PRs, lockfile exclusions, and rolling windows", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const mockFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(200, {
        full_name: "team/app",
        html_url: "https://github.com/team/app",
        description: "Team app",
        private: false,
        default_branch: "main",
        stargazers_count: 12,
        open_issues_count: 3,
        pushed_at: "2026-12-20T12:00:00.000Z"
      });
    }
    if (url.includes("/contributors?")) {
      return makeJsonResponse(200, [
        {
          type: "User",
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
          html_url: "https://github.com/alice",
          contributions: 15
        },
        {
          type: "Anonymous",
          name: "Bob Local",
          email: "bob@secret.local",
          contributions: 4
        },
        {
          type: "Bot",
          login: "dependabot[bot]",
          avatar_url: "https://avatars.githubusercontent.com/u/2",
          html_url: "https://github.com/apps/dependabot",
          contributions: 3
        }
      ]);
    }
    if (url.includes("/commits?")) {
      return makeJsonResponse(200, [
        {
          sha: "abcdef1234567",
          html_url: "https://github.com/team/app/commit/abcdef1",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: add leaderboard quality scoring\n\nDetailed body",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2026-12-19T10:00:00.000Z" }
          }
        },
        {
          sha: "lamecommit111",
          html_url: "https://github.com/team/app/commit/lamecommit111",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "wip",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2026-12-18T10:00:00.000Z" }
          }
        },
        {
          sha: "9999999999999",
          html_url: "https://github.com/team/app/commit/9999999",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: future commit ignored from window",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2030-01-01T00:00:00.000Z" }
          }
        },
        {
          sha: "1112223334445",
          html_url: "https://github.com/team/app/commit/1112223",
          parents: [{ sha: "000" }],
          author: null,
          commit: {
            message: "fix: configure production database pool",
            author: { name: "Bob Local", email: "bob@secret.local", date: "2026-12-01T10:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/abcdef1234567")) {
      return makeJsonResponse(200, {
        files: [
          { filename: "routes/leaderboard.js", additions: 40, deletions: 10 },
          { filename: "package-lock.json", additions: 900, deletions: 400 }
        ]
      });
    }
    if (url.includes("/commits/lamecommit111")) {
      return makeJsonResponse(200, {
        files: [{ filename: "README.md", additions: 1, deletions: 0 }]
      });
    }
    if (url.includes("/commits/9999999999999")) {
      return makeJsonResponse(200, {
        files: [{ filename: "server.js", additions: 10, deletions: 2 }]
      });
    }
    if (url.includes("/commits/1112223334445")) {
      return makeJsonResponse(200, {
        files: [{ filename: "db/pool.js", additions: 12, deletions: 3 }]
      });
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, [
        {
          merged_at: "2026-12-19T12:00:00.000Z",
          user: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", html_url: "https://github.com/alice" }
        }
      ]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const stats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    fetchImpl: mockFetch,
    sleepFn: async () => {},
    nowMs
  });

  assert.equal(stats.repo.full_name, "team/app");
  assert.equal(stats.merged_prs_count, 1);

  const alice = stats.contributors[0];
  assert.equal(alice.login, "alice");
  assert.equal(alice.commits, 15);
  assert.equal(alice.valuable_commits, 2);
  assert.equal(alice.low_signal_commits, 1);
  assert.equal(alice.merged_prs, 1);
  // Excludes package-lock.json (+900/-400), counts real code lines only (+40/-10 +1/+0 +10/-2)
  assert.equal(alice.code_additions, 51);
  assert.equal(alice.code_deletions, 12);

  const bob = stats.contributors[1];
  assert.equal(bob.name, "Bob Local");
  assert.equal(bob.valuable_commits, 1);
  assert.equal("email" in bob, false);

  const aged = recomputeRollingCommitWindows(stats, Date.parse("2026-12-29T00:00:00.000Z"));
  assert.equal(aged.contributors[0].commits_7d, 0);
  assert.equal(aged.contributors[0].valuable_commits_30d, 1);
  assert.equal(aged.contributors[0].merged_prs_30d, 1);
});

test("fetchGitHubCommitStats handles 202 computing fallback, empty repos, and cross-origin redirect blocking", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const computingFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/new") {
      return makeJsonResponse(200, {
        full_name: "team/new",
        html_url: "https://github.com/team/new",
        default_branch: "main"
      });
    }
    if (url.includes("/contributors?")) return makeJsonResponse(202, {});
    if (url.includes("/commits?")) {
      return makeJsonResponse(200, [
        {
          sha: "abc1234",
          html_url: "https://github.com/team/new/commit/abc1234",
          parents: [],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: initial repository scaffold",
            author: { name: "Alice", email: "a@b.com", date: "2026-12-20T10:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/abc1234")) {
      return makeJsonResponse(200, { files: [{ filename: "index.js", additions: 20, deletions: 0 }] });
    }
    if (url.includes("/pulls?")) return makeJsonResponse(200, []);
    throw new Error(`Unexpected URL: ${url}`);
  };

  const computingStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "new",
    fetchImpl: computingFetch,
    sleepFn: async () => {},
    nowMs
  });
  assert.equal(computingStats.stats_computing, true);
  assert.equal(computingStats.contributors.length, 1);
  assert.equal(computingStats.contributors[0].commits, 1);

  const emptyFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/empty") {
      return makeJsonResponse(200, {
        full_name: "team/empty",
        html_url: "https://github.com/team/empty",
        default_branch: "main"
      });
    }
    if (url.includes("/contributors?")) return makeJsonResponse(204, null);
    if (url.includes("/commits?")) return makeJsonResponse(409, { message: "Git Repository is empty." });
    throw new Error(`Unexpected URL: ${url}`);
  };
  const emptyStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "empty",
    fetchImpl: emptyFetch,
    sleepFn: async () => {}
  });
  assert.equal(emptyStats.total_commits, 0);

  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "evil-redirect",
        fetchImpl: async () =>
          makeJsonResponse(302, null, { location: "https://evil.example.com/steal-token" }),
        sleepFn: async () => {}
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 502
  );
});

test("fetchGitHubCommitStats tallies non-default branch commits and maps 404/429 errors", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const branchFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(200, {
        full_name: "team/app",
        html_url: "https://github.com/team/app",
        default_branch: "main"
      });
    }
    if (url.includes("/commits?sha=dev")) {
      return makeJsonResponse(200, [
        {
          sha: "aaa1111",
          html_url: "https://github.com/team/app/commit/aaa1111",
          parents: [{ sha: "000" }],
          author: { login: "rahul", avatar_url: "", html_url: "https://github.com/rahul", type: "User" },
          commit: {
            message: "feat: build feature branch module",
            author: { name: "Rahul", email: "rahul@example.com", date: "2026-12-20T08:00:00.000Z" }
          }
        },
        {
          sha: "bbb2222",
          html_url: "https://github.com/team/app/commit/bbb2222",
          parents: [{ sha: "000" }],
          author: { login: "rahul", avatar_url: "", html_url: "https://github.com/rahul", type: "User" },
          commit: {
            message: "feat: initialize dev environment setup",
            author: { name: "Rahul", email: "rahul@example.com", date: "2026-12-19T08:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/aaa1111") || url.includes("/commits/bbb2222")) {
      return makeJsonResponse(200, { files: [{ filename: "app.js", additions: 25, deletions: 5 }] });
    }
    if (url.includes("/pulls?")) return makeJsonResponse(200, []);
    throw new Error(`Unexpected URL: ${url}`);
  };

  const branchStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    branch: "dev",
    fetchImpl: branchFetch,
    sleepFn: async () => {},
    nowMs
  });

  assert.equal(branchStats.repo.tracked_branch, "dev");
  assert.equal(branchStats.total_commits, 2);
  assert.equal(branchStats.contributors[0].login, "rahul");
  assert.equal(branchStats.contributors[0].commits, 2);

  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "missing",
        fetchImpl: async () => makeJsonResponse(404, { message: "Not Found" }),
        sleepFn: async () => {}
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 404
  );

  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "app",
        fetchImpl: async () =>
          makeJsonResponse(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" }),
        sleepFn: async () => {}
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 429
  );
});

test("recomputeRollingCommitWindows backfills legacy github_stats without producing NaN/undefined", () => {
  const legacy = {
    repo: { full_name: "org/repo", tracked_branch: "main" },
    contributors: [
      { key: "user:alice", login: "alice", name: "Alice", commits: 12, commits_30d: 8, commits_7d: 3 }
    ]
  };
  const normalized = recomputeRollingCommitWindows(legacy);
  const c = normalized.contributors[0];
  assert.equal(c.quality_score_all, 12);
  assert.equal(c.quality_score_30d, 8);
  assert.equal(c.quality_score_7d, 3);
  assert.equal(c.valuable_commits, 12);
  assert.equal(c.merged_prs, 0);
  assert.equal(c.code_additions, 0);
  assert.equal(c.code_deletions, 0);
});

test("fetchGitHubCommitStats reconciles stale /contributors counts via Math.max and includes unmatched byAnon commits", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const mockFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/lag") {
      return makeJsonResponse(200, {
        full_name: "team/lag",
        html_url: "https://github.com/team/lag",
        default_branch: "main",
        pushed_at: "2026-12-20T12:00:00.000Z"
      });
    }
    if (url.includes("/contributors?")) {
      return makeJsonResponse(200, [
        {
          type: "User",
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
          html_url: "https://github.com/alice",
          contributions: 1
        }
      ]);
    }
    if (url.includes("/commits?sha=main")) {
      return makeJsonResponse(200, [
        {
          sha: "commit_a1",
          html_url: "https://github.com/team/lag/commit/commit_a1",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: build analytics aggregation pipeline",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2026-12-20T10:00:00.000Z" }
          }
        },
        {
          sha: "commit_a2",
          html_url: "https://github.com/team/lag/commit/commit_a2",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: add leaderboard response caching",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2026-12-19T10:00:00.000Z" }
          }
        },
        {
          sha: "commit_anon1",
          html_url: "https://github.com/team/lag/commit/commit_anon1",
          parents: [{ sha: "000" }],
          author: null,
          commit: {
            message: "fix: tune postgres connection timeout",
            author: { name: "Anon Committer", email: "anon@local.dev", date: "2026-12-18T10:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/commit_")) {
      return makeJsonResponse(200, {
        files: [{ filename: "services/worker.js", additions: 25, deletions: 4 }]
      });
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, []);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const stats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "lag",
    fetchImpl: mockFetch,
    sleepFn: async () => {},
    nowMs
  });

  assert.equal(stats.contributors_truncated, false);
  assert.equal(stats.contributors.length, 2);

  const alice = stats.contributors.find((c) => c.login === "alice");
  assert.ok(alice);
  assert.equal(alice.commits, 2);
  assert.equal(alice.analyzed_commits, 2);

  const anon = stats.contributors.find((c) => c.type === "Anonymous");
  assert.ok(anon);
  assert.equal(anon.login, null);
  assert.equal(anon.name, "Anon Committer");
  assert.equal(anon.commits, 1);
  assert.equal(anon.analyzed_commits, 1);
  assert.equal("email" in anon, false);

  assert.equal(stats.total_commits, 3);
  assert.equal(stats.total_commits_human, 3);
});

test("fetchGitHubCommitStats short-circuits on 304 persistedEtag or identical pushed_at, recomputes rolling windows, and bypasses cache on branch change", async () => {
  const t1 = Date.parse("2026-12-21T00:00:00.000Z");
  const firstFetch = async (url) => {
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(
        200,
        {
          full_name: "team/app",
          html_url: "https://github.com/team/app",
          description: "Team app",
          private: false,
          default_branch: "main",
          stargazers_count: 10,
          open_issues_count: 2,
          pushed_at: "2026-12-20T12:00:00.000Z"
        },
        { etag: 'W/"etag-v1"' }
      );
    }
    if (url.includes("/contributors?")) {
      return makeJsonResponse(200, [
        {
          type: "User",
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
          html_url: "https://github.com/alice",
          contributions: 5
        }
      ]);
    }
    if (url.includes("/commits?sha=main")) {
      return makeJsonResponse(200, [
        {
          sha: "sha_main_1",
          html_url: "https://github.com/team/app/commit/sha_main_1",
          parents: [{ sha: "000" }],
          author: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
          commit: {
            message: "feat: initial leaderboard endpoints",
            author: { name: "Alice Dev", email: "alice@example.com", date: "2026-12-19T10:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/sha_main_1")) {
      return makeJsonResponse(200, {
        files: [{ filename: "routes/leaderboard.js", additions: 30, deletions: 5 }]
      });
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, [
        {
          merged_at: "2026-12-19T12:00:00.000Z",
          user: { login: "alice", avatar_url: "https://avatars.githubusercontent.com/u/1", html_url: "https://github.com/alice" }
        }
      ]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const firstStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    fetchImpl: firstFetch,
    sleepFn: async () => {},
    nowMs: t1
  });

  assert.equal(firstStats._meta.schema_version, 2);
  assert.equal(firstStats._meta.repo_etag, 'W/"etag-v1"');
  assert.equal(firstStats.repo.tracked_branch, "main");
  assert.equal(firstStats.contributors[0].commits, 5);
  assert.equal(firstStats.contributors[0].commits_7d, 1);
  assert.equal(firstStats.contributors[0].commits_30d, 1);
  assert.equal(firstStats.contributors[0].merged_prs_7d, 1);
  assert.equal(firstStats.contributors[0].merged_prs_30d, 1);

  // Re-sync via 304 fromPersistedEtag (10 days after Dec 19 -> aged out of 7d, still in 30d)
  const t2 = Date.parse("2026-12-29T00:00:00.000Z");
  const calls304 = [];
  const fetch304 = async (url, init) => {
    calls304.push({ url, ifNoneMatch: init?.headers?.["If-None-Match"] });
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(304, null, { etag: 'W/"etag-v1"' });
    }
    throw new Error(`Should not fetch ${url} on 304 short-circuit`);
  };

  const res304 = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    existingStats: firstStats,
    fetchImpl: fetch304,
    sleepFn: async () => {},
    nowMs: t2
  });

  assert.equal(calls304.length, 1);
  assert.equal(calls304[0].url, "https://api.github.com/repos/team/app");
  assert.equal(calls304[0].ifNoneMatch, 'W/"etag-v1"');
  assert.equal(res304._meta.schema_version, 2);
  assert.equal(res304._meta.repo_etag, 'W/"etag-v1"');
  assert.equal(res304.sync_warning, "");
  assert.equal(res304.contributors[0].login, "alice");
  assert.equal(res304.contributors[0].commits, 5);
  assert.equal(res304.contributors[0].commits_7d, 0);
  assert.equal(res304.contributors[0].commits_30d, 1);
  assert.equal(res304.contributors[0].merged_prs_7d, 0);
  assert.equal(res304.contributors[0].merged_prs_30d, 1);

  // Re-sync via 200 with identical pushed_at (past 30d window too)
  const t3 = Date.parse("2027-01-25T00:00:00.000Z");
  const callsSamePushed = [];
  const fetchSamePushed = async (url) => {
    callsSamePushed.push(url);
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(
        200,
        {
          full_name: "team/app",
          html_url: "https://github.com/team/app",
          description: "Updated description",
          private: false,
          default_branch: "main",
          stargazers_count: 15,
          open_issues_count: 1,
          pushed_at: "2026-12-20T12:00:00.000Z"
        },
        { etag: 'W/"etag-v2"' }
      );
    }
    throw new Error(`Should not fetch ${url} on pushed_at short-circuit`);
  };

  const resSamePushed = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    existingStats: firstStats,
    fetchImpl: fetchSamePushed,
    sleepFn: async () => {},
    nowMs: t3
  });

  assert.deepEqual(callsSamePushed, ["https://api.github.com/repos/team/app"]);
  assert.equal(resSamePushed.repo.stargazers_count, 15);
  assert.equal(resSamePushed._meta.repo_etag, 'W/"etag-v2"');
  assert.equal(resSamePushed.contributors[0].commits, 5);
  assert.equal(resSamePushed.contributors[0].commits_7d, 0);
  assert.equal(resSamePushed.contributors[0].commits_30d, 0);
  assert.equal(resSamePushed.contributors[0].merged_prs_30d, 0);

  // Changing tracked_branch from main to dev must NOT short-circuit
  const devCalls = [];
  const fetchDevBranch = async (url) => {
    devCalls.push(url);
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(200, {
        full_name: "team/app",
        html_url: "https://github.com/team/app",
        default_branch: "main",
        pushed_at: "2026-12-20T12:00:00.000Z"
      });
    }
    if (url.includes("/commits?sha=dev")) {
      return makeJsonResponse(200, [
        {
          sha: "sha_dev_1",
          html_url: "https://github.com/team/app/commit/sha_dev_1",
          parents: [{ sha: "000" }],
          author: { login: "dave", avatar_url: "", type: "User" },
          commit: {
            message: "feat: implement dev feature flag",
            author: { name: "Dave", email: "dave@example.com", date: "2026-12-20T09:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/commits/sha_dev_1")) {
      return makeJsonResponse(200, { files: [{ filename: "dev.js", additions: 12, deletions: 2 }] });
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, []);
    }
    throw new Error(`Unexpected URL for dev branch: ${url}`);
  };

  const devStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    branch: "dev",
    existingStats: firstStats,
    fetchImpl: fetchDevBranch,
    sleepFn: async () => {},
    nowMs: t2
  });

  assert.ok(devCalls.some((u) => u.includes("/commits?sha=dev")));
  assert.equal(devStats.repo.tracked_branch, "dev");
  assert.equal(devStats.contributors[0].login, "dave");
  assert.equal(devStats.contributors[0].commits, 1);

  // Changing tracked_branch from main to "*" must NOT short-circuit
  const starCalls = [];
  const fetchStarBranch = async (url) => {
    starCalls.push(url);
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(200, {
        full_name: "team/app",
        html_url: "https://github.com/team/app",
        default_branch: "main",
        pushed_at: "2026-12-20T12:00:00.000Z"
      });
    }
    if (url.includes("/branches?")) {
      return makeJsonResponse(200, [{ name: "main" }, { name: "dev" }]);
    }
    if (url.includes("/commits?sha=main")) {
      return makeJsonResponse(200, []);
    }
    if (url.includes("/commits?sha=dev")) {
      return makeJsonResponse(200, [
        {
          sha: "sha_dev_2",
          html_url: "https://github.com/team/app/commit/sha_dev_2",
          parents: [{ sha: "000" }],
          author: { login: "dave", avatar_url: "", type: "User" },
          commit: {
            message: "feat: wire all-branches sync metrics",
            author: { name: "Dave", email: "dave@example.com", date: "2026-12-20T09:00:00.000Z" }
          }
        }
      ]);
    }
    if (url.includes("/contributors?")) {
      return makeJsonResponse(200, []);
    }
    if (url.includes("/commits/sha_dev_2")) {
      return makeJsonResponse(200, { files: [{ filename: "metrics.js", additions: 15, deletions: 1 }] });
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, []);
    }
    throw new Error(`Unexpected URL for all branches: ${url}`);
  };

  const starStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    branch: "*",
    existingStats: firstStats,
    fetchImpl: fetchStarBranch,
    sleepFn: async () => {},
    nowMs: t2
  });

  assert.ok(starCalls.some((u) => u.includes("/branches?")));
  assert.ok(starCalls.some((u) => u.includes("/commits?sha=dev")));
  assert.equal(starStats.repo.tracked_branch, "all branches");
  assert.equal(starStats.contributors[0].login, "dave");
});

test("fetchGitHubCommitStats maps secondary 403 rate limits to 429 and degrades gracefully on /pulls 429 and /commits/{sha} quota exhaustion", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");

  // 1) Secondary 403 rate limit without x-ratelimit-remaining: 0
  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "secondary-limited",
        fetchImpl: async () =>
          makeJsonResponse(
            403,
            { message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." },
            { "x-ratelimit-remaining": "58" }
          ),
        sleepFn: async () => {},
        nowMs
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 429 && /rate limit/i.test(err.message)
  );

  const makeScenarioFetch = ({ repoName, commits, onPulls, onCommitDetail }) => {
    const highQuota = { "x-ratelimit-remaining": "150" };
    return async (url) => {
      if (url === `https://api.github.com/repos/team/${repoName}`) {
        return makeJsonResponse(
          200,
          {
            full_name: `team/${repoName}`,
            html_url: `https://github.com/team/${repoName}`,
            default_branch: "main",
            pushed_at: "2026-12-20T12:00:00.000Z"
          },
          highQuota
        );
      }
      if (url.includes("/contributors?")) {
        return makeJsonResponse(
          200,
          [{ type: "User", login: "alice", avatar_url: "", html_url: "https://github.com/alice", contributions: 2 }],
          highQuota
        );
      }
      if (url.includes("/commits?sha=main")) {
        return makeJsonResponse(
          200,
          commits.map(([sha, message, date]) => ({
            sha,
            html_url: `https://github.com/team/${repoName}/commit/${sha}`,
            parents: [{ sha: "000" }],
            author: { login: "alice", avatar_url: "", type: "User" },
            commit: {
              message,
              author: { name: "Alice", email: "alice@example.com", date }
            }
          })),
          highQuota
        );
      }
      if (url.includes("/pulls?state=closed")) {
        return onPulls ? onPulls(highQuota) : makeJsonResponse(200, [], highQuota);
      }
      const detailMatch = url.match(/\/commits\/([^/?]+)$/);
      if (detailMatch) {
        return onCommitDetail(detailMatch[1], highQuota);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
  };

  // 2) 429 on /pulls preserves fresh commits and sets sync_warning mentioning PRs/rate limit
  const prLimitedStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "pr-limited",
    fetchImpl: makeScenarioFetch({
      repoName: "pr-limited",
      commits: [
        ["prlim1", "feat: build leaderboard worker service", "2026-12-20T10:00:00.000Z"],
        ["prlim2", "feat: add commit quality heuristics", "2026-12-19T10:00:00.000Z"]
      ],
      onPulls: () => makeJsonResponse(429, { message: "API rate limit exceeded" }, { "retry-after": "60" }),
      onCommitDetail: (_sha, highQuota) =>
        makeJsonResponse(200, { files: [{ filename: "app.js", additions: 18, deletions: 2 }] }, highQuota)
    }),
    sleepFn: async () => {},
    nowMs
  });

  assert.equal(prLimitedStats.total_commits, 2);
  assert.equal(prLimitedStats.analyzed_commits_count, 2);
  assert.equal(prLimitedStats.recent_commits.length, 2);
  assert.equal(prLimitedStats.contributors[0].commits, 2);
  assert.equal(prLimitedStats.contributors[0].valuable_commits, 2);
  assert.equal(prLimitedStats.merged_prs_count, 0);
  assert.match(prLimitedStats.sync_warning, /PR/i);
  assert.match(prLimitedStats.sync_warning, /rate limit/i);

  // 3a) Quota exhaustion (low x-ratelimit-remaining) during /commits/{sha} detail inspection
  const detailCallsQuota = [];
  const quotaStats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "quota-low",
    fetchImpl: makeScenarioFetch({
      repoName: "quota-low",
      commits: [
        ["qsha1", "feat: implement commit quota guard", "2026-12-20T10:00:00.000Z"],
        ["qsha2", "feat: add fallback scoring path", "2026-12-19T10:00:00.000Z"]
      ],
      onCommitDetail: (sha) => {
        detailCallsQuota.push(sha);
        if (sha === "qsha1") {
          return makeJsonResponse(
            200,
            { files: [{ filename: "quota.js", additions: 20, deletions: 3 }] },
            { "x-ratelimit-remaining": "10" }
          );
        }
        throw new Error("Should stop inspecting details once remaining quota drops below safe threshold");
      }
    }),
    sleepFn: async () => {},
    nowMs
  });

  assert.deepEqual(detailCallsQuota, ["qsha1"]);
  assert.equal(quotaStats.total_commits, 2);
  assert.equal(quotaStats.analyzed_commits_count, 2);
  assert.equal(quotaStats.contributors[0].code_additions, 20);
  assert.equal(quotaStats.contributors[0].code_deletions, 3);
  assert.match(quotaStats.sync_warning, /diff/i);
  assert.match(quotaStats.sync_warning, /quota/i);

  // 3b) 429 rate-limit error thrown directly during /commits/{sha} detail inspection
  const detail429Stats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "detail-429",
    fetchImpl: makeScenarioFetch({
      repoName: "detail-429",
      commits: [
        ["d429_1", "feat: build diff detail fetcher", "2026-12-20T10:00:00.000Z"],
        ["d429_2", "feat: handle detail rate limit gracefully", "2026-12-19T10:00:00.000Z"]
      ],
      onCommitDetail: (sha, highQuota) =>
        sha === "d429_1"
          ? makeJsonResponse(200, { files: [{ filename: "fetcher.js", additions: 14, deletions: 2 }] }, highQuota)
          : makeJsonResponse(429, { message: "rate limit exceeded" })
    }),
    sleepFn: async () => {},
    nowMs
  });

  assert.equal(detail429Stats.total_commits, 2);
  assert.equal(detail429Stats.analyzed_commits_count, 2);
  assert.equal(detail429Stats.contributors[0].code_additions, 14);
  assert.match(detail429Stats.sync_warning, /diff/i);
  assert.match(detail429Stats.sync_warning, /rate limit/i);
});

test("parseGitHubRepoUrl and fetchGitHubCommitStats support all-branches mode (*) with deduplication", async () => {
  assert.deepEqual(parseGitHubRepoUrl("team/app", "*"), {
    owner: "team",
    repo: "app",
    branch: "*",
    canonicalUrl: "https://github.com/team/app"
  });

  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const calledUrls = [];
  const detailCallsBySha = new Map();

  const makeCommit = (sha, login, name, message, date) => ({
    sha,
    html_url: `https://github.com/team/app/commit/${sha}`,
    parents: [{ sha: "000" }],
    author: { login, avatar_url: "https://avatars.githubusercontent.com/u/1", type: "User" },
    commit: {
      message,
      author: { name, email: `${login}@example.com`, date }
    }
  });

  const sharedCommit = makeCommit(
    "shared111",
    "alice",
    "Alice Dev",
    "feat: shared core service layer",
    "2026-12-18T10:00:00.000Z"
  );
  const mainOnlyCommit = makeCommit(
    "main222",
    "alice",
    "Alice Dev",
    "feat: configure main release pipeline",
    "2026-12-17T10:00:00.000Z"
  );
  const featureOnlyCommit = makeCommit(
    "feat333",
    "bob",
    "Bob Branch",
    "feat: add multi-currency billing checkout",
    "2026-12-20T10:00:00.000Z"
  );
  const hotfixOnlyCommit = makeCommit(
    "hotfix444",
    "alice",
    "Alice Dev",
    "fix: prevent duplicate branch webhook sync",
    "2026-12-19T10:00:00.000Z"
  );

  const allBranchesFetch = async (url) => {
    calledUrls.push(url);
    if (url === "https://api.github.com/repos/team/app") {
      return makeJsonResponse(200, {
        full_name: "team/app",
        html_url: "https://github.com/team/app",
        default_branch: "main",
        pushed_at: "2026-12-20T12:00:00.000Z"
      });
    }
    if (url === "https://api.github.com/repos/team/app/branches?per_page=30") {
      return makeJsonResponse(200, [
        { name: "feature/payments" },
        { name: "main" },
        { name: "hotfix" }
      ]);
    }
    if (url.includes("/commits?sha=main&")) {
      return makeJsonResponse(200, [sharedCommit, mainOnlyCommit]);
    }
    if (url.includes("/commits?sha=feature%2Fpayments&")) {
      return makeJsonResponse(200, [featureOnlyCommit, sharedCommit]);
    }
    if (url.includes("/commits?sha=hotfix&")) {
      return makeJsonResponse(200, [hotfixOnlyCommit, sharedCommit]);
    }
    if (url.includes("/contributors?")) {
      // GitHub only reports default-branch contributions here; bob is branch-only
      return makeJsonResponse(200, [
        {
          type: "User",
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
          html_url: "https://github.com/alice",
          contributions: 2
        }
      ]);
    }
    if (url.includes("/pulls?state=closed")) {
      return makeJsonResponse(200, []);
    }
    const detailMatch = url.match(/\/commits\/([^/?]+)$/);
    if (detailMatch) {
      const sha = detailMatch[1];
      detailCallsBySha.set(sha, (detailCallsBySha.get(sha) || 0) + 1);
      return makeJsonResponse(200, {
        files: [{ filename: `src/${sha}.js`, additions: 22, deletions: 4 }]
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const stats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "app",
    branch: "*",
    fetchImpl: allBranchesFetch,
    sleepFn: async () => {},
    nowMs
  });

  assert.ok(calledUrls.includes("https://api.github.com/repos/team/app/branches?per_page=30"));
  assert.ok(calledUrls.some((u) => u.includes("/commits?sha=main&")));
  assert.ok(calledUrls.some((u) => u.includes("/commits?sha=feature%2Fpayments&")));
  assert.ok(calledUrls.some((u) => u.includes("/commits?sha=hotfix&")));

  assert.equal(stats.repo.tracked_branch, "all branches");
  assert.equal(stats.analyzed_commits_count, 4);
  assert.equal(detailCallsBySha.get("shared111"), 1);
  assert.deepEqual(
    stats.recent_commits.map((c) => c.full_sha),
    ["feat333", "hotfix444", "shared111", "main222"]
  );

  const alice = stats.contributors.find((c) => c.login === "alice");
  const bob = stats.contributors.find((c) => c.login === "bob");
  assert.ok(alice);
  assert.ok(bob);
  assert.equal(alice.commits, 3);
  assert.equal(alice.analyzed_commits, 3);
  assert.equal(bob.commits, 1);
  assert.equal(bob.analyzed_commits, 1);
  assert.equal(stats.total_commits, 4);
});

test("fetchGitHubCommitStats recovers from partial sync by bypassing short-circuit when sync_warning is non-empty", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const partialExistingStats = {
    repo: {
      full_name: "team/recover",
      html_url: "https://github.com/team/recover",
      default_branch: "main",
      tracked_branch: "main",
      pushed_at: "2026-12-20T12:00:00.000Z"
    },
    contributors: [
      {
        key: "user:alice",
        login: "alice",
        name: "Alice",
        commits: 2,
        quality_score_all: 10
      }
    ],
    stats_computing: false,
    sync_warning: "Merged PR stats skipped (GitHub API rate limit reached)",
    _meta: {
      schema_version: 2,
      repo_etag: 'W/"etag-partial"'
    }
  };

  for (const repoStatus of [200, 304]) {
    const calledUrls = [];
    const recoveryFetch = async (url) => {
      calledUrls.push(url);
      if (url === "https://api.github.com/repos/team/recover") {
        if (repoStatus === 304) {
          return makeJsonResponse(304, null, { etag: 'W/"etag-partial"' });
        }
        return makeJsonResponse(
          200,
          {
            full_name: "team/recover",
            html_url: "https://github.com/team/recover",
            default_branch: "main",
            pushed_at: "2026-12-20T12:00:00.000Z"
          },
          { etag: 'W/"etag-recovered"' }
        );
      }
      if (url.includes("/contributors?")) {
        return makeJsonResponse(200, [
          { type: "User", login: "alice", avatar_url: "", html_url: "https://github.com/alice", contributions: 2 }
        ]);
      }
      if (url.includes("/commits?sha=main")) {
        return makeJsonResponse(200, [
          {
            sha: "rec1",
            html_url: "https://github.com/team/recover/commit/rec1",
            parents: [{ sha: "000" }],
            author: { login: "alice", avatar_url: "", type: "User" },
            commit: {
              message: "feat: recover missed PR and diff stats",
              author: { name: "Alice", email: "alice@example.com", date: "2026-12-20T10:00:00.000Z" }
            }
          }
        ]);
      }
      if (url.includes("/pulls?state=closed")) {
        return makeJsonResponse(200, [
          {
            merged_at: "2026-12-20T11:00:00.000Z",
            user: { login: "alice", avatar_url: "", html_url: "https://github.com/alice" }
          }
        ]);
      }
      if (url.includes("/commits/rec1")) {
        return makeJsonResponse(200, { files: [{ filename: "recover.js", additions: 16, deletions: 2 }] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const recovered = await fetchGitHubCommitStats({
      owner: "team",
      repo: "recover",
      existingStats: partialExistingStats,
      fetchImpl: recoveryFetch,
      sleepFn: async () => {},
      nowMs
    });

    assert.ok(calledUrls.some((u) => u.includes("/contributors?")));
    assert.ok(calledUrls.some((u) => u.includes("/commits?sha=main")));
    assert.ok(calledUrls.some((u) => u.includes("/pulls?state=closed")));
    assert.ok(calledUrls.some((u) => u.includes("/commits/rec1")));
    assert.equal(recovered.sync_warning, "");
    assert.equal(recovered.merged_prs_count, 1);
    assert.equal(recovered.contributors[0].merged_prs, 1);
    assert.equal(recovered.contributors[0].code_additions, 16);
  }
});

test("allBranchesMode throws 429 on low-quota/429 empty first branch and queries missing defaultBranch first", async () => {
  const nowMs = Date.parse("2026-12-21T00:00:00.000Z");

  // 1) Quota drops <= minSafeQuota after first branch yields 0 commits while more branches remain
  const lowQuotaCalls = [];
  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "low-quota-all",
        branch: "*",
        fetchImpl: async (url) => {
          lowQuotaCalls.push(url);
          const highQuota = { "x-ratelimit-remaining": "150" };
          if (url === "https://api.github.com/repos/team/low-quota-all") {
            return makeJsonResponse(200, { full_name: "team/low-quota-all", default_branch: "main" }, highQuota);
          }
          if (url.includes("/branches?")) {
            return makeJsonResponse(200, [{ name: "main" }, { name: "dev" }], highQuota);
          }
          if (url.includes("/commits?sha=main&")) {
            return makeJsonResponse(200, [], { "x-ratelimit-remaining": "10" });
          }
          throw new Error(`Unexpected URL after low quota: ${url}`);
        },
        sleepFn: async () => {},
        nowMs
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 429
  );
  assert.equal(lowQuotaCalls.some((u) => u.includes("/commits?sha=dev")), false);

  // 2) Branch 1 hits 429 directly -> throws 429 instead of returning 0 commits
  await assert.rejects(
    () =>
      fetchGitHubCommitStats({
        owner: "team",
        repo: "branch1-429",
        branch: "*",
        fetchImpl: async (url) => {
          if (url === "https://api.github.com/repos/team/branch1-429") {
            return makeJsonResponse(200, { full_name: "team/branch1-429", default_branch: "main" });
          }
          if (url.includes("/branches?")) {
            return makeJsonResponse(200, [{ name: "main" }, { name: "dev" }]);
          }
          if (url.includes("/commits?sha=main&")) {
            return makeJsonResponse(429, { message: "rate limit exceeded" });
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
        sleepFn: async () => {},
        nowMs
      }),
    (err) => err instanceof GitHubApiError && err.statusCode === 429
  );

  // 3) defaultBranch missing from /branches response (e.g. >30 branches) is still queried first
  const queriedBranches = [];
  const stats = await fetchGitHubCommitStats({
    owner: "team",
    repo: "many-branches",
    branch: "*",
    fetchImpl: async (url) => {
      if (url === "https://api.github.com/repos/team/many-branches") {
        return makeJsonResponse(200, {
          full_name: "team/many-branches",
          html_url: "https://github.com/team/many-branches",
          default_branch: "main"
        });
      }
      if (url.includes("/branches?")) {
        return makeJsonResponse(200, [{ name: "alpha" }, { name: "beta" }]);
      }
      const commitBranchMatch = url.match(/\/commits\?sha=([^&]+)&/);
      if (commitBranchMatch) {
        const b = decodeURIComponent(commitBranchMatch[1]);
        queriedBranches.push(b);
        if (b === "main") {
          return makeJsonResponse(200, [
            {
              sha: "def_sha_1",
              html_url: "https://github.com/team/many-branches/commit/def_sha_1",
              parents: [{ sha: "000" }],
              author: { login: "alice", avatar_url: "", type: "User" },
              commit: {
                message: "feat: include default branch commit first",
                author: { name: "Alice", email: "alice@example.com", date: "2026-12-20T10:00:00.000Z" }
              }
            }
          ]);
        }
        return makeJsonResponse(200, []);
      }
      if (url.includes("/contributors?")) {
        return makeJsonResponse(200, []);
      }
      if (url.includes("/pulls?state=closed")) {
        return makeJsonResponse(200, []);
      }
      if (url.includes("/commits/def_sha_1")) {
        return makeJsonResponse(200, { files: [{ filename: "index.js", additions: 12, deletions: 1 }] });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    sleepFn: async () => {},
    nowMs
  });

  assert.deepEqual(queriedBranches, ["main", "alpha", "beta"]);
  assert.equal(stats.repo.tracked_branch, "all branches");
  assert.equal(stats.total_commits, 1);
  assert.equal(stats.contributors[0].login, "alice");
});

test("parseGitHubRepoUrl returns an error for malformed percent-encoding instead of throwing URIError", () => {
  for (const badUrl of [
    "https://github.com/org/repo/tree/%E0%A4%A",
    "https://github.com/org/repo/commits/%E0%A4%A"
  ]) {
    const parsed = parseGitHubRepoUrl(badUrl);
    assert.equal(typeof parsed.error, "string");
    assert.ok(parsed.error.length > 0);
  }
});
