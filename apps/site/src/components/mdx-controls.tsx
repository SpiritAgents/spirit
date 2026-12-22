"use client";

import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { CopyCheck, Link } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useI18n } from "@/i18n/provider";

export function HeadingLinkButton({ id }: { id: string }) {
  const { messages } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const Icon = copied ? CopyCheck : Link;
  return (
    <button
      type="button"
      className="not-prose inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/heading:opacity-100 hover:bg-accent focus-visible:opacity-100"
      aria-label={messages.docs.copyAnchorLink}
      onClick={() => {
        const url = new URL(window.location.href);
        url.hash = id;
        void navigator.clipboard?.writeText(url.href).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export function MdxTabs({ children, items }: { children: ReactNode; items: string[] }) {
  return (
    <Tabs
      className="my-4 flex flex-col overflow-hidden rounded-xl border bg-secondary"
      defaultValue={items[0]}
    >
      <TabsList
        aria-label={items.join(" / ")}
        className="not-prose flex gap-3.5 overflow-x-auto px-4 text-secondary-foreground"
      >
        {items.map((name) => (
          <TabsTab
            key={name}
            value={name}
            className="inline-flex cursor-pointer items-center gap-2 border-b border-transparent py-2 text-sm font-normal whitespace-nowrap text-muted-foreground transition-colors hover:text-accent-foreground aria-selected:border-primary aria-selected:text-primary"
          >
            {name}
          </TabsTab>
        ))}
      </TabsList>
      {children}
    </Tabs>
  );
}

export function MdxTab({ children, value }: { children: ReactNode; value: string }) {
  return (
    <TabsPanel
      value={value}
      className="prose-no-margin rounded-xl bg-background p-4 text-[0.9375rem] outline-none [&>figure:only-child]:-m-4 [&>figure:only-child]:border-none"
    >
      {children}
    </TabsPanel>
  );
}
