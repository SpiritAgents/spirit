import { Slot } from "./slot.js";
import { useDirection } from "./direction.js";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type Ref,
  type RefObject,
} from "react";

const ENTRY_FOCUS = "rovingFocusGroup.onEntryFocus";
const ENTRY_FOCUS_OPTIONS: EventInit = { bubbles: false, cancelable: true };
const NOOP_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;

type Orientation = "horizontal" | "vertical" | undefined;
type Dir = "ltr" | "rtl";
type FocusIntent = "first" | "last" | "prev" | "next";

const MAP_KEY_TO_FOCUS_INTENT: Record<string, FocusIntent> = {
  ArrowLeft: "prev",
  ArrowUp: "prev",
  ArrowRight: "next",
  ArrowDown: "next",
  PageUp: "first",
  Home: "first",
  PageDown: "last",
  End: "last",
};

function getDirectionAwareKey(key: string, dir?: Dir): string {
  if (dir !== "rtl") {
    return key;
  }
  return key === "ArrowLeft" ? "ArrowRight" : key === "ArrowRight" ? "ArrowLeft" : key;
}

function getFocusIntent(
  event: ReactKeyboardEvent,
  orientation?: Orientation,
  dir?: Dir,
): FocusIntent | undefined {
  const key = getDirectionAwareKey(event.key, dir);
  if (orientation === "vertical" && (key === "ArrowLeft" || key === "ArrowRight")) {
    return undefined;
  }
  if (orientation === "horizontal" && (key === "ArrowUp" || key === "ArrowDown")) {
    return undefined;
  }
  return MAP_KEY_TO_FOCUS_INTENT[key];
}

function focusFirst(candidates: HTMLElement[], preventScroll = false): void {
  const previouslyFocused = document.activeElement;
  for (const candidate of candidates) {
    if (candidate === previouslyFocused) {
      return;
    }
    candidate.focus({ preventScroll });
    if (document.activeElement !== previouslyFocused) {
      return;
    }
  }
}

function wrapArray<T>(array: T[], startIndex: number): T[] {
  return array.map((_, index) => array[(startIndex + index) % array.length]!);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | void {
  if (typeof ref === "function") {
    return ref(value) ?? undefined;
  }
  if (ref) {
    ref.current = value;
  }
}

type RovingFocusItemRecord = {
  id: string;
  element: HTMLElement;
  focusable: boolean;
  active: boolean;
};

type RovingFocusRootSync = {
  isControlled: boolean;
  controlledTabStopId: string | null;
  onChange?: (tabStopId: string | null) => void;
  orientation: Orientation;
  dir: Dir;
  loop: boolean;
};

type RovingFocusStore = {
  getCurrentTabStopId: () => string | null;
  subscribeTabStop: (listener: () => void) => () => void;
  setCurrentTabStopId: (tabStopId: string) => void;
  getOrientation: () => Orientation;
  getDir: () => Dir;
  getLoop: () => boolean;
  subscribeConfig: (listener: () => void) => () => void;
  registerItem: (record: RovingFocusItemRecord) => void;
  updateItem: (record: RovingFocusItemRecord) => void;
  unregisterItem: (element: HTMLElement) => void;
  getOrderedFocusableItems: () => RovingFocusItemRecord[];
  notifyShiftTab: () => void;
  syncFromRoot: (next: RovingFocusRootSync) => void;
  setRootCallbacks: (callbacks: {
    onHasFocusableItemsChange: (hasFocusable: boolean) => void;
    onShiftTab: () => void;
  }) => void;
};

function createRovingFocusStore(
  initialTabStopId: string | null,
  initialConfig: {
    isControlled: boolean;
    onChange?: (tabStopId: string | null) => void;
    orientation: Orientation;
    dir: Dir;
    loop: boolean;
  },
): RovingFocusStore {
  let currentTabStopId = initialTabStopId;
  let isControlled = initialConfig.isControlled;
  let onChange = initialConfig.onChange;
  let orientation = initialConfig.orientation;
  let dir = initialConfig.dir;
  let loop = initialConfig.loop;

  const tabStopListeners = new Set<() => void>();
  const configListeners = new Set<() => void>();
  const items = new Map<HTMLElement, RovingFocusItemRecord>();
  let focusableCount = 0;
  let rootCallbacks: {
    onHasFocusableItemsChange: (hasFocusable: boolean) => void;
    onShiftTab: () => void;
  } | null = null;

  const emitTabStop = () => {
    for (const listener of tabStopListeners) {
      listener();
    }
  };

  const emitConfig = () => {
    for (const listener of configListeners) {
      listener();
    }
  };

  const adjustFocusableCount = (delta: number) => {
    if (delta === 0) {
      return;
    }
    const hadFocusable = focusableCount > 0;
    focusableCount = Math.max(0, focusableCount + delta);
    const hasFocusable = focusableCount > 0;
    if (hadFocusable !== hasFocusable) {
      rootCallbacks?.onHasFocusableItemsChange(hasFocusable);
    }
  };

  return {
    getCurrentTabStopId: () => currentTabStopId,
    subscribeTabStop: (listener) => {
      tabStopListeners.add(listener);
      return () => {
        tabStopListeners.delete(listener);
      };
    },
    setCurrentTabStopId: (tabStopId) => {
      if (isControlled) {
        if (currentTabStopId === tabStopId) {
          return;
        }
        onChange?.(tabStopId);
        return;
      }
      if (currentTabStopId === tabStopId) {
        return;
      }
      currentTabStopId = tabStopId;
      emitTabStop();
      onChange?.(tabStopId);
    },
    getOrientation: () => orientation,
    getDir: () => dir,
    getLoop: () => loop,
    subscribeConfig: (listener) => {
      configListeners.add(listener);
      return () => {
        configListeners.delete(listener);
      };
    },
    registerItem: (record) => {
      const existing = items.get(record.element);
      items.set(record.element, record);
      const prevFocusable = existing?.focusable ? 1 : 0;
      const nextFocusable = record.focusable ? 1 : 0;
      adjustFocusableCount(nextFocusable - prevFocusable);
    },
    updateItem: (record) => {
      const existing = items.get(record.element);
      if (!existing) {
        return;
      }
      items.set(record.element, record);
      const prevFocusable = existing.focusable ? 1 : 0;
      const nextFocusable = record.focusable ? 1 : 0;
      adjustFocusableCount(nextFocusable - prevFocusable);
    },
    unregisterItem: (element) => {
      const existing = items.get(element);
      if (!existing) {
        return;
      }
      items.delete(element);
      if (existing.focusable) {
        adjustFocusableCount(-1);
      }
    },
    getOrderedFocusableItems: () => {
      const focusableEntries: RovingFocusItemRecord[] = [];
      for (const entry of items.values()) {
        if (entry.focusable && entry.element.isConnected) {
          focusableEntries.push(entry);
        }
      }
      focusableEntries.sort((left, right) => {
        if (left.element === right.element) {
          return 0;
        }
        const position = left.element.compareDocumentPosition(right.element);
        if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
          return -1;
        }
        if (position & Node.DOCUMENT_POSITION_PRECEDING) {
          return 1;
        }
        return 0;
      });
      return focusableEntries;
    },
    notifyShiftTab: () => {
      rootCallbacks?.onShiftTab();
    },
    syncFromRoot: (next) => {
      isControlled = next.isControlled;
      onChange = next.onChange;
      const configChanged =
        orientation !== next.orientation || dir !== next.dir || loop !== next.loop;
      orientation = next.orientation;
      dir = next.dir;
      loop = next.loop;
      if (configChanged) {
        emitConfig();
      }
      if (next.isControlled && currentTabStopId !== next.controlledTabStopId) {
        currentTabStopId = next.controlledTabStopId;
        emitTabStop();
      }
    },
    setRootCallbacks: (callbacks) => {
      rootCallbacks = callbacks;
      callbacks.onHasFocusableItemsChange(focusableCount > 0);
    },
  };
}

/**
 * Immutable context carrying only the per-group store instance.
 * Focus transitions update the external store rather than React context, so moving focus across
 * N items re-renders only O(2) items (the previous and next tab stops) instead of O(N).
 */
const RovingFocusStoreContext = createContext<RovingFocusStore | null>(null);

export type RovingFocusGroupProps = ComponentProps<"div"> & {
  asChild?: boolean;
  orientation?: Orientation;
  dir?: Dir;
  loop?: boolean;
  currentTabStopId?: string | null;
  defaultCurrentTabStopId?: string | null;
  onCurrentTabStopIdChange?: (tabStopId: string | null) => void;
  onEntryFocus?: (event: Event) => void;
  preventScrollOnEntryFocus?: boolean;
};

export type RovingFocusItemProps = Omit<ComponentProps<"span">, "children"> & {
  children?:
    | React.ReactNode
    | ((state: { isCurrentTabStop: boolean; hasTabStop: boolean }) => React.ReactNode);
  asChild?: boolean;
  tabStopId?: string;
  focusable?: boolean;
  active?: boolean;
};

export const RovingFocusGroup = forwardRef<HTMLDivElement, RovingFocusGroupProps>(
  function RovingFocusGroup(
    {
      orientation,
      loop = false,
      dir,
      currentTabStopId: currentTabStopIdProp,
      defaultCurrentTabStopId,
      onCurrentTabStopIdChange,
      onEntryFocus,
      preventScrollOnEntryFocus = false,
      asChild = false,
      style,
      onMouseDown,
      onFocus,
      onBlur,
      ...props
    },
    forwardedRef,
  ) {
    const direction = useDirection(dir);
    const isControlled = currentTabStopIdProp !== undefined;
    const [store] = useState(() =>
      createRovingFocusStore(
        isControlled ? currentTabStopIdProp : (defaultCurrentTabStopId ?? null),
        {
          isControlled,
          onChange: onCurrentTabStopIdChange,
          orientation,
          dir: direction,
          loop,
        },
      ),
    );
    const groupRef = useRef<HTMLDivElement | null>(null);
    const isClickFocusRef = useRef(false);
    const onEntryFocusRef = useRef(onEntryFocus);
    const [isTabbingBackOut, setIsTabbingBackOut] = useState(false);
    const [hasFocusableItems, setHasFocusableItems] = useState(false);

    useLayoutEffect(() => {
      onEntryFocusRef.current = onEntryFocus;
    }, [onEntryFocus]);

    useLayoutEffect(() => {
      store.setRootCallbacks({
        onHasFocusableItemsChange: setHasFocusableItems,
        onShiftTab: () => setIsTabbingBackOut(true),
      });
    }, [store]);

    useLayoutEffect(() => {
      store.syncFromRoot({
        isControlled,
        controlledTabStopId: currentTabStopIdProp ?? null,
        onChange: onCurrentTabStopIdChange,
        orientation,
        dir: direction,
        loop,
      });
    }, [
      currentTabStopIdProp,
      direction,
      isControlled,
      loop,
      onCurrentTabStopIdChange,
      orientation,
      store,
    ]);

    useEffect(() => {
      const node = groupRef.current;
      if (!node) {
        return;
      }
      const handleEntryFocus = (event: Event) => {
        onEntryFocusRef.current?.(event);
      };
      node.addEventListener(ENTRY_FOCUS, handleEntryFocus);
      return () => node.removeEventListener(ENTRY_FOCUS, handleEntryFocus);
    }, []);

    const composedRef = useCallback(
      (node: HTMLDivElement | null) => {
        groupRef.current = node;
        const cleanupForwarded = assignRef(forwardedRef, node);
        return () => {
          groupRef.current = null;
          if (typeof cleanupForwarded === "function") {
            cleanupForwarded();
          } else {
            assignRef(forwardedRef, null);
          }
        };
      },
      [forwardedRef],
    );

    const handleMouseDown = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        onMouseDown?.(event);
        if (!event.defaultPrevented) {
          isClickFocusRef.current = true;
        }
      },
      [onMouseDown],
    );

    const handleFocus = useCallback(
      (event: ReactFocusEvent<HTMLDivElement>) => {
        onFocus?.(event);
        if (!event.defaultPrevented) {
          const isKeyboardFocus = !isClickFocusRef.current;
          if (event.target === event.currentTarget && isKeyboardFocus && !isTabbingBackOut) {
            const entryFocusEvent = new CustomEvent(ENTRY_FOCUS, ENTRY_FOCUS_OPTIONS);
            event.currentTarget.dispatchEvent(entryFocusEvent);
            if (!entryFocusEvent.defaultPrevented) {
              const focusableItems = store.getOrderedFocusableItems();
              const activeItem = focusableItems.find((item) => item.active);
              const currentId = store.getCurrentTabStopId();
              const currentItem = focusableItems.find((item) => item.id === currentId);
              const candidateItems = [activeItem, currentItem, ...focusableItems].filter(
                (item): item is RovingFocusItemRecord => item !== undefined,
              );
              focusFirst(
                candidateItems.map((item) => item.element),
                preventScrollOnEntryFocus,
              );
            }
          }
        }
        isClickFocusRef.current = false;
      },
      [isTabbingBackOut, onFocus, preventScrollOnEntryFocus, store],
    );

    const handleBlur = useCallback(
      (event: ReactFocusEvent<HTMLDivElement>) => {
        onBlur?.(event);
        if (!event.defaultPrevented) {
          setIsTabbingBackOut(false);
        }
      },
      [onBlur],
    );

    const Component = asChild ? Slot : "div";

    return (
      <RovingFocusStoreContext.Provider value={store}>
        <Component
          tabIndex={isTabbingBackOut || !hasFocusableItems ? -1 : 0}
          data-orientation={orientation}
          {...props}
          ref={composedRef}
          style={{ outline: "none", ...style }}
          onMouseDown={handleMouseDown}
          onFocus={handleFocus}
          onBlur={handleBlur}
        />
      </RovingFocusStoreContext.Provider>
    );
  },
);

export const RovingFocusItem = forwardRef<HTMLSpanElement, RovingFocusItemProps>(
  function RovingFocusItem(
    {
      active = false,
      asChild = false,
      focusable = true,
      tabStopId,
      children,
      onMouseDown,
      onFocus,
      onKeyDown,
      ...props
    },
    forwardedRef,
  ) {
    const store = useContext(RovingFocusStoreContext);
    const autoId = useId();
    const id = tabStopId || autoId;
    const elementRef = useRef<HTMLElement | null>(null);
    const metaRef = useRef({ id, focusable, active });

    const isCurrentTabStop = useSyncExternalStore(
      store ? store.subscribeTabStop : NOOP_SUBSCRIBE,
      () => (store ? store.getCurrentTabStopId() === id : false),
      RETURN_FALSE,
    );
    const hasTabStop = useSyncExternalStore(
      store ? store.subscribeTabStop : NOOP_SUBSCRIBE,
      () => (store ? store.getCurrentTabStopId() !== null : false),
      RETURN_FALSE,
    );
    const orientation = useSyncExternalStore(
      store ? store.subscribeConfig : NOOP_SUBSCRIBE,
      () => (store ? store.getOrientation() : undefined),
      () => undefined,
    );

    useLayoutEffect(() => {
      metaRef.current = { id, focusable, active };
      const element = elementRef.current;
      if (!store || !element) {
        return;
      }
      store.updateItem({ id, element, focusable, active });
    }, [active, focusable, id, store]);

    const composedRef = useCallback(
      (node: HTMLSpanElement | null) => {
        const previous = elementRef.current;
        if (previous && store) {
          store.unregisterItem(previous);
        }
        elementRef.current = node;
        if (node && store) {
          const meta = metaRef.current;
          store.registerItem({
            id: meta.id,
            element: node,
            focusable: meta.focusable,
            active: meta.active,
          });
        }
        const cleanupForwarded = assignRef(forwardedRef, node);
        return () => {
          if (node && store) {
            store.unregisterItem(node);
          }
          if (elementRef.current === node) {
            elementRef.current = null;
          }
          if (typeof cleanupForwarded === "function") {
            cleanupForwarded();
          } else {
            assignRef(forwardedRef, null);
          }
        };
      },
      [forwardedRef, store],
    );

    if (!store) {
      const Component = asChild ? Slot : "span";
      const renderedChildren =
        typeof children === "function"
          ? children({ hasTabStop: false, isCurrentTabStop: false })
          : children;
      return (
        <Component
          {...props}
          ref={forwardedRef}
          onMouseDown={onMouseDown}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
        >
          {renderedChildren}
        </Component>
      );
    }

    const Component = asChild ? Slot : "span";
    const renderedChildren =
      typeof children === "function" ? children({ isCurrentTabStop, hasTabStop }) : children;

    return (
      <Component
        tabIndex={isCurrentTabStop ? 0 : -1}
        data-orientation={orientation}
        {...props}
        ref={composedRef}
        data-roving-focus-item=""
        data-roving-focus-id={tabStopId}
        data-roving-focus-focusable={focusable ? undefined : "false"}
        onMouseDown={(event: ReactMouseEvent<HTMLSpanElement>) => {
          onMouseDown?.(event);
          if (event.defaultPrevented) {
            return;
          }
          if (!focusable) {
            event.preventDefault();
          } else {
            store.setCurrentTabStopId(id);
          }
        }}
        onFocus={(event: ReactFocusEvent<HTMLSpanElement>) => {
          onFocus?.(event);
          if (!event.defaultPrevented) {
            store.setCurrentTabStopId(id);
          }
        }}
        onKeyDown={(event: ReactKeyboardEvent<HTMLSpanElement>) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) {
            return;
          }
          if (event.key === "Tab" && event.shiftKey) {
            store.notifyShiftTab();
            return;
          }
          if (event.target !== event.currentTarget) {
            return;
          }
          const focusIntent = getFocusIntent(event, store.getOrientation(), store.getDir());
          if (focusIntent !== undefined) {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
              return;
            }
            event.preventDefault();
            const items = store.getOrderedFocusableItems();
            let candidateNodes = items.map((item) => item.element);
            if (focusIntent === "last") {
              candidateNodes.reverse();
            } else if (focusIntent === "prev" || focusIntent === "next") {
              if (focusIntent === "prev") {
                candidateNodes.reverse();
              }
              const currentIndex = candidateNodes.indexOf(event.currentTarget);
              candidateNodes = store.getLoop()
                ? wrapArray(candidateNodes, currentIndex + 1)
                : candidateNodes.slice(currentIndex + 1);
            }
            setTimeout(() => focusFirst(candidateNodes));
          }
        }}
      >
        {renderedChildren}
      </Component>
    );
  },
);

type RovingFocusActionProps = ComponentProps<typeof Slot> & {
  /** Matches the RovingFocusItem that owns this row action. */
  tabStopId?: string;
  children: ReactElement;
};

/** Keeps non-current row actions out of the Tab order without disabling pointer interaction. */
export const RovingFocusAction = forwardRef<HTMLElement, RovingFocusActionProps>(
  function RovingFocusAction(
    { tabStopId, children, onFocus, tabIndex: tabIndexProp, ...props },
    ref,
  ) {
    const store = useContext(RovingFocusStoreContext);
    const isCurrentTabStop = useSyncExternalStore(
      store && tabStopId !== undefined ? store.subscribeTabStop : NOOP_SUBSCRIBE,
      () => (store && tabStopId !== undefined ? store.getCurrentTabStopId() === tabStopId : false),
      RETURN_FALSE,
    );

    return (
      <Slot
        {...props}
        ref={ref}
        tabIndex={store && tabStopId !== undefined ? (isCurrentTabStop ? 0 : -1) : tabIndexProp}
        onFocus={(event) => {
          onFocus?.(event);
          if (tabStopId !== undefined) {
            store?.setCurrentTabStopId(tabStopId);
          }
        }}
      >
        {children}
      </Slot>
    );
  },
);

type RovingFocusRectEntry = {
  element: HTMLElement;
  rect: DOMRect;
};

type RovingFocusVisualRow = {
  top: number;
  entries: RovingFocusRectEntry[];
};

function isNavigableRovingFocusItem(element: HTMLElement): boolean {
  return (
    element.dataset.rovingFocusFocusable !== "false" &&
    element.getAttribute("aria-disabled") !== "true" &&
    !element.matches(":disabled")
  );
}

function findRovingFocusItem(container: HTMLElement | null, tabStopId: string): HTMLElement | null {
  if (!container) {
    return null;
  }
  return (
    Array.from(container.querySelectorAll<HTMLElement>("[data-roving-focus-item]")).find(
      (element) =>
        element.dataset.rovingFocusId === tabStopId && isNavigableRovingFocusItem(element),
    ) ?? null
  );
}

function visualRows(container: HTMLElement): RovingFocusVisualRow[] {
  const entries = Array.from(container.querySelectorAll<HTMLElement>("[data-roving-focus-item]"))
    .filter(
      (element) =>
        element.closest("[data-roving-focus-grid]") === container &&
        isNavigableRovingFocusItem(element) &&
        element.getClientRects().length > 0,
    )
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .sort((left, right) => left.rect.top - right.rect.top || left.rect.left - right.rect.left);
  const rows: RovingFocusVisualRow[] = [];
  for (const entry of entries) {
    const row = rows.at(-1);
    // Sub-pixel layout can differ by a fraction within one CSS grid row.
    if (row && Math.abs(row.top - entry.rect.top) <= 2) {
      row.entries.push(entry);
    } else {
      rows.push({ top: entry.rect.top, entries: [entry] });
    }
  }
  for (const row of rows) {
    row.entries.sort((left, right) => left.rect.left - right.rect.left);
  }
  return rows;
}

function nearestHorizontalEntry(
  entries: RovingFocusRectEntry[],
  current: RovingFocusRectEntry,
): HTMLElement | null {
  const currentCenter = current.rect.left + current.rect.width / 2;
  return (
    entries.reduce<RovingFocusRectEntry | null>((nearest, entry) => {
      if (!nearest) {
        return entry;
      }
      const entryDistance = Math.abs(entry.rect.left + entry.rect.width / 2 - currentCenter);
      const nearestDistance = Math.abs(nearest.rect.left + nearest.rect.width / 2 - currentCenter);
      return entryDistance < nearestDistance ? entry : nearest;
    }, null)?.element ?? null
  );
}

export const RovingFocusGrid = forwardRef<HTMLDivElement, RovingFocusGroupProps>(
  function RovingFocusGrid({ onKeyDownCapture, ...props }, forwardedRef) {
    const gridRef = useRef<HTMLDivElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        gridRef.current = node;
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const handleKeyDownCapture = useCallback(
      (event: ReactKeyboardEvent<HTMLDivElement>) => {
        onKeyDownCapture?.(event);
        if (
          event.defaultPrevented ||
          !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        ) {
          return;
        }
        const grid = gridRef.current;
        const target = event.target;
        if (!(grid && target instanceof HTMLElement)) {
          return;
        }
        const currentElement = target.closest<HTMLElement>("[data-roving-focus-item]");
        if (!currentElement || currentElement.closest("[data-roving-focus-grid]") !== grid) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        const rows = visualRows(grid);
        const currentRowIndex = rows.findIndex((row) =>
          row.entries.some((entry) => entry.element === currentElement),
        );
        if (currentRowIndex < 0) {
          return;
        }
        const currentRow = rows[currentRowIndex]!;
        const currentEntry = currentRow.entries.find((entry) => entry.element === currentElement)!;
        const currentColumnIndex = currentRow.entries.indexOf(currentEntry);
        let nextElement: HTMLElement | null = null;
        if (event.key === "ArrowLeft") {
          nextElement = currentRow.entries[currentColumnIndex - 1]?.element ?? null;
        } else if (event.key === "ArrowRight") {
          nextElement = currentRow.entries[currentColumnIndex + 1]?.element ?? null;
        } else {
          const nextRow =
            event.key === "ArrowUp" ? rows[currentRowIndex - 1] : rows[currentRowIndex + 1];
          nextElement = nextRow ? nearestHorizontalEntry(nextRow.entries, currentEntry) : null;
        }
        nextElement?.focus();
      },
      [onKeyDownCapture],
    );

    return (
      <RovingFocusGroup
        {...props}
        ref={setRefs}
        data-roving-focus-grid=""
        onKeyDownCapture={handleKeyDownCapture}
      />
    );
  },
);

type UseVirtualRovingFocusOptions = {
  containerRef: RefObject<HTMLElement | null>;
  /** All navigable row ids in logical order, including rows not currently mounted. */
  itemIds: readonly string[];
  scrollToIndex: (index: number) => void;
};

/** Extends a vertical RovingFocusGroup across the unmounted edges of a virtualized list. */
export function useVirtualRovingFocus({
  containerRef,
  itemIds,
  scrollToIndex,
}: UseVirtualRovingFocusOptions) {
  const pendingTabStopIdRef = useRef<string | null>(null);
  const pendingIndexRef = useRef(-1);
  const pendingItemIdsRef = useRef(itemIds);

  useLayoutEffect(() => {
    const pendingTabStopId = pendingTabStopIdRef.current;
    if (pendingTabStopId === null) {
      return;
    }
    if (!itemIds.includes(pendingTabStopId)) {
      pendingTabStopIdRef.current = null;
      pendingIndexRef.current = -1;
      pendingItemIdsRef.current = itemIds;
      return;
    }
    const target = findRovingFocusItem(containerRef.current, pendingTabStopId);
    if (target) {
      pendingTabStopIdRef.current = null;
      pendingIndexRef.current = -1;
      pendingItemIdsRef.current = itemIds;
      if (target.ownerDocument.activeElement !== target) {
        target.focus();
      }
      return;
    }
    const nextIndex = itemIds.indexOf(pendingTabStopId);
    if (pendingItemIdsRef.current !== itemIds || pendingIndexRef.current !== nextIndex) {
      pendingItemIdsRef.current = itemIds;
      pendingIndexRef.current = nextIndex;
      scrollToIndex(nextIndex);
    }
  });

  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (
        !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }
      const currentElement = target.closest<HTMLElement>("[data-roving-focus-item]");
      const currentTabStopId = pendingTabStopIdRef.current ?? currentElement?.dataset.rovingFocusId;
      if (!currentTabStopId) {
        return;
      }
      const currentIndex = itemIds.indexOf(currentTabStopId);
      if (currentIndex < 0) {
        return;
      }
      const nextIndex =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? itemIds.length - 1
            : event.key === "ArrowUp"
              ? currentIndex - 1
              : currentIndex + 1;
      if (nextIndex < 0 || nextIndex >= itemIds.length || nextIndex === currentIndex) {
        return;
      }
      const nextTabStopId = itemIds[nextIndex]!;
      event.preventDefault();
      event.stopPropagation();
      pendingTabStopIdRef.current = nextTabStopId;
      pendingIndexRef.current = nextIndex;
      pendingItemIdsRef.current = itemIds;
      const nextElement = findRovingFocusItem(containerRef.current, nextTabStopId);
      if (nextElement) {
        nextElement.focus();
      } else {
        scrollToIndex(nextIndex);
      }
    },
    [containerRef, itemIds, scrollToIndex],
  );

  const onFocusCapture = useCallback(
    (event: ReactFocusEvent<HTMLElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }
      const tabStopId = target.closest<HTMLElement>("[data-roving-focus-item]")?.dataset
        .rovingFocusId;
      if (tabStopId !== undefined && tabStopId !== pendingTabStopIdRef.current) {
        pendingTabStopIdRef.current = null;
        pendingIndexRef.current = -1;
        pendingItemIdsRef.current = itemIds;
      }
    },
    [itemIds],
  );

  const onBlurCapture = useCallback(
    (event: ReactFocusEvent<HTMLElement>) => {
      const container = containerRef.current;
      const relatedTarget = event.relatedTarget;
      // A virtual row may blur with a null target while its replacement mounts.
      // Successful focus clears the pending id in the layout effect above.
      if (container && relatedTarget instanceof Node && !container.contains(relatedTarget)) {
        pendingTabStopIdRef.current = null;
        pendingIndexRef.current = -1;
      }
    },
    [containerRef],
  );

  return { onKeyDownCapture, onFocusCapture, onBlurCapture };
}
