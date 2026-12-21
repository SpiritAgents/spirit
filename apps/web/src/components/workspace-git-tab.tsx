import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useTranslation } from "react-i18next";
import { resizeCursor, useDragResizeCursor } from "@spiritagent/ui/resize-cursor";

import { GitChangesSection } from "@/components/git-changes-section";
import { GitCommitGraph } from "@/components/git-commit-graph";
import type { WorkspaceEditorViewMode } from "@/lib/workspace-editor-navigation";
import {
  GIT_CHANGES_DEFAULT_RATIO,
  GIT_CHANGES_MIN_PX,
  GIT_HISTORY_HEADER_PX,
  GIT_HISTORY_MIN_PX,
  GIT_SPLITTER_PX,
  readGitChangesPaneRatio,
  writeGitChangesPaneRatio,
} from "@/lib/layout-prefs";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";
import {
  GIT_CHANGES_HISTORY_SPLIT_SHELL_DIVIDER_ATTR,
  GIT_HISTORY_HEADER_SHELL_DIVIDER_ATTR,
} from "@spiritagent/ui/rendering/workspace-tools-panel-edge";
import {
  DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS,
  DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS,
} from "@/lib/desktop-chrome";
import { useWorkspaceToolsShellHorizontalDivider } from "@spiritagent/ui/rendering/use-workspace-tools-shell-horizontal-divider";
import { cn } from "@spiritagent/ui/cn";
import type { GitCommitAttachment } from "@spiritagent/ui/composer";
import type {
  DesktopGitSnapshot,
  GitCommitRecord,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
  SubmitGitChipRequest,
} from "@spiritagent/api/types";

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export type WorkspaceGitTabProps = {
  gitSnapshot?: DesktopGitSnapshot;
  isActive: boolean;
  gitChipBusy: boolean;
  readGitWorkingTree: () => Promise<GitWorkingTreeSnapshot>;
  readGitHistory: (request?: ReadGitHistoryRequest) => Promise<GitHistorySnapshot>;
  readGitCommitMessage: (
    request: ReadGitCommitMessageRequest,
  ) => Promise<import("@spiritagent/api/types").GitCommitMessageSnapshot>;
  submitGitChip: (request: SubmitGitChipRequest) => Promise<boolean>;
  onGitCommitAddToThread?: (attachment: GitCommitAttachment) => void;
  onOpenChangedFile?: (
    relativePath: string,
    options?: { viewMode?: WorkspaceEditorViewMode },
  ) => void;
  className?: string;
};

export function WorkspaceGitTab({
  gitSnapshot,
  isActive,
  gitChipBusy,
  readGitWorkingTree,
  readGitHistory,
  readGitCommitMessage,
  submitGitChip,
  onGitCommitAddToThread,
  onOpenChangedFile,
  className,
}: WorkspaceGitTabProps) {
  const { t } = useTranslation();
  const [workingTreeState, setWorkingTreeState] = useState<{
    resolvedKey: number;
    snapshot: GitWorkingTreeSnapshot | null;
    error: string;
  }>({
    resolvedKey: 0,
    snapshot: null,
    error: "",
  });
  const [historyState, setHistoryState] = useState<{
    resolvedKey: number;
    snapshot: GitHistorySnapshot | null;
    error: string;
  }>({
    resolvedKey: 0,
    snapshot: null,
    error: "",
  });
  const [loadingMoreForKey, setLoadingMoreForKey] = useState<number | null>(null);
  const [loadingCommitMessage, setLoadingCommitMessage] = useState(false);
  const [commitMessageError, setCommitMessageError] = useState("");

  const [mergeButtonFlashMerged, setMergeButtonFlashMerged] = useState(false);
  const mergeFlashTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const changesPaneWrapperRef = useRef<HTMLDivElement>(null);
  const changesHistorySplitterRef = useRef<HTMLDivElement>(null);
  const historyHeaderRef = useRef<HTMLDivElement>(null);
  const latestChangesPaneHeightPxRef = useRef<number | null>(null);
  const [changesPaneHeightPx, setChangesPaneHeightPx] = useState<number | null>(null);
  const splitDragCursor = useDragResizeCursor();
  const splitDragRafRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    latestChangesPaneHeightPxRef.current = changesPaneHeightPx;
    const container = splitContainerRef.current;
    if (!container) {
      return;
    }
    if (changesPaneHeightPx !== null) {
      container.style.setProperty("--git-changes-pane-height", `${changesPaneHeightPx}px`);
    } else {
      container.style.removeProperty("--git-changes-pane-height");
    }
  }, [changesPaneHeightPx]);
  const [splitContainerHeightPx, setSplitContainerHeightPx] = useState(0);
  const workingTreeRequestIdRef = useRef(0);
  const historyRequestIdRef = useRef(0);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const splitDragRef = useRef<{ startY: number; startHeight: number; pointerId: number } | null>(
    null,
  );
  const hasInitializedSplitFromStorageRef = useRef(false);
  const historyLoadMoreInFlightRef = useRef(false);

  const clampChangesPaneHeight = useCallback((height: number): number => {
    const container = splitContainerRef.current;
    if (!container) {
      return Math.max(GIT_CHANGES_MIN_PX, height);
    }
    const max = Math.max(
      GIT_CHANGES_MIN_PX,
      container.clientHeight - GIT_HISTORY_MIN_PX - GIT_HISTORY_HEADER_PX - GIT_SPLITTER_PX,
    );
    return Math.min(max, Math.max(GIT_CHANGES_MIN_PX, height));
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
      setChangesPaneHeightPx((prev) => {
        const storedRatio = readGitChangesPaneRatio(containerHeight);
        const next = !hasInitializedSplitFromStorageRef.current
          ? clampChangesPaneHeight(containerHeight * storedRatio)
          : prev !== null
            ? clampChangesPaneHeight(prev)
            : clampChangesPaneHeight(containerHeight * storedRatio);
        if (!hasInitializedSplitFromStorageRef.current) {
          hasInitializedSplitFromStorageRef.current = true;
        }
        return next;
      });
    };
    syncDefaultHeight();
    const observer = new ResizeObserver(syncDefaultHeight);
    observer.observe(container);
    return () => observer.disconnect();
  }, [clampChangesPaneHeight]);

  useWorkspaceToolsShellHorizontalDivider(
    changesHistorySplitterRef,
    {
      enabled: true,
      edge: "bottom",
      dividerAttr: GIT_CHANGES_HISTORY_SPLIT_SHELL_DIVIDER_ATTR,
      watchRefs: [splitContainerRef, changesPaneWrapperRef],
    },
    [changesPaneHeightPx],
  );

  useWorkspaceToolsShellHorizontalDivider(
    historyHeaderRef,
    {
      enabled: true,
      edge: "bottom",
      dividerAttr: GIT_HISTORY_HEADER_SHELL_DIVIDER_ATTR,
      watchRefs: [splitContainerRef, changesPaneWrapperRef, changesHistorySplitterRef],
    },
    [changesPaneHeightPx],
  );

  const applySplitPreviewHeight = useCallback((heightPx: number) => {
    splitContainerRef.current?.style.setProperty("--git-changes-pane-height", `${heightPx}px`);
    changesHistorySplitterRef.current?.setAttribute("aria-valuenow", String(Math.round(heightPx)));
  }, []);

  const cancelPendingSplitDragRaf = useCallback(() => {
    if (splitDragRafRef.current !== null) {
      window.cancelAnimationFrame(splitDragRafRef.current);
      splitDragRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingSplitDragRaf();
      if (splitDragRef.current !== null) {
        splitDragRef.current = null;
        splitDragCursor.end();
      }
    };
  }, [cancelPendingSplitDragRaf, splitDragCursor]);

  const onSplitResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      cancelPendingSplitDragRaf();
      const containerHeight = splitContainerRef.current?.clientHeight ?? 0;
      const startHeight =
        changesPaneHeightPx ??
        clampChangesPaneHeight(
          containerHeight * readGitChangesPaneRatio(containerHeight || undefined),
        );
      latestChangesPaneHeightPxRef.current = startHeight;
      splitDragRef.current = { startY: event.clientY, startHeight, pointerId: event.pointerId };
      applySplitPreviewHeight(startHeight);
      setIsResizingSplit(true);
      splitDragCursor.start(
        resizeCursor(
          startHeight,
          GIT_CHANGES_MIN_PX,
          containerHeight - GIT_HISTORY_MIN_PX - GIT_HISTORY_HEADER_PX - GIT_SPLITTER_PX,
          "down",
        ),
      );
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [
      applySplitPreviewHeight,
      cancelPendingSplitDragRaf,
      changesPaneHeightPx,
      clampChangesPaneHeight,
      splitDragCursor,
    ],
  );

  const onSplitResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = splitDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      const delta = event.clientY - drag.startY;
      const next = clampChangesPaneHeight(drag.startHeight + delta);
      const max =
        (splitContainerRef.current?.clientHeight ?? 0) -
        GIT_HISTORY_MIN_PX -
        GIT_HISTORY_HEADER_PX -
        GIT_SPLITTER_PX;
      splitDragCursor.update(resizeCursor(next, GIT_CHANGES_MIN_PX, max, "down"));
      latestChangesPaneHeightPxRef.current = next;
      if (splitDragRafRef.current === null) {
        splitDragRafRef.current = window.requestAnimationFrame(() => {
          splitDragRafRef.current = null;
          const pending = latestChangesPaneHeightPxRef.current;
          if (pending !== null) {
            applySplitPreviewHeight(pending);
          }
        });
      }
    },
    [applySplitPreviewHeight, clampChangesPaneHeight, splitDragCursor],
  );

  const endSplitResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = splitDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      cancelPendingSplitDragRaf();
      splitDragRef.current = null;
      splitDragCursor.end();
      setIsResizingSplit(false);

      if (event.type === "pointercancel" || event.type === "lostpointercapture") {
        latestChangesPaneHeightPxRef.current = drag.startHeight;
        applySplitPreviewHeight(drag.startHeight);
      } else {
        const container = splitContainerRef.current;
        const height = latestChangesPaneHeightPxRef.current;
        if (height !== null) {
          applySplitPreviewHeight(height);
          setChangesPaneHeightPx(height);
          if (container && container.clientHeight > 0) {
            writeGitChangesPaneRatio(height / container.clientHeight, container.clientHeight);
          }
        }
      }
      if (event.type !== "lostpointercapture") {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // already released
        }
      }
    },
    [applySplitPreviewHeight, cancelPendingSplitDragRaf, splitDragCursor],
  );

  const maxChangesPaneHeightPx = Math.max(
    GIT_CHANGES_MIN_PX,
    splitContainerHeightPx > 0
      ? splitContainerHeightPx - GIT_HISTORY_MIN_PX - GIT_HISTORY_HEADER_PX - GIT_SPLITTER_PX
      : GIT_CHANGES_MIN_PX,
  );
  const currentChangesPaneHeightPx = Math.round(changesPaneHeightPx ?? GIT_CHANGES_MIN_PX);

  const commitChangesPaneHeight = useCallback(
    (nextHeight: number) => {
      const containerHeight = splitContainerRef.current?.clientHeight ?? splitContainerHeightPx;
      const clamped = clampChangesPaneHeight(nextHeight);
      latestChangesPaneHeightPxRef.current = clamped;
      setChangesPaneHeightPx(clamped);
      if (containerHeight > 0) {
        writeGitChangesPaneRatio(clamped / containerHeight, containerHeight);
      }
    },
    [clampChangesPaneHeight, splitContainerHeightPx],
  );

  const onSplitResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const containerHeight = splitContainerRef.current?.clientHeight ?? splitContainerHeightPx;
      const defaultHeight =
        containerHeight > 0 ? containerHeight * GIT_CHANGES_DEFAULT_RATIO : GIT_CHANGES_MIN_PX;
      const next = computeWindowSplitterNextValue(event.key, event.shiftKey, {
        orientation: "horizontal",
        value: currentChangesPaneHeightPx,
        min: GIT_CHANGES_MIN_PX,
        max: maxChangesPaneHeightPx,
        step: 16,
        largeStep: 48,
        defaultValue: defaultHeight,
      });
      if (next === null) {
        return;
      }
      event.preventDefault();
      commitChangesPaneHeight(next);
    },
    [
      commitChangesPaneHeight,
      currentChangesPaneHeightPx,
      maxChangesPaneHeightPx,
      splitContainerHeightPx,
    ],
  );

  const onSplitResizeDoubleClick = useCallback(() => {
    const containerHeight = splitContainerRef.current?.clientHeight ?? splitContainerHeightPx;
    if (containerHeight <= 0) {
      return;
    }
    commitChangesPaneHeight(containerHeight * GIT_CHANGES_DEFAULT_RATIO);
  }, [commitChangesPaneHeight, splitContainerHeightPx]);

  const needsPush = gitSnapshot?.needsPush === true;
  const hasChanges = gitSnapshot?.hasChanges === true;
  const pushDisabledTitle = !needsPush
    ? gitSnapshot?.pushRemote
      ? t("workspace.git.pushDisabledUpToDate")
      : t("workspace.git.pushDisabledNoRemote")
    : undefined;

  const gitRevision = gitSnapshot?.revision;
  const [workingTreeTrigger, setWorkingTreeTrigger] = useState(() => ({
    key: isActive ? 1 : 0,
    isActive,
    readGitWorkingTree,
    revision: gitRevision,
  }));

  if (
    workingTreeTrigger.isActive !== isActive ||
    workingTreeTrigger.readGitWorkingTree !== readGitWorkingTree ||
    workingTreeTrigger.revision !== gitRevision
  ) {
    setWorkingTreeTrigger({
      key: isActive ? workingTreeTrigger.key + 1 : workingTreeTrigger.key,
      isActive,
      readGitWorkingTree,
      revision: gitRevision,
    });
  }

  const gitBranch = gitSnapshot?.branch;
  const gitHasChanges = gitSnapshot?.hasChanges;
  const [historyTrigger, setHistoryTrigger] = useState(() => ({
    revision: isActive ? 1 : 0,
    isActive,
    readGitHistory,
    branch: gitBranch,
    hasChanges: gitHasChanges,
  }));

  if (
    historyTrigger.isActive !== isActive ||
    historyTrigger.readGitHistory !== readGitHistory ||
    historyTrigger.branch !== gitBranch ||
    historyTrigger.hasChanges !== gitHasChanges
  ) {
    const becameActive = !historyTrigger.isActive && isActive;
    const readerChanged = isActive && historyTrigger.readGitHistory !== readGitHistory;
    const branchChanged =
      isActive && historyTrigger.branch !== undefined && historyTrigger.branch !== gitBranch;
    const clearedChanges =
      isActive && historyTrigger.hasChanges === true && gitHasChanges === false;
    setHistoryTrigger({
      revision:
        becameActive || readerChanged || branchChanged || clearedChanges
          ? historyTrigger.revision + 1
          : historyTrigger.revision,
      isActive,
      readGitHistory,
      branch: gitBranch,
      hasChanges: gitHasChanges,
    });
  }

  const workingTree = workingTreeState.snapshot;
  const loadingTree =
    isActive &&
    workingTreeTrigger.key > 0 &&
    workingTreeState.resolvedKey !== workingTreeTrigger.key &&
    workingTreeState.snapshot === null;
  const treeError =
    workingTreeState.resolvedKey === workingTreeTrigger.key ? workingTreeState.error : "";

  const history = historyState.snapshot;
  const loadingHistory =
    isActive && historyTrigger.revision > 0 && historyState.resolvedKey !== historyTrigger.revision;
  const loadingMoreHistory = isActive && loadingMoreForKey === historyTrigger.revision;
  const historyError =
    historyState.resolvedKey === historyTrigger.revision ? historyState.error : "";

  const loadMoreHistory = useCallback(async () => {
    if (historyLoadMoreInFlightRef.current || loadingMoreHistory || loadingHistory) {
      return;
    }
    if (!history?.hasMore || history.logCommits.length === 0) {
      return;
    }
    const fetchKey = historyTrigger.revision;
    const requestId = ++historyRequestIdRef.current;
    historyLoadMoreInFlightRef.current = true;
    setLoadingMoreForKey(fetchKey);
    setHistoryState((prev) =>
      prev.resolvedKey === fetchKey && prev.error !== "" ? { ...prev, error: "" } : prev,
    );
    try {
      const next = await readGitHistory({
        skip: history.logCommits.length,
        existingLogCommits: history.logCommits,
      });
      if (historyRequestIdRef.current !== requestId) {
        return;
      }
      setHistoryState({ resolvedKey: fetchKey, snapshot: next, error: "" });
    } catch (loadError) {
      if (historyRequestIdRef.current !== requestId) {
        return;
      }
      setHistoryState((prev) => ({
        ...prev,
        resolvedKey: fetchKey,
        error: describeError(loadError),
      }));
    } finally {
      if (historyRequestIdRef.current === requestId) {
        historyLoadMoreInFlightRef.current = false;
        setLoadingMoreForKey((current) => (current === fetchKey ? null : current));
      }
    }
  }, [history, historyTrigger.revision, loadingHistory, loadingMoreHistory, readGitHistory]);

  useEffect(() => {
    const fetchKey = workingTreeTrigger.key;
    if (!isActive || fetchKey === 0) {
      workingTreeRequestIdRef.current += 1;
      return;
    }
    const requestId = ++workingTreeRequestIdRef.current;
    let cancelled = false;
    void readGitWorkingTree()
      .then((next) => {
        if (cancelled || workingTreeRequestIdRef.current !== requestId) {
          return;
        }
        setWorkingTreeState({ resolvedKey: fetchKey, snapshot: next, error: "" });
      })
      .catch((loadError: unknown) => {
        if (cancelled || workingTreeRequestIdRef.current !== requestId) {
          return;
        }
        setWorkingTreeState({
          resolvedKey: fetchKey,
          snapshot: null,
          error: describeError(loadError),
        });
      });
    return () => {
      cancelled = true;
      workingTreeRequestIdRef.current += 1;
    };
  }, [isActive, readGitWorkingTree, workingTreeTrigger.key]);

  useEffect(() => {
    const fetchKey = historyTrigger.revision;
    if (!isActive || fetchKey === 0) {
      historyRequestIdRef.current += 1;
      historyLoadMoreInFlightRef.current = false;
      return;
    }
    const requestId = ++historyRequestIdRef.current;
    historyLoadMoreInFlightRef.current = false;
    let cancelled = false;
    void readGitHistory()
      .then((next) => {
        if (cancelled || historyRequestIdRef.current !== requestId) {
          return;
        }
        setHistoryState({ resolvedKey: fetchKey, snapshot: next, error: "" });
      })
      .catch((loadError: unknown) => {
        if (cancelled || historyRequestIdRef.current !== requestId) {
          return;
        }
        setHistoryState({
          resolvedKey: fetchKey,
          snapshot: null,
          error: describeError(loadError),
        });
      });
    return () => {
      cancelled = true;
      historyRequestIdRef.current += 1;
      historyLoadMoreInFlightRef.current = false;
    };
  }, [historyTrigger.revision, isActive, readGitHistory]);

  useEffect(() => {
    return () => {
      if (mergeFlashTimerRef.current !== undefined) {
        clearTimeout(mergeFlashTimerRef.current);
      }
    };
  }, []);

  const flashMergeButtonSucceeded = useCallback(() => {
    if (mergeFlashTimerRef.current !== undefined) {
      clearTimeout(mergeFlashTimerRef.current);
    }
    setMergeButtonFlashMerged(true);
    mergeFlashTimerRef.current = setTimeout(() => {
      mergeFlashTimerRef.current = undefined;
      setMergeButtonFlashMerged(false);
    }, 1000);
  }, []);

  const handleGitChip = useCallback(
    async (request: SubmitGitChipRequest) => {
      const ok = await submitGitChip(request);
      if (ok && request.action === "merge") {
        flashMergeButtonSucceeded();
      }
      return ok;
    },
    [flashMergeButtonSucceeded, submitGitChip],
  );

  const handleAddCommitToThread = useCallback(
    (commit: GitCommitRecord) => {
      if (!onGitCommitAddToThread || loadingCommitMessage) {
        return;
      }
      setCommitMessageError("");
      setLoadingCommitMessage(true);
      void readGitCommitMessage({ oid: commit.oid })
        .then((snapshot) => {
          if (!snapshot.isRepository || !snapshot.oid) {
            throw new Error(t("workspace.git.commitMessageUnavailable"));
          }
          const attachment: GitCommitAttachment = {
            id: crypto.randomUUID(),
            oid: snapshot.oid,
            subject: commit.subject || snapshot.subject,
            author: snapshot.author || commit.author,
            authoredAt: snapshot.authoredAt || commit.authoredAt,
            fullMessage: snapshot.fullMessage,
          };
          onGitCommitAddToThread(attachment);
        })
        .catch((error: unknown) => {
          setCommitMessageError(describeError(error));
        })
        .finally(() => {
          setLoadingCommitMessage(false);
        });
    },
    [loadingCommitMessage, onGitCommitAddToThread, readGitCommitMessage, t],
  );

  const canMerge =
    gitSnapshot?.isWorktreeSession === true &&
    Boolean(gitSnapshot?.worktreeBranch) &&
    Boolean(gitSnapshot?.primaryRepoRoot);

  const changesPaneStyle = useMemo<CSSProperties>(
    () =>
      changesPaneHeightPx !== null || isResizingSplit
        ? {
            height: `var(--git-changes-pane-height, ${changesPaneHeightPx ?? GIT_CHANGES_MIN_PX}px)`,
          }
        : { maxHeight: "45%" },
    [changesPaneHeightPx, isResizingSplit],
  );

  return (
    <div
      ref={splitContainerRef}
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden",
        isResizingSplit && "select-none",
        className,
      )}
    >
      <div
        ref={changesPaneWrapperRef}
        className="flex shrink-0 flex-col overflow-hidden"
        style={changesPaneStyle}
      >
        <GitChangesSection
          className="min-h-0 flex-1 overflow-hidden"
          gitSnapshot={gitSnapshot}
          workingTree={workingTree}
          loading={loadingTree}
          error={treeError}
          hasChanges={hasChanges}
          needsPush={needsPush}
          canMerge={canMerge}
          gitBusy={gitChipBusy}
          mergeFlashMerged={mergeButtonFlashMerged}
          pushDisabledTitle={pushDisabledTitle}
          onGitChip={handleGitChip}
          onOpenChangedFile={onOpenChangedFile}
        />
      </div>
      <div
        ref={changesHistorySplitterRef}
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label={t("workspace.git.resizeChangesHistory")}
        aria-valuenow={currentChangesPaneHeightPx}
        aria-valuemin={GIT_CHANGES_MIN_PX}
        aria-valuemax={Math.round(maxChangesPaneHeightPx)}
        className={cn(
          "group relative z-10 h-1 shrink-0 touch-none select-none outline-none",
          "before:absolute before:inset-x-0 before:-top-1 before:h-3 before:content-['']",
        )}
        style={{
          cursor: resizeCursor(
            currentChangesPaneHeightPx,
            GIT_CHANGES_MIN_PX,
            maxChangesPaneHeightPx,
            "down",
          ),
        }}
        onPointerDown={onSplitResizePointerDown}
        onPointerMove={onSplitResizePointerMove}
        onPointerUp={endSplitResize}
        onPointerCancel={endSplitResize}
        onLostPointerCapture={endSplitResize}
        onKeyDown={onSplitResizeKeyDown}
        onDoubleClick={onSplitResizeDoubleClick}
      >
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 h-px bg-transparent",
            DESKTOP_SPLIT_LINE_HIGHLIGHT_CLASS,
          )}
          aria-hidden
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={historyHeaderRef}
          className={cn(
            "flex shrink-0 items-center px-2 py-1.5",
            DESKTOP_SHELL_SECTION_HEADER_MIN_HEIGHT_CLASS,
          )}
        >
          <h3 className="text-xs font-normal leading-none text-foreground">
            {t("workspace.git.history")}
          </h3>
        </div>
        <GitCommitGraph
          className="flex-1"
          history={history}
          loading={loadingHistory && history === null}
          loadingMore={loadingMoreHistory}
          hasMore={history?.hasMore === true}
          onLoadMore={loadMoreHistory}
          onAddCommitToThread={onGitCommitAddToThread ? handleAddCommitToThread : undefined}
          addCommitToThreadDisabled={loadingCommitMessage}
          error={historyError || commitMessageError || undefined}
        />
      </div>
    </div>
  );
}
