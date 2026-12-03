import type { ToastState } from "../lib/useToast";

export function Toast({ toast, onAction }: { toast: ToastState; onAction: () => void }) {
  return (
    <div className={`toast${toast.leaving ? " out" : ""}`} role="status" aria-live="polite">
      <span>{toast.text}</span>
      {toast.action && (
        <button type="button" className="toast-btn" onClick={onAction}>
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
