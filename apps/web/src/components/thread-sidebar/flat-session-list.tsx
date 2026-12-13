import { SessionListGitTooltip } from "@/components/session-list-git-tooltip";
import type { SessionListItem } from "@spiritagent/api/types";

import type { SessionRowActionsConfig } from "./row-action-menus";
import { SessionListLoadMore, SessionListRow } from "./session-list-row";
import type { SidebarSessionRenameState } from "./use-sidebar-session-rename";

type FlatSessionListProps = {
  sessions: SessionListItem[];
  visibleCount: number;
  loadMoreTabStopId: string;
  disabled?: boolean;
  translucency?: boolean;
  unseenCompletedSessionIds?: ReadonlySet<string>;
  canRenameSession: boolean;
  rename: SidebarSessionRenameState;
  sessionActions?: SessionRowActionsConfig;
  isSessionSelected: (sessionId: string) => boolean;
  onSelectSession: (sessionId: string) => void;
  onLoadMore: () => void;
};

export function FlatSessionList({
  sessions,
  visibleCount,
  loadMoreTabStopId,
  disabled,
  translucency,
  unseenCompletedSessionIds,
  canRenameSession,
  rename,
  sessionActions,
  isSessionSelected,
  onSelectSession,
  onLoadMore,
}: FlatSessionListProps) {
  return (
    <SessionListGitTooltip>
      <SessionListGitTooltip.Zone className="flex min-w-0 flex-col gap-0.5">
        {sessions.slice(0, visibleCount).map((session) => (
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
              renaming={rename.renamingSessionId === session.sessionId}
              renameValue={
                rename.renamingSessionId === session.sessionId ? rename.renameValue : undefined
              }
              onRenameValueChange={rename.setRenameValue}
              onRenameCommit={rename.commitRename}
              onRenameCancel={rename.handleRenameCancel}
              onRenameStart={
                canRenameSession && !session.isBusy
                  ? () => rename.handleRenameStart(session)
                  : undefined
              }
              session={session}
              sessionActions={sessionActions}
            />
          </SessionListGitTooltip.Row>
        ))}
        <SessionListLoadMore
          tabStopId={loadMoreTabStopId}
          hiddenCount={sessions.length - visibleCount}
          disabled={disabled}
          onLoadMore={onLoadMore}
        />
      </SessionListGitTooltip.Zone>
    </SessionListGitTooltip>
  );
}
