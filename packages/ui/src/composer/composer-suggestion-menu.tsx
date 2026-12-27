import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Folder } from "@spiritagent/icons/folder";
import { File, MessageCircle } from "lucide-react";
import {
  createElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { DESKTOP_SUGGESTION_ITEM, DESKTOP_SUGGESTION_ITEM_PRIMARY } from "../chrome.js";
import { cn } from "../cn.js";
import { useVirtualList } from "../hooks/use-virtual-list.js";
import { workspaceFileBasename, workspaceFileDirname } from "../rendering/file-picker-path.js";
import { observeListWheelHover } from "../rendering/list-wheel-hover.js";
import {
  StickyScrollArea,
  STICKY_HEADER_HEIGHT,
  STICKY_HEADER_FADE,
  SCROLL_EDGE_FADE,
} from "../rendering/sticky-scroll-area.js";
import { useComposerLabels, type ComposerLabels } from "./labels.js";
import {
  isWorkspaceReferenceDirectoryPath,
  normalizeWorkspaceReferenceDirectoryPath,
} from "./path-utils.js";
import { SLASH_ACTION_ICONS } from "./slash-action-icons.js";
import type { ComposerSuggestionMenuState } from "./suggestion-navigation.js";
import { useWorkspaceFileIcon } from "./workspace-file-icon-context.js";

const MAX_HEIGHT = 320;

// The containing block tracks the surface's width and position, even in a scaled demo.
function useMenuPlacement(rootRef: RefObject<HTMLDivElement | null>) {
  const [placement, setPlacement] = useState({ above: false, maxHeight: MAX_HEIGHT, rem: 16 });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const stage = root.closest('[data-spirit-surface="conversation-stage"]');
    const measure = () => {
      const anchor = root.getBoundingClientRect();
      const bounds = stage?.getBoundingClientRect();
      const scale = anchor.height / root.offsetHeight || 1;
      const top = (anchor.top - Math.max(0, bounds?.top ?? 0)) / scale;
      const bottom =
        (Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight) - anchor.bottom) /
        scale;
      // Keep a centered new-thread composer opening down even with a slightly taller top half.
      const above = bottom < 160 && top > bottom;
      const maxHeight = Math.max(0, Math.min(MAX_HEIGHT, (above ? top : bottom) - 12));
      const rem = parseFloat(getComputedStyle(root.ownerDocument.documentElement).fontSize) || 16;
      setPlacement((prev) =>
        prev.above === above && prev.maxHeight === maxHeight && prev.rem === rem
          ? prev
          : { above, maxHeight, rem },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (stage) observer.observe(stage);
    window.addEventListener("resize", measure);
    const handleScroll = (event: Event) => {
      if (
        event.target === document ||
        (event.target instanceof Element && event.target.contains(root))
      ) {
        measure();
      }
    };
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [rootRef]);
  return placement;
}

type Item = ComposerSuggestionMenuState["items"][number];

function groupLabel(item: Item, labels: ComposerLabels) {
  switch (item.kind) {
    case "file":
      return labels.files;
    case "sessions-entry":
      return labels.mentions;
    case "skill":
      return labels.skills;
    default:
      return labels.commandGroup;
  }
}

function indexSuggestions(items: readonly Item[], grouped: boolean, labels: ComposerLabels) {
  const sections: { label: string; start: number; count: number }[] = [];
  const entries = items.map((item, index) => {
    const label = grouped ? groupLabel(item, labels) : "";
    let section = sections.at(-1);
    if (!section || section.label !== label) {
      section = { label, start: index, count: 0 };
      sections.push(section);
    }
    section.count++;
    const key = "id" in item ? item.id : "path" in item ? item.path : "";
    return {
      value: `${item.kind}:${key}`,
      group: sections.length - 1,
      heading: grouped && section.start === index,
    };
  });
  return { sections, entries };
}

function SuggestionContent({ item }: { item: Item }) {
  const labels = useComposerLabels();
  const FileIcon = useWorkspaceFileIcon();
  let icon: ReactNode;
  let title: string;
  let detail: string | undefined;
  switch (item.kind) {
    case "file": {
      const directory = isWorkspaceReferenceDirectoryPath(item.path);
      const path = directory ? normalizeWorkspaceReferenceDirectoryPath(item.path) : item.path;
      const Fallback = directory ? Folder : File;
      icon = FileIcon ? (
        createElement(FileIcon, { path, kind: directory ? "dir" : "file", className: "size-3.5" })
      ) : (
        <Fallback strokeWidth={1.75} />
      );
      title = workspaceFileBasename(path);
      detail = workspaceFileDirname(path);
      break;
    }
    case "back":
      icon = <ChevronLeft className="rtl:-scale-x-100" strokeWidth={1.75} />;
      title = labels.back;
      break;
    case "sessions-entry":
    case "session":
      icon = <MessageCircle strokeWidth={1.75} />;
      title = item.kind === "session" ? item.title : labels.threads;
      break;
    default: {
      const Icon = SLASH_ACTION_ICONS[item.kind];
      icon = <Icon strokeWidth={1.75} />;
      title = item.name;
      detail = item.descriptionKey
        ? labels.actionDescription(item.descriptionKey)
        : item.description;
    }
  }
  return (
    <>
      <span
        aria-hidden
        className={cn("size-3.5 shrink-0 [&>svg]:size-full", DESKTOP_SUGGESTION_ITEM_PRIMARY)}
      >
        {icon}
      </span>
      <span
        className={cn(
          "min-w-0 truncate",
          DESKTOP_SUGGESTION_ITEM_PRIMARY,
          detail && "max-w-[65%] shrink-0",
        )}
      >
        {title}
      </span>
      {detail && <span className="min-w-0 truncate text-foreground-subtle">{detail}</span>}
      {item.kind === "sessions-entry" && (
        <ChevronRight
          strokeWidth={1.75}
          className="ms-auto size-3.5 shrink-0 text-foreground-subtle rtl:-scale-x-100"
          aria-hidden
        />
      )}
    </>
  );
}

export function ComposerSuggestionMenu({
  menu,
  id,
  rootRef,
  className,
}: {
  menu: ComposerSuggestionMenuState;
  id: string;
  rootRef: RefObject<HTMLDivElement | null>;
  className: string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const labels = useComposerLabels();
  const { query, items, selectedIndex, onSelectedIndexChange, onSelect, onDismiss, onBack } = menu;
  const grouped = query.length === 1 && !onBack;
  const { above, maxHeight, rem } = useMenuPlacement(rootRef);
  const rowHeight = 1.75 * rem;
  const inset = 0.375 * rem;
  // Keep the full section boxes for sticky headers. Only the options inside
  // them are windowed, and the editor continues to own focus and selection.
  const { sections, entries } = useMemo(
    () => indexSuggestions(items, grouped, labels),
    [items, grouped, labels],
  );
  const estimate = useCallback(
    (entry: { heading: boolean }) => rowHeight + (entry.heading ? STICKY_HEADER_HEIGHT : 0),
    [rowHeight],
  );
  const { viewportRef, rows, setActive } = useVirtualList(entries, estimate, inset);
  const pointerIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) return observeListWheelHover(viewport, '[role="option"]');
  }, [viewportRef]);

  useLayoutEffect(() => {
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target) &&
        !menuRef.current?.contains(event.target)
      ) {
        onDismiss();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.target instanceof Element &&
        rootRef.current?.contains(event.target) &&
        !event.target.closest('[contenteditable="true"],textarea,[role="textbox"]')
      ) {
        onDismiss();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [onDismiss, rootRef]);

  const selectedGroup = entries[selectedIndex]?.group;
  const selectedValue = entries[selectedIndex]?.value;
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const pointer = pointerIndex.current;
    pointerIndex.current = null;
    if (!viewport || maxHeight <= 2 || selectedGroup === undefined || selectedValue === undefined)
      return;
    setActive({ index: selectedIndex, value: selectedValue }, pointer !== selectedIndex);
    if (pointer === selectedIndex) return;
    if (selectedIndex === 0) {
      viewport.scrollTop = 0;
      return;
    }
    const headers = grouped ? (selectedGroup + 1) * STICKY_HEADER_HEIGHT : 0;
    const rowTop = inset + headers + selectedIndex * rowHeight;
    const padding = Math.min(
      SCROLL_EDGE_FADE,
      Math.max(0, (viewport.clientHeight - (grouped ? STICKY_HEADER_HEIGHT : 0) - rowHeight) / 2),
    );
    const topInset = grouped
      ? Math.min(STICKY_HEADER_FADE, STICKY_HEADER_HEIGHT + padding)
      : padding;
    const top = rowTop - topInset;
    const bottom = rowTop + rowHeight + padding - viewport.clientHeight;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (bottom > viewport.scrollTop) viewport.scrollTop = bottom;
  }, [
    viewportRef,
    grouped,
    selectedIndex,
    selectedGroup,
    selectedValue,
    setActive,
    rowHeight,
    inset,
    maxHeight,
  ]);

  const visible: ReactNode[][] = sections.map(() => []);
  for (const { index, key } of rows) {
    const item = items[index];
    const { group } = entries[index];
    const selected = index === selectedIndex;
    visible[group].push(
      <div
        role="option"
        key={key}
        id={`${id}-${index}`}
        aria-selected={selected}
        aria-posinset={index + 1}
        aria-setsize={items.length}
        style={{ top: (index - sections[group].start) * rowHeight, height: rowHeight }}
        className={cn(
          DESKTOP_SUGGESTION_ITEM,
          "absolute inset-x-0 cursor-default rounded-[10px] px-2 text-foreground/80",
          "aria-selected:bg-composer-hover",
        )}
        onPointerMove={(event) => {
          if (event.pointerType === "touch" || selected) return;
          pointerIndex.current = index;
          onSelectedIndexChange(index);
        }}
        onClick={() => onSelect(index)}
      >
        <SuggestionContent item={item} />
      </div>,
    );
  }
  const groups = sections.map(({ label, count }, index) => ({
    label,
    rows: (
      <div className="relative" style={{ height: count * rowHeight }}>
        {visible[index]}
      </div>
    ),
  }));

  return (
    <div
      ref={menuRef}
      id={id}
      role="listbox"
      aria-label={
        onBack ? labels.threads : query.startsWith("/") ? labels.actions : labels.mentions
      }
      className={cn(
        "pointer-events-auto absolute inset-x-0 z-30 overflow-hidden text-[12px] leading-4 select-none",
        above ? "bottom-full mb-1" : "top-full mt-1",
        className,
      )}
      onMouseDown={(event) => event.preventDefault()}
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <StickyScrollArea
        viewportRef={viewportRef}
        sections={grouped ? groups : []}
        fadeEdges
        overscroll="contain"
        viewportTabIndex={-1}
        viewportStyle={{ maxHeight: Math.max(0, maxHeight - 2) }}
      >
        {(sections) => (
          <div style={{ padding: inset }}>
            {grouped ? sections : groups[0]?.rows}
            {!items.length && (
              <div className="px-2 py-2 text-muted-foreground">{labels.noMatches}</div>
            )}
          </div>
        )}
      </StickyScrollArea>
    </div>
  );
}
