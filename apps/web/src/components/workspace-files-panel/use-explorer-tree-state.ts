import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { evictRecordKeysUnderPrefix } from "@/lib/workspace-entry-path-sync";
import { isWorkspaceExplorerCollapsedDirOpen } from "@/lib/workspace-explorer-dir-collapse";
import type { WorkspaceExplorerEntry, WorkspaceExplorerListResult } from "@spiritagent/api/types";

import {
  collectAncestorDirectories,
  describeError,
  parentWorkspaceRelativePath,
  workspaceRelFromSelectedEntryKey,
} from "./helpers";
import type { DirCacheEntry } from "./types";

export type UseExplorerTreeStateParams = {
  workspaceRoot: string;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  selectedEntryKey: string | null;
  expandDirectoryPath: string;
  expandDirectoryNonce: number;
  gitRevision?: number;
};

export function useExplorerTreeState({
  workspaceRoot,
  listExplorerChildren,
  selectedEntryKey,
  expandDirectoryPath,
  expandDirectoryNonce,
  gitRevision,
}: UseExplorerTreeStateParams) {
  const [rootOpen, setRootOpen] = useState(true);
  const [cache, setCache] = useState<Record<string, DirCacheEntry>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** Directory click lingering; `""` is the workspace root. Mutually exclusive with the file selected highlight. */
  const [focusedDirectoryRel, setFocusedDirectoryRel] = useState<string | null>(null);
  const prevGitRevisionRef = useRef<number | undefined>(undefined);
  const cacheRef = useRef(cache);

  useLayoutEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  const invalidateDir = useCallback(
    (relativePath: string) => {
      setCache((current) => {
        const next = { ...current };
        delete next[relativePath];
        return next;
      });
      void listExplorerChildren(relativePath)
        .then(({ entries }) => {
          setCache((current) => ({ ...current, [relativePath]: { status: "ready", entries } }));
        })
        .catch((error) => {
          setCache((current) => ({
            ...current,
            [relativePath]: { status: "error", message: describeError(error) },
          }));
        });
    },
    [listExplorerChildren],
  );

  const evictExplorerPathPrefix = useCallback((prefixRel: string) => {
    setCache((current) => evictRecordKeysUnderPrefix(current, prefixRel));
    setExpanded((current) => evictRecordKeysUnderPrefix(current, prefixRel));
  }, []);

  const loadDir = useCallback(
    async (rel: string) => {
      setCache((current) => {
        if (current[rel]?.status === "ready") {
          return current;
        }
        return { ...current, [rel]: { status: "loading" } };
      });
      try {
        const { entries } = await listExplorerChildren(rel);
        setCache((current) => ({ ...current, [rel]: { status: "ready", entries } }));
      } catch (error) {
        setCache((current) => ({
          ...current,
          [rel]: { status: "error", message: describeError(error) },
        }));
      }
    },
    [listExplorerChildren],
  );

  const loadDirRef = useRef(loadDir);
  useLayoutEffect(() => {
    loadDirRef.current = loadDir;
  }, [loadDir]);

  const [previousWorkspaceRoot, setPreviousWorkspaceRoot] = useState(workspaceRoot);
  if (previousWorkspaceRoot !== workspaceRoot) {
    setPreviousWorkspaceRoot(workspaceRoot);
    setCache({});
    setExpanded({});
    setRootOpen(true);
    setFocusedDirectoryRel(null);
  }
  useEffect(() => {
    prevGitRevisionRef.current = undefined;
    if (workspaceRoot.trim()) {
      queueMicrotask(() => void loadDirRef.current(""));
    }
  }, [workspaceRoot]);

  // When the git revision changes, re-fetch the ignore flags of cached directories in the
  // background without clearing expansion state or entering loading.
  useEffect(() => {
    if (gitRevision === undefined || !workspaceRoot.trim()) {
      prevGitRevisionRef.current = gitRevision;
      return;
    }
    if (prevGitRevisionRef.current === undefined) {
      prevGitRevisionRef.current = gitRevision;
      return;
    }
    if (prevGitRevisionRef.current === gitRevision) {
      return;
    }
    prevGitRevisionRef.current = gitRevision;
    const cachedReadyPaths = Object.keys(cacheRef.current).filter(
      (rel) => cacheRef.current[rel]?.status === "ready",
    );
    for (const rel of cachedReadyPaths) {
      void listExplorerChildren(rel)
        .then(({ entries }) => {
          setCache((current) => {
            if (current[rel]?.status !== "ready") {
              return current;
            }
            return { ...current, [rel]: { status: "ready", entries } };
          });
        })
        .catch(() => undefined);
    }
  }, [gitRevision, workspaceRoot, listExplorerChildren]);

  const [handledExpandNonce, setHandledExpandNonce] = useState(expandDirectoryNonce);
  const directoriesToExpand = useMemo(
    () => collectAncestorDirectories(expandDirectoryPath),
    [expandDirectoryPath],
  );
  if (expandDirectoryNonce > 0 && handledExpandNonce !== expandDirectoryNonce) {
    setHandledExpandNonce(expandDirectoryNonce);
    setRootOpen(true);
    setFocusedDirectoryRel(expandDirectoryPath);
    setExpanded((previous) => {
      const next = { ...previous };
      for (const directory of directoriesToExpand) {
        next[directory] = true;
      }
      return next;
    });
  }
  useEffect(() => {
    if (expandDirectoryNonce <= 0) {
      return;
    }
    for (const directory of directoriesToExpand) {
      queueMicrotask(() => void loadDir(directory));
    }
  }, [expandDirectoryNonce, directoriesToExpand, loadDir]);

  const getExplorerDirEntries = useCallback(
    (relativePath: string): WorkspaceExplorerEntry[] | undefined => {
      const state = cache[relativePath];
      if (!state || state.status !== "ready") {
        return undefined;
      }
      return state.entries;
    },
    [cache],
  );

  const onToggleDir = useCallback(
    (dirRel: string, chainRels: readonly string[] = [dirRel]) => {
      const nextOpen = !isWorkspaceExplorerCollapsedDirOpen(chainRels, expanded);
      setExpanded((previous) => {
        const next = { ...previous };
        for (const rel of chainRels) {
          if (!nextOpen) {
            delete next[rel];
          }
        }
        if (nextOpen) {
          next[dirRel] = true;
        }
        return next;
      });
      if (nextOpen) {
        for (const rel of chainRels) {
          const cur = cache[rel];
          if (cur === undefined || cur.status === "error") {
            void loadDir(rel);
          }
        }
      }
    },
    [cache, expanded, loadDir],
  );

  const clearFocusedDirectory = useCallback(() => {
    setFocusedDirectoryRel(null);
  }, []);

  const fileRowSelected = useCallback(
    (childRel: string) =>
      focusedDirectoryRel === null && selectedEntryKey === `workspace:${childRel}`,
    [focusedDirectoryRel, selectedEntryKey],
  );

  const directoryRowFocused = useCallback(
    (dirRel: string) => focusedDirectoryRel !== null && focusedDirectoryRel === dirRel,
    [focusedDirectoryRel],
  );

  const resolveCreateParentDir = useCallback((): string => {
    if (focusedDirectoryRel !== null) {
      return focusedDirectoryRel;
    }
    const fileRel = workspaceRelFromSelectedEntryKey(selectedEntryKey);
    if (fileRel) {
      return parentWorkspaceRelativePath(fileRel);
    }
    return "";
  }, [focusedDirectoryRel, selectedEntryKey]);

  const ensureParentDirectoryExpanded = useCallback(
    (parentRel: string) => {
      setRootOpen(true);
      const directories = collectAncestorDirectories(parentRel);
      setExpanded((previous) => {
        const next = { ...previous };
        for (const directory of directories) {
          next[directory] = true;
        }
        return next;
      });
      for (const directory of directories) {
        void loadDir(directory);
      }
    },
    [loadDir],
  );

  return {
    rootOpen,
    setRootOpen,
    cache,
    expanded,
    focusedDirectoryRel,
    setFocusedDirectoryRel,
    clearFocusedDirectory,
    invalidateDir,
    evictExplorerPathPrefix,
    loadDir,
    getExplorerDirEntries,
    onToggleDir,
    fileRowSelected,
    directoryRowFocused,
    resolveCreateParentDir,
    ensureParentDirectoryExpanded,
  };
}
