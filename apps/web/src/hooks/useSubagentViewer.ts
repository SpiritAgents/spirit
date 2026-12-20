import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";

const EMPTY_PATH: string[] = [];

export function useSubagentViewer(
  rootSessionId: string | null,
  setSubagentViewerTarget: DesktopRuntime["setSubagentViewerTarget"],
) {
  // A return to the same session starts fresh, even if no viewer opened in between.
  const root = useMemo(() => ({ sessionId: rootSessionId }), [rootSessionId]);
  const [navigation, setNavigation] = useState<{ root: typeof root; path: string[] } | null>(null);
  const path = navigation?.root === root ? navigation.path : EMPTY_PATH;
  const request = useRef<{ root: typeof root; controller: AbortController } | null>(null);

  useLayoutEffect(() => {
    return () => {
      if (request.current?.root === root) request.current.controller.abort();
    };
  }, [root]);

  const navigate = useCallback(
    async (next: string[], closeOnMiss: boolean) => {
      request.current?.controller.abort();
      const controller = new AbortController();
      request.current = { root, controller };
      const target = next.at(-1) ?? null;
      if (!target) setNavigation(null);
      const ok = await setSubagentViewerTarget(target, controller.signal);
      if (controller.signal.aborted) return;
      if (ok) {
        setNavigation({ root, path: next });
      } else if (closeOnMiss && target) {
        setNavigation(null);
        await setSubagentViewerTarget(null, controller.signal);
      }
    },
    [root, setSubagentViewerTarget],
  );

  const open = useCallback(
    async (toolCallId: string) => {
      const trimmed = toolCallId.trim();
      if (!trimmed) return;
      await navigate(path.at(-1) === trimmed ? path : [...path, trimmed], false);
    },
    [navigate, path],
  );

  const close = useCallback(() => navigate([], false), [navigate]);
  const back = useCallback(() => navigate(path.slice(0, -1), true), [navigate, path]);

  return {
    back,
    active: path.length > 0,
    toolCallId: path.at(-1) ?? null,
    open,
    close,
  };
}
