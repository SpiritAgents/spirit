import { Link } from "fumadocs-core/link";
import {
  findNeighbour,
  findPath,
  type Folder,
  type Item,
  type Root,
} from "fumadocs-core/page-tree";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { MAIN_CONTENT_ID } from "@/lib/site-layout";
import { cn } from "@spiritagent/ui/cn";

function PageLink({ item, label, next }: { item: Item; label: string; next?: boolean }) {
  const Icon = next ? ChevronRight : ChevronLeft;
  return (
    <Link
      href={item.url}
      rel={next ? "next" : "prev"}
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-4 text-sm transition-colors hover:bg-accent/80 hover:text-accent-foreground @max-lg:col-span-full",
        next && "text-end",
      )}
    >
      <div
        className={cn("inline-flex items-center gap-1.5 font-medium", next && "flex-row-reverse")}
      >
        <Icon className="-mx-1 size-4 shrink-0 rtl:rotate-180" strokeWidth={1.75} />
        <p>{item.name}</p>
      </div>
      <p className="truncate text-muted-foreground">{item.description ?? label}</p>
    </Link>
  );
}

export function DocsPageContainer({
  children,
  tree,
  url,
  previousLabel,
  nextLabel,
}: {
  children: ReactNode;
  tree: Root;
  url: string;
  previousLabel: string;
  nextLabel: string;
}) {
  const { previous, next } = findNeighbour(tree, url);
  const trail = findPath(tree.children, (node) => node.type === "page" && node.url === url, {
    includeSeparator: false,
  });
  const parents = trail?.filter(
    (node): node is Folder => node.type === "folder" && node.index?.url !== url,
  );

  return (
    <main id={MAIN_CONTENT_ID} tabIndex={-1} className="min-w-0 [grid-area:main] outline-none">
      <article
        id="nd-page"
        className="mx-auto flex w-full flex-col gap-4 py-6 md:pt-8 lg:px-6 xl:px-8 xl:pt-14"
      >
        {parents?.length ? (
          <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            {parents.map((folder, index) => (
              <Fragment key={folder.$id ?? index}>
                {index > 0 && (
                  <ChevronRight className="size-4 rtl:rotate-180" strokeWidth={1.75} aria-hidden />
                )}
                {folder.index ? (
                  <Link className="truncate" href={folder.index.url}>
                    {folder.name}
                  </Link>
                ) : (
                  <span className="truncate font-medium text-primary">{folder.name}</span>
                )}
              </Fragment>
            ))}
          </div>
        ) : null}
        {children}
        <div
          className={cn("@container grid gap-4", previous && next ? "grid-cols-2" : "grid-cols-1")}
        >
          {previous && <PageLink item={previous} label={previousLabel} />}
          {next && <PageLink item={next} label={nextLabel} next />}
        </div>
      </article>
    </main>
  );
}
