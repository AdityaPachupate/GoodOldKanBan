import React, { useState } from "react";

export default function TaskCard({
  task,
  tags,
  currentUser,
  isDragging,
  onDragStart,
  onDragEnd,
  onTake,
  onEdit,
  onDelete,
  onToggleSubtask
}) {
  const [showSubtasks, setShowSubtasks] = useState(false);
  const [togglingId, setTogglingId] = useState(null);

  const tagMap = new Map(tags.map((t) => [t.name, t.color]));
  const isAssignedToMe = task.assigned_to && currentUser && task.assigned_to.id === currentUser.id;
  const subtasks = task.subtasks || [];
  const doneCount = subtasks.filter((s) => s.is_done).length;
  const allDone = subtasks.length > 0 && doneCount === subtasks.length;

  async function handleToggle(sub) {
    if (togglingId === sub.id) return;
    setTogglingId(sub.id);
    try {
      await onToggleSubtask(task.id, sub.id, !sub.is_done);
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div
      className={`task-card${isDragging ? " dragging" : ""}`}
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
        <button
          type="button"
          className="task-edit-link"
          onClick={() => onEdit(task)}
          title="Edit, move, or manage subtasks"
        >
          [edit]
        </button>
        <button
          type="button"
          className="task-delete"
          onClick={() => onDelete(task)}
          title="Delete task"
        >
          [x]
        </button>
      </div>

      <div className="task-title">{task.title}</div>

      {(task.priority != null || task.tags?.length > 0 || subtasks.length > 0) && (
        <div className="task-meta">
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
        {task.assigned_to ? (
          <span
            className="user-badge"
            style={{ backgroundColor: task.assigned_to.badge_color || "#cce0ff" }}
            title={`Taken by ${task.assigned_to.display_name} (@${task.assigned_to.username})`}
          >
            👤 @{task.assigned_to.username}
          </span>
        ) : (
          <span style={{ color: "#888", fontStyle: "italic" }}>Unassigned</span>
        )}

        {!isAssignedToMe && (
          <button
            type="button"
            className="btn btn-blue"
            style={{ fontSize: 10, padding: "1px 5px" }}
            onClick={() => onTake(task)}
            title={
              task.assigned_to
                ? `Take over from @${task.assigned_to.username}`
                : "Assign this task to yourself"
            }
          >
            {task.assigned_to ? "Re-take" : "Take"}
          </button>
        )}
      </div>

      <div className="task-attribution">
        {task.created_by ? `by @${task.created_by.username}` : "by [former user]"}
        {task.updated_by ? ` • edited @${task.updated_by.username}` : ""}
      </div>
    </div>
  );
}
