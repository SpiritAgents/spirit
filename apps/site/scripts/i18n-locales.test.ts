import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { DEFAULT_LOCALE, SUPPORTED_LOCALES } = (await import(
  new URL("../src/i18n/config.ts", import.meta.url).href
)) as typeof import("@/i18n/config");

function messageSignature(locale: string) {
  const source = readFileSync(new URL(`../src/i18n/locales/${locale}.json`, import.meta.url), "utf8");
  return JSON.parse(source, (key, value) => {
    if (Array.isArray(value)) return "list";
    if (typeof value !== "string") return value;
    assert.ok(value.trim(), `${locale} has an empty message at ${key}`);
    return (value.match(/\{\{\w+\}\}/g) ?? []).sort();
  });
}

test("site locales share message keys and interpolation variables", () => {
  const expected = messageSignature(DEFAULT_LOCALE);
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(messageSignature(locale), expected, locale);
  }
});
