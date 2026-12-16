import { useCallback, useState } from "react";

const DEFAULT_THRESHOLD = 0.2;

export function useLandingSectionInView(threshold = DEFAULT_THRESHOLD) {
  const [inView, setInView] = useState(false);

  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            setInView(entry.isIntersecting);
          }
        },
        { threshold },
      );

      observer.observe(node);
      return () => observer.disconnect();
    },
    [threshold],
  );

  return { ref, inView };
}
