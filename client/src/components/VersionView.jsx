import React from "react";

const CHANGELOG = [
  {
    version: "v1.2.0",
    date: "Dec 10, 2026",
    changes: [
      "Added private team authentication with Admin-provisioned User IDs & passwords.",
      "Migrated persistence from localStorage to PostgreSQL.",
      "Added task user attribution (Created by, Taken by, Last edited by) + [Take] & [Edit] actions.",
      "Added Admin Team tab to create, disable, or reset teammate passwords."
    ]
  },
  {
    version: "v1.1.0",
    date: "Apr 3, 2026",
    changes: [
      "Added Multiple Tags support for tasks.",
      "Implemented centralized versioning and changelog system.",
      "Added '[version details]' quick link to board actions.",
      "Improved task creation UI with checkbox-based tag selection."
    ]
  },
  {
    version: "v1.0.2 BETA",
    date: "Apr 1, 2026",
    changes: [
      "Added Data Export/Import (JSON) for board portability.",
      "Implemented WIP (Work In Progress) limits for columns.",
      "Improved 3D UI aesthetics and Windows 98-style borders."
    ]
  }
];

export default function VersionView({ onBack }) {
  const platform = navigator.userAgent.includes("Windows")
    ? "Windows NT 5.1 / IE 6.0 Engine"
    : "Retro-Compatible Browser Engine";

  return (
    <div className="retro-panel-wrap">
      <div className="retro-panel" style={{ maxWidth: 600 }}>
        <h2>ℹ️ Version Details</h2>

        <div style={{ background: "#fdfdfd", border: "1px solid #ccc", padding: 15, marginBottom: 20 }}>
          <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
            <tbody>
              <tr>
                <td style={{ padding: "4px 0", color: "#666", width: 110 }}>Current Version:</td>
                <td style={{ padding: "4px 0", fontWeight: "bold", color: "#cc0000" }}>v1.2.0</td>
              </tr>
              <tr>
                <td style={{ padding: "4px 0", color: "#666" }}>Build Date:</td>
                <td style={{ padding: "4px 0" }}>Dec 10, 2026</td>
              </tr>
              <tr>
                <td style={{ padding: "4px 0", color: "#666" }}>Platform:</td>
                <td style={{ padding: "4px 0", fontStyle: "italic" }}>{platform}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3
          style={{
            fontFamily: "Georgia, serif",
            color: "#336699",
            fontSize: 16,
            marginBottom: 10,
            borderBottom: "1px solid #eee",
            paddingBottom: 3
          }}
        >
          📜 Release Notes &amp; Changelog
        </h3>

        <div>
          {CHANGELOG.map((entry) => (
            <div
              key={entry.version}
              style={{ marginBottom: 15, borderBottom: "1px dashed #ccc", paddingBottom: 8 }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "baseline",
                  marginBottom: 4
                }}
              >
                <span style={{ fontWeight: "bold", color: "#cc0000", fontSize: 14 }}>
                  {entry.version}
                </span>
                <span style={{ color: "#666", fontSize: 12 }}>{entry.date}</span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>
                {entry.changes.map((c, idx) => (
                  <li key={idx}>{c}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 20, textAlign: "center", borderTop: "2px solid #336699", paddingTop: 10 }}>
          <button className="btn btn-blue" onClick={onBack}>
            Close Details
          </button>
        </div>
      </div>
    </div>
  );
}
