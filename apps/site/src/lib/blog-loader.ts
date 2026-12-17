import type { MDXContent } from "mdx/types";

import {
  DEFAULT_LOCALE,
  getLocalePath,
  isSupportedLocale,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "@/i18n/config";
import {
  estimateReadingMinutes,
  mergeLocaleBlogPosts,
  type BlogPostSummary,
} from "@/lib/blog-utils";
import { blogSource } from "@/lib/source";

type BlogSourcePage = NonNullable<ReturnType<typeof blogSource.getPage>>;

export type ResolvedBlogPost = {
  summary: BlogPostSummary;
  body: MDXContent;
  page: BlogSourcePage;
};

function isIncludeDrafts(): boolean {
  return process.env.NODE_ENV !== "production";
}

function pageSlug(page: BlogSourcePage): string {
  return page.slugs.join("/");
}

function computeReadingMinutes(page: BlogSourcePage): number {
  if (page.data.readingTime !== undefined) {
    return page.data.readingTime;
  }
  const headingText = page.data.structuredData.headings.map((item) => item.content).join(" ");
  const bodyText = page.data.structuredData.contents.map((item) => item.content).join(" ");
  return estimateReadingMinutes(`${page.data.title}\n${headingText}\n${bodyText}`);
}

function toBlogPostSummary(page: BlogSourcePage, contentLocale: string): BlogPostSummary {
  return {
    slug: pageSlug(page),
    title: page.data.title,
    description: page.data.description,
    date: page.data.date,
    category: page.data.category,
    author: page.data.author,
    ...(page.data.cover ? { cover: page.data.cover } : {}),
    ...(page.data.coverDark ? { coverDark: page.data.coverDark } : {}),
    ...(page.data.ogImage ? { ogImage: page.data.ogImage } : {}),
    og: page.data.og,
    readingMinutes: computeReadingMinutes(page),
    draft: page.data.draft,
    contentLocale,
  };
}

function getExactLocalePages(locale: AppLocale): BlogSourcePage[] {
  const prefix = `${locale}/`;
  return blogSource
    .getPages(locale)
    .filter((page) => page.slugs.length > 0 && page.path.startsWith(prefix));
}

function getExactLocalePage(slug: string, locale: AppLocale): BlogSourcePage | undefined {
  const page = blogSource.getPage(slug.split("/"), locale);
  if (!page || !page.path.startsWith(`${locale}/`)) {
    return undefined;
  }
  return page;
}

/**
 * Returns all published blog posts for `locale`, falling back to `en-US` for any
 * post not yet translated into `locale`, sorted newest-first by date.
 */
export function getBlogPosts(localeParam: string): BlogPostSummary[] {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const includeDrafts = isIncludeDrafts();
  const defaultSummaries = getExactLocalePages(DEFAULT_LOCALE).map((page) =>
    toBlogPostSummary(page, DEFAULT_LOCALE),
  );
  const localizedSummaries =
    locale === DEFAULT_LOCALE
      ? []
      : getExactLocalePages(locale).map((page) => toBlogPostSummary(page, locale));

  return mergeLocaleBlogPosts(defaultSummaries, localizedSummaries, includeDrafts);
}

/**
 * Resolves a single blog post by slug for `locale`, falling back to `en-US` when
 * no localized MDX file exists yet.
 */
export function getBlogPost(slug: string, localeParam: string): ResolvedBlogPost | undefined {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const includeDrafts = isIncludeDrafts();

  const exactPage = locale === DEFAULT_LOCALE ? undefined : getExactLocalePage(slug, locale);
  if (exactPage && (includeDrafts || !exactPage.data.draft)) {
    return {
      summary: toBlogPostSummary(exactPage, locale),
      body: exactPage.data.body,
      page: exactPage,
    };
  }

  const fallbackPage = getExactLocalePage(slug, DEFAULT_LOCALE);
  if (!fallbackPage || (!includeDrafts && fallbackPage.data.draft)) {
    return undefined;
  }

  return {
    summary: toBlogPostSummary(fallbackPage, DEFAULT_LOCALE),
    body: fallbackPage.data.body,
    page: fallbackPage,
  };
}

export function getAllBlogSlugs(): string[] {
  const includeDrafts = isIncludeDrafts();
  const slugs = new Set<string>();
  for (const locale of SUPPORTED_LOCALES) {
    for (const page of getExactLocalePages(locale)) {
      if (includeDrafts || !page.data.draft) {
        slugs.add(pageSlug(page));
      }
    }
  }
  return [...slugs].sort();
}

export function getAllBlogPageUrls(): string[] {
  const urls: string[] = [];
  for (const locale of SUPPORTED_LOCALES) {
    urls.push(getLocalePath(locale, "blog"));
    for (const post of getBlogPosts(locale)) {
      urls.push(getLocalePath(locale, `blog/${post.slug}`));
    }
  }
  return urls;
}
