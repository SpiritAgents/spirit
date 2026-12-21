import { useCallback, useEffect, useRef, useState } from "react";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";

type ToolCardPreviewDemoModule = typeof import("@/lib/tool-card-preview-demo");

let demoModulePromise: Promise<ToolCardPreviewDemoModule> | null = null;
function loadToolCardPreviewDemoModule(): Promise<ToolCardPreviewDemoModule> {
  demoModulePromise ??= import("@/lib/tool-card-preview-demo").catch((error: unknown) => {
    demoModulePromise = null;
    throw error;
  });
  return demoModulePromise;
}

export function useToolCardPreviewDemo() {
  const [active, setActive] = useState(false);
  const [tools, setTools] = useState<ToolBlockSnapshot[]>([]);
  const runIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
    };
  }, []);

  const start = useCallback(() => {
    const runId = ++runIdRef.current;
    void loadToolCardPreviewDemoModule()
      .then((mod) => {
        if (!mountedRef.current || runIdRef.current !== runId) {
          return;
        }
        setTools(mod.buildToolCardPreviewDemoTools());
        setActive(true);
      })
      .catch((error: unknown) => {
        console.error("[ToolCardPreviewDemo] Failed to load demo fixture:", error);
      });
  }, []);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    setActive(false);
    setTools([]);
  }, []);

  return {
    active,
    tools,
    start,
    stop,
  };
}
