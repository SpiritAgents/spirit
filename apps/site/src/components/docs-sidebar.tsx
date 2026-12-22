"use client";

import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Link } from "fumadocs-core/link";
import type { Folder, Item, Node } from "fumadocs-core/page-tree";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { useI18n } from "@/i18n/provider";
import { isDocsPathUnder, isSameDocsPath } from "@/lib/docs-nav-active";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";
import { ScrollArea } from "@spiritagent/ui/scroll-area";

const sidebarItemClass = cn(
  DESKTOP_INSET_SURFACE,
  `flex items-center rounded-sm px-2 py-[7px] text-sm text-foreground ${FONT_WEIGHT_NORMAL}`,
  "transition-none hover:before:bg-foreground/5 aria-[current=page]:before:bg-foreground/5",
  "focus-visible:outline-none focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

function DocsSidebarItem({ item, id }: { item: Item; id?: string }) {
  const pathname = usePathname();
  const active = !item.external && isSameDocsPath(pathname, item.url);
  const link = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const anchor = link.current;
    if (!active || !anchor) return;
    // Scrolling the whole document would undo deep links to headings.
    const viewport = anchor.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;
    const observer = new ResizeObserver(() => {
      const bounds = viewport.getBoundingClientRect();
      if (!bounds.height) return;
      const row = anchor.getBoundingClientRect();
      if (row.top < bounds.top + 16 || row.bottom > bounds.bottom - 16) {
        viewport.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2;
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [active]);

  return (
    <Link
      id={id}
      ref={link}
      href={item.url}
      external={item.external}
      aria-current={active ? "page" : undefined}
      className={cn(sidebarItemClass, id && "flex-1")}
    >
      {item.name}
    </Link>
  );
}

function folderContainsPath(folder: Folder, pathname: string): boolean {
  return (
    Boolean(folder.index && !folder.index.external && isSameDocsPath(pathname, folder.index.url)) ||
    folder.children.some((node) =>
      node.type === "folder"
        ? folderContainsPath(node, pathname)
        : node.type === "page" && !node.external && isDocsPathUnder(pathname, node.url),
    )
  );
}

function DocsSidebarFolder({ item }: { item: Folder }) {
  const pathname = usePathname();
  const labelId = useId();
  const [open, setOpen] = useState(
    () => folderContainsPath(item, pathname) || item.defaultOpen === true,
  );
  const [previousPath, setPreviousPath] = useState(pathname);
  if (previousPath !== pathname) {
    setPreviousPath(pathname);
    if (folderContainsPath(item, pathname)) setOpen(true);
  }

  const children = <DocsSidebarNodes nodes={item.children} />;
  if (item.collapsible === false) {
    return (
      <div>
        {item.index ? (
          <DocsSidebarItem item={item.index} />
        ) : (
          <p className={sidebarItemClass}>{item.name}</p>
        )}
        <div className="ps-2">{children}</div>
      </div>
    );
  }

  const icon = (
    <ChevronDown
      strokeWidth={1.75}
      aria-hidden
      className={cn(
        "ms-auto size-3.5 transition-transform motion-reduce:transition-none",
        !open && "-rotate-90 rtl:rotate-90",
      )}
    />
  );
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex">
        {item.index && <DocsSidebarItem item={item.index} id={labelId} />}
        <CollapsibleTrigger
          aria-labelledby={item.index ? labelId : undefined}
          className={cn(sidebarItemClass, "cursor-pointer", !item.index && "w-full")}
        >
          {!item.index && item.name}
          {icon}
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel className="docs-sidebar-folder overflow-hidden ps-2">
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function DocsSidebarNodes({ nodes }: { nodes: Node[] }) {
  return nodes.map((node, index) => {
    if (node.type === "page") return <DocsSidebarItem key={node.url} item={node} />;
    if (node.type === "folder") {
      return <DocsSidebarFolder key={node.$id ?? index} item={node} />;
    }
    return (
      <p
        key={node.$id ?? index}
        className={`mt-6 mb-1.5 px-2 text-sm text-site-muted first:mt-0 ${FONT_WEIGHT_NORMAL}`}
      >
        {node.name}
      </p>
    );
  });
}

export function DocsSidebar({ nodes }: { nodes: Node[] }) {
  const { messages } = useI18n();
  return (
    <nav
      id="nd-sidebar"
      aria-label={messages.docs.metaTitle}
      className="sticky top-(--site-nav-height) hidden h-[calc(100dvh-var(--site-nav-height))] justify-end [grid-area:sidebar] lg:flex"
    >
      <ScrollArea
        overscroll="contain"
        className="w-[calc(var(--docs-sidebar-width)+0.5rem)]"
        viewportClassName="mask-[linear-gradient(to_bottom,transparent,white_12px,white_calc(100%-12px),transparent)]"
      >
        <div className="flex flex-col py-4">
          <DocsSidebarNodes nodes={nodes} />
        </div>
      </ScrollArea>
    </nav>
  );
}
