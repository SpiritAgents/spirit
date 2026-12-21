"use client";

import { ChevronDown } from "lucide-react";
import { TOCProvider, TOCScrollArea, useTOCItems } from "fumadocs-ui/components/toc";
import type {
  TOCPopoverProps,
  TOCProps,
  TOCProviderProps,
} from "fumadocs-ui/layouts/docs/page/slots/toc";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";

import { useI18n } from "@/i18n/provider";
import {
  computeReadingOffsetPx,
  DEFAULT_SITE_NAV_HEIGHT_PX,
  DOCS_TOC_READING_GAP_PX,
  parseCssLengthPx,
  resolveActiveHeadingId,
  type HeadingPosition,
} from "@/lib/docs-toc-helpers";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { cn } from "@spiritagent/ui/cn";

const DocsActiveHeadingContext = createContext<string | null>(null);

function tocItemId(url: string) {
  return url.startsWith("#") ? url.slice(1) : url;
}

function readNavReadingOffset(): number {
  const rootStyle = window.getComputedStyle(document.documentElement);
  const rawNavHeight = rootStyle.getPropertyValue("--site-nav-height");
  const rootFontSize = Number.parseFloat(rootStyle.fontSize);
  const popoverHeight =
    document.getElementById("nd-toc-popover")?.getBoundingClientRect().height ?? 0;
  const parsed = parseCssLengthPx(rawNavHeight, rootFontSize);
  if (parsed !== null) {
    return parsed + popoverHeight + DOCS_TOC_READING_GAP_PX;
  }
  const headerHeight = document.querySelector("header")?.getBoundingClientRect().height ?? 0;
  return (
    computeReadingOffsetPx(
      headerHeight > 0 ? `${headerHeight}px` : "",
      rootFontSize,
      DEFAULT_SITE_NAV_HEIGHT_PX,
      DOCS_TOC_READING_GAP_PX,
    ) + popoverHeight
  );
}

function isDocumentScrollTarget(target: EventTarget | null): boolean {
  return (
    target === null ||
    target === window ||
    target === document ||
    target === document.documentElement ||
    target === document.body ||
    target === document.scrollingElement
  );
}

interface CachedHeadingEntry {
  id: string;
  el: HTMLElement;
  docTop: number;
  height: number;
}

function DocsActiveHeadingSync({ children }: { children: React.ReactNode }) {
  const items = useTOCItems();
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    const ids = items.map((item) => tocItemId(item.url));
    if (ids.length === 0) {
      return;
    }

    let offset = readNavReadingOffset();
    let frameId: number | null = null;
    let layoutDirty = true;
    let cachedHeadings: CachedHeadingEntry[] = [];
    let cancelled = false;

    const measureHeadings = () => {
      const scrollY = window.scrollY;
      const needsLookup =
        cachedHeadings.length < ids.length || cachedHeadings.some((entry) => !entry.el.isConnected);
      if (needsLookup) {
        const next: CachedHeadingEntry[] = [];
        for (const id of ids) {
          const el = document.getElementById(id);
          if (!el) continue;
          next.push({
            id,
            el,
            docTop: el.getBoundingClientRect().top + scrollY,
            height: el.offsetHeight,
          });
        }
        cachedHeadings = next;
      } else {
        for (const entry of cachedHeadings) {
          entry.docTop = entry.el.getBoundingClientRect().top + scrollY;
          entry.height = entry.el.offsetHeight;
        }
      }
      layoutDirty = false;
    };

    const update = () => {
      if (layoutDirty || cachedHeadings.some((entry) => !entry.el.isConnected)) {
        measureHeadings();
      }
      const scrollY = window.scrollY;
      const headings: HeadingPosition[] = cachedHeadings.map((entry) => ({
        id: entry.id,
        top: entry.docTop - scrollY,
        height: entry.height,
      }));
      setActiveId(resolveActiveHeadingId(headings, offset, ids[0] ?? null));
    };

    const scheduleUpdate = () => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        update();
      });
    };

    const onScroll = (event: Event) => {
      if (!isDocumentScrollTarget(event.target)) {
        return;
      }
      scheduleUpdate();
    };

    const markLayoutDirtyAndSchedule = () => {
      layoutDirty = true;
      scheduleUpdate();
    };

    const onResize = () => {
      offset = readNavReadingOffset();
      markLayoutDirtyAndSchedule();
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && document.body) {
      resizeObserver = new ResizeObserver(markLayoutDirtyAndSchedule);
      resizeObserver.observe(document.body);
    }

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) {
          markLayoutDirtyAndSchedule();
        }
      });
    }

    scheduleUpdate();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("hashchange", markLayoutDirtyAndSchedule);
    return () => {
      cancelled = true;
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("hashchange", markLayoutDirtyAndSchedule);
    };
  }, [items]);

  return (
    <DocsActiveHeadingContext.Provider value={items.length === 0 ? null : activeId}>
      {children}
    </DocsActiveHeadingContext.Provider>
  );
}

export function DocsTOCProvider({ children, ...props }: TOCProviderProps) {
  return (
    <TOCProvider {...props}>
      <DocsActiveHeadingSync>{children}</DocsActiveHeadingSync>
    </TOCProvider>
  );
}

function DocsTOCList({
  ariaLabel,
  labelledBy,
  onSelect,
}: {
  ariaLabel?: string;
  labelledBy?: string;
  onSelect?: () => void;
}) {
  const items = useTOCItems();
  const activeId = useContext(DocsActiveHeadingContext);

  return (
    <nav
      aria-label={labelledBy ? undefined : ariaLabel}
      aria-labelledby={labelledBy}
      className="flex flex-col"
    >
      {items.map((item) => {
        const id = tocItemId(item.url);
        const isActive = activeId === id;
        return (
          <a
            key={item.url}
            href={item.url}
            data-active={isActive}
            aria-current={isActive ? "location" : undefined}
            onClick={onSelect}
            className={cn(
              `rounded-sm py-1.5 text-sm text-muted-foreground hover:text-foreground data-[active=true]:text-foreground ${FONT_WEIGHT_NORMAL}`,
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
              item.depth === 3 && "ps-3",
              item.depth >= 4 && "ps-5",
            )}
          >
            {item.title}
          </a>
        );
      })}
    </nav>
  );
}

export function DocsTOC({ container }: TOCProps) {
  const { messages } = useI18n();
  const items = useTOCItems();
  const headingId = useId();

  if (items.length === 0) {
    return null;
  }

  return (
    <div
      id="nd-toc"
      {...container}
      className={cn(
        "sticky top-(--fd-docs-row-1) flex h-[calc(var(--fd-docs-height)-var(--fd-docs-row-1))] w-(--fd-toc-width) flex-col pt-12 pb-2 [grid-area:toc] max-xl:hidden xl:layout:[--fd-toc-width:268px]",
        container?.className,
      )}
    >
      <p id={headingId} className={`text-sm text-site-muted ${FONT_WEIGHT_NORMAL}`}>
        {messages.docs.onThisPage}
      </p>
      <TOCScrollArea>
        <DocsTOCList labelledBy={headingId} />
      </TOCScrollArea>
    </div>
  );
}

/** Collapsible section TOC bar for viewports narrower than `xl` (1280px). */
export function DocsTOCPopover({ container }: TOCPopoverProps) {
  const items = useTOCItems();
  const activeId = useContext(DocsActiveHeadingContext);
  const { messages } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1280px)");
    const onChange = () => {
      if (media.matches) {
        setOpen(false);
      }
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  if (items.length === 0) {
    return null;
  }

  const activeItem = items.find((item) => tocItemId(item.url) === activeId);

  return (
    <div
      id="nd-toc-popover"
      data-toc-popover=""
      {...container}
      ref={rootRef}
      className={cn(
        "sticky top-(--fd-docs-row-2) z-10 [grid-area:toc-popover] h-(--fd-toc-popover-height) xl:hidden max-xl:layout:[--fd-toc-popover-height:--spacing(10)]",
        container?.className,
      )}
    >
      <div className="bg-background">
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          className={cn(
            `flex h-10 w-full cursor-pointer items-center justify-between gap-2 px-0 text-start text-sm text-foreground lg:px-6 ${FONT_WEIGHT_NORMAL}`,
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-site-muted">{messages.docs.onThisPage}</span>
            {activeItem && !open ? (
              <span className="truncate text-foreground">{activeItem.title}</span>
            ) : null}
          </span>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-site-muted transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-180",
            )}
            aria-hidden
            strokeWidth={1.75}
          />
        </button>
        {open ? (
          <div
            id={panelId}
            className="max-h-[50vh] overflow-y-auto overscroll-contain border-t border-border/40 px-0 py-2 lg:px-6"
          >
            <DocsTOCList ariaLabel={messages.docs.onThisPage} onSelect={() => setOpen(false)} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
