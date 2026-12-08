import { Compose } from "@spiritagent/icons/compose";
import { Gear } from "@spiritagent/icons/gear";
import { Pencil } from "@spiritagent/icons/pencil";
import { X } from "@spiritagent/icons/x";
import { Pin } from "@spiritagent/icons/pin";
import { PinSlash } from "@spiritagent/icons/pin-slash";
import { Plus } from "@spiritagent/icons/plus";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";

import {
  ArrowRightToLine,
  Blocks,
  BookText,
  Bot,
  Clock,
  ArrowLeft,
  FolderClosed,
  FolderOpen,
  Layers,
  Code2,
  MoonStar,
  Network,
  Palette,
  Plug,
  Sparkles,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import { SCROLL_EDGE_FADE_PX, sidebarSessionsScrollInsetClass } from "@/lib/mask-styles";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  RovingFocusAction,
  RovingFocusGroup,
  RovingFocusItem,
} from "@/components/ui/roving-focus-group";
import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "@/components/ui/animated-collapse";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { useRevealInExplorerLabel } from "@/components/workspace-file-context-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import {
  readSidebarNoWorkspaceSectionExpanded,
  readSidebarPinnedSectionExpanded,
  readSidebarWorkspaceSectionExpanded,
  readWorkspaceSidebarExpandedById,
  readWorkspaceSidebarGroupOrder,
  writeSidebarNoWorkspaceSectionExpanded,
  writeSidebarPinnedSectionExpanded,
  writeSidebarWorkspaceSectionExpanded,
  writeWorkspaceSidebarExpandedById,
  writeWorkspaceSidebarGroupOrder,
} from "@/lib/layout-prefs";
import { applyWorkspaceGroupOrder, workspaceGroupIdsInOrder } from "@/lib/workspace-sidebar-order";
import { listVisibleSidebarSessions } from "@/lib/thread-sidebar-visible-order";
import {
  registerThreadSidebarDigitShortcut,
  unregisterThreadSidebarDigitShortcut,
} from "@/lib/thread-sidebar-digit-shortcut-bridge";
import { useWorkspaceGroupReorder } from "@/hooks/use-workspace-group-reorder";
import { resolveWorkspaceGroupingRoot } from "@/lib/workspace-grouping";
import { runAfterRadixOverlayClose } from "@/lib/overlay-motion";
import { isViteDev } from "@/lib/vite-dev";
import { cn } from "@/lib/utils";
import { SettingsShortcutKbd } from "@/components/layout/desktop-shortcut-kbds";
import { SESSION_TITLE_RENAME_INPUT_CLASS } from "@/lib/desktop-chrome";
import { DESKTOP_SIDEBAR_TEXT_CLASS } from "@/lib/desktop-typography";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import {
  isSidebarSessionDragBlockedTarget,
  setSidebarSessionDragData,
} from "@/lib/sidebar-session-drag";
import { shortcutLabel, settingsShortcutLabel } from "@/lib/desktop-shell";
import i18n from "@/lib/i18n";
import { useHostApi } from "@/hooks/useHostApi";
import type { SessionListItem } from "@/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  SessionListGitTooltip,
  useOptionalSessionListGitTooltipContext,
} from "@/components/session-list-git-tooltip";

/** Platform shortcut hint, computed at module load (the platform does not change at runtime). */
const newThreadShortcutLabel = shortcutLabel("N");
const settingsShortcutLabelText = settingsShortcutLabel();

function describeRenameError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function samePath(a: string, b: string): boolean {
  return a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
}

type ThreadSidebarProps = {
  className?: string;
  /** Narrow rail: only swap styles / collapse the list without replacing the whole subtree, avoiding a beat mismatch with the outer width animation */
  narrow: boolean;
  mode?: "sessions" | "settings";
  /** User home directory, used to group home-directory sessions into the "no workspace" section. */
  userHomeDirectory?: string | null;
  sessions: SessionListItem[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onNewThread: () => void;
  onNewThreadInWorkspace?: (workspaceRoot: string) => void;
  onOpenMarketplace?: () => void;
  onOpenAutomations?: () => void;
  onOpenSettings: () => void;
  onBackToSessions?: () => void;
  marketplaceActive?: boolean;
  automationsActive?: boolean;
  settingsTab?: SettingsSidebarTab;
  extensionSettingsId?: string | null;
  extensionSettingsItems?: Array<{
    id: string;
    label: string;
  }>;
  onSettingsTabChange?: (tab: SettingsSidebarTab) => void;
  onExtensionSettingsChange?: (extensionId: string) => void;
  /** Windows Mica: the sidebar needs translucency + blur so content behind the window does not show through and look smeared */
  translucency?: boolean;
  newThreadBusy?: boolean;
  deleteSessionBusy?: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  renameSessionBusy?: boolean;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
  removeWorkspaceBusy?: boolean;
  onRemoveWorkspace?: (workspacePath: string) => void | Promise<void>;
  disabled?: boolean;
  /** Shows a blue dot after a background session completes and before the user opens it. */
  unseenCompletedSessionIds?: ReadonlySet<string>;
};

export type SettingsSidebarTab =
  | "general"
  | "appearance"
  | "networks"
  | "models"
  | "agents"
  | "tab"
  | "mcps"
  | "hooks"
  | "skills"
  | "rules"
  | "dreams"
  | "developer";

type SessionWorkspaceGroup = {
  id: string;
  label: string;
  rootPath: string | null;
  sessions: SessionListItem[];
  latestModifiedAtUnixMs: number;
};

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

function deriveWorkspaceLabel(workspaceRoot: string | null | undefined): string {
  const trimmed = workspaceRoot?.trim();
  if (!trimmed) {
    return i18n.t("threadSidebar.currentWorkspace");
  }
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/g, "");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

function buildWorkspaceGroups(
  sessions: SessionListItem[],
  workspaceRoot: string | null | undefined,
): SessionWorkspaceGroup[] {
  const currentWorkspaceRoot = workspaceRoot?.trim() || null;
  const groups = new Map<string, SessionWorkspaceGroup>();

  for (const session of sessions) {
    const rootPath = session.workspaceRoot?.trim() || currentWorkspaceRoot;
    if (!rootPath) {
      continue;
    }

    const groupingRoot = resolveWorkspaceGroupingRoot(rootPath);
    const id = normalizePath(groupingRoot);
    const existing = groups.get(id);
    if (existing) {
      existing.sessions.push(session);
      existing.latestModifiedAtUnixMs = Math.max(
        existing.latestModifiedAtUnixMs,
        session.modifiedAtUnixMs,
      );
      continue;
    }

    groups.set(id, {
      id,
      label: deriveWorkspaceLabel(groupingRoot),
      rootPath: groupingRoot,
      sessions: [session],
      latestModifiedAtUnixMs: session.modifiedAtUnixMs,
    });
  }

  return [...groups.values()].sort(
    (left, right) => right.latestModifiedAtUnixMs - left.latestModifiedAtUnixMs,
  );
}

function isNoWorkspaceSession(session: SessionListItem, homeDirectory: string): boolean {
  const root = session.workspaceRoot?.trim();
  if (!root) {
    return true;
  }
  return samePath(root, homeDirectory);
}

function partitionSessionsForSidebar(
  sessions: SessionListItem[],
  homeDirectory: string | null | undefined,
): { bound: SessionListItem[]; unbound: SessionListItem[] } {
  const home = homeDirectory?.trim();
  if (!home) {
    return { bound: sessions, unbound: [] };
  }
  const bound: SessionListItem[] = [];
  const unbound: SessionListItem[] = [];
  for (const session of sessions) {
    if (isNoWorkspaceSession(session, home)) {
      unbound.push(session);
    } else {
      bound.push(session);
    }
  }
  return { bound, unbound };
}

function sortSessionsByModified(sessions: SessionListItem[]): SessionListItem[] {
  return [...sessions].sort((left, right) => right.modifiedAtUnixMs - left.modifiedAtUnixMs);
}

const SIDEBAR_SESSION_PAGE_SIZE = 10;

function visibleCountForSessionIndex(index: number): number {
  if (index < 0) {
    return SIDEBAR_SESSION_PAGE_SIZE;
  }
  return Math.ceil((index + 1) / SIDEBAR_SESSION_PAGE_SIZE) * SIDEBAR_SESSION_PAGE_SIZE;
}

type SessionListLoadMoreProps = {
  tabStopId: string;
  hiddenCount: number;
  nested?: boolean;
  disabled?: boolean;
  onLoadMore: () => void;
};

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
  onTogglePinSession?(session: SessionListItem): void;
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
  groupNodeRef?(node: HTMLElement | null): void;
  headerPointerHandlers?: {
    onPointerDown(event: PointerEvent<HTMLElement>): void;
  };
  onHeaderClickCapture?(event: MouseEvent<HTMLElement>): void;
  isDragging?: boolean;
  isPressing?: boolean;
  workspaceReorderActive?: boolean;
};

const sidebarSectionHeaderTriggerClass =
  "group flex w-full min-w-0 items-center overflow-hidden rounded-md px-2.5 py-1 text-left text-[0.65rem] text-chrome-secondary-label outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50";

const sidebarSectionChevronClass =
  "hidden size-3 shrink-0 text-muted-foreground/55 transition-transform duration-150 group-hover:inline-flex group-focus-visible:inline-flex";

const sidebarItemShortcutClass =
  "ml-auto hidden text-[0.65rem] text-chrome-secondary-label group-hover:inline group-focus-visible:inline";

type SidebarSectionContextMenuConfig = {
  ariaLabel: string;
  itemLabel: string;
  icon?: ReactNode;
  disabled?: boolean;
  disabledTitle?: string;
  onSelect(): void;
};

type SidebarSectionCollapsibleProps = {
  label: string;
  expanded: boolean;
  disabled?: boolean;
  headerClassName?: string;
  onOpenChange(open: boolean): void;
  contextMenu?: SidebarSectionContextMenuConfig;
  children: ReactNode;
};

function SidebarSectionCollapsible({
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
          className={cn(sidebarSectionChevronClass, expanded && "rotate-90")}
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

const WorkspaceSessionGroupCollapsible = memo(function WorkspaceSessionGroupCollapsible({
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
  onTogglePinSession,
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
                    pinned={typeof session.pinnedAtUnixMs === "number"}
                    onSelectSession={onSelectSession}
                    onTogglePin={onTogglePinSession ? () => onTogglePinSession(session) : undefined}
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

function SessionListLoadMore({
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

type SessionListRowProps = {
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
  pinned?: boolean;
  onSelectSession(sessionId: string): void;
  onTogglePin?: () => void;
  renaming?: boolean;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: () => void;
};

const SessionListRow = memo(function SessionListRow({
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
  pinned = false,
  onSelectSession,
  onTogglePin,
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
  const [sessionRowHovered, setSessionRowHovered] = useState(false);
  const [pinTooltipAnchorLocked, setPinTooltipAnchorLocked] = useState(false);
  const sessionDragEnabled = Boolean(split) && !disabled && !isBusy && !renaming;
  const hasIndicator = (isBusy && !isBlocked) || (!selected && (isBlocked || showCompletedUnseen));
  const showGitTooltip = Boolean(gitBranch?.trim()) && gitTooltipContext !== null;
  const pinToggleLabel = pinned ? t("threadSidebar.unpinThread") : t("threadSidebar.pinThread");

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
    "group flex w-full min-w-0 items-center overflow-hidden rounded-md text-left text-sm outline-none",
    "has-[[data-sidebar-row-primary]:focus-visible]:ring-2 has-[[data-sidebar-row-primary]:focus-visible]:ring-inset has-[[data-sidebar-row-primary]:focus-visible]:ring-ring/50",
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
      <div data-session-id={sessionId} className={cn(rowClassName, "gap-2 px-2.5")}>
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
    <div
      data-session-id={sessionId}
      className={rowClassName}
      onMouseEnter={() => setSessionRowHovered(true)}
      onMouseLeave={() => setSessionRowHovered(false)}
    >
      <RovingFocusItem
        asChild
        tabStopId={`session:${sessionId}`}
        active={selected}
        focusable={!disabled}
      >
        <button
          type="button"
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
          className="flex h-full min-w-0 flex-1 basis-0 items-center gap-2 bg-transparent px-2.5 text-left outline-none"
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
      {onTogglePin ? (
        <Tooltip
          delayDuration={300}
          disableHoverableContent
          onOpenChange={setPinTooltipAnchorLocked}
        >
          <TooltipTrigger asChild>
            <RovingFocusAction tabStopId={`session:${sessionId}`}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                draggable={false}
                className={cn(
                  "mr-0.5 size-6 shrink-0 focus-visible:ring-2 focus-visible:ring-inset",
                  // Visibility keeps keyboard/tooltip anchors in-flow without fading.
                  sessionRowHovered || pinTooltipAnchorLocked
                    ? "pointer-events-auto visible"
                    : "pointer-events-none invisible group-hover:pointer-events-auto group-hover:visible group-focus-within:pointer-events-auto group-focus-within:visible",
                  sidebarItemDefaultTextClass,
                  sidebarInteractionMotionClass,
                  sidebarItemHoverClass(translucency),
                )}
                aria-label={pinToggleLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin();
                }}
              >
                {pinned ? (
                  <PinSlash className="size-3.5" aria-hidden strokeWidth={1.75} />
                ) : (
                  <Pin className="size-3.5" aria-hidden strokeWidth={1.75} />
                )}
              </Button>
            </RovingFocusAction>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {pinToggleLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
});

type SessionListNavProps = {
  ariaLabel: string;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  renameSessionBusy?: boolean;
  deleteSessionBusy?: boolean;
  onSessionContextMenuCapture(event: MouseEvent<HTMLElement>): void;
  onContextMenuOpenChange(open: boolean): void;
  onContextMenuCloseAutoFocus(event: Event): void;
  onRequestRename(session: SessionListItem): void;
  onRequestTogglePin(session: SessionListItem): void;
  onRequestDelete(session: SessionListItem): void;
  children: ReactNode;
};

function SessionListNav({
  ariaLabel,
  canRenameSession,
  canDeleteSession,
  contextMenuSession,
  contextMenuSessionRef,
  renameSessionBusy,
  deleteSessionBusy,
  onSessionContextMenuCapture,
  onContextMenuOpenChange,
  onContextMenuCloseAutoFocus,
  onRequestRename,
  onRequestTogglePin,
  onRequestDelete,
  children,
}: SessionListNavProps) {
  const { t } = useTranslation();
  const canSessionContextMenu = canRenameSession || canDeleteSession;

  const nav = (
    <RovingFocusGroup asChild orientation="vertical" tabIndex={-1}>
      <nav
        className="flex min-w-0 flex-col gap-0.5"
        aria-label={ariaLabel}
        onContextMenuCapture={canSessionContextMenu ? onSessionContextMenuCapture : undefined}
      >
        {children}
      </nav>
    </RovingFocusGroup>
  );

  if (!canSessionContextMenu) {
    return nav;
  }

  const busy = contextMenuSession?.isBusy === true;
  const togglePinTarget = contextMenuSession;
  const togglePinTargetPinned = typeof togglePinTarget?.pinnedAtUnixMs === "number";
  const togglePinLabel = togglePinTargetPinned
    ? t("threadSidebar.unpinThread")
    : t("threadSidebar.pinThread");

  return (
    <ContextMenu onOpenChange={onContextMenuOpenChange}>
      <ContextMenuTrigger asChild>{nav}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={t("threadSidebar.threadActions")}
        onCloseAutoFocus={onContextMenuCloseAutoFocus}
      >
        {canRenameSession ? (
          <>
            <ContextMenuItem
              onSelect={() => {
                const session = contextMenuSessionRef.current ?? contextMenuSession;
                if (session) {
                  onRequestTogglePin(session);
                }
              }}
            >
              {togglePinTargetPinned ? (
                <PinSlash aria-hidden strokeWidth={1.75} />
              ) : (
                <Pin aria-hidden strokeWidth={1.75} />
              )}
              {togglePinLabel}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={renameSessionBusy || busy}
              title={busy ? t("threadSidebar.cannotRenameBusyThread") : undefined}
              onSelect={() => {
                const session = contextMenuSessionRef.current ?? contextMenuSession;
                if (session) {
                  onRequestRename(session);
                }
              }}
            >
              <Pencil aria-hidden strokeWidth={1.75} />
              {t("threadSidebar.renameThread")}
            </ContextMenuItem>
          </>
        ) : null}
        {canRenameSession && canDeleteSession ? <ContextMenuSeparator /> : null}
        {canDeleteSession ? (
          <ContextMenuItem
            variant="destructive"
            disabled={deleteSessionBusy || busy}
            title={busy ? t("threadSidebar.cannotDeleteBusyThread") : undefined}
            onSelect={() => {
              const session = contextMenuSessionRef.current ?? contextMenuSession;
              if (session) {
                onRequestDelete(session);
              }
            }}
          >
            <Trash2 aria-hidden strokeWidth={1.75} />
            {t("common.delete")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

type WorkspaceListNavProps = {
  canRemoveWorkspace: boolean;
  canRenameSession: boolean;
  canDeleteSession: boolean;
  contextMenuWorkspaceGroup: SessionWorkspaceGroup | null;
  contextMenuWorkspaceGroupRef: RefObject<SessionWorkspaceGroup | null>;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  removeWorkspaceBusy?: boolean;
  renameSessionBusy?: boolean;
  deleteSessionBusy?: boolean;
  onContextMenuCapture(event: MouseEvent<HTMLElement>): void;
  onContextMenuCloseAutoFocus(event: Event): void;
  onRequestRemoveWorkspace(group: SessionWorkspaceGroup): void;
  onRequestRenameSession(session: SessionListItem): void;
  onRequestTogglePin(session: SessionListItem): void;
  onRequestDeleteSession(session: SessionListItem): void;
  children: ReactNode;
};

function WorkspaceListNav({
  canRemoveWorkspace,
  canRenameSession,
  canDeleteSession,
  contextMenuWorkspaceGroup,
  contextMenuWorkspaceGroupRef,
  contextMenuSession,
  contextMenuSessionRef,
  removeWorkspaceBusy,
  renameSessionBusy,
  deleteSessionBusy,
  onContextMenuCapture,
  onContextMenuCloseAutoFocus,
  onRequestRemoveWorkspace,
  onRequestRenameSession,
  onRequestTogglePin,
  onRequestDeleteSession,
  children,
}: WorkspaceListNavProps) {
  const { t } = useTranslation();
  const revealInExplorerLabel = useRevealInExplorerLabel();
  const { api, kind, ready: hostReady } = useHostApi();
  const canRevealInExplorer = kind === "electron" && hostReady && api != null;

  const canShowMenu =
    canRemoveWorkspace || canRenameSession || canDeleteSession || canRevealInExplorer;

  const inner = (
    <RovingFocusGroup asChild orientation="vertical">
      <div
        className="min-w-0"
        onContextMenuCapture={canShowMenu ? onContextMenuCapture : undefined}
      >
        {children}
      </div>
    </RovingFocusGroup>
  );

  if (!canShowMenu) {
    return inner;
  }

  const isWorkspaceTarget = Boolean(contextMenuWorkspaceGroup);
  const workspaceTarget = contextMenuWorkspaceGroup;
  const sessionTarget = contextMenuSession;
  const sessionBusy = sessionTarget?.isBusy === true;
  const togglePinTarget = contextMenuSession;
  const togglePinTargetPinned = typeof togglePinTarget?.pinnedAtUnixMs === "number";
  const togglePinLabel = togglePinTargetPinned
    ? t("threadSidebar.unpinThread")
    : t("threadSidebar.pinThread");
  const showRevealInExplorer =
    isWorkspaceTarget && canRevealInExplorer && Boolean(workspaceTarget?.rootPath);
  const showRemoveWorkspace = isWorkspaceTarget && canRemoveWorkspace;

  // Do not clear target in onOpenChange(false): the Content is still mounted while the Radix exit
  // animation (duration-100) runs, and clearing it immediately would flip isWorkspaceTarget to
  // false, making the final exit frames flash into "delete session". Updating on capture / delete
  // confirmation is enough.
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{inner}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={
          isWorkspaceTarget ? t("threadSidebar.workspaceActions") : t("threadSidebar.threadActions")
        }
        onCloseAutoFocus={onContextMenuCloseAutoFocus}
      >
        {showRevealInExplorer ? (
          <ContextMenuItem
            onSelect={() => {
              const group = contextMenuWorkspaceGroupRef.current ?? contextMenuWorkspaceGroup;
              const rootPath = group?.rootPath?.trim();
              if (rootPath && api) {
                void api.revealWorkspaceEntry("", rootPath);
              }
            }}
          >
            <FolderOpen aria-hidden strokeWidth={1.75} />
            {revealInExplorerLabel}
          </ContextMenuItem>
        ) : null}
        {showRevealInExplorer && showRemoveWorkspace ? <ContextMenuSeparator /> : null}
        {showRemoveWorkspace ? (
          <ContextMenuItem
            variant="destructive"
            disabled={removeWorkspaceBusy}
            onSelect={() => {
              const group = contextMenuWorkspaceGroupRef.current ?? contextMenuWorkspaceGroup;
              if (group) {
                onRequestRemoveWorkspace(group);
              }
            }}
          >
            <X aria-hidden strokeWidth={1.75} />
            {t("common.remove")}
          </ContextMenuItem>
        ) : null}
        {!isWorkspaceTarget && canRenameSession ? (
          <>
            <ContextMenuItem
              onSelect={() => {
                const session = contextMenuSessionRef.current ?? contextMenuSession;
                if (session) {
                  onRequestTogglePin(session);
                }
              }}
            >
              {togglePinTargetPinned ? (
                <PinSlash aria-hidden strokeWidth={1.75} />
              ) : (
                <Pin aria-hidden strokeWidth={1.75} />
              )}
              {togglePinLabel}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={renameSessionBusy || sessionBusy}
              title={sessionBusy ? t("threadSidebar.cannotRenameBusyThread") : undefined}
              onSelect={() => {
                const session = contextMenuSessionRef.current ?? contextMenuSession;
                if (session) {
                  onRequestRenameSession(session);
                }
              }}
            >
              <Pencil aria-hidden strokeWidth={1.75} />
              {t("threadSidebar.renameThread")}
            </ContextMenuItem>
          </>
        ) : null}
        {!isWorkspaceTarget && canRenameSession && canDeleteSession ? (
          <ContextMenuSeparator />
        ) : null}
        {!isWorkspaceTarget && canDeleteSession ? (
          <ContextMenuItem
            variant="destructive"
            disabled={deleteSessionBusy || sessionBusy}
            title={sessionBusy ? t("threadSidebar.cannotDeleteBusyThread") : undefined}
            onSelect={() => {
              const session = contextMenuSessionRef.current ?? contextMenuSession;
              if (session) {
                onRequestDeleteSession(session);
              }
            }}
          >
            <Trash2 aria-hidden strokeWidth={1.75} />
            {t("common.delete")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const settingsPrimaryTabs: Array<{
  id: SettingsSidebarTab;
  labelKey: string;
  icon: LucideIcon;
}> = [
  {
    id: "general",
    labelKey: "settings.general",
    icon: Gear,
  },
  {
    id: "appearance",
    labelKey: "settings.appearance",
    icon: Palette,
  },
];

const settingsCapabilityTabs: Array<{
  id: SettingsSidebarTab;
  labelKey: string;
  icon: LucideIcon;
}> = [
  {
    id: "models",
    labelKey: "settings.models",
    icon: Layers,
  },
  {
    id: "agents",
    labelKey: "settings.agents",
    icon: Bot,
  },
  {
    id: "tab",
    labelKey: "settings.tab",
    icon: ArrowRightToLine,
  },
  {
    id: "skills",
    labelKey: "settings.skills",
    icon: Sparkles,
  },
  {
    id: "rules",
    labelKey: "settings.rules",
    icon: BookText,
  },
  {
    id: "mcps",
    labelKey: "settings.mcps",
    icon: Plug,
  },
  {
    id: "hooks",
    labelKey: "settings.hooks",
    icon: Code2,
  },
  {
    id: "dreams",
    labelKey: "settings.dreams",
    icon: MoonStar,
  },
];

const settingsConnectTabs: Array<{
  id: SettingsSidebarTab;
  labelKey: string;
  icon: LucideIcon;
}> = [
  {
    id: "networks",
    labelKey: "settings.remoteControl",
    icon: Network,
  },
  ...(isViteDev
    ? [
        {
          id: "developer" as const,
          labelKey: "settings.developer",
          icon: Code2,
        },
      ]
    : []),
];

const sidebarInteractionMotionClass = "!transition-[opacity,transform] duration-150";

/** Sidebar interactive items' default text/icon color; hover and selection return to sidebar-foreground */
const sidebarItemDefaultTextClass = "text-chrome-label";

const sidebarItemActiveTextClass = "!text-chrome-emphasis";

/** Sidebar menu/session row hover: a unified semi-transparent wash, so nested buttons no longer stack a solid accent */
const sidebarMenuHoverClass = cn("hover:!bg-canvas-hover hover:!text-chrome-emphasis");

/** Sidebar menu/session row selected: the same semi-transparent wash as hover, not deepened by selection */
const sidebarMenuSelectedClass = cn(
  "!bg-canvas-hover hover:!bg-canvas-hover",
  sidebarItemActiveTextClass,
  "hover:!text-chrome-emphasis",
);

const SIDEBAR_SCROLL_EDGE_THRESHOLD_PX = 1;

type SidebarScrollEdgeFades = {
  top: boolean;
  bottom: boolean;
};

function readSidebarScrollEdgeFades(viewport: HTMLElement): SidebarScrollEdgeFades {
  const { scrollTop, scrollHeight, clientHeight } = viewport;
  return {
    top: scrollTop > SIDEBAR_SCROLL_EDGE_THRESHOLD_PX,
    bottom: scrollTop + clientHeight < scrollHeight - SIDEBAR_SCROLL_EDGE_THRESHOLD_PX,
  };
}

const SIDEBAR_SCROLL_MASK = `linear-gradient(to bottom, rgb(0 0 0 / var(--chrome-mask-top-alpha)) 0, black ${SCROLL_EDGE_FADE_PX}px, black calc(100% - ${SCROLL_EDGE_FADE_PX}px), rgb(0 0 0 / var(--chrome-mask-bottom-alpha)) 100%)`;

function sidebarScrollAreaMaskStyle(top: boolean, bottom: boolean): React.CSSProperties {
  return {
    "--chrome-mask-top-alpha": top ? "0" : "1",
    "--chrome-mask-bottom-alpha": bottom ? "0" : "1",
    maskImage: SIDEBAR_SCROLL_MASK,
    WebkitMaskImage: SIDEBAR_SCROLL_MASK,
    transition: "--chrome-mask-top-alpha 150ms, --chrome-mask-bottom-alpha 150ms",
  } as React.CSSProperties;
}

function sidebarItemHoverClass(_translucency?: boolean) {
  return sidebarMenuHoverClass;
}

function sidebarItemSelectedClass(_translucency?: boolean) {
  return sidebarMenuSelectedClass;
}

function sidebarNavButtonVariant(_translucency?: boolean, _selected?: boolean): "ghost" {
  return "ghost";
}

function sessionRowSelectedClass(_translucency?: boolean) {
  return sidebarMenuSelectedClass;
}

function sessionRowHoverClass(_translucency?: boolean) {
  return sidebarMenuHoverClass;
}

/** Rename editing state: the same semi-transparent wash as hover, shown permanently */
function sessionRowRenamingClass(_translucency?: boolean) {
  return "!bg-canvas-hover";
}

function ThreadSidebarInner({
  className,
  narrow,
  mode = "sessions",
  userHomeDirectory,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewThread,
  onNewThreadInWorkspace,
  onOpenMarketplace,
  onOpenAutomations,
  onOpenSettings,
  onBackToSessions,
  marketplaceActive = false,
  automationsActive = false,
  settingsTab = "models",
  extensionSettingsId = null,
  extensionSettingsItems = [],
  onSettingsTabChange,
  onExtensionSettingsChange,
  translucency,
  newThreadBusy = false,
  deleteSessionBusy = false,
  onDeleteSession,
  renameSessionBusy = false,
  onRenameSession,
  onTogglePinSession,
  removeWorkspaceBusy = false,
  onRemoveWorkspace,
  disabled,
  unseenCompletedSessionIds,
}: ThreadSidebarProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const settingsMode = mode === "settings";

  useEffect(() => {
    if (settingsMode && settingsTab === "developer" && !isViteDev) {
      onSettingsTabChange?.("models");
    }
  }, [settingsMode, settingsTab, onSettingsTabChange]);

  const { pinnedSessions, unpinnedSessions } = useMemo(() => {
    const pinned: SessionListItem[] = [];
    const unpinned: SessionListItem[] = [];
    for (const session of sessions) {
      if (typeof session.pinnedAtUnixMs === "number") {
        pinned.push(session);
      } else {
        unpinned.push(session);
      }
    }
    pinned.sort((left, right) => {
      const pinnedOrder = (right.pinnedAtUnixMs ?? 0) - (left.pinnedAtUnixMs ?? 0);
      if (pinnedOrder !== 0) {
        return pinnedOrder;
      }
      return right.modifiedAtUnixMs - left.modifiedAtUnixMs;
    });
    return { pinnedSessions: pinned, unpinnedSessions: unpinned };
  }, [sessions]);
  const { bound, unbound } = useMemo(
    () => partitionSessionsForSidebar(unpinnedSessions, userHomeDirectory),
    [unpinnedSessions, userHomeDirectory],
  );
  const builtWorkspaceGroups = useMemo(() => buildWorkspaceGroups(bound, undefined), [bound]);
  const [workspaceGroupOrder, setWorkspaceGroupOrder] = useState(readWorkspaceSidebarGroupOrder);
  const workspaceGroups = useMemo(
    () => applyWorkspaceGroupOrder(builtWorkspaceGroups, workspaceGroupOrder),
    [builtWorkspaceGroups, workspaceGroupOrder],
  );
  const effectiveWorkspaceGroupOrder = useMemo(
    () => workspaceGroupIdsInOrder(workspaceGroups),
    [workspaceGroups],
  );
  const handleWorkspaceGroupOrderChange = useCallback((nextOrder: string[]) => {
    setWorkspaceGroupOrder(nextOrder);
  }, []);
  const handleWorkspaceGroupOrderPersist = useCallback((nextOrder: string[]) => {
    writeWorkspaceSidebarGroupOrder(nextOrder);
  }, []);
  const workspaceGroupReorder = useWorkspaceGroupReorder({
    enabled: !disabled && !settingsMode && workspaceGroups.length > 1,
    order: effectiveWorkspaceGroupOrder,
    onOrderChange: handleWorkspaceGroupOrderChange,
    onPersist: handleWorkspaceGroupOrderPersist,
  });
  const unboundSessions = useMemo(() => sortSessionsByModified(unbound), [unbound]);
  const [collapsedWorkspaceIds, setCollapsedWorkspaceIds] = useState(
    readWorkspaceSidebarExpandedById,
  );
  const [workspaceSectionExpanded, setWorkspaceSectionExpanded] = useState(
    readSidebarWorkspaceSectionExpanded,
  );
  const [noWorkspaceSectionExpanded, setNoWorkspaceSectionExpanded] = useState(
    readSidebarNoWorkspaceSectionExpanded,
  );
  const [pinnedSectionExpanded, setPinnedSectionExpanded] = useState(
    readSidebarPinnedSectionExpanded,
  );
  const [visibleCountByWorkspaceGroupId, setVisibleCountByWorkspaceGroupId] = useState<
    Record<string, number>
  >({});
  const [unboundVisibleCount, setUnboundVisibleCount] = useState(SIDEBAR_SESSION_PAGE_SIZE);
  const [pinnedVisibleCount, setPinnedVisibleCount] = useState(SIDEBAR_SESSION_PAGE_SIZE);
  const [deleteTarget, setDeleteTarget] = useState<SessionListItem | null>(null);
  const [deleteSessionDialogOpen, setDeleteSessionDialogOpen] = useState(false);
  const [removeWorkspaceTarget, setRemoveWorkspaceTarget] = useState<SessionWorkspaceGroup | null>(
    null,
  );
  const [removeWorkspaceDialogOpen, setRemoveWorkspaceDialogOpen] = useState(false);
  const [sectionBulkTarget, setSectionBulkTarget] = useState<
    "workspace-section" | "no-workspace-section" | null
  >(null);
  const [sectionBulkDialogOpen, setSectionBulkDialogOpen] = useState(false);
  const [contextMenuSession, setContextMenuSession] = useState<SessionListItem | null>(null);
  const contextMenuSessionRef = useRef<SessionListItem | null>(null);
  const [contextMenuWorkspaceGroup, setContextMenuWorkspaceGroup] =
    useState<SessionWorkspaceGroup | null>(null);
  const contextMenuWorkspaceGroupRef = useRef<SessionWorkspaceGroup | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [, setRenameError] = useState("");
  const renameCommitInFlightRef = useRef(false);
  const pendingRenameFocusPathRef = useRef<string | null>(null);
  const scrollFadeRegionRef = useRef<HTMLDivElement>(null);
  const [scrollFadeResult, setScrollFadeResult] = useState<{
    key: string;
    fades: SidebarScrollEdgeFades;
  } | null>(null);
  const sessionById = useMemo(() => {
    const map = new Map<string, SessionListItem>();
    for (const session of sessions) {
      map.set(session.sessionId, session);
    }
    return map;
  }, [sessions]);
  const canDeleteSession = Boolean(onDeleteSession) && !disabled;
  const canRenameSession = Boolean(onRenameSession) && !disabled;
  const canRemoveWorkspace = Boolean(onRemoveWorkspace) && !disabled;
  const workspaceSectionSessionCount = useMemo(
    () => workspaceGroups.reduce((total, group) => total + group.sessions.length, 0),
    [workspaceGroups],
  );
  const workspaceSectionHasBusySession = useMemo(
    () => workspaceGroups.some((group) => group.sessions.some((session) => session.isBusy)),
    [workspaceGroups],
  );
  const noWorkspaceSectionHasBusySession = useMemo(
    () => unboundSessions.some((session) => session.isBusy),
    [unboundSessions],
  );
  const sectionBulkBusy = deleteSessionBusy || removeWorkspaceBusy;

  const dismissDeleteSessionDialog = useCallback(() => {
    setDeleteSessionDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setDeleteTarget(null);
    });
  }, []);

  const dismissRemoveWorkspaceDialog = useCallback(() => {
    setRemoveWorkspaceDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setRemoveWorkspaceTarget(null);
    });
  }, []);

  const dismissSectionBulkDialog = useCallback(() => {
    setSectionBulkDialogOpen(false);
    runAfterRadixOverlayClose(() => {
      setSectionBulkTarget(null);
    });
  }, []);

  const workspaceGroupById = useMemo(() => {
    const map = new Map<string, SessionWorkspaceGroup>();
    for (const group of workspaceGroups) {
      map.set(group.rootPath ?? group.id, group);
      map.set(group.id, group);
    }
    return map;
  }, [workspaceGroups]);

  const handleWorkspaceContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const workspaceBtn = (event.target as HTMLElement).closest("[data-workspace-path]");
      if (workspaceBtn) {
        const workspacePath = workspaceBtn.getAttribute("data-workspace-path");
        const group = workspacePath ? workspaceGroupById.get(workspacePath) : undefined;
        if (group) {
          contextMenuWorkspaceGroupRef.current = group;
          setContextMenuWorkspaceGroup(group);
          contextMenuSessionRef.current = null;
          setContextMenuSession(null);
          return;
        }
      }

      const sessionRow = (event.target as HTMLElement).closest("[data-session-id]");
      if (sessionRow) {
        const sessionId = sessionRow.getAttribute("data-session-id");
        const session = sessionId ? sessionById.get(sessionId) : undefined;
        if (session) {
          contextMenuSessionRef.current = session;
          setContextMenuSession(session);
          contextMenuWorkspaceGroupRef.current = null;
          setContextMenuWorkspaceGroup(null);
          return;
        }
      }
    },
    [sessionById, workspaceGroupById],
  );

  const handleWorkspaceContextMenuRemove = useCallback((group: SessionWorkspaceGroup) => {
    setRemoveWorkspaceTarget(group);
    setRemoveWorkspaceDialogOpen(true);
    runAfterRadixOverlayClose(() => {
      contextMenuWorkspaceGroupRef.current = null;
      setContextMenuWorkspaceGroup(null);
    });
  }, []);

  const handleSessionContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const row = (event.target as HTMLElement).closest("[data-session-id]");
      if (!row) {
        return;
      }
      const sessionId = row.getAttribute("data-session-id");
      const session = sessionId ? sessionById.get(sessionId) : undefined;
      if (!session) {
        return;
      }
      contextMenuSessionRef.current = session;
      setContextMenuSession(session);
    },
    [sessionById],
  );

  const handleContextMenuOpenChange = useCallback((open: boolean) => {
    if (!open) {
      contextMenuSessionRef.current = null;
      setContextMenuSession(null);
    }
  }, []);

  const handleContextMenuDelete = useCallback((session: SessionListItem) => {
    contextMenuSessionRef.current = null;
    setContextMenuSession(null);
    setDeleteTarget(session);
    setDeleteSessionDialogOpen(true);
  }, []);

  const handleRenameCancel = useCallback(() => {
    setRenamingSessionId(null);
    setRenameValue("");
    setRenameError("");
  }, []);

  const handleRenameStart = useCallback((session: SessionListItem) => {
    if (session.isBusy) {
      return;
    }
    setRenamingSessionId(session.sessionId);
    setRenameValue(session.displayName);
    setRenameError("");
  }, []);

  const handleRenameCommit = useCallback(async () => {
    if (renameCommitInFlightRef.current) {
      return;
    }
    if (!renamingSessionId || !onRenameSession) {
      handleRenameCancel();
      return;
    }
    const trimmed = renameValue.trim();
    const session = sessionById.get(renamingSessionId);
    if (!trimmed || trimmed === session?.displayName) {
      handleRenameCancel();
      return;
    }
    renameCommitInFlightRef.current = true;
    try {
      await onRenameSession(renamingSessionId, trimmed);
      handleRenameCancel();
    } catch (error) {
      setRenameError(describeRenameError(error));
    } finally {
      renameCommitInFlightRef.current = false;
    }
  }, [handleRenameCancel, onRenameSession, renameValue, renamingSessionId, sessionById]);

  const handleRenameStartFromMenu = useCallback(
    (session: SessionListItem) => {
      pendingRenameFocusPathRef.current = session.sessionId;
      handleRenameStart(session);
      contextMenuSessionRef.current = null;
      setContextMenuSession(null);
    },
    [handleRenameStart],
  );

  const handleTogglePin = useCallback(
    (session: SessionListItem) => {
      if (!onTogglePinSession) {
        return;
      }
      void onTogglePinSession(session.sessionId, typeof session.pinnedAtUnixMs !== "number");
    },
    [onTogglePinSession],
  );

  const handleContextMenuCloseAutoFocus = useCallback(
    (event: Event) => {
      const dialogOwnsFocus =
        deleteSessionDialogOpen || removeWorkspaceDialogOpen || sectionBulkDialogOpen;
      if (!pendingRenameFocusPathRef.current && !dialogOwnsFocus) {
        return;
      }
      event.preventDefault();
      pendingRenameFocusPathRef.current = null;
    },
    [sectionBulkDialogOpen, deleteSessionDialogOpen, removeWorkspaceDialogOpen],
  );

  const isSessionSelected = (sessionId: string) =>
    !marketplaceActive &&
    !automationsActive &&
    !newThreadBusy &&
    activeSessionId !== null &&
    sessionId === activeSessionId;

  const isActiveSessionInSidebar =
    activeSessionId !== null && sessions.some((session) => session.sessionId === activeSessionId);

  // The New Thread item is the sidebar's location indicator whenever the current
  // location is not a listed session. It must hold through a frozen navigation
  // window — busy state never factors in, or the indicator would die at click
  // time while the page is still frozen on the previous content.
  const newThreadNavActive =
    !marketplaceActive && !automationsActive && (newThreadBusy || !isActiveSessionInSidebar);
  const newThreadDragEnabled =
    Boolean(split) && !disabled && !(newThreadBusy && !newThreadNavActive);

  if (activeSessionId) {
    const pinnedIndex = pinnedSessions.findIndex(
      (session) => session.sessionId === activeSessionId,
    );
    if (pinnedIndex >= 0) {
      const needed = visibleCountForSessionIndex(pinnedIndex);
      if (pinnedVisibleCount < needed) {
        setPinnedVisibleCount(needed);
      }
    } else {
      const unboundIndex = unboundSessions.findIndex(
        (session) => session.sessionId === activeSessionId,
      );
      if (unboundIndex >= 0) {
        const needed = visibleCountForSessionIndex(unboundIndex);
        if (unboundVisibleCount < needed) {
          setUnboundVisibleCount(needed);
        }
      } else {
        for (const group of workspaceGroups) {
          const index = group.sessions.findIndex(
            (session) => session.sessionId === activeSessionId,
          );
          if (index < 0) {
            continue;
          }
          const needed = visibleCountForSessionIndex(index);
          const previous = visibleCountByWorkspaceGroupId[group.id] ?? SIDEBAR_SESSION_PAGE_SIZE;
          if (previous < needed) {
            setVisibleCountByWorkspaceGroupId({
              ...visibleCountByWorkspaceGroupId,
              [group.id]: needed,
            });
          }
          break;
        }
      }
    }
  }

  const loadMoreWorkspaceGroupSessions = useCallback((groupId: string, total: number) => {
    setVisibleCountByWorkspaceGroupId((current) => {
      const previous = current[groupId] ?? SIDEBAR_SESSION_PAGE_SIZE;
      return {
        ...current,
        [groupId]: Math.min(previous + SIDEBAR_SESSION_PAGE_SIZE, total),
      };
    });
  }, []);

  const loadMoreUnboundSessions = useCallback(() => {
    setUnboundVisibleCount((current) =>
      Math.min(current + SIDEBAR_SESSION_PAGE_SIZE, unboundSessions.length),
    );
  }, [unboundSessions.length]);

  const loadMorePinnedSessions = useCallback(() => {
    setPinnedVisibleCount((current) =>
      Math.min(current + SIDEBAR_SESSION_PAGE_SIZE, pinnedSessions.length),
    );
  }, [pinnedSessions.length]);

  const suppressScrollFade = !settingsMode && narrow;
  const scrollFadeLayoutKey = JSON.stringify([
    translucency,
    settingsTab,
    extensionSettingsId,
    extensionSettingsItems.length,
    sessions.length,
    pinnedSessions.length,
    workspaceGroups.length,
    unboundSessions.length,
    collapsedWorkspaceIds,
    pinnedSectionExpanded,
    workspaceSectionExpanded,
    noWorkspaceSectionExpanded,
  ]);
  const scrollEdgeFades = suppressScrollFade
    ? { top: false, bottom: false }
    : scrollFadeResult?.key === scrollFadeLayoutKey
      ? scrollFadeResult.fades
      : { top: false, bottom: false };
  useEffect(() => {
    if (suppressScrollFade) {
      return;
    }
    const region = scrollFadeRegionRef.current;
    if (!region) {
      return;
    }

    const viewport = region.querySelector("[data-radix-scroll-area-viewport]");
    if (!(viewport instanceof HTMLElement)) {
      return;
    }

    const syncScrollEdgeFades = () => {
      setScrollFadeResult({
        key: scrollFadeLayoutKey,
        fades: readSidebarScrollEdgeFades(viewport),
      });
    };

    syncScrollEdgeFades();
    viewport.addEventListener("scroll", syncScrollEdgeFades, { passive: true });
    const resizeObserver = new ResizeObserver(syncScrollEdgeFades);
    resizeObserver.observe(viewport);
    const scrollContent = viewport.firstElementChild;
    if (scrollContent instanceof Element) {
      resizeObserver.observe(scrollContent);
    }

    return () => {
      viewport.removeEventListener("scroll", syncScrollEdgeFades);
      resizeObserver.disconnect();
    };
  }, [suppressScrollFade, scrollFadeLayoutKey]);

  const setWorkspaceGroupExpanded = useCallback((groupId: string, open: boolean) => {
    setCollapsedWorkspaceIds((current) => {
      const next = { ...current, [groupId]: open };
      writeWorkspaceSidebarExpandedById(next);
      return next;
    });
  }, []);

  useEffect(() => {
    registerThreadSidebarDigitShortcut({
      resolveVisibleSessions() {
        return listVisibleSidebarSessions({
          pinnedSessions,
          workspaceGroups,
          unboundSessions,
          pinnedSectionExpanded,
          workspaceSectionExpanded,
          noWorkspaceSectionExpanded,
          collapsedWorkspaceIds,
          visibleCountByWorkspaceGroupId,
          pinnedVisibleCount,
          unboundVisibleCount,
        });
      },
    });
    return () => {
      unregisterThreadSidebarDigitShortcut();
    };
  }, [
    collapsedWorkspaceIds,
    noWorkspaceSectionExpanded,
    pinnedSectionExpanded,
    pinnedSessions,
    pinnedVisibleCount,
    unboundSessions,
    unboundVisibleCount,
    visibleCountByWorkspaceGroupId,
    workspaceGroups,
    workspaceSectionExpanded,
  ]);

  const setWorkspaceSectionExpandedPersisted = useCallback((open: boolean) => {
    setWorkspaceSectionExpanded(open);
    writeSidebarWorkspaceSectionExpanded(open);
  }, []);

  const setNoWorkspaceSectionExpandedPersisted = useCallback((open: boolean) => {
    setNoWorkspaceSectionExpanded(open);
    writeSidebarNoWorkspaceSectionExpanded(open);
  }, []);

  const setPinnedSectionExpandedPersisted = useCallback((open: boolean) => {
    setPinnedSectionExpanded(open);
    writeSidebarPinnedSectionExpanded(open);
  }, []);

  const showPinned = pinnedSessions.length > 0;
  const showWorkspaces = workspaceGroups.length > 0;
  const showUnbound = unboundSessions.length > 0;

  return (
    <aside
      className={cn(
        "flex h-full w-full min-w-0 flex-col overflow-hidden text-chrome-secondary-label",
        translucency ? "bg-transparent" : "bg-chrome-background",
        className,
      )}
      data-narrow={narrow || undefined}
      id="thread-sidebar-panel"
      aria-label={
        settingsMode ? t("threadSidebar.settingsNavAria") : t("threadSidebar.threadNavAria")
      }
    >
      {settingsMode ? (
        <div className={cn("flex flex-col gap-2 px-1.5 pt-2.5", narrow && "items-center")}>
          <Button
            type="button"
            variant="ghost"
            size={narrow ? "icon" : "sm"}
            className={cn(
              "text-xs",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              sidebarItemHoverClass(translucency),
              narrow ? "size-8" : "h-8 w-full justify-start gap-2",
            )}
            onClick={onBackToSessions}
          >
            <ArrowLeft className="size-3.5" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("common.back")}</span>
          </Button>
        </div>
      ) : (
        <div
          className={cn(
            "flex flex-col gap-1.5 pb-1.5 px-1.5 pt-2.5",
            narrow && "shrink-0 items-center",
          )}
        >
          <Button
            type="button"
            variant={sidebarNavButtonVariant(translucency, newThreadNavActive)}
            size={narrow ? "icon" : "sm"}
            aria-current={newThreadNavActive ? "page" : undefined}
            draggable={newThreadDragEnabled}
            className={cn(
              "text-xs",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              newThreadNavActive
                ? sidebarItemSelectedClass(translucency)
                : sidebarItemHoverClass(translucency),
              narrow ? "size-8 shrink-0" : "group h-8 w-full justify-start gap-2",
            )}
            disabled={disabled || (newThreadBusy && !newThreadNavActive)}
            onClick={onNewThread}
            onDragStart={(event) => {
              if (!split || !newThreadDragEnabled) {
                event.preventDefault();
                return;
              }
              const payload = { kind: "new" as const };
              setSidebarSessionDragData(event.dataTransfer, payload);
              split.startSidebarSessionDrag(payload);
            }}
            onDragEnd={() => split?.clearSidebarSessionDrag()}
          >
            <Compose className="size-3.5" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("threadSidebar.newThread")}</span>
            {!narrow && (
              <span className={sidebarItemShortcutClass} aria-hidden>
                {newThreadShortcutLabel}
              </span>
            )}
          </Button>
          {onOpenAutomations ? (
            <Button
              type="button"
              variant={sidebarNavButtonVariant(translucency, automationsActive)}
              size={narrow ? "icon" : "sm"}
              title={narrow ? t("threadSidebar.automations") : undefined}
              aria-current={automationsActive ? "page" : undefined}
              className={cn(
                "text-xs",
                sidebarItemDefaultTextClass,
                sidebarInteractionMotionClass,
                automationsActive
                  ? sidebarItemSelectedClass(translucency)
                  : sidebarItemHoverClass(translucency),
                narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
              )}
              disabled={disabled}
              onClick={onOpenAutomations}
            >
              <Clock className="size-3.5" aria-hidden strokeWidth={1.75} />
              <span className={cn(narrow && "sr-only")}>{t("threadSidebar.automations")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant={sidebarNavButtonVariant(translucency, marketplaceActive)}
            size={narrow ? "icon" : "sm"}
            title={narrow ? t("threadSidebar.extensions") : undefined}
            aria-current={marketplaceActive ? "page" : undefined}
            className={cn(
              "text-xs",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              marketplaceActive
                ? sidebarItemSelectedClass(translucency)
                : sidebarItemHoverClass(translucency),
              narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
            )}
            disabled={disabled}
            onClick={onOpenMarketplace}
          >
            <Blocks className="size-3.5" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("threadSidebar.extensions")}</span>
          </Button>
        </div>
      )}

      <div
        ref={scrollFadeRegionRef}
        className={cn(
          "relative min-h-0 w-full min-w-0 flex-1 overflow-hidden",
          !settingsMode && narrow && "hidden min-h-0 flex-none",
        )}
        aria-hidden={!settingsMode && narrow}
      >
        <ScrollArea
          overscroll="contain"
          className="h-full min-h-0 [&>[data-slot=scroll-area-scrollbar]]:mr-px"
          type="hover"
          scrollHideDelay={450}
          style={sidebarScrollAreaMaskStyle(scrollEdgeFades.top, scrollEdgeFades.bottom)}
        >
          {settingsMode ? (
            <nav
              className="flex min-w-0 flex-col gap-0.5 p-1.5"
              aria-label={t("threadSidebar.settingsTabsAria")}
            >
              {(
                [
                  { key: "settings-primary", tabs: settingsPrimaryTabs },
                  { key: "settings-capability", tabs: settingsCapabilityTabs },
                  { key: "settings-connect", tabs: settingsConnectTabs },
                ] as const
              ).map((group, groupIndex) => (
                <div
                  key={group.key}
                  className={cn("flex min-w-0 flex-col gap-0.5", groupIndex > 0 && "mt-3")}
                >
                  {group.tabs.map((tab) => {
                    const selected = extensionSettingsId === null && tab.id === settingsTab;
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => onSettingsTabChange?.(tab.id)}
                        aria-current={selected ? "page" : undefined}
                        title={narrow ? t(tab.labelKey) : undefined}
                        className={cn(
                          buttonVariants({
                            variant: sidebarNavButtonVariant(translucency, selected),
                            size: narrow ? "icon" : "sm",
                          }),
                          "text-xs",
                          sidebarItemDefaultTextClass,
                          sidebarInteractionMotionClass,
                          selected
                            ? sidebarItemSelectedClass(translucency)
                            : sidebarItemHoverClass(translucency),
                          narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
                        )}
                      >
                        <Icon className="size-3.5" aria-hidden strokeWidth={1.75} />
                        <span className={cn("min-w-0 truncate", narrow && "sr-only")}>
                          {t(tab.labelKey)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
              {extensionSettingsItems.length > 0 ? (
                <>
                  <div className="h-2" aria-hidden />
                  {narrow ? null : (
                    <p className="px-2.5 pb-1 text-[0.65rem] text-chrome-secondary-label">
                      {t("threadSidebar.extensionSettings")}
                    </p>
                  )}
                  {extensionSettingsItems.map((item) => {
                    const selected = item.id === extensionSettingsId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => onExtensionSettingsChange?.(item.id)}
                        aria-current={selected ? "page" : undefined}
                        title={narrow ? item.label : undefined}
                        className={cn(
                          buttonVariants({
                            variant: sidebarNavButtonVariant(translucency, selected),
                            size: narrow ? "icon" : "sm",
                          }),
                          "text-xs",
                          sidebarItemDefaultTextClass,
                          sidebarInteractionMotionClass,
                          selected
                            ? sidebarItemSelectedClass(translucency)
                            : sidebarItemHoverClass(translucency),
                          narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
                        )}
                      >
                        <Blocks className="size-3.5" aria-hidden strokeWidth={1.75} />
                        <span className={cn("min-w-0 truncate", narrow && "sr-only")}>
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </>
              ) : null}
            </nav>
          ) : (
            <div className={cn("min-w-0 px-1.5", sidebarSessionsScrollInsetClass)}>
              {showPinned ? (
                <SessionListNav
                  ariaLabel={t("threadSidebar.pinned")}
                  canRenameSession={canRenameSession}
                  canDeleteSession={canDeleteSession}
                  contextMenuSession={contextMenuSession}
                  contextMenuSessionRef={contextMenuSessionRef}
                  renameSessionBusy={renameSessionBusy}
                  deleteSessionBusy={deleteSessionBusy}
                  onSessionContextMenuCapture={handleSessionContextMenuCapture}
                  onContextMenuOpenChange={handleContextMenuOpenChange}
                  onContextMenuCloseAutoFocus={handleContextMenuCloseAutoFocus}
                  onRequestRename={handleRenameStartFromMenu}
                  onRequestTogglePin={handleTogglePin}
                  onRequestDelete={handleContextMenuDelete}
                >
                  <SidebarSectionCollapsible
                    label={t("threadSidebar.pinned")}
                    expanded={pinnedSectionExpanded}
                    disabled={disabled}
                    onOpenChange={setPinnedSectionExpandedPersisted}
                  >
                    <SessionListGitTooltip>
                      <SessionListGitTooltip.Zone className="flex min-w-0 flex-col gap-0.5">
                        {pinnedSessions.slice(0, pinnedVisibleCount).map((session) => (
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
                              nested={false}
                              selected={isSessionSelected(session.sessionId)}
                              disabled={disabled}
                              translucency={translucency}
                              pinned={typeof session.pinnedAtUnixMs === "number"}
                              onSelectSession={onSelectSession}
                              onTogglePin={
                                onTogglePinSession ? () => handleTogglePin(session) : undefined
                              }
                              renaming={renamingSessionId === session.sessionId}
                              renameValue={
                                renamingSessionId === session.sessionId ? renameValue : undefined
                              }
                              onRenameValueChange={setRenameValue}
                              onRenameCommit={() => void handleRenameCommit()}
                              onRenameCancel={handleRenameCancel}
                              onRenameStart={
                                canRenameSession && !session.isBusy
                                  ? () => handleRenameStart(session)
                                  : undefined
                              }
                            />
                          </SessionListGitTooltip.Row>
                        ))}
                        <SessionListLoadMore
                          tabStopId="pinned-load-more"
                          hiddenCount={pinnedSessions.length - pinnedVisibleCount}
                          disabled={disabled}
                          onLoadMore={loadMorePinnedSessions}
                        />
                      </SessionListGitTooltip.Zone>
                    </SessionListGitTooltip>
                  </SidebarSectionCollapsible>
                </SessionListNav>
              ) : null}
              {showPinned && (showWorkspaces || showUnbound) ? (
                <div className="h-2" aria-hidden />
              ) : null}
              {showWorkspaces ? (
                <SidebarSectionCollapsible
                  label={t("threadSidebar.workspaces")}
                  expanded={workspaceSectionExpanded}
                  disabled={disabled}
                  onOpenChange={setWorkspaceSectionExpandedPersisted}
                  contextMenu={
                    canRemoveWorkspace
                      ? {
                          ariaLabel: t("threadSidebar.sectionActions"),
                          itemLabel: t("common.remove"),
                          icon: <X aria-hidden strokeWidth={1.75} />,
                          disabled: sectionBulkBusy || workspaceSectionHasBusySession,
                          disabledTitle: workspaceSectionHasBusySession
                            ? t("threadSidebar.cannotRemoveBusyInSection")
                            : undefined,
                          onSelect: () => {
                            setSectionBulkTarget("workspace-section");
                            setSectionBulkDialogOpen(true);
                          },
                        }
                      : undefined
                  }
                >
                  <WorkspaceListNav
                    canRemoveWorkspace={canRemoveWorkspace}
                    canRenameSession={canRenameSession}
                    canDeleteSession={canDeleteSession}
                    contextMenuWorkspaceGroup={contextMenuWorkspaceGroup}
                    contextMenuWorkspaceGroupRef={contextMenuWorkspaceGroupRef}
                    contextMenuSession={contextMenuSession}
                    contextMenuSessionRef={contextMenuSessionRef}
                    removeWorkspaceBusy={removeWorkspaceBusy}
                    renameSessionBusy={renameSessionBusy}
                    deleteSessionBusy={deleteSessionBusy}
                    onContextMenuCapture={handleWorkspaceContextMenuCapture}
                    onContextMenuCloseAutoFocus={handleContextMenuCloseAutoFocus}
                    onRequestRemoveWorkspace={handleWorkspaceContextMenuRemove}
                    onRequestRenameSession={handleRenameStartFromMenu}
                    onRequestTogglePin={handleTogglePin}
                    onRequestDeleteSession={handleContextMenuDelete}
                  >
                    {workspaceGroups.map((group) => {
                      const expanded = collapsedWorkspaceIds[group.id] !== false;
                      const visibleCount =
                        visibleCountByWorkspaceGroupId[group.id] ?? SIDEBAR_SESSION_PAGE_SIZE;
                      const visibleSessions = group.sessions.slice(0, visibleCount);
                      const hiddenSessionCount = group.sessions.length - visibleSessions.length;

                      return (
                        <WorkspaceSessionGroupCollapsible
                          key={group.id}
                          group={group}
                          expanded={expanded}
                          disabled={disabled}
                          translucency={translucency}
                          visibleSessions={visibleSessions}
                          hiddenSessionCount={hiddenSessionCount}
                          unseenCompletedSessionIds={unseenCompletedSessionIds}
                          isSessionSelected={isSessionSelected}
                          onOpenChange={(open) => {
                            if (disabled) {
                              return;
                            }
                            setWorkspaceGroupExpanded(group.id, open);
                          }}
                          onSelectSession={onSelectSession}
                          onTogglePinSession={handleTogglePin}
                          onLoadMore={() =>
                            loadMoreWorkspaceGroupSessions(group.id, group.sessions.length)
                          }
                          onNewThreadInWorkspace={onNewThreadInWorkspace}
                          newThreadBusy={newThreadBusy}
                          renamingSessionId={renamingSessionId}
                          renameValue={renameValue}
                          onRenameValueChange={setRenameValue}
                          onRenameCommit={() => void handleRenameCommit()}
                          onRenameCancel={handleRenameCancel}
                          onRenameStart={handleRenameStart}
                          canRenameSession={canRenameSession}
                          groupNodeRef={(node) =>
                            workspaceGroupReorder.registerGroupNode(group.id, node)
                          }
                          headerPointerHandlers={workspaceGroupReorder.getHeaderPointerHandlers(
                            group.id,
                          )}
                          onHeaderClickCapture={workspaceGroupReorder.handleHeaderClickCapture}
                          isDragging={workspaceGroupReorder.draggingGroupId === group.id}
                          isPressing={workspaceGroupReorder.pressingGroupId === group.id}
                          workspaceReorderActive={workspaceGroupReorder.draggingGroupId !== null}
                        />
                      );
                    })}
                  </WorkspaceListNav>
                </SidebarSectionCollapsible>
              ) : null}
              {showWorkspaces && showUnbound ? <div className="h-2" aria-hidden /> : null}
              <SessionListNav
                ariaLabel={t("threadSidebar.workspaceThreadsAria")}
                canRenameSession={canRenameSession}
                canDeleteSession={canDeleteSession}
                contextMenuSession={contextMenuSession}
                contextMenuSessionRef={contextMenuSessionRef}
                renameSessionBusy={renameSessionBusy}
                deleteSessionBusy={deleteSessionBusy}
                onSessionContextMenuCapture={handleSessionContextMenuCapture}
                onContextMenuOpenChange={handleContextMenuOpenChange}
                onContextMenuCloseAutoFocus={handleContextMenuCloseAutoFocus}
                onRequestRename={handleRenameStartFromMenu}
                onRequestTogglePin={handleTogglePin}
                onRequestDelete={handleContextMenuDelete}
              >
                {showUnbound ? (
                  <SidebarSectionCollapsible
                    label={t("threadSidebar.noWorkspaceThreads")}
                    expanded={noWorkspaceSectionExpanded}
                    disabled={disabled}
                    headerClassName="pt-1"
                    onOpenChange={setNoWorkspaceSectionExpandedPersisted}
                    contextMenu={
                      canDeleteSession
                        ? {
                            ariaLabel: t("threadSidebar.sectionActions"),
                            itemLabel: t("common.delete"),
                            disabled: sectionBulkBusy || noWorkspaceSectionHasBusySession,
                            disabledTitle: noWorkspaceSectionHasBusySession
                              ? t("threadSidebar.cannotDeleteBusyInSection")
                              : undefined,
                            onSelect: () => {
                              setSectionBulkTarget("no-workspace-section");
                              setSectionBulkDialogOpen(true);
                            },
                          }
                        : undefined
                    }
                  >
                    <SessionListGitTooltip>
                      <SessionListGitTooltip.Zone className="flex min-w-0 flex-col gap-0.5">
                        {unboundSessions.slice(0, unboundVisibleCount).map((session) => (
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
                              nested={false}
                              selected={isSessionSelected(session.sessionId)}
                              disabled={disabled}
                              translucency={translucency}
                              pinned={typeof session.pinnedAtUnixMs === "number"}
                              onSelectSession={onSelectSession}
                              onTogglePin={
                                onTogglePinSession ? () => handleTogglePin(session) : undefined
                              }
                              renaming={renamingSessionId === session.sessionId}
                              renameValue={
                                renamingSessionId === session.sessionId ? renameValue : undefined
                              }
                              onRenameValueChange={setRenameValue}
                              onRenameCommit={() => void handleRenameCommit()}
                              onRenameCancel={handleRenameCancel}
                              onRenameStart={
                                canRenameSession && !session.isBusy
                                  ? () => handleRenameStart(session)
                                  : undefined
                              }
                            />
                          </SessionListGitTooltip.Row>
                        ))}
                        <SessionListLoadMore
                          tabStopId="unbound-load-more"
                          hiddenCount={unboundSessions.length - unboundVisibleCount}
                          disabled={disabled}
                          onLoadMore={loadMoreUnboundSessions}
                        />
                      </SessionListGitTooltip.Zone>
                    </SessionListGitTooltip>
                  </SidebarSectionCollapsible>
                ) : null}
              </SessionListNav>
            </div>
          )}
        </ScrollArea>
      </div>

      {!settingsMode ? (
        <div className={cn("shrink-0 px-2 pb-2", narrow && "mt-auto flex flex-col items-center")}>
          {narrow ? (
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={cn(
                    sidebarItemDefaultTextClass,
                    sidebarInteractionMotionClass,
                    sidebarItemHoverClass(translucency),
                    "size-8",
                  )}
                  onClick={onOpenSettings}
                  aria-label={t("settings.title")}
                >
                  <Gear className="size-3.5" aria-hidden strokeWidth={1.75} />
                  <span className="sr-only">{t("settings.title")}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t("settings.title")} <SettingsShortcutKbd />
              </TooltipContent>
            </Tooltip>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                sidebarItemDefaultTextClass,
                sidebarInteractionMotionClass,
                sidebarItemHoverClass(translucency),
                "group h-8 w-full justify-start gap-2",
              )}
              onClick={onOpenSettings}
            >
              <Gear className="size-3.5" aria-hidden strokeWidth={1.75} />
              <span>{t("settings.title")}</span>
              <span className={sidebarItemShortcutClass} aria-hidden>
                {settingsShortcutLabelText}
              </span>
            </Button>
          )}
        </div>
      ) : null}

      <AlertDialog
        open={deleteSessionDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setDeleteSessionDialogOpen(true);
          } else if (!deleteSessionBusy) {
            dismissDeleteSessionDialog();
          }
        }}
        title={t("threadSidebar.deleteThreadConfirmTitle", {
          name: deleteTarget?.displayName ?? "",
        })}
        description={t("threadSidebar.deleteThreadConfirmDescription")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={deleteSessionBusy}
        onConfirm={async () => {
          const target = deleteTarget;
          if (!target || !onDeleteSession) {
            return;
          }
          await onDeleteSession(target.sessionId);
          dismissDeleteSessionDialog();
        }}
      />

      <AlertDialog
        open={sectionBulkDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setSectionBulkDialogOpen(true);
          } else if (!sectionBulkBusy) {
            dismissSectionBulkDialog();
          }
        }}
        title={
          sectionBulkTarget === "workspace-section"
            ? t("threadSidebar.removeAllWorkspacesConfirmTitle")
            : t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmTitle")
        }
        description={
          sectionBulkTarget === "workspace-section"
            ? t("threadSidebar.removeAllWorkspacesConfirmDescription", {
                workspaceCount: workspaceGroups.length,
                threadCount: workspaceSectionSessionCount,
              })
            : t("threadSidebar.deleteAllNoWorkspaceThreadsConfirmDescription", {
                count: unboundSessions.length,
              })
        }
        confirmLabel={
          sectionBulkTarget === "workspace-section" ? t("common.remove") : t("common.delete")
        }
        cancelLabel={t("common.cancel")}
        busy={sectionBulkBusy}
        onConfirm={async () => {
          const target = sectionBulkTarget;
          if (!target) {
            return;
          }
          if (target === "workspace-section") {
            if (!onRemoveWorkspace) {
              return;
            }
            for (const group of workspaceGroups) {
              await onRemoveWorkspace(group.rootPath ?? group.id);
            }
          } else if (onDeleteSession) {
            for (const session of unboundSessions) {
              await onDeleteSession(session.sessionId);
            }
          }
          dismissSectionBulkDialog();
        }}
      />

      <AlertDialog
        open={removeWorkspaceDialogOpen}
        onOpenChange={(open) => {
          if (open) {
            setRemoveWorkspaceDialogOpen(true);
          } else if (!removeWorkspaceBusy) {
            dismissRemoveWorkspaceDialog();
          }
        }}
        title={t("threadSidebar.removeWorkspaceConfirmTitle", {
          name: removeWorkspaceTarget?.label ?? "",
        })}
        description={t("threadSidebar.removeWorkspaceConfirmDescription", {
          count: removeWorkspaceTarget?.sessions.length ?? 0,
        })}
        confirmLabel={t("common.remove")}
        cancelLabel={t("common.cancel")}
        busy={removeWorkspaceBusy}
        onConfirm={async () => {
          const target = removeWorkspaceTarget;
          if (!target || !onRemoveWorkspace) {
            return;
          }
          await onRemoveWorkspace(target.rootPath ?? target.id);
          dismissRemoveWorkspaceDialog();
        }}
      />
    </aside>
  );
}

export const ThreadSidebar = memo(ThreadSidebarInner);
