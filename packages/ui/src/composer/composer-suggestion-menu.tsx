import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { File, Folder, MessageCircle } from "lucide-react";
import {
  createElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { DESKTOP_SUGGESTION_ITEM, DESKTOP_SUGGESTION_ITEM_PRIMARY } from "../chrome.js";
import { cn } from "../cn.js";
import { observeListWheelHover } from "../rendering/list-wheel-hover.js";
import { scrollAreaViewport } from "../rendering/use-sticky-header-pinned.js";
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
  workspaceFileBasename,
} from "./path-utils.js";
import { SLASH_ACTION_ICONS } from "./slash-action-icons.js";
import type { ComposerSuggestionMenuState } from "./suggestion-navigation.js";
import { useWorkspaceFileIcon } from "./workspace-file-icon-context.js";

const MAX_HEIGHT = 320;

// The containing block tracks the surface's width and position, even in a scaled demo.
// Only the choice of side and the scroll viewport's height need layout measurements.
function useMenuPlacement(rootRef: RefObject<HTMLDivElement | null>) {
  const [placement, setPlacement] = useState({ above: false, maxHeight: MAX_HEIGHT });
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
      setPlacement((prev) =>
        prev.above === above && prev.maxHeight === maxHeight ? prev : { above, maxHeight },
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
      detail = path !== title ? path : undefined;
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
  const { above, maxHeight } = useMenuPlacement(rootRef);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const getViewport = useCallback(() => scrollAreaViewport(scrollRoot.current), []);
  const pointerIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const viewport = getViewport();
    if (viewport) return observeListWheelHover(viewport, '[role="option"]');
  }, [getViewport]);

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

  useLayoutEffect(() => {
    const viewport = getViewport();
    const item = viewport?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!viewport || !item || maxHeight <= 2) return;
    const pointer = pointerIndex.current;
    pointerIndex.current = null;
    if (pointer === selectedIndex) return;
    if (selectedIndex === 0) {
      viewport.scrollTop = 0;
      return;
    }
    const bounds = viewport.getBoundingClientRect();
    const scale = bounds.height / viewport.clientHeight || 1;
    const row = item.getBoundingClientRect();
    const padding = Math.min(
      SCROLL_EDGE_FADE,
      Math.max(
        0,
        (viewport.clientHeight - (grouped ? STICKY_HEADER_HEIGHT : 0) - item.offsetHeight) / 2,
      ),
    );
    const topInset = grouped
      ? Math.min(STICKY_HEADER_FADE, STICKY_HEADER_HEIGHT + padding)
      : padding;
    const top = (row.top - bounds.top) / scale - topInset;
    const bottom = (row.bottom - bounds.bottom) / scale + padding;
    if (top < 0) viewport.scrollTop += top;
    else if (bottom > 0) viewport.scrollTop += bottom;
  }, [getViewport, grouped, selectedIndex, maxHeight]);

  const groups: { label: string; rows: ReactNode[] }[] = [];
  items.forEach((item, index) => {
    const label = grouped ? groupLabel(item, labels) : "";
    let group = groups.at(-1);
    if (!group || group.label !== label) {
      group = { label, rows: [] };
      groups.push(group);
    }
    const selected = index === selectedIndex;
    group.rows.push(
      <div
        role="option"
        key={"id" in item ? item.id : "path" in item ? item.path : item.kind}
        id={`${id}-${index}`}
        aria-selected={selected}
        className={cn(
          DESKTOP_SUGGESTION_ITEM,
          "h-7 cursor-default rounded-[10px] px-2 text-foreground/80",
          selected && "bg-foreground/[0.06] dark:bg-foreground/10",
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
  });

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
        ref={scrollRoot}
        sections={grouped ? groups : []}
        fadeEdges
        overscroll="contain"
        viewportTabIndex={-1}
        viewportStyle={{ maxHeight: Math.max(0, maxHeight - 2) }}
      >
        {(sections) => (
          <div className="p-1.5">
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
