/**
 * @typedef {{ url: string; changeFrequency: "weekly"; priority: number }} SitemapEntry
 */

/**
 * Append the localized section title only when it differs from the page title.
 *
 * @param {string} pageTitle
 * @param {string} sectionTitle
 * @returns {string}
 */
export function formatPageTitle(pageTitle, sectionTitle) {
  const trimmedPage = pageTitle.trim();
  const trimmedSection = sectionTitle.trim();
  if (!trimmedPage) {
    return trimmedSection;
  }
  if (!trimmedSection || trimmedPage === trimmedSection) {
    return trimmedPage;
  }
  return `${trimmedPage} - ${trimmedSection}`;
}

/**
 * Builds an absolute `alternates.languages` map including `x-default`.
 *
 * @param {{
 *   siteOrigin: string;
 *   entries: ReadonlyArray<{ locale: string; path: string }>;
 *   xDefaultPath: string;
 * }} options
 * @returns {Record<string, string>}
 */
export function buildAlternateLanguages(options) {
  const { siteOrigin, entries, xDefaultPath } = options;
  /** @type {Record<string, string>} */
  const languages = {
    "x-default": `${siteOrigin}${xDefaultPath}`,
  };
  for (const { locale, path } of entries) {
    languages[locale] = `${siteOrigin}${path}`;
  }
  return languages;
}

/**
 * Builds deduplicated sitemap entries for the site root, localized landing/download
 * routes, and all docs pages returned by the docs source loader.
 *
 * @param {{
 *   origin: string;
 *   locales: readonly string[];
 *   getLocalePath: (locale: string, suffix?: string) => string;
 *   docsPageUrls: readonly string[];
 *   blogPageUrls?: readonly string[];
 * }} options
 * @returns {SitemapEntry[]}
 */
export function buildSitemapEntries(options) {
  const { origin, locales, getLocalePath, docsPageUrls, blogPageUrls = [] } = options;
  const seen = new Set();
  /** @type {SitemapEntry[]} */
  const entries = [];

  /** @param {SitemapEntry} entry */
  const pushUnique = (entry) => {
    if (seen.has(entry.url)) {
      return;
    }
    seen.add(entry.url);
    entries.push(entry);
  };

  pushUnique({
    url: `${origin}/`,
    changeFrequency: "weekly",
    priority: 1,
  });

  for (const locale of locales) {
    pushUnique({
      url: `${origin}${getLocalePath(locale)}`,
      changeFrequency: "weekly",
      priority: 0.9,
    });
    pushUnique({
      url: `${origin}${getLocalePath(locale, "download")}`,
      changeFrequency: "weekly",
      priority: 0.8,
    });
  }

  for (const pageUrl of docsPageUrls) {
    pushUnique({
      url: `${origin}${pageUrl}`,
      changeFrequency: "weekly",
      priority: 0.7,
    });
  }

  for (const pageUrl of blogPageUrls) {
    pushUnique({
      url: `${origin}${pageUrl}`,
      changeFrequency: "weekly",
      priority: 0.7,
    });
  }

  return entries;
}
