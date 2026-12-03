import { useCallback, useRef, useState } from "react";
import { stillMotion } from "./motion";

const SHOWN_MS = 4200;
const SHOWN_WITH_ACTION_MS = 6000; // long enough to read it and reach Undo
const FADE_MS = 160;

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastState {
  text: string;
  action: ToastAction | null;
  leaving: boolean; // fading out
}

// One toast at a time: it rises in, and fades out before it goes.
export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const hideToast = useCallback(() => {
    clearTimeout(timer.current);
    if (stillMotion()) {
      setToast(null);
      return;
    }
    setToast((t) => (t ? { ...t, leaving: true } : t));
    timer.current = setTimeout(() => setToast(null), FADE_MS);
  }, []);

  const showToast = useCallback(
    (text: string, action: ToastAction | null = null) => {
      clearTimeout(timer.current);
      setToast({ text, action, leaving: false });
      timer.current = setTimeout(hideToast, action ? SHOWN_WITH_ACTION_MS : SHOWN_MS);
    },
    [hideToast],
  );

  return { toast, showToast, hideToast };
}
