import assert from "node:assert/strict";
import test from "node:test";

import type * as DocsNavActiveModule from "../src/lib/docs-nav-active";

const { isDocsPathUnder, isSameDocsPath, normalizeDocsPath } = (await import(
  new URL("../src/lib/docs-nav-active.ts", import.meta.url).href
)) as typeof DocsNavActiveModule;

test("normalizeDocsPath trims trailing slashes, query strings, and hashes", () => {
  assert.equal(normalizeDocsPath("/en-US/docs/quickstart/"), "/en-US/docs/quickstart");
  assert.equal(normalizeDocsPath("/en-US/docs/quickstart///"), "/en-US/docs/quickstart");
  assert.equal(
    normalizeDocsPath("/en-US/docs/quickstart?tab=cli#install"),
    "/en-US/docs/quickstart",
  );
  assert.equal(normalizeDocsPath("/"), "/");
  assert.equal(normalizeDocsPath("///"), "/");
  assert.equal(normalizeDocsPath(null), "");
  assert.equal(normalizeDocsPath(undefined), "");
});

test("isSameDocsPath matches active docs routes and ignores external links", () => {
  assert.equal(isSameDocsPath("/en-US/docs/quickstart", "/en-US/docs/quickstart"), true);
  assert.equal(isSameDocsPath("/en-US/docs/quickstart/", "/en-US/docs/quickstart"), true);
  assert.equal(isSameDocsPath("/en-US/docs", "/en-US/docs/"), true);
  assert.equal(isSameDocsPath("/en-US/docs/quickstart", "/en-US/docs"), false);
  assert.equal(
    isSameDocsPath("/en-US/docs/quickstart", "https://spirit.dev/docs/quickstart"),
    false,
  );
  assert.equal(isSameDocsPath(null, "/en-US/docs/quickstart"), false);
});

test("isDocsPathUnder detects nested pages without false prefix matches", () => {
  assert.equal(isDocsPathUnder("/en-US/docs/cli/flags", "/en-US/docs/cli"), true);
  assert.equal(isDocsPathUnder("/en-US/docs/cli", "/en-US/docs/cli"), true);
  assert.equal(isDocsPathUnder("/en-US/docs/cli-reference", "/en-US/docs/cli"), false);
  assert.equal(isDocsPathUnder("/en-US/docs/cli", "https://spirit.dev/en-US/docs/cli"), false);
});
