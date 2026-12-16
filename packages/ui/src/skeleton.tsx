import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type ForwardedRef,
} from "react";

import { cn } from "./cn.js";
import { registerSkeletonSweepTarget } from "./skeleton-sweep.js";

function assignRef<T>(ref: ForwardedRef<T>, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    (ref as { current: T | null }).current = value;
  }
}

export const Skeleton = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<"div">>(
  function Skeleton({ className, ...props }, ref) {
    const localRef = useRef<HTMLDivElement>(null);

    const mergedRef = useCallback(
      (node: HTMLDivElement | null) => {
        localRef.current = node;
        assignRef(ref, node);
      },
      [ref],
    );

    useEffect(() => {
      const el = localRef.current;
      if (!el) {
        return;
      }
      return registerSkeletonSweepTarget(el);
    }, []);

    return (
      <div
        data-slot="skeleton"
        className={cn("rounded-md bg-muted", className)}
        {...props}
        ref={mergedRef}
      />
    );
  },
);
Skeleton.displayName = "Skeleton";
