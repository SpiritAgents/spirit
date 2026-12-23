import { memo } from "react";
import { useTranslation } from "react-i18next";
import { GitMerge } from "@spiritagent/icons/git-merge";
import { PullRequest } from "@spiritagent/icons/pull-request";
import { PullRequestClosed } from "@spiritagent/icons/pull-request-closed";
import { PullRequestDraft } from "@spiritagent/icons/pull-request-draft";

import { PrTestPlanProgress } from "./pr-test-plan-progress.js";
import { formatRelativeTime } from "@spiritagent/ui/rendering/format-relative-time";
import { resolvePullRequestListIconTone } from "../lib/github-pr-list-ui.js";
import { GITHUB_PR_MERGED_ICON_CLASS } from "../lib/github-pr-merged-badge-styles.js";
import { resolveGitHubAvatarUrl } from "../lib/github-avatar-url.js";
import { cn } from "@spiritagent/ui/cn";
import type { GitHubPullRequestListItem } from "../types.js";

export type WorkspacePrListRowProps = {
  item: GitHubPullRequestListItem;
  onSelect?: (item: GitHubPullRequestListItem) => void;
};

function resolvePullRequestIconClass(item: GitHubPullRequestListItem): string {
  const tone = resolvePullRequestListIconTone(item);
  if (tone === "merged") {
    return GITHUB_PR_MERGED_ICON_CLASS;
  }
  if (tone === "draft") {
    return "text-foreground/75 dark:text-foreground/70";
  }
  if (tone === "open") {
    return "text-[#296837] dark:text-[#57a773]";
  }
  return "text-muted-foreground";
}

function PullRequestListIcon({ item }: { item: GitHubPullRequestListItem }) {
  const iconClass = cn("size-4 shrink-0", resolvePullRequestIconClass(item));

  if (item.merged) {
    return <GitMerge className={iconClass} aria-hidden strokeWidth={1.75} />;
  }
  if (item.draft) {
    return <PullRequestDraft className={iconClass} aria-hidden strokeWidth={1.75} />;
  }
  if (item.state === "open") {
    return <PullRequest className={iconClass} aria-hidden strokeWidth={1.75} />;
  }
  return <PullRequestClosed className={iconClass} aria-hidden strokeWidth={1.75} />;
}

export const WorkspacePrListRow = memo(function WorkspacePrListRow({
  item,
  onSelect,
}: WorkspacePrListRowProps) {
  const { t, i18n } = useTranslation();
  const avatarUrl = resolveGitHubAvatarUrl(item.authorLogin, item.authorAvatarUrl);
  const updatedAt = item.updatedAt || item.createdAt;

  const row = (
    <div className="flex min-w-0 items-center gap-2 px-3 py-3">
      <PullRequestListIcon item={item} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="truncate text-xs text-foreground">
          <bdi dir="auto">{item.title}</bdi>
        </p>
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex min-w-0 max-w-[45%] items-center gap-1">
            <img
              src={avatarUrl}
              alt=""
              className="size-3 shrink-0 rounded-full bg-muted object-cover"
            />
            <span className="truncate text-xs font-normal text-foreground/80">
              <bdi dir="ltr">{item.authorLogin}</bdi>
            </span>
          </span>
          <span
            dir="ltr"
            className="shrink-0 text-[11px] text-muted-foreground/75 dark:text-muted-foreground/65"
          >
            #{item.number}
          </span>
          <time
            className="shrink-0 text-[11px] text-muted-foreground/75 dark:text-muted-foreground/65"
            dateTime={updatedAt}
          >
            {formatRelativeTime(updatedAt, i18n.language)}
          </time>
          {item.taskListProgress ? <PrTestPlanProgress progress={item.taskListProgress} /> : null}
        </div>
      </div>
    </div>
  );

  if (!onSelect) {
    return row;
  }

  return (
    <button
      type="button"
      className="block w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={() => onSelect(item)}
      aria-label={t("workspace.prListOpenDetailAria", {
        number: item.number,
        title: item.title,
      })}
    >
      {row}
    </button>
  );
});
