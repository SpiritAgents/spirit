import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import {
  Tooltip as TooltipPrimitive,
  TooltipContent as TooltipSurface,
  type TooltipContentProps as TooltipSurfaceProps,
} from "@ui-sdk/react/tooltip";
import { Slot } from "./slot.js";

import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW_LG } from "./chrome.js";
import { cn } from "./cn.js";
import {
  createTooltipInteractionStore,
  type TooltipInteractionStore,
} from "./hooks/tooltip-item-interaction-store.js";
import { isEventTargetWithinTooltipCompanionOverlays } from "./hooks/tooltip-switch-registry.js";
import { useGlobalTooltipSwitch } from "./hooks/use-global-tooltip-switch.js";
import {
  UiPortalProvider,
  useUiPortalContainer,
  useUiPortalLocalPoint,
  type UiPortalContainerGetter,
} from "./portal.js";

type TooltipSwitchItem = { id: string };
type TooltipContentAppearance = "compact" | "detail";

type TooltipContentRegistration = {
  side?: TooltipSurfaceProps["side"];
  sideOffset?: number;
  align?: TooltipSurfaceProps["align"];
  collisionPadding?: TooltipSurfaceProps["collisionPadding"];
  appearance?: TooltipContentAppearance;
  className?: string;
  resolveClassName?: (activeItem: unknown) => string | undefined;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onAnimationEnd?: ComponentProps<"div">["onAnimationEnd"];
  render: (activeItem: unknown) => ReactNode;
};

const TOOLTIP_CONTENT_MOTION =
  "origin-(--transform-origin) data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fill-mode-forwards data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";

const TOOLTIP_CONTENT_COMPACT_CLASS = cn(
  "z-50 inline-flex w-fit max-w-xs items-center gap-1.5 rounded-full bg-popover px-3 py-1.5 text-xs text-popover-foreground backdrop-blur-sm",
  TOOLTIP_CONTENT_MOTION,
  DESKTOP_OVERLAY_EDGE,
  DESKTOP_OVERLAY_SHADOW_LG,
);

const TOOLTIP_CONTENT_DETAIL_CLASS = cn(
  "z-50 w-auto max-w-none rounded-lg bg-popover text-popover-foreground backdrop-blur-sm",
  TOOLTIP_CONTENT_MOTION,
  DESKTOP_OVERLAY_EDGE,
  DESKTOP_OVERLAY_SHADOW_LG,
);

type TooltipGlobalContextValue = ReturnType<typeof useGlobalTooltipSwitch> & {
  registerContent: (registrationId: string, content: TooltipContentRegistration) => void;
  unregisterContent: (registrationId: string) => void;
  getContentRegistration: (registrationId: string) => TooltipContentRegistration | undefined;
  registerOpenChange: (
    registrationId: string,
    onOpenChange: ((open: boolean) => void) | undefined,
  ) => void;
  unregisterOpenChange: (registrationId: string) => void;
};

type TooltipStableActionsValue = Pick<
  ReturnType<typeof useGlobalTooltipSwitch>,
  | "getTriggerProps"
  | "dismissIfOpen"
  | "dismissWithin"
  | "dismissActiveItem"
  | "onTriggerPointerDown"
  | "onTriggerFocus"
  | "onTriggerBlur"
  | "registerTriggerElement"
>;

type TooltipStableRegistrationValue = Pick<
  ReturnType<typeof useGlobalTooltipSwitch>,
  | "registerTriggerZone"
  | "unregisterTriggerZone"
  | "setRegistrationTiming"
  | "onTriggerZonePointerLeave"
> & {
  registerContent: (registrationId: string, content: TooltipContentRegistration) => void;
  unregisterContent: (registrationId: string) => void;
  registerOpenChange: (
    registrationId: string,
    onOpenChange: ((open: boolean) => void) | undefined,
  ) => void;
  unregisterOpenChange: (registrationId: string) => void;
};

type TooltipRegistrationContextValue<TItem = TooltipSwitchItem> = {
  registrationId: string;
  getItemId: (item: TItem) => string;
  openDelayMs: number;
  onOpenChange?: (open: boolean) => void;
};

const TooltipInteractionStoreContext = createContext<TooltipInteractionStore | null>(null);
const TooltipGlobalContext = createContext<TooltipGlobalContextValue | null>(null);
const TooltipStableActionsContext = createContext<TooltipStableActionsValue | null>(null);
const TooltipStableRegistrationContext = createContext<TooltipStableRegistrationValue | null>(null);
const TooltipRegistrationContext = createContext<TooltipRegistrationContextValue<unknown> | null>(
  null,
);
const TooltipItemMenuHighlightContext = createContext<{
  highlighted: boolean;
  pointer: boolean;
} | null>(null);

const NOOP_SUBSCRIBE = () => () => {};

function useOptionalTooltipInteractionStore(): TooltipInteractionStore | null {
  return useContext(TooltipInteractionStoreContext);
}

function useTooltipInteractionStore(): TooltipInteractionStore {
  const value = useContext(TooltipInteractionStoreContext);
  if (!value) {
    throw new Error("Tooltip components must be used within TooltipProvider");
  }
  return value;
}

export function useOptionalTooltipItemMenuHighlight() {
  return useContext(TooltipItemMenuHighlightContext);
}

function useTooltipGlobalContext(): TooltipGlobalContextValue {
  const value = useContext(TooltipGlobalContext);
  if (!value) {
    throw new Error("Tooltip components must be used within TooltipProvider");
  }
  return value;
}

export function useOptionalTooltipGlobalContext(): TooltipGlobalContextValue | null {
  return useContext(TooltipGlobalContext);
}

function useTooltipStableActions(): TooltipStableActionsValue {
  const value = useContext(TooltipStableActionsContext);
  if (!value) {
    throw new Error("Tooltip components must be used within TooltipProvider");
  }
  return value;
}

export function useOptionalTooltipStableActions(): TooltipStableActionsValue | null {
  return useContext(TooltipStableActionsContext);
}

function useTooltipStableRegistration(): TooltipStableRegistrationValue {
  const value = useContext(TooltipStableRegistrationContext);
  if (!value) {
    throw new Error("Tooltip components must be used within TooltipProvider");
  }
  return value;
}

export function useTooltipItemHighlighted(registrationId: string, itemId: string): boolean {
  const store = useOptionalTooltipInteractionStore();
  return useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () => (store ? store.isItemHighlighted(registrationId, itemId) : false),
    () => false,
  );
}

function useTooltipRegistrationContext<
  TItem = TooltipSwitchItem,
>(): TooltipRegistrationContextValue<TItem> {
  const value = useContext(TooltipRegistrationContext);
  if (!value) {
    throw new Error("Tooltip compound subcomponents must be used within Tooltip");
  }
  return value as TooltipRegistrationContextValue<TItem>;
}

function useOptionalTooltipRegistrationContext<
  TItem = TooltipSwitchItem,
>(): TooltipRegistrationContextValue<TItem> | null {
  return useContext(TooltipRegistrationContext) as TooltipRegistrationContextValue<TItem> | null;
}

/**
 * Lightweight presence check for an enclosing `Tooltip` root without subscribing to
 * `TooltipGlobalContext` (so callers do not re-render on unrelated tooltip hover/open changes).
 */
export function useHasTooltipRegistration(): boolean {
  return useContext(TooltipRegistrationContext) !== null;
}

export function useTooltipTriggerProps<TItem>(item: TItem) {
  const registration = useTooltipRegistrationContext<TItem>();
  const actions = useTooltipStableActions();
  const itemId = registration.getItemId(item);
  const isHighlighted = useTooltipItemHighlighted(registration.registrationId, itemId);
  const { onPointerEnter } = actions.getTriggerProps(
    registration.registrationId,
    item,
    registration.getItemId,
    registration.openDelayMs,
  );
  return { onPointerEnter, isHighlighted };
}

export function useTooltipContext<TItem = TooltipSwitchItem>() {
  const global = useTooltipGlobalContext();
  const registration = useTooltipRegistrationContext<TItem>();
  const { registrationId, getItemId, openDelayMs } = registration;
  const anchorSlot = global.anchorSlot;

  return {
    getItemId,
    anchorItemId: anchorSlot?.registrationId === registrationId ? anchorSlot.itemId : null,
    activeItem: (global.contentActiveItem as TItem | null) ?? null,
    getTriggerProps: (item: TItem) =>
      global.getTriggerProps(registrationId, item, getItemId, openDelayMs),
    onTriggerZonePointerLeave: (event: ReactPointerEvent<HTMLDivElement>) =>
      global.onTriggerZonePointerLeave(registrationId, event),
    contentRef: global.contentRef,
    dismissIfOpen: global.dismissIfOpen,
    dismissActiveItem: global.dismissActiveItem,
  };
}

export function useOptionalTooltipContext<TItem = TooltipSwitchItem>(): {
  getItemId: (item: TItem) => string;
  anchorItemId: string | null;
  activeItem: TItem | null;
  getTriggerProps: (item: TItem) => {
    onPointerEnter: () => void;
    isHighlighted: boolean;
    isAnchor: boolean;
  };
  triggerZoneRef: RefObject<HTMLDivElement | null>;
  onTriggerZonePointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => void;
  contentRef: RefObject<HTMLDivElement | null>;
  dismissIfOpen: () => void;
  dismissActiveItem: () => void;
} | null {
  const global = useOptionalTooltipGlobalContext();
  const registration = useOptionalTooltipRegistrationContext<TItem>();
  if (!global || !registration) {
    return null;
  }

  const { registrationId, getItemId, openDelayMs } = registration;
  const anchorSlot = global.anchorSlot;

  return {
    getItemId,
    anchorItemId: anchorSlot?.registrationId === registrationId ? anchorSlot.itemId : null,
    activeItem: (global.contentActiveItem as TItem | null) ?? null,
    getTriggerProps: (item: TItem) =>
      global.getTriggerProps(registrationId, item, getItemId, openDelayMs),
    triggerZoneRef: { current: null },
    onTriggerZonePointerLeave: (event) => global.onTriggerZonePointerLeave(registrationId, event),
    contentRef: global.contentRef,
    dismissIfOpen: global.dismissIfOpen,
    dismissActiveItem: global.dismissActiveItem,
  };
}

function composeElementRef<T>(forwardedRef: Ref<T> | undefined, node: T | null) {
  if (typeof forwardedRef === "function") {
    return forwardedRef(node);
  }
  if (forwardedRef) {
    forwardedRef.current = node;
  }
}

function tooltipContentId(registrationId: string): string {
  return `spirit-tooltip-${registrationId}`;
}

function mergeAriaDescribedBy(...values: Array<string | undefined>): string | undefined {
  const tokens = new Set<string>();
  for (const value of values) {
    if (!value) {
      continue;
    }
    for (const token of value.trim().split(/\s+/)) {
      if (token) {
        tokens.add(token);
      }
    }
  }
  return tokens.size > 0 ? Array.from(tokens).join(" ") : undefined;
}

function describeTrigger(
  asChild: boolean,
  children: ReactNode,
  tooltipId: string | undefined,
  describedBy?: string,
) {
  const child =
    asChild && isValidElement<{ "aria-describedby"?: string }>(children) ? children : null;
  const own = child?.props["aria-describedby"];
  const description = mergeAriaDescribedBy(own, describedBy, tooltipId);
  // SDK render elements own their attributes, including the composed description.
  return {
    "aria-describedby": description,
    children:
      child && own !== description
        ? cloneElement(child, { "aria-describedby": description })
        : children,
  };
}

function GlobalTooltipContentHost() {
  const global = useTooltipGlobalContext();
  const { contentRef, onContentPointerEnter } = global;
  const store = useTooltipInteractionStore();
  const portalContainer = useUiPortalContainer();
  useSyncExternalStore(
    store.subscribeContentHostRevision,
    store.getContentHostRevision,
    store.getContentHostRevision,
  );
  if (!global.anchor || global.contentActiveItem === null) return null;
  const { registrationId, target, container } = global.anchor;
  const contentRegistration = global.getContentRegistration(registrationId);
  if (!contentRegistration) return null;

  const disablePointerEvents =
    !global.open || !global.isRegistrationHoverableContent(registrationId);
  const dataState = global.openKind === "closed" ? "closed" : `${global.openKind}-open`;
  const renderedChildren = contentRegistration.render(global.contentActiveItem);
  const appearance = contentRegistration.appearance ?? "compact";
  const resolvedClassName = contentRegistration.resolveClassName?.(global.contentActiveItem);
  const contentClassName = cn(
    appearance === "detail" ? TOOLTIP_CONTENT_DETAIL_CLASS : TOOLTIP_CONTENT_COMPACT_CLASS,
    contentRegistration.className,
    resolvedClassName,
    disablePointerEvents && "pointer-events-none",
  );

  return (
    <TooltipPrimitive
      key={global.openSessionId}
      open={global.open}
      container={container ?? portalContainer}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen || !global.open) return;
        if (
          details.reason === "focus-out" ||
          details.reason === "trigger-hover" ||
          (details.reason === "outside-press" &&
            isEventTargetWithinTooltipCompanionOverlays(details.event?.target ?? null))
        ) {
          // The switch owns the grace period between the trigger, its detail and nested controls.
          details.cancel();
          return;
        }
        if (details.reason === "escape-key" && details.event) {
          contentRegistration.onEscapeKeyDown?.(details.event);
        }
        global.dismissActiveItem();
      }}
    >
      <TooltipSurface
        anchor={target}
        ref={contentRef}
        id={tooltipContentId(registrationId)}
        data-state={dataState}
        side={contentRegistration.side ?? "top"}
        {...(contentRegistration.align === undefined ? {} : { align: contentRegistration.align })}
        sideOffset={contentRegistration.sideOffset ?? 0}
        {...(contentRegistration.collisionPadding === undefined
          ? {}
          : { collisionPadding: contentRegistration.collisionPadding })}
        className={contentClassName}
        style={disablePointerEvents ? { pointerEvents: "none" } : undefined}
        onAnimationEnd={contentRegistration.onAnimationEnd}
        onPointerEnter={onContentPointerEnter}
      >
        {renderedChildren}
      </TooltipSurface>
    </TooltipPrimitive>
  );
}

export function TooltipProvider({
  delayDuration = 300,
  getPortalContainer,
  children,
}: {
  delayDuration?: number;
  getPortalContainer?: UiPortalContainerGetter;
  children?: ReactNode;
}) {
  const inheritedToLocalPoint = useUiPortalLocalPoint();
  const [interactionStore] = useState(createTooltipInteractionStore);
  const onOpenChangeByRegistrationRef = useRef(new Map<string, (open: boolean) => void>());
  const handleRegistrationOpenChange = useCallback((registrationId: string, open: boolean) => {
    onOpenChangeByRegistrationRef.current.get(registrationId)?.(open);
  }, []);
  const globalSwitch = useGlobalTooltipSwitch({
    defaultOpenDelayMs: delayDuration,
    interactionStore,
    onRegistrationOpenChange: handleRegistrationOpenChange,
  });
  const contentRegistryRef = useRef(new Map<string, TooltipContentRegistration>());
  const lingerContentRegistryRef = useRef(new Map<string, TooltipContentRegistration>());
  const contentActiveItemRef = useRef(globalSwitch.contentActiveItem);
  useLayoutEffect(() => {
    contentActiveItemRef.current = globalSwitch.contentActiveItem;
  }, [globalSwitch.contentActiveItem]);

  const registerContent = useCallback(
    (registrationId: string, content: TooltipContentRegistration) => {
      contentRegistryRef.current.set(registrationId, content);
      lingerContentRegistryRef.current.delete(registrationId);
    },
    [],
  );

  const unregisterContent = useCallback((registrationId: string) => {
    const content = contentRegistryRef.current.get(registrationId);
    if (!content) {
      return;
    }
    contentRegistryRef.current.delete(registrationId);
    if (contentActiveItemRef.current !== null) {
      lingerContentRegistryRef.current.set(registrationId, content);
    }
  }, []);

  const getContentRegistration = useCallback((registrationId: string) => {
    return (
      contentRegistryRef.current.get(registrationId) ??
      lingerContentRegistryRef.current.get(registrationId)
    );
  }, []);

  useEffect(() => {
    if (globalSwitch.contentActiveItem === null) {
      lingerContentRegistryRef.current.clear();
    }
  }, [globalSwitch.contentActiveItem]);

  const registerOpenChange = useCallback(
    (registrationId: string, onOpenChange: ((open: boolean) => void) | undefined) => {
      if (onOpenChange) {
        onOpenChangeByRegistrationRef.current.set(registrationId, onOpenChange);
      } else {
        onOpenChangeByRegistrationRef.current.delete(registrationId);
      }
    },
    [],
  );

  const unregisterOpenChange = useCallback((registrationId: string) => {
    onOpenChangeByRegistrationRef.current.delete(registrationId);
  }, []);

  const globalContextValue = useMemo(
    (): TooltipGlobalContextValue => ({
      ...globalSwitch,
      registerContent,
      unregisterContent,
      getContentRegistration,
      registerOpenChange,
      unregisterOpenChange,
    }),
    [
      globalSwitch,
      getContentRegistration,
      registerContent,
      registerOpenChange,
      unregisterContent,
      unregisterOpenChange,
    ],
  );

  const globalSwitchRef = useRef(globalSwitch);
  useLayoutEffect(() => {
    globalSwitchRef.current = globalSwitch;
  }, [globalSwitch]);
  const stableActionsValue = useMemo(
    (): TooltipStableActionsValue => ({
      getTriggerProps: (...args) => globalSwitchRef.current.getTriggerProps(...args),
      dismissIfOpen: () => globalSwitchRef.current.dismissIfOpen(),
      dismissWithin: (container) => globalSwitchRef.current.dismissWithin(container),
      dismissActiveItem: () => globalSwitchRef.current.dismissActiveItem(),
      onTriggerPointerDown: (...args) => globalSwitchRef.current.onTriggerPointerDown(...args),
      onTriggerFocus: (...args) => globalSwitchRef.current.onTriggerFocus(...args),
      onTriggerBlur: (...args) => globalSwitchRef.current.onTriggerBlur(...args),
      registerTriggerElement: (...args) => globalSwitchRef.current.registerTriggerElement(...args),
    }),
    [],
  );
  const stableRegistrationValue = useMemo(
    (): TooltipStableRegistrationValue => ({
      registerContent,
      unregisterContent,
      registerOpenChange,
      unregisterOpenChange,
      registerTriggerZone: (...args) => globalSwitchRef.current.registerTriggerZone(...args),
      unregisterTriggerZone: (...args) => globalSwitchRef.current.unregisterTriggerZone(...args),
      setRegistrationTiming: (...args) => globalSwitchRef.current.setRegistrationTiming(...args),
      onTriggerZonePointerLeave: (...args) =>
        globalSwitchRef.current.onTriggerZonePointerLeave(...args),
    }),
    [registerContent, registerOpenChange, unregisterContent, unregisterOpenChange],
  );

  const tree = (
    <TooltipInteractionStoreContext.Provider value={interactionStore}>
      <TooltipGlobalContext.Provider value={globalContextValue}>
        <TooltipStableActionsContext.Provider value={stableActionsValue}>
          <TooltipStableRegistrationContext.Provider value={stableRegistrationValue}>
            {children}
            <GlobalTooltipContentHost />
          </TooltipStableRegistrationContext.Provider>
        </TooltipStableActionsContext.Provider>
      </TooltipGlobalContext.Provider>
    </TooltipInteractionStoreContext.Provider>
  );

  if (!getPortalContainer) {
    return tree;
  }

  return (
    <UiPortalProvider getContainer={getPortalContainer} toLocalPoint={inheritedToLocalPoint}>
      {tree}
    </UiPortalProvider>
  );
}

type TooltipProps<TItem> = {
  children?: ReactNode;
  getItemId?: (item: TItem) => string;
  delayDuration?: number;
  closeDelayMs?: number;
  anchorLingerMs?: number;
  disableHoverableContent?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

function TooltipRoot<TItem = TooltipSwitchItem>({
  getItemId,
  delayDuration = 300,
  closeDelayMs = 120,
  anchorLingerMs = 220,
  disableHoverableContent = false,
  open: openProp,
  onOpenChange,
  children,
}: TooltipProps<TItem>) {
  const registrationId = useId();
  const stableRegistration = useTooltipStableRegistration();
  const resolvedGetItemId = useCallback(
    (item: TItem) => (getItemId ? getItemId(item) : (item as TooltipSwitchItem).id),
    [getItemId],
  );

  useLayoutEffect(() => {
    stableRegistration.registerOpenChange(registrationId, onOpenChange);
    stableRegistration.setRegistrationTiming(registrationId, {
      closeDelayMs,
      anchorLingerMs,
      disableHoverableContent,
      disabled: openProp === false,
    });
  }, [
    anchorLingerMs,
    closeDelayMs,
    disableHoverableContent,
    onOpenChange,
    openProp,
    registrationId,
    stableRegistration,
  ]);

  useLayoutEffect(() => {
    return () => {
      stableRegistration.unregisterTriggerZone(registrationId);
      stableRegistration.unregisterOpenChange(registrationId);
    };
  }, [registrationId, stableRegistration]);

  const registrationValue = useMemo(
    (): TooltipRegistrationContextValue<TItem> => ({
      registrationId,
      getItemId: resolvedGetItemId,
      openDelayMs: delayDuration,
      ...(onOpenChange === undefined ? {} : { onOpenChange }),
    }),
    [delayDuration, onOpenChange, registrationId, resolvedGetItemId],
  );

  const childArray = Children.toArray(children);
  const hasExplicitZone = childArray.some(
    (child) =>
      isValidElement(child) &&
      (child.type as { displayName?: string }).displayName === TooltipZone.displayName,
  );
  const contentChildren = childArray.filter(
    (child) =>
      isValidElement(child) &&
      (child.type as { displayName?: string }).displayName === TooltipContent.displayName,
  );
  const bodyChildren = childArray.filter((child) => !contentChildren.includes(child));

  return (
    <TooltipRegistrationContext.Provider
      value={registrationValue as TooltipRegistrationContextValue<unknown>}
    >
      {hasExplicitZone ? (
        bodyChildren
      ) : (
        <TooltipZone className="contents">{bodyChildren}</TooltipZone>
      )}
      {contentChildren}
    </TooltipRegistrationContext.Provider>
  );
}

const TooltipZone = memo(function TooltipZone({
  ref,
  className,
  onPointerLeave,
  asChild = false,
  ...props
}: ComponentProps<"div"> & { asChild?: boolean }) {
  const stableRegistration = useTooltipStableRegistration();
  const { registrationId } = useTooltipRegistrationContext();
  const Component = asChild ? Slot : "div";

  return (
    <Component
      data-slot="tooltip-zone"
      ref={(node) => {
        stableRegistration.registerTriggerZone(registrationId, node);
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      }}
      className={className}
      onPointerLeave={(event) => {
        stableRegistration.onTriggerZonePointerLeave(registrationId, event);
        onPointerLeave?.(event);
      }}
      {...props}
    />
  );
});
TooltipZone.displayName = "TooltipZone";

type TooltipItemProps<TItem> = {
  item: TItem | null;
  asChild?: boolean;
  keyboardHighlighted?: boolean;
  children: ReactNode;
  className?: string;
};

function useTooltipElementRegistration<TItem>(
  item: TItem | null,
  registration: TooltipRegistrationContextValue<TItem> | null,
  actions: TooltipStableActionsValue | null,
  store: TooltipInteractionStore | null,
  keyboardHighlighted?: boolean,
) {
  const elementRef = useRef<HTMLElement | null>(null);
  const itemRef = useRef(item);
  useLayoutEffect(() => {
    itemRef.current = item;
  }, [item]);
  const registrationId = registration?.registrationId;
  const itemId = registration && item !== null ? registration.getItemId(item) : null;
  const openDelayMs = registration?.openDelayMs ?? 0;

  const registerElement = useCallback(
    (element: HTMLElement | null) => {
      if (!element || !actions || registrationId === undefined) {
        return;
      }
      elementRef.current = element;
      const unregister = actions.registerTriggerElement(element, {
        registrationId,
        itemId,
        getItem: () => itemRef.current,
        openDelayMs,
      });
      return () => {
        elementRef.current = null;
        unregister();
      };
    },
    [actions, itemId, openDelayMs, registrationId],
  );
  // A searchable Select keeps DOM focus in the field as its active descendant moves.
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!keyboardHighlighted || itemId === null || !element || !actions) return;
    actions.onTriggerFocus(element);
    return () => {
      if (store?.isKeyboardInput()) {
        actions.onTriggerBlur(element, element.ownerDocument.activeElement);
      }
    };
  }, [actions, keyboardHighlighted, itemId, store]);
  const isAnchor = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () =>
      store && registrationId !== undefined && itemId !== null
        ? store.isAnchorSlot(registrationId, itemId)
        : false,
    () => false,
  );
  return { registerElement, isAnchor, registrationId, itemId };
}

function TooltipItem<TItem>({
  item,
  asChild = false,
  keyboardHighlighted,
  children,
  className,
}: TooltipItemProps<TItem>) {
  const actions = useOptionalTooltipStableActions();
  const registration = useOptionalTooltipRegistrationContext<TItem>();
  const store = useOptionalTooltipInteractionStore();
  const { registerElement, isAnchor, registrationId, itemId } = useTooltipElementRegistration(
    item,
    registration,
    actions,
    store,
    keyboardHighlighted,
  );
  const isHighlighted = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () =>
      store && registrationId !== undefined && itemId !== null
        ? store.isItemHighlighted(registrationId, itemId)
        : false,
    () => false,
  );
  const isPointerHover = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () =>
      store && registrationId !== undefined && itemId !== null
        ? store.isPointerHighlightSlot(registrationId, itemId)
        : false,
    () => false,
  );
  const menuHighlight = useMemo(
    () => ({ highlighted: isHighlighted, pointer: isPointerHover }),
    [isHighlighted, isPointerHover],
  );

  if (!registration || !actions) {
    return children;
  }
  const triggerProps =
    item !== null
      ? actions.getTriggerProps(
          registration.registrationId,
          item,
          registration.getItemId,
          registration.openDelayMs,
        )
      : null;

  const Trigger = asChild ? Slot : "div";
  return (
    <TooltipItemMenuHighlightContext.Provider value={item !== null ? menuHighlight : null}>
      <Trigger
        ref={registerElement}
        data-slot={asChild ? undefined : "tooltip-trigger"}
        {...describeTrigger(
          asChild,
          children,
          isAnchor ? tooltipContentId(registration.registrationId) : undefined,
        )}
        className={cn(!asChild && "flex w-full min-w-0", className)}
        {...(triggerProps === null ? {} : { onPointerEnter: triggerProps.onPointerEnter })}
        onFocus={(event) => {
          actions.onTriggerFocus(event.currentTarget);
        }}
        onBlur={(event) => {
          actions.onTriggerBlur(event.currentTarget, event.relatedTarget);
        }}
        onPointerDown={() => {
          if (itemId !== null) {
            actions.onTriggerPointerDown(registration.registrationId, itemId);
          }
        }}
      />
    </TooltipItemMenuHighlightContext.Provider>
  );
}
TooltipItem.displayName = "TooltipItem";

function TooltipTrigger({
  item: itemProp,
  keyboardHighlighted,
  asChild = false,
  children,
  ref,
  className,
  "aria-describedby": ariaDescribedByProp,
  onPointerEnter: onPointerEnterProp,
  onPointerDown: onPointerDownProp,
  onFocus: onFocusProp,
  onBlur: onBlurProp,
  ...props
}: ComponentProps<"button"> & {
  asChild?: boolean;
  keyboardHighlighted?: boolean;
  item?: TooltipSwitchItem;
}) {
  const actions = useOptionalTooltipStableActions();
  const registration = useOptionalTooltipRegistrationContext();
  const store = useOptionalTooltipInteractionStore();
  const autoId = useId();
  const switchItem = useMemo(
    (): TooltipSwitchItem => itemProp ?? { id: autoId },
    [autoId, itemProp],
  );
  const { registerElement, isAnchor, registrationId, itemId } = useTooltipElementRegistration(
    switchItem,
    registration,
    actions,
    store,
    keyboardHighlighted,
  );
  const isPointerHover = useSyncExternalStore(
    store ? store.subscribe : NOOP_SUBSCRIBE,
    () =>
      store && registrationId !== undefined && itemId !== null
        ? store.isPointerHighlightSlot(registrationId, itemId)
        : false,
    () => false,
  );
  const composedRef = useCallback(
    (element: HTMLElement | null) => {
      const unregister = registerElement(element);
      const cleanupForwardedRef = composeElementRef(ref as Ref<HTMLElement>, element);
      return () => {
        unregister?.();
        if (typeof cleanupForwardedRef === "function") {
          cleanupForwardedRef();
        } else {
          composeElementRef(ref as Ref<HTMLElement>, null);
        }
      };
    },
    [ref, registerElement],
  );

  if (!actions || !registration) {
    const Trigger = asChild ? Slot : "button";
    return (
      <Trigger
        ref={ref}
        data-slot="tooltip-trigger"
        className={className}
        {...describeTrigger(asChild, children, undefined, ariaDescribedByProp)}
        {...(onPointerEnterProp === undefined ? {} : { onPointerEnter: onPointerEnterProp })}
        {...(onPointerDownProp === undefined ? {} : { onPointerDown: onPointerDownProp })}
        {...(onFocusProp === undefined ? {} : { onFocus: onFocusProp })}
        {...(onBlurProp === undefined ? {} : { onBlur: onBlurProp })}
        {...props}
      />
    );
  }

  const { onPointerEnter } = actions.getTriggerProps(
    registration.registrationId,
    switchItem,
    registration.getItemId,
    registration.openDelayMs,
  );
  const Component = asChild ? Slot : "span";
  return (
    <Component
      {...props}
      ref={composedRef}
      data-slot="tooltip-trigger"
      data-pointer-hover={isPointerHover ? "" : undefined}
      {...describeTrigger(
        asChild,
        children,
        isAnchor ? tooltipContentId(registration.registrationId) : undefined,
        ariaDescribedByProp,
      )}
      className={cn(!asChild && "inline-flex min-w-0", className)}
      onPointerEnter={(event: ReactPointerEvent<HTMLElement>) => {
        onPointerEnter(event);
        onPointerEnterProp?.(event as ReactPointerEvent<HTMLButtonElement>);
      }}
      onPointerDown={(event: ReactPointerEvent<HTMLElement>) => {
        if (itemId !== null) {
          actions.onTriggerPointerDown(registration.registrationId, itemId);
        }
        onPointerDownProp?.(event as ReactPointerEvent<HTMLButtonElement>);
      }}
      onFocus={(event) => {
        actions.onTriggerFocus(event.currentTarget);
        onFocusProp?.(event as ReactFocusEvent<HTMLButtonElement>);
      }}
      onBlur={(event) => {
        actions.onTriggerBlur(event.currentTarget, event.relatedTarget);
        onBlurProp?.(event as ReactFocusEvent<HTMLButtonElement>);
      }}
    />
  );
}

function TooltipContent({
  className,
  sideOffset = 0,
  side,
  align,
  collisionPadding,
  appearance = "compact",
  resolveClassName,
  children,
  onEscapeKeyDown,
  onAnimationEnd,
}: Omit<TooltipContentRegistration, "render"> & {
  children: ReactNode | ((activeItem: unknown) => ReactNode);
}) {
  const stableRegistration = useTooltipStableRegistration();
  const store = useTooltipInteractionStore();
  const { registrationId } = useTooltipRegistrationContext();
  const childrenRef = useRef(children);
  const resolveClassNameRef = useRef(resolveClassName);

  useLayoutEffect(() => {
    childrenRef.current = children;
    resolveClassNameRef.current = resolveClassName;
    const render = (activeItem: unknown) => {
      const currentChildren = childrenRef.current;
      if (typeof currentChildren === "function") {
        return currentChildren(activeItem ?? null);
      }
      return activeItem ? currentChildren : null;
    };

    stableRegistration.registerContent(registrationId, {
      ...(side === undefined ? {} : { side }),
      sideOffset,
      ...(align === undefined ? {} : { align }),
      ...(collisionPadding === undefined ? {} : { collisionPadding }),
      appearance,
      ...(className === undefined ? {} : { className }),
      resolveClassName: (activeItem) => resolveClassNameRef.current?.(activeItem),
      ...(onEscapeKeyDown === undefined ? {} : { onEscapeKeyDown }),
      ...(onAnimationEnd === undefined ? {} : { onAnimationEnd }),
      render,
    });
    store.bumpContentHostRevision(registrationId);
  });

  useLayoutEffect(() => {
    return () => {
      stableRegistration.unregisterContent(registrationId);
    };
  }, [registrationId, stableRegistration]);

  return null;
}
TooltipContent.displayName = "TooltipContent";

const Tooltip = Object.assign(TooltipRoot, {
  Zone: TooltipZone,
  Item: TooltipItem,
});

export { Tooltip, TooltipContent, TooltipItem, TooltipTrigger, TooltipZone };
