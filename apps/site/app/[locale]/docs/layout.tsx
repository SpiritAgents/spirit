import { NextProvider } from "fumadocs-core/framework/next";
import type { ReactNode } from "react";

import { DocsSidebar } from "@/components/docs-sidebar";
import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { isSupportedLocale } from "@/i18n/config";
import { source } from "@/lib/source";

export default async function DocsSectionLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const tree = isSupportedLocale(locale) ? source.getPageTree(locale) : source.getPageTree();

  return (
    <div data-docs-layout="">
      <NextProvider>
        <SiteNav docs={tree.children} />
        <div id="nd-docs-layout">
          <DocsSidebar nodes={tree.children} />
          {children}
        </div>
      </NextProvider>
      <SiteFooter />
    </div>
  );
}
