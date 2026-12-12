import { useCallback, useEffect, type MutableRefObject } from "react";

import { useConversationSplit } from "@/contexts/conversation-split-context";
import { useConversationSessionFocusComposer } from "@/hooks/useConversationSessionFocusComposer";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";

export type ConversationSessionFocusComposerBridgeProps = {
  sessionId: string;
  surfaceActive: boolean;
  ready: boolean;
  focusRequestId?: number;
  composerAutomationApiRef?: MutableRefObject<FocusedPaneComposerControls | null>;
};

/** Routes session-focus and automation seeding to the focused pane composer. */
export function ConversationSessionFocusComposerBridge({
  sessionId,
  surfaceActive,
  ready,
  focusRequestId,
  composerAutomationApiRef,
}: ConversationSessionFocusComposerBridgeProps) {
  const { getFocusedPaneComposerControls, layoutNavigationPending } = useConversationSplit();
  const focusComposer = useCallback(() => {
    // Read at call time. Split layout stays mounted across settings, and the
    // pane that was focused before leaving is still the one that should receive the caret.
    return getFocusedPaneComposerControls()?.focusComposer() ?? false;
  }, [getFocusedPaneComposerControls]);

  useEffect(() => {
    if (!composerAutomationApiRef) {
      return;
    }
    composerAutomationApiRef.current = {
      focusComposer: () => getFocusedPaneComposerControls()?.focusComposer() ?? false,
      setComposerText: (text) => getFocusedPaneComposerControls()?.setComposerText(text),
      setSlashSelectedIndex: (index) =>
        getFocusedPaneComposerControls()?.setSlashSelectedIndex(index),
      prefillSkillChip: (skillName) =>
        getFocusedPaneComposerControls()?.prefillSkillChip(skillName),
    };
  }, [composerAutomationApiRef, getFocusedPaneComposerControls]);

  useConversationSessionFocusComposer({
    sessionId,
    focusComposer,
    surfaceActive,
    ready: ready && !layoutNavigationPending,
    focusRequestId,
  });

  return null;
}
