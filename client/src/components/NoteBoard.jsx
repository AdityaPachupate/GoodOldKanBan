import React, { useState } from "react";

const NOTE_TAGS = {
  warning: {
    key: "warning",
    label: "Warning",
    badge: "⚠️ WARNING",
    cardBg: "#fff6d6",
    borderColor: "#cc8800",
    badgeBg: "#ffdd99",
    badgeColor: "#663300"
  },
  alert: {
    key: "alert",
    label: "Alert",
    badge: "🚨 ALERT",
    cardBg: "#ffe4e4",
    borderColor: "#cc0000",
    badgeBg: "#ffbbbb",
    badgeColor: "#880000"
  },
  information: {
    key: "information",
    label: "Information",
    badge: "ℹ️ INFO",
    cardBg: "#e6f2ff",
    borderColor: "#336699",
    badgeBg: "#cce0ff",
    badgeColor: "#003366"
  }
};

function formatNoteTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
}

export default function NoteBoard({
  notes = [],
  users = [],
  currentUser,
  onPinNote,
  onUnpinNote,
  onMarkNoteRead
}) {
  const [showForm, setShowForm] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [tag, setTag] = useState("information");
  const [content, setContent] = useState("");
  const [filterTag, setFilterTag] = useState("all");
  const [submitting, setSubmitting] = useState(false);
  const [readingNoteId, setReadingNoteId] = useState("");

  const counts = {
    all: notes.length,
    warning: notes.filter((n) => n.tag === "warning").length,
    alert: notes.filter((n) => n.tag === "alert").length,
    information: notes.filter((n) => n.tag === "information").length
  };

  const visibleNotes =
    filterTag === "all" ? notes : notes.filter((n) => n.tag === filterTag);

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onPinNote({ tag, content: trimmed });
      if (ok) {
        setContent("");
        setTag("information");
        setShowForm(false);
        setCollapsed(false);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div id="note-board">
      <div id="note-board-header">
        <div id="note-board-title-group">
          <span id="note-board-title">📌 Team Note Board ({notes.length})</span>
          {notes.length > 0 && (
            <div id="note-summary-dots" title="Pinned notes by type">
              {Object.values(NOTE_TAGS).map((meta) => {
                const count = counts[meta.key];
                if (count === 0) return null;
                return (
                  <span
                    key={meta.key}
                    className="note-summary-item"
                    title={`${count} ${meta.label} note${count > 1 ? "s" : ""}`}
                  >
                    <span
                      className="note-color-dot"
                      style={{ backgroundColor: meta.borderColor }}
                    />
                    <span>{count}</span>
                  </span>
                );
              })}
            </div>
          )}
          <div id="note-filter-pills">
            {["all", "warning", "alert", "information"].map((key) => {
              const meta = NOTE_TAGS[key];
              const count = counts[key];
              return (
                <button
                  key={key}
                  type="button"
                  className={`note-filter-btn${filterTag === key ? " active" : ""}`}
                  onClick={() => setFilterTag(key)}
                >
                  {meta && count > 0 && (
                    <span
                      className="note-color-dot"
                      style={{ backgroundColor: meta.borderColor }}
                    />
                  )}
                  <span>{key === "all" ? `All (${count})` : `${meta.label} (${count})`}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div id="note-board-actions">
          <button
            type="button"
            className="btn btn-blue"
            style={{ fontSize: 12 }}
            onClick={() => {
              setShowForm((v) => !v);
              if (collapsed) setCollapsed(false);
            }}
          >
            {showForm ? "Close" : "+ Pin Note"}
          </button>
          <button
            type="button"
            className="btn"
            style={{ fontSize: 12 }}
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? "Show" : "Hide"}
          </button>
        </div>
      </div>

      {showForm && (
        <form id="note-compose-form" onSubmit={handleSubmit}>
          <div id="note-tag-selector">
            <span style={{ fontSize: 12, fontWeight: "bold", color: "#003366" }}>Tag:</span>
            {Object.values(NOTE_TAGS).map((meta) => (
              <label
                key={meta.key}
                className={`note-tag-option${tag === meta.key ? " selected" : ""}`}
                style={{
                  backgroundColor: tag === meta.key ? meta.badgeBg : "#ffffff",
                  borderColor: meta.borderColor,
                  color: meta.badgeColor
                }}
              >
                <input
                  type="radio"
                  name="note-tag"
                  value={meta.key}
                  checked={tag === meta.key}
                  onChange={() => setTag(meta.key)}
                  style={{ marginRight: 4 }}
                />
                {meta.badge}
              </label>
            ))}
          </div>
          <div id="note-compose-row">
            <input
              type="text"
              className="retro-input"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Write a warning, alert, or info note for the whole team..."
              maxLength={280}
              autoFocus
              required
            />
            <button type="submit" className="btn btn-green" disabled={submitting}>
              {submitting ? "Pinning..." : "Pin Note"}
            </button>
            <button
              type="button"
              className="btn btn-red"
              onClick={() => {
                setShowForm(false);
                setContent("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {!collapsed && (
        <div id="note-board-list">
          {visibleNotes.length === 0 ? (
            <div id="note-board-empty">
              {notes.length === 0
                ? "No pinned notes yet. Click '+ Pin Note' to share a warning, alert, or info with everyone."
                : "No notes match the selected tag filter."}
            </div>
          ) : (
            visibleNotes.map((note) => {
              const meta = NOTE_TAGS[note.tag] || NOTE_TAGS.information;
              const canDelete =
                currentUser?.role === "admin" ||
                (note.created_by && note.created_by.id === currentUser?.id);
              const readBy = Array.isArray(note.read_by) ? note.read_by : [];
              const hasRead = readBy.some((u) => u.id === currentUser?.id);
              const totalUsers = users.length;
              const readNames = readBy.map((u) => `@${u.username}`).join(", ");
              const readTooltip =
                readBy.length > 0
                  ? `Read by: ${readNames}. Automatically removed when everyone marks it as read.`
                  : "Automatically removed when everyone marks it as read.";

              return (
                <div
                  key={note.id}
                  className="note-card"
                  style={{
                    backgroundColor: meta.cardBg,
                    borderColor: meta.borderColor
                  }}
                >
                  <div className="note-card-top">
                    <span
                      className="note-tag-pill"
                      style={{
                        backgroundColor: meta.badgeBg,
                        color: meta.badgeColor,
                        borderColor: meta.borderColor
                      }}
                    >
                      {meta.badge}
                    </span>
                    {canDelete && (
                      <button
                        type="button"
                        className="note-unpin-btn"
                        title="Unpin note"
                        onClick={() => onUnpinNote(note.id)}
                      >
                        [x]
                      </button>
                    )}
                  </div>
                  <div className="note-card-body">{note.content}</div>
                  <div className="note-card-read-row" title={readTooltip}>
                    {hasRead ? (
                      <span className="note-read-done">✓ Read</span>
                    ) : (
                      <button
                        type="button"
                        className="note-read-btn"
                        disabled={readingNoteId === note.id}
                        onClick={async () => {
                          if (!onMarkNoteRead || readingNoteId === note.id) return;
                          setReadingNoteId(note.id);
                          try {
                            await onMarkNoteRead(note.id);
                          } finally {
                            setReadingNoteId("");
                          }
                        }}
                      >
                        {readingNoteId === note.id ? "Marking..." : "✓ Mark as Read"}
                      </button>
                    )}
                    <span className="note-read-count">
                      {readBy.length}
                      {totalUsers > 0 ? `/${totalUsers}` : ""} read
                    </span>
                  </div>
                  <div className="note-card-footer">
                    {note.created_by ? (
                      <span
                        className="user-badge"
                        style={{
                          backgroundColor: note.created_by.badge_color || "#cce0ff"
                        }}
                      >
                        @{note.created_by.username}
                      </span>
                    ) : (
                      <span className="note-author-fallback">@team</span>
                    )}
                    <span className="note-time">{formatNoteTime(note.created_at)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
