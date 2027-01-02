import { useMemo, type ReactNode } from "react";
import { cn } from "@spiritagent/ui/cn";
import { commandGroupLabelClassName } from "@spiritagent/ui/command";
import { useVirtualCommandList } from "@spiritagent/ui/hooks/use-virtual-list";

type Entry = {
  value: string;
  label: string;
  disabled?: boolean;
  detail?: string;
  heading?: string;
};
function estimateCommand(item: Entry) {
  return (item.detail?.trim() ? 48 : 35) + (item.heading ? 32 : 0);
}

/** File, thread, and extension results can be long, so only the visible rows render. */
export function useCommandList<T extends Entry>(items: T[]) {
  const { viewportRef, rows, virtualizer, controller, onValueChange, measureRow } =
    useVirtualCommandList(items, estimateCommand, 4);
  const groups = useMemo(() => {
    const headed: { heading?: string; index: number }[] = items.flatMap(({ heading }, index) =>
      heading ? [{ heading, index }] : [],
    );
    // Results without a heading can come first, such as local files before an extension's.
    return headed[0]?.index ? [{ index: 0 }, ...headed] : headed;
  }, [items]);

  // The highlighted row stays rendered out of view, where it has no neighbor.
  const last = items.length - 1;
  const atEnd = last <= 0 || (rows.at(-1)?.index === last && rows.at(-2)?.index === last - 1);
  return {
    commandProps: { items, controller, onValueChange },
    listRef: viewportRef,
    /** Whether the last result is about to scroll into view. */
    atEnd,
    renderRows(render: (item: T, index: number) => ReactNode) {
      if (!items.length) return null;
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
                <div key={`${i}:${heading}`} role="group" aria-label={heading}>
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
