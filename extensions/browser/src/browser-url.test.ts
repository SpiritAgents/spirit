import assert from "node:assert/strict";
import { test } from "vitest";
import { isHttpUrl, normalizeBrowserUrl, toLocalHostUrl } from "./browser-url.js";

test("normalizeBrowserUrl expands ports and bare hostnames and rejects unsafe schemes", () => {
  assert.equal(toLocalHostUrl(3000), "http://127.0.0.1:3000");
  assert.equal(normalizeBrowserUrl("3000"), "http://127.0.0.1:3000");
  assert.equal(normalizeBrowserUrl(":5173"), "http://127.0.0.1:5173");
  assert.equal(normalizeBrowserUrl("0"), null);
  assert.equal(normalizeBrowserUrl("70000"), null);
  assert.equal(normalizeBrowserUrl("example.com/path"), "https://example.com/path");
  assert.equal(normalizeBrowserUrl("http://127.0.0.1:8080/a"), "http://127.0.0.1:8080/a");
  assert.equal(normalizeBrowserUrl("javascript:alert(1)"), null);
  assert.equal(normalizeBrowserUrl("file:///etc/passwd"), null);
  assert.equal(normalizeBrowserUrl("   "), null);
  assert.equal(isHttpUrl("https://example.com"), true);
  assert.equal(isHttpUrl("ftp://example.com"), false);
});
