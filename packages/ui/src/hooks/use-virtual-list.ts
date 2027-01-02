import { createVirtualizer } from "@ui-sdk/core";
import {
  createCommandController,
  type CommandController,
  type CommandValueChangeDetails,
} from "@ui-sdk/core/command";
import {
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type RefCallback,
} from "react";

import { cancelClippedHover, observeListWheelHover } from "../rendering/list-wheel-hover.js";

type Entry = { value: string };
type Estimate<T> = (item: T, index: number) => number;

// A result can gain or lose a heading or a detail line across refreshes.
// Keep its selection by value, but only reuse measurements of the same layout.
function rowKey<T extends Entry>(item: T, index: number, estimate: Estimate<T>) {
  return `${estimate(item, index)}:${item.value}`;
}

function findActive<T extends Entry>(items: readonly T[], index: number, value: string) {
  if (items[index]?.value === value) return index;
  return items.findIndex((item) => item.value === value);
}

function createList<T extends Entry>(
  items: readonly T[],
  estimate: Estimate<T>,
  scrollMargin: number,
) {
  let active = 0;
  let query: string | undefined;
  let reveal: "none" | "if-visible" | "pending" = "none";
  const virtualizer = createVirtualizer({
    count: () => items.length,
    key: (index) => rowKey(items[index], index, estimate),
    estimate: (index) => estimate(items[index], index),
    get scrollMargin() {
      return scrollMargin;
    },
    keep: () => [active],
  });
  function activeBounds() {
    const row = virtualizer.items().find((row) => row.index === active);
    if (row) return { start: row.start + scrollMargin, size: row.size };
  }
  // Reattaching a ref measures immediately, which can itself trigger another
  // render. Only retain callbacks for rows that are actually mounted.
  const attached = new Map<number, RefCallback<HTMLElement>>();
  function measureRow(index: number): RefCallback<HTMLElement> {
    const existing = attached.get(index);
    if (existing) return existing;
    const attach = (node: HTMLElement | null) => {
      if (!node) return;
      attached.set(index, attach);
      const unmeasure = virtualizer.measure(index, node);
      return () => {
        attached.delete(index);
        unmeasure();
      };
    };
    return attach;
  }
  return {
    virtualizer,
    measureRow,
    update(
      next: readonly T[],
      nextEstimate: typeof estimate,
      margin: number,
      viewport: HTMLElement | null,
      command?: CommandController,
    ) {
      // Command settles its highlight in the child's layout effect, sometimes
      // without firing onValueChange (e.g. when async results arrive).
      const previous = items[active]?.value;
      const value = command ? command.getValue() : previous;
      const nextQuery = command?.getQuery();
      const newHighlight = command && (nextQuery !== query || value !== (previous ?? null));
      if (!newHighlight && items === next && estimate === nextEstimate && scrollMargin === margin)
        return;

      const before = reveal === "if-visible" && !newHighlight ? activeBounds() : undefined;
      if (value === null) active = -1;
      else if (value !== undefined) active = findActive(next, active, value);
      query = nextQuery;
      items = next;
      estimate = nextEstimate;
      scrollMargin = margin;
      virtualizer.refresh();
      if (active < 0) reveal = "none";
      else if (newHighlight) reveal = "pending";
      else if (
        before &&
        viewport &&
        before.start < viewport.scrollTop + viewport.clientHeight &&
        before.start + before.size > viewport.scrollTop
      ) {
        // Keep a visible keyboard target in view when earlier rows resize,
        // without pulling a user back after they scrolled elsewhere.
        const after = activeBounds();
        if (after && (after.start !== before.start || after.size !== before.size))
          reveal = "pending";
      }
    },
    onRowsCommitted() {
      if (reveal !== "pending") return;
      reveal = "if-visible";
      virtualizer.scrollToIndex(active);
    },
    setActive(
      target: number | { value: string; index: number },
      shouldReveal: boolean,
      align: "auto" | "center" = "auto",
    ) {
      active = typeof target === "number" ? target : findActive(items, target.index, target.value);
      reveal = shouldReveal ? "if-visible" : "none";
      // A pointer highlight must not scroll the list under the pointer.
      if (shouldReveal && active >= 0) virtualizer.scrollToIndex(active, { align });
    },
  };
}

/** Keep the active descendant mounted even when the user scrolls past it. */
export function useVirtualList<T extends Entry>(
  items: readonly T[],
  estimate: Estimate<T>,
  scrollMargin: number,
  command?: CommandController,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [list] = useState(() => createList(items, estimate, scrollMargin));
  const { virtualizer, setActive, measureRow } = list;
  const snapshot = useSyncExternalStore(
    virtualizer.subscribe,
    virtualizer.items,
    virtualizer.items,
  );
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    return virtualizer.connect(element);
  }, [virtualizer]);

  useLayoutEffect(() => {
    const size = virtualizer.size();
    list.update(items, estimate, scrollMargin, viewportRef.current, command);
    // Wait for the new scroll range to commit, even for an append below
    // the viewport that didn't change the virtualizer's visible snapshot.
    if (virtualizer.size() !== size) redraw();
    else list.onRowsCommitted();
  });

  // Until the new data commits, the snapshot still names the old rows.
  const rows = snapshot.filter(
    ({ index, key }) => index < items.length && rowKey(items[index], index, estimate) === key,
  );
  return { viewportRef, virtualizer, rows, setActive, measureRow };
}

/** Pair a prefiltered Command with the virtual rows for its data. */
export function useVirtualCommandList<T extends Entry>(
  items: readonly T[],
  estimate: Estimate<T>,
  scrollMargin: number,
) {
  const [controller] = useState(createCommandController);
  const list = useVirtualList(items, estimate, scrollMargin, controller);

  useLayoutEffect(() => {
    const viewport = list.viewportRef.current;
    if (viewport) return observeListWheelHover(viewport, "[role=option]");
  }, [list.viewportRef]);

  function onValueChange(_: string | null, details: CommandValueChangeDetails) {
    if (cancelClippedHover(details, list.viewportRef.current)) return;
    const { reason, index } = details;
    // Navigation acts on the current rows. Query and data changes can name
    // rows that haven't committed yet, so leave them to the layout effect.
    if (reason === "list-navigation" || reason === "item-hover") {
      list.setActive(index, reason === "list-navigation");
    }
  }
  return { ...list, controller, onValueChange };
}
