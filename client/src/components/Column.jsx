import React, { useState } from "react";
import TaskCard from "./TaskCard";

export default function Column({
  col,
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
  onEditTask,
  onDeleteTask,
  onToggleSubtask
}) {
  const [isEditingName, setIsEditingName] = useState(false);
  const [colNameInput, setColNameInput] = useState(col.name);
  const [isDragOver, setIsDragOver] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [selectedTags, setSelectedTags] = useState([]);
  const [assignedTo, setAssignedTo] = useState("");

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

  async function submitNewTask(e) {
    if (e) e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    await onAddTask({
      column_id: col.id,
      title: trimmed,
      tags: selectedTags,
      assigned_to: assignedTo ? Number(assignedTo) : null
    });
    setNewTitle("");
    setSelectedTags([]);
    setAssignedTo("");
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
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            setIsDragOver(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          const droppedTaskId = e.dataTransfer.getData("text/plain");
          onDropTask(col.id, droppedTaskId);
        }}
      >
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            tags={tags}
            currentUser={currentUser}
            isDragging={dragTaskId === task.id}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onTake={onTakeTask}
            onEdit={onEditTask}
            onDelete={onDeleteTask}
            onToggleSubtask={onToggleSubtask}
          />
        ))}
      </div>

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

            <label>Assign to (optional):</label>
            <select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}>
              <option value="">-- Unassigned --</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  @{u.username} ({u.display_name})
                </option>
              ))}
            </select>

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
                  setSelectedTags([]);
                  setAssignedTo("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
