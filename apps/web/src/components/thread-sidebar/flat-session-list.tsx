import { memo, useMemo } from "react";

import { SessionListGitTooltip } from "@/components/session-list-git-tooltip";
import type { SessionListItem } from "@spiritagent/api/types";

import { SessionListLoadMore, SessionListRow } from "./session-list-row";

type FlatSessionListProps = {
  sessions: SessionListItem[];
  visibleCount: number;
  loadMoreTabStopId: string;
  disabled?: boolean;
  translucency?: boolean;
  unseenCompletedSessionIds?: ReadonlySet<string>;
  canRenameSession: boolean;
  renamingSessionId?: string | null;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: (sessionId: string) => void;
  isSessionSelected: (sessionId: string) => boolean;
  onSelectSession: (sessionId: string) => void;
  onLoadMore: () => void;
};

export const FlatSessionList = memo(function FlatSessionList({
  sessions,
  visibleCount,
  loadMoreTabStopId,
  disabled,
  translucency,
  unseenCompletedSessionIds,
  canRenameSession,
  renamingSessionId = null,
  renameValue = "",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
  isSessionSelected,
  onSelectSession,
  onLoadMore,
}: FlatSessionListProps) {
  const visibleSessions = useMemo(() => sessions.slice(0, visibleCount), [sessions, visibleCount]);

  return (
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
                showCompletedUnseen={unseenCompletedSessionIds?.has(session.sessionId) === true}
                nested={false}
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
          tabStopId={loadMoreTabStopId}
          hiddenCount={sessions.length - visibleSessions.length}
          disabled={disabled}
          onLoadMore={onLoadMore}
        />
      </SessionListGitTooltip.Zone>
    </SessionListGitTooltip>
  );
});
