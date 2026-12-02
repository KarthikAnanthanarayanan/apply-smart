import { useCallback, useRef, useState } from "react";

const SHOWN_MS = 4500;

export function useToast() {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showToast = useCallback((text: string) => {
    clearTimeout(timer.current);
    setToast(text);
    timer.current = setTimeout(() => setToast(null), SHOWN_MS);
  }, []);
  return { toast, showToast };
}
