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
  const isPaneIsolated = Boolean(paneSessionId?.trim());
  const [paneComposerSegments, setPaneComposerSegments] = useState<RichSegment[]>(() =>
    emptySegments(),
  );
  const [paneLocalFileAttachments, setPaneLocalFileAttachments] = useState(
    runtime.composerLocalFileAttachments,
  );
  const [paneQuestionDrafts, setPaneQuestionDrafts] = useState<Record<string, QuestionDraft>>({});
  const [composerBrowserElementAttachments, setComposerBrowserElementAttachments] = useState<
    BrowserElementAttachment[]
  >([]);

  const sessionId = snapshot?.activeSession?.sessionId ?? "";
  const paneComposerDraftKey =
    isPaneIsolated && paneSessionId?.trim() ? buildPaneComposerDraftKey(paneSessionId) : sessionId;
  const paneComposerDraftKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isPaneIsolated || !paneComposerDraftKey) {
      return;
    }
    const stored = resolvePaneComposerDraft(paneComposerDraftKey, sessionId);
    const keyChanged = paneComposerDraftKeyRef.current !== paneComposerDraftKey;
    paneComposerDraftKeyRef.current = paneComposerDraftKey;
    // Under the same pane draft key, sessionId may arrive late as empty (async pane snapshot sync);
    // do not reset then, to avoid clearing content inserted after mount (e.g. an Add to Side Chat quote Chip)
    if (!keyChanged && !stored) {
      return;
    }
    setPaneComposerSegments(stored?.segments ?? emptySegments());
    setPaneLocalFileAttachments(
      (stored?.localFilePaths ?? []).map((filePath) => composerAttachmentViewFromPath(filePath)),
    );
  }, [sessionId, isPaneIsolated, paneComposerDraftKey]);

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
  useLayoutEffect(() => {
    paneComposerSegmentsRef.current = paneComposerSegments;
  }, [paneComposerSegments]);

  const setPaneComposerSegmentsSync = useCallback<Dispatch<SetStateAction<RichSegment[]>>>(
    (action) => {
      const next = typeof action === "function" ? action(paneComposerSegmentsRef.current) : action;
      paneComposerSegmentsRef.current = next;
      setPaneComposerSegments(next);
    },
    [],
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
    ? setPaneLocalFileAttachments
    : runtime.setComposerLocalFileAttachments;

  const resetComposerAfterSend = useCallback(() => {
    setComposerBrowserElementAttachments([]);
    if (!isPaneIsolated || !paneComposerDraftKey) {
      return;
    }
    const agentMode = runtime.settings.agentMode;
    const loopEnabled = snapshot?.conversation.loopEnabled === true;
    const segments = buildPostSendComposerSegments(agentMode, loopEnabled);
    setPaneComposerSegments(segments);
    setPaneLocalFileAttachments([]);
    writeComposerDraft(paneComposerDraftKey, {
      localFilePaths: [],
      segments,
    });
  }, [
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

  const panePendingDraftPersistRef = useRef<(() => void) | null>(null);
  const paneDraftFlushSnapshotRef = useRef<{
    key: string;
    localFilePaths: string[];
    segments: RichSegment[];
  } | null>(null);

  useEffect(() => {
    if (!isPaneIsolated || !paneComposerDraftKey) {
      paneDraftFlushSnapshotRef.current = null;
      return;
    }
    paneDraftFlushSnapshotRef.current = {
      key: paneComposerDraftKey,
      localFilePaths: composerLocalFileAttachments.map((item) => item.path),
      segments: composerSegments,
    };
  }, [composerLocalFileAttachments, composerSegments, isPaneIsolated, paneComposerDraftKey]);

  useEffect(() => {
    if (!isPaneIsolated || !paneComposerDraftKey) {
      panePendingDraftPersistRef.current = null;
      return;
    }
    const persist = () => {
      panePendingDraftPersistRef.current = null;
      writeComposerDraft(paneComposerDraftKey, {
        localFilePaths: composerLocalFileAttachments.map((item) => item.path),
        segments: composerSegments,
      });
    };
    panePendingDraftPersistRef.current = persist;
    const timeout = window.setTimeout(persist, PANE_COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
    return () => window.clearTimeout(timeout);
  }, [composerLocalFileAttachments, composerSegments, isPaneIsolated, paneComposerDraftKey]);

  useEffect(() => {
    const flushKey = paneComposerDraftKey;
    return () => {
      if (!flushKey) {
        return;
      }
      panePendingDraftPersistRef.current?.();
      const flushSnapshot = paneDraftFlushSnapshotRef.current;
      if (!flushSnapshot || flushSnapshot.key !== flushKey) {
        return;
      }
      writeComposerDraft(flushKey, {
        localFilePaths: flushSnapshot.localFilePaths,
        segments: flushSnapshot.segments,
      });
    };
  }, [paneComposerDraftKey]);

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
