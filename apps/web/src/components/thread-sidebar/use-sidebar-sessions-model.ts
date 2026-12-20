import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";

import { useWorkspaceGroupReorder } from "@/hooks/use-workspace-group-reorder";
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
import {
  registerThreadSidebarDigitShortcut,
  unregisterThreadSidebarDigitShortcut,
} from "@/lib/thread-sidebar-digit-shortcut-bridge";
import { listVisibleSidebarSessions } from "@/lib/thread-sidebar-visible-order";
import { applyWorkspaceGroupOrder, workspaceGroupIdsInOrder } from "@/lib/workspace-sidebar-order";
import type { SessionListItem } from "@spiritagent/api/types";

import {
  SIDEBAR_SESSION_PAGE_SIZE,
  buildWorkspaceGroups,
  partitionPinnedSessions,
  partitionSessionsForSidebar,
  sortSessionsByModified,
  visibleCountForSessionIndex,
} from "./session-grouping";
import type { SessionWorkspaceGroup } from "./types";

type UseSidebarSessionsModelOptions = {
  sessions: SessionListItem[];
  userHomeDirectory?: string | null;
  activeSessionId: string | null;
  disabled?: boolean;
  settingsMode: boolean;
};

export function useSidebarSessionsModel({
  sessions,
  userHomeDirectory,
  activeSessionId,
  disabled,
  settingsMode,
}: UseSidebarSessionsModelOptions) {
  const { pinnedSessions, unpinnedSessions } = useMemo(
    () => partitionPinnedSessions(sessions),
    [sessions],
  );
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

  const sessionById = useMemo(() => {
    const map = new Map<string, SessionListItem>();
    for (const session of sessions) {
      map.set(session.sessionId, session);
    }
    return map;
  }, [sessions]);

  const workspaceGroupById = useMemo(() => {
    const map = new Map<string, SessionWorkspaceGroup>();
    for (const group of workspaceGroups) {
      map.set(group.rootPath ?? group.id, group);
      map.set(group.id, group);
    }
    return map;
  }, [workspaceGroups]);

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

  const activeSessionVisibilityTarget = useMemo(() => {
    if (!activeSessionId) {
      return null;
    }
    const pinnedIndex = pinnedSessions.findIndex(
      (session) => session.sessionId === activeSessionId,
    );
    if (pinnedIndex >= 0) {
      return { kind: "pinned" as const, needed: visibleCountForSessionIndex(pinnedIndex) };
    }
    const unboundIndex = unboundSessions.findIndex(
      (session) => session.sessionId === activeSessionId,
    );
    if (unboundIndex >= 0) {
      return { kind: "unbound" as const, needed: visibleCountForSessionIndex(unboundIndex) };
    }
    for (const group of workspaceGroups) {
      const index = group.sessions.findIndex((session) => session.sessionId === activeSessionId);
      if (index >= 0) {
        return {
          kind: "workspace" as const,
          groupId: group.id,
          needed: visibleCountForSessionIndex(index),
        };
      }
    }
    return null;
  }, [activeSessionId, pinnedSessions, unboundSessions, workspaceGroups]);

  if (activeSessionVisibilityTarget) {
    if (
      activeSessionVisibilityTarget.kind === "pinned" &&
      pinnedVisibleCount < activeSessionVisibilityTarget.needed
    ) {
      setPinnedVisibleCount(activeSessionVisibilityTarget.needed);
    } else if (
      activeSessionVisibilityTarget.kind === "unbound" &&
      unboundVisibleCount < activeSessionVisibilityTarget.needed
    ) {
      setUnboundVisibleCount(activeSessionVisibilityTarget.needed);
    } else if (activeSessionVisibilityTarget.kind === "workspace") {
      const previous =
        visibleCountByWorkspaceGroupId[activeSessionVisibilityTarget.groupId] ??
        SIDEBAR_SESSION_PAGE_SIZE;
      if (previous < activeSessionVisibilityTarget.needed) {
        setVisibleCountByWorkspaceGroupId({
          ...visibleCountByWorkspaceGroupId,
          [activeSessionVisibilityTarget.groupId]: activeSessionVisibilityTarget.needed,
        });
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

  const setPinnedSectionExpandedPersisted = useCallback((open: boolean) => {
    setPinnedSectionExpanded(open);
    writeSidebarPinnedSectionExpanded(open);
  }, []);

  const resolveVisibleSessions = useEffectEvent(() =>
    listVisibleSidebarSessions({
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
    }),
  );

  useEffect(() => {
    registerThreadSidebarDigitShortcut({
      resolveVisibleSessions: () => resolveVisibleSessions(),
    });
    return () => {
      unregisterThreadSidebarDigitShortcut();
    };
  }, []);

  return {
    pinnedSessions,
    workspaceGroups,
    unboundSessions,
    sessionById,
    workspaceGroupById,
    workspaceGroupReorder,
    collapsedWorkspaceIds,
    workspaceSectionExpanded,
    noWorkspaceSectionExpanded,
    pinnedSectionExpanded,
    visibleCountByWorkspaceGroupId,
    unboundVisibleCount,
    pinnedVisibleCount,
    workspaceSectionSessionCount,
    workspaceSectionHasBusySession,
    noWorkspaceSectionHasBusySession,
    loadMoreWorkspaceGroupSessions,
    loadMoreUnboundSessions,
    loadMorePinnedSessions,
    setWorkspaceGroupExpanded,
    setWorkspaceSectionExpandedPersisted,
    setNoWorkspaceSectionExpandedPersisted,
    setPinnedSectionExpandedPersisted,
  };
}

export type SidebarSessionsModel = ReturnType<typeof useSidebarSessionsModel>;
