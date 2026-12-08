import assert from "node:assert/strict";
import { test } from "vitest";

import { streamdownUrlTransform } from "../../src/lib/markdown-url-transform.ts";

test("streamdownUrlTransform keeps https media src and blanks http", () => {
  assert.equal(
    streamdownUrlTransform("https://example.com/a.png", "src", {}),
    "https://example.com/a.png",
  );
  assert.equal(streamdownUrlTransform("http://example.com/a.png", "src", {}), "");
  assert.equal(streamdownUrlTransform("//cdn.example.com/a.png", "src", {}), "");
  assert.equal(streamdownUrlTransform("./docs/a.png", "src", {}), "./docs/a.png");
});
