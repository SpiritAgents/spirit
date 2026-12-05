import assert from "node:assert/strict";
import { test } from "vitest";

import { cliResources } from "./cli-resources.js";

const STATIC_CJK_SPACING_VIOLATION =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}](?:[A-Za-z0-9`]|\/[A-Za-z0-9_-])|[A-Za-z0-9`][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function stripStaticExemptTokens(value: string): string {
  return value.replace(/%\{[^{}]+\}/gu, " ").replace(/`[^`]+`/gu, "` `");
}

function placeholders(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }
  return [...value.matchAll(/%\{([A-Za-z0-9_]+)\}/gu)].map((match) => match[1]!).sort();
}

test("CLI locales expose the same keys and interpolation variables", () => {
  const expectedKeys = Object.keys(cliResources["en-US"]).sort();
  assert.ok(expectedKeys.length > 0);
  for (const [locale, resource] of Object.entries(cliResources)) {
    assert.deepEqual(Object.keys(resource).sort(), expectedKeys, locale);
    for (const key of expectedKeys) {
      const expected = placeholders(
        cliResources["en-US"][key as keyof (typeof cliResources)["en-US"]],
      );
      const actual = placeholders(resource[key as keyof typeof resource]);
      assert.deepEqual(actual, expected, `${locale}:${key}`);
    }
  }
});

test("unspaced CJK CLI locale catalogs include spaces at static CJK/Latin-or-digit boundaries", () => {
  for (const locale of ["zh-Hans-CN", "zh-Hant-TW", "ja"] as const) {
    const violations = Object.entries(cliResources[locale])
      .filter(
        ([, value]) =>
          typeof value === "string" &&
          STATIC_CJK_SPACING_VIOLATION.test(stripStaticExemptTokens(value)),
      )
      .map(([key, value]) => `${locale}:${key} = ${JSON.stringify(value)}`);
    assert.deepEqual(violations, []);
  }
});
