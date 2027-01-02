import type { SpiritIconComponent } from "@spiritagent/icons";
import { GitFork } from "@spiritagent/icons/git-fork";
import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Monitor, Plus, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  DESKTOP_GHOST_MENU_TRIGGER,
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT,
  DESKTOP_OVERLAY_LIST_FILTER_HEADER,
  DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST,
  DESKTOP_OVERLAY_LIST_FLEX_SCROLL_AREA,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_OVERLAY_LIST_WORKSPACE_PANEL,
  DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
  DESKTOP_OVERLAY_SHORT_LIST_PADDING,
  stopOverlayScrollPropagation,
} from "../chrome.js";
import { cn } from "../cn.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../dropdown-menu.js";
import { Input } from "../input.js";
import { observeListWheelHover } from "../rendering/list-wheel-hover.js";
import { ScrollArea } from "../scroll-area.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import { FONT_WEIGHT_NORMAL } from "../typography.js";
import { deriveWorkspaceLabel } from "./workspace-display-label.js";

const NEW_WORKTREE = "action:new-worktree";
const WORKTREE_ITEM = cn(
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM_LAYOUT,
  "gap-2 data-highlighted:before:bg-overlay-hover data-highlighted:text-accent-foreground",
);
const DESKTOP_MENU_TRIGGER_TEXT_CLASS = cn("text-xs", FONT_WEIGHT_NORMAL);

export type WorkLocationKind = "local" | "worktree";

export const WORK_LOCATION_ICONS: Record<WorkLocationKind, LucideIcon | SpiritIconComponent> = {
  local: Monitor,
  worktree: GitFork,
};

export type WorkLocationMenuLabels = {
  selectWorkLocation: string;
  local: string;
  newWorktree: string;
  worktrees: string;
  searchWorktrees: string;
  noMatches: string;
};

export type WorkLocationMenuProps = {
  workLocation: WorkLocationKind;
  labels: WorkLocationMenuLabels;
  worktrees?: readonly { path: string; isCurrent: boolean; isMain: boolean; missing?: boolean }[];
  onSelectWorktree?(path: string): void;
  disabled?: boolean;
  onWorkLocationChange(workLocation: WorkLocationKind): void;
};

export function WorkLocationMenu({
  workLocation,
  labels,
  worktrees = [],
  onSelectWorktree,
  disabled = false,
  onWorkLocationChange,
}: WorkLocationMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const openingPress = useRef<PointerEvent | null>(null);
  const submenu = useRef<HTMLDivElement>(null);

  // Menu handles press-and-drag releases on menu items, but Command renders options.
  useLayoutEffect(() => {
    const down = openingPress.current;
    if (!menuOpen || !down) return;
    const { pointerId, timeStamp } = down;
    const doc = down.view?.document ?? document;
    const clear = () => {
      openingPress.current = null;
      doc.removeEventListener("pointerdown", clear, true);
      doc.removeEventListener("pointercancel", clear, true);
      doc.removeEventListener("pointerup", release, true);
    };
    function release(up: PointerEvent) {
      clear();
      if (up.pointerId !== pointerId || up.button !== 0 || up.timeStamp - timeStamp < 200) return;
      const target = up.composedPath()[0];
      const option = target instanceof Element && target.closest<HTMLElement>('[role="option"]');
      if (option && submenu.current?.contains(option)) option.click();
    }
    doc.addEventListener("pointerdown", clear, true);
    doc.addEventListener("pointercancel", clear, true);
    doc.addEventListener("pointerup", release, true);
    return clear;
  }, [menuOpen]);

  const main = worktrees.find((tree) => tree.isMain);
  const current = worktrees.find((tree) => tree.isCurrent && !tree.isMain);
  const creating = workLocation === "worktree";
  const local = !creating && !current;
  const label = creating
    ? labels.newWorktree
    : current
      ? deriveWorkspaceLabel(current.path)
      : labels.local;
  const TriggerIcon = local ? Monitor : GitFork;
  const selectedPath = !creating ? current?.path : undefined;
  const suppressTooltip = menuOpen || disabled;

  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(open, { event }) => {
        openingPress.current =
          open &&
          event instanceof PointerEvent &&
          event.type === "pointerdown" &&
          event.isPrimary &&
          event.button === 0 &&
          event.pointerType !== "touch"
            ? event
            : null;
        setMenuOpen(open);
      }}
    >
      <Tooltip
        open={suppressTooltip ? false : undefined}
        delayDuration={300}
        disableHoverableContent
      >
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={labels.selectWorkLocation}
              disabled={disabled}
              className={cn(
                DESKTOP_GHOST_MENU_TRIGGER,
                DESKTOP_MENU_TRIGGER_TEXT_CLASS,
                "max-w-[min(12rem,28vw)] text-muted-foreground",
              )}
            >
              <TriggerIcon
                className="size-3.5 shrink-0 text-muted-foreground/80"
                aria-hidden
                strokeWidth={1.75}
              />
              <span className="min-w-0 truncate">{label}</span>
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={4}
          appearance={selectedPath ? "detail" : "compact"}
          className={
            selectedPath ? "max-w-[min(20rem,calc(100vw-2rem))] px-3 py-2 text-xs" : undefined
          }
        >
          <span className="dark:text-white">{labels.selectWorkLocation}</span>
          {selectedPath && (
            <span dir="ltr" className="mt-0.5 block wrap-anywhere text-muted-foreground">
              {selectedPath}
            </span>
          )}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" side="top" className="min-w-[9.5rem] p-0">
        <div className={DESKTOP_OVERLAY_SHORT_LIST_PADDING}>
          <DropdownMenuItem
            disabled={!!current && (!main || main.missing)}
            onSelect={() =>
              current && main ? onSelectWorktree?.(main.path) : onWorkLocationChange("local")
            }
            className={cn("gap-2", local && DESKTOP_OVERLAY_LIST_ITEM_SELECTED)}
          >
            <Monitor className="size-3.5" aria-hidden strokeWidth={1.75} />
            {labels.local}
          </DropdownMenuItem>
          <DropdownMenuSub open={submenuOpen} onOpenChange={setSubmenuOpen}>
            <DropdownMenuSubTrigger
              onPointerMove={(event) => {
                // Crossing the open trigger must not move focus back out of the search field.
                if (submenuOpen) event.preventDefault();
              }}
              className={cn("gap-2", !local && DESKTOP_OVERLAY_LIST_ITEM_SELECTED)}
            >
              <GitFork className="size-3.5" aria-hidden strokeWidth={1.75} />
              {labels.worktrees}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              ref={submenu}
              className={cn(
                DESKTOP_OVERLAY_LIST_WORKSPACE_PANEL,
                "w-[min(20rem,calc(100vw-1.25rem))] max-h-[min(24rem,var(--available-height))]",
              )}
            >
              <WorktreePicker
                submenuOpen={submenuOpen}
                labels={labels}
                worktrees={worktrees}
                creating={creating}
                onDismiss={() => setSubmenuOpen(false)}
                onSelect={(value) => {
                  setMenuOpen(false);
                  if (value === NEW_WORKTREE) onWorkLocationChange("worktree");
                  else if (value === current?.path) onWorkLocationChange("local");
                  else onSelectWorktree?.(value);
                }}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorktreePicker({
  submenuOpen,
  labels,
  worktrees,
  creating,
  onDismiss,
  onSelect,
}: {
  submenuOpen: boolean;
  labels: WorkLocationMenuLabels;
  worktrees: NonNullable<WorkLocationMenuProps["worktrees"]>;
  creating: boolean;
  onDismiss(): void;
  onSelect(value: string): void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const hoverScroll = useRef<{ value: string; scrollTop: number } | null>(null);
  const filter = query.trim().toLowerCase();
  const matches = worktrees.filter(
    (tree) => !tree.isMain && !tree.missing && tree.path.toLowerCase().includes(filter),
  );
  const hasMatches = matches.length > 0;
  // Keep New Worktree pinned, but never create one implicitly for a search with no results.
  const highlighted =
    active === NEW_WORKTREE || matches.some((tree) => tree.path === active)
      ? active
      : filter
        ? (matches[0]?.path ?? null)
        : NEW_WORKTREE;

  useLayoutEffect(() => {
    const viewport = results.current;
    if (!submenuOpen || !hasMatches || !viewport) return;
    return observeListWheelHover(viewport, "[role=option]");
  }, [hasMatches, submenuOpen]);

  useLayoutEffect(() => {
    const list = results.current;
    const hover = hoverScroll.current;
    if (!submenuOpen || !list || !hover || hover.value !== highlighted) return;
    // Command reveals the controlled highlight at commit or on the next frame.
    // The pre-frame snapshot includes any intervening wheel movement.
    list.scrollTop = hover.scrollTop;
    const frame = requestAnimationFrame(() => {
      if (hoverScroll.current !== hover || hover.value !== highlighted) return;
      list.scrollTop = hover.scrollTop;
      hoverScroll.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [highlighted, submenuOpen]);

  useLayoutEffect(() => {
    if (!submenuOpen) return;
    // Follow the menu's initial focus microtask, before typing or navigation can begin.
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) search.current?.focus();
    });
    return () => {
      cancelled = true;
    };
  }, [submenuOpen]);

  return (
    <Command
      className="flex min-h-0 flex-col"
      filter={false}
      autoHighlight={false}
      value={highlighted}
      onValueChange={(next, { reason }) => {
        const list = results.current;
        if (reason === "item-hover" && list && next !== null) {
          const snapshot = { value: next, scrollTop: list.scrollTop };
          hoverScroll.current = snapshot;
          requestAnimationFrame(() => {
            if (hoverScroll.current === snapshot) snapshot.scrollTop = list.scrollTop;
          });
        } else {
          hoverScroll.current = null;
        }
        setActive(next);
      }}
      onQueryChange={(next, { reason }) => {
        hoverScroll.current = null;
        // Command consumes Escape to clear a query. Close the submenu in one step.
        if (reason === "escape-key") onDismiss();
        setQuery(next);
        setActive(null);
        if (results.current) results.current.scrollTop = 0;
      }}
      onKeyDown={(event) => {
        // Let the submenu handle dismissal, not navigation or text editing.
        if (event.nativeEvent.isComposing || !["Escape", "Tab"].includes(event.key)) {
          event.stopPropagation();
        }
      }}
      onAction={onSelect}
    >
      <div className={DESKTOP_OVERLAY_LIST_FILTER_HEADER}>
        <CommandInput
          render={<Input />}
          ref={search}
          aria-label={labels.searchWorktrees}
          placeholder={labels.searchWorktrees}
          className={DESKTOP_OVERLAY_LIST_FILTER_INPUT_GHOST}
        />
      </div>
      <CommandList className="flex min-h-0 flex-col">
        <div className={cn(DESKTOP_OVERLAY_SHORT_LIST_PADDING, "shrink-0")}>
          <CommandItem
            value={NEW_WORKTREE}
            aria-current={creating || undefined}
            className={cn(WORKTREE_ITEM, creating && DESKTOP_OVERLAY_LIST_ITEM_SELECTED)}
          >
            <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
            {labels.newWorktree}
          </CommandItem>
        </div>
        {matches.length > 0 && (
          <ScrollArea
            type="always"
            viewportRef={results}
            viewportTabIndex={-1}
            viewportClassName="overscroll-x-none!"
            className={cn(DESKTOP_OVERLAY_LIST_FLEX_SCROLL_AREA, "border-t border-outline-border")}
            onWheel={stopOverlayScrollPropagation}
            onTouchMove={stopOverlayScrollPropagation}
          >
            <div className={DESKTOP_OVERLAY_LIST_LIST_PADDING}>
              {matches.map((tree) => (
                <CommandItem
                  key={tree.path}
                  value={tree.path}
                  aria-current={(!creating && tree.isCurrent) || undefined}
                  className={cn(
                    WORKTREE_ITEM,
                    "items-start",
                    !creating && tree.isCurrent && DESKTOP_OVERLAY_LIST_ITEM_SELECTED,
                  )}
                >
                  <GitFork className="mt-px size-3.5" aria-hidden strokeWidth={1.75} />
                  <span className="flex min-w-0 flex-col gap-0.5" dir="ltr">
                    <span className="truncate">{deriveWorkspaceLabel(tree.path)}</span>
                    <span className="text-[11px] leading-4 wrap-anywhere text-muted-foreground">
                      {tree.path}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </div>
          </ScrollArea>
        )}
      </CommandList>
      {filter && !matches.length && (
        <p role="status" className="p-3 text-center text-muted-foreground">
          {labels.noMatches}
        </p>
      )}
    </Command>
  );
}
