import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { useOptionalSessionListGitTooltipContext } from "@/components/session-list-git-tooltip";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { Spinner } from "@spiritagent/ui/spinner";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import { SESSION_TITLE_RENAME_INPUT_CLASS } from "@/lib/desktop-chrome";
import { DESKTOP_SIDEBAR_TEXT_CLASS } from "@/lib/desktop-typography";
import {
  isSidebarSessionDragBlockedTarget,
  setSidebarSessionDragData,
} from "@/lib/sidebar-session-drag";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { SessionRowStatusDot } from "@spiritagent/ui/chrome/thread-sidebar-primitives";
import { cn } from "@spiritagent/ui/cn";

import {
  sessionRowHoverClass,
  sessionRowRenamingClass,
  sessionRowSelectedClass,
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
} from "@spiritagent/ui/chrome/sidebar-styles";

export type SessionListLoadMoreProps = {
  tabStopId: string;
  hiddenCount: number;
  nested?: boolean;
  disabled?: boolean;
  onLoadMore: () => void;
};

export function SessionListLoadMore({
  tabStopId,
  hiddenCount,
  nested,
  disabled,
  onLoadMore,
}: SessionListLoadMoreProps) {
  const { t } = useTranslation();
  if (hiddenCount <= 0) {
    return null;
  }
  return (
    <RovingFocusItem asChild tabStopId={tabStopId} focusable={!disabled}>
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
        {t("threadSidebar.loadMoreThreads")}
      </button>
    </RovingFocusItem>
  );
}

export type SessionListRowProps = {
  sessionId: string;
  displayName: string;
  gitBranch?: string;
  isBusy?: boolean;
  isBlocked?: boolean;
  showCompletedUnseen?: boolean;
  nested: boolean;
  selected: boolean;
  disabled?: boolean;
  translucency?: boolean;
  onSelectSession(sessionId: string): void;
  renaming?: boolean;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: () => void;
};

export const SessionListRow = memo(function SessionListRow({
  sessionId,
  displayName,
  gitBranch,
  isBusy,
  isBlocked,
  showCompletedUnseen,
  nested,
  selected,
  disabled,
  translucency,
  onSelectSession,
  renaming = false,
  renameValue = "",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
}: SessionListRowProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const gitTooltipContext = useOptionalSessionListGitTooltipContext();
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const sessionDragEnabled = Boolean(split) && !disabled && !isBusy && !renaming;
  const statusLabel =
    isBusy && !isBlocked
      ? t("common.running")
      : !selected && isBlocked
        ? t("threadSidebar.threadBlocked")
        : !selected && showCompletedUnseen
          ? t("threadSidebar.threadCompleted")
          : null;
  const hasIndicator = statusLabel !== null;
  const showGitTooltip = Boolean(gitBranch?.trim()) && gitTooltipContext !== null;

  useLayoutEffect(() => {
    if (!renaming) {
      return;
    }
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
            aria-label={t("common.running")}
          />
        ) : !selected && isBlocked ? (
          <SessionRowStatusDot tone="blocked" label={t("threadSidebar.threadBlocked")} />
        ) : !selected && showCompletedUnseen ? (
          <SessionRowStatusDot tone="completed" label={t("threadSidebar.threadCompleted")} />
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
      onRenameCancel?.();
    }
  };

  const ownsSessionDragRef = useRef(false);
  const clearSidebarSessionDrag = split?.clearSidebarSessionDrag;
  const handleSessionDragEnd = useCallback(() => {
    if (ownsSessionDragRef.current) {
      ownsSessionDragRef.current = false;
      clearSidebarSessionDrag?.();
    }
  }, [clearSidebarSessionDrag]);

  // A drop can finish in another component before the source receives dragend.
  useLayoutEffect(() => {
    if (!split?.sidebarSessionDragActive) {
      ownsSessionDragRef.current = false;
    }
  }, [split?.sidebarSessionDragActive]);

  // A paged-out or replaced button can no longer bubble dragend to React.
  useLayoutEffect(() => {
    if (!renaming) {
      return handleSessionDragEnd;
    }
  }, [handleSessionDragEnd, renaming]);

  const handleSessionDragStart = (event: DragEvent<HTMLButtonElement>) => {
    if (!split || !sessionDragEnabled || isSidebarSessionDragBlockedTarget(event.target)) {
      event.preventDefault();
      return;
    }
    const payload = { kind: "stored" as const, sessionId };
    setSidebarSessionDragData(event.dataTransfer, payload);
    ownsSessionDragRef.current = true;
    split.startSidebarSessionDrag(payload);
  };

  if (renaming) {
    return (
      <div data-session-id={sessionId} className={rowClassName}>
        {leading}
        <input
          ref={renameInputRef}
          value={renameValue}
          className={cn(SESSION_TITLE_RENAME_INPUT_CLASS, "flex-1 basis-0")}
          aria-label={t("threadSidebar.renameThread")}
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

  return (
    <RovingFocusItem
      asChild
      tabStopId={`session:${sessionId}`}
      active={selected}
      focusable={!disabled}
    >
      <button
        type="button"
        data-session-id={sessionId}
        disabled={disabled}
        draggable={sessionDragEnabled}
        aria-label={statusLabel ? `${displayName}, ${statusLabel}` : undefined}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelectSession(sessionId)}
        onDragStart={handleSessionDragStart}
        onDragEnd={handleSessionDragEnd}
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
          title={showGitTooltip ? undefined : displayName}
        >
          {displayName}
        </span>
      </button>
    </RovingFocusItem>
  );
});
