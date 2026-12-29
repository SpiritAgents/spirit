import assert from "node:assert/strict";
import { test } from "vitest";

import { streamdownUrlTransform } from "@spiritagent/ui/rendering/markdown-url-transform";

test("streamdownUrlTransform blocks remote media and keeps ordinary links", () => {
  assert.equal(
    streamdownUrlTransform("https://example.com/a.png", "href", {}),
    "https://example.com/a.png",
  );
  assert.equal(streamdownUrlTransform("https://example.com/a.png", "src", {}), "");
  assert.equal(streamdownUrlTransform("http://example.com/a.png", "src", {}), "");
  assert.equal(streamdownUrlTransform("//cdn.example.com/a.png", "src", {}), "");
  assert.equal(streamdownUrlTransform("./docs/a.png", "src", {}), "./docs/a.png");
});
