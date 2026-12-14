"use client";

import type { ComponentProps } from "react";
import { useDocsPage } from "fumadocs-ui/layouts/docs/page";

import { MAIN_CONTENT_ID } from "@/lib/site-layout";
import { cn } from "@spiritagent/ui/cn";

export function DocsPageContainer({ className, children, ...props }: ComponentProps<"article">) {
  const { full } = useDocsPage();

  return (
    <main id={MAIN_CONTENT_ID} tabIndex={-1} className="min-w-0 [grid-area:main] outline-none">
      <article
        id="nd-page"
        data-full={full}
        {...props}
        className={cn(
          "mx-auto flex w-full max-w-[900px] flex-col gap-4 px-4 py-6 md:px-6 md:pt-8 xl:px-8 xl:pt-14",
          full && "max-w-[1168px]",
          className,
        )}
      >
        {children}
      </article>
    </main>
  );
}
