import { useCallback, useRef, useState } from "react";

const SHOWN_MS = 4500;
const SHOWN_WITH_ACTION_MS = 7000; // long enough to read it and reach its button

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastState {
  text: string;
  action: ToastAction | null;
}

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideToast = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);
  const showToast = useCallback((text: string, action: ToastAction | null = null) => {
    clearTimeout(timer.current);
    setToast({ text, action });
    timer.current = setTimeout(() => setToast(null), action ? SHOWN_WITH_ACTION_MS : SHOWN_MS);
  }, []);
  return { toast, showToast, hideToast };
}
