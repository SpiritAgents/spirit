import { useState } from "react";

/**
 * Keeps visual highlight and keyboard selection synchronized: hovering an item updates the
 * active selection index so Enter/Tab commits the hovered item, while leaving the menu clears
 * the visual highlight until the next pointer or keyboard interaction.
 */
export function useComposerSuggestionMenuHighlight(
  selectedIndex: number,
  itemCount: number,
  onSelectedIndexChange?: (index: number) => void,
) {
  const selectionKey = `${itemCount}:${selectedIndex}`;
  const [pointerHighlight, setPointerHighlight] = useState<{
    selectionKey: string;
    hoveredIndex: number | null;
    dismissed: boolean;
  }>({ selectionKey, hoveredIndex: null, dismissed: false });
  const current =
    pointerHighlight.selectionKey === selectionKey
      ? pointerHighlight
      : { selectionKey, hoveredIndex: null, dismissed: false };

  const highlightedIndex = current.dismissed ? -1 : (current.hoveredIndex ?? selectedIndex);
  const isPointerSelection = current.hoveredIndex !== null && !current.dismissed;

  return {
    highlightedIndex,
    isPointerSelection,
    menuPointerHandlers: {
      onMouseLeave: () => {
        setPointerHighlight({ selectionKey, hoveredIndex: null, dismissed: true });
      },
    },
    getItemPointerHandlers: (index: number) => ({
      onMouseEnter: () => {
        const nextSelectionKey = onSelectedIndexChange ? `${itemCount}:${index}` : selectionKey;
        setPointerHighlight({
          selectionKey: nextSelectionKey,
          hoveredIndex: index,
          dismissed: false,
        });
        if (index !== selectedIndex) {
          onSelectedIndexChange?.(index);
        }
      },
    }),
  };
}
