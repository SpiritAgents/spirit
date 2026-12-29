import { product } from "@spiritagent/product";
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  classifyMarkdownImageSrc,
  isBlockedRemoteMarkdownMediaSrc,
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

test("isBlockedRemoteMarkdownMediaSrc detects network URLs and UNC paths", () => {
  assert.equal(isBlockedRemoteMarkdownMediaSrc("  hTtPs://example.com/a.png "), true);
  assert.equal(isBlockedRemoteMarkdownMediaSrc("http://example.com/a.png"), true);
  assert.equal(isBlockedRemoteMarkdownMediaSrc("//cdn.example.com/a.png"), true);
  assert.equal(isBlockedRemoteMarkdownMediaSrc(String.raw`\\server\share\a.png`), true);
  assert.equal(isBlockedRemoteMarkdownMediaSrc("./docs/a.png"), false);
  assert.equal(
    isBlockedRemoteMarkdownMediaSrc(`${product.urlProtocol}://generated/image/a.png`),
    false,
  );
});

test("classifyMarkdownImageSrc classifies managed, local and invalid sources", () => {
  assert.equal(
    classifyMarkdownImageSrc(`${product.urlProtocol}://generated/image/abc.png`),
    "managed",
  );
  assert.equal(
    classifyMarkdownImageSrc(`${product.urlProtocol}://generated/video/abc.mp4`),
    "managed",
  );
  assert.equal(classifyMarkdownImageSrc("https://example.com/a.png"), "invalid");
  assert.equal(classifyMarkdownImageSrc("http://example.com/a.png"), "invalid");
  assert.equal(classifyMarkdownImageSrc("//cdn.example.com/a.png"), "invalid");
  assert.equal(classifyMarkdownImageSrc("./docs/a.png"), "local");
  assert.equal(classifyMarkdownImageSrc("/Users/demo/a.png"), "local");
  assert.equal(classifyMarkdownImageSrc("C:\\Users\\demo\\a.png"), "local");
  assert.equal(classifyMarkdownImageSrc("file:///tmp/a.png"), "invalid");
  assert.equal(classifyMarkdownImageSrc("data:image/png;base64,xx"), "invalid");
  assert.equal(classifyMarkdownImageSrc(""), "invalid");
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

test("resolveMarkdownLocalImageFilePath rejects remote and requires base for relative", () => {
  assert.equal(resolveMarkdownLocalImageFilePath("https://example.com/a.png", "/tmp"), null);
  assert.equal(resolveMarkdownLocalImageFilePath("//cdn.example.com/a.png", "/tmp"), null);
  assert.equal(
    resolveMarkdownLocalImageFilePath(`${product.urlProtocol}://generated/image/a.png`, "/tmp"),
    null,
  );
  assert.equal(resolveMarkdownLocalImageFilePath("./docs/a.png"), null);
  assert.equal(resolveMarkdownLocalImageFilePath("./docs/a.png", "  "), null);
});

test("resolveMarkdownLocalImageFilePath enforces allowedRootDir containment", () => {
  const root = "/Users/demo/project";
  assert.equal(
    resolveMarkdownLocalImageFilePath("../assets/a.png", `${root}/docs`, root),
    `${root}/assets/a.png`,
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("../../outside/a.png", `${root}/docs`, root),
    null,
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath("/Users/demo/outside/secret.png", root, root),
    null,
  );
  assert.equal(
    resolveMarkdownLocalImageFilePath(`${root}/docs/a.png`, root, root),
    `${root}/docs/a.png`,
  );
});
