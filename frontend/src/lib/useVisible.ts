import { useCallback, useRef, useState } from "react";

export function useVisible<T extends Element>(initial: boolean) {
  const [visible, setVisible] = useState(initial);
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) {
      setVisible(false);
      return;
    }
    if (typeof IntersectionObserver === "undefined") return;
    observer.current = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)), { threshold: 0 });
    observer.current.observe(el);
  }, []);
  return { ref, visible };
}
