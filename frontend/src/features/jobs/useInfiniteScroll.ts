import { useEffect, useRef } from "react";

const LOOK_AHEAD = "600px 0px";

export function useInfiniteScroll(canLoadMore: boolean, loadMore: () => void, resetKey: unknown) {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (canLoadMore && entries.some((e) => e.isIntersecting)) loadMore();
      },
      { rootMargin: LOOK_AHEAD },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [canLoadMore, loadMore, resetKey]);
  return sentinel;
}
