import React, { useEffect, useState } from "react";
import { api } from "../api";

export default function LoginScreen({ onLoginSuccess, onViewPublicLeaderboard }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [publicEnabled, setPublicEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getPublicLeaderboardStatus()
      .then((res) => {
        if (active && res?.enabled) setPublicEnabled(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await api.login(username, password);
      onLoginSuccess(data.user);
    } catch (err) {
      setError(err.message || "Login failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="modal-box login-box">
        <div className="modal-title-bar" style={{ padding: "8px 10px", fontSize: 15 }}>
          <span>🔐 GoodOld Kanban - Team Sign In</span>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-content" style={{ padding: "22px 16px" }}>
            <p style={{ fontSize: 13, color: "#444", marginBottom: 16, lineHeight: 1.45 }}>
              Private team workspace. Enter the ID and password provided by your admin.
            </p>
            {error && (
              <div className="error-box" style={{ fontSize: 13, padding: "6px 8px" }}>
                {error}
              </div>
            )}
            <div style={{ marginBottom: 14 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 5, fontSize: 13 }}>
                User ID:
              </label>
              <input
                type="text"
                className="retro-input"
                style={{ fontSize: 14, padding: "8px 8px" }}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter user ID..."
                autoFocus
                required
              />
            </div>
            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 5, fontSize: 13 }}>
                Password:
              </label>
              <input
                type="password"
                className="retro-input"
                style={{ fontSize: 14, padding: "8px 8px" }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password..."
                required
              />
            </div>
          </div>
          <div className="modal-footer" style={{ padding: "14px 12px", flexDirection: "column", gap: 8 }}>
            <button
              type="submit"
              className="btn btn-blue"
              style={{ fontSize: 14, padding: "5px 16px" }}
              disabled={loading}
            >
              {loading ? "Signing in..." : "Sign In"}
            </button>
            {publicEnabled && onViewPublicLeaderboard && (
              <a
                href="#public-leaderboard"
                onClick={(e) => {
                  e.preventDefault();
                  onViewPublicLeaderboard();
                }}
                style={{ fontSize: 12, color: "#003366", textDecoration: "underline" }}
              >
                🏆 View Public Leaderboard
              </a>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
