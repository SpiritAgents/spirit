import { useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SessionChromeBreadcrumb as SharedSessionChromeBreadcrumb } from "@spiritagent/ui/chrome/session-chrome-breadcrumb";
import { Tooltip, TooltipContent } from "@spiritagent/ui/tooltip";

import {
  SessionListGitTooltipPanel,
  type SessionGitTooltipItem,
} from "@/components/session-list-git-tooltip";

type SessionChromeBreadcrumbProps = {
  sessionTitle: string;
  sessionTitleSuffix?: string | null;
  sessionTooltip?: SessionGitTooltipItem | null;
  subagentPromptText?: string | null;
  onExitSubagentViewer?: () => void;
  renaming?: boolean;
  renameValue?: string;
  onRenameValueChange?: (value: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onRenameStart?: () => void;
};

function SessionChromeTitleTooltip({
  item,
  children,
}: {
  item: SessionGitTooltipItem;
  children: ReactNode;
}) {
  return (
    <Tooltip<SessionGitTooltipItem>
      getItemId={(tooltipItem) => tooltipItem.sessionId}
      delayDuration={300}
      closeDelayMs={120}
      anchorLingerMs={220}
      disableHoverableContent
    >
      <Tooltip.Item item={item}>{children}</Tooltip.Item>
      <TooltipContent
        appearance="detail"
        side="bottom"
        sideOffset={6}
        className="flex w-fit max-w-xs flex-col items-start gap-1 px-3 py-2 text-xs"
      >
        {(activeItem) =>
          activeItem ? (
            <SessionListGitTooltipPanel item={activeItem as SessionGitTooltipItem} />
          ) : null
        }
      </TooltipContent>
    </Tooltip>
  );
}

export function SessionChromeBreadcrumb({
  sessionTitle,
  sessionTitleSuffix,
  sessionTooltip,
  subagentPromptText,
  onExitSubagentViewer,
  renaming = false,
  renameValue = "",
  onRenameValueChange,
  onRenameCommit,
  onRenameCancel,
  onRenameStart,
}: SessionChromeBreadcrumbProps) {
  const { t } = useTranslation();
  const wrapSessionTitle = useCallback(
    (node: ReactNode) =>
      sessionTooltip ? (
        <SessionChromeTitleTooltip item={sessionTooltip}>{node}</SessionChromeTitleTooltip>
      ) : (
        node
      ),
    [sessionTooltip],
  );

  return (
    <SharedSessionChromeBreadcrumb
      sessionTitle={sessionTitle}
      sessionTitleSuffix={sessionTitleSuffix}
      subagentPromptText={subagentPromptText}
      onExitSubagentViewer={onExitSubagentViewer}
      renaming={renaming}
      renameValue={renameValue}
      renameAriaLabel={t("threadSidebar.renameThread")}
      onRenameValueChange={onRenameValueChange}
      onRenameCommit={onRenameCommit}
      onRenameCancel={onRenameCancel}
      onRenameStart={onRenameStart}
      wrapSessionTitle={sessionTooltip ? wrapSessionTitle : undefined}
    />
  );
}
