import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api";

const ACTION_LABELS = {
  moved: "MOVED",
  created: "CREATED",
  taken: "TAKEN",
  edited: "EDITED",
  completed: "COMPLETED",
  reopened: "REOPENED",
  archived: "ARCHIVED",
  deleted: "DELETED",
  subtask_added: "SUBTASK+",
  subtask_toggled: "SUBTASK"
};

export default function TimelineView({ users, onBack }) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [userId, setUserId] = useState("");
  const [action, setAction] = useState("");
  const [limit, setLimit] = useState(100);

  const loadTimeline = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.getTimeline({ userId, action, limit });
      setEvents(data.events || []);
    } catch (err) {
      setError(err.message || "Failed to load timeline.");
    } finally {
      setLoading(false);
    }
  }, [userId, action, limit]);

  useEffect(() => {
    loadTimeline();
  }, [loadTimeline]);

  function renderDetails(ev) {
    if (ev.action === "moved" || ev.action === "archived") {
      return (
        <span>
          <strong>{ev.from_column_name || "?"}</strong> &rarr;{" "}
          <strong>{ev.to_column_name || "?"}</strong>
        </span>
      );
    }
    if (ev.action === "created" && ev.to_column_name) {
      return (
        <span>
          Added to <strong>{ev.to_column_name}</strong>
        </span>
      );
    }
    if (ev.action === "taken") {
      return <span>Claimed ticket</span>;
    }
    if (ev.action === "completed") {
      return ev.to_column_name ? (
        <span>
          Completed: <strong>{ev.from_column_name || "?"}</strong> &rarr;{" "}
          <strong>{ev.to_column_name}</strong>
        </span>
      ) : (
        <span>Marked ticket as completed</span>
      );
    }
    if (ev.action === "reopened") {
      return <span>Reopened ticket</span>;
    }
    if (ev.details) {
      return <span>{ev.details}</span>;
    }
    return <span style={{ color: "#666" }}>Updated ticket</span>;
  }

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 920 }}>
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
          <h2 style={{ border: "none", margin: 0, padding: 0 }}>🕒 Activity Timeline</h2>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn" onClick={loadTimeline}>
              ↻ Refresh
            </button>
            <button type="button" className="btn btn-blue" onClick={onBack}>
              Back to Board
            </button>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "center",
            background: "#f6f6f6",
            border: "1px solid #ccc",
            padding: 8,
            marginBottom: 12,
            fontSize: 12
          }}
        >
          <label>
            <strong>Member:</strong>{" "}
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              style={{ fontSize: 12, padding: 2 }}
            >
              <option value="">All Members</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  @{u.username} ({u.display_name})
                </option>
              ))}
            </select>
          </label>

          <label>
            <strong>Action:</strong>{" "}
            <select
              value={action}
              onChange={(e) => setAction(e.target.value)}
              style={{ fontSize: 12, padding: 2 }}
            >
              <option value="">All Events</option>
              <option value="moved">Moved</option>
              <option value="taken">Taken</option>
              <option value="created">Created</option>
              <option value="edited">Edited</option>
              <option value="completed">Completed</option>
              <option value="reopened">Reopened</option>
              <option value="archived">Archived</option>
              <option value="deleted">Deleted</option>
              <option value="subtask_added">Subtask Added</option>
              <option value="subtask_toggled">Subtask Checked</option>
            </select>
          </label>

          <label>
            <strong>Show:</strong>{" "}
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              style={{ fontSize: 12, padding: 2 }}
            >
              <option value={50}>Last 50</option>
              <option value={100}>Last 100</option>
              <option value={250}>Last 250</option>
            </select>
          </label>
        </div>

        {error && <div className="error-box">{error}</div>}

        {loading ? (
          <div style={{ textAlign: "center", padding: 20, color: "#666" }}>Loading timeline...</div>
        ) : events.length === 0 ? (
          <div style={{ textAlign: "center", padding: 20, color: "#666" }}>
            No timeline events found.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="retro-table">
              <thead>
                <tr>
                  <th style={{ width: 155 }}>Time</th>
                  <th style={{ width: 110 }}>Member</th>
                  <th style={{ width: 90 }}>Event</th>
                  <th>Ticket</th>
                  <th>Movement / Details</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td style={{ fontSize: 11, color: "#555", whiteSpace: "nowrap" }}>
                      {new Date(ev.created_at).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                    </td>
                    <td>
                      {ev.username ? (
                        <span
                          className="user-badge"
                          style={{ backgroundColor: ev.badge_color || "#cce0ff" }}
                        >
                          @{ev.username}
                        </span>
                      ) : (
                        <span style={{ color: "#888", fontSize: 11 }}>[former user]</span>
                      )}
                    </td>
                    <td>
                      <span className={`event-badge event-${ev.action}`}>
                        {ACTION_LABELS[ev.action] || ev.action}
                      </span>
                    </td>
                    <td>
                      <strong>{ev.task_title || "(Untitled)"}</strong>
                      {!ev.task_id && (
                        <span style={{ fontSize: 11, color: "#888", marginLeft: 4 }}>
                          (deleted)
                        </span>
                      )}
                    </td>
                    <td style={{ fontSize: 12 }}>{renderDetails(ev)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
