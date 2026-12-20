import React, { useState } from "react";
import { api } from "../api";

export default function EditTaskModal({
  task,
  columns,
  tags,
  users,
  currentUser,
  onSave,
  onSubtasksChanged,
  onClose
}) {
  const [title, setTitle] = useState(task.title);
  const [columnId, setColumnId] = useState(task.column_id || "");
  const [priority, setPriority] = useState(task.priority != null ? String(task.priority) : "");
  const initialAssignees =
    Array.isArray(task.assignees) && task.assignees.length > 0
      ? task.assignees
      : task.assigned_to
        ? [task.assigned_to]
        : [];
  const [selectedAssigneeIds, setSelectedAssigneeIds] = useState(
    initialAssignees.map((u) => u.id)
  );
  const [selectedTags, setSelectedTags] = useState(task.tags || []);
  const [isCompleted, setIsCompleted] = useState(Boolean(task.is_completed));
  const [saving, setSaving] = useState(false);

  const [subtasks, setSubtasks] = useState(task.subtasks || []);
  const [newSubTitle, setNewSubTitle] = useState("");
  const [newSubAssignee, setNewSubAssignee] = useState("");
  const [subBusyId, setSubBusyId] = useState(null);
  const [subError, setSubError] = useState("");

  const lastColumn = columns.length > 0 ? columns[columns.length - 1] : null;
  const isInLastColumn = Boolean(lastColumn && columnId === lastColumn.id);
  const wasInitiallyInDone = Boolean(
    lastColumn && (task.column_id === lastColumn.id || columns.find((c) => c.id === task.column_id)?.is_done_col)
  );
  const isAdmin = currentUser?.role === "admin";
  const assigneesLocked = (wasInitiallyInDone || Boolean(task.is_completed)) && !isAdmin;

  const creditPreview = (() => {
    const byId = new Map();
    const userById = new Map();
    for (const u of users) userById.set(u.id, u);
    for (const u of initialAssignees) {
      if (!userById.has(u.id)) userById.set(u.id, u);
    }
    for (const uid of selectedAssigneeIds) {
      const u = userById.get(uid);
      if (u) byId.set(uid, { user: u, weight: 1 });
    }
    for (const sub of subtasks) {
      if (sub?.is_done && sub.assigned_to?.id) {
        if (!byId.has(sub.assigned_to.id)) {
          byId.set(sub.assigned_to.id, { user: sub.assigned_to, weight: 0 });
        }
        byId.get(sub.assigned_to.id).weight += 1;
      }
    }
    const items = [...byId.values()];
    const total = items.reduce((sum, item) => sum + item.weight, 0);
    if (total <= 0) return [];
    return items
      .map((item) => ({
        user: item.user,
        pct: Math.round((item.weight / total) * 100)
      }))
      .sort((a, b) => b.pct - a.pct);
  })();

  function toggleTag(tagName) {
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName]
    );
  }

  function toggleAssignee(userId) {
    setSelectedAssigneeIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const payload = {
        title: trimmed,
        column_id: columnId,
        priority: priority ? Number(priority) : null,
        tags: selectedTags,
        is_completed: isCompleted
      };
      if (!assigneesLocked) {
        payload.assignee_ids = selectedAssigneeIds;
      }
      await onSave(task.id, payload);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleAddSubtask(e) {
    e.preventDefault();
    const trimmed = newSubTitle.trim();
    if (!trimmed) return;
    setSubError("");
    setSubBusyId("adding");
    try {
      const data = await api.addSubtask(task.id, {
        title: trimmed,
        assigned_to: newSubAssignee ? Number(newSubAssignee) : null
      });
      setSubtasks(data.subtasks);
      setNewSubTitle("");
      setNewSubAssignee("");
      onSubtasksChanged();
    } catch (err) {
      setSubError(err.message);
    } finally {
      setSubBusyId(null);
    }
  }

  async function handleToggleSubtask(sub) {
    if (subBusyId === sub.id) return;
    setSubError("");
    setSubBusyId(sub.id);
    try {
      const data = await api.updateSubtask(sub.id, { is_done: !sub.is_done });
      setSubtasks(data.subtasks);
      onSubtasksChanged();
    } catch (err) {
      setSubError(err.message);
    } finally {
      setSubBusyId(null);
    }
  }

  async function handleDeleteSubtask(subId) {
    setSubError("");
    setSubBusyId(subId);
    try {
      const data = await api.deleteSubtask(subId);
      setSubtasks(data.subtasks);
      onSubtasksChanged();
    } catch (err) {
      setSubError(err.message);
    } finally {
      setSubBusyId(null);
    }
  }

  return (
    <div className="modal-overlay">
      <div className="modal-box wide">
        <div className="modal-title-bar">
          <span>✏️ Edit Task &amp; Subtasks</span>
          <div className="close-x" onClick={onClose}>
            &#215;
          </div>
        </div>
        <div className="modal-content">
          <form onSubmit={handleSubmit}>
            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 2 }}>
                Task Title:
              </label>
              <input
                type="text"
                className="retro-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                required
                autoFocus
              />
            </div>

            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 2 }}>
                  Column (Move):
                </label>
                <select
                  className="retro-input"
                  value={columnId}
                  disabled={assigneesLocked}
                  onChange={(e) => {
                    const nextColId = e.target.value;
                    setColumnId(nextColId);
                    if (lastColumn && nextColId !== lastColumn.id) {
                      setIsCompleted(false);
                    }
                  }}
                >
                  {columns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ width: 115 }}>
                <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 2 }}>
                  Priority (1 = top):
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  className="retro-input"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  placeholder="None"
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 2 }}>
                  Assignees ({selectedAssigneeIds.length}){assigneesLocked ? " (locked in Done)" : ""}:
                </label>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 4,
                    border: "1px inset #aaa",
                    padding: 4,
                    background: "#fff",
                    maxHeight: 68,
                    overflowY: "auto"
                  }}
                >
                  {initialAssignees
                    .filter((u) => !users.some((active) => active.id === u.id))
                    .map((u) => (
                      <label
                        key={u.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 3,
                          fontSize: 11,
                          background: u.badge_color || "#eee",
                          padding: "1px 4px",
                          border: "1px solid #999",
                          cursor: "pointer"
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedAssigneeIds.includes(u.id)}
                          disabled={assigneesLocked}
                          onChange={() => toggleAssignee(u.id)}
                          style={{ margin: 0 }}
                        />
                        @{u.username} (inactive)
                      </label>
                    ))}
                  {users.map((u) => (
                    <label
                      key={u.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 3,
                        fontSize: 11,
                        background: u.badge_color || "#cce0ff",
                        padding: "1px 4px",
                        border: "1px solid #999",
                        cursor: "pointer"
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedAssigneeIds.includes(u.id)}
                        disabled={assigneesLocked}
                        onChange={() => toggleAssignee(u.id)}
                        style={{ margin: 0 }}
                      />
                      @{u.username}
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div style={{ marginBottom: 8 }}>
              <label style={{ display: "block", fontWeight: "bold", fontSize: 12, marginBottom: 2 }}>
                Tags:
              </label>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 4,
                  border: "1px inset #aaa",
                  padding: 4,
                  background: "#fff",
                  maxHeight: 70,
                  overflowY: "auto"
                }}
              >
                {tags.map((t) => (
                  <label
                    key={t.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 3,
                      fontSize: 11,
                      background: t.color,
                      padding: "1px 4px",
                      border: "1px solid #999",
                      cursor: "pointer"
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedTags.includes(t.name)}
                      onChange={() => toggleTag(t.name)}
                      style={{ margin: 0 }}
                    />
                    {t.name}
                  </label>
                ))}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 10 }}>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 12,
                  fontWeight: "bold",
                  color:
                    !isInLastColumn && !isCompleted
                      ? "#777777"
                      : isCompleted
                        ? "#1f6f1f"
                        : "#003366",
                  cursor: !isInLastColumn && !isCompleted ? "not-allowed" : "pointer"
                }}
                title={
                  !isInLastColumn && !isCompleted
                    ? `Move ticket to "${lastColumn?.name || "the last column"}" to mark as completed`
                    : ""
                }
              >
                <input
                  type="checkbox"
                  checked={isCompleted}
                  disabled={!isInLastColumn && !isCompleted}
                  onChange={(e) => setIsCompleted(e.target.checked)}
                  style={{ margin: 0 }}
                />
                {isInLastColumn || isCompleted
                  ? "✓ Mark ticket as completed (archives ticket)"
                  : `✓ Mark ticket as completed (only in "${lastColumn?.name || "last column"}")`}
              </label>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="submit" className="btn btn-green" disabled={saving}>
                  {saving ? "Saving..." : "Save Task"}
                </button>
                <button type="button" className="btn btn-red" onClick={onClose}>
                  Close
                </button>
              </div>
            </div>
            {(isInLastColumn || isCompleted) && (
              <div
                style={{
                  fontSize: 11,
                  padding: "4px 6px",
                  marginBottom: 8,
                  border: creditPreview.length === 0 ? "1px solid #cc8800" : "1px solid #99bbdd",
                  background: creditPreview.length === 0 ? "#fff8e6" : "#f3f9ff",
                  color: creditPreview.length === 0 ? "#7a4400" : "#003366"
                }}
              >
                {creditPreview.length === 0 ? (
                  <>
                    ⚠ <strong>No worker assigned:</strong> completing sends to Archive with{" "}
                    <strong>0</strong> leaderboard credit unless an assignee or completed subtask
                    owner is set.
                  </>
                ) : creditPreview.length === 1 ? (
                  <>
                    🏆 <strong>Credit goes to @{creditPreview[0].user.username}</strong> (100% —
                    even if a teammate clicks Complete).
                  </>
                ) : (
                  <>
                    🤝 <strong>Multi-person split:</strong>{" "}
                    {creditPreview.map((c) => `@${c.user.username} (${c.pct}%)`).join(", ")}.
                  </>
                )}
              </div>
            )}
          </form>

          {/* SUBTASKS SECTION (persists immediately) */}
          <div style={{ borderTop: "2px groove #fff", paddingTop: 8 }}>
            <div style={{ fontWeight: "bold", fontSize: 12, color: "#003366", marginBottom: 4 }}>
              ☑ Subtasks ({subtasks.filter((s) => s.is_done).length}/{subtasks.length})
            </div>
            {subError && <div className="error-box">{subError}</div>}

            <div
              style={{
                background: "#fff",
                border: "1px inset #aaa",
                padding: 4,
                maxHeight: 130,
                overflowY: "auto",
                marginBottom: 6
              }}
            >
              {subtasks.length === 0 ? (
                <div style={{ fontSize: 11, color: "#888", padding: 4 }}>No subtasks yet.</div>
              ) : (
                subtasks.map((sub) => (
                  <div
                    key={sub.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "2px 0",
                      borderBottom: "1px dotted #eee",
                      fontSize: 12
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={sub.is_done}
                      disabled={subBusyId === sub.id || assigneesLocked}
                      onChange={() => handleToggleSubtask(sub)}
                      style={{ margin: 0, cursor: assigneesLocked ? "not-allowed" : "pointer" }}
                    />
                    <span
                      style={{
                        flex: 1,
                        textDecoration: sub.is_done ? "line-through" : "none",
                        color: sub.is_done ? "#777" : "#000"
                      }}
                    >
                      {sub.title}
                    </span>
                    {sub.assigned_to && (
                      <span
                        className="user-badge"
                        style={{
                          backgroundColor: sub.assigned_to.badge_color || "#cce0ff",
                          fontSize: 10
                        }}
                      >
                        @{sub.assigned_to.username}
                      </span>
                    )}
                    {!assigneesLocked && (!sub.is_done || isAdmin) && (
                      <button
                        type="button"
                        className="task-delete"
                        disabled={subBusyId === sub.id}
                        onClick={() => handleDeleteSubtask(sub.id)}
                        title="Delete subtask"
                      >
                        [x]
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            {!assigneesLocked && (
              <form onSubmit={handleAddSubtask} style={{ display: "flex", gap: 4 }}>
                <input
                  type="text"
                  className="retro-input"
                  style={{ flex: 2 }}
                  value={newSubTitle}
                  onChange={(e) => setNewSubTitle(e.target.value)}
                  placeholder="Add subtask..."
                  maxLength={120}
                />
                <select
                  className="retro-input"
                  style={{ flex: 1 }}
                  value={newSubAssignee}
                  onChange={(e) => setNewSubAssignee(e.target.value)}
                >
                  <option value="">Assignee</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      @{u.username}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="btn btn-blue"
                  disabled={subBusyId === "adding"}
                >
                  + Add
                </button>
              </form>
            )}
          </div>

          <div style={{ fontSize: 11, color: "#555", borderTop: "1px dotted #999", paddingTop: 6, marginTop: 8 }}>
            Created by: <strong>{task.created_by ? `@${task.created_by.username}` : "[former user]"}</strong>
            {task.updated_by && (
              <>
                {" | "}Last edited by: <strong>@{task.updated_by.username}</strong>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
