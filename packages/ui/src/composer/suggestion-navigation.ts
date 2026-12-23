import type { Dispatch, KeyboardEvent, SetStateAction } from "react";
import type { AtReferenceMenuItem } from "./at-reference.js";
import type { SlashAction } from "./skill-slash.js";

export type ComposerSuggestionMenuState = {
  query: string;
  items: readonly (SlashAction | AtReferenceMenuItem)[];
  selectedIndex: number;
  onSelectedIndexChange: Dispatch<SetStateAction<number>>;
  onSelect(index: number): void;
  onDismiss(): void;
  onBack?(): void;
};

/**
 * The part of a suggestion menu that keyboard navigation needs, whatever its items are.
 * Without `onDismiss`, Escape is left to the surrounding page.
 */
export type SuggestionNavigation = Omit<ComposerSuggestionMenuState, "items" | "onDismiss"> & {
  items: readonly unknown[];
  onDismiss?(): void;
};

/** The editor owns focus even when a suggestion is active. */
export function handleSuggestionKeyDown(
  event: KeyboardEvent,
  menu: SuggestionNavigation | undefined,
) {
  if (
    !menu ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.nativeEvent.keyCode === 229
  ) {
    return;
  }
  const { items, selectedIndex, onSelectedIndexChange, onBack, onDismiss, onSelect } = menu;
  if (event.key === "Escape") {
    const dismiss = onBack ?? onDismiss;
    if (dismiss) {
      event.preventDefault();
      dismiss();
    }
  } else if (event.key === "Backspace" && onBack && menu.query === "@") {
    event.preventDefault();
    onBack();
  } else if (items.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      onSelectedIndexChange((index) => (index + step + items.length) % items.length);
    } else if (
      !event.shiftKey &&
      (event.key === "Tab" || (event.key === "Enter" && !event.ctrlKey && !event.metaKey))
    ) {
      event.preventDefault();
      onSelect(selectedIndex);
    }
  }
}
