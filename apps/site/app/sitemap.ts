import type { MetadataRoute } from "next";

import { getSiteOrigin } from "@/content/site-document";
import { getLocalePath, SUPPORTED_LOCALES, type AppLocale } from "@/i18n/config";
import { getAllBlogPageUrls } from "@/lib/blog-loader";
import { buildSitemapEntries } from "@/lib/seo-helpers.mjs";
import { source } from "@/lib/source";

export default function sitemap(): MetadataRoute.Sitemap {
  return buildSitemapEntries({
    origin: getSiteOrigin(),
    locales: SUPPORTED_LOCALES,
    getLocalePath: (locale, suffix) => getLocalePath(locale as AppLocale, suffix),
    docsPageUrls: source.getPages().map((page) => page.url),
    blogPageUrls: getAllBlogPageUrls(),
  });
}
