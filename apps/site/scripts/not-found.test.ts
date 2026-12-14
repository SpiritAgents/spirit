import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const REQUIRED_NOT_FOUND_KEYS = ["title", "description", "backHome", "browseDocs"] as const;

test("all supported locales define localized not-found copy", () => {
  const localesDir = new URL("../src/i18n/locales/", import.meta.url);
  const localeFiles = readdirSync(localesDir).filter((name) => name.endsWith(".json"));
  assert.ok(localeFiles.length >= 10, `expected >= 10 locale files, found ${localeFiles.length}`);

  for (const fileName of localeFiles) {
    const json = JSON.parse(readFileSync(new URL(fileName, localesDir), "utf8")) as {
      notFound?: Record<string, unknown>;
    };

    assert.ok(json.notFound && typeof json.notFound === "object", `${fileName} missing notFound`);
    for (const key of REQUIRED_NOT_FOUND_KEYS) {
      const value: unknown = json.notFound[key];
      assert.equal(typeof value, "string", `${fileName}.notFound.${key} must be a string`);
      assert.ok(
        typeof value === "string" && value.trim().length > 0,
        `${fileName}.notFound.${key} must not be empty`,
      );
    }
  }
});

test("root and localized not-found routes provide a complete HTML document shell", () => {
  const rootNotFound = readFileSync(new URL("../app/not-found.tsx", import.meta.url), "utf8");
  const localeLayout = readFileSync(
    new URL("../app/[locale]/layout.tsx", import.meta.url),
    "utf8",
  );
  const localeNotFound = readFileSync(
    new URL("../app/[locale]/not-found.tsx", import.meta.url),
    "utf8",
  );
  const localeCatchAll = readFileSync(
    new URL("../app/[locale]/[...rest]/page.tsx", import.meta.url),
    "utf8",
  );

  assert.match(rootNotFound, /<html\b/);
  assert.match(rootNotFound, /<head\b/);
  assert.match(rootNotFound, /<body\b/);
  assert.match(rootNotFound, /THEME_BOOT_SCRIPT/);
  assert.match(rootNotFound, /SiteNotFound/);
  assert.match(localeLayout, /THEME_BOOT_SCRIPT/);
  assert.match(localeNotFound, /SiteNotFound/);
  assert.match(localeCatchAll, /notFound\(\)/);
});
