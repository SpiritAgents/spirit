import type { MDXContent } from "mdx/types";

import {
  DEFAULT_LOCALE,
  getLocalePath,
  isSupportedLocale,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "@/i18n/config";
import type { BlogCategoryId } from "@/lib/blog-schema";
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

export type BlogPostFrontmatterMeta = {
  slug: string;
  title: string;
  category: BlogCategoryId;
  og: boolean;
  date: string;
  draft: boolean;
};

function isIncludeDrafts(): boolean {
  return process.env.NODE_ENV !== "production";
}

function pageSlug(page: BlogSourcePage): string {
  return page.slugs.join("/");
}

async function computeReadingMinutes(page: BlogSourcePage): Promise<number> {
  if (page.data.readingTime !== undefined) {
    return page.data.readingTime;
  }
  const structuredData = await page.data.structuredData();
  const headingText = structuredData.headings.map((item) => item.content).join(" ");
  const bodyText = structuredData.contents.map((item) => item.content).join(" ");
  return estimateReadingMinutes(`${page.data.title}\n${headingText}\n${bodyText}`);
}

async function toBlogPostSummary(
  page: BlogSourcePage,
  contentLocale: string,
): Promise<BlogPostSummary> {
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
    readingMinutes: await computeReadingMinutes(page),
    draft: page.data.draft,
    contentLocale,
  };
}

function toBlogPostFrontmatterMeta(page: BlogSourcePage): BlogPostFrontmatterMeta {
  return {
    slug: pageSlug(page),
    title: page.data.title,
    category: page.data.category,
    og: page.data.og,
    date: page.data.date,
    draft: page.data.draft,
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
export async function getBlogPosts(localeParam: string): Promise<BlogPostSummary[]> {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const includeDrafts = isIncludeDrafts();
  const [defaultSummaries, localizedSummaries] = await Promise.all([
    Promise.all(
      getExactLocalePages(DEFAULT_LOCALE).map((page) => toBlogPostSummary(page, DEFAULT_LOCALE)),
    ),
    locale === DEFAULT_LOCALE
      ? Promise.resolve<BlogPostSummary[]>([])
      : Promise.all(getExactLocalePages(locale).map((page) => toBlogPostSummary(page, locale))),
  ]);

  return mergeLocaleBlogPosts(defaultSummaries, localizedSummaries, includeDrafts);
}

/**
 * Resolves a single blog post by slug for `locale`, falling back to `en-US` when
 * no localized MDX file exists yet.
 */
export async function getBlogPost(
  slug: string,
  localeParam: string,
): Promise<ResolvedBlogPost | undefined> {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const includeDrafts = isIncludeDrafts();

  const exactPage = locale === DEFAULT_LOCALE ? undefined : getExactLocalePage(slug, locale);
  if (exactPage && (includeDrafts || !exactPage.data.draft)) {
    const [summary, loaded] = await Promise.all([
      toBlogPostSummary(exactPage, locale),
      exactPage.data.load(),
    ]);
    return {
      summary,
      body: loaded.body,
      page: exactPage,
    };
  }

  const fallbackPage = getExactLocalePage(slug, DEFAULT_LOCALE);
  if (!fallbackPage || (!includeDrafts && fallbackPage.data.draft)) {
    return undefined;
  }

  const [summary, loaded] = await Promise.all([
    toBlogPostSummary(fallbackPage, DEFAULT_LOCALE),
    fallbackPage.data.load(),
  ]);
  return {
    summary,
    body: loaded.body,
    page: fallbackPage,
  };
}

/**
 * Synchronously resolves blog frontmatter metadata without loading compiled MDX
 * bodies or structured data (used by OG resolution and sitemap generation).
 */
export function getBlogPostFrontmatter(
  slug: string,
  localeParam: string,
): BlogPostFrontmatterMeta | undefined {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const includeDrafts = isIncludeDrafts();

  const exactPage = locale === DEFAULT_LOCALE ? undefined : getExactLocalePage(slug, locale);
  if (exactPage && (includeDrafts || !exactPage.data.draft)) {
    return toBlogPostFrontmatterMeta(exactPage);
  }

  const fallbackPage = getExactLocalePage(slug, DEFAULT_LOCALE);
  if (!fallbackPage || (!includeDrafts && fallbackPage.data.draft)) {
    return undefined;
  }
  return toBlogPostFrontmatterMeta(fallbackPage);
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
  const includeDrafts = isIncludeDrafts();
  const defaultMeta = getExactLocalePages(DEFAULT_LOCALE).map(toBlogPostFrontmatterMeta);
  const urls: string[] = [];
  for (const locale of SUPPORTED_LOCALES) {
    urls.push(getLocalePath(locale, "blog"));
    const localizedMeta =
      locale === DEFAULT_LOCALE ? [] : getExactLocalePages(locale).map(toBlogPostFrontmatterMeta);
    const merged = mergeLocaleBlogPosts(
      defaultMeta as unknown as BlogPostSummary[],
      localizedMeta as unknown as BlogPostSummary[],
      includeDrafts,
    );
    for (const post of merged) {
      urls.push(getLocalePath(locale, `blog/${post.slug}`));
    }
  }
  return urls;
}
