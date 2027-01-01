import assert from "node:assert/strict";
import { test } from "vitest";

import {
  parseMarkdownImageSrcSet,
  resolveMarkdownLocalImageFilePath,
} from "@spiritagent/ui/rendering/markdown-local-image-src";

test("parseMarkdownImageSrcSet preserves candidate descriptors and commas inside URLs", () => {
  assert.deepEqual(parseMarkdownImageSrcSet("packages/brand/assets/logo-dark.svg"), [
    { src: "packages/brand/assets/logo-dark.svg", descriptor: "" },
  ]);
  assert.deepEqual(parseMarkdownImageSrcSet("./a.svg, ./b.svg 2x, ./c.svg 3x"), [
    { src: "./a.svg", descriptor: "" },
    { src: "./b.svg", descriptor: "2x" },
    { src: "./c.svg", descriptor: "3x" },
  ]);
  assert.deepEqual(parseMarkdownImageSrcSet("https://example.com/a,b.svg 320w, ./c.svg 640w"), [
    { src: "https://example.com/a,b.svg", descriptor: "320w" },
    { src: "./c.svg", descriptor: "640w" },
  ]);
  assert.deepEqual(parseMarkdownImageSrcSet("data:image/png;base64,abc 1x, ./b.png 2x"), [
    { src: "data:image/png;base64,abc", descriptor: "1x" },
    { src: "./b.png", descriptor: "2x" },
  ]);
});

test("parseMarkdownImageSrcSet skips invalid descriptors and handles HTML whitespace", () => {
  assert.deepEqual(parseMarkdownImageSrcSet(" \n,\t./a.svg\t.5x,\n./b.svg 1.5x, "), [
    { src: "./a.svg", descriptor: ".5x" },
    { src: "./b.svg", descriptor: "1.5x" },
  ]);
  assert.deepEqual(parseMarkdownImageSrcSet("./a.svg 0w, ./b.svg 1x 2x, ./c.svg invalid"), []);
  assert.deepEqual(parseMarkdownImageSrcSet(""), []);
});

test("resolveMarkdownLocalImageFilePath joins relative paths and folds parent segments", () => {
  assert.equal(
    resolveMarkdownLocalImageFilePath("./docs/a.png", "/Users/demo/project"),
    "/Users/demo/project/docs/a.png",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("../assets/a.png", "/Users/demo/project/docs"),
    "/Users/demo/project/assets/a.png",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("/Users/demo/abs.png", "/Users/demo/project"),
    "/Users/demo/abs.png",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("C:\\Users\\demo\\abs.png", "C:\\workspace"),
    "C:\\Users\\demo\\abs.png",
  );
});

test("media paths may leave their document directory and are decoded once", () => {
  assert.equal(
    resolveMarkdownLocalImageFilePath("../../media/a%20%28copy%29%23%25.png", "/repo/docs"),
    "/media/a (copy)#%.png",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("/data/clip%2520final.mp4"),
    "/data/clip%20final.mp4",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("..\\..\\photo.png", "C:\\repo\\docs"),
    "C:\\photo.png",
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("D:/clips/a%20b.mp4", "C:\\repo"),
    "D:/clips/a b.mp4",
  );
});

test("media requires local paths before and after decoding and an absolute base for relatives", () => {
  for (const src of [
    "https://example.com/a.png",
    "//host/a.png",
    "\\\\host\\share\\a.png",
    "/\\host/a.png",
    "%2f%2fhost/a.png",
    "%5C%5Chost/a.png",
    "x://host/a.png",
    "custom:asset.png",
    "http%3A%2F%2Fhost/a.png",
    "file:///tmp/a.png",
    "data:image/png;base64,AA",
    "blob:demo",
    "java%0ascript:alert(1)",
    "a%00.png",
    "%2.png",
    "",
  ]) {
    assert.equal(resolveMarkdownLocalImageFilePath(src, "/workspace"), null, src);
  }
  for (const base of [undefined, " ", "relative", "https://example.com", "//host/share"]) {
    assert.equal(resolveMarkdownLocalImageFilePath("./docs/a.png", base), null);
  }
});
