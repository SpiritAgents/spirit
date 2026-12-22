import { useEffect, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { Command } from "@spiritagent/ui/command";
import { useVirtualCommandList } from "@spiritagent/ui/hooks/use-virtual-list";
import { observeListWheelHover } from "@spiritagent/ui/rendering/list-wheel-hover";

type Entry = { value: string; label: string; disabled?: boolean; detail?: string };
const EMPTY: never[] = [];
function estimateCommand(item: Entry) {
  return item.detail?.trim() ? 48 : 35;
}

/** Preserve the outgoing page and give each opening a fresh query and measurement cycle. */
export function useCommandDialogCycle(open: boolean) {
  const [openCycle, setOpenCycle] = useState(open ? 1 : 0);
  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    if (open) setOpenCycle((cycle) => cycle + 1);
  }
  return openCycle;
}

/** File and task results can be long. Keep short, grouped command pages composed. */
export function useCommandList<T extends Entry>(items: T[] | undefined) {
  const {
    viewportRef,
    rows,
    virtualizer,
    controller,
    onValueChange: updateHighlight,
    measureRow,
  } = useVirtualCommandList(items ?? EMPTY, estimateCommand, 4);
  const [settled, setSettled] = useState(false);
  // Read animations after the parent has shown the popover. An initially open
  // dialog has no open-change event, and its scale distorts getBoundingClientRect.
  useEffect(() => {
    const dialog = viewportRef.current?.closest('[role="dialog"]');
    const animations = dialog?.getAnimations?.();
    if (!animations?.length) {
      setSettled(true);
      return;
    }
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (viewportRef.current && dialog?.hasAttribute("data-open")) setSettled(true);
    });
  }, [viewportRef]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) return observeListWheelHover(viewport, "[role=option]");
  }, [viewportRef]);

  const onValueChange: ComponentProps<typeof Command>["onValueChange"] = (value, details) => {
    const { reason, event } = details;
    if (reason === "item-hover" && event?.target instanceof Element) {
      // The SDK reveals every highlighted option. Hovering a clipped edge
      // must not scroll the next row under a stationary pointer.
      const row = event.target.closest('[role="option"]')?.getBoundingClientRect();
      const list = viewportRef.current?.getBoundingClientRect();
      if (row && list && (row.top < list.top || row.bottom > list.bottom)) {
        details.cancel();
        return;
      }
    }
    if (items) updateHighlight(value, details);
  };
  return {
    commandProps: { items, controller, onValueChange },
    listRef: viewportRef,
    renderRows(render: (item: T, index: number) => ReactNode) {
      if (!items?.length) return null;
      return (
        <div className="relative" style={{ height: virtualizer.size() }}>
          {rows.map(({ key, index, start }) => (
            <div
              key={key}
              className="absolute inset-x-0"
              style={{ top: start }}
              ref={settled ? measureRow(index) : undefined}
            >
              {render(items[index], index)}
            </div>
          ))}
        </div>
      );
    },
  };
}
