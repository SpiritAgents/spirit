import { useEffect, useEffectEvent, type RefObject } from "react";

export type UseInfiniteScrollSentinelOptions = {
  enabled: boolean;
  itemCount: number;
  scrollAreaRef: RefObject<HTMLElement | null>;
  sentinelRef: RefObject<HTMLElement | null>;
  onLoadMore?: () => void;
  rootMargin?: string;
};

export function useInfiniteScrollSentinel({
  enabled,
  itemCount,
  scrollAreaRef,
  sentinelRef,
  onLoadMore,
  rootMargin = "160px 0px",
}: UseInfiniteScrollSentinelOptions) {
  const triggerLoadMore = useEffectEvent(() => {
    onLoadMore?.();
  });

  useEffect(() => {
    if (!enabled || itemCount === 0) {
      return;
    }
    const root = scrollAreaRef.current?.querySelector("[data-radix-scroll-area-viewport]");
    const sentinel = sentinelRef.current;
    if (!root || !sentinel) {
      return;
    }

    let triggered = false;
    const observer = new IntersectionObserver(
      (entries) => {
        const isIntersecting = entries.some((entry) => entry.isIntersecting);
        if (!isIntersecting) {
          triggered = false;
          return;
        }
        if (triggered) {
          return;
        }
        triggered = true;
        triggerLoadMore();
      },
      { root, rootMargin },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, itemCount, rootMargin, scrollAreaRef, sentinelRef]);
}
