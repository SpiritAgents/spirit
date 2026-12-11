import { useCallback, useRef, useState, type MouseEvent } from "react";

import { runAfterRadixOverlayClose } from "@spiritagent/ui/overlay-motion";
import type { SessionListItem } from "@spiritagent/api/types";

import type { SessionWorkspaceGroup, SidebarSectionBulkTarget } from "./types";

type UseSidebarActionsAndDialogsOptions = {
  sessionById: ReadonlyMap<string, SessionListItem>;
  workspaceGroupById: ReadonlyMap<string, SessionWorkspaceGroup>;
  canDeleteSession: boolean;
  canRenameSession: boolean;
  canTogglePinSession: boolean;
  canRemoveWorkspace: boolean;
  onStartRename: (session: SessionListItem) => void;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
};

export function useSidebarActionsAndDialogs({
  sessionById,
  workspaceGroupById,
  canDeleteSession,
  canRenameSession,
  canTogglePinSession,
  canRemoveWorkspace,
  onStartRename,
  onTogglePinSession,
}: UseSidebarActionsAndDialogsOptions) {
  const [deleteTarget, setDeleteTarget] = useState<SessionListItem | null>(null);
  const [deleteSessionDialogOpen, setDeleteSessionDialogOpen] = useState(false);
  const [removeWorkspaceTarget, setRemoveWorkspaceTarget] = useState<SessionWorkspaceGroup | null>(
    null,
  );
  const [removeWorkspaceDialogOpen, setRemoveWorkspaceDialogOpen] = useState(false);
  const [sectionBulkTarget, setSectionBulkTarget] = useState<SidebarSectionBulkTarget | null>(null);
  const [sectionBulkDialogOpen, setSectionBulkDialogOpen] = useState(false);
  const [contextMenuSession, setContextMenuSession] = useState<SessionListItem | null>(null);
  const contextMenuSessionRef = useRef<SessionListItem | null>(null);
  const [contextMenuWorkspaceGroup, setContextMenuWorkspaceGroup] =
    useState<SessionWorkspaceGroup | null>(null);
  const contextMenuWorkspaceGroupRef = useRef<SessionWorkspaceGroup | null>(null);
  const pendingRenameFocusPathRef = useRef<string | null>(null);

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

  const openSectionBulkDialog = useCallback((target: SidebarSectionBulkTarget) => {
    setSectionBulkTarget(target);
    setSectionBulkDialogOpen(true);
  }, []);

  const handleWorkspaceContextMenuCapture = useCallback(
    (event: MouseEvent<HTMLElement>, canRevealInExplorer: boolean) => {
      const workspaceBtn = (event.target as HTMLElement).closest("[data-workspace-path]");
      if (workspaceBtn) {
        const workspacePath = workspaceBtn.getAttribute("data-workspace-path");
        const group = workspacePath ? workspaceGroupById.get(workspacePath) : undefined;
        if (group && (canRemoveWorkspace || (canRevealInExplorer && Boolean(group.rootPath)))) {
          contextMenuWorkspaceGroupRef.current = group;
          setContextMenuWorkspaceGroup(group);
          contextMenuSessionRef.current = null;
          setContextMenuSession(null);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      const sessionRow = (event.target as HTMLElement).closest("[data-session-id]");
      if (sessionRow) {
        const sessionId = sessionRow.getAttribute("data-session-id");
        const session = sessionId ? sessionById.get(sessionId) : undefined;
        if (session && (canTogglePinSession || canRenameSession || canDeleteSession)) {
          contextMenuSessionRef.current = session;
          setContextMenuSession(session);
          contextMenuWorkspaceGroupRef.current = null;
          setContextMenuWorkspaceGroup(null);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
    },
    [
      canDeleteSession,
      canRemoveWorkspace,
      canRenameSession,
      canTogglePinSession,
      sessionById,
      workspaceGroupById,
    ],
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

  const handleRenameStartFromMenu = useCallback(
    (session: SessionListItem) => {
      pendingRenameFocusPathRef.current = session.sessionId;
      onStartRename(session);
      contextMenuSessionRef.current = null;
      setContextMenuSession(null);
    },
    [onStartRename],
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
    [deleteSessionDialogOpen, removeWorkspaceDialogOpen, sectionBulkDialogOpen],
  );

  return {
    deleteTarget,
    deleteSessionDialogOpen,
    setDeleteSessionDialogOpen,
    dismissDeleteSessionDialog,
    removeWorkspaceTarget,
    removeWorkspaceDialogOpen,
    setRemoveWorkspaceDialogOpen,
    dismissRemoveWorkspaceDialog,
    sectionBulkTarget,
    sectionBulkDialogOpen,
    setSectionBulkDialogOpen,
    dismissSectionBulkDialog,
    openSectionBulkDialog,
    contextMenuSession,
    contextMenuSessionRef,
    contextMenuWorkspaceGroup,
    contextMenuWorkspaceGroupRef,
    handleWorkspaceContextMenuCapture,
    handleWorkspaceContextMenuRemove,
    handleSessionContextMenuCapture,
    handleContextMenuOpenChange,
    handleContextMenuDelete,
    handleRenameStartFromMenu,
    handleTogglePin,
    handleContextMenuCloseAutoFocus,
  };
}

export type SidebarActionsAndDialogsState = ReturnType<typeof useSidebarActionsAndDialogs>;
