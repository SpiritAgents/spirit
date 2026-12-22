"use client";

import { Search } from "@spiritagent/icons/search";
import { useVirtualCommandList } from "@spiritagent/ui/hooks/use-virtual-list";
import { useAsyncOptions } from "@ui-sdk/react/async-options";
import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogShortcut,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import type { SortedResult } from "fumadocs-core/search";
import { fetchClient } from "fumadocs-core/search/client/fetch";
import { ChevronRight, Hash } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Kbd } from "@spiritagent/ui/kbd";
import { useI18n } from "@/i18n/provider";
import { isInternalNextRouteHref } from "@/lib/site-link";
import { FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { cn } from "@spiritagent/ui/cn";

const SearchExcerpt = lazy(() => import("./docs-search-excerpt"));

export function DocsSearch({ onOpen }: { onOpen: () => void }) {
  const { messages } = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen();
        setOpen(next);
      }}
    >
      <DialogTrigger
        shortcut="mod+k"
        aria-label={messages.docs.search}
        className={cn(
          "group inline-flex cursor-pointer items-center justify-center rounded-md outline-none",
          "size-8 text-foreground sm:h-8 sm:w-auto sm:gap-2 sm:px-2 sm:text-[13px] sm:text-foreground/50",
          FONT_WEIGHT_NORMAL,
          "sm:hover:text-foreground",
          "focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        )}
      >
        <Search
          className="size-4 opacity-50 transition-opacity group-hover:opacity-100 sm:hidden"
          strokeWidth={1.75}
        />
        <span className="hidden sm:inline">{messages.docs.search}</span>
        <Kbd dir="ltr" className="hidden bg-foreground/8 text-foreground/45 sm:inline-flex">
          <DialogShortcut />
        </Kbd>
      </DialogTrigger>
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/20 backdrop-blur-xs transition-opacity duration-300 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 motion-reduce:transition-none" />
      <DialogContent
        initialFocus="input"
        className="fixed inset-s-1/2 top-4 z-50 w-[calc(100%-1rem)] max-w-screen-sm -translate-x-1/2 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl shadow-black/50 transition-[opacity,scale] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] data-[starting-style]:scale-[1.06] data-[starting-style]:opacity-0 data-[ending-style]:scale-[1.04] data-[ending-style]:opacity-0 motion-reduce:transition-none md:top-[max(1rem,calc(50%-250px))] rtl:translate-x-1/2"
      >
        <DialogTitle className="sr-only">{messages.docs.searchPlaceholder}</DialogTitle>
        <DocsSearchCommands onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function estimateResult({ result }: { result: SortedResult }) {
  return result.breadcrumbs?.length ? 56 : 36;
}

function DocsSearchCommands({ onClose }: { onClose: () => void }) {
  const { messages, locale } = useI18n();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const {
    query,
    setQuery,
    items: matches,
    status,
    reload,
  } = useAsyncOptions(async (text) => fetchClient({ locale }).search(text), {
    debounce: 100,
    minLength: 1,
  });
  const searchLocale = useRef(locale);
  useLayoutEffect(() => {
    if (searchLocale.current === locale) return;
    searchLocale.current = locale;
    reload();
  }, [locale, reload]);

  // Clear the previous highlight during debounce, even if the same item later ranks lower.
  const results = status === "idle" && query.trim() ? matches : undefined;
  const items = useMemo(
    () =>
      (results ?? []).map((result) => ({
        value: result.id,
        label: result.content.replace(/<\/?mark>/gu, ""),
        result,
      })),
    [results],
  );
  const { viewportRef, virtualizer, rows, controller, onValueChange, measureRow } =
    useVirtualCommandList(items, estimateResult, 4);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      node.parentElement?.style.setProperty("--result-height", `${node.offsetHeight}px`);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewportRef]);

  return (
    <Command
      controller={controller}
      items={items}
      filter={false}
      onQueryChange={(text, { composing }) => setQuery(composing ? "" : text)}
      onValueChange={onValueChange}
      onAction={(value) => {
        const item = items.find((item) => item.value === value);
        if (!item || !isInternalNextRouteHref(item.result.url)) return;
        onClose();
        router.push(item.result.url);
      }}
      status={status}
    >
      <div
        className={cn("flex items-center gap-2 p-3", (results || status === "error") && "border-b")}
      >
        <Search
          strokeWidth={1.75}
          aria-hidden
          className={cn("size-5 text-muted-foreground", status === "loading" && "animate-pulse")}
        />
        <CommandInput
          ref={inputRef}
          aria-label={messages.docs.searchPlaceholder}
          placeholder={messages.docs.searchPlaceholder}
          className="w-0 flex-1 bg-transparent text-lg placeholder:text-muted-foreground focus-visible:outline-none"
        />
        <DialogClose
          aria-label={messages.docs.closeSearch}
          className="inline-flex cursor-pointer items-center justify-center rounded-md border px-2 py-1.5 font-mono text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          ESC
        </DialogClose>
      </div>
      <div className="h-(--result-height) overflow-hidden transition-[height] motion-reduce:transition-none">
        <div
          ref={viewportRef}
          className="max-h-[min(460px,calc(100dvh-6rem))] overflow-y-auto overscroll-contain"
        >
          {status === "error" && (
            <div className="space-y-2 px-4 py-12 text-center text-sm">
              <p role="alert" className="text-muted-foreground">
                {messages.docs.searchFailed}
              </p>
              <button
                type="button"
                className="cursor-pointer rounded-md px-2 py-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  inputRef.current?.focus();
                  reload();
                }}
              >
                {messages.docs.retrySearch}
              </button>
            </div>
          )}
          {results?.length === 0 && (
            <p role="status" className="py-12 text-center text-sm text-muted-foreground">
              {messages.docs.searchNoResults}
            </p>
          )}
          <CommandList
            aria-label={messages.docs.search}
            className="relative"
            style={{ height: items.length ? virtualizer.size() + 8 : 0 }}
          >
            {rows.map(({ index, key, start }) => {
              const { result, value, label } = items[index];
              return (
                <CommandItem
                  key={key}
                  index={index}
                  ref={measureRow(index)}
                  value={value}
                  label={label}
                  style={{ top: start + 4 }}
                  className="absolute inset-x-1 cursor-pointer overflow-hidden rounded-lg px-2.5 py-2 text-start text-sm select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                >
                  {result.breadcrumbs?.length ? (
                    <div className="inline-flex items-center text-xs text-muted-foreground">
                      {result.breadcrumbs.map((crumb, index) => (
                        <Fragment key={index}>
                          {index > 0 && (
                            <ChevronRight
                              className="size-4 rtl:rotate-180"
                              strokeWidth={1.75}
                              aria-hidden
                            />
                          )}
                          {crumb}
                        </Fragment>
                      ))}
                    </div>
                  ) : null}
                  {result.type !== "page" && (
                    <div className="absolute inset-y-0 inset-s-3 w-px bg-border" />
                  )}
                  {result.type === "heading" && (
                    <Hash
                      className="absolute inset-s-6 top-2.5 size-4 text-muted-foreground"
                      strokeWidth={1.75}
                      aria-hidden
                    />
                  )}
                  <div
                    className={cn(
                      "min-w-0",
                      result.type === "text" ? "ps-4 text-popover-foreground/80" : "font-medium",
                      result.type === "heading" && "ps-8",
                    )}
                  >
                    <Suspense fallback={label}>
                      <SearchExcerpt content={result.content} />
                    </Suspense>
                  </div>
                </CommandItem>
              );
            })}
          </CommandList>
        </div>
      </div>
    </Command>
  );
}
