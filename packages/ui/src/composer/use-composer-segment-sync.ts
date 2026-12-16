import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { LexicalEditor } from "lexical";

import type { DesktopAgentMode } from "./agent-mode.js";
import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  applyAgentModeChipPolicy,
  shouldPinAgentModeChip,
  type AgentModeChipPolicy,
} from "./composer-agent-mode-policy.js";
import { hasAgentModeSegment, isAgentModeChipKind } from "./composer-agent-mode-segments.js";
import { normalizeCaretForComposer } from "./composer-caret-normalize.js";
import { ensureLoopPinned, hasLoopSegment, insertLoopSegment } from "./composer-loop-segments.js";
import {
  caretAtEnd,
  caretToPlainTextOffset,
  emptySegments,
  mergeAdjacentTextSegments,
  segmentsEqual,
  segmentsToAttachments,
  type RichSegment,
  type SegmentCaret,
} from "./composer-segment-model.js";
import { editorStateToRichSegments, richSegmentsToEditorState } from "./lexical/bridge/index.js";
import { lexicalSelectionToSegmentCaret, segmentCaretToLexicalSelection } from "./lexical/caret.js";
import { normalizeComposerSegmentsPolicy } from "./lexical/composer-lexical-policy.js";
import { composerHostSyncTagsForEditor, isComposerEditorFocused } from "./lexical/host-sync.js";
import type { ComposerCommitSegments } from "./use-composer-keydown-command.js";

export interface UseComposerSegmentSyncOptions {
  editor: LexicalEditor;
  controlledSegments: readonly RichSegment[];
  loopEnabled: boolean;
  agentMode: DesktopAgentMode;
  agentModeChipDismissed: boolean;
  skipEditorSyncRef: RefObject<boolean>;
  isComposingRef: RefObject<boolean>;
  onSegmentsChange: (segments: RichSegment[]) => void;
  onElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  onSegmentsCommit?: () => void;
  onLoopEnabledChange?: (enabled: boolean) => void;
  onAgentModeChange?: (mode: DesktopAgentMode) => void;
  onSelectionChange?: (selectionStart: number | null) => void;
  onAgentModeChipDismissChange?: (dismissed: boolean) => void;
}

export interface ComposerSegmentSyncState {
  segments: RichSegment[];
  segmentsRef: RefObject<RichSegment[]>;
  skipExternalSegmentsSyncRef: RefObject<boolean>;
  loopEnabledRef: RefObject<boolean>;
  agentModeRef: RefObject<DesktopAgentMode>;
  hadLoopRef: RefObject<boolean>;
  hadAgentModeRef: RefObject<boolean>;
  agentModeChipDismissedRef: RefObject<boolean>;
  onLoopEnabledChangeRef: RefObject<((enabled: boolean) => void) | undefined>;
  onAgentModeChangeRef: RefObject<((mode: DesktopAgentMode) => void) | undefined>;
  onAgentModeChipDismissChangeRef: RefObject<((dismissed: boolean) => void) | undefined>;
  applyComposerPolicy: (next: RichSegment[]) => RichSegment[];
  reportSelectionChange: () => void;
  commitSegments: ComposerCommitSegments;
  applySegments: (
    next: RichSegment[],
    caret?: SegmentCaret | null,
    notifyParent?: boolean,
    preserveFocusAndScroll?: boolean,
  ) => void;
  handleSegmentsNormalized: (next: RichSegment[]) => void;
  handleEditorChange: (changedEditor: LexicalEditor) => void;
  restoreNormalizedCaret: () => void;
}

export function useComposerSegmentSync(
  options: UseComposerSegmentSyncOptions,
): ComposerSegmentSyncState {
  const {
    editor,
    controlledSegments,
    loopEnabled,
    agentMode,
    agentModeChipDismissed,
    skipEditorSyncRef,
    isComposingRef,
    onSegmentsChange,
    onElementAttachmentsChange,
    onSegmentsCommit,
    onLoopEnabledChange,
    onAgentModeChange,
    onSelectionChange,
    onAgentModeChipDismissChange,
  } = options;

  const [segments, setSegments] = useState<RichSegment[]>(() => {
    const base = controlledSegments.length
      ? ensureLoopPinned(mergeAdjacentTextSegments([...controlledSegments]))
      : loopEnabled
        ? insertLoopSegment(emptySegments()).segments
        : emptySegments();
    return applyAgentModeChipPolicy(base, {
      hostMode: agentMode,
      dismissed: agentModeChipDismissed,
    });
  });

  const segmentsRef = useRef(segments);
  useLayoutEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);
  const pendingCaretRef = useRef<SegmentCaret | null>(null);
  const lastSyncedToParentSegmentsRef = useRef<RichSegment[] | null>([...controlledSegments]);
  const skipExternalSegmentsSyncRef = useRef(false);
  const onSegmentsChangeRef = useRef(onSegmentsChange);
  const onElementAttachmentsChangeRef = useRef(onElementAttachmentsChange);
  const onLoopEnabledChangeRef = useRef(onLoopEnabledChange);
  const onAgentModeChangeRef = useRef(onAgentModeChange);
  const onSegmentsCommitRef = useRef(onSegmentsCommit);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const loopEnabledRef = useRef(loopEnabled);
  const agentModeRef = useRef(agentMode);
  const hadLoopRef = useRef(hasLoopSegment(segments));
  const hadAgentModeRef = useRef(isAgentModeChipKind(agentMode));
  const agentModeChipDismissedRef = useRef(agentModeChipDismissed);
  const onAgentModeChipDismissChangeRef = useRef(onAgentModeChipDismissChange);

  useLayoutEffect(() => {
    agentModeChipDismissedRef.current = agentModeChipDismissed;
  }, [agentModeChipDismissed]);

  useLayoutEffect(() => {
    loopEnabledRef.current = loopEnabled;
  }, [loopEnabled]);

  useLayoutEffect(() => {
    agentModeRef.current = agentMode;
  }, [agentMode]);

  useLayoutEffect(() => {
    onSegmentsChangeRef.current = onSegmentsChange;
    onElementAttachmentsChangeRef.current = onElementAttachmentsChange;
    onAgentModeChipDismissChangeRef.current = onAgentModeChipDismissChange;
    onLoopEnabledChangeRef.current = onLoopEnabledChange;
    onAgentModeChangeRef.current = onAgentModeChange;
    onSegmentsCommitRef.current = onSegmentsCommit;
    onSelectionChangeRef.current = onSelectionChange;
  }, [
    onAgentModeChange,
    onAgentModeChipDismissChange,
    onElementAttachmentsChange,
    onLoopEnabledChange,
    onSegmentsChange,
    onSegmentsCommit,
    onSelectionChange,
  ]);

  const syncLoopEnabledFromSegments = useCallback((next: RichSegment[]) => {
    const hasLoop = hasLoopSegment(next);
    if (hasLoop === hadLoopRef.current) {
      return;
    }
    if (!hasLoop && loopEnabledRef.current) {
      return;
    }
    hadLoopRef.current = hasLoop;
    onLoopEnabledChangeRef.current?.(hasLoop);
  }, []);

  const syncAgentModeFromSegments = useCallback((next: RichSegment[]) => {
    const mode = agentModeRef.current;
    const hasChip = hasAgentModeSegment(next);
    if (isAgentModeChipKind(mode)) {
      if (hasChip) {
        hadAgentModeRef.current = true;
        return;
      }
      hadAgentModeRef.current = false;
      onAgentModeChangeRef.current?.("agent");
      return;
    }
    if (!hasChip && hadAgentModeRef.current) {
      hadAgentModeRef.current = false;
      onAgentModeChangeRef.current?.("agent");
    }
  }, []);

  const chipPolicy = useCallback((): AgentModeChipPolicy => {
    return {
      hostMode: agentModeRef.current,
      dismissed: agentModeChipDismissedRef.current,
    };
  }, []);

  const applyComposerPolicy = useCallback(
    (next: RichSegment[]): RichSegment[] =>
      normalizeComposerSegmentsPolicy(next, {
        agentMode: agentModeRef.current,
        agentModeChipDismissed: agentModeChipDismissedRef.current,
      }),
    [],
  );

  const pushSegmentsToEditor = useCallback(
    (
      next: RichSegment[],
      caret: SegmentCaret | null,
      pushOptions?: { preserveFocusAndScroll?: boolean },
    ) => {
      skipEditorSyncRef.current = true;
      try {
        // Host-driven syncs (mount hydrate, controlled-segment updates) must not steal focus or
        // DOM selection: unfocused editors skip DOM selection updates entirely so Chromium never
        // moves activeElement or the OS IME composition anchor into a background editor.
        const tag = pushOptions?.preserveFocusAndScroll
          ? composerHostSyncTagsForEditor(editor)
          : undefined;
        richSegmentsToEditorState(next, editor, tag ? { tag } : undefined);
        if (caret) {
          segmentCaretToLexicalSelection(
            editor,
            next,
            normalizeCaretForComposer(next, caret),
            tag ? { tag } : undefined,
          );
        }
      } finally {
        skipEditorSyncRef.current = false;
      }
    },
    [editor, skipEditorSyncRef],
  );

  const reportSelectionChange = useCallback(() => {
    const report = onSelectionChangeRef.current;
    if (!report) {
      return;
    }
    const caret = lexicalSelectionToSegmentCaret(editor, segmentsRef.current);
    if (!caret) {
      report(null);
      return;
    }
    report(caretToPlainTextOffset(segmentsRef.current, caret));
  }, [editor]);

  const notifyParents = useCallback((next: RichSegment[]) => {
    lastSyncedToParentSegmentsRef.current = next;
    skipExternalSegmentsSyncRef.current = true;
    onSegmentsChangeRef.current(next);
    onElementAttachmentsChangeRef.current(segmentsToAttachments(next));
  }, []);

  const commitSegments = useCallback<ComposerCommitSegments>(
    (next, caret, commitOptions) => {
      const merged = applyComposerPolicy(next);
      let resolvedCaret = caret ?? null;
      if (
        hasLoopSegment(merged) ||
        (shouldPinAgentModeChip(chipPolicy()) && hasAgentModeSegment(merged))
      ) {
        resolvedCaret = normalizeCaretForComposer(merged, resolvedCaret);
      }
      segmentsRef.current = merged;
      pendingCaretRef.current = resolvedCaret;
      setSegments(merged);
      onSegmentsCommitRef.current?.();
      if (commitOptions?.syncLoop !== false && !loopEnabledRef.current) {
        syncLoopEnabledFromSegments(merged);
      }
      if (commitOptions?.syncAgentMode !== false && !isAgentModeChipKind(agentModeRef.current)) {
        syncAgentModeFromSegments(merged);
      }
      if (commitOptions?.notifyParent !== false) {
        notifyParents(merged);
      }
      if (commitOptions?.pushEditor !== false) {
        pushSegmentsToEditor(merged, resolvedCaret, {
          preserveFocusAndScroll: commitOptions?.preserveFocusAndScroll === true,
        });
        pendingCaretRef.current = null;
        if (!commitOptions?.preserveFocusAndScroll || isComposerEditorFocused(editor)) {
          reportSelectionChange();
        }
      }
    },
    [
      applyComposerPolicy,
      chipPolicy,
      editor,
      notifyParents,
      pushSegmentsToEditor,
      reportSelectionChange,
      syncAgentModeFromSegments,
      syncLoopEnabledFromSegments,
    ],
  );

  const handleSegmentsNormalized = useCallback(
    (next: RichSegment[]) => {
      commitSegments(next, lexicalSelectionToSegmentCaret(editor, segmentsRef.current), {
        pushEditor: false,
        syncLoop: false,
        syncAgentMode: false,
      });
    },
    [commitSegments, editor],
  );

  const applySegments = useCallback(
    (
      next: RichSegment[],
      caret?: SegmentCaret | null,
      notifyParent = true,
      preserveFocusAndScroll = false,
    ) => {
      commitSegments(next, caret ?? caretAtEnd(mergeAdjacentTextSegments(next)), {
        notifyParent,
        preserveFocusAndScroll,
      });
    },
    [commitSegments],
  );

  const applySegmentsRef = useRef(applySegments);
  useLayoutEffect(() => {
    applySegmentsRef.current = applySegments;
  }, [applySegments]);

  useEffect(() => {
    if (skipExternalSegmentsSyncRef.current) {
      const expected = lastSyncedToParentSegmentsRef.current;
      if (expected !== null && segmentsEqual([...controlledSegments], expected)) {
        skipExternalSegmentsSyncRef.current = false;
        return;
      }
      skipExternalSegmentsSyncRef.current = false;
    }
    const merged = mergeAdjacentTextSegments([...controlledSegments]);
    if (segmentsEqual(merged, segmentsRef.current)) {
      return;
    }
    // Defer out of the React effect window: with chip decorators, the editor update makes
    // @lexical/react flushSync synchronously, and React dev-mode warns about flushSync inside
    // an effect ("1 Issue" badge in dev overlays). A microtask keeps the same paint frame.
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        applySegmentsRef.current(merged, caretAtEnd(merged), false, true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [controlledSegments]);

  const handleEditorChange = useCallback(
    (changedEditor: LexicalEditor) => {
      if (skipEditorSyncRef.current || isComposingRef.current) {
        return;
      }
      const raw = editorStateToRichSegments(changedEditor);
      const caret = lexicalSelectionToSegmentCaret(changedEditor, segmentsRef.current);
      const policyApplied = applyComposerPolicy(raw);
      const needsEditorPush = !segmentsEqual(policyApplied, raw);
      commitSegments(policyApplied, caret, { pushEditor: needsEditorPush });
    },
    [applyComposerPolicy, commitSegments, isComposingRef, skipEditorSyncRef],
  );

  const restoreNormalizedCaret = useCallback(() => {
    const raw = lexicalSelectionToSegmentCaret(editor, segmentsRef.current);
    if (!raw) {
      return;
    }
    const caret = normalizeCaretForComposer(segmentsRef.current, raw);
    if (caret.segmentIndex === raw.segmentIndex && caret.offset === raw.offset) {
      return;
    }
    segmentCaretToLexicalSelection(editor, segmentsRef.current, caret);
    reportSelectionChange();
  }, [editor, reportSelectionChange]);

  return {
    segments,
    segmentsRef,
    skipExternalSegmentsSyncRef,
    loopEnabledRef,
    agentModeRef,
    hadLoopRef,
    hadAgentModeRef,
    agentModeChipDismissedRef,
    onLoopEnabledChangeRef,
    onAgentModeChangeRef,
    onAgentModeChipDismissChangeRef,
    applyComposerPolicy,
    reportSelectionChange,
    commitSegments,
    applySegments,
    handleSegmentsNormalized,
    handleEditorChange,
    restoreNormalizedCaret,
  };
}
