"use client";

import Link from "next/link";
import { Button } from "@spiritagent/ui/button";

import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { useI18n } from "@/i18n/provider";
import { SITE_FRAME_CLASS } from "@/lib/site-layout";
import { FONT_WEIGHT_MEDIUM, SUBDISPLAY_HEADING_RHYTHM } from "@/lib/typography";

export function SiteNotFound() {
  const { messages, localizedPath } = useI18n();
  const copy = messages.notFound;

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <SiteNav docsChrome={false} />
      <main className="relative z-10 flex flex-1 items-center justify-center pb-16 pt-28 sm:pt-36">
        <div className={`${SITE_FRAME_CLASS} flex flex-col items-start gap-6`}>
          <p className="font-mono text-sm tracking-wide text-site-muted">404</p>
          <div className="space-y-3">
            <h1
              className={`text-[2.25rem] ${SUBDISPLAY_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[3rem]`}
            >
              {copy.title}
            </h1>
            <p className="max-w-lg text-pretty text-base leading-relaxed text-foreground/74 sm:text-lg">
              {copy.description}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button
              asChild
              size="sm"
              className="h-9 rounded-full bg-primary px-4 text-primary-foreground hover:bg-primary/90"
            >
              <Link href={localizedPath()}>{copy.backHome}</Link>
            </Button>
            <Button asChild size="sm" variant="outline" className="h-9 rounded-full px-4">
              <Link href={localizedPath("/docs")}>{copy.browseDocs}</Link>
            </Button>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
