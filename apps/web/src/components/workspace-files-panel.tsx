import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { FilePlus, FolderPlus, ListTodo } from "lucide-react";

import { WORKSPACE_REFERENCE_DIRECTORY_SUFFIX } from "@spiritagent/api/workspace-file-reference-query";

import {
  WorkspaceFileContextMenuContent,
  useMoveToTrashLabel,
  type WorkspaceExplorerContextTarget,
} from "@/components/workspace-file-context-menu";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { desktopShellPlatform } from "@/lib/desktop-shell";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHostApi } from "@/hooks/useHostApi";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import { prefersReducedMotion } from "@/lib/reduce-motion";
import { WorkspaceFileIcon } from "@/components/workspace-file-icon";
import {
  collapseWorkspaceExplorerDirChain,
  collectWorkspaceExplorerDirCollapsePrefetchRels,
  isWorkspaceExplorerCollapsedDirOpen,
  joinExplorerRel,
} from "@/lib/workspace-explorer-dir-collapse";
import { evictRecordKeysUnderPrefix } from "@/lib/workspace-entry-path-sync";
import { cn } from "@/lib/utils";
import { RovingFocusGroup, RovingFocusItem } from "@/components/ui/roving-focus-group";
import type { PlanSnapshot, WorkspaceExplorerEntry, WorkspaceExplorerListResult } from "@/types";

function workspacePlatformKey(base: string): string {
  const platform = desktopShellPlatform();
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return `${base}.${platform}`;
  }
  return `${base}.linux`;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function fileBasename(abs: string): string {
  const n = abs.replace(/\\/g, "/");
  const i = n.lastIndexOf("/");
  return i >= 0 ? n.slice(i + 1) || abs : abs;
}

function parentWorkspaceRelativePath(relativePath: string): string {
  const posix = relativePath.replace(/\\/g, "/");
  const index = posix.lastIndexOf("/");
  return index >= 0 ? posix.slice(0, index) : "";
}

function workspaceRelFromSelectedEntryKey(
  selectedEntryKey: string | null | undefined,
): string | null {
  if (!selectedEntryKey?.startsWith("workspace:")) {
    return null;
  }
  return selectedEntryKey.slice("workspace:".length);
}

/** On rename focus, preselects the file name body without the last extension (e.g. App.tsx → App). */
function focusRenameInput(input: HTMLInputElement, filename: string): void {
  input.focus({ preventScroll: true });
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0) {
    input.select();
    return;
  }
  input.setSelectionRange(0, lastDot);
}

function isDragLeaveForCurrentTarget(event: DragEvent<HTMLElement>): boolean {
  const related = event.relatedTarget;
  if (!(related instanceof Node)) {
    return true;
  }
  return !event.currentTarget.contains(related);
}

function isExplorerFolderDropTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest("[data-explorer-folder-drop]") !== null;
}

/** UL/LI gaps must not switch the parent-directory highlight; they only keep drop usable. */
function isExplorerListChromeDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "UL" || tag === "LI";
}

/** Blank area of the file tree (container / list gaps), used to clear directory lingering. */
function isExplorerTreeBlankTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.getAttribute("role") === "tree") {
    return true;
  }
  return isExplorerListChromeDragTarget(target);
}

export { joinExplorerRel } from "@/lib/workspace-explorer-dir-collapse";

const EXPLORER_ROW_TRIGGER_CLASS = cn(
  "flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left",
  "text-foreground/90 hover:bg-canvas-hover",
);
const EXPLORER_ROW_ICON_CLASS = "shrink-0";
const EXPLORER_DIR_CHEVRON_CLASS = "size-3.5 shrink-0 opacity-70";
const EXPLORER_ROW_LEADING_SPACER = <span className="inline-block w-4 shrink-0" aria-hidden />;

function explorerRowPaddingLeft(depth: number): number {
  return depth * 12 + 4;
}

type DirCacheEntry =
  | { status: "loading" }
  | { status: "ready"; entries: WorkspaceExplorerEntry[] }
  | { status: "error"; message: string };

type PendingMoveTarget = {
  sourceRelativePath: string;
  sourceName: string;
  targetDirectoryRel: string;
  targetDirectoryLabel: string;
};

type CreatingEntryState = {
  parentRel: string;
  kind: "file" | "dir";
  value: string;
  error: string;
};

const EXPLORER_ROOT_CREATE_BUTTON_CLASS = cn(
  "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground",
  "hover:bg-canvas-hover hover:text-chrome-emphasis",
);

export type WorkspaceFilesPanelProps = {
  workspaceRoot: string;
  plan: PlanSnapshot;
  listExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  /** Currently selected entry; `plan` is the managed plan file, `workspace:*` is a workspace-relative path. */
  selectedEntryKey?: string | null;
  /** Expands, focuses, and keeps selected this directory (without trailing `/`). */
  expandDirectoryPath?: string;
  expandDirectoryNonce?: number;
  onOpenFile?: (relativePath: string) => void;
  onOpenPlan?: () => void;
  /** Notifies the parent to update the editor path after a workspace entry is renamed. */
  onWorkspaceEntryRenamed?: (oldRelativePath: string, newRelativePath: string) => void;
  /** Notifies the parent to update the editor path after a workspace entry is moved. */
  onWorkspaceEntryMoved?: (oldRelativePath: string, newRelativePath: string) => void;
  /** Notifies the parent to close the editor after a workspace entry is deleted. */
  onWorkspaceEntryDeleted?: (relativePath: string) => void;
  onWorkspaceFileAddToThread?: (relativePath: string) => void;
  /** Git status revision; refreshes the file tree's ignore-tinting cache when it changes. */
  gitRevision?: number;
};

type ExplorerRowProps = {
  target: WorkspaceExplorerContextTarget;
  depth: number;
  expanded?: boolean;
  selected: boolean;
  renaming: boolean;
  renameValue: string;
  renameError: string;
  onRenameStart?: (target: WorkspaceExplorerContextTarget) => void;
  onRenameValueChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onClick: () => void;
  leading: ReactNode;
  icon: ReactNode;
  dropHighlight?: boolean;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onDragOver?: (event: DragEvent<HTMLElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLElement>) => void;
  onDrop?: (event: DragEvent<HTMLElement>) => void;
  onFocusRoot: () => void;
  children?: ReactNode;
  ignored?: boolean;
  /** Display name when merging directory chains; defaults to `target.name`. */
  label?: string;
};

function ExplorerRow({
  target,
  depth,
  expanded,
  selected,
  renaming,
  renameValue,
  renameError,
  onRenameStart: _onRenameStart,
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onClick,
  leading,
  icon,
  dropHighlight = false,
  draggable = false,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onFocusRoot,
  children,
  ignored = false,
  label,
}: ExplorerRowProps) {
  const rowLabel = label ?? target.name;
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);

  useLayoutEffect(() => {
    if (!renaming) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) {
        return;
      }
      focusRenameInput(input, target.name);
    });
    return () => cancelAnimationFrame(frame);
  }, [renaming, target.name]);

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onRenameCommit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onRenameCancel();
    }
  };

  const rowClassName = cn(
    EXPLORER_ROW_TRIGGER_CLASS,
    selected && "bg-canvas-hover",
    dropHighlight && "bg-primary/15",
  );
  const labelClassName = cn("min-w-0 truncate", ignored && "text-foreground/60");
  const rowStyle = { paddingLeft: `${explorerRowPaddingLeft(depth)}px` };

  const renameInput = (
    <input
      ref={renameInputRef}
      type="text"
      className="min-w-0 flex-1 rounded border border-border/60 bg-background px-1 py-0 text-xs outline-none focus:border-ring"
      value={renameValue}
      aria-invalid={renameError ? true : undefined}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onRenameValueChange(event.target.value)}
      onBlur={() => {
        if (skipBlurCommitRef.current) {
          skipBlurCommitRef.current = false;
          return;
        }
        onRenameCommit();
      }}
      onKeyDown={handleRenameKeyDown}
    />
  );

  const rowTrigger = renaming ? (
    <div className={rowClassName} style={rowStyle} role="treeitem">
      {leading}
      {icon}
      {renameInput}
    </div>
  ) : (
    <RovingFocusItem asChild tabStopId={`entry:${target.relativePath}`} active={selected}>
      <button
        type="button"
        role="treeitem"
        draggable={draggable}
        className={rowClassName}
        style={rowStyle}
        aria-current={selected ? "true" : undefined}
        aria-expanded={target.kind === "dir" ? expanded : undefined}
        data-explorer-context-path={target.relativePath}
        data-explorer-context-kind={target.kind}
        data-explorer-context-name={target.name}
        {...(onDragOver ? { "data-explorer-folder-drop": target.relativePath } : {})}
        onClick={onClick}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (target.kind === "dir") {
            if (event.key === "ArrowRight" && !expanded) {
              onClick();
              return;
            }
            if (event.key === "ArrowLeft" && expanded) {
              onClick();
              return;
            }
            if (event.key === "ArrowRight" && expanded) {
              const listItem = event.currentTarget.closest("li");
              const firstChild = Array.from(
                listItem?.querySelectorAll<HTMLElement>("[data-roving-focus-item]") ?? [],
              ).find((element) => element !== event.currentTarget);
              firstChild?.focus();
              return;
            }
          }
          if (event.key === "ArrowLeft") {
            const listItem = event.currentTarget.closest("li");
            const parentListItem = listItem?.parentElement?.closest("li");
            const parentTrigger = Array.from(parentListItem?.children ?? []).find((child) =>
              child.hasAttribute("data-roving-focus-item"),
            );
            if (parentTrigger instanceof HTMLElement) {
              parentTrigger.focus();
            } else {
              onFocusRoot();
            }
          }
        }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {leading}
        {icon}
        <span className={labelClassName}>{rowLabel}</span>
      </button>
    </RovingFocusItem>
  );

  return (
    <li className="min-w-0">
      {rowTrigger}
      {renaming && renameError ? (
        <p
          className="py-0.5 pl-1 text-destructive/90"
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
        >
          {renameError}
        </p>
      ) : null}
      {children}
    </li>
  );
}

type ExplorerCreateRowProps = {
  depth: number;
  kind: CreatingEntryState["kind"];
  value: string;
  error: string;
  onValueChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
};

function ExplorerCreateRow({
  depth,
  kind,
  value,
  error,
  onValueChange,
  onCommit,
  onCancel,
}: ExplorerCreateRowProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const icon =
    kind === "dir" ? (
      <ChevronRight className={EXPLORER_DIR_CHEVRON_CLASS} aria-hidden strokeWidth={1.75} />
    ) : (
      <WorkspaceFileIcon name="untitled.txt" className={EXPLORER_ROW_ICON_CLASS} />
    );

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) {
        return;
      }
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onCommit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onCancel();
    }
  };

  const rowStyle = { paddingLeft: `${explorerRowPaddingLeft(depth)}px` };

  return (
    <li className="min-w-0">
      <div
        className={cn(EXPLORER_ROW_TRIGGER_CLASS, "bg-canvas-hover")}
        style={rowStyle}
        role="treeitem"
      >
        {EXPLORER_ROW_LEADING_SPACER}
        {icon}
        <input
          ref={inputRef}
          type="text"
          className="min-w-0 flex-1 rounded border border-border/60 bg-background px-1 py-0 text-xs outline-none focus:border-ring"
          value={value}
          aria-invalid={error ? true : undefined}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onValueChange(event.target.value)}
          onBlur={() => {
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            onCommit();
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      {error ? (
        <p
          className="py-0.5 pl-1 text-destructive/90"
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function WorkspaceFilesPanel({
  workspaceRoot,
  plan,
  listExplorerChildren,
  selectedEntryKey = null,
  expandDirectoryPath = "",
  expandDirectoryNonce = 0,
  onOpenFile,
  onOpenPlan,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryMoved,
  onWorkspaceEntryDeleted,
  onWorkspaceFileAddToThread,
  gitRevision,
}: WorkspaceFilesPanelProps) {
  const { t } = useTranslation();
  const moveToTrashLabel = useMoveToTrashLabel();
  const { api, kind } = useHostApi();
  const isElectron = kind === "electron";
  const [rootOpen, setRootOpen] = useState(true);
  const [cache, setCache] = useState<Record<string, DirCacheEntry>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [forceDeleteTarget, setForceDeleteTarget] = useState<WorkspaceExplorerContextTarget | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceExplorerContextTarget | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [forceDeleteReason, setForceDeleteReason] = useState("");
  const [forceDeleteBusy, setForceDeleteBusy] = useState(false);
  const [forceDeleteDialogOpen, setForceDeleteDialogOpen] = useState(false);
  const [dragOverDirectory, setDragOverDirectory] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<PendingMoveTarget | null>(null);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState("");
  const [revealError, setRevealError] = useState("");
  /** Directory click lingering; `""` is the workspace root. Mutually exclusive with the file selected highlight. */
  const [focusedDirectoryRel, setFocusedDirectoryRel] = useState<string | null>(null);
  const [treeHovered, setTreeHovered] = useState(false);
  const [treeFocused, setTreeFocused] = useState(false);
  const [createTooltipAnchorLocked, setCreateTooltipAnchorLocked] = useState(false);
  const [creatingEntry, setCreatingEntry] = useState<CreatingEntryState | null>(null);
  const [fileContextMenuTarget, setFileContextMenuTarget] =
    useState<WorkspaceExplorerContextTarget | null>(null);
  const fileContextMenuTargetRef = useRef<WorkspaceExplorerContextTarget | null>(null);
  const pendingRenameFocusPathRef = useRef<string | null>(null);
  const createTooltipOpenKindsRef = useRef<Set<"file" | "dir">>(new Set());
  const renameCommitInFlightRef = useRef(false);
  const createCommitInFlightRef = useRef(false);
  const treeHoverContainerRef = useRef<HTMLDivElement>(null);
  const explorerTreeRef = useRef<HTMLDivElement>(null);
  const explorerRootTriggerRef = useRef<HTMLButtonElement>(null);
  const prevGitRevisionRef = useRef<number | undefined>(undefined);
  const cacheRef = useRef(cache);
  useLayoutEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  const dismissDeleteDialog = useCallback(() => {
    setDeleteDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setDeleteTarget(null);
    });
  }, []);

  const dismissMoveDialog = useCallback(() => {
    setMoveDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setMoveTarget(null);
      setMoveError("");
    });
  }, []);

  const dismissForceDeleteDialog = useCallback(() => {
    setForceDeleteDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setForceDeleteTarget(null);
      setForceDeleteReason("");
    });
  }, []);

  const workspaceRootLabel = fileBasename(workspaceRoot.trim()) || workspaceRoot.trim();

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
      setCache((c) => {
        if (c[rel]?.status === "ready") {
          return c;
        }
        return { ...c, [rel]: { status: "loading" } };
      });
      try {
        const { entries } = await listExplorerChildren(rel);
        setCache((c) => ({ ...c, [rel]: { status: "ready", entries } }));
      } catch (e) {
        setCache((c) => ({
          ...c,
          [rel]: { status: "error", message: describeError(e) },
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
  const directoriesToExpand = useMemo(() => {
    const directories = [""];
    const segments = expandDirectoryPath.split("/").filter((segment) => segment.length > 0);
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      directories.push(current);
    }
    return directories;
  }, [expandDirectoryPath]);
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

  const handleReveal = useCallback(
    async (target: WorkspaceExplorerContextTarget) => {
      if (!api) {
        return;
      }
      setRevealError("");
      try {
        await api.revealWorkspaceEntry(target.relativePath);
      } catch (error) {
        setRevealError(describeError(error));
      }
    },
    [api],
  );

  const handleRenameStart = useCallback((target: WorkspaceExplorerContextTarget) => {
    setCreatingEntry(null);
    setFocusedDirectoryRel(null);
    setRenamingPath(target.relativePath);
    setRenameValue(target.name);
    setRenameError("");
  }, []);

  const handleRenameStartFromMenu = useCallback(
    (target: WorkspaceExplorerContextTarget) => {
      pendingRenameFocusPathRef.current = target.relativePath;
      handleRenameStart(target);
    },
    [handleRenameStart],
  );

  const handleFileContextMenuCloseAutoFocus = useCallback((event: Event) => {
    if (!pendingRenameFocusPathRef.current) {
      return;
    }
    event.preventDefault();
    pendingRenameFocusPathRef.current = null;
  }, []);

  const handleFileContextMenuCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    const row = (event.target as HTMLElement).closest("[data-explorer-context-path]");
    if (!row) {
      return;
    }
    const relativePath = row.getAttribute("data-explorer-context-path") ?? "";
    const kind = row.getAttribute("data-explorer-context-kind");
    if (kind !== "file" && kind !== "dir") {
      return;
    }
    const name = row.getAttribute("data-explorer-context-name") ?? "";
    const entry: WorkspaceExplorerContextTarget = { relativePath, kind, name };
    fileContextMenuTargetRef.current = entry;
    setFileContextMenuTarget(entry);
  }, []);

  const handleRenameCancel = useCallback(() => {
    setRenamingPath(null);
    setRenameValue("");
    setRenameError("");
  }, []);

  const handleCreateCancel = useCallback(() => {
    setCreatingEntry(null);
  }, []);

  const handleCreateCommit = useCallback(async () => {
    if (createCommitInFlightRef.current) {
      return;
    }
    if (!creatingEntry || !api) {
      handleCreateCancel();
      return;
    }
    const trimmed = creatingEntry.value.trim();
    if (!trimmed) {
      handleCreateCancel();
      return;
    }
    createCommitInFlightRef.current = true;
    try {
      const result = await api.createWorkspaceEntry(
        creatingEntry.parentRel,
        trimmed,
        creatingEntry.kind,
      );
      const parentRel = creatingEntry.parentRel;
      const createdKind = creatingEntry.kind;
      handleCreateCancel();
      invalidateDir(parentRel);
      if (createdKind === "file") {
        onOpenFile?.(result.relativePath);
      }
    } catch (error) {
      setCreatingEntry((current) => (current ? { ...current, error: describeError(error) } : null));
    } finally {
      createCommitInFlightRef.current = false;
    }
  }, [api, creatingEntry, handleCreateCancel, invalidateDir, onOpenFile]);

  const handleRenameCommit = useCallback(async () => {
    if (renameCommitInFlightRef.current) {
      return;
    }
    if (!renamingPath || !api) {
      handleRenameCancel();
      return;
    }
    const trimmed = renameValue.trim();
    const currentName = fileBasename(renamingPath);
    if (!trimmed || trimmed === currentName) {
      handleRenameCancel();
      return;
    }
    renameCommitInFlightRef.current = true;
    try {
      const result = await api.renameWorkspaceEntry(renamingPath, trimmed);
      const parentRel = renamingPath.includes("/")
        ? renamingPath.slice(0, renamingPath.lastIndexOf("/"))
        : "";
      invalidateDir(parentRel);
      evictExplorerPathPrefix(renamingPath);
      onWorkspaceEntryRenamed?.(renamingPath, result.relativePath);
      handleRenameCancel();
    } catch (error) {
      setRenameError(describeError(error));
    } finally {
      renameCommitInFlightRef.current = false;
    }
  }, [
    api,
    handleRenameCancel,
    evictExplorerPathPrefix,
    invalidateDir,
    onWorkspaceEntryRenamed,
    renameValue,
    renamingPath,
  ]);

  const handleDeleteRequest = useCallback((target: WorkspaceExplorerContextTarget) => {
    setDeleteTarget(target);
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmMoveToTrash = useCallback(async () => {
    const target = deleteTarget;
    if (!target || !api) {
      return;
    }
    setDeleteBusy(true);
    try {
      await api.trashWorkspaceEntry(target.relativePath);
      const parentRel = target.relativePath.includes("/")
        ? target.relativePath.slice(0, target.relativePath.lastIndexOf("/"))
        : "";
      invalidateDir(parentRel);
      evictExplorerPathPrefix(target.relativePath);
      onWorkspaceEntryDeleted?.(target.relativePath);
      dismissDeleteDialog();
    } catch (error) {
      setDeleteDialogOpen(false);
      runAfterRadixOverlayClose(() => {
        setDeleteTarget(null);
      });
      setForceDeleteTarget(target);
      setForceDeleteReason(describeError(error));
      setForceDeleteDialogOpen(true);
    } finally {
      setDeleteBusy(false);
    }
  }, [
    api,
    deleteTarget,
    dismissDeleteDialog,
    evictExplorerPathPrefix,
    invalidateDir,
    onWorkspaceEntryDeleted,
  ]);

  const handleForceDelete = useCallback(async () => {
    const target = forceDeleteTarget;
    if (!target || !api) {
      return;
    }
    setForceDeleteBusy(true);
    try {
      await api.forceDeleteWorkspaceEntry(target.relativePath);
      const parentRel = target.relativePath.includes("/")
        ? target.relativePath.slice(0, target.relativePath.lastIndexOf("/"))
        : "";
      invalidateDir(parentRel);
      evictExplorerPathPrefix(target.relativePath);
      onWorkspaceEntryDeleted?.(target.relativePath);
      dismissForceDeleteDialog();
    } catch (error) {
      setForceDeleteReason(describeError(error));
    } finally {
      setForceDeleteBusy(false);
    }
  }, [
    api,
    dismissForceDeleteDialog,
    evictExplorerPathPrefix,
    forceDeleteTarget,
    invalidateDir,
    onWorkspaceEntryDeleted,
  ]);

  const handleAddToThread = useCallback(
    (target: WorkspaceExplorerContextTarget) => {
      const normalized = target.relativePath.replace(/\\/g, "/");
      const path =
        target.kind === "dir" ? `${normalized}${WORKSPACE_REFERENCE_DIRECTORY_SUFFIX}` : normalized;
      onWorkspaceFileAddToThread?.(path);
    },
    [onWorkspaceFileAddToThread],
  );

  const handleConfirmMove = useCallback(async () => {
    const pending = moveTarget;
    if (!pending || !api) {
      return;
    }
    setMoveBusy(true);
    setMoveError("");
    try {
      const result = await api.moveWorkspaceEntry(
        pending.sourceRelativePath,
        pending.targetDirectoryRel,
      );
      if (result.relativePath === pending.sourceRelativePath) {
        dismissMoveDialog();
        return;
      }
      const sourceParent = pending.sourceRelativePath.includes("/")
        ? pending.sourceRelativePath.slice(0, pending.sourceRelativePath.lastIndexOf("/"))
        : "";
      invalidateDir(sourceParent);
      invalidateDir(pending.targetDirectoryRel);
      evictExplorerPathPrefix(pending.sourceRelativePath);
      onWorkspaceEntryMoved?.(pending.sourceRelativePath, result.relativePath);
      dismissMoveDialog();
    } catch (error) {
      setMoveError(describeError(error));
      return;
    } finally {
      setMoveBusy(false);
    }
  }, [
    api,
    dismissMoveDialog,
    evictExplorerPathPrefix,
    invalidateDir,
    moveTarget,
    onWorkspaceEntryMoved,
  ]);

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLButtonElement>, target: WorkspaceExplorerContextTarget) => {
      event.dataTransfer.setData(
        "application/spirit-workspace-entry",
        JSON.stringify({ relativePath: target.relativePath, kind: target.kind }),
      );
      event.dataTransfer.effectAllowed = "move";
    },
    [],
  );

  const handleDirectoryDragOver = useCallback(
    (event: DragEvent<HTMLElement>, directoryRel: string) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDragOverDirectory(directoryRel);
    },
    [],
  );

  const handleDirectoryDrop = useCallback(
    (event: DragEvent<HTMLElement>, targetDirectoryRel: string) => {
      event.preventDefault();
      setDragOverDirectory(null);
      const raw = event.dataTransfer.getData("application/spirit-workspace-entry");
      if (!raw) {
        return;
      }
      let payload: { relativePath?: string; kind?: string };
      try {
        payload = JSON.parse(raw) as { relativePath?: string; kind?: string };
      } catch {
        return;
      }
      if (!payload.relativePath) {
        return;
      }
      const sourceRel = payload.relativePath.replace(/\\/g, "/");
      const targetDir = targetDirectoryRel.replace(/\\/g, "/");
      const sourceParent = sourceRel.includes("/")
        ? sourceRel.slice(0, sourceRel.lastIndexOf("/"))
        : "";
      if (sourceRel === targetDir || sourceParent === targetDir) {
        return;
      }
      setMoveTarget({
        sourceRelativePath: sourceRel,
        sourceName: fileBasename(sourceRel),
        targetDirectoryRel: targetDir,
        targetDirectoryLabel: targetDir === "" ? workspaceRootLabel : targetDir,
      });
      setMoveError("");
      setMoveDialogOpen(true);
    },
    [workspaceRootLabel],
  );

  const clearFocusedDirectory = useCallback(() => {
    setFocusedDirectoryRel(null);
  }, []);

  const handleScrollAreaMouseDownCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      const treeRect = explorerTreeRef.current?.getBoundingClientRect();
      const clickBelowTreeContent = treeRect ? event.clientY > treeRect.bottom : false;
      const clickedTreeItem = target?.closest('[role="treeitem"]');
      const clickedButton = target?.closest("button");
      const isBlank =
        !clickedTreeItem &&
        !clickedButton &&
        (isExplorerTreeBlankTarget(event.target) || clickBelowTreeContent);
      if (isBlank) {
        clearFocusedDirectory();
        handleCreateCancel();
      }
    },
    [clearFocusedDirectory, handleCreateCancel],
  );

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
      const directoriesToExpand = [""];
      if (parentRel) {
        let current = "";
        for (const segment of parentRel.split("/").filter((part) => part.length > 0)) {
          current = current ? `${current}/${segment}` : segment;
          directoriesToExpand.push(current);
        }
      }
      setExpanded((previous) => {
        const next = { ...previous };
        for (const directory of directoriesToExpand) {
          next[directory] = true;
        }
        return next;
      });
      for (const directory of directoriesToExpand) {
        void loadDir(directory);
      }
    },
    [loadDir],
  );

  const handleCreateStart = useCallback(
    (kind: CreatingEntryState["kind"]) => {
      if (!isElectron) {
        return;
      }
      handleRenameCancel();
      const parentRel = resolveCreateParentDir();
      setFocusedDirectoryRel(null);
      ensureParentDirectoryExpanded(parentRel);
      setCreatingEntry({ parentRel, kind, value: "", error: "" });
    },
    [ensureParentDirectoryExpanded, handleRenameCancel, isElectron, resolveCreateParentDir],
  );

  const handleTreeMouseEnter = useCallback(() => {
    setTreeHovered(true);
  }, []);

  const handleTreeMouseLeave = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && treeHoverContainerRef.current?.contains(related)) {
      return;
    }
    setTreeHovered(false);
  }, []);

  const handleTreeFocus = useCallback(() => {
    setTreeFocused(true);
  }, []);

  const handleTreeBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && treeHoverContainerRef.current?.contains(related)) {
      return;
    }
    setTreeFocused(false);
  }, []);

  const handleCreateTooltipOpenChange = useCallback((kind: "file" | "dir", open: boolean) => {
    if (open) {
      createTooltipOpenKindsRef.current.add(kind);
      setCreateTooltipAnchorLocked(true);
    } else if (prefersReducedMotion()) {
      createTooltipOpenKindsRef.current.delete(kind);
      if (createTooltipOpenKindsRef.current.size === 0) {
        setCreateTooltipAnchorLocked(false);
      }
    }
  }, []);

  const handleCreateTooltipAnimationEnd = useCallback(
    (kind: "file" | "dir", state: string | null) => {
      if (state !== "closed") {
        return;
      }
      createTooltipOpenKindsRef.current.delete(kind);
      if (createTooltipOpenKindsRef.current.size === 0) {
        setCreateTooltipAnchorLocked(false);
      }
    },
    [],
  );

  if (!workspaceRoot.trim()) {
    return <p className="text-muted-foreground">{t("workspace.connectToShowFiles")}</p>;
  }

  const rootLabel = workspaceRootLabel;
  const treeCreateActionsVisible = treeHovered || treeFocused;

  const renderPlanItem = () => (
    <ul className="list-none space-y-0.5 p-0">
      <li className="min-w-0">
        <RovingFocusItem
          asChild
          tabStopId="plan"
          active={selectedEntryKey === "plan" && focusedDirectoryRel === null}
        >
          <button
            type="button"
            role="treeitem"
            className={cn(
              "flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left",
              "text-foreground/90 hover:bg-canvas-hover",
              onOpenPlan && "cursor-pointer",
              selectedEntryKey === "plan" && focusedDirectoryRel === null && "bg-canvas-hover",
            )}
            style={{ paddingLeft: "4px" }}
            aria-current={
              selectedEntryKey === "plan" && focusedDirectoryRel === null ? "true" : undefined
            }
            onClick={() => {
              clearFocusedDirectory();
              onOpenPlan?.();
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                event.stopPropagation();
                explorerRootTriggerRef.current?.focus();
              }
            }}
            title={plan.path}
          >
            <span className="inline-block size-3.5 shrink-0" aria-hidden />
            <ListTodo className="size-3.5 shrink-0 opacity-70" aria-hidden strokeWidth={1.75} />
            <span className="min-w-0 truncate">Plan</span>
          </button>
        </RovingFocusItem>
      </li>
    </ul>
  );

  const focusRoot = () => explorerRootTriggerRef.current?.focus();

  const renderDirBody = (rel: string, depth: number) => {
    const state = cache[rel];
    if (!state || state.status === "loading") {
      return null;
    }
    if (state.status === "error") {
      return <p className="py-1 pl-1 text-destructive/90">{state.message}</p>;
    }
    const firstFileIndex = state.entries.findIndex((entry) => entry.kind === "file");
    const creatingHere =
      creatingEntry !== null && creatingEntry.parentRel === rel ? creatingEntry : null;
    return (
      <div
        onDragOver={(event) => {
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
        }}
        onDragLeave={(event) => {
          if (!isDragLeaveForCurrentTarget(event)) {
            return;
          }
          const related = event.relatedTarget;
          if (isExplorerFolderDropTarget(related)) {
            return;
          }
          event.stopPropagation();
          setDragOverDirectory((current) => (current === rel ? null : current));
        }}
        onDrop={(event) => {
          event.stopPropagation();
          void handleDirectoryDrop(event, rel);
        }}
      >
        <ul className="list-none space-y-0.5 p-0">
          {creatingEntry?.parentRel === rel && creatingEntry.kind === "dir" ? (
            <ExplorerCreateRow
              depth={depth}
              kind="dir"
              value={creatingEntry.value}
              error={creatingEntry.error}
              onValueChange={(value) => {
                setCreatingEntry((current) => (current ? { ...current, value, error: "" } : null));
              }}
              onCommit={() => void handleCreateCommit()}
              onCancel={handleCreateCancel}
            />
          ) : null}
          {state.entries.map((entry, index) => {
            const childRel = joinExplorerRel(rel, entry.name);
            const isDir = entry.kind === "dir";
            const showFileCreateBefore =
              creatingHere?.kind === "file" && entry.kind === "file" && index === firstFileIndex;
            const fileCreateRow = showFileCreateBefore ? (
              <ExplorerCreateRow
                key="__creating-file__"
                depth={depth}
                kind="file"
                value={creatingHere.value}
                error={creatingHere.error}
                onValueChange={(value) => {
                  setCreatingEntry((current) =>
                    current ? { ...current, value, error: "" } : null,
                  );
                }}
                onCommit={() => void handleCreateCommit()}
                onCancel={handleCreateCancel}
              />
            ) : null;
            if (isDir) {
              for (const prefetchRel of collectWorkspaceExplorerDirCollapsePrefetchRels(
                childRel,
                getExplorerDirEntries,
              )) {
                const prefetchState = cache[prefetchRel];
                if (prefetchState === undefined || prefetchState.status === "error") {
                  void loadDir(prefetchRel);
                }
              }
            }
            const collapsedDir = isDir
              ? collapseWorkspaceExplorerDirChain(childRel, entry.name, getExplorerDirEntries)
              : null;
            const dirRel = collapsedDir?.leafRel ?? childRel;
            const fileIcon = (
              <WorkspaceFileIcon
                name={entry.name}
                kind={entry.kind}
                className={EXPLORER_ROW_ICON_CLASS}
              />
            );
            const open =
              isDir &&
              collapsedDir !== null &&
              isWorkspaceExplorerCollapsedDirOpen(collapsedDir.chainRels, expanded);
            const ignored = entry.ignored === true;
            const target: WorkspaceExplorerContextTarget = {
              relativePath: dirRel,
              kind: entry.kind,
              name: isDir ? fileBasename(dirRel) : entry.name,
            };

            if (!isDir) {
              const selected = fileRowSelected(childRel);
              return (
                <Fragment key={childRel}>
                  {fileCreateRow}
                  <ExplorerRow
                    target={target}
                    depth={depth}
                    expanded={false}
                    selected={selected}
                    ignored={ignored}
                    renaming={renamingPath === childRel}
                    renameValue={renameValue}
                    renameError={renamingPath === childRel ? renameError : ""}
                    onRenameStart={handleRenameStart}
                    onRenameValueChange={setRenameValue}
                    onRenameCommit={() => void handleRenameCommit()}
                    onRenameCancel={handleRenameCancel}
                    onClick={() => {
                      clearFocusedDirectory();
                      onOpenFile?.(childRel);
                    }}
                    leading={EXPLORER_ROW_LEADING_SPACER}
                    icon={fileIcon}
                    draggable
                    onDragStart={(event) => handleDragStart(event, target)}
                    onFocusRoot={focusRoot}
                  />
                </Fragment>
              );
            }

            return (
              <Fragment key={childRel}>
                {fileCreateRow}
                <ExplorerRow
                  target={target}
                  depth={depth}
                  expanded={open}
                  selected={directoryRowFocused(dirRel)}
                  ignored={ignored}
                  renaming={renamingPath === dirRel}
                  renameValue={renameValue}
                  renameError={renamingPath === dirRel ? renameError : ""}
                  onRenameStart={handleRenameStart}
                  onRenameValueChange={setRenameValue}
                  onRenameCommit={() => void handleRenameCommit()}
                  onRenameCancel={handleRenameCancel}
                  onClick={() => {
                    setFocusedDirectoryRel(dirRel);
                    onToggleDir(dirRel, collapsedDir?.chainRels ?? [dirRel]);
                  }}
                  label={collapsedDir?.displayName}
                  leading={EXPLORER_ROW_LEADING_SPACER}
                  icon={
                    open ? (
                      <ChevronDown
                        className={EXPLORER_DIR_CHEVRON_CLASS}
                        aria-hidden
                        strokeWidth={1.75}
                      />
                    ) : (
                      <ChevronRight
                        className={EXPLORER_DIR_CHEVRON_CLASS}
                        aria-hidden
                        strokeWidth={1.75}
                      />
                    )
                  }
                  dropHighlight={dragOverDirectory === dirRel}
                  draggable
                  onDragStart={(event) => handleDragStart(event, target)}
                  onDragOver={(event) => {
                    event.stopPropagation();
                    handleDirectoryDragOver(event, dirRel);
                  }}
                  onDragLeave={(event) => {
                    if (isDragLeaveForCurrentTarget(event)) {
                      event.stopPropagation();
                    }
                  }}
                  onDrop={(event) => {
                    event.stopPropagation();
                    void handleDirectoryDrop(event, dirRel);
                  }}
                  onFocusRoot={focusRoot}
                >
                  {open ? <div className="min-w-0">{renderDirBody(dirRel, depth + 1)}</div> : null}
                </ExplorerRow>
              </Fragment>
            );
          })}
          {creatingHere?.kind === "file" && firstFileIndex === -1 ? (
            <ExplorerCreateRow
              depth={depth}
              kind="file"
              value={creatingHere.value}
              error={creatingHere.error}
              onValueChange={(value) => {
                setCreatingEntry((current) => (current ? { ...current, value, error: "" } : null));
              }}
              onCommit={() => void handleCreateCommit()}
              onCancel={handleCreateCancel}
            />
          ) : null}
        </ul>
      </div>
    );
  };

  const rootTarget: WorkspaceExplorerContextTarget = {
    relativePath: "",
    kind: "dir",
    name: rootLabel,
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs">
      {revealError ? (
        <p className="mb-1 shrink-0 text-destructive/90" role="alert">
          {revealError}
        </p>
      ) : null}
      <div
        ref={treeHoverContainerRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        onMouseEnter={handleTreeMouseEnter}
        onMouseLeave={handleTreeMouseLeave}
        onFocusCapture={handleTreeFocus}
        onBlurCapture={handleTreeBlur}
      >
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className="flex min-h-0 min-w-0 flex-1 flex-col"
              onContextMenuCapture={handleFileContextMenuCapture}
            >
              <div className="mb-1 shrink-0">
                <div
                  className={cn(
                    "relative flex min-w-0 items-center rounded text-foreground/90",
                    "hover:bg-canvas-hover",
                    focusedDirectoryRel === "" && "bg-canvas-hover",
                  )}
                >
                  <button
                    ref={explorerRootTriggerRef}
                    type="button"
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-1 px-1 py-0.5 text-left",
                      isElectron && "pr-11",
                    )}
                    aria-expanded={rootOpen}
                    aria-current={focusedDirectoryRel === "" ? "true" : undefined}
                    data-explorer-context-path={rootTarget.relativePath}
                    data-explorer-context-kind={rootTarget.kind}
                    data-explorer-context-name={rootTarget.name}
                    onClick={() => {
                      setFocusedDirectoryRel("");
                      setRootOpen((open) => !open);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowLeft" && rootOpen) {
                        event.preventDefault();
                        setRootOpen(false);
                      } else if (event.key === "ArrowRight") {
                        event.preventDefault();
                        if (!rootOpen) {
                          setRootOpen(true);
                        } else {
                          explorerTreeRef.current
                            ?.querySelector<HTMLElement>("[data-roving-focus-item]")
                            ?.focus();
                        }
                      } else if (event.key === "ArrowDown" && rootOpen) {
                        event.preventDefault();
                        explorerTreeRef.current
                          ?.querySelector<HTMLElement>("[data-roving-focus-item]")
                          ?.focus();
                      }
                    }}
                  >
                    {rootOpen ? (
                      <ChevronDown
                        className={EXPLORER_DIR_CHEVRON_CLASS}
                        aria-hidden
                        strokeWidth={1.75}
                      />
                    ) : (
                      <ChevronRight
                        className={EXPLORER_DIR_CHEVRON_CLASS}
                        aria-hidden
                        strokeWidth={1.75}
                      />
                    )}
                    <span className="min-w-0 truncate">{rootLabel}</span>
                  </button>
                  {isElectron && (treeCreateActionsVisible || createTooltipAnchorLocked) ? (
                    <div
                      className={cn(
                        "absolute inset-y-0 right-0.5 flex items-center gap-0",
                        createTooltipAnchorLocked &&
                          !treeCreateActionsVisible &&
                          "pointer-events-none opacity-0",
                      )}
                    >
                      <Tooltip
                        delayDuration={300}
                        disableHoverableContent
                        onOpenChange={(open) => handleCreateTooltipOpenChange("file", open)}
                      >
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            className={EXPLORER_ROOT_CREATE_BUTTON_CLASS}
                            aria-label={t("workspace.createFile")}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleCreateStart("file");
                            }}
                          >
                            <FilePlus className="size-3" aria-hidden strokeWidth={1.75} />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          side="bottom"
                          sideOffset={4}
                          onAnimationEnd={(event) => {
                            if (event.target !== event.currentTarget) {
                              return;
                            }
                            handleCreateTooltipAnimationEnd(
                              "file",
                              event.currentTarget.getAttribute("data-state"),
                            );
                          }}
                        >
                          {t("workspace.createFile")}
                        </TooltipContent>
                      </Tooltip>
                      <Tooltip
                        delayDuration={300}
                        disableHoverableContent
                        onOpenChange={(open) => handleCreateTooltipOpenChange("dir", open)}
                      >
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            className={EXPLORER_ROOT_CREATE_BUTTON_CLASS}
                            aria-label={t("workspace.createFolder")}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleCreateStart("dir");
                            }}
                          >
                            <FolderPlus className="size-3" aria-hidden strokeWidth={1.75} />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          side="bottom"
                          sideOffset={4}
                          onAnimationEnd={(event) => {
                            if (event.target !== event.currentTarget) {
                              return;
                            }
                            handleCreateTooltipAnimationEnd(
                              "dir",
                              event.currentTarget.getAttribute("data-state"),
                            );
                          }}
                        >
                          {t("workspace.createFolder")}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  ) : null}
                </div>
              </div>
              {rootOpen ? (
                <div
                  className="flex min-h-0 min-w-0 flex-1 flex-col"
                  onMouseDownCapture={handleScrollAreaMouseDownCapture}
                >
                  <ScrollArea overscroll="contain" className="min-h-0 flex-1" type="auto">
                    <RovingFocusGroup asChild ref={explorerTreeRef} orientation="vertical">
                      <div
                        role="tree"
                        aria-label={t("workspace.fileList")}
                        aria-busy={cache[""]?.status === "loading" ? true : undefined}
                      >
                        {renderDirBody("", 0)}
                        <div className="mt-1">{renderPlanItem()}</div>
                      </div>
                    </RovingFocusGroup>
                  </ScrollArea>
                </div>
              ) : (
                <div className="mb-1">{renderPlanItem()}</div>
              )}
            </div>
          </ContextMenuTrigger>
          <WorkspaceFileContextMenuContent
            target={fileContextMenuTarget}
            targetRef={fileContextMenuTargetRef}
            workspaceRoot={workspaceRoot}
            isElectron={isElectron}
            onReveal={handleReveal}
            onRename={handleRenameStartFromMenu}
            onDelete={handleDeleteRequest}
            onAddToThread={onWorkspaceFileAddToThread ? handleAddToThread : undefined}
            onCloseAutoFocus={handleFileContextMenuCloseAutoFocus}
          />
        </ContextMenu>
      </div>

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setDeleteDialogOpen(true);
          } else if (!deleteBusy) {
            dismissDeleteDialog();
          }
        }}
        title={t("workspace.deleteEntryConfirmTitle", { name: deleteTarget?.name ?? "" })}
        description={t(workspacePlatformKey("workspace.deleteEntryConfirmDescription"))}
        confirmLabel={moveToTrashLabel}
        cancelLabel={t("common.cancel")}
        busy={deleteBusy}
        onConfirm={() => handleConfirmMoveToTrash()}
      />

      <AlertDialog
        open={moveDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setMoveDialogOpen(true);
          } else if (!moveBusy) {
            dismissMoveDialog();
          }
        }}
        title={t("workspace.moveEntryConfirmTitle", { name: moveTarget?.sourceName ?? "" })}
        description={
          <>
            {t("workspace.moveEntryConfirmDescription", {
              folder: moveTarget?.targetDirectoryLabel ?? "",
            })}
            {moveError ? (
              <span className="mt-2 block text-destructive/90" role="alert">
                {moveError}
              </span>
            ) : null}
          </>
        }
        confirmLabel={t("workspace.move")}
        cancelLabel={t("common.cancel")}
        variant="default"
        busy={moveBusy}
        onConfirm={() => handleConfirmMove()}
      />

      <AlertDialog
        open={forceDeleteDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setForceDeleteDialogOpen(true);
          } else if (!forceDeleteBusy) {
            dismissForceDeleteDialog();
          }
        }}
        title={t("workspace.forceDeleteConfirmTitle")}
        description={t("workspace.forceDeleteConfirmDescription", { reason: forceDeleteReason })}
        confirmLabel={t("workspace.forceDelete")}
        cancelLabel={t("common.cancel")}
        busy={forceDeleteBusy}
        onConfirm={() => handleForceDelete()}
      />
    </div>
  );
}
