import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useRef, type ComponentRef } from "react";
import { useTranslation } from "react-i18next";

import { PrConversationTimeline } from "./workspace-pr-conversation-timeline.js";
import { Button } from "@spiritagent/ui/button";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { cn } from "@spiritagent/ui/cn";
import { useInfiniteScrollSentinel } from "../hooks/use-infinite-scroll.js";
import type { GitHubPullRequestConversationItem } from "../types.js";

export type WorkspacePrConversationViewProps = {
  items: GitHubPullRequestConversationItem[];
  loading?: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  className?: string;
};

export function WorkspacePrConversationView({
  items,
  loading = false,
  loadingMore = false,
  hasMore = false,
  onLoadMore,
  className,
}: WorkspacePrConversationViewProps) {
  const { t } = useTranslation();
  const scrollAreaRef = useRef<ComponentRef<typeof ScrollArea>>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  useInfiniteScrollSentinel({
    enabled: Boolean(hasMore && onLoadMore && !loadingMore),
    itemCount: items.length,
    scrollAreaRef,
    sentinelRef: loadMoreSentinelRef,
    onLoadMore,
  });

  const showLoadMoreFooter = hasMore || loadingMore;

  return (
    <ScrollArea ref={scrollAreaRef} className={cn("h-full min-h-0", className)} type="auto">
      <div className="space-y-2 px-3 py-3">
        <PrConversationTimeline items={items} loading={loading} />
        {showLoadMoreFooter ? (
          <div
            ref={loadMoreSentinelRef}
            className="flex min-h-10 items-center justify-center gap-2 text-xs text-muted-foreground"
          >
            {loadingMore ? (
              <>
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden strokeWidth={1.75} />
                {t("workspace.prConversationLoadingMore")}
              </>
            ) : hasMore && onLoadMore ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={onLoadMore}
              >
                {t("workspace.prConversationLoadMore")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ScrollArea>
  );
}
