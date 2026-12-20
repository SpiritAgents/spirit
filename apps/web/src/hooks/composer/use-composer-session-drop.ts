import type { DragEvent, RefObject } from "react";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
import type { BoundComposerDockBindings } from "@/components/conversation/bound-composer-surface";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import { hasSidebarSessionDragData } from "@/lib/sidebar-session-drag";

export function useComposerSessionDrop(
  inputRef: RefObject<ComposerRichInputHandle | null>,
  targetSessionId: string | undefined,
  dock: Pick<BoundComposerDockBindings, "onComposerDragOver" | "onComposerDrop"> | null,
  onPaneFocus?: () => void,
) {
  const split = useOptionalConversationSplit();
  const reference = split?.draggedSessionReference;
  if (!dock || !split || !reference || reference.sessionId === targetSessionId) {
    return null;
  }

  return {
    onComposerDragOver(event: DragEvent<HTMLElement>) {
      if (!hasSidebarSessionDragData(event.dataTransfer)) {
        return dock.onComposerDragOver(event);
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      split.setPaneDropTarget(null);
    },
    onComposerDrop(event: DragEvent<HTMLElement>) {
      if (!hasSidebarSessionDragData(event.dataTransfer)) {
        return dock.onComposerDrop(event);
      }
      event.preventDefault();
      event.stopPropagation();
      split.clearSidebarSessionDrag();
      // The previously focused pane can still own the shared input handle.
      inputRef.current?.insertSessionReference(reference);
      inputRef.current?.focus();
      onPaneFocus?.();
    },
  };
}
