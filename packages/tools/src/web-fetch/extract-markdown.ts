import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { WEB_FETCH_MAX_LINKS } from "./constants.js";
import { looksLikeHtml, normalizeMimeType, resolveAbsoluteUrl } from "./resolve-url.js";

const EMPTY_HTML_SKELETON = "<!DOCTYPE html><html><head></head><body></body></html>";

function resolveDocumentBaseUrl(document: Document, fallbackUrl: string): string {
  const baseHref = document.querySelector("base[href]")?.getAttribute("href")?.trim();
  if (!baseHref) {
    return fallbackUrl;
  }
  return resolveAbsoluteUrl(baseHref, fallbackUrl) ?? fallbackUrl;
}

function parseHtmlDocument(html: string, url: string): Document {
  // linkedom's Document declaration omits lib.dom members expected by @mozilla/readability's signature.
  const parseSafe = (source: string): Document => parseHTML(source).document as unknown as Document;

  let document = html.trim().length === 0 ? parseSafe(EMPTY_HTML_SKELETON) : parseSafe(html);

  if (!document.documentElement || document.documentElement.tagName !== "HTML") {
    const wrapped =
      document.documentElement?.tagName === "BODY"
        ? `<!DOCTYPE html><html><head></head>${html}</html>`
        : `<!DOCTYPE html><html><head></head><body>${html}</body></html>`;
    document = parseSafe(wrapped);
    if (!document.documentElement || document.documentElement.tagName !== "HTML") {
      document = parseSafe(EMPTY_HTML_SKELETON);
    }
  }

  const root = document.documentElement;
  const hasDirectBody = Array.from(root.children).some((child) => child.tagName === "BODY");
  if (!hasDirectBody) {
    const body = document.createElement("body");
    for (const node of Array.from(root.childNodes)) {
      if (node.nodeType === 1 && (node as Element).tagName === "HEAD") {
        continue;
      }
      body.appendChild(node);
    }
    root.appendChild(body);
  }

  const baseURI = resolveDocumentBaseUrl(document, url);
  Object.defineProperties(document, {
    baseURI: { value: baseURI, configurable: true },
    documentURI: { value: url, configurable: true },
  });
  return document;
}

export type WebPageExtraction = "readability" | "fallback_full_page" | "passthrough";

export interface ExtractedWebContent {
  markdown: string;
  title?: string;
  siteName?: string;
  excerpt?: string;
  jsonKeys?: string;
  extraction: WebPageExtraction;
}

let sharedTurndownService: TurndownService | undefined;
let activeTurndownBaseUrl = "";

function getSharedTurndownService(): TurndownService {
  if (sharedTurndownService) {
    return sharedTurndownService;
  }
  const turndown = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
    bulletListMarker: "-",
  });
  turndown.use(gfm);

  turndown.addRule("absoluteLinks", {
    filter(node) {
      return node.nodeName === "A";
    },
    replacement(content, node) {
      const element = node as HTMLAnchorElement;
      const href = element.getAttribute("href") ?? "";
      const absolute = resolveAbsoluteUrl(href, activeTurndownBaseUrl);
      const label = content.trim() || href.trim();
      if (!absolute) {
        return label;
      }
      return `[${label}](${absolute})`;
    },
  });

  turndown.addRule("absoluteImages", {
    filter(node) {
      if (node.nodeName !== "IMG") {
        return false;
      }
      const element = node as HTMLImageElement;
      const width = element.getAttribute("width");
      const height = element.getAttribute("height");
      if (width === "1" && height === "1") {
        return false;
      }
      return true;
    },
    replacement(_content, node) {
      const element = node as HTMLImageElement;
      const src = element.getAttribute("src") ?? "";
      const absolute = resolveAbsoluteUrl(src, activeTurndownBaseUrl);
      if (!absolute) {
        return "";
      }
      const alt = element.getAttribute("alt")?.trim() ?? "";
      return `![${alt}](${absolute})`;
    },
  });

  sharedTurndownService = turndown;
  return turndown;
}

function htmlToMarkdown(html: string, baseUrl: string): string {
  const previousBaseUrl = activeTurndownBaseUrl;
  activeTurndownBaseUrl = baseUrl;
  try {
    return getSharedTurndownService().turndown(html).trim();
  } finally {
    activeTurndownBaseUrl = previousBaseUrl;
  }
}

function extractFromHtmlDocument(document: Document, baseUrl: string): ExtractedWebContent {
  const reader = new Readability(document);
  const article = reader.parse();

  if (article?.content && article.content.trim().length > 0) {
    return {
      markdown: htmlToMarkdown(article.content, baseUrl),
      ...(article.title ? { title: article.title } : {}),
      ...(article.siteName ? { siteName: article.siteName } : {}),
      ...(article.excerpt ? { excerpt: article.excerpt } : {}),
      extraction: "readability",
    };
  }

  const bodyHtml = document.body?.innerHTML ?? document.documentElement.innerHTML;
  const docTitle = document.title.trim();
  return {
    markdown: htmlToMarkdown(bodyHtml, baseUrl),
    ...(docTitle.length > 0 ? { title: docTitle } : {}),
    extraction: "fallback_full_page",
  };
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function normalizeMarkdownWhitespace(text: string): string {
  const normalized = normalizeLineEndings(text);
  const out: string[] = [];
  let blankRun = 0;
  for (const line of normalized.split("\n")) {
    const trimmed = line.replace(/\s+$/u, "");
    if (trimmed.trim().length === 0) {
      blankRun += 1;
      if (blankRun <= 1) {
        out.push("");
      }
      continue;
    }
    blankRun = 0;
    out.push(trimmed.replace(/^\uFEFF/u, ""));
  }
  const result = out.join("\n").trim();
  return result.length === 0 ? "(Web page content is empty)" : result;
}

export interface ExtractedWebContentWithLinks {
  extracted: ExtractedWebContent;
  /** Extracted directly from the parsed HTML document before Readability mutates the DOM. */
  htmlLinks?: Array<{ text: string; url: string }>;
}

function collectLinksFromDocument(
  document: Document,
  fallbackBaseUrl: string,
  maxLinks: number,
): Array<{ text: string; url: string }> {
  const effectiveBaseUrl = document.baseURI || fallbackBaseUrl;
  const links: Array<{ text: string; url: string }> = [];
  const seen = new Set<string>();

  for (const anchor of document.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    const absolute = resolveAbsoluteUrl(href, effectiveBaseUrl);
    if (!absolute || seen.has(absolute)) {
      continue;
    }
    seen.add(absolute);
    const text = anchor.textContent?.replace(/\s+/gu, " ").trim() || absolute;
    links.push({ text, url: absolute });
    if (links.length >= maxLinks) break;
  }

  return links;
}

function extractWebContentCore(
  raw: string,
  contentType: string,
  finalUrl: string,
  htmlLinkLimit: number,
): ExtractedWebContentWithLinks {
  const mime = normalizeMimeType(contentType);

  if (mime.includes("json")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const markdown = JSON.stringify(parsed, null, 2);
      const keys =
        parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
          ? Object.keys(parsed).join(", ")
          : undefined;
      return {
        extracted: {
          markdown: normalizeMarkdownWhitespace(markdown),
          ...(keys ? { jsonKeys: keys } : {}),
          extraction: "passthrough",
        },
      };
    } catch {
      return {
        extracted: {
          markdown: normalizeMarkdownWhitespace(raw),
          extraction: "passthrough",
        },
      };
    }
  }

  if (mime.includes("markdown") || mime.endsWith(".md")) {
    return {
      extracted: {
        markdown: normalizeMarkdownWhitespace(raw),
        extraction: "passthrough",
      },
    };
  }

  if (mime.startsWith("text/plain") && !looksLikeHtml(raw)) {
    return {
      extracted: {
        markdown: normalizeMarkdownWhitespace(raw),
        extraction: "passthrough",
      },
    };
  }

  if (mime.includes("html") || looksLikeHtml(raw)) {
    const document = parseHtmlDocument(raw, finalUrl);
    const effectiveBaseUrl = document.baseURI || finalUrl;
    // Collect links before Readability.parse() strips navigation/footer nodes in place.
    const htmlLinks =
      htmlLinkLimit > 0
        ? collectLinksFromDocument(document, effectiveBaseUrl, htmlLinkLimit)
        : undefined;
    return {
      extracted: extractFromHtmlDocument(document, effectiveBaseUrl),
      ...(htmlLinks !== undefined ? { htmlLinks } : {}),
    };
  }

  return {
    extracted: {
      markdown: normalizeMarkdownWhitespace(raw),
      extraction: "passthrough",
    },
  };
}

export function extractWebContentWithHtmlLinks(
  raw: string,
  contentType: string,
  finalUrl: string,
): ExtractedWebContentWithLinks {
  return extractWebContentCore(raw, contentType, finalUrl, Infinity);
}

export function extractWebContent(
  raw: string,
  contentType: string,
  finalUrl: string,
): ExtractedWebContent {
  return extractWebContentCore(raw, contentType, finalUrl, 0).extracted;
}

export function collectLinksFromHtml(
  html: string,
  baseUrl: string,
): Array<{ text: string; url: string }> {
  const document = parseHtmlDocument(html, baseUrl);
  return collectLinksFromDocument(document, baseUrl, Infinity);
}

function collectMarkdownLinks(
  markdown: string,
  baseUrl: string,
  maxLinks: number,
): Array<{ text: string; url: string }> {
  const links: Array<{ text: string; url: string }> = [];
  const seen = new Set<string>();
  const pattern = /\[([^\]]*)\]\(([^)]+)\)/gu;

  for (const match of markdown.matchAll(pattern)) {
    const text = match[1]?.trim() || match[2]?.trim() || "";
    const href = match[2]?.trim() ?? "";
    const absolute = resolveAbsoluteUrl(href, baseUrl);
    if (!absolute || seen.has(absolute)) {
      continue;
    }
    seen.add(absolute);
    links.push({ text: text || absolute, url: absolute });
    if (links.length >= maxLinks) break;
  }

  return links;
}

export function collectLinksFromMarkdown(
  markdown: string,
  baseUrl: string,
): Array<{ text: string; url: string }> {
  return collectMarkdownLinks(markdown, baseUrl, Infinity);
}

export function extractWebContentForTool(
  raw: string,
  contentType: string,
  finalUrl: string,
): { extracted: ExtractedWebContent; links: Array<{ text: string; url: string }> } {
  // One extra distinct URL distinguishes a full link index from a truncated one.
  const limit = WEB_FETCH_MAX_LINKS + 1;
  const { extracted, htmlLinks } = extractWebContentCore(raw, contentType, finalUrl, limit);
  let links = htmlLinks;
  if (!links && (normalizeMimeType(contentType).includes("html") || looksLikeHtml(raw))) {
    links = collectLinksFromDocument(parseHtmlDocument(raw, finalUrl), finalUrl, limit);
  }

  if (!links?.length) {
    links = collectMarkdownLinks(extracted.markdown, finalUrl, limit);
  } else if (links.length < limit) {
    // Each source is already unique. HTML labels win when both sources include a URL.
    const seen = new Set(links.map((link) => link.url));
    for (const link of collectMarkdownLinks(extracted.markdown, finalUrl, limit)) {
      if (seen.has(link.url)) continue;
      links.push(link);
      if (links.length >= limit) break;
    }
  }
  return { extracted, links };
}
