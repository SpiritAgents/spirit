import { Search } from "@spiritagent/icons/search";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@spiritagent/ui/cn";
import {
  SIDEBAR_SCROLL_EDGE_FADE_PX,
  sidebarItemDefaultTextClass,
  sidebarItemSelectedClass,
  sidebarRowSurfaceClass,
} from "@spiritagent/ui/chrome/sidebar-styles";
import { handleSuggestionKeyDown } from "@spiritagent/ui/composer";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { observeListWheelHover } from "@spiritagent/ui/rendering/list-wheel-hover";
import { scrollElementIntoViewport } from "@/lib/scroll-area-viewport";

import type { SettingsSearch } from "./use-settings-search";

function optionId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

export function SettingsSearchField({
  search,
  disabled,
  autoFocus,
}: {
  search: SettingsSearch;
  disabled?: boolean;
  autoFocus: boolean;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const { active, listId, query, setQuery, items, selectedIndex } = search;

  // The field only exists while settings are open. The next frame covers a menu that opened
  // settings and returns focus to its trigger as it closes.
  useLayoutEffect(() => {
    if (!autoFocus) return;
    const focus = () => inputRef.current?.focus({ preventScroll: true });
    focus();
    const frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);

  return (
    <div data-spirit-surface="settings-search" className="relative">
      <Search
        className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
        strokeWidth={1.75}
      />
      <DesktopFormInput
        ref={inputRef}
        shellClassName="rounded-full"
        className="ps-8 text-xs text-foreground"
        role="combobox"
        aria-label={t("common.search")}
        aria-autocomplete="list"
        aria-expanded={active}
        aria-controls={active ? listId : undefined}
        aria-activedescendant={
          active && items.length > 0 ? optionId(listId, selectedIndex) : undefined
        }
        placeholder={t("common.search")}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Tab keeps its usual role here; only Enter opens a result.
          if (event.key !== "Tab") {
            handleSuggestionKeyDown(event, query ? search : undefined);
          }
        }}
      />
    </div>
  );
}

export function SettingsSearchResults({ search }: { search: SettingsSearch }) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const pointerIndexRef = useRef<number | null>(null);
  const { listId, items, selectedIndex, onSelectedIndexChange, onSelect } = search;
  const hasItems = items.length > 0;

  useLayoutEffect(() => {
    if (!hasItems) return;
    const viewport = listRef.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    if (viewport) return observeListWheelHover(viewport, "[role=option]");
  }, [hasItems]);

  useLayoutEffect(() => {
    const fromPointer = pointerIndexRef.current === selectedIndex;
    pointerIndexRef.current = null;
    const viewport = listRef.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    const option = document.getElementById(optionId(listId, selectedIndex));
    if (!viewport || !option || fromPointer) return;
    scrollElementIntoViewport(viewport, option, SIDEBAR_SCROLL_EDGE_FADE_PX);
  }, [listId, selectedIndex]);

  if (items.length === 0) {
    return (
      <p role="status" className="px-4 py-[5px] text-xs leading-[34px] text-muted-foreground">
        {t("app.noMatches")}
      </p>
    );
  }

  return (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={t("common.search")}
      className="flex min-w-0 flex-col px-1.5 py-[5px] select-none"
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map(({ id, title, pageTitle, icon: Icon }, index) => {
        const selected = index === selectedIndex;
        return (
          <div
            key={id}
            id={optionId(listId, index)}
            role="option"
            aria-selected={selected}
            className={cn(
              "flex min-w-0 cursor-default gap-2 rounded-lg px-2.5 text-xs",
              pageTitle === undefined ? "h-[34px] shrink-0 items-center" : "items-start py-2",
              sidebarItemDefaultTextClass,
              selected ? sidebarItemSelectedClass() : sidebarRowSurfaceClass,
            )}
            onPointerMove={(event) => {
              if (event.pointerType === "touch" || selected) return;
              pointerIndexRef.current = index;
              onSelectedIndexChange(index);
            }}
            onClick={() => onSelect(index)}
          >
            <Icon
              className={cn("size-3.5 shrink-0", pageTitle !== undefined && "mt-px")}
              aria-hidden
              strokeWidth={1.75}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate leading-4">{title}</span>
              {pageTitle === undefined ? null : (
                <span className="block truncate text-[0.65rem] leading-4 text-muted-foreground">
                  {pageTitle}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
