import { Select, SelectContent, SelectInput, SelectItem, SelectList } from "@ui-sdk/react/select";
import { renderElement } from "@ui-sdk/react/primitive";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import {
  DESKTOP_OVERLAY_LIST_ACTION_ITEM,
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT,
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_FILTER_HEADER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
  DESKTOP_OVERLAY_LIST_GROUP_LABEL,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_OVERLAY_LIST_FLEX_SCROLL_AREA,
  DESKTOP_OVERLAY_LIST_WIDTH,
  DESKTOP_OVERLAY_LIST_WORKSPACE_PANEL,
  DESKTOP_SELECT_CONTENT,
  stopOverlayScrollPropagation,
} from "./chrome.js";
import { cn } from "./cn.js";
import { useVirtualList } from "./hooks/use-virtual-list.js";
import { Input } from "./input.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import { isListWheelHover, observeListWheelHover } from "./rendering/list-wheel-hover.js";
import { ScrollArea } from "./scroll-area.js";
import { SelectItem as FieldOption, SelectTrigger as FieldTrigger, SelectValue } from "./select.js";
import { useOptionalTooltipStableActions } from "./tooltip.js";

export { SelectTrigger as VirtualSelectTrigger } from "@ui-sdk/react/select";

type Option = {
  value: string;
  label: string;
  /** A single 16px detail line rendered by the item. */
  detail?: string;
  /** The first result in each group carries its heading through filtering. */
  heading?: string;
};

type Highlight = { value: string; index: number; source: "keyboard" | "pointer" | "initial" };

type RowsProps<T extends Option> = {
  items: T[];
  renderItem(item: T, index: number, keyboardHighlighted: boolean): ReactNode;
  renderList?(rows: ReactNode): ReactNode;
  empty?: ReactNode;
  variant?: "workspace" | "branch" | "field";
};

type VirtualSelectProps<T extends Option> = RowsProps<T> & {
  trigger: ReactNode;
  open?: boolean;
  disabled?: boolean;
  contentClassName?: string;
  onOpenChange?(open: boolean): void;
  onOpenChangeComplete?(open: boolean): void;
  value: string | null;
  onValueChange(value: string): void;
  align?: "start" | "end";
  query?: string;
  onQueryChange?(query: string): void;
  placeholder?: string;
  footerItems?: readonly (Option & { icon: ReactNode; onSelect(): void })[];
};

type OptionProps = ComponentProps<typeof SelectItem<string>>;

function selectPointerEvent(event: ReactPointerEvent<HTMLDivElement>) {
  if (!isListWheelHover(event.nativeEvent)) return event;
  // Select deduplicates coordinates even at a scroll boundary. Give only
  // its handler a distinct point for each frame, leaving the inspector's
  // event intact.
  const nativeEvent = new PointerEvent(event.type, {
    pointerType: event.pointerType,
    clientX: -1 - event.nativeEvent.timeStamp,
    clientY: event.clientY,
  });
  return { ...event, nativeEvent };
}

function renderScrollableOption(
  render?: OptionProps["render"],
  onPointerMove?: OptionProps["onPointerMove"],
): OptionProps["render"] {
  return ({ onPointerMove: hover, ...option }, state) => {
    function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      onPointerMove?.(event);
      if (event.defaultPrevented || event.pointerType === "touch") return;
      const move = selectPointerEvent(event);
      const viewport = event.currentTarget.closest("[data-slot=scroll-area-viewport]");
      if (!viewport || state.highlighted) return hover?.(move);
      // Select reveals a clipped option synchronously or, after a catalog
      // change, on the next frame using whichever row is then highlighted.
      // Bracket that reveal so intervening user scrolling is preserved.
      let offset = viewport.scrollTop;
      const restore = () => {
        if (viewport.isConnected && viewport.scrollTop !== offset) viewport.scrollTop = offset;
      };
      requestAnimationFrame(() => {
        offset = viewport.scrollTop;
      });
      hover?.(move);
      restore();
      requestAnimationFrame(restore);
    }
    return renderElement("div", { ...option, onPointerMove: handlePointerMove }, render, state);
  };
}

export function VirtualSelectItem({
  className,
  render,
  onPointerMove,
  ...props
}: Omit<OptionProps, "className"> & { className?: string }) {
  return (
    <SelectItem
      className={cn(
        DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT,
        "data-highlighted:before:bg-overlay-hover data-highlighted:text-accent-foreground",
        className,
      )}
      render={renderScrollableOption(render, onPointerMove)}
      {...props}
    />
  );
}

function estimateRow(item: Option, index: number) {
  // Match the 16px heading line plus padding before measurement starts at
  // the end of the entrance animation, so centering needs no correction.
  return 30 + (item.detail !== undefined ? 16 : 0) + (item.heading ? 26 + (index ? 8 : 0) : 0);
}

function VirtualRows<T extends Option>({
  items,
  renderItem,
  renderList,
  empty,
  variant,
  highlight,
  query,
  open,
  settled,
}: RowsProps<T> & {
  highlight: Highlight | null;
  query?: string;
  open: boolean;
  settled: boolean;
}) {
  const { viewportRef, virtualizer, rows, setActive, measureRow } = useVirtualList(
    items,
    estimateRow,
    3,
  );
  const centerInitial = !settled && !query && highlight?.source === "initial";
  const previousQuery = useRef(query);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!open || !viewport) return;
    // Select's aria-selected marks the saved choice, which can differ from
    // the option currently under the pointer.
    return observeListWheelHover(viewport, "[role=option]", (item) =>
      item.hasAttribute("data-highlighted"),
    );
  }, [open, viewportRef]);

  useLayoutEffect(() => {
    // Select skips onHighlight if the first match hasn't changed.
    const queryChanged = previousQuery.current !== query;
    previousQuery.current = query;
    if (!open) return;
    if (!highlight) {
      setActive(-1, false);
      return;
    }
    // The anchor's collision bounds can shrink the scrollport after its first
    // layout. Reveal the initial selection again once positioning has settled.
    setActive(
      highlight,
      queryChanged || highlight.source !== "pointer",
      centerInitial ? "center" : "auto",
    );
  }, [centerInitial, highlight, open, query, setActive]);

  // Keep rows in normal flow so the popup can size itself to the labels.
  // Both zoom animations change bounding boxes without changing row layout.
  const last = rows.at(-1);
  const content =
    items.length === 0 ? (
      empty
    ) : (
      <div
        style={{
          paddingTop: rows[0]?.start,
          paddingBottom: last ? virtualizer.size() - last.start - last.size : virtualizer.size(),
        }}
      >
        {rows.map(({ index, key, start }, position) => {
          const item = items[index];
          const previous = rows[position - 1];
          const gap = previous && start - previous.start - previous.size;
          return (
            <div
              key={key}
              ref={open && settled ? measureRow(index) : undefined}
              style={gap ? { marginTop: gap } : undefined}
            >
              {item.heading && (
                <div
                  className={cn(
                    DESKTOP_OVERLAY_LIST_GROUP_LABEL,
                    "leading-4",
                    index > 0 && "pt-3.5",
                  )}
                >
                  {item.heading}
                </div>
              )}
              {renderItem(
                item,
                index,
                highlight?.source === "keyboard" && highlight.value === item.value,
              )}
            </div>
          );
        })}
      </div>
    );

  return (
    <ScrollArea
      type="always"
      viewportRef={viewportRef}
      viewportTabIndex={-1}
      className={cn(
        DESKTOP_OVERLAY_LIST_FLEX_SCROLL_AREA,
        variant === "branch" && "max-h-72",
        !variant && "max-h-68",
      )}
      onWheel={stopOverlayScrollPropagation}
      onTouchMove={stopOverlayScrollPropagation}
    >
      <div className={cn(DESKTOP_OVERLAY_LIST_LIST_PADDING, variant === "branch" && "pe-2")}>
        {renderList ? renderList(content) : content}
      </div>
    </ScrollArea>
  );
}

export function VirtualSelect<T extends Option>({
  trigger,
  open,
  disabled,
  contentClassName,
  onOpenChange,
  onOpenChangeComplete,
  value,
  onValueChange,
  align = "start",
  query,
  onQueryChange,
  placeholder,
  footerItems,
  ...rows
}: VirtualSelectProps<T>) {
  const container = useUiPortalContainer();
  const listRef = useRef<HTMLDivElement>(null);
  const tooltipActions = useOptionalTooltipStableActions();
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [settled, setSettled] = useState(false);
  // The fixed actions belong to the same listbox, but only the scrolling
  // options contribute to virtual row sizes and scroll offsets.
  const items = useMemo(
    () => (footerItems?.length ? [...rows.items, ...footerItems] : rows.items),
    [rows.items, footerItems],
  );
  return (
    <Select<string>
      items={items}
      filter={false}
      virtualFocus
      disabled={disabled}
      value={value}
      onValueChange={(next, { reason }) => {
        if (next === null) return;
        const action = footerItems?.find((item) => item.value === next);
        if (!action) return onValueChange(next);
        // Closed-trigger typeahead must never run an action.
        if (reason === "item-press") action.onSelect();
      }}
      open={open}
      onOpenChange={(next) => {
        if (!next) tooltipActions?.dismissWithin(listRef.current);
        onOpenChange?.(next);
      }}
      onOpenChangeComplete={(next) => {
        setSettled(next);
        if (!next) setHighlight(null);
        onOpenChangeComplete?.(next);
      }}
      query={query}
      onQueryChange={(next, { reason }) => {
        // Select also resets the query after exit, when the trigger may already have focus.
        if (reason === "input-change") tooltipActions?.dismissWithin(listRef.current);
        onQueryChange?.(next);
      }}
      onHighlight={(next, { index, event }) => {
        setHighlight(
          next === null || index >= rows.items.length
            ? null
            : {
                value: next,
                index,
                source:
                  event?.type === "keydown"
                    ? "keyboard"
                    : event?.type.startsWith("pointer")
                      ? "pointer"
                      : "initial",
              },
        );
      }}
    >
      {trigger}
      <SelectContent
        container={container}
        align={align}
        side={rows.variant === "field" ? "bottom" : "top"}
        className={cn(
          "z-50 flex max-h-(--available-height) flex-col overflow-hidden",
          anchoredOverlayMotion("select"),
          rows.variant === "field"
            ? cn(DESKTOP_SELECT_CONTENT, "min-w-(--anchor-width)")
            : cn(
                DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
                rows.variant === "workspace"
                  ? DESKTOP_OVERLAY_LIST_WORKSPACE_PANEL
                  : DESKTOP_OVERLAY_LIST_WIDTH,
              ),
          contentClassName,
        )}
      >
        {({ open }) => (
          <>
            {onQueryChange && (
              <div className={DESKTOP_OVERLAY_LIST_FILTER_HEADER}>
                <SelectInput
                  render={<Input />}
                  aria-label={placeholder}
                  placeholder={placeholder}
                  className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST}
                  autoComplete="off"
                />
              </div>
            )}
            <SelectList ref={listRef} className="flex min-h-0 flex-col">
              <VirtualRows
                {...rows}
                open={open}
                query={query}
                highlight={highlight}
                settled={settled}
              />
              {footerItems?.length ? (
                <div className="shrink-0 border-t border-border/40 px-1 py-[3px]">
                  {footerItems.map((item, index) => (
                    <VirtualSelectItem
                      key={item.value}
                      value={item.value}
                      label={item.label}
                      index={rows.items.length + index}
                      className={cn(
                        DESKTOP_OVERLAY_LIST_ACTION_ITEM,
                        item.value === value && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
                      )}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </VirtualSelectItem>
                  ))}
                </div>
              ) : null}
            </SelectList>
          </>
        )}
      </SelectContent>
    </Select>
  );
}

/** A form field with a data-backed list, including labels for unmounted options. */
export function SelectField({
  items,
  value,
  onValueChange,
  placeholder,
  contentClassName,
  disabled,
  ...trigger
}: Pick<
  VirtualSelectProps<Option>,
  "items" | "value" | "onValueChange" | "placeholder" | "contentClassName" | "disabled"
> &
  Pick<
    ComponentProps<typeof FieldTrigger>,
    "id" | "className" | "aria-label" | "aria-describedby"
  >) {
  return (
    <VirtualSelect
      variant="field"
      items={items}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      contentClassName={contentClassName}
      trigger={
        <FieldTrigger {...trigger}>
          <SelectValue placeholder={placeholder} />
        </FieldTrigger>
      }
      renderItem={(item, index) => (
        <FieldOption
          value={item.value}
          label={item.label}
          index={index}
          render={renderScrollableOption()}
        >
          {item.label}
        </FieldOption>
      )}
    />
  );
}
