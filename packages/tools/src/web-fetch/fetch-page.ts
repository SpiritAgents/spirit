import { extractWebContentForTool } from "./extract-markdown.js";
import { buildWebFetchOutput } from "./format-output.js";

export interface FetchedWebPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  raw: string;
}

export function convertFetchedPageToToolText(page: FetchedWebPage): string {
  const { extracted, links } = extractWebContentForTool(page.raw, page.contentType, page.finalUrl);
  return buildWebFetchOutput({
    url: page.url,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    extracted,
    links,
  });
}
