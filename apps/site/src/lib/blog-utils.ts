import type { BlogCategoryId } from "./blog-schema.ts";

export type BlogPostSummary = {
  slug: string;
  title: string;
  description: string;
  date: string;
  category: BlogCategoryId;
  author: string;
  cover?: string;
  coverDark?: string;
  ogImage?: string;
  og: boolean;
  readingMinutes: number;
  draft: boolean;
  /** Locale of the underlying MDX file (e.g. `en-US` when falling back for an untranslated post). */
  contentLocale: string;
};

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const INLINE_MARKDOWN_RE = /[`*_~#>[\]()]/g;

/**
 * Estimates reading time in whole minutes across CJK (~320 chars/min) and
 * Latin/other scripts (~220 words/min), always returning at least 1 minute.
 */
export function estimateReadingMinutes(markdown: string): number {
  const withoutCode = markdown.replace(CODE_FENCE_RE, " ");
  const cleaned = withoutCode.replace(INLINE_MARKDOWN_RE, " ");
  const cjkMatches = cleaned.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkText = cleaned.replace(CJK_CHAR_RE, " ").trim();
  const wordCount = nonCjkText.length > 0 ? nonCjkText.split(/\s+/).length : 0;
  const minutes = cjkCount / 320 + wordCount / 220;
  return Math.max(1, Math.round(minutes));
}

export function formatBlogDate(isoDate: string, locale: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return isoDate;
  }
}

export function filterBlogPosts(
  posts: readonly BlogPostSummary[],
  category: BlogCategoryId | "all",
  query: string,
): BlogPostSummary[] {
  const normalizedQuery = query.trim().toLowerCase();
  return posts.filter((post) => {
    if (category !== "all" && post.category !== category) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const haystack =
      `${post.title}\n${post.description}\n${post.category}\n${post.slug}`.toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function mergeLocaleBlogPosts(
  defaultLocalePosts: readonly BlogPostSummary[],
  localizedPosts: readonly BlogPostSummary[],
  includeDrafts = false,
): BlogPostSummary[] {
  const bySlug = new Map<string, BlogPostSummary>();
  for (const post of defaultLocalePosts) {
    bySlug.set(post.slug, post);
  }
  for (const post of localizedPosts) {
    bySlug.set(post.slug, post);
  }
  return [...bySlug.values()]
    .filter((post) => includeDrafts || !post.draft)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function guessImageMimeType(pathOrUrl: string): string {
  const lower = pathOrUrl.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".avif")) return "image/avif";
  return "application/octet-stream";
}

function resolveAbsoluteAssetUrl(siteOrigin: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  return `${siteOrigin}${pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`}`;
}

export type BlogRssOptions = {
  siteOrigin: string;
  locale: string;
  blogUrl: string;
  feedUrl: string;
  title: string;
  description: string;
  posts: readonly BlogPostSummary[];
  categoryLabels: Record<BlogCategoryId, string>;
};

export function buildBlogRssXml(options: BlogRssOptions): string {
  const { siteOrigin, locale, blogUrl, feedUrl, title, description, posts, categoryLabels } =
    options;
  const lastBuildDate =
    posts.length > 0
      ? new Date(`${posts[0].date}T00:00:00Z`).toUTCString()
      : new Date().toUTCString();

  const itemsXml = posts
    .map((post) => {
      const link = `${blogUrl.replace(/\/$/, "")}/${post.slug}`;
      const pubDate = new Date(`${post.date}T00:00:00Z`).toUTCString();
      const categoryLabel = categoryLabels[post.category] ?? post.category;
      const enclosureLine = post.cover
        ? `\n      <enclosure url="${escapeXml(resolveAbsoluteAssetUrl(siteOrigin, post.cover))}" length="0" type="${guessImageMimeType(post.cover)}" />`
        : "";
      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <category>${escapeXml(categoryLabel)}</category>
      <author>${escapeXml(post.author)}</author>
      <description>${escapeXml(post.description)}</description>${enclosureLine}
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(blogUrl)}</link>
    <description>${escapeXml(description)}</description>
    <language>${escapeXml(locale)}</language>
    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>
    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>
`;
}
