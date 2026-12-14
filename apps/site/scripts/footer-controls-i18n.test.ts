import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const LOCALES_DIR = new URL("../src/i18n/locales/", import.meta.url);
const REQUIRED_FOOTER_KEYS = [
  "languageAria",
  "themeAria",
  "themeSystem",
  "themeLight",
  "themeDark",
] as const;

const localeNames = readdirSync(LOCALES_DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -".json".length))
  .sort();

test("all site locales provide non-empty footer theme and language switcher labels", () => {
  assert.equal(localeNames.length, 11);

  for (const locale of localeNames) {
    const data = JSON.parse(readFileSync(new URL(`${locale}.json`, LOCALES_DIR), "utf8")) as {
      footer: Record<string, unknown>;
    };

    for (const key of REQUIRED_FOOTER_KEYS) {
      const value = data.footer[key];
      assert.ok(
        typeof value === "string" && value.trim().length > 0,
        `${locale}.footer.${key} must be a non-empty string`,
      );
    }
  }
});
