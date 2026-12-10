import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { resources } from "./all-resources.js";

const REQUIRED_PROVIDER_AUTH_KEYS = [
  "providerAuthWaiting",
  "providerAuthFailed",
  "providerAuthLoopbackUnavailable",
  "providerAuthErrorTimeout",
  "providerAuthErrorCancelled",
  "providerAuthErrorDenied",
  "providerAuthErrorScopeNotAuthorized",
  "providerAuthErrorInvalidClient",
] as const;

describe("provider auth locale resources", () => {
  it("defines all vendor-neutral providerAuth error and waiting keys across every locale", () => {
    const locales = Object.keys(resources) as Array<keyof typeof resources>;
    assert.equal(locales.length, 10);

    for (const locale of locales) {
      const settings = resources[locale].translation.settings as Record<string, unknown>;
      for (const key of REQUIRED_PROVIDER_AUTH_KEYS) {
        const value = settings[key];
        assert.equal(
          typeof value,
          "string",
          `expected settings.${key} to be a string in ${locale}`,
        );
        assert.ok(
          (value as string).trim().length > 0,
          `expected settings.${key} to be non-empty in ${locale}`,
        );
      }
    }
  });
});
