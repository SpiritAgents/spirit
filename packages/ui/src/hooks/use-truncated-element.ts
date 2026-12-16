import { useCallback, useLayoutEffect, useRef, useState } from "react";

export function useTruncatedElement<T extends HTMLElement>(dependency: unknown) {
  const nodeRef = useRef<T | null>(null);
  const [isTruncated, setIsTruncated] = useState(false);
  const previousDependencyRef = useRef<{ value: unknown } | null>(null);
  const updateTruncation = useCallback(() => {
    const element = nodeRef.current;
    if (!element) {
      return;
    }
    setIsTruncated(element.scrollWidth > element.clientWidth);
  }, []);

  useLayoutEffect(() => {
    const changed = previousDependencyRef.current?.value !== dependency;
    previousDependencyRef.current = { value: dependency };
    if (changed) {
      updateTruncation();
    }
  }, [dependency, updateTruncation]);

  const ref = useCallback(
    (element: T | null) => {
      nodeRef.current = element;
      if (!element) {
        return;
      }
      updateTruncation();
      const observer = new ResizeObserver(() => {
        updateTruncation();
      });
      observer.observe(element);
      return () => {
        observer.disconnect();
        if (nodeRef.current === element) {
          nodeRef.current = null;
        }
      };
    },
    [updateTruncation],
  );

  return { ref, isTruncated };
}
