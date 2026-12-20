import React, { useState } from "react";

export default function TaskCard({
  task,
  tags,
  currentUser,
  isLastColumn = false,
  isDragging,
  onDragStart,
  onDragEnd,
  onTake,
  onToggleComplete,
  onEdit,
  onDelete,
  onToggleSubtask
}) {
  const [showSubtasks, setShowSubtasks] = useState(false);
  const [togglingId, setTogglingId] = useState(null);
  const [togglingComplete, setTogglingComplete] = useState(false);

  const tagMap = new Map(tags.map((t) => [t.name, t.color]));
  const assignees =
    Array.isArray(task.assignees) && task.assignees.length > 0
      ? task.assignees
      : task.assigned_to
        ? [task.assigned_to]
        : [];
  const isAssignedToMe = Boolean(currentUser && assignees.some((u) => u.id === currentUser.id));
  const subtasks = task.subtasks || [];
  const doneCount = subtasks.filter((s) => s.is_done).length;
  const allDone = subtasks.length > 0 && doneCount === subtasks.length;
  const doneSubtaskWorkers = subtasks
    .filter((s) => s.is_done && s.assigned_to?.id)
    .map((s) => s.assigned_to);
  const contributors =
    Array.isArray(task.credit_contributors) && task.credit_contributors.length > 0
      ? task.credit_contributors
      : [
          ...new Map(
            [...assignees, ...doneSubtaskWorkers].map((u) => [u.id, u])
          ).values()
        ];
  const completeTooltip = !isLastColumn
    ? ""
    : contributors.length === 0
      ? "Mark ticket complete & archive (⚠ Unassigned — assign worker first to get leaderboard credit)"
      : contributors.length > 1
        ? `Mark ticket complete & archive (splits credit: ${contributors.map((u) => `@${u.username}${u.share_pct ? ` ${u.share_pct}%` : ""}`).join(", ")})`
        : `Mark ticket complete & archive (credits @${contributors[0].username})`;
  const isAdmin = currentUser?.role === "admin";
  const isDoneOrLast = isLastColumn || Boolean(task.is_completed);
  const canCompleteNow = isLastColumn && !task.is_completed;
  const canReopenNow = Boolean(task.is_completed) && isAdmin;
  const canDelete = isAdmin || (Boolean(currentUser && task.created_by?.id === currentUser.id) && !isDoneOrLast);

  async function handleToggle(sub) {
    if (togglingId === sub.id) return;
    setTogglingId(sub.id);
    try {
      await onToggleSubtask(task.id, sub.id, !sub.is_done);
    } finally {
      setTogglingId(null);
    }
  }

  async function handleToggleComplete() {
    if (togglingComplete || !onToggleComplete) return;
    setTogglingComplete(true);
    try {
      await onToggleComplete(task);
    } finally {
      setTogglingComplete(false);
    }
  }

  return (
    <div
      className={`task-card${task.is_completed ? " completed" : ""}${isDragging ? " dragging" : ""}`}
      draggable={!showSubtasks}
      onDragStart={(e) => {
        if (showSubtasks) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart(e, task.id, task.column_id);
      }}
      onDragEnd={onDragEnd}
    >
      <div className="task-card-actions">
        {(canCompleteNow || canReopenNow) && (
          <button
            type="button"
            className={`task-complete-link${task.is_completed ? " is-done" : ""}`}
            onClick={handleToggleComplete}
            disabled={togglingComplete}
            title={task.is_completed ? "Reopen ticket" : completeTooltip || "Mark ticket as completed & archive"}
          >
            {task.is_completed ? "[undo]" : "[✓]"}
          </button>
        )}
        <button
          type="button"
          className="task-edit-link"
          onClick={() => onEdit(task)}
          title="Edit, move, or manage subtasks"
        >
          [edit]
        </button>
        {canDelete && (
          <button
            type="button"
            className="task-delete"
            onClick={() => onDelete(task)}
            title="Delete task"
          >
            [x]
          </button>
        )}
      </div>

      <div className="task-title">{task.title}</div>

      {(task.is_completed || task.priority != null || task.tags?.length > 0 || subtasks.length > 0) && (
        <div className="task-meta">
          {task.is_completed && (
            <span
              className="completed-badge"
              title={
                task.completed_at
                  ? `Completed on ${new Date(task.completed_at).toLocaleString("en-US")}`
                  : "Completed"
              }
            >
              ✓ COMPLETED
            </span>
          )}
          {task.priority != null && (
            <span
              className={`priority-badge priority-${Math.min(task.priority, 4)}`}
              title={`Priority ${task.priority} (1 = highest)`}
            >
              P{task.priority}
            </span>
          )}
          {(task.tags || []).map((tagName) => {
            const color = tagMap.get(tagName) || "#ffff99";
            return (
              <span
                key={tagName}
                className="task-tag"
                style={{ backgroundColor: color, borderColor: color, color: "#333" }}
              >
                {tagName}
              </span>
            );
          })}
          {subtasks.length > 0 && (
            <button
              type="button"
              className={`subtask-badge${allDone ? " all-done" : ""}`}
              onClick={() => setShowSubtasks((v) => !v)}
              title="Click to expand/collapse subtasks"
            >
              ☑ {doneCount}/{subtasks.length} {showSubtasks ? "▾" : "▸"}
            </button>
          )}
        </div>
      )}

      {showSubtasks && subtasks.length > 0 && (
        <div className="subtask-inline-list">
          {subtasks.map((sub) => (
            <label
              key={sub.id}
              className="subtask-inline-item"
              style={{
                cursor: "pointer",
                textDecoration: sub.is_done ? "line-through" : "none",
                color: sub.is_done ? "#777" : "#000"
              }}
            >
              <input
                type="checkbox"
                checked={sub.is_done}
                disabled={togglingId === sub.id}
                onChange={() => handleToggle(sub)}
                style={{ margin: 0 }}
              />
              <span style={{ flex: 1 }}>{sub.title}</span>
              {sub.assigned_to && (
                <span
                  className="user-badge"
                  style={{
                    backgroundColor: sub.assigned_to.badge_color || "#cce0ff",
                    fontSize: 9,
                    padding: "0 2px"
                  }}
                >
                  @{sub.assigned_to.username}
                </span>
              )}
            </label>
          ))}
        </div>
      )}

      <div className="task-user-row">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 3, alignItems: "center", flex: 1 }}>
          {assignees.length > 0 ? (
            assignees.map((assignee) => (
              <span
                key={assignee.id}
                className="user-badge"
                style={{ backgroundColor: assignee.badge_color || "#cce0ff" }}
                title={`Assigned to ${assignee.display_name} (@${assignee.username})`}
              >
                👤 @{assignee.username}
              </span>
            ))
          ) : (
            <span style={{ color: "#888", fontStyle: "italic" }}>Unassigned</span>
          )}
        </div>

        {!isAssignedToMe && !isDoneOrLast && (
          <button
            type="button"
            className="btn btn-blue"
            style={{ fontSize: 10, padding: "1px 5px", flexShrink: 0 }}
            onClick={() => onTake(task)}
            title="Join / assign this task to yourself"
          >
            Take
          </button>
        )}
      </div>

      <div className="task-attribution">
        {task.created_by ? `by @${task.created_by.username}` : "by [former user]"}
        {task.updated_by ? ` • edited @${task.updated_by.username}` : ""}
        {task.is_completed && task.completed_by ? ` • closed @${task.completed_by.username}` : ""}
      </div>
    </div>
  );
}
