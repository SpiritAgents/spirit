import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import {
  createTooltipInteractionStore,
  type TooltipInteractionStore,
} from "./tooltip-item-interaction-store.js";
import {
  GlobalTooltipSwitchStateModel,
  TOOLTIP_COMPANION_OVERLAY_SELECTOR,
  isClientPointWithinTooltipCompanionOverlays,
  isEventTargetWithinTooltipCompanionOverlays,
  isPointerOverTooltipCompanionOverlays,
  tooltipSwitchSlotKey,
  tooltipSwitchSlotsEqual,
  type TooltipSwitchSlotKey,
} from "./tooltip-switch-registry.js";

const DEFAULT_ANCHORED_ITEM_SWITCH_OPEN_DELAY_MS = 400;
const DEFAULT_ANCHORED_ITEM_SWITCH_CLOSE_DELAY_MS = 120;
/** Keep the anchor highlighted until the tooltip has had time to exit. */
const DEFAULT_ANCHORED_ITEM_SWITCH_ANCHOR_LINGER_MS = 220;

type AnchoredItemSwitchTriggerProps = {
  onPointerEnter: (event?: ReactPointerEvent) => void;
  isHighlighted: boolean;
  isAnchor: boolean;
};

export type TooltipSwitchOpenKind = "closed" | "delayed" | "instant";

export type UseGlobalTooltipSwitchOptions = {
  defaultOpenDelayMs?: number;
  defaultCloseDelayMs?: number;
  defaultAnchorLingerMs?: number;
  interactionStore?: TooltipInteractionStore;
  onRegistrationOpenChange?: (registrationId: string, open: boolean) => void;
};

type TooltipAnchor = {
  registrationId: string;
  target: HTMLElement | { getBoundingClientRect(): DOMRect };
  container: HTMLElement | null;
};

export type TooltipTriggerRegistration = {
  registrationId: string;
  itemId: string | null;
  getItem: () => unknown | null;
  openDelayMs: number;
};

type PointerTarget = TooltipTriggerRegistration & { element: HTMLElement };
type RegistrationTiming = {
  closeDelayMs?: number;
  anchorLingerMs?: number;
  disableHoverableContent?: boolean;
  disabled?: boolean;
};
type ClientPoint = { clientX: number; clientY: number };

const TABBABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const ANCHOR_FOCUSABLE_SELECTOR =
  '[role="menuitem"]:not([data-disabled]):not([aria-disabled="true"]), [role="menuitemcheckbox"]:not([data-disabled]):not([aria-disabled="true"]), [role="menuitemradio"]:not([data-disabled]):not([aria-disabled="true"]), button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function isElementTabbable(element: HTMLElement): boolean {
  if (
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hidden ||
    element.tabIndex < 0
  ) {
    return false;
  }
  if (element.closest('[hidden], [inert], [aria-hidden="true"]') !== null) {
    return false;
  }
  if (typeof element.checkVisibility === "function") {
    return element.checkVisibility({ checkVisibilityCSS: true });
  }
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden";
}

function getTabbableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
    isElementTabbable,
  );
}

function resolveAnchorFocusTarget(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor || !anchor.isConnected) {
    return null;
  }
  const input = anchor
    .closest('[data-slot="select-content"]')
    ?.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (input) return input;
  if (anchor.matches(ANCHOR_FOCUSABLE_SELECTOR)) {
    return anchor;
  }
  return anchor.querySelector<HTMLElement>(ANCHOR_FOCUSABLE_SELECTOR);
}

function resolveEventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) {
    return target;
  }
  if (target instanceof Node) {
    return target.parentElement;
  }
  return null;
}

function isRelatedTargetInDifferentCompanionOverlay(
  element: HTMLElement,
  relatedTarget: EventTarget | null,
): boolean {
  if (!(relatedTarget instanceof Element)) {
    return false;
  }
  const companionOverlay = relatedTarget.closest(TOOLTIP_COMPANION_OVERLAY_SELECTOR);
  return companionOverlay !== null && !companionOverlay.contains(element);
}

export type UseGlobalTooltipSwitchResult = {
  open: boolean;
  openKind: TooltipSwitchOpenKind;
  openSessionId: number;
  anchorSlot: TooltipSwitchSlotKey | null;
  anchor: TooltipAnchor | null;
  contentActiveItem: unknown | null;
  contentRef: RefObject<HTMLDivElement | null>;
  registerTriggerZone: (registrationId: string, zone: HTMLDivElement | null) => void;
  unregisterTriggerZone: (registrationId: string) => void;
  registerTriggerElement: (
    element: HTMLElement,
    registration: TooltipTriggerRegistration,
  ) => () => void;
  setRegistrationTiming: (registrationId: string, timing: RegistrationTiming) => void;
  getTriggerProps: <TItem>(
    registrationId: string,
    item: TItem,
    getItemId: (item: TItem) => string,
    openDelayMs: number,
  ) => AnchoredItemSwitchTriggerProps;
  onTriggerZonePointerLeave: (
    registrationId: string,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => void;
  onTriggerFocus: (element: HTMLElement) => void;
  onTriggerBlur: (element: HTMLElement, relatedTarget: EventTarget | null) => void;
  dismissActiveItem: () => void;
  dismissIfOpen: () => void;
  dismissWithin: (container: HTMLElement | null) => void;
  onTriggerPointerDown: (registrationId: string, itemId: string) => void;
  isRegistrationHoverableContent: (registrationId: string | null) => boolean;
  isAnchorSlot: (registrationId: string, itemId: string) => boolean;
  onContentPointerEnter: () => void;
};

export function useGlobalTooltipSwitch({
  defaultOpenDelayMs = DEFAULT_ANCHORED_ITEM_SWITCH_OPEN_DELAY_MS,
  defaultCloseDelayMs = DEFAULT_ANCHORED_ITEM_SWITCH_CLOSE_DELAY_MS,
  defaultAnchorLingerMs = DEFAULT_ANCHORED_ITEM_SWITCH_ANCHOR_LINGER_MS,
  interactionStore: interactionStoreProp,
  onRegistrationOpenChange,
}: UseGlobalTooltipSwitchOptions = {}): UseGlobalTooltipSwitchResult {
  const [fallbackStore] = useState(createTooltipInteractionStore);
  const interactionStore = interactionStoreProp ?? fallbackStore;
  const onRegistrationOpenChangeRef = useRef(onRegistrationOpenChange);
  useLayoutEffect(() => {
    onRegistrationOpenChangeRef.current = onRegistrationOpenChange;
  }, [onRegistrationOpenChange]);
  const [activeSlot, setActiveSlot] = useState<TooltipSwitchSlotKey | null>(null);
  const [activeItem, setActiveItem] = useState<unknown | null>(null);
  const [lingerAnchorSlot, setLingerAnchorSlot] = useState<TooltipSwitchSlotKey | null>(null);
  const [lingerActiveItem, setLingerActiveItem] = useState<unknown | null>(null);
  const [openKind, setOpenKind] = useState<TooltipSwitchOpenKind>("closed");
  const [openSessionId, setOpenSessionId] = useState(0);

  const hoverOpenTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lingerClearTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeItemRef = useRef<unknown | null>(null);
  const activeSlotRef = useRef<TooltipSwitchSlotKey | null>(null);
  const pointerSlotRef = useRef<TooltipSwitchSlotKey | null>(null);
  const pendingTargetRef = useRef<{ target: PointerTarget; ready: boolean } | null>(null);
  const lingerActiveItemRef = useRef<unknown | null>(null);
  const anchorElementRef = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<TooltipAnchor | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerElementsRef = useRef(new Map<HTMLElement, TooltipTriggerRegistration>());
  const triggerZonesRef = useRef(new Map<string, HTMLDivElement>());
  const zoneElementCountsRef = useRef(new Map<Element, number>());
  const timingRef = useRef(new Map<string, RegistrationTiming>());
  const pointerDismissedRegistrationsRef = useRef(new Set<string>());
  const pointerRef = useRef<ClientPoint | null>(null);
  const latestPointerTargetRef = useRef<Element | null>(null);
  const pointerZoneRef = useRef<Element | null>(null);
  const reconcileNeedsHitTestRef = useRef(false);
  const keyboardInputRef = useRef(false);
  const mountedRef = useRef(false);
  const reconcileFrameRef = useRef<number | null>(null);
  const reconcileRef = useRef<() => void>(() => {});

  const findTriggerAndZone = useCallback(
    (
      start: Element | null,
    ): { triggerElement: HTMLElement | null; zoneElement: Element | null } => {
      let triggerElement: HTMLElement | null = null;
      let zoneElement: Element | null = null;
      let element: Element | null = start;
      const triggers = triggerElementsRef.current;
      const zones = zoneElementCountsRef.current;
      while (element) {
        if (triggerElement === null && triggers.has(element as HTMLElement)) {
          triggerElement = element as HTMLElement;
        }
        if (zoneElement === null && zones.has(element)) {
          zoneElement = element;
        }
        if (triggerElement !== null && zoneElement !== null) {
          break;
        }
        element = element.parentElement;
      }
      return { triggerElement, zoneElement };
    },
    [],
  );

  const schedulePointerReconcile = useCallback((needsHitTest = true) => {
    if (needsHitTest) {
      reconcileNeedsHitTestRef.current = true;
    }
    if (
      !mountedRef.current ||
      reconcileFrameRef.current !== null ||
      (!activeSlotRef.current &&
        triggerElementsRef.current.size === 0 &&
        pendingTargetRef.current === null &&
        pointerDismissedRegistrationsRef.current.size === 0) ||
      (!activeSlotRef.current && (!pointerRef.current || keyboardInputRef.current))
    ) {
      return;
    }
    reconcileFrameRef.current = requestAnimationFrame(() => {
      reconcileFrameRef.current = null;
      reconcileRef.current();
    });
  }, []);

  const clearHoverOpenTimer = useCallback(() => {
    if (hoverOpenTimerRef.current !== undefined) {
      clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = undefined;
    }
    pendingTargetRef.current = null;
  }, []);

  const clearHoverCloseTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== undefined) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = undefined;
    }
  }, []);

  const clearPointerHighlight = useCallback(() => {
    pointerSlotRef.current = null;
    interactionStore.setPointerHighlightSlot(null);
    interactionStore.setActiveHighlightSlot(null);
  }, [interactionStore]);

  const clearLinger = useCallback(() => {
    if (lingerClearTimerRef.current !== undefined) {
      clearTimeout(lingerClearTimerRef.current);
      lingerClearTimerRef.current = undefined;
    }
    lingerActiveItemRef.current = null;
    setLingerAnchorSlot(null);
    setLingerActiveItem(null);
  }, []);

  const commitClose = useCallback(() => {
    clearHoverOpenTimer();
    clearHoverCloseTimer();
    clearPointerHighlight();
    const closingSlot = activeSlotRef.current;
    if (!closingSlot) {
      return;
    }
    const closingItem = activeItemRef.current;
    // Exit in place even when a virtualized list scrolls the row away.
    const element = anchorElementRef.current;
    if (element?.isConnected) {
      const rect = element.getBoundingClientRect();
      setAnchor(
        (current) => current && { ...current, target: { getBoundingClientRect: () => rect } },
      );
    }
    activeSlotRef.current = null;
    activeItemRef.current = null;
    lingerActiveItemRef.current = closingItem;
    setActiveSlot(null);
    setActiveItem(null);
    setLingerAnchorSlot(closingSlot);
    setLingerActiveItem(closingItem);
    setOpenKind("closed");
    interactionStore.setAnchorSlot(closingSlot);
    onRegistrationOpenChangeRef.current?.(closingSlot.registrationId, false);

    const anchorLingerMs =
      timingRef.current.get(closingSlot.registrationId)?.anchorLingerMs ?? defaultAnchorLingerMs;
    lingerClearTimerRef.current = setTimeout(() => {
      lingerClearTimerRef.current = undefined;
      anchorElementRef.current = null;
      setLingerAnchorSlot(null);
      interactionStore.setAnchorSlot(null);
    }, anchorLingerMs);
  }, [
    clearHoverCloseTimer,
    clearHoverOpenTimer,
    clearPointerHighlight,
    defaultAnchorLingerMs,
    interactionStore,
  ]);

  const dismissWithin = useCallback(
    (container: HTMLElement | null) => {
      const target = pendingTargetRef.current?.target.element ?? anchorElementRef.current;
      if (container?.contains(target)) commitClose();
    },
    [commitClose],
  );

  useLayoutEffect(() => {
    if (lingerActiveItem === null) {
      return;
    }
    // The exit starts when the closed state is painted, after commitClose has run.
    const exit = contentRef.current
      ?.getAnimations?.()
      .find((animation) => "animationName" in animation && animation.animationName === "exit");
    const clearContent = () => {
      setAnchor(null);
      lingerActiveItemRef.current = null;
      setLingerActiveItem(null);
    };
    if (!exit) {
      clearContent();
      return;
    }
    exit.addEventListener("finish", clearContent);
    exit.addEventListener("cancel", clearContent);
    return () => {
      exit.removeEventListener("finish", clearContent);
      exit.removeEventListener("cancel", clearContent);
    };
  }, [lingerActiveItem]);

  const scheduleHoverClose = useCallback(() => {
    clearHoverOpenTimer();
    if (!activeSlotRef.current || hoverCloseTimerRef.current !== undefined) {
      return;
    }
    const closeDelayMs =
      timingRef.current.get(activeSlotRef.current.registrationId)?.closeDelayMs ??
      defaultCloseDelayMs;
    hoverCloseTimerRef.current = setTimeout(commitClose, closeDelayMs);
  }, [clearHoverOpenTimer, commitClose, defaultCloseDelayMs]);

  const isRegistrationHoverableContent = useCallback((registrationId: string | null) => {
    return !registrationId || !timingRef.current.get(registrationId)?.disableHoverableContent;
  }, []);

  const activateTarget = useCallback(
    (target: PointerTarget & { itemId: string }, item: unknown, kind: TooltipSwitchOpenKind) => {
      const slot = tooltipSwitchSlotKey(target.registrationId, target.itemId);
      const previousSlot = activeSlotRef.current;
      clearLinger();
      if (previousSlot === null || previousSlot.registrationId !== slot.registrationId) {
        setOpenSessionId((id) => id + 1);
      }
      anchorElementRef.current = target.element;
      // A global tooltip has no SDK trigger. Mount it in its owning top-layer popup so
      // its controls remain inside the parent's focus and outside-press boundaries.
      setAnchor({
        registrationId: target.registrationId,
        target: target.element,
        container: target.element.closest("[popover]"),
      });
      activeSlotRef.current = slot;
      activeItemRef.current = item;
      setActiveSlot(slot);
      setActiveItem(item);
      setOpenKind(kind);
      interactionStore.setAnchorSlot(slot);
      interactionStore.setActiveHighlightSlot(slot);
      if (previousSlot !== null && previousSlot.registrationId !== slot.registrationId) {
        onRegistrationOpenChangeRef.current?.(previousSlot.registrationId, false);
      }
      if (previousSlot === null || previousSlot.registrationId !== slot.registrationId) {
        onRegistrationOpenChangeRef.current?.(slot.registrationId, true);
      }
    },
    [clearLinger, interactionStore],
  );

  const enterTarget = useCallback(
    (target: PointerTarget) => {
      const item = target.getItem();
      if (
        target.itemId === null ||
        item === null ||
        timingRef.current.get(target.registrationId)?.disabled ||
        pointerDismissedRegistrationsRef.current.has(target.registrationId)
      ) {
        clearPointerHighlight();
        scheduleHoverClose();
        return;
      }
      const resolvedTarget = { ...target, itemId: target.itemId };
      const slot = tooltipSwitchSlotKey(target.registrationId, target.itemId);
      pointerSlotRef.current = slot;
      interactionStore.setPointerHighlightSlot(slot);
      clearHoverCloseTimer();
      if (
        tooltipSwitchSlotsEqual(activeSlotRef.current, slot) &&
        anchorElementRef.current === target.element
      ) {
        return;
      }
      if (activeItemRef.current !== null || lingerActiveItemRef.current !== null) {
        clearHoverOpenTimer();
        activateTarget(resolvedTarget, item, "instant");
        return;
      }
      const pending = pendingTargetRef.current;
      if (
        pending?.target.element === target.element &&
        pending.target.registrationId === target.registrationId &&
        pending.target.itemId === target.itemId
      ) {
        if (pending.ready) {
          clearHoverOpenTimer();
          activateTarget(resolvedTarget, item, "delayed");
        }
        return;
      }
      clearHoverOpenTimer();
      if (target.openDelayMs === 0) {
        activateTarget(resolvedTarget, item, "delayed");
        return;
      }
      const nextPending = { target, ready: false };
      pendingTargetRef.current = nextPending;
      hoverOpenTimerRef.current = setTimeout(() => {
        hoverOpenTimerRef.current = undefined;
        nextPending.ready = true;
        schedulePointerReconcile(true);
      }, target.openDelayMs ?? defaultOpenDelayMs);
    },
    [
      activateTarget,
      clearHoverCloseTimer,
      clearHoverOpenTimer,
      clearPointerHighlight,
      defaultOpenDelayMs,
      interactionStore,
      scheduleHoverClose,
      schedulePointerReconcile,
    ],
  );

  const reconcilePointer = useCallback(() => {
    const useHitTest = reconcileNeedsHitTestRef.current;
    reconcileNeedsHitTestRef.current = false;

    const active = activeSlotRef.current;
    const anchor = anchorElementRef.current;
    const anchorRegistration = anchor ? triggerElementsRef.current.get(anchor) : undefined;
    // A virtualized or filtered-out source can disappear while its detail is hovered.
    if (
      active &&
      (!anchor?.isConnected ||
        timingRef.current.get(active.registrationId)?.disabled ||
        anchorRegistration?.registrationId !== active.registrationId ||
        anchorRegistration.itemId !== active.itemId)
    ) {
      commitClose();
    }
    const point = pointerRef.current;
    if (!point || keyboardInputRef.current) {
      return;
    }
    // Pointer events already provide `event.target` directly; reserve full-document
    // `elementFromPoint` hit-testing for scroll/wheel/timer/layout reconciliations where
    // elements can move underneath a stationary pointer without boundary events.
    let hit: Element | null;
    const knownTarget = latestPointerTargetRef.current;
    if (!useHitTest && knownTarget?.isConnected) {
      hit = knownTarget;
    } else {
      // jsdom does not always implement elementFromPoint; an unavailable hit test means no hit.
      hit =
        typeof document.elementFromPoint === "function"
          ? document.elementFromPoint(point.clientX, point.clientY)
          : null;
      latestPointerTargetRef.current = hit;
      pointerZoneRef.current = findTriggerAndZone(hit).zoneElement;
    }
    for (const registrationId of pointerDismissedRegistrationsRef.current) {
      if (!hit || !triggerZonesRef.current.get(registrationId)?.contains(hit)) {
        pointerDismissedRegistrationsRef.current.delete(registrationId);
      }
    }
    let element: Element | null = hit;
    while (element) {
      const registration = triggerElementsRef.current.get(element as HTMLElement);
      if (registration) {
        enterTarget({ ...registration, element: element as HTMLElement });
        return;
      }
      element = element.parentElement;
    }
    pointerSlotRef.current = null;
    interactionStore.setPointerHighlightSlot(null);
    const currentActive = activeSlotRef.current;
    if (
      currentActive &&
      isRegistrationHoverableContent(currentActive.registrationId) &&
      (contentRef.current?.contains(hit) ||
        isEventTargetWithinTooltipCompanionOverlays(hit) ||
        (useHitTest
          ? isPointerOverTooltipCompanionOverlays(point.clientX, point.clientY)
          : isClientPointWithinTooltipCompanionOverlays(point.clientX, point.clientY)))
    ) {
      clearHoverOpenTimer();
      clearHoverCloseTimer();
      interactionStore.setActiveHighlightSlot(currentActive);
      return;
    }
    interactionStore.setActiveHighlightSlot(null);
    scheduleHoverClose();
  }, [
    clearHoverCloseTimer,
    clearHoverOpenTimer,
    commitClose,
    enterTarget,
    findTriggerAndZone,
    interactionStore,
    isRegistrationHoverableContent,
    scheduleHoverClose,
  ]);
  useLayoutEffect(() => {
    reconcileRef.current = reconcilePointer;
  }, [reconcilePointer]);

  const recordPointer = useCallback(
    (
      event: ClientPoint & { pointerType?: string; target?: EventTarget | null },
      explicitPointerInput = false,
      overrideTarget?: Element | null,
    ) => {
      if (event.pointerType === "touch") {
        pointerRef.current = null;
        latestPointerTargetRef.current = null;
        pointerZoneRef.current = null;
        commitClose();
        return;
      }
      const previous = pointerRef.current;
      const moved =
        !previous || previous.clientX !== event.clientX || previous.clientY !== event.clientY;
      pointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      // Keyboard scrolling may itself cause boundary events at unchanged coordinates.
      if (moved || explicitPointerInput) {
        keyboardInputRef.current = false;
        interactionStore.setKeyboardInput(false);
      }

      const targetElement =
        overrideTarget !== undefined ? overrideTarget : resolveEventElement(event.target ?? null);
      if (targetElement === null) {
        latestPointerTargetRef.current = null;
        schedulePointerReconcile(true);
        return;
      }

      latestPointerTargetRef.current = targetElement;
      const { triggerElement, zoneElement } = findTriggerAndZone(targetElement);
      pointerZoneRef.current = zoneElement;

      if (triggerElement === null) {
        if (
          activeSlotRef.current === null &&
          pendingTargetRef.current === null &&
          pointerSlotRef.current === null &&
          pointerDismissedRegistrationsRef.current.size === 0
        ) {
          return;
        }
        schedulePointerReconcile(false);
        return;
      }

      // Skip scheduling redundant rAF work while moving within the same already-tracked trigger.
      const reg = triggerElementsRef.current.get(triggerElement);
      if (
        reg &&
        reg.itemId !== null &&
        pointerDismissedRegistrationsRef.current.size === 0 &&
        !timingRef.current.get(reg.registrationId)?.disabled
      ) {
        const slot = tooltipSwitchSlotKey(reg.registrationId, reg.itemId);
        if (tooltipSwitchSlotsEqual(pointerSlotRef.current, slot)) {
          const isSameActive =
            tooltipSwitchSlotsEqual(activeSlotRef.current, slot) &&
            anchorElementRef.current === triggerElement &&
            hoverCloseTimerRef.current === undefined;
          const pending = pendingTargetRef.current;
          const isSamePending =
            pending !== null &&
            !pending.ready &&
            pending.target.element === triggerElement &&
            pending.target.registrationId === reg.registrationId &&
            pending.target.itemId === reg.itemId;
          if (isSameActive || isSamePending) {
            return;
          }
        }
      }

      schedulePointerReconcile(false);
    },
    [commitClose, findTriggerAndZone, interactionStore, schedulePointerReconcile],
  );

  const registerTriggerElement = useCallback(
    (element: HTMLElement, registration: TooltipTriggerRegistration) => {
      triggerElementsRef.current.set(element, registration);
      const zone = triggerZonesRef.current.get(registration.registrationId);
      const latestTarget = latestPointerTargetRef.current;
      const pointerInZone =
        zone !== undefined &&
        (pointerZoneRef.current === zone || (latestTarget !== null && zone.contains(latestTarget)));
      const shouldReconcileOnMount =
        activeSlotRef.current !== null || pendingTargetRef.current !== null || pointerInZone;
      if (shouldReconcileOnMount) {
        schedulePointerReconcile(true);
      }
      return () => {
        if (triggerElementsRef.current.get(element) === registration) {
          triggerElementsRef.current.delete(element);
          const affectsActiveOrPending =
            anchorElementRef.current === element ||
            pendingTargetRef.current?.target.element === element ||
            (activeSlotRef.current?.registrationId === registration.registrationId &&
              activeSlotRef.current.itemId === registration.itemId) ||
            (pointerSlotRef.current?.registrationId === registration.registrationId &&
              pointerSlotRef.current.itemId === registration.itemId);
          if (affectsActiveOrPending) {
            schedulePointerReconcile(true);
          }
        }
      };
    },
    [schedulePointerReconcile],
  );

  const registerTriggerZone = useCallback(
    (registrationId: string, zone: HTMLDivElement | null) => {
      const previous = triggerZonesRef.current.get(registrationId);
      if (previous === zone) {
        return;
      }
      if (previous) {
        const nextCount = (zoneElementCountsRef.current.get(previous) ?? 1) - 1;
        if (nextCount <= 0) {
          zoneElementCountsRef.current.delete(previous);
          if (pointerZoneRef.current === previous) {
            pointerZoneRef.current = null;
          }
        } else {
          zoneElementCountsRef.current.set(previous, nextCount);
        }
      }
      if (zone) {
        triggerZonesRef.current.set(registrationId, zone);
        zoneElementCountsRef.current.set(zone, (zoneElementCountsRef.current.get(zone) ?? 0) + 1);
        const latestTarget = latestPointerTargetRef.current;
        if (latestTarget && zone.contains(latestTarget)) {
          pointerZoneRef.current = findTriggerAndZone(latestTarget).zoneElement;
          if (
            pointerRef.current !== null &&
            !keyboardInputRef.current &&
            triggerElementsRef.current.size > 0
          ) {
            schedulePointerReconcile(true);
          }
        }
      } else {
        triggerZonesRef.current.delete(registrationId);
      }
    },
    [findTriggerAndZone, schedulePointerReconcile],
  );

  const unregisterTriggerZone = useCallback(
    (registrationId: string) => {
      const previous = triggerZonesRef.current.get(registrationId);
      if (previous) {
        const nextCount = (zoneElementCountsRef.current.get(previous) ?? 1) - 1;
        if (nextCount <= 0) {
          zoneElementCountsRef.current.delete(previous);
          if (pointerZoneRef.current === previous) {
            pointerZoneRef.current = null;
          }
        } else {
          zoneElementCountsRef.current.set(previous, nextCount);
        }
      }
      triggerZonesRef.current.delete(registrationId);
      timingRef.current.delete(registrationId);
      pointerDismissedRegistrationsRef.current.delete(registrationId);
      const affectsTracked =
        activeSlotRef.current?.registrationId === registrationId ||
        pendingTargetRef.current?.target.registrationId === registrationId ||
        pointerSlotRef.current?.registrationId === registrationId;
      if (affectsTracked) {
        schedulePointerReconcile(true);
      }
    },
    [schedulePointerReconcile],
  );

  const getTriggerProps = useCallback(
    <TItem>(
      registrationId: string,
      item: TItem,
      getItemId: (item: TItem) => string,
      openDelayMs: number,
    ): AnchoredItemSwitchTriggerProps => {
      const itemId = getItemId(item);
      return {
        onPointerEnter: (event?: ReactPointerEvent) => {
          if (event) {
            const currentTarget =
              event.currentTarget instanceof Element ? event.currentTarget : null;
            recordPointer(event, false, currentTarget);
            // Replace visible content before the next reconcile frame; waiting would briefly render
            // the previous item while the new target is still loading its presentation.
            if (
              !keyboardInputRef.current &&
              (activeItemRef.current !== null || lingerActiveItemRef.current !== null)
            ) {
              enterTarget({
                registrationId,
                itemId,
                getItem: () => item,
                openDelayMs,
                element: event.currentTarget as HTMLElement,
              });
            }
          } else {
            schedulePointerReconcile(true);
          }
        },
        isHighlighted: interactionStore.isItemHighlighted(registrationId, itemId),
        isAnchor: interactionStore.isAnchorSlot(registrationId, itemId),
      };
    },
    [enterTarget, interactionStore, recordPointer, schedulePointerReconcile],
  );

  const onTriggerZonePointerLeave = useCallback(
    (_registrationId: string, _event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        activeSlotRef.current !== null ||
        pendingTargetRef.current !== null ||
        pointerSlotRef.current !== null ||
        pointerDismissedRegistrationsRef.current.size > 0 ||
        pointerZoneRef.current !== null
      ) {
        schedulePointerReconcile(true);
      }
    },
    [schedulePointerReconcile],
  );

  const onTriggerFocus = useCallback(
    (element: HTMLElement) => {
      const registration = triggerElementsRef.current.get(element);
      const item = registration?.getItem();
      if (
        !registration ||
        registration.itemId === null ||
        item === null ||
        timingRef.current.get(registration.registrationId)?.disabled
      ) {
        return;
      }

      if (!keyboardInputRef.current) {
        // A popup can restore visible focus from a search field even after a pointer selection.
        if (!element.matches('[aria-haspopup][aria-expanded="false"]:focus-visible')) return;
        keyboardInputRef.current = true;
        interactionStore.setKeyboardInput(true);
      }

      const target: PointerTarget & { itemId: string } = {
        ...registration,
        element,
        itemId: registration.itemId,
      };
      const slot = tooltipSwitchSlotKey(target.registrationId, target.itemId);
      pointerSlotRef.current = null;
      interactionStore.setPointerHighlightSlot(null);
      pointerDismissedRegistrationsRef.current.delete(target.registrationId);
      clearHoverCloseTimer();
      if (
        tooltipSwitchSlotsEqual(activeSlotRef.current, slot) &&
        anchorElementRef.current === target.element
      ) {
        return;
      }
      if (activeItemRef.current !== null || lingerActiveItemRef.current !== null) {
        clearHoverOpenTimer();
        activateTarget(target, item, "instant");
        return;
      }

      const pending = pendingTargetRef.current;
      if (
        pending?.target.element === target.element &&
        pending.target.registrationId === target.registrationId &&
        pending.target.itemId === target.itemId
      ) {
        return;
      }
      clearHoverOpenTimer();
      if (target.openDelayMs === 0) {
        activateTarget(target, item, "delayed");
        return;
      }

      const nextPending = { target, ready: false };
      pendingTargetRef.current = nextPending;
      hoverOpenTimerRef.current = setTimeout(() => {
        hoverOpenTimerRef.current = undefined;
        const owner = target.element.ownerDocument;
        const focusedElement = owner.activeElement;
        const activeDescendant = focusedElement?.getAttribute("aria-activedescendant");
        if (
          !keyboardInputRef.current ||
          (!target.element.contains(focusedElement) &&
            (!activeDescendant ||
              !target.element.contains(owner.getElementById(activeDescendant)))) ||
          timingRef.current.get(target.registrationId)?.disabled
        ) {
          if (pendingTargetRef.current === nextPending) {
            clearHoverOpenTimer();
          }
          return;
        }
        pendingTargetRef.current = null;
        activateTarget(target, target.getItem(), "delayed");
      }, target.openDelayMs ?? defaultOpenDelayMs);
    },
    [
      activateTarget,
      clearHoverCloseTimer,
      clearHoverOpenTimer,
      defaultOpenDelayMs,
      interactionStore,
    ],
  );

  const setRegistrationTiming = useCallback(
    (registrationId: string, timing: RegistrationTiming) => {
      const wasDisabled = timingRef.current.get(registrationId)?.disabled;
      timingRef.current.set(registrationId, timing);
      if (timing.disabled) {
        if (pendingTargetRef.current?.target.registrationId === registrationId) {
          clearHoverOpenTimer();
        }
        if (activeSlotRef.current?.registrationId === registrationId) {
          commitClose();
          return;
        }
      } else if (wasDisabled) {
        // Menu can return focus before React commits the close. Replay that focus
        // only if this trigger still owns it when its hint becomes available.
        const focused = document.activeElement;
        if (
          focused instanceof HTMLElement &&
          triggerElementsRef.current.get(focused)?.registrationId === registrationId
        ) {
          onTriggerFocus(focused);
        }
      }
      const zone = triggerZonesRef.current.get(registrationId);
      const latestTarget = latestPointerTargetRef.current;
      const pointerInZone =
        zone !== undefined &&
        (pointerZoneRef.current === zone || (latestTarget !== null && zone.contains(latestTarget)));
      const affectsTracked =
        activeSlotRef.current?.registrationId === registrationId ||
        pendingTargetRef.current?.target.registrationId === registrationId ||
        pointerSlotRef.current?.registrationId === registrationId ||
        pointerInZone;
      if (affectsTracked) {
        schedulePointerReconcile(true);
      }
    },
    [clearHoverOpenTimer, commitClose, onTriggerFocus, schedulePointerReconcile],
  );

  const onTriggerBlur = useCallback(
    (element: HTMLElement, relatedTarget: EventTarget | null) => {
      if (relatedTarget instanceof Node && element.contains(relatedTarget)) {
        return;
      }
      const registration = triggerElementsRef.current.get(element);
      const entersHoverableOverlay =
        registration !== undefined &&
        isRegistrationHoverableContent(registration.registrationId) &&
        relatedTarget instanceof Node &&
        (contentRef.current?.contains(relatedTarget) === true ||
          isRelatedTargetInDifferentCompanionOverlay(element, relatedTarget));
      if (entersHoverableOverlay) {
        return;
      }
      // A highlighted option can blur after focus has returned to the trigger
      // and started the trigger's own delay during the menu exit animation.
      if (pendingTargetRef.current?.target.element === element) {
        clearHoverOpenTimer();
      }
      const slot =
        registration?.itemId != null
          ? tooltipSwitchSlotKey(registration.registrationId, registration.itemId)
          : null;
      if (slot && tooltipSwitchSlotsEqual(activeSlotRef.current, slot)) {
        scheduleHoverClose();
      }
    },
    [clearHoverOpenTimer, isRegistrationHoverableContent, scheduleHoverClose],
  );

  const onTriggerPointerDown = useCallback(
    (registrationId: string, _itemId: string) => {
      pointerDismissedRegistrationsRef.current.add(registrationId);
      commitClose();
    },
    [commitClose],
  );

  const onContentPointerEnter = useCallback(() => {
    const active = activeSlotRef.current;
    if (active && isRegistrationHoverableContent(active.registrationId)) {
      clearHoverCloseTimer();
      interactionStore.setActiveHighlightSlot(active);
    }
  }, [clearHoverCloseTimer, interactionStore, isRegistrationHoverableContent]);

  useEffect(() => {
    const handlePointer = (event: PointerEvent) => recordPointer(event);
    const handleWheel = (event: WheelEvent) => {
      pointerRef.current = { clientX: event.clientX, clientY: event.clientY };
      keyboardInputRef.current = false;
      interactionStore.setKeyboardInput(false);
      const targetElement = resolveEventElement(event.target);
      latestPointerTargetRef.current = targetElement;
      const { triggerElement, zoneElement } = findTriggerAndZone(targetElement);
      pointerZoneRef.current = zoneElement;
      if (
        activeSlotRef.current !== null ||
        pendingTargetRef.current !== null ||
        pointerSlotRef.current !== null ||
        pointerDismissedRegistrationsRef.current.size > 0 ||
        zoneElement !== null ||
        triggerElement !== null ||
        targetElement === null
      ) {
        schedulePointerReconcile(true);
      }
    };
    const handleScroll = (event: Event) => {
      const hasActiveOrPending =
        activeSlotRef.current !== null ||
        pendingTargetRef.current !== null ||
        pointerSlotRef.current !== null ||
        pointerDismissedRegistrationsRef.current.size > 0;
      const pointerZone = pointerZoneRef.current;
      const inZone = pointerZone !== null && pointerZone.isConnected;
      if (!hasActiveOrPending && !inZone) {
        return;
      }
      const scrollTarget = event.target;
      if (
        scrollTarget instanceof Element &&
        scrollTarget !== document.documentElement &&
        scrollTarget !== document.body
      ) {
        const anchor = anchorElementRef.current;
        const pendingEl = pendingTargetRef.current?.target.element ?? null;
        const latestTarget = latestPointerTargetRef.current;
        const content = contentRef.current;
        const affectsTooltip =
          (anchor !== null && (!anchor.isConnected || scrollTarget.contains(anchor))) ||
          (pendingEl !== null && (!pendingEl.isConnected || scrollTarget.contains(pendingEl))) ||
          (pointerZone !== null && scrollTarget.contains(pointerZone)) ||
          (latestTarget !== null &&
            (!latestTarget.isConnected || scrollTarget.contains(latestTarget))) ||
          (content !== null && scrollTarget.contains(content));
        if (!affectsTooltip) {
          return;
        }
      }
      schedulePointerReconcile(true);
    };
    const handleCompanionTabKey = (event: KeyboardEvent): boolean => {
      if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) {
        return false;
      }
      const active = activeSlotRef.current;
      const content = contentRef.current;
      if (
        !active ||
        !isRegistrationHoverableContent(active.registrationId) ||
        !content ||
        !content.isConnected
      ) {
        return false;
      }
      const target = event.target;
      if (
        target instanceof Node &&
        !content.contains(target) &&
        isEventTargetWithinTooltipCompanionOverlays(target)
      ) {
        return false;
      }
      const tabbables = getTabbableElements(content);
      if (tabbables.length === 0) {
        return false;
      }
      const anchor = anchorElementRef.current;
      if (target instanceof Node && content.contains(target)) {
        const index = target instanceof HTMLElement ? tabbables.indexOf(target) : -1;
        event.preventDefault();
        event.stopPropagation();
        clearHoverOpenTimer();
        clearHoverCloseTimer();
        if (!event.shiftKey) {
          if (index >= 0 && index < tabbables.length - 1) {
            tabbables[index + 1]!.focus();
          } else {
            const anchorTarget = resolveAnchorFocusTarget(anchor);
            (anchorTarget ?? tabbables[0]!).focus();
          }
        } else if (index > 0) {
          tabbables[index - 1]!.focus();
        } else {
          const anchorTarget = resolveAnchorFocusTarget(anchor);
          (anchorTarget ?? tabbables[tabbables.length - 1]!).focus();
        }
        return true;
      }
      const zone = triggerZonesRef.current.get(active.registrationId);
      const menuRoot =
        (anchor ?? zone)?.closest('[role="menu"], [data-slot="select-content"]') ?? null;
      const isInsideAnchorOrMenu =
        target instanceof Node &&
        ((anchor?.contains(target) ?? false) || (menuRoot?.contains(target) ?? false));
      if (!isInsideAnchorOrMenu || event.shiftKey) {
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      clearHoverOpenTimer();
      clearHoverCloseTimer();
      interactionStore.setActiveHighlightSlot(active);
      tabbables[0]!.focus();
      return true;
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
        return;
      }
      keyboardInputRef.current = true;
      interactionStore.setKeyboardInput(true);
      pointerSlotRef.current = null;
      interactionStore.setPointerHighlightSlot(null);
      if (event.key === "Escape") {
        // Closing in capture can remove the tooltip before the SDK routes
        // this same key to the topmost layer, dismissing its parent too.
        clearHoverOpenTimer();
        return;
      }
      if (handleCompanionTabKey(event)) {
        return;
      }
      if (isEventTargetWithinTooltipCompanionOverlays(event.target)) {
        clearHoverOpenTimer();
      }
    };
    const handlePointerOut = (event: PointerEvent) => {
      if (event.relatedTarget === null) {
        pointerRef.current = null;
        latestPointerTargetRef.current = null;
        pointerZoneRef.current = null;
        pointerDismissedRegistrationsRef.current.clear();
        clearPointerHighlight();
        scheduleHoverClose();
      }
    };
    const handleWindowBlur = () => {
      pointerRef.current = null;
      latestPointerTargetRef.current = null;
      pointerZoneRef.current = null;
      pointerDismissedRegistrationsRef.current.clear();
      commitClose();
    };
    document.addEventListener("pointermove", handlePointer, true);
    document.addEventListener("pointerover", handlePointer, true);
    document.addEventListener("pointerout", handlePointerOut, true);
    document.addEventListener("wheel", handleWheel, { capture: true, passive: true });
    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("pointermove", handlePointer, true);
      document.removeEventListener("pointerover", handlePointer, true);
      document.removeEventListener("pointerout", handlePointerOut, true);
      document.removeEventListener("wheel", handleWheel, true);
      document.removeEventListener("scroll", handleScroll, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [
    clearHoverCloseTimer,
    clearHoverOpenTimer,
    clearPointerHighlight,
    commitClose,
    findTriggerAndZone,
    interactionStore,
    isRegistrationHoverableContent,
    recordPointer,
    scheduleHoverClose,
    schedulePointerReconcile,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Child passive cleanups unregister after the provider cleanup and must not enqueue work.
      mountedRef.current = false;
      clearHoverOpenTimer();
      clearHoverCloseTimer();
      if (lingerClearTimerRef.current !== undefined) {
        clearTimeout(lingerClearTimerRef.current);
      }
      if (reconcileFrameRef.current !== null) {
        cancelAnimationFrame(reconcileFrameRef.current);
        reconcileFrameRef.current = null;
      }
      interactionStore.clearSlots();
    };
  }, [clearHoverCloseTimer, clearHoverOpenTimer, interactionStore]);

  const model = useMemo(() => {
    const next = new GlobalTooltipSwitchStateModel();
    next.activeSlot = activeSlot;
    next.activeItem = activeItem;
    next.lingerAnchorSlot = lingerAnchorSlot;
    next.lingerActiveItem = lingerActiveItem;
    return next;
  }, [activeItem, activeSlot, lingerActiveItem, lingerAnchorSlot]);

  return {
    open: model.open,
    openKind,
    openSessionId,
    anchorSlot: model.anchorSlot,
    anchor,
    contentActiveItem: model.contentActiveItem,
    contentRef,
    registerTriggerZone,
    unregisterTriggerZone,
    registerTriggerElement,
    setRegistrationTiming,
    getTriggerProps,
    onTriggerZonePointerLeave,
    onTriggerFocus,
    onTriggerBlur,
    dismissActiveItem: commitClose,
    dismissIfOpen: commitClose,
    dismissWithin,
    onTriggerPointerDown,
    isRegistrationHoverableContent,
    isAnchorSlot: interactionStore.isAnchorSlot,
    onContentPointerEnter,
  };
}
