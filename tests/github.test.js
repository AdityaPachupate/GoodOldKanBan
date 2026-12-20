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
