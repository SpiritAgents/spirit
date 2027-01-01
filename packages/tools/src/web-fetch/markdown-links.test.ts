import assert from "node:assert/strict";
import { test } from "vitest";

import { collectLinksFromMarkdown } from "./extract-markdown.js";

const baseUrl = "https://page.example/docs/";

test("link collection skips incomplete labels without losing adjacent or nested link text", () => {
  const markdown = [
    "[first](one)",
    "[".repeat(5000) + "]plain [empty]()",
    "[outer [inner\nlabel](../two)",
    "[duplicate](/two) ![](picture.png)",
    "[unfinished](".repeat(50),
  ].join("\n");
  assert.deepEqual(collectLinksFromMarkdown(markdown, baseUrl), [
    { text: "first", url: "https://page.example/docs/one" },
    { text: "outer [inner\nlabel", url: "https://page.example/two" },
    { text: "picture.png", url: "https://page.example/docs/picture.png" },
  ]);
});

test("a destination spans brackets until its first closing parenthesis", () => {
  assert.deepEqual(collectLinksFromMarkdown("[a](one[b](two))[c](three)", baseUrl), [
    { text: "a", url: "https://page.example/docs/one[b](two" },
    { text: "c", url: "https://page.example/docs/three" },
  ]);
});
