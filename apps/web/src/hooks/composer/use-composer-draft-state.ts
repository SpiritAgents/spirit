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
  buildPostSendComposerSegments,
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
  resolvePaneComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import type { DesktopSnapshot } from "@spiritagent/api/types";

/** Draft persistence debounce interval, matching the non-pane path (useDesktopRuntime). */
const PANE_COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 400;

interface PaneDraftState {
  draftKey: string;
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
    segments: stored?.segments ?? emptySegments(),
    localFileAttachments: (stored?.localFilePaths ?? []).map((filePath) =>
      composerAttachmentViewFromPath(filePath),
    ),
  };
}

export interface UseComposerDraftStateOptions {
  runtime: DesktopRuntime;
  snapshot: DesktopSnapshot | null;
  pendingQuestions: DesktopRuntime["pendingQuestions"];
  paneSessionId?: string;
  subscribeComposerDraft: boolean;
}

export function useComposerDraftState({
  runtime,
  snapshot,
  pendingQuestions,
  paneSessionId,
  subscribeComposerDraft,
}: UseComposerDraftStateOptions) {
  const trimmedPaneSessionId = paneSessionId?.trim() ?? "";
  const isPaneIsolated = Boolean(trimmedPaneSessionId);
  const sessionId = snapshot?.activeSession?.sessionId ?? "";
  const effectiveSessionId = sessionId || trimmedPaneSessionId;
  const paneComposerDraftKey = isPaneIsolated
    ? buildPaneComposerDraftKey(trimmedPaneSessionId)
    : sessionId;
  const activeIsolatedDraftKey = isPaneIsolated ? paneComposerDraftKey : "";

  const [paneDraftState, setPaneDraftState] = useState<PaneDraftState>(() => ({
    draftKey: activeIsolatedDraftKey,
    ...loadPaneComposerDraftState(activeIsolatedDraftKey, effectiveSessionId),
  }));
  let effectivePaneDraftState = paneDraftState;
  if (paneDraftState.draftKey !== activeIsolatedDraftKey) {
    effectivePaneDraftState = {
      draftKey: activeIsolatedDraftKey,
      ...loadPaneComposerDraftState(activeIsolatedDraftKey, effectiveSessionId),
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

  const paneComposerSegmentsRef = useRef(paneComposerSegments);
  const paneLocalFileAttachmentsRef = useRef(paneLocalFileAttachments);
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
      const timerId = window.setTimeout(() => {
        if (panePendingDraftPersistRef.current?.timerId === timerId) {
          panePendingDraftPersistRef.current = null;
        }
        flush();
      }, PANE_COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
      panePendingDraftPersistRef.current = { key: draftKey, timerId, flush };
    },
    [],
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
    setComposerBrowserElementAttachments([]);
    if (!isPaneIsolated || !paneComposerDraftKey) {
      return;
    }
    cancelPendingPaneDraftPersist();
    const agentMode = runtime.settings.agentMode;
    const loopEnabled = snapshot?.conversation.loopEnabled === true;
    const segments = buildPostSendComposerSegments(agentMode, loopEnabled);
    paneComposerSegmentsRef.current = segments;
    paneLocalFileAttachmentsRef.current = [];
    setPaneDraftState((current) => ({
      ...current,
      segments,
      localFileAttachments: [],
    }));
    writeComposerDraft(paneComposerDraftKey, {
      localFilePaths: [],
      segments,
    });
  }, [
    cancelPendingPaneDraftPersist,
    isPaneIsolated,
    paneComposerDraftKey,
    runtime.settings.agentMode,
    snapshot?.conversation.loopEnabled,
  ]);

  useLocalFileAttachmentPreviews(
    composerLocalFileAttachments,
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
