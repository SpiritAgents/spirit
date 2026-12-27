import { product } from "@spiritagent/product";
import assert from "node:assert/strict";
import { test } from "vitest";
import { sanitize } from "hast-util-sanitize";

import { normalizeMarkdownFileAnchors } from "@spiritagent/ui/rendering/markdown-harden-local-urls";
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

test("streamdown sanitize schema keeps https image src and strips http", () => {
  const httpsRef = "https://example.com/a.png";
  const httpRef = "http://example.com/a.png";
  const httpsTree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "img",
        properties: { src: httpsRef, alt: "remote" },
        children: [],
      },
    ],
  };
  const httpTree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "img",
        properties: { src: httpRef, alt: "insecure" },
        children: [],
      },
    ],
  };

  const httpsSafe = sanitize(httpsTree, streamdownSanitizeSchema);
  assert.equal(httpsSafe.children[0].properties.src, httpsRef);
  const httpSafe = sanitize(httpTree, streamdownSanitizeSchema);
  assert.equal(httpSafe.children[0].properties.src, undefined);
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

test("streamdown sanitize schema keeps picture link structure and https media", () => {
  const actionHref = "https://example.com/action?ref=pr-review";
  const badgeSrc = "https://example.com/assets/badge-dark.png";
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "a",
        properties: {
          href: actionHref,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        children: [
          {
            type: "element",
            tagName: "picture",
            properties: {},
            children: [
              {
                type: "element",
                tagName: "source",
                properties: {
                  media: "(prefers-color-scheme: dark)",
                  srcset: badgeSrc,
                },
                children: [],
              },
              {
                type: "element",
                tagName: "img",
                properties: {
                  alt: "Apply fix",
                  width: 115,
                  height: 28,
                  src: badgeSrc,
                },
                children: [],
              },
            ],
          },
        ],
      },
    ],
  };

  const safe = sanitize(tree, streamdownSanitizeSchema);
  const link = safe.children[0];
  assert.equal(link.tagName, "a");
  assert.equal(link.properties.href, actionHref);
  const picture = link.children[0];
  assert.equal(picture.tagName, "picture");
  assert.equal(picture.children[0].tagName, "source");
  assert.equal(picture.children[0].properties.srcset, badgeSrc);
  assert.equal(picture.children[1].tagName, "img");
  assert.equal(picture.children[1].properties.src, badgeSrc);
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

test("only local file anchors survive as paths, never media or file protocols", () => {
  const file = "file:///work/a%20b.ts#L3-L6";
  const tree = {
    type: "root",
    children: [
      ["a", { href: file }],
      ["a", { href: "file://host/work/a" }],
      ["a", { href: "file:////host/work" }],
      ["img", { src: file }],
      ["video", { src: file }],
      ["source", { srcset: file }],
    ].map(([tagName, properties]) => ({ type: "element", tagName, properties, children: [] })),
  };
  normalizeMarkdownFileAnchors()(tree);
  const [local, ...others] = sanitize(tree, streamdownSanitizeSchema).children;
  assert.equal(local.properties.href, "/work/a%20b.ts#L3-L6");
  for (const node of others) assert.deepEqual(node.properties, {});
});
