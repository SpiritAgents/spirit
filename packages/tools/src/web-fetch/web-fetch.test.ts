import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import {
  collectLinksFromHtml,
  collectLinksFromMarkdown,
  extractWebContent,
} from "./extract-markdown.js";
import { convertFetchedPageToToolText } from "./fetch-page.js";
import { buildWebFetchOutput, truncateMarkdownAtHeadingBoundary } from "./format-output.js";
import { resolveAbsoluteUrl } from "./resolve-url.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesRoot = join(__dirname, "..", "..", "src", "web-fetch", "fixtures");
const sampleDocHtml = readFileSync(join(fixturesRoot, "sample-doc.html"), "utf8");
const sampleBaseUrl = "https://example.com/docs/start";

test("extractWebContent converts HTML to markdown with absolute links", () => {
  const extracted = extractWebContent(sampleDocHtml, "text/html; charset=utf-8", sampleBaseUrl);
  assert.equal(extracted.extraction, "readability");
  assert.match(extracted.markdown, /# Getting Started/u);
  assert.match(extracted.markdown, /\[API Reference\]\(https:\/\/example\.com\/api\)/u);
  assert.match(extracted.markdown, /`npm install foo`/u);
  assert.match(extracted.markdown, /```/u);
  assert.doesNotMatch(extracted.markdown, /Site Footer Navigation Duplicate/u);
});

test("convertFetchedPageToToolText returns structured JSON with content and links", () => {
  const output = JSON.parse(
    convertFetchedPageToToolText({
      url: sampleBaseUrl,
      finalUrl: sampleBaseUrl,
      status: 200,
      contentType: "text/html; charset=utf-8",
      raw: sampleDocHtml,
    }),
  ) as {
    kind: string;
    url: string;
    extraction: string;
    content: string;
    links: Array<{ text: string; url: string }>;
  };

  assert.equal(output.kind, "page");
  assert.equal(output.url, sampleBaseUrl);
  assert.equal(output.extraction, "readability");
  assert.match(output.content, /# Getting Started/u);
  assert.ok(
    output.links.some(
      (link) => link.text === "API Reference" && link.url === "https://example.com/api",
    ),
  );
  assert.ok(
    output.links.some(
      (link) => link.text === "User Guide" && link.url === "https://example.com/guide",
    ),
  );
});

test("extractWebContent pretty-prints JSON and reports keys", () => {
  const extracted = extractWebContent(
    '{"name":"foo","count":1}',
    "application/json",
    "https://example.com/api",
  );
  assert.match(extracted.markdown, /"name": "foo"/u);
  assert.equal(extracted.jsonKeys, "name, count");
});

test("extractWebContent passes through markdown unchanged", () => {
  const markdown = "# Title\n\n[Link](https://example.com/a)";
  const extracted = extractWebContent(markdown, "text/markdown", "https://example.com");
  assert.equal(extracted.extraction, "passthrough");
  assert.match(extracted.markdown, /# Title/u);
});

test("extractWebContent falls back to full page when readability finds no article", () => {
  const html = `<!DOCTYPE html><html><head><title>Fallback Page</title></head><body></body></html>`;
  const extracted = extractWebContent(html, "text/html", "https://example.com/page");
  assert.equal(extracted.extraction, "fallback_full_page");
  assert.equal(extracted.title, "Fallback Page");
});

test("extractWebContent handles HTML fragments and empty HTML documents safely", () => {
  const fragment = `<div><p>Hello <a href="/world">world</a></p></div>`;
  const extractedFragment = extractWebContent(fragment, "text/html", "https://example.com/docs");
  assert.match(extractedFragment.markdown, /\[world\]\(https:\/\/example\.com\/world\)/u);

  const empty = extractWebContent("", "text/html", "https://example.com/empty");
  assert.equal(empty.extraction, "fallback_full_page");
  assert.equal(empty.markdown, "");

  const fragmentLinks = collectLinksFromHtml(fragment, "https://example.com/docs");
  assert.deepEqual(fragmentLinks, [{ text: "world", url: "https://example.com/world" }]);
});

test("extractWebContent handles HTML5 omitted tags, doctype-only inputs, and base href", () => {
  const doctypeNoHtml = extractWebContent(
    `<!DOCTYPE html><p>Hello <a href="/a">link</a></p>`,
    "text/html",
    "https://example.com/docs/page",
  );
  assert.match(doctypeNoHtml.markdown, /\[link\]\(https:\/\/example\.com\/a\)/u);

  const htmlNoBody = extractWebContent(
    `<html><head><title>NoBody</title></head><p>Hello world</p></html>`,
    "text/html",
    "https://example.com/docs/page",
  );
  assert.equal(htmlNoBody.title, "NoBody");
  assert.match(htmlNoBody.markdown, /Hello world/u);

  const bodyOnly = extractWebContent(
    `<body><p>Body only content</p></body>`,
    "text/html",
    "https://example.com/docs/page",
  );
  assert.match(bodyOnly.markdown, /Body only content/u);

  const commentWithHtml = extractWebContent(
    `<!-- <html> --><p>After comment</p>`,
    "text/html",
    "https://example.com/docs/page",
  );
  assert.match(commentWithHtml.markdown, /After comment/u);

  for (const minimal of ["<!DOCTYPE html>", "<!DOCTYPE html><!-- comment -->", "<!-- <body> -->"]) {
    const result = extractWebContent(minimal, "text/html", "https://example.com/minimal");
    assert.equal(result.extraction, "fallback_full_page");
    assert.equal(result.markdown, "");
  }

  const withBase = `<!DOCTYPE html><html><head><base href="https://cdn.example.com/v2/"></head><body><p><a href="guide">Guide</a></p></body></html>`;
  const extractedBase = extractWebContent(withBase, "text/html", "https://example.com/index.html");
  assert.match(extractedBase.markdown, /\[Guide\]\(https:\/\/cdn\.example\.com\/v2\/guide\)/u);
  assert.deepEqual(collectLinksFromHtml(withBase, "https://example.com/index.html"), [
    { text: "Guide", url: "https://cdn.example.com/v2/guide" },
  ]);
});

test("truncateMarkdownAtHeadingBoundary cuts at heading lines", () => {
  const markdown = "# One\n\nBody one.\n\n## Two\n\nBody two.\n\n## Three\n\nBody three.";
  const result = truncateMarkdownAtHeadingBoundary(markdown, 40);
  assert.equal(result.truncated, true);
  assert.doesNotMatch(result.text, /## Three/u);
  assert.match(result.text, /# One/u);
});

test("truncateMarkdownAtHeadingBoundary keeps complete UTF-8 characters at the byte limit", () => {
  const prefix = "body🙂";
  const bytes = Buffer.byteLength(prefix);
  const markdown = prefix + "more".repeat(100);
  assert.deepEqual(truncateMarkdownAtHeadingBoundary(markdown, bytes), {
    text: prefix,
    truncated: true,
  });
  assert.deepEqual(truncateMarkdownAtHeadingBoundary(markdown, bytes - 1), {
    text: "body",
    truncated: true,
  });
});

test("buildWebFetchOutput falls back when only the JSON escaping pushes a page over budget", () => {
  const markdown = '"\\'.repeat(400);
  const raw = buildWebFetchOutput({
    url: sampleBaseUrl,
    finalUrl: sampleBaseUrl,
    status: 200,
    contentType: "text/markdown",
    extracted: { markdown, extraction: "passthrough", excerpt: "Summary" },
    links: [],
    maxOutputBytes: 1500,
  });
  const result = JSON.parse(raw);
  assert.equal(result.truncated, true);
  assert.equal(result.contentBytes, Buffer.byteLength(markdown));
  assert.ok(result.content.length > 0 && markdown.startsWith(result.content));
  assert.ok(Buffer.byteLength(raw) <= 1500);
  assert.equal(result.excerpt, undefined);
});

test("buildWebFetchOutput marks truncated content in metadata", () => {
  const longMarkdown = `# Start\n\n${"paragraph.\n\n".repeat(500)}## End\n\nTail.`;
  const output = JSON.parse(
    buildWebFetchOutput({
      url: "https://example.com",
      finalUrl: "https://example.com",
      status: 200,
      contentType: "text/markdown",
      extracted: { markdown: longMarkdown, extraction: "passthrough" },
      links: [],
      maxOutputBytes: 600,
    }),
  ) as { truncated: boolean; contentBytes: number };
  assert.equal(output.truncated, true);
  assert.equal(output.contentBytes, 6022);
});

test("collectLinksFromMarkdown deduplicates by URL", () => {
  const markdown = "[A](https://example.com/x)\n[B](https://example.com/x)";
  const links = collectLinksFromMarkdown(markdown, "https://example.com");
  assert.equal(links.length, 1);
});

test("collectLinksFromMarkdown rejects javascript and data URLs", () => {
  const markdown = [
    "[safe](https://example.com/ok)",
    "[x](javascript:alert(1))",
    "[y](data:text/html,evil)",
  ].join("\n");
  const links = collectLinksFromMarkdown(markdown, "https://example.com");
  assert.equal(links.length, 1);
  assert.equal(links[0]?.url, "https://example.com/ok");
});

test("buildWebFetchOutput sanitizes metadata newlines to prevent header injection", () => {
  const output = JSON.parse(
    buildWebFetchOutput({
      url: "https://example.com",
      finalUrl: "https://example.com",
      status: 200,
      contentType: "text/html",
      extracted: {
        markdown: "# Body",
        title: "Real Title\ncontent_chars: 999999",
        excerpt: "Safe excerpt",
        extraction: "readability",
      },
      links: [],
    }),
  ) as { title: string; contentBytes: number };
  assert.equal(output.title, "Real Title content_chars: 999999");
  assert.equal(output.contentBytes, 6);
});

test("buildWebFetchOutput keeps structured link entries isolated from markdown forgery", () => {
  const output = JSON.parse(
    buildWebFetchOutput({
      url: "https://example.com",
      finalUrl: "https://example.com",
      status: 200,
      contentType: "text/html",
      extracted: { markdown: "# Body", extraction: "readability" },
      links: [{ text: "safe](https://evil.example)", url: "https://example.com/safe" }],
    }),
  ) as { links: Array<{ text: string; url: string }> };
  assert.deepEqual(output.links, [
    { text: "safe](https://evil.example)", url: "https://example.com/safe" },
  ]);
});

test("resolveAbsoluteUrl allows only http and https schemes", () => {
  const base = "https://example.com/page";
  assert.equal(resolveAbsoluteUrl("/docs", base), "https://example.com/docs");
  assert.equal(resolveAbsoluteUrl("https://example.com/a", base), "https://example.com/a");
  assert.equal(resolveAbsoluteUrl("file:///etc/passwd", base), undefined);
  assert.equal(resolveAbsoluteUrl("ftp://example.com/a", base), undefined);
});

test("collectLinksFromHtml omits non-http URLs from link index", () => {
  const html =
    '<html><body><a href="https://example.com/ok">ok</a><a href="file:///etc/passwd">local</a></body></html>';
  const links = collectLinksFromHtml(html, "https://example.com");
  assert.equal(links.length, 1);
  assert.equal(links[0]?.url, "https://example.com/ok");
});

test("buildWebFetchOutput reports linksTruncated when link index exceeds cap", () => {
  const links = Array.from({ length: 205 }, (_value, index) => ({
    text: `Link ${index}`,
    url: `https://example.com/p/${index}`,
  }));
  const output = JSON.parse(
    buildWebFetchOutput({
      url: "https://example.com",
      finalUrl: "https://example.com",
      status: 200,
      contentType: "text/html",
      extracted: { markdown: "# Links", extraction: "readability" },
      links,
    }),
  ) as { linksTruncated?: boolean; links: unknown[] };
  assert.equal(output.linksTruncated, true);
  assert.equal(output.links.length, 200);
});

test("buildWebFetchOutput keeps the excerpt when the page fits the budget", () => {
  const output = JSON.parse(
    buildWebFetchOutput({
      url: "https://example.com",
      finalUrl: "https://example.com",
      status: 200,
      contentType: "text/markdown",
      extracted: { markdown: "# Small", excerpt: "页面摘要", extraction: "passthrough" },
      links: [],
      maxOutputBytes: 4_096,
    }),
  ) as { excerpt?: string; truncated: boolean };

  assert.equal(output.excerpt, "页面摘要");
  assert.equal(output.truncated, false);
});

test("buildWebFetchOutput stays within the byte budget on oversized mixed input", () => {
  const links = Array.from({ length: 205 }, (_value, index) => ({
    text: `Link ${index} ${"长链接文本".repeat(10)}`,
    url: `https://example.com/p/${index}${"/segment".repeat(20)}`,
  }));
  const rawOutput = buildWebFetchOutput({
    url: "https://example.com",
    finalUrl: "https://example.com",
    status: 200,
    contentType: "text/html",
    extracted: {
      markdown: `# 标题\n\n${"中文段落内容。\n\n".repeat(2_000)}`,
      title: "T".repeat(5_000),
      excerpt: "这个摘要应该在预算紧张时被丢弃。",
      extraction: "readability",
    },
    links,
    maxOutputBytes: 4_096,
  });

  assert.ok(Buffer.byteLength(rawOutput, "utf8") <= 4_096);
  assert.ok(!rawOutput.includes(String.fromCharCode(0xfffd)));
  const output = JSON.parse(rawOutput) as {
    truncated: boolean;
    contentBytes: number;
    excerpt?: string;
  };
  assert.equal(output.truncated, true);
  assert.equal(output.contentBytes, 46010);
  assert.equal(output.excerpt, undefined);
});

test("buildWebFetchOutput yields link budget to oversized content", () => {
  const links = Array.from({ length: 50 }, (_value, index) => ({
    text: `L${index}`,
    url: `https://example.com/${index}`,
  }));
  const rawOutput = buildWebFetchOutput({
    url: "https://example.com",
    finalUrl: "https://example.com",
    status: 200,
    contentType: "text/markdown",
    extracted: { markdown: "段落。\n\n".repeat(2_000), extraction: "passthrough" },
    links,
    maxOutputBytes: 4_096,
  });

  assert.ok(Buffer.byteLength(rawOutput, "utf8") <= 4_096);
  const output = JSON.parse(rawOutput) as { linksTruncated?: boolean; links: unknown[] };
  assert.equal(output.linksTruncated, true);
  assert.deepEqual(output.links, []);
});

test("single-DOM HTML extraction preserves navigation/footer links stripped by Readability and isolates baseUrl across calls", () => {
  const html = `<!DOCTYPE html>
<html>
  <head>
    <title>Article Title</title>
    <base href="https://docs.example.com/v2/">
  </head>
  <body>
    <header><nav><a href="nav-home">Nav Home</a></nav></header>
    <main>
      <article>
        <h1>Main Heading</h1>
        <p>${"Substantial body content for readability scoring. ".repeat(15)}<a href="api-ref">API Ref</a></p>
      </article>
    </main>
    <footer><a href="https://other.example.com/legal">Legal Footer</a></footer>
  </body>
</html>`;

  const output = JSON.parse(
    convertFetchedPageToToolText({
      url: "https://example.com/original",
      finalUrl: "https://example.com/original",
      status: 200,
      contentType: "text/html; charset=utf-8",
      raw: html,
    }),
  ) as { extraction: string; content: string; links: Array<{ text: string; url: string }> };

  assert.equal(output.extraction, "readability");
  assert.deepEqual(output.links, collectLinksFromHtml(html, "https://example.com/original"));
  assert.ok(output.links.some((link) => link.url === "https://docs.example.com/v2/nav-home"));
  assert.ok(output.links.some((link) => link.url === "https://docs.example.com/v2/api-ref"));
  assert.ok(output.links.some((link) => link.url === "https://other.example.com/legal"));

  // Subsequent call with a different baseUrl must not reuse the previous baseUrl in the shared TurndownService.
  const second = JSON.parse(
    convertFetchedPageToToolText({
      url: "https://second.example.org/app/",
      finalUrl: "https://second.example.org/app/",
      status: 200,
      contentType: "text/html",
      raw: `<html><body><p><a href="page2">Page 2</a></p></body></html>`,
    }),
  ) as { content: string; links: Array<{ text: string; url: string }> };
  assert.match(second.content, /\[Page 2\]\(https:\/\/second\.example\.org\/app\/page2\)/u);
  assert.deepEqual(second.links, [{ text: "Page 2", url: "https://second.example.org/app/page2" }]);
});

test("buildWebFetchOutput incremental link budget accounts for linksTruncated true-to-false byte delta", () => {
  const links = [
    { text: "One", url: "https://example.com/1" },
    { text: "Two", url: "https://example.com/2" },
  ];
  const basePayload = buildWebFetchOutput({
    url: "https://example.com",
    finalUrl: "https://example.com",
    status: 200,
    contentType: "text/markdown",
    extracted: {
      markdown: "# Body",
      excerpt: "Drop me under tight budget",
      extraction: "passthrough",
    },
    links,
    maxOutputBytes: 10_000,
  });
  // Compute exact size when excerpt is dropped and all 2 links fit with linksTruncated:false.
  const withoutExcerpt = buildWebFetchOutput({
    url: "https://example.com",
    finalUrl: "https://example.com",
    status: 200,
    contentType: "text/markdown",
    extracted: { markdown: "# Body", extraction: "passthrough" },
    links,
    maxOutputBytes: 10_000,
  });
  const exactFullBytes = Buffer.byteLength(withoutExcerpt, "utf8");
  assert.ok(Buffer.byteLength(basePayload, "utf8") > exactFullBytes);

  // One byte below exactFullBytes forces tight path and must truncate the 2nd link (never overflow!).
  const oneShort = buildWebFetchOutput({
    url: "https://example.com",
    finalUrl: "https://example.com",
    status: 200,
    contentType: "text/markdown",
    extracted: {
      markdown: "# Body",
      excerpt: "Drop me under tight budget",
      extraction: "passthrough",
    },
    links,
    maxOutputBytes: exactFullBytes - 1,
  });
  assert.ok(Buffer.byteLength(oneShort, "utf8") <= exactFullBytes - 1);
  const parsed = JSON.parse(oneShort) as { links: unknown[]; linksTruncated?: boolean };
  assert.equal(parsed.links.length, 1);
  assert.equal(parsed.linksTruncated, true);
});
