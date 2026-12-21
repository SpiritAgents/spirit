import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type Ref,
} from "react";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import { useVirtualRovingFocus } from "@spiritagent/ui/roving-focus-group";
import type { WorkspaceExplorerEntry } from "@spiritagent/api/types";

import { ExplorerCreateRow } from "./explorer-create-row";
import { ExplorerRow } from "./explorer-row";
import { flattenExplorerTree } from "./flatten-explorer-tree";
import {
  explorerRowPaddingLeft,
  isDragLeaveForCurrentTarget,
  isExplorerFolderDropTarget,
  isExplorerListChromeDragTarget,
} from "./helpers";
import type { CreatingEntryState, DirCacheEntry } from "./types";

const EXPLORER_VIRTUAL_ROW_ESTIMATE_PX = 24;
const EXPLORER_VIRTUAL_OVERSCAN = 10;
const EXPLORER_VIRTUAL_INITIAL_RECT = { width: 240, height: 480 };

export type ExplorerDirBodyTreeView = {
  cache: Readonly<Record<string, DirCacheEntry>>;
  expanded: Readonly<Record<string, boolean>>;
  getExplorerDirEntries: (relativePath: string) => WorkspaceExplorerEntry[] | undefined;
  loadDir: (rel: string) => Promise<void>;
  fileRowSelected: (childRel: string) => boolean;
  directoryRowFocused: (dirRel: string) => boolean;
};

export type ExplorerDirBodyEditingView = {
  creatingEntry: CreatingEntryState | null;
  handleCreateValueChange: (value: string) => void;
  handleCreateCommit: () => Promise<void>;
  handleCreateCancel: () => void;
  renamingPath: string | null;
  renameValue: string;
  renameError: string;
  setRenameValue: (value: string) => void;
  handleRenameCommit: () => Promise<void>;
  handleRenameCancel: () => void;
};

export type ExplorerDirBodyDragView = {
  dragEnabled: boolean;
  dragOverDirectory: string | null;
  handleClearDragOverDirectory: (directoryRel: string) => void;
  handleDragStart: (
    event: DragEvent<HTMLButtonElement>,
    target: WorkspaceExplorerContextTarget,
  ) => void;
  handleDirectoryDragOver: (event: DragEvent<HTMLElement>, directoryRel: string) => void;
  handleDirectoryDrop: (event: DragEvent<HTMLElement>, targetDirectoryRel: string) => void;
};

export type ExplorerDirBodyHandle = {
  focusFirstItem: () => void;
};

export type ExplorerDirBodyProps = {
  rel: string;
  depth: number;
  tree: ExplorerDirBodyTreeView;
  editing: ExplorerDirBodyEditingView;
  drag: ExplorerDirBodyDragView;
  onFileClick: (childRel: string) => void;
  onDirectoryClick: (dirRel: string, chainRels: readonly string[]) => void;
  onFocusRoot: () => void;
  bodyHandleRef?: Ref<ExplorerDirBodyHandle>;
};

function findMountedRovingItem(
  container: HTMLElement | null,
  tabStopId: string,
): HTMLElement | null {
  if (!container) {
    return null;
  }
  const items = container.querySelectorAll<HTMLElement>("[data-roving-focus-item]");
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.dataset.rovingFocusId === tabStopId) {
      return item;
    }
  }
  return null;
}

export function ExplorerDirBody({
  rel,
  depth,
  tree,
  editing,
  drag,
  onFileClick,
  onDirectoryClick,
  onFocusRoot,
  bodyHandleRef,
}: ExplorerDirBodyProps) {
  const { cache, expanded } = tree;
  const creatingParentRel = editing.creatingEntry?.parentRel ?? null;
  const creatingKind = editing.creatingEntry?.kind ?? null;
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const pendingFocusTabStopIdRef = useRef<string | null>(null);

  const rootState = cache[rel];
  const rootReady = rootState?.status === "ready";

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) {
      return;
    }
    const viewport =
      node.closest<HTMLElement>("[data-radix-scroll-area-viewport]") ?? node.parentElement;
    if (viewport !== scrollElement) {
      setScrollElement(viewport);
    }
  }, [rootReady, scrollElement]);

  const flatRows = useMemo(
    () =>
      rootReady
        ? flattenExplorerTree({
            rootRel: rel,
            rootDepth: depth,
            cache,
            expanded,
            creatingParentRel,
            creatingKind,
          })
        : [],
    [cache, creatingKind, creatingParentRel, depth, expanded, rel, rootReady],
  );

  const { rovingItemIds, rovingItemIdSet, rovingRowIndices, rowIndexByTabStopId } = useMemo(() => {
    const itemIds: string[] = [];
    const itemIdSet = new Set<string>();
    const rowIndices: number[] = [];
    const indexMap = new Map<string, number>();
    for (let i = 0; i < flatRows.length; i += 1) {
      const row = flatRows[i]!;
      if (row.kind === "entry") {
        indexMap.set(row.tabStopId, i);
        if (editing.renamingPath !== row.dirRel) {
          itemIds.push(row.tabStopId);
          itemIdSet.add(row.tabStopId);
          rowIndices.push(i);
        }
      }
    }
    return {
      rovingItemIds: itemIds,
      rovingItemIdSet: itemIdSet,
      rovingRowIndices: rowIndices,
      rowIndexByTabStopId: indexMap,
    };
  }, [editing.renamingPath, flatRows]);

  const rowIndexByTabStopIdRef = useRef(rowIndexByTabStopId);
  useLayoutEffect(() => {
    rowIndexByTabStopIdRef.current = rowIndexByTabStopId;
  }, [rowIndexByTabStopId]);

  const estimateRowSize = useCallback(
    (index: number) => {
      const row = flatRows[index];
      if (!row) {
        return EXPLORER_VIRTUAL_ROW_ESTIMATE_PX;
      }
      if (row.kind === "create" && editing.creatingEntry?.error) {
        return EXPLORER_VIRTUAL_ROW_ESTIMATE_PX * 2;
      }
      if (row.kind === "entry" && editing.renamingPath === row.dirRel && editing.renameError) {
        return EXPLORER_VIRTUAL_ROW_ESTIMATE_PX * 2;
      }
      return EXPLORER_VIRTUAL_ROW_ESTIMATE_PX;
    },
    [editing.creatingEntry?.error, editing.renameError, editing.renamingPath, flatRows],
  );

  const getItemKey = useCallback((index: number) => flatRows[index]?.key ?? index, [flatRows]);

  const measureElementSize = useCallback((el: Element) => {
    const height = el.getBoundingClientRect().height;
    return height > 0 ? height : EXPLORER_VIRTUAL_ROW_ESTIMATE_PX;
  }, []);

  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns functions that React Compiler cannot safely memoize.
  const virtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => scrollElement,
    estimateSize: estimateRowSize,
    measureElement: measureElementSize,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        cb(
          rect.height > 0
            ? rect
            : {
                width: rect.width || EXPLORER_VIRTUAL_INITIAL_RECT.width,
                height: EXPLORER_VIRTUAL_INITIAL_RECT.height,
              },
        );
      }),
    getItemKey,
    overscan: EXPLORER_VIRTUAL_OVERSCAN,
    initialRect: EXPLORER_VIRTUAL_INITIAL_RECT,
  });

  const scrollToRovingIndex = useCallback(
    (itemIndex: number) => {
      const rowIndex = rovingRowIndices[itemIndex];
      if (rowIndex !== undefined) {
        virtualizer.scrollToIndex(rowIndex, { align: "auto" });
      }
    },
    [rovingRowIndices, virtualizer],
  );

  const {
    onKeyDownCapture: onVirtualRovingKeyDown,
    onFocusCapture: onVirtualRovingFocus,
    onBlurCapture: onVirtualRovingBlur,
  } = useVirtualRovingFocus({
    containerRef,
    itemIds: rovingItemIds,
    scrollToIndex: scrollToRovingIndex,
  });

  const handleTreeKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        pendingFocusTabStopIdRef.current = null;
      }
      onVirtualRovingKeyDown(event);
    },
    [onVirtualRovingKeyDown],
  );

  const handleTreeFocusCapture = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tabStopId = target.closest<HTMLElement>("[data-roving-focus-item]")?.dataset
          .rovingFocusId;
        if (tabStopId !== undefined && tabStopId !== pendingFocusTabStopIdRef.current) {
          pendingFocusTabStopIdRef.current = null;
        }
      }
      onVirtualRovingFocus(event);
    },
    [onVirtualRovingFocus],
  );

  const handleTreeBlurCapture = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      const relatedTarget = event.relatedTarget;
      if (container && relatedTarget instanceof Node && !container.contains(relatedTarget)) {
        pendingFocusTabStopIdRef.current = null;
      }
      onVirtualRovingBlur(event);
    },
    [onVirtualRovingBlur],
  );

  // Resolve deferred focus when ArrowLeft/ArrowRight navigates to an off-screen parent or child.
  useLayoutEffect(() => {
    const pendingTabStopId = pendingFocusTabStopIdRef.current;
    if (!pendingTabStopId) {
      return;
    }
    if (!rovingItemIdSet.has(pendingTabStopId)) {
      pendingFocusTabStopIdRef.current = null;
      return;
    }
    const mounted = findMountedRovingItem(containerRef.current, pendingTabStopId);
    if (mounted) {
      pendingFocusTabStopIdRef.current = null;
      if (mounted.ownerDocument.activeElement !== mounted) {
        mounted.focus();
      }
    }
  });

  const handleNavigateToTabStop = useCallback(
    (tabStopId: string) => {
      const mounted = findMountedRovingItem(containerRef.current, tabStopId);
      if (mounted) {
        pendingFocusTabStopIdRef.current = null;
        mounted.focus();
        return;
      }
      const rowIndex = rowIndexByTabStopIdRef.current.get(tabStopId);
      if (rowIndex !== undefined) {
        pendingFocusTabStopIdRef.current = tabStopId;
        virtualizer.scrollToIndex(rowIndex, { align: "auto" });
      }
    },
    [virtualizer],
  );

  const focusFirstItem = useCallback(() => {
    const firstTabStopId = rovingItemIds[0];
    if (firstTabStopId) {
      handleNavigateToTabStop(firstTabStopId);
    }
  }, [handleNavigateToTabStop, rovingItemIds]);

  useImperativeHandle(bodyHandleRef, () => ({ focusFirstItem }), [focusFirstItem]);

  // Ensure inline create / rename rows are scrolled into view so their inputs mount and focus.
  useEffect(() => {
    if (creatingParentRel === null || creatingKind === null) {
      return;
    }
    const createKey = `create:${creatingParentRel}:${creatingKind}`;
    const createIndex = flatRows.findIndex((row) => row.key === createKey);
    if (createIndex >= 0) {
      virtualizer.scrollToIndex(createIndex, { align: "auto" });
    }
  }, [creatingKind, creatingParentRel, flatRows, virtualizer]);

  useEffect(() => {
    if (!editing.renamingPath) {
      return;
    }
    const renameIndex = rowIndexByTabStopIdRef.current.get(`entry:${editing.renamingPath}`);
    if (renameIndex !== undefined) {
      virtualizer.scrollToIndex(renameIndex, { align: "auto" });
    }
  }, [editing.renamingPath, virtualizer]);

  const { handleCreateCommit, handleRenameCommit } = editing;
  const commitCreate = useCallback(() => {
    void handleCreateCommit();
  }, [handleCreateCommit]);
  const commitRename = useCallback(() => {
    void handleRenameCommit();
  }, [handleRenameCommit]);

  const {
    dragEnabled,
    dragOverDirectory,
    handleClearDragOverDirectory,
    handleDirectoryDragOver,
    handleDirectoryDrop,
  } = drag;
  const dragOverDirectoryRef = useRef(dragOverDirectory);
  useLayoutEffect(() => {
    dragOverDirectoryRef.current = dragOverDirectory;
  }, [dragOverDirectory]);

  const handleRootDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (
        isExplorerFolderDropTarget(event.target) ||
        isExplorerListChromeDragTarget(event.target)
      ) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        return;
      }
      handleDirectoryDragOver(event, rel);
    },
    [handleDirectoryDragOver, rel],
  );

  const handleRootDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!isDragLeaveForCurrentTarget(event)) {
        return;
      }
      event.stopPropagation();
      const activeDragOver = dragOverDirectoryRef.current;
      if (activeDragOver !== null) {
        handleClearDragOverDirectory(activeDragOver);
      } else {
        handleClearDragOverDirectory(rel);
      }
    },
    [handleClearDragOverDirectory, rel],
  );

  const handleRootDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      handleDirectoryDrop(event, rel);
    },
    [handleDirectoryDrop, rel],
  );

  if (!rootState || rootState.status === "loading") {
    return null;
  }
  if (rootState.status === "error") {
    return <p className="py-1 ps-1 text-destructive/90">{rootState.message}</p>;
  }

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={containerRef}
      onKeyDownCapture={handleTreeKeyDownCapture}
      onFocusCapture={handleTreeFocusCapture}
      onBlurCapture={handleTreeBlurCapture}
      onDragOver={dragEnabled ? handleRootDragOver : undefined}
      onDragLeave={dragEnabled ? handleRootDragLeave : undefined}
      onDrop={dragEnabled ? handleRootDrop : undefined}
    >
      <ul
        role="none"
        data-explorer-virtualized="true"
        className="relative list-none p-0"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualItems.map((virtualItem) => {
          const row = flatRows[virtualItem.index];
          if (!row) {
            return null;
          }
          return (
            <li
              key={row.key}
              role="none"
              data-index={virtualItem.index}
              ref={virtualizer.measureElement}
              className="absolute inset-x-0 top-0 min-w-0"
              style={{ transform: `translateY(${virtualItem.start}px)` }}
            >
              {row.kind === "dir-error" ? (
                <p
                  className="py-1 ps-1 text-destructive/90"
                  style={{ paddingInlineStart: `${explorerRowPaddingLeft(row.depth)}px` }}
                >
                  {row.message}
                </p>
              ) : row.kind === "create" ? (
                <ExplorerCreateRow
                  depth={row.depth}
                  kind={row.createKind}
                  value={editing.creatingEntry?.value ?? ""}
                  error={editing.creatingEntry?.error ?? ""}
                  onValueChange={editing.handleCreateValueChange}
                  onCommit={commitCreate}
                  onCancel={editing.handleCreateCancel}
                />
              ) : (
                <ExplorerRow
                  target={row.target}
                  childRel={row.childRel}
                  dirRel={row.dirRel}
                  parentDirRel={row.parentDirRel}
                  chainRels={row.chainRels}
                  depth={row.depth}
                  expanded={row.open}
                  selected={
                    row.isDir
                      ? tree.directoryRowFocused(row.dirRel)
                      : tree.fileRowSelected(row.childRel)
                  }
                  ignored={row.entry.ignored === true}
                  renaming={editing.renamingPath === row.dirRel}
                  renameValue={editing.renamingPath === row.dirRel ? editing.renameValue : ""}
                  renameError={editing.renamingPath === row.dirRel ? editing.renameError : ""}
                  onRenameValueChange={editing.setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={editing.handleRenameCancel}
                  onFileClick={onFileClick}
                  onDirectoryClick={onDirectoryClick}
                  dropHighlight={dragEnabled && row.isDir && drag.dragOverDirectory === row.dirRel}
                  dragEnabled={dragEnabled}
                  onDragStart={drag.handleDragStart}
                  onDirectoryDragOver={drag.handleDirectoryDragOver}
                  onDirectoryDrop={drag.handleDirectoryDrop}
                  parentTabStopId={row.parentTabStopId}
                  firstChildTabStopId={row.firstChildTabStopId}
                  onNavigateToTabStop={handleNavigateToTabStop}
                  onFocusRoot={onFocusRoot}
                  ariaPosInSet={row.ariaPosInSet}
                  ariaSetSize={row.ariaSetSize}
                  label={row.isDir ? row.displayName : undefined}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
