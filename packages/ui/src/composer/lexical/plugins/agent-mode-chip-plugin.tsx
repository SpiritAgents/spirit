import { useEffect, useLayoutEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";

import type { DesktopAgentMode } from "../../agent-mode.js";
import { shouldPinAgentModeChip } from "../../composer-agent-mode-policy.js";
import { hasAgentModeSegment, isAgentModeChipKind } from "../../composer-agent-mode-segments.js";
import { segmentsEqual, type RichSegment } from "../../composer-segment-model.js";
import { editorStateToRichSegments } from "../bridge/editor-to-rich-segments.js";
import { richSegmentsToEditorState } from "../bridge/rich-segments-to-editor.js";
import { normalizeComposerSegmentsPolicy } from "../composer-lexical-policy.js";
import { composerHostSyncTagsForEditor } from "../host-sync.js";

type AgentModeChipPluginProps = {
  agentMode: DesktopAgentMode;
  agentModeChipDismissed: boolean;
  segmentsRef: React.MutableRefObject<RichSegment[]>;
  skipEditorSyncRef: React.MutableRefObject<boolean>;
  onSegmentsNormalized(segments: RichSegment[]): void;
  onAgentModeChipDismissChange?(dismissed: boolean): void;
  onAgentModeChange?(mode: DesktopAgentMode): void;
};

export function AgentModeChipPlugin({
  agentMode,
  agentModeChipDismissed,
  segmentsRef,
  skipEditorSyncRef,
  onSegmentsNormalized,
  onAgentModeChipDismissChange,
  onAgentModeChange,
}: AgentModeChipPluginProps) {
  const [editor] = useLexicalComposerContext();
  const prevAgentModeRef = useRef(agentMode);
  const callbacksRef = useRef({
    onSegmentsNormalized,
    onAgentModeChipDismissChange,
    onAgentModeChange,
  });

  useLayoutEffect(() => {
    callbacksRef.current = {
      onSegmentsNormalized,
      onAgentModeChipDismissChange,
      onAgentModeChange,
    };
  }, [onAgentModeChange, onAgentModeChipDismissChange, onSegmentsNormalized]);

  useEffect(() => {
    const prev = prevAgentModeRef.current;
    prevAgentModeRef.current = agentMode;

    if (!isAgentModeChipKind(agentMode)) {
      if (!isAgentModeChipKind(prev) || !hasAgentModeSegment(editorStateToRichSegments(editor))) {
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
        if (!hasAgentModeSegment(currentRaw)) {
          return;
        }
        const next = normalizeComposerSegmentsPolicy(currentRaw, {
          agentMode,
          agentModeChipDismissed: true,
        });
        skipEditorSyncRef.current = true;
        try {
          richSegmentsToEditorState(next, editor, { tag: composerHostSyncTagsForEditor(editor) });
        } finally {
          skipEditorSyncRef.current = false;
        }
        callbacksRef.current.onSegmentsNormalized(next);
        callbacksRef.current.onAgentModeChange?.("agent");
      });
      return () => {
        cancelled = true;
        if (!applied) {
          prevAgentModeRef.current = prev;
        }
      };
    }

    if (!shouldPinAgentModeChip({ hostMode: agentMode, dismissed: agentModeChipDismissed })) {
      return;
    }

    const raw = editorStateToRichSegments(editor);
    const initialNext = normalizeComposerSegmentsPolicy(raw, {
      agentMode,
      agentModeChipDismissed,
    });
    if (segmentsEqual(initialNext, raw)) {
      return;
    }

    const isModeTransition = prev !== agentMode;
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
      const next = normalizeComposerSegmentsPolicy(currentRaw, {
        agentMode,
        agentModeChipDismissed,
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
      if (isModeTransition) {
        callbacksRef.current.onAgentModeChipDismissChange?.(false);
        callbacksRef.current.onSegmentsNormalized(next);
      } else if (!segmentsEqual(next, segmentsRef.current)) {
        callbacksRef.current.onSegmentsNormalized(next);
      }
    });

    return () => {
      cancelled = true;
      if (!applied) {
        prevAgentModeRef.current = prev;
      }
    };
  }, [agentMode, agentModeChipDismissed, editor, segmentsRef, skipEditorSyncRef]);

  return null;
}
