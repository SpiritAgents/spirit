import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { LexicalEditor } from "lexical";

import type { BrowserElementAttachment } from "./browser-element-attachment.js";
import {
  caretAtEnd,
  caretToPlainTextOffset,
  emptySegments,
  isLiteralComposerDraft,
  mergeAdjacentTextSegments,
  segmentsEqual,
  segmentsToAttachments,
  type RichSegment,
  type SegmentCaret,
} from "./composer-segment-model.js";
import { editorStateToRichSegments, richSegmentsToEditorState } from "./lexical/bridge/index.js";
import { lexicalSelectionToSegmentCaret, segmentCaretToLexicalSelection } from "./lexical/caret.js";
import { composerHostSyncTagsForEditor, isComposerEditorFocused } from "./lexical/host-sync.js";
import type { ComposerCommitSegments } from "./use-composer-keydown-command.js";

export interface UseComposerSegmentSyncOptions {
  editor: LexicalEditor;
  controlledSegments: readonly RichSegment[];
  skipEditorSyncRef: RefObject<boolean>;
  isComposingRef: RefObject<boolean>;
  onSegmentsChange: (segments: RichSegment[]) => void;
  onElementAttachmentsChange: (attachments: BrowserElementAttachment[]) => void;
  onSegmentsCommit?: () => void;
  onSelectionChange?: (selectionStart: number | null) => void;
}

export interface ComposerSegmentSyncState {
  segments: RichSegment[];
  segmentsRef: RefObject<RichSegment[]>;
  reportSelectionChange: () => void;
  getInsertionCaret: () => SegmentCaret;
  commitSegments: ComposerCommitSegments;
  applySegments: (
    next: RichSegment[],
    caret?: SegmentCaret | null,
    notifyParent?: boolean,
    preserveFocusAndScroll?: boolean,
  ) => void;
  handleEditorChange: (changedEditor: LexicalEditor) => void;
}

export function useComposerSegmentSync(
  options: UseComposerSegmentSyncOptions,
): ComposerSegmentSyncState {
  const {
    editor,
    controlledSegments,
    skipEditorSyncRef,
    isComposingRef,
    onSegmentsChange,
    onElementAttachmentsChange,
    onSegmentsCommit,
    onSelectionChange,
  } = options;

  const [segments, setSegments] = useState<RichSegment[]>(() => {
    return controlledSegments.length
      ? mergeAdjacentTextSegments([...controlledSegments])
      : emptySegments();
  });

  const segmentsRef = useRef(segments);
  useLayoutEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);
  const lastSyncedToParentSegmentsRef = useRef<RichSegment[] | null>([...controlledSegments]);
  const skipExternalSegmentsSyncRef = useRef(false);
  const onSegmentsChangeRef = useRef(onSegmentsChange);
  const onElementAttachmentsChangeRef = useRef(onElementAttachmentsChange);
  const onSegmentsCommitRef = useRef(onSegmentsCommit);
  const onSelectionChangeRef = useRef(onSelectionChange);
  useLayoutEffect(() => {
    onSegmentsChangeRef.current = onSegmentsChange;
    onElementAttachmentsChangeRef.current = onElementAttachmentsChange;
    onSegmentsCommitRef.current = onSegmentsCommit;
    onSelectionChangeRef.current = onSelectionChange;
  }, [onElementAttachmentsChange, onSegmentsChange, onSegmentsCommit, onSelectionChange]);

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
          segmentCaretToLexicalSelection(editor, next, caret, tag ? { tag } : undefined);
        }
      } finally {
        skipEditorSyncRef.current = false;
      }
    },
    [editor, skipEditorSyncRef],
  );

  // Sidebar drags can move focus through several editors before the drop. Keep
  // the segment position since chips can share a plain-text offset.
  const lastCaretRef = useRef<SegmentCaret | null>(null);
  const getInsertionCaret = useCallback(() => {
    const current = segmentsRef.current;
    return (
      lexicalSelectionToSegmentCaret(editor, current) ?? lastCaretRef.current ?? caretAtEnd(current)
    );
  }, [editor]);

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
    lastCaretRef.current = caret;
    report(caretToPlainTextOffset(segmentsRef.current, caret));
  }, [editor]);

  const notifyParents = useCallback((next: RichSegment[]) => {
    lastSyncedToParentSegmentsRef.current = next;
    skipExternalSegmentsSyncRef.current = true;
    onSegmentsChangeRef.current(next);
    onElementAttachmentsChangeRef.current(segmentsToAttachments(next));
  }, []);

  const writeSegments = useCallback<ComposerCommitSegments>(
    (merged, caret, commitOptions) => {
      segmentsRef.current = merged;
      setSegments(merged);
      onSegmentsCommitRef.current?.();
      if (commitOptions?.notifyParent !== false) {
        notifyParents(merged);
      }
      if (commitOptions?.pushEditor !== false) {
        lastCaretRef.current = caret ?? null;
        pushSegmentsToEditor(merged, caret ?? null, {
          preserveFocusAndScroll: commitOptions?.preserveFocusAndScroll === true,
        });
        if (!commitOptions?.preserveFocusAndScroll || isComposerEditorFocused(editor)) {
          reportSelectionChange();
        }
      }
    },
    [editor, notifyParents, pushSegmentsToEditor, reportSelectionChange],
  );

  const commitSegments = useCallback<ComposerCommitSegments>(
    (next, caret, commitOptions) => {
      const merged = mergeAdjacentTextSegments(next);
      const current = segmentsRef.current;
      // Lexical rebuilds text nodes on edits. Preserve literal submission until
      // the user clears the draft, replaces it, or explicitly picks a command.
      if (!commitOptions?.finalizeSlashCommand && isLiteralComposerDraft(current)) {
        const text = merged.find((segment) => segment.kind === "text");
        if (text?.value) text.literal = true;
      }
      if (commitOptions?.pushEditor === false && segmentsEqual(merged, current)) return;
      writeSegments(merged, caret, commitOptions);
    },
    [writeSegments],
  );

  const applySegments = useCallback(
    (
      next: RichSegment[],
      caret?: SegmentCaret | null,
      notifyParent = true,
      preserveFocusAndScroll = false,
    ) => {
      const merged = mergeAdjacentTextSegments(next);
      writeSegments(merged, caret ?? caretAtEnd(merged), {
        notifyParent,
        preserveFocusAndScroll,
      });
    },
    [writeSegments],
  );

  const applySegmentsRef = useRef(applySegments);
  useLayoutEffect(() => {
    applySegmentsRef.current = applySegments;
  }, [applySegments]);

  useLayoutEffect(() => {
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
    // Sync React segment state before paint so placeholder/empty UI matches controlledSegments on
    // the first frame, while deferring Lexical's decorator flushSync to a pre-paint microtask.
    segmentsRef.current = merged;
    setSegments(merged);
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
      commitSegments(editorStateToRichSegments(changedEditor), null, { pushEditor: false });
    },
    [commitSegments, isComposingRef, skipEditorSyncRef],
  );

  return {
    segments,
    segmentsRef,
    reportSelectionChange,
    getInsertionCaret,
    commitSegments,
    applySegments,
    handleEditorChange,
  };
}
