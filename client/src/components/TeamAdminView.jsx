import React, { useEffect, useState } from "react";
import { api } from "../api";

export default function TeamAdminView({ currentUser, onUsersChanged, setStatus, showModal }) {
  const isAdmin = currentUser?.role === "admin";
  const [users, setUsers] = useState([]);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("member");
  const [badgeColor, setBadgeColor] = useState("#cce0ff");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resetTarget, setResetTarget] = useState(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetting, setResetting] = useState(false);
  const [ghTarget, setGhTarget] = useState(null);
  const [ghHandleInput, setGhHandleInput] = useState("");
  const [savingGh, setSavingGh] = useState(false);

  async function loadUsers() {
    try {
      const data = await api.getUsers();
      setUsers(data.users);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadUsers();
  }, []);

  async function handleCreate(e) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await api.createUser({
        username,
        display_name: displayName || username,
        password,
        role,
        badge_color: badgeColor
      });
      setUsername("");
      setDisplayName("");
      setPassword("");
      setRole("member");
      setBadgeColor("#cce0ff");
      await loadUsers();
      onUsersChanged();
      setStatus(`Team member "${username.trim().toLowerCase()}" created.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function toggleActive(u) {
    try {
      await api.updateUser(u.id, { is_active: !u.is_active });
      await loadUsers();
      onUsersChanged();
      setStatus(`Updated @${u.username} (${!u.is_active ? "active" : "deactivated"}).`);
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleResetPassword(e) {
    e.preventDefault();
    if (!resetTarget || resetPassword.length < 4) return;
    setResetting(true);
    try {
      await api.updateUser(resetTarget.id, { password: resetPassword });
      setStatus(`Password reset for @${resetTarget.username}.`);
      setResetTarget(null);
      setResetPassword("");
    } catch (err) {
      showModal("Error", err.message);
    } finally {
      setResetting(false);
    }
  }

  async function handleSaveGitHubHandle(e) {
    e.preventDefault();
    if (!ghTarget) return;
    setSavingGh(true);
    try {
      await api.updateUser(ghTarget.id, { github_username: ghHandleInput.trim() });
      await loadUsers();
      onUsersChanged();
      setStatus(`Updated GitHub handle for @${ghTarget.username}.`);
      setGhTarget(null);
      setGhHandleInput("");
    } catch (err) {
      showModal("Error", err.message);
    } finally {
      setSavingGh(false);
    }
  }

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 820 }}>
        <h2>{isAdmin ? "👥 Team Access & User Provisioning" : "👥 Team Members"}</h2>
        <p style={{ fontSize: 13, color: "#555", marginBottom: 14 }}>
          {isAdmin
            ? "Create login IDs and passwords for your teammates. Only active accounts can sign in."
            : "View all teammates on this board and their current status."}
        </p>

        {isAdmin && (
          <form
            onSubmit={handleCreate}
          style={{
            background: "#f6f6f6",
            border: "1px solid #ccc",
            padding: 12,
            marginBottom: 20
          }}
        >
          <div style={{ fontWeight: "bold", color: "#003366", marginBottom: 8 }}>
            + Create New Team Member
          </div>
          {error && <div className="error-box">{error}</div>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
            <div style={{ flex: "1 1 130px" }}>
              <label style={{ display: "block", fontSize: 12, fontWeight: "bold" }}>User ID:</label>
              <input
                type="text"
                className="retro-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. rahul"
                required
              />
            </div>
            <div style={{ flex: "1 1 140px" }}>
              <label style={{ display: "block", fontSize: 12, fontWeight: "bold" }}>Display Name:</label>
              <input
                type="text"
                className="retro-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Rahul S."
              />
            </div>
            <div style={{ flex: "1 1 140px" }}>
              <label style={{ display: "block", fontSize: 12, fontWeight: "bold" }}>Password:</label>
              <input
                type="text"
                className="retro-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 4 chars"
                required
              />
            </div>
            <div style={{ width: 95 }}>
              <label style={{ display: "block", fontSize: 12, fontWeight: "bold" }}>Role:</label>
              <select
                className="retro-input"
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <div style={{ width: 65 }}>
              <label style={{ display: "block", fontSize: 12, fontWeight: "bold" }}>Badge:</label>
              <input
                type="color"
                value={badgeColor}
                onChange={(e) => setBadgeColor(e.target.value)}
                style={{ width: "100%", height: 26, border: "1px solid #aaa", cursor: "pointer" }}
              />
            </div>
          </div>
          <button type="submit" className="btn btn-green" disabled={submitting}>
            {submitting ? "Creating..." : "Create Account"}
          </button>
        </form>
        )}

        <div style={{ overflowX: "auto" }}>
          <table className="retro-table">
          <thead>
              <tr>
                <th>User ID</th>
                <th>Display Name</th>
                <th>GitHub</th>
                <th>Role</th>
                <th>Status</th>
                {isAdmin && <th>Actions</th>}
              </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} style={{ opacity: u.is_active ? 1 : 0.6 }}>
                <td>
                  <span
                    className="user-badge"
                    style={{ backgroundColor: u.badge_color || "#cce0ff" }}
                  >
                    @{u.username}
                  </span>
                </td>
                <td>{u.display_name}</td>
                <td style={{ fontSize: 12, color: "#555" }}>
                  {u.github_username ? `@${u.github_username}` : "—"}
                </td>
                <td>{u.role}</td>
                <td>
                  <strong style={{ color: u.is_active ? "#006600" : "#cc0000" }}>
                    {u.is_active ? "Active" : "Disabled"}
                  </strong>
                </td>
                {isAdmin && (
                  <td style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11 }}
                      onClick={() => {
                        setGhTarget(u);
                        setGhHandleInput(u.github_username || "");
                      }}
                    >
                      GitHub
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ fontSize: 11 }}
                      onClick={() => {
                        setResetTarget(u);
                        setResetPassword("");
                      }}
                    >
                      Reset Pass
                    </button>
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        className={`btn ${u.is_active ? "btn-red" : "btn-green"}`}
                        style={{ fontSize: 11 }}
                        onClick={() => toggleActive(u)}
                      >
                        {u.is_active ? "Disable" : "Enable"}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      </div>

      {isAdmin && ghTarget && (
        <div className="modal-overlay">
          <div className="modal-box">
            <div className="modal-title-bar">
              <span>💻 GitHub Handle (@{ghTarget.username})</span>
              <div
                className="close-x"
                onClick={() => {
                  setGhTarget(null);
                  setGhHandleInput("");
                }}
              >
                &#215;
              </div>
            </div>
            <form onSubmit={handleSaveGitHubHandle}>
              <div className="modal-content">
                <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 4 }}>
                  GitHub Username (leave blank to unlink):
                </label>
                <input
                  type="text"
                  className="retro-input"
                  value={ghHandleInput}
                  onChange={(e) => setGhHandleInput(e.target.value)}
                  placeholder="e.g. octocat"
                  maxLength={60}
                  autoFocus
                />
              </div>
              <div className="modal-footer">
                <button type="submit" className="btn btn-blue" disabled={savingGh}>
                  {savingGh ? "Saving..." : "Save Handle"}
                </button>
                <button
                  type="button"
                  className="btn btn-red"
                  onClick={() => {
                    setGhTarget(null);
                    setGhHandleInput("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isAdmin && resetTarget && (
        <div className="modal-overlay">
          <div className="modal-box">
            <div className="modal-title-bar">
              <span>🔑 Reset Password (@{resetTarget.username})</span>
              <div
                className="close-x"
                onClick={() => {
                  setResetTarget(null);
                  setResetPassword("");
                }}
              >
                &#215;
              </div>
            </div>
            <form onSubmit={handleResetPassword}>
              <div className="modal-content">
                <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 4 }}>
                  New Password (min 4 characters):
                </label>
                <input
                  type="password"
                  className="retro-input"
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  minLength={4}
                  autoFocus
                  required
                />
              </div>
              <div className="modal-footer">
                <button type="submit" className="btn btn-blue" disabled={resetting}>
                  {resetting ? "Saving..." : "Update Password"}
                </button>
                <button
                  type="button"
                  className="btn btn-red"
                  onClick={() => {
                    setResetTarget(null);
                    setResetPassword("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
