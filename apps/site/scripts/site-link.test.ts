import assert from "node:assert/strict";
import test from "node:test";

const siteLinkModule = (await import(
  new URL("../src/lib/site-link.ts", import.meta.url).href
)) as typeof import("@/lib/site-link");
const { isInternalNextRouteHref } = siteLinkModule;

test("isInternalNextRouteHref accepts internal App Router routes and hash links", () => {
  assert.equal(isInternalNextRouteHref("/"), true);
  assert.equal(isInternalNextRouteHref("/en-US/docs?tab=cli#install"), true);
});

test("isInternalNextRouteHref excludes external links, protocol-relative URLs, and static public files", () => {
  assert.equal(isInternalNextRouteHref("/install.ps1"), false);
  assert.equal(isInternalNextRouteHref("/favicon.svg?v=1"), false);
  assert.equal(isInternalNextRouteHref("https://example.test/docs"), false);
  assert.equal(isInternalNextRouteHref("//example.com/docs"), false);
  assert.equal(isInternalNextRouteHref("#agent"), false);
  assert.equal(isInternalNextRouteHref("/en-US/docs", true), false);
});
