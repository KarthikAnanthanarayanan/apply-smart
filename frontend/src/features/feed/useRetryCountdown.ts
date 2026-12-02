import { useEffect, useRef, useState } from "react";

// Seconds left until retryAt, ticking down once a second; calls retry when it reaches zero.
export function useRetryCountdown(retryAt: number | null, retry: () => void): number | null {
  const [now, setNow] = useState(() => Date.now());
  const retryRef = useRef(retry);
  useEffect(() => {
    retryRef.current = retry;
  }, [retry]);

  useEffect(() => {
    if (retryAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time < retryAt) return;
      clearInterval(timer);
      retryRef.current();
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  if (retryAt === null) return null;
  return Math.max(0, Math.ceil((retryAt - now) / 1000));
}
