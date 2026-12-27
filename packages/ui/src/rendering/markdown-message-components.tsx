import { isMarkdownLocalPathUrl } from "./markdown-local-url.js";
import {
  createContext,
  useContext,
  type AnchorHTMLAttributes,
  type ComponentPropsWithoutRef,
  type ComponentType,
  type HTMLAttributes,
  type ImgHTMLAttributes,
  type InputHTMLAttributes,
  type MouseEvent,
} from "react";

import {
  MarkdownImage,
  MarkdownImageSource,
  MarkdownPictureContext,
  type ReadManagedImagePreviewDataUrl,
} from "./markdown-image.js";
import { MarkdownVideo, type ReadManagedVideoPreviewUrl } from "./markdown-video.js";
import type { ReadLocalImagePreview, ReadLocalVideoPreview } from "./media-types.js";
import { TextLink } from "../link.js";
import { ScrollArea } from "../scroll-area.js";
import type { WorkspaceMarkdownLinkClickHandler } from "./workspace-markdown-link-context.js";
import {
  isMarkdownFragmentHref,
  scrollMarkdownFragmentIntoView,
} from "./markdown-fragment-link.js";
import { isCompletedMarkdownUrl } from "./markdown-completed-urls.js";
import { slugifyMarkdownHeadingChildren } from "./markdown-heading-slug.js";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "../typography.js";
import { cn } from "../cn.js";

export type MarkdownTone = "default" | "muted";
export type MarkdownSize = "default" | "compact";
export type MarkdownLinkComponentProps = ComponentPropsWithoutRef<"a"> & {
  muted?: boolean;
  streaming?: boolean;
};
export type MarkdownLinkComponent = ComponentType<MarkdownLinkComponentProps>;

/**
 * Propagates streaming state to markdown links without putting `streaming` in
 * the Streamdown `components` memo, keeping element component identities stable
 * across `streaming: true -> false` transitions.
 */
export const MarkdownStreamingContext = createContext<boolean | undefined>(undefined);

/**
 * Set of HTTP(S) URLs already closed/terminated in the raw streaming Markdown.
 * When `MarkdownStreamingContext` is true, anchors matching an entry here receive
 * `streaming={false}` so their favicon and preview can load before the whole turn finishes.
 */
export const MarkdownCompletedUrlsContext = createContext<ReadonlySet<string> | null>(null);

/**
 * Propagates per-block text direction directly onto rendered block elements in streaming mode
 * instead of letting Streamdown wrap each block in `<div dir="..." style="display: contents">`,
 * which disables container spacing and causes every block to match `:first-child` and `:last-child`.
 */
export const MarkdownBlockDirectionContext = createContext<"ltr" | "rtl" | undefined>(undefined);

export function createMarkdownMessageComponents(
  readManagedImagePreviewDataUrl?: ReadManagedImagePreviewDataUrl,
  tone: MarkdownTone = "default",
  readManagedVideoPreviewUrl?: ReadManagedVideoPreviewUrl,
  onLinkClick?: WorkspaceMarkdownLinkClickHandler,
  size: MarkdownSize = "default",
  allowHtml = false,
  readLocalImagePreviewDataUrl?: ReadLocalImagePreview,
  localImageBaseDir?: string,
  localImageAllowedRootDir?: string,
  readLocalVideoPreviewUrl?: ReadLocalVideoPreview,
  linkComponent?: MarkdownLinkComponent,
  linkStreaming = false,
): Record<string, ComponentType<Record<string, unknown>>> {
  const compact = size === "compact";
  const muted = tone === "muted";
  const defaultText = "text-foreground";
  const bodyText = muted
    ? compact
      ? "text-xs leading-relaxed text-foreground/80"
      : "text-sm leading-relaxed text-muted-foreground"
    : compact
      ? "text-xs leading-relaxed text-foreground"
      : "text-sm leading-relaxed text-foreground";
  const headingText = muted
    ? compact
      ? "text-foreground/85"
      : "text-muted-foreground"
    : defaultText;
  const inlineCodeText = muted
    ? compact
      ? "text-foreground/80"
      : "text-muted-foreground"
    : defaultText;
  const blockCodeText = inlineCodeText;
  const tableCellText = muted
    ? compact
      ? "text-foreground/80"
      : "text-muted-foreground"
    : defaultText;
  function MarkdownAnchor({
    className,
    href,
    children,
    onClick,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement>) {
    const contextStreaming = useContext(MarkdownStreamingContext);
    const completedUrls = useContext(MarkdownCompletedUrlsContext);
    const hrefValue = href?.trim() ?? "";
    const rawStreaming = contextStreaming ?? linkStreaming;
    const effectiveStreaming = rawStreaming && !isCompletedMarkdownUrl(completedUrls, hrefValue);
    const isFragmentLink = isMarkdownFragmentHref(hrefValue);
    // Middle clicks and context menus must never dispatch a local path to the browser.
    const local = isMarkdownLocalPathUrl(hrefValue);
    const LinkComponent = linkComponent ?? TextLink;
    return (
      <LinkComponent
        className={cn("break-words", className)}
        muted={muted}
        {...(linkComponent ? { streaming: effectiveStreaming } : {})}
        href={local ? "#" : href}
        target={local || isFragmentLink ? undefined : "_blank"}
        rel={isFragmentLink ? undefined : "noopener noreferrer"}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          onClick?.(event);
          if (local) event.preventDefault();
          if (isFragmentLink) {
            event.preventDefault();
            scrollMarkdownFragmentIntoView(hrefValue, event.currentTarget);
            return;
          }
          if (hrefValue && onLinkClick?.(hrefValue, event)) {
            event.preventDefault();
          }
        }}
        {...props}
      >
        {children}
      </LinkComponent>
    );
  }
  function MarkdownH1({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h1
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn(
                "mt-2.5 mb-1.5 text-base tracking-tight rtl:tracking-normal first:mt-0",
                FONT_WEIGHT_MEDIUM,
              )
            : muted
              ? cn(
                  "mt-3 mb-2 text-xl tracking-tight rtl:tracking-normal first:mt-0",
                  FONT_WEIGHT_MEDIUM,
                )
              : cn(
                  "mt-4 mb-2 text-2xl tracking-tight rtl:tracking-normal first:mt-0",
                  FONT_WEIGHT_MEDIUM,
                ),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h1>
    );
  }
  function MarkdownH2({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h2
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn(
                "mt-2 mb-1 text-sm tracking-tight rtl:tracking-normal first:mt-0",
                FONT_WEIGHT_MEDIUM,
              )
            : muted
              ? cn(
                  "mt-3 mb-1.5 text-lg tracking-tight rtl:tracking-normal first:mt-0",
                  FONT_WEIGHT_MEDIUM,
                )
              : cn(
                  "mt-3.5 mb-1.5 text-xl tracking-tight rtl:tracking-normal first:mt-0",
                  FONT_WEIGHT_MEDIUM,
                ),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h2>
    );
  }
  function MarkdownH3({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h3
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn("mt-2 mb-1 text-sm first:mt-0", FONT_WEIGHT_MEDIUM)
            : muted
              ? cn("mt-2.5 mb-1 text-base first:mt-0", FONT_WEIGHT_MEDIUM)
              : cn("mt-3 mb-1 text-lg first:mt-0", FONT_WEIGHT_MEDIUM),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h3>
    );
  }
  function MarkdownH4({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h4
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn("mt-2 mb-1 text-xs first:mt-0", FONT_WEIGHT_MEDIUM)
            : muted
              ? cn("mt-2 mb-1 text-sm first:mt-0", FONT_WEIGHT_MEDIUM)
              : cn("mt-2.5 mb-1 text-base first:mt-0", FONT_WEIGHT_MEDIUM),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h4>
    );
  }
  function MarkdownH5({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h5
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn("mt-1.5 mb-1 text-xs first:mt-0", FONT_WEIGHT_MEDIUM)
            : muted
              ? cn("mt-2 mb-1 text-xs first:mt-0", FONT_WEIGHT_MEDIUM)
              : cn("mt-2 mb-1 text-sm first:mt-0", FONT_WEIGHT_MEDIUM),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h5>
    );
  }
  function MarkdownH6({ className, children, dir, ...props }: HTMLAttributes<HTMLHeadingElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <h6
        id={slugifyMarkdownHeadingChildren(children)}
        dir={dir ?? blockDir}
        className={cn(
          compact
            ? cn("mt-1.5 mb-1 text-xs first:mt-0", FONT_WEIGHT_MEDIUM)
            : cn("mt-2 mb-1 text-xs first:mt-0", FONT_WEIGHT_MEDIUM),
          headingText,
          className,
        )}
        {...props}
      >
        {children}
      </h6>
    );
  }
  function MarkdownParagraph({ className, dir, ...props }: HTMLAttributes<HTMLParagraphElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <p dir={dir ?? blockDir} className={cn("mb-2 last:mb-0", bodyText, className)} {...props} />
    );
  }
  function MarkdownUnorderedList({ className, dir, ...props }: HTMLAttributes<HTMLUListElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <ul
        dir={dir ?? blockDir}
        className={cn("mb-2 list-disc space-y-1 ps-5 last:mb-0", bodyText, className)}
        {...props}
      />
    );
  }
  function MarkdownOrderedList({ className, dir, ...props }: HTMLAttributes<HTMLOListElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <ol
        dir={dir ?? blockDir}
        className={cn("mb-2 list-decimal space-y-1 ps-5 last:mb-0", bodyText, className)}
        {...props}
      />
    );
  }
  function MarkdownBlockquote({ className, dir, ...props }: HTMLAttributes<HTMLQuoteElement>) {
    const blockDir = useContext(MarkdownBlockDirectionContext);
    return (
      <blockquote
        dir={dir ?? blockDir}
        data-spirit-no-plus-lighter=""
        className={cn(
          "mb-2 border-s-2 border-muted-foreground/35 py-0.5 ps-3 text-sm leading-relaxed text-muted-foreground last:mb-0",
          className,
        )}
        {...props}
      />
    );
  }
  return {
    h1: MarkdownH1,
    h2: MarkdownH2,
    h3: MarkdownH3,
    h4: MarkdownH4,
    h5: MarkdownH5,
    h6: MarkdownH6,
    p: MarkdownParagraph,
    ul: MarkdownUnorderedList,
    ol: MarkdownOrderedList,
    li: ({ className, ...props }: HTMLAttributes<HTMLLIElement>) => (
      <li className={cn("break-words", className)} {...props} />
    ),
    blockquote: MarkdownBlockquote,
    hr: ({ className, ...props }: HTMLAttributes<HTMLHRElement>) => (
      <hr className={cn("my-4 border-border/60", className)} {...props} />
    ),
    a: MarkdownAnchor,
    strong: ({ className, ...props }: HTMLAttributes<HTMLElement>) => (
      <strong
        className={cn(FONT_WEIGHT_MEDIUM, muted ? "text-muted-foreground" : defaultText, className)}
        {...props}
      />
    ),
    em: ({ className, ...props }: HTMLAttributes<HTMLElement>) => (
      <em className={cn("italic", className)} {...props} />
    ),
    del: ({ className, ...props }: HTMLAttributes<HTMLElement>) => (
      <del className={cn("line-through text-muted-foreground", className)} {...props} />
    ),
    code: ({ className, children, dir = "ltr", ...props }: HTMLAttributes<HTMLElement>) => (
      <code
        dir={dir}
        className={cn(
          "break-words font-mono text-[0.85em] leading-relaxed",
          inlineCodeText,
          muted
            ? "rounded-md border border-border/30 bg-muted/40 px-1 py-px"
            : "rounded-md border border-border/40 bg-muted/60 px-1 py-px",
          "[pre>&]:m-0 [pre>&]:block [pre>&]:w-full [pre>&]:max-w-none [pre>&]:rounded-none [pre>&]:border-0 [pre>&]:bg-transparent [pre>&]:p-0 [pre>&]:text-xs [pre>&]:whitespace-pre",
          className,
        )}
        {...props}
      >
        {children}
      </code>
    ),
    pre: ({ className, children, dir = "ltr", ...props }: HTMLAttributes<HTMLPreElement>) => (
      <ScrollArea
        dir="ltr"
        scrollbars="horizontal"
        overscroll="contain"
        className="mb-2 max-w-full last:mb-0"
      >
        <pre
          dir={dir}
          className={cn(
            "w-max min-w-full rounded-md border p-3 font-mono leading-relaxed",
            compact ? "text-[11px]" : "text-xs",
            muted ? "border-border/30 bg-muted/20" : "border-border/40 bg-muted/30",
            blockCodeText,
            className,
          )}
          {...props}
        >
          {children}
        </pre>
      </ScrollArea>
    ),
    table: ({ className, children, ...props }: HTMLAttributes<HTMLTableElement>) => (
      <ScrollArea
        scrollbars="horizontal"
        overscroll="contain"
        className="my-2 max-w-full last:mb-0"
      >
        <table
          className={cn(
            "w-max min-w-full border-collapse border border-border/50 text-sm",
            className,
          )}
          {...props}
        >
          {children}
        </table>
      </ScrollArea>
    ),
    thead: ({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) => (
      <thead className={cn("bg-muted/40", className)} {...props} />
    ),
    th: ({ className, ...props }: HTMLAttributes<HTMLTableCellElement>) => (
      <th
        className={cn(
          "border border-border/50 px-2 py-1.5 text-start",
          FONT_WEIGHT_NORMAL,
          muted ? "text-muted-foreground" : defaultText,
          className,
        )}
        {...props}
      />
    ),
    td: ({ className, ...props }: HTMLAttributes<HTMLTableCellElement>) => (
      <td
        className={cn("border border-border/50 px-2 py-1.5 align-top", tableCellText, className)}
        {...props}
      />
    ),
    tr: ({ className, ...props }: HTMLAttributes<HTMLTableRowElement>) => (
      <tr className={cn("", className)} {...props} />
    ),
    picture: ({ className, children, ...props }: HTMLAttributes<HTMLPictureElement>) => (
      <MarkdownPictureContext.Provider value={true}>
        <picture
          className={allowHtml ? cn("inline-block max-w-full", className) : className}
          {...props}
        >
          {children}
        </picture>
      </MarkdownPictureContext.Provider>
    ),
    img: ({ className, ...props }: ImgHTMLAttributes<HTMLImageElement>) => (
      <MarkdownImage
        className={className}
        readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
        readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
        localImageBaseDir={localImageBaseDir}
        localImageAllowedRootDir={localImageAllowedRootDir}
        {...props}
      />
    ),
    video: ({ className, ...props }: ComponentPropsWithoutRef<"video">) => (
      <MarkdownVideo
        className={className}
        readManagedVideoPreviewUrl={readManagedVideoPreviewUrl}
        readLocalVideoPreviewUrl={readLocalVideoPreviewUrl}
        localImageBaseDir={localImageBaseDir}
        localImageAllowedRootDir={localImageAllowedRootDir}
        {...props}
      />
    ),
    source: (props: ComponentPropsWithoutRef<"source">) => (
      <MarkdownImageSource
        readManagedImagePreviewDataUrl={readManagedImagePreviewDataUrl}
        readLocalImagePreviewDataUrl={readLocalImagePreviewDataUrl}
        localImageBaseDir={localImageBaseDir}
        localImageAllowedRootDir={localImageAllowedRootDir}
        {...props}
      />
    ),
    input: ({ type, className, ...props }: InputHTMLAttributes<HTMLInputElement>) => {
      if (type === "checkbox") {
        return (
          <input
            type="checkbox"
            readOnly
            className={cn("me-1.5 align-middle", className)}
            {...props}
          />
        );
      }
      return <input type={type} className={className} {...props} />;
    },
    ...(allowHtml
      ? {
          sup: ({ className, ...props }: HTMLAttributes<HTMLElement>) => (
            <sup
              className={cn("text-[10px] leading-snug text-muted-foreground/80", className)}
              {...props}
            />
          ),
          sub: ({ className, ...props }: HTMLAttributes<HTMLElement>) => (
            <sub className={cn("text-[10px] leading-snug", className)} {...props} />
          ),
        }
      : {}),
  };
}

export function markdownMessageRootClassName(
  tone: MarkdownTone,
  className?: string,
  size: MarkdownSize = "default",
): string {
  const compact = size === "compact";
  return cn(
    "min-w-0 break-words",
    compact
      ? tone === "muted"
        ? "text-xs leading-relaxed text-foreground/80"
        : "text-xs leading-relaxed text-foreground"
      : tone === "muted"
        ? "font-sans text-sm leading-relaxed text-muted-foreground mix-blend-normal"
        : "text-foreground",
    className,
  );
}
