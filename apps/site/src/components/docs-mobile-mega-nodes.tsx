"use client";

import type { Item, Node } from "fumadocs-core/page-tree";
import Link from "next/link";
import type { ReactNode } from "react";

import { COMPACT_MEGA_ITEM_CLASS } from "@/components/site-compact-mega";
import { isSameDocsPath } from "@/lib/docs-nav-active";
import { isInternalNextRouteHref } from "@/lib/site-link";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";

function DocsMobileMegaLink({
  item,
  pathname,
  onNavigate,
}: {
  item: Item;
  pathname: string | null;
  onNavigate: () => void;
}) {
  if (isInternalNextRouteHref(item.url, item.external)) {
    return (
      <Link
        href={item.url}
        onClick={onNavigate}
        aria-current={isSameDocsPath(pathname, item.url) ? "page" : undefined}
        className={COMPACT_MEGA_ITEM_CLASS}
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
      className={COMPACT_MEGA_ITEM_CLASS}
    >
      {item.name}
    </a>
  );
}

export function DocsMobileMegaNodes({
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
