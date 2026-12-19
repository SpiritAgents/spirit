import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAlternateLanguages,
  buildSitemapEntries,
  formatPageTitle,
} from "../src/lib/seo-helpers.mjs";

test("formatPageTitle appends the localized section title without duplicating it", () => {
  assert.equal(formatPageTitle("Quickstart", "Spirit Docs"), "Quickstart - Spirit Docs");
  assert.equal(formatPageTitle("Spirit Docs", "Spirit Docs"), "Spirit Docs");
  assert.equal(formatPageTitle("快速开始", "Spirit文档"), "快速开始 - Spirit文档");
  assert.equal(formatPageTitle("Release Notes", "Spirit Blog"), "Release Notes - Spirit Blog");
  assert.equal(formatPageTitle("", "Spirit Docs"), "Spirit Docs");
});

test("buildAlternateLanguages emits absolute URLs including x-default", () => {
  const languages = buildAlternateLanguages({
    siteOrigin: "https://example.test",
    entries: [
      { locale: "en-US", path: "/en-US/docs/quickstart" },
      { locale: "zh-Hans-CN", path: "/zh-Hans-CN/docs/quickstart" },
    ],
    xDefaultPath: "/en-US/docs/quickstart",
  });

  assert.deepEqual(languages, {
    "x-default": "https://example.test/en-US/docs/quickstart",
    "en-US": "https://example.test/en-US/docs/quickstart",
    "zh-Hans-CN": "https://example.test/zh-Hans-CN/docs/quickstart",
  });
});

test("buildSitemapEntries emits each locale docs index URL exactly once", () => {
  const locales = ["en-US", "zh-Hans-CN", "ja"] as const;
  const entries = buildSitemapEntries({
    origin: "https://example.test",
    locales,
    getLocalePath: (locale, suffix) => (suffix ? `/${locale}/${suffix}` : `/${locale}`),
    docsPageUrls: [
      "/en-US/docs",
      "/en-US/docs/quickstart",
      "/zh-Hans-CN/docs",
      "/zh-Hans-CN/docs/quickstart",
      "/ja/docs",
      "/ja/docs",
    ],
  });

  const urls = entries.map((entry) => entry.url);
  assert.equal(urls.length, new Set(urls).size);
  assert.equal(
    urls.filter((url) => url === "https://example.test/en-US/docs").length,
    1,
  );
  assert.equal(
    entries.find((entry) => entry.url === "https://example.test/en-US/docs")?.priority,
    0.7,
  );
});
