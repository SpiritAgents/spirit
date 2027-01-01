import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { evictRecordKeysUnderPrefix } from "@/lib/workspace-entry-path-sync";
import {
  collectWorkspaceExplorerDirCollapsePrefetchRels,
  isWorkspaceExplorerCollapsedDirOpen,
  joinExplorerRel,
} from "@/lib/workspace-explorer-dir-collapse";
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

function createInitialCache(workspaceRoot: string): Record<string, DirCacheEntry> {
  return workspaceRoot.trim() ? { "": { status: "loading" } } : {};
}

function sameDirectoryListing(
  previous: readonly WorkspaceExplorerEntry[],
  next: readonly WorkspaceExplorerEntry[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every((entry, index) => {
      const other = next[index]!;
      return (
        entry.name === other.name && entry.kind === other.kind && entry.ignored === other.ignored
      );
    })
  );
}

export function useExplorerTreeState({
  workspaceRoot,
  listExplorerChildren,
  selectedEntryKey,
  expandDirectoryPath,
  expandDirectoryNonce,
  gitRevision,
}: UseExplorerTreeStateParams) {
  const [rootOpen, setRootOpen] = useState(true);
  const [cache, setCache] = useState<Record<string, DirCacheEntry>>(() =>
    createInitialCache(workspaceRoot),
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** Directory click lingering; `""` is the workspace root. Mutually exclusive with the file selected highlight. */
  const [focusedDirectoryRel, setFocusedDirectoryRel] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const activeWorkspaceRootRef = useRef(workspaceRoot);
  const workspaceGenerationRef = useRef(0);
  const inFlightDirsRef = useRef<Set<string>>(new Set());
  const nextPathRequestIdRef = useRef(0);
  const latestPathRequestIdRef = useRef<Map<string, number>>(new Map());
  const prevGitRevisionRef = useRef<{ root: string; revision: number | undefined }>({
    root: workspaceRoot,
    revision: undefined,
  });
  const loadedExpandNonceRef = useRef(0);
  const cacheRef = useRef(cache);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  useLayoutEffect(() => {
    if (activeWorkspaceRootRef.current !== workspaceRoot) {
      activeWorkspaceRootRef.current = workspaceRoot;
      workspaceGenerationRef.current += 1;
      inFlightDirsRef.current.clear();
      latestPathRequestIdRef.current.clear();
      cacheRef.current = {};
    }
  }, [workspaceRoot]);

  const loadDirRef = useRef<(rel: string) => Promise<void>>(async () => undefined);

  const prefetchSingleChildCollapseChain = useCallback(
    (loadedRel: string, entries: readonly WorkspaceExplorerEntry[], generation: number) => {
      if (!isMountedRef.current || workspaceGenerationRef.current !== generation) {
        return;
      }
      const getReadyEntries = (relativePath: string): WorkspaceExplorerEntry[] | undefined => {
        const state = cacheRef.current[relativePath];
        return state?.status === "ready" ? state.entries : undefined;
      };
      const prefetchTargets = new Set<string>();
      if (loadedRel !== "") {
        for (const rel of collectWorkspaceExplorerDirCollapsePrefetchRels(
          loadedRel,
          getReadyEntries,
        )) {
          prefetchTargets.add(rel);
        }
      }
      for (const entry of entries) {
        if (entry.kind !== "dir") {
          continue;
        }
        const childRel = joinExplorerRel(loadedRel, entry.name);
        if (cacheRef.current[childRel]?.status !== "ready") {
          continue;
        }
        for (const rel of collectWorkspaceExplorerDirCollapsePrefetchRels(
          childRel,
          getReadyEntries,
        )) {
          prefetchTargets.add(rel);
        }
      }
      for (const prefetchRel of prefetchTargets) {
        if (
          cacheRef.current[prefetchRel] === undefined &&
          !inFlightDirsRef.current.has(prefetchRel)
        ) {
          void loadDirRef.current(prefetchRel);
        }
      }
    },
    [],
  );

  const invalidateDir = useCallback(
    (relativePath: string) => {
      const generation = workspaceGenerationRef.current;
      const requestId = ++nextPathRequestIdRef.current;
      latestPathRequestIdRef.current.set(relativePath, requestId);
      inFlightDirsRef.current.add(relativePath);

      const nextCache = { ...cacheRef.current };
      delete nextCache[relativePath];
      cacheRef.current = nextCache;
      setCache((current) => {
        const next = { ...current };
        delete next[relativePath];
        return next;
      });

      void listExplorerChildren(relativePath)
        .then(({ entries }) => {
          if (
            !isMountedRef.current ||
            workspaceGenerationRef.current !== generation ||
            latestPathRequestIdRef.current.get(relativePath) !== requestId
          ) {
            return;
          }
          cacheRef.current = { ...cacheRef.current, [relativePath]: { status: "ready", entries } };
          setCache((current) => ({ ...current, [relativePath]: { status: "ready", entries } }));
          prefetchSingleChildCollapseChain(relativePath, entries, generation);
        })
        .catch((error) => {
          if (
            !isMountedRef.current ||
            workspaceGenerationRef.current !== generation ||
            latestPathRequestIdRef.current.get(relativePath) !== requestId
          ) {
            return;
          }
          const message = describeError(error);
          cacheRef.current = {
            ...cacheRef.current,
            [relativePath]: { status: "error", message },
          };
          setCache((current) => ({
            ...current,
            [relativePath]: { status: "error", message },
          }));
        })
        .finally(() => {
          if (
            workspaceGenerationRef.current === generation &&
            latestPathRequestIdRef.current.get(relativePath) === requestId
          ) {
            inFlightDirsRef.current.delete(relativePath);
          }
        });
    },
    [listExplorerChildren, prefetchSingleChildCollapseChain],
  );

  const evictExplorerPathPrefix = useCallback((prefixRel: string) => {
    cacheRef.current = evictRecordKeysUnderPrefix(cacheRef.current, prefixRel);
    setCache((current) => evictRecordKeysUnderPrefix(current, prefixRel));
    setExpanded((current) => evictRecordKeysUnderPrefix(current, prefixRel));
  }, []);

  const runDirFetch = useCallback(
    (rel: string): Promise<void> => {
      if (cacheRef.current[rel]?.status === "ready" || inFlightDirsRef.current.has(rel)) {
        return Promise.resolve();
      }
      const generation = workspaceGenerationRef.current;
      const requestId = ++nextPathRequestIdRef.current;
      inFlightDirsRef.current.add(rel);
      latestPathRequestIdRef.current.set(rel, requestId);

      return listExplorerChildren(rel)
        .then(({ entries }) => {
          if (
            !isMountedRef.current ||
            workspaceGenerationRef.current !== generation ||
            latestPathRequestIdRef.current.get(rel) !== requestId
          ) {
            return;
          }
          cacheRef.current = { ...cacheRef.current, [rel]: { status: "ready", entries } };
          setCache((current) => ({ ...current, [rel]: { status: "ready", entries } }));
          prefetchSingleChildCollapseChain(rel, entries, generation);
        })
        .catch((error) => {
          if (
            !isMountedRef.current ||
            workspaceGenerationRef.current !== generation ||
            latestPathRequestIdRef.current.get(rel) !== requestId
          ) {
            return;
          }
          const message = describeError(error);
          cacheRef.current = { ...cacheRef.current, [rel]: { status: "error", message } };
          setCache((current) => ({
            ...current,
            [rel]: { status: "error", message },
          }));
        })
        .finally(() => {
          if (
            workspaceGenerationRef.current === generation &&
            latestPathRequestIdRef.current.get(rel) === requestId
          ) {
            inFlightDirsRef.current.delete(rel);
          }
        });
    },
    [listExplorerChildren, prefetchSingleChildCollapseChain],
  );

  const loadDir = useCallback(
    async (rel: string) => {
      if (cacheRef.current[rel]?.status === "ready" || inFlightDirsRef.current.has(rel)) {
        return;
      }
      cacheRef.current = { ...cacheRef.current, [rel]: { status: "loading" } };
      setCache((current) => {
        if (current[rel]?.status === "ready" || current[rel]?.status === "loading") {
          return current;
        }
        return { ...current, [rel]: { status: "loading" } };
      });
      await runDirFetch(rel);
    },
    [runDirFetch],
  );

  useLayoutEffect(() => {
    loadDirRef.current = runDirFetch;
  }, [runDirFetch]);

  const [previousWorkspaceRoot, setPreviousWorkspaceRoot] = useState(workspaceRoot);
  if (previousWorkspaceRoot !== workspaceRoot) {
    setPreviousWorkspaceRoot(workspaceRoot);
    setCache(createInitialCache(workspaceRoot));
    setExpanded({});
    setRootOpen(true);
    setFocusedDirectoryRel(null);
  }

  const fetchDirEvent = useEffectEvent((rel: string) => runDirFetch(rel));

  useEffect(() => {
    if (!workspaceRoot.trim()) {
      return;
    }
    void fetchDirEvent("");
  }, [workspaceRoot]);

  const listExplorerChildrenEvent = useEffectEvent((relativePath: string) =>
    listExplorerChildren(relativePath),
  );

  // When the git revision changes, re-fetch the ignore flags of cached directories in the
  // background without clearing expansion state or entering loading.
  useEffect(() => {
    const prev = prevGitRevisionRef.current;
    if (gitRevision === undefined || !workspaceRoot.trim()) {
      prevGitRevisionRef.current = { root: workspaceRoot, revision: gitRevision };
      return;
    }
    if (prev.root !== workspaceRoot || prev.revision === undefined) {
      prevGitRevisionRef.current = { root: workspaceRoot, revision: gitRevision };
      return;
    }
    if (prev.revision === gitRevision) {
      return;
    }

    const previousState = prev;
    prevGitRevisionRef.current = { root: workspaceRoot, revision: gitRevision };
    const generation = workspaceGenerationRef.current;
    const cachedReadyPaths = Object.keys(cacheRef.current).filter(
      (rel) => cacheRef.current[rel]?.status === "ready",
    );
    if (cachedReadyPaths.length === 0) {
      return;
    }

    let cancelled = false;
    let completed = false;
    const pathRequestSnapshots = new Map(
      cachedReadyPaths.map((rel) => [rel, latestPathRequestIdRef.current.get(rel)] as const),
    );

    void Promise.allSettled(
      cachedReadyPaths.map((rel) =>
        listExplorerChildrenEvent(rel).then(({ entries }) => {
          if (
            cancelled ||
            !isMountedRef.current ||
            workspaceGenerationRef.current !== generation ||
            latestPathRequestIdRef.current.get(rel) !== pathRequestSnapshots.get(rel)
          ) {
            return;
          }
          // Preserve the flattened tree and keyboard navigation when a refresh changes nothing.
          const refresh = (
            current: Record<string, DirCacheEntry>,
          ): Record<string, DirCacheEntry> => {
            const cached = current[rel];
            if (cached?.status !== "ready" || sameDirectoryListing(cached.entries, entries)) {
              return current;
            }
            return { ...current, [rel]: { status: "ready", entries } };
          };
          const before = cacheRef.current;
          const after = refresh(before);
          cacheRef.current = after;
          // Another directory may have updated the queued state since the ref was read.
          setCache((current) => (current === before ? after : refresh(current)));
        }),
      ),
    ).then(() => {
      if (!cancelled) {
        completed = true;
      }
    });

    return () => {
      cancelled = true;
      if (!completed) {
        prevGitRevisionRef.current = previousState;
      }
    };
  }, [gitRevision, workspaceRoot]);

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

  const loadExpandedDirectories = useEffectEvent(() => {
    if (!workspaceRoot.trim()) {
      return;
    }
    for (const directory of directoriesToExpand) {
      void runDirFetch(directory);
    }
  });

  useEffect(() => {
    if (expandDirectoryNonce <= 0) {
      loadedExpandNonceRef.current = 0;
      return;
    }
    if (loadedExpandNonceRef.current === expandDirectoryNonce) {
      return;
    }
    loadedExpandNonceRef.current = expandDirectoryNonce;
    loadExpandedDirectories();
  }, [expandDirectoryNonce]);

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
