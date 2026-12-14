"use client";

import { TOCProvider, TOCScrollArea, useTOCItems } from "fumadocs-ui/components/toc";
import type { TOCProps, TOCProviderProps } from "fumadocs-ui/layouts/docs/page/slots/toc";
import { useEffect, useState } from "react";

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

export function DocsTOCProvider(props: TOCProviderProps) {
  return <TOCProvider {...props} />;
}

function tocItemId(url: string) {
  return url.startsWith("#") ? url.slice(1) : url;
}

function readNavReadingOffset() {
  const rootStyle = window.getComputedStyle(document.documentElement);
  const rawNavHeight = rootStyle.getPropertyValue("--site-nav-height");
  const rootFontSize = Number.parseFloat(rootStyle.fontSize);
  const parsed = parseCssLengthPx(rawNavHeight, rootFontSize);
  if (parsed !== null) {
    return parsed + DOCS_TOC_READING_GAP_PX;
  }
  const headerHeight = document.querySelector("header")?.getBoundingClientRect().height ?? 0;
  return computeReadingOffsetPx(
    headerHeight > 0 ? `${headerHeight}px` : "",
    rootFontSize,
    DEFAULT_SITE_NAV_HEIGHT_PX,
    DOCS_TOC_READING_GAP_PX,
  );
}

function useDocsActiveHeadingId() {
  const items = useTOCItems();
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    const ids = items.map((item) => tocItemId(item.url));
    if (ids.length === 0) {
      return;
    }

    let offset = readNavReadingOffset();
    let frameId: number | null = null;

    const update = () => {
      const headings: HeadingPosition[] = [];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        headings.push({
          id,
          top: el.getBoundingClientRect().top,
          height: el.offsetHeight,
        });
      }
      setActiveId(resolveActiveHeadingId(headings, offset, ids[0] ?? null));
    };

    const scheduleUpdate = () => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        update();
      });
    };

    const onResize = () => {
      offset = readNavReadingOffset();
      scheduleUpdate();
    };

    scheduleUpdate();
    window.addEventListener("scroll", scheduleUpdate, { passive: true, capture: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("hashchange", scheduleUpdate);
    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      window.removeEventListener("scroll", scheduleUpdate, { capture: true });
      window.removeEventListener("resize", onResize);
      window.removeEventListener("hashchange", scheduleUpdate);
    };
  }, [items]);

  return items.length === 0 ? null : activeId;
}

function DocsTOCList() {
  const items = useTOCItems();
  const activeId = useDocsActiveHeadingId();

  return (
    <nav className="flex flex-col">
      {items.map((item) => {
        const id = tocItemId(item.url);
        const isActive = activeId === id;
        return (
          <a
            key={item.url}
            href={item.url}
            data-active={isActive}
            aria-current={isActive ? "location" : undefined}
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

  return (
    <div
      id="nd-toc"
      {...container}
      className={cn(
        "sticky top-(--fd-docs-row-1) flex h-[calc(var(--fd-docs-height)-var(--fd-docs-row-1))] w-(--fd-toc-width) flex-col pt-12 pb-2 [grid-area:toc] max-xl:hidden xl:layout:[--fd-toc-width:268px]",
        container?.className,
      )}
    >
      <h3 className={`text-sm text-site-muted ${FONT_WEIGHT_NORMAL}`}>
        {messages.docs.onThisPage}
      </h3>
      <TOCScrollArea>
        <DocsTOCList />
      </TOCScrollArea>
    </div>
  );
}

/** Narrow viewports hide the sidebar TOC; do not fall back to an in-page popover. */
export function DocsTOCPopover() {
  return null;
}
