"use client";

import { DownloadHero } from "@/components/download-hero";
import { DownloadTrioScaffold } from "@/components/download-trio-scaffold";
import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { MAIN_CONTENT_ID } from "@/lib/site-layout";

export function DownloadPage() {
  return (
    <>
      <SiteNav />
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="relative z-10 outline-none">
        <DownloadHero />
        <DownloadTrioScaffold />
      </main>
      <SiteFooter />
    </>
  );
}
