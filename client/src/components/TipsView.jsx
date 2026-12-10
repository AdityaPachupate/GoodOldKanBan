import React from "react";

export default function TipsView({ wipLimit, onBack }) {
  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 600 }}>
        <h2>💡 System Tips &amp; Team Guide</h2>

        <div className="sidebar-section" style={{ marginBottom: 20 }}>
          <div className="sidebar-title">🚀 Short Tutorial</div>
          <div className="sidebar-body" style={{ fontSize: 14, color: "#333333", lineHeight: 1.6 }}>
            <ol style={{ paddingLeft: 20 }}>
              <li>
                <strong>Create Columns</strong>: Click <code>+ Add Column</code> to organize your
                workflow.
              </li>
              <li>
                <strong>Add &amp; Assign Tasks</strong>: Click <code>+ Add Task</code> in any column,
                optionally assign a teammate, and select tags.
              </li>
              <li>
                <strong>Take &amp; Edit</strong>: Click <code>Take</code> on any card to claim it, or{" "}
                <code>[edit]</code> to update its title, tags, assignee, or column (great on mobile!).
              </li>
              <li>
                <strong>User Attribution</strong>: Every card tracks who created it, who took it, and
                who last edited or moved it.
              </li>
              <li>
                <strong>Archive</strong>: Use <code>Clear Done</code> to move finished tasks into
                the <strong>Archive</strong>.
              </li>
            </ol>
          </div>
        </div>

        <div className="sidebar-section" style={{ marginBottom: 20 }}>
          <div className="sidebar-title">💡 WIP Limit</div>
          <div className="sidebar-body" style={{ fontSize: 14, color: "#333333", lineHeight: 1.6 }}>
            The <strong>Working On</strong> column has a Work In Progress (WIP) limit.
            <br />
            Current limit: <strong>{wipLimit} tasks</strong>.
            <br />
            If exceeded, the column header turns{" "}
            <span style={{ color: "#cc3300", fontWeight: "bold" }}>red</span> to alert the team of
            bottlenecks.
          </div>
        </div>

        <div style={{ marginTop: 20, textAlign: "center" }}>
          <button className="btn btn-blue" onClick={onBack}>
            Back to Board
          </button>
        </div>
      </div>
    </div>
  );
}
