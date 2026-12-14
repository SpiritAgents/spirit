import type { ReactNode } from "react";
import { RootProvider } from "fumadocs-ui/provider/next";
import { DocsLayout } from "fumadocs-ui/layouts/docs";

import { DocsMobileSidebarHeader } from "@/components/docs-mobile-sidebar-header";
import { DocsNavTitle } from "@/components/docs-nav-title";
import { docsSidebarComponents } from "@/components/docs-sidebar";
import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { DEFAULT_LOCALE, getLocaleDirection, isSupportedLocale } from "@/i18n/config";
import { messagesByLocale } from "@/i18n/messages";
import { source } from "@/lib/source";

export default async function DocsSectionLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const appLocale = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE;
  const dir = getLocaleDirection(appLocale);
  const docsCopy = messagesByLocale[appLocale].docs;
  const tree = isSupportedLocale(locale) ? source.getPageTree(locale) : source.getPageTree();

  return (
    <div data-docs-layout="">
      <RootProvider
        dir={dir}
        theme={{ enabled: false }}
        i18n={{
          locale: appLocale,
          translations: {
            "Search(search dialog)": docsCopy.searchPlaceholder,
            "No results found(search dialog)": docsCopy.searchNoResults,
            "Search(search trigger)": docsCopy.search,
            "Close Search(search dialog)(aria-label)": docsCopy.closeSearch,
            "Copy Text(code block)(aria-label)": docsCopy.copyCode,
            "Copied Text(code block)(aria-label)": docsCopy.copiedCode,
            "Copy Anchor Link(heading anchor)(aria-label)": docsCopy.copyAnchorLink,
            "Previous Page(pagination)": docsCopy.previousPage,
            "Next Page(pagination)": docsCopy.nextPage,
            "On this page(table of contents)": docsCopy.onThisPage,
            "No Headings(table of contents)": docsCopy.noHeadings,
          },
        }}
      >
        <SiteNav />
        <DocsLayout
          tree={tree}
          nav={{ enabled: true }}
          searchToggle={{ enabled: false }}
          themeSwitch={{ enabled: false }}
          tabs={false}
          sidebar={{
            collapsible: false,
            components: docsSidebarComponents,
          }}
          slots={{
            header: DocsMobileSidebarHeader,
            navTitle: DocsNavTitle,
          }}
        >
          {children}
        </DocsLayout>
      </RootProvider>
      <SiteFooter />
    </div>
  );
}
