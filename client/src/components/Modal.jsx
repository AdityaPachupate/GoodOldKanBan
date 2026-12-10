import React from "react";

export default function Modal({ modal, onClose }) {
  if (!modal) return null;

  return (
    <div className="modal-overlay">
      <div className="modal-box">
        <div className="modal-title-bar">
          <span>{modal.title}</span>
          <div
            className="close-x"
            onClick={() => {
              if (modal.onCancel) modal.onCancel();
              onClose();
            }}
          >
            &#215;
          </div>
        </div>
        <div className="modal-content" style={{ textAlign: "center" }}>
          {typeof modal.message === "string" ? <p>{modal.message}</p> : modal.message}
        </div>
        <div className="modal-footer">
          <button
            className="btn"
            onClick={() => {
              onClose();
              if (modal.onOk) modal.onOk();
            }}
          >
            OK
          </button>
          {modal.showCancel && (
            <button
              className="btn"
              onClick={() => {
                onClose();
                if (modal.onCancel) modal.onCancel();
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
