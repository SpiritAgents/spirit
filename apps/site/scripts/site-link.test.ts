import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const siteLinkModule = (await import(
  new URL("../src/lib/site-link.ts", import.meta.url).href
)) as typeof import("@/lib/site-link");
const { isInternalNextRouteHref } = siteLinkModule;

test("isInternalNextRouteHref accepts internal App Router routes and hash links", () => {
  assert.equal(isInternalNextRouteHref("/"), true);
  assert.equal(isInternalNextRouteHref("/en-US"), true);
  assert.equal(isInternalNextRouteHref("/en-US/docs"), true);
  assert.equal(isInternalNextRouteHref("/ja/docs/agent/tools"), true);
  assert.equal(isInternalNextRouteHref("/en-US#agent"), true);
  assert.equal(isInternalNextRouteHref("/en-US/docs?tab=cli#install"), true);
});

test("isInternalNextRouteHref excludes external links, protocol-relative URLs, and static public files", () => {
  assert.equal(isInternalNextRouteHref("/notice.md"), false);
  assert.equal(isInternalNextRouteHref("/install.ps1"), false);
  assert.equal(isInternalNextRouteHref("/favicon.svg?v=1"), false);
  assert.equal(isInternalNextRouteHref("https://github.com/SpiritAgents/spirit"), false);
  assert.equal(isInternalNextRouteHref("//example.com/docs"), false);
  assert.equal(isInternalNextRouteHref("#agent"), false);
  assert.equal(isInternalNextRouteHref("/en-US/docs", true), false);
});

test("navigation and footer components import next/link for internal routes", () => {
  const files = [
    "../src/components/site-nav.tsx",
    "../src/components/site-compact-mega.tsx",
    "../src/components/site-footer.tsx",
    "../src/components/docs-mobile-sidebar-header.tsx",
  ];

  for (const relPath of files) {
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    assert.match(source, /import Link from "next\/link";/, `${relPath} should import next/link`);
    assert.match(source, /<Link\b/, `${relPath} should render <Link> for internal navigation`);
    assert.match(
      source,
      /isInternalNextRouteHref/,
      `${relPath} should classify internal vs external/static links with isInternalNextRouteHref`,
    );
  }
});
