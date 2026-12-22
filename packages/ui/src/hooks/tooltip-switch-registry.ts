function deriveAnchoredItemSwitchOpen(activeItem: unknown): boolean {
  return activeItem !== null;
}

function deriveAnchoredItemSwitchContentItem<TItem>(
  activeItem: TItem | null,
  lingerActiveItem: TItem | null,
): TItem | null {
  return activeItem ?? lingerActiveItem;
}

export type TooltipSwitchSlotKey = {
  registrationId: string;
  itemId: string;
};

export function tooltipSwitchSlotKey(registrationId: string, itemId: string): TooltipSwitchSlotKey {
  return { registrationId, itemId };
}

export function tooltipSwitchSlotsEqual(
  a: TooltipSwitchSlotKey | null,
  b: TooltipSwitchSlotKey | null,
): boolean {
  return a !== null && b !== null && a.registrationId === b.registrationId && a.itemId === b.itemId;
}

export function deriveTooltipSwitchAnchorSlot(
  activeSlot: TooltipSwitchSlotKey | null,
  lingerAnchorSlot: TooltipSwitchSlotKey | null,
): TooltipSwitchSlotKey | null {
  return activeSlot ?? lingerAnchorSlot;
}

export class GlobalTooltipSwitchStateModel {
  activeSlot: TooltipSwitchSlotKey | null = null;
  activeItem: unknown | null = null;
  pointerSlot: TooltipSwitchSlotKey | null = null;
  lingerAnchorSlot: TooltipSwitchSlotKey | null = null;
  lingerActiveItem: unknown | null = null;

  get open(): boolean {
    return deriveAnchoredItemSwitchOpen(this.activeItem);
  }

  get anchorSlot(): TooltipSwitchSlotKey | null {
    return deriveTooltipSwitchAnchorSlot(this.activeSlot, this.lingerAnchorSlot);
  }

  get contentActiveItem(): unknown | null {
    return deriveAnchoredItemSwitchContentItem(this.activeItem, this.lingerActiveItem);
  }

  clearPointerHighlight(): void {
    this.pointerSlot = null;
  }

  onTriggerEnter(
    registrationId: string,
    itemId: string,
    item: unknown,
  ): "instant-switch" | "schedule-open" {
    this.lingerAnchorSlot = null;
    this.lingerActiveItem = null;
    this.pointerSlot = tooltipSwitchSlotKey(registrationId, itemId);

    if (this.activeItem !== null) {
      this.activeSlot = tooltipSwitchSlotKey(registrationId, itemId);
      this.activeItem = item;
      return "instant-switch";
    }

    return "schedule-open";
  }

  openScheduledItem(
    registrationId: string,
    itemId: string,
    item: unknown,
    pointerSlot: TooltipSwitchSlotKey | null,
  ): boolean {
    const slot = tooltipSwitchSlotKey(registrationId, itemId);
    if (!pointerSlot || !tooltipSwitchSlotsEqual(pointerSlot, slot)) {
      return false;
    }
    this.activeSlot = slot;
    this.activeItem = item;
    return true;
  }

  beginClose(): TooltipSwitchSlotKey | null {
    if (!this.activeSlot) {
      this.clearPointerHighlight();
      return null;
    }
    const closingSlot = this.activeSlot;
    this.clearPointerHighlight();
    this.lingerAnchorSlot = closingSlot;
    this.lingerActiveItem = this.activeItem;
    this.activeSlot = null;
    this.activeItem = null;
    return closingSlot;
  }

  clearLingerAnchor(): void {
    this.lingerAnchorSlot = null;
  }

  clearLingerContent(): void {
    this.lingerActiveItem = null;
  }
}

// A picker contains the anchor. Only the detail and controls opened from it
// count as companions when deciding whether to keep a tooltip open.
export const TOOLTIP_COMPANION_OVERLAY_SELECTOR =
  '[data-slot="tooltip-content"], [data-tooltip-companion]';

export function isEventTargetWithinTooltipCompanionOverlays(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TOOLTIP_COMPANION_OVERLAY_SELECTOR) !== null;
}

function isClientPointWithinElement(element: Element, clientX: number, clientY: number): boolean {
  const rect = element.getBoundingClientRect();
  return (
    clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
  );
}

export function isPointerOverTooltipCompanionOverlays(clientX: number, clientY: number): boolean {
  const nodes =
    typeof document.elementsFromPoint === "function"
      ? document.elementsFromPoint(clientX, clientY)
      : [document.elementFromPoint(clientX, clientY)].filter(
          (node): node is Element => node instanceof Element,
        );
  for (const node of nodes) {
    if (isEventTargetWithinTooltipCompanionOverlays(node)) {
      return true;
    }
  }
  // A nested popup can temporarily intercept hits over the tooltip.
  return isClientPointWithinTooltipCompanionOverlays(clientX, clientY);
}

export function isClientPointWithinTooltipCompanionOverlays(
  clientX: number,
  clientY: number,
): boolean {
  for (const element of document.querySelectorAll(TOOLTIP_COMPANION_OVERLAY_SELECTOR)) {
    if (isClientPointWithinElement(element, clientX, clientY)) return true;
  }
  return false;
}
