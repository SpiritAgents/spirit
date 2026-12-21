import type { Dispatch, KeyboardEvent, SetStateAction } from "react";
import type { AtReferenceMenuItem } from "./at-reference.js";
import type { SkillSlashSuggestion } from "./skill-slash.js";

export type ComposerSuggestionMenuState = {
  query: string;
  items: readonly (SkillSlashSuggestion | AtReferenceMenuItem)[];
  selectedIndex: number;
  onSelectedIndexChange: Dispatch<SetStateAction<number>>;
  onSelect(index: number): void;
  onDismiss(): void;
  onBack?(): void;
};

/** The editor owns focus even when a suggestion is active. */
export function handleSuggestionKeyDown(
  event: KeyboardEvent,
  menu: ComposerSuggestionMenuState | undefined,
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
    event.preventDefault();
    (onBack ?? onDismiss)();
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
