import { Image } from "fumadocs-core/framework";
import { Link } from "fumadocs-core/link";
import { Info, TriangleAlert } from "lucide-react";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps, ReactNode } from "react";

import { SiteMdxCodeBlock } from "@/components/mdx-code-block";
import { HeadingLinkButton, MdxTab, MdxTabs } from "@/components/mdx-controls";
import { cn } from "@spiritagent/ui/cn";

function heading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  return function Heading({ children, id, className, ...props }: ComponentProps<"h1">) {
    if (!id)
      return (
        <Tag className={className} {...props}>
          {children}
        </Tag>
      );
    return (
      <Tag id={id} className={cn("group/heading flex items-center gap-1", className)} {...props}>
        <a data-card="" href={`#${id}`}>
          {children}
        </a>
        <HeadingLinkButton id={id} />
      </Tag>
    );
  };
}

function Callout({
  type,
  title,
  children,
}: {
  type?: "info" | "warn";
  title?: string;
  children: ReactNode;
}) {
  const Icon = type === "warn" ? TriangleAlert : Info;
  return (
    <div
      role="note"
      className={cn(
        "my-4 flex gap-2 rounded-xl border bg-card p-3 ps-1 text-sm text-card-foreground shadow-md",
        type === "warn"
          ? "[--callout-color:var(--color-amber-500)]"
          : "[--callout-color:var(--color-blue-500)]",
      )}
    >
      <div className="w-0.5 rounded-sm bg-(--callout-color)/50" />
      <Icon
        className="-me-0.5 size-5 fill-(--callout-color) text-card"
        strokeWidth={1.75}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {title && <p className="my-0! font-medium">{title}</p>}
        <div className="prose-no-margin text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

export function getMDXComponents(resolveHref?: (href: string) => string): MDXComponents {
  return {
    a: ({ href, ...props }) => (
      <Link href={href && resolveHref ? resolveHref(href) : href} {...props} />
    ),
    h1: heading("h1"),
    h2: heading("h2"),
    h3: heading("h3"),
    h4: heading("h4"),
    h5: heading("h5"),
    h6: heading("h6"),
    img: ({ className, ...props }) => (
      <Image
        sizes="(max-width: 768px) 100vw, (max-width: 1200px) 70vw, 900px"
        className={cn("rounded-lg", className)}
        {...props}
      />
    ),
    table: (props) => (
      <div className="prose-no-margin relative my-6 overflow-auto">
        <table {...props} />
      </div>
    ),
    pre: (props) => <SiteMdxCodeBlock {...props} />,
    Tabs: MdxTabs,
    Tab: MdxTab,
    Callout,
  };
}
