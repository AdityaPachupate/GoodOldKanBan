import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import Modal from "./components/Modal";
import LoginScreen from "./components/LoginScreen";
import Column from "./components/Column";
import EditTaskModal from "./components/EditTaskModal";
import TeamAdminView from "./components/TeamAdminView";
import TimelineView from "./components/TimelineView";
import ArchiveView from "./components/ArchiveView";
import SettingsView from "./components/SettingsView";
import VersionView from "./components/VersionView";
import TipsView from "./components/TipsView";
import NoteBoard from "./components/NoteBoard";

function formatNow() {
  const now = new Date();
  return (
    now.toLocaleDateString("en-US", {
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "numeric"
    }) +
    " " +
    now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
  );
}

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState("board");
  const [datetime, setDatetime] = useState(formatNow);
  const [statusMsg, setStatusMsg] = useState("Ready.");
  const [modal, setModal] = useState(null);

  const [board, setBoard] = useState({
    settings: { boardTitle: "GoodOld Kanban", wipLimit: 3 },
    columns: [],
    tasks: [],
    tags: [],
    users: [],
    notes: []
  });

  // Inline UI state
  const [showAddCol, setShowAddCol] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("#ffff99");
  const [dragTaskId, setDragTaskId] = useState(null);
  const dragRef = useRef({ taskId: null, fromColId: null });
  const [editingTask, setEditingTask] = useState(null);

  const showModal = useCallback((title, message, onOk = null, onCancel = null, showCancel = false) => {
    setModal({ title, message, onOk, onCancel, showCancel });
  }, []);

  const loadBoard = useCallback(async (silent = false) => {
    try {
      const data = await api.getBoard();
      setBoard(data);
      if (!silent) {
        setStatusMsg(`Board loaded. ${data.tasks.length} task(s) found.`);
      }
    } catch (err) {
      if (err.status === 401) {
        setUser(null);
      } else if (!silent) {
        setStatusMsg(err.message);
      }
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setDatetime(formatNow()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((data) => {
        setUser(data.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setAuthChecked(true);
      });
  }, []);

  useEffect(() => {
    if (user) {
      loadBoard();
    }
  }, [user, loadBoard]);

  useEffect(() => {
    document.title = `${board.settings?.boardTitle || "GoodOld Kanban"} - GoodOld Kanban`;
  }, [board.settings?.boardTitle]);

  // Background team sync every 15s (pauses if editing or typing)
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      const activeTag = document.activeElement?.tagName;
      if (editingTask || modal || activeTag === "INPUT" || activeTag === "SELECT" || activeTag === "TEXTAREA") {
        return;
      }
      loadBoard(true);
    }, 15000);
    return () => clearInterval(interval);
  }, [user, editingTask, modal, loadBoard]);

  async function handleLogout() {
    await api.logout();
    setUser(null);
    setActiveTab("board");
    setStatusMsg("Signed out.");
  }

  async function handleAddColumn(e) {
    e.preventDefault();
    const trimmed = newColName.trim();
    if (!trimmed) {
      showModal("Validation Error", "Please enter a column name.");
      return;
    }
    try {
      await api.addColumn(trimmed);
      setNewColName("");
      setShowAddCol(false);
      await loadBoard(true);
      setStatusMsg(`Column "${trimmed}" added.`);
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleRenameColumn(colId, name) {
    try {
      await api.renameColumn(colId, name);
      await loadBoard(true);
      setStatusMsg(`Column renamed to "${name}".`);
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  function handleDeleteColumn(col) {
    showModal(
      "Remove Column",
      `Remove column "${col.name}"?`,
      async () => {
        try {
          await api.deleteColumn(col.id);
          await loadBoard(true);
          setStatusMsg(`Column "${col.name}" removed.`);
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  async function handleAddTask(payload) {
    try {
      await api.createTask(payload);
      await loadBoard(true);
      setStatusMsg(`Task "${payload.title}" added.`);
    } catch (err) {
      showModal("Error", err.message);
      throw err;
    }
  }

  async function handleSaveTask(taskId, payload) {
    try {
      await api.updateTask(taskId, payload);
      await loadBoard(true);
      setStatusMsg(
        payload.is_completed ? "Ticket marked as completed and archived." : "Task updated."
      );
    } catch (err) {
      showModal("Error", err.message);
      throw err;
    }
  }

  async function handleTakeTask(task) {
    try {
      await api.takeTask(task.id);
      await loadBoard(true);
      setStatusMsg("Assigned to ticket.");
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleToggleCompleteTask(task) {
    try {
      const nextCompleted = !task.is_completed;
      await api.completeTask(task.id, nextCompleted);
      await loadBoard(true);
      setStatusMsg(
        nextCompleted ? "Ticket marked as completed and archived." : "Ticket reopened."
      );
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleToggleSubtask(_taskId, subtaskId, isDone) {
    try {
      await api.updateSubtask(subtaskId, { is_done: isDone });
      await loadBoard(true);
      setStatusMsg(isDone ? "Subtask completed." : "Subtask reopened.");
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  function handleDeleteTask(task) {
    showModal(
      "Delete Task",
      `Delete "${task.title}"?`,
      async () => {
        try {
          await api.deleteTask(task.id);
          await loadBoard(true);
          setStatusMsg("Task deleted.");
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  function handleClearDone() {
    const doneColIds = new Set(board.columns.filter((c) => c.is_done_col).map((c) => c.id));
    const doneCount = board.tasks.filter((t) => doneColIds.has(t.column_id)).length;
    if (doneCount === 0) {
      setStatusMsg("No tasks in Done to clear.");
      return;
    }
    showModal(
      "Clear Done",
      `Move all ${doneCount} task(s) from Done to Archive?`,
      async () => {
        try {
          await api.clearDone();
          await loadBoard(true);
          setStatusMsg("Tasks moved to archive.");
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  async function handleDropTask(targetColId, droppedTaskId, targetPosition = null) {
    const movingId = droppedTaskId || dragRef.current.taskId;
    const fromColId =
      dragRef.current.fromColId ||
      board.tasks.find((t) => t.id === movingId)?.column_id ||
      null;

    dragRef.current = { taskId: null, fromColId: null };
    setDragTaskId(null);

    if (!movingId) return;
    if (fromColId === targetColId && (targetPosition === null || targetPosition === undefined)) {
      return;
    }

    try {
      await api.moveTask(movingId, targetColId, targetPosition);
      await loadBoard(true);
      if (fromColId === targetColId) {
        setStatusMsg("Task order updated.");
      } else {
        const targetCol = board.columns.find((c) => c.id === targetColId);
        setStatusMsg(`Task moved to "${targetCol ? targetCol.name : "column"}".`);
      }
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handlePinNote({ tag, content }) {
    try {
      await api.createNote({ tag, content });
      await loadBoard(true);
      setStatusMsg(`Pinned ${tag} note for the team.`);
      return true;
    } catch (err) {
      showModal("Error", err.message);
      return false;
    }
  }

  async function handleUnpinNote(noteId) {
    try {
      await api.deleteNote(noteId);
      await loadBoard(true);
      setStatusMsg("Note unpinned.");
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleMarkNoteRead(noteId) {
    try {
      const data = await api.markNoteRead(noteId);
      await loadBoard(true);
      if (data.removed) {
        setStatusMsg("Note read by everyone — automatically removed.");
      } else {
        setStatusMsg("Marked note as read.");
      }
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  async function handleAddTag(e) {
    e.preventDefault();
    const trimmed = newTagName.trim();
    if (!trimmed) return;
    try {
      await api.addTag(trimmed, newTagColor);
      setNewTagName("");
      await loadBoard(true);
      setStatusMsg(`Tag "${trimmed}" added.`);
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  function handleDeleteTag(tag) {
    showModal(
      "Remove Tag",
      `Remove tag "${tag.name}"?`,
      async () => {
        try {
          await api.deleteTag(tag.id);
          await loadBoard(true);
          setStatusMsg(`Tag "${tag.name}" removed.`);
        } catch (err) {
          showModal("Error", err.message);
        }
      },
      null,
      true
    );
  }

  async function handleSaveSettings(boardTitle, wipLimit) {
    try {
      await api.saveSettings(boardTitle, wipLimit);
      await loadBoard(true);
      setStatusMsg("Settings saved successfully.");
    } catch (err) {
      showModal("Error", err.message);
    }
  }

  return (
    <>
      <Modal modal={modal} onClose={() => setModal(null)} />

      {editingTask && (
        <EditTaskModal
          task={editingTask}
          columns={board.columns}
          tags={board.tags}
          users={board.users}
          onSave={handleSaveTask}
          onSubtasksChanged={() => loadBoard(true)}
          onClose={() => setEditingTask(null)}
        />
      )}

      {user && (
        <>
          {/* TOP BANNER */}
          <div id="site-banner">
        <div>
          🖥️ <strong>GoodOld Kanban</strong> &nbsp;|&nbsp;{" "}
          <a
            href="#version"
            onClick={(e) => {
              e.preventDefault();
              if (user) setActiveTab("version");
            }}
            style={{ color: "#aaccff", textDecoration: "underline", fontSize: 12 }}
          >
            v1.2.0
          </a>
        </div>
        <div id="datetime-display">{datetime}</div>
      </div>

      {/* HEADER */}
      <div id="header">
        <div id="header-top">
          <div id="logo">
            GoodOld<span>Kanban</span>
          </div>
          <div>
            <div style={{ fontSize: 15, fontWeight: "bold", color: "#003366" }}>
              Team Task Manager
            </div>
            <div id="tagline">Organize your work. Ship faster. Stay sane.</div>
          </div>
        </div>

        {user && (
          <div id="nav-bar">
            <a
              className={`nav-tab${activeTab === "board" ? " active" : ""}`}
              href="#board"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("board");
                loadBoard(true);
              }}
            >
              Board
            </a>
            <a
              className={`nav-tab${activeTab === "timeline" ? " active" : ""}`}
              href="#timeline"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("timeline");
              }}
            >
              Timeline
            </a>
            <a
              className={`nav-tab${activeTab === "archive" ? " active" : ""}`}
              href="#archive"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("archive");
              }}
            >
              Archive
            </a>
            <a
              className={`nav-tab${activeTab === "settings" ? " active" : ""}`}
              href="#settings"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("settings");
              }}
            >
              Settings
            </a>
            <a
              className={`nav-tab${activeTab === "team" ? " active" : ""}`}
              href="#team"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("team");
              }}
            >
              Team
            </a>
            <a
              className={`nav-tab${activeTab === "version" ? " active" : ""}`}
              href="#version"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("version");
              }}
            >
              Version
            </a>
            <a
              className={`nav-tab${activeTab === "tips" ? " active" : ""}`}
              href="#tips"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("tips");
              }}
            >
              Tips
            </a>
            <a
              className="nav-tab"
              href="#about"
              onClick={(e) => {
                e.preventDefault();
                showModal(
                  "About Developer",
                  <div>
                    <p>
                      i love the way internet was before attention focused algorithms hence designed
                      this website to take me back in time.
                    </p>
                    <br />
                    <a href="https://x.com/Adityatwtss" target="_blank" rel="noreferrer">
                      𝕏 (@Adityatwtss)
                    </a>
                    <br />
                    <a href="https://adityapachupate.vercel.app/" target="_blank" rel="noreferrer">
                      📁 Portfolio
                    </a>
                  </div>
                );
              }}
            >
              About Dev
            </a>
            <a className="nav-tab" href="https://www.buymeacoffee.com/" target="_blank" rel="noreferrer">
              ☕ Buy Coffee
            </a>
            <div id="nav-right">
              Logged in as:{" "}
              <a
                href="#settings"
                onClick={(e) => {
                  e.preventDefault();
                  setActiveTab("settings");
                }}
                title="Edit your display name & badge color"
              >
                <strong>{user.display_name}</strong> (@{user.username})
              </a>{" "}
              &nbsp;|&nbsp;{" "}
              <a
                href="#logout"
                onClick={(e) => {
                  e.preventDefault();
                  handleLogout();
                }}
              >
                Logout
              </a>
              </div>
            </div>
          )}
        </div>
        </>
      )}

      {/* BODY */}
      {!authChecked ? (
        <div className="login-wrap">
          <div className="modal-box" style={{ padding: 20, textAlign: "center" }}>
            Loading session...
          </div>
        </div>
      ) : !user ? (
        <LoginScreen onLoginSuccess={(u) => setUser(u)} />
      ) : (
        <div id="main-wrap">
          {/* SIDEBAR */}
          <div id="sidebar">
            <div className="sidebar-section">
              <div className="sidebar-title">📋 Board Stats</div>
              <div className="sidebar-body">
                <table id="stats-table">
                  <tbody>
                    <tr>
                      <td>Total Tasks</td>
                      <td>{board.tasks.length}</td>
                    </tr>
                    {board.columns.map((col) => (
                      <tr key={col.id}>
                        <td>{col.name}</td>
                        <td>{board.tasks.filter((t) => t.column_id === col.id).length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="sidebar-section">
              <div className="sidebar-title">🏷️ Tags</div>
              <div className="sidebar-body">
                {board.tags.map((tag) => (
                  <div
                    key={tag.id}
                    style={{
                      marginBottom: 4,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center"
                    }}
                  >
                    <span
                      className="task-tag"
                      style={{
                        backgroundColor: tag.color,
                        borderColor: tag.color,
                        color: "#333"
                      }}
                    >
                      {tag.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDeleteTag(tag)}
                      style={{
                        color: "#cc0000",
                        fontSize: 11,
                        background: "none",
                        border: "none",
                        cursor: "pointer"
                      }}
                    >
                      [x]
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="sidebar-section">
              <div className="sidebar-title">⚙️ Manage Tags</div>
              <div className="sidebar-body">
                <form onSubmit={handleAddTag}>
                  <input
                    type="text"
                    value={newTagName}
                    onChange={(e) => setNewTagName(e.target.value)}
                    placeholder="New tag name..."
                    maxLength={20}
                    style={{ width: "100%", fontSize: 12, marginBottom: 4 }}
                  />
                  <div style={{ display: "flex", gap: 4, alignItems: "center", marginBottom: 4 }}>
                    <label style={{ fontSize: 12, color: "#666" }}>Color:</label>
                    <input
                      type="color"
                      value={newTagColor}
                      onChange={(e) => setNewTagColor(e.target.value)}
                      style={{
                        flex: 1,
                        height: 20,
                        border: "1px solid #ccc",
                        background: "none",
                        padding: 0,
                        cursor: "pointer"
                      }}
                    />
                  </div>
                  <button type="submit" className="btn btn-blue" style={{ width: "100%", fontSize: 12 }}>
                    + Add Tag
                  </button>
                </form>
                <div style={{ fontSize: 11, color: "#666", marginTop: 4 }}>
                  Click [x] above to remove.
                </div>
              </div>
            </div>
          </div>

          {/* MAIN VIEW */}
          <div id="board-area-wrap">
            {activeTab === "board" && (
              <div id="board-area">
                <div id="board-header">
                  <div>
                    <div id="board-title">📌 {board.settings?.boardTitle || "GoodOld Kanban"}</div>
                  </div>
                  <div id="board-actions">
                    <a
                      href="#version"
                      onClick={(e) => {
                        e.preventDefault();
                        setActiveTab("version");
                      }}
                      style={{
                        fontSize: 12,
                        color: "#003366",
                        marginRight: 8,
                        textDecoration: "underline"
                      }}
                    >
                      [version details]
                    </a>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setActiveTab("timeline")}
                      title="View ticket movement & activity timeline"
                    >
                      🕒 Timeline
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => loadBoard()}
                      title="Sync latest changes from team"
                    >
                      ↻ Refresh
                    </button>
                    <button
                      type="button"
                      className="btn btn-blue"
                      onClick={() => setShowAddCol(true)}
                    >
                      + Add Column
                    </button>
                    <button type="button" className="btn" onClick={handleClearDone}>
                      Clear Done
                    </button>
                  </div>
                </div>

                <NoteBoard
                  notes={board.notes || []}
                  users={board.users || []}
                  currentUser={user}
                  onPinNote={handlePinNote}
                  onUnpinNote={handleUnpinNote}
                  onMarkNoteRead={handleMarkNoteRead}
                />

                <div id="board-table-wrap">
                  <table id="board-table">
                    <tbody>
                      <tr>
                        {board.columns.map((col) => (
                          <td key={col.id}>
                            <Column
                              col={col}
                              tasks={board.tasks.filter((t) => t.column_id === col.id)}
                              tags={board.tags}
                              users={board.users}
                              wipLimit={board.settings?.wipLimit || 3}
                              currentUser={user}
                              dragTaskId={dragTaskId}
                              onDragStart={(_e, taskId, colId) => {
                                dragRef.current = { taskId, fromColId: colId };
                                setTimeout(() => setDragTaskId(taskId), 0);
                              }}
                              onDragEnd={() => {
                                dragRef.current = { taskId: null, fromColId: null };
                                setDragTaskId(null);
                              }}
                              onDropTask={handleDropTask}
                              onRenameColumn={handleRenameColumn}
                              onDeleteColumn={handleDeleteColumn}
                              onAddTask={handleAddTask}
                              onTakeTask={handleTakeTask}
                              onToggleCompleteTask={handleToggleCompleteTask}
                              onEditTask={(t) => setEditingTask(t)}
                              onDeleteTask={handleDeleteTask}
                              onToggleSubtask={handleToggleSubtask}
                            />
                          </td>
                        ))}

                        <td id="add-col-cell">
                          <div id="add-col-box">
                            <p>
                              Add a new column
                              <br />
                              to your board
                            </p>
                            {showAddCol ? (
                              <form onSubmit={handleAddColumn}>
                                <input
                                  type="text"
                                  id="new-col-input"
                                  value={newColName}
                                  onChange={(e) => setNewColName(e.target.value)}
                                  placeholder="Column name..."
                                  maxLength={30}
                                  autoFocus
                                />
                                <div id="add-col-btns">
                                  <button type="submit" className="btn btn-green">
                                    Add
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-red"
                                    onClick={() => {
                                      setShowAddCol(false);
                                      setNewColName("");
                                    }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </form>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-blue"
                                onClick={() => setShowAddCol(true)}
                              >
                                + Column
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === "timeline" && (
              <TimelineView users={board.users} onBack={() => setActiveTab("board")} />
            )}

            {activeTab === "archive" && (
              <ArchiveView
                currentUser={user}
                tags={board.tags}
                onRestored={() => loadBoard(true)}
                showModal={showModal}
                setStatus={setStatusMsg}
              />
            )}

            {activeTab === "settings" && (
              <SettingsView
                currentUser={user}
                settings={board.settings}
                boardSnapshot={board}
                onProfileUpdated={(updatedUser) => {
                  setUser(updatedUser);
                  loadBoard(true);
                }}
                onSaveSettings={handleSaveSettings}
                showModal={showModal}
                setStatus={setStatusMsg}
              />
            )}

            {activeTab === "team" && (
              <TeamAdminView
                currentUser={user}
                onUsersChanged={() => loadBoard(true)}
                setStatus={setStatusMsg}
                showModal={showModal}
              />
            )}

            {activeTab === "version" && <VersionView onBack={() => setActiveTab("board")} />}

            {activeTab === "tips" && (
              <TipsView
                wipLimit={board.settings?.wipLimit || 3}
                onBack={() => setActiveTab("board")}
              />
            )}
          </div>
        </div>
      )}

      {/* STATUS BAR */}
      <div id="status-bar">
        <div>
          Ready &bull; <span id="status-msg">{statusMsg}</span>
        </div>
        <div>KanbanPro™ &copy; 2004 &bull; All rights reserved</div>
      </div>

      {/* FOOTER */}
      {user && (
        <div id="footer">
          <hr />
          KanbanPro™ Team Edition &bull;{" "}
          <a href="#home" onClick={(e) => e.preventDefault()}>
            Home
          </a>{" "}
          |{" "}
          <a href="#help" onClick={(e) => e.preventDefault()}>
            Help
          </a>{" "}
          |{" "}
          <a href="#contact" onClick={(e) => e.preventDefault()}>
            Contact
          </a>{" "}
          |{" "}
          <a href="#privacy" onClick={(e) => e.preventDefault()}>
            Privacy Policy
          </a>
          <br />
          Best viewed in Internet Explorer 6.0 at 1024x768 resolution
        </div>
      )}
    </>
  );
}
