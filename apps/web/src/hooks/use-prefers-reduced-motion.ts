import { useSyncExternalStore } from "react";

import {
  prefersReducedMotion as readPrefersReducedMotion,
  subscribePrefersReducedMotion,
} from "@/lib/reduce-motion";

const getServerSnapshot = (): boolean => false;

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribePrefersReducedMotion,
    readPrefersReducedMotion,
    getServerSnapshot,
  );
}
