import React, { useState } from "react";
import TaskCard from "./TaskCard";

export default function Column({
  col,
  isLastColumn = false,
  tasks,
  tags,
  users,
  wipLimit,
  currentUser,
  dragTaskId,
  onDragStart,
  onDragEnd,
  onDropTask,
  onRenameColumn,
  onDeleteColumn,
  onAddTask,
  onTakeTask,
  onToggleCompleteTask,
  onEditTask,
  onDeleteTask,
  onToggleSubtask
}) {
  const [isEditingName, setIsEditingName] = useState(false);
  const [colNameInput, setColNameInput] = useState(col.name);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dropIndex, setDropIndex] = useState(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPriority, setNewPriority] = useState("");
  const [selectedTags, setSelectedTags] = useState([]);
  const [selectedAssignees, setSelectedAssignees] = useState([]);

  const isOverWip = col.is_wip_tracked && tasks.length > wipLimit;
  const canRemove = tasks.length === 0 && !col.is_wip_tracked && !col.is_done_col;

  function handleSaveRename() {
    const trimmed = colNameInput.trim();
    setIsEditingName(false);
    if (trimmed && trimmed !== col.name) {
      onRenameColumn(col.id, trimmed);
    } else {
      setColNameInput(col.name);
    }
  }

  function toggleTag(tagName) {
    setSelectedTags((prev) =>
      prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName]
    );
  }

  function toggleAssignee(userId) {
    setSelectedAssignees((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  function getDropIndex(containerEl, clientY) {
    const cards = Array.from(containerEl.querySelectorAll(".task-card"));
    for (let i = 0; i < cards.length; i += 1) {
      const rect = cards[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        return i;
      }
    }
    return cards.length;
  }

  async function submitNewTask(e) {
    if (e) e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    await onAddTask({
      column_id: col.id,
      title: trimmed,
      priority: newPriority ? Number(newPriority) : null,
      tags: selectedTags,
      assignee_ids: selectedAssignees
    });
    setNewTitle("");
    setNewPriority("");
    setSelectedTags([]);
    setSelectedAssignees([]);
    setShowAddForm(false);
  }

  return (
    <div className="kanban-col">
      <div className={`col-header${isOverWip ? " wip-over" : ""}`}>
        {isEditingName ? (
          <input
            type="text"
            value={colNameInput}
            onChange={(e) => setColNameInput(e.target.value)}
            onBlur={handleSaveRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSaveRename();
              if (e.key === "Escape") {
                setColNameInput(col.name);
                setIsEditingName(false);
              }
            }}
            style={{ fontSize: 13, width: 100 }}
            autoFocus
          />
        ) : (
          <span className="col-header-title">{col.name}</span>
        )}

        <span className="col-count">{tasks.length}</span>

        {!isEditingName && (
          <div style={{ display: "inline-flex", gap: 2 }}>
            <button
              type="button"
              className="col-remove"
              onClick={() => {
                setColNameInput(col.name);
                setIsEditingName(true);
              }}
              title="Rename column"
            >
              [rename]
            </button>
            {canRemove && (
              <button
                type="button"
                className="col-remove"
                onClick={() => onDeleteColumn(col)}
                title="Remove column"
              >
                [remove]
              </button>
            )}
          </div>
        )}
      </div>

      {isOverWip && (
        <div className="wip-warning">
          ⚠ WIP limit exceeded! Max {wipLimit} tasks.
        </div>
      )}

      <div
        className={`col-body${isDragOver ? " drag-over" : ""}`}
        onDragEnter={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (!isDragOver) setIsDragOver(true);
          const nextIdx = getDropIndex(e.currentTarget, e.clientY);
          if (nextIdx !== dropIndex) setDropIndex(nextIdx);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            setIsDragOver(false);
            setDropIndex(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          const rawIdx = dropIndex !== null ? dropIndex : getDropIndex(e.currentTarget, e.clientY);
          setIsDragOver(false);
          setDropIndex(null);
          const droppedTaskId = e.dataTransfer.getData("text/plain");
          const targetPosition = tasks.slice(0, rawIdx).filter((t) => t.id !== droppedTaskId).length;
          onDropTask(col.id, droppedTaskId, targetPosition);
        }}
      >
        {(() => {
          const dragIdx = dragTaskId ? tasks.findIndex((t) => t.id === dragTaskId) : -1;
          const showIndicatorAt = (idx) => {
            if (!isDragOver || dropIndex !== idx) return false;
            if (dragIdx !== -1 && (idx === dragIdx || idx === dragIdx + 1)) return false;
            return true;
          };

          return (
            <>
              {tasks.map((task, idx) => (
                <React.Fragment key={task.id}>
                  {showIndicatorAt(idx) && <div className="drop-indicator" />}
                  <TaskCard
                    task={task}
                    tags={tags}
                    currentUser={currentUser}
                    isLastColumn={isLastColumn}
                    isDragging={dragTaskId === task.id}
                    onDragStart={onDragStart}
                    onDragEnd={() => {
                      setIsDragOver(false);
                      setDropIndex(null);
                      onDragEnd();
                    }}
                    onTake={onTakeTask}
                    onToggleComplete={onToggleCompleteTask}
                    onEdit={onEditTask}
                    onDelete={onDeleteTask}
                    onToggleSubtask={onToggleSubtask}
                  />
                </React.Fragment>
              ))}
              {showIndicatorAt(tasks.length) && <div className="drop-indicator" />}
            </>
          );
        })()}
      </div>

      {!col.is_done_col && !isLastColumn && (
        <div className="col-footer">
          <button
            type="button"
            className="btn btn-green"
            style={{ width: "100%", fontSize: 12 }}
            onClick={() => setShowAddForm((v) => !v)}
          >
            + Add Task
          </button>

        {showAddForm && (
          <form className="add-task-form" onSubmit={submitNewTask}>
            <label>Task title:</label>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Enter task description..."
              maxLength={120}
              autoFocus
            />

            <label>Priority (optional, 1 = highest):</label>
            <input
              type="number"
              min="1"
              step="1"
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value)}
              placeholder="e.g. 1, 2, 3..."
            />

            <label>Assign to (optional):</label>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 4,
                marginBottom: 4,
                maxHeight: 64,
                overflowY: "auto",
                border: "1px inset #aaaaaa",
                padding: 2,
                background: "#fff"
              }}
            >
              {users.map((u) => (
                <label
                  key={u.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 2,
                    fontSize: 11,
                    background: u.badge_color || "#cce0ff",
                    padding: "0 3px",
                    border: "1px solid #999",
                    margin: "1px 0",
                    cursor: "pointer"
                  }}
                >
                  <input
                    type="checkbox"
                    checked={selectedAssignees.includes(u.id)}
                    onChange={() => toggleAssignee(u.id)}
                    style={{ margin: 0 }}
                  />
                  @{u.username}
                </label>
              ))}
            </div>

            <label>Tags:</label>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 4,
                marginBottom: 4,
                maxHeight: 60,
                overflowY: "auto",
                border: "1px inset #aaaaaa",
                padding: 2,
                background: "#fff"
              }}
            >
              {tags.map((t) => (
                <label
                  key={t.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 2,
                    fontSize: 11,
                    background: t.color,
                    padding: "0 2px",
                    border: "1px solid #999",
                    margin: "1px 0",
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

            <div className="form-row">
              <button type="submit" className="btn btn-green">
                Add Task
              </button>
              <button
                type="button"
                className="btn btn-red"
                onClick={() => {
                  setShowAddForm(false);
                  setNewTitle("");
                  setNewPriority("");
                  setSelectedTags([]);
                  setSelectedAssignees([]);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        </div>
      )}
    </div>
  );
}
