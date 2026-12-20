import { getSiteOrigin } from "@/content/site-document";
import { DEFAULT_LOCALE, getLocalePath, isSupportedLocale } from "@/i18n/config";
import { messagesByLocale } from "@/i18n/messages";
import { getBlogPosts } from "@/lib/blog-loader";
import { buildBlogRssXml } from "@/lib/blog-utils";

type RouteContext = {
  params: Promise<{ locale: string }>;
};

export async function GET(_request: Request, { params }: RouteContext) {
  const { locale: localeParam } = await params;
  if (!isSupportedLocale(localeParam)) {
    return new Response("Not Found", { status: 404 });
  }

  const locale = localeParam ?? DEFAULT_LOCALE;
  const messages = messagesByLocale[locale];
  const siteOrigin = getSiteOrigin();
  const blogUrl = `${siteOrigin}${getLocalePath(locale, "blog")}`;
  const feedUrl = `${blogUrl}/rss.xml`;
  const posts = await getBlogPosts(locale);

  const xml = buildBlogRssXml({
    siteOrigin,
    locale,
    blogUrl,
    feedUrl,
    title: messages.blog.metaTitle,
    description: messages.blog.metaDescription,
    posts,
    categoryLabels: messages.blog.categories,
  });

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    },
  });
}
