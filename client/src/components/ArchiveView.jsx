import React, { useEffect, useState } from "react";
import { api } from "../api";

export default function ArchiveView({
  currentUser,
  tags,
  onRestored,
  onArchiveChanged,
  showModal,
  setStatus
}) {
  const [archive, setArchive] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const isAdmin = currentUser?.role === "admin";
  const tagMap = new Map(tags.map((t) => [t.name, t.color]));

  async function loadArchive() {
    setLoading(true);
    setError("");
    try {
      const data = await api.getArchive();
      setArchive(data.archive || []);
    } catch (err) {
      setError(err.message || "Failed to load archive.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadArchive();
  }, []);

  async function handleRestore(task) {
    if (busyId) return;
    setBusyId(task.id);
    try {
      const data = await api.restoreArchiveItem(task.id);
      await loadArchive();
      if (onRestored) onRestored();
      setStatus(`Restored "${task.title}" to ${data.columnName}.`);
    } catch (err) {
      showModal("Error", err.message);
    } finally {
      setBusyId(null);
    }
  }

  function handleDelete(taskId) {
    showModal(
      "Permanent Delete",
      "This will permanently remove the task. Proceed?",
      async () => {
        try {
          await api.deleteArchiveItem(taskId);
          await loadArchive();
          if (onArchiveChanged) onArchiveChanged();
          setStatus("Task permanently deleted.");
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  function handleClearAll() {
    if (archive.length === 0) return;
    showModal(
      "Clear Archive",
      `Are you sure you want to PERMANENTLY delete all ${archive.length} archived tasks?`,
      async () => {
        try {
          await api.clearArchive();
          await loadArchive();
          if (onArchiveChanged) onArchiveChanged();
          setStatus("Archive cleared.");
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 840 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            borderBottom: "2px solid #336699",
            marginBottom: 15,
            paddingBottom: 5
          }}
        >
          <h2 style={{ border: "none", margin: 0, padding: 0 }}>📦 Archived Tasks</h2>
          {archive.length > 0 && isAdmin && (
            <button className="btn btn-red" onClick={handleClearAll} style={{ fontSize: 12 }}>
              Clear Entire Archive
            </button>
          )}
        </div>

        {error && <div className="error-box">{error}</div>}

        {loading ? (
          <div style={{ textAlign: "center", padding: 20, color: "#666" }}>Loading archive...</div>
        ) : archive.length === 0 ? (
          <div style={{ textAlign: "center", padding: 20, color: "#666" }}>
            No archived tasks found.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="retro-table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th style={{ width: 140 }}>Tags</th>
                  <th style={{ width: 150 }}>Attribution</th>
                  <th style={{ width: 110 }}>Date Archived</th>
                  {isAdmin && <th style={{ width: 115, textAlign: "center" }}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {archive.map((task) => (
                  <tr key={task.id}>
                    <td>
                      {task.is_completed && (
                        <span className="completed-badge" style={{ marginRight: 6 }}>
                          ✓
                        </span>
                      )}
                      {task.title}
                      {task.subtasks && task.subtasks.length > 0 && (
                        <span
                          className="subtask-badge"
                          style={{ marginLeft: 6, cursor: "default" }}
                        >
                          ☑ {task.subtasks.filter((s) => s.is_done).length}/{task.subtasks.length}
                        </span>
                      )}
                    </td>
                    <td>
                      {(task.tags || []).map((tagName) => (
                        <span
                          key={tagName}
                          style={{
                            background: tagMap.get(tagName) || "#ffff99",
                            border: "1px solid #999",
                            padding: "1px 4px",
                            fontSize: 11,
                            fontWeight: "bold",
                            marginRight: 2,
                            display: "inline-block"
                          }}
                        >
                          {tagName}
                        </span>
                      ))}
                    </td>
                    <td style={{ fontSize: 11, color: "#444" }}>
                      {(() => {
                        const contributors =
                          Array.isArray(task.credit_contributors) &&
                          task.credit_contributors.length > 0
                            ? task.credit_contributors
                            : task.assignees && task.assignees.length > 0
                              ? task.assignees
                              : task.assigned_to
                                ? [task.assigned_to]
                                : [];
                        const showClosedBy =
                          task.completed_by &&
                          !(contributors.length === 1 && contributors[0].id === task.completed_by.id);
                        return (
                          <>
                            {contributors.length > 0 ? (
                              <div>
                                <strong>Credit:</strong>{" "}
                                {contributors
                                  .map((u) =>
                                    contributors.length > 1 && u.share_pct
                                      ? `@${u.username} (${u.share_pct}%)`
                                      : `@${u.username}`
                                  )
                                  .join(", ")}
                              </div>
                            ) : (
                              <div style={{ color: "#884400" }}>
                                <strong>Credit:</strong> Unassigned
                              </div>
                            )}
                            {showClosedBy && (
                              <div style={{ color: "#666" }}>
                                Closed by: @{task.completed_by.username}
                              </div>
                            )}
                            {task.created_by && (
                              <div style={{ color: "#666" }}>
                                Created: @{task.created_by.username}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </td>
                    <td style={{ color: "#666", fontSize: 12 }}>
                      {task.archived_at ? new Date(task.archived_at).toLocaleDateString("en-US") : ""}
                    </td>
                    {isAdmin && (
                      <td style={{ textAlign: "center", whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className="btn btn-blue"
                          style={{ fontSize: 11, padding: "1px 5px", marginRight: 4 }}
                          disabled={busyId === task.id}
                          onClick={() => handleRestore(task)}
                          title="Restore task back to active board"
                        >
                          {busyId === task.id ? "..." : "↩ Restore"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-red"
                          style={{ fontSize: 11, padding: "1px 5px" }}
                          onClick={() => handleDelete(task.id)}
                          title="Delete Permanently"
                        >
                          🗑️
                        </button>
                      </td>
                    )}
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
