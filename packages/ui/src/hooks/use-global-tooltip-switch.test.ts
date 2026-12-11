import { describe, expect, it, vi } from "vitest";

import { createTooltipInteractionStore } from "./tooltip-item-interaction-store.js";
import {
  GlobalTooltipSwitchStateModel,
  deriveTooltipSwitchAnchorSlot,
  tooltipSwitchSlotKey,
  tooltipSwitchSlotsEqual,
} from "./tooltip-switch-registry.js";

describe("GlobalTooltipSwitchStateModel", () => {
  it("schedules open on first enter and opens only when pointer remains on that slot", () => {
    const model = new GlobalTooltipSwitchStateModel();
    const itemA = { id: "a" };

    expect(model.open).toBe(false);
    expect(model.anchorSlot).toBeNull();
    expect(model.contentActiveItem).toBeNull();

    expect(model.onTriggerEnter("zone-1", "a", itemA)).toBe("schedule-open");
    expect(model.open).toBe(false);

    // Mismatched pointer slot must not open the scheduled tooltip.
    expect(model.openScheduledItem("zone-1", "a", itemA, tooltipSwitchSlotKey("zone-1", "b"))).toBe(
      false,
    );
    expect(model.open).toBe(false);

    // Matching pointer slot opens immediately.
    expect(model.openScheduledItem("zone-1", "a", itemA, model.pointerSlot)).toBe(true);
    expect(model.open).toBe(true);
    expect(model.anchorSlot).toEqual({ registrationId: "zone-1", itemId: "a" });
    expect(model.contentActiveItem).toBe(itemA);
  });

  it("performs instant switch when moving between triggers while already open", () => {
    const model = new GlobalTooltipSwitchStateModel();
    const itemA = { id: "a" };
    const itemB = { id: "b" };

    model.onTriggerEnter("zone-1", "a", itemA);
    model.openScheduledItem("zone-1", "a", itemA, model.pointerSlot);

    expect(model.onTriggerEnter("zone-2", "b", itemB)).toBe("instant-switch");
    expect(model.open).toBe(true);
    expect(model.anchorSlot).toEqual({ registrationId: "zone-2", itemId: "b" });
    expect(model.contentActiveItem).toBe(itemB);
  });

  it("preserves linger anchor and content while closing until explicitly cleared", () => {
    const model = new GlobalTooltipSwitchStateModel();
    const itemA = { id: "a" };

    model.onTriggerEnter("zone-1", "a", itemA);
    model.openScheduledItem("zone-1", "a", itemA, model.pointerSlot);

    const closingSlot = model.beginClose();
    expect(closingSlot).toEqual({ registrationId: "zone-1", itemId: "a" });
    expect(model.open).toBe(false);
    expect(model.pointerSlot).toBeNull();
    expect(model.anchorSlot).toEqual({ registrationId: "zone-1", itemId: "a" });
    expect(model.contentActiveItem).toBe(itemA);

    model.clearLingerContent();
    expect(model.contentActiveItem).toBeNull();
    expect(model.anchorSlot).toEqual({ registrationId: "zone-1", itemId: "a" });

    model.clearLingerAnchor();
    expect(model.anchorSlot).toBeNull();

    // Closing while already closed returns null.
    expect(model.beginClose()).toBeNull();
  });

  it("compares and derives tooltip switch slot keys accurately", () => {
    const slotA = tooltipSwitchSlotKey("reg-1", "item-1");
    const slotB = tooltipSwitchSlotKey("reg-1", "item-1");
    const slotC = tooltipSwitchSlotKey("reg-1", "item-2");

    expect(tooltipSwitchSlotsEqual(slotA, slotB)).toBe(true);
    expect(tooltipSwitchSlotsEqual(slotA, slotC)).toBe(false);
    expect(tooltipSwitchSlotsEqual(slotA, null)).toBe(false);
    expect(tooltipSwitchSlotsEqual(null, null)).toBe(false);

    expect(deriveTooltipSwitchAnchorSlot(slotA, slotC)).toEqual(slotA);
    expect(deriveTooltipSwitchAnchorSlot(null, slotC)).toEqual(slotC);
    expect(deriveTooltipSwitchAnchorSlot(null, null)).toBeNull();
  });
});

describe("createTooltipInteractionStore", () => {
  it("tracks anchor, pointer/active highlight precedence, keyboard state, and content revisions", () => {
    const store = createTooltipInteractionStore();
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);

    const slotA = tooltipSwitchSlotKey("zone-1", "a");
    const slotB = tooltipSwitchSlotKey("zone-1", "b");

    store.setAnchorSlot(slotA);
    expect(store.isAnchorSlot("zone-1", "a")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Setting an equivalent slot is a no-op.
    store.setAnchorSlot(tooltipSwitchSlotKey("zone-1", "a"));
    expect(onChange).toHaveBeenCalledTimes(1);

    // Pointer highlight takes precedence over active highlight.
    store.setActiveHighlightSlot(slotA);
    expect(store.isItemHighlighted("zone-1", "a")).toBe(true);
    store.setPointerHighlightSlot(slotB);
    expect(store.isPointerHighlightSlot("zone-1", "b")).toBe(true);
    expect(store.isItemHighlighted("zone-1", "b")).toBe(true);
    expect(store.isItemHighlighted("zone-1", "a")).toBe(false);

    // Clearing pointer highlight falls back to active highlight.
    store.setPointerHighlightSlot(null);
    expect(store.isItemHighlighted("zone-1", "a")).toBe(true);

    store.setKeyboardInput(true);
    expect(store.isKeyboardInput()).toBe(true);

    store.clearSlots();
    expect(store.isKeyboardInput()).toBe(false);
    expect(store.isAnchorSlot("zone-1", "a")).toBe(false);
    expect(store.isItemHighlighted("zone-1", "a")).toBe(false);

    // Clearing again does not notify.
    const callCountAfterClear = onChange.mock.calls.length;
    store.clearSlots();
    expect(onChange).toHaveBeenCalledTimes(callCountAfterClear);

    unsubscribe();

    const onRevision = vi.fn();
    const unsubRevision = store.subscribeContentHostRevision(onRevision);
    expect(store.getContentHostRevision()).toBe(0);
    store.bumpContentHostRevision();
    expect(store.getContentHostRevision()).toBe(1);
    expect(onRevision).toHaveBeenCalledTimes(1);
    unsubRevision();
  });
});
