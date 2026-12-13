import type { TooltipSwitchSlotKey } from "./tooltip-switch-registry.js";

function slotsEqual(a: TooltipSwitchSlotKey | null, b: TooltipSwitchSlotKey | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.registrationId === b.registrationId && a.itemId === b.itemId;
}

export interface TooltipInteractionStore {
  subscribe(listener: () => void): () => void;
  setAnchorSlot(slot: TooltipSwitchSlotKey | null): void;
  setPointerHighlightSlot(slot: TooltipSwitchSlotKey | null): void;
  setActiveHighlightSlot(slot: TooltipSwitchSlotKey | null): void;
  isKeyboardInput(): boolean;
  setKeyboardInput(value: boolean): void;
  clearSlots(): void;
  isAnchorSlot(registrationId: string, itemId: string): boolean;
  isPointerHighlightSlot(registrationId: string, itemId: string): boolean;
  isItemHighlighted(registrationId: string, itemId: string): boolean;
  subscribeContentHostRevision(listener: () => void): () => void;
  getContentHostRevision(): number;
  bumpContentHostRevision(registrationId?: string): void;
}

export function createTooltipInteractionStore(): TooltipInteractionStore {
  let anchorSlot: TooltipSwitchSlotKey | null = null;
  let pointerHighlightSlot: TooltipSwitchSlotKey | null = null;
  let activeHighlightSlot: TooltipSwitchSlotKey | null = null;
  let keyboardInput = false;
  const listeners = new Set<() => void>();

  let contentHostRevision = 0;
  const contentHostListeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAnchorSlot(slot) {
      if (slotsEqual(anchorSlot, slot)) {
        return;
      }
      anchorSlot = slot;
      notify();
    },
    setPointerHighlightSlot(slot) {
      if (slotsEqual(pointerHighlightSlot, slot)) {
        return;
      }
      pointerHighlightSlot = slot;
      notify();
    },
    setActiveHighlightSlot(slot) {
      if (slotsEqual(activeHighlightSlot, slot)) {
        return;
      }
      activeHighlightSlot = slot;
      notify();
    },
    isKeyboardInput() {
      return keyboardInput;
    },
    setKeyboardInput(value) {
      if (keyboardInput === value) {
        return;
      }
      keyboardInput = value;
      notify();
    },
    clearSlots() {
      let changed = false;
      if (keyboardInput) {
        keyboardInput = false;
        changed = true;
      }
      if (anchorSlot !== null) {
        anchorSlot = null;
        changed = true;
      }
      if (pointerHighlightSlot !== null) {
        pointerHighlightSlot = null;
        changed = true;
      }
      if (activeHighlightSlot !== null) {
        activeHighlightSlot = null;
        changed = true;
      }
      if (changed) {
        notify();
      }
    },
    isAnchorSlot(registrationId, itemId) {
      return anchorSlot?.registrationId === registrationId && anchorSlot?.itemId === itemId;
    },
    isPointerHighlightSlot(registrationId, itemId) {
      return (
        pointerHighlightSlot?.registrationId === registrationId &&
        pointerHighlightSlot.itemId === itemId
      );
    },
    isItemHighlighted(registrationId, itemId) {
      const slot = pointerHighlightSlot ?? activeHighlightSlot;
      return slot?.registrationId === registrationId && slot.itemId === itemId;
    },
    subscribeContentHostRevision(listener) {
      contentHostListeners.add(listener);
      return () => {
        contentHostListeners.delete(listener);
      };
    },
    getContentHostRevision() {
      return contentHostRevision;
    },
    /** TooltipContent children live in a ref; bump so the portaled host re-reads render(). */
    bumpContentHostRevision(registrationId) {
      if (registrationId !== undefined && anchorSlot?.registrationId !== registrationId) {
        return;
      }
      contentHostRevision += 1;
      for (const listener of contentHostListeners) {
        listener();
      }
    },
  };
}
