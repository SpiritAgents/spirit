import { useCallback } from "react";
import { defaultRangeExtractor, type Range, type Virtualizer } from "@tanstack/react-virtual";

// Keep both the group and its target mounted until quote navigation has finished.
export function rangeWithQuote(index: number | undefined) {
  if (index === undefined) return defaultRangeExtractor;
  return (range: Range) => {
    const indices = defaultRangeExtractor(range);
    if (index < indices[0]!) indices.unshift(index);
    else if (index > indices[indices.length - 1]!) indices.push(index);
    return indices;
  };
}

export function useMeasureConversationRow(virtualizer: Virtualizer<HTMLElement, Element>) {
  return useCallback(
    (element: HTMLDivElement | null) => {
      virtualizer.measureElement(element);
      // Virtual-core defers new measurements during scroll. Read once on mount
      // so the first paint already compensates for rows above the viewport.
      if (!element || !virtualizer.isScrolling) return;
      const index = virtualizer.indexFromElement(element);
      if (index >= 0 && !virtualizer.itemSizeCache.has(virtualizer.options.getItemKey(index))) {
        virtualizer.resizeItem(index, element.offsetHeight);
      }
    },
    [virtualizer],
  );
}
