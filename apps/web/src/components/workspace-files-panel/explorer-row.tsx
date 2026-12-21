import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import type { WorkspaceExplorerContextTarget } from "@/components/workspace-file-context-menu";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { cn } from "@spiritagent/ui/cn";

import { isElementRtl } from "@/lib/direction";
import {
  EXPLORER_DIR_CHEVRON_CLASS,
  EXPLORER_ROW_ICON_CLASS,
  EXPLORER_ROW_TRIGGER_CLASS,
  explorerRowPaddingLeft,
  focusRenameInput,
} from "./helpers";

export const EXPLORER_ROW_LEADING_SPACER = (
  <span className="inline-block w-4 shrink-0" aria-hidden />
);

export type ExplorerRowProps = {
  target: WorkspaceExplorerContextTarget;
  childRel: string;
  dirRel: string;
  parentDirRel: string;
  chainRels: readonly string[];
  depth: number;
  expanded: boolean;
  selected: boolean;
  ignored: boolean;
  renaming: boolean;
  renameValue: string;
  renameError: string;
  onRenameValueChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onFileClick: (childRel: string) => void;
  onDirectoryClick: (dirRel: string, chainRels: readonly string[]) => void;
  dropHighlight: boolean;
  dragEnabled: boolean;
  onDragStart: (
    event: DragEvent<HTMLButtonElement>,
    target: WorkspaceExplorerContextTarget,
  ) => void;
  onDirectoryDragOver: (event: DragEvent<HTMLElement>, directoryRel: string) => void;
  onDirectoryDrop: (event: DragEvent<HTMLElement>, targetDirectoryRel: string) => void;
  parentTabStopId: string | null;
  firstChildTabStopId: string | null;
  onNavigateToTabStop: (tabStopId: string) => void;
  onFocusRoot: () => void;
  ariaPosInSet: number;
  ariaSetSize: number;
  /** Display name when merging directory chains; defaults to `target.name`. */
  label?: string;
};

export const ExplorerRow = memo(function ExplorerRow({
  target,
  childRel,
  dirRel,
  parentDirRel,
  chainRels,
  depth,
  expanded,
  selected,
  ignored,
  renaming,
  renameValue,
  renameError,
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onFileClick,
  onDirectoryClick,
  dropHighlight,
  dragEnabled,
  onDragStart,
  onDirectoryDragOver,
  onDirectoryDrop,
  parentTabStopId,
  firstChildTabStopId,
  onNavigateToTabStop,
  onFocusRoot,
  ariaPosInSet,
  ariaSetSize,
  label,
}: ExplorerRowProps) {
  const { t } = useTranslation();
  const renameErrorId = useId();
  const rowLabel = label ?? target.name;
  const isDir = target.kind === "dir";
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

  const handleRowClick = useCallback(() => {
    if (isDir) {
      onDirectoryClick(dirRel, chainRels);
    } else {
      onFileClick(childRel);
    }
  }, [chainRels, childRel, dirRel, isDir, onDirectoryClick, onFileClick]);

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (
        event.defaultPrevented ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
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
    },
    [onRenameCancel, onRenameCommit],
  );

  const handleTreeItemKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const rtl = isElementRtl(event.currentTarget);
      const expandKey = rtl ? "ArrowLeft" : "ArrowRight";
      const collapseKey = rtl ? "ArrowRight" : "ArrowLeft";
      if (isDir) {
        if (event.key === expandKey && !expanded) {
          onDirectoryClick(dirRel, chainRels);
          return;
        }
        if (event.key === collapseKey && expanded) {
          onDirectoryClick(dirRel, chainRels);
          return;
        }
        if (event.key === expandKey && expanded) {
          if (firstChildTabStopId !== null) {
            onNavigateToTabStop(firstChildTabStopId);
          }
          return;
        }
      }
      if (event.key === collapseKey) {
        if (parentTabStopId !== null) {
          onNavigateToTabStop(parentTabStopId);
        } else {
          onFocusRoot();
        }
      }
    },
    [
      chainRels,
      dirRel,
      expanded,
      firstChildTabStopId,
      isDir,
      onDirectoryClick,
      onFocusRoot,
      onNavigateToTabStop,
      parentTabStopId,
    ],
  );

  const handleRowDragStart = useCallback(
    (event: DragEvent<HTMLButtonElement>) => {
      onDragStart(event, target);
    },
    [onDragStart, target],
  );

  const handleRowDragOver = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.stopPropagation();
      onDirectoryDragOver(event, isDir ? dirRel : parentDirRel);
    },
    [dirRel, isDir, onDirectoryDragOver, parentDirRel],
  );

  const handleRowDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.stopPropagation();
      onDirectoryDrop(event, isDir ? dirRel : parentDirRel);
    },
    [dirRel, isDir, onDirectoryDrop, parentDirRel],
  );

  const rowClassName = cn(
    EXPLORER_ROW_TRIGGER_CLASS,
    selected && "before:bg-canvas-hover",
    dropHighlight && "before:bg-primary/15",
  );
  const labelClassName = cn("min-w-0 truncate", ignored && "text-foreground/60");
  const paddingInlineStart = `${explorerRowPaddingLeft(depth)}px`;
  const rowStyle = { paddingInlineStart };

  const icon = isDir ? (
    expanded ? (
      <ChevronDown className={EXPLORER_DIR_CHEVRON_CLASS} aria-hidden strokeWidth={1.75} />
    ) : (
      <ChevronRight
        className={`${EXPLORER_DIR_CHEVRON_CLASS} rtl:rotate-180`}
        aria-hidden
        strokeWidth={1.75}
      />
    )
  ) : (
    <WorkspaceFileIcon name={target.name} kind={target.kind} className={EXPLORER_ROW_ICON_CLASS} />
  );

  const rowTrigger = renaming ? (
    <div
      className={rowClassName}
      style={rowStyle}
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={ariaPosInSet}
      aria-setsize={ariaSetSize}
      aria-selected={selected}
      aria-expanded={isDir ? expanded : undefined}
    >
      {EXPLORER_ROW_LEADING_SPACER}
      {icon}
      <input
        ref={renameInputRef}
        type="text"
        className="min-w-0 flex-1 rounded border border-border/60 bg-background px-1 py-0 text-xs outline-none focus:border-ring"
        value={renameValue}
        aria-label={t("workspace.rename")}
        aria-invalid={renameError ? true : undefined}
        aria-describedby={renameError ? renameErrorId : undefined}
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
    </div>
  ) : (
    <RovingFocusItem asChild tabStopId={`entry:${target.relativePath}`} active={selected}>
      <button
        type="button"
        role="treeitem"
        draggable={dragEnabled || undefined}
        className={rowClassName}
        style={rowStyle}
        aria-level={depth + 1}
        aria-posinset={ariaPosInSet}
        aria-setsize={ariaSetSize}
        aria-selected={selected}
        aria-expanded={isDir ? expanded : undefined}
        data-explorer-context-path={target.relativePath}
        data-explorer-context-kind={target.kind}
        data-explorer-context-name={target.name}
        {...(dragEnabled && isDir ? { "data-explorer-folder-drop": target.relativePath } : {})}
        onClick={handleRowClick}
        onKeyDown={handleTreeItemKeyDown}
        onDragStart={dragEnabled ? handleRowDragStart : undefined}
        onDragOver={dragEnabled ? handleRowDragOver : undefined}
        onDrop={dragEnabled ? handleRowDrop : undefined}
      >
        {EXPLORER_ROW_LEADING_SPACER}
        {icon}
        <span className={labelClassName}>{rowLabel}</span>
      </button>
    </RovingFocusItem>
  );

  return (
    <div className="min-w-0">
      {rowTrigger}
      {renaming && renameError ? (
        <p
          id={renameErrorId}
          role="alert"
          className="py-0.5 ps-1 text-muted-foreground"
          style={{ paddingInlineStart }}
        >
          {renameError}
        </p>
      ) : null}
    </div>
  );
});
