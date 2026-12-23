import { useGitHubLayoutPreferences } from "../lib/layout-prefs.js";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";
import { GitMerge } from "@spiritagent/icons/git-merge";
import { PullRequest } from "@spiritagent/icons/pull-request";
import { PullRequestClosed } from "@spiritagent/icons/pull-request-closed";
import { PullRequestDraft } from "@spiritagent/icons/pull-request-draft";
import { ArrowRight } from "lucide-react";

import { Badge } from "@spiritagent/ui/badge";
import { DetailPageTabs } from "@spiritagent/ui/rendering/detail-page-tabs";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { WorkspacePrConversationView } from "./workspace-pr-conversation-view.js";
import { WorkspacePrChecksView } from "./workspace-pr-checks-view.js";
import { WorkspacePrChangesView } from "./workspace-pr-changes-view.js";
import { WorkspacePrMarkdown } from "./workspace-pr-markdown.js";
import { WorkspacePrCommitsView } from "./workspace-pr-commits-view.js";
import { resolvePrActionMode, WorkspacePrActions } from "./workspace-pr-actions.js";
import {
  GITHUB_PR_DRAFT_BADGE_CLASS,
  GITHUB_PR_MERGED_BADGE_CLASS,
  GITHUB_PR_OPEN_BADGE_CLASS,
} from "../lib/github-pr-merged-badge-styles.js";
import {
  PR_OVERVIEW_MIN_PX,
  PR_OVERVIEW_SPLITTER_PX,
  PR_TABS_SECTION_MIN_PX,
} from "../lib/layout-prefs.js";
import { PR_OVERVIEW_SHELL_DIVIDER_ATTR } from "@spiritagent/ui/rendering/workspace-tools-panel-edge";
import { useWorkspaceToolsShellHorizontalDivider } from "@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider";
import type { PrDiffAttachment } from "@spiritagent/ui/composer";
import { resolvePullRequestChipStatus } from "@spiritagent/ui/composer";
import { cn } from "@spiritagent/ui/cn";
import type {
  GitHubPullRequestCheck,
  GitHubPullRequestChangedFile,
  GitHubPullRequestCommit,
  GitHubPullRequestConversationItem,
  GitHubPullRequestDetail,
  GitHubPullRequestMergeMethod,
} from "../types.js";

export type WorkspacePrDetailViewProps = {
  detail: GitHubPullRequestDetail;
  conversationItems?: GitHubPullRequestConversationItem[];
  loadingConversation?: boolean;
  loadingMoreConversation?: boolean;
  conversationHasMore?: boolean;
  onLoadMoreConversation?: () => void;
  changedFiles?: GitHubPullRequestChangedFile[];
  loadingChanges?: boolean;
  changesHasMore?: boolean;
  commits?: GitHubPullRequestCommit[];
  loadingCommits?: boolean;
  commitsHasMore?: boolean;
  checks?: GitHubPullRequestCheck[];
  loadingChecks?: boolean;
  loadingMoreChecks?: boolean;
  checksHasMore?: boolean;
  onLoadMoreChecks?: () => void;
  actionBusy?: boolean;
  onOpenExternal: (url: string) => void;
  onMerge?: (method: GitHubPullRequestMergeMethod) => void;
  onMarkReady?: () => void;
  onPrDiffAddToThread?: (attachment: PrDiffAttachment) => void;
  onActiveTabChange?: (tab: WorkspacePrDetailTab) => void;
  className?: string;
};

export type WorkspacePrDetailTab = "conversations" | "commits" | "checks" | "changes";

const PR_DETAIL_TABS: readonly WorkspacePrDetailTab[] = [
  "conversations",
  "commits",
  "checks",
  "changes",
];

const PR_DETAIL_TAB_LABEL_KEYS = {
  conversations: "workspace.prTabConversations",
  commits: "workspace.prTabCommits",
  checks: "workspace.prTabChecks",
  changes: "workspace.prTabChanges",
} as const satisfies Record<WorkspacePrDetailTab, string>;

function PullRequestStatusBadge({ detail }: { detail: GitHubPullRequestDetail }) {
  const { t } = useTranslation();

  if (detail.merged) {
    return null;
  }

  if (detail.draft) {
    return (
      <Badge className={GITHUB_PR_DRAFT_BADGE_CLASS}>
        <PullRequestDraft className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
        {t("workspace.prDraft")}
      </Badge>
    );
  }

  if (detail.state === "open") {
    return (
      <Badge className={GITHUB_PR_OPEN_BADGE_CLASS}>
        <PullRequest className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
        {t("workspace.prOpen")}
      </Badge>
    );
  }

  return (
    <Badge variant="secondary" className="gap-1">
      <PullRequestClosed className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
      {t("workspace.prClosed")}
    </Badge>
  );
}

export function WorkspacePrDetailView({
  detail,
  conversationItems = [],
  loadingConversation = false,
  loadingMoreConversation = false,
  conversationHasMore = false,
  onLoadMoreConversation,
  changedFiles = [],
  loadingChanges = false,
  changesHasMore = false,
  commits = [],
  loadingCommits = false,
  commitsHasMore = false,
  checks = [],
  loadingChecks = false,
  loadingMoreChecks = false,
  checksHasMore = false,
  onLoadMoreChecks,
  actionBusy = false,
  onOpenExternal,
  onMerge,
  onMarkReady,
  onPrDiffAddToThread,
  onActiveTabChange,
  className,
}: WorkspacePrDetailViewProps) {
  const { readPrOverviewPaneRatio, writePrOverviewPaneRatio } = useGitHubLayoutPreferences();
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<WorkspacePrDetailTab>("conversations");
  const handleTabChange = useCallback(
    (nextTab: WorkspacePrDetailTab) => {
      setActiveTab(nextTab);
      onActiveTabChange?.(nextTab);
    },
    [onActiveTabChange],
  );
  const actionMode = resolvePrActionMode(detail);
  const mergeHasConflicts = detail.mergeableState === "dirty";
  const mergeDisabled = mergeHasConflicts;
  const mergeDisabledTitle = mergeHasConflicts ? t("workspace.prMergeConflicts") : undefined;
  const mergePrimaryLabel = mergeHasConflicts ? t("workspace.prMergeConflicts") : undefined;

  const splitContainerRef = useRef<HTMLElement>(null);
  const overviewPaneRef = useRef<HTMLDivElement>(null);
  const overviewTabsSplitterRef = useRef<HTMLDivElement>(null);
  const latestOverviewPaneHeightPxRef = useRef<number | null>(null);
  const [overviewPaneHeightPx, setOverviewPaneHeightPx] = useState<number | null>(null);
  const overviewDragCursor = useDragResizeCursor();
  useLayoutEffect(() => {
    latestOverviewPaneHeightPxRef.current = overviewPaneHeightPx;
  }, [overviewPaneHeightPx]);
  const [splitContainerHeightPx, setSplitContainerHeightPx] = useState(0);
  const [isResizingOverviewSplit, setIsResizingOverviewSplit] = useState(false);
  const overviewSplitDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const hasInitializedOverviewSplitRef = useRef(false);

  const prShellDividerWatchRefs = useMemo(() => [overviewPaneRef, overviewTabsSplitterRef], []);

  const clampOverviewPaneHeight = useCallback((height: number): number => {
    const container = splitContainerRef.current;
    if (!container) {
      return Math.max(PR_OVERVIEW_MIN_PX, height);
    }
    const max = container.clientHeight - PR_TABS_SECTION_MIN_PX - PR_OVERVIEW_SPLITTER_PX;
    return Math.min(max, Math.max(PR_OVERVIEW_MIN_PX, height));
  }, []);

  useLayoutEffect(() => {
    const container = splitContainerRef.current;
    if (!container) {
      return;
    }
    const syncDefaultHeight = (): void => {
      const containerHeight = container.clientHeight;
      const panelHidden = container.closest("[hidden]") !== null;
      if (containerHeight <= 0 || panelHidden) {
        return;
      }
      setSplitContainerHeightPx(containerHeight);
      setOverviewPaneHeightPx((prev) => {
        const storedRatio = readPrOverviewPaneRatio(containerHeight);
        const next = !hasInitializedOverviewSplitRef.current
          ? clampOverviewPaneHeight(containerHeight * storedRatio)
          : prev !== null
            ? clampOverviewPaneHeight(prev)
            : clampOverviewPaneHeight(containerHeight * storedRatio);
        if (!hasInitializedOverviewSplitRef.current) {
          hasInitializedOverviewSplitRef.current = true;
        }
        return next;
      });
    };
    syncDefaultHeight();
    const observer = new ResizeObserver(syncDefaultHeight);
    observer.observe(container);
    return () => observer.disconnect();
  }, [clampOverviewPaneHeight, readPrOverviewPaneRatio]);

  useWorkspaceToolsShellHorizontalDivider(
    overviewTabsSplitterRef,
    {
      enabled: true,
      edge: "top",
      dividerAttr: PR_OVERVIEW_SHELL_DIVIDER_ATTR,
      watchRefs: [overviewPaneRef],
    },
    [overviewPaneHeightPx],
  );

  const onOverviewSplitResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsResizingOverviewSplit(true);
      const containerHeight = splitContainerRef.current?.clientHeight ?? 0;
      const startHeight =
        overviewPaneHeightPx ??
        clampOverviewPaneHeight(
          containerHeight * readPrOverviewPaneRatio(containerHeight || undefined),
        );
      overviewSplitDragRef.current = { startY: event.clientY, startHeight };
      overviewDragCursor.start(
        resizeCursor(
          startHeight,
          PR_OVERVIEW_MIN_PX,
          containerHeight - PR_TABS_SECTION_MIN_PX - PR_OVERVIEW_SPLITTER_PX,
          "down",
        ),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [clampOverviewPaneHeight, overviewDragCursor, overviewPaneHeightPx, readPrOverviewPaneRatio],
  );

  const onOverviewSplitResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = overviewSplitDragRef.current;
      if (!drag) {
        return;
      }
      const delta = event.clientY - drag.startY;
      const next = clampOverviewPaneHeight(drag.startHeight + delta);
      const max =
        (splitContainerRef.current?.clientHeight ?? 0) -
        PR_TABS_SECTION_MIN_PX -
        PR_OVERVIEW_SPLITTER_PX;
      overviewDragCursor.update(resizeCursor(next, PR_OVERVIEW_MIN_PX, max, "down"));
      latestOverviewPaneHeightPxRef.current = next;
      setOverviewPaneHeightPx(next);
    },
    [clampOverviewPaneHeight, overviewDragCursor],
  );

  const endOverviewSplitResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      overviewDragCursor.end();
      setIsResizingOverviewSplit(false);
      if (overviewSplitDragRef.current) {
        const container = splitContainerRef.current;
        const height = latestOverviewPaneHeightPxRef.current;
        if (container && container.clientHeight > 0 && height !== null) {
          writePrOverviewPaneRatio(height / container.clientHeight, container.clientHeight);
        }
      }
      overviewSplitDragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // already released
      }
    },
    [overviewDragCursor, writePrOverviewPaneRatio],
  );

  return (
    <article
      ref={splitContainerRef}
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden",
        isResizingOverviewSplit && "select-none",
        className,
      )}
    >
      <ScrollArea
        ref={overviewPaneRef}
        className="shrink-0 overflow-hidden"
        type="auto"
        style={
          overviewPaneHeightPx !== null ? { height: overviewPaneHeightPx } : { maxHeight: "38%" }
        }
      >
        <header className="space-y-2 px-3 pt-3 pb-3">
          <div className="relative min-w-0">
            <div
              className={cn(
                "min-w-0",
                actionMode && onMerge && onMarkReady
                  ? "pe-[calc(theme(spacing.28)+0.25rem)]"
                  : null,
              )}
            >
              <h2 className="m-0">
                <a
                  href={detail.url}
                  className="min-w-0 text-sm font-normal text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  aria-label={t("workspace.prOpenOnGitHub")}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpenExternal(detail.url);
                  }}
                >
                  <bdi dir="auto">{detail.title}</bdi>{" "}
                  <span
                    dir="ltr"
                    className="inline-block text-[13px] font-normal text-muted-foreground"
                  >
                    #{detail.number}
                  </span>
                </a>
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {detail.merged ? (
                  <Badge className={GITHUB_PR_MERGED_BADGE_CLASS}>
                    <GitMerge className="size-3 shrink-0" aria-hidden strokeWidth={1.75} />
                    {t("workspace.prMerged")}
                  </Badge>
                ) : (
                  <PullRequestStatusBadge detail={detail} />
                )}
                <span className="inline-flex flex-wrap items-center gap-x-1">
                  <span dir="ltr">@{detail.authorLogin}</span>
                  <span dir="ltr">{detail.headRef}</span>
                  <ArrowRight
                    className="size-2.5 shrink-0 text-foreground-subtle rtl:scale-x-[-1]"
                    aria-hidden
                    strokeWidth={1.75}
                  />
                  <span dir="ltr">{detail.baseRef}</span>
                </span>
              </div>
            </div>
            {actionMode && onMerge && onMarkReady ? (
              <div className="absolute end-0 top-1/2 -translate-y-1/2">
                <WorkspacePrActions
                  mode={actionMode}
                  busy={actionBusy}
                  mergeDisabled={actionMode === "merge" ? mergeDisabled : false}
                  mergeDisabledTitle={mergeDisabledTitle}
                  mergePrimaryLabel={mergePrimaryLabel}
                  onMerge={onMerge}
                  onMarkReady={onMarkReady}
                />
              </div>
            ) : null}
          </div>
          {detail.body ? (
            <WorkspacePrMarkdown content={detail.body} className="mt-2" />
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">{t("workspace.prNoDescription")}</p>
          )}
        </header>
      </ScrollArea>

      <div
        ref={overviewTabsSplitterRef}
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("workspace.prResizeOverviewTabs")}
        className={cn(
          "group relative z-10 h-1 shrink-0 touch-none select-none",
          "before:absolute before:inset-x-0 before:-top-1 before:h-3 before:content-['']",
        )}
        style={{
          cursor: resizeCursor(
            overviewPaneHeightPx ?? PR_OVERVIEW_MIN_PX,
            PR_OVERVIEW_MIN_PX,
            splitContainerHeightPx - PR_TABS_SECTION_MIN_PX - PR_OVERVIEW_SPLITTER_PX,
            "down",
          ),
        }}
        onPointerDown={onOverviewSplitResizePointerDown}
        onPointerMove={onOverviewSplitResizePointerMove}
        onPointerUp={endOverviewSplitResize}
        onPointerCancel={endOverviewSplitResize}
      />

      <DetailPageTabs
        size="compact"
        tabs={PR_DETAIL_TABS.map((id) => ({
          id,
          label: t(PR_DETAIL_TAB_LABEL_KEYS[id]),
        }))}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        ariaLabel={t("workspace.prDetailTabsAria")}
        edgeToPanelDivider
        shellDividerWatchRefs={prShellDividerWatchRefs}
        shellDividerLayoutDeps={[overviewPaneHeightPx]}
        className="min-h-0 flex-1"
        contentClassName="min-h-0 flex-1 overflow-hidden"
      >
        {activeTab === "conversations" ? (
          <WorkspacePrConversationView
            items={conversationItems}
            loading={loadingConversation}
            loadingMore={loadingMoreConversation}
            hasMore={conversationHasMore}
            onLoadMore={onLoadMoreConversation}
            className="h-full min-h-0"
          />
        ) : null}
        {activeTab === "commits" ? (
          <WorkspacePrCommitsView
            commits={commits}
            loading={loadingCommits}
            hasMore={commitsHasMore}
            onOpenExternal={onOpenExternal}
            className="h-full min-h-0"
          />
        ) : null}
        {activeTab === "checks" ? (
          <WorkspacePrChecksView
            checks={checks}
            loading={loadingChecks}
            loadingMore={loadingMoreChecks}
            hasMore={checksHasMore}
            onLoadMore={onLoadMoreChecks}
            onOpenExternal={onOpenExternal}
            className="h-full min-h-0"
          />
        ) : null}
        {activeTab === "changes" ? (
          <WorkspacePrChangesView
            files={changedFiles}
            loading={loadingChanges}
            hasMore={changesHasMore}
            prUrl={detail.url}
            prStatus={resolvePullRequestChipStatus(detail)}
            onPrDiffAddToThread={onPrDiffAddToThread}
            onOpenExternal={onOpenExternal}
            className="h-full min-h-0"
          />
        ) : null}
      </DetailPageTabs>
    </article>
  );
}
