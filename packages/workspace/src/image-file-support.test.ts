import { expect, test } from "vitest";
import { detectPreviewableImageFile } from "./image-file-support.js";

function preview(text: string) {
  return detectPreviewableImageFile("diagram.SVG", Buffer.from(text));
}

test("SVG sniffing skips declarations, comments and quoted DOCTYPE delimiters", () => {
  const text = [
    '\uFEFF  <?xml version="1.0"?>',
    "<!-- header -->",
    '<!DOCTYPE svg SYSTEM "a>b" [',
    "  <!-- ]> -->",
    "  <!ENTITY label 'a]>b'>",
    "]>",
    "<!-- body -->",
    '<svg viewBox="0 0 1 1"></svg>',
  ].join("\n");
  expect(preview(text)?.mimeType).toBe("image/svg+xml");
});

test("a long run of comments cannot hide a non-SVG root", () => {
  expect(preview("<!--x-->".repeat(1000) + "<html><svg></svg></html>")).toBeUndefined();
});

test("SVG sniffing rejects truncated prologs and roots outside the sniff window", () => {
  for (const text of [
    '<?xml version="1.0" <svg>',
    "<!-- <svg>",
    '<!DOCTYPE svg SYSTEM "unfinished><svg>',
    '<!DOCTYPE svg [<!ENTITY label "x"> <svg>',
    "<!DOCTYPE svg <svg>",
    "<svg",
    " ".repeat(8188) + "<svg>",
  ]) {
    expect(preview(text)).toBeUndefined();
  }
});
