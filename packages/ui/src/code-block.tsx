"use client";

import { Check, Copy } from "@spiritagent/icons";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { cn } from "./cn.js";

const COPIED_RESET_MS = 1800;

export type CodeBlockProps = Omit<ComponentProps<"figure">, "children"> & {
  /** Optional filename or label shown in the header without a language icon. */
  title?: string;
  /** Optional plain-text override copied to clipboard; defaults to `<pre>` text content. */
  copyText?: string;
  /** Toggle copy button visibility (also accepts stringified booleans from MDX). */
  allowCopy?: boolean | "true" | "false";
  copyLabel?: string;
  copiedLabel?: string;
  preClassName?: string;
  children?: ReactNode;
};

/**
 * Minimal borderless secondary code block shared across Docs, Blog, and web surfaces.
 * Preserves Shiki syntax-highlight token spans (`--shiki-light` / `--shiki-dark`), omits
 * language icons, and uses `@spiritagent/icons` Copy / Check controls.
 */
export function CodeBlock({
  title,
  copyText,
  allowCopy = true,
  copyLabel = "Copy code",
  copiedLabel = "Copied",
  className,
  preClassName,
  children,
  ...props
}: CodeBlockProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);

  const showCopy = allowCopy !== false && allowCopy !== "false";

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(() => {
    let text = copyText;
    if (text === undefined && preRef.current) {
      const clone = preRef.current.cloneNode(true) as HTMLElement;
      for (const ignored of clone.querySelectorAll(".nd-copy-ignore")) {
        ignored.replaceWith("\n");
      }
      text = clone.textContent ?? "";
    }
    if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }

    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          setCopied(false);
          resetTimerRef.current = null;
        }, COPIED_RESET_MS);
      })
      .catch(() => {
        // Ignore clipboard denial in restricted contexts.
      });
  }, [copyText]);

  const buttonLabel = copied ? copiedLabel : copyLabel;

  return (
    <figure
      dir="ltr"
      data-slot="code-block"
      className={cn(
        "shiki not-prose relative my-5 overflow-hidden rounded-[6px] bg-secondary text-sm text-foreground",
        className,
      )}
      {...props}
    >
      {title ? (
        <div className="flex items-center justify-between gap-2 px-4 pt-3">
          <figcaption className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {title}
          </figcaption>
          {showCopy ? (
            <button
              type="button"
              onClick={handleCopy}
              aria-label={buttonLabel}
              title={buttonLabel}
              className="-me-1.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {copied ? (
                <Check className="size-3.5" strokeWidth={1.75} aria-hidden />
              ) : (
                <Copy className="size-3.5" strokeWidth={1.75} aria-hidden />
              )}
            </button>
          ) : null}
        </div>
      ) : showCopy ? (
        <button
          type="button"
          onClick={handleCopy}
          aria-label={buttonLabel}
          title={buttonLabel}
          className="absolute top-2.5 right-2.5 z-10 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {copied ? (
            <Check className="size-3.5" strokeWidth={1.75} aria-hidden />
          ) : (
            <Copy className="size-3.5" strokeWidth={1.75} aria-hidden />
          )}
        </button>
      ) : null}

      <div
        className={cn(
          "max-h-[600px] overflow-auto px-4",
          title ? "pb-4 pt-2" : showCopy ? "py-3.5 pe-12" : "py-3.5",
        )}
      >
        <pre
          ref={preRef}
          className={cn(
            "m-0 min-w-full w-max bg-transparent p-0 font-mono text-[13px] leading-relaxed text-foreground *:flex *:flex-col",
            preClassName,
          )}
        >
          {children}
        </pre>
      </div>
    </figure>
  );
}
