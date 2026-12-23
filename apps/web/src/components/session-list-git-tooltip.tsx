import { useMemo, type ReactNode } from "react";
import { GitBranch } from "@spiritagent/icons/git-branch";
import { useTranslation } from "react-i18next";

import { Tooltip, TooltipContent, useHasTooltipRegistration } from "@spiritagent/ui/tooltip";
import { resolveSessionWorkLocation } from "@spiritagent/ui/workspace-grouping";
import { WORK_LOCATION_ICONS } from "@/components/work-location-menu";
import { useIsRtl } from "@/lib/direction";
import type { SessionListItem } from "@spiritagent/api/types";

export type SessionGitTooltipItem = {
  sessionId: string;
  gitBranch: string;
  workspaceRoot: string;
};

export function sessionGitTooltipItemFromSession(
  session: Pick<SessionListItem, "sessionId" | "gitBranch" | "workspaceRoot">,
): SessionGitTooltipItem | null {
  const gitBranch = session.gitBranch?.trim();
  if (!gitBranch) {
    return null;
  }
  return {
    sessionId: session.sessionId,
    gitBranch,
    workspaceRoot: session.workspaceRoot,
  };
}

export function sessionGitTooltipItemFromChromeSession(input: {
  sessionId: string;
  gitBranch?: string;
  workspaceRoot: string;
}): SessionGitTooltipItem | null {
  const gitBranch = input.gitBranch?.trim();
  if (!gitBranch) {
    return null;
  }
  return {
    sessionId: input.sessionId,
    gitBranch,
    workspaceRoot: input.workspaceRoot,
  };
}

type SessionListGitTooltipProps = {
  children: ReactNode;
  delayDuration?: number;
  closeDelayMs?: number;
  anchorLingerMs?: number;
};

const getSessionGitTooltipItemId = (item: SessionGitTooltipItem) => item.sessionId;

function SessionListGitTooltipRoot({
  children,
  delayDuration = 300,
  closeDelayMs = 120,
  anchorLingerMs = 220,
}: SessionListGitTooltipProps) {
  const isRtl = useIsRtl();
  return (
    <Tooltip<SessionGitTooltipItem>
      getItemId={getSessionGitTooltipItemId}
      delayDuration={delayDuration}
      closeDelayMs={closeDelayMs}
      anchorLingerMs={anchorLingerMs}
      disableHoverableContent
    >
      {children}
      <TooltipContent
        appearance="detail"
        side={isRtl ? "left" : "right"}
        sideOffset={8}
        className="flex w-fit max-w-xs flex-col items-start gap-1 px-3 py-2 text-xs"
      >
        {(item) =>
          item ? <SessionListGitTooltipPanel item={item as SessionGitTooltipItem} /> : null
        }
      </TooltipContent>
    </Tooltip>
  );
}

type SessionListGitTooltipRowProps = {
  session: Pick<SessionListItem, "sessionId" | "gitBranch" | "workspaceRoot">;
  children: ReactNode;
};

function SessionListGitTooltipRow({ session, children }: SessionListGitTooltipRowProps) {
  const item = useMemo(
    () =>
      sessionGitTooltipItemFromSession({
        sessionId: session.sessionId,
        gitBranch: session.gitBranch,
        workspaceRoot: session.workspaceRoot,
      }),
    [session.gitBranch, session.sessionId, session.workspaceRoot],
  );
  return <Tooltip.Item item={item}>{children}</Tooltip.Item>;
}

function SessionListGitTooltipPanel({ item }: { item: SessionGitTooltipItem }) {
  const { t } = useTranslation();
  const workLocation = resolveSessionWorkLocation(item.workspaceRoot);
  const LocationIcon = WORK_LOCATION_ICONS[workLocation];
  const locationLabel =
    workLocation === "worktree"
      ? t("composer.workLocationWorktree")
      : t("composer.workLocationLocal");

  return (
    <>
      <div className="flex min-w-0 max-w-full items-center gap-1.5">
        <GitBranch className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
        <span className="min-w-0 truncate">{item.gitBranch}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <LocationIcon className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
        <span>{locationLabel}</span>
      </div>
    </>
  );
}

export { SessionListGitTooltipPanel };

export const SessionListGitTooltip = Object.assign(SessionListGitTooltipRoot, {
  Zone: Tooltip.Zone,
  Row: SessionListGitTooltipRow,
});

export { useHasTooltipRegistration as useHasSessionListGitTooltip };
