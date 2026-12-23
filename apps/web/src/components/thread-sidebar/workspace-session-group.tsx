import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Folder } from "@spiritagent/icons/folder";
import { FolderExpanded } from "@spiritagent/icons/folder-expanded";
import { Plus } from "@spiritagent/icons/plus";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { SessionListGitTooltip } from "@/components/session-list-git-tooltip";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import { Button } from "@spiritagent/ui/button";
import { DESKTOP_INSET_SURFACE_FLUSH } from "@spiritagent/ui/chrome";
import { RovingFocusAction, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useOptionalConversationSplitSidebarDrag } from "@/contexts/conversation-split-context";
import { DESKTOP_SIDEBAR_TEXT_CLASS } from "@/lib/desktop-typography";
import { setSidebarSessionDragData } from "@/lib/sidebar-session-drag";
import { cn } from "@spiritagent/ui/cn";

import { SessionListLoadMore, SessionListRow } from "./session-list-row";
import {
  sessionRowHoverClass,
  sessionRowSelectedClass,
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarItemHoverClass,
} from "@spiritagent/ui/chrome/sidebar-styles";
import type { SessionWorkspaceGroup } from "./types";

type WorkspaceSessionGroupCollapsibleProps = {
  group: SessionWorkspaceGroup;
  expanded: boolean;
  disabled?: boolean;
  translucency?: boolean;
  visibleCount: number;
  unseenCompletedSessionIds?: ReadonlySet<string>;
  isSessionSelected(sessionId: string): boolean;
  onOpenChange(groupId: string, open: boolean): void;
  onSelectSession(sessionId: string): void;
  onLoadMore(groupId: string, total: number): void;
  onNewThreadInWorkspace?: (workspaceRoot: string) => void;
  newThreadBusy?: boolean;
  renamingSessionId?: string | null;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: (sessionId: string) => void;
  canRenameSession?: boolean;
  onRegisterGroupNode?(groupId: string, node: HTMLElement | null): void;
  getHeaderPointerHandlers?(groupId: string): {
    onPointerDown(event: PointerEvent<HTMLElement>): void;
  };
  onHeaderClickCapture?(event: MouseEvent<HTMLElement>): void;
  isDragging?: boolean;
  isPressing?: boolean;
  workspaceReorderActive?: boolean;
};

export const WorkspaceSessionGroupCollapsible = memo(function WorkspaceSessionGroupCollapsible({
  group,
  expanded,
  disabled,
  translucency,
  visibleCount,
  unseenCompletedSessionIds,
  isSessionSelected,
  onOpenChange,
  onSelectSession,
  onLoadMore,
  onNewThreadInWorkspace,
  newThreadBusy = false,
  renamingSessionId = null,
  renameValue = "",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
  canRenameSession = false,
  onRegisterGroupNode,
  getHeaderPointerHandlers,
  onHeaderClickCapture,
  isDragging = false,
  isPressing = false,
  workspaceReorderActive = false,
}: WorkspaceSessionGroupCollapsibleProps) {
  const { t } = useTranslation();
  const splitDrag = useOptionalConversationSplitSidebarDrag();
  const groupNodeInnerRef = useRef<HTMLDivElement | null>(null);
  const workspaceRoot = group.rootPath?.trim() ?? "";
  const workspaceNewThreadDragEnabled =
    Boolean(splitDrag) && Boolean(workspaceRoot) && !disabled && !newThreadBusy;
  const [workspaceRowHovered, setWorkspaceRowHovered] = useState(false);
  const [plusTooltipAnchorLocked, setPlusTooltipAnchorLocked] = useState(false);
  const showWorkspaceRowHoverChrome = workspaceRowHovered || isDragging || isPressing;

  const visibleSessions = useMemo(
    () => group.sessions.slice(0, visibleCount),
    [group.sessions, visibleCount],
  );
  const hiddenSessionCount = group.sessions.length - visibleSessions.length;

  const groupNodeRef = useCallback(
    (node: HTMLDivElement | null) => {
      groupNodeInnerRef.current = node;
      onRegisterGroupNode?.(group.id, node);
    },
    [group.id, onRegisterGroupNode],
  );

  const headerPointerHandlers = useMemo(
    () => getHeaderPointerHandlers?.(group.id),
    [getHeaderPointerHandlers, group.id],
  );

  const handleCollapseOpenChange = useCallback(
    (open: boolean) => {
      if (disabled) {
        return;
      }
      onOpenChange(group.id, open);
    },
    [disabled, group.id, onOpenChange],
  );

  const handleLoadMore = useCallback(() => {
    onLoadMore(group.id, group.sessions.length);
  }, [group.id, group.sessions.length, onLoadMore]);

  // AnimatedCollapseContent skips height variable writes while settled open, so refresh it
  // synchronously before paint when drag-reorder freezes the expanded height via CSS.
  useLayoutEffect(() => {
    if (!isDragging) {
      return;
    }
    const content = groupNodeInnerRef.current?.querySelector(
      '[data-slot="animated-collapse-content"]',
    );
    if (!(content instanceof HTMLElement) || content.getAttribute("data-state") !== "open") {
      return;
    }
    const inner = content.firstElementChild;
    if (inner instanceof HTMLElement) {
      content.style.setProperty("--spirit-collapsible-content-height", `${inner.scrollHeight}px`);
    }
  }, [isDragging]);

  return (
    <div
      ref={groupNodeRef}
      data-workspace-group-id={group.id}
      data-workspace-reorder-dragging={isDragging ? "" : undefined}
      className={cn(
        "min-w-0",
        isDragging && "spirit-workspace-group-reorder-grabbing",
        workspaceReorderActive && !isDragging && "pointer-events-none",
      )}
      aria-grabbed={isDragging ? true : undefined}
    >
      <AnimatedCollapse open={expanded} onOpenChange={handleCollapseOpenChange} className="min-w-0">
        <div
          className={cn(
            "group/workspace-row flex h-[34px] w-full min-w-0 items-center overflow-hidden rounded-md",
            "has-[[data-sidebar-row-primary]:focus-visible]:before:ring-2 has-[[data-sidebar-row-primary]:focus-visible]:before:ring-inset has-[[data-sidebar-row-primary]:focus-visible]:before:ring-ring/50",
            sidebarItemDefaultTextClass,
            isDragging ? sessionRowSelectedClass(translucency) : sessionRowHoverClass(translucency),
            isPressing && !isDragging && "spirit-workspace-group-reorder-grab",
            isDragging && "select-none touch-none",
          )}
          onMouseEnter={() => {
            if (workspaceReorderActive && !isDragging) {
              return;
            }
            setWorkspaceRowHovered(true);
          }}
          onMouseLeave={() => {
            if (isDragging) {
              return;
            }
            setWorkspaceRowHovered(false);
          }}
          onClickCapture={onHeaderClickCapture}
          {...headerPointerHandlers}
        >
          <RovingFocusItem asChild tabStopId={`workspace:${group.id}`} focusable={!disabled}>
            <AnimatedCollapseTrigger
              disabled={disabled}
              className={cn(
                "flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden px-2.5 text-start text-sm",
                "bg-transparent outline-none",
                sidebarInteractionMotionClass,
              )}
              data-sidebar-row-primary=""
              title={group.rootPath ?? group.label}
              data-workspace-path={group.rootPath ?? group.id}
            >
              <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                {expanded ? (
                  <FolderExpanded
                    className={cn(
                      "size-3.5",
                      showWorkspaceRowHoverChrome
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
                      showWorkspaceRowHoverChrome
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
                    showWorkspaceRowHoverChrome
                      ? "inline-flex"
                      : "hidden group-hover/workspace-row:inline-flex group-has-[button:focus-visible]/workspace-row:inline-flex",
                    expanded ? "rotate-90" : "rtl:rotate-180",
                  )}
                  aria-hidden
                  strokeWidth={1.75}
                />
              </span>
              <span className={cn("truncate", DESKTOP_SIDEBAR_TEXT_CLASS)}>{group.label}</span>
            </AnimatedCollapseTrigger>
          </RovingFocusItem>
          {onNewThreadInWorkspace && workspaceRoot ? (
            <Tooltip
              delayDuration={300}
              disableHoverableContent
              onOpenChange={setPlusTooltipAnchorLocked}
            >
              <TooltipTrigger asChild>
                <RovingFocusAction tabStopId={`workspace:${group.id}`}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-workspace-new-thread=""
                    draggable={workspaceNewThreadDragEnabled}
                    className={cn(
                      "me-0.5 size-6 shrink-0",
                      workspaceRowHovered || plusTooltipAnchorLocked
                        ? "pointer-events-auto visible"
                        : "pointer-events-none invisible group-hover/workspace-row:pointer-events-auto group-hover/workspace-row:visible group-focus-within/workspace-row:pointer-events-auto group-focus-within/workspace-row:visible",
                      sidebarItemDefaultTextClass,
                      sidebarInteractionMotionClass,
                      sidebarItemHoverClass(translucency),
                      DESKTOP_INSET_SURFACE_FLUSH,
                    )}
                    disabled={disabled || newThreadBusy}
                    aria-label={t("threadSidebar.newThreadInWorkspace", { workspace: group.label })}
                    onClick={() => onNewThreadInWorkspace(workspaceRoot)}
                    onDragStart={(event) => {
                      if (!splitDrag || !workspaceNewThreadDragEnabled) {
                        event.preventDefault();
                        return;
                      }
                      const payload = {
                        kind: "new-in-workspace" as const,
                        workspaceRoot,
                      };
                      setSidebarSessionDragData(event.dataTransfer, payload);
                      splitDrag.startSidebarSessionDrag(payload);
                    }}
                    onDragEnd={() => splitDrag?.clearSidebarSessionDrag()}
                  >
                    <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
                  </Button>
                </RovingFocusAction>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {t("threadSidebar.newThreadInWorkspace", { workspace: group.label })}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>

        <AnimatedCollapseContent className="min-w-0">
          <SessionListGitTooltip>
            <SessionListGitTooltip.Zone className="flex min-w-0 flex-col">
              {visibleSessions.map((session) => {
                const isRenaming = renamingSessionId === session.sessionId;
                return (
                  <SessionListGitTooltip.Row key={session.sessionId} session={session}>
                    <SessionListRow
                      sessionId={session.sessionId}
                      displayName={session.displayName}
                      gitBranch={session.gitBranch}
                      isBusy={session.isBusy}
                      isBlocked={session.isBlocked}
                      showCompletedUnseen={
                        unseenCompletedSessionIds?.has(session.sessionId) === true
                      }
                      nested
                      selected={isSessionSelected(session.sessionId)}
                      disabled={disabled}
                      translucency={translucency}
                      onSelectSession={onSelectSession}
                      renaming={isRenaming}
                      renameValue={isRenaming ? renameValue : undefined}
                      onRenameValueChange={isRenaming ? onRenameValueChange : undefined}
                      onRenameCommit={isRenaming ? onRenameCommit : undefined}
                      onRenameCancel={isRenaming ? onRenameCancel : undefined}
                      onRenameStart={canRenameSession ? onRenameStart : undefined}
                    />
                  </SessionListGitTooltip.Row>
                );
              })}
              <SessionListLoadMore
                tabStopId={`workspace-load-more:${group.id}`}
                hiddenCount={hiddenSessionCount}
                nested
                disabled={disabled}
                onLoadMore={handleLoadMore}
              />
            </SessionListGitTooltip.Zone>
          </SessionListGitTooltip>
        </AnimatedCollapseContent>
      </AnimatedCollapse>
    </div>
  );
});
