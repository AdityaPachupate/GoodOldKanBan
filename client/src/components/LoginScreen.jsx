import React, { useState } from "react";
import { api } from "../api";

export default function LoginScreen({ onLoginSuccess }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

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
      <div className="modal-box" style={{ width: 476, maxWidth: "94vw" }}>
        <div className="modal-title-bar" style={{ padding: "7px 12px", fontSize: 18 }}>
          <span>🔐 GoodOld Kanban - Team Sign In</span>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-content" style={{ padding: 20 }}>
            <p style={{ fontSize: 16, color: "#444", marginBottom: 16, lineHeight: 1.45 }}>
              Private team workspace. Enter the ID and password provided by your admin.
            </p>
            {error && (
              <div className="error-box" style={{ fontSize: 15, padding: "8px 10px" }}>
                {error}
              </div>
            )}
            <div style={{ marginBottom: 14 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 5, fontSize: 16 }}>
                User ID:
              </label>
              <input
                type="text"
                className="retro-input"
                style={{ fontSize: 18, padding: "8px 10px" }}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter user ID..."
                autoFocus
                required
              />
            </div>
            <div style={{ marginBottom: 6 }}>
              <label style={{ display: "block", fontWeight: "bold", marginBottom: 5, fontSize: 16 }}>
                Password:
              </label>
              <input
                type="password"
                className="retro-input"
                style={{ fontSize: 18, padding: "8px 10px" }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password..."
                required
              />
            </div>
          </div>
          <div className="modal-footer" style={{ padding: 14 }}>
            <button
              type="submit"
              className="btn btn-blue"
              style={{ fontSize: 17, padding: "6px 20px" }}
              disabled={loading}
            >
              {loading ? "Signing in..." : "Sign In"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
