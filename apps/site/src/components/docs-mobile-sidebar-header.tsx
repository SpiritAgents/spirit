"use client";

import type { Item, Node } from "fumadocs-core/page-tree";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps, ReactNode } from "react";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useTreeContext } from "fumadocs-ui/contexts/tree";
import { useSidebar } from "fumadocs-ui/components/sidebar/base";

import { SiteCompactMega } from "@/components/site-compact-mega";
import { useI18n } from "@/i18n/provider";
import { isSameDocsPath } from "@/lib/docs-nav-active";
import { observeUntilElement } from "@/lib/docs-toc-helpers";
import {
  DOCS_FRAME_CLASS,
  DOCS_MOBILE_MEGA_ROOT_ID,
  DOCS_MOBILE_MEGA_TOGGLE_EVENT,
  consumeDocsMegaToggleIfPending,
  DOCS_SIDEBAR_DRAWER_COLLAPSE_QUERY,
  DOCS_SIDEBAR_DRAWER_QUERY,
  SITE_NAV_COMPACT_QUERY,
  SITE_NAV_MENU_OPEN_EVENT,
} from "@/lib/site-layout";
import { isInternalNextRouteHref } from "@/lib/site-link";
import { getSiteNavMenus } from "@/lib/site-nav-menus";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@spiritagent/ui/cn";

function subscribeToMegaRoot(callback: () => void): () => void {
  return observeUntilElement(
    document.body ?? document.documentElement,
    () => document.getElementById(DOCS_MOBILE_MEGA_ROOT_ID),
    callback,
  );
}

export function DocsMobileSidebarHeader({
  className,
  ref: _ref,
  ...props
}: ComponentProps<"header">) {
  return (
    <div
      id="nd-subnav"
      className={cn(
        "[grid-area:header] pointer-events-none z-30 md:hidden max-md:layout:[--fd-header-height:0px]",
        className,
      )}
      {...props}
    >
      <DocsMobileMega />
    </div>
  );
}

function DocsMobileMega() {
  const { open, setOpen } = useSidebar();
  const { root } = useTreeContext();
  const pathname = usePathname();
  const { messages, localizedPath } = useI18n();
  const megaRoot = useSyncExternalStore(
    subscribeToMegaRoot,
    () => document.getElementById(DOCS_MOBILE_MEGA_ROOT_ID),
    () => null,
  );
  const includeExplore = useMediaQuery(SITE_NAV_COMPACT_QUERY);
  const isDrawer = useMediaQuery(DOCS_SIDEBAR_DRAWER_QUERY);
  const menus = getSiteNavMenus(messages.hero.nav, localizedPath);

  const closeOnDesktop = useEffectEvent(() => {
    if (open) {
      setOpen(false);
    }
  });
  useEffect(() => {
    const media = window.matchMedia(DOCS_SIDEBAR_DRAWER_COLLAPSE_QUERY);
    const onChange = () => {
      if (media.matches) {
        closeOnDesktop();
      }
    };
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener(SITE_NAV_MENU_OPEN_EVENT, close);
    return () => window.removeEventListener(SITE_NAV_MENU_OPEN_EVENT, close);
  }, [setOpen]);

  useEffect(() => {
    const toggle = () => {
      consumeDocsMegaToggleIfPending();
      setOpen((current) => !current);
    };
    window.addEventListener(DOCS_MOBILE_MEGA_TOGGLE_EVENT, toggle);
    if (consumeDocsMegaToggleIfPending()) setOpen((current) => !current);
    return () => window.removeEventListener(DOCS_MOBILE_MEGA_TOGGLE_EVENT, toggle);
  }, [setOpen]);

  if (!megaRoot || !isDrawer) return null;

  return createPortal(
    <SiteCompactMega
      open={open}
      onClose={() => setOpen(false)}
      menus={includeExplore ? menus : []}
      exploreLabel={messages.hero.nav.explore}
      backLabel={messages.hero.nav.back}
      frameClass={DOCS_FRAME_CLASS}
      collapseQuery={DOCS_SIDEBAR_DRAWER_COLLAPSE_QUERY}
      rootExtra={
        <DocsMobileMegaNodes
          nodes={root.children}
          pathname={pathname}
          onNavigate={() => setOpen(false)}
        />
      }
    />,
    megaRoot,
  );
}

function DocsMobileMegaLink({
  item,
  pathname,
  onNavigate,
}: {
  item: Item;
  pathname: string | null;
  onNavigate: () => void;
}) {
  const active = !item.external && isSameDocsPath(pathname, item.url);
  const linkClassName = cn(
    `block w-fit rounded-md px-2.5 py-0.5 text-[28px] ${FONT_WEIGHT_NORMAL} leading-[1.2] tracking-[-0.01em] text-foreground`,
    "transition-colors duration-150 hover:text-foreground/60",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
    "data-[active=true]:bg-foreground/5",
  );

  if (isInternalNextRouteHref(item.url, item.external)) {
    return (
      <Link
        href={item.url}
        onClick={onNavigate}
        data-active={active}
        aria-current={active ? "page" : undefined}
        className={linkClassName}
      >
        {item.name}
      </Link>
    );
  }

  return (
    <a
      href={item.url}
      onClick={onNavigate}
      {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      data-active={false}
      className={linkClassName}
    >
      {item.name}
    </a>
  );
}

function DocsMobileMegaNodes({
  nodes,
  pathname,
  onNavigate,
}: {
  nodes: Node[];
  pathname: string | null;
  onNavigate: () => void;
}) {
  const parts: ReactNode[] = [];
  let batch: Item[] = [];

  const flush = (key: string) => {
    if (batch.length === 0) return;
    const items = batch;
    batch = [];
    parts.push(
      <ul key={key} className="mt-4 flex flex-col items-start gap-2 first:mt-0">
        {items.map((item) => (
          <li key={item.url}>
            <DocsMobileMegaLink item={item} pathname={pathname} onNavigate={onNavigate} />
          </li>
        ))}
      </ul>,
    );
  };

  nodes.forEach((node, index) => {
    if (node.type === "page") {
      batch.push(node);
      return;
    }
    flush(`pages-${index}`);
    if (node.type === "separator") {
      parts.push(
        <p
          key={node.$id ?? `sep-${index}`}
          className={`mt-6 text-[13px] first:mt-0 ${FONT_WEIGHT_NORMAL} leading-none text-site-muted`}
        >
          {node.name}
        </p>,
      );
      return;
    }
    parts.push(
      <div key={node.$id ?? `folder-${index}`} className="mt-6 first:mt-0">
        <p className={`text-[13px] ${FONT_WEIGHT_NORMAL} leading-none text-site-muted`}>
          {node.name}
        </p>
        {node.index ? (
          <ul className="mt-4 flex flex-col items-start gap-2">
            <li>
              <DocsMobileMegaLink item={node.index} pathname={pathname} onNavigate={onNavigate} />
            </li>
          </ul>
        ) : null}
        <DocsMobileMegaNodes nodes={node.children} pathname={pathname} onNavigate={onNavigate} />
      </div>,
    );
  });
  flush("pages-end");
  return parts;
}
