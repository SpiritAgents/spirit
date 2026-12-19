import type { Metadata } from "next";

import {
  DEFAULT_LOCALE,
  getLocalePath,
  isSupportedLocale,
  getOgLocale,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "@/i18n/config";
import { messagesByLocale, type Messages } from "@/i18n/messages";
import { getSiteOrigin } from "@/content/site-document";
import type { BlogPostSummary } from "@/lib/blog-utils";
import { getRootSectionTitle } from "@/lib/og/content";
import { getOgMetadataFields, OG_HEIGHT, OG_WIDTH } from "@/lib/og/model";
import { buildAlternateLanguages, formatPageTitle } from "@/lib/seo-helpers.mjs";

export type SitePage = "home" | "download" | "docs" | "blog";

function pageCopy(
  messages: Messages,
  page: SitePage,
): { title: string; description: string; pathSuffix: string; markdown: boolean } {
  if (page === "download") {
    return {
      title: messages.download.metaTitle,
      description: messages.download.metaDescription,
      pathSuffix: "download",
      markdown: true,
    };
  }
  if (page === "docs") {
    return {
      title: messages.docs.metaTitle,
      description: messages.docs.metaDescription,
      pathSuffix: "docs",
      markdown: false,
    };
  }
  if (page === "blog") {
    return {
      title: messages.blog.metaTitle,
      description: messages.blog.metaDescription,
      pathSuffix: "blog",
      markdown: false,
    };
  }
  return {
    title: messages.meta.title,
    description: messages.meta.description,
    pathSuffix: "",
    markdown: true,
  };
}

export function buildPageMetadata(localeParam: string, page: SitePage): Metadata {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const messages = messagesByLocale[locale];
  const siteOrigin = getSiteOrigin();
  const { title, description, pathSuffix, markdown } = pageCopy(messages, page);
  const canonicalPath = getLocalePath(locale, pathSuffix);
  const canonicalUrl = `${siteOrigin}${canonicalPath}`;
  const markdownUrl = `${siteOrigin}${canonicalPath}/index.md`;

  const languages = buildAlternateLanguages({
    siteOrigin,
    entries: SUPPORTED_LOCALES.map((supportedLocale) => ({
      locale: supportedLocale,
      path: getLocalePath(supportedLocale, pathSuffix),
    })),
    xDefaultPath: page === "home" ? "/" : getLocalePath(DEFAULT_LOCALE, pathSuffix),
  });

  const ogModel =
    page === "home"
      ? { kind: "home" as const, locale, path: "" as const, alt: messages.meta.title }
      : {
          kind: "section" as const,
          locale,
          path: page,
          title: getRootSectionTitle(messages, page) ?? messages.meta.title,
        };
  const ogFields = ogModel ? getOgMetadataFields(ogModel) : { openGraph: {}, twitter: {} };

  const alternateTypes: Record<string, string> = {};
  if (markdown) {
    alternateTypes["text/markdown"] = markdownUrl;
  }
  if (page === "blog") {
    alternateTypes["application/rss+xml"] = `${canonicalUrl}/rss.xml`;
  }

  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
      languages,
      ...(Object.keys(alternateTypes).length > 0 ? { types: alternateTypes } : {}),
    },
    openGraph: {
      type: "website",
      title,
      description,
      url: canonicalUrl,
      locale: getOgLocale(locale),
      ...ogFields.openGraph,
    },
    twitter: {
      card: "summary",
      title,
      description,
      ...ogFields.twitter,
    },
  };
}

export function buildBlogPostMetadata(localeParam: string, post: BlogPostSummary): Metadata {
  const locale: AppLocale = isSupportedLocale(localeParam) ? localeParam : DEFAULT_LOCALE;
  const messages = messagesByLocale[locale];
  const siteOrigin = getSiteOrigin();
  const pathSuffix = `blog/${post.slug}`;
  const canonicalPath = getLocalePath(locale, pathSuffix);
  const canonicalUrl = `${siteOrigin}${canonicalPath}`;
  const title = formatPageTitle(post.title, messages.blog.metaTitle);

  const languages = buildAlternateLanguages({
    siteOrigin,
    entries: SUPPORTED_LOCALES.map((supportedLocale) => ({
      locale: supportedLocale,
      path: getLocalePath(supportedLocale, pathSuffix),
    })),
    xDefaultPath: getLocalePath(DEFAULT_LOCALE, pathSuffix),
  });

  const customOgUrl = post.ogImage
    ? /^https?:\/\//i.test(post.ogImage)
      ? post.ogImage
      : `${siteOrigin}${post.ogImage.startsWith("/") ? post.ogImage : `/${post.ogImage}`}`
    : null;

  const ogFields = customOgUrl
    ? {
        openGraph: {
          images: [{ url: customOgUrl, width: OG_WIDTH, height: OG_HEIGHT, alt: post.title }],
        },
        twitter: {
          card: "summary_large_image" as const,
          images: [{ url: customOgUrl, alt: post.title }],
        },
      }
    : post.og
      ? getOgMetadataFields({
          kind: "detail",
          locale,
          path: pathSuffix,
          title: post.title,
          groups: [messages.blog.eyebrow, messages.blog.categories[post.category]],
        })
      : { openGraph: {}, twitter: {} };

  return {
    title,
    description: post.description,
    alternates: {
      canonical: canonicalUrl,
      languages,
      types: {
        "application/rss+xml": `${siteOrigin}${getLocalePath(locale, "blog")}/rss.xml`,
      },
    },
    openGraph: {
      type: "article",
      title,
      description: post.description,
      url: canonicalUrl,
      locale: getOgLocale(locale),
      publishedTime: post.date,
      ...ogFields.openGraph,
    },
    twitter: {
      card: "summary",
      title,
      description: post.description,
      ...ogFields.twitter,
    },
  };
}
