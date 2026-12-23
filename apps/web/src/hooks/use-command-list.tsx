import { useLayoutEffect, useMemo, type ComponentProps, type ReactNode } from "react";
import { cn } from "@spiritagent/ui/cn";
import { type Command, commandGroupLabelClassName } from "@spiritagent/ui/command";
import { useVirtualCommandList } from "@spiritagent/ui/hooks/use-virtual-list";
import { observeListWheelHover } from "@spiritagent/ui/rendering/list-wheel-hover";

type Entry = {
  value: string;
  label: string;
  disabled?: boolean;
  detail?: string;
  heading?: string;
};
const EMPTY: never[] = [];
function estimateCommand(item: Entry) {
  return (item.detail?.trim() ? 48 : 35) + (item.heading ? 32 : 0);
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
  const groups = useMemo(
    () => items?.flatMap(({ heading }, index) => (heading ? [{ heading, index }] : [])) ?? [],
    [items],
  );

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
      // Measure each heading with its first result so it never becomes a keyboard stop.
      const renderRow = ({ key, index, start }: (typeof rows)[number]) => (
        <div
          key={key}
          className="absolute inset-x-0"
          style={{ top: start }}
          ref={measureRow(index)}
        >
          {items[index].heading && (
            <div aria-hidden className={cn(commandGroupLabelClassName, "pt-2")}>
              {items[index].heading}
            </div>
          )}
          {render(items[index], index)}
        </div>
      );
      return (
        <div className="relative" style={{ height: virtualizer.size() }}>
          {groups.length
            ? groups.map(({ heading, index }, i) => (
                <div key={heading} role="group" aria-label={heading}>
                  {rows
                    .filter(
                      (row) =>
                        row.index >= index && row.index < (groups[i + 1]?.index ?? items.length),
                    )
                    .map(renderRow)}
                </div>
              ))
            : rows.map(renderRow)}
        </div>
      );
    },
  };
}
