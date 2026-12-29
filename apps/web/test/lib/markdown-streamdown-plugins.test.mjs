import { product } from "@spiritagent/product";
import assert from "node:assert/strict";
import { test } from "vitest";
import { sanitize } from "hast-util-sanitize";

import { streamdownSanitizeSchema } from "@spiritagent/ui/rendering/markdown-streamdown-plugins";

test("streamdown sanitize schema keeps spirit img src", () => {
  const ref = `${product.urlProtocol}://generated/image/1780701216913-a51ab479-f44c-4efc-86f8-a0a2fe4f85e7.png`;
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "img",
        properties: {
          src: ref,
          alt: "Generated image",
        },
        children: [],
      },
    ],
  };

  const safe = sanitize(tree, streamdownSanitizeSchema);
  const img = safe.children[0];
  assert.equal(img.tagName, "img");
  assert.equal(img.properties.src, ref);
});

test("streamdown sanitize schema keeps spirit video src", () => {
  const ref = `${product.urlProtocol}://generated/video/example.mp4`;
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "video",
        properties: {
          src: ref,
          controls: true,
        },
        children: [],
      },
    ],
  };

  const safe = sanitize(tree, streamdownSanitizeSchema);
  const video = safe.children[0];
  assert.equal(video.tagName, "video");
  assert.equal(video.properties.src, ref);
});

test("streamdown sanitize schema strips remote image and video URLs", () => {
  for (const tagName of ["img", "video"]) {
    for (const src of ["https://example.com/media", "http://example.com/media"]) {
      const safe = sanitize(
        {
          type: "root",
          children: [{ type: "element", tagName, properties: { src }, children: [] }],
        },
        streamdownSanitizeSchema,
      );
      assert.equal(safe.children[0].tagName, tagName);
      assert.equal(safe.children[0].properties.src, undefined);
    }
  }
});

test("streamdown sanitize schema keeps relative image src", () => {
  const ref = "./docs/diagram.png";
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "img",
        properties: { src: ref, alt: "local" },
        children: [],
      },
    ],
  };

  const safe = sanitize(tree, streamdownSanitizeSchema);
  assert.equal(safe.children[0].properties.src, ref);
});

test("streamdown sanitize schema keeps sup footnotes and drops html comments", () => {
  const tree = {
    type: "root",
    children: [
      { type: "comment", value: " METADATA_MARKER " },
      {
        type: "element",
        tagName: "sup",
        properties: {},
        children: [{ type: "text", value: "1" }],
      },
    ],
  };

  const safe = sanitize(tree, streamdownSanitizeSchema);
  assert.equal(safe.children.length, 1);
  assert.equal(safe.children[0].tagName, "sup");
});
