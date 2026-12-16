import { useEffect, useLayoutEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";

import type { DesktopAgentMode } from "../../agent-mode.js";
import {
  hasLoopSegment,
  insertLoopSegment,
  removeLoopSegment,
} from "../../composer-loop-segments.js";
import {
  mergeAdjacentTextSegments,
  segmentsEqual,
  type RichSegment,
} from "../../composer-segment-model.js";
import { editorStateToRichSegments } from "../bridge/editor-to-rich-segments.js";
import { richSegmentsToEditorState } from "../bridge/rich-segments-to-editor.js";
import { normalizeComposerSegmentsPolicy } from "../composer-lexical-policy.js";
import { composerHostSyncTagsForEditor } from "../host-sync.js";

type LoopChipPluginProps = {
  loopEnabled: boolean;
  agentMode: DesktopAgentMode;
  agentModeChipDismissed: boolean;
  skipEditorSyncRef: React.MutableRefObject<boolean>;
  onSegmentsNormalized(segments: RichSegment[]): void;
  onLoopEnabledChange?(enabled: boolean): void;
};

export function LoopChipPlugin({
  loopEnabled,
  agentMode,
  agentModeChipDismissed,
  skipEditorSyncRef,
  onSegmentsNormalized,
  onLoopEnabledChange,
}: LoopChipPluginProps) {
  const [editor] = useLexicalComposerContext();
  const prevLoopEnabledRef = useRef(false);
  const latestRef = useRef({
    agentMode,
    agentModeChipDismissed,
    onSegmentsNormalized,
    onLoopEnabledChange,
  });

  useLayoutEffect(() => {
    latestRef.current = {
      agentMode,
      agentModeChipDismissed,
      onSegmentsNormalized,
      onLoopEnabledChange,
    };
  }, [agentMode, agentModeChipDismissed, onLoopEnabledChange, onSegmentsNormalized]);

  useEffect(() => {
    const prev = prevLoopEnabledRef.current;
    prevLoopEnabledRef.current = loopEnabled;

    const raw = editorStateToRichSegments(editor);

    if (!loopEnabled) {
      if (!prev || !hasLoopSegment(raw)) {
        return;
      }
      let cancelled = false;
      let applied = false;
      // Defer the editor write out of the effect window: with chip decorators the update
      // makes @lexical/react flushSync synchronously, which React dev-mode flags in effects.
      queueMicrotask(() => {
        if (cancelled) {
          return;
        }
        applied = true;
        const currentRaw = editorStateToRichSegments(editor);
        if (!hasLoopSegment(currentRaw)) {
          return;
        }
        const stripped = normalizeComposerSegmentsPolicy(removeLoopSegment(currentRaw), {
          agentMode: latestRef.current.agentMode,
          agentModeChipDismissed: latestRef.current.agentModeChipDismissed,
        });
        skipEditorSyncRef.current = true;
        try {
          richSegmentsToEditorState(stripped, editor, {
            tag: composerHostSyncTagsForEditor(editor),
          });
        } finally {
          skipEditorSyncRef.current = false;
        }
        latestRef.current.onSegmentsNormalized(stripped);
        latestRef.current.onLoopEnabledChange?.(false);
      });
      return () => {
        cancelled = true;
        if (!applied) {
          prevLoopEnabledRef.current = prev;
        }
      };
    }

    if (prev || hasLoopSegment(raw)) {
      return;
    }

    const { segments: inserted } = insertLoopSegment(mergeAdjacentTextSegments(raw));
    const initialNext = normalizeComposerSegmentsPolicy(inserted, {
      agentMode: latestRef.current.agentMode,
      agentModeChipDismissed: latestRef.current.agentModeChipDismissed,
    });
    if (segmentsEqual(initialNext, raw)) {
      return;
    }

    let cancelled = false;
    let applied = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      applied = true;
      const currentRaw = editorStateToRichSegments(editor);
      if (hasLoopSegment(currentRaw)) {
        return;
      }
      const { segments: currentInserted } = insertLoopSegment(
        mergeAdjacentTextSegments(currentRaw),
      );
      const next = normalizeComposerSegmentsPolicy(currentInserted, {
        agentMode: latestRef.current.agentMode,
        agentModeChipDismissed: latestRef.current.agentModeChipDismissed,
      });
      if (segmentsEqual(next, currentRaw)) {
        return;
      }
      skipEditorSyncRef.current = true;
      try {
        richSegmentsToEditorState(next, editor, { tag: composerHostSyncTagsForEditor(editor) });
      } finally {
        skipEditorSyncRef.current = false;
      }
      latestRef.current.onSegmentsNormalized(next);
    });
    return () => {
      cancelled = true;
      if (!applied) {
        prevLoopEnabledRef.current = prev;
      }
    };
  }, [editor, loopEnabled, skipEditorSyncRef]);

  return null;
}
