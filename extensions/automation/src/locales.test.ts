import { expect, test } from "vitest";
import { VALID_LANGUAGES } from "@spiritagent/i18n/ui-locale";
import { resources } from "./locales.js";

function messageFields(value: unknown): unknown {
  if (typeof value === "string") {
    expect(value.trim()).not.toBe("");
    return [...value.matchAll(/\{\{([^}]+)\}\}/gu)].map((match) => match[1]).sort();
  }
  if (!value || typeof value !== "object") throw new Error("Expected a message or message group");
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, messageFields(child)]),
  );
}

test("all supported languages retain the same interpolation fields and authorization link", () => {
  const fields = messageFields(resources["en-US"].translation);
  for (const locale of VALID_LANGUAGES) {
    const { translation } = resources[locale];
    expect(messageFields(translation), locale).toEqual(fields);
    expect(translation.automations.trigger.authorizationRequired, locale).toMatch(
      /<authorize>[^<>]*\{\{name\}\}[^<>]*<\/authorize>/u,
    );
  }
});
