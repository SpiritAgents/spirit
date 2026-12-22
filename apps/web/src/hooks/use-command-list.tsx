import { useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import type { Command } from "@spiritagent/ui/command";
import { useVirtualCommandList } from "@spiritagent/ui/hooks/use-virtual-list";
import { observeListWheelHover } from "@spiritagent/ui/rendering/list-wheel-hover";

type Entry = { value: string; label: string; disabled?: boolean; detail?: string };
const EMPTY: never[] = [];
function estimateCommand(item: Entry) {
  return item.detail?.trim() ? 48 : 35;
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
              ref={measureRow(index)}
            >
              {render(items[index], index)}
            </div>
          ))}
        </div>
      );
    },
  };
}
