"use client";

import type { Folder, Item, Separator } from "fumadocs-core/page-tree";
import type { ReactNode } from "react";
import { usePathname } from "fumadocs-core/framework";
import * as Base from "fumadocs-ui/components/sidebar/base";

import { isDocsPathUnder, isSameDocsPath } from "@/lib/docs-nav-active";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { DESKTOP_INSET_SURFACE } from "@spiritagent/ui/chrome";
import { cn } from "@spiritagent/ui/cn";

const sidebarItemClass = cn(
  DESKTOP_INSET_SURFACE,
  `flex items-center rounded-sm px-2 py-[7px] text-sm text-foreground ${FONT_WEIGHT_NORMAL}`,
  "transition-none hover:before:bg-foreground/5 data-[active=true]:before:bg-foreground/5 data-[active=true]:text-foreground",
  "focus-visible:outline-none focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
);

const folderTriggerClass = cn(sidebarItemClass, "w-full cursor-pointer [&_[data-icon]]:size-3.5");
const folderButtonTriggerClass = cn(
  DESKTOP_INSET_SURFACE,
  `flex w-full cursor-pointer items-center rounded-sm px-2 py-[7px] text-sm text-foreground ${FONT_WEIGHT_NORMAL}`,
  "transition-none hover:before:bg-foreground/5",
  "focus-visible:outline-none focus-visible:ring-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring/50",
  "data-[active=true]:text-foreground [&_[data-icon]]:size-3.5",
);

export function DocsSidebarSeparator({ item }: { item: Separator }) {
  return (
    <Base.SidebarSeparator
      className={`mt-6 mb-1.5 px-2 text-sm text-site-muted first:mt-0 ${FONT_WEIGHT_NORMAL}`}
    >
      {item.name}
    </Base.SidebarSeparator>
  );
}

export function DocsSidebarItem({ item }: { item: Item }) {
  const pathname = usePathname();
  const active = !item.external && isSameDocsPath(pathname, item.url);

  return (
    <Base.SidebarItem
      href={item.url}
      external={item.external}
      active={active}
      aria-current={active ? "page" : undefined}
      className={sidebarItemClass}
    >
      {item.name}
    </Base.SidebarItem>
  );
}

export function DocsSidebarFolder({ item, children }: { item: Folder; children: ReactNode }) {
  const pathname = usePathname();
  const indexUrl = item.index?.url;
  const indexActive = Boolean(
    indexUrl && !item.index?.external && isSameDocsPath(pathname, indexUrl),
  );
  const childActive = folderContainsPath(item, pathname);

  return (
    <Base.SidebarFolder
      collapsible={item.collapsible}
      active={indexActive || childActive}
      defaultOpen={item.defaultOpen}
    >
      {item.index ? (
        <Base.SidebarFolderLink
          href={item.index.url}
          active={indexActive}
          aria-current={indexActive ? "page" : undefined}
          external={item.index.external}
          className={folderTriggerClass}
        >
          {item.name}
        </Base.SidebarFolderLink>
      ) : (
        <Base.SidebarFolderTrigger data-active={childActive} className={folderButtonTriggerClass}>
          {item.name}
        </Base.SidebarFolderTrigger>
      )}
      <Base.SidebarFolderContent className="ps-2">{children}</Base.SidebarFolderContent>
    </Base.SidebarFolder>
  );
}

function folderContainsPath(folder: Folder, pathname: string): boolean {
  return folder.children.some((node) => {
    if (node.type === "page") {
      return !node.external && isDocsPathUnder(pathname, node.url);
    }
    if (node.type === "folder") {
      const indexUrl = node.index?.url;
      if (indexUrl && !node.index?.external && isDocsPathUnder(pathname, indexUrl)) {
        return true;
      }
      return folderContainsPath(node, pathname);
    }
    return false;
  });
}

export const docsSidebarComponents = {
  Separator: DocsSidebarSeparator,
  Item: DocsSidebarItem,
  Folder: DocsSidebarFolder,
};
