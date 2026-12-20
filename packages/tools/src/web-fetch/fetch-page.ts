import {
  collectLinksFromHtml,
  collectLinksFromMarkdown,
  extractWebContentWithHtmlLinks,
} from "./extract-markdown.js";
import { buildWebFetchOutput } from "./format-output.js";
import { looksLikeHtml, normalizeMimeType } from "./resolve-url.js";

export interface FetchedWebPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  raw: string;
}

function mergeLinks(
  primary: ReadonlyArray<{ text: string; url: string }>,
  secondary: ReadonlyArray<{ text: string; url: string }>,
): Array<{ text: string; url: string }> {
  const merged: Array<{ text: string; url: string }> = [];
  const seen = new Set<string>();
  for (const link of primary) {
    if (seen.has(link.url)) {
      continue;
    }
    seen.add(link.url);
    merged.push(link);
  }
  for (const link of secondary) {
    if (seen.has(link.url)) {
      continue;
    }
    seen.add(link.url);
    merged.push(link);
  }
  return merged;
}

export function convertFetchedPageToToolText(page: FetchedWebPage): string {
  const { extracted, htmlLinks } = extractWebContentWithHtmlLinks(
    page.raw,
    page.contentType,
    page.finalUrl,
  );
  const mime = normalizeMimeType(page.contentType);

  let links = collectLinksFromMarkdown(extracted.markdown, page.finalUrl);
  if (htmlLinks !== undefined) {
    links = mergeLinks(htmlLinks, links);
  } else if (mime.includes("html") || looksLikeHtml(page.raw)) {
    links = mergeLinks(collectLinksFromHtml(page.raw, page.finalUrl), links);
  }

  return buildWebFetchOutput({
    url: page.url,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    extracted,
    links,
  });
}
