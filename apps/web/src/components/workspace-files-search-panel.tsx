import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  memo,
  type ComponentRef,
} from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CaseSensitive, Regex, WholeWord } from "lucide-react";

import { Button } from "@spiritagent/ui/button";
import { Input } from "@spiritagent/ui/input";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import {
  DESKTOP_FORM_INPUT_INNER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL,
  instantHoverMotionClass,
} from "@/lib/desktop-chrome";
import { scrollAreaViewport } from "@/lib/scroll-area-viewport";
import { WorkspaceFileIcon } from "@spiritagent/ui/rendering/workspace-file-icon";
import { resolveWorkspaceFilesTabIcon } from "@spiritagent/ui/rendering/workspace-explorer-icon";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";
import {
  groupWorkspaceSearchMatches,
  ripgrepUtf8ByteOffsetToCodeUnitIndex,
  truncateSearchLinePreview,
} from "@/lib/workspace-files-search";
import type { EditorFileRevealLocation } from "@/lib/workspace-editor-navigation";
import { cn } from "@spiritagent/ui/cn";
import {
  RovingFocusGroup,
  RovingFocusItem,
  useVirtualRovingFocus,
} from "@spiritagent/ui/roving-focus-group";
import type {
  WorkspaceContentSearchMatch,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
} from "@spiritagent/api/types";

function pathBasename(rel: string): string {
  const n = rel.replace(/\\/g, "/");
  const i = n.lastIndexOf("/");
  return i >= 0 ? n.slice(i + 1) || rel : rel;
}

const SEARCH_OPTION_TOGGLE_BTN = cn(
  "electron-no-drag size-7 shrink-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-canvas-hover hover:text-chrome-emphasis",
  "aria-pressed:bg-canvas-hover aria-pressed:text-foreground aria-pressed:hover:bg-canvas-hover",
  "[&_svg]:size-3.5",
  instantHoverMotionClass,
);

export type WorkspaceFilesSearchPanelProps = {
  searchWorkspaceContent: (
    request: WorkspaceContentSearchRequest,
  ) => Promise<WorkspaceContentSearchResult>;
  onOpenSearchMatch: (relativePath: string, reveal: EditorFileRevealLocation) => void;
  onSearchSessionChange?: (
    session: {
      query: string;
      matchesByPath: Map<string, WorkspaceContentSearchMatch[]>;
    } | null,
  ) => void;
};

const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_VIRTUAL_ROW_ESTIMATE_PX = 26;

type WorkspaceSearchVirtualRow =
  | {
      kind: "header";
      normalizedPath: string;
      relativePath: string;
      matchCount: number;
    }
  | {
      kind: "match";
      normalizedPath: string;
      match: WorkspaceContentSearchMatch;
      matchKey: string;
    };

function buildWorkspaceSearchVirtualRows(
  groups: ReturnType<typeof groupWorkspaceSearchMatches>,
  expandedPaths: ReadonlySet<string>,
): WorkspaceSearchVirtualRow[] {
  const rows: WorkspaceSearchVirtualRow[] = [];
  for (const group of groups) {
    const normalizedPath = normalizeWorkspaceEntryRel(group.relativePath);
    rows.push({
      kind: "header",
      normalizedPath,
      relativePath: group.relativePath,
      matchCount: group.matches.length,
    });
    if (!expandedPaths.has(normalizedPath)) {
      continue;
    }
    for (const match of group.matches) {
      rows.push({
        kind: "match",
        normalizedPath,
        match,
        matchKey: `${normalizedPath}:${match.lineNumber}:${match.submatches[0]?.start ?? 0}`,
      });
    }
  }
  return rows;
}

export function WorkspaceFilesSearchPanel({
  searchWorkspaceContent,
  onOpenSearchMatch,
  onSearchSessionChange,
}: WorkspaceFilesSearchPanelProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [completedQuery, setCompletedQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [isRegexp, setIsRegexp] = useState(false);
  const [matches, setMatches] = useState<WorkspaceContentSearchMatch[]>([]);
  const [resultsTruncated, setResultsTruncated] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const scrollAreaRef = useRef<ComponentRef<typeof ScrollArea>>(null);

  const trimmedQuery = query.trim();

  const notifySearchSessionChange = useEffectEvent(
    (
      session: {
        query: string;
        matchesByPath: Map<string, WorkspaceContentSearchMatch[]>;
      } | null,
    ) => {
      onSearchSessionChange?.(session);
    },
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      setQuery(nextQuery);
      if (!nextQuery.trim()) {
        setMatches([]);
        setResultsTruncated(false);
        setSearchError("");
        setSearching(false);
        setCompletedQuery("");
        setExpandedPaths(new Set());
        onSearchSessionChange?.(null);
      }
    },
    [onSearchSessionChange],
  );

  useEffect(() => {
    if (!trimmedQuery) {
      return;
    }

    let cancelled = false;
    const handle = window.setTimeout(() => {
      setSearching(true);
      setSearchError("");

      void searchWorkspaceContent({
        query: trimmedQuery,
        caseSensitive,
        wholeWord,
        isRegexp,
      })
        .then((result) => {
          if (cancelled) {
            return;
          }
          setMatches(result.matches);
          setResultsTruncated(result.truncated === true);
          setCompletedQuery(trimmedQuery);
          const matchesByPath = new Map<string, WorkspaceContentSearchMatch[]>();
          const nextExpanded = new Set<string>();
          for (const group of groupWorkspaceSearchMatches(result.matches)) {
            const normalizedPath = normalizeWorkspaceEntryRel(group.relativePath);
            matchesByPath.set(normalizedPath, group.matches);
            nextExpanded.add(normalizedPath);
          }
          notifySearchSessionChange({ query: trimmedQuery, matchesByPath });
          setExpandedPaths(nextExpanded);
        })
        .catch((error: unknown) => {
          if (cancelled) {
            return;
          }
          setMatches([]);
          setResultsTruncated(false);
          setCompletedQuery("");
          notifySearchSessionChange(null);
          setSearchError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          if (!cancelled) {
            setSearching(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [caseSensitive, isRegexp, searchWorkspaceContent, trimmedQuery, wholeWord]);

  const groups = useMemo(() => groupWorkspaceSearchMatches(matches), [matches]);

  const virtualRows = useMemo(
    () => buildWorkspaceSearchVirtualRows(groups, expandedPaths),
    [groups, expandedPaths],
  );

  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns functions that React Compiler cannot safely memoize.
  const virtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollAreaViewport(scrollAreaRef.current),
    estimateSize: () => SEARCH_VIRTUAL_ROW_ESTIMATE_PX,
    overscan: 12,
  });
  const rovingContainerRef = useRef<HTMLDivElement | null>(null);
  const rovingItemIds = useMemo(
    () =>
      virtualRows.map((row) =>
        row.kind === "header" ? `header:${row.normalizedPath}` : `match:${row.matchKey}`,
      ),
    [virtualRows],
  );
  const scrollToRovingIndex = useCallback(
    (index: number) => virtualizer.scrollToIndex(index, { align: "center" }),
    [virtualizer],
  );
  const {
    onKeyDownCapture: onVirtualRovingKeyDown,
    onFocusCapture: onVirtualRovingFocus,
    onBlurCapture: onVirtualRovingBlur,
  } = useVirtualRovingFocus({
    containerRef: rovingContainerRef,
    itemIds: rovingItemIds,
    scrollToIndex: scrollToRovingIndex,
  });

  const toggleExpanded = useCallback((relativePath: string) => {
    const normalizedPath = normalizeWorkspaceEntryRel(relativePath);
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(normalizedPath)) {
        next.delete(normalizedPath);
      } else {
        next.add(normalizedPath);
      }
      return next;
    });
  }, []);

  const openMatch = useCallback(
    (match: WorkspaceContentSearchMatch) => {
      const submatch = match.submatches[0];
      const column = submatch
        ? ripgrepUtf8ByteOffsetToCodeUnitIndex(match.lineText, submatch.start) + 1
        : 1;
      onOpenSearchMatch(match.relativePath, {
        line: match.lineNumber,
        column,
      });
    },
    [onOpenSearchMatch],
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="shrink-0 px-2 pb-2 pt-1">
        <div className={cn("relative", DESKTOP_OVERLAY_LIST_FILTER_INPUT_SHELL)}>
          <Input
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            placeholder={t("workspace.fileSearchPlaceholder")}
            className={cn(DESKTOP_FORM_INPUT_INNER, "ps-2 pe-[5.5rem]")}
            aria-label={t("workspace.fileSearch")}
          />
          <div className="absolute inset-y-0 end-1 flex items-center gap-0.5">
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={SEARCH_OPTION_TOGGLE_BTN}
                  aria-pressed={caseSensitive}
                  aria-label={t("workspace.matchCase")}
                  onClick={() => setCaseSensitive((value) => !value)}
                >
                  <CaseSensitive className="size-3.5" aria-hidden strokeWidth={1.75} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {t("workspace.matchCase")}
              </TooltipContent>
            </Tooltip>
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={SEARCH_OPTION_TOGGLE_BTN}
                  aria-pressed={wholeWord}
                  aria-label={t("workspace.matchWholeWord")}
                  onClick={() => setWholeWord((value) => !value)}
                >
                  <WholeWord className="size-3.5" aria-hidden strokeWidth={1.75} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {t("workspace.matchWholeWord")}
              </TooltipContent>
            </Tooltip>
            <Tooltip delayDuration={300} disableHoverableContent>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={SEARCH_OPTION_TOGGLE_BTN}
                  aria-pressed={isRegexp}
                  aria-label={t("workspace.useRegex")}
                  onClick={() => setIsRegexp((value) => !value)}
                >
                  <Regex className="size-3.5" aria-hidden strokeWidth={1.75} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}>
                {t("workspace.useRegex")}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {searching ? (
          <p role="status" className="shrink-0 px-3 py-2 text-xs text-muted-foreground">
            {t("workspace.fileSearchSearching")}
          </p>
        ) : null}
        {searchError ? (
          <p role="alert" className="shrink-0 px-3 py-2 text-xs text-destructive/90">
            {searchError}
          </p>
        ) : null}
        {!searching && !searchError && resultsTruncated ? (
          <p role="status" className="shrink-0 px-3 py-1.5 text-xs text-muted-foreground">
            {t("workspace.fileSearchResultsTruncated", {
              shown: matches.length,
            })}
          </p>
        ) : null}
        {!searching &&
        !searchError &&
        trimmedQuery &&
        completedQuery === trimmedQuery &&
        groups.length === 0 ? (
          <p role="status" className="shrink-0 px-3 py-2 text-xs text-muted-foreground">
            {t("workspace.fileSearchNoResults")}
          </p>
        ) : null}

        <ScrollArea ref={scrollAreaRef} overscroll="contain" className="min-h-0 w-full flex-1">
          <RovingFocusGroup
            asChild
            ref={rovingContainerRef}
            orientation="vertical"
            onKeyDownCapture={onVirtualRovingKeyDown}
            onFocusCapture={onVirtualRovingFocus}
            onBlurCapture={onVirtualRovingBlur}
          >
            <div
              className="relative w-full px-1 pb-2"
              style={{ height: `${virtualizer.getTotalSize()}px` }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const row = virtualRows[virtualItem.index];
                if (!row) {
                  return null;
                }

                if (row.kind === "header") {
                  const headerName = pathBasename(row.relativePath);
                  const FileTabIcon = resolveWorkspaceFilesTabIcon(headerName);
                  const isExpanded = expandedPaths.has(row.normalizedPath);
                  return (
                    <div
                      key={`header:${row.normalizedPath}`}
                      ref={virtualizer.measureElement}
                      data-index={virtualItem.index}
                      className="absolute left-0 top-0 w-full px-1"
                      style={{ transform: `translateY(${virtualItem.start}px)` }}
                    >
                      <RovingFocusItem asChild tabStopId={`header:${row.normalizedPath}`}>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          title={row.relativePath}
                          className="flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1 text-start text-xs outline-none hover:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
                          onClick={() => toggleExpanded(row.normalizedPath)}
                        >
                          {isExpanded ? (
                            <ChevronDown
                              className="size-3 shrink-0 opacity-70"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                          ) : (
                            <ChevronRight
                              className="size-3 shrink-0 opacity-70 rtl:rotate-180"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                          )}
                          {FileTabIcon ? (
                            <FileTabIcon
                              className="size-3.5 shrink-0 opacity-80"
                              aria-hidden
                              strokeWidth={1.75}
                            />
                          ) : (
                            <WorkspaceFileIcon name={headerName} className="opacity-80" />
                          )}
                          <span
                            dir="ltr"
                            className="min-w-0 flex-1 truncate font-normal rtl:text-right"
                          >
                            {pathBasename(row.relativePath)}
                          </span>
                          <span className="shrink-0 text-muted-foreground">{row.matchCount}</span>
                        </button>
                      </RovingFocusItem>
                    </div>
                  );
                }

                return (
                  <div
                    key={row.matchKey}
                    ref={virtualizer.measureElement}
                    data-index={virtualItem.index}
                    className="absolute left-0 top-0 w-full px-1"
                    style={{ transform: `translateY(${virtualItem.start}px)` }}
                  >
                    <WorkspaceSearchMatchRow
                      tabStopId={`match:${row.matchKey}`}
                      match={row.match}
                      onOpen={openMatch}
                    />
                  </div>
                );
              })}
            </div>
          </RovingFocusGroup>
        </ScrollArea>
      </div>
    </div>
  );
}

const WorkspaceSearchMatchRow = memo(function WorkspaceSearchMatchRow({
  tabStopId,
  match,
  onOpen,
}: {
  tabStopId: string;
  match: WorkspaceContentSearchMatch;
  onOpen: (match: WorkspaceContentSearchMatch) => void;
}) {
  const segments = useMemo(
    () => truncateSearchLinePreview(match.lineText, match.submatches),
    [match.lineText, match.submatches],
  );

  return (
    <div className="min-w-0">
      <RovingFocusItem asChild tabStopId={tabStopId}>
        <button
          type="button"
          title={match.lineText.trim()}
          className={cn(
            "flex w-full min-w-0 items-center rounded py-1 ps-7 pe-2 text-start text-xs outline-none",
            "text-foreground/90 hover:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
          )}
          onClick={() => onOpen(match)}
        >
          <span dir="ltr" className="min-w-0 flex-1 truncate">
            {segments.map((segment, index) =>
              segment.highlighted ? (
                <mark key={index} className="rounded-sm bg-primary/20 text-foreground">
                  {segment.text}
                </mark>
              ) : (
                <span key={index}>{segment.text}</span>
              ),
            )}
          </span>
        </button>
      </RovingFocusItem>
    </div>
  );
});
