import React, { useEffect, useState } from "react";
import { api } from "../api";

export default function SettingsView({
  currentUser,
  settings,
  boardSnapshot,
  onProfileUpdated,
  onSaveSettings,
  showModal,
  setStatus
}) {
  const [displayName, setDisplayName] = useState(currentUser?.display_name || "");
  const [badgeColor, setBadgeColor] = useState(currentUser?.badge_color || "#cce0ff");
  const [githubUsername, setGithubUsername] = useState(currentUser?.github_username || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  const [title, setTitle] = useState(settings.boardTitle || "GoodOld Kanban");
  const [wipLimit, setWipLimit] = useState(settings.wipLimit || 3);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDisplayName(currentUser?.display_name || "");
    setBadgeColor(currentUser?.badge_color || "#cce0ff");
    setGithubUsername(currentUser?.github_username || "");
  }, [currentUser?.display_name, currentUser?.badge_color, currentUser?.github_username]);

  useEffect(() => {
    setTitle(settings.boardTitle || "GoodOld Kanban");
    setWipLimit(settings.wipLimit || 3);
  }, [settings.boardTitle, settings.wipLimit]);

  async function handleSaveProfile(e) {
    e.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      showModal("Validation Error", "Display name cannot be empty.");
      return;
    }
    setSavingProfile(true);
    try {
      const payload = {
        display_name: trimmed,
        badge_color: badgeColor
      };
      if (currentUser?.role === "admin") {
        payload.github_username = githubUsername.trim();
      }
      if (newPassword) {
        payload.current_password = currentPassword;
        payload.new_password = newPassword;
      }
      const data = await api.updateProfile(payload);
      onProfileUpdated(data.user);
      setCurrentPassword("");
      setNewPassword("");
      setStatus(newPassword ? "Profile & password updated." : "Profile updated.");
    } catch (err) {
      showModal("Error", err.message);
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    const trimmed = title.trim();
    const wip = parseInt(wipLimit, 10);
    if (!trimmed) {
      showModal("Validation Error", "Please enter a board title.");
      return;
    }
    if (isNaN(wip) || wip < 1) {
      showModal("Validation Error", "WIP limit must be at least 1.");
      return;
    }
    setSaving(true);
    try {
      await onSaveSettings(trimmed, wip);
    } finally {
      setSaving(false);
    }
  }

  function exportBackup() {
    const dataStr =
      "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(boardSnapshot, null, 2));
    const a = document.createElement("a");
    a.setAttribute("href", dataStr);
    a.setAttribute("download", "goodold_kanban_backup.json");
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 600 }}>
        <h2>👤 My Profile</h2>
        <form onSubmit={handleSaveProfile} style={{ marginBottom: 28 }}>
          <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 12, fontSize: 13 }}>
            <div>
              <strong>User ID:</strong> @{currentUser?.username}
            </div>
            <div>
              <strong>Role:</strong> {currentUser?.role}
            </div>
            <div>
              <strong>Badge Preview:</strong>{" "}
              <span className="user-badge" style={{ backgroundColor: badgeColor }}>
                👤 @{currentUser?.username}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 12 }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Display Name
              </label>
              <input
                type="text"
                className="retro-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={40}
                required
              />
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                GitHub Username {currentUser?.role === "admin" ? "(optional)" : "(managed by admin)"}
              </label>
              <input
                type="text"
                className="retro-input"
                value={githubUsername}
                onChange={(e) => setGithubUsername(e.target.value)}
                disabled={currentUser?.role !== "admin"}
                placeholder={currentUser?.role === "admin" ? "e.g. octocat" : "Not paired"}
                maxLength={60}
                style={currentUser?.role !== "admin" ? { background: "#eeeeee", color: "#555" } : undefined}
              />
            </div>
            <div>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
                Badge Color
              </label>
              <input
                type="color"
                value={badgeColor}
                onChange={(e) => setBadgeColor(e.target.value)}
                style={{ width: 64, height: 28, border: "1px solid #aaa", cursor: "pointer" }}
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4, fontSize: 12 }}>
                Current Password (optional)
              </label>
              <input
                type="password"
                className="retro-input"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Leave blank to keep"
              />
            </div>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 4, fontSize: 12 }}>
                New Password (min 4 chars)
              </label>
              <input
                type="password"
                className="retro-input"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password..."
              />
            </div>
            <button type="submit" className="btn btn-green" disabled={savingProfile}>
              {savingProfile ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>

        <h2>⚙️ Board Settings</h2>
        <form onSubmit={handleSave}>
          <div style={{ marginBottom: 16 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              Project / Board Title
            </label>
            <input
              type="text"
              className="retro-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. My Awesome Project"
            />
            <small style={{ color: "#666" }}>
              Updates the shared board title for all team members.
            </small>
          </div>

          <div style={{ marginBottom: 16 }}>
            <label style={{ display: "block", fontWeight: "bold", marginBottom: 4 }}>
              WIP Limit (Working On)
            </label>
            <input
              type="number"
              className="retro-input"
              style={{ width: 80 }}
              min="1"
              max="50"
              value={wipLimit}
              onChange={(e) => setWipLimit(e.target.value)}
            />
            <small style={{ color: "#666", display: "block" }}>
              Header turns red if the WIP-tracked column has more tasks than this limit.
            </small>
          </div>

          <div style={{ marginTop: 16, borderTop: "1px solid #ccc", paddingTop: 12, textAlign: "center" }}>
            <button type="submit" className="btn btn-blue" disabled={saving}>
              {saving ? "Saving..." : "Save Configuration"}
            </button>
          </div>
        </form>

        <h2 style={{ marginTop: 28 }}>💾 Backup Export</h2>
        <p style={{ fontSize: 13, color: "#666", marginBottom: 10, textAlign: "center" }}>
          All board data is saved in PostgreSQL. You can download a JSON snapshot anytime.
        </p>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <button type="button" className="btn btn-green" onClick={exportBackup}>
            📤 Export Board Snapshot (JSON)
          </button>
        </div>
      </div>
    </div>
  );
}
