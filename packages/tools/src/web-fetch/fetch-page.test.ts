import assert from "node:assert/strict";
import { test } from "vitest";

import { WEB_FETCH_MAX_LINKS } from "./constants.js";
import { collectLinksFromHtml, collectLinksFromMarkdown } from "./extract-markdown.js";
import { convertFetchedPageToToolText } from "./fetch-page.js";
import type { WebFetchJsonOutput } from "./format-output.js";

const url = "https://example.com/";
const entries = Array.from({ length: WEB_FETCH_MAX_LINKS }, (_, i) => `[L${i}](/${i})`);

function fetchMarkdown(raw: string): WebFetchJsonOutput {
  return JSON.parse(
    convertFetchedPageToToolText({
      raw,
      url,
      finalUrl: url,
      contentType: "text/markdown",
      status: 200,
    }),
  ) as WebFetchJsonOutput;
}

test("web_fetch marks overflow only for a distinct permitted URL beyond the link cap", () => {
  const full = [
    ...entries,
    "[repeat](./0)",
    "[local](#notes)",
    "[email](mailto:user@example.com)",
  ].join("\n");
  const exact = fetchMarkdown(full);
  assert.equal(exact.links.length, WEB_FETCH_MAX_LINKS);
  assert.equal(exact.linksTruncated, false);

  const extra = full + "\n[Extra](/extra)";
  assert.equal(collectLinksFromMarkdown(extra, url).length, WEB_FETCH_MAX_LINKS + 1);
  const overflow = fetchMarkdown(extra);
  assert.deepEqual(overflow.links, exact.links);
  assert.equal(overflow.linksTruncated, true);
  assert.equal(overflow.content, extra);
});

test("web_fetch keeps HTML labels and fills the remaining slots from distinct Markdown links", () => {
  const html = '<html><body><a href="/0">First</a><a href="/1">Second</a></body></html>';
  const raw = [html, ...entries].join("\n");
  const exact = fetchMarkdown(raw);
  assert.equal(exact.links.length, WEB_FETCH_MAX_LINKS);
  assert.deepEqual(exact.links.slice(0, 2), collectLinksFromHtml(html, url));
  assert.deepEqual(exact.links.at(-1), {
    text: `L${WEB_FETCH_MAX_LINKS - 1}`,
    url: url + (WEB_FETCH_MAX_LINKS - 1),
  });
  assert.equal(exact.linksTruncated, false);
  const overflow = fetchMarkdown(raw + "\n[Extra](/extra)");
  assert.deepEqual(overflow.links, exact.links);
  assert.equal(overflow.linksTruncated, true);
});

test("web_fetch retains only the first HTML links while full extraction keeps the complete index", () => {
  const anchors = Array.from(
    { length: WEB_FETCH_MAX_LINKS + 2 },
    (_, i) => `<a href="/${i}">Link ${i}</a>`,
  );
  const raw = `<html><body><nav>${anchors.join("")}</nav><main><p>${"Article text. ".repeat(50)}</p></main></body></html>`;
  const links = collectLinksFromHtml(raw, url);
  assert.equal(links.length, anchors.length);
  const result = JSON.parse(
    convertFetchedPageToToolText({
      raw,
      url,
      finalUrl: url,
      contentType: "text/html",
      status: 200,
    }),
  ) as WebFetchJsonOutput;
  assert.deepEqual(result.links, links.slice(0, WEB_FETCH_MAX_LINKS));
  assert.equal(result.linksTruncated, true);
});
