import { describe, expect, it } from "vitest";

import {
  createCompletedMarkdownUrlsScanner,
  extractCompletedMarkdownUrls,
  extractCompletedMarkdownUrlsKey,
  isCompletedMarkdownUrl,
} from "./markdown-completed-urls.js";

describe("extractCompletedMarkdownUrls", () => {
  it("defers partial trailing bare URLs and unlocks them once terminated", () => {
    expect([...extractCompletedMarkdownUrls("See https://docs.example.com")]).toEqual([]);
    expect([...extractCompletedMarkdownUrls("See https://docs.example.com/api")]).toEqual([]);
    expect([...extractCompletedMarkdownUrls("See https://docs.example.com/api.")]).toEqual([]);

    expect([...extractCompletedMarkdownUrls("See https://docs.example.com/api. Next")]).toEqual([
      "https://docs.example.com/api",
    ]);
    expect([...extractCompletedMarkdownUrls("See (https://docs.example.com/api) now")]).toEqual([
      "https://docs.example.com/api",
    ]);
    expect([
      ...extractCompletedMarkdownUrls("See https://docs.example.com/api\nNext line"),
    ]).toEqual(["https://docs.example.com/api"]);
  });

  it("defers unclosed markdown links and unlocks them as soon as ) or title space arrives", () => {
    expect([
      ...extractCompletedMarkdownUrls("- [One](https://a.example/1)\n- [Two](https://b.example/2"),
    ]).toEqual(["https://a.example/1"]);

    expect([
      ...extractCompletedMarkdownUrls("- [One](https://a.example/1)\n- [Two](https://b.example/2)"),
    ]).toEqual(["https://a.example/1", "https://b.example/2"]);

    expect([...extractCompletedMarkdownUrls('[Doc](https://a.example/path "Title')]).toEqual([
      "https://a.example/path",
    ]);
  });

  it("handles balanced parentheses, angle brackets, Unicode IRIs, and www autolinks", () => {
    const md = [
      "[Rust](https://en.wikipedia.org/wiki/Rust_(programming_language))",
      "<https://angle.example/page>",
      "[CN](https://example.com/文档)",
      "Visit www.example.com/docs today",
      "<https://unclosed.example/part",
    ].join("\n");
    const completed = extractCompletedMarkdownUrls(md);
    expect(
      isCompletedMarkdownUrl(
        completed,
        "https://en.wikipedia.org/wiki/Rust_(programming_language)",
      ),
    ).toBe(true);
    expect(isCompletedMarkdownUrl(completed, "https://angle.example/page")).toBe(true);
    expect(isCompletedMarkdownUrl(completed, "https://example.com/%E6%96%87%E6%A1%A3")).toBe(true);
    expect(isCompletedMarkdownUrl(completed, "http://www.example.com/docs")).toBe(true);
    expect(isCompletedMarkdownUrl(completed, "https://unclosed.example/part")).toBe(false);
  });

  it("ignores URLs inside inline code spans and fenced code blocks", () => {
    const md = [
      "Use `https://code.example/inline` for testing.",
      "```ts",
      'const url = "https://code.example/fenced";',
      "```",
      "Real https://live.example/pa",
    ].join("\n");
    expect([...extractCompletedMarkdownUrls(md)]).toEqual([]);
  });

  it("handles uppercase schemes, &amp; decoding, non-ASCII whitespace terminators, tilde fences, and no-URL fast path", () => {
    expect([...extractCompletedMarkdownUrls("Just plain prose and `code` without links.")]).toEqual(
      [],
    );
    expect(extractCompletedMarkdownUrlsKey("Plain text without any scheme")).toBe("");

    const md = [
      "HTTP://UPPER.EXAMPLE/a?x=1&amp;y=2\u3000next",
      "~~~md",
      "https://fenced.example/tilde",
      "~~~",
      "WWW.Mixed.Example/path! done",
      "prefixhttps://attached.example/nope end",
    ].join("\n");
    const completed = extractCompletedMarkdownUrls(md);
    expect(completed.has("HTTP://UPPER.EXAMPLE/a?x=1&amp;y=2")).toBe(true);
    expect(completed.has("HTTP://UPPER.EXAMPLE/a?x=1&y=2")).toBe(true);
    expect(completed.has("https://fenced.example/tilde")).toBe(false);
    expect(completed.has("http://WWW.Mixed.Example/path")).toBe(true);
    expect(completed.has("https://attached.example/nope")).toBe(false);
  });

  it("matches full-string scanning identically on incremental streaming deltas including unclosed backticks and fences", () => {
    const doc = [
      "Intro without links.",
      "First bare https://one.example/a and [two](https://two.example/b).",
      "Inline `code https://ignored-inline.example/c span` then https://three.example/d",
      "```ts",
      "const u = 'https://ignored-fence.example/e';",
      "```",
      "Angle <https://four.example/f> and www.five.example/g.",
      "Unclosed `start",
      "https://becomes-inline-code.example/h",
      "end` after https://six.example/i done",
    ].join("\n");

    const scanner = createCompletedMarkdownUrlsScanner();
    for (let i = 0; i <= doc.length; i += 3) {
      const prefix = doc.slice(0, i);
      expect(scanner.getKey(prefix)).toBe(extractCompletedMarkdownUrlsKey(prefix));
    }
    expect(scanner.getKey(doc)).toBe(extractCompletedMarkdownUrlsKey(doc));

    // Rewind / non-append input falls back cleanly to full scan.
    const shorter = "See https://reset.example/ok ";
    expect(scanner.getKey(shorter)).toBe(extractCompletedMarkdownUrlsKey(shorter));
  });

  it("handles large multi-line URL documents in linear time without quadratic per-line set copies", () => {
    const lines = Array.from(
      { length: 2000 },
      (_, idx) => `- [Item ${idx}](https://bulk.example.com/item/${idx})`,
    );
    const bulkDoc = `${lines.join("\n")}\nTail [pending](https://bulk.example.com/tail`;
    const scanner = createCompletedMarkdownUrlsScanner();
    expect(scanner.getKey(bulkDoc)).toBe(extractCompletedMarkdownUrlsKey(bulkDoc));

    const completedDoc = `${bulkDoc}) and https://bulk.example.com/final `;
    expect(scanner.getKey(completedDoc)).toBe(extractCompletedMarkdownUrlsKey(completedDoc));
  });
});
