import { memo, useLayoutEffect, useRef, type DragEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { useOptionalSessionListGitTooltipContext } from "@/components/session-list-git-tooltip";
import type { SessionListItem } from "@spiritagent/api/types";
import { RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { Spinner } from "@spiritagent/ui/spinner";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import { SESSION_TITLE_RENAME_INPUT_CLASS } from "@/lib/desktop-chrome";
import { DESKTOP_SIDEBAR_TEXT_CLASS } from "@/lib/desktop-typography";
import {
  isSidebarSessionDragBlockedTarget,
  setSidebarSessionDragData,
} from "@/lib/sidebar-session-drag";
import { cn } from "@spiritagent/ui/cn";

import { SessionRowActionsMenu, type SessionRowActionsConfig } from "./row-action-menus";

import {
  sessionRowHoverClass,
  sessionRowRenamingClass,
  sessionRowSelectedClass,
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
} from "@spiritagent/ui/chrome/sidebar-styles";

type SessionRowStatusTone = "blocked" | "completed";

function sessionRowStatusDotClass(tone: SessionRowStatusTone): string {
  return tone === "blocked" ? "bg-yellow-500" : "bg-blue-500";
}

function SessionRowStatusDot({ tone, label }: { tone: SessionRowStatusTone; label: string }) {
  return (
    <span
      className={cn("size-2 shrink-0 rounded-full", sessionRowStatusDotClass(tone))}
      role="status"
      aria-label={label}
    />
  );
}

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
          "w-full py-1 text-left text-[0.65rem] text-chrome-secondary-label outline-none",
          nested ? "pr-2.5 pl-8" : "px-2.5",
          "rounded-md hover:text-chrome-emphasis/75",
          "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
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
  session?: SessionListItem;
  sessionActions?: SessionRowActionsConfig;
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
  session,
  sessionActions,
}: SessionListRowProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const gitTooltipContext = useOptionalSessionListGitTooltipContext();
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);
  const sessionDragEnabled = Boolean(split) && !disabled && !isBusy && !renaming;
  const hasIndicator = (isBusy && !isBlocked) || (!selected && (isBlocked || showCompletedUnseen));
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

  const hasOverflowActions = Boolean(
    session &&
    sessionActions &&
    (sessionActions.canTogglePinSession ||
      sessionActions.canRenameSession ||
      sessionActions.canDeleteSession),
  );

  const rowSurfaceClassName = cn(
    "group/session-row flex h-8 w-full min-w-0 items-center overflow-hidden rounded-md",
    "has-[[data-sidebar-row-primary]:focus-visible]:ring-2 has-[[data-sidebar-row-primary]:focus-visible]:ring-inset has-[[data-sidebar-row-primary]:focus-visible]:ring-ring/50",
    sidebarInteractionMotionClass,
    selected
      ? sessionRowSelectedClass(translucency)
      : cn(
          sidebarItemDefaultTextClass,
          renaming ? sessionRowRenamingClass(translucency) : sessionRowHoverClass(translucency),
        ),
  );

  const rowClassName = cn(
    "flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-2.5 text-left text-sm outline-none",
    "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
    sidebarInteractionMotionClass,
    "h-8",
    selected
      ? sessionRowSelectedClass(translucency)
      : cn(
          sidebarItemDefaultTextClass,
          renaming ? sessionRowRenamingClass(translucency) : sessionRowHoverClass(translucency),
        ),
  );

  const leading =
    nested || hasIndicator ? (
      <span className="flex w-3.5 shrink-0 items-center justify-center" aria-hidden>
        {isBusy && !isBlocked ? (
          <Spinner className="size-3 shrink-0 text-foreground" aria-label={t("common.running")} />
        ) : !selected && isBlocked ? (
          <SessionRowStatusDot tone="blocked" label={t("threadSidebar.threadBlocked")} />
        ) : !selected && showCompletedUnseen ? (
          <SessionRowStatusDot tone="completed" label={t("threadSidebar.threadCompleted")} />
        ) : null}
      </span>
    ) : null;

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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

  const handleSessionDragStart = (event: DragEvent<HTMLButtonElement>) => {
    if (!split || !sessionDragEnabled || isSidebarSessionDragBlockedTarget(event.target)) {
      event.preventDefault();
      return;
    }
    const payload = { kind: "stored" as const, sessionId };
    setSidebarSessionDragData(event.dataTransfer, payload);
    split.startSidebarSessionDrag(payload);
  };

  const handleSessionDragEnd = () => {
    split?.clearSidebarSessionDrag();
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

  if (hasOverflowActions && session && sessionActions) {
    return (
      <div data-session-id={sessionId} className={rowSurfaceClassName}>
        <RovingFocusItem
          asChild
          tabStopId={`session:${sessionId}`}
          active={selected}
          focusable={!disabled}
        >
          <button
            type="button"
            data-session-id={sessionId}
            data-sidebar-row-primary=""
            disabled={disabled}
            draggable={sessionDragEnabled}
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
            className={cn(
              "flex h-8 min-w-0 flex-1 items-center gap-2 overflow-hidden bg-transparent px-2.5 text-left text-sm outline-none",
              sidebarInteractionMotionClass,
            )}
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
        <SessionRowActionsMenu
          session={session}
          disabled={disabled}
          translucency={translucency}
          actions={sessionActions}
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
