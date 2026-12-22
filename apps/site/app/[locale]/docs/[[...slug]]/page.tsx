import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { getMDXComponents } from "@/components/mdx";
import { DocsPageContainer } from "@/components/docs-page-container";
import { DocsPageWithTOC } from "@/components/docs-toc";
import { getSiteOrigin } from "@/content/site-document";
import { DEFAULT_LOCALE, getOgLocale, isSupportedLocale, SUPPORTED_LOCALES } from "@/i18n/config";
import { messagesByLocale } from "@/i18n/messages";
import { FONT_WEIGHT_MEDIUM, FONT_WEIGHT_NORMAL } from "@/lib/typography";
import { getOgMetadataFields } from "@/lib/og/model";
import { resolveOgModel } from "@/lib/og/resolver";
import { buildAlternateLanguages, formatPageTitle } from "@/lib/seo-helpers.mjs";
import { source, toRelativeLinkPage } from "@/lib/source";

type PageProps = {
  params: Promise<{ locale: string; slug?: string[] }>;
};

export default async function DocsPageRoute({ params }: PageProps) {
  const { locale, slug } = await params;
  const page = source.getPage(slug, locale);
  if (!page) notFound();

  const { body: MDX, toc } = await page.data.load();

  const linkPage = toRelativeLinkPage(page);
  const docs = messagesByLocale[isSupportedLocale(locale) ? locale : DEFAULT_LOCALE].docs;

  return (
    <DocsPageWithTOC items={toc}>
      <DocsPageContainer
        tree={source.getPageTree(locale)}
        url={page.url}
        previousLabel={docs.previousPage}
        nextLabel={docs.nextPage}
      >
        <h1 className={`text-[1.75em] ${FONT_WEIGHT_MEDIUM} tracking-tight`}>{page.data.title}</h1>
        <p className={`mb-8 text-lg text-muted-foreground ${FONT_WEIGHT_NORMAL}`}>
          {page.data.description}
        </p>
        <div className="prose flex-1">
          <MDX components={getMDXComponents((href) => source.resolveHref(href, linkPage))} />
        </div>
      </DocsPageContainer>
    </DocsPageWithTOC>
  );
}

export function generateStaticParams() {
  return source.generateParams("slug", "locale");
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const page = source.getPage(slug, locale);
  if (!page) notFound();

  const appLocale = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE;
  const siteOrigin = getSiteOrigin();
  const canonicalUrl = `${siteOrigin}${page.url}`;
  const fullTitle = formatPageTitle(page.data.title, messagesByLocale[appLocale].docs.metaTitle);
  const ogModel = resolveOgModel(locale, ["docs", ...(slug ?? [])]);
  const ogFields = ogModel ? getOgMetadataFields(ogModel) : { openGraph: {}, twitter: {} };

  const alternateEntries = SUPPORTED_LOCALES.flatMap((supportedLocale) => {
    const localized = source.getPage(slug, supportedLocale);
    return localized ? [{ locale: supportedLocale, path: localized.url }] : [];
  });
  const defaultLocalePage = source.getPage(slug, DEFAULT_LOCALE);
  const languages = buildAlternateLanguages({
    siteOrigin,
    entries: alternateEntries,
    xDefaultPath: defaultLocalePage?.url ?? page.url,
  });

  return {
    title: fullTitle,
    description: page.data.description,
    alternates: isSupportedLocale(locale)
      ? {
          canonical: canonicalUrl,
          languages,
          types: {
            "text/markdown": `${canonicalUrl}.md`,
          },
        }
      : undefined,
    openGraph: {
      type: "article",
      title: fullTitle,
      description: page.data.description,
      url: canonicalUrl,
      locale: getOgLocale(appLocale),
      ...ogFields.openGraph,
    },
    twitter: {
      card: "summary",
      title: fullTitle,
      description: page.data.description,
      ...ogFields.twitter,
    },
  };
}
