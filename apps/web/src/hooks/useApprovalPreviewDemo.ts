import { useCallback, useEffect, useRef, useState } from "react";

import type { ApprovalPreviewDemoEntry } from "@/lib/approval-preview-demo";

type ApprovalPreviewDemoModule = typeof import("@/lib/approval-preview-demo");

let demoModulePromise: Promise<ApprovalPreviewDemoModule> | null = null;
function loadApprovalPreviewDemoModule(): Promise<ApprovalPreviewDemoModule> {
  demoModulePromise ??= import("@/lib/approval-preview-demo").catch((error: unknown) => {
    demoModulePromise = null;
    throw error;
  });
  return demoModulePromise;
}

export function useApprovalPreviewDemo() {
  const [active, setActive] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalPreviewDemoEntry[]>([]);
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
    void loadApprovalPreviewDemoModule()
      .then((mod) => {
        if (!mountedRef.current || runIdRef.current !== runId) {
          return;
        }
        setApprovals(mod.buildApprovalPreviewDemoEntries());
        setActive(true);
      })
      .catch((error: unknown) => {
        console.error("[ApprovalPreviewDemo] Failed to load demo fixture:", error);
      });
  }, []);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    setActive(false);
    setApprovals([]);
  }, []);

  return {
    active,
    approvals,
    start,
    stop,
  };
}
