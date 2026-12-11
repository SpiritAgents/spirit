import { useCallback, useRef, useState, type MouseEvent } from "react";

import { WORKSPACE_REFERENCE_DIRECTORY_SUFFIX } from "@spiritagent/api/workspace-file-reference-query";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import type { HostApi } from "@/host-api";

import { describeError } from "./helpers";

export type UseExplorerContextMenuParams = {
  api: HostApi | null;
  onWorkspaceFileAddToThread?: (relativePath: string) => void;
};

export function useExplorerContextMenu({
  api,
  onWorkspaceFileAddToThread,
}: UseExplorerContextMenuParams) {
  const [revealError, setRevealError] = useState("");
  const [target, setTarget] = useState<WorkspaceExplorerContextTarget | null>(null);
  const targetRef = useRef<WorkspaceExplorerContextTarget | null>(null);

  const handleReveal = useCallback(
    async (entry: WorkspaceExplorerContextTarget) => {
      if (!api) {
        return;
      }
      setRevealError("");
      try {
        await api.revealWorkspaceEntry(entry.relativePath);
      } catch (error) {
        setRevealError(describeError(error));
      }
    },
    [api],
  );

  const handleContextMenuCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    const row = (event.target as HTMLElement).closest("[data-explorer-context-path]");
    if (!row) {
      return;
    }
    const relativePath = row.getAttribute("data-explorer-context-path") ?? "";
    const entryKind = row.getAttribute("data-explorer-context-kind");
    if (entryKind !== "file" && entryKind !== "dir") {
      return;
    }
    const name = row.getAttribute("data-explorer-context-name") ?? "";
    const entry: WorkspaceExplorerContextTarget = { relativePath, kind: entryKind, name };
    targetRef.current = entry;
    setTarget(entry);
  }, []);

  const handleAddToThread = useCallback(
    (entry: WorkspaceExplorerContextTarget) => {
      const normalized = entry.relativePath.replace(/\\/g, "/");
      const path =
        entry.kind === "dir" ? `${normalized}${WORKSPACE_REFERENCE_DIRECTORY_SUFFIX}` : normalized;
      onWorkspaceFileAddToThread?.(path);
    },
    [onWorkspaceFileAddToThread],
  );

  return {
    revealError,
    target,
    targetRef,
    handleReveal,
    handleContextMenuCapture,
    handleAddToThread,
  };
}
