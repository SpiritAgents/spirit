import { Compose } from "@spiritagent/icons/compose";
import { Gear } from "@spiritagent/icons/gear";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { X } from "@spiritagent/icons/x";
import { Button, buttonVariants } from "@spiritagent/ui/button";
import { DESKTOP_INSET_SURFACE_FLUSH } from "@spiritagent/ui/chrome";
import {
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarItemHoverClass,
  sidebarItemSelectedClass,
  sidebarNavButtonVariant,
  sidebarScrollAreaMaskStyle,
} from "@spiritagent/ui/chrome/sidebar-styles";
import {
  SessionListLoadMore,
  SessionListRow,
  SidebarSectionCollapsible,
  WorkspaceSessionGroupShell,
  type SessionListRowLabels,
} from "@spiritagent/ui/chrome/thread-sidebar-primitives";
import { useSidebarScrollFade } from "@spiritagent/ui/chrome/use-sidebar-scroll-fade";
import {
  deriveWorkspaceLabel,
  sameWorkspacePath,
} from "@spiritagent/ui/chrome/workspace-display-label";
import { cn } from "@spiritagent/ui/cn";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@spiritagent/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@spiritagent/ui/dialog";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { resolveWorkspaceGroupingRoot } from "@spiritagent/ui/workspace-grouping";
import {
  ArrowLeft,
  Blocks,
  Layers,
  MoonStar,
  Palette,
  Plug,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { useI18n } from "@/i18n/provider";
import i18n, { useTranslation } from "@/lib/desktop-preview-i18n";
import { shortcutLabel } from "@/lib/desktop-shell";
import {
  readSidebarNoWorkspaceSectionExpanded,
  readSidebarWorkspaceSectionExpanded,
  readWorkspaceSidebarExpandedById,
  writeSidebarNoWorkspaceSectionExpanded,
  writeSidebarWorkspaceSectionExpanded,
  writeWorkspaceSidebarExpandedById,
} from "@/lib/layout-prefs";
import { sidebarSessionsScrollTopGapClass } from "@/lib/mask-styles";
import type { SessionListItem } from "@/types/spirit-desktop";

/** Platform shortcut hint, computed at module load (the platform never changes at runtime). */
const newThreadShortcutLabel = shortcutLabel("N");

type ThreadSidebarProps = {
  className?: string;
  panelId?: string;
  /** Narrow rail: restyle/collapse the list without swapping the whole subtree. */
  narrow: boolean;
  mode?: "sessions" | "settings";
  /** User home directory, used to group home-directory sessions into the "No workspace" section. */
  userHomeDirectory?: string | null;
  sessions: SessionListItem[];
  activeFilePath: string | null;
  onSelectSession: (path: string) => void;
  onNewThread: () => void;
  onOpenMarketplace?: () => void;
  extensionPage?: {
    name: string;
    icon: ReactNode;
    active: boolean;
    onOpen: () => void;
  };
  onOpenSettings: () => void;
  onBackToSessions?: () => void;
  marketplaceActive?: boolean;
  settingsTab?: SettingsSidebarTab;
  extensionSettingsId?: string | null;
  extensionSettingsItems?: Array<{
    id: string;
    label: string;
  }>;
  onSettingsTabChange?: (tab: SettingsSidebarTab) => void;
  onExtensionSettingsChange?: (extensionId: string) => void;
  translucency?: boolean;
  newThreadBusy?: boolean;
  sessionNavigationBusy?: boolean;
  deleteSessionBusy?: boolean;
  onDeleteSession?: (path: string) => void | Promise<void>;
  removeWorkspaceBusy?: boolean;
  onRemoveWorkspace?: (workspacePath: string) => void | Promise<void>;
  disabled?: boolean;
  unseenCompletedSessionPaths?: ReadonlySet<string>;
};

export type SettingsSidebarTab =
  | "basic"
  | "appearance"
  | "models"
  | "mcps"
  | "skills"
  | "extensions"
  | "dreams";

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

function resolveGroupLabel(workspaceRoot: string | null | undefined): string {
  const trimmed = workspaceRoot?.trim();
  if (!trimmed) {
    return i18n.t("threadSidebar.currentWorkspace");
  }
  return deriveWorkspaceLabel(trimmed);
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
      label: resolveGroupLabel(groupingRoot),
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
  return sameWorkspacePath(root, homeDirectory);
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

type SessionListNavProps = {
  ariaLabel: string;
  canDeleteSession: boolean;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  deleteSessionBusy?: boolean;
  onSessionContextMenuCapture(event: MouseEvent<HTMLElement>): void;
  onContextMenuOpenChange(open: boolean): void;
  onRequestDelete(session: SessionListItem): void;
  children: ReactNode;
};

function SessionListNav({
  ariaLabel,
  canDeleteSession,
  contextMenuSession,
  contextMenuSessionRef,
  deleteSessionBusy,
  onSessionContextMenuCapture,
  onContextMenuOpenChange,
  onRequestDelete,
  children,
}: SessionListNavProps) {
  const { t } = useTranslation();

  const nav = (
    <div
      role="group"
      className="flex min-w-0 flex-col"
      aria-label={ariaLabel}
      onContextMenuCapture={canDeleteSession ? onSessionContextMenuCapture : undefined}
    >
      {children}
    </div>
  );

  if (!canDeleteSession) {
    return nav;
  }

  const busy = contextMenuSession?.isBusy === true;

  return (
    <ContextMenu onOpenChange={onContextMenuOpenChange}>
      <ContextMenuTrigger asChild>{nav}</ContextMenuTrigger>
      <ContextMenuContent aria-label={t("threadSidebar.threadActions")}>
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
          {t("threadSidebar.deleteThread")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

type WorkspaceListNavProps = {
  canRemoveWorkspace: boolean;
  canDeleteSession: boolean;
  contextMenuWorkspaceGroup: SessionWorkspaceGroup | null;
  contextMenuWorkspaceGroupRef: RefObject<SessionWorkspaceGroup | null>;
  contextMenuSession: SessionListItem | null;
  contextMenuSessionRef: RefObject<SessionListItem | null>;
  removeWorkspaceBusy?: boolean;
  deleteSessionBusy?: boolean;
  onContextMenuCapture(event: MouseEvent<HTMLElement>): void;
  onContextMenuOpenChange(open: boolean): void;
  onRequestRemoveWorkspace(group: SessionWorkspaceGroup): void;
  onRequestDeleteSession(session: SessionListItem): void;
  children: ReactNode;
};

function WorkspaceListNav({
  canRemoveWorkspace,
  canDeleteSession,
  contextMenuWorkspaceGroup,
  contextMenuWorkspaceGroupRef,
  contextMenuSession,
  contextMenuSessionRef,
  removeWorkspaceBusy,
  deleteSessionBusy,
  onContextMenuCapture,
  onContextMenuOpenChange,
  onRequestRemoveWorkspace,
  onRequestDeleteSession,
  children,
}: WorkspaceListNavProps) {
  const { t } = useTranslation();
  const canShowMenu = canRemoveWorkspace || canDeleteSession;

  const inner = (
    <div className="min-w-0" onContextMenuCapture={canShowMenu ? onContextMenuCapture : undefined}>
      {children}
    </div>
  );

  if (!canShowMenu) {
    return inner;
  }

  const isWorkspaceTarget = Boolean(contextMenuWorkspaceGroup);
  const sessionBusy = contextMenuSession?.isBusy === true;

  return (
    <ContextMenu onOpenChange={onContextMenuOpenChange}>
      <ContextMenuTrigger asChild>{inner}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={
          isWorkspaceTarget ? t("threadSidebar.workspaceActions") : t("threadSidebar.threadActions")
        }
      >
        {isWorkspaceTarget && canRemoveWorkspace ? (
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
            {t("threadSidebar.deleteThread")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ThreadSidebarInner({
  className,
  panelId,
  narrow,
  mode = "sessions",
  userHomeDirectory,
  sessions,
  activeFilePath,
  onSelectSession,
  onNewThread,
  onOpenMarketplace,
  extensionPage,
  onOpenSettings,
  onBackToSessions,
  marketplaceActive = false,
  settingsTab = "models",
  extensionSettingsId = null,
  extensionSettingsItems = [],
  onSettingsTabChange,
  onExtensionSettingsChange: _onExtensionSettingsChange,
  translucency,
  newThreadBusy = false,
  sessionNavigationBusy = false,
  deleteSessionBusy = false,
  onDeleteSession,
  removeWorkspaceBusy = false,
  onRemoveWorkspace,
  disabled,
  unseenCompletedSessionPaths,
}: ThreadSidebarProps) {
  const { t } = useTranslation();
  const { messages } = useI18n();
  const fallbackPanelId = useId();
  const resolvedPanelId = panelId ?? fallbackPanelId;
  const rowLabels = useMemo<SessionListRowLabels>(
    () => ({
      running: t("common.running"),
      blocked: t("threadSidebar.threadBlocked"),
      completed: t("threadSidebar.threadCompleted"),
    }),
    [t],
  );
  const loadMoreLabel = t("threadSidebar.loadMoreThreads");
  const previewSettingsTabs = useMemo(
    () =>
      [
        {
          id: "basic" as const,
          label: messages.desktop.threadSidebar.basics,
          icon: SlidersHorizontal,
        },
        { id: "models" as const, label: messages.desktop.threadSidebar.models, icon: Layers },
        { id: "skills" as const, label: messages.desktop.threadSidebar.skills, icon: Sparkles },
        { id: "dreams" as const, label: messages.desktop.threadSidebar.dreams, icon: MoonStar },
        {
          id: "extensions" as const,
          label: messages.desktop.threadSidebar.extensions,
          icon: Blocks,
        },
        { id: "mcps" as const, label: messages.desktop.threadSidebar.mcps, icon: Plug },
        {
          id: "appearance" as const,
          label: messages.desktop.threadSidebar.appearance,
          icon: Palette,
        },
      ] satisfies Array<{ id: SettingsSidebarTab; label: string; icon: LucideIcon }>,
    [messages.desktop.threadSidebar],
  );
  const settingsMode = mode === "settings";
  const { bound, unbound } = useMemo(
    () => partitionSessionsForSidebar(sessions, userHomeDirectory),
    [sessions, userHomeDirectory],
  );
  const workspaceGroups = useMemo(() => buildWorkspaceGroups(bound, undefined), [bound]);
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
  const [visibleCountByWorkspaceGroupId, setVisibleCountByWorkspaceGroupId] = useState<
    Record<string, number>
  >({});
  const [unboundVisibleCount, setUnboundVisibleCount] = useState(SIDEBAR_SESSION_PAGE_SIZE);
  const [deleteTarget, setDeleteTarget] = useState<SessionListItem | null>(null);
  const [removeWorkspaceTarget, setRemoveWorkspaceTarget] = useState<SessionWorkspaceGroup | null>(
    null,
  );
  const [contextMenuSession, setContextMenuSession] = useState<SessionListItem | null>(null);
  const contextMenuSessionRef = useRef<SessionListItem | null>(null);
  const [contextMenuWorkspaceGroup, setContextMenuWorkspaceGroup] =
    useState<SessionWorkspaceGroup | null>(null);
  const contextMenuWorkspaceGroupRef = useRef<SessionWorkspaceGroup | null>(null);
  const sessionByPath = useMemo(() => {
    const map = new Map<string, SessionListItem>();
    for (const session of sessions) {
      map.set(session.path, session);
    }
    return map;
  }, [sessions]);
  const canDeleteSession = Boolean(onDeleteSession) && !disabled;
  const canRemoveWorkspace = Boolean(onRemoveWorkspace) && !disabled;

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

      const sessionRow = (event.target as HTMLElement).closest("[data-session-path]");
      if (sessionRow) {
        const sessionPath = sessionRow.getAttribute("data-session-path");
        const session = sessionPath ? sessionByPath.get(sessionPath) : undefined;
        if (session) {
          contextMenuSessionRef.current = session;
          setContextMenuSession(session);
          contextMenuWorkspaceGroupRef.current = null;
          setContextMenuWorkspaceGroup(null);
          return;
        }
      }
    },
    [sessionByPath, workspaceGroupById],
  );

  const handleWorkspaceContextMenuOpenChange = useCallback((open: boolean) => {
    if (!open) {
      contextMenuWorkspaceGroupRef.current = null;
      setContextMenuWorkspaceGroup(null);
      contextMenuSessionRef.current = null;
      setContextMenuSession(null);
    }
  }, []);

  const handleWorkspaceContextMenuRemove = useCallback((group: SessionWorkspaceGroup) => {
    contextMenuWorkspaceGroupRef.current = null;
    setContextMenuWorkspaceGroup(null);
    setRemoveWorkspaceTarget(group);
  }, []);

  const handleSessionContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const row = (event.target as HTMLElement).closest("[data-session-path]");
      if (!row) {
        return;
      }
      const sessionPath = row.getAttribute("data-session-path");
      const session = sessionPath ? sessionByPath.get(sessionPath) : undefined;
      if (!session) {
        return;
      }
      contextMenuSessionRef.current = session;
      setContextMenuSession(session);
    },
    [sessionByPath],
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
  }, []);

  const isSessionSelected = (sessionPath: string) =>
    !marketplaceActive &&
    !extensionPage?.active &&
    !newThreadBusy &&
    !sessionNavigationBusy &&
    activeFilePath !== null &&
    sameWorkspacePath(sessionPath, activeFilePath);

  if (activeFilePath) {
    const unboundIndex = unboundSessions.findIndex((session) =>
      sameWorkspacePath(session.path, activeFilePath),
    );
    if (unboundIndex >= 0) {
      const needed = visibleCountForSessionIndex(unboundIndex);
      if (unboundVisibleCount < needed) {
        setUnboundVisibleCount(needed);
      }
    } else {
      for (const group of workspaceGroups) {
        const index = group.sessions.findIndex((session) =>
          sameWorkspacePath(session.path, activeFilePath),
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

  const suppressScrollFade = !settingsMode && narrow;
  const scrollFadeLayoutKey = JSON.stringify([
    translucency,
    settingsTab,
    extensionSettingsId,
    extensionSettingsItems.length,
    sessions.length,
    workspaceGroups.length,
    unboundSessions.length,
    collapsedWorkspaceIds,
    workspaceSectionExpanded,
    noWorkspaceSectionExpanded,
  ]);
  const { scrollFadeRegionRef, scrollEdgeFades } = useSidebarScrollFade(
    suppressScrollFade,
    scrollFadeLayoutKey,
  );

  const setWorkspaceGroupExpanded = useCallback((groupId: string, open: boolean) => {
    setCollapsedWorkspaceIds((current) => {
      const next = { ...current, [groupId]: open };
      writeWorkspaceSidebarExpandedById(next);
      return next;
    });
  }, []);

  const setWorkspaceSectionExpandedPersisted = useCallback((open: boolean) => {
    setWorkspaceSectionExpanded(open);
    writeSidebarWorkspaceSectionExpanded(open);
  }, []);

  const setNoWorkspaceSectionExpandedPersisted = useCallback((open: boolean) => {
    setNoWorkspaceSectionExpanded(open);
    writeSidebarNoWorkspaceSectionExpanded(open);
  }, []);

  return (
    <div
      role="region"
      data-slot="thread-sidebar-panel"
      className={cn(
        "flex h-full w-full min-w-0 flex-col overflow-hidden text-chrome-secondary-label",
        translucency ? "bg-transparent" : "bg-chrome-background",
        className,
      )}
      data-narrow={narrow || undefined}
      id={resolvedPanelId}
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
              DESKTOP_INSET_SURFACE_FLUSH,
              narrow ? "size-8" : "h-8 w-full justify-start gap-2",
            )}
            onClick={onBackToSessions}
          >
            <ArrowLeft className="size-4 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("common.back")}</span>
          </Button>
        </div>
      ) : (
        <div
          className={cn("flex flex-col gap-0 px-1.5 pt-[7px]", narrow && "shrink-0 items-center")}
        >
          <Button
            type="button"
            variant="ghost"
            size={narrow ? "icon" : "sm"}
            className={cn(
              "text-xs",
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              sidebarItemHoverClass(translucency),
              "[--spirit-inset-surface-y:3px]",
              narrow ? "w-8 h-[38px] shrink-0" : "group h-[38px] w-full justify-start gap-2",
            )}
            disabled={disabled || newThreadBusy}
            onClick={onNewThread}
          >
            <Compose className="size-3.5" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("threadSidebar.newThread")}</span>
            {!narrow && (
              <span
                dir="ltr"
                className="ms-auto text-[0.65rem] text-chrome-secondary-label"
                aria-hidden
              >
                {newThreadShortcutLabel}
              </span>
            )}
          </Button>
          {extensionPage ? (
            <Button
              type="button"
              variant={sidebarNavButtonVariant(translucency, extensionPage.active)}
              size={narrow ? "icon" : "sm"}
              title={narrow ? extensionPage.name : undefined}
              aria-current={extensionPage.active ? "page" : undefined}
              className={cn(
                "text-xs",
                sidebarItemDefaultTextClass,
                sidebarInteractionMotionClass,
                extensionPage.active
                  ? sidebarItemSelectedClass(translucency)
                  : sidebarItemHoverClass(translucency),
                "[--spirit-inset-surface-y:3px]",
                narrow ? "w-8 h-[38px] shrink-0" : "group h-[38px] w-full justify-start gap-2",
              )}
              disabled={disabled}
              onClick={extensionPage.onOpen}
            >
              {extensionPage.icon}
              <span className={narrow ? "sr-only" : "truncate"}>{extensionPage.name}</span>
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
              "[--spirit-inset-surface-y:3px]",
              narrow ? "w-8 h-[38px] shrink-0" : "group h-[38px] w-full justify-start gap-2",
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
          !settingsMode && sidebarSessionsScrollTopGapClass,
          !settingsMode && narrow && "hidden min-h-0 flex-none",
        )}
        aria-hidden={!settingsMode && narrow}
      >
        <ScrollArea
          className="h-full min-h-0"
          type="hover"
          scrollHideDelay={450}
          style={sidebarScrollAreaMaskStyle(scrollEdgeFades.top, scrollEdgeFades.bottom)}
        >
          {settingsMode ? (
            <div
              role="group"
              className="flex min-w-0 flex-col px-1.5 py-[5px]"
              aria-label={messages.desktop.threadSidebar.settingsTabsAria}
            >
              {previewSettingsTabs.map((tab) => {
                const selected = tab.id === settingsTab;
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => onSettingsTabChange?.(tab.id)}
                    aria-current={selected ? "page" : undefined}
                    title={narrow ? tab.label : undefined}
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
                      narrow ? "w-8 h-[34px] shrink-0" : "h-[34px] w-full justify-start gap-2",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden strokeWidth={1.75} />
                    <span className={cn("min-w-0 truncate", narrow && "sr-only")}>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="min-w-0 px-1.5 pb-1.5">
              {workspaceGroups.length > 0 ? (
                <SidebarSectionCollapsible
                  label={t("threadSidebar.workspaces")}
                  expanded={workspaceSectionExpanded}
                  disabled={disabled}
                  headerClassName="pt-2"
                  onOpenChange={setWorkspaceSectionExpandedPersisted}
                >
                  <WorkspaceListNav
                    canRemoveWorkspace={canRemoveWorkspace}
                    canDeleteSession={canDeleteSession}
                    contextMenuWorkspaceGroup={contextMenuWorkspaceGroup}
                    contextMenuWorkspaceGroupRef={contextMenuWorkspaceGroupRef}
                    contextMenuSession={contextMenuSession}
                    contextMenuSessionRef={contextMenuSessionRef}
                    removeWorkspaceBusy={removeWorkspaceBusy}
                    deleteSessionBusy={deleteSessionBusy}
                    onContextMenuCapture={handleWorkspaceContextMenuCapture}
                    onContextMenuOpenChange={handleWorkspaceContextMenuOpenChange}
                    onRequestRemoveWorkspace={handleWorkspaceContextMenuRemove}
                    onRequestDeleteSession={handleContextMenuDelete}
                  >
                    {workspaceGroups.map((group) => {
                      const expanded = collapsedWorkspaceIds[group.id] !== false;
                      const visibleCount =
                        visibleCountByWorkspaceGroupId[group.id] ?? SIDEBAR_SESSION_PAGE_SIZE;
                      const visibleSessions = group.sessions.slice(0, visibleCount);
                      const hiddenSessionCount = group.sessions.length - visibleSessions.length;

                      return (
                        <WorkspaceSessionGroupShell
                          key={group.id}
                          groupId={group.id}
                          label={group.label}
                          rootPath={group.rootPath}
                          expanded={expanded}
                          disabled={disabled}
                          translucency={translucency}
                          onOpenChange={(open) => {
                            if (disabled) {
                              return;
                            }
                            setWorkspaceGroupExpanded(group.id, open);
                          }}
                        >
                          <div className="flex min-w-0 flex-col">
                            {visibleSessions.map((session) => (
                              <SessionListRow
                                key={session.path}
                                sessionKey={session.path}
                                sessionPath={session.path}
                                displayName={session.displayName}
                                isBusy={session.isBusy}
                                isBlocked={session.isBlocked}
                                showCompletedUnseen={
                                  unseenCompletedSessionPaths?.has(session.path) === true
                                }
                                nested
                                selected={isSessionSelected(session.path)}
                                disabled={disabled}
                                translucency={translucency}
                                labels={rowLabels}
                                onSelect={() => onSelectSession(session.path)}
                              />
                            ))}
                            <SessionListLoadMore
                              label={loadMoreLabel}
                              hiddenCount={hiddenSessionCount}
                              nested
                              disabled={disabled}
                              onLoadMore={() =>
                                loadMoreWorkspaceGroupSessions(group.id, group.sessions.length)
                              }
                            />
                          </div>
                        </WorkspaceSessionGroupShell>
                      );
                    })}
                  </WorkspaceListNav>
                </SidebarSectionCollapsible>
              ) : null}
              {unboundSessions.length > 0 && workspaceGroups.length > 0 ? (
                <div className="h-2" aria-hidden />
              ) : null}
              <SessionListNav
                ariaLabel={t("threadSidebar.workspaceThreadsAria")}
                canDeleteSession={canDeleteSession}
                contextMenuSession={contextMenuSession}
                contextMenuSessionRef={contextMenuSessionRef}
                deleteSessionBusy={deleteSessionBusy}
                onSessionContextMenuCapture={handleSessionContextMenuCapture}
                onContextMenuOpenChange={handleContextMenuOpenChange}
                onRequestDelete={handleContextMenuDelete}
              >
                {unboundSessions.length > 0 ? (
                  <SidebarSectionCollapsible
                    label={t("threadSidebar.noWorkspaceThreads")}
                    expanded={noWorkspaceSectionExpanded}
                    disabled={disabled}
                    headerClassName="pt-1"
                    onOpenChange={setNoWorkspaceSectionExpandedPersisted}
                  >
                    <div className="flex min-w-0 flex-col">
                      {unboundSessions.slice(0, unboundVisibleCount).map((session) => (
                        <SessionListRow
                          key={session.path}
                          sessionKey={session.path}
                          sessionPath={session.path}
                          displayName={session.displayName}
                          isBusy={session.isBusy}
                          isBlocked={session.isBlocked}
                          showCompletedUnseen={
                            unseenCompletedSessionPaths?.has(session.path) === true
                          }
                          nested={false}
                          selected={isSessionSelected(session.path)}
                          disabled={disabled}
                          translucency={translucency}
                          labels={rowLabels}
                          onSelect={() => onSelectSession(session.path)}
                        />
                      ))}
                      <SessionListLoadMore
                        label={loadMoreLabel}
                        hiddenCount={unboundSessions.length - unboundVisibleCount}
                        disabled={disabled}
                        onLoadMore={loadMoreUnboundSessions}
                      />
                    </div>
                  </SidebarSectionCollapsible>
                ) : null}
              </SessionListNav>
            </div>
          )}
        </ScrollArea>
      </div>

      {!settingsMode ? (
        <div className={cn("shrink-0 p-2", narrow && "mt-auto flex flex-col items-center py-2")}>
          <Button
            type="button"
            variant="ghost"
            size={narrow ? "icon" : "sm"}
            className={cn(
              sidebarItemDefaultTextClass,
              sidebarInteractionMotionClass,
              sidebarItemHoverClass(translucency),
              DESKTOP_INSET_SURFACE_FLUSH,
              narrow ? "size-8" : "h-8 w-full justify-start gap-2",
            )}
            onClick={onOpenSettings}
          >
            <Gear className="size-4" aria-hidden strokeWidth={1.75} />
            <span className={cn(narrow && "sr-only")}>{t("settings.title")}</span>
          </Button>
        </div>
      ) : null}

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>
              {t("threadSidebar.deleteThreadConfirmTitle", {
                name: deleteTarget?.displayName ?? "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("threadSidebar.deleteThreadConfirmDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col-reverse justify-end gap-2 pt-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteSessionBusy}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleteSessionBusy || !deleteTarget || !onDeleteSession}
              onClick={() => {
                const target = deleteTarget;
                if (!target || !onDeleteSession) {
                  return;
                }
                void (async () => {
                  await onDeleteSession(target.path);
                  setDeleteTarget(null);
                })();
              }}
            >
              {deleteSessionBusy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden strokeWidth={1.75} />
              ) : null}
              {t("common.delete")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={removeWorkspaceTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRemoveWorkspaceTarget(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>
              {t("threadSidebar.removeWorkspaceConfirmTitle", {
                name: removeWorkspaceTarget?.label ?? "",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("threadSidebar.removeWorkspaceConfirmDescription", {
                count: removeWorkspaceTarget?.sessions.length ?? 0,
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col-reverse justify-end gap-2 pt-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRemoveWorkspaceTarget(null)}
              disabled={removeWorkspaceBusy}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={removeWorkspaceBusy || !removeWorkspaceTarget || !onRemoveWorkspace}
              onClick={() => {
                const target = removeWorkspaceTarget;
                if (!target || !onRemoveWorkspace) {
                  return;
                }
                void (async () => {
                  await onRemoveWorkspace(target.rootPath ?? target.id);
                  setRemoveWorkspaceTarget(null);
                })();
              }}
            >
              {removeWorkspaceBusy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden strokeWidth={1.75} />
              ) : null}
              {t("common.remove")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const ThreadSidebar = memo(ThreadSidebarInner);
