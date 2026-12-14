import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const LOCALES_DIR = new URL("../src/i18n/locales/", import.meta.url);
const DEFAULT_LOCALE = "en-US";

function collectLeafKeys(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value) || typeof value !== "object" || value === null) {
    return [prefix];
  }

  return Object.entries(value).flatMap(([key, child]) =>
    collectLeafKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

function readLocaleJson(locale: string): Record<string, unknown> {
  const raw = readFileSync(new URL(`${locale}.json`, LOCALES_DIR), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

const localeNames = readdirSync(LOCALES_DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -".json".length))
  .sort();

const defaultMessages = readLocaleJson(DEFAULT_LOCALE);
const defaultKeys = collectLeafKeys(defaultMessages).sort();

test("all site locale JSON files match en-US key structure", () => {
  assert.ok(localeNames.includes(DEFAULT_LOCALE));
  assert.ok(localeNames.includes("ar"));
  assert.equal(localeNames.length, 11);

  for (const locale of localeNames) {
    const messages = readLocaleJson(locale);
    const keys = collectLeafKeys(messages).sort();
    assert.deepEqual(keys, defaultKeys, `Locale ${locale} keys diverged from ${DEFAULT_LOCALE}`);
  }
});

test("all site locales provide non-empty docs copy and preview badge strings", () => {
  const requiredDocsKeys = [
    "copyCode",
    "copiedCode",
    "copyAnchorLink",
    "closeSearch",
    "previousPage",
    "nextPage",
    "noHeadings",
  ] as const;

  for (const locale of localeNames) {
    const messages = readLocaleJson(locale) as {
      docs: Record<string, string>;
      desktop: { files: Record<string, string>; tools: Record<string, string> };
    };

    for (const key of requiredDocsKeys) {
      assert.ok(
        typeof messages.docs[key] === "string" && messages.docs[key].trim().length > 0,
        `${locale}.docs.${key} must be a non-empty string`,
      );
    }

    assert.ok(
      typeof messages.desktop.files.planPreviewBadge === "string" &&
        messages.desktop.files.planPreviewBadge.trim().length > 0,
      `${locale}.desktop.files.planPreviewBadge must be a non-empty string`,
    );

    for (const key of [
      "browserBack",
      "browserForward",
      "browserReload",
      "browserAddressBar",
      "browserPickerToggle",
    ] as const) {
      assert.ok(
        typeof messages.desktop.tools[key] === "string" &&
          messages.desktop.tools[key].trim().length > 0,
        `${locale}.desktop.tools.${key} must be a non-empty string`,
      );
    }
  }
});
