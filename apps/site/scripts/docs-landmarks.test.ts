import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("all supported locales define common.skipToContent", () => {
  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const localeFiles = readdirSync(localesDir).filter((name) => name.endsWith(".json"));
  assert.ok(localeFiles.length >= 10, `expected >= 10 locale files, found ${localeFiles.length}`);

  for (const fileName of localeFiles) {
    const json = JSON.parse(readFileSync(new URL(fileName, localesDir), "utf8")) as {
      common?: Record<string, unknown>;
    };
    const value: unknown = json.common?.skipToContent;
    assert.equal(typeof value, "string", `${fileName}.common.skipToContent must be a string`);
    assert.ok(
      typeof value === "string" && value.trim().length > 0,
      `${fileName}.common.skipToContent must not be empty`,
    );
  }
});

test("docs layout defines single main/header landmarks, labeled TOC nav, and site-wide skip link", () => {
  const docsPage = readFileSync(
    new URL("../app/[locale]/docs/[[...slug]]/page.tsx", import.meta.url),
    "utf8",
  );
  const docsContainer = readFileSync(
    new URL("../src/components/docs-page-container.tsx", import.meta.url),
    "utf8",
  );
  const mobileHeader = readFileSync(
    new URL("../src/components/docs-mobile-sidebar-header.tsx", import.meta.url),
    "utf8",
  );
  const docsToc = readFileSync(new URL("../src/components/docs-toc.tsx", import.meta.url), "utf8");
  const siteNav = readFileSync(new URL("../src/components/site-nav.tsx", import.meta.url), "utf8");
  const homePage = readFileSync(
    new URL("../src/components/home-page.tsx", import.meta.url),
    "utf8",
  );
  const downloadPage = readFileSync(
    new URL("../src/components/download-page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(docsPage, /container:\s*DocsPageContainer/);
  assert.match(docsContainer, /<main\s+id=\{MAIN_CONTENT_ID\}/);
  assert.match(docsContainer, /\[grid-area:main\]/);
  assert.match(docsContainer, /<article[\s\S]*id="nd-page"/);

  assert.doesNotMatch(mobileHeader, /<header\b/);
  assert.match(mobileHeader, /<div[\s\S]*id="nd-subnav"/);

  assert.match(docsToc, /if\s*\(items\.length === 0\)\s*\{\s*return null;\s*\}/);
  assert.match(docsToc, /<nav[\s\S]*?aria-labelledby=\{labelledBy\}/);
  assert.doesNotMatch(docsToc, /<h3\b/);

  assert.match(siteNav, /href=\{`#\$\{MAIN_CONTENT_ID\}`\}/);
  assert.match(homePage, /<main\s+id=\{MAIN_CONTENT_ID\}/);
  assert.match(downloadPage, /<main\s+id=\{MAIN_CONTENT_ID\}/);
});
