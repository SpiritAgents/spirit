import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Plus } from "@spiritagent/icons/plus";
import { FolderClosed, FolderOpen } from "lucide-react";
import { memo, useState, type MouseEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";

import { SessionListGitTooltip } from "@/components/session-list-git-tooltip";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@spiritagent/ui/animated-collapse";
import { Button } from "@spiritagent/ui/button";
import { RovingFocusAction, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import { DESKTOP_SIDEBAR_TEXT_CLASS } from "@/lib/desktop-typography";
import { setSidebarSessionDragData } from "@/lib/sidebar-session-drag";
import { cn } from "@spiritagent/ui/cn";
import type { SessionListItem } from "@spiritagent/api/types";

import { WorkspaceRowActionsMenu, type SessionRowActionsConfig } from "./row-action-menus";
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
  visibleSessions: SessionListItem[];
  hiddenSessionCount: number;
  unseenCompletedSessionIds?: ReadonlySet<string>;
  isSessionSelected(sessionId: string): boolean;
  onOpenChange(open: boolean): void;
  onSelectSession(sessionId: string): void;
  onLoadMore(): void;
  onNewThreadInWorkspace?: (workspaceRoot: string) => void;
  newThreadBusy?: boolean;
  renamingSessionId?: string | null;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: (session: SessionListItem) => void;
  canRenameSession?: boolean;
  sessionActions?: SessionRowActionsConfig;
  canRemoveWorkspace?: boolean;
  removeWorkspaceBusy?: boolean;
  onRevealWorkspace?: (rootPath: string) => void;
  onRequestRemoveWorkspace?: (group: SessionWorkspaceGroup) => void;
  onMenuCloseAutoFocus?: (event: Event) => void;
  groupNodeRef?(node: HTMLElement | null): void;
  headerPointerHandlers?: {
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
  visibleSessions,
  hiddenSessionCount,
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
  sessionActions,
  canRemoveWorkspace = false,
  removeWorkspaceBusy = false,
  onRevealWorkspace,
  onRequestRemoveWorkspace,
  onMenuCloseAutoFocus,
  groupNodeRef,
  headerPointerHandlers,
  onHeaderClickCapture,
  isDragging = false,
  isPressing = false,
  workspaceReorderActive = false,
}: WorkspaceSessionGroupCollapsibleProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const workspaceRoot = group.rootPath?.trim() ?? "";
  const workspaceNewThreadDragEnabled =
    Boolean(split) && Boolean(workspaceRoot) && !disabled && !newThreadBusy;
  const [workspaceRowHovered, setWorkspaceRowHovered] = useState(false);
  const [plusTooltipAnchorLocked, setPlusTooltipAnchorLocked] = useState(false);
  const showWorkspaceRowHoverChrome = workspaceRowHovered || isDragging || isPressing;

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
      <AnimatedCollapse open={expanded} onOpenChange={onOpenChange} className="min-w-0">
        <div
          className={cn(
            "group/workspace-row flex h-8 w-full min-w-0 items-center overflow-hidden rounded-md",
            "has-[[data-sidebar-row-primary]:focus-visible]:ring-2 has-[[data-sidebar-row-primary]:focus-visible]:ring-inset has-[[data-sidebar-row-primary]:focus-visible]:ring-ring/50",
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
                "flex h-8 min-w-0 flex-1 items-center gap-2 overflow-hidden px-2.5 text-left text-sm",
                "bg-transparent outline-none",
                sidebarInteractionMotionClass,
              )}
              data-sidebar-row-primary=""
              title={group.rootPath ?? group.label}
              data-workspace-path={group.rootPath ?? group.id}
            >
              <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                {expanded ? (
                  <FolderOpen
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
                  <FolderClosed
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
                    expanded && "rotate-90",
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
                      "mr-0.5 size-6 shrink-0 focus-visible:ring-2 focus-visible:ring-inset",
                      // Visibility keeps keyboard/tooltip anchors in-flow without fading.
                      workspaceRowHovered || plusTooltipAnchorLocked
                        ? "pointer-events-auto visible"
                        : "pointer-events-none invisible group-hover/workspace-row:pointer-events-auto group-hover/workspace-row:visible group-focus-within/workspace-row:pointer-events-auto group-focus-within/workspace-row:visible",
                      sidebarItemDefaultTextClass,
                      sidebarInteractionMotionClass,
                      sidebarItemHoverClass(translucency),
                    )}
                    disabled={disabled || newThreadBusy}
                    aria-label={t("threadSidebar.newThreadInWorkspace", { workspace: group.label })}
                    onClick={() => onNewThreadInWorkspace(workspaceRoot)}
                    onDragStart={(event) => {
                      if (!split || !workspaceNewThreadDragEnabled) {
                        event.preventDefault();
                        return;
                      }
                      const payload = {
                        kind: "new-in-workspace" as const,
                        workspaceRoot,
                      };
                      setSidebarSessionDragData(event.dataTransfer, payload);
                      split.startSidebarSessionDrag(payload);
                    }}
                    onDragEnd={() => split?.clearSidebarSessionDrag()}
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
          <WorkspaceRowActionsMenu
            group={group}
            disabled={disabled}
            translucency={translucency}
            rowHovered={workspaceRowHovered}
            canRemoveWorkspace={canRemoveWorkspace}
            removeWorkspaceBusy={removeWorkspaceBusy}
            onRevealWorkspace={onRevealWorkspace}
            onRequestRemoveWorkspace={onRequestRemoveWorkspace}
            onMenuCloseAutoFocus={onMenuCloseAutoFocus}
          />
        </div>

        <AnimatedCollapseContent className="min-w-0">
          <SessionListGitTooltip>
            <SessionListGitTooltip.Zone className="mt-0.5 flex min-w-0 flex-col gap-0.5">
              {visibleSessions.map((session) => (
                <SessionListGitTooltip.Row key={session.sessionId} session={session}>
                  <SessionListRow
                    sessionId={session.sessionId}
                    displayName={session.displayName}
                    gitBranch={session.gitBranch}
                    isBusy={session.isBusy}
                    isBlocked={session.isBlocked}
                    showCompletedUnseen={unseenCompletedSessionIds?.has(session.sessionId) === true}
                    nested
                    selected={isSessionSelected(session.sessionId)}
                    disabled={disabled}
                    translucency={translucency}
                    onSelectSession={onSelectSession}
                    renaming={renamingSessionId === session.sessionId}
                    renameValue={renamingSessionId === session.sessionId ? renameValue : undefined}
                    onRenameValueChange={onRenameValueChange}
                    onRenameCommit={onRenameCommit}
                    onRenameCancel={onRenameCancel}
                    onRenameStart={
                      canRenameSession && !session.isBusy
                        ? () => onRenameStart?.(session)
                        : undefined
                    }
                    session={session}
                    sessionActions={sessionActions}
                  />
                </SessionListGitTooltip.Row>
              ))}
              <SessionListLoadMore
                tabStopId={`workspace-load-more:${group.id}`}
                hiddenCount={hiddenSessionCount}
                nested
                disabled={disabled}
                onLoadMore={onLoadMore}
              />
            </SessionListGitTooltip.Zone>
          </SessionListGitTooltip>
        </AnimatedCollapseContent>
      </AnimatedCollapse>
    </div>
  );
});
