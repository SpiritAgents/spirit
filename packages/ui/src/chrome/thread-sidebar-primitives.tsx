import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Folder } from "@spiritagent/icons/folder";
import { FolderExpanded } from "@spiritagent/icons/folder-expanded";
import { Trash2 } from "lucide-react";
import {
  memo,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "../animated-collapse.js";
import { DESKTOP_INSET_SURFACE } from "../chrome.js";
import { cn } from "../cn.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../context-menu.js";
import { RovingFocusItem } from "../roving-focus-group.js";
import { Spinner } from "../spinner.js";
import { DESKTOP_SIDEBAR_TEXT_CLASS, SESSION_TITLE_RENAME_INPUT_CLASS } from "./chrome-tokens.js";
import {
  sessionRowHoverClass,
  sessionRowRenamingClass,
  sessionRowSelectedClass,
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarSectionChevronClass,
  sidebarSectionHeaderTriggerClass,
} from "./sidebar-styles.js";

export type SidebarSectionContextMenuConfig = {
  ariaLabel: string;
  itemLabel: string;
  icon?: ReactNode;
  disabled?: boolean;
  disabledTitle?: string;
  onSelect(): void;
};

export type SidebarSectionCollapsibleProps = {
  label: string;
  expanded: boolean;
  disabled?: boolean;
  headerClassName?: string;
  onOpenChange(open: boolean): void;
  contextMenu?: SidebarSectionContextMenuConfig;
  children: ReactNode;
};

export function SidebarSectionCollapsible({
  label,
  expanded,
  disabled,
  headerClassName,
  onOpenChange,
  contextMenu,
  children,
}: SidebarSectionCollapsibleProps) {
  const headerTrigger = (
    <AnimatedCollapseTrigger
      disabled={disabled}
      className={cn(sidebarSectionHeaderTriggerClass, headerClassName)}
    >
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        <span className="truncate">{label}</span>
        <ChevronRight
          className={cn(sidebarSectionChevronClass, expanded ? "rotate-90" : "rtl:rotate-180")}
          aria-hidden
          strokeWidth={1.75}
        />
      </span>
    </AnimatedCollapseTrigger>
  );

  return (
    <AnimatedCollapse
      open={expanded}
      onOpenChange={(open) => {
        if (disabled) {
          return;
        }
        onOpenChange(open);
      }}
      className="min-w-0"
    >
      {contextMenu ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{headerTrigger}</ContextMenuTrigger>
          <ContextMenuContent aria-label={contextMenu.ariaLabel}>
            <ContextMenuItem
              variant="destructive"
              disabled={contextMenu.disabled}
              title={contextMenu.disabled ? contextMenu.disabledTitle : undefined}
              onSelect={() => {
                contextMenu.onSelect();
              }}
            >
              {contextMenu.icon ?? <Trash2 aria-hidden strokeWidth={1.75} />}
              {contextMenu.itemLabel}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        headerTrigger
      )}
      <AnimatedCollapseContent className="min-w-0">{children}</AnimatedCollapseContent>
    </AnimatedCollapse>
  );
}

export type SessionRowStatusTone = "blocked" | "completed";

function sessionRowStatusDotClass(tone: SessionRowStatusTone): string {
  return tone === "blocked" ? "bg-yellow-500" : "bg-blue-500";
}

export function SessionRowStatusDot({
  tone,
  label,
}: {
  tone: SessionRowStatusTone;
  label: string;
}) {
  return (
    <span
      className={cn("size-2 shrink-0 rounded-full", sessionRowStatusDotClass(tone))}
      role="status"
      aria-label={label}
    />
  );
}

export type SessionListLoadMoreProps = {
  label: string;
  hiddenCount: number;
  nested?: boolean;
  disabled?: boolean;
  /** Optional RovingFocusItem stop id; when omitted, renders a plain button. */
  tabStopId?: string;
  onLoadMore: () => void;
};

export function SessionListLoadMore({
  label,
  hiddenCount,
  nested,
  disabled,
  tabStopId,
  onLoadMore,
}: SessionListLoadMoreProps) {
  if (hiddenCount <= 0) {
    return null;
  }
  const button = (
    <button
      type="button"
      disabled={disabled}
      onClick={onLoadMore}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      className={cn(
        DESKTOP_INSET_SURFACE,
        "w-full py-1 text-start text-[0.65rem] text-chrome-secondary-label outline-none",
        nested ? "pe-2.5 ps-8" : "px-2.5",
        "rounded-md hover:text-chrome-emphasis/75",
        "focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      {label}
    </button>
  );

  if (tabStopId) {
    return (
      <RovingFocusItem asChild tabStopId={tabStopId} focusable={!disabled}>
        {button}
      </RovingFocusItem>
    );
  }
  return button;
}

export type SessionListRowLabels = {
  running: string;
  blocked: string;
  completed: string;
  renameThread?: string;
};

export type SessionListRowProps = {
  sessionKey: string;
  /** Populates `data-session-id` when provided. */
  sessionId?: string;
  /** Populates `data-session-path` when provided. */
  sessionPath?: string;
  displayName: string;
  isBusy?: boolean;
  isBlocked?: boolean;
  showCompletedUnseen?: boolean;
  nested: boolean;
  selected: boolean;
  disabled?: boolean;
  translucency?: boolean;
  labels: SessionListRowLabels;
  showNativeTitle?: boolean;
  /** Optional RovingFocusItem stop id; when omitted, renders a plain button. */
  tabStopId?: string;
  draggable?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd?: (event: DragEvent<HTMLButtonElement>) => void;
  onSelect: () => void;
  renaming?: boolean;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: () => void;
};

export const SessionListRow = memo(function SessionListRow({
  sessionId,
  sessionPath,
  displayName,
  isBusy,
  isBlocked,
  showCompletedUnseen,
  nested,
  selected,
  disabled,
  translucency,
  labels,
  showNativeTitle = true,
  tabStopId,
  draggable,
  onDragStart,
  onDragEnd,
  onSelect,
  renaming = false,
  renameValue = "",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
}: SessionListRowProps) {
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const statusLabel =
    isBusy && !isBlocked
      ? labels.running
      : !selected && isBlocked
        ? labels.blocked
        : !selected && showCompletedUnseen
          ? labels.completed
          : null;
  const hasIndicator = statusLabel !== null;

  useLayoutEffect(() => {
    if (!renaming) {
      return;
    }
    skipBlurCommitRef.current = false;
    const input = renameInputRef.current;
    if (!input) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      input.select();
    });
    return () => cancelAnimationFrame(frameId);
  }, [renaming]);

  const rowClassName = cn(
    "flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-2.5 text-start text-sm outline-none",
    sidebarInteractionMotionClass,
    "h-[34px]",
    selected
      ? sessionRowSelectedClass(translucency)
      : cn(
          sidebarItemDefaultTextClass,
          renaming ? sessionRowRenamingClass(translucency) : sessionRowHoverClass(translucency),
        ),
  );

  const leading =
    nested || hasIndicator ? (
      <span
        className="flex w-3.5 shrink-0 items-center justify-center"
        aria-hidden={hasIndicator ? undefined : true}
      >
        {isBusy && !isBlocked ? (
          <Spinner
            className="size-3 shrink-0 text-foreground"
            role="status"
            aria-label={labels.running}
          />
        ) : !selected && isBlocked ? (
          <SessionRowStatusDot tone="blocked" label={labels.blocked} />
        ) : !selected && showCompletedUnseen ? (
          <SessionRowStatusDot tone="completed" label={labels.completed} />
        ) : null}
      </span>
    ) : null;

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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
      onRenameCommit?.();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      skipBlurCommitRef.current = true;
      onRenameCancel?.();
    }
  };

  if (renaming) {
    return (
      <div data-session-id={sessionId} data-session-path={sessionPath} className={rowClassName}>
        {leading}
        <input
          ref={renameInputRef}
          dir="auto"
          value={renameValue}
          className={cn(SESSION_TITLE_RENAME_INPUT_CLASS, "flex-1 basis-0")}
          aria-label={labels.renameThread ?? "Rename Thread"}
          onChange={(event) => onRenameValueChange?.(event.target.value)}
          onKeyDown={handleRenameKeyDown}
          onBlur={() => {
            if (!skipBlurCommitRef.current) {
              onRenameCommit?.();
            }
            skipBlurCommitRef.current = false;
          }}
        />
      </div>
    );
  }

  const button = (
    <button
      type="button"
      data-session-id={sessionId}
      data-session-path={sessionPath}
      disabled={disabled}
      draggable={draggable}
      aria-label={statusLabel ? `${displayName}, ${statusLabel}` : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDoubleClick={(event) => {
        if (!onRenameStart || disabled || isBusy) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onRenameStart();
      }}
      className={rowClassName}
    >
      {leading}
      <span
        className={cn("min-w-0 flex-1 basis-0 truncate", DESKTOP_SIDEBAR_TEXT_CLASS)}
        title={showNativeTitle ? displayName : undefined}
      >
        {displayName}
      </span>
    </button>
  );

  if (tabStopId) {
    return (
      <RovingFocusItem asChild tabStopId={tabStopId} active={selected} focusable={!disabled}>
        {button}
      </RovingFocusItem>
    );
  }
  return button;
});

export type WorkspaceSessionGroupShellProps = {
  groupId: string;
  label: string;
  rootPath: string | null;
  expanded: boolean;
  disabled?: boolean;
  translucency?: boolean;
  onOpenChange(open: boolean): void;
  /** Optional RovingFocusItem stop id for the workspace header trigger. */
  tabStopId?: string;
  trailingAction?: ReactNode;
  /** Keep chevron visible in place of folder icon when hovered/pressed/dragging. */
  showHoverChrome?: boolean;
  isDragging?: boolean;
  isPressing?: boolean;
  workspaceReorderActive?: boolean;
  groupNodeRef?(node: HTMLElement | null): void;
  headerPointerHandlers?: {
    onPointerDown(event: PointerEvent<HTMLElement>): void;
  };
  onHeaderClickCapture?(event: MouseEvent<HTMLElement>): void;
  onHeaderMouseEnter?: () => void;
  onHeaderMouseLeave?: () => void;
  children: ReactNode;
};

export const WorkspaceSessionGroupShell = memo(function WorkspaceSessionGroupShell({
  groupId,
  label,
  rootPath,
  expanded,
  disabled,
  translucency,
  onOpenChange,
  tabStopId,
  trailingAction,
  showHoverChrome = false,
  isDragging = false,
  isPressing = false,
  workspaceReorderActive = false,
  groupNodeRef,
  headerPointerHandlers,
  onHeaderClickCapture,
  onHeaderMouseEnter,
  onHeaderMouseLeave,
  children,
}: WorkspaceSessionGroupShellProps) {
  const trigger = (
    <AnimatedCollapseTrigger
      disabled={disabled}
      className={cn(
        "flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden px-2.5 text-start text-sm",
        "bg-transparent outline-none",
        sidebarInteractionMotionClass,
      )}
      data-sidebar-row-primary=""
      title={rootPath ?? label}
      data-workspace-path={rootPath ?? groupId}
    >
      <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
        {expanded ? (
          <FolderExpanded
            className={cn(
              "size-3.5",
              showHoverChrome
                ? "hidden"
                : "group-hover/workspace-row:hidden group-has-[button:focus-visible]/workspace-row:hidden",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        ) : (
          <Folder
            className={cn(
              "size-3.5",
              showHoverChrome
                ? "hidden"
                : "group-hover/workspace-row:hidden group-has-[button:focus-visible]/workspace-row:hidden",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        )}
        <ChevronRight
          className={cn(
            "absolute size-3.5 transition-transform duration-150",
            showHoverChrome
              ? "inline-flex"
              : "hidden group-hover/workspace-row:inline-flex group-has-[button:focus-visible]/workspace-row:inline-flex",
            expanded ? "rotate-90" : "rtl:rotate-180",
          )}
          aria-hidden
          strokeWidth={1.75}
        />
      </span>
      <span className={cn("truncate", DESKTOP_SIDEBAR_TEXT_CLASS)}>{label}</span>
    </AnimatedCollapseTrigger>
  );

  return (
    <div
      ref={groupNodeRef}
      data-workspace-group-id={groupId}
      data-workspace-reorder-dragging={isDragging ? "" : undefined}
      className={cn(
        "min-w-0",
        isDragging && "spirit-workspace-group-reorder-grabbing",
        workspaceReorderActive && !isDragging && "pointer-events-none",
      )}
      aria-grabbed={isDragging ? true : undefined}
    >
      <AnimatedCollapse open={expanded} onOpenChange={onOpenChange} className="min-w-0">
        <div
          className={cn(
            "group/workspace-row flex h-[34px] w-full min-w-0 items-center overflow-hidden rounded-md",
            "has-[[data-sidebar-row-primary]:focus-visible]:before:ring-2 has-[[data-sidebar-row-primary]:focus-visible]:before:ring-inset has-[[data-sidebar-row-primary]:focus-visible]:before:ring-ring/50",
            sidebarItemDefaultTextClass,
            isDragging ? sessionRowSelectedClass(translucency) : sessionRowHoverClass(translucency),
            isPressing && !isDragging && "spirit-workspace-group-reorder-grab",
            isDragging && "select-none touch-none",
          )}
          onMouseEnter={onHeaderMouseEnter}
          onMouseLeave={onHeaderMouseLeave}
          onClickCapture={onHeaderClickCapture}
          {...headerPointerHandlers}
        >
          {tabStopId ? (
            <RovingFocusItem asChild tabStopId={tabStopId} focusable={!disabled}>
              {trigger}
            </RovingFocusItem>
          ) : (
            trigger
          )}
          {trailingAction}
        </div>
        <AnimatedCollapseContent className="min-w-0">{children}</AnimatedCollapseContent>
      </AnimatedCollapse>
    </div>
  );
});
