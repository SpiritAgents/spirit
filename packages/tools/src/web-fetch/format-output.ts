import type { ExtractedWebContent } from "./extract-markdown.js";
import {
  CONTEXT_INJECTION_MAX_BYTES,
  decodeUtf8,
  encodeUtf8,
  sliceUtf8Head,
} from "@spiritagent/agent-core";
import {
  WEB_FETCH_MAX_LINKS,
  WEB_FETCH_META_VALUE_MAX_BYTES,
  WEB_FETCH_USER_AGENT,
} from "./constants.js";

export interface WebFetchLinkEntry {
  text: string;
  url: string;
}

export interface WebFetchOutputMeta {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  siteName?: string;
  excerpt?: string;
  jsonKeys?: string;
  extraction: ExtractedWebContent["extraction"];
  truncated: boolean;
  /** Present whenever the page supplied any links. */
  linksTruncated?: boolean;
  /** Byte size of the full extracted markdown, before any truncation. */
  contentBytes: number;
}

export interface WebFetchJsonOutput {
  kind: "page";
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  userAgent: string;
  extraction: ExtractedWebContent["extraction"];
  title?: string;
  siteName?: string;
  excerpt?: string;
  jsonKeys?: string;
  contentBytes: number;
  truncated: boolean;
  linksTruncated?: boolean;
  content: string;
  links: WebFetchLinkEntry[];
}

export interface TruncateMarkdownResult {
  text: string;
  truncated: boolean;
}

export function sanitizeWebFetchMetaValue(value: string): string {
  return value
    .replace(/[\r\n\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function utf8Prefix(value: string, maxBytes: number): string {
  // Each UTF-16 code unit takes at least one UTF-8 byte. Include one extra
  // unit so the input to the encoder never splits a pair inside the budget.
  const bytes = encodeUtf8(value.slice(0, maxBytes + 1));
  return decodeUtf8(sliceUtf8Head(bytes, maxBytes));
}

// Header values carry externally supplied text (page title, redirect target, link URLs, …)
// with no upstream length bound; cap each so metadata alone can never exhaust the budget.
function capWebFetchMetaValue(value: string): string {
  if (
    value.length <= WEB_FETCH_META_VALUE_MAX_BYTES &&
    Buffer.byteLength(value, "utf8") <= WEB_FETCH_META_VALUE_MAX_BYTES
  ) {
    return value;
  }
  return utf8Prefix(value, WEB_FETCH_META_VALUE_MAX_BYTES);
}

function cleanMetaValue(value: string): string {
  return capWebFetchMetaValue(sanitizeWebFetchMetaValue(value));
}

export function truncateMarkdownAtHeadingBoundary(
  markdown: string,
  maxBytes: number,
): TruncateMarkdownResult {
  if (markdown.length <= maxBytes && Buffer.byteLength(markdown, "utf8") <= maxBytes) {
    return { text: markdown, truncated: false };
  }
  const slice = utf8Prefix(markdown, maxBytes);
  const headingPattern = /\n#{1,6} /gu;
  let lastHeadingIndex = -1;
  for (const match of slice.matchAll(headingPattern)) {
    const index = match.index;
    if (index !== undefined && index > 0) {
      lastHeadingIndex = index;
    }
  }

  if (lastHeadingIndex > 0) {
    return {
      text: slice.slice(0, lastHeadingIndex).trimEnd(),
      truncated: true,
    };
  }

  const paragraphBreak = slice.lastIndexOf("\n\n");
  if (
    paragraphBreak > 0 &&
    Buffer.byteLength(slice.slice(0, paragraphBreak), "utf8") > maxBytes * 0.5
  ) {
    return {
      text: slice.slice(0, paragraphBreak).trimEnd(),
      truncated: true,
    };
  }

  return {
    text: slice.trimEnd(),
    truncated: true,
  };
}

function buildPayload(input: {
  meta: WebFetchOutputMeta;
  contentMarkdown: string;
  links: readonly WebFetchLinkEntry[];
}): WebFetchJsonOutput {
  const { meta, contentMarkdown, links } = input;
  return {
    kind: "page",
    url: cleanMetaValue(meta.url),
    finalUrl: cleanMetaValue(meta.finalUrl),
    status: meta.status,
    contentType: cleanMetaValue(meta.contentType),
    userAgent: WEB_FETCH_USER_AGENT,
    extraction: meta.extraction,
    ...(meta.title ? { title: cleanMetaValue(meta.title) } : {}),
    ...(meta.siteName ? { siteName: cleanMetaValue(meta.siteName) } : {}),
    ...(meta.excerpt ? { excerpt: cleanMetaValue(meta.excerpt) } : {}),
    ...(meta.jsonKeys ? { jsonKeys: cleanMetaValue(meta.jsonKeys) } : {}),
    contentBytes: meta.contentBytes,
    truncated: meta.truncated,
    ...(meta.linksTruncated !== undefined ? { linksTruncated: meta.linksTruncated } : {}),
    content: contentMarkdown,
    links: links.map((link) => ({
      text: sanitizeWebFetchMetaValue(link.text),
      url: sanitizeWebFetchMetaValue(link.url),
    })),
  };
}

export function formatWebFetchToolOutput(input: {
  meta: WebFetchOutputMeta;
  contentMarkdown: string;
  links: readonly WebFetchLinkEntry[];
}): string {
  return JSON.stringify(buildPayload(input));
}

function fitContentWithinBudget(
  skeletonMeta: WebFetchOutputMeta,
  fullMarkdown: string,
  maxBytes: number,
): TruncateMarkdownResult {
  const emptyBytes = Buffer.byteLength(
    formatWebFetchToolOutput({ meta: skeletonMeta, contentMarkdown: "", links: [] }),
    "utf8",
  );
  const availableBytes = Math.max(maxBytes - emptyBytes, 0);
  if (availableBytes === 0) {
    return { text: "", truncated: fullMarkdown.length > 0 };
  }

  // First try heading-aware truncation with the raw byte budget.
  const candidate = truncateMarkdownAtHeadingBoundary(fullMarkdown, availableBytes);
  const serializedBytes = Buffer.byteLength(
    formatWebFetchToolOutput({
      meta: { ...skeletonMeta, truncated: candidate.truncated },
      contentMarkdown: candidate.text,
      links: [],
    }),
    "utf8",
  );
  if (serializedBytes <= maxBytes) {
    return candidate;
  }

  // JSON string escaping (newlines, quotes, backslashes) can expand bytes beyond raw UTF-8 length;
  // binary-search the longest prefix of `candidate.text` whose serialized JSON fits `maxBytes`.
  const sourceBytes = encodeUtf8(candidate.text);
  let low = 0;
  let high = sourceBytes.length;
  let best = "";
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const trial = decodeUtf8(sliceUtf8Head(sourceBytes, mid)).trimEnd();
    const trialBytes = Buffer.byteLength(
      formatWebFetchToolOutput({
        meta: { ...skeletonMeta, truncated: true },
        contentMarkdown: trial,
        links: [],
      }),
      "utf8",
    );
    if (trialBytes <= maxBytes) {
      best = trial;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return { text: best, truncated: true };
}

function fitLinksWithinBudget(
  contentMeta: WebFetchOutputMeta,
  contentMarkdown: string,
  links: readonly WebFetchLinkEntry[],
  maxBytes: number,
): { links: WebFetchLinkEntry[]; truncated: boolean } {
  if (links.length === 0) {
    return { links: [], truncated: false };
  }

  const baseBytesTruncated = Buffer.byteLength(
    formatWebFetchToolOutput({
      meta: { ...contentMeta, linksTruncated: true },
      contentMarkdown,
      links: [],
    }),
    "utf8",
  );

  const capCount = Math.min(links.length, WEB_FETCH_MAX_LINKS);
  const kept: WebFetchLinkEntry[] = [];
  let linksPayloadBytes = 0;

  for (let index = 0; index < capCount; index += 1) {
    const link = links[index]!;
    const sanitized: WebFetchLinkEntry = {
      text: sanitizeWebFetchMetaValue(link.text),
      url: sanitizeWebFetchMetaValue(link.url),
    };
    const entryBytes = Buffer.byteLength(JSON.stringify(sanitized), "utf8");
    const commaBytes = kept.length > 0 ? 1 : 0;
    const hasOmitted = kept.length + 1 < links.length;
    // `"linksTruncated":false` is 1 UTF-8 byte longer than `"linksTruncated":true`.
    const linksTruncatedDelta = hasOmitted ? 0 : 1;
    const nextTotalBytes =
      baseBytesTruncated + linksPayloadBytes + commaBytes + entryBytes + linksTruncatedDelta;

    if (nextTotalBytes > maxBytes) {
      break;
    }
    kept.push(sanitized);
    linksPayloadBytes += commaBytes + entryBytes;
  }

  return { links: kept, truncated: kept.length < links.length };
}

export function buildWebFetchOutput(input: {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  extracted: ExtractedWebContent;
  links: ReadonlyArray<WebFetchLinkEntry>;
  maxOutputBytes?: number;
}): string {
  const maxBytes = input.maxOutputBytes ?? CONTEXT_INJECTION_MAX_BYTES;
  const fullMarkdown = input.extracted.markdown;
  const contentBytes = Buffer.byteLength(fullMarkdown, "utf8");

  const baseMeta = {
    url: input.url,
    finalUrl: input.finalUrl,
    status: input.status,
    contentType: input.contentType,
    extraction: input.extracted.extraction,
    contentBytes,
    ...(input.extracted.title ? { title: input.extracted.title } : {}),
    ...(input.extracted.siteName ? { siteName: input.extracted.siteName } : {}),
    ...(input.extracted.jsonKeys ? { jsonKeys: input.extracted.jsonKeys } : {}),
  };
  const hasLinks = input.links.length > 0;

  // JSON escaping can only increase the raw byte count. Skip serializing
  // the whole page if its markdown alone already exceeds the budget.
  if (contentBytes <= maxBytes) {
    const eagerLinks = input.links.slice(0, WEB_FETCH_MAX_LINKS);
    const eagerLinksTruncated = eagerLinks.length < input.links.length;
    const eager = formatWebFetchToolOutput({
      meta: {
        ...baseMeta,
        ...(input.extracted.excerpt ? { excerpt: input.extracted.excerpt } : {}),
        truncated: false,
        ...(hasLinks ? { linksTruncated: eagerLinksTruncated } : {}),
      },
      contentMarkdown: fullMarkdown,
      links: eagerLinks,
    });
    if (Buffer.byteLength(eager, "utf8") <= maxBytes) {
      return eager;
    }
  }

  // Tight path: drop excerpt first; prioritize content over links within `maxBytes`.
  const skeletonMeta: WebFetchOutputMeta = {
    ...baseMeta,
    truncated: false,
    ...(hasLinks ? { linksTruncated: false } : {}),
  };
  const contentResult = fitContentWithinBudget(skeletonMeta, fullMarkdown, maxBytes);
  const contentMeta: WebFetchOutputMeta = {
    ...skeletonMeta,
    truncated: contentResult.truncated,
  };
  const linksResult = fitLinksWithinBudget(contentMeta, contentResult.text, input.links, maxBytes);

  return formatWebFetchToolOutput({
    meta: {
      ...contentMeta,
      ...(hasLinks ? { linksTruncated: linksResult.truncated } : {}),
    },
    contentMarkdown: contentResult.text,
    links: linksResult.links,
  });
}
