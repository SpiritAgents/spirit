import { useCallback, useRef, useState } from "react";

import type { SessionListItem } from "@spiritagent/api/types";

import { describeRenameError } from "./session-grouping";

type UseSidebarSessionRenameOptions = {
  sessionById: ReadonlyMap<string, SessionListItem>;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
};

export function useSidebarSessionRename({
  sessionById,
  onRenameSession,
}: UseSidebarSessionRenameOptions) {
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const renameCommitInFlightRef = useRef(false);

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

  const commitRename = useCallback(() => {
    void handleRenameCommit();
  }, [handleRenameCommit]);

  return {
    renamingSessionId,
    renameValue,
    renameError,
    setRenameValue,
    handleRenameStart,
    handleRenameCancel,
    commitRename,
  };
}

export type SidebarSessionRenameState = ReturnType<typeof useSidebarSessionRename>;
