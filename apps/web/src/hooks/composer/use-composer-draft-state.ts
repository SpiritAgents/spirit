import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  composerAttachmentViewFromPath,
  emptySegments,
  hasInlineAttachmentChipSegments,
  isCompactSlashComposerSegments,
  normalizeComposerPlain,
  segmentsToPlainText,
  syncSegmentsFromExternalValue,
  type BrowserElementAttachment,
  type ComposerLocalFileAttachmentView,
  type RichSegment,
} from "@spiritagent/ui/composer";
import { useComposerDraftSegments } from "@/hooks/composer-draft-store";
import type { DesktopRuntime, QuestionDraft } from "@/hooks/useDesktopRuntime";
import { useLocalFileAttachmentPreviews } from "@/hooks/useLocalFileAttachmentPreviews";
import {
  buildPaneComposerDraftKey,
  type ComposerDraftEntry,
  hasMeaningfulDraftSegments,
  matchesComposerDraft,
  readComposerDraft,
  resolvePaneComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";

/** Draft persistence debounce interval, matching the non-pane path (useDesktopRuntime). */
const PANE_COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 400;

interface PaneDraftState {
  draftKey: string;
  sharedFallback?: ComposerDraftEntry;
  segments: RichSegment[];
  localFileAttachments: ComposerLocalFileAttachmentView[];
}

function loadPaneComposerDraftState(
  draftKey: string,
  sessionId: string,
): Omit<PaneDraftState, "draftKey"> {
  if (!draftKey) {
    return {
      segments: emptySegments(),
      localFileAttachments: [],
    };
  }
  const stored = resolvePaneComposerDraft(draftKey, sessionId);
  return {
    sharedFallback: stored?.fromShared ? stored : undefined,
    segments: stored?.segments ?? emptySegments(),
    localFileAttachments: (stored?.localFilePaths ?? []).map((filePath) =>
      composerAttachmentViewFromPath(filePath),
    ),
  };
}

export interface UseComposerDraftStateOptions {
  runtime: DesktopRuntime;
  pendingQuestions: DesktopRuntime["pendingQuestions"];
  paneSessionId?: string;
  subscribeComposerDraft: boolean;
}

export function useComposerDraftState({
  runtime,
  pendingQuestions,
  paneSessionId,
  subscribeComposerDraft,
}: UseComposerDraftStateOptions) {
  const trimmedPaneSessionId = paneSessionId?.trim() ?? "";
  const isPaneIsolated = Boolean(trimmedPaneSessionId);
  const activeIsolatedDraftKey = buildPaneComposerDraftKey(trimmedPaneSessionId);

  const [paneDraftState, setPaneDraftState] = useState<PaneDraftState>(() => ({
    draftKey: activeIsolatedDraftKey,
    ...loadPaneComposerDraftState(activeIsolatedDraftKey, trimmedPaneSessionId),
  }));
  let effectivePaneDraftState = paneDraftState;
  if (paneDraftState.draftKey !== activeIsolatedDraftKey) {
    effectivePaneDraftState = {
      draftKey: activeIsolatedDraftKey,
      ...loadPaneComposerDraftState(activeIsolatedDraftKey, trimmedPaneSessionId),
    };
    setPaneDraftState(effectivePaneDraftState);
  }

  const paneComposerSegments = effectivePaneDraftState.segments;
  const paneLocalFileAttachments = effectivePaneDraftState.localFileAttachments;
  const [paneQuestionDrafts, setPaneQuestionDrafts] = useState<Record<string, QuestionDraft>>({});
  const [composerBrowserElementAttachments, setComposerBrowserElementAttachments] = useState<
    BrowserElementAttachment[]
  >([]);

  if (!isPaneIsolated || !pendingQuestions) {
    if (Object.keys(paneQuestionDrafts).length > 0) {
      setPaneQuestionDrafts({});
    }
  } else {
    const next: Record<string, QuestionDraft> = {};
    for (const question of pendingQuestions.request.questions) {
      next[question.id] = paneQuestionDrafts[question.id] ?? {
        selectedOptionIds: [],
        customText: "",
      };
    }
    const keys = Object.keys(next);
    const changed =
      keys.length !== Object.keys(paneQuestionDrafts).length ||
      keys.some((key) => paneQuestionDrafts[key] !== next[key]);
    if (changed) {
      setPaneQuestionDrafts(next);
    }
  }

  const sharedComposerSegments = useComposerDraftSegments(
    runtime.composerDraftStore,
    subscribeComposerDraft && !isPaneIsolated,
  );
  const composerSegments = isPaneIsolated
    ? paneComposerSegments
    : runtime.composerDraftStore
      ? subscribeComposerDraft
        ? sharedComposerSegments
        : runtime.composerDraftStore.getSegments()
      : runtime.composerSegments;

  const mountedDraftKeyRef = useRef<string | null>(activeIsolatedDraftKey);
  const paneComposerSegmentsRef = useRef(paneComposerSegments);
  const paneLocalFileAttachmentsRef = useRef(paneLocalFileAttachments);
  useLayoutEffect(() => {
    mountedDraftKeyRef.current = activeIsolatedDraftKey;
    return () => {
      mountedDraftKeyRef.current = null;
    };
  }, [activeIsolatedDraftKey]);
  useLayoutEffect(() => {
    paneComposerSegmentsRef.current = paneComposerSegments;
    paneLocalFileAttachmentsRef.current = paneLocalFileAttachments;
  }, [paneComposerSegments, paneLocalFileAttachments]);

  const panePendingDraftPersistRef = useRef<{
    key: string;
    timerId: number;
    flush: () => void;
  } | null>(null);

  const flushPendingPaneDraftPersist = useCallback(() => {
    const pending = panePendingDraftPersistRef.current;
    if (!pending) {
      return;
    }
    window.clearTimeout(pending.timerId);
    panePendingDraftPersistRef.current = null;
    pending.flush();
  }, []);

  const cancelPendingPaneDraftPersist = useCallback(() => {
    const pending = panePendingDraftPersistRef.current;
    if (!pending) {
      return;
    }
    window.clearTimeout(pending.timerId);
    panePendingDraftPersistRef.current = null;
  }, []);

  useLayoutEffect(() => {
    if (!activeIsolatedDraftKey) return;
    return runtime.composerDraftStore?.registerPane({
      sessionId: trimmedPaneSessionId,
      hasDraft: () =>
        hasMeaningfulDraftSegments(paneComposerSegmentsRef.current) ||
        paneLocalFileAttachmentsRef.current.length > 0 ||
        composerBrowserElementAttachments.length > 0,
      seed(segments) {
        cancelPendingPaneDraftPersist();
        paneComposerSegmentsRef.current = segments;
        setPaneDraftState({ draftKey: activeIsolatedDraftKey, segments, localFileAttachments: [] });
      },
    });
  }, [
    activeIsolatedDraftKey,
    cancelPendingPaneDraftPersist,
    composerBrowserElementAttachments.length,
    runtime.composerDraftStore,
    trimmedPaneSessionId,
  ]);

  const { sharedFallback } = effectivePaneDraftState;
  const clearSharedDraft = runtime.clearSharedComposerDraft;
  const clearInheritedDraft = useCallback(() => {
    if (sharedFallback) {
      clearSharedDraft({ sessionId: trimmedPaneSessionId, draft: sharedFallback });
    }
  }, [sharedFallback, clearSharedDraft, trimmedPaneSessionId]);

  const schedulePaneDraftPersist = useCallback(
    (
      draftKey: string,
      segments: RichSegment[],
      attachments: readonly ComposerLocalFileAttachmentView[],
    ) => {
      if (!draftKey) {
        return;
      }
      const existing = panePendingDraftPersistRef.current;
      if (existing) {
        window.clearTimeout(existing.timerId);
        if (existing.key !== draftKey) {
          panePendingDraftPersistRef.current = null;
          existing.flush();
        }
      }
      const localFilePaths = attachments.map((item) => item.path);
      const flush = () => {
        writeComposerDraft(draftKey, {
          localFilePaths,
          segments,
        });
      };
      if (sharedFallback) {
        // Transfer the inherited draft on the first edit. After a remount the
        // pane only sees its own copy and cannot identify the original anymore.
        flush();
        clearInheritedDraft();
        setPaneDraftState((current) => ({ ...current, sharedFallback: undefined }));
        return;
      }
      const timerId = window.setTimeout(() => {
        if (panePendingDraftPersistRef.current?.timerId === timerId) {
          panePendingDraftPersistRef.current = null;
        }
        flush();
      }, PANE_COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
      panePendingDraftPersistRef.current = { key: draftKey, timerId, flush };
    },
    [clearInheritedDraft, sharedFallback],
  );

  const setPaneComposerSegmentsSync = useCallback<Dispatch<SetStateAction<RichSegment[]>>>(
    (action) => {
      const prev = paneComposerSegmentsRef.current;
      const next = typeof action === "function" ? action(prev) : action;
      if (next === prev) {
        return;
      }
      paneComposerSegmentsRef.current = next;
      setPaneDraftState((current) =>
        current.segments === next ? current : { ...current, segments: next },
      );
      if (activeIsolatedDraftKey) {
        schedulePaneDraftPersist(activeIsolatedDraftKey, next, paneLocalFileAttachmentsRef.current);
      }
    },
    [activeIsolatedDraftKey, schedulePaneDraftPersist],
  );

  const setPaneLocalFileAttachmentsSync = useCallback<
    Dispatch<SetStateAction<ComposerLocalFileAttachmentView[]>>
  >(
    (action) => {
      const prev = paneLocalFileAttachmentsRef.current;
      const next = typeof action === "function" ? action(prev) : action;
      if (next === prev) {
        return;
      }
      paneLocalFileAttachmentsRef.current = next;
      setPaneDraftState((current) =>
        current.localFileAttachments === next
          ? current
          : { ...current, localFileAttachments: next },
      );
      const pathsChanged =
        next.length !== prev.length || next.some((item, index) => item.path !== prev[index]?.path);
      if (pathsChanged && activeIsolatedDraftKey) {
        schedulePaneDraftPersist(activeIsolatedDraftKey, paneComposerSegmentsRef.current, next);
      }
    },
    [activeIsolatedDraftKey, schedulePaneDraftPersist],
  );

  const getLiveComposerSegments = useCallback(
    () =>
      isPaneIsolated
        ? paneComposerSegmentsRef.current
        : (runtime.composerDraftStore?.getSegments() ?? runtime.composerSegments),
    [isPaneIsolated, runtime.composerDraftStore, runtime.composerSegments],
  );

  const setComposerSegments = isPaneIsolated
    ? setPaneComposerSegmentsSync
    : runtime.setComposerSegments;

  const composerText = useMemo(
    () => normalizeComposerPlain(segmentsToPlainText(composerSegments)),
    [composerSegments],
  );

  const setComposerText = useCallback(
    (text: string) => {
      setComposerSegments(syncSegmentsFromExternalValue(emptySegments(), text));
    },
    [setComposerSegments],
  );

  const composerLocalFileAttachments = isPaneIsolated
    ? paneLocalFileAttachments
    : runtime.composerLocalFileAttachments;
  const setComposerLocalFileAttachments = isPaneIsolated
    ? setPaneLocalFileAttachmentsSync
    : runtime.setComposerLocalFileAttachments;

  const resetComposerAfterSend = useCallback(() => {
    const stillMounted = mountedDraftKeyRef.current === activeIsolatedDraftKey;
    if (stillMounted) setComposerBrowserElementAttachments([]);
    if (!activeIsolatedDraftKey) return;
    clearInheritedDraft();
    const segments = emptySegments();
    if (stillMounted) {
      cancelPendingPaneDraftPersist();
      paneComposerSegmentsRef.current = segments;
      paneLocalFileAttachmentsRef.current = [];
      setPaneDraftState({ draftKey: activeIsolatedDraftKey, segments, localFileAttachments: [] });
    } else if (
      !matchesComposerDraft(
        readComposerDraft(activeIsolatedDraftKey),
        paneComposerSegments,
        paneLocalFileAttachments.map((item) => item.path),
      )
    ) {
      // A late acknowledgement must not erase edits made since leaving the pane.
      return;
    }
    writeComposerDraft(activeIsolatedDraftKey, { localFilePaths: [], segments });
  }, [
    activeIsolatedDraftKey,
    cancelPendingPaneDraftPersist,
    clearInheritedDraft,
    paneComposerSegments,
    paneLocalFileAttachments,
  ]);

  // The root controller handles commands without displaying the shared draft.
  // The pane inheriting it loads previews for the attachments it actually shows.
  useLocalFileAttachmentPreviews(
    isPaneIsolated || subscribeComposerDraft ? composerLocalFileAttachments : [],
    setComposerLocalFileAttachments,
    runtime.readLocalImagePreviewDataUrl,
  );

  useEffect(() => {
    if (!activeIsolatedDraftKey) {
      return;
    }
    return () => {
      flushPendingPaneDraftPersist();
    };
  }, [activeIsolatedDraftKey, flushPendingPaneDraftPersist]);

  const composerHasPayload = useMemo(
    () =>
      Boolean(composerText.trim()) ||
      composerLocalFileAttachments.length > 0 ||
      isCompactSlashComposerSegments(composerSegments) ||
      hasInlineAttachmentChipSegments(composerSegments),
    [composerSegments, composerText, composerLocalFileAttachments.length],
  );

  return {
    isPaneIsolated,
    composerSegments,
    setComposerSegments,
    getLiveComposerSegments,
    composerText,
    setComposerText,
    composerLocalFileAttachments,
    setComposerLocalFileAttachments,
    composerBrowserElementAttachments,
    setComposerBrowserElementAttachments,
    paneQuestionDrafts,
    setPaneQuestionDrafts,
    resetComposerAfterSend,
    composerHasPayload,
  };
}
