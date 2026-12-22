async function request(path, options = {}) {
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "GoodOldKanBan",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  // Auth
  me: () => request("/api/auth/me"),
  updateProfile: (payload) =>
    request("/api/auth/profile", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  login: (username, password) =>
    request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password })
    }),
  logout: () => request("/api/auth/logout", { method: "POST" }),

  // Users (team)
  getUsers: () => request("/api/users"),
  createUser: (payload) =>
    request("/api/users", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateUser: (id, payload) =>
    request(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),

  // Board
  getBoard: () => request("/api/board"),
  addColumn: (name) =>
    request("/api/columns", {
      method: "POST",
      body: JSON.stringify({ name })
    }),
  renameColumn: (id, name) =>
    request(`/api/columns/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name })
    }),
  deleteColumn: (id) =>
    request(`/api/columns/${id}`, { method: "DELETE" }),

  // Tasks
  createTask: (payload) =>
    request("/api/tasks", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateTask: (id, payload) =>
    request(`/api/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  takeTask: (id) =>
    request(`/api/tasks/${id}/take`, { method: "POST" }),
  completeTask: (id, isCompleted) =>
    request(`/api/tasks/${id}/complete`, {
      method: "POST",
      body: JSON.stringify(
        isCompleted !== undefined ? { is_completed: Boolean(isCompleted) } : {}
      )
    }),
  moveTask: (id, targetColumnId, targetPosition = null) =>
    request(`/api/tasks/${id}/move`, {
      method: "PATCH",
      body: JSON.stringify({
        target_column_id: targetColumnId,
        ...(targetPosition !== null && targetPosition !== undefined
          ? { target_position: targetPosition }
          : {})
      })
    }),
  deleteTask: (id) =>
    request(`/api/tasks/${id}`, { method: "DELETE" }),

  // Subtasks
  addSubtask: (taskId, payload) =>
    request(`/api/tasks/${taskId}/subtasks`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateSubtask: (id, payload) =>
    request(`/api/subtasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteSubtask: (id) =>
    request(`/api/subtasks/${id}`, { method: "DELETE" }),

  // Timeline
  getTimeline: ({ userId = "", action = "", limit = 100 } = {}) => {
    const params = new URLSearchParams();
    if (userId) params.set("userId", userId);
    if (action) params.set("action", action);
    if (limit) params.set("limit", String(limit));
    return request(`/api/timeline?${params.toString()}`);
  },

  // Archive
  clearDone: () => request("/api/board/clear-done", { method: "POST" }),
  getArchive: () => request("/api/archive"),
  restoreArchiveItem: (id) =>
    request(`/api/archive/${id}/restore`, { method: "POST" }),
  deleteArchiveItem: (id) =>
    request(`/api/archive/${id}`, { method: "DELETE" }),
  clearArchive: () => request("/api/archive", { method: "DELETE" }),

  // Tags & Settings
  addTag: (name, color) =>
    request("/api/tags", {
      method: "POST",
      body: JSON.stringify({ name, color })
    }),
  deleteTag: (id) =>
    request(`/api/tags/${id}`, { method: "DELETE" }),
  saveSettings: (boardTitle, wipLimit) =>
    request("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ boardTitle, wipLimit })
    }),

  // Team Note Board
  createNote: (payload) =>
    request("/api/notes", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  markNoteRead: (id) =>
    request(`/api/notes/${id}/read`, { method: "POST" }),
  deleteNote: (id) =>
    request(`/api/notes/${id}`, { method: "DELETE" }),

  // Leaderboard
  getLeaderboard: () => request("/api/leaderboard"),
  setLeaderboardVisibility: (isPublic) =>
    request("/api/leaderboard/visibility", {
      method: "PATCH",
      body: JSON.stringify({ leaderboard_public: Boolean(isPublic) })
    }),
  saveLeaderboardGitHub: (repoUrl, branch = "") =>
    request("/api/leaderboard/github", {
      method: "POST",
      body: JSON.stringify({ repoUrl, branch })
    }),
  requestLeaderboardGitHub: (repoUrl, branch = "") =>
    request("/api/leaderboard/github/requests", {
      method: "POST",
      body: JSON.stringify({ repoUrl, branch })
    }),
  approveLeaderboardGitHubRequest: (id) =>
    request(`/api/leaderboard/github/requests/${id}/approve`, { method: "POST" }),
  rejectLeaderboardGitHubRequest: (id, note = "") =>
    request(`/api/leaderboard/github/requests/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ note })
    }),
  cancelLeaderboardGitHubRequest: (id) =>
    request(`/api/leaderboard/github/requests/${id}`, { method: "DELETE" }),
  syncLeaderboardGitHub: (options = {}) =>
    request("/api/leaderboard/github/sync", {
      method: "POST",
      body: JSON.stringify(options)
    }),
  getPublicLeaderboardStatus: () => request("/api/public/leaderboard/status"),
  getPublicLeaderboard: () => request("/api/public/leaderboard")
};
