import { describe, expect, it } from "vitest";

import { extractCompletedMarkdownUrls, isCompletedMarkdownUrl } from "./markdown-completed-urls.js";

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
});
