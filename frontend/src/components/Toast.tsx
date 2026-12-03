import type { ToastState } from "../lib/useToast";

export function Toast({ toast, onAction }: { toast: ToastState; onAction: () => void }) {
  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: "calc(84px + env(safe-area-inset-bottom, 0px))",
        zIndex: 55,
        display: "flex",
        justifyContent: "center",
        padding: "0 16px",
        pointerEvents: "none",
      }}
    >
      <div className="lp-toast" role="status" style={{ pointerEvents: "auto" }}>
        {toast.text}
        {toast.action && (
          <>
            <span aria-hidden="true"> · </span>
            <button type="button" className="lp-toast-action" onClick={onAction}>
              {toast.action.label}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
